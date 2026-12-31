/**
 * Thin synchronous SQLite adapter interface shared identically between
 * Node's built-in `node:sqlite` (`DatabaseSync`) and browser `@sqlite.org/sqlite-wasm`
 * (`opfs-sahpool`). Keeps all analytics, repositories, ingestion, wiki, and RAG
 * modules 100% free of Node-specific imports.
 */

export type SqlInputValue = string | number | bigint | Uint8Array | null;

export interface SqlRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}

export interface SqlStatement {
  get(...params: SqlInputValue[]): Record<string, unknown> | undefined;
  all(...params: SqlInputValue[]): Array<Record<string, unknown>>;
  run(...params: SqlInputValue[]): SqlRunResult;
}

export interface SqlDb {
  exec(sql: string): void;
  prepare(sql: string): SqlStatement;
  close?: () => void;
}

/**
 * Executes a synchronous callback inside an explicit SQLite transaction.
 * Works identically on Node `DatabaseSync` and browser SQLite-WASM adapters.
 */
export function withTransaction<T>(db: SqlDb, fn: () => T): T {
  db.exec("BEGIN;");
  try {
    const result = fn();
    db.exec("COMMIT;");
    return result;
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback errors if transaction was already closed.
    }
    throw err;
  }
}
