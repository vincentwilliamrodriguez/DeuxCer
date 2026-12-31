import crypto from "node:crypto";
import type { CloudSyncManifest } from "../../../shared/types.js";
import type { AuthDb } from "../auth/authDb.js";
import {
  GoogleTokenRevokedError,
  hasDriveAppDataScope,
  refreshGoogleAccessToken,
} from "../auth/googleOAuth.js";
import {
  type GoogleOAuthConfig,
  HttpDomainError,
  makeReauthRequiredError,
} from "../config.js";

export const DRIVE_BACKUP_FILENAME = "deuxcer-backup.db.gz";
export const DRIVE_PREV_BACKUP_FILENAME = "deuxcer-backup-prev.db.gz";
export const DRIVE_MANIFEST_FILENAME = "deuxcer-manifest.json";

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files";
const REQUEST_TIMEOUT_MS = 30_000;

export interface DriveFileMeta {
  id: string;
  name: string;
  modifiedTime: string | null;
  size: number | null;
}

export interface RemoteManifestRecord {
  fileId: string;
  manifest: CloudSyncManifest;
  modifiedTime: string | null;
}

export interface RemoteBackupDownload {
  fileId: string;
  data: Buffer;
  modifiedTime: string | null;
}

export interface RemoteUploadResult {
  backupFileId: string;
  manifestFileId: string;
  modifiedTime: string;
}

export interface DriveAppDataClient {
  readManifest: (userId: string) => Promise<RemoteManifestRecord | null>;
  downloadBackupGz: (userId: string) => Promise<RemoteBackupDownload | null>;
  uploadBackupAndManifest: (
    userId: string,
    backupGz: Buffer,
    manifest: CloudSyncManifest,
  ) => Promise<RemoteUploadResult>;
  downloadPrevBackupGz?: (
    userId: string,
  ) => Promise<RemoteBackupDownload | null>;
  uploadPrevBackupGz?: (
    userId: string,
    backupGz: Buffer,
  ) => Promise<{ fileId: string; modifiedTime: string }>;
  getPrevBackupMeta?: (
    userId: string,
  ) => Promise<DriveFileMeta | null>;
}

export interface CreateDriveAppDataClientOptions {
  authDb: AuthDb;
  oauthConfig: GoogleOAuthConfig;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function isValidManifest(value: unknown): value is CloudSyncManifest {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (
    v.version === 1 &&
    typeof v.revision === "number" &&
    Number.isInteger(v.revision) &&
    v.revision >= 0 &&
    typeof v.sha256 === "string" &&
    v.sha256.length >= 32 &&
    typeof v.sizeBytes === "number" &&
    typeof v.entryCount === "number" &&
    typeof v.updatedAt === "string" &&
    typeof v.schemaVersion === "string"
  );
}

export function createDriveAppDataClient(
  options: CreateDriveAppDataClientOptions,
): DriveAppDataClient {
  const { authDb, oauthConfig } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const nowFn = options.now ?? (() => new Date());

  async function getValidAccessToken(
    userId: string,
    forceRefresh = false,
  ): Promise<string> {
    const tokens = authDb.getDecryptedTokens(userId);
    if (!tokens) {
      throw new HttpDomainError(makeReauthRequiredError());
    }
    if (!hasDriveAppDataScope(tokens.tokenScopes)) {
      const msg =
        "Google Drive App Backup permission (drive.appdata) was not granted. Please reconnect Google and allow app-data backup access.";
      authDb.updateSyncState(userId, {
        status: "reauth_required",
        lastError: msg,
      });
      throw new HttpDomainError(makeReauthRequiredError(msg));
    }

    const nowMs = nowFn().getTime();
    const expMs = tokens.accessTokenExpiresAt
      ? Date.parse(tokens.accessTokenExpiresAt)
      : NaN;
    const isFresh =
      !forceRefresh &&
      Boolean(tokens.accessToken) &&
      (!Number.isFinite(expMs) || expMs - nowMs > 60_000);

    if (isFresh && tokens.accessToken) {
      return tokens.accessToken;
    }

    if (!tokens.refreshToken) {
      authDb.updateSyncState(userId, {
        status: "reauth_required",
        lastError: "Missing Google refresh token. Please sign in again.",
      });
      throw new HttpDomainError(makeReauthRequiredError());
    }

    if (!oauthConfig.clientId || !oauthConfig.clientSecret) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google OAuth not configured",
        message: "Server is missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.",
        steps: ["Configure Google OAuth credentials in the server environment."],
        httpStatusHint: 503,
      });
    }

    try {
      const refreshed = await refreshGoogleAccessToken({
        refreshToken: tokens.refreshToken,
        clientId: oauthConfig.clientId,
        clientSecret: oauthConfig.clientSecret,
        fetchImpl: fetchFn,
      });
      const nextExpiry = new Date(
        nowFn().getTime() + refreshed.expiresIn * 1000,
      ).toISOString();
      authDb.updateUserTokens(userId, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? tokens.refreshToken,
        accessTokenExpiresAt: nextExpiry,
        tokenScopes: refreshed.scope || tokens.tokenScopes,
      });
      return refreshed.accessToken;
    } catch (err) {
      if (err instanceof GoogleTokenRevokedError) {
        authDb.updateUserTokens(userId, {
          accessToken: null,
          refreshToken: null,
          accessTokenExpiresAt: null,
        });
        authDb.updateSyncState(userId, {
          status: "reauth_required",
          lastError: err.message,
        });
        throw new HttpDomainError(makeReauthRequiredError(err.message));
      }
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google token refresh failed",
        message: err instanceof Error ? err.message : String(err),
        steps: ["Retry syncing in a moment, or sign in with Google again."],
        httpStatusHint: 502,
      });
    }
  }

  async function driveFetch(
    userId: string,
    url: string,
    init: RequestInit,
  ): Promise<Response> {
    let token = await getValidAccessToken(userId, false);
    const send = (accessToken: string) =>
      fetchFn(url, {
        ...init,
        headers: {
          ...init.headers,
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

    let res = await send(token);
    if (res.status === 401) {
      token = await getValidAccessToken(userId, true);
      res = await send(token);
      if (res.status === 401) {
        authDb.updateSyncState(userId, {
          status: "reauth_required",
          lastError: "Google Drive rejected authorization (HTTP 401).",
        });
        throw new HttpDomainError(makeReauthRequiredError());
      }
    }
    if (res.status === 403) {
      const detail = await res.clone().text().catch(() => "");
      if (
        /insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient authentication scopes/i.test(
          detail,
        )
      ) {
        const msg =
          "Google Drive App Backup permission (drive.appdata) was not granted. Please reconnect Google and allow app-data backup access.";
        authDb.updateSyncState(userId, {
          status: "reauth_required",
          lastError: msg,
        });
        throw new HttpDomainError(makeReauthRequiredError(msg));
      }
    }
    return res;
  }

  async function findFileByName(
    userId: string,
    filename: string,
  ): Promise<DriveFileMeta | null> {
    const escaped = filename.replace(/'/g, "\\'");
    const params = new URLSearchParams({
      spaces: "appDataFolder",
      q: `name = '${escaped}' and trashed = false`,
      fields: "files(id,name,modifiedTime,size)",
      orderBy: "modifiedTime desc",
      pageSize: "5",
    });

    const res = await driveFetch(userId, `${DRIVE_FILES_URL}?${params.toString()}`, {
      method: "GET",
      headers: { Accept: "application/json" },
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google Drive app backup lookup failed",
        message: `Google Drive returned HTTP ${res.status} while checking appDataFolder.`,
        steps: ["Retry in a moment or check your Google account connection."],
        httpStatusHint: 502,
        details: detail.slice(0, 300),
      });
    }

    const body = (await res.json()) as {
      files?: Array<{
        id?: string;
        name?: string;
        modifiedTime?: string;
        size?: string;
      }>;
    };
    const first = body.files?.[0];
    if (!first?.id) return null;
    const parsedSize = first.size ? Number.parseInt(first.size, 10) : null;
    return {
      id: first.id,
      name: first.name ?? filename,
      modifiedTime: first.modifiedTime ?? null,
      size: parsedSize !== null && Number.isFinite(parsedSize) ? parsedSize : null,
    };
  }

  async function uploadSingleFile(
    userId: string,
    filename: string,
    mimeType: string,
    content: Buffer,
  ): Promise<{ id: string; modifiedTime: string }> {
    const existing = await findFileByName(userId, filename);
    if (existing) {
      const url = `${DRIVE_UPLOAD_URL}/${encodeURIComponent(existing.id)}?uploadType=media&fields=id,modifiedTime`;
      const res = await driveFetch(userId, url, {
        method: "PATCH",
        headers: {
          "Content-Type": mimeType,
          Accept: "application/json",
        },
        body: new Uint8Array(content),
      });
      if (!res.ok) {
        const detail = await res.text().catch(() => "");
        throw new HttpDomainError({
          code: "SOURCE_UNREACHABLE",
          title: "Google Drive backup upload failed",
          message: `Failed updating ${filename} (HTTP ${res.status}).`,
          steps: ["Retry Cloud Backup in Settings -> Sync & Account."],
          httpStatusHint: 502,
          details: detail.slice(0, 300),
        });
      }
      const data = (await res.json()) as { id?: string; modifiedTime?: string };
      return {
        id: data.id ?? existing.id,
        modifiedTime: data.modifiedTime ?? nowFn().toISOString(),
      };
    }

    const boundary = `deuxcer_mp_${crypto.randomBytes(12).toString("hex")}`;
    const metadataJson = JSON.stringify({
      name: filename,
      parents: ["appDataFolder"],
    });
    const preamble = Buffer.from(
      `--${boundary}\r\n` +
        `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
        `${metadataJson}\r\n` +
        `--${boundary}\r\n` +
        `Content-Type: ${mimeType}\r\n\r\n`,
      "utf8",
    );
    const epilogue = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const multipartBody = Buffer.concat([preamble, content, epilogue]);

    const url = `${DRIVE_UPLOAD_URL}?uploadType=multipart&fields=id,modifiedTime`;
    const res = await driveFetch(userId, url, {
      method: "POST",
      headers: {
        "Content-Type": `multipart/related; boundary=${boundary}`,
        Accept: "application/json",
      },
      body: new Uint8Array(multipartBody),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google Drive backup creation failed",
        message: `Failed creating ${filename} in appDataFolder (HTTP ${res.status}).`,
        steps: ["Retry Cloud Backup in Settings -> Sync & Account."],
        httpStatusHint: 502,
        details: detail.slice(0, 300),
      });
    }

    const data = (await res.json()) as { id?: string; modifiedTime?: string };
    if (!data.id) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Unexpected Drive response",
        message: `Google Drive did not return a file ID for ${filename}.`,
        steps: ["Retry Cloud Backup."],
        httpStatusHint: 502,
      });
    }
    return {
      id: data.id,
      modifiedTime: data.modifiedTime ?? nowFn().toISOString(),
    };
  }

  async function readManifest(
    userId: string,
  ): Promise<RemoteManifestRecord | null> {
    const meta = await findFileByName(userId, DRIVE_MANIFEST_FILENAME);
    if (!meta) return null;

    const res = await driveFetch(
      userId,
      `${DRIVE_FILES_URL}/${encodeURIComponent(meta.id)}?alt=media`,
      { method: "GET" },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Failed to read cloud manifest",
        message: `Google Drive returned HTTP ${res.status} reading ${DRIVE_MANIFEST_FILENAME}.`,
        steps: ["Retry syncing in a moment."],
        httpStatusHint: 502,
      });
    }

    const parsed = (await res.json().catch(() => null)) as unknown;
    if (!isValidManifest(parsed)) {
      return null;
    }

    return {
      fileId: meta.id,
      manifest: parsed,
      modifiedTime: meta.modifiedTime ?? parsed.updatedAt,
    };
  }

  async function downloadBackupGz(
    userId: string,
  ): Promise<RemoteBackupDownload | null> {
    const meta = await findFileByName(userId, DRIVE_BACKUP_FILENAME);
    if (!meta) return null;

    const res = await driveFetch(
      userId,
      `${DRIVE_FILES_URL}/${encodeURIComponent(meta.id)}?alt=media`,
      { method: "GET" },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Failed to download cloud backup",
        message: `Google Drive returned HTTP ${res.status} downloading ${DRIVE_BACKUP_FILENAME}.`,
        steps: ["Retry restoring from Cloud Backup."],
        httpStatusHint: 502,
      });
    }

    const arrBuf = await res.arrayBuffer();
    return {
      fileId: meta.id,
      data: Buffer.from(arrBuf),
      modifiedTime: meta.modifiedTime,
    };
  }

  async function uploadBackupAndManifest(
    userId: string,
    backupGz: Buffer,
    manifest: CloudSyncManifest,
  ): Promise<RemoteUploadResult> {
    // Upload binary backup FIRST, then manifest SECOND as the atomic commit marker.
    const backupRes = await uploadSingleFile(
      userId,
      DRIVE_BACKUP_FILENAME,
      "application/gzip",
      backupGz,
    );
    const manifestBuf = Buffer.from(
      `${JSON.stringify(manifest, null, 2)}\n`,
      "utf8",
    );
    const manifestRes = await uploadSingleFile(
      userId,
      DRIVE_MANIFEST_FILENAME,
      "application/json",
      manifestBuf,
    );
    return {
      backupFileId: backupRes.id,
      manifestFileId: manifestRes.id,
      modifiedTime: manifestRes.modifiedTime,
    };
  }

  async function downloadPrevBackupGz(
    userId: string,
  ): Promise<RemoteBackupDownload | null> {
    const meta = await findFileByName(userId, DRIVE_PREV_BACKUP_FILENAME);
    if (!meta) return null;

    const res = await driveFetch(
      userId,
      `${DRIVE_FILES_URL}/${encodeURIComponent(meta.id)}?alt=media`,
      { method: "GET" },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Failed to download previous snapshot",
        message: `Google Drive returned HTTP ${res.status} downloading ${DRIVE_PREV_BACKUP_FILENAME}.`,
        steps: ["Retry recovering the previous snapshot in Settings -> Sync & Account."],
        httpStatusHint: 502,
      });
    }

    const arrBuf = await res.arrayBuffer();
    return {
      fileId: meta.id,
      data: Buffer.from(arrBuf),
      modifiedTime: meta.modifiedTime,
    };
  }

  async function uploadPrevBackupGz(
    userId: string,
    backupGz: Buffer,
  ): Promise<{ fileId: string; modifiedTime: string }> {
    const res = await uploadSingleFile(
      userId,
      DRIVE_PREV_BACKUP_FILENAME,
      "application/gzip",
      backupGz,
    );
    return {
      fileId: res.id,
      modifiedTime: res.modifiedTime,
    };
  }

  async function getPrevBackupMeta(
    userId: string,
  ): Promise<DriveFileMeta | null> {
    return findFileByName(userId, DRIVE_PREV_BACKUP_FILENAME);
  }

  return {
    readManifest,
    downloadBackupGz,
    uploadBackupAndManifest,
    downloadPrevBackupGz,
    uploadPrevBackupGz,
    getPrevBackupMeta,
  };
}
