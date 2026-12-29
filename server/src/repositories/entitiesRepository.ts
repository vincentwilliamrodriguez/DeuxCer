import type { DatabaseSync } from "node:sqlite";
import {
  BULLET_TYPES,
  ENTITY_TYPES,
  MOOD_TIER_COLORS,
} from "../../../shared/constants.js";
import { computeAdjustedEntryMood } from "../../../shared/moodMath.js";
import type {
  BlocklistAddRequest,
  BulkDeleteEntitiesRequest,
  BulkDeleteEntitiesResponse,
  BulletEntityAttachRequest,
  BulletEntityTag,
  BulletType,
  CreateEntityRequest,
  EntityAliasRecord,
  EntityAliasSource,
  EntityBlocklistRecord,
  EntityCoActivityRecord,
  EntityCoOccurrenceRecord,
  EntityDetailResponse,
  EntityDirectoryQuery,
  EntityDirectoryResponse,
  EntityMentionBulletRecord,
  EntityMentionSource,
  EntityScanResult,
  EntitySummaryRecord,
  EntityTimelinePoint,
  EntityType,
  LifeEventCategory,
  MoodMode,
  MoodScore,
  UpdateEntityRequest,
} from "../../../shared/types.js";
import { findSmartCaseMatches } from "../../../shared/smartMatch.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../config.js";
import { withTransaction } from "../db/connection.js";
import {
  cleanEntitySurface,
  normalizeEntityKey,
} from "../entities/nerPreFilter.js";
import {
  cleanupWikiOnTargetDelete,
  getWikiPageIdForTarget,
  reconcileWikiOnEntityMerge,
} from "../wiki/wikiIntegrity.js";

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

function roundTo(val: number, decimals = 3): number {
  const f = 10 ** decimals;
  return Math.round(val * f) / f;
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

function validateEntityType(raw: string): EntityType {
  const upper = raw.trim().toUpperCase();
  if (!(ENTITY_TYPES as readonly string[]).includes(upper)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid entity type",
        `Expected one of ${ENTITY_TYPES.join(", ")}, received "${raw}".`,
      ),
    );
  }
  return upper as EntityType;
}

function formatMonthLabel(yearMonth: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!m) return yearMonth;
  const idx = Number.parseInt(m[2]!, 10) - 1;
  return `${MONTH_SHORT[idx] ?? m[2]} ${m[1]!.slice(2)}`;
}

interface EntryMoodInfo {
  journalId: number;
  entryDate: string;
  rawMood: number;
  adjustedMood: number;
  meaningfulness: number | null;
}

/**
 * Loads entry-level mood (raw + clamped adjusted) and meaningfulness for baseline
 * and entity mood/meaningfulness lift analytics.
 */
function loadEntryMoodLookup(db: DatabaseSync): {
  byJournalId: Map<number, EntryMoodInfo>;
  baselineMoodRaw: number | null;
  baselineMoodAdjusted: number | null;
  baselineMeaningfulness: number | null;
} {
  const entryRows = db
    .prepare(
      `SELECT
         je.id,
         je.entry_date,
         m.score AS mood_score,
         em.value AS meaningfulness
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       LEFT JOIN entry_metrics em
         ON em.journal_id = je.id AND em.metric_slug = 'meaningfulness'`,
    )
    .all() as Array<{
    id: number;
    entry_date: string;
    mood_score: number;
    meaningfulness: number | null;
  }>;

  const offsetRows = db
    .prepare(
      `SELECT ja.journal_id, a.mood_offset
       FROM journal_activities ja
       JOIN activities a ON a.id = ja.activity_id
       WHERE a.mood_offset != 0`,
    )
    .all() as Array<{ journal_id: number; mood_offset: number }>;

  const offsetsByJournal = new Map<number, number[]>();
  for (const row of offsetRows) {
    const jid = Number(row.journal_id);
    const list = offsetsByJournal.get(jid);
    if (list) list.push(Number(row.mood_offset));
    else offsetsByJournal.set(jid, [Number(row.mood_offset)]);
  }

  const byJournalId = new Map<number, EntryMoodInfo>();
  let rawSum = 0;
  let adjSum = 0;
  let meaningSum = 0;
  let meaningCount = 0;

  for (const row of entryRows) {
    const jid = Number(row.id);
    const rawMood = asMoodScore(Number(row.mood_score));
    const adjustedMood = computeAdjustedEntryMood(
      rawMood,
      offsetsByJournal.get(jid) ?? [],
    );
    const meaningfulness =
      row.meaningfulness !== null && row.meaningfulness !== undefined
        ? Number(row.meaningfulness)
        : null;

    byJournalId.set(jid, {
      journalId: jid,
      entryDate: row.entry_date,
      rawMood,
      adjustedMood,
      meaningfulness,
    });

    rawSum += rawMood;
    adjSum += adjustedMood;
    if (meaningfulness !== null && Number.isFinite(meaningfulness)) {
      meaningSum += meaningfulness;
      meaningCount += 1;
    }
  }

  const n = entryRows.length;
  return {
    byJournalId,
    baselineMoodRaw: n > 0 ? rawSum / n : null,
    baselineMoodAdjusted: n > 0 ? adjSum / n : null,
    baselineMeaningfulness: meaningCount > 0 ? meaningSum / meaningCount : null,
  };
}

function loadAliasesByEntity(db: DatabaseSync): Map<number, EntityAliasRecord[]> {
  const rows = db
    .prepare(
      `SELECT id, entity_id, alias_text, normalized_alias, source, created_at
       FROM entity_aliases
       ORDER BY alias_text ASC`,
    )
    .all() as Array<{
    id: number;
    entity_id: number;
    alias_text: string;
    normalized_alias: string;
    source: string;
    created_at: string;
  }>;

  const map = new Map<number, EntityAliasRecord[]>();
  for (const r of rows) {
    const entityId = Number(r.entity_id);
    const rec: EntityAliasRecord = {
      id: Number(r.id),
      entityId,
      aliasText: r.alias_text,
      normalizedAlias: r.normalized_alias,
      source: r.source as EntityAliasSource,
      createdAt: r.created_at,
    };
    const list = map.get(entityId);
    if (list) list.push(rec);
    else map.set(entityId, [rec]);
  }
  return map;
}

/**
 * Batch lookup of entity tags attached to a set of bullet IDs.
 */
export function getEntityTagsByBulletIds(
  db: DatabaseSync,
  bulletIds: readonly number[],
): Map<number, BulletEntityTag[]> {
  const out = new Map<number, BulletEntityTag[]>();
  if (bulletIds.length === 0) return out;

  const placeholders = bulletIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT
         m.bullet_id,
         m.entity_id,
         e.canonical_name,
         e.entity_type,
         m.matched_text,
         m.source,
         m.confidence
       FROM bullet_entity_mentions m
       JOIN entities e ON e.id = m.entity_id
       WHERE m.bullet_id IN (${placeholders})
       ORDER BY CASE m.source WHEN 'manual' THEN 0 WHEN 'dictionary' THEN 1 ELSE 2 END,
                e.canonical_name ASC`,
    )
    .all(...bulletIds) as Array<{
    bullet_id: number;
    entity_id: number;
    canonical_name: string;
    entity_type: string;
    matched_text: string;
    source: string;
    confidence: number | null;
  }>;

  const seenPerBullet = new Map<number, Set<number>>();
  for (const r of rows) {
    const bid = Number(r.bullet_id);
    const eid = Number(r.entity_id);
    let seen = seenPerBullet.get(bid);
    if (!seen) {
      seen = new Set<number>();
      seenPerBullet.set(bid, seen);
    }
    if (seen.has(eid)) continue;
    seen.add(eid);

    const tag: BulletEntityTag = {
      entityId: eid,
      canonicalName: r.canonical_name,
      entityType: r.entity_type as EntityType,
      matchedText: r.matched_text,
      source: r.source as EntityMentionSource,
      confidence: r.confidence !== null ? Number(r.confidence) : null,
    };
    const list = out.get(bid);
    if (list) list.push(tag);
    else out.set(bid, [tag]);
  }
  return out;
}

/**
 * Computes the searchable Entity Directory with analytics (mention counts,
 * first/last seen, avg mood, mood lift, meaningfulness delta).
 */
export function listEntities(
  db: DatabaseSync,
  query: EntityDirectoryQuery = {},
): EntityDirectoryResponse {
  const moodMode: MoodMode = query.moodMode === "raw" ? "raw" : "adjusted";
  const lookup = loadEntryMoodLookup(db);
  const baselineMood =
    moodMode === "raw" ? lookup.baselineMoodRaw : lookup.baselineMoodAdjusted;
  const baselineMeaning = lookup.baselineMeaningfulness;

  const entityRows = db
    .prepare(
      `SELECT id, canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at
       FROM entities`,
    )
    .all() as Array<{
    id: number;
    canonical_name: string;
    normalized_name: string;
    entity_type: string;
    review_status: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }>;

  const blocklistRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM entity_blocklist")
    .get() as { cnt: number } | undefined;
  const blocklistCount = Number(blocklistRow?.cnt ?? 0);

  const aliasesMap = loadAliasesByEntity(db);

  // Load all mentions joined with bullet -> journal
  const mentionRows = db
    .prepare(
      `SELECT
         m.entity_id,
         m.bullet_id,
         COALESCE(m.occurrence_count, 1) AS occurrence_count,
         bp.journal_id,
         je.entry_date
       FROM bullet_entity_mentions m
       JOIN bullet_points bp ON bp.id = m.bullet_id
       JOIN journal_entries je ON je.id = bp.journal_id`,
    )
    .all() as Array<{
    entity_id: number;
    bullet_id: number;
    occurrence_count: number;
    journal_id: number;
    entry_date: string;
  }>;

  interface StatsAcc {
    mentionCount: number;
    bullets: Set<number>;
    journals: Set<number>;
    dates: Set<string>;
    firstSeen: string | null;
    lastSeen: string | null;
  }

  const statsMap = new Map<number, StatsAcc>();
  for (const r of mentionRows) {
    const eid = Number(r.entity_id);
    let acc = statsMap.get(eid);
    if (!acc) {
      acc = {
        mentionCount: 0,
        bullets: new Set(),
        journals: new Set(),
        dates: new Set(),
        firstSeen: null,
        lastSeen: null,
      };
      statsMap.set(eid, acc);
    }
    acc.mentionCount += Math.max(1, Number(r.occurrence_count) || 1);
    acc.bullets.add(Number(r.bullet_id));
    acc.journals.add(Number(r.journal_id));
    acc.dates.add(r.entry_date);
    if (!acc.firstSeen || r.entry_date < acc.firstSeen) acc.firstSeen = r.entry_date;
    if (!acc.lastSeen || r.entry_date > acc.lastSeen) acc.lastSeen = r.entry_date;
  }

  // Also index meaningfulness by date so standalone `X% meaningful` rows on the same date count for entity days
  const meaningByDate = new Map<string, number[]>();
  for (const info of lookup.byJournalId.values()) {
    if (info.meaningfulness !== null && Number.isFinite(info.meaningfulness)) {
      const list = meaningByDate.get(info.entryDate);
      if (list) list.push(info.meaningfulness);
      else meaningByDate.set(info.entryDate, [info.meaningfulness]);
    }
  }

  let unreviewedCount = 0;
  let reviewedCount = 0;

  const allItems: EntitySummaryRecord[] = entityRows.map((row) => {
    const id = Number(row.id);
    const reviewStatus =
      row.review_status === "reviewed" ? "reviewed" : "unreviewed";
    if (reviewStatus === "reviewed") reviewedCount += 1;
    else unreviewedCount += 1;

    const acc = statsMap.get(id);
    let avgMood: number | null = null;
    let moodLift: number | null = null;
    let avgMeaningfulness: number | null = null;
    let meaningfulnessDelta: number | null = null;

    if (acc && acc.journals.size > 0) {
      let moodSum = 0;
      let moodCnt = 0;
      for (const jid of acc.journals) {
        const info = lookup.byJournalId.get(jid);
        if (!info) continue;
        moodSum += moodMode === "raw" ? info.rawMood : info.adjustedMood;
        moodCnt += 1;
      }
      if (moodCnt > 0) {
        avgMood = roundTo(moodSum / moodCnt, 3);
        if (baselineMood !== null) {
          moodLift = roundTo(avgMood - baselineMood, 3);
        }
      }

      let mSum = 0;
      let mCnt = 0;
      for (const date of acc.dates) {
        const vals = meaningByDate.get(date);
        if (!vals) continue;
        for (const v of vals) {
          mSum += v;
          mCnt += 1;
        }
      }
      if (mCnt > 0) {
        avgMeaningfulness = roundTo(mSum / mCnt, 1);
        if (baselineMeaning !== null) {
          meaningfulnessDelta = roundTo(avgMeaningfulness - baselineMeaning, 1);
        }
      }
    }

    return {
      id,
      canonicalName: row.canonical_name,
      normalizedName: row.normalized_name,
      entityType: row.entity_type as EntityType,
      reviewStatus,
      notes: row.notes ?? "",
      aliases: aliasesMap.get(id) ?? [],
      mentionCount: acc?.mentionCount ?? 0,
      bulletCount: acc?.bullets.size ?? 0,
      dayCount: acc?.dates.size ?? 0,
      firstSeen: acc?.firstSeen ?? null,
      lastSeen: acc?.lastSeen ?? null,
      avgMood,
      moodLift,
      avgMeaningfulness,
      meaningfulnessDelta,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });

  // Apply directory filters
  const qLower = (query.q ?? "").trim().toLowerCase();
  let filtered = allItems;
  if (qLower) {
    filtered = filtered.filter(
      (item) =>
        item.canonicalName.toLowerCase().includes(qLower) ||
        item.notes.toLowerCase().includes(qLower) ||
        item.aliases.some((a) => a.aliasText.toLowerCase().includes(qLower)),
    );
  }
  if (query.entityType) {
    filtered = filtered.filter((item) => item.entityType === query.entityType);
  }
  if (query.reviewStatus) {
    filtered = filtered.filter((item) => item.reviewStatus === query.reviewStatus);
  }

  // Sort
  const sortBy = query.sortBy ?? "mentions";
  filtered.sort((a, b) => {
    if (sortBy === "name") {
      return a.canonicalName.localeCompare(b.canonicalName);
    }
    if (sortBy === "lastSeen") {
      const cmp = (b.lastSeen ?? "").localeCompare(a.lastSeen ?? "");
      return cmp !== 0 ? cmp : b.mentionCount - a.mentionCount;
    }
    if (sortBy === "moodLift") {
      const av = a.moodLift ?? -999;
      const bv = b.moodLift ?? -999;
      return bv !== av ? bv - av : b.mentionCount - a.mentionCount;
    }
    if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount;
    return a.canonicalName.localeCompare(b.canonicalName);
  });

  return {
    total: filtered.length,
    unreviewedCount,
    reviewedCount,
    blocklistCount,
    baselineMood: baselineMood !== null ? roundTo(baselineMood, 3) : null,
    baselineMeaningfulness:
      baselineMeaning !== null ? roundTo(baselineMeaning, 1) : null,
    items: filtered,
  };
}

/**
 * Full entity detail view: analytics, mention timeline, co-occurring entities/activities,
 * linked life events, and chronological mentioning bullets drill-down.
 */
export function getEntityDetail(
  db: DatabaseSync,
  entityId: number,
  moodMode: MoodMode = "adjusted",
): EntityDetailResponse {
  const row = db
    .prepare(
      `SELECT id, canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at
       FROM entities WHERE id = ?`,
    )
    .get(entityId) as
    | {
        id: number;
        canonical_name: string;
        normalized_name: string;
        entity_type: string;
        review_status: string;
        notes: string;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Entity not found",
        `No canonical entity found with id ${entityId}.`,
      ),
    );
  }

  const lookup = loadEntryMoodLookup(db);
  const baselineMood =
    moodMode === "raw" ? lookup.baselineMoodRaw : lookup.baselineMoodAdjusted;
  const baselineMeaning = lookup.baselineMeaningfulness;

  const aliasRows = db
    .prepare(
      `SELECT id, entity_id, alias_text, normalized_alias, source, created_at
       FROM entity_aliases
       WHERE entity_id = ?
       ORDER BY alias_text ASC`,
    )
    .all(entityId) as Array<{
    id: number;
    entity_id: number;
    alias_text: string;
    normalized_alias: string;
    source: string;
    created_at: string;
  }>;
  const aliases: EntityAliasRecord[] = aliasRows.map((a) => ({
    id: Number(a.id),
    entityId: Number(a.entity_id),
    aliasText: a.alias_text,
    normalizedAlias: a.normalized_alias,
    source: a.source as EntityAliasSource,
    createdAt: a.created_at,
  }));

  // Chronological mentioning bullets
  const mentionRows = db
    .prepare(
      `SELECT
         m.id AS mention_id,
         m.bullet_id,
         m.matched_text,
         m.source,
         m.confidence,
         COALESCE(m.occurrence_count, 1) AS occurrence_count,
         bp.journal_id,
         bp.bullet_type,
         bp.section_label,
         bp.text,
         je.entry_date,
         je.entry_time,
         je.weekday,
         md.name AS mood_name,
         md.score AS mood_score,
         md.color_hex AS mood_color_hex
       FROM bullet_entity_mentions m
       JOIN bullet_points bp ON bp.id = m.bullet_id
       JOIN journal_entries je ON je.id = bp.journal_id
       JOIN moods md ON md.id = je.mood_id
       WHERE m.entity_id = ?
       ORDER BY je.entry_date DESC, je.timestamp_iso DESC, bp.bullet_index ASC`,
    )
    .all(entityId) as Array<{
    mention_id: number;
    bullet_id: number;
    matched_text: string;
    source: string;
    confidence: number | null;
    occurrence_count: number;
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

  const mentions: EntityMentionBulletRecord[] = mentionRows.map((r) => {
    const jid = Number(r.journal_id);
    const score = asMoodScore(Number(r.mood_score));
    const info = lookup.byJournalId.get(jid);
    return {
      mentionId: Number(r.mention_id),
      bulletId: Number(r.bullet_id),
      journalId: jid,
      entryDate: r.entry_date,
      entryTime: r.entry_time,
      weekday: r.weekday,
      bulletType: asBulletType(r.bullet_type),
      sectionLabel: r.section_label ?? "",
      text: r.text,
      matchedText: r.matched_text,
      source: r.source as EntityMentionSource,
      confidence: r.confidence !== null ? Number(r.confidence) : null,
      occurrenceCount: Math.max(1, Number(r.occurrence_count) || 1),
      moodName: r.mood_name,
      moodScore: score,
      moodColorHex: r.mood_color_hex || MOOD_TIER_COLORS[score],
      adjustedMood: info ? roundTo(info.adjustedMood, 2) : score,
    };
  });

  // Compute summary stats for this single entity without scanning all other entities
  const bulletSet = new Set<number>();
  const journalSet = new Set<number>();
  const dateSet = new Set<string>();
  let totalOccurrences = 0;
  let firstSeen: string | null = null;
  let lastSeen: string | null = null;

  for (const m of mentions) {
    totalOccurrences += m.occurrenceCount;
    bulletSet.add(m.bulletId);
    journalSet.add(m.journalId);
    dateSet.add(m.entryDate);
    if (!firstSeen || m.entryDate < firstSeen) firstSeen = m.entryDate;
    if (!lastSeen || m.entryDate > lastSeen) lastSeen = m.entryDate;
  }

  let avgMood: number | null = null;
  let moodLift: number | null = null;
  let avgMeaningfulness: number | null = null;
  let meaningfulnessDelta: number | null = null;

  if (journalSet.size > 0) {
    let moodSum = 0;
    let moodCnt = 0;
    for (const jid of journalSet) {
      const info = lookup.byJournalId.get(jid);
      if (!info) continue;
      moodSum += moodMode === "raw" ? info.rawMood : info.adjustedMood;
      moodCnt += 1;
    }
    if (moodCnt > 0) {
      avgMood = roundTo(moodSum / moodCnt, 3);
      if (baselineMood !== null) {
        moodLift = roundTo(avgMood - baselineMood, 3);
      }
    }

    let mSum = 0;
    let mCnt = 0;
    for (const info of lookup.byJournalId.values()) {
      if (
        dateSet.has(info.entryDate) &&
        info.meaningfulness !== null &&
        Number.isFinite(info.meaningfulness)
      ) {
        mSum += info.meaningfulness;
        mCnt += 1;
      }
    }
    if (mCnt > 0) {
      avgMeaningfulness = roundTo(mSum / mCnt, 1);
      if (baselineMeaning !== null) {
        meaningfulnessDelta = roundTo(avgMeaningfulness - baselineMeaning, 1);
      }
    }
  }

  const entity: EntitySummaryRecord = {
    id: Number(row.id),
    canonicalName: row.canonical_name,
    normalizedName: row.normalized_name,
    entityType: row.entity_type as EntityType,
    reviewStatus: row.review_status === "reviewed" ? "reviewed" : "unreviewed",
    notes: row.notes ?? "",
    aliases,
    mentionCount: totalOccurrences,
    bulletCount: bulletSet.size,
    dayCount: dateSet.size,
    firstSeen,
    lastSeen,
    avgMood,
    moodLift,
    avgMeaningfulness,
    meaningfulnessDelta,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  // Daily mention timeline (YYYY-MM-DD) for compact calendar heatmap
  const timelineBuckets = new Map<
    string,
    { mentionCount: number; moodSum: number; moodCnt: number }
  >();
  for (const m of mentions) {
    const key = m.entryDate;
    let b = timelineBuckets.get(key);
    if (!b) {
      b = { mentionCount: 0, moodSum: 0, moodCnt: 0 };
      timelineBuckets.set(key, b);
    }
    b.mentionCount += m.occurrenceCount;
    const val = moodMode === "raw" ? m.moodScore : m.adjustedMood;
    b.moodSum += val;
    b.moodCnt += 1;
  }

  const timeline: EntityTimelinePoint[] = [...timelineBuckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucketKey, b]) => ({
      bucketKey,
      label: bucketKey,
      mentionCount: b.mentionCount,
      avgMood: b.moodCnt > 0 ? roundTo(b.moodSum / b.moodCnt, 2) : null,
    }));

  // Co-occurring entities (appearing on the same entry_date)
  const mentionedDates = [...new Set(mentions.map((m) => m.entryDate))];
  const coOccurringEntities: EntityCoOccurrenceRecord[] = [];
  if (mentionedDates.length > 0) {
    const placeholders = mentionedDates.map(() => "?").join(", ");
    const coRows = db
      .prepare(
        `SELECT
           e.id AS entity_id,
           e.canonical_name,
           e.entity_type,
           je.id AS journal_id,
           je.entry_date
         FROM bullet_entity_mentions m
         JOIN entities e ON e.id = m.entity_id
         JOIN bullet_points bp ON bp.id = m.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         WHERE je.entry_date IN (${placeholders}) AND e.id != ?`,
      )
      .all(...mentionedDates, entityId) as Array<{
      entity_id: number;
      canonical_name: string;
      entity_type: string;
      journal_id: number;
      entry_date: string;
    }>;

    const coMap = new Map<
      number,
      {
        canonicalName: string;
        entityType: EntityType;
        dates: Set<string>;
        journals: Set<number>;
      }
    >();
    for (const r of coRows) {
      const id = Number(r.entity_id);
      let entry = coMap.get(id);
      if (!entry) {
        entry = {
          canonicalName: r.canonical_name,
          entityType: r.entity_type as EntityType,
          dates: new Set(),
          journals: new Set(),
        };
        coMap.set(id, entry);
      }
      entry.dates.add(r.entry_date);
      entry.journals.add(Number(r.journal_id));
    }

    for (const [id, entry] of coMap.entries()) {
      let sum = 0;
      let cnt = 0;
      for (const jid of entry.journals) {
        const info = lookup.byJournalId.get(jid);
        if (!info) continue;
        sum += moodMode === "raw" ? info.rawMood : info.adjustedMood;
        cnt += 1;
      }
      coOccurringEntities.push({
        entityId: id,
        canonicalName: entry.canonicalName,
        entityType: entry.entityType,
        coCount: entry.dates.size,
        avgMood: cnt > 0 ? roundTo(sum / cnt, 2) : null,
      });
    }

    coOccurringEntities.sort(
      (a, b) => b.coCount - a.coCount || a.canonicalName.localeCompare(b.canonicalName),
    );
  }

  // Co-occurring activities (on the same journal_entries)
  const mentionedJournalIds = [...new Set(mentions.map((m) => m.journalId))];
  const coOccurringActivities: EntityCoActivityRecord[] = [];
  if (mentionedJournalIds.length > 0) {
    const placeholders = mentionedJournalIds.map(() => "?").join(", ");
    const actRows = db
      .prepare(
        `SELECT a.id AS activity_id, a.name AS activity_name, ja.journal_id
         FROM journal_activities ja
         JOIN activities a ON a.id = ja.activity_id
         WHERE ja.journal_id IN (${placeholders})`,
      )
      .all(...mentionedJournalIds) as Array<{
      activity_id: number;
      activity_name: string;
      journal_id: number;
    }>;

    const actMap = new Map<
      number,
      { name: string; journals: Set<number> }
    >();
    for (const r of actRows) {
      const id = Number(r.activity_id);
      let entry = actMap.get(id);
      if (!entry) {
        entry = { name: r.activity_name, journals: new Set() };
        actMap.set(id, entry);
      }
      entry.journals.add(Number(r.journal_id));
    }

    for (const [id, entry] of actMap.entries()) {
      let sum = 0;
      let cnt = 0;
      for (const jid of entry.journals) {
        const info = lookup.byJournalId.get(jid);
        if (!info) continue;
        sum += moodMode === "raw" ? info.rawMood : info.adjustedMood;
        cnt += 1;
      }
      coOccurringActivities.push({
        activityId: id,
        activityName: entry.name,
        coCount: entry.journals.size,
        avgMood: cnt > 0 ? roundTo(sum / cnt, 2) : null,
      });
    }
    coOccurringActivities.sort(
      (a, b) => b.coCount - a.coCount || a.activityName.localeCompare(b.activityName),
    );
  }

  // Linked life events
  const linkedEventRows = db
    .prepare(
      `SELECT le.id, le.title, le.start_date, le.end_date, le.category
       FROM life_event_entities lee
       JOIN life_events le ON le.id = lee.life_event_id
       WHERE lee.entity_id = ?
       ORDER BY le.start_date DESC`,
    )
    .all(entityId) as Array<{
    id: number;
    title: string;
    start_date: string;
    end_date: string | null;
    category: string;
  }>;

  return {
    entity,
    timeline,
    coOccurringEntities: coOccurringEntities.slice(0, 10),
    coOccurringActivities: coOccurringActivities.slice(0, 10),
    linkedLifeEvents: linkedEventRows.map((r) => ({
      id: Number(r.id),
      title: r.title,
      startDate: r.start_date,
      endDate: r.end_date ?? null,
      category: r.category as LifeEventCategory,
    })),
    mentions,
    wikiPageId: getWikiPageIdForTarget(db, "entity", entityId),
  };
}

// ---------------------------------------------------------------------------
// Curation CRUD: Create, Update, Delete, Aliases, Merge, Blocklist
// ---------------------------------------------------------------------------

export function createEntity(
  db: DatabaseSync,
  req: CreateEntityRequest,
  now: () => Date = () => new Date(),
): EntityDetailResponse {
  const canonicalName = cleanEntitySurface(req.canonicalName ?? "");
  const normalizedName = normalizeEntityKey(canonicalName);
  if (!canonicalName || !normalizedName) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Entity name required",
        "Provide a non-empty canonical entity name.",
      ),
    );
  }
  const entityType = validateEntityType(req.entityType ?? "PERSON");
  const notes = typeof req.notes === "string" ? req.notes.trim() : "";
  const nowIso = now().toISOString();

  const existing = db
    .prepare("SELECT id, canonical_name FROM entities WHERE normalized_name = ?")
    .get(normalizedName) as { id: number; canonical_name: string } | undefined;
  if (existing) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Entity already exists",
        `An entity named "${existing.canonical_name}" already exists.`,
      ),
    );
  }

  const createdId = withTransaction(db, () => {
    // If user explicitly creates a previously blocklisted term, remove it from blocklist
    db.prepare("DELETE FROM entity_blocklist WHERE normalized_term = ?").run(
      normalizedName,
    );

    const res = db
      .prepare(
        `INSERT INTO entities (canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
         VALUES (?, ?, ?, 'reviewed', ?, ?, ?)`,
      )
      .run(canonicalName, normalizedName, entityType, notes, nowIso, nowIso);
    const id = Number(res.lastInsertRowid);

    if (Array.isArray(req.aliases)) {
      const insertAlias = db.prepare(
        `INSERT OR IGNORE INTO entity_aliases (entity_id, alias_text, normalized_alias, source, created_at)
         VALUES (?, ?, ?, 'manual', ?)`,
      );
      for (const rawAlias of req.aliases) {
        const cleanAlias = cleanEntitySurface(rawAlias);
        const normAlias = normalizeEntityKey(cleanAlias);
        if (!normAlias || normAlias === normalizedName) continue;
        insertAlias.run(id, cleanAlias, normAlias, nowIso);
      }
    }

    return id;
  });

  return getEntityDetail(db, createdId);
}

export function updateEntity(
  db: DatabaseSync,
  entityId: number,
  req: UpdateEntityRequest,
  now: () => Date = () => new Date(),
): EntityDetailResponse {
  const existing = db
    .prepare("SELECT id, canonical_name, normalized_name, entity_type, review_status, notes FROM entities WHERE id = ?")
    .get(entityId) as
    | {
        id: number;
        canonical_name: string;
        normalized_name: string;
        entity_type: string;
        review_status: string;
        notes: string;
      }
    | undefined;

  if (!existing) {
    throw new HttpDomainError(
      makeNotFoundError("Entity not found", `No entity found with id ${entityId}.`),
    );
  }

  let nextName = existing.canonical_name;
  let nextNorm = existing.normalized_name;
  if (req.canonicalName !== undefined) {
    const cleaned = cleanEntitySurface(req.canonicalName);
    const norm = normalizeEntityKey(cleaned);
    if (!cleaned || !norm) {
      throw new HttpDomainError(
        makeBadRequestError("Invalid name", "Canonical entity name cannot be empty."),
      );
    }
    const conflict = db
      .prepare("SELECT id, canonical_name FROM entities WHERE normalized_name = ? AND id != ?")
      .get(norm, entityId) as { id: number; canonical_name: string } | undefined;
    if (conflict) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Duplicate entity name",
          `Another entity "${conflict.canonical_name}" already uses that name. Use Merge instead.`,
        ),
      );
    }
    nextName = cleaned;
    nextNorm = norm;
  }

  const nextType =
    req.entityType !== undefined
      ? validateEntityType(req.entityType)
      : (existing.entity_type as EntityType);
  const nextNotes =
    req.notes !== undefined ? req.notes.trim() : existing.notes;
  const nextReview =
    req.reviewStatus === "reviewed" || req.reviewStatus === "unreviewed"
      ? req.reviewStatus
      : existing.review_status;

  db.prepare(
    `UPDATE entities
     SET canonical_name = ?, normalized_name = ?, entity_type = ?, review_status = ?, notes = ?, updated_at = ?
     WHERE id = ?`,
  ).run(nextName, nextNorm, nextType, nextReview, nextNotes, now().toISOString(), entityId);

  return getEntityDetail(db, entityId);
}

export function deleteEntity(db: DatabaseSync, entityId: number): { deletedId: number } {
  return withTransaction(db, () => {
    const res = db.prepare("DELETE FROM entities WHERE id = ?").run(entityId);
    if (Number(res.changes ?? 0) === 0) {
      throw new HttpDomainError(
        makeNotFoundError("Entity not found", `No entity found with id ${entityId}.`),
      );
    }
    cleanupWikiOnTargetDelete(db, "entity", entityId);
    return { deletedId: entityId };
  });
}

export function addEntityAlias(
  db: DatabaseSync,
  entityId: number,
  aliasText: string,
  source: EntityAliasSource = "manual",
  now: () => Date = () => new Date(),
): EntityAliasRecord {
  const entity = db
    .prepare("SELECT id, normalized_name FROM entities WHERE id = ?")
    .get(entityId) as { id: number; normalized_name: string } | undefined;
  if (!entity) {
    throw new HttpDomainError(
      makeNotFoundError("Entity not found", `No entity found with id ${entityId}.`),
    );
  }

  const cleaned = cleanEntitySurface(aliasText);
  const norm = normalizeEntityKey(cleaned);
  if (!cleaned || !norm) {
    throw new HttpDomainError(
      makeBadRequestError("Alias required", "Provide a non-empty alias string."),
    );
  }
  if (norm === entity.normalized_name) {
    throw new HttpDomainError(
      makeBadRequestError("Redundant alias", "Alias matches the entity's canonical name."),
    );
  }

  const existing = db
    .prepare("SELECT entity_id, alias_text FROM entity_aliases WHERE normalized_alias = ?")
    .get(norm) as { entity_id: number; alias_text: string } | undefined;
  if (existing) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Alias already exists",
        `Alias "${existing.alias_text}" is already assigned to entity #${existing.entity_id}.`,
      ),
    );
  }

  const nowIso = now().toISOString();
  const res = db
    .prepare(
      `INSERT INTO entity_aliases (entity_id, alias_text, normalized_alias, source, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(entityId, cleaned, norm, source, nowIso);

  return {
    id: Number(res.lastInsertRowid),
    entityId,
    aliasText: cleaned,
    normalizedAlias: norm,
    source,
    createdAt: nowIso,
  };
}

export function removeEntityAlias(
  db: DatabaseSync,
  entityId: number,
  aliasId: number,
): { deletedAliasId: number } {
  const res = db
    .prepare("DELETE FROM entity_aliases WHERE id = ? AND entity_id = ?")
    .run(aliasId, entityId);
  if (Number(res.changes ?? 0) === 0) {
    throw new HttpDomainError(
      makeNotFoundError("Alias not found", `No alias #${aliasId} found on entity #${entityId}.`),
    );
  }
  return { deletedAliasId: aliasId };
}

/**
 * Transactionally merges one or more source entities into a canonical target entity,
 * transferring all mentions, aliases, and life_event_entities and recording source names as aliases.
 */
export function mergeEntities(
  db: DatabaseSync,
  sourceIds: readonly number[],
  targetId: number,
  now: () => Date = () => new Date(),
): EntityDetailResponse {
  const cleanSources = [...new Set(sourceIds)].filter((id) => id !== targetId);
  if (cleanSources.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Merge requires source entities",
        "Provide at least one source entity ID distinct from targetId.",
      ),
    );
  }

  const target = db
    .prepare("SELECT id, canonical_name, normalized_name FROM entities WHERE id = ?")
    .get(targetId) as
    | { id: number; canonical_name: string; normalized_name: string }
    | undefined;
  if (!target) {
    throw new HttpDomainError(
      makeNotFoundError("Target entity not found", `No entity found with id ${targetId}.`),
    );
  }

  const nowIso = now().toISOString();

  withTransaction(db, () => {
    const getSrc = db.prepare(
      "SELECT id, canonical_name, normalized_name FROM entities WHERE id = ?",
    );
    const promoteManualMention = db.prepare(`
      UPDATE bullet_entity_mentions
      SET source = 'manual'
      WHERE entity_id = ?
        AND source != 'manual'
        AND bullet_id IN (
          SELECT bullet_id FROM bullet_entity_mentions
          WHERE entity_id = ? AND source = 'manual'
        )
    `);
    const deleteDuplicateMentions = db.prepare(`
      DELETE FROM bullet_entity_mentions
      WHERE entity_id = ?
        AND bullet_id IN (
          SELECT bullet_id FROM bullet_entity_mentions WHERE entity_id = ?
        )
    `);
    const moveMentions = db.prepare(
      "UPDATE bullet_entity_mentions SET entity_id = ? WHERE entity_id = ?",
    );
    const moveAliases = db.prepare(
      "UPDATE entity_aliases SET entity_id = ? WHERE entity_id = ?",
    );
    const selectLifeEvents = db.prepare(
      "SELECT life_event_id, created_at FROM life_event_entities WHERE entity_id = ?",
    );
    const insertLifeEventIgnore = db.prepare(
      "INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at) VALUES (?, ?, ?)",
    );
    const deleteEntityStmt = db.prepare("DELETE FROM entities WHERE id = ?");
    const insertAliasIgnore = db.prepare(
      `INSERT OR IGNORE INTO entity_aliases (entity_id, alias_text, normalized_alias, source, created_at)
       VALUES (?, ?, ?, 'manual', ?)`,
    );

    for (const srcId of cleanSources) {
      const src = getSrc.get(srcId) as
        | { id: number; canonical_name: string; normalized_name: string }
        | undefined;
      if (!src) continue;

      promoteManualMention.run(targetId, srcId);
      deleteDuplicateMentions.run(srcId, targetId);
      moveMentions.run(targetId, srcId);
      moveAliases.run(targetId, srcId);

      const leRows = selectLifeEvents.all(srcId) as Array<{
        life_event_id: number;
        created_at: string;
      }>;
      for (const le of leRows) {
        insertLifeEventIgnore.run(le.life_event_id, targetId, le.created_at);
      }

      reconcileWikiOnEntityMerge(db, srcId, src.canonical_name, targetId, nowIso);
      deleteEntityStmt.run(srcId);

      if (src.normalized_name !== target.normalized_name) {
        insertAliasIgnore.run(targetId, src.canonical_name, src.normalized_name, nowIso);
      }
    }

    db.prepare(
      "UPDATE entities SET review_status = 'reviewed', updated_at = ? WHERE id = ?",
    ).run(nowIso, targetId);
  });

  return getEntityDetail(db, targetId);
}

export function listBlocklist(db: DatabaseSync): EntityBlocklistRecord[] {
  const rows = db
    .prepare(
      `SELECT id, term, normalized_term, reason, batch_id, created_at
       FROM entity_blocklist
       ORDER BY created_at DESC, term ASC`,
    )
    .all() as Array<{
    id: number;
    term: string;
    normalized_term: string;
    reason: string;
    batch_id: string | null;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: Number(r.id),
    term: r.term,
    normalizedTerm: r.normalized_term,
    reason: r.reason ?? "",
    batchId: r.batch_id ?? null,
    createdAt: r.created_at,
  }));
}

export function addBlocklistEntry(
  db: DatabaseSync,
  req: BlocklistAddRequest,
  now: () => Date = () => new Date(),
): { entry: EntityBlocklistRecord; deletedEntityId: number | null } {
  const nowIso = now().toISOString();
  const reason = (req.reason ?? "").trim() || "Ignored by user";

  return withTransaction(db, () => {
    let term = cleanEntitySurface(req.term ?? "");
    let deletedEntityId: number | null = null;

    if (req.entityId !== undefined && Number.isInteger(req.entityId)) {
      const entity = db
        .prepare("SELECT id, canonical_name FROM entities WHERE id = ?")
        .get(req.entityId) as { id: number; canonical_name: string } | undefined;
      if (!entity) {
        throw new HttpDomainError(
          makeNotFoundError(
            "Entity not found",
            `No entity found with id ${req.entityId}.`,
          ),
        );
      }
      term = entity.canonical_name;
      cleanupWikiOnTargetDelete(db, "entity", Number(entity.id));
      db.prepare("DELETE FROM entities WHERE id = ?").run(entity.id);
      deletedEntityId = Number(entity.id);
    }

    const norm = normalizeEntityKey(term);
    if (!term || !norm) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Term required",
          "Provide a term or entityId to add to the blocklist.",
        ),
      );
    }

    // If an entity with this normalized name exists (when added by term), delete it too
    if (deletedEntityId === null) {
      const matching = db
        .prepare("SELECT id FROM entities WHERE normalized_name = ?")
        .get(norm) as { id: number } | undefined;
      if (matching) {
        cleanupWikiOnTargetDelete(db, "entity", Number(matching.id));
        db.prepare("DELETE FROM entities WHERE id = ?").run(matching.id);
        deletedEntityId = Number(matching.id);
      }
    }

    db.prepare(
      `INSERT INTO entity_blocklist (term, normalized_term, reason, batch_id, created_at)
       VALUES (?, ?, ?, NULL, ?)
       ON CONFLICT(normalized_term) DO UPDATE SET reason = excluded.reason`,
    ).run(term, norm, reason, nowIso);

    const row = db
      .prepare(
        `SELECT id, term, normalized_term, reason, batch_id, created_at
         FROM entity_blocklist WHERE normalized_term = ?`,
      )
      .get(norm) as {
      id: number;
      term: string;
      normalized_term: string;
      reason: string;
      batch_id: string | null;
      created_at: string;
    };

    return {
      entry: {
        id: Number(row.id),
        term: row.term,
        normalizedTerm: row.normalized_term,
        reason: row.reason ?? "",
        batchId: row.batch_id ?? null,
        createdAt: row.created_at,
      },
      deletedEntityId,
    };
  });
}

export function removeBlocklistEntry(
  db: DatabaseSync,
  id: number,
): { deletedId: number } {
  const res = db.prepare("DELETE FROM entity_blocklist WHERE id = ?").run(id);
  if (Number(res.changes ?? 0) === 0) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Blocklist entry not found",
        `No blocklist entry found with id ${id}.`,
      ),
    );
  }
  return { deletedId: id };
}

// ---------------------------------------------------------------------------
// Manual Bullet Entity Tagging (`FR-ENT-03`)
// ---------------------------------------------------------------------------

export function attachEntityToBullet(
  db: DatabaseSync,
  bulletId: number,
  req: BulletEntityAttachRequest,
  now: () => Date = () => new Date(),
): { bulletId: number; mentions: BulletEntityTag[] } {
  const bullet = db
    .prepare("SELECT id FROM bullet_points WHERE id = ?")
    .get(bulletId) as { id: number } | undefined;
  if (!bullet) {
    throw new HttpDomainError(
      makeNotFoundError("Bullet not found", `No journal bullet found with id ${bulletId}.`),
    );
  }

  const nowIso = now().toISOString();

  withTransaction(db, () => {
    let entityId: number;
    let matchedText: string;

    if (req.entityId !== undefined && Number.isInteger(req.entityId)) {
      const entity = db
        .prepare("SELECT id, canonical_name FROM entities WHERE id = ?")
        .get(req.entityId) as { id: number; canonical_name: string } | undefined;
      if (!entity) {
        throw new HttpDomainError(
          makeNotFoundError(
            "Entity not found",
            `No canonical entity found with id ${req.entityId}.`,
          ),
        );
      }
      entityId = Number(entity.id);
      matchedText = entity.canonical_name;
    } else if (req.canonicalName && req.canonicalName.trim()) {
      const cleaned = cleanEntitySurface(req.canonicalName);
      const norm = normalizeEntityKey(cleaned);
      if (!cleaned || !norm) {
        throw new HttpDomainError(
          makeBadRequestError("Invalid entity name", "Provide a valid entity name."),
        );
      }
      const existing = db
        .prepare("SELECT id, canonical_name FROM entities WHERE normalized_name = ?")
        .get(norm) as { id: number; canonical_name: string } | undefined;
      const aliasMatch = !existing
        ? (db
            .prepare(
              `SELECT e.id, e.canonical_name
               FROM entity_aliases ea
               JOIN entities e ON e.id = ea.entity_id
               WHERE ea.normalized_alias = ?`,
            )
            .get(norm) as { id: number; canonical_name: string } | undefined)
        : undefined;

      const resolved = existing ?? aliasMatch;
      if (resolved) {
        entityId = Number(resolved.id);
        matchedText = cleaned;
      } else {
        const entityType = validateEntityType(req.entityType ?? "PERSON");
        db.prepare("DELETE FROM entity_blocklist WHERE normalized_term = ?").run(norm);
        const res = db
          .prepare(
            `INSERT INTO entities (canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
             VALUES (?, ?, ?, 'reviewed', '', ?, ?)`,
          )
          .run(cleaned, norm, entityType, nowIso, nowIso);
        entityId = Number(res.lastInsertRowid);
        matchedText = cleaned;
      }
    } else {
      throw new HttpDomainError(
        makeBadRequestError(
          "Entity required",
          "Provide either entityId or canonicalName to tag a bullet.",
        ),
      );
    }

    const exists = db
      .prepare(
        "SELECT id FROM bullet_entity_mentions WHERE bullet_id = ? AND entity_id = ? AND source = 'manual'",
      )
      .get(bulletId, entityId) as { id: number } | undefined;

    if (!exists) {
      db.prepare(
        `INSERT INTO bullet_entity_mentions (
           bullet_id, entity_id, matched_text, source, confidence, start_offset, end_offset, created_at
         ) VALUES (?, ?, ?, 'manual', 1.0, NULL, NULL, ?)`,
      ).run(bulletId, entityId, matchedText, nowIso);
    }
  });

  const map = getEntityTagsByBulletIds(db, [bulletId]);
  return {
    bulletId,
    mentions: map.get(bulletId) ?? [],
  };
}

export function detachEntityFromBullet(
  db: DatabaseSync,
  bulletId: number,
  entityId: number,
): { bulletId: number; mentions: BulletEntityTag[] } {
  const bullet = db
    .prepare("SELECT id FROM bullet_points WHERE id = ?")
    .get(bulletId) as { id: number } | undefined;
  if (!bullet) {
    throw new HttpDomainError(
      makeNotFoundError("Bullet not found", `No journal bullet found with id ${bulletId}.`),
    );
  }

  db.prepare(
    "DELETE FROM bullet_entity_mentions WHERE bullet_id = ? AND entity_id = ?",
  ).run(bulletId, entityId);

  const map = getEntityTagsByBulletIds(db, [bulletId]);
  return {
    bulletId,
    mentions: map.get(bulletId) ?? [],
  };
}

/**
 * Per-entity non-NER scan across all journal bullets matching the entity's
 * canonical name and aliases with smart-case whole-word rules (4+ chars
 * case-insensitive, 1–3 chars case-sensitive). Syncs exact per-bullet
 * `occurrence_count` directly into `bullet_entity_mentions` while preserving
 * `manual` and `ner` source tags.
 */
export function scanEntityMentions(
  db: DatabaseSync,
  entityId: number,
  now: () => Date = () => new Date(),
): EntityScanResult {
  const entity = db
    .prepare("SELECT id, canonical_name FROM entities WHERE id = ?")
    .get(entityId) as { id: number; canonical_name: string } | undefined;
  if (!entity) {
    throw new HttpDomainError(
      makeNotFoundError("Entity not found", `No canonical entity found with id ${entityId}.`),
    );
  }

  const aliasRows = db
    .prepare("SELECT alias_text FROM entity_aliases WHERE entity_id = ?")
    .all(entityId) as Array<{ alias_text: string }>;
  const terms = [entity.canonical_name, ...aliasRows.map((a) => a.alias_text)];

  const allBullets = db
    .prepare("SELECT id, journal_id, text FROM bullet_points")
    .all() as Array<{ id: number; journal_id: number; text: string }>;

  const matchedBullets: Array<{
    bulletId: number;
    journalId: number;
    occurrenceCount: number;
    matchedText: string;
    startOffset: number;
    endOffset: number;
  }> = [];
  const matchedJournalIds = new Set<number>();
  let totalOccurrences = 0;

  for (const b of allBullets) {
    const spans = findSmartCaseMatches(b.text ?? "", terms);
    if (spans.length === 0) continue;
    const bid = Number(b.id);
    const jid = Number(b.journal_id);
    matchedJournalIds.add(jid);
    totalOccurrences += spans.length;
    matchedBullets.push({
      bulletId: bid,
      journalId: jid,
      occurrenceCount: spans.length,
      matchedText: spans[0]!.matchedText,
      startOffset: spans[0]!.start,
      endOffset: spans[0]!.end,
    });
  }

  const nowIso = now().toISOString();
  let added = 0;
  let updated = 0;
  let removed = 0;

  withTransaction(db, () => {
    const existingRows = db
      .prepare(
        `SELECT id, bullet_id, source, matched_text, start_offset, end_offset,
                COALESCE(occurrence_count, 1) AS occurrence_count
         FROM bullet_entity_mentions
         WHERE entity_id = ?`,
      )
      .all(entityId) as Array<{
      id: number;
      bullet_id: number;
      source: string;
      matched_text: string;
      start_offset: number | null;
      end_offset: number | null;
      occurrence_count: number;
    }>;

    const existingByBullet = new Map<
      number,
      {
        id: number;
        source: string;
        matched_text: string;
        start_offset: number | null;
        end_offset: number | null;
        occurrence_count: number;
      }
    >();
    for (const row of existingRows) {
      const bid = Number(row.bullet_id);
      const prev = existingByBullet.get(bid);
      // Prefer manual > ner > dictionary if duplicate rows ever exist
      const rank = (s: string) => (s === "manual" ? 0 : s === "ner" ? 1 : 2);
      if (!prev || rank(row.source) < rank(prev.source)) {
        existingByBullet.set(bid, {
          id: Number(row.id),
          source: row.source,
          matched_text: row.matched_text,
          start_offset: row.start_offset,
          end_offset: row.end_offset,
          occurrence_count: Number(row.occurrence_count) || 1,
        });
      }
    }

    const insertStmt = db.prepare(
      `INSERT INTO bullet_entity_mentions (
         bullet_id, entity_id, matched_text, source, confidence,
         start_offset, end_offset, occurrence_count, created_at
       ) VALUES (?, ?, ?, 'dictionary', 1.0, ?, ?, ?, ?)`,
    );
    const updateStmt = db.prepare(
      `UPDATE bullet_entity_mentions
       SET matched_text = ?, start_offset = ?, end_offset = ?, occurrence_count = ?
       WHERE id = ?`,
    );

    const matchedBulletIds = new Set<number>();
    for (const m of matchedBullets) {
      matchedBulletIds.add(m.bulletId);
      const existing = existingByBullet.get(m.bulletId);
      if (existing) {
        if (
          existing.occurrence_count !== m.occurrenceCount ||
          existing.matched_text !== m.matchedText ||
          existing.start_offset !== m.startOffset ||
          existing.end_offset !== m.endOffset
        ) {
          updateStmt.run(
            m.matchedText,
            m.startOffset,
            m.endOffset,
            m.occurrenceCount,
            existing.id,
          );
          updated += 1;
        }
      } else {
        insertStmt.run(
          m.bulletId,
          entityId,
          m.matchedText,
          m.startOffset,
          m.endOffset,
          m.occurrenceCount,
          nowIso,
        );
        added += 1;
      }
    }

    const deleteStmt = db.prepare("DELETE FROM bullet_entity_mentions WHERE id = ?");
    for (const row of existingRows) {
      if (row.source === "dictionary" && !matchedBulletIds.has(Number(row.bullet_id))) {
        deleteStmt.run(Number(row.id));
        removed += 1;
      }
    }

    db.prepare("UPDATE entities SET updated_at = ? WHERE id = ?").run(nowIso, entityId);
  });

  return {
    entityId,
    canonicalName: entity.canonical_name,
    bulletsMatched: matchedBullets.length,
    entriesMatched: matchedJournalIds.size,
    totalOccurrences,
    added,
    updated,
    removed,
  };
}

/**
 * Deletes all entities whose total mention count (sum of `occurrence_count`)
 * is strictly less than `maxMentionsExclusive`, optionally filtered by entityType.
 * Optionally adds deleted canonical names to `entity_blocklist` (default true).
 */
export function bulkDeleteLowMentionEntities(
  db: DatabaseSync,
  input: BulkDeleteEntitiesRequest,
  now: () => Date = () => new Date(),
): BulkDeleteEntitiesResponse {
  const threshold = Number(input.maxMentionsExclusive);
  if (!Number.isInteger(threshold) || threshold < 1) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid threshold",
        "maxMentionsExclusive must be a positive integer (>= 1).",
      ),
    );
  }

  let entityTypeFilter: EntityType | null = null;
  if (input.entityType !== undefined && input.entityType !== null && String(input.entityType).trim() !== "") {
    const upper = String(input.entityType).trim().toUpperCase();
    if (!(ENTITY_TYPES as readonly string[]).includes(upper)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid entity type",
          `Entity type must be one of: ${ENTITY_TYPES.join(", ")}.`,
        ),
      );
    }
    entityTypeFilter = upper as EntityType;
  }

  const addToBlocklist = input.addToBlocklist !== false;
  const nowIso = now().toISOString();

  let deletedIds: number[] = [];
  let blocklistedCount = 0;

  withTransaction(db, () => {
    const whereClause = entityTypeFilter ? "WHERE e.entity_type = ?" : "";
    const params: Array<string | number> = entityTypeFilter
      ? [entityTypeFilter, threshold]
      : [threshold];

    const targets = db
      .prepare(
        `SELECT
           e.id,
           e.canonical_name,
           e.normalized_name,
           COALESCE(SUM(COALESCE(m.occurrence_count, 1)), 0) AS mention_total
         FROM entities e
         LEFT JOIN bullet_entity_mentions m ON m.entity_id = e.id
         ${whereClause}
         GROUP BY e.id
         HAVING mention_total < ?`,
      )
      .all(...params) as Array<{
      id: number;
      canonical_name: string;
      normalized_name: string;
      mention_total: number;
    }>;

    if (targets.length === 0) return;

    const insertBlock = db.prepare(
      `INSERT OR IGNORE INTO entity_blocklist (term, normalized_term, reason, batch_id, created_at)
       VALUES (?, ?, ?, NULL, ?)`,
    );
    const deleteStmt = db.prepare("DELETE FROM entities WHERE id = ?");
    const reason = `Bulk deleted (< ${threshold} mentions)`;

    for (const t of targets) {
      const id = Number(t.id);
      if (addToBlocklist) {
        const res = insertBlock.run(t.canonical_name, t.normalized_name, reason, nowIso);
        blocklistedCount += Number(res.changes ?? 0);
      }
      cleanupWikiOnTargetDelete(db, "entity", id);
      deleteStmt.run(id);
      deletedIds.push(id);
    }
  });

  return {
    deletedCount: deletedIds.length,
    blocklistedCount,
    deletedIds,
  };
}
