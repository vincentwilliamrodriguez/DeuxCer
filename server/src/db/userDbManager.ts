import fs from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { BackgroundJobRecord } from "../../../shared/types.js";
import { hashGoogleSub } from "../auth/crypto.js";
import type { NerModelAdapter } from "../entities/nerExtractor.js";
import { createJobRunner, type AsyncJobRunner } from "../jobs/index.js";
import type { RagEmbeddingAdapter } from "../rag/ragEmbeddings.js";
import { initializeDatabase } from "./connection.js";

export interface UserTenantHandle {
  userId: string;
  googleSub: string;
  dbPath: string;
  db: DatabaseSync;
  jobRunner: AsyncJobRunner;
}

export interface UserDbManagerOptions {
  dataDir: string;
  maxOpen?: number;
  now?: () => Date;
  nerAdapter?: NerModelAdapter;
  embeddingAdapter?: RagEmbeddingAdapter;
  onJobCompleted?: (userId: string, job: BackgroundJobRecord) => void;
}

export class UserDbManager {
  private readonly usersRootDir: string;
  private readonly maxOpen: number;
  private readonly now: () => Date;
  private readonly nerAdapter?: NerModelAdapter;
  private readonly embeddingAdapter?: RagEmbeddingAdapter;
  private readonly onJobCompleted?: (
    userId: string,
    job: BackgroundJobRecord,
  ) => void;

  // Map preserves insertion order; we delete+reinsert on access for O(1) LRU.
  private readonly pool = new Map<string, UserTenantHandle>();
  private readonly locks = new Map<string, Promise<void>>();

  constructor(options: UserDbManagerOptions) {
    this.usersRootDir = path.join(options.dataDir, "users");
    this.maxOpen = Math.max(4, options.maxOpen ?? 24);
    this.now = options.now ?? (() => new Date());
    this.nerAdapter = options.nerAdapter;
    this.embeddingAdapter = options.embeddingAdapter;
    this.onJobCompleted = options.onJobCompleted;
    fs.mkdirSync(this.usersRootDir, { recursive: true });
  }

  public getUserDbPath(googleSub: string): string {
    const subHash = hashGoogleSub(googleSub);
    return path.join(this.usersRootDir, subHash, "deuxcer.db");
  }

  public getUserPrevDbPath(googleSub: string): string {
    const subHash = hashGoogleSub(googleSub);
    return path.join(this.usersRootDir, subHash, "prev.db");
  }

  public hasUserDbFile(googleSub: string): boolean {
    return fs.existsSync(this.getUserDbPath(googleSub));
  }

  public hasUserPrevDbFile(googleSub: string): boolean {
    return fs.existsSync(this.getUserPrevDbPath(googleSub));
  }

  public getTenant(userId: string, googleSub: string): UserTenantHandle {
    const existing = this.pool.get(userId);
    if (existing) {
      // Refresh LRU position
      this.pool.delete(userId);
      this.pool.set(userId, existing);
      return existing;
    }

    this.evictIfNeeded();

    const dbPath = this.getUserDbPath(googleSub);
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = initializeDatabase(dbPath);
    const jobRunner = createJobRunner(db, {
      now: this.now,
      nerAdapter: this.nerAdapter,
      embeddingAdapter: this.embeddingAdapter,
      onJobCompleted: (job) => {
        this.onJobCompleted?.(userId, job);
      },
    });

    const handle: UserTenantHandle = {
      userId,
      googleSub,
      dbPath,
      db,
      jobRunner,
    };
    this.pool.set(userId, handle);
    return handle;
  }

  /**
   * Serializes exclusive operations (snapshot, pull, upload restore, legacy claim)
   * per user so concurrent requests cannot race on the SQLite file.
   */
  public async withUserLock<T>(
    userId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = this.locks.get(userId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => current);
    this.locks.set(userId, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(userId) === tail) {
        this.locks.delete(userId);
      }
    }
  }

  /**
   * Replaces a user's SQLite database file with a validated replacement DB file.
   * Caller MUST already hold `withUserLock(userId, ...)`.
   */
  public async replaceUserDatabaseFileUnlocked(
    userId: string,
    googleSub: string,
    validatedTempDbPath: string,
    options: { savePrevCopy?: boolean } = {},
  ): Promise<UserTenantHandle> {
    const existing = this.pool.get(userId);
    let prevSnapshotTempPath: string | null = null;
    if (existing) {
      // Cancel any running jobs before closing DB handle
      for (const kind of ["ner_extract", "rag_embed"] as const) {
        const active = existing.jobRunner.getActiveJobByKind(kind);
        if (active) {
          try {
            existing.jobRunner.cancel(active.id);
          } catch {
            // Ignore cancellation race
          }
        }
      }
      await existing.jobRunner.waitForIdle();
      if (options.savePrevCopy) {
        const prevPath = this.getUserPrevDbPath(googleSub);
        prevSnapshotTempPath = `${prevPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          fs.mkdirSync(path.dirname(prevPath), { recursive: true });
          const escaped = prevSnapshotTempPath.replace(/'/g, "''");
          existing.db.exec(`VACUUM INTO '${escaped}';`);
        } catch {
          prevSnapshotTempPath = null;
        }
      }
      this.pool.delete(userId);
      try {
        existing.db.close();
      } catch {
        // Ignore close errors
      }
    }

    const dbPath = this.getUserDbPath(googleSub);
    const prevDbPath = this.getUserPrevDbPath(googleSub);
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });

    const stagingPath = `${dbPath}.${process.pid}.${Date.now()}.staging`;
    const backupPath = `${dbPath}.${process.pid}.${Date.now()}.bak`;
    let movedOldToBackup = false;

    try {
      fs.copyFileSync(validatedTempDbPath, stagingPath);
      this.removeWalSidecars(dbPath);

      if (fs.existsSync(dbPath)) {
        fs.renameSync(dbPath, backupPath);
        movedOldToBackup = true;
      }

      fs.renameSync(stagingPath, dbPath);

      // Re-open & apply any pending migrations on the restored database
      const reopened = this.getTenant(userId, googleSub);

      if (options.savePrevCopy) {
        if (prevSnapshotTempPath && fs.existsSync(prevSnapshotTempPath)) {
          try {
            fs.renameSync(prevSnapshotTempPath, prevDbPath);
          } catch {
            try {
              fs.copyFileSync(prevSnapshotTempPath, prevDbPath);
              fs.unlinkSync(prevSnapshotTempPath);
            } catch {
              // Best-effort prev snapshot save
            }
          }
        } else if (movedOldToBackup && fs.existsSync(backupPath)) {
          try {
            fs.copyFileSync(backupPath, prevDbPath);
          } catch {
            // Best-effort prev snapshot save
          }
        }
      }

      if (movedOldToBackup && fs.existsSync(backupPath)) {
        try {
          fs.unlinkSync(backupPath);
        } catch {
          // Best-effort cleanup
        }
      }
      return reopened;
    } catch (err) {
      if (prevSnapshotTempPath && fs.existsSync(prevSnapshotTempPath)) {
        try {
          fs.unlinkSync(prevSnapshotTempPath);
        } catch {
          // Ignore cleanup failure
        }
      }
      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch {
        // Ignore cleanup failure
      }
      if (movedOldToBackup && fs.existsSync(backupPath) && !fs.existsSync(dbPath)) {
        try {
          fs.renameSync(backupPath, dbPath);
        } catch {
          // Ignore rollback failure
        }
      }
      throw err;
    }
  }

  public async replaceUserDatabaseFile(
    userId: string,
    googleSub: string,
    validatedTempDbPath: string,
  ): Promise<UserTenantHandle> {
    return this.withUserLock(userId, () =>
      this.replaceUserDatabaseFileUnlocked(userId, googleSub, validatedTempDbPath),
    );
  }

  public evictUser(userId: string): void {
    const handle = this.pool.get(userId);
    if (!handle) return;
    if (
      this.locks.has(userId) ||
      handle.jobRunner.getActiveJobByKind("ner_extract") ||
      handle.jobRunner.getActiveJobByKind("rag_embed")
    ) {
      return;
    }
    this.pool.delete(userId);
    try {
      handle.db.close();
    } catch {
      // Ignore close errors
    }
  }

  public closeAll(): void {
    for (const [userId, handle] of this.pool.entries()) {
      this.pool.delete(userId);
      try {
        handle.db.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private removeWalSidecars(dbPath: string): void {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.unlinkSync(sidecar);
        } catch {
          // Ignore sidecar removal error
        }
      }
    }
  }

  private evictIfNeeded(): void {
    if (this.pool.size < this.maxOpen) return;
    for (const [userId, handle] of this.pool.entries()) {
      if (this.pool.size < this.maxOpen) break;
      if (
        this.locks.has(userId) ||
        handle.jobRunner.getActiveJobByKind("ner_extract") ||
        handle.jobRunner.getActiveJobByKind("rag_embed")
      ) {
        continue;
      }
      this.pool.delete(userId);
      try {
        handle.db.close();
      } catch {
        // Ignore close errors
      }
    }
  }
}
