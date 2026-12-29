import express, {
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from "express";
import { SESSION_COOKIE_NAME } from "../../../shared/constants.js";
import type { ApiResult, AuthMeResponse, AuthUser } from "../../../shared/types.js";
import {
  type GoogleOAuthConfig,
  HttpDomainError,
  isProductionEnv,
  makeBadRequestError,
  makeNotFoundError,
  redactSecrets,
  toActionableError,
} from "../config.js";
import type { SyncManager } from "../sync/syncManager.js";
import type { AuthDb } from "./authDb.js";
import {
  buildSessionCookieHeader,
  generatePkcePair,
  parseCookieHeader,
} from "./crypto.js";
import {
  buildGoogleAuthUrl,
  exchangeGoogleAuthCode,
  fetchGoogleUserInfo,
} from "./googleOAuth.js";

const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days

export interface AuthRouterOptions {
  authMode: "google" | "none";
  authDb: AuthDb | null;
  syncManager: SyncManager | null;
  oauthConfig: GoogleOAuthConfig;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export function extractSessionToken(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE_NAME];
  return raw && raw.trim().length > 0 ? raw.trim() : null;
}

export function resolveAuthenticatedUser(
  req: Request,
  authDb: AuthDb | null,
): AuthUser | null {
  if (!authDb) return null;
  const token = extractSessionToken(req);
  if (!token) return null;
  const session = authDb.findSessionUser(token);
  return session?.user ?? null;
}

function isSecureRequest(
  req: Request,
  oauthConfig: GoogleOAuthConfig,
): boolean {
  if (req.secure) return true;
  const forwardedProto = String(req.headers["x-forwarded-proto"] ?? "")
    .split(",")[0]
    .trim()
    .toLowerCase();
  if (forwardedProto === "https") return true;
  if (oauthConfig.publicBaseUrl?.startsWith("https://")) return true;
  return false;
}

function resolveRedirectUri(
  req: Request,
  oauthConfig: GoogleOAuthConfig,
): string {
  if (oauthConfig.redirectUri) {
    return oauthConfig.redirectUri;
  }
  const proto = isSecureRequest(req, oauthConfig) ? "https" : "http";
  const host = req.get("host") || "127.0.0.1:3458";
  return `${proto}://${host}/api/auth/google/callback`;
}

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== "string") return "/?mode=live";
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return "/?mode=live";
  }
  return trimmed;
}

function isLocalDevRequest(req: Request): boolean {
  if (isProductionEnv()) {
    return false;
  }
  const remote = (req.socket?.remoteAddress ?? req.ip ?? "").trim();
  return (
    remote === "127.0.0.1" ||
    remote === "::1" ||
    remote === "::ffff:127.0.0.1"
  );
}

function sendOk<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ ok: true, data } satisfies ApiResult<T>);
}

export function createAuthRouter(options: AuthRouterOptions): Router {
  const router = express.Router();
  const { authMode, authDb, syncManager, oauthConfig } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const nowFn = options.now ?? (() => new Date());

  router.get("/me", (req: Request, res: Response, next: NextFunction) => {
    try {
      if (authMode === "none" || !authDb) {
        const payload: AuthMeResponse = {
          authenticated: true,
          authRequired: false,
          googleOAuthConfigured: false,
          user: null,
          cloudSync: null,
          legacyLocalDbAvailable: false,
          localDevHandoffAvailable: false,
        };
        sendOk(res, payload);
        return;
      }

      const user = resolveAuthenticatedUser(req, authDb);
      if (!user) {
        const payload: AuthMeResponse = {
          authenticated: false,
          authRequired: true,
          googleOAuthConfigured: oauthConfig.configured,
          user: null,
          cloudSync: null,
          legacyLocalDbAvailable: false,
          localDevHandoffAvailable: false,
        };
        sendOk(res, payload);
        return;
      }

      const cloudSync = syncManager
        ? syncManager.getStatus(user.id)
        : authDb.getCloudSyncState(user.id, false);
      const legacyLocalDbAvailable = syncManager
        ? syncManager.isLegacyLocalDbAvailable(user.googleSub)
        : false;

      const payload: AuthMeResponse = {
        authenticated: true,
        authRequired: true,
        googleOAuthConfigured: oauthConfig.configured,
        user,
        cloudSync,
        legacyLocalDbAvailable,
        localDevHandoffAvailable: isLocalDevRequest(req),
      };
      sendOk(res, payload);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/google/start",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        if (authMode !== "google" || !authDb) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Google Sign-In disabled",
              "This DeuxCer instance is running in local single-database mode without Google authentication.",
            ),
          );
        }
        if (!oauthConfig.configured || !oauthConfig.clientId) {
          throw new HttpDomainError({
            code: "SOURCE_UNREACHABLE",
            title: "Google OAuth is not configured",
            message:
              "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set on the server before signing in with Google.",
            steps: [
              "Create a Web Application OAuth client in Google Cloud Console.",
              "Enable the Google Drive API and add the callback URI /api/auth/google/callback.",
              "Set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and PUBLIC_BASE_URL in your environment.",
            ],
            httpStatusHint: 503,
          });
        }

        const returnTo = sanitizeReturnTo(req.query.returnTo);
        const { codeVerifier, codeChallenge } = generatePkcePair();
        const state = authDb.createOAuthState(codeVerifier, returnTo);
        const redirectUri = resolveRedirectUri(req, oauthConfig);
        const authUrl = buildGoogleAuthUrl({
          clientId: oauthConfig.clientId,
          redirectUri,
          state,
          codeChallenge,
          // Always request consent so offline refresh tokens and drive.appdata scope are issued
          forceConsent: true,
        });

        res.redirect(302, authUrl);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/google/callback",
    async (req: Request, res: Response) => {
      if (authMode !== "google" || !authDb || !oauthConfig.clientId || !oauthConfig.clientSecret) {
        res.redirect(302, "/?authError=oauth_not_configured");
        return;
      }

      const oauthError =
        typeof req.query.error === "string" ? req.query.error.trim() : "";
      if (oauthError) {
        res.redirect(302, `/?authError=${encodeURIComponent(oauthError)}`);
        return;
      }

      const code =
        typeof req.query.code === "string" ? req.query.code.trim() : "";
      const state =
        typeof req.query.state === "string" ? req.query.state.trim() : "";

      if (!code || !state) {
        res.redirect(302, "/?authError=missing_oauth_params");
        return;
      }

      const consumed = authDb.consumeOAuthState(state);
      if (!consumed) {
        res.redirect(302, "/?authError=invalid_or_expired_state");
        return;
      }

      try {
        const redirectUri = resolveRedirectUri(req, oauthConfig);
        const tokens = await exchangeGoogleAuthCode({
          code,
          codeVerifier: consumed.codeVerifier,
          clientId: oauthConfig.clientId,
          clientSecret: oauthConfig.clientSecret,
          redirectUri,
          fetchImpl: fetchFn,
        });

        const profile = await fetchGoogleUserInfo(tokens.accessToken, fetchFn);
        const expiresAt = new Date(
          nowFn().getTime() + tokens.expiresIn * 1000,
        ).toISOString();

        const user = authDb.upsertGoogleUser({
          googleSub: profile.sub,
          email: profile.email,
          name: profile.name,
          avatarUrl: profile.picture,
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          accessTokenExpiresAt: expiresAt,
          tokenScopes: tokens.scope,
        });

        const session = authDb.createSession(user.id, SESSION_TTL_SECONDS);
        const cookie = buildSessionCookieHeader(
          SESSION_COOKIE_NAME,
          session.rawToken,
          {
            maxAgeSeconds: SESSION_TTL_SECONDS,
            secure: isSecureRequest(req, oauthConfig),
            httpOnly: true,
            sameSite: "Lax",
            path: "/",
          },
        );
        res.setHeader("Set-Cookie", cookie);

        // Trigger auto-pull / initial cloud check on sign-in
        if (syncManager) {
          try {
            await syncManager.onSignIn(user.id, user.googleSub);
          } catch {
            // Sign-in still succeeds; error is surfaced in cloudSync state.
          }
        }

        res.redirect(302, consumed.returnTo || "/?mode=live");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "oauth_callback_failed";
        console.error(
          "[DeuxCer Auth] Google callback error:",
          redactSecrets(msg, [oauthConfig.clientSecret]),
        );
        res.redirect(302, "/?authError=sign_in_failed");
      }
    },
  );

  router.post(
    "/local-handoff",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        if (authMode !== "google" || !authDb || !isLocalDevRequest(req)) {
          throw new HttpDomainError(
            makeNotFoundError(
              "Not available",
              "Local browser handoff is only available in local development.",
            ),
          );
        }
        const user = resolveAuthenticatedUser(req, authDb);
        if (!user) {
          throw new HttpDomainError({
            code: "AUTH_REQUIRED",
            title: "Sign in required",
            message:
              "Sign in with Google before generating a local browser login link.",
            steps: ["Sign in with Google first."],
            httpStatusHint: 401,
          });
        }
        const { rawToken, expiresAt } = authDb.createLocalHandoffToken(
          user.id,
          120,
        );
        const base = (
          oauthConfig.publicBaseUrl ??
          `http://${req.get("host") || "localhost:5175"}`
        ).replace(/\/+$/, "");
        sendOk(res, {
          url: `${base}/api/auth/local-handoff?token=${encodeURIComponent(rawToken)}`,
          expiresAt,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/local-handoff",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        if (authMode !== "google" || !authDb || !isLocalDevRequest(req)) {
          throw new HttpDomainError(
            makeNotFoundError(
              "Not available",
              "Local browser handoff is only available in local development.",
            ),
          );
        }
        const token =
          typeof req.query.token === "string" ? req.query.token.trim() : "";
        const user = token ? authDb.consumeLocalHandoffToken(token) : null;
        if (!user) {
          res.redirect(302, "/?authError=handoff_expired");
          return;
        }
        const session = authDb.createSession(user.id, SESSION_TTL_SECONDS);
        const cookie = buildSessionCookieHeader(
          SESSION_COOKIE_NAME,
          session.rawToken,
          {
            maxAgeSeconds: SESSION_TTL_SECONDS,
            secure: isSecureRequest(req, oauthConfig),
            httpOnly: true,
            sameSite: "Lax",
            path: "/",
          },
        );
        res.setHeader("Set-Cookie", cookie);
        res.redirect(302, "/?mode=live");
      } catch (err) {
        next(err);
      }
    },
  );

  router.post("/logout", (req: Request, res: Response, next: NextFunction) => {
    try {
      if (authDb) {
        const token = extractSessionToken(req);
        if (token) {
          authDb.deleteSessionByToken(token);
        }
      }
      const clearCookie = buildSessionCookieHeader(SESSION_COOKIE_NAME, "", {
        maxAgeSeconds: 0,
        secure: isSecureRequest(req, oauthConfig),
        httpOnly: true,
        sameSite: "Lax",
        path: "/",
      });
      res.setHeader("Set-Cookie", clearCookie);
      sendOk(res, { loggedOut: true });
    } catch (err) {
      next(err);
    }
  });

  router.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const { status, error } = toActionableError(err, [
        oauthConfig.clientSecret,
      ]);
      res.status(status).json({ ok: false, error } satisfies ApiResult<never>);
    },
  );

  return router;
}
