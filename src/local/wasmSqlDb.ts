/**
 * Adapts an `@sqlite.org/sqlite-wasm` OO1 Database instance into DeuxCer's
 * synchronous `SqlDb` interface so all analytics, repositories, ingestion,
 * wiki, and RAG modules run identically in the browser Web Worker.
 */

import type { Database, Sqlite3Static, SqlValue } from "@sqlite.org/sqlite-wasm";
import type { SqlDb, SqlInputValue, SqlRunResult, SqlStatement } from "../../shared/sqlDb.js";

function normalizeBindParam(value: SqlInputValue): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "bigint") {
    const asNum = Number(value);
    return Number.isSafeInteger(asNum) ? asNum : value;
  }
  return value;
}

function normalizeBindParams(params: SqlInputValue[]): SqlValue[] {
  return params.map(normalizeBindParam);
}

export function createWasmSqlDb(
  sqlite3: Sqlite3Static,
  oo1Db: Database,
): SqlDb {
  return {
    exec(sql: string): void {
      if (!sql.trim()) return;
      oo1Db.exec(sql);
    },

    prepare(sql: string): SqlStatement {
      return {
        get(...params: SqlInputValue[]): Record<string, unknown> | undefined {
          const stmt = oo1Db.prepare(sql);
          try {
            if (params.length > 0) {
              stmt.bind(normalizeBindParams(params));
            }
            if (!stmt.step()) {
              return undefined;
            }
            return stmt.get({}) as Record<string, unknown>;
          } finally {
            stmt.finalize();
          }
        },

        all(...params: SqlInputValue[]): Array<Record<string, unknown>> {
          const stmt = oo1Db.prepare(sql);
          try {
            if (params.length > 0) {
              stmt.bind(normalizeBindParams(params));
            }
            const rows: Array<Record<string, unknown>> = [];
            while (stmt.step()) {
              rows.push(stmt.get({}) as Record<string, unknown>);
            }
            return rows;
          } finally {
            stmt.finalize();
          }
        },

        run(...params: SqlInputValue[]): SqlRunResult {
          const stmt = oo1Db.prepare(sql);
          try {
            if (params.length > 0) {
              stmt.bind(normalizeBindParams(params));
            }
            stmt.step();
            const changes = oo1Db.changes();
            const lastInsertRowid = Number(
              sqlite3.capi.sqlite3_last_insert_rowid(oo1Db),
            );
            return { changes, lastInsertRowid };
          } finally {
            stmt.finalize();
          }
        },
      };
    },

    close(): void {
      oo1Db.close();
    },
  };
}
