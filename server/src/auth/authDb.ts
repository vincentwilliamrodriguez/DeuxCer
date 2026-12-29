import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  AuthUser,
  CloudSyncConflictInfo,
  CloudSyncState,
  CloudSyncStatus,
} from "../../../shared/types.js";
import { openDatabase, withTransaction } from "../db/connection.js";
import {
  decryptSecret,
  encryptSecret,
  generateRandomToken,
  hashSessionToken,
} from "./crypto.js";
import { hasDriveAppDataScope } from "./googleOAuth.js";

const AUTH_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT UNIQUE NOT NULL,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  avatar_url TEXT,
  encrypted_refresh_token TEXT,
  encrypted_access_token TEXT,
  access_token_expires_at TEXT,
  token_scopes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT NOT NULL,
  return_to TEXT NOT NULL DEFAULT '/',
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_states_expires ON oauth_states(expires_at);

CREATE TABLE IF NOT EXISTS local_handoff_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_handoff_expires ON local_handoff_tokens(expires_at);

CREATE TABLE IF NOT EXISTS user_sync_state (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'idle',
  dirty INTEGER NOT NULL DEFAULT 0 CHECK(dirty IN (0, 1)),
  local_revision INTEGER NOT NULL DEFAULT 0,
  base_remote_revision INTEGER NOT NULL DEFAULT 0,
  remote_revision INTEGER,
  remote_sha256 TEXT,
  remote_modified_at TEXT,
  remote_size_bytes INTEGER,
  remote_entry_count INTEGER,
  last_synced_at TEXT,
  last_pulled_at TEXT,
  last_pushed_at TEXT,
  conflict_json TEXT,
  last_error TEXT,
  updated_at TEXT NOT NULL
);
`;

export interface StoredUserRow {
  id: string;
  google_sub: string;
  email: string;
  name: string;
  avatar_url: string | null;
  encrypted_refresh_token: string | null;
  encrypted_access_token: string | null;
  access_token_expires_at: string | null;
  token_scopes: string;
  created_at: string;
  updated_at: string;
  last_login_at: string;
}

export interface StoredSyncStateRow {
  user_id: string;
  status: CloudSyncStatus;
  dirty: number;
  local_revision: number;
  base_remote_revision: number;
  remote_revision: number | null;
  remote_sha256: string | null;
  remote_modified_at: string | null;
  remote_size_bytes: number | null;
  remote_entry_count: number | null;
  last_synced_at: string | null;
  last_pulled_at: string | null;
  last_pushed_at: string | null;
  conflict_json: string | null;
  last_error: string | null;
  updated_at: string;
}

export interface UpsertGoogleUserInput {
  googleSub: string;
  email: string;
  name: string;
  avatarUrl?: string | null;
  accessToken?: string | null;
  refreshToken?: string | null;
  accessTokenExpiresAt?: string | null;
  tokenScopes?: string;
}

export interface DecryptedUserTokens {
  accessToken: string | null;
  refreshToken: string | null;
  accessTokenExpiresAt: string | null;
  tokenScopes: string;
}

export interface SyncStatePatch {
  status?: CloudSyncStatus;
  dirty?: boolean;
  localRevision?: number;
  baseRemoteRevision?: number;
  remoteRevision?: number | null;
  remoteSha256?: string | null;
  remoteModifiedAt?: string | null;
  remoteSizeBytes?: number | null;
  remoteEntryCount?: number | null;
  lastSyncedAt?: string | null;
  lastPulledAt?: string | null;
  lastPushedAt?: string | null;
  conflict?: CloudSyncConflictInfo | null;
  lastError?: string | null;
}

function rowToAuthUser(row: StoredUserRow): AuthUser {
  return {
    id: row.id,
    googleSub: row.google_sub,
    email: row.email,
    name: row.name,
    avatarUrl: row.avatar_url ?? null,
  };
}

function parseConflictJson(raw: string | null): CloudSyncConflictInfo | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as CloudSyncConflictInfo;
    if (parsed && typeof parsed === "object" && typeof parsed.reason === "string") {
      return parsed;
    }
  } catch {
    // Ignore malformed conflict JSON.
  }
  return null;
}

export class AuthDb {
  public readonly db: DatabaseSync;
  private readonly encryptionKey: Buffer;
  private readonly now: () => Date;

  constructor(
    dbPath: string,
    encryptionKey: Buffer,
    now: () => Date = () => new Date(),
  ) {
    this.db = openDatabase(dbPath);
    this.db.exec(AUTH_SCHEMA_SQL);
    this.encryptionKey = encryptionKey;
    this.now = now;
  }

  public close(): void {
    this.db.close();
  }

  public upsertGoogleUser(input: UpsertGoogleUserInput): AuthUser {
    const ts = this.now().toISOString();
    const existing = this.db
      .prepare("SELECT * FROM users WHERE google_sub = ?")
      .get(input.googleSub) as StoredUserRow | undefined;

    const encAccess =
      input.accessToken !== undefined
        ? input.accessToken
          ? encryptSecret(input.accessToken, this.encryptionKey)
          : null
        : (existing?.encrypted_access_token ?? null);

    // Preserve prior refresh token if Google omits refresh_token on subsequent logins
    const encRefresh =
      input.refreshToken && input.refreshToken.trim().length > 0
        ? encryptSecret(input.refreshToken, this.encryptionKey)
        : (existing?.encrypted_refresh_token ?? null);

    const expiresAt =
      input.accessTokenExpiresAt !== undefined
        ? input.accessTokenExpiresAt
        : (existing?.access_token_expires_at ?? null);

    const scopes =
      input.tokenScopes !== undefined
        ? input.tokenScopes
        : (existing?.token_scopes ?? "");

    if (existing) {
      this.db
        .prepare(
          `UPDATE users
           SET email = ?, name = ?, avatar_url = ?,
               encrypted_refresh_token = ?, encrypted_access_token = ?,
               access_token_expires_at = ?, token_scopes = ?,
               updated_at = ?, last_login_at = ?
           WHERE id = ?`,
        )
        .run(
          input.email,
          input.name,
          input.avatarUrl ?? existing.avatar_url ?? null,
          encRefresh,
          encAccess,
          expiresAt,
          scopes,
          ts,
          ts,
          existing.id,
        );
      this.ensureSyncStateRow(existing.id);
      return this.getUserById(existing.id)!;
    }

    const userId = crypto.randomUUID();
    withTransaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO users (
             id, google_sub, email, name, avatar_url,
             encrypted_refresh_token, encrypted_access_token,
             access_token_expires_at, token_scopes,
             created_at, updated_at, last_login_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          userId,
          input.googleSub,
          input.email,
          input.name,
          input.avatarUrl ?? null,
          encRefresh,
          encAccess,
          expiresAt,
          scopes,
          ts,
          ts,
          ts,
        );
      this.ensureSyncStateRow(userId);
    });
    return this.getUserById(userId)!;
  }

  public getUserRowById(userId: string): StoredUserRow | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE id = ?")
      .get(userId) as StoredUserRow | undefined;
    return row ?? null;
  }

  public getUserById(userId: string): AuthUser | null {
    const row = this.getUserRowById(userId);
    return row ? rowToAuthUser(row) : null;
  }

  public getUserByGoogleSub(googleSub: string): AuthUser | null {
    const row = this.db
      .prepare("SELECT * FROM users WHERE google_sub = ?")
      .get(googleSub) as StoredUserRow | undefined;
    return row ? rowToAuthUser(row) : null;
  }

  public getDecryptedTokens(userId: string): DecryptedUserTokens | null {
    const row = this.getUserRowById(userId);
    if (!row) return null;
    let accessToken: string | null = null;
    let refreshToken: string | null = null;
    if (row.encrypted_access_token) {
      try {
        accessToken = decryptSecret(row.encrypted_access_token, this.encryptionKey);
      } catch {
        accessToken = null;
      }
    }
    if (row.encrypted_refresh_token) {
      try {
        refreshToken = decryptSecret(
          row.encrypted_refresh_token,
          this.encryptionKey,
        );
      } catch {
        refreshToken = null;
      }
    }
    return {
      accessToken,
      refreshToken,
      accessTokenExpiresAt: row.access_token_expires_at ?? null,
      tokenScopes: row.token_scopes ?? "",
    };
  }

  public updateUserTokens(
    userId: string,
    patch: {
      accessToken?: string | null;
      refreshToken?: string | null;
      accessTokenExpiresAt?: string | null;
      tokenScopes?: string;
    },
  ): void {
    const existing = this.getUserRowById(userId);
    if (!existing) return;
    const ts = this.now().toISOString();
    const encAccess =
      patch.accessToken !== undefined
        ? patch.accessToken
          ? encryptSecret(patch.accessToken, this.encryptionKey)
          : null
        : existing.encrypted_access_token;
    const encRefresh =
      patch.refreshToken !== undefined
        ? patch.refreshToken
          ? encryptSecret(patch.refreshToken, this.encryptionKey)
          : null
        : existing.encrypted_refresh_token;
    const expiresAt =
      patch.accessTokenExpiresAt !== undefined
        ? patch.accessTokenExpiresAt
        : existing.access_token_expires_at;
    const scopes =
      patch.tokenScopes !== undefined ? patch.tokenScopes : existing.token_scopes;

    this.db
      .prepare(
        `UPDATE users
         SET encrypted_access_token = ?, encrypted_refresh_token = ?,
             access_token_expires_at = ?, token_scopes = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(encAccess, encRefresh, expiresAt, scopes, ts, userId);
  }

  public createSession(
    userId: string,
    ttlSeconds = 30 * 24 * 60 * 60,
  ): { sessionId: string; rawToken: string; expiresAt: string } {
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(
      nowDate.getTime() + ttlSeconds * 1000,
    ).toISOString();
    const sessionId = crypto.randomUUID();
    const rawToken = generateRandomToken(32);
    const tokenHash = hashSessionToken(rawToken);

    this.db
      .prepare(
        `INSERT INTO sessions (id, user_id, token_hash, expires_at, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(sessionId, userId, tokenHash, expiresAt, createdAt, createdAt);

    return { sessionId, rawToken, expiresAt };
  }

  public findSessionUser(
    rawToken: string,
  ): { sessionId: string; user: AuthUser } | null {
    if (!rawToken || rawToken.length < 16) {
      return null;
    }
    const tokenHash = hashSessionToken(rawToken);
    const nowIso = this.now().toISOString();
    const row = this.db
      .prepare(
        `SELECT s.id AS session_id, s.expires_at, u.*
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as (StoredUserRow & { session_id: string; expires_at: string }) | undefined;

    if (!row) {
      return null;
    }
    if (row.expires_at <= nowIso) {
      this.db.prepare("DELETE FROM sessions WHERE id = ?").run(row.session_id);
      return null;
    }

    this.db
      .prepare("UPDATE sessions SET last_seen_at = ? WHERE id = ?")
      .run(nowIso, row.session_id);

    return {
      sessionId: row.session_id,
      user: rowToAuthUser(row),
    };
  }

  public createLocalHandoffToken(
    userId: string,
    ttlSeconds = 120,
  ): { rawToken: string; expiresAt: string } {
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(
      nowDate.getTime() + ttlSeconds * 1000,
    ).toISOString();
    const rawToken = generateRandomToken(32);
    const tokenHash = hashSessionToken(rawToken);

    this.db
      .prepare("DELETE FROM local_handoff_tokens WHERE expires_at <= ?")
      .run(createdAt);
    this.db
      .prepare(
        `INSERT INTO local_handoff_tokens (token_hash, user_id, expires_at, created_at)
         VALUES (?, ?, ?, ?)`,
      )
      .run(tokenHash, userId, expiresAt, createdAt);

    return { rawToken, expiresAt };
  }

  public consumeLocalHandoffToken(rawToken: string): AuthUser | null {
    if (!rawToken || rawToken.length < 16) {
      return null;
    }
    const tokenHash = hashSessionToken(rawToken);
    const nowIso = this.now().toISOString();

    const userId = withTransaction(this.db, () => {
      this.db
        .prepare("DELETE FROM local_handoff_tokens WHERE expires_at <= ?")
        .run(nowIso);
      const row = this.db
        .prepare(
          "SELECT user_id FROM local_handoff_tokens WHERE token_hash = ?",
        )
        .get(tokenHash) as { user_id: string } | undefined;
      if (!row) {
        return null;
      }
      this.db
        .prepare("DELETE FROM local_handoff_tokens WHERE token_hash = ?")
        .run(tokenHash);
      return row.user_id;
    });

    return userId ? this.getUserById(userId) : null;
  }

  public deleteSessionByToken(rawToken: string): void {
    if (!rawToken) return;
    const tokenHash = hashSessionToken(rawToken);
    this.db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }

  public deleteExpiredSessions(): void {
    const nowIso = this.now().toISOString();
    this.db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(nowIso);
  }

  public createOAuthState(
    codeVerifier: string,
    returnTo = "/",
    ttlSeconds = 10 * 60,
  ): string {
    const nowDate = this.now();
    const createdAt = nowDate.toISOString();
    const expiresAt = new Date(
      nowDate.getTime() + ttlSeconds * 1000,
    ).toISOString();
    const state = generateRandomToken(24);

    // Opportunistic cleanup of expired OAuth states
    this.db
      .prepare("DELETE FROM oauth_states WHERE expires_at <= ?")
      .run(createdAt);

    this.db
      .prepare(
        `INSERT INTO oauth_states (state, code_verifier, return_to, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(state, codeVerifier, returnTo, expiresAt, createdAt);

    return state;
  }

  public consumeOAuthState(
    state: string,
  ): { codeVerifier: string; returnTo: string } | null {
    if (!state) return null;
    const nowIso = this.now().toISOString();
    return withTransaction(this.db, () => {
      const row = this.db
        .prepare(
          "SELECT state, code_verifier, return_to, expires_at FROM oauth_states WHERE state = ?",
        )
        .get(state) as
        | {
            state: string;
            code_verifier: string;
            return_to: string;
            expires_at: string;
          }
        | undefined;
      if (!row) return null;
      this.db.prepare("DELETE FROM oauth_states WHERE state = ?").run(state);
      if (row.expires_at <= nowIso) {
        return null;
      }
      return {
        codeVerifier: row.code_verifier,
        returnTo: row.return_to || "/",
      };
    });
  }

  public ensureSyncStateRow(userId: string): void {
    const ts = this.now().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO user_sync_state (
           user_id, status, dirty, local_revision, base_remote_revision, updated_at
         ) VALUES (?, 'idle', 0, 0, 0, ?)`,
      )
      .run(userId, ts);
  }

  public getSyncStateRow(userId: string): StoredSyncStateRow {
    this.ensureSyncStateRow(userId);
    const row = this.db
      .prepare("SELECT * FROM user_sync_state WHERE user_id = ?")
      .get(userId) as unknown as StoredSyncStateRow;
    return row;
  }

  public getCloudSyncState(userId: string, driveEnabled = true): CloudSyncState {
    const row = this.getSyncStateRow(userId);
    const tokens = this.getDecryptedTokens(userId);
    const hasTokens = Boolean(tokens?.refreshToken || tokens?.accessToken);
    const scopeGranted = hasDriveAppDataScope(tokens?.tokenScopes);
    const hasDriveAuth = hasTokens && scopeGranted;
    const enabled = driveEnabled && hasDriveAuth;
    const dirty = Number(row.dirty) === 1;
    let status: CloudSyncStatus = row.status;
    if (driveEnabled && hasTokens && !scopeGranted) {
      status = "reauth_required";
    } else if (!enabled && row.status === "idle") {
      status = "disabled";
    }

    return {
      status,
      enabled,
      dirty,
      pendingChanges: dirty,
      lastSyncedAt: row.last_synced_at ?? null,
      lastPulledAt: row.last_pulled_at ?? null,
      lastPushedAt: row.last_pushed_at ?? null,
      localRevision: Number(row.local_revision),
      remoteRevision:
        row.remote_revision !== null && row.remote_revision !== undefined
          ? Number(row.remote_revision)
          : null,
      remoteModifiedAt: row.remote_modified_at ?? null,
      remoteSizeBytes:
        row.remote_size_bytes !== null && row.remote_size_bytes !== undefined
          ? Number(row.remote_size_bytes)
          : null,
      conflict: parseConflictJson(row.conflict_json),
      lastError:
        row.last_error ??
        (driveEnabled && hasTokens && !scopeGranted
          ? "Google Drive App Backup permission was not granted during sign-in. Reconnect Google and allow app-data backup access."
          : null),
    };
  }

  public updateSyncState(
    userId: string,
    patch: SyncStatePatch,
    driveEnabled = true,
  ): CloudSyncState {
    this.ensureSyncStateRow(userId);
    const sets: string[] = [];
    const params: Array<string | number | null> = [];

    if (patch.status !== undefined) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.dirty !== undefined) {
      sets.push("dirty = ?");
      params.push(patch.dirty ? 1 : 0);
    }
    if (patch.localRevision !== undefined) {
      sets.push("local_revision = ?");
      params.push(patch.localRevision);
    }
    if (patch.baseRemoteRevision !== undefined) {
      sets.push("base_remote_revision = ?");
      params.push(patch.baseRemoteRevision);
    }
    if (patch.remoteRevision !== undefined) {
      sets.push("remote_revision = ?");
      params.push(patch.remoteRevision);
    }
    if (patch.remoteSha256 !== undefined) {
      sets.push("remote_sha256 = ?");
      params.push(patch.remoteSha256);
    }
    if (patch.remoteModifiedAt !== undefined) {
      sets.push("remote_modified_at = ?");
      params.push(patch.remoteModifiedAt);
    }
    if (patch.remoteSizeBytes !== undefined) {
      sets.push("remote_size_bytes = ?");
      params.push(patch.remoteSizeBytes);
    }
    if (patch.remoteEntryCount !== undefined) {
      sets.push("remote_entry_count = ?");
      params.push(patch.remoteEntryCount);
    }
    if (patch.lastSyncedAt !== undefined) {
      sets.push("last_synced_at = ?");
      params.push(patch.lastSyncedAt);
    }
    if (patch.lastPulledAt !== undefined) {
      sets.push("last_pulled_at = ?");
      params.push(patch.lastPulledAt);
    }
    if (patch.lastPushedAt !== undefined) {
      sets.push("last_pushed_at = ?");
      params.push(patch.lastPushedAt);
    }
    if (patch.conflict !== undefined) {
      sets.push("conflict_json = ?");
      params.push(patch.conflict ? JSON.stringify(patch.conflict) : null);
    }
    if (patch.lastError !== undefined) {
      sets.push("last_error = ?");
      params.push(patch.lastError);
    }

    sets.push("updated_at = ?");
    params.push(this.now().toISOString());
    params.push(userId);

    this.db
      .prepare(`UPDATE user_sync_state SET ${sets.join(", ")} WHERE user_id = ?`)
      .run(...params);

    return this.getCloudSyncState(userId, driveEnabled);
  }
}
