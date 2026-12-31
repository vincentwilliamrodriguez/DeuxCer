import { withTransaction, type SqlDb } from "../../../shared/sqlDb.js";
import {
  BULLET_TYPES,
  DEFAULT_WIKI_TYPOGRAPHY,
  WIKI_CUSTOM_INSTRUCTIONS_SETTING_KEY,
  WIKI_DEFAULT_BULLET_CAP,
  WIKI_DEFAULT_FULL_DAY_LIMIT,
  WIKI_TYPOGRAPHY_SETTING_KEY,
} from "../../../shared/constants.js";
import { parseJournalDateReferences } from "../../../shared/journalDateRefs.js";
import { computeAdjustedEntryMood } from "../../../shared/moodMath.js";
import type {
  BulletType,
  EntityType,
  LifeEventCategory,
  MoodMode,
  RagDateRange,
  RagEvidenceItem,
  RagMatchReason,
  UpdateWikiPageRequest,
  WikiBacklinkRecord,
  WikiByTargetResponse,
  WikiCustomFact,
  WikiEntityLiveInfobox,
  WikiExcerptMode,
  WikiHubQuery,
  WikiHubResponse,
  WikiLifeEventLiveInfobox,
  WikiLinkSuggestion,
  WikiListSpacing,
  WikiLiveInfobox,
  WikiPageDetailResponse,
  WikiPageSummaryRecord,
  WikiPromptRelayGenerateRequest,
  WikiPromptRelayGenerateResponse,
  WikiPromptRelayHeaderStats,
  WikiPromptRelayPreviewResponse,
  WikiResolvedLink,
  WikiRevisionRecord,
  WikiRevisionSource,
  WikiTargetType,
  WikiTextAlign,
  WikiTypographySettings,
} from "../../../shared/types.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../../../shared/errors.js";
import { normalizeEntityKey } from "../entities/nerPreFilter.js";
import { getEntityDetail } from "./entitiesRepository.js";
import { getLifeEventDetail } from "./eventsRepository.js";
import {
  computeInfoDiff,
  computeLineDiff,
  extractDateCitations,
  extractPlainExcerpt,
  extractWikiLinkTokens,
  normalizeWikiMarkdown,
  parseWikiRelayResponse,
} from "../wiki/wikiLinks.js";
import {
  buildHybridExcerpt,
  buildWikiPromptText,
  formatEvidenceLine,
  getTemplateGroupForTarget,
  selectFullTextDates,
  selectStratifiedEvidence,
  type EvidenceBulletCandidate,
} from "../wiki/wikiPromptRelay.js";

function asBulletType(raw: string): BulletType {
  return (BULLET_TYPES as readonly string[]).includes(raw)
    ? (raw as BulletType)
    : "extra";
}

function parseCustomFacts(rawJson: string | null | undefined): WikiCustomFact[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    const out: WikiCustomFact[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as WikiCustomFact).label === "string" &&
        typeof (item as WikiCustomFact).value === "string"
      ) {
        const label = (item as WikiCustomFact).label.trim();
        const value = (item as WikiCustomFact).value.trim();
        if (label && value) {
          out.push({ label, value });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

function sanitizeCustomFacts(facts: readonly WikiCustomFact[]): WikiCustomFact[] {
  const out: WikiCustomFact[] = [];
  for (const item of facts) {
    if (!item || typeof item !== "object") continue;
    const label = typeof item.label === "string" ? item.label.trim().slice(0, 80) : "";
    const value = typeof item.value === "string" ? item.value.trim().slice(0, 240) : "";
    if (label && value) {
      out.push({ label, value });
    }
  }
  return out;
}

import {
  cleanupWikiOnTargetDelete,
  getWikiPageIdForTarget,
  reconcileWikiOnEntityMerge,
} from "../wiki/wikiIntegrity.js";

export {
  cleanupWikiOnTargetDelete,
  getWikiPageIdForTarget,
  reconcileWikiOnEntityMerge,
};

// ---------------------------------------------------------------------------
// Global Custom Prompt Instructions (`app_settings`)
// ---------------------------------------------------------------------------

export function getWikiCustomInstructions(db: SqlDb): string {
  const row = db
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .get(WIKI_CUSTOM_INSTRUCTIONS_SETTING_KEY) as
    | { value_json: string }
    | undefined;
  if (!row) return "";
  try {
    const parsed = JSON.parse(row.value_json);
    if (typeof parsed === "string") return parsed;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { customInstructions?: unknown }).customInstructions ===
        "string"
    ) {
      return (parsed as { customInstructions: string }).customInstructions;
    }
    return "";
  } catch {
    return row.value_json ?? "";
  }
}

export function setWikiCustomInstructions(
  db: SqlDb,
  customInstructions: string,
  now: () => Date = () => new Date(),
): string {
  const cleaned = typeof customInstructions === "string" ? customInstructions.trim() : "";
  const nowIso = now().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(
    WIKI_CUSTOM_INSTRUCTIONS_SETTING_KEY,
    JSON.stringify(cleaned),
    nowIso,
  );
  return cleaned;
}

function clampTypography(raw: Partial<WikiTypographySettings> | null | undefined, base: WikiTypographySettings = DEFAULT_WIKI_TYPOGRAPHY): WikiTypographySettings {
  const fontSizeRaw = typeof raw?.fontSizePx === "number" && Number.isFinite(raw.fontSizePx) ? raw.fontSizePx : base.fontSizePx;
  const lineHeightRaw = typeof raw?.lineHeight === "number" && Number.isFinite(raw.lineHeight) ? raw.lineHeight : base.lineHeight;
  const textAlign: WikiTextAlign = raw?.textAlign === "left" || raw?.textAlign === "justify" ? raw.textAlign : base.textAlign;
  const paragraphIndent = typeof raw?.paragraphIndent === "boolean" ? raw.paragraphIndent : base.paragraphIndent;
  const listSpacing: WikiListSpacing =
    raw?.listSpacing === "compact" || raw?.listSpacing === "comfortable" || raw?.listSpacing === "relaxed"
      ? raw.listSpacing
      : base.listSpacing;
  return {
    fontSizePx: Math.round(Math.max(13, Math.min(18, fontSizeRaw)) * 2) / 2,
    lineHeight: Math.round(Math.max(1.5, Math.min(2.0, lineHeightRaw)) * 100) / 100,
    textAlign,
    paragraphIndent,
    listSpacing,
  };
}

export function getWikiTypographySettings(db: SqlDb): WikiTypographySettings {
  const row = db
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .get(WIKI_TYPOGRAPHY_SETTING_KEY) as { value_json: string } | undefined;
  if (!row) return { ...DEFAULT_WIKI_TYPOGRAPHY };
  try {
    const parsed = JSON.parse(row.value_json) as Partial<WikiTypographySettings>;
    return clampTypography(parsed, DEFAULT_WIKI_TYPOGRAPHY);
  } catch {
    return { ...DEFAULT_WIKI_TYPOGRAPHY };
  }
}

export function setWikiTypographySettings(
  db: SqlDb,
  partial: Partial<WikiTypographySettings>,
  now: () => Date = () => new Date(),
): WikiTypographySettings {
  const current = getWikiTypographySettings(db);
  const next = clampTypography(partial, current);
  const nowIso = now().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(WIKI_TYPOGRAPHY_SETTING_KEY, JSON.stringify(next), nowIso);
  return next;
}

// ---------------------------------------------------------------------------
// Link Resolution & Materialization
// ---------------------------------------------------------------------------

interface TargetLookupIndex {
  entitiesByNorm: Map<
    string,
    { id: number; canonicalName: string; entityType: EntityType }
  >;
  aliasesByNorm: Map<
    string,
    { id: number; canonicalName: string; entityType: EntityType }
  >;
  eventsByNorm: Map<
    string,
    { id: number; title: string; category: LifeEventCategory }
  >;
  eventAliasesByNorm: Map<
    string,
    { id: number; title: string; category: LifeEventCategory }
  >;
  wikiPageIdByKey: Map<string, number>;
}

function buildTargetLookupIndex(db: SqlDb): TargetLookupIndex {
  const entitiesByNorm = new Map<
    string,
    { id: number; canonicalName: string; entityType: EntityType }
  >();
  const aliasesByNorm = new Map<
    string,
    { id: number; canonicalName: string; entityType: EntityType }
  >();
  const eventsByNorm = new Map<
    string,
    { id: number; title: string; category: LifeEventCategory }
  >();
  const eventAliasesByNorm = new Map<
    string,
    { id: number; title: string; category: LifeEventCategory }
  >();
  const wikiPageIdByKey = new Map<string, number>();

  const entRows = db
    .prepare(
      "SELECT id, canonical_name, normalized_name, entity_type FROM entities",
    )
    .all() as Array<{
    id: number;
    canonical_name: string;
    normalized_name: string;
    entity_type: string;
  }>;
  for (const r of entRows) {
    entitiesByNorm.set(r.normalized_name, {
      id: Number(r.id),
      canonicalName: r.canonical_name,
      entityType: r.entity_type as EntityType,
    });
  }

  const aliasRows = db
    .prepare(
      `SELECT ea.normalized_alias, e.id, e.canonical_name, e.entity_type
       FROM entity_aliases ea
       JOIN entities e ON e.id = ea.entity_id`,
    )
    .all() as Array<{
    normalized_alias: string;
    id: number;
    canonical_name: string;
    entity_type: string;
  }>;
  for (const r of aliasRows) {
    aliasesByNorm.set(r.normalized_alias, {
      id: Number(r.id),
      canonicalName: r.canonical_name,
      entityType: r.entity_type as EntityType,
    });
  }

  const evtRows = db
    .prepare("SELECT id, title, category FROM life_events")
    .all() as Array<{ id: number; title: string; category: string }>;
  for (const r of evtRows) {
    const key = normalizeEntityKey(r.title);
    if (key && !eventsByNorm.has(key)) {
      eventsByNorm.set(key, {
        id: Number(r.id),
        title: r.title,
        category: r.category as LifeEventCategory,
      });
    }
  }

  const evtAliasRows = db
    .prepare(
      `SELECT lea.normalized_alias, le.id, le.title, le.category
       FROM life_event_aliases lea
       JOIN life_events le ON le.id = lea.life_event_id`,
    )
    .all() as Array<{
    normalized_alias: string;
    id: number;
    title: string;
    category: string;
  }>;
  for (const r of evtAliasRows) {
    eventAliasesByNorm.set(r.normalized_alias, {
      id: Number(r.id),
      title: r.title,
      category: r.category as LifeEventCategory,
    });
  }

  const wpRows = db
    .prepare("SELECT id, target_type, target_id FROM wiki_pages")
    .all() as Array<{ id: number; target_type: string; target_id: number }>;
  for (const r of wpRows) {
    wikiPageIdByKey.set(`${r.target_type}:${Number(r.target_id)}`, Number(r.id));
  }

  return {
    entitiesByNorm,
    aliasesByNorm,
    eventsByNorm,
    eventAliasesByNorm,
    wikiPageIdByKey,
  };
}

export function resolveWikiLinksForBody(
  db: SqlDb,
  bodyMd: string,
  precomputedIndex?: TargetLookupIndex,
  currentTarget?: { targetType: WikiTargetType; targetId: number },
): WikiResolvedLink[] {
  const tokens = extractWikiLinkTokens(bodyMd);
  if (tokens.length === 0) return [];

  const idx = precomputedIndex ?? buildTargetLookupIndex(db);
  const resolved: WikiResolvedLink[] = [];

  for (const rawLabel of tokens) {
    const norm = normalizeEntityKey(rawLabel);
    const entMatch =
      idx.entitiesByNorm.get(norm) ?? idx.aliasesByNorm.get(norm);
    const evtMatch =
      idx.eventsByNorm.get(norm) ?? idx.eventAliasesByNorm.get(norm);

    const makeEntityLink = (
      match: NonNullable<typeof entMatch>,
    ): WikiResolvedLink => {
      const wpId = idx.wikiPageIdByKey.get(`entity:${match.id}`) ?? null;
      return {
        rawLabel,
        targetType: "entity",
        targetId: match.id,
        canonicalLabel: match.canonicalName,
        entityType: match.entityType,
        category: null,
        hasWikiPage: wpId !== null,
        wikiPageId: wpId,
      };
    };

    const makeEventLink = (
      match: NonNullable<typeof evtMatch>,
    ): WikiResolvedLink => {
      const wpId = idx.wikiPageIdByKey.get(`life_event:${match.id}`) ?? null;
      return {
        rawLabel,
        targetType: "life_event",
        targetId: match.id,
        canonicalLabel: match.title,
        entityType: null,
        category: match.category,
        hasWikiPage: wpId !== null,
        wikiPageId: wpId,
      };
    };

    // 1. Prioritize currentTarget first so self-links (title/name + aliases) never get hijacked
    //    by a same-named Entity or Life Event.
    if (currentTarget) {
      if (
        currentTarget.targetType === "life_event" &&
        evtMatch &&
        evtMatch.id === currentTarget.targetId
      ) {
        resolved.push(makeEventLink(evtMatch));
        continue;
      }
      if (
        currentTarget.targetType === "entity" &&
        entMatch &&
        entMatch.id === currentTarget.targetId
      ) {
        resolved.push(makeEntityLink(entMatch));
        continue;
      }
    }

    // 2. When both an Entity and a Life Event match, prefer whichever already has a Wiki page,
    //    or prefer the curated Life Event over an uncreated same-named EVENT entity.
    if (entMatch && evtMatch) {
      const entWpId = idx.wikiPageIdByKey.get(`entity:${entMatch.id}`) ?? null;
      const evtWpId = idx.wikiPageIdByKey.get(`life_event:${evtMatch.id}`) ?? null;
      if (evtWpId !== null && entWpId === null) {
        resolved.push(makeEventLink(evtMatch));
      } else if (entWpId !== null && evtWpId === null) {
        resolved.push(makeEntityLink(entMatch));
      } else if (entMatch.entityType === "EVENT") {
        resolved.push(makeEventLink(evtMatch));
      } else {
        resolved.push(makeEntityLink(entMatch));
      }
      continue;
    }

    if (entMatch) {
      resolved.push(makeEntityLink(entMatch));
      continue;
    }

    if (evtMatch) {
      resolved.push(makeEventLink(evtMatch));
      continue;
    }

    resolved.push({
      rawLabel,
      targetType: null,
      targetId: null,
      canonicalLabel: null,
      entityType: null,
      category: null,
      hasWikiPage: false,
      wikiPageId: null,
    });
  }

  return resolved;
}

function materializeWikiLinks(
  db: SqlDb,
  sourcePageId: number,
  bodyMd: string,
): void {
  db.prepare("DELETE FROM wiki_links WHERE source_page_id = ?").run(
    sourcePageId,
  );
  const sourcePage = db
    .prepare("SELECT target_type, target_id FROM wiki_pages WHERE id = ?")
    .get(sourcePageId) as { target_type: string; target_id: number } | undefined;
  const currentTarget = sourcePage
    ? {
        targetType: sourcePage.target_type as WikiTargetType,
        targetId: Number(sourcePage.target_id),
      }
    : undefined;
  const selfKey = currentTarget
    ? `${currentTarget.targetType}:${currentTarget.targetId}`
    : null;

  const links = resolveWikiLinksForBody(
    db,
    normalizeWikiMarkdown(bodyMd),
    undefined,
    currentTarget,
  );
  const insertStmt = db.prepare(
    `INSERT INTO wiki_links (source_page_id, target_type, target_id, raw_label)
     VALUES (?, ?, ?, ?)`,
  );
  const seenTargets = new Set<string>();
  for (const link of links) {
    if (!link.targetType || !link.targetId) continue;
    const key = `${link.targetType}:${link.targetId}`;
    if (key === selfKey) continue; // Never create self-backlinks
    if (seenTargets.has(key)) continue;
    seenTargets.add(key);
    insertStmt.run(sourcePageId, link.targetType, link.targetId, link.rawLabel);
  }
}

// ---------------------------------------------------------------------------
// Staleness Calculation (`newMentionsCount`)
// ---------------------------------------------------------------------------

export function computeNewMentionsCount(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
  lastDraftedAt: string | null,
): number {
  if (!lastDraftedAt) return 0;

  if (targetType === "entity") {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(COALESCE(occurrence_count, 1)), 0) AS cnt
         FROM bullet_entity_mentions
         WHERE entity_id = ? AND created_at > ?`,
      )
      .get(targetId, lastDraftedAt) as { cnt: number } | undefined;
    return Number(row?.cnt ?? 0);
  }

  const evt = db
    .prepare("SELECT start_date, end_date FROM life_events WHERE id = ?")
    .get(targetId) as { start_date: string; end_date: string | null } | undefined;
  if (!evt) return 0;
  const endDate = evt.end_date ?? evt.start_date;

  const row = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM (
         SELECT leb.bullet_id AS bid
         FROM life_event_bullets leb
         WHERE leb.life_event_id = ? AND leb.created_at > ?
         UNION
         SELECT bp.id AS bid
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         WHERE je.entry_date >= ? AND je.entry_date <= ? AND je.created_at > ?
       )`,
    )
    .get(targetId, lastDraftedAt, evt.start_date, endDate, lastDraftedAt) as
    | { cnt: number }
    | undefined;
  return Number(row?.cnt ?? 0);
}

// ---------------------------------------------------------------------------
// Hub Listing, CRUD & Revisions
// ---------------------------------------------------------------------------

interface RawWikiPageRow {
  id: number;
  target_type: string;
  target_id: number;
  body_md: string;
  custom_facts_json: string;
  last_drafted_at: string | null;
  created_at: string;
  updated_at: string;
}

function loadTargetMeta(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
): {
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  mentionCount: number;
} | null {
  if (targetType === "entity") {
    const row = db
      .prepare(
        `SELECT
           e.canonical_name,
           e.entity_type,
           COALESCE(SUM(COALESCE(m.occurrence_count, 1)), 0) AS mention_count
         FROM entities e
         LEFT JOIN bullet_entity_mentions m ON m.entity_id = e.id
         WHERE e.id = ?
         GROUP BY e.id`,
      )
      .get(targetId) as
      | { canonical_name: string; entity_type: string; mention_count: number }
      | undefined;
    if (!row) return null;
    return {
      title: row.canonical_name,
      entityType: row.entity_type as EntityType,
      category: null,
      mentionCount: Number(row.mention_count ?? 0),
    };
  }

  const row = db
    .prepare(
      `SELECT
         le.title,
         le.category,
         (SELECT COUNT(*) FROM life_event_bullets leb WHERE leb.life_event_id = le.id) AS bullet_count
       FROM life_events le
       WHERE le.id = ?`,
    )
    .get(targetId) as
    | { title: string; category: string; bullet_count: number }
    | undefined;
  if (!row) return null;
  return {
    title: row.title,
    entityType: null,
    category: row.category as LifeEventCategory,
    mentionCount: Number(row.bullet_count ?? 0),
  };
}

export function listWikiPages(
  db: SqlDb,
  query: WikiHubQuery = {},
): WikiHubResponse {
  const pageRows = db
    .prepare(
      `SELECT id, target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at
       FROM wiki_pages
       ORDER BY updated_at DESC, id DESC`,
    )
    .all() as unknown as RawWikiPageRow[];

  if (pageRows.length === 0) {
    return { total: 0, staleCount: 0, items: [] };
  }

  const revCountMap = new Map<number, number>();
  const revRows = db
    .prepare("SELECT page_id, COUNT(*) AS cnt FROM wiki_revisions GROUP BY page_id")
    .all() as Array<{ page_id: number; cnt: number }>;
  for (const r of revRows) {
    revCountMap.set(Number(r.page_id), Number(r.cnt));
  }

  const backlinkCountMap = new Map<string, number>();
  const blRows = db
    .prepare(
      `SELECT wl.target_type, wl.target_id, COUNT(DISTINCT wl.source_page_id) AS cnt
       FROM wiki_links wl
       JOIN wiki_pages sp ON sp.id = wl.source_page_id
       WHERE NOT (sp.target_type = wl.target_type AND sp.target_id = wl.target_id)
       GROUP BY wl.target_type, wl.target_id`,
    )
    .all() as Array<{ target_type: string; target_id: number; cnt: number }>;
  for (const r of blRows) {
    backlinkCountMap.set(
      `${r.target_type}:${Number(r.target_id)}`,
      Number(r.cnt),
    );
  }

  const allItems: WikiPageSummaryRecord[] = [];
  for (const row of pageRows) {
    const targetType = row.target_type as WikiTargetType;
    const targetId = Number(row.target_id);
    const meta = loadTargetMeta(db, targetType, targetId);
    if (!meta) continue;

    const newMentionsCount = computeNewMentionsCount(
      db,
      targetType,
      targetId,
      row.last_drafted_at ?? null,
    );
    const customFacts = parseCustomFacts(row.custom_facts_json);

    allItems.push({
      id: Number(row.id),
      targetType,
      targetId,
      title: meta.title,
      entityType: meta.entityType,
      category: meta.category,
      excerpt: extractPlainExcerpt(row.body_md, 165),
      hasBody: row.body_md.trim().length > 0,
      mentionCount: meta.mentionCount,
      newMentionsCount,
      customFactsCount: customFacts.length,
      backlinksCount: backlinkCountMap.get(`${targetType}:${targetId}`) ?? 0,
      revisionCount: revCountMap.get(Number(row.id)) ?? 0,
      lastDraftedAt: row.last_drafted_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    });
  }

  const staleCount = allItems.filter((item) => item.newMentionsCount > 0).length;

  let filtered = allItems;
  if (query.targetType) {
    filtered = filtered.filter((i) => i.targetType === query.targetType);
  }
  if (query.entityType) {
    filtered = filtered.filter(
      (i) => i.targetType === "entity" && i.entityType === query.entityType,
    );
  }
  if (query.category) {
    filtered = filtered.filter(
      (i) => i.targetType === "life_event" && i.category === query.category,
    );
  }
  if (query.staleOnly) {
    filtered = filtered.filter((i) => i.newMentionsCount > 0);
  }
  const qNorm = (query.q ?? "").trim().toLowerCase();
  if (qNorm) {
    // Also match against raw body_md
    const bodyById = new Map<number, string>();
    for (const r of pageRows) {
      bodyById.set(Number(r.id), r.body_md.toLowerCase());
    }
    filtered = filtered.filter(
      (i) =>
        i.title.toLowerCase().includes(qNorm) ||
        (bodyById.get(i.id)?.includes(qNorm) ?? false),
    );
  }

  const sortBy = query.sortBy ?? "updated";
  filtered.sort((a, b) => {
    if (sortBy === "name") return a.title.localeCompare(b.title);
    if (sortBy === "mentions") {
      if (b.mentionCount !== a.mentionCount) return b.mentionCount - a.mentionCount;
      return a.title.localeCompare(b.title);
    }
    if (sortBy === "stale") {
      if (b.newMentionsCount !== a.newMentionsCount) {
        return b.newMentionsCount - a.newMentionsCount;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    }
    // default "updated"
    return b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id;
  });

  return {
    total: filtered.length,
    staleCount,
    items: filtered,
  };
}

function buildLiveInfobox(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
  moodMode: MoodMode,
  wikiPageIdByKey: Map<string, number>,
): WikiLiveInfobox {
  if (targetType === "entity") {
    const detail = getEntityDetail(db, targetId, moodMode);
    const box: WikiEntityLiveInfobox = {
      kind: "entity",
      entityId: detail.entity.id,
      canonicalName: detail.entity.canonicalName,
      entityType: detail.entity.entityType,
      aliases: detail.entity.aliases.map((a) => a.aliasText),
      notes: detail.entity.notes,
      mentionCount: detail.entity.mentionCount,
      bulletCount: detail.entity.bulletCount,
      dayCount: detail.entity.dayCount,
      firstSeen: detail.entity.firstSeen,
      lastSeen: detail.entity.lastSeen,
      avgMood: detail.entity.avgMood,
      moodLift: detail.entity.moodLift,
      avgMeaningfulness: detail.entity.avgMeaningfulness,
      meaningfulnessDelta: detail.entity.meaningfulnessDelta,
      topCoOccurringEntities: detail.coOccurringEntities.slice(0, 6).map((c) => ({
        entityId: c.entityId,
        canonicalName: c.canonicalName,
        entityType: c.entityType,
        coCount: c.coCount,
        wikiPageId: wikiPageIdByKey.get(`entity:${c.entityId}`) ?? null,
      })),
      topActivities: detail.coOccurringActivities.slice(0, 6).map((a) => ({
        activityId: a.activityId,
        activityName: a.activityName,
        coCount: a.coCount,
      })),
      linkedLifeEvents: detail.linkedLifeEvents.map((le) => ({
        id: le.id,
        title: le.title,
        startDate: le.startDate,
        endDate: le.endDate,
        category: le.category,
        wikiPageId: wikiPageIdByKey.get(`life_event:${le.id}`) ?? null,
      })),
    };
    return box;
  }

  const detail = getLifeEventDetail(db, targetId, { moodMode, windowDays: 14 });
  const box: WikiLifeEventLiveInfobox = {
    kind: "life_event",
    lifeEventId: detail.event.id,
    title: detail.event.title,
    aliases: detail.event.aliases.map((a) => a.aliasText),
    startDate: detail.event.startDate,
    endDate: detail.event.endDate,
    durationDays: detail.event.durationDays,
    category: detail.event.category,
    summary: detail.event.summary,
    linkedBulletCount: detail.event.linkedBulletCount,
    beforeAvgMood: detail.impact.before.avgMood,
    duringAvgMood: detail.impact.during.avgMood,
    afterAvgMood: detail.impact.after.avgMood,
    duringVsBeforeMoodDelta: detail.impact.deltas.duringVsBeforeMood,
    afterVsBeforeMoodDelta: detail.impact.deltas.afterVsBeforeMood,
    duringAvgMeaningfulness: detail.impact.during.avgMeaningfulness,
    linkedEntities: detail.event.linkedEntities.map((e) => ({
      entityId: e.entityId,
      canonicalName: e.canonicalName,
      entityType: e.entityType,
      wikiPageId: wikiPageIdByKey.get(`entity:${e.entityId}`) ?? null,
    })),
  };
  return box;
}

function loadBacklinks(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
  currentPageId: number,
): WikiBacklinkRecord[] {
  const rows = db
    .prepare(
      `SELECT
         wl.source_page_id,
         wl.raw_label,
         wp.target_type AS source_target_type,
         wp.target_id AS source_target_id,
         wp.updated_at
       FROM wiki_links wl
       JOIN wiki_pages wp ON wp.id = wl.source_page_id
       WHERE wl.target_type = ? AND wl.target_id = ? AND wl.source_page_id != ?
       ORDER BY wp.updated_at DESC, wp.id DESC`,
    )
    .all(targetType, targetId, currentPageId) as Array<{
    source_page_id: number;
    raw_label: string;
    source_target_type: string;
    source_target_id: number;
    updated_at: string;
  }>;

  const out: WikiBacklinkRecord[] = [];
  const seenPages = new Set<number>();
  for (const r of rows) {
    const spId = Number(r.source_page_id);
    if (seenPages.has(spId)) continue;
    seenPages.add(spId);

    const srcType = r.source_target_type as WikiTargetType;
    const srcTargetId = Number(r.source_target_id);
    const meta = loadTargetMeta(db, srcType, srcTargetId);
    if (!meta) continue;

    out.push({
      sourcePageId: spId,
      targetType: srcType,
      targetId: srcTargetId,
      title: meta.title,
      entityType: meta.entityType,
      category: meta.category,
      rawLabel: r.raw_label,
      updatedAt: r.updated_at,
    });
  }

  return out;
}

export function getWikiPageDetail(
  db: SqlDb,
  pageId: number,
  moodMode: MoodMode = "adjusted",
): WikiPageDetailResponse {
  const row = db
    .prepare(
      `SELECT id, target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at
       FROM wiki_pages WHERE id = ?`,
    )
    .get(pageId) as unknown as RawWikiPageRow | undefined;

  if (!row) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki page not found",
        `No wiki page found with id ${pageId}.`,
      ),
    );
  }

  const targetType = row.target_type as WikiTargetType;
  const targetId = Number(row.target_id);
  const meta = loadTargetMeta(db, targetType, targetId);
  if (!meta) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki target missing",
        `Underlying ${targetType} #${targetId} no longer exists.`,
      ),
    );
  }

  const lookupIndex = buildTargetLookupIndex(db);
  const liveInfobox = buildLiveInfobox(
    db,
    targetType,
    targetId,
    moodMode,
    lookupIndex.wikiPageIdByKey,
  );
  const resolvedLinks = resolveWikiLinksForBody(
    db,
    row.body_md,
    lookupIndex,
    { targetType, targetId },
  );
  const backlinks = loadBacklinks(db, targetType, targetId, Number(row.id));
  const newMentionsCount = computeNewMentionsCount(
    db,
    targetType,
    targetId,
    row.last_drafted_at ?? null,
  );
  const revRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM wiki_revisions WHERE page_id = ?")
    .get(pageId) as { cnt: number } | undefined;

  return {
    page: {
      id: Number(row.id),
      targetType,
      targetId,
      title: meta.title,
      entityType: meta.entityType,
      category: meta.category,
      bodyMd: row.body_md,
      lastDraftedAt: row.last_drafted_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    },
    customFacts: parseCustomFacts(row.custom_facts_json),
    liveInfobox,
    resolvedLinks,
    backlinks,
    newMentionsCount,
    revisionCount: Number(revRow?.cnt ?? 0),
  };
}

export function getWikiPageByTarget(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
  moodMode: MoodMode = "adjusted",
): WikiByTargetResponse {
  const existing = db
    .prepare(
      "SELECT id FROM wiki_pages WHERE target_type = ? AND target_id = ?",
    )
    .get(targetType, targetId) as { id: number } | undefined;
  if (!existing) {
    return { exists: false, page: null };
  }
  return {
    exists: true,
    page: getWikiPageDetail(db, Number(existing.id), moodMode),
  };
}

/**
 * Opt-in creation of a wiki page for an existing Entity or Life Event.
 * Idempotent: returns the existing page if one was already created.
 */
export function createOrGetWikiPage(
  db: SqlDb,
  targetType: WikiTargetType,
  targetId: number,
  now: () => Date = () => new Date(),
  moodMode: MoodMode = "adjusted",
): WikiPageDetailResponse {
  if (targetType !== "entity" && targetType !== "life_event") {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid targetType",
        'targetType must be "entity" or "life_event".',
      ),
    );
  }
  const meta = loadTargetMeta(db, targetType, targetId);
  if (!meta) {
    throw new HttpDomainError(
      makeNotFoundError(
        targetType === "entity" ? "Entity not found" : "Life Event not found",
        `Cannot create wiki page because ${targetType} #${targetId} does not exist.`,
      ),
    );
  }

  const existing = db
    .prepare(
      "SELECT id FROM wiki_pages WHERE target_type = ? AND target_id = ?",
    )
    .get(targetType, targetId) as { id: number } | undefined;
  if (existing) {
    return getWikiPageDetail(db, Number(existing.id), moodMode);
  }

  const nowIso = now().toISOString();
  const pageId = withTransaction(db, () => {
    const res = db
      .prepare(
        `INSERT INTO wiki_pages (
           target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at
         ) VALUES (?, ?, '', '[]', NULL, ?, ?)`,
      )
      .run(targetType, targetId, nowIso, nowIso);
    return Number(res.lastInsertRowid);
  });

  return getWikiPageDetail(db, pageId, moodMode);
}

export function updateWikiPage(
  db: SqlDb,
  pageId: number,
  req: UpdateWikiPageRequest,
  now: () => Date = () => new Date(),
  moodMode: MoodMode = "adjusted",
): WikiPageDetailResponse {
  const existing = db
    .prepare(
      `SELECT id, body_md, custom_facts_json, last_drafted_at
       FROM wiki_pages WHERE id = ?`,
    )
    .get(pageId) as
    | {
        id: number;
        body_md: string;
        custom_facts_json: string;
        last_drafted_at: string | null;
      }
    | undefined;

  if (!existing) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki page not found",
        `No wiki page found with id ${pageId}.`,
      ),
    );
  }

  const nextBody =
    req.bodyMd !== undefined
      ? normalizeWikiMarkdown(req.bodyMd.replace(/\r\n/g, "\n"))
      : existing.body_md;
  const nextFactsJson =
    req.customFacts !== undefined
      ? JSON.stringify(sanitizeCustomFacts(req.customFacts))
      : existing.custom_facts_json;
  const source: WikiRevisionSource =
    req.source === "prompt_relay" ? "prompt_relay" : "manual";
  const nowIso = now().toISOString();
  const nextLastDraftedAt =
    req.markDrafted || source === "prompt_relay"
      ? nowIso
      : existing.last_drafted_at;

  const summary =
    typeof req.summary === "string" && req.summary.trim()
      ? req.summary.trim().slice(0, 180)
      : source === "prompt_relay"
        ? "Applied Prompt Relay draft"
        : req.customFacts !== undefined && req.bodyMd === undefined
          ? "Updated Info"
          : "Manual wiki edit";

  withTransaction(db, () => {
    db.prepare(
      `UPDATE wiki_pages
       SET body_md = ?, custom_facts_json = ?, last_drafted_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextBody, nextFactsJson, nextLastDraftedAt, nowIso, pageId);

    materializeWikiLinks(db, pageId, nextBody);

    db.prepare(
      `INSERT INTO wiki_revisions (page_id, body_md, custom_facts_json, source, summary, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(pageId, nextBody, nextFactsJson, source, summary, nowIso);
  });

  return getWikiPageDetail(db, pageId, moodMode);
}

/**
 * Deletes only the wiki page (cascading revisions & outgoing links).
 * Underlying Entity or Life Event is strictly preserved (`FR-WIKI-07`).
 */
export function deleteWikiPage(
  db: SqlDb,
  pageId: number,
): { deletedPageId: number } {
  const res = db.prepare("DELETE FROM wiki_pages WHERE id = ?").run(pageId);
  if (Number(res.changes ?? 0) === 0) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki page not found",
        `No wiki page found with id ${pageId}.`,
      ),
    );
  }
  return { deletedPageId: pageId };
}

export function listWikiRevisions(
  db: SqlDb,
  pageId: number,
  limit = 30,
): WikiRevisionRecord[] {
  const exists = db
    .prepare("SELECT id FROM wiki_pages WHERE id = ?")
    .get(pageId) as { id: number } | undefined;
  if (!exists) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki page not found",
        `No wiki page found with id ${pageId}.`,
      ),
    );
  }

  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT id, page_id, body_md, custom_facts_json, source, summary, created_at
       FROM wiki_revisions
       WHERE page_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT ?`,
    )
    .all(pageId, safeLimit) as Array<{
    id: number;
    page_id: number;
    body_md: string;
    custom_facts_json: string;
    source: string;
    summary: string;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: Number(r.id),
    pageId: Number(r.page_id),
    bodyMd: r.body_md,
    customFacts: parseCustomFacts(r.custom_facts_json),
    source: r.source as WikiRevisionSource,
    summary: r.summary ?? "",
    createdAt: r.created_at,
  }));
}

export function restoreWikiRevision(
  db: SqlDb,
  pageId: number,
  revId: number,
  now: () => Date = () => new Date(),
  moodMode: MoodMode = "adjusted",
): WikiPageDetailResponse {
  const rev = db
    .prepare(
      `SELECT id, page_id, body_md, custom_facts_json, created_at
       FROM wiki_revisions
       WHERE id = ? AND page_id = ?`,
    )
    .get(revId, pageId) as
    | {
        id: number;
        page_id: number;
        body_md: string;
        custom_facts_json: string;
        created_at: string;
      }
    | undefined;

  if (!rev) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Revision not found",
        `No revision #${revId} found for wiki page #${pageId}.`,
      ),
    );
  }

  const nowIso = now().toISOString();
  const summary = `Restored revision #${revId} (${rev.created_at.slice(0, 16).replace("T", " ")})`;

  withTransaction(db, () => {
    db.prepare(
      `UPDATE wiki_pages
       SET body_md = ?, custom_facts_json = ?, updated_at = ?
       WHERE id = ?`,
    ).run(rev.body_md, rev.custom_facts_json, nowIso, pageId);

    materializeWikiLinks(db, pageId, rev.body_md);

    db.prepare(
      `INSERT INTO wiki_revisions (page_id, body_md, custom_facts_json, source, summary, created_at)
       VALUES (?, ?, ?, 'restore', ?, ?)`,
    ).run(pageId, rev.body_md, rev.custom_facts_json, summary, nowIso);
  });

  return getWikiPageDetail(db, pageId, moodMode);
}

// ---------------------------------------------------------------------------
// `[[` Autocomplete Suggestions
// ---------------------------------------------------------------------------

export function listWikiLinkSuggestions(
  db: SqlDb,
  q = "",
  limit = 15,
): WikiLinkSuggestion[] {
  const qNorm = q.trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));

  const wpRows = db
    .prepare("SELECT id, target_type, target_id FROM wiki_pages")
    .all() as Array<{ id: number; target_type: string; target_id: number }>;
  const wpMap = new Map<string, number>();
  for (const r of wpRows) {
    wpMap.set(`${r.target_type}:${Number(r.target_id)}`, Number(r.id));
  }

  const entRows = db
    .prepare(
      `SELECT
         e.id,
         e.canonical_name,
         e.entity_type,
         COALESCE(SUM(COALESCE(m.occurrence_count, 1)), 0) AS mentions
       FROM entities e
       LEFT JOIN bullet_entity_mentions m ON m.entity_id = e.id
       GROUP BY e.id
       ORDER BY mentions DESC, e.canonical_name ASC`,
    )
    .all() as Array<{
    id: number;
    canonical_name: string;
    entity_type: string;
    mentions: number;
  }>;

  const aliasRows = db
    .prepare("SELECT entity_id, alias_text FROM entity_aliases ORDER BY alias_text ASC")
    .all() as Array<{ entity_id: number; alias_text: string }>;
  const aliasesByEntity = new Map<number, string[]>();
  for (const r of aliasRows) {
    const eid = Number(r.entity_id);
    const list = aliasesByEntity.get(eid);
    if (list) list.push(r.alias_text);
    else aliasesByEntity.set(eid, [r.alias_text]);
  }

  const evtRows = db
    .prepare(
      "SELECT id, title, category, start_date FROM life_events ORDER BY start_date DESC, title ASC",
    )
    .all() as Array<{
    id: number;
    title: string;
    category: string;
    start_date: string;
  }>;

  const evtAliasRows = db
    .prepare(
      "SELECT life_event_id, alias_text FROM life_event_aliases ORDER BY alias_text ASC",
    )
    .all() as Array<{ life_event_id: number; alias_text: string }>;
  const aliasesByEvent = new Map<number, string[]>();
  for (const r of evtAliasRows) {
    const eid = Number(r.life_event_id);
    const list = aliasesByEvent.get(eid);
    if (list) list.push(r.alias_text);
    else aliasesByEvent.set(eid, [r.alias_text]);
  }

  interface ScoredSuggestion {
    score: number;
    item: WikiLinkSuggestion;
  }

  const scored: ScoredSuggestion[] = [];

  for (const e of entRows) {
    const eid = Number(e.id);
    const nameLower = e.canonical_name.toLowerCase();
    const aliases = aliasesByEntity.get(eid) ?? [];
    const wpId = wpMap.get(`entity:${eid}`) ?? null;

    let matchScore = 0;
    let matchedAlias: string | null = null;

    if (!qNorm) {
      matchScore = (wpId ? 40 : 10) + Math.min(30, Number(e.mentions));
    } else if (nameLower === qNorm) {
      matchScore = 1000;
    } else if (nameLower.startsWith(qNorm)) {
      matchScore = 700 + Math.min(50, Number(e.mentions));
    } else if (nameLower.includes(qNorm)) {
      matchScore = 450 + Math.min(50, Number(e.mentions));
    } else {
      const hitAlias = aliases.find((a) => a.toLowerCase().includes(qNorm));
      if (!hitAlias) continue;
      matchedAlias = hitAlias;
      matchScore = hitAlias.toLowerCase().startsWith(qNorm) ? 550 : 350;
    }

    if (wpId !== null) matchScore += 25;

    scored.push({
      score: matchScore,
      item: {
        targetType: "entity",
        targetId: eid,
        canonicalName: e.canonical_name,
        matchedAlias,
        entityType: e.entity_type as EntityType,
        category: null,
        hasWikiPage: wpId !== null,
        wikiPageId: wpId,
      },
    });
  }

  for (const ev of evtRows) {
    const evId = Number(ev.id);
    const titleLower = ev.title.toLowerCase();
    const aliases = aliasesByEvent.get(evId) ?? [];
    const wpId = wpMap.get(`life_event:${evId}`) ?? null;

    let matchScore = 0;
    let matchedAlias: string | null = null;
    if (!qNorm) {
      matchScore = wpId ? 35 : 8;
    } else if (titleLower === qNorm) {
      matchScore = 980;
    } else if (titleLower.startsWith(qNorm)) {
      matchScore = 680;
    } else if (titleLower.includes(qNorm)) {
      matchScore = 430;
    } else {
      const hitAlias = aliases.find((a) => a.toLowerCase().includes(qNorm));
      if (!hitAlias) continue;
      matchedAlias = hitAlias;
      matchScore = hitAlias.toLowerCase().startsWith(qNorm) ? 540 : 340;
    }

    if (wpId !== null) matchScore += 25;

    scored.push({
      score: matchScore,
      item: {
        targetType: "life_event",
        targetId: evId,
        canonicalName: ev.title,
        matchedAlias,
        entityType: null,
        category: ev.category as LifeEventCategory,
        hasWikiPage: wpId !== null,
        wikiPageId: wpId,
      },
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.item.canonicalName.localeCompare(b.item.canonicalName),
  );

  return scored.slice(0, safeLimit).map((s) => s.item);
}

// ---------------------------------------------------------------------------
// Wiki Prompt Relay Generate & Preview (`FR-WIKI-04`, `FR-WIKI-05`)
// ---------------------------------------------------------------------------

function loadBaselineMoodAndMeaning(
  db: SqlDb,
  moodMode: MoodMode,
): { baselineMood: number | null; baselineMeaningfulness: number | null } {
  const rows = db
    .prepare(
      `SELECT
         je.id,
         m.score AS raw_score,
         COALESCE(SUM(a.mood_offset), 0) AS offset_sum,
         em.value AS meaningfulness
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       LEFT JOIN journal_activities ja ON ja.journal_id = je.id
       LEFT JOIN activities a ON a.id = ja.activity_id
       LEFT JOIN entry_metrics em
         ON em.journal_id = je.id AND em.metric_slug = 'meaningfulness'
       GROUP BY je.id`,
    )
    .all() as Array<{
    id: number;
    raw_score: number;
    offset_sum: number;
    meaningfulness: number | null;
  }>;

  if (rows.length === 0) {
    return { baselineMood: null, baselineMeaningfulness: null };
  }

  let moodSum = 0;
  let meaningSum = 0;
  let meaningCount = 0;
  for (const r of rows) {
    const raw = Number(r.raw_score);
    const val =
      moodMode === "raw"
        ? raw
        : computeAdjustedEntryMood(raw, [Number(r.offset_sum)]);
    moodSum += val;
    if (r.meaningfulness !== null && r.meaningfulness !== undefined) {
      meaningSum += Number(r.meaningfulness);
      meaningCount += 1;
    }
  }

  return {
    baselineMood: moodSum / rows.length,
    baselineMeaningfulness: meaningCount > 0 ? meaningSum / meaningCount : null,
  };
}

function loadEntryMoodAndMeaningMap(
  db: SqlDb,
  journalIds: readonly number[],
  moodMode: MoodMode,
): Map<number, { moodValue: number; meaningfulness: number | null }> {
  const out = new Map<
    number,
    { moodValue: number; meaningfulness: number | null }
  >();
  if (journalIds.length === 0) return out;

  const placeholders = journalIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT
         je.id,
         m.score AS raw_score,
         COALESCE(SUM(a.mood_offset), 0) AS offset_sum,
         em.value AS meaningfulness
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       LEFT JOIN journal_activities ja ON ja.journal_id = je.id
       LEFT JOIN activities a ON a.id = ja.activity_id
       LEFT JOIN entry_metrics em
         ON em.journal_id = je.id AND em.metric_slug = 'meaningfulness'
       WHERE je.id IN (${placeholders})
       GROUP BY je.id`,
    )
    .all(...journalIds) as Array<{
    id: number;
    raw_score: number;
    offset_sum: number;
    meaningfulness: number | null;
  }>;

  for (const r of rows) {
    const raw = Number(r.raw_score);
    const moodValue =
      moodMode === "raw"
        ? raw
        : computeAdjustedEntryMood(raw, [Number(r.offset_sum)]);
    out.set(Number(r.id), {
      moodValue,
      meaningfulness:
        r.meaningfulness !== null && r.meaningfulness !== undefined
          ? Number(r.meaningfulness)
          : null,
    });
  }
  return out;
}

export function generateWikiPromptRelay(
  db: SqlDb,
  pageId: number,
  req: WikiPromptRelayGenerateRequest = {},
  moodMode: MoodMode = "adjusted",
): WikiPromptRelayGenerateResponse {
  const detail = getWikiPageDetail(db, pageId, moodMode);
  const page = detail.page;

  const requestedMode: "full" | "incremental" =
    req.mode === "incremental" ? "incremental" : "full";
  const effectiveMode: "full" | "incremental" =
    requestedMode === "incremental" && page.lastDraftedAt
      ? "incremental"
      : requestedMode;

  const excerptMode: WikiExcerptMode =
    req.excerptMode === "full" ? "full" : "focused";
  const includeAll =
    req.includeAll !== undefined
      ? req.includeAll === true
      : typeof req.maxBullets !== "number" || !Number.isFinite(req.maxBullets) || req.maxBullets <= 0;
  const maxBullets =
    typeof req.maxBullets === "number" && Number.isFinite(req.maxBullets) && req.maxBullets > 0
      ? Math.floor(req.maxBullets)
      : WIKI_DEFAULT_BULLET_CAP;
  const fullDayLimit =
    typeof req.fullDayLimit === "number" && Number.isFinite(req.fullDayLimit) && req.fullDayLimit >= 0
      ? Math.floor(req.fullDayLimit)
      : WIKI_DEFAULT_FULL_DAY_LIMIT;
  const pinnedDates = Array.isArray(req.pinnedDates)
    ? [
        ...new Set(
          req.pinnedDates
            .filter((d): d is string => typeof d === "string")
            .map((d) => d.trim())
            .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
        ),
      ]
    : [];

  const dateFrom =
    req.dateFrom && /^\d{4}-\d{2}-\d{2}$/.test(req.dateFrom.trim())
      ? req.dateFrom.trim()
      : null;
  const dateTo =
    req.dateTo && /^\d{4}-\d{2}-\d{2}$/.test(req.dateTo.trim())
      ? req.dateTo.trim()
      : null;

  const { baselineMood, baselineMeaningfulness } = loadBaselineMoodAndMeaning(
    db,
    moodMode,
  );

  let candidates: EvidenceBulletCandidate[] = [];
  let matchTerms: string[] = [];
  let headerStats: WikiPromptRelayHeaderStats;
  let coOccurringNames: string[] = [];
  let aliases: string[] = [];
  let notesOrSummary = "";
  let eventDateSpan: { startDate: string; endDate: string | null } | null = null;

  if (page.targetType === "entity" && detail.liveInfobox.kind === "entity") {
    const box = detail.liveInfobox;
    aliases = box.aliases;
    notesOrSummary = box.notes;
    matchTerms = [box.canonicalName, ...box.aliases];

    headerStats = {
      totalMentions: box.mentionCount,
      dayCount: box.dayCount,
      firstSeen: box.firstSeen,
      lastSeen: box.lastSeen,
      avgMood: box.avgMood,
      moodLift: box.moodLift,
      avgMeaningfulness: box.avgMeaningfulness,
      topActivities: box.topActivities.map((a) => a.activityName),
    };

    coOccurringNames = [
      ...box.topCoOccurringEntities.map((e) => e.canonicalName),
      ...box.linkedLifeEvents.map((le) => le.title),
    ];

    const where: string[] = ["bem.entity_id = ?"];
    const params: Array<string | number> = [page.targetId];

    if (effectiveMode === "incremental" && page.lastDraftedAt) {
      where.push("bem.created_at > ?");
      params.push(page.lastDraftedAt);
    }
    if (dateFrom) {
      where.push("je.entry_date >= ?");
      params.push(dateFrom);
    }
    if (dateTo) {
      where.push("je.entry_date <= ?");
      params.push(dateTo);
    }

    const rows = db
      .prepare(
        `SELECT
           bp.id AS bullet_id,
           bp.journal_id,
           je.entry_date,
           je.entry_time,
           bp.bullet_index,
           bp.bullet_type,
           bp.text,
           m.name AS mood_name,
           SUM(COALESCE(bem.occurrence_count, 1)) AS occurrence_count,
           EXISTS(SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id) AS is_le_linked
         FROM bullet_entity_mentions bem
         JOIN bullet_points bp ON bp.id = bem.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE ${where.join(" AND ")}
         GROUP BY bp.id
         ORDER BY je.entry_date ASC, je.entry_time ASC, bp.bullet_index ASC`,
      )
      .all(...params) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
      occurrence_count: number;
      is_le_linked: number;
    }>;

    const jIds = [...new Set(rows.map((r) => Number(r.journal_id)))];
    const moodMap = loadEntryMoodAndMeaningMap(db, jIds, moodMode);

    candidates = rows.map((r) => {
      const mm = moodMap.get(Number(r.journal_id));
      return {
        bulletId: Number(r.bullet_id),
        journalId: Number(r.journal_id),
        entryDate: r.entry_date,
        entryTime: r.entry_time,
        bulletIndex: Number(r.bullet_index),
        bulletType: asBulletType(r.bullet_type),
        text: r.text,
        moodName: r.mood_name,
        moodValue: mm?.moodValue ?? 3,
        meaningfulness: mm?.meaningfulness ?? null,
        occurrenceCount: Number(r.occurrence_count) || 1,
        isLifeEventLinked: Number(r.is_le_linked) === 1,
      };
    });
  } else if (detail.liveInfobox.kind === "life_event") {
    const box = detail.liveInfobox;
    aliases = box.aliases;
    notesOrSummary = box.summary;
    eventDateSpan = { startDate: box.startDate, endDate: box.endDate };
    matchTerms = [
      box.title,
      ...box.aliases,
      ...box.linkedEntities.map((e) => e.canonicalName),
    ];

    const endDate = box.endDate ?? box.startDate;

    // Fetch deduplicated union of directly linked `life_event_bullets` + all bullets in [start_date..end_date]
    const directRows = db
      .prepare(
        `SELECT
           bp.id AS bullet_id,
           bp.journal_id,
           je.entry_date,
           je.entry_time,
           je.created_at AS entry_created_at,
           leb.created_at AS link_created_at,
           bp.bullet_index,
           bp.bullet_type,
           bp.text,
           m.name AS mood_name
         FROM life_event_bullets leb
         JOIN bullet_points bp ON bp.id = leb.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE leb.life_event_id = ?`,
      )
      .all(page.targetId) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      entry_created_at: string;
      link_created_at: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
    }>;

    const spanRows = db
      .prepare(
        `SELECT
           bp.id AS bullet_id,
           bp.journal_id,
           je.entry_date,
           je.entry_time,
           je.created_at AS entry_created_at,
           bp.bullet_index,
           bp.bullet_type,
           bp.text,
           m.name AS mood_name
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE je.entry_date >= ? AND je.entry_date <= ?`,
      )
      .all(box.startDate, endDate) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      entry_created_at: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
    }>;

    const unionMap = new Map<
      number,
      {
        bulletId: number;
        journalId: number;
        entryDate: string;
        entryTime: string;
        bulletIndex: number;
        bulletType: BulletType;
        text: string;
        moodName: string;
        isLifeEventLinked: boolean;
        addedAt: string;
      }
    >();

    for (const r of directRows) {
      const bid = Number(r.bullet_id);
      unionMap.set(bid, {
        bulletId: bid,
        journalId: Number(r.journal_id),
        entryDate: r.entry_date,
        entryTime: r.entry_time,
        bulletIndex: Number(r.bullet_index),
        bulletType: asBulletType(r.bullet_type),
        text: r.text,
        moodName: r.mood_name,
        isLifeEventLinked: true,
        addedAt:
          r.link_created_at > r.entry_created_at
            ? r.link_created_at
            : r.entry_created_at,
      });
    }

    for (const r of spanRows) {
      const bid = Number(r.bullet_id);
      if (unionMap.has(bid)) continue;
      unionMap.set(bid, {
        bulletId: bid,
        journalId: Number(r.journal_id),
        entryDate: r.entry_date,
        entryTime: r.entry_time,
        bulletIndex: Number(r.bullet_index),
        bulletType: asBulletType(r.bullet_type),
        text: r.text,
        moodName: r.mood_name,
        isLifeEventLinked: false,
        addedAt: r.entry_created_at,
      });
    }

    let unionList = [...unionMap.values()];
    if (effectiveMode === "incremental" && page.lastDraftedAt) {
      unionList = unionList.filter((item) => item.addedAt > page.lastDraftedAt!);
    }
    if (dateFrom) {
      unionList = unionList.filter((item) => item.entryDate >= dateFrom);
    }
    if (dateTo) {
      unionList = unionList.filter((item) => item.entryDate <= dateTo);
    }

    const jIds = [...new Set(unionList.map((u) => u.journalId))];
    const moodMap = loadEntryMoodAndMeaningMap(db, jIds, moodMode);

    // Top activities during event window
    const actRows =
      jIds.length > 0
        ? (db
            .prepare(
              `SELECT a.name, COUNT(*) AS cnt
               FROM journal_activities ja
               JOIN activities a ON a.id = ja.activity_id
               WHERE ja.journal_id IN (${jIds.map(() => "?").join(", ")})
               GROUP BY a.id
               ORDER BY cnt DESC, a.name ASC
               LIMIT 6`,
            )
            .all(...jIds) as Array<{ name: string; cnt: number }>)
        : [];

    headerStats = {
      totalMentions: unionMap.size,
      dayCount: box.durationDays,
      firstSeen: box.startDate,
      lastSeen: endDate,
      avgMood: box.duringAvgMood,
      moodLift: box.duringVsBeforeMoodDelta,
      avgMeaningfulness: box.duringAvgMeaningfulness,
      topActivities: actRows.map((a) => a.name),
    };

    coOccurringNames = box.linkedEntities.map((e) => e.canonicalName);

    candidates = unionList.map((u) => {
      const mm = moodMap.get(u.journalId);
      return {
        bulletId: u.bulletId,
        journalId: u.journalId,
        entryDate: u.entryDate,
        entryTime: u.entryTime,
        bulletIndex: u.bulletIndex,
        bulletType: u.bulletType,
        text: u.text,
        moodName: u.moodName,
        moodValue: mm?.moodValue ?? 3,
        meaningfulness: mm?.meaningfulness ?? null,
        occurrenceCount: null,
        isLifeEventLinked: u.isLifeEventLinked,
      };
    });
  } else {
    throw new HttpDomainError(
      makeNotFoundError("Wiki target invalid", "Unable to build prompt relay."),
    );
  }

  const templateGroup = getTemplateGroupForTarget(
    page.targetType,
    page.entityType,
  );

  // Merge optional extra context (keywords, extra entities/events/wikis/date ranges, 1-hop cross-refs)
  const extraKeywords = Array.isArray(req.extraKeywords)
    ? [...new Set(req.extraKeywords.map((k) => (typeof k === "string" ? k.trim() : "")).filter(Boolean))]
    : [];
  const extraEntityIds = Array.isArray(req.extraEntityIds)
    ? [...new Set(req.extraEntityIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const extraLifeEventIds = Array.isArray(req.extraLifeEventIds)
    ? [...new Set(req.extraLifeEventIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    : [];
  const extraWikiPageIds = Array.isArray(req.extraWikiPageIds)
    ? [...new Set(req.extraWikiPageIds.map(Number).filter((n) => Number.isInteger(n) && n > 0 && n !== page.id))]
    : [];
  const extraDateRanges: RagDateRange[] = Array.isArray(req.extraDateRanges)
    ? req.extraDateRanges.filter(
        (r): r is RagDateRange =>
          Boolean(
            r &&
              typeof r.from === "string" &&
              typeof r.to === "string" &&
              /^\d{4}-\d{2}-\d{2}$/.test(r.from) &&
              /^\d{4}-\d{2}-\d{2}$/.test(r.to),
          ),
      )
    : [];
  const includeCrossRefs = Boolean(req.includeCrossRefs);
  const excludedSet = new Set(
    Array.isArray(req.excludedBulletIds)
      ? req.excludedBulletIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [],
  );

  const matchReasonMap = new Map<number, Set<RagMatchReason>>();
  const crossRefNoteMap = new Map<number, string>();
  const primaryReason: RagMatchReason =
    page.targetType === "entity" ? "entity" : "life_event";
  const candidateById = new Map<number, EvidenceBulletCandidate>();

  const tagReason = (bulletId: number, reason: RagMatchReason, note?: string) => {
    let set = matchReasonMap.get(bulletId);
    if (!set) {
      set = new Set<RagMatchReason>();
      matchReasonMap.set(bulletId, set);
    }
    set.add(reason);
    if (note && !crossRefNoteMap.has(bulletId)) {
      crossRefNoteMap.set(bulletId, note);
    }
  };

  for (const c of candidates) {
    candidateById.set(c.bulletId, c);
    tagReason(c.bulletId, primaryReason);
  }

  const extraMatchTerms = [...matchTerms, ...extraKeywords];

  const appendExtraRows = (
    rows: Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
      is_le_linked?: number;
      occurrence_count?: number;
    }>,
    reason: RagMatchReason,
    note?: string,
  ) => {
    const missingJIds = [
      ...new Set(
        rows
          .filter((r) => !candidateById.has(Number(r.bullet_id)))
          .map((r) => Number(r.journal_id)),
      ),
    ];
    const moodMap = loadEntryMoodAndMeaningMap(db, missingJIds, moodMode);
    for (const r of rows) {
      const bid = Number(r.bullet_id);
      tagReason(bid, reason, note);
      if (candidateById.has(bid)) continue;
      const mm = moodMap.get(Number(r.journal_id));
      candidateById.set(bid, {
        bulletId: bid,
        journalId: Number(r.journal_id),
        entryDate: r.entry_date,
        entryTime: r.entry_time,
        bulletIndex: Number(r.bullet_index),
        bulletType: asBulletType(r.bullet_type),
        text: r.text,
        moodName: r.mood_name,
        moodValue: mm?.moodValue ?? 3,
        meaningfulness: mm?.meaningfulness ?? null,
        occurrenceCount:
          r.occurrence_count !== undefined ? Number(r.occurrence_count) || 1 : null,
        isLifeEventLinked: Number(r.is_le_linked ?? 0) === 1,
      });
    }
  };

  if (extraKeywords.length > 0) {
    const ftsParts = extraKeywords
      .map((kw) => kw.replace(/["*^(){}[\]:]/g, " ").replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .map((kw) => `"${kw.replace(/"/g, '""')}"`);
    if (ftsParts.length > 0) {
      try {
        const kwRows = db
          .prepare(
            `SELECT bp.id AS bullet_id, bp.journal_id, je.entry_date, je.entry_time,
                    bp.bullet_index, bp.bullet_type, bp.text, m.name AS mood_name,
                    EXISTS(SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id) AS is_le_linked
             FROM bullet_points_fts fts
             JOIN bullet_points bp ON bp.id = fts.rowid
             JOIN journal_entries je ON je.id = bp.journal_id
             JOIN moods m ON m.id = je.mood_id
             WHERE bullet_points_fts MATCH ?
             ORDER BY rank
             LIMIT 120`,
          )
          .all(ftsParts.join(" OR ")) as Array<{
          bullet_id: number;
          journal_id: number;
          entry_date: string;
          entry_time: string;
          bullet_index: number;
          bullet_type: string;
          text: string;
          mood_name: string;
          is_le_linked: number;
        }>;
        appendExtraRows(kwRows, "keyword");
      } catch {
        // Ignore malformed FTS expression safely
      }
    }
  }

  if (extraEntityIds.length > 0) {
    const ph = extraEntityIds.map(() => "?").join(",");
    const entRows = db
      .prepare(
        `SELECT bp.id AS bullet_id, bp.journal_id, je.entry_date, je.entry_time,
                bp.bullet_index, bp.bullet_type, bp.text, m.name AS mood_name,
                SUM(COALESCE(bem.occurrence_count, 1)) AS occurrence_count,
                EXISTS(SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id) AS is_le_linked
         FROM bullet_entity_mentions bem
         JOIN bullet_points bp ON bp.id = bem.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE bem.entity_id IN (${ph})
         GROUP BY bp.id
         ORDER BY je.entry_date ASC, je.entry_time ASC
         LIMIT 150`,
      )
      .all(...extraEntityIds) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
      occurrence_count: number;
      is_le_linked: number;
    }>;
    appendExtraRows(entRows, "entity");
    const entNameRows = db
      .prepare(`SELECT canonical_name FROM entities WHERE id IN (${ph})`)
      .all(...extraEntityIds) as Array<{ canonical_name: string }>;
    for (const row of entNameRows) {
      extraMatchTerms.push(row.canonical_name);
    }
  }

  if (extraLifeEventIds.length > 0) {
    const ph = extraLifeEventIds.map(() => "?").join(",");
    const leRows = db
      .prepare(
        `SELECT bp.id AS bullet_id, bp.journal_id, je.entry_date, je.entry_time,
                bp.bullet_index, bp.bullet_type, bp.text, m.name AS mood_name,
                1 AS is_le_linked
         FROM life_event_bullets leb
         JOIN bullet_points bp ON bp.id = leb.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE leb.life_event_id IN (${ph})
         GROUP BY bp.id
         ORDER BY je.entry_date ASC, je.entry_time ASC
         LIMIT 120`,
      )
      .all(...extraLifeEventIds) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
      is_le_linked: number;
    }>;
    appendExtraRows(leRows, "life_event");
  }

  if (extraDateRanges.length > 0) {
    const orParts = extraDateRanges.map(() => "(je.entry_date >= ? AND je.entry_date <= ?)");
    const rangeParams: string[] = [];
    for (const r of extraDateRanges) {
      rangeParams.push(r.from <= r.to ? r.from : r.to, r.from <= r.to ? r.to : r.from);
    }
    const dRows = db
      .prepare(
        `SELECT bp.id AS bullet_id, bp.journal_id, je.entry_date, je.entry_time,
                bp.bullet_index, bp.bullet_type, bp.text, m.name AS mood_name,
                EXISTS(SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id) AS is_le_linked
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE ${orParts.join(" OR ")}
         ORDER BY je.entry_date ASC, je.entry_time ASC, bp.bullet_index ASC
         LIMIT 160`,
      )
      .all(...rangeParams) as Array<{
      bullet_id: number;
      journal_id: number;
      entry_date: string;
      entry_time: string;
      bullet_index: number;
      bullet_type: string;
      text: string;
      mood_name: string;
      is_le_linked: number;
    }>;
    appendExtraRows(dRows, "date");
  }

  let crossRefBulletsCount = 0;
  if (includeCrossRefs && candidateById.size > 0) {
    const primaryDates = new Set([...candidateById.values()].map((c) => c.entryDate));
    const outgoingTargets = new Map<string, string>();
    for (const c of candidateById.values()) {
      if (c.bulletType === "accomplishment") continue;
      for (const span of parseJournalDateReferences(c.text, c.entryDate)) {
        if (span.isoDate === c.entryDate || primaryDates.has(span.isoDate)) continue;
        if (!outgoingTargets.has(span.isoDate)) {
          outgoingTargets.set(span.isoDate, c.entryDate);
        }
      }
    }
    if (outgoingTargets.size > 0) {
      const targetDates = [...outgoingTargets.keys()].slice(0, 20);
      const ph = targetDates.map(() => "?").join(",");
      const xRows = db
        .prepare(
          `SELECT bp.id AS bullet_id, bp.journal_id, je.entry_date, je.entry_time,
                  bp.bullet_index, bp.bullet_type, bp.text, m.name AS mood_name,
                  EXISTS(SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id) AS is_le_linked
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           JOIN moods m ON m.id = je.mood_id
           WHERE je.entry_date IN (${ph})
             AND bp.bullet_type IN ('main', 'event', 'worry', 'gratitude', 'accomplishment', 'extra')
           ORDER BY je.entry_date ASC, bp.bullet_index ASC
           LIMIT 24`,
        )
        .all(...targetDates) as Array<{
        bullet_id: number;
        journal_id: number;
        entry_date: string;
        entry_time: string;
        bullet_index: number;
        bullet_type: string;
        text: string;
        mood_name: string;
        is_le_linked: number;
      }>;
      for (const r of xRows) {
        if (candidateById.has(Number(r.bullet_id))) continue;
        const src = outgoingTargets.get(r.entry_date) ?? "";
        appendExtraRows([r], "cross_ref", src ? `Ref from ${src}` : "Cross-Ref");
        crossRefBulletsCount += 1;
      }
    }
  }

  let excludedCount = 0;
  candidates = [];
  for (const c of candidateById.values()) {
    if (excludedSet.has(c.bulletId)) {
      excludedCount += 1;
      continue;
    }
    candidates.push(c);
  }

  const letAiDecide = req.letAiDecide !== false;
  const templateSections = Array.isArray(req.templateSections)
    ? req.templateSections.filter((s): s is string => typeof s === "string")
    : [...templateGroup.sections];
  const customHeadings = Array.isArray(req.customHeadings)
    ? req.customHeadings.filter((s): s is string => typeof s === "string")
    : [];

  const { selected, anchorCount } = selectStratifiedEvidence(candidates, {
    targetType: page.targetType,
    maxBullets,
    includeAll,
    pinnedDates,
    baselineMood,
    baselineMeaningfulness,
  });

  const fullTextDates =
    excerptMode === "focused"
      ? selectFullTextDates(selected, {
          fullDayLimit,
          pinnedDates,
          baselineMood,
          baselineMeaningfulness,
        })
      : new Set(selected.map((b) => b.entryDate));

  const pinnedSet = new Set(pinnedDates);
  const evidenceItems: RagEvidenceItem[] = [];
  const evidenceLines = selected.map((bullet) => {
    const isFullDay = excerptMode === "full" || fullTextDates.has(bullet.entryDate);
    const bulletExcerptMode: WikiExcerptMode = isFullDay ? "full" : "focused";
    const excerpt = buildHybridExcerpt(
      bullet.text,
      bullet.bulletType,
      extraMatchTerms,
      bulletExcerptMode,
    );
    const note = crossRefNoteMap.get(bullet.bulletId) ?? null;
    evidenceItems.push({
      bulletId: bullet.bulletId,
      journalId: bullet.journalId,
      entryDate: bullet.entryDate,
      entryTime: bullet.entryTime,
      bulletType: bullet.bulletType,
      moodName: bullet.moodName,
      moodValue: bullet.moodValue,
      excerpt,
      isFullDayExpanded: isFullDay,
      isPinnedDate: pinnedSet.has(bullet.entryDate),
      matchReasons: [...(matchReasonMap.get(bullet.bulletId) ?? [primaryReason])],
      crossRefNote: note,
      score: bullet.occurrenceCount ?? 1,
    });
    const baseLine = formatEvidenceLine(bullet, excerpt);
    return note ? `${baseLine} [${note}]` : baseLine;
  });

  const fullDaysCount = fullTextDates.size;

  const customInstructions = getWikiCustomInstructions(db);
  let { promptText, estimatedTokens } = buildWikiPromptText({
    targetType: page.targetType,
    title: page.title,
    entityType: page.entityType,
    category: page.category,
    aliases,
    notesOrSummary,
    eventDateSpan,
    mode: effectiveMode,
    existingBodyMd: page.bodyMd,
    existingInfo: detail.customFacts,
    lastDraftedAt: page.lastDraftedAt,
    letAiDecide,
    templateSections,
    customHeadings,
    customInstructions,
    headerStats,
    coOccurringNames: [...new Set(coOccurringNames)],
    evidenceLines,
    totalAvailableBullets: candidates.length,
    excerptMode,
  });

  // Append extra referenced Wiki pages when selected via unified Context Chips
  if (extraWikiPageIds.length > 0) {
    const ph = extraWikiPageIds.map(() => "?").join(",");
    const wRows = db
      .prepare(
        `SELECT wp.id, wp.body_md, wp.custom_facts_json,
                COALESCE(e.canonical_name, le.title, '') AS title
         FROM wiki_pages wp
         LEFT JOIN entities e ON wp.target_type = 'entity' AND e.id = wp.target_id
         LEFT JOIN life_events le ON wp.target_type = 'life_event' AND le.id = wp.target_id
         WHERE wp.id IN (${ph})`,
      )
      .all(...extraWikiPageIds) as Array<{
      id: number;
      body_md: string;
      custom_facts_json: string;
      title: string;
    }>;
    if (wRows.length > 0) {
      const refLines: string[] = [
        "",
        "## Additional Reference Wiki Context",
        "Use these related wiki pages for consistency of names, facts, and background:",
      ];
      for (const wr of wRows) {
        refLines.push("", `### ${wr.title || `Wiki #${wr.id}`}`);
        const facts = parseCustomFacts(wr.custom_facts_json);
        for (const f of facts) {
          refLines.push(`- **${f.label}:** ${f.value}`);
        }
        if (wr.body_md.trim()) {
          refLines.push(wr.body_md.trim().slice(0, 1800));
        }
      }
      promptText = `${promptText.trimEnd()}\n${refLines.join("\n")}\n`;
      estimatedTokens = Math.ceil(promptText.length / 4);
    }
  }

  return {
    promptText,
    includedBulletsCount: selected.length,
    totalAvailableBullets: candidates.length,
    anchorCount,
    estimatedTokens,
    excerptMode,
    fullDaysCount,
    headerStats,
    coOccurringNames: [...new Set(coOccurringNames)],
    templateGroup: {
      id: templateGroup.id,
      label: templateGroup.label,
      sections: [...templateGroup.sections],
    },
    mode: effectiveMode,
    customInstructionsApplied: customInstructions.trim().length > 0,
    evidenceItems,
    excludedCount,
    crossRefBulletsCount,
  };
}

export function previewWikiPromptRelay(
  db: SqlDb,
  pageId: number,
  rawJsonInput: string,
): WikiPromptRelayPreviewResponse {
  const row = db
    .prepare(
      "SELECT id, target_type, target_id, body_md, custom_facts_json FROM wiki_pages WHERE id = ?",
    )
    .get(pageId) as
    | {
        id: number;
        target_type: string;
        target_id: number;
        body_md: string;
        custom_facts_json: string;
      }
    | undefined;

  if (!row) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Wiki page not found",
        `No wiki page found with id ${pageId}.`,
      ),
    );
  }

  const parsed = parseWikiRelayResponse(rawJsonInput ?? "");
  const cleanedMarkdown = parsed.bodyMd;
  const currentInfo = parseCustomFacts(row.custom_facts_json);
  const proposedInfo = sanitizeCustomFacts(parsed.info);
  const infoDiff = computeInfoDiff(currentInfo, proposedInfo);
  const { diffLines, stats } = computeLineDiff(row.body_md, cleanedMarkdown);
  const resolvedLinks = resolveWikiLinksForBody(
    db,
    cleanedMarkdown,
    undefined,
    {
      targetType: row.target_type as WikiTargetType,
      targetId: Number(row.target_id),
    },
  );
  const dateCitations = extractDateCitations(cleanedMarkdown);

  return {
    cleanedMarkdown,
    diffLines,
    stats,
    proposedInfo,
    currentInfo,
    infoDiff,
    resolvedLinks,
    dateCitations,
  };
}
