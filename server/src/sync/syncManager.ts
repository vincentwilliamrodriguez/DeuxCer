import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { CLOUD_SYNC_DEBOUNCE_MS } from "../../../shared/constants.js";
import { decideLwwSyncAction } from "../../../shared/lwwSync.js";
import type {
  CloudSyncActionResponse,
  CloudSyncConflictInfo,
  CloudSyncHeadResponse,
  CloudSyncManifest,
  CloudSyncSnapshotPushResponse,
  CloudSyncState,
} from "../../../shared/types.js";
import type { AuthDb } from "../auth/authDb.js";
import { hasDriveAppDataScope } from "../auth/googleOAuth.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
  readLegacyLocalGdriveUrl,
} from "../config.js";
import type { UserDbManager } from "../db/userDbManager.js";
import { getHealthEntryCount } from "../repositories/entriesRepository.js";
import {
  getStoredGdriveFolderUrl,
  setStoredGdriveFolderUrl,
} from "../repositories/settingsRepository.js";
import {
  copyAndValidateLegacyDbReadOnly,
  createCompressedSnapshot,
  validateAndExtractBackupBuffer,
} from "./dbSnapshot.js";
import type { DriveAppDataClient } from "./driveAppDataClient.js";

export interface SyncManagerOptions {
  authDb: AuthDb;
  userDbManager: UserDbManager;
  driveClient: DriveAppDataClient | null;
  debounceMs?: number;
  legacyDbPath?: string | null;
  legacyConfigPath?: string;
  allowLegacyClaim?: boolean;
  now?: () => Date;
}

export class SyncManager {
  private readonly authDb: AuthDb;
  private readonly userDbManager: UserDbManager;
  private readonly driveClient: DriveAppDataClient | null;
  private readonly debounceMs: number;
  private readonly legacyDbPath: string | null;
  private readonly legacyConfigPath?: string;
  private readonly allowLegacyClaim: boolean;
  private readonly now: () => Date;

  private readonly debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(options: SyncManagerOptions) {
    this.authDb = options.authDb;
    this.userDbManager = options.userDbManager;
    this.driveClient = options.driveClient;
    this.debounceMs = options.debounceMs ?? CLOUD_SYNC_DEBOUNCE_MS;
    this.legacyDbPath = options.legacyDbPath ?? null;
    this.legacyConfigPath = options.legacyConfigPath;
    this.allowLegacyClaim =
      options.allowLegacyClaim ?? !process.env.RAILWAY_ENVIRONMENT;
    this.now = options.now ?? (() => new Date());
  }

  public isDriveEnabled(): boolean {
    return this.driveClient !== null;
  }

  public getStatus(userId: string): CloudSyncState {
    return this.authDb.getCloudSyncState(userId, this.isDriveEnabled());
  }

  public isLegacyLocalDbAvailable(googleSub: string): boolean {
    if (!this.allowLegacyClaim || !this.legacyDbPath) {
      return false;
    }
    const resolvedLegacy = path.resolve(this.legacyDbPath);
    const resolvedTenant = path.resolve(this.userDbManager.getUserDbPath(googleSub));
    if (resolvedLegacy === resolvedTenant) {
      return false;
    }
    return fs.existsSync(resolvedLegacy);
  }

  public markDirty(userId: string, googleSub: string): void {
    const row = this.authDb.getSyncStateRow(userId);
    const nextLocalRev = Number(row.local_revision) + 1;
    const driveEnabled = this.isDriveEnabled();
    const tokens = this.authDb.getDecryptedTokens(userId);
    const canSync =
      driveEnabled &&
      Boolean(tokens?.refreshToken || tokens?.accessToken) &&
      hasDriveAppDataScope(tokens?.tokenScopes);

    const keepBlockingStatus =
      row.status === "conflict" || row.status === "reauth_required";

    this.authDb.updateSyncState(
      userId,
      {
        dirty: true,
        localRevision: nextLocalRev,
        ...(keepBlockingStatus
          ? {}
          : { status: canSync ? "dirty" : "disabled" }),
      },
      driveEnabled,
    );

    if (canSync && !keepBlockingStatus) {
      this.scheduleDebouncedPush(userId, googleSub);
    }
  }

  private scheduleDebouncedPush(userId: string, googleSub: string): void {
    const existing = this.debounceTimers.get(userId);
    if (existing) {
      clearTimeout(existing);
    }
    const timer = setTimeout(() => {
      this.debounceTimers.delete(userId);
      void this.push(userId, googleSub, { force: false }).catch(() => {
        // Errors are already recorded on user_sync_state.
      });
    }, this.debounceMs);
    if (typeof timer.unref === "function") {
      timer.unref();
    }
    this.debounceTimers.set(userId, timer);
  }

  private clearDebounceTimer(userId: string): void {
    const existing = this.debounceTimers.get(userId);
    if (existing) {
      clearTimeout(existing);
      this.debounceTimers.delete(userId);
    }
  }

  /**
   * Called right after a user signs in with Google.
   * Auto-pulls if Drive has a newer backup and local DB hasn't diverged;
   * surfaces a conflict if both sides diverged; pushes initial backup if only local exists.
   */
  public async onSignIn(
    userId: string,
    googleSub: string,
  ): Promise<CloudSyncState> {
    if (!this.driveClient) {
      return this.getStatus(userId);
    }
    const tokens = this.authDb.getDecryptedTokens(userId);
    if (!tokens?.accessToken && !tokens?.refreshToken) {
      return this.getStatus(userId);
    }
    if (!hasDriveAppDataScope(tokens.tokenScopes)) {
      return this.authDb.updateSyncState(
        userId,
        {
          status: "reauth_required",
          lastError:
            "Google Drive App Backup permission (drive.appdata) was not granted during sign-in. Click Reconnect Google and allow app-data backup access.",
        },
        true,
      );
    }

    return this.userDbManager.withUserLock(userId, async () => {
      const hadDbFileBefore = this.userDbManager.hasUserDbFile(googleSub);
      const row = this.authDb.getSyncStateRow(userId);

      // Clear stale reauth_required status after fresh sign-in
      if (row.status === "reauth_required") {
        this.authDb.updateSyncState(
          userId,
          { status: Number(row.dirty) === 1 ? "dirty" : "idle", lastError: null },
          true,
        );
      }

      try {
        const remote = await this.driveClient!.readManifest(userId);
        const tenant = this.userDbManager.getTenant(userId, googleSub);
        const localEntryCount = getHealthEntryCount(tenant.db);

        if (!remote) {
          // No cloud backup yet. If local has data or pending edits, back up immediately.
          if (localEntryCount > 0 || Number(row.dirty) === 1) {
            await this.pushUnlocked(userId, googleSub, { force: true });
          } else {
            this.authDb.updateSyncState(
              userId,
              {
                status: "idle",
                remoteRevision: null,
                remoteModifiedAt: null,
                remoteSizeBytes: null,
                conflict: null,
                lastError: null,
              },
              true,
            );
          }
          return this.getStatus(userId);
        }

        const remoteRev = remote.manifest.revision;
        const baseRev = Number(row.base_remote_revision);
        const isDirty = Number(row.dirty) === 1;

        const alreadyAtRemote =
          hadDbFileBefore &&
          baseRev === remoteRev &&
          Boolean(row.remote_sha256) &&
          row.remote_sha256 === remote.manifest.sha256;

        // Fresh empty local tenant OR clean local tenant behind/different from cloud -> auto-pull!
        const shouldAutoPull =
          !alreadyAtRemote &&
          (!hadDbFileBefore ||
            (!isDirty &&
              (remoteRev > baseRev ||
                baseRev === 0 ||
                (Boolean(row.remote_sha256) &&
                  row.remote_sha256 !== remote.manifest.sha256))));

        if (shouldAutoPull) {
          await this.pullUnlocked(userId, googleSub, remote);
          return this.getStatus(userId);
        }

        // Local has unsynced data AND cloud moved ahead (or cloud exists while local never synced)
        if (remoteRev > baseRev) {
          const conflict: CloudSyncConflictInfo = {
            localUpdatedAt: row.updated_at,
            remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
            localEntryCount,
            remoteEntryCount: remote.manifest.entryCount,
            remoteRevision: remoteRev,
            localBaseRevision: baseRev,
            reason:
              "Both this device and your Google Drive backup have newer changes.",
          };
          return this.authDb.updateSyncState(
            userId,
            {
              status: "conflict",
              remoteRevision: remoteRev,
              remoteSha256: remote.manifest.sha256,
              remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
              remoteSizeBytes: remote.manifest.sizeBytes,
              remoteEntryCount: remote.manifest.entryCount,
              conflict,
              lastError: null,
            },
            true,
          );
        }

        // Same base revision as cloud
        if (isDirty) {
          this.scheduleDebouncedPush(userId, googleSub);
          return this.authDb.updateSyncState(
            userId,
            {
              status: "dirty",
              remoteRevision: remoteRev,
              remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
              remoteSizeBytes: remote.manifest.sizeBytes,
              conflict: null,
              lastError: null,
            },
            true,
          );
        }

        return this.authDb.updateSyncState(
          userId,
          {
            status: "synced",
            remoteRevision: remoteRev,
            remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
            remoteSizeBytes: remote.manifest.sizeBytes,
            conflict: null,
            lastError: null,
          },
          true,
        );
      } catch (err) {
        const current = this.authDb.getSyncStateRow(userId);
        if (current.status === "reauth_required") {
          return this.getStatus(userId);
        }
        const msg = err instanceof Error ? err.message : String(err);
        return this.authDb.updateSyncState(
          userId,
          { status: "error", lastError: msg },
          true,
        );
      }
    });
  }

  public async push(
    userId: string,
    googleSub: string,
    options: { force?: boolean } = {},
  ): Promise<CloudSyncActionResponse> {
    this.clearDebounceTimer(userId);
    if (!this.driveClient) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Cloud backup unavailable",
          "Google Drive appDataFolder sync is not enabled on this server.",
        ),
      );
    }

    return this.userDbManager.withUserLock(userId, () =>
      this.pushUnlocked(userId, googleSub, options),
    );
  }

  private async pushUnlocked(
    userId: string,
    googleSub: string,
    options: { force?: boolean } = {},
  ): Promise<CloudSyncActionResponse> {
    const row = this.authDb.getSyncStateRow(userId);
    const tenant = this.userDbManager.getTenant(userId, googleSub);
    const localEntryCount = getHealthEntryCount(tenant.db);

    this.authDb.updateSyncState(
      userId,
      { status: "syncing", lastError: null },
      true,
    );

    try {
      const remote = await this.driveClient!.readManifest(userId);
      const baseRev = Number(row.base_remote_revision);
      const remoteRev = remote?.manifest.revision ?? 0;

      if (!options.force && remote && remoteRev > baseRev) {
        const conflict: CloudSyncConflictInfo = {
          localUpdatedAt: row.updated_at,
          remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
          localEntryCount,
          remoteEntryCount: remote.manifest.entryCount,
          remoteRevision: remoteRev,
          localBaseRevision: baseRev,
          reason:
            "Another device pushed a newer backup to Google Drive since your last sync.",
        };
        const syncState = this.authDb.updateSyncState(
          userId,
          {
            status: "conflict",
            remoteRevision: remoteRev,
            remoteSha256: remote.manifest.sha256,
            remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
            remoteSizeBytes: remote.manifest.sizeBytes,
            remoteEntryCount: remote.manifest.entryCount,
            conflict,
            lastError: null,
          },
          true,
        );
        return {
          action: options.force ? "resolve_keep_local" : "push",
          syncState,
          message:
            "Cloud backup conflict detected. Choose whether to use the cloud backup or overwrite it with local changes.",
        };
      }

      // Capture local_revision immediately before taking the snapshot so concurrent
      // edits that land while uploadBackupAndManifest is in flight are never lost.
      const preSnapRow = this.authDb.getSyncStateRow(userId);
      const preSnapLocalRev = Number(preSnapRow.local_revision);
      const snap = createCompressedSnapshot(tenant.db, this.now);
      const nextRev =
        Math.max(preSnapLocalRev, baseRev, remoteRev) + 1;

      const manifest: CloudSyncManifest = {
        version: 1,
        revision: nextRev,
        sha256: snap.sha256,
        sizeBytes: snap.sizeBytes,
        entryCount: snap.entryCount,
        updatedAt: snap.createdAt,
        schemaVersion: snap.schemaVersion,
      };

      await this.archiveDrivePrevBestEffort(userId, remote !== null);

      const uploaded = await this.driveClient!.uploadBackupAndManifest(
        userId,
        snap.gzBuffer,
        manifest,
      );

      const postUploadRow = this.authDb.getSyncStateRow(userId);
      const editedDuringUpload =
        Number(postUploadRow.local_revision) > preSnapLocalRev;

      const syncState = this.authDb.updateSyncState(
        userId,
        {
          status: editedDuringUpload ? "dirty" : "synced",
          dirty: editedDuringUpload,
          localRevision: editedDuringUpload
            ? Math.max(Number(postUploadRow.local_revision), nextRev + 1)
            : nextRev,
          baseRemoteRevision: nextRev,
          remoteRevision: nextRev,
          remoteSha256: snap.sha256,
          remoteModifiedAt: uploaded.modifiedTime,
          remoteSizeBytes: snap.sizeBytes,
          remoteEntryCount: snap.entryCount,
          lastPushedAt: snap.createdAt,
          lastSyncedAt: snap.createdAt,
          conflict: null,
          lastError: null,
        },
        true,
      );

      if (editedDuringUpload) {
        this.scheduleDebouncedPush(userId, googleSub);
      }

      return {
        action: options.force ? "resolve_keep_local" : "push",
        syncState,
        message: editedDuringUpload
          ? `Backed up ${snap.entryCount} entries to Google Drive (rev ${nextRev}); newer local edits queued for next auto-backup.`
          : `Backed up ${snap.entryCount} entries to Google Drive (rev ${nextRev}).`,
      };
    } catch (err) {
      const current = this.authDb.getSyncStateRow(userId);
      if (current.status !== "reauth_required") {
        const msg = err instanceof Error ? err.message : String(err);
        this.authDb.updateSyncState(
          userId,
          { status: "error", lastError: msg },
          true,
        );
      }
      throw err;
    }
  }

  public async pull(
    userId: string,
    googleSub: string,
    options: { force?: boolean } = {},
  ): Promise<CloudSyncActionResponse> {
    this.clearDebounceTimer(userId);
    if (!this.driveClient) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Cloud backup unavailable",
          "Google Drive appDataFolder sync is not enabled on this server.",
        ),
      );
    }

    return this.userDbManager.withUserLock(userId, async () => {
      const row = this.authDb.getSyncStateRow(userId);
      const remote = await this.driveClient!.readManifest(userId);
      if (!remote) {
        throw new HttpDomainError(
          makeNotFoundError(
            "No cloud backup found",
            "There is no DeuxCer backup stored in your Google Drive appDataFolder yet.",
          ),
        );
      }

      const isDirty = Number(row.dirty) === 1;
      const baseRev = Number(row.base_remote_revision);
      const remoteRev = remote.manifest.revision;

      if (!options.force && isDirty) {
        const tenant = this.userDbManager.getTenant(userId, googleSub);
        const localEntryCount = getHealthEntryCount(tenant.db);
        const conflict: CloudSyncConflictInfo = {
          localUpdatedAt: row.updated_at,
          remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
          localEntryCount,
          remoteEntryCount: remote.manifest.entryCount,
          remoteRevision: remoteRev,
          localBaseRevision: baseRev,
          reason:
            remoteRev > baseRev
              ? "You have unsynced local changes and a newer cloud backup exists."
              : "You have unsynced local changes that have not been backed up to Google Drive yet.",
        };
        const syncState = this.authDb.updateSyncState(
          userId,
          {
            status: "conflict",
            remoteRevision: remoteRev,
            remoteSha256: remote.manifest.sha256,
            remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
            remoteSizeBytes: remote.manifest.sizeBytes,
            remoteEntryCount: remote.manifest.entryCount,
            conflict,
            lastError: null,
          },
          true,
        );
        return {
          action: "pull",
          syncState,
          message:
            "Cloud backup conflict detected. Confirm whether to replace local data with the cloud backup.",
        };
      }

      const result = await this.pullUnlocked(userId, googleSub, remote);
      return {
        ...result,
        action: options.force ? "resolve_use_cloud" : "pull",
      };
    });
  }

  private async pullUnlocked(
    userId: string,
    googleSub: string,
    remote: {
      fileId: string;
      manifest: CloudSyncManifest;
      modifiedTime: string | null;
    },
  ): Promise<CloudSyncActionResponse> {
    this.authDb.updateSyncState(
      userId,
      { status: "syncing", lastError: null },
      true,
    );

    try {
      const downloaded = await this.driveClient!.downloadBackupGz(userId);
      if (!downloaded) {
        throw new HttpDomainError(
          makeNotFoundError(
            "Cloud backup file missing",
            "Found a backup manifest in Google Drive, but deuxcer-backup.db.gz was missing.",
          ),
        );
      }

      const extracted = validateAndExtractBackupBuffer(downloaded.data, {
        expectedSha256: remote.manifest.sha256,
      });

      try {
        await this.userDbManager.replaceUserDatabaseFileUnlocked(
          userId,
          googleSub,
          extracted.dbPath,
        );
      } finally {
        extracted.cleanup();
      }

      const ts = this.now().toISOString();
      const rev = remote.manifest.revision;
      const syncState = this.authDb.updateSyncState(
        userId,
        {
          status: "synced",
          dirty: false,
          localRevision: rev,
          baseRemoteRevision: rev,
          remoteRevision: rev,
          remoteSha256: remote.manifest.sha256,
          remoteModifiedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
          remoteSizeBytes: remote.manifest.sizeBytes,
          remoteEntryCount: extracted.entryCount,
          lastPulledAt: ts,
          lastSyncedAt: ts,
          conflict: null,
          lastError: null,
        },
        true,
      );

      return {
        action: "pull",
        syncState,
        importedEntries: extracted.entryCount,
        message: `Restored ${extracted.entryCount} entries from Google Drive (rev ${rev}).`,
      };
    } catch (err) {
      const current = this.authDb.getSyncStateRow(userId);
      if (current.status !== "reauth_required") {
        const msg = err instanceof Error ? err.message : String(err);
        this.authDb.updateSyncState(
          userId,
          { status: "error", lastError: msg },
          true,
        );
      }
      throw err;
    }
  }

  public async resolveConflict(
    userId: string,
    googleSub: string,
    resolution: "keep_local" | "use_cloud",
  ): Promise<CloudSyncActionResponse> {
    if (resolution === "keep_local") {
      return this.push(userId, googleSub, { force: true });
    }
    return this.pull(userId, googleSub, { force: true });
  }

  public async exportBackupGz(
    userId: string,
    googleSub: string,
  ): Promise<{ gzBuffer: Buffer; filename: string; entryCount: number }> {
    return this.userDbManager.withUserLock(userId, async () => {
      const tenant = this.userDbManager.getTenant(userId, googleSub);
      const snap = createCompressedSnapshot(tenant.db, this.now);
      const dateStr = this.now().toISOString().slice(0, 10);
      return {
        gzBuffer: snap.gzBuffer,
        filename: `deuxcer-backup-${dateStr}.db.gz`,
        entryCount: snap.entryCount,
      };
    });
  }

  public async restoreFromBuffer(
    userId: string,
    googleSub: string,
    buffer: Buffer,
  ): Promise<CloudSyncActionResponse> {
    this.clearDebounceTimer(userId);
    return this.userDbManager.withUserLock(userId, async () => {
      const extracted = validateAndExtractBackupBuffer(buffer);
      try {
        await this.userDbManager.replaceUserDatabaseFileUnlocked(
          userId,
          googleSub,
          extracted.dbPath,
        );
      } finally {
        extracted.cleanup();
      }

      const row = this.authDb.getSyncStateRow(userId);
      const nextLocalRev = Number(row.local_revision) + 1;
      const tokens = this.authDb.getDecryptedTokens(userId);
      const canSync =
        this.isDriveEnabled() &&
        Boolean(tokens?.refreshToken || tokens?.accessToken) &&
        hasDriveAppDataScope(tokens?.tokenScopes);

      const syncState = this.authDb.updateSyncState(
        userId,
        {
          dirty: true,
          localRevision: nextLocalRev,
          status: canSync ? "dirty" : "disabled",
          conflict: null,
          lastError: null,
        },
        this.isDriveEnabled(),
      );

      if (canSync) {
        this.scheduleDebouncedPush(userId, googleSub);
      }

      return {
        action: "restore_upload",
        syncState,
        importedEntries: extracted.entryCount,
        message: `Restored backup (${extracted.entryCount} entries).`,
      };
    });
  }

  /**
   * Copies an existing legacy local `data/deuxcer.db` into the signed-in user's
   * isolated tenant slot without modifying the legacy file, and migrates any
   * saved `gdriveFolderUrl` from legacy `.deuxcer.local.json`.
   */
  public async claimLegacyLocalDb(
    userId: string,
    googleSub: string,
  ): Promise<CloudSyncActionResponse> {
    if (!this.isLegacyLocalDbAvailable(googleSub) || !this.legacyDbPath) {
      throw new HttpDomainError(
        makeNotFoundError(
          "No legacy local database available",
          "No local legacy deuxcer.db file is available to import.",
        ),
      );
    }

    this.clearDebounceTimer(userId);
    return this.userDbManager.withUserLock(userId, async () => {
      const extracted = copyAndValidateLegacyDbReadOnly(this.legacyDbPath!);
      let migratedGdriveUrl = false;

      try {
        const reopened = await this.userDbManager.replaceUserDatabaseFileUnlocked(
          userId,
          googleSub,
          extracted.dbPath,
        );

        const legacyUrl = readLegacyLocalGdriveUrl(this.legacyConfigPath);
        if (legacyUrl && !getStoredGdriveFolderUrl(reopened.db)) {
          setStoredGdriveFolderUrl(reopened.db, legacyUrl, this.now);
          migratedGdriveUrl = true;
        }
      } finally {
        extracted.cleanup();
      }

      const row = this.authDb.getSyncStateRow(userId);
      const nextLocalRev = Number(row.local_revision) + 1;
      const tokens = this.authDb.getDecryptedTokens(userId);
      const canSync =
        this.isDriveEnabled() &&
        Boolean(tokens?.refreshToken || tokens?.accessToken) &&
        hasDriveAppDataScope(tokens?.tokenScopes);

      const syncState = this.authDb.updateSyncState(
        userId,
        {
          dirty: true,
          localRevision: nextLocalRev,
          status: canSync ? "dirty" : "disabled",
          conflict: null,
          lastError: null,
        },
        this.isDriveEnabled(),
      );

      if (canSync) {
        this.scheduleDebouncedPush(userId, googleSub);
      }

      return {
        action: "claim_legacy",
        syncState,
        importedEntries: extracted.entryCount,
        migratedGdriveUrl,
        message: `Imported ${extracted.entryCount} entries from your local database${migratedGdriveUrl ? " (including saved Google Drive CSV URL)" : ""}.`,
      };
    });
  }

  private async archiveDrivePrevBestEffort(
    userId: string,
    remoteExists: boolean,
  ): Promise<boolean> {
    if (
      !remoteExists ||
      !this.driveClient?.uploadPrevBackupGz ||
      !this.driveClient?.downloadBackupGz
    ) {
      return false;
    }
    try {
      const existing = await this.driveClient.downloadBackupGz(userId);
      if (!existing || existing.data.length === 0) return false;
      await this.driveClient.uploadPrevBackupGz(userId, existing.data);
      return true;
    } catch {
      // Never block primary sync if rolling prev-copy archival fails
      return false;
    }
  }

  public async getHead(
    userId: string,
    googleSub: string,
    options: { checkRemote?: boolean } = {},
  ): Promise<CloudSyncHeadResponse> {
    return this.userDbManager.withUserLock(userId, async () => {
      const serverTime = this.now().toISOString();
      const row = this.authDb.getSyncStateRow(userId);
      const tokens = this.authDb.getDecryptedTokens(userId);
      const canUseDrive =
        this.isDriveEnabled() &&
        Boolean(tokens?.refreshToken || tokens?.accessToken) &&
        hasDriveAppDataScope(tokens?.tokenScopes);

      let hasRemotePrev = this.userDbManager.hasUserPrevDbFile(googleSub);
      let remotePrevModifiedAt: string | null = null;
      if (hasRemotePrev) {
        try {
          remotePrevModifiedAt = fs
            .statSync(this.userDbManager.getUserPrevDbPath(googleSub))
            .mtime.toISOString();
        } catch {
          remotePrevModifiedAt = null;
        }
      }

      if (canUseDrive && options.checkRemote !== false) {
        try {
          const remote = await this.driveClient!.readManifest(userId);
          if (this.driveClient!.getPrevBackupMeta) {
            const prevMeta = await this.driveClient!.getPrevBackupMeta(userId).catch(() => null);
            if (prevMeta) {
              hasRemotePrev = true;
              remotePrevModifiedAt = prevMeta.modifiedTime ?? remotePrevModifiedAt;
            }
          }
          if (remote) {
            const baseRev = Number(row.base_remote_revision);
            const isDirty = Number(row.dirty) === 1;
            const remoteRev = remote.manifest.revision;
            const alreadyAtRemote =
              this.userDbManager.hasUserDbFile(googleSub) &&
              baseRev === remoteRev &&
              row.remote_sha256 === remote.manifest.sha256;

            // Keep server tenant DB synchronized with Drive when server copy is clean & behind
            if (!alreadyAtRemote && !isDirty && remoteRev >= baseRev) {
              await this.pullUnlocked(userId, googleSub, remote);
            }
            const freshState = this.getStatus(userId);
            return {
              exists: true,
              revision: remoteRev,
              sha256: remote.manifest.sha256,
              entryCount: remote.manifest.entryCount,
              updatedAt: remote.modifiedTime ?? remote.manifest.updatedAt,
              serverTime,
              hasRemotePrev,
              remotePrevModifiedAt,
              driveEnabled: true,
              syncState: freshState,
            };
          }
        } catch {
          // Fall back to current server tenant metadata on transient Drive lookup error
        }
      }

      const tenant = this.userDbManager.getTenant(userId, googleSub);
      const entryCount = getHealthEntryCount(tenant.db);
      const rev = Math.max(
        Number(row.local_revision),
        Number(row.remote_revision ?? 0),
        Number(row.base_remote_revision),
      );
      const exists = entryCount > 0 || rev > 0;
      return {
        exists,
        revision: exists ? Math.max(1, rev) : 0,
        sha256: row.remote_sha256,
        entryCount,
        updatedAt: row.remote_modified_at ?? row.last_synced_at ?? row.updated_at,
        serverTime,
        hasRemotePrev,
        remotePrevModifiedAt,
        driveEnabled: canUseDrive,
        syncState: this.getStatus(userId),
      };
    });
  }

  public async exportSnapshotWithMeta(
    userId: string,
    googleSub: string,
  ): Promise<{
    gzBuffer: Buffer;
    revision: number;
    sha256: string;
    entryCount: number;
    updatedAt: string;
    serverTime: string;
    hasPrev: boolean;
  }> {
    return this.userDbManager.withUserLock(userId, async () => {
      const tenant = this.userDbManager.getTenant(userId, googleSub);
      const snap = createCompressedSnapshot(tenant.db, this.now);
      const row = this.authDb.getSyncStateRow(userId);
      const rev = Math.max(
        1,
        Number(row.remote_revision ?? 0),
        Number(row.base_remote_revision),
        Number(row.local_revision),
      );
      const canonicalSha256 =
        Number(row.dirty) === 0 && row.remote_sha256
          ? row.remote_sha256
          : snap.sha256;
      return {
        gzBuffer: snap.gzBuffer,
        revision: rev,
        sha256: canonicalSha256,
        entryCount: snap.entryCount,
        updatedAt: row.remote_modified_at ?? row.last_synced_at ?? snap.createdAt,
        serverTime: this.now().toISOString(),
        hasPrev: this.userDbManager.hasUserPrevDbFile(googleSub),
      };
    });
  }

  /**
   * Accepts a local-first SQLite-WASM OPFS `.db.gz` snapshot from a client device,
   * arbitrates with Last-Write-Wins (LWW) if another device pushed a newer copy,
   * quietly archives a 1-copy rolling previous snapshot before overwriting, and
   * updates Google Drive `appDataFolder` when connected.
   */
  public async pushLwwSnapshot(
    userId: string,
    googleSub: string,
    buffer: Buffer,
    options: {
      clientUpdatedAt?: string | null;
      baseRemoteRevision?: number;
      force?: boolean;
    } = {},
  ): Promise<CloudSyncSnapshotPushResponse> {
    this.clearDebounceTimer(userId);
    return this.userDbManager.withUserLock(userId, async () => {
      const serverNow = this.now();
      const serverTime = serverNow.toISOString();
      const extracted = validateAndExtractBackupBuffer(buffer);
      let cleanupDone = false;
      const safeCleanup = () => {
        if (!cleanupDone) {
          cleanupDone = true;
          extracted.cleanup();
        }
      };

      try {
        const row = this.authDb.getSyncStateRow(userId);
        const tokens = this.authDb.getDecryptedTokens(userId);
        const canUseDrive =
          this.isDriveEnabled() &&
          Boolean(tokens?.refreshToken || tokens?.accessToken) &&
          hasDriveAppDataScope(tokens?.tokenScopes);

        let remoteManifest: {
          manifest: CloudSyncManifest;
          modifiedTime: string | null;
        } | null = null;
        if (canUseDrive) {
          remoteManifest = await this.driveClient!.readManifest(userId);
        }

        const currentServerRev = Math.max(
          Number(row.remote_revision ?? 0),
          Number(row.base_remote_revision),
          Number(row.local_revision),
        );
        const effectiveRemoteRev = remoteManifest
          ? Math.max(remoteManifest.manifest.revision, currentServerRev)
          : currentServerRev;
        const effectiveRemoteUpdatedAt =
          remoteManifest?.modifiedTime ??
          remoteManifest?.manifest.updatedAt ??
          row.remote_modified_at ??
          row.last_synced_at ??
          row.updated_at;
        const effectiveRemoteSha =
          remoteManifest?.manifest.sha256 ?? row.remote_sha256;

        const baseRev = Math.max(0, Math.floor(options.baseRemoteRevision ?? 0));

        if (!options.force && effectiveRemoteRev > baseRev) {
          const decision = decideLwwSyncAction({
            hasLocalDb: true,
            localDirty: true,
            localEntryCount: extracted.entryCount,
            localUpdatedAt: options.clientUpdatedAt ?? serverTime,
            baseRemoteRevision: baseRev,
            localSyncedSha256: null,
            remoteExists: true,
            remoteRevision: effectiveRemoteRev,
            remoteUpdatedAt: effectiveRemoteUpdatedAt,
            remoteSha256: effectiveRemoteSha,
          });

          if (decision.winner === "remote") {
            // Pull latest from Drive into server tenant if Drive is ahead so client can pull it next
            if (
              remoteManifest &&
              remoteManifest.manifest.revision > Number(row.base_remote_revision)
            ) {
              await this.pullUnlocked(userId, googleSub, {
                fileId: "remote",
                manifest: remoteManifest.manifest,
                modifiedTime: remoteManifest.modifiedTime,
              });
            }
            const tenant = this.userDbManager.getTenant(userId, googleSub);
            const remoteEntryCount =
              remoteManifest?.manifest.entryCount ??
              getHealthEntryCount(tenant.db);
            return {
              winner: "remote",
              isLwwOverride: true,
              prevSnapshotSaved: false,
              revision: effectiveRemoteRev,
              sha256: effectiveRemoteSha,
              entryCount: remoteEntryCount,
              updatedAt: effectiveRemoteUpdatedAt ?? serverTime,
              serverTime,
              syncState: this.getStatus(userId),
              message: "Newer cloud copy available; client will pull and keep a local previous snapshot.",
            };
          }
        }

        const isLwwOverride = !options.force && effectiveRemoteRev > baseRev;

        // Replace server tenant DB, quietly saving local rolling prev.db if overwriting an existing DB
        const hadExistingDb = this.userDbManager.hasUserDbFile(googleSub);
        const reopened = await this.userDbManager.replaceUserDatabaseFileUnlocked(
          userId,
          googleSub,
          extracted.dbPath,
          { savePrevCopy: hadExistingDb },
        );
        safeCleanup();

        const snap = createCompressedSnapshot(reopened.db, this.now);
        const nextRev = Math.max(effectiveRemoteRev, baseRev) + 1;
        let prevSnapshotSaved = hadExistingDb;

        if (canUseDrive) {
          const archivedDrive = await this.archiveDrivePrevBestEffort(
            userId,
            remoteManifest !== null,
          );
          prevSnapshotSaved = prevSnapshotSaved || archivedDrive;

          const manifest: CloudSyncManifest = {
            version: 1,
            revision: nextRev,
            sha256: snap.sha256,
            sizeBytes: snap.sizeBytes,
            entryCount: snap.entryCount,
            updatedAt: snap.createdAt,
            schemaVersion: snap.schemaVersion,
          };

          const uploaded = await this.driveClient!.uploadBackupAndManifest(
            userId,
            snap.gzBuffer,
            manifest,
          );

          const syncState = this.authDb.updateSyncState(
            userId,
            {
              status: "synced",
              dirty: false,
              localRevision: nextRev,
              baseRemoteRevision: nextRev,
              remoteRevision: nextRev,
              remoteSha256: snap.sha256,
              remoteModifiedAt: uploaded.modifiedTime,
              remoteSizeBytes: snap.sizeBytes,
              remoteEntryCount: snap.entryCount,
              lastPushedAt: snap.createdAt,
              lastSyncedAt: snap.createdAt,
              conflict: null,
              lastError: null,
            },
            true,
          );

          return {
            winner: "local",
            isLwwOverride,
            prevSnapshotSaved,
            revision: nextRev,
            sha256: snap.sha256,
            entryCount: snap.entryCount,
            updatedAt: uploaded.modifiedTime,
            serverTime,
            syncState,
            message: isLwwOverride
              ? "Synced — newer copy applied"
              : `Synced ${snap.entryCount} entries (rev ${nextRev}).`,
          };
        }

        const syncState = this.authDb.updateSyncState(
          userId,
          {
            status: "synced",
            dirty: false,
            localRevision: nextRev,
            baseRemoteRevision: nextRev,
            remoteRevision: nextRev,
            remoteSha256: snap.sha256,
            remoteModifiedAt: snap.createdAt,
            remoteSizeBytes: snap.sizeBytes,
            remoteEntryCount: snap.entryCount,
            lastPushedAt: snap.createdAt,
            lastSyncedAt: snap.createdAt,
            conflict: null,
            lastError: null,
          },
          this.isDriveEnabled(),
        );

        return {
          winner: "local",
          isLwwOverride,
          prevSnapshotSaved,
          revision: nextRev,
          sha256: snap.sha256,
          entryCount: snap.entryCount,
          updatedAt: snap.createdAt,
          serverTime,
          syncState,
          message: isLwwOverride
            ? "Synced — newer copy applied"
            : `Synced ${snap.entryCount} entries (rev ${nextRev}).`,
        };
      } finally {
        safeCleanup();
      }
    });
  }

  public async downloadPrevSnapshotGz(
    userId: string,
    googleSub: string,
  ): Promise<{ gzBuffer: Buffer; source: "drive" | "server" } | null> {
    return this.userDbManager.withUserLock(userId, async () => {
      const tokens = this.authDb.getDecryptedTokens(userId);
      const canUseDrive =
        this.isDriveEnabled() &&
        Boolean(tokens?.refreshToken || tokens?.accessToken) &&
        hasDriveAppDataScope(tokens?.tokenScopes);

      if (canUseDrive && this.driveClient?.downloadPrevBackupGz) {
        try {
          const prev = await this.driveClient.downloadPrevBackupGz(userId);
          if (prev && prev.data.length > 0) {
            return { gzBuffer: prev.data, source: "drive" };
          }
        } catch {
          // Fall back to server rolling prev.db if Drive download fails
        }
      }

      const prevPath = this.userDbManager.getUserPrevDbPath(googleSub);
      if (fs.existsSync(prevPath)) {
        const raw = fs.readFileSync(prevPath);
        return { gzBuffer: zlib.gzipSync(raw, { level: 6 }), source: "server" };
      }

      return null;
    });
  }

  public async recoverPrevSnapshot(
    userId: string,
    googleSub: string,
  ): Promise<CloudSyncActionResponse> {
    const prev = await this.downloadPrevSnapshotGz(userId, googleSub);
    if (!prev) {
      throw new HttpDomainError(
        makeNotFoundError(
          "No previous snapshot available",
          "There is no rolling previous safety snapshot stored for this account yet.",
        ),
      );
    }

    const res = await this.pushLwwSnapshot(userId, googleSub, prev.gzBuffer, {
      force: true,
    });
    return {
      action: "recover_prev",
      syncState: res.syncState ?? this.getStatus(userId),
      importedEntries: res.entryCount,
      message: `Recovered previous snapshot (${res.entryCount} entries from ${prev.source}).`,
    };
  }

  public close(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
  }
}
