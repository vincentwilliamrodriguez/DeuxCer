import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { MAX_BACKUP_UPLOAD_BYTES } from "../../../shared/constants.js";
import { sha256Hex } from "../auth/crypto.js";
import { HttpDomainError, makeBadRequestError } from "../config.js";

const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
const REQUIRED_CORE_TABLES = [
  "schema_migrations",
  "app_settings",
  "moods",
  "journal_entries",
  "bullet_points",
] as const;

export interface CompressedSnapshotResult {
  gzBuffer: Buffer;
  sha256: string;
  sizeBytes: number;
  rawSizeBytes: number;
  entryCount: number;
  schemaVersion: string;
  createdAt: string;
}

export interface ValidatedBackupExtract {
  tempDir: string;
  dbPath: string;
  entryCount: number;
  schemaVersion: string;
  cleanup: () => void;
}

function escapeSqliteStringLiteral(value: string): string {
  return value.replace(/'/g, "''");
}

function isGzipBuffer(buf: Buffer): boolean {
  return buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function readSchemaAndCount(db: DatabaseSync): {
  entryCount: number;
  schemaVersion: string;
} {
  const entryRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM journal_entries")
    .get() as { cnt: number } | undefined;
  const migRow = db
    .prepare(
      "SELECT version FROM schema_migrations ORDER BY applied_at DESC, version DESC LIMIT 1",
    )
    .get() as { version: string } | undefined;
  return {
    entryCount: Number(entryRow?.cnt ?? 0),
    schemaVersion: migRow?.version ?? "unknown",
  };
}

/**
 * Creates an atomic, self-contained SQLite snapshot via `VACUUM INTO`, strips
 * transient `background_jobs` rows from the snapshot copy, and gzips it.
 */
export function createCompressedSnapshot(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): CompressedSnapshotResult {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-snap-"));
  const snapPath = path.join(tempDir, "snapshot.db");

  try {
    db.exec(`VACUUM INTO '${escapeSqliteStringLiteral(snapPath)}';`);

    // Strip transient background_jobs rows from the snapshot copy only
    let entryCount = 0;
    let schemaVersion = "unknown";
    const snapDb = new DatabaseSync(snapPath);
    try {
      const hasJobsTable = snapDb
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'background_jobs'",
        )
        .get();
      if (hasJobsTable) {
        snapDb.exec("DELETE FROM background_jobs;");
      }
      const meta = readSchemaAndCount(snapDb);
      entryCount = meta.entryCount;
      schemaVersion = meta.schemaVersion;
      snapDb.exec("VACUUM;");
    } finally {
      snapDb.close();
    }

    const rawBytes = fs.readFileSync(snapPath);
    const gzBuffer = zlib.gzipSync(rawBytes, { level: 6 });
    const sha256 = sha256Hex(gzBuffer);

    return {
      gzBuffer,
      sha256,
      sizeBytes: gzBuffer.length,
      rawSizeBytes: rawBytes.length,
      entryCount,
      schemaVersion,
      createdAt: now().toISOString(),
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Strictly validates a `.db` or `.db.gz` backup buffer:
 * - Size limit check
 * - Optional SHA-256 check
 * - Safe gunzip (if gzipped) with maxOutputLength
 * - SQLite 3 file magic header
 * - `PRAGMA integrity_check` == "ok"
 * - Required DeuxCer core tables present
 *
 * Caller MUST invoke `result.cleanup()` when finished swapping the file.
 */
export function validateAndExtractBackupBuffer(
  inputBuffer: Buffer,
  options: { expectedSha256?: string; maxBytes?: number } = {},
): ValidatedBackupExtract {
  const maxBytes = options.maxBytes ?? MAX_BACKUP_UPLOAD_BYTES;
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Empty backup file",
        "The uploaded or downloaded backup file is empty.",
      ),
    );
  }
  if (inputBuffer.length > maxBytes) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Backup file too large",
        `Backup exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
      ),
    );
  }

  if (options.expectedSha256) {
    const actualSha = sha256Hex(inputBuffer);
    if (actualSha !== options.expectedSha256) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Backup checksum mismatch",
          "The backup file failed SHA-256 integrity verification.",
          ["Retry downloading the cloud backup or upload a fresh backup file."],
        ),
      );
    }
  }

  let rawSqlite: Buffer;
  if (isGzipBuffer(inputBuffer)) {
    try {
      rawSqlite = zlib.gunzipSync(inputBuffer, {
        maxOutputLength: Math.max(maxBytes * 5, 200 * 1024 * 1024),
      });
    } catch {
      throw new HttpDomainError(
        makeBadRequestError(
          "Corrupt gzip backup",
          "Could not decompress the .db.gz backup archive.",
          ["Verify the file is a valid DeuxCer .db.gz backup and retry."],
        ),
      );
    }
  } else {
    rawSqlite = inputBuffer;
  }

  if (
    rawSqlite.length < SQLITE_HEADER_MAGIC.length ||
    !rawSqlite.subarray(0, SQLITE_HEADER_MAGIC.length).equals(SQLITE_HEADER_MAGIC)
  ) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid SQLite database file",
        "The file is not a valid SQLite 3 database (.db or .db.gz).",
        ["Select a DeuxCer .db or .db.gz backup file and try again."],
      ),
    );
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-restore-"));
  const dbPath = path.join(tempDir, "restored.db");
  const cleanup = () => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  };

  try {
    fs.writeFileSync(dbPath, rawSqlite);
    const checkDb = new DatabaseSync(dbPath);
    try {
      const integrityRow = checkDb
        .prepare("PRAGMA integrity_check;")
        .get() as { integrity_check?: string } | undefined;
      if (integrityRow?.integrity_check !== "ok") {
        throw new HttpDomainError(
          makeBadRequestError(
            "SQLite integrity check failed",
            "The backup database appears corrupted and failed PRAGMA integrity_check.",
          ),
        );
      }

      const tableRows = checkDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const tableNames = new Set(tableRows.map((r) => r.name));
      const missingTables = REQUIRED_CORE_TABLES.filter(
        (t) => !tableNames.has(t),
      );
      if (missingTables.length > 0) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Unrecognized DeuxCer backup schema",
            `The SQLite database is missing required DeuxCer tables: ${missingTables.join(", ")}.`,
            ["Ensure you uploaded a DeuxCer database backup (deuxcer.db or deuxcer-backup.db.gz)."],
          ),
        );
      }

      // Clean any stale running/queued job markers from restored backups
      if (tableNames.has("background_jobs")) {
        checkDb.exec("DELETE FROM background_jobs;");
      }

      // Ensure the validated temp DB is a self-contained single file with no -wal sidecar
      // (important when a user uploads a raw .db file previously opened in WAL mode).
      checkDb.exec("PRAGMA journal_mode = DELETE;");

      const meta = readSchemaAndCount(checkDb);
      return {
        tempDir,
        dbPath,
        entryCount: meta.entryCount,
        schemaVersion: meta.schemaVersion,
        cleanup,
      };
    } finally {
      checkDb.close();
    }
  } catch (err) {
    cleanup();
    if (err instanceof HttpDomainError) {
      throw err;
    }
    throw new HttpDomainError(
      makeBadRequestError(
        "Could not validate backup database",
        err instanceof Error ? err.message : "Database validation failed.",
      ),
    );
  }
}

/**
 * Safely creates a validated temp copy of an existing local SQLite file
 * (including any `-wal`/`-shm` sidecars) WITHOUT modifying or touching the source file.
 */
export function copyAndValidateLegacyDbReadOnly(
  sourceDbPath: string,
): ValidatedBackupExtract {
  if (!fs.existsSync(sourceDbPath)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Legacy local database not found",
        "No existing local DeuxCer database was found to import.",
      ),
    );
  }

  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-legacy-"));
  const stagedSourcePath = path.join(stageDir, "legacy-copy.db");
  const cleanSnapPath = path.join(stageDir, "legacy-clean.db");

  try {
    fs.copyFileSync(sourceDbPath, stagedSourcePath);
    const walSidecar = `${sourceDbPath}-wal`;
    if (fs.existsSync(walSidecar)) {
      fs.copyFileSync(walSidecar, `${stagedSourcePath}-wal`);
    }

    // Materialize a clean single-file snapshot from our isolated temp copy
    const stagedDb = new DatabaseSync(stagedSourcePath);
    try {
      stagedDb.exec(
        `VACUUM INTO '${escapeSqliteStringLiteral(cleanSnapPath)}';`,
      );
    } finally {
      stagedDb.close();
    }

    const cleanBuf = fs.readFileSync(cleanSnapPath);
    return validateAndExtractBackupBuffer(cleanBuf, {
      maxBytes: Math.max(MAX_BACKUP_UPLOAD_BYTES * 5, 200 * 1024 * 1024),
    });
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}
