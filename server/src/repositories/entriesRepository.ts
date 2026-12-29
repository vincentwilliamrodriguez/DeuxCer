import type { DatabaseSync } from "node:sqlite";
import { getEntityTagsByBulletIds } from "./entitiesRepository.js";
import {
  BULLET_TYPES,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  MOOD_TIER_COLORS,
  WEEKDAY_NAMES_SUN_FIRST,
} from "../../../shared/constants.js";
import {
  computeAdjustedEntryMood,
  computeDailyMoodAverage,
} from "../../../shared/moodMath.js";
import type {
  BulletType,
  CarriedExplorerFilters,
  DayDetailResponse,
  DayEntryBullet,
  DayEntryBulletGroup,
  DayEntryDetail,
  DayEntryMetricReading,
  DayEntryOffsetDetail,
  DayEntryScaleReading,
  ExplorerItem,
  ExplorerQuery,
  ExplorerResponse,
  ExplorerSnippetSegment,
  MoodScore,
} from "../../../shared/types.js";

export interface DashboardEntryActivity {
  id: number;
  name: string;
  moodOffset: number;
}

export interface DashboardEntryScale {
  scaleId: number;
  name: string;
  value: number;
  maxValue: number;
  unit: string;
}

export interface DashboardEntryRow {
  id: number;
  entryDate: string;
  entryTime: string;
  timestampIso: string;
  weekday: string;
  isMainJournal: boolean;
  noteTitle: string;
  moodId: number;
  moodName: string;
  moodScore: MoodScore;
  moodColorHex: string;
  moodIsMapped: boolean;
  rawMood: number;
  adjustedMood: number;
  moodOffsetTotal: number;
  meaningfulness: number | null;
  wordCount: number | null;
  activities: DashboardEntryActivity[];
  scales: DashboardEntryScale[];
}

export interface DateBoundsResult {
  minDate: string | null;
  maxDate: string | null;
  totalEntries: number;
  totalDays: number;
}

function asMoodScore(score: number): MoodScore {
  if (score <= 1) return 1;
  if (score === 2) return 2;
  if (score === 3) return 3;
  if (score === 4) return 4;
  return 5;
}

function resolveMoodColor(score: MoodScore, colorHex: string | null): string {
  if (colorHex && colorHex.trim().length > 0) {
    return colorHex.trim();
  }
  return MOOD_TIER_COLORS[score];
}

function asBulletType(raw: string): BulletType {
  return (BULLET_TYPES as readonly string[]).includes(raw)
    ? (raw as BulletType)
    : "extra";
}

function computeWeekdayFromIsoDate(isoDate: string): string {
  const parts = isoDate.split("-");
  if (parts.length !== 3) return "";
  const year = Number.parseInt(parts[0], 10);
  const month = Number.parseInt(parts[1], 10);
  const day = Number.parseInt(parts[2], 10);
  if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
    return "";
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return WEEKDAY_NAMES_SUN_FIRST[dt.getUTCDay()] ?? "";
}

export function getHealthEntryCount(db: DatabaseSync): number {
  const row = db
    .prepare("SELECT COUNT(*) AS cnt FROM journal_entries")
    .get() as { cnt: number } | undefined;
  return Number(row?.cnt ?? 0);
}

export function getDateBounds(db: DatabaseSync): DateBoundsResult {
  const row = db
    .prepare(
      `SELECT
         MIN(entry_date) AS min_date,
         MAX(entry_date) AS max_date,
         COUNT(*) AS total_entries,
         COUNT(DISTINCT entry_date) AS total_days
       FROM journal_entries`,
    )
    .get() as
    | {
        min_date: string | null;
        max_date: string | null;
        total_entries: number;
        total_days: number;
      }
    | undefined;

  return {
    minDate: row?.min_date ?? null,
    maxDate: row?.max_date ?? null,
    totalEntries: Number(row?.total_entries ?? 0),
    totalDays: Number(row?.total_days ?? 0),
  };
}

export function listAllEntryDates(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      "SELECT DISTINCT entry_date FROM journal_entries ORDER BY entry_date ASC",
    )
    .all() as Array<{ entry_date: string }>;
  return rows.map((r) => r.entry_date);
}

/**
 * Resolves the set of unique `entry_date` values that satisfy all active
 * carried-over Explorer filters (`q`, `bulletTypes`, `scaleName`/`scaleMin`/`scaleMax`,
 * `singleDate`). Returns `null` when no carried filter is active.
 */
export function resolveCarriedFilterDates(
  db: DatabaseSync,
  filters: CarriedExplorerFilters,
): string[] | null {
  const rawSearch = (filters.q ?? "").trim();
  const hasBulletTypes = Boolean(
    filters.bulletTypes && filters.bulletTypes.length > 0,
  );
  const scaleName = (filters.scaleName ?? "").trim();
  const hasScale = scaleName.length > 0;
  const singleDate =
    filters.singleDate && /^\d{4}-\d{2}-\d{2}$/.test(filters.singleDate)
      ? filters.singleDate
      : null;

  const { ftsMatch } = buildSafeFtsQuery(rawSearch);
  if (rawSearch.length > 0 && !ftsMatch) {
    // Query had only symbols/punctuation with no searchable token
    return [];
  }
  const hasSearch = Boolean(ftsMatch);

  if (!hasSearch && !hasBulletTypes && !hasScale && !singleDate) {
    return null;
  }

  const where: string[] = [];
  const params: Array<string | number> = [];

  if (hasSearch) {
    params.push(ftsMatch!);
  }

  if (singleDate) {
    where.push("je.entry_date = ?");
    params.push(singleDate);
  }

  if (hasBulletTypes && filters.bulletTypes) {
    const placeholders = filters.bulletTypes.map(() => "?").join(", ");
    if (hasSearch) {
      where.push(`bp.bullet_type IN (${placeholders})`);
    } else {
      where.push(
        `EXISTS (
           SELECT 1 FROM bullet_points bp
           WHERE bp.journal_id = je.id AND bp.bullet_type IN (${placeholders})
         )`,
      );
    }
    params.push(...filters.bulletTypes);
  }

  if (hasScale) {
    const scaleClauses: string[] = [
      "js_f.journal_id = je.id",
      "LOWER(s_f.name) = LOWER(?)",
    ];
    params.push(scaleName);
    if (filters.scaleMin !== undefined && Number.isFinite(filters.scaleMin)) {
      scaleClauses.push("js_f.value >= ?");
      params.push(filters.scaleMin);
    }
    if (filters.scaleMax !== undefined && Number.isFinite(filters.scaleMax)) {
      scaleClauses.push("js_f.value <= ?");
      params.push(filters.scaleMax);
    }
    where.push(
      `EXISTS (
         SELECT 1 FROM journal_scales js_f
         JOIN scales s_f ON s_f.id = js_f.scale_id
         WHERE ${scaleClauses.join(" AND ")}
       )`,
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const sql = hasSearch
    ? `WITH fts_hits AS MATERIALIZED (
         SELECT rowid AS id FROM bullet_points_fts WHERE bullet_points_fts MATCH ?
       )
       SELECT DISTINCT je.entry_date
       FROM fts_hits
       JOIN bullet_points bp ON bp.id = fts_hits.id
       JOIN journal_entries je ON je.id = bp.journal_id
       ${whereSql}
       ORDER BY je.entry_date ASC`
    : `SELECT DISTINCT je.entry_date
       FROM journal_entries je
       ${whereSql}
       ORDER BY je.entry_date ASC`;

  const rows = db.prepare(sql).all(...params) as Array<{ entry_date: string }>;

  return rows.map((r) => r.entry_date);
}

export function loadDashboardEntries(
  db: DatabaseSync,
  options: {
    dateFrom?: string;
    dateTo?: string;
    allowedDates?: readonly string[] | null;
  } = {},
): DashboardEntryRow[] {
  if (options.allowedDates !== undefined && options.allowedDates !== null) {
    if (options.allowedDates.length === 0) {
      return [];
    }
  }

  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options.dateFrom) {
    clauses.push("je.entry_date >= ?");
    params.push(options.dateFrom);
  }
  if (options.dateTo) {
    clauses.push("je.entry_date <= ?");
    params.push(options.dateTo);
  }
  if (options.allowedDates && options.allowedDates.length > 0) {
    const placeholders = options.allowedDates.map(() => "?").join(", ");
    clauses.push(`je.entry_date IN (${placeholders})`);
    params.push(...options.allowedDates);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

  const entryRows = db
    .prepare(
      `SELECT
         je.id,
         je.entry_date,
         je.entry_time,
         je.timestamp_iso,
         je.weekday,
         je.is_main_journal,
         je.note_title,
         je.word_count,
         m.id AS mood_id,
         m.name AS mood_name,
         m.score AS mood_score,
         m.color_hex AS mood_color_hex,
         m.is_mapped AS mood_is_mapped,
         em.value AS meaningfulness
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       LEFT JOIN entry_metrics em
         ON em.journal_id = je.id AND em.metric_slug = 'meaningfulness'
       ${whereSql}
       ORDER BY je.entry_date ASC, je.timestamp_iso ASC, je.id ASC`,
    )
    .all(...params) as Array<{
    id: number;
    entry_date: string;
    entry_time: string;
    timestamp_iso: string;
    weekday: string;
    is_main_journal: number;
    note_title: string;
    word_count: number | null;
    mood_id: number;
    mood_name: string;
    mood_score: number;
    mood_color_hex: string | null;
    mood_is_mapped: number;
    meaningfulness: number | null;
  }>;

  if (entryRows.length === 0) {
    return [];
  }

  const idFilterSql = clauses.length > 0
    ? `WHERE je.id IN (SELECT id FROM journal_entries je ${whereSql})`
    : "";

  const activityRows = db
    .prepare(
      `SELECT
         ja.journal_id,
         a.id AS activity_id,
         a.name AS activity_name,
         a.mood_offset
       FROM journal_activities ja
       JOIN activities a ON a.id = ja.activity_id
       JOIN journal_entries je ON je.id = ja.journal_id
       ${idFilterSql}
       ORDER BY a.name ASC`,
    )
    .all(...params) as Array<{
    journal_id: number;
    activity_id: number;
    activity_name: string;
    mood_offset: number;
  }>;

  const scaleRows = db
    .prepare(
      `SELECT
         js.journal_id,
         s.id AS scale_id,
         s.name AS scale_name,
         js.value,
         js.max_value,
         js.unit
       FROM journal_scales js
       JOIN scales s ON s.id = js.scale_id
       JOIN journal_entries je ON je.id = js.journal_id
       ${idFilterSql}
       ORDER BY s.name ASC`,
    )
    .all(...params) as Array<{
    journal_id: number;
    scale_id: number;
    scale_name: string;
    value: number;
    max_value: number;
    unit: string;
  }>;

  const activitiesByJournal = new Map<number, DashboardEntryActivity[]>();
  for (const row of activityRows) {
    let list = activitiesByJournal.get(row.journal_id);
    if (!list) {
      list = [];
      activitiesByJournal.set(row.journal_id, list);
    }
    list.push({
      id: Number(row.activity_id),
      name: row.activity_name,
      moodOffset: Number(row.mood_offset),
    });
  }

  const scalesByJournal = new Map<number, DashboardEntryScale[]>();
  for (const row of scaleRows) {
    let list = scalesByJournal.get(row.journal_id);
    if (!list) {
      list = [];
      scalesByJournal.set(row.journal_id, list);
    }
    list.push({
      scaleId: Number(row.scale_id),
      name: row.scale_name,
      value: Number(row.value),
      maxValue: Number(row.max_value),
      unit: row.unit ?? "",
    });
  }

  return entryRows.map((row) => {
    const id = Number(row.id);
    const moodScore = asMoodScore(Number(row.mood_score));
    const activities = activitiesByJournal.get(id) ?? [];
    const offsets = activities.map((a) => a.moodOffset);
    const offsetTotal = offsets.reduce(
      (sum, val) => (Number.isFinite(val) ? sum + val : sum),
      0,
    );
    const adjustedMood = computeAdjustedEntryMood(moodScore, offsets);

    return {
      id,
      entryDate: row.entry_date,
      entryTime: row.entry_time,
      timestampIso: row.timestamp_iso,
      weekday: row.weekday || computeWeekdayFromIsoDate(row.entry_date),
      isMainJournal: Number(row.is_main_journal) === 1,
      noteTitle: row.note_title ?? "",
      moodId: Number(row.mood_id),
      moodName: row.mood_name,
      moodScore,
      moodColorHex: resolveMoodColor(moodScore, row.mood_color_hex),
      moodIsMapped: Number(row.mood_is_mapped) === 1,
      rawMood: moodScore,
      adjustedMood,
      moodOffsetTotal: offsetTotal,
      meaningfulness:
        row.meaningfulness !== null && row.meaningfulness !== undefined
          ? Number(row.meaningfulness)
          : null,
      wordCount:
        row.word_count !== null && row.word_count !== undefined
          ? Number(row.word_count)
          : null,
      activities,
      scales: scalesByJournal.get(id) ?? [],
    };
  });
}

// ---------------------------------------------------------------------------
// Safe FTS5 Query Sanitizer & Declarative Highlight Segments
// ---------------------------------------------------------------------------

export function buildSafeFtsQuery(rawQuery: string): {
  ftsMatch: string | null;
  highlightTokens: string[];
} {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { ftsMatch: null, highlightTokens: [] };
  }

  // Extract unicode alphanumeric word tokens so arbitrary punctuation/operators
  // can never trigger FTS5 syntax errors.
  const rawTokens = trimmed.match(/[\p{L}\p{N}]+/gu) ?? [];
  const uniqueTokens: string[] = [];
  const seen = new Set<string>();
  for (const token of rawTokens) {
    const clean = token.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    uniqueTokens.push(clean);
  }

  if (uniqueTokens.length === 0) {
    return { ftsMatch: null, highlightTokens: [] };
  }

  const ftsParts = uniqueTokens.map((tok) => {
    const escaped = tok.replace(/"/g, '""');
    return `"${escaped}"*`;
  });

  return {
    ftsMatch: ftsParts.join(" AND "),
    highlightTokens: uniqueTokens,
  };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripDiacritics(input: string): string {
  return input.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

export function buildSnippetSegments(
  text: string,
  highlightTokens: readonly string[],
  maxLength = 320,
): ExplorerSnippetSegment[] {
  if (!text) {
    return [];
  }

  if (highlightTokens.length === 0) {
    const truncated =
      text.length > maxLength ? `${text.slice(0, maxLength).trimEnd()}…` : text;
    return [{ text: truncated, matched: false }];
  }

  // Build accent-insensitive regex pattern by matching on normalized copy
  // if needed, keeping indices aligned when possible.
  const sorted = [...highlightTokens]
    .filter((t) => t.length > 0)
    .sort((a, b) => b.length - a.length);
  const patternStr = sorted.map((t) => escapeRegExp(stripDiacritics(t))).join("|");
  const normalizedText = stripDiacritics(text);
  const re = new RegExp(`(${patternStr})`, "giu");

  const matchRanges: Array<{ start: number; end: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(normalizedText)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    matchRanges.push({ start: match.index, end: match.index + match[0].length });
  }

  // Fallback when NFD normalization changes string length relative to original
  const rangesValid = normalizedText.length === text.length;
  const effectiveRanges = rangesValid ? matchRanges : [];

  let windowStart = 0;
  let windowEnd = text.length;
  if (text.length > maxLength) {
    if (effectiveRanges.length > 0) {
      const first = effectiveRanges[0];
      windowStart = Math.max(0, first.start - Math.floor(maxLength * 0.35));
      windowEnd = Math.min(text.length, windowStart + maxLength);
      if (windowEnd - windowStart < maxLength) {
        windowStart = Math.max(0, windowEnd - maxLength);
      }
    } else {
      windowEnd = maxLength;
    }
  }

  const segments: ExplorerSnippetSegment[] = [];
  const prefixEllipsis = windowStart > 0 ? "…" : "";
  const suffixEllipsis = windowEnd < text.length ? "…" : "";

  if (effectiveRanges.length === 0) {
    const slice = text.slice(windowStart, windowEnd);
    return [{ text: `${prefixEllipsis}${slice}${suffixEllipsis}`, matched: false }];
  }

  let cursor = windowStart;
  for (const range of effectiveRanges) {
    if (range.end <= windowStart) continue;
    if (range.start >= windowEnd) break;
    const start = Math.max(range.start, windowStart);
    const end = Math.min(range.end, windowEnd);
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start), matched: false });
    }
    if (end > start) {
      segments.push({ text: text.slice(start, end), matched: true });
    }
    cursor = end;
  }

  if (cursor < windowEnd) {
    segments.push({ text: text.slice(cursor, windowEnd), matched: false });
  }

  if (prefixEllipsis && segments.length > 0) {
    segments.unshift({ text: prefixEllipsis, matched: false });
  }
  if (suffixEllipsis && segments.length > 0) {
    segments.push({ text: suffixEllipsis, matched: false });
  }

  return segments;
}

// ---------------------------------------------------------------------------
// Explorer Query (`GET /api/deuxcer/explorer`)
// ---------------------------------------------------------------------------

export function queryExplorer(
  db: DatabaseSync,
  query: ExplorerQuery,
): ExplorerResponse {
  const rawSearch = (query.q ?? "").trim();
  const { ftsMatch, highlightTokens } = buildSafeFtsQuery(rawSearch);

  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Math.floor(query.pageSize ?? DEFAULT_PAGE_SIZE)),
  );
  const offset = (page - 1) * pageSize;

  // If user typed only punctuation/symbols with no searchable token, return empty safely
  if (rawSearch.length > 0 && !ftsMatch) {
    return { total: 0, page, pageSize, query: rawSearch, items: [] };
  }

  const cteSql = ftsMatch
    ? "WITH fts_hits AS MATERIALIZED (SELECT rowid AS id FROM bullet_points_fts WHERE bullet_points_fts MATCH ?)"
    : "";
  const cteParams: Array<string | number> = ftsMatch ? [ftsMatch] : [];
  const joins: string[] = [
    "JOIN journal_entries je ON je.id = bp.journal_id",
    "JOIN moods m ON m.id = je.mood_id",
    "LEFT JOIN entry_metrics em ON em.journal_id = je.id AND em.metric_slug = 'meaningfulness'",
  ];
  const where: string[] = [];
  const params: Array<string | number> = [];

  if (query.bulletTypes && query.bulletTypes.length > 0) {
    const placeholders = query.bulletTypes.map(() => "?").join(", ");
    where.push(`bp.bullet_type IN (${placeholders})`);
    params.push(...query.bulletTypes);
  }

  const effectiveDateFrom =
    query.singleDate && /^\d{4}-\d{2}-\d{2}$/.test(query.singleDate)
      ? query.singleDate
      : query.dateFrom;
  const effectiveDateTo =
    query.singleDate && /^\d{4}-\d{2}-\d{2}$/.test(query.singleDate)
      ? query.singleDate
      : query.dateTo;

  if (effectiveDateFrom) {
    where.push("je.entry_date >= ?");
    params.push(effectiveDateFrom);
  }
  if (effectiveDateTo) {
    where.push("je.entry_date <= ?");
    params.push(effectiveDateTo);
  }

  if (query.moodScore !== undefined) {
    where.push("m.score = ?");
    params.push(query.moodScore);
  }

  if (query.moodName && query.moodName.trim().length > 0) {
    where.push("LOWER(m.name) = LOWER(?)");
    params.push(query.moodName.trim());
  }

  if (query.activityIds && query.activityIds.length > 0) {
    const placeholders = query.activityIds.map(() => "?").join(", ");
    where.push(
      `EXISTS (
         SELECT 1 FROM journal_activities ja_f
         WHERE ja_f.journal_id = je.id AND ja_f.activity_id IN (${placeholders})
       )`,
    );
    params.push(...query.activityIds);
  }

  if (query.scaleName && query.scaleName.trim().length > 0) {
    const scaleClauses: string[] = [
      "js_f.journal_id = je.id",
      "LOWER(s_f.name) = LOWER(?)",
    ];
    params.push(query.scaleName.trim());

    if (query.scaleMin !== undefined && Number.isFinite(query.scaleMin)) {
      scaleClauses.push("js_f.value >= ?");
      params.push(query.scaleMin);
    }
    if (query.scaleMax !== undefined && Number.isFinite(query.scaleMax)) {
      scaleClauses.push("js_f.value <= ?");
      params.push(query.scaleMax);
    }

    where.push(
      `EXISTS (
         SELECT 1 FROM journal_scales js_f
         JOIN scales s_f ON s_f.id = js_f.scale_id
         WHERE ${scaleClauses.join(" AND ")}
       )`,
    );
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const fromBase = ftsMatch
    ? "FROM fts_hits JOIN bullet_points bp ON bp.id = fts_hits.id"
    : "FROM bullet_points bp";
  const fromSql = `${fromBase} ${joins.join(" ")} ${whereSql}`;

  const countRow = db
    .prepare(`${cteSql} SELECT COUNT(*) AS total ${fromSql}`)
    .get(...cteParams, ...params) as { total: number } | undefined;
  const total = Number(countRow?.total ?? 0);

  if (total === 0) {
    return { total: 0, page, pageSize, query: rawSearch, items: [] };
  }

  const orderSql =
    "ORDER BY je.entry_date DESC, je.timestamp_iso DESC, je.id DESC, bp.bullet_index ASC";

  const rows = db
    .prepare(
      `${cteSql}
       SELECT
         bp.id AS bullet_id,
         bp.journal_id,
         bp.bullet_type,
         bp.section_label,
         bp.text,
         je.entry_date,
         je.entry_time,
         je.timestamp_iso,
         je.weekday,
         je.is_main_journal,
         je.note_title,
         m.id AS mood_id,
         m.name AS mood_name,
         m.score AS mood_score,
         m.color_hex AS mood_color_hex,
         em.value AS meaningfulness
       ${fromSql}
       ${orderSql}
       LIMIT ? OFFSET ?`,
    )
    .all(...cteParams, ...params, pageSize, offset) as Array<{
    bullet_id: number;
    journal_id: number;
    bullet_type: string;
    section_label: string;
    text: string;
    entry_date: string;
    entry_time: string;
    timestamp_iso: string;
    weekday: string;
    is_main_journal: number;
    note_title: string;
    mood_id: number;
    mood_name: string;
    mood_score: number;
    mood_color_hex: string | null;
    meaningfulness: number | null;
  }>;

  const uniqueJournalIds = [...new Set(rows.map((r) => Number(r.journal_id)))];
  const activitiesMap = new Map<
    number,
    Array<{ name: string; moodOffset: number }>
  >();

  if (uniqueJournalIds.length > 0) {
    const placeholders = uniqueJournalIds.map(() => "?").join(", ");
    const actRows = db
      .prepare(
        `SELECT ja.journal_id, a.name, a.mood_offset
         FROM journal_activities ja
         JOIN activities a ON a.id = ja.activity_id
         WHERE ja.journal_id IN (${placeholders})
         ORDER BY a.name ASC`,
      )
      .all(...uniqueJournalIds) as Array<{
      journal_id: number;
      name: string;
      mood_offset: number;
    }>;

    for (const act of actRows) {
      const jid = Number(act.journal_id);
      let list = activitiesMap.get(jid);
      if (!list) {
        list = [];
        activitiesMap.set(jid, list);
      }
      list.push({ name: act.name, moodOffset: Number(act.mood_offset) });
    }
  }

  const items: ExplorerItem[] = rows.map((row) => {
    const jid = Number(row.journal_id);
    const acts = activitiesMap.get(jid) ?? [];
    const offsets = acts.map((a) => a.moodOffset);
    const offsetTotal = offsets.reduce(
      (sum, val) => (Number.isFinite(val) ? sum + val : sum),
      0,
    );
    const score = asMoodScore(Number(row.mood_score));
    const adjustedMood = computeAdjustedEntryMood(score, offsets);

    return {
      bulletId: Number(row.bullet_id),
      journalId: jid,
      entryDate: row.entry_date,
      entryTime: row.entry_time,
      timestampIso: row.timestamp_iso,
      weekday: row.weekday || computeWeekdayFromIsoDate(row.entry_date),
      isMainJournal: Number(row.is_main_journal) === 1,
      noteTitle: row.note_title ?? "",
      mood: {
        id: Number(row.mood_id),
        name: row.mood_name,
        score,
        colorHex: resolveMoodColor(score, row.mood_color_hex),
      },
      adjustedMood,
      moodOffsetTotal: offsetTotal,
      bulletType: asBulletType(row.bullet_type),
      sectionLabel: row.section_label ?? "",
      text: row.text ?? "",
      snippetSegments: buildSnippetSegments(row.text ?? "", highlightTokens),
      activities: acts.map((a) => a.name),
      meaningfulness:
        row.meaningfulness !== null && row.meaningfulness !== undefined
          ? Number(row.meaningfulness)
          : null,
    };
  });

  return {
    total,
    page,
    pageSize,
    query: rawSearch,
    items,
  };
}

// ---------------------------------------------------------------------------
// Day Detail Reader (`GET /api/deuxcer/days/:date`)
// ---------------------------------------------------------------------------

export function getDayDetail(
  db: DatabaseSync,
  date: string,
): DayDetailResponse {
  const entryRows = db
    .prepare(
      `SELECT
         je.id,
         je.entry_date,
         je.entry_time,
         je.timestamp_iso,
         je.weekday,
         je.is_main_journal,
         je.note_title,
         je.plain_note_text,
         je.word_count,
         m.id AS mood_id,
         m.name AS mood_name,
         m.score AS mood_score,
         m.color_hex AS mood_color_hex,
         m.is_mapped AS mood_is_mapped
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       WHERE je.entry_date = ?
       ORDER BY je.timestamp_iso ASC, je.id ASC`,
    )
    .all(date) as Array<{
    id: number;
    entry_date: string;
    entry_time: string;
    timestamp_iso: string;
    weekday: string;
    is_main_journal: number;
    note_title: string;
    plain_note_text: string;
    word_count: number | null;
    mood_id: number;
    mood_name: string;
    mood_score: number;
    mood_color_hex: string | null;
    mood_is_mapped: number;
  }>;

  if (entryRows.length === 0) {
    return {
      date,
      weekday: computeWeekdayFromIsoDate(date),
      rawDailyMood: null,
      adjustedDailyMood: null,
      meaningfulness: null,
      mainWordCount: null,
      entryCount: 0,
      entries: [],
    };
  }

  const journalIds = entryRows.map((e) => Number(e.id));
  const placeholders = journalIds.map(() => "?").join(", ");

  const actRows = db
    .prepare(
      `SELECT ja.journal_id, a.id AS activity_id, a.name, a.mood_offset
       FROM journal_activities ja
       JOIN activities a ON a.id = ja.activity_id
       WHERE ja.journal_id IN (${placeholders})
       ORDER BY a.name ASC`,
    )
    .all(...journalIds) as Array<{
    journal_id: number;
    activity_id: number;
    name: string;
    mood_offset: number;
  }>;

  const scaleRows = db
    .prepare(
      `SELECT js.journal_id, s.id AS scale_id, s.name, js.value, js.max_value, js.unit
       FROM journal_scales js
       JOIN scales s ON s.id = js.scale_id
       WHERE js.journal_id IN (${placeholders})
       ORDER BY s.name ASC`,
    )
    .all(...journalIds) as Array<{
    journal_id: number;
    scale_id: number;
    name: string;
    value: number;
    max_value: number;
    unit: string;
  }>;

  const metricRows = db
    .prepare(
      `SELECT em.journal_id, em.metric_slug, r.label, r.unit, em.value, em.raw_match
       FROM entry_metrics em
       JOIN regex_metric_rules r ON r.slug = em.metric_slug
       WHERE em.journal_id IN (${placeholders})
       ORDER BY r.label ASC`,
    )
    .all(...journalIds) as Array<{
    journal_id: number;
    metric_slug: string;
    label: string;
    unit: string;
    value: number;
    raw_match: string;
  }>;

  const bulletRows = db
    .prepare(
      `SELECT id, journal_id, bullet_type, section_label, bullet_index, text
       FROM bullet_points
       WHERE journal_id IN (${placeholders})
       ORDER BY bullet_index ASC, id ASC`,
    )
    .all(...journalIds) as Array<{
    id: number;
    journal_id: number;
    bullet_type: string;
    section_label: string;
    bullet_index: number;
    text: string;
  }>;

  const actsByEntry = new Map<
    number,
    Array<{ id: number; name: string; moodOffset: number }>
  >();
  for (const row of actRows) {
    const jid = Number(row.journal_id);
    let list = actsByEntry.get(jid);
    if (!list) {
      list = [];
      actsByEntry.set(jid, list);
    }
    list.push({
      id: Number(row.activity_id),
      name: row.name,
      moodOffset: Number(row.mood_offset),
    });
  }

  const scalesByEntry = new Map<number, DayEntryScaleReading[]>();
  for (const row of scaleRows) {
    const jid = Number(row.journal_id);
    let list = scalesByEntry.get(jid);
    if (!list) {
      list = [];
      scalesByEntry.set(jid, list);
    }
    list.push({
      scaleId: Number(row.scale_id),
      name: row.name,
      value: Number(row.value),
      maxValue: Number(row.max_value),
      unit: row.unit ?? "",
    });
  }

  const metricsByEntry = new Map<number, DayEntryMetricReading[]>();
  for (const row of metricRows) {
    const jid = Number(row.journal_id);
    let list = metricsByEntry.get(jid);
    if (!list) {
      list = [];
      metricsByEntry.set(jid, list);
    }
    list.push({
      slug: row.metric_slug,
      label: row.label,
      value: Number(row.value),
      unit: row.unit ?? "",
      rawMatch: row.raw_match ?? "",
    });
  }

  const allBulletIds = bulletRows.map((r) => Number(r.id));
  const entityTagsByBullet = getEntityTagsByBulletIds(db, allBulletIds);
  const linkedEventsByBullet = new Map<number, Array<{ id: number; title: string }>>();
  if (allBulletIds.length > 0) {
    const bPlaceholders = allBulletIds.map(() => "?").join(", ");
    const leRows = db
      .prepare(
        `SELECT leb.bullet_id, le.id, le.title
         FROM life_event_bullets leb
         JOIN life_events le ON le.id = leb.life_event_id
         WHERE leb.bullet_id IN (${bPlaceholders})
         ORDER BY le.start_date DESC, le.title ASC`,
      )
      .all(...allBulletIds) as Array<{ bullet_id: number; id: number; title: string }>;
    for (const r of leRows) {
      const bid = Number(r.bullet_id);
      const item = { id: Number(r.id), title: r.title };
      const list = linkedEventsByBullet.get(bid);
      if (list) list.push(item);
      else linkedEventsByBullet.set(bid, [item]);
    }
  }

  const bulletsByEntry = new Map<number, DayEntryBullet[]>();
  for (const row of bulletRows) {
    const jid = Number(row.journal_id);
    const bid = Number(row.id);
    let list = bulletsByEntry.get(jid);
    if (!list) {
      list = [];
      bulletsByEntry.set(jid, list);
    }
    list.push({
      id: bid,
      bulletType: asBulletType(row.bullet_type),
      sectionLabel: row.section_label ?? "",
      bulletIndex: Number(row.bullet_index),
      text: row.text ?? "",
      entities: entityTagsByBullet.get(bid) ?? [],
      linkedLifeEvents: linkedEventsByBullet.get(bid) ?? [],
    });
  }

  const rawMoodScores: number[] = [];
  const adjustedMoodScores: number[] = [];
  const meaningfulValues: number[] = [];

  const entries: DayEntryDetail[] = entryRows.map((row) => {
    const id = Number(row.id);
    const activities = actsByEntry.get(id) ?? [];
    const activeOffsets: DayEntryOffsetDetail[] = activities
      .filter((a) => a.moodOffset !== 0 && Number.isFinite(a.moodOffset))
      .map((a) => ({
        activityId: a.id,
        activityName: a.name,
        offset: a.moodOffset,
      }));
    const offsetTotal = activeOffsets.reduce((sum, a) => sum + a.offset, 0);
    const score = asMoodScore(Number(row.mood_score));
    const adjustedMood = computeAdjustedEntryMood(
      score,
      activities.map((a) => a.moodOffset),
    );

    const metrics = metricsByEntry.get(id) ?? [];
    const meaningfulMetric = metrics.find((m) => m.slug === "meaningfulness");
    const meaningfulness = meaningfulMetric ? meaningfulMetric.value : null;

    rawMoodScores.push(score);
    adjustedMoodScores.push(adjustedMood);
    if (meaningfulness !== null && Number.isFinite(meaningfulness)) {
      meaningfulValues.push(meaningfulness);
    }

    const bullets = bulletsByEntry.get(id) ?? [];
    const bulletGroups: DayEntryBulletGroup[] = [];
    const groupMap = new Map<string, DayEntryBulletGroup>();
    for (const b of bullets) {
      const key = `${b.bulletType}\x1f${b.sectionLabel}`;
      let group = groupMap.get(key);
      if (!group) {
        group = {
          bulletType: b.bulletType,
          sectionLabel: b.sectionLabel,
          bullets: [],
        };
        groupMap.set(key, group);
        bulletGroups.push(group);
      }
      group.bullets.push(b);
    }

    return {
      id,
      entryDate: row.entry_date,
      entryTime: row.entry_time,
      timestampIso: row.timestamp_iso,
      weekday: row.weekday || computeWeekdayFromIsoDate(row.entry_date),
      isMainJournal: Number(row.is_main_journal) === 1,
      noteTitle: row.note_title ?? "",
      plainNoteText: row.plain_note_text ?? "",
      mood: {
        id: Number(row.mood_id),
        name: row.mood_name,
        score,
        colorHex: resolveMoodColor(score, row.mood_color_hex),
        isMapped: Number(row.mood_is_mapped) === 1,
      },
      rawMood: score,
      adjustedMood,
      moodOffsetTotal: offsetTotal,
      activeOffsets,
      activities,
      scales: scalesByEntry.get(id) ?? [],
      metrics,
      meaningfulness,
      wordCount:
        row.word_count !== null && row.word_count !== undefined
          ? Number(row.word_count)
          : null,
      bulletGroups,
    };
  });

  const meaningfulnessAvg =
    meaningfulValues.length > 0
      ? meaningfulValues.reduce((s, v) => s + v, 0) / meaningfulValues.length
      : null;

  const mainEntry = entries.find((e) => e.isMainJournal && e.wordCount !== null);

  return {
    date,
    weekday: entries[0].weekday,
    rawDailyMood: computeDailyMoodAverage(rawMoodScores),
    adjustedDailyMood: computeDailyMoodAverage(adjustedMoodScores),
    meaningfulness: meaningfulnessAvg,
    mainWordCount: mainEntry?.wordCount ?? null,
    entryCount: entries.length,
    entries,
  };
}
