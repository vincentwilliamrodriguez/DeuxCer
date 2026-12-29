import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { DEFAULT_HOST, DEFAULT_PORT } from "../../shared/constants.js";
import type {
  ActionableError,
  ErrorCode,
  ImportStatus,
} from "../../shared/types.js";

export interface PublicConfigStats {
  entryCount?: number;
  dayCount?: number;
  moodCount?: number;
  unmappedMoodCount?: number;
  activityCount?: number;
  scaleCount?: number;
  lastImportAt?: string | null;
  lastImportStatus?: ImportStatus | null;
}

export interface GoogleOAuthConfig {
  clientId: string | null;
  clientSecret: string | null;
  redirectUri: string | null;
  publicBaseUrl: string | null;
  configured: boolean;
}

let envLoaded = false;
let ephemeralDevSecret: string | null = null;

export function findProjectRoot(startDir?: string): string {
  let current = startDir ?? path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 10; i += 1) {
    const pkgPath = path.join(current, "package.json");
    if (fs.existsSync(pkgPath)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return process.cwd();
}

export function loadEnv(projectRoot?: string): void {
  if (envLoaded) {
    return;
  }
  envLoaded = true;
  const root = projectRoot ?? findProjectRoot();
  const envPath = path.join(root, ".env");
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
}

function cleanString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isProductionEnv(): boolean {
  return (
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.RAILWAY_ENVIRONMENT || process.env.RAILWAY_PUBLIC_DOMAIN)
  );
}

export function getServerBindConfig(): { host: string; port: number } {
  const host =
    cleanString(process.env.HOST) ??
    (isProductionEnv() ? "0.0.0.0" : DEFAULT_HOST);
  const rawPort = cleanString(process.env.PORT);
  const parsedPort = rawPort ? Number.parseInt(rawPort, 10) : DEFAULT_PORT;
  const port =
    Number.isFinite(parsedPort) && parsedPort >= 0 && parsedPort <= 65535
      ? parsedPort
      : DEFAULT_PORT;
  return { host, port };
}

export function getConfigPath(overridePath?: string): string {
  const explicit =
    cleanString(overridePath) ?? cleanString(process.env.DEUXCER_CONFIG_PATH);
  if (explicit) {
    return path.resolve(explicit);
  }
  return path.join(findProjectRoot(), ".deuxcer.local.json");
}

export function getDataDir(overrideDir?: string): string {
  const explicit =
    cleanString(overrideDir) ?? cleanString(process.env.DEUXCER_DATA_DIR);
  if (explicit) {
    return path.resolve(explicit);
  }
  return path.join(findProjectRoot(), "data");
}

export function getDbPath(overridePath?: string): string {
  const explicit =
    cleanString(overridePath) ?? cleanString(process.env.DEUXCER_DB_PATH);
  if (explicit) {
    if (explicit === ":memory:" || explicit.startsWith("file::memory:")) {
      return explicit;
    }
    return path.resolve(explicit);
  }
  return path.join(getDataDir(), "deuxcer.db");
}

export function getLegacyDbPath(overridePath?: string): string {
  const explicit =
    cleanString(overridePath) ??
    cleanString(process.env.DEUXCER_LEGACY_DB_PATH) ??
    cleanString(process.env.DEUXCER_DB_PATH);
  if (explicit && explicit !== ":memory:" && !explicit.startsWith("file::memory:")) {
    return path.resolve(explicit);
  }
  return path.join(findProjectRoot(), "data", "deuxcer.db");
}

export function getEnvGdriveFolderUrl(): string | null {
  return cleanString(process.env.DEUXCER_GDRIVE_FOLDER_URL);
}

/**
 * Read-only lookup of a legacy `.deuxcer.local.json` file to migrate a previously
 * saved Daylio Google Drive folder URL into per-user SQLite `app_settings`.
 */
export function readLegacyLocalGdriveUrl(configPath?: string): string | null {
  try {
    const resolved = getConfigPath(configPath);
    if (!fs.existsSync(resolved)) {
      return null;
    }
    const raw = fs.readFileSync(resolved, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return null;
    }
    const url = cleanString(parsed.gdriveFolderUrl);
    if (url && /^https:\/\/drive\.google\.com\//i.test(url) && extractGdriveFolderId(url)) {
      return url;
    }
    return null;
  } catch {
    return null;
  }
}

export function getGoogleOAuthConfig(
  overrides?: Partial<{
    clientId: string | null;
    clientSecret: string | null;
    redirectUri: string | null;
    publicBaseUrl: string | null;
  }>,
): GoogleOAuthConfig {
  const clientId =
    overrides?.clientId !== undefined
      ? cleanString(overrides.clientId)
      : cleanString(process.env.GOOGLE_CLIENT_ID);
  const clientSecret =
    overrides?.clientSecret !== undefined
      ? cleanString(overrides.clientSecret)
      : cleanString(process.env.GOOGLE_CLIENT_SECRET);
  const railwayDomain = cleanString(process.env.RAILWAY_PUBLIC_DOMAIN);
  const publicBaseUrl =
    overrides?.publicBaseUrl !== undefined
      ? cleanString(overrides.publicBaseUrl)
      : cleanString(process.env.PUBLIC_BASE_URL) ??
        (railwayDomain ? `https://${railwayDomain}` : null);
  const explicitRedirect =
    overrides?.redirectUri !== undefined
      ? cleanString(overrides.redirectUri)
      : cleanString(process.env.GOOGLE_REDIRECT_URI);
  const redirectUri =
    explicitRedirect ??
    (publicBaseUrl
      ? `${publicBaseUrl.replace(/\/+$/, "")}/api/auth/google/callback`
      : null);

  return {
    clientId,
    clientSecret,
    redirectUri,
    publicBaseUrl: publicBaseUrl ? publicBaseUrl.replace(/\/+$/, "") : null,
    configured: Boolean(clientId && clientSecret),
  };
}

function getOrCreateEphemeralDevSecret(): string {
  if (!ephemeralDevSecret) {
    if (isProductionEnv()) {
      console.warn(
        "[DeuxCer Auth] WARNING: Neither TOKEN_ENCRYPTION_KEY nor SESSION_SECRET is set in production. Generating an ephemeral key; stored sessions and encrypted OAuth tokens will be invalidated on restart.",
      );
    }
    ephemeralDevSecret = crypto.randomBytes(32).toString("hex");
  }
  return ephemeralDevSecret;
}

export function getSessionSecret(overrideSecret?: string): string {
  const explicit =
    cleanString(overrideSecret) ??
    cleanString(process.env.SESSION_SECRET) ??
    cleanString(process.env.TOKEN_ENCRYPTION_KEY);
  if (explicit) {
    return explicit;
  }
  return getOrCreateEphemeralDevSecret();
}

export function getTokenEncryptionKey(overrideKey?: string): Buffer {
  const raw =
    cleanString(overrideKey) ??
    cleanString(process.env.TOKEN_ENCRYPTION_KEY) ??
    cleanString(process.env.SESSION_SECRET) ??
    getOrCreateEphemeralDevSecret();

  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, "hex");
  }
  try {
    const b64 = Buffer.from(raw, "base64");
    if (b64.length === 32 && b64.toString("base64").replace(/=+$/, "") === raw.replace(/=+$/, "")) {
      return b64;
    }
  } catch {
    // Fall through to SHA-256 key derivation.
  }
  return crypto.createHash("sha256").update(`deuxcer-token-key:${raw}`, "utf8").digest();
}

export function extractGdriveFolderId(url: string): string | null {
  const trimmed = url.trim();
  const folderMatch = trimmed.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (folderMatch) {
    return folderMatch[1];
  }
  const idParamMatch = trimmed.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (idParamMatch) {
    return idParamMatch[1];
  }
  return null;
}

export function redactGdriveUrlHint(url: string | null): string | null {
  const cleaned = cleanString(url);
  if (!cleaned) {
    return null;
  }
  const id = extractGdriveFolderId(cleaned);
  if (!id) {
    return "Google Drive URL (unrecognized format)";
  }
  if (id.length <= 8) {
    return `drive://folder/${id}`;
  }
  return `drive://folder/${id.slice(0, 4)}…${id.slice(-4)}`;
}

export function redactSecrets(
  text: string,
  extraSecrets?: Array<string | null | undefined>,
): string {
  let result = text
    .replace(/AIza[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
    .replace(/ya29\.[A-Za-z0-9._-]+/g, "[REDACTED]")
    .replace(/1\/\/[A-Za-z0-9._-]+/g, "[REDACTED]")
    .replace(/GOCSPX-[A-Za-z0-9_-]+/g, "[REDACTED]")
    .replace(/sk-[A-Za-z0-9_-]{12,}/g, "[REDACTED]")
    .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gi, "[USER_HOME]")
    .replace(/\/(?:Users|home)\/[^/\s"']+/g, "[USER_HOME]");

  if (extraSecrets) {
    for (const secret of extraSecrets) {
      const cleaned = cleanString(secret);
      if (cleaned && cleaned.length >= 6) {
        result = result.split(cleaned).join("[REDACTED]");
      }
    }
  }
  return result;
}

export class HttpDomainError extends Error {
  public readonly actionable: ActionableError;

  constructor(actionable: ActionableError) {
    super(actionable.message);
    this.name = "HttpDomainError";
    this.actionable = actionable;
  }
}

export function makeBadRequestError(
  title: string,
  message: string,
  steps: string[] = ["Check the submitted fields and try again."],
): ActionableError {
  return {
    code: "BAD_REQUEST",
    title,
    message,
    steps,
    httpStatusHint: 400,
  };
}

export function makeNotFoundError(
  title: string,
  message: string,
): ActionableError {
  return {
    code: "NOT_FOUND",
    title,
    message,
    steps: ["Verify the resource identifier exists and try again."],
    httpStatusHint: 404,
  };
}

export function makeConflictError(
  title: string,
  message: string,
): ActionableError {
  return {
    code: "CONFLICT",
    title,
    message,
    steps: ["Use a unique identifier or update the existing record."],
    httpStatusHint: 409,
  };
}

export function makeAuthRequiredError(
  message = "Sign in with Google to access your private Live journal database.",
): ActionableError {
  return {
    code: "AUTH_REQUIRED",
    title: "Sign in required",
    message,
    steps: [
      "Click 'Sign in with Google' to open your personal DeuxCer workspace.",
      "Or switch to Demo mode to explore sample data without signing in.",
    ],
    httpStatusHint: 401,
  };
}

export function makeReauthRequiredError(
  message = "Your Google Drive backup authorization expired or was revoked. Please sign in with Google again.",
): ActionableError {
  return {
    code: "REAUTH_REQUIRED",
    title: "Google reconnection required",
    message,
    steps: [
      "Sign in with Google again to refresh Google Drive App Backup access.",
    ],
    httpStatusHint: 401,
  };
}

export function toActionableError(
  err: unknown,
  secretsToRedact?: Array<string | null | undefined>,
): { status: number; error: ActionableError } {
  if (err instanceof HttpDomainError) {
    const cleanDetails = err.actionable.details
      ? redactSecrets(err.actionable.details, secretsToRedact)
      : undefined;
    return {
      status: err.actionable.httpStatusHint ?? 400,
      error: {
        ...err.actionable,
        message: redactSecrets(err.actionable.message, secretsToRedact),
        ...(cleanDetails ? { details: cleanDetails } : {}),
      },
    };
  }

  const rawDetail = err instanceof Error ? err.message : String(err);
  const redactedDetail = redactSecrets(rawDetail, secretsToRedact);
  const code: ErrorCode = "INTERNAL_ERROR";

  return {
    status: 500,
    error: {
      code,
      title: "Unexpected server error",
      message: "An unexpected error occurred while processing the request.",
      steps: [
        "Retry the request or check the server console logs for details.",
      ],
      httpStatusHint: 500,
      details: redactedDetail,
    },
  };
}
