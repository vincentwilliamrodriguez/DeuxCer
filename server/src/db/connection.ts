import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { withTransaction } from "../../../shared/sqlDb.js";
import { applyMigrations } from "./schema.js";
import { seedBuiltinDefaults } from "./seed.js";

export { withTransaction };

/**
 * Opens a SQLite database via Node's built-in node:sqlite module,
 * enabling WAL journaling (for file DBs) and foreign key enforcement.
 */
export function openDatabase(dbPath: string): DatabaseSync {
  const isMemory = dbPath === ":memory:" || dbPath.startsWith("file::memory:");
  if (!isMemory) {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");
  return db;
}

/**
 * Opens a SQLite database, applies all pending schema migrations,
 * and idempotently seeds built-in defaults.
 */
export function initializeDatabase(dbPath: string): DatabaseSync {
  const db = openDatabase(dbPath);
  applyMigrations(db);
  seedBuiltinDefaults(db);
  return db;
}
