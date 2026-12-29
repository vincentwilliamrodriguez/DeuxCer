import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_IMPORT_HISTORY_LIMIT,
  IMPORT_SOURCE_TYPES,
  IMPORT_STATUSES,
} from "../../../shared/constants.js";
import type {
  ImportRunRecord,
  ImportSourceType,
  ImportStatus,
  ImportWarning,
} from "../../../shared/types.js";

interface ImportRunRow {
  id: string;
  source_type: string;
  source_label: string;
  started_at: string;
  finished_at: string | null;
  status: string;
  rows_total: number;
  rows_added: number;
  rows_updated: number;
  rows_unchanged: number;
  rows_skipped: number;
  warnings_json: string;
  error_message: string | null;
}

function asImportSourceType(raw: string): ImportSourceType {
  return (IMPORT_SOURCE_TYPES as readonly string[]).includes(raw)
    ? (raw as ImportSourceType)
    : "upload";
}

function asImportStatus(raw: string): ImportStatus {
  return (IMPORT_STATUSES as readonly string[]).includes(raw)
    ? (raw as ImportStatus)
    : "error";
}

function parseWarnings(warningsJson: string): ImportWarning[] {
  try {
    const parsed = JSON.parse(warningsJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ImportWarning =>
        item !== null &&
        typeof item === "object" &&
        typeof (item as ImportWarning).code === "string" &&
        typeof (item as ImportWarning).message === "string",
    );
  } catch {
    return [];
  }
}

function mapRow(row: ImportRunRow): ImportRunRecord {
  return {
    id: row.id,
    sourceType: asImportSourceType(row.source_type),
    sourceLabel: row.source_label ?? "",
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
    status: asImportStatus(row.status),
    rowsTotal: Number(row.rows_total),
    rowsAdded: Number(row.rows_added),
    rowsUpdated: Number(row.rows_updated),
    rowsUnchanged: Number(row.rows_unchanged),
    rowsSkipped: Number(row.rows_skipped),
    warnings: parseWarnings(row.warnings_json),
    errorMessage: row.error_message ?? null,
  };
}

export function listImportRuns(
  db: DatabaseSync,
  limit = DEFAULT_IMPORT_HISTORY_LIMIT,
): ImportRunRecord[] {
  const safeLimit = Math.min(
    100,
    Math.max(1, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_IMPORT_HISTORY_LIMIT),
  );

  const rows = db
    .prepare(
      `SELECT
         id,
         source_type,
         source_label,
         started_at,
         finished_at,
         status,
         rows_total,
         rows_added,
         rows_updated,
         rows_unchanged,
         rows_skipped,
         warnings_json,
         error_message
       FROM import_runs
       ORDER BY started_at DESC, rowid DESC
       LIMIT ?`,
    )
    .all(safeLimit) as unknown as ImportRunRow[];

  return rows.map(mapRow);
}

export function getLatestImportRun(db: DatabaseSync): ImportRunRecord | null {
  const row = db
    .prepare(
      `SELECT
         id,
         source_type,
         source_label,
         started_at,
         finished_at,
         status,
         rows_total,
         rows_added,
         rows_updated,
         rows_unchanged,
         rows_skipped,
         warnings_json,
         error_message
       FROM import_runs
       ORDER BY started_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get() as unknown as ImportRunRow | undefined;

  return row ? mapRow(row) : null;
}
