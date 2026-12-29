export const GOOGLE_DRIVE_APPDATA_SCOPE =
  "https://www.googleapis.com/auth/drive.appdata";

export const GOOGLE_OAUTH_SCOPES = [
  "openid",
  "email",
  "profile",
  GOOGLE_DRIVE_APPDATA_SCOPE,
] as const;

/**
 * Checks whether an OAuth granted-scope string includes `drive.appdata`.
 * When `tokenScopes` is empty (e.g. legacy or test tokens without recorded scopes),
 * returns `true` and relies on Drive API HTTP 403/401 detection at runtime.
 */
export function hasDriveAppDataScope(tokenScopes: string | null | undefined): boolean {
  const trimmed = (tokenScopes ?? "").trim();
  if (!trimmed) return true;
  const parts = trimmed.split(/\s+/);
  return parts.includes(GOOGLE_DRIVE_APPDATA_SCOPE);
}

export const GOOGLE_AUTH_ENDPOINT =
  "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_USERINFO_ENDPOINT =
  "https://openidconnect.googleapis.com/v1/userinfo";

export interface GoogleTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  scope: string;
  tokenType: string;
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  name: string;
  picture: string | null;
}

export class GoogleTokenRevokedError extends Error {
  constructor(message = "Google OAuth refresh token was revoked or expired.") {
    super(message);
    this.name = "GoogleTokenRevokedError";
  }
}

export function buildGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  forceConsent?: boolean;
}): string {
  const url = new URL(GOOGLE_AUTH_ENDPOINT);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", GOOGLE_OAUTH_SCOPES.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set(
    "prompt",
    params.forceConsent === false ? "select_account" : "consent select_account",
  );
  return url.toString();
}

export async function exchangeGoogleAuthCode(params: {
  code: string;
  codeVerifier: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    code: params.code,
    code_verifier: params.codeVerifier,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });

  const res = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (!res.ok || !data || typeof data.access_token !== "string") {
    const errDesc =
      (typeof data?.error_description === "string" && data.error_description) ||
      (typeof data?.error === "string" && data.error) ||
      `HTTP ${res.status}`;
    throw new Error(`Google token exchange failed: ${errDesc}`);
  }

  return {
    accessToken: data.access_token,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token.length > 0
        ? data.refresh_token
        : null,
    expiresIn:
      typeof data.expires_in === "number" && Number.isFinite(data.expires_in)
        ? data.expires_in
        : 3600,
    scope: typeof data.scope === "string" ? data.scope : "",
    tokenType: typeof data.token_type === "string" ? data.token_type : "Bearer",
  };
}

export async function refreshGoogleAccessToken(params: {
  refreshToken: string;
  clientId: string;
  clientSecret: string;
  fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
  const fetchFn = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    refresh_token: params.refreshToken,
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: "refresh_token",
  });

  const res = await fetchFn(GOOGLE_TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (
    !res.ok &&
    (data?.error === "invalid_grant" || data?.error === "unauthorized_client")
  ) {
    throw new GoogleTokenRevokedError(
      typeof data.error_description === "string"
        ? data.error_description
        : "Google OAuth refresh token was revoked or expired.",
    );
  }

  if (!res.ok || !data || typeof data.access_token !== "string") {
    const errDesc =
      (typeof data?.error_description === "string" && data.error_description) ||
      (typeof data?.error === "string" && data.error) ||
      `HTTP ${res.status}`;
    throw new Error(`Google token refresh failed: ${errDesc}`);
  }

  return {
    accessToken: data.access_token,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token.length > 0
        ? data.refresh_token
        : null,
    expiresIn:
      typeof data.expires_in === "number" && Number.isFinite(data.expires_in)
        ? data.expires_in
        : 3600,
    scope: typeof data.scope === "string" ? data.scope : "",
    tokenType: typeof data.token_type === "string" ? data.token_type : "Bearer",
  };
}

export async function fetchGoogleUserInfo(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleUserInfo> {
  const res = await fetchImpl(GOOGLE_USERINFO_ENDPOINT, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json().catch(() => null)) as Record<
    string,
    unknown
  > | null;

  if (
    !res.ok ||
    !data ||
    typeof data.sub !== "string" ||
    data.sub.trim().length === 0
  ) {
    throw new Error(`Failed to fetch Google user profile (HTTP ${res.status}).`);
  }

  const email =
    typeof data.email === "string" && data.email.trim().length > 0
      ? data.email.trim()
      : `${data.sub}@users.google.local`;
  const name =
    typeof data.name === "string" && data.name.trim().length > 0
      ? data.name.trim()
      : email.split("@")[0] || "Google User";
  const picture =
    typeof data.picture === "string" && data.picture.trim().length > 0
      ? data.picture.trim()
      : null;

  return {
    sub: data.sub.trim(),
    email,
    name,
    picture,
  };
}
