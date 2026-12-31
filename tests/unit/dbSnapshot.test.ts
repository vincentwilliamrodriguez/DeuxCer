import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import {
  copyAndValidateLegacyDbReadOnly,
  createCompressedSnapshot,
  validateAndExtractBackupBuffer,
} from "../../server/src/sync/dbSnapshot.js";

const SAMPLE_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-14,21:00,good,gym,Energy: 6/7 points,Day 1,"<div><b>Accomplishments for today:</b><ol><li>Snapshot test bullet.</li></ol></div>"',
].join("\n");

describe("sync/dbSnapshot unit tests", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function makeTmpDir(): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-snap-test-"));
    tempDirs.push(d);
    return d;
  }

  it("creates atomic VACUUM INTO gzip snapshot, strips transient background_jobs only on copy, and validates round-trip", () => {
    const dir = makeTmpDir();
    const dbPath = path.join(dir, "source.db");
    const db = initializeDatabase(dbPath);
    try {
      ingestCsvText(db, {
        csvText: SAMPLE_CSV,
        sourceType: "upload",
        sourceLabel: "snap.csv",
      });
      db.prepare(
        `INSERT INTO background_jobs (
           id, kind, status, progress, total_items, processed_items,
           message, meta_json, created_at
         ) VALUES ('job-1', 'ner_extract', 'running', 50, 10, 5, 'busy', '{}', '2026-12-14T12:00:00Z')`,
      ).run();

      const snap = createCompressedSnapshot(db);
      expect(snap.entryCount).toBe(1);
      expect(snap.sizeBytes).toBeGreaterThan(0);
      expect(snap.sha256).toHaveLength(64);
      expect(snap.schemaVersion).toBe("007c_task_project_default_priority");

      // Live DB still retains its background_jobs row
      const liveJobs = db
        .prepare("SELECT COUNT(*) AS cnt FROM background_jobs")
        .get() as { cnt: number };
      expect(liveJobs.cnt).toBe(1);

      // Validating the gzipped snapshot succeeds and has 0 background_jobs
      const extracted = validateAndExtractBackupBuffer(snap.gzBuffer, {
        expectedSha256: snap.sha256,
      });
      try {
        expect(extracted.entryCount).toBe(1);
        const restoredDb = new DatabaseSync(extracted.dbPath);
        try {
          const snapJobs = restoredDb
            .prepare("SELECT COUNT(*) AS cnt FROM background_jobs")
            .get() as { cnt: number };
          expect(snapJobs.cnt).toBe(0);
        } finally {
          restoredDb.close();
        }
      } finally {
        extracted.cleanup();
      }

      // Also accepts uncompressed raw .db buffer
      const rawDbBuf = zlib.gunzipSync(snap.gzBuffer);
      const extractedRaw = validateAndExtractBackupBuffer(rawDbBuf);
      try {
        expect(extractedRaw.entryCount).toBe(1);
      } finally {
        extractedRaw.cleanup();
      }
    } finally {
      db.close();
    }
  });

  it("rejects empty, mismatched SHA-256, corrupt gzip, non-SQLite, and foreign SQLite databases", () => {
    expect(() => validateAndExtractBackupBuffer(Buffer.alloc(0))).toThrow(
      /empty/i,
    );

    const dir = makeTmpDir();
    const db = initializeDatabase(path.join(dir, "valid.db"));
    const snap = createCompressedSnapshot(db);
    db.close();

    expect(() =>
      validateAndExtractBackupBuffer(snap.gzBuffer, {
        expectedSha256: "0".repeat(64),
      }),
    ).toThrow(/checksum|sha-256/i);

    // Corrupt gzip header + junk
    expect(() =>
      validateAndExtractBackupBuffer(Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff])),
    ).toThrow(/decompress|gzip/i);

    // Non-SQLite text
    expect(() =>
      validateAndExtractBackupBuffer(Buffer.from("hello world not sqlite")),
    ).toThrow(/not a valid sqlite/i);

    // Valid SQLite file missing DeuxCer tables
    const foreignPath = path.join(dir, "foreign.db");
    const foreignDb = new DatabaseSync(foreignPath);
    foreignDb.exec("CREATE TABLE foo (id INTEGER PRIMARY KEY);");
    foreignDb.close();
    const foreignBuf = fs.readFileSync(foreignPath);
    expect(() => validateAndExtractBackupBuffer(foreignBuf)).toThrow(
      /missing required DeuxCer tables/i,
    );
  });

  it("copies a WAL-mode legacy DB read-only without modifying the original file", () => {
    const dir = makeTmpDir();
    const legacyPath = path.join(dir, "legacy.db");
    const db = initializeDatabase(legacyPath);
    ingestCsvText(db, {
      csvText: SAMPLE_CSV,
      sourceType: "upload",
      sourceLabel: "legacy.csv",
    });
    db.close();

    const beforeBytes = fs.readFileSync(legacyPath);
    const extracted = copyAndValidateLegacyDbReadOnly(legacyPath);
    try {
      expect(extracted.entryCount).toBe(1);
    } finally {
      extracted.cleanup();
    }
    const afterBytes = fs.readFileSync(legacyPath);
    expect(afterBytes.equals(beforeBytes)).toBe(true);
  });

  it("flushes WAL-header raw .db uploads to self-contained DELETE journal mode with background_jobs stripped", () => {
    const dir = makeTmpDir();
    const walDbPath = path.join(dir, "wal-upload.db");
    const db = initializeDatabase(walDbPath);
    ingestCsvText(db, {
      csvText: SAMPLE_CSV,
      sourceType: "upload",
      sourceLabel: "wal.csv",
    });
    db.prepare(
      `INSERT INTO background_jobs (
         id, kind, status, progress, total_items, processed_items,
         message, meta_json, created_at
       ) VALUES ('job-wal', 'ner_extract', 'running', 10, 5, 1, 'busy', '{}', '2026-12-14T12:00:00Z')`,
    ).run();
    db.close();

    // Raw file bytes retain WAL header bytes (0x02, 0x02 at offsets 18-19)
    const rawWalBuf = fs.readFileSync(walDbPath);
    expect(rawWalBuf[18]).toBe(2);
    expect(rawWalBuf[19]).toBe(2);

    const extracted = validateAndExtractBackupBuffer(rawWalBuf);
    try {
      expect(extracted.entryCount).toBe(1);
      expect(fs.existsSync(`${extracted.dbPath}-wal`)).toBe(false);
      const verifyDb = new DatabaseSync(extracted.dbPath);
      try {
        const mode = verifyDb.prepare("PRAGMA journal_mode;").get() as {
          journal_mode: string;
        };
        expect(mode.journal_mode.toLowerCase()).toBe("delete");
        const jobs = verifyDb
          .prepare("SELECT COUNT(*) AS cnt FROM background_jobs")
          .get() as { cnt: number };
        expect(jobs.cnt).toBe(0);
      } finally {
        verifyDb.close();
      }
    } finally {
      extracted.cleanup();
    }
  });
});
