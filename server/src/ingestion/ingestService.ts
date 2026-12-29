import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  MOOD_TIER_COLORS,
  UNMAPPED_MOOD_FALLBACK_SCORE,
} from "../../../shared/constants.js";
import { computeEntryWordCount } from "../../../shared/moodMath.js";
import type {
  BulletType,
  ImportRunRecord,
  ImportSourceType,
  ImportStatus,
  ImportWarning,
} from "../../../shared/types.js";
import { HttpDomainError } from "../config.js";
import { withTransaction } from "../db/connection.js";
import { parseDaylioCsv, type ParsedCsvRow } from "./csvParser.js";
import {
  assignBatchFingerprints,
  normalizeActivitiesList,
} from "./fingerprint.js";
import {
  extractBulletsFromNote,
  extractPlainText,
  type BulletHeaderRuleLookup,
  type ExtractedBullet,
} from "./htmlBullets.js";
import {
  compileMetricRules,
  extractCompiledMetrics,
  parseScalesString,
  type RegexMetricRuleLookup,
} from "./scaleAndMetrics.js";

export interface IngestCsvOptions {
  csvText: string;
  sourceType: Exclude<ImportSourceType, "reparse">;
  sourceLabel: string;
  now?: () => Date;
}

interface ExistingEntryRow {
  id: number;
  fingerprint: string;
  entry_date: string;
  entry_time: string;
  timestamp_iso: string;
  is_main_journal: number;
  note_title: string;
}

interface ExistingBulletRow {
  id: number;
  bullet_type: string;
  section_label: string;
  bullet_index: number;
  text: string;
  fingerprint: string;
}

function loadHeaderRules(db: DatabaseSync): BulletHeaderRuleLookup[] {
  const rows = db
    .prepare(
      "SELECT header_text, bullet_type FROM bullet_header_rules ORDER BY sort_order ASC, id ASC",
    )
    .all() as Array<{ header_text: string; bullet_type: string }>;

  return rows.map((row) => ({
    headerText: row.header_text,
    bulletType: row.bullet_type as BulletType,
  }));
}

function loadMetricRules(db: DatabaseSync): RegexMetricRuleLookup[] {
  const rows = db
    .prepare(
      "SELECT slug, label, pattern, unit, min_value, max_value, enabled FROM regex_metric_rules ORDER BY id ASC",
    )
    .all() as Array<{
    slug: string;
    label: string;
    pattern: string;
    unit: string;
    min_value: number | null;
    max_value: number | null;
    enabled: number;
  }>;

  return rows.map((row) => ({
    slug: row.slug,
    label: row.label,
    pattern: row.pattern,
    unit: row.unit,
    minValue: row.min_value,
    maxValue: row.max_value,
    enabled: row.enabled === 1,
  }));
}

/**
 * Elects the single main journal index per `entry_date`:
 * earliest entry with non-empty `note_title`, else earliest by `timestamp_iso`.
 */
function electMainJournalIndices(rows: readonly ParsedCsvRow[]): boolean[] {
  const isMain = new Array<boolean>(rows.length).fill(false);
  const byDate = new Map<string, number[]>();

  rows.forEach((row, idx) => {
    const list = byDate.get(row.entryDate);
    if (list) {
      list.push(idx);
    } else {
      byDate.set(row.entryDate, [idx]);
    }
  });

  for (const indices of byDate.values()) {
    const titled = indices.filter((idx) => rows[idx].noteTitle.trim().length > 0);
    const pool = titled.length > 0 ? titled : indices;
    pool.sort((a, b) => {
      const tsCmp = rows[a].timestampIso.localeCompare(rows[b].timestampIso);
      return tsCmp !== 0 ? tsCmp : a - b;
    });
    isMain[pool[0]] = true;
  }

  return isMain;
}

/**
 * Ensures the DB invariant that each date in `dates` has exactly one
 * `is_main_journal = 1` entry (earliest non-empty `note_title`, else earliest `timestamp_iso`).
 */
function reconcileMainJournalFlags(
  db: DatabaseSync,
  dates: Iterable<string>,
  nowIso: string,
): number {
  const selectDateEntries = db.prepare(`
    SELECT id, timestamp_iso, note_title, is_main_journal
    FROM journal_entries
    WHERE entry_date = ?
    ORDER BY timestamp_iso ASC, id ASC
  `);
  const updateMainFlag = db.prepare(`
    UPDATE journal_entries
    SET is_main_journal = ?, word_count = ?, updated_at = ?
    WHERE id = ?
  `);
  const selectBulletTexts = db.prepare(`
    SELECT text FROM bullet_points WHERE journal_id = ?
  `);

  let toggled = 0;
  for (const date of dates) {
    const rows = selectDateEntries.all(date) as Array<{
      id: number;
      timestamp_iso: string;
      note_title: string;
      is_main_journal: number;
    }>;
    if (rows.length === 0) {
      continue;
    }
    const titled = rows.filter((r) => r.note_title.trim().length > 0);
    const winnerId = (titled.length > 0 ? titled[0] : rows[0]).id;

    for (const row of rows) {
      const expected = row.id === winnerId ? 1 : 0;
      if (row.is_main_journal !== expected) {
        let nextWordCount: number | null = null;
        if (expected === 1) {
          const bRows = selectBulletTexts.all(row.id) as Array<{ text: string }>;
          nextWordCount = computeEntryWordCount(
            true,
            bRows.map((b) => b.text),
          );
        }
        updateMainFlag.run(expected, nextWordCount, nowIso, row.id);
        toggled += 1;
      }
    }
  }
  return toggled;
}

/**
 * Reconciles `bullet_points` for a single `journal_id` by matching on
 * `fingerprint` to keep `bullet_points.id` stable across re-parses and updates.
 * FTS5 stays synchronized automatically via DB triggers.
 */
function reconcileBulletsForEntry(
  db: DatabaseSync,
  journalId: number,
  incoming: readonly ExtractedBullet[],
): boolean {
  const existingRows = db
    .prepare(
      `SELECT id, bullet_type, section_label, bullet_index, text, fingerprint
       FROM bullet_points
       WHERE journal_id = ?
       ORDER BY bullet_index ASC, id ASC`,
    )
    .all(journalId) as unknown as ExistingBulletRow[];

  // Fast exact equality check.
  if (
    existingRows.length === incoming.length &&
    existingRows.every((row, idx) => {
      const inc = incoming[idx];
      return (
        row.fingerprint === inc.fingerprint &&
        row.bullet_type === inc.bulletType &&
        row.section_label === inc.sectionLabel &&
        row.bullet_index === inc.bulletIndex &&
        row.text === inc.text
      );
    })
  ) {
    return false;
  }

  const byFingerprint = new Map<string, ExistingBulletRow[]>();
  for (const row of existingRows) {
    const queue = byFingerprint.get(row.fingerprint);
    if (queue) {
      queue.push(row);
    } else {
      byFingerprint.set(row.fingerprint, [row]);
    }
  }

  const updateBullet = db.prepare(`
    UPDATE bullet_points
    SET bullet_type = ?, section_label = ?, bullet_index = ?, text = ?, fingerprint = ?
    WHERE id = ?
  `);
  const insertBullet = db.prepare(`
    INSERT INTO bullet_points (journal_id, bullet_type, section_label, bullet_index, text, fingerprint)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const deleteBullet = db.prepare("DELETE FROM bullet_points WHERE id = ?");

  const keptIds = new Set<number>();
  let changed = false;

  for (const bullet of incoming) {
    const queue = byFingerprint.get(bullet.fingerprint);
    const match = queue && queue.length > 0 ? queue.shift() : undefined;

    if (match) {
      keptIds.add(match.id);
      if (
        match.bullet_type !== bullet.bulletType ||
        match.section_label !== bullet.sectionLabel ||
        match.bullet_index !== bullet.bulletIndex ||
        match.text !== bullet.text
      ) {
        updateBullet.run(
          bullet.bulletType,
          bullet.sectionLabel,
          bullet.bulletIndex,
          bullet.text,
          bullet.fingerprint,
          match.id,
        );
        changed = true;
      }
    } else {
      insertBullet.run(
        journalId,
        bullet.bulletType,
        bullet.sectionLabel,
        bullet.bulletIndex,
        bullet.text,
        bullet.fingerprint,
      );
      changed = true;
    }
  }

  for (const row of existingRows) {
    if (!keptIds.has(row.id)) {
      deleteBullet.run(row.id);
      changed = true;
    }
  }

  return changed;
}

function recordImportRun(
  db: DatabaseSync,
  record: ImportRunRecord,
): void {
  db.prepare(`
    INSERT INTO import_runs (
      id, source_type, source_label, started_at, finished_at, status,
      rows_total, rows_added, rows_updated, rows_unchanged, rows_skipped,
      warnings_json, error_message
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.sourceType,
    record.sourceLabel,
    record.startedAt,
    record.finishedAt,
    record.status,
    record.rowsTotal,
    record.rowsAdded,
    record.rowsUpdated,
    record.rowsUnchanged,
    record.rowsSkipped,
    JSON.stringify(record.warnings),
    record.errorMessage,
  );
}

/**
 * Parses a Daylio CSV export and performs a non-destructive, transactional
 * incremental upsert into SQLite, preserving all user curations.
 */
export function ingestCsvText(
  db: DatabaseSync,
  options: IngestCsvOptions,
): ImportRunRecord {
  const clock = options.now ?? (() => new Date());
  const runId = crypto.randomUUID();
  const startedAt = clock().toISOString();

  let parsed;
  try {
    parsed = parseDaylioCsv(options.csvText);
  } catch (err) {
    const errorMessage =
      err instanceof HttpDomainError
        ? err.actionable.message
        : err instanceof Error
          ? err.message
          : String(err);

    const failedRecord: ImportRunRecord = {
      id: runId,
      sourceType: options.sourceType,
      sourceLabel: options.sourceLabel,
      startedAt,
      finishedAt: clock().toISOString(),
      status: "error",
      rowsTotal: 0,
      rowsAdded: 0,
      rowsUpdated: 0,
      rowsUnchanged: 0,
      rowsSkipped: 0,
      warnings: [],
      errorMessage,
    };
    recordImportRun(db, failedRecord);
    throw err;
  }

  const warnings: ImportWarning[] = [...parsed.warnings];
  const fingerprints = assignBatchFingerprints(parsed.rows);
  const incomingMainFlags = electMainJournalIndices(parsed.rows);

  const runRecord = withTransaction(db, () => {
    const nowIso = clock().toISOString();
    const headerRules = loadHeaderRules(db);
    const metricRules = loadMetricRules(db);
    const { compiled: compiledMetrics, warnings: metricCompileWarnings } =
      compileMetricRules(metricRules);
    warnings.push(...metricCompileWarnings);

    // Insert placeholder import_runs row first so FK references from journal_entries succeed.
    db.prepare(`
      INSERT INTO import_runs (
        id, source_type, source_label, started_at, finished_at, status,
        rows_total, rows_added, rows_updated, rows_unchanged, rows_skipped,
        warnings_json, error_message
      ) VALUES (?, ?, ?, ?, NULL, 'running', ?, 0, 0, 0, ?, '[]', NULL)
    `).run(
      runId,
      options.sourceType,
      options.sourceLabel,
      startedAt,
      parsed.rowsTotal,
      parsed.rowsSkipped,
    );

    // Caches for lookup tables (never overwrite existing user mappings/offsets).
    const moodIdByName = new Map<string, number>();
    const existingMoods = db
      .prepare("SELECT id, name FROM moods")
      .all() as Array<{ id: number; name: string }>;
    for (const m of existingMoods) {
      moodIdByName.set(m.name.trim().toLowerCase(), m.id);
    }

    const insertUnmappedMood = db.prepare(`
      INSERT INTO moods (name, score, is_mapped, color_hex, sort_order, created_at, updated_at)
      VALUES (?, ?, 0, ?, 900, ?, ?)
    `);
    const unmappedWarned = new Set<string>();
    const unmappedHeadersWarned = new Set<string>();

    const resolveMoodId = (rawMood: string, rowNumber: number): number => {
      const key = rawMood.trim().toLowerCase();
      const existing = moodIdByName.get(key);
      if (existing !== undefined) {
        return existing;
      }
      const res = insertUnmappedMood.run(
        key,
        UNMAPPED_MOOD_FALLBACK_SCORE,
        MOOD_TIER_COLORS[3],
        nowIso,
        nowIso,
      );
      const id = Number(res.lastInsertRowid);
      moodIdByName.set(key, id);
      if (!unmappedWarned.has(key)) {
        unmappedWarned.add(key);
        warnings.push({
          code: "UNMAPPED_MOOD",
          message: `Unmapped mood "${rawMood.trim()}" auto-registered with fallback score ${UNMAPPED_MOOD_FALLBACK_SCORE}. Map it in Settings -> Moods.`,
          rowNumber,
          value: key,
        });
      }
      return id;
    };

    const activityIdByName = new Map<string, number>();
    const existingActivities = db
      .prepare("SELECT id, name FROM activities")
      .all() as Array<{ id: number; name: string }>;
    for (const a of existingActivities) {
      activityIdByName.set(a.name, a.id);
    }
    const insertActivity = db.prepare(`
      INSERT OR IGNORE INTO activities (name, mood_offset, created_at, updated_at)
      VALUES (?, 0.0, ?, ?)
    `);
    const selectActivityId = db.prepare(
      "SELECT id FROM activities WHERE name = ?",
    );
    const resolveActivityId = (name: string): number => {
      const existing = activityIdByName.get(name);
      if (existing !== undefined) {
        return existing;
      }
      insertActivity.run(name, nowIso, nowIso);
      const row = selectActivityId.get(name) as { id: number };
      activityIdByName.set(name, row.id);
      return row.id;
    };

    const scaleIdByName = new Map<string, number>();
    const existingScales = db
      .prepare("SELECT id, name FROM scales")
      .all() as Array<{ id: number; name: string }>;
    for (const s of existingScales) {
      scaleIdByName.set(s.name, s.id);
    }
    const insertScale = db.prepare(`
      INSERT OR IGNORE INTO scales (name, default_max, unit, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const selectScaleId = db.prepare("SELECT id FROM scales WHERE name = ?");
    const resolveScaleId = (
      name: string,
      defaultMax: number,
      unit: string,
    ): number => {
      const existing = scaleIdByName.get(name);
      if (existing !== undefined) {
        return existing;
      }
      insertScale.run(name, defaultMax, unit, nowIso, nowIso);
      const row = selectScaleId.get(name) as { id: number };
      scaleIdByName.set(name, row.id);
      return row.id;
    };

    // Load existing entries for collision-safe matching & in-place reconciliation.
    const existingEntries = db
      .prepare(
        `SELECT id, fingerprint, entry_date, entry_time, timestamp_iso, is_main_journal, note_title
         FROM journal_entries`,
      )
      .all() as unknown as ExistingEntryRow[];

    const existingByFingerprint = new Map<string, ExistingEntryRow>();
    const existingBySlot = new Map<string, ExistingEntryRow[]>();
    for (const entry of existingEntries) {
      existingByFingerprint.set(entry.fingerprint, entry);
      const slotKey = `${entry.entry_date}\x1f${entry.entry_time}\x1f${entry.is_main_journal}`;
      const list = existingBySlot.get(slotKey);
      if (list) {
        list.push(entry);
      } else {
        existingBySlot.set(slotKey, [entry]);
      }
    }

    const incomingFingerprintSet = new Set<string>(fingerprints);
    const claimedExistingIds = new Set<number>();

    const insertEntryStmt = db.prepare(`
      INSERT INTO journal_entries (
        fingerprint, entry_date, entry_time, timestamp_iso, weekday,
        mood_id, is_main_journal, note_title, raw_note_html, plain_note_text,
        raw_activities_str, raw_scales_str, word_count, first_import_run_id,
        last_import_run_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const updateEntryStmt = db.prepare(`
      UPDATE journal_entries
      SET fingerprint = ?, entry_date = ?, entry_time = ?, timestamp_iso = ?, weekday = ?,
          mood_id = ?, is_main_journal = ?, note_title = ?, raw_note_html = ?, plain_note_text = ?,
          raw_activities_str = ?, raw_scales_str = ?, word_count = ?, last_import_run_id = ?, updated_at = ?
      WHERE id = ?
    `);

    const deleteEntryActivities = db.prepare(
      "DELETE FROM journal_activities WHERE journal_id = ?",
    );
    const insertEntryActivity = db.prepare(
      "INSERT OR IGNORE INTO journal_activities (journal_id, activity_id) VALUES (?, ?)",
    );

    const deleteEntryScales = db.prepare(
      "DELETE FROM journal_scales WHERE journal_id = ?",
    );
    const insertEntryScale = db.prepare(
      "INSERT OR REPLACE INTO journal_scales (journal_id, scale_id, value, max_value, unit) VALUES (?, ?, ?, ?, ?)",
    );

    const deleteEntryMetrics = db.prepare(
      "DELETE FROM entry_metrics WHERE journal_id = ?",
    );
    const insertEntryMetric = db.prepare(
      "INSERT OR REPLACE INTO entry_metrics (journal_id, metric_slug, value, raw_match) VALUES (?, ?, ?, ?)",
    );

    // Pass 1: claim exact fingerprint matches (unchanged, zero writes needed).
    const rowAction = new Array<"unchanged" | "update" | "insert">(
      parsed.rows.length,
    );
    const rowTargetId = new Array<number | null>(parsed.rows.length).fill(null);

    let rowsAdded = 0;
    const reparseUnmappedHeadersWarned = new Set<string>();
    let rowsUpdated = 0;
    let rowsUnchanged = 0;
    const touchedDates = new Set<string>();

    for (let i = 0; i < parsed.rows.length; i += 1) {
      const fp = fingerprints[i];
      const exact = existingByFingerprint.get(fp);
      if (exact && !claimedExistingIds.has(exact.id)) {
        claimedExistingIds.add(exact.id);
        rowAction[i] = "unchanged";
        rowTargetId[i] = exact.id;
        rowsUnchanged += 1;
      } else {
        rowAction[i] = "insert";
      }
    }

    // Pass 2: match remaining incoming rows to unmatched existing rows absent from batch
    // on the same (entry_date, entry_time, is_main_journal) slot for in-place updates.
    for (let i = 0; i < parsed.rows.length; i += 1) {
      if (rowAction[i] === "unchanged") {
        continue;
      }
      const row = parsed.rows[i];
      const isMain = incomingMainFlags[i] ? 1 : 0;
      const slotKey = `${row.entryDate}\x1f${row.entryTime}\x1f${isMain}`;
      const candidates = existingBySlot.get(slotKey);
      if (candidates) {
        const match = candidates.find(
          (c) =>
            !claimedExistingIds.has(c.id) &&
            !incomingFingerprintSet.has(c.fingerprint),
        );
        if (match) {
          claimedExistingIds.add(match.id);
          rowAction[i] = "update";
          rowTargetId[i] = match.id;
        }
      }
    }

    // Pass 3: execute inserts and in-place updates.
    for (let i = 0; i < parsed.rows.length; i += 1) {
      if (rowAction[i] === "unchanged") {
        continue;
      }

      const row = parsed.rows[i];
      const fp = fingerprints[i];
      const isMain = incomingMainFlags[i];
      const moodId = resolveMoodId(row.mood, row.rowNumber);
      const plainNoteText = extractPlainText(row.rawNoteHtml);
      const activities = normalizeActivitiesList(row.rawActivitiesStr);
      const { scales, warnings: scaleWarnings } = parseScalesString(
        row.rawScalesStr,
        row.rowNumber,
      );
      const { metrics, warnings: metricWarnings } = extractCompiledMetrics(
        plainNoteText,
        compiledMetrics,
        row.rowNumber,
      );
      const bullets = extractBulletsFromNote(
        row.rawNoteHtml,
        isMain,
        headerRules,
        {
          onUnmappedHeader: (rawHeader) => {
            const key = rawHeader.toLowerCase();
            if (!unmappedHeadersWarned.has(key)) {
              unmappedHeadersWarned.add(key);
              warnings.push({
                code: "UNMAPPED_HEADER",
                message: `Unmapped section header "${rawHeader}" encountered. Add it in Settings -> Parsing Rules to categorize its bullets.`,
                rowNumber: row.rowNumber,
                value: rawHeader,
              });
            }
          },
        },
      );
      const wordCount = computeEntryWordCount(
        isMain,
        bullets.map((b) => b.text),
      );

      warnings.push(...scaleWarnings, ...metricWarnings);
      touchedDates.add(row.entryDate);

      let journalId: number;
      if (rowAction[i] === "update" && rowTargetId[i] !== null) {
        journalId = rowTargetId[i]!;
        updateEntryStmt.run(
          fp,
          row.entryDate,
          row.entryTime,
          row.timestampIso,
          row.weekday,
          moodId,
          isMain ? 1 : 0,
          row.noteTitle,
          row.rawNoteHtml,
          plainNoteText,
          row.rawActivitiesStr,
          row.rawScalesStr,
          wordCount,
          runId,
          nowIso,
          journalId,
        );
        deleteEntryActivities.run(journalId);
        deleteEntryScales.run(journalId);
        deleteEntryMetrics.run(journalId);
        rowsUpdated += 1;
      } else {
        const res = insertEntryStmt.run(
          fp,
          row.entryDate,
          row.entryTime,
          row.timestampIso,
          row.weekday,
          moodId,
          isMain ? 1 : 0,
          row.noteTitle,
          row.rawNoteHtml,
          plainNoteText,
          row.rawActivitiesStr,
          row.rawScalesStr,
          wordCount,
          runId,
          runId,
          nowIso,
          nowIso,
        );
        journalId = Number(res.lastInsertRowid);
        rowsAdded += 1;
      }

      for (const actName of activities) {
        insertEntryActivity.run(journalId, resolveActivityId(actName));
      }
      for (const s of scales) {
        insertEntryScale.run(
          journalId,
          resolveScaleId(s.name, s.maxValue, s.unit),
          s.value,
          s.maxValue,
          s.unit,
        );
      }
      for (const m of metrics) {
        insertEntryMetric.run(journalId, m.slug, m.value, m.rawMatch);
      }

      reconcileBulletsForEntry(db, journalId, bullets);
    }

    if (touchedDates.size > 0) {
      reconcileMainJournalFlags(db, touchedDates, nowIso);
    }

    const finishedAt = clock().toISOString();
    const status: ImportStatus =
      warnings.length > 0 || parsed.rowsSkipped > 0 ? "partial" : "ok";

    db.prepare(`
      UPDATE import_runs
      SET finished_at = ?, status = ?, rows_added = ?, rows_updated = ?,
          rows_unchanged = ?, rows_skipped = ?, warnings_json = ?
      WHERE id = ?
    `).run(
      finishedAt,
      status,
      rowsAdded,
      rowsUpdated,
      rowsUnchanged,
      parsed.rowsSkipped,
      JSON.stringify(warnings),
      runId,
    );

    const record: ImportRunRecord = {
      id: runId,
      sourceType: options.sourceType,
      sourceLabel: options.sourceLabel,
      startedAt,
      finishedAt,
      status,
      rowsTotal: parsed.rowsTotal,
      rowsAdded,
      rowsUpdated,
      rowsUnchanged,
      rowsSkipped: parsed.rowsSkipped,
      warnings,
      errorMessage: null,
    };
    return record;
  });

  return runRecord;
}

/**
 * Re-parses every stored journal entry in place using the current DB
 * `bullet_header_rules` and `regex_metric_rules`. Reconciles `bullet_points`
 * by `(journal_id, fingerprint)` to keep IDs stable and FTS5 triggers synced.
 * Never overwrites user `moods`, `activities.mood_offset`, or parsing rules.
 */
export function reparseAllEntries(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): ImportRunRecord {
  const runId = crypto.randomUUID();
  const startedAt = now().toISOString();

  return withTransaction(db, () => {
    const nowIso = now().toISOString();
    const headerRules = loadHeaderRules(db);
    const metricRules = loadMetricRules(db);
    const { compiled: compiledMetrics, warnings } =
      compileMetricRules(metricRules);

    const entries = db
      .prepare(
        `SELECT id, entry_date, timestamp_iso, is_main_journal, note_title,
                raw_note_html, plain_note_text, raw_scales_str, word_count
         FROM journal_entries
         ORDER BY entry_date ASC, timestamp_iso ASC, id ASC`,
      )
      .all() as Array<{
      id: number;
      entry_date: string;
      timestamp_iso: string;
      is_main_journal: number;
      note_title: string;
      raw_note_html: string;
      plain_note_text: string;
      raw_scales_str: string;
      word_count: number | null;
    }>;

    // Re-elect main journal per entry_date across the entire table first.
    const uniqueDates = new Set(entries.map((e) => e.entry_date));
    const mainByDate = new Map<string, number>();
    for (const date of uniqueDates) {
      const group = entries.filter((e) => e.entry_date === date);
      const titled = group.filter((e) => e.note_title.trim().length > 0);
      const winner = titled.length > 0 ? titled[0] : group[0];
      mainByDate.set(date, winner.id);
    }

    const scaleIdByName = new Map<string, number>();
    const existingScales = db
      .prepare("SELECT id, name FROM scales")
      .all() as Array<{ id: number; name: string }>;
    for (const s of existingScales) {
      scaleIdByName.set(s.name, s.id);
    }
    const insertScale = db.prepare(`
      INSERT OR IGNORE INTO scales (name, default_max, unit, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const selectScaleId = db.prepare("SELECT id FROM scales WHERE name = ?");
    const resolveScaleId = (
      name: string,
      defaultMax: number,
      unit: string,
    ): number => {
      const existing = scaleIdByName.get(name);
      if (existing !== undefined) {
        return existing;
      }
      insertScale.run(name, defaultMax, unit, nowIso, nowIso);
      const row = selectScaleId.get(name) as { id: number };
      scaleIdByName.set(name, row.id);
      return row.id;
    };

    const updateEntry = db.prepare(`
      UPDATE journal_entries
      SET is_main_journal = ?, plain_note_text = ?, word_count = ?, last_import_run_id = ?, updated_at = ?
      WHERE id = ?
    `);
    const selectScales = db.prepare(
      "SELECT scale_id, value, max_value, unit FROM journal_scales WHERE journal_id = ? ORDER BY scale_id ASC",
    );
    const deleteScales = db.prepare(
      "DELETE FROM journal_scales WHERE journal_id = ?",
    );
    const insertScaleReading = db.prepare(
      "INSERT OR REPLACE INTO journal_scales (journal_id, scale_id, value, max_value, unit) VALUES (?, ?, ?, ?, ?)",
    );
    const selectMetrics = db.prepare(
      "SELECT metric_slug, value, raw_match FROM entry_metrics WHERE journal_id = ? ORDER BY metric_slug ASC",
    );
    const deleteMetrics = db.prepare(
      "DELETE FROM entry_metrics WHERE journal_id = ?",
    );
    const insertMetric = db.prepare(
      "INSERT OR REPLACE INTO entry_metrics (journal_id, metric_slug, value, raw_match) VALUES (?, ?, ?, ?)",
    );

    db.prepare(`
      INSERT INTO import_runs (
        id, source_type, source_label, started_at, finished_at, status,
        rows_total, rows_added, rows_updated, rows_unchanged, rows_skipped,
        warnings_json, error_message
      ) VALUES (?, 'reparse', 'In-place re-parse', ?, NULL, 'running', ?, 0, 0, 0, 0, '[]', NULL)
    `).run(runId, startedAt, entries.length);

    const reparseUnmappedHeadersWarned = new Set<string>();
    let rowsUpdated = 0;
    let rowsUnchanged = 0;

    for (const entry of entries) {
      const expectedMain = mainByDate.get(entry.entry_date) === entry.id ? 1 : 0;
      const isMain = expectedMain === 1;
      const plainNoteText = extractPlainText(entry.raw_note_html);

      const { scales, warnings: scaleWarnings } = parseScalesString(
        entry.raw_scales_str,
      );
      const { metrics, warnings: metricWarnings } = extractCompiledMetrics(
        plainNoteText,
        compiledMetrics,
      );
      warnings.push(...scaleWarnings, ...metricWarnings);

      const bullets = extractBulletsFromNote(
        entry.raw_note_html,
        isMain,
        headerRules,
        {
          onUnmappedHeader: (rawHeader) => {
            const key = rawHeader.toLowerCase();
            if (!reparseUnmappedHeadersWarned.has(key)) {
              reparseUnmappedHeadersWarned.add(key);
              warnings.push({
                code: "UNMAPPED_HEADER",
                message: `Unmapped section header "${rawHeader}" encountered. Add it in Settings -> Parsing Rules to categorize its bullets.`,
                value: rawHeader,
              });
            }
          },
        },
      );

      let entryChanged = false;

      // Reconcile scales
      const nextScales = scales
        .map((s) => ({
          scale_id: resolveScaleId(s.name, s.maxValue, s.unit),
          value: s.value,
          max_value: s.maxValue,
          unit: s.unit,
        }))
        .sort((a, b) => a.scale_id - b.scale_id);
      const prevScales = selectScales.all(entry.id) as Array<{
        scale_id: number;
        value: number;
        max_value: number;
        unit: string;
      }>;
      const scalesChanged =
        prevScales.length !== nextScales.length ||
        prevScales.some(
          (p, i) =>
            p.scale_id !== nextScales[i].scale_id ||
            p.value !== nextScales[i].value ||
            p.max_value !== nextScales[i].max_value ||
            p.unit !== nextScales[i].unit,
        );
      if (scalesChanged) {
        deleteScales.run(entry.id);
        for (const s of nextScales) {
          insertScaleReading.run(
            entry.id,
            s.scale_id,
            s.value,
            s.max_value,
            s.unit,
          );
        }
        entryChanged = true;
      }

      // Reconcile regex metrics
      const nextMetrics = metrics
        .map((m) => ({
          metric_slug: m.slug,
          value: m.value,
          raw_match: m.rawMatch,
        }))
        .sort((a, b) => a.metric_slug.localeCompare(b.metric_slug));
      const prevMetrics = selectMetrics.all(entry.id) as Array<{
        metric_slug: string;
        value: number;
        raw_match: string;
      }>;
      const metricsChanged =
        prevMetrics.length !== nextMetrics.length ||
        prevMetrics.some(
          (p, i) =>
            p.metric_slug !== nextMetrics[i].metric_slug ||
            p.value !== nextMetrics[i].value ||
            p.raw_match !== nextMetrics[i].raw_match,
        );
      if (metricsChanged) {
        deleteMetrics.run(entry.id);
        for (const m of nextMetrics) {
          insertMetric.run(entry.id, m.metric_slug, m.value, m.raw_match);
        }
        entryChanged = true;
      }

      // Reconcile bullets preserving IDs where fingerprints match
      const bulletsChanged = reconcileBulletsForEntry(db, entry.id, bullets);
      if (bulletsChanged) {
        entryChanged = true;
      }

      const nextWordCount = computeEntryWordCount(
        isMain,
        bullets.map((b) => b.text),
      );
      const prevWordCount =
        entry.word_count !== null && entry.word_count !== undefined
          ? Number(entry.word_count)
          : null;

      if (
        entry.is_main_journal !== expectedMain ||
        entry.plain_note_text !== plainNoteText ||
        prevWordCount !== nextWordCount
      ) {
        updateEntry.run(
          expectedMain,
          plainNoteText,
          nextWordCount,
          runId,
          nowIso,
          entry.id,
        );
        entryChanged = true;
      }

      if (entryChanged) {
        rowsUpdated += 1;
      } else {
        rowsUnchanged += 1;
      }
    }

    const finishedAt = now().toISOString();
    const status: ImportStatus = warnings.length > 0 ? "partial" : "ok";

    db.prepare(`
      UPDATE import_runs
      SET finished_at = ?, status = ?, rows_updated = ?, rows_unchanged = ?,
          warnings_json = ?
      WHERE id = ?
    `).run(
      finishedAt,
      status,
      rowsUpdated,
      rowsUnchanged,
      JSON.stringify(warnings),
      runId,
    );

    return {
      id: runId,
      sourceType: "reparse",
      sourceLabel: "In-place re-parse",
      startedAt,
      finishedAt,
      status,
      rowsTotal: entries.length,
      rowsAdded: 0,
      rowsUpdated,
      rowsUnchanged,
      rowsSkipped: 0,
      warnings,
      errorMessage: null,
    };
  });
}
