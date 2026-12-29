import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SYNC_SOURCES,
} from "../../shared/constants.js";
import type {
  ActionableError,
  ConfigPublicState,
  ConfigSourcesUpdateRequest,
  DefaultSyncSource,
  ErrorCode,
  ImportStatus,
} from "../../shared/types.js";

export interface LocalConfigFile {
  localFolderPath?: string;
  gdriveFolderUrl?: string;
  defaultSyncSource?: DefaultSyncSource;
  updatedAt?: string;
}

export interface EffectiveConfig {
  localFolderPath: string | null;
  localFolderSource: "file" | "env" | "none";
  gdriveFolderUrl: string | null;
  gdriveUrlSource: "file" | "env" | "none";
  defaultSyncSource: DefaultSyncSource;
  configPath: string;
  configWritable: boolean;
}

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

let envLoaded = false;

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

function isDefaultSyncSource(value: unknown): value is DefaultSyncSource {
  return (
    typeof value === "string" &&
    (SYNC_SOURCES as readonly string[]).includes(value)
  );
}

export function getServerBindConfig(): { host: string; port: number } {
  const host = cleanString(process.env.HOST) ?? DEFAULT_HOST;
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

export function getDbPath(overridePath?: string): string {
  const explicit =
    cleanString(overridePath) ?? cleanString(process.env.DEUXCER_DB_PATH);
  if (explicit) {
    if (explicit === ":memory:" || explicit.startsWith("file::memory:")) {
      return explicit;
    }
    return path.resolve(explicit);
  }
  return path.join(findProjectRoot(), "data", "deuxcer.db");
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

export function redactLocalPathHint(folderPath: string | null): string | null {
  const cleaned = cleanString(folderPath);
  if (!cleaned) {
    return null;
  }
  const normalized = cleaned.replace(/\\/g, "/").replace(/\/+$/, "");
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length <= 2) {
    return parts.join("/");
  }
  return `…/${parts.slice(-2).join("/")}`;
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

export function readLocalConfigFile(configPath: string): LocalConfigFile {
  try {
    if (!fs.existsSync(configPath)) {
      return {};
    }
    const raw = fs.readFileSync(configPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }

    const out: LocalConfigFile = {};
    if (typeof parsed.localFolderPath === "string") {
      out.localFolderPath = parsed.localFolderPath;
    }
    if (typeof parsed.gdriveFolderUrl === "string") {
      out.gdriveFolderUrl = parsed.gdriveFolderUrl;
    }
    if (isDefaultSyncSource(parsed.defaultSyncSource)) {
      out.defaultSyncSource = parsed.defaultSyncSource;
    }
    if (typeof parsed.updatedAt === "string") {
      out.updatedAt = parsed.updatedAt;
    }
    return out;
  } catch {
    return {};
  }
}

export function writeLocalConfigFile(
  configPath: string,
  data: LocalConfigFile,
): void {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmpPath, configPath);
  try {
    fs.chmodSync(configPath, 0o600);
  } catch {
    // Windows ACLs may ignore POSIX chmod; safe to continue.
  }
}

function isConfigWritable(configPath: string): boolean {
  try {
    const dir = path.dirname(configPath);
    if (fs.existsSync(configPath)) {
      fs.accessSync(configPath, fs.constants.W_OK);
      return true;
    }
    if (fs.existsSync(dir)) {
      fs.accessSync(dir, fs.constants.W_OK);
      return true;
    }
    return true;
  } catch {
    return false;
  }
}

export function getEffectiveConfig(overridePath?: string): EffectiveConfig {
  const configPath = getConfigPath(overridePath);
  const local = readLocalConfigFile(configPath);

  const fileFolder = cleanString(local.localFolderPath);
  const envFolder = cleanString(process.env.DEUXCER_LOCAL_FOLDER);
  const localFolderPath = fileFolder ?? envFolder;
  const localFolderSource: "file" | "env" | "none" = fileFolder
    ? "file"
    : envFolder
      ? "env"
      : "none";

  const fileGdrive = cleanString(local.gdriveFolderUrl);
  const envGdrive = cleanString(process.env.DEUXCER_GDRIVE_FOLDER_URL);
  const gdriveFolderUrl = fileGdrive ?? envGdrive;
  const gdriveUrlSource: "file" | "env" | "none" = fileGdrive
    ? "file"
    : envGdrive
      ? "env"
      : "none";

  const defaultSyncSource: DefaultSyncSource = isDefaultSyncSource(
    local.defaultSyncSource,
  )
    ? local.defaultSyncSource
    : "auto";

  return {
    localFolderPath,
    localFolderSource,
    gdriveFolderUrl,
    gdriveUrlSource,
    defaultSyncSource,
    configPath,
    configWritable: isConfigWritable(configPath),
  };
}

export function getPublicConfigState(
  overridePath?: string,
  stats?: PublicConfigStats,
): ConfigPublicState {
  const eff = getEffectiveConfig(overridePath);
  return {
    localFolderConfigured: Boolean(eff.localFolderPath),
    localFolderHint: redactLocalPathHint(eff.localFolderPath),
    localFolderSource: eff.localFolderSource,
    gdriveFolderConfigured: Boolean(eff.gdriveFolderUrl),
    gdriveFolderHint: redactGdriveUrlHint(eff.gdriveFolderUrl),
    gdriveUrlSource: eff.gdriveUrlSource,
    defaultSyncSource: eff.defaultSyncSource,
    configWritable: eff.configWritable,
    entryCount: stats?.entryCount ?? 0,
    dayCount: stats?.dayCount ?? 0,
    moodCount: stats?.moodCount ?? 0,
    unmappedMoodCount: stats?.unmappedMoodCount ?? 0,
    activityCount: stats?.activityCount ?? 0,
    scaleCount: stats?.scaleCount ?? 0,
    lastImportAt: stats?.lastImportAt ?? null,
    lastImportStatus: stats?.lastImportStatus ?? null,
  };
}

export function saveLocalConfig(
  overridePath: string | undefined,
  patch: ConfigSourcesUpdateRequest,
  stats?: PublicConfigStats,
): ConfigPublicState {
  const configPath = getConfigPath(overridePath);
  const existing = readLocalConfigFile(configPath);
  const next: LocalConfigFile = { ...existing };

  if (patch.localFolderPath !== undefined) {
    if (patch.localFolderPath === null || patch.localFolderPath.trim() === "") {
      delete next.localFolderPath;
    } else {
      const trimmed = patch.localFolderPath.trim();
      if (/[\r\n\0]/.test(trimmed)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid local folder path",
            "Local folder path must not contain line breaks or null bytes.",
          ),
        );
      }
      next.localFolderPath = trimmed;
    }
  }

  if (patch.gdriveFolderUrl !== undefined) {
    if (patch.gdriveFolderUrl === null || patch.gdriveFolderUrl.trim() === "") {
      delete next.gdriveFolderUrl;
    } else {
      const trimmed = patch.gdriveFolderUrl.trim();
      if (!/^https:\/\/drive\.google\.com\//i.test(trimmed)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid Google Drive folder URL",
            "Google Drive folder URL must start with https://drive.google.com/.",
            [
              "Copy the shareable link of your Daylio exports folder from Google Drive.",
              "Ensure the folder is shared with link access ('Anyone with the link can view').",
            ],
          ),
        );
      }
      if (!extractGdriveFolderId(trimmed)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Missing Google Drive folder ID",
            "Could not extract a folder ID from the provided Google Drive URL.",
            ["Use a URL shaped like https://drive.google.com/drive/folders/<FOLDER_ID>."],
          ),
        );
      }
      next.gdriveFolderUrl = trimmed;
    }
  }

  if (patch.defaultSyncSource !== undefined) {
    if (!isDefaultSyncSource(patch.defaultSyncSource)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid default sync source",
          `defaultSyncSource must be one of: ${SYNC_SOURCES.join(", ")}.`,
        ),
      );
    }
    next.defaultSyncSource = patch.defaultSyncSource;
  }

  next.updatedAt = new Date().toISOString();
  writeLocalConfigFile(configPath, next);
  return getPublicConfigState(overridePath, stats);
}

export function deleteLocalConfig(
  overridePath?: string,
  stats?: PublicConfigStats,
): ConfigPublicState {
  const configPath = getConfigPath(overridePath);
  if (fs.existsSync(configPath)) {
    fs.unlinkSync(configPath);
  }
  return getPublicConfigState(overridePath, stats);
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
