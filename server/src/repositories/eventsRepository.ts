import type { DatabaseSync } from "node:sqlite";
import {
  BULLET_TYPES,
  DEFAULT_PAGE_SIZE,
  LIFE_EVENT_CATEGORIES,
  MAX_PAGE_SIZE,
  MOOD_TIER_COLORS,
} from "../../../shared/constants.js";
import { computeAdjustedEntryMood, computeDailyMoodAverage } from "../../../shared/moodMath.js";
import type {
  BulletType,
  CreateLifeEventRequest,
  DailyEventsStreamResponse,
  DailyEventStreamItem,
  EntityType,
  EventImpactWindowStats,
  LifeEventAliasRecord,
  LifeEventCategory,
  LifeEventDetailResponse,
  LifeEventImpactAnalysis,
  LifeEventLinkedBullet,
  LifeEventSummaryRecord,
  LifeEventTimelineMarker,
  MoodMode,
  MoodScore,
  UpdateLifeEventRequest,
} from "../../../shared/types.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../config.js";
import { withTransaction } from "../db/connection.js";
import { normalizeEntityKey } from "../entities/nerPreFilter.js";
import { getEntityTagsByBulletIds } from "./entitiesRepository.js";
import { loadDashboardEntries } from "./entriesRepository.js";
import {
  cleanupWikiOnTargetDelete,
  getWikiPageIdForTarget,
} from "../wiki/wikiIntegrity.js";

const DAY_MS = 86_400_000;

function roundTo(val: number, decimals = 3): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
}

function roundOrNull(val: number | null, decimals = 3): number | null {
  return val === null || !Number.isFinite(val) ? null : roundTo(val, decimals);
}

function asMoodScore(score: number): MoodScore {
  if (score <= 1) return 1;
  if (score === 2) return 2;
  if (score === 3) return 3;
  if (score === 4) return 4;
  return 5;
}

function asBulletType(raw: string): BulletType {
  return (BULLET_TYPES as readonly string[]).includes(raw)
    ? (raw as BulletType)
    : "extra";
}

function parseIsoDateMs(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return null;
  const ms = Date.UTC(
    Number.parseInt(m[1]!, 10),
    Number.parseInt(m[2]!, 10) - 1,
    Number.parseInt(m[3]!, 10),
  );
  return Number.isFinite(ms) ? ms : null;
}

function formatUtcMsIso(ms: number): string {
  const dt = new Date(ms);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = parseIsoDateMs(isoDate);
  if (ms === null) return isoDate;
  return formatUtcMsIso(ms + deltaDays * DAY_MS);
}

function diffDaysInclusive(startDate: string, endDate: string): number {
  const s = parseIsoDateMs(startDate);
  const e = parseIsoDateMs(endDate);
  if (s === null || e === null || e < s) return 1;
  return Math.round((e - s) / DAY_MS) + 1;
}

function validateIsoDate(raw: string, fieldName: string): string {
  const trimmed = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed) || parseIsoDateMs(trimmed) === null) {
    throw new HttpDomainError(
      makeBadRequestError(
        `Invalid ${fieldName}`,
        `${fieldName} must be in YYYY-MM-DD format, received "${raw}".`,
      ),
    );
  }
  return trimmed;
}

function validateCategory(raw?: string): LifeEventCategory {
  const clean = (raw ?? "milestone").trim().toLowerCase();
  if (!(LIFE_EVENT_CATEGORIES as readonly string[]).includes(clean)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid category",
        `Expected one of ${LIFE_EVENT_CATEGORIES.join(", ")}, received "${raw}".`,
      ),
    );
  }
  return clean as LifeEventCategory;
}

/**
 * Batch lookup of curated Life Events linked to a set of bullet IDs.
 */
export function getLinkedLifeEventsByBulletIds(
  db: DatabaseSync,
  bulletIds: readonly number[],
): Map<number, Array<{ id: number; title: string }>> {
  const out = new Map<number, Array<{ id: number; title: string }>>();
  if (bulletIds.length === 0) return out;

  const placeholders = bulletIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT leb.bullet_id, le.id, le.title
       FROM life_event_bullets leb
       JOIN life_events le ON le.id = leb.life_event_id
       WHERE leb.bullet_id IN (${placeholders})
       ORDER BY le.start_date DESC, le.title ASC`,
    )
    .all(...bulletIds) as Array<{ bullet_id: number; id: number; title: string }>;

  for (const r of rows) {
    const bid = Number(r.bullet_id);
    const item = { id: Number(r.id), title: r.title };
    const list = out.get(bid);
    if (list) list.push(item);
    else out.set(bid, [item]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Daily Event Stream (`Significant events today:` bullets, FR-EVT-01)
// ---------------------------------------------------------------------------

export function listDailyEventBullets(
  db: DatabaseSync,
  query: {
    q?: string;
    dateFrom?: string;
    dateTo?: string;
    unpromotedOnly?: boolean;
    page?: number;
    pageSize?: number;
  } = {},
): DailyEventsStreamResponse {
  const page = Math.max(1, Math.floor(query.page ?? 1));
  const pageSize = Math.min(
    MAX_PAGE_SIZE,
    Math.max(1, Math.floor(query.pageSize ?? DEFAULT_PAGE_SIZE)),
  );
  const offset = (page - 1) * pageSize;

  const where: string[] = ["bp.bullet_type = 'event'"];
  const params: Array<string | number> = [];

  const qTrim = (query.q ?? "").trim();
  if (qTrim) {
    where.push("LOWER(bp.text) LIKE LOWER(?)");
    params.push(`%${qTrim}%`);
  }
  if (query.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom)) {
    where.push("je.entry_date >= ?");
    params.push(query.dateFrom);
  }
  if (query.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo)) {
    where.push("je.entry_date <= ?");
    params.push(query.dateTo);
  }
  if (query.unpromotedOnly) {
    where.push(
      "NOT EXISTS (SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id)",
    );
  }

  const whereSql = `WHERE ${where.join(" AND ")}`;

  const countRow = db
    .prepare(
      `SELECT COUNT(*) AS total
       FROM bullet_points bp
       JOIN journal_entries je ON je.id = bp.journal_id
       ${whereSql}`,
    )
    .get(...params) as { total: number } | undefined;
  const total = Number(countRow?.total ?? 0);

  if (total === 0) {
    return { total: 0, page, pageSize, items: [] };
  }

  const rows = db
    .prepare(
      `SELECT
         bp.id AS bullet_id,
         bp.journal_id,
         bp.section_label,
         bp.text,
         je.entry_date,
         je.entry_time,
         je.weekday,
         m.name AS mood_name,
         m.score AS mood_score,
         m.color_hex AS mood_color_hex
       FROM bullet_points bp
       JOIN journal_entries je ON je.id = bp.journal_id
       JOIN moods m ON m.id = je.mood_id
       ${whereSql}
       ORDER BY je.entry_date DESC, je.timestamp_iso DESC, bp.bullet_index ASC
       LIMIT ? OFFSET ?`,
    )
    .all(...params, pageSize, offset) as Array<{
    bullet_id: number;
    journal_id: number;
    section_label: string;
    text: string;
    entry_date: string;
    entry_time: string;
    weekday: string;
    mood_name: string;
    mood_score: number;
    mood_color_hex: string | null;
  }>;

  const bulletIds = rows.map((r) => Number(r.bullet_id));
  const journalIds = [...new Set(rows.map((r) => Number(r.journal_id)))];
  const entityTagsMap = getEntityTagsByBulletIds(db, bulletIds);
  const linkedEventsMap = getLinkedLifeEventsByBulletIds(db, bulletIds);

  const offsetsByJournal = new Map<number, number[]>();
  if (journalIds.length > 0) {
    const placeholders = journalIds.map(() => "?").join(", ");
    const offRows = db
      .prepare(
        `SELECT ja.journal_id, a.mood_offset
         FROM journal_activities ja
         JOIN activities a ON a.id = ja.activity_id
         WHERE ja.journal_id IN (${placeholders}) AND a.mood_offset != 0`,
      )
      .all(...journalIds) as Array<{ journal_id: number; mood_offset: number }>;
    for (const r of offRows) {
      const jid = Number(r.journal_id);
      const list = offsetsByJournal.get(jid);
      if (list) list.push(Number(r.mood_offset));
      else offsetsByJournal.set(jid, [Number(r.mood_offset)]);
    }
  }

  const items: DailyEventStreamItem[] = rows.map((r) => {
    const bid = Number(r.bullet_id);
    const jid = Number(r.journal_id);
    const score = asMoodScore(Number(r.mood_score));
    const adjustedMood = computeAdjustedEntryMood(
      score,
      offsetsByJournal.get(jid) ?? [],
    );

    return {
      bulletId: bid,
      journalId: jid,
      entryDate: r.entry_date,
      entryTime: r.entry_time,
      weekday: r.weekday,
      text: r.text,
      sectionLabel: r.section_label ?? "",
      moodName: r.mood_name,
      moodScore: score,
      moodColorHex: r.mood_color_hex || MOOD_TIER_COLORS[score],
      adjustedMood: roundTo(adjustedMood, 2),
      entities: entityTagsMap.get(bid) ?? [],
      linkedLifeEvents: linkedEventsMap.get(bid) ?? [],
    };
  });

  return { total, page, pageSize, items };
}

// ---------------------------------------------------------------------------
// Curated Life Events + Before/During/After Impact (`FR-EVT-01`..`04`)
// ---------------------------------------------------------------------------

function computeWindowStats(
  db: DatabaseSync,
  dateFrom: string,
  dateTo: string,
  moodMode: MoodMode,
): EventImpactWindowStats {
  const entries = loadDashboardEntries(db, { dateFrom, dateTo });
  const dates = new Set<string>();
  const rawMoods: number[] = [];
  const adjMoods: number[] = [];
  const meanings: number[] = [];
  const words: number[] = [];
  const scaleAcc = new Map<
    string,
    { sum: number; maxSum: number; unit: string; count: number }
  >();

  for (const e of entries) {
    dates.add(e.entryDate);
    rawMoods.push(e.rawMood);
    adjMoods.push(e.adjustedMood);
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      meanings.push(e.meaningfulness);
    }
    if (
      e.isMainJournal &&
      e.wordCount !== null &&
      Number.isFinite(e.wordCount) &&
      e.wordCount > 0
    ) {
      words.push(e.wordCount);
    }
    for (const s of e.scales) {
      let acc = scaleAcc.get(s.name);
      if (!acc) {
        acc = { sum: 0, maxSum: 0, unit: s.unit, count: 0 };
        scaleAcc.set(s.name, acc);
      }
      acc.sum += s.value;
      acc.maxSum += s.maxValue;
      acc.count += 1;
    }
  }

  const avgMoodRaw = computeDailyMoodAverage(rawMoods);
  const avgMoodAdjusted = computeDailyMoodAverage(adjMoods);
  const avgMood = moodMode === "raw" ? avgMoodRaw : avgMoodAdjusted;
  const avgMeaning =
    meanings.length > 0
      ? meanings.reduce((s, v) => s + v, 0) / meanings.length
      : null;
  const avgWords =
    words.length > 0 ? words.reduce((s, v) => s + v, 0) / words.length : null;

  const scales = [...scaleAcc.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([scaleName, acc]) => ({
      scaleName,
      avgValue: roundTo(acc.sum / acc.count, 2),
      maxValue: roundTo(acc.maxSum / acc.count, 2),
      unit: acc.unit,
      count: acc.count,
    }));

  return {
    dateFrom,
    dateTo,
    dayCount: dates.size,
    entryCount: entries.length,
    avgMood: roundOrNull(avgMood, 3),
    avgMoodRaw: roundOrNull(avgMoodRaw, 3),
    avgMoodAdjusted: roundOrNull(avgMoodAdjusted, 3),
    avgMeaningfulness: roundOrNull(avgMeaning, 1),
    avgWordCount: roundOrNull(avgWords, 1),
    scales,
  };
}

export function computeLifeEventImpact(
  db: DatabaseSync,
  startDate: string,
  endDate: string | null,
  options: { windowDays?: number; moodMode?: MoodMode } = {},
): LifeEventImpactAnalysis {
  const windowDays = Math.max(
    1,
    Math.min(90, Math.floor(options.windowDays ?? 14)),
  );
  const moodMode: MoodMode = options.moodMode === "raw" ? "raw" : "adjusted";
  const effectiveEnd = endDate && endDate >= startDate ? endDate : startDate;

  const beforeTo = addDaysIso(startDate, -1);
  const beforeFrom = addDaysIso(beforeTo, -(windowDays - 1));
  const afterFrom = addDaysIso(effectiveEnd, 1);
  const afterTo = addDaysIso(afterFrom, windowDays - 1);

  const before = computeWindowStats(db, beforeFrom, beforeTo, moodMode);
  const during = computeWindowStats(db, startDate, effectiveEnd, moodMode);
  const after = computeWindowStats(db, afterFrom, afterTo, moodMode);

  const allScaleNames = new Set<string>([
    ...before.scales.map((s) => s.scaleName),
    ...during.scales.map((s) => s.scaleName),
    ...after.scales.map((s) => s.scaleName),
  ]);

  const beforeScaleMap = new Map(before.scales.map((s) => [s.scaleName, s.avgValue]));
  const duringScaleMap = new Map(during.scales.map((s) => [s.scaleName, s.avgValue]));
  const afterScaleMap = new Map(after.scales.map((s) => [s.scaleName, s.avgValue]));

  const scaleDeltas = [...allScaleNames].sort().map((scaleName) => {
    const bVal = beforeScaleMap.get(scaleName);
    const dVal = duringScaleMap.get(scaleName);
    const aVal = afterScaleMap.get(scaleName);
    return {
      scaleName,
      duringVsBefore:
        bVal !== undefined && dVal !== undefined ? roundTo(dVal - bVal, 2) : null,
      afterVsBefore:
        bVal !== undefined && aVal !== undefined ? roundTo(aVal - bVal, 2) : null,
    };
  });

  return {
    windowDays,
    moodMode,
    before,
    during,
    after,
    deltas: {
      duringVsBeforeMood:
        before.avgMood !== null && during.avgMood !== null
          ? roundTo(during.avgMood - before.avgMood, 3)
          : null,
      afterVsBeforeMood:
        before.avgMood !== null && after.avgMood !== null
          ? roundTo(after.avgMood - before.avgMood, 3)
          : null,
      duringVsBeforeMeaningfulness:
        before.avgMeaningfulness !== null && during.avgMeaningfulness !== null
          ? roundTo(during.avgMeaningfulness - before.avgMeaningfulness, 1)
          : null,
      afterVsBeforeMeaningfulness:
        before.avgMeaningfulness !== null && after.avgMeaningfulness !== null
          ? roundTo(after.avgMeaningfulness - before.avgMeaningfulness, 1)
          : null,
      scales: scaleDeltas,
    },
  };
}

function hydrateLifeEventSummaries(
  db: DatabaseSync,
  rows: Array<{
    id: number;
    title: string;
    start_date: string;
    end_date: string | null;
    category: string;
    summary: string;
    created_at: string;
    updated_at: string;
  }>,
  moodMode: MoodMode,
): LifeEventSummaryRecord[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => Number(r.id));
  const placeholders = ids.map(() => "?").join(", ");

  const bulletCounts = new Map<number, number>();
  const bcRows = db
    .prepare(
      `SELECT life_event_id, COUNT(*) AS cnt
       FROM life_event_bullets
       WHERE life_event_id IN (${placeholders})
       GROUP BY life_event_id`,
    )
    .all(...ids) as Array<{ life_event_id: number; cnt: number }>;
  for (const r of bcRows) {
    bulletCounts.set(Number(r.life_event_id), Number(r.cnt));
  }

  const entitiesMap = new Map<
    number,
    Array<{ entityId: number; canonicalName: string; entityType: EntityType }>
  >();
  const entRows = db
    .prepare(
      `SELECT lee.life_event_id, e.id AS entity_id, e.canonical_name, e.entity_type
       FROM life_event_entities lee
       JOIN entities e ON e.id = lee.entity_id
       WHERE lee.life_event_id IN (${placeholders})
       ORDER BY e.canonical_name ASC`,
    )
    .all(...ids) as Array<{
    life_event_id: number;
    entity_id: number;
    canonical_name: string;
    entity_type: string;
  }>;

  for (const r of entRows) {
    const lid = Number(r.life_event_id);
    const item = {
      entityId: Number(r.entity_id),
      canonicalName: r.canonical_name,
      entityType: r.entity_type as EntityType,
    };
    const list = entitiesMap.get(lid);
    if (list) list.push(item);
    else entitiesMap.set(lid, [item]);
  }

  const aliasesMap = new Map<number, LifeEventAliasRecord[]>();
  const aliasRows = db
    .prepare(
      `SELECT id, life_event_id, alias_text, normalized_alias, created_at
       FROM life_event_aliases
       WHERE life_event_id IN (${placeholders})
       ORDER BY alias_text ASC`,
    )
    .all(...ids) as Array<{
    id: number;
    life_event_id: number;
    alias_text: string;
    normalized_alias: string;
    created_at: string;
  }>;
  for (const r of aliasRows) {
    const lid = Number(r.life_event_id);
    const item: LifeEventAliasRecord = {
      id: Number(r.id),
      lifeEventId: lid,
      aliasText: r.alias_text,
      normalizedAlias: r.normalized_alias,
      createdAt: r.created_at,
    };
    const list = aliasesMap.get(lid);
    if (list) list.push(item);
    else aliasesMap.set(lid, [item]);
  }

  // Single batched entry load covering all returned life events (eliminates N+1 DB queries)
  let minStart = rows[0]!.start_date;
  let maxEnd =
    rows[0]!.end_date && rows[0]!.end_date >= rows[0]!.start_date
      ? rows[0]!.end_date
      : rows[0]!.start_date;
  for (const r of rows) {
    if (r.start_date < minStart) minStart = r.start_date;
    const effEnd = r.end_date && r.end_date >= r.start_date ? r.end_date : r.start_date;
    if (effEnd > maxEnd) maxEnd = effEnd;
  }

  const spannedEntries = loadDashboardEntries(db, {
    dateFrom: minStart,
    dateTo: maxEnd,
  });

  return rows.map((r) => {
    const id = Number(r.id);
    const endDate = r.end_date ?? null;
    const effectiveEnd = endDate && endDate >= r.start_date ? endDate : r.start_date;
    const moodVals: number[] = [];
    for (const e of spannedEntries) {
      if (e.entryDate >= r.start_date && e.entryDate <= effectiveEnd) {
        moodVals.push(moodMode === "raw" ? e.rawMood : e.adjustedMood);
      }
    }
    const duringAvgMood = roundOrNull(computeDailyMoodAverage(moodVals), 3);

    return {
      id,
      title: r.title,
      startDate: r.start_date,
      endDate,
      category: r.category as LifeEventCategory,
      summary: r.summary ?? "",
      durationDays: diffDaysInclusive(r.start_date, effectiveEnd),
      linkedBulletCount: bulletCounts.get(id) ?? 0,
      aliases: aliasesMap.get(id) ?? [],
      linkedEntities: entitiesMap.get(id) ?? [],
      duringAvgMood,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export function listLifeEvents(
  db: DatabaseSync,
  query: {
    q?: string;
    category?: LifeEventCategory;
    dateFrom?: string;
    dateTo?: string;
    moodMode?: MoodMode;
  } = {},
): { total: number; items: LifeEventSummaryRecord[] } {
  const moodMode: MoodMode = query.moodMode === "raw" ? "raw" : "adjusted";
  const where: string[] = [];
  const params: Array<string | number> = [];

  const qTrim = (query.q ?? "").trim();
  if (qTrim) {
    where.push(
      `(LOWER(title) LIKE LOWER(?) OR LOWER(summary) LIKE LOWER(?) OR EXISTS (
          SELECT 1 FROM life_event_aliases lea
          WHERE lea.life_event_id = life_events.id AND LOWER(lea.alias_text) LIKE LOWER(?)
       ))`,
    );
    params.push(`%${qTrim}%`, `%${qTrim}%`, `%${qTrim}%`);
  }
  if (query.category) {
    where.push("category = ?");
    params.push(query.category);
  }
  if (query.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom)) {
    where.push("COALESCE(end_date, start_date) >= ?");
    params.push(query.dateFrom);
  }
  if (query.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo)) {
    where.push("start_date <= ?");
    params.push(query.dateTo);
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT id, title, start_date, end_date, category, summary, created_at, updated_at
       FROM life_events
       ${whereSql}
       ORDER BY start_date DESC, id DESC`,
    )
    .all(...params) as Array<{
    id: number;
    title: string;
    start_date: string;
    end_date: string | null;
    category: string;
    summary: string;
    created_at: string;
    updated_at: string;
  }>;

  const items = hydrateLifeEventSummaries(db, rows, moodMode);
  return { total: items.length, items };
}

export function getLifeEventDetail(
  db: DatabaseSync,
  id: number,
  options: { windowDays?: number; moodMode?: MoodMode } = {},
): LifeEventDetailResponse {
  const moodMode: MoodMode = options.moodMode === "raw" ? "raw" : "adjusted";
  const row = db
    .prepare(
      `SELECT id, title, start_date, end_date, category, summary, created_at, updated_at
       FROM life_events WHERE id = ?`,
    )
    .get(id) as
    | {
        id: number;
        title: string;
        start_date: string;
        end_date: string | null;
        category: string;
        summary: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${id}.`),
    );
  }

  const [summary] = hydrateLifeEventSummaries(db, [row], moodMode);
  const bulletRows = db
    .prepare(
      `SELECT
         bp.id AS bullet_id,
         bp.journal_id,
         bp.bullet_type,
         bp.section_label,
         bp.text,
         je.entry_date,
         je.entry_time,
         je.weekday,
         m.name AS mood_name,
         m.score AS mood_score,
         m.color_hex AS mood_color_hex
       FROM life_event_bullets leb
       JOIN bullet_points bp ON bp.id = leb.bullet_id
       JOIN journal_entries je ON je.id = bp.journal_id
       JOIN moods m ON m.id = je.mood_id
       WHERE leb.life_event_id = ?
       ORDER BY je.entry_date ASC, je.timestamp_iso ASC`,
    )
    .all(id) as Array<{
    bullet_id: number;
    journal_id: number;
    bullet_type: string;
    section_label: string;
    text: string;
    entry_date: string;
    entry_time: string;
    weekday: string;
    mood_name: string;
    mood_score: number;
    mood_color_hex: string | null;
  }>;

  const linkedBullets: LifeEventLinkedBullet[] = bulletRows.map((r) => {
    const score = asMoodScore(Number(r.mood_score));
    return {
      bulletId: Number(r.bullet_id),
      journalId: Number(r.journal_id),
      entryDate: r.entry_date,
      entryTime: r.entry_time,
      weekday: r.weekday,
      bulletType: asBulletType(r.bullet_type),
      sectionLabel: r.section_label ?? "",
      text: r.text,
      moodName: r.mood_name,
      moodScore: score,
      moodColorHex: r.mood_color_hex || MOOD_TIER_COLORS[score],
    };
  });

  const impact = computeLifeEventImpact(db, row.start_date, row.end_date ?? null, {
    windowDays: options.windowDays ?? 14,
    moodMode,
  });

  return {
    event: summary!,
    linkedBullets,
    impact,
    wikiPageId: getWikiPageIdForTarget(db, "life_event", id),
  };
}

export function createLifeEvent(
  db: DatabaseSync,
  req: CreateLifeEventRequest,
  now: () => Date = () => new Date(),
): LifeEventDetailResponse {
  const title = (req.title ?? "").trim();
  if (!title) {
    throw new HttpDomainError(
      makeBadRequestError("Title required", "Provide a non-empty Life Event title."),
    );
  }

  const startDate = validateIsoDate(req.startDate ?? "", "startDate");
  let endDate: string | null = null;
  if (req.endDate && req.endDate.trim()) {
    endDate = validateIsoDate(req.endDate, "endDate");
    if (endDate < startDate) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid date range",
          `endDate (${endDate}) cannot be earlier than startDate (${startDate}).`,
        ),
      );
    }
  }
  const category = validateCategory(req.category);
  const summary = (req.summary ?? "").trim();
  const nowIso = now().toISOString();

  const createdId = withTransaction(db, () => {
    const res = db
      .prepare(
        `INSERT INTO life_events (title, start_date, end_date, category, summary, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(title, startDate, endDate, category, summary, nowIso, nowIso);
    const id = Number(res.lastInsertRowid);

    if (Array.isArray(req.bulletIds) && req.bulletIds.length > 0) {
      const checkBullet = db.prepare("SELECT id FROM bullet_points WHERE id = ?");
      const linkBullet = db.prepare(
        "INSERT OR IGNORE INTO life_event_bullets (life_event_id, bullet_id, created_at) VALUES (?, ?, ?)",
      );
      const selectBulletEntities = db.prepare(
        "SELECT DISTINCT entity_id FROM bullet_entity_mentions WHERE bullet_id = ?",
      );
      const linkEnt = db.prepare(
        "INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at) VALUES (?, ?, ?)",
      );

      for (const bid of req.bulletIds) {
        if (!Number.isInteger(bid) || !checkBullet.get(bid)) continue;
        linkBullet.run(id, bid, nowIso);
        // Automatically carry over entities mentioned in the promoted bullet
        const mentioned = selectBulletEntities.all(bid) as Array<{ entity_id: number }>;
        for (const m of mentioned) {
          linkEnt.run(id, Number(m.entity_id), nowIso);
        }
      }
    }

    if (Array.isArray(req.entityIds) && req.entityIds.length > 0) {
      const checkEntity = db.prepare("SELECT id FROM entities WHERE id = ?");
      const linkEnt = db.prepare(
        "INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at) VALUES (?, ?, ?)",
      );
      for (const eid of req.entityIds) {
        if (!Number.isInteger(eid) || !checkEntity.get(eid)) continue;
        linkEnt.run(id, eid, nowIso);
      }
    }

    return id;
  });

  return getLifeEventDetail(db, createdId);
}

export function updateLifeEvent(
  db: DatabaseSync,
  id: number,
  req: UpdateLifeEventRequest,
  now: () => Date = () => new Date(),
): LifeEventDetailResponse {
  const existing = db
    .prepare(
      "SELECT id, title, start_date, end_date, category, summary FROM life_events WHERE id = ?",
    )
    .get(id) as
    | {
        id: number;
        title: string;
        start_date: string;
        end_date: string | null;
        category: string;
        summary: string;
      }
    | undefined;

  if (!existing) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${id}.`),
    );
  }

  const nextTitle =
    req.title !== undefined ? req.title.trim() : existing.title;
  if (!nextTitle) {
    throw new HttpDomainError(
      makeBadRequestError("Title required", "Life Event title cannot be empty."),
    );
  }
  const nextStart =
    req.startDate !== undefined
      ? validateIsoDate(req.startDate, "startDate")
      : existing.start_date;

  let nextEnd: string | null = existing.end_date ?? null;
  if (req.endDate !== undefined) {
    if (req.endDate === null || req.endDate.trim() === "") {
      nextEnd = null;
    } else {
      nextEnd = validateIsoDate(req.endDate, "endDate");
    }
  }
  if (nextEnd && nextEnd < nextStart) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid date range",
        `endDate (${nextEnd}) cannot be earlier than startDate (${nextStart}).`,
      ),
    );
  }

  const nextCategory =
    req.category !== undefined
      ? validateCategory(req.category)
      : (existing.category as LifeEventCategory);
  const nextSummary =
    req.summary !== undefined ? req.summary.trim() : existing.summary;

  db.prepare(
    `UPDATE life_events
     SET title = ?, start_date = ?, end_date = ?, category = ?, summary = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextTitle,
    nextStart,
    nextEnd,
    nextCategory,
    nextSummary,
    now().toISOString(),
    id,
  );

  return getLifeEventDetail(db, id);
}

export function deleteLifeEvent(
  db: DatabaseSync,
  id: number,
): { deletedId: number } {
  return withTransaction(db, () => {
    const res = db.prepare("DELETE FROM life_events WHERE id = ?").run(id);
    if (Number(res.changes ?? 0) === 0) {
      throw new HttpDomainError(
        makeNotFoundError("Life Event not found", `No Life Event found with id ${id}.`),
      );
    }
    cleanupWikiOnTargetDelete(db, "life_event", id);
    return { deletedId: id };
  });
}

export function linkBulletToLifeEvent(
  db: DatabaseSync,
  lifeEventId: number,
  bulletId: number,
  now: () => Date = () => new Date(),
): LifeEventDetailResponse {
  if (!db.prepare("SELECT 1 FROM life_events WHERE id = ?").get(lifeEventId)) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${lifeEventId}.`),
    );
  }
  if (!db.prepare("SELECT 1 FROM bullet_points WHERE id = ?").get(bulletId)) {
    throw new HttpDomainError(
      makeNotFoundError("Bullet not found", `No bullet found with id ${bulletId}.`),
    );
  }
  db.prepare(
    "INSERT OR IGNORE INTO life_event_bullets (life_event_id, bullet_id, created_at) VALUES (?, ?, ?)",
  ).run(lifeEventId, bulletId, now().toISOString());
  return getLifeEventDetail(db, lifeEventId);
}

export function unlinkBulletFromLifeEvent(
  db: DatabaseSync,
  lifeEventId: number,
  bulletId: number,
): LifeEventDetailResponse {
  if (!db.prepare("SELECT 1 FROM life_events WHERE id = ?").get(lifeEventId)) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${lifeEventId}.`),
    );
  }
  db.prepare(
    "DELETE FROM life_event_bullets WHERE life_event_id = ? AND bullet_id = ?",
  ).run(lifeEventId, bulletId);
  return getLifeEventDetail(db, lifeEventId);
}

export function linkEntityToLifeEvent(
  db: DatabaseSync,
  lifeEventId: number,
  entityId: number,
  now: () => Date = () => new Date(),
): LifeEventDetailResponse {
  if (!db.prepare("SELECT 1 FROM life_events WHERE id = ?").get(lifeEventId)) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${lifeEventId}.`),
    );
  }
  if (!db.prepare("SELECT 1 FROM entities WHERE id = ?").get(entityId)) {
    throw new HttpDomainError(
      makeNotFoundError("Entity not found", `No entity found with id ${entityId}.`),
    );
  }
  db.prepare(
    "INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at) VALUES (?, ?, ?)",
  ).run(lifeEventId, entityId, now().toISOString());
  return getLifeEventDetail(db, lifeEventId);
}

export function unlinkEntityFromLifeEvent(
  db: DatabaseSync,
  lifeEventId: number,
  entityId: number,
): LifeEventDetailResponse {
  if (!db.prepare("SELECT 1 FROM life_events WHERE id = ?").get(lifeEventId)) {
    throw new HttpDomainError(
      makeNotFoundError("Life Event not found", `No Life Event found with id ${lifeEventId}.`),
    );
  }
  db.prepare(
    "DELETE FROM life_event_entities WHERE life_event_id = ? AND entity_id = ?",
  ).run(lifeEventId, entityId);
  return getLifeEventDetail(db, lifeEventId);
}

export function addLifeEventAlias(
  db: DatabaseSync,
  lifeEventId: number,
  aliasText: string,
  now: () => Date = () => new Date(),
): LifeEventAliasRecord {
  const evt = db
    .prepare("SELECT id, title FROM life_events WHERE id = ?")
    .get(lifeEventId) as { id: number; title: string } | undefined;
  if (!evt) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Life Event not found",
        `No Life Event found with id ${lifeEventId}.`,
      ),
    );
  }

  const trimmed = (aliasText ?? "").trim();
  const normalized = normalizeEntityKey(trimmed);
  if (!trimmed || !normalized) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Alias required",
        "Alias text cannot be empty.",
      ),
    );
  }

  if (normalizeEntityKey(evt.title) === normalized) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Alias matches title",
        `"${trimmed}" is already the title of this Life Event.`,
      ),
    );
  }

  const dup = db
    .prepare(
      `SELECT lea.life_event_id, le.title
       FROM life_event_aliases lea
       JOIN life_events le ON le.id = lea.life_event_id
       WHERE lea.normalized_alias = ?`,
    )
    .get(normalized) as { life_event_id: number; title: string } | undefined;
  if (dup) {
    throw new HttpDomainError({
      code: "CONFLICT",
      title: "Alias already exists",
      message: `"${trimmed}" is already assigned to Life Event "${dup.title}".`,
      steps: ["Remove the existing alias or choose a distinct alias."],
      httpStatusHint: 409,
    });
  }

  const nowIso = now().toISOString();
  const res = db
    .prepare(
      `INSERT INTO life_event_aliases (life_event_id, alias_text, normalized_alias, created_at)
       VALUES (?, ?, ?, ?)`,
    )
    .run(lifeEventId, trimmed, normalized, nowIso);

  return {
    id: Number(res.lastInsertRowid),
    lifeEventId,
    aliasText: trimmed,
    normalizedAlias: normalized,
    createdAt: nowIso,
  };
}

export function deleteLifeEventAlias(
  db: DatabaseSync,
  lifeEventId: number,
  aliasId: number,
): { deletedAliasId: number } {
  const res = db
    .prepare(
      "DELETE FROM life_event_aliases WHERE id = ? AND life_event_id = ?",
    )
    .run(aliasId, lifeEventId);
  if (Number(res.changes ?? 0) === 0) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Life Event alias not found",
        `No alias found with id ${aliasId} on Life Event ${lifeEventId}.`,
      ),
    );
  }
  return { deletedAliasId: aliasId };
}

/**
 * Lists curated Life Events overlapping the active dashboard window for TrendChart overlay (`FR-EVT-04`).
 */
export function listTimelineMarkers(
  db: DatabaseSync,
  dateFrom?: string | null,
  dateTo?: string | null,
): LifeEventTimelineMarker[] {
  const where: string[] = [];
  const params: string[] = [];
  if (dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(dateFrom)) {
    where.push("COALESCE(end_date, start_date) >= ?");
    params.push(dateFrom);
  }
  if (dateTo && /^\d{4}-\d{2}-\d{2}$/.test(dateTo)) {
    where.push("start_date <= ?");
    params.push(dateTo);
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT id, title, start_date, end_date, category, summary
       FROM life_events
       ${whereSql}
       ORDER BY start_date ASC, id ASC`,
    )
    .all(...params) as Array<{
    id: number;
    title: string;
    start_date: string;
    end_date: string | null;
    category: string;
    summary: string;
  }>;

  return rows.map((r) => ({
    id: Number(r.id),
    title: r.title,
    startDate: r.start_date,
    endDate: r.end_date ?? null,
    category: r.category as LifeEventCategory,
    summary: r.summary ?? "",
  }));
}
