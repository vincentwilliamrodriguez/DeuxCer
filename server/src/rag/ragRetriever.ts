import type { SqlDb } from "../../../shared/sqlDb.js";
import {
  BULLET_TYPES,
  RAG_DEFAULT_CROSS_REF_LIMIT,
  RAG_RRF_K,
} from "../../../shared/constants.js";
import { parseJournalDateReferences } from "../../../shared/journalDateRefs.js";
import { computeAdjustedEntryMood } from "../../../shared/moodMath.js";
import type {
  BulletType,
  MoodMode,
  RagDateRange,
  RagMatchReason,
  RagRetrievalMode,
  RagRetrievalPlan,
  WikiCustomFact,
  WikiTargetType,
} from "../../../shared/types.js";
import type { EvidenceBulletCandidate } from "../wiki/wikiPromptRelay.js";
import {
  computeReciprocalRankFusion,
  getStoredEmbeddingModel,
  resolveEmbeddingAdapter,
  searchStoredVectors,
  type RagEmbeddingAdapter,
} from "./ragVectorStore.js";

export interface RetrievedBulletCandidate extends EvidenceBulletCandidate {
  /** Authentic DB entity occurrence count (never mutated by RRF/salience boosting). */
  realOccurrenceCount: number | null;
  matchReasons: RagMatchReason[];
  crossRefNote: string | null;
  rrfScore: number;
  entryCreatedAt: string;
}

export interface LoadedWikiContextPage {
  id: number;
  targetType: WikiTargetType;
  targetId: number;
  title: string;
  bodyMd: string;
  customFacts: WikiCustomFact[];
  lastDraftedAt: string | null;
}

export interface RagRetrievalResult {
  candidates: RetrievedBulletCandidate[];
  wikiPages: LoadedWikiContextPage[];
  retrievalMode: RagRetrievalMode;
  matchTerms: string[];
  excludedCount: number;
  scopeDates: string[];
  baselineMood: number | null;
  baselineMeaningfulness: number | null;
}

export interface RagRetrievalOptions {
  includeCrossRefs: boolean;
  wikiFirstCompression: boolean;
  pinnedDates: string[];
  excludedBulletIds: number[];
  moodMode: MoodMode;
  embeddingAdapter?: RagEmbeddingAdapter;
  crossRefLimit?: number;
}

interface RawBulletDbRow {
  bullet_id: number;
  journal_id: number;
  entry_date: string;
  entry_time: string;
  bullet_index: number;
  bullet_type: string;
  text: string;
  mood_name: string;
  mood_score: number;
  offset_sum: number;
  meaningfulness: number | null;
  is_life_event_linked: number;
  entry_created_at: string;
  rank_val?: number;
  occurrence_count?: number;
}

function asBulletType(raw: string): BulletType {
  return (BULLET_TYPES as readonly string[]).includes(raw)
    ? (raw as BulletType)
    : "extra";
}

/**
 * Safely converts user/planner keywords into an FTS5 OR expression,
 * quoting each term/phrase so punctuation never causes FTS5 syntax errors.
 */
export function buildSafeFtsOrQuery(keywords: readonly string[]): string | null {
  const parts: string[] = [];
  for (const raw of keywords) {
    const cleaned = raw
      .replace(/["*^(){}[\]:]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) continue;
    // Quote every phrase/term so hyphens, apostrophes, and reserved FTS keywords (AND/OR/NOT) are literal
    parts.push(`"${cleaned.replace(/"/g, '""')}"`);
  }
  if (parts.length === 0) return null;
  return parts.join(" OR ");
}

function buildScopeClauses(
  dateRanges: readonly RagDateRange[],
  tableAlias = { je: "je" },
): { whereSql: string[]; params: Array<string | number> } {
  const whereSql: string[] = [];
  const params: Array<string | number> = [];

  const validRanges = dateRanges.filter(
    (r) =>
      /^\d{4}-\d{2}-\d{2}$/.test(r.from) && /^\d{4}-\d{2}-\d{2}$/.test(r.to),
  );
  if (validRanges.length > 0) {
    const orParts = validRanges.map(() => `(${tableAlias.je}.entry_date >= ? AND ${tableAlias.je}.entry_date <= ?)`);
    whereSql.push(`(${orParts.join(" OR ")})`);
    for (const r of validRanges) {
      const from = r.from <= r.to ? r.from : r.to;
      const to = r.from <= r.to ? r.to : r.from;
      params.push(from, to);
    }
  }

  return { whereSql, params };
}

const BULLET_BASE_SELECT = `
  SELECT
    bp.id AS bullet_id,
    bp.journal_id AS journal_id,
    je.entry_date AS entry_date,
    je.entry_time AS entry_time,
    bp.bullet_index AS bullet_index,
    bp.bullet_type AS bullet_type,
    bp.text AS text,
    m.name AS mood_name,
    m.score AS mood_score,
    COALESCE((
      SELECT SUM(a.mood_offset)
      FROM journal_activities ja
      JOIN activities a ON a.id = ja.activity_id
      WHERE ja.journal_id = je.id
    ), 0.0) AS offset_sum,
    (
      SELECT em.value
      FROM entry_metrics em
      WHERE em.journal_id = je.id AND em.metric_slug = 'meaningfulness'
      LIMIT 1
    ) AS meaningfulness,
    CASE WHEN EXISTS (
      SELECT 1 FROM life_event_bullets leb WHERE leb.bullet_id = bp.id
    ) THEN 1 ELSE 0 END AS is_life_event_linked,
    je.created_at AS entry_created_at
`;

function rowToCandidate(
  row: RawBulletDbRow,
  moodMode: MoodMode,
): RetrievedBulletCandidate {
  const rawScore = Number(row.mood_score);
  const moodValue =
    moodMode === "adjusted"
      ? computeAdjustedEntryMood(rawScore, [Number(row.offset_sum ?? 0)])
      : rawScore;
  return {
    bulletId: Number(row.bullet_id),
    journalId: Number(row.journal_id),
    entryDate: row.entry_date,
    entryTime: row.entry_time,
    bulletIndex: Number(row.bullet_index),
    bulletType: asBulletType(row.bullet_type),
    text: row.text ?? "",
    moodName: row.mood_name,
    moodValue,
    meaningfulness:
      row.meaningfulness !== null && row.meaningfulness !== undefined
        ? Number(row.meaningfulness)
        : null,
    occurrenceCount:
      row.occurrence_count !== undefined && row.occurrence_count !== null
        ? Number(row.occurrence_count)
        : null,
    realOccurrenceCount:
      row.occurrence_count !== undefined && row.occurrence_count !== null
        ? Number(row.occurrence_count)
        : null,
    isLifeEventLinked: Number(row.is_life_event_linked) === 1,
    matchReasons: [],
    crossRefNote: null,
    rrfScore: 0,
    entryCreatedAt: row.entry_created_at ?? "",
  };
}

function loadWikiContextPages(
  db: SqlDb,
  wikiPageIds: readonly number[],
): LoadedWikiContextPage[] {
  const uniqueIds = [...new Set(wikiPageIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (uniqueIds.length === 0) return [];

  const placeholders = uniqueIds.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT wp.id, wp.target_type, wp.target_id, wp.body_md, wp.custom_facts_json, wp.last_drafted_at,
              COALESCE(e.canonical_name, le.title, '') AS title
       FROM wiki_pages wp
       LEFT JOIN entities e ON wp.target_type = 'entity' AND e.id = wp.target_id
       LEFT JOIN life_events le ON wp.target_type = 'life_event' AND le.id = wp.target_id
       WHERE wp.id IN (${placeholders})`,
    )
    .all(...uniqueIds) as Array<{
    id: number;
    target_type: string;
    target_id: number;
    body_md: string;
    custom_facts_json: string;
    last_drafted_at: string | null;
    title: string;
  }>;

  const byId = new Map<number, LoadedWikiContextPage>();
  for (const r of rows) {
    let customFacts: WikiCustomFact[] = [];
    try {
      const parsed = JSON.parse(r.custom_facts_json || "[]");
      if (Array.isArray(parsed)) {
        customFacts = parsed.filter(
          (f: unknown): f is WikiCustomFact =>
            Boolean(
              f &&
                typeof f === "object" &&
                typeof (f as WikiCustomFact).label === "string" &&
                typeof (f as WikiCustomFact).value === "string",
            ),
        );
      }
    } catch {
      customFacts = [];
    }
    byId.set(Number(r.id), {
      id: Number(r.id),
      targetType: r.target_type === "life_event" ? "life_event" : "entity",
      targetId: Number(r.target_id),
      title: r.title || `Wiki Page #${r.id}`,
      bodyMd: (r.body_md ?? "").trim(),
      customFacts,
      lastDraftedAt: r.last_drafted_at ?? null,
    });
  }

  return uniqueIds
    .map((id) => byId.get(id))
    .filter((p): p is LoadedWikiContextPage => Boolean(p));
}

function loadGlobalBaselines(
  db: SqlDb,
  moodMode: MoodMode,
): { baselineMood: number | null; baselineMeaningfulness: number | null } {
  const moodRow = db
    .prepare(
      `SELECT AVG(m.score) AS raw_avg
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id`,
    )
    .get() as { raw_avg: number | null } | undefined;

  let baselineMood: number | null =
    moodRow?.raw_avg !== null && moodRow?.raw_avg !== undefined
      ? Number(moodRow.raw_avg)
      : null;

  if (moodMode === "adjusted" && baselineMood !== null) {
    const entries = db
      .prepare(
        `SELECT m.score AS mood_score,
                COALESCE((
                  SELECT SUM(a.mood_offset)
                  FROM journal_activities ja
                  JOIN activities a ON a.id = ja.activity_id
                  WHERE ja.journal_id = je.id
                ), 0.0) AS offset_sum
         FROM journal_entries je
         JOIN moods m ON m.id = je.mood_id`,
      )
      .all() as Array<{ mood_score: number; offset_sum: number }>;
    if (entries.length > 0) {
      const sum = entries.reduce(
        (acc, e) =>
          acc + computeAdjustedEntryMood(Number(e.mood_score), [Number(e.offset_sum)]),
        0,
      );
      baselineMood = sum / entries.length;
    }
  }

  const meanRow = db
    .prepare(
      `SELECT AVG(value) AS avg_meaning
       FROM entry_metrics
       WHERE metric_slug = 'meaningfulness'`,
    )
    .get() as { avg_meaning: number | null } | undefined;

  return {
    baselineMood,
    baselineMeaningfulness:
      meanRow?.avg_meaning !== null && meanRow?.avg_meaning !== undefined
        ? Number(meanRow.avg_meaning)
        : null,
  };
}

function loadMatchTerms(
  db: SqlDb,
  plan: RagRetrievalPlan,
): string[] {
  const terms: string[] = [...plan.keywords];

  if (plan.entityIds.length > 0) {
    const ph = plan.entityIds.map(() => "?").join(",");
    const ents = db
      .prepare(`SELECT canonical_name FROM entities WHERE id IN (${ph})`)
      .all(...plan.entityIds) as Array<{ canonical_name: string }>;
    const aliases = db
      .prepare(`SELECT alias_text FROM entity_aliases WHERE entity_id IN (${ph})`)
      .all(...plan.entityIds) as Array<{ alias_text: string }>;
    for (const e of ents) terms.push(e.canonical_name);
    for (const a of aliases) terms.push(a.alias_text);
  }

  if (plan.lifeEventIds.length > 0) {
    const ph = plan.lifeEventIds.map(() => "?").join(",");
    const evs = db
      .prepare(`SELECT title FROM life_events WHERE id IN (${ph})`)
      .all(...plan.lifeEventIds) as Array<{ title: string }>;
    const aliases = db
      .prepare(
        `SELECT alias_text FROM life_event_aliases WHERE life_event_id IN (${ph})`,
      )
      .all(...plan.lifeEventIds) as Array<{ alias_text: string }>;
    for (const e of evs) terms.push(e.title);
    for (const a of aliases) terms.push(a.alias_text);
  }

  return [...new Set(terms.map((t) => t.trim()).filter((t) => t.length > 0))];
}

function dateInRanges(isoDate: string, ranges: readonly RagDateRange[]): boolean {
  if (ranges.length === 0) return true;
  for (const r of ranges) {
    const from = r.from <= r.to ? r.from : r.to;
    const to = r.from <= r.to ? r.to : r.from;
    if (isoDate >= from && isoDate <= to) return true;
  }
  return false;
}

/**
 * Progressive Hybrid Retriever (`FR-RAG-03`, `FR-RAG-04`):
 * - Baseline: FTS5 keywords + Entities/Aliases + Life Events + Date/Mood/BulletType filters.
 * - Upgraded: Fuses bullet-level FTS5/Entity channels with day-level vector cosine search via RRF (`k=60`).
 * - Applies optional 1-hop bidirectional journal cross-reference following (`shared/journalDateRefs.ts`).
 * - Applies Wiki-First Compression salience boost for post-wiki updates and high-signal bullets.
 * - Honors `excludedBulletIds[]` and guarantees inclusion of manually `pinnedDates[]`.
 */
export async function retrieveRagEvidence(
  db: SqlDb,
  question: string,
  plan: RagRetrievalPlan,
  options: RagRetrievalOptions,
): Promise<RagRetrievalResult> {
  const excludedSet = new Set(
    (options.excludedBulletIds ?? []).filter((id) => Number.isInteger(id) && id > 0),
  );
  const pinnedDateSet = new Set(
    (options.pinnedDates ?? [])
      .map((d) => d.trim())
      .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
  );

  const wikiPages = loadWikiContextPages(db, plan.wikiPageIds);
  const matchTerms = loadMatchTerms(db, plan);
  const { baselineMood, baselineMeaningfulness } = loadGlobalBaselines(
    db,
    options.moodMode,
  );

  const candidateMap = new Map<number, RetrievedBulletCandidate>();
  const addCandidate = (
    row: RawBulletDbRow,
    reason: RagMatchReason,
    crossRefNote: string | null = null,
  ): RetrievedBulletCandidate => {
    const id = Number(row.bullet_id);
    let existing = candidateMap.get(id);
    if (!existing) {
      existing = rowToCandidate(row, options.moodMode);
      candidateMap.set(id, existing);
    } else if (
      row.occurrence_count !== undefined &&
      row.occurrence_count !== null
    ) {
      const nextReal = Math.max(
        existing.realOccurrenceCount ?? 0,
        Number(row.occurrence_count),
      );
      existing.realOccurrenceCount = nextReal;
      existing.occurrenceCount = nextReal;
    }
    if (!existing.matchReasons.includes(reason)) {
      existing.matchReasons.push(reason);
    }
    if (crossRefNote && !existing.crossRefNote) {
      existing.crossRefNote = crossRefNote;
    }
    return existing;
  };

  const scope = buildScopeClauses(plan.dateRanges);
  const scopeWhere =
    scope.whereSql.length > 0 ? `AND ${scope.whereSql.join(" AND ")}` : "";

  const rrfLists: Array<Array<{ key: string; weight?: number }>> = [];

  // -------------------------------------------------------------------------
  // Channel A: Bullet-level FTS5 Keyword Search
  // -------------------------------------------------------------------------
  const ftsQuery = buildSafeFtsOrQuery(plan.keywords);
  if (ftsQuery) {
    try {
      const ftsRows = db
        .prepare(
          `${BULLET_BASE_SELECT}, bm25(bullet_points_fts) AS rank_val
           FROM bullet_points_fts
           JOIN bullet_points bp ON bp.id = bullet_points_fts.rowid
           JOIN journal_entries je ON je.id = bp.journal_id
           JOIN moods m ON m.id = je.mood_id
           WHERE bullet_points_fts MATCH ?
           ${scopeWhere}
           ORDER BY bm25(bullet_points_fts) ASC, je.entry_date DESC
           LIMIT 180`,
        )
        .all(ftsQuery, ...scope.params) as unknown as RawBulletDbRow[];

      const list: Array<{ key: string; weight?: number }> = [];
      for (const r of ftsRows) {
        addCandidate(r, "keyword");
        list.push({ key: String(r.bullet_id), weight: 1.25 });
      }
      if (list.length > 0) rrfLists.push(list);
    } catch {
      // Defensive fallback: LIKE search if FTS query somehow fails on unusual unicode
      const likeConds = plan.keywords
        .map(() => "LOWER(bp.text) LIKE LOWER(?)")
        .join(" OR ");
      const likeParams = plan.keywords.map((k) => `%${k}%`);
      const rows = db
        .prepare(
          `${BULLET_BASE_SELECT}
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           JOIN moods m ON m.id = je.mood_id
           WHERE (${likeConds})
           ${scopeWhere}
           ORDER BY je.entry_date DESC
           LIMIT 180`,
        )
        .all(...likeParams, ...scope.params) as unknown as RawBulletDbRow[];
      const list: Array<{ key: string; weight?: number }> = [];
      for (const r of rows) {
        addCandidate(r, "keyword");
        list.push({ key: String(r.bullet_id), weight: 1.0 });
      }
      if (list.length > 0) rrfLists.push(list);
    }
  }

  // -------------------------------------------------------------------------
  // Channel B1: Entity Mentions
  // -------------------------------------------------------------------------
  if (plan.entityIds.length > 0) {
    const ph = plan.entityIds.map(() => "?").join(",");
    const entRows = db
      .prepare(
        `${BULLET_BASE_SELECT}, SUM(bem.occurrence_count) AS occurrence_count
         FROM bullet_entity_mentions bem
         JOIN bullet_points bp ON bp.id = bem.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE bem.entity_id IN (${ph})
         ${scopeWhere}
         GROUP BY bp.id
         ORDER BY SUM(bem.occurrence_count) DESC, je.entry_date DESC
         LIMIT 200`,
      )
      .all(...plan.entityIds, ...scope.params) as unknown as RawBulletDbRow[];

    const list: Array<{ key: string; weight?: number }> = [];
    for (const r of entRows) {
      addCandidate(r, "entity");
      list.push({ key: String(r.bullet_id), weight: 1.2 });
    }
    if (list.length > 0) rrfLists.push(list);
  }

  // -------------------------------------------------------------------------
  // Channel B2: Life Events (linked bullets + date-window bullets)
  // -------------------------------------------------------------------------
  if (plan.lifeEventIds.length > 0) {
    const ph = plan.lifeEventIds.map(() => "?").join(",");
    const evRows = db
      .prepare(
        `SELECT id, start_date, end_date FROM life_events WHERE id IN (${ph})`,
      )
      .all(...plan.lifeEventIds) as Array<{
      id: number;
      start_date: string;
      end_date: string | null;
    }>;

    const linkedRows = db
      .prepare(
        `${BULLET_BASE_SELECT}
         FROM life_event_bullets leb
         JOIN bullet_points bp ON bp.id = leb.bullet_id
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE leb.life_event_id IN (${ph})
         ${scopeWhere}
         GROUP BY bp.id
         ORDER BY je.entry_date DESC
         LIMIT 120`,
      )
      .all(...plan.lifeEventIds, ...scope.params) as unknown as RawBulletDbRow[];

    const list: Array<{ key: string; weight?: number }> = [];
    for (const r of linkedRows) {
      addCandidate(r, "life_event");
      list.push({ key: String(r.bullet_id), weight: 1.3 });
    }

    // Also include bullets inside each Life Event's [start_date .. end_date]
    for (const ev of evRows) {
      const evTo = ev.end_date ?? ev.start_date;
      const winRows = db
        .prepare(
          `${BULLET_BASE_SELECT}
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           JOIN moods m ON m.id = je.mood_id
           WHERE je.entry_date >= ? AND je.entry_date <= ?
           ${scopeWhere}
           ORDER BY je.entry_date ASC, bp.bullet_index ASC
           LIMIT 100`,
        )
        .all(ev.start_date, evTo, ...scope.params) as unknown as RawBulletDbRow[];
      for (const r of winRows) {
        addCandidate(r, "life_event");
        list.push({ key: String(r.bullet_id), weight: 0.9 });
      }
    }

    if (list.length > 0) rrfLists.push(list);
  }

  // -------------------------------------------------------------------------
  // Channel C: Semantic Day Vector Search (Progressive Hybrid Upgrade)
  // -------------------------------------------------------------------------
  let retrievalMode: RagRetrievalMode = "fts";
  const storedModel = getStoredEmbeddingModel(db);
  const semanticQueryText = [question.trim(), ...plan.keywords].filter(Boolean).join(" ").trim();

  if (storedModel && semanticQueryText.length > 0) {
    try {
      const { adapter } = await resolveEmbeddingAdapter({
        adapter: options.embeddingAdapter,
        preferredModelName: storedModel.modelName,
        preferredDimensions: storedModel.dimensions,
      });

      if (adapter.modelName === storedModel.modelName) {
        const queryVec = await adapter.embed(semanticQueryText);

        // Optional date-range restriction on stored day keys
        let allowedDayKeys: Set<string> | null = null;
        if (plan.dateRanges.length > 0) {
          const dayRows = db
            .prepare(
              `SELECT target_key FROM rag_embeddings
               WHERE target_type = 'day' AND model_name = ?`,
            )
            .all(storedModel.modelName) as Array<{ target_key: string }>;
          allowedDayKeys = new Set(
            dayRows
              .map((r) => r.target_key)
              .filter((d) => dateInRanges(d, plan.dateRanges)),
          );
        }

        const dayHits = searchStoredVectors(db, queryVec, "day", {
          topK: 25,
          minSimilarity: 0.1,
          modelName: storedModel.modelName,
          allowedKeys: allowedDayKeys,
        });

        if (dayHits.length > 0) {
          retrievalMode = "hybrid";
          const hitDates = dayHits.map((h) => h.targetKey);
          const dateRank = new Map<string, number>();
          dayHits.forEach((h, idx) => dateRank.set(h.targetKey, idx));

          const ph = hitDates.map(() => "?").join(",");
          const semRows = db
            .prepare(
              `${BULLET_BASE_SELECT}
               FROM bullet_points bp
               JOIN journal_entries je ON je.id = bp.journal_id
               JOIN moods m ON m.id = je.mood_id
               WHERE je.entry_date IN (${ph})
               ${scopeWhere}
               ORDER BY je.entry_date DESC, bp.bullet_index ASC
               LIMIT 220`,
            )
            .all(...hitDates, ...scope.params) as unknown as RawBulletDbRow[];

          // Order semantic bullets by their day's cosine rank, prioritizing main/event/worry/accomplishment
          const typeWeight: Record<string, number> = {
            main: 0,
            event: 1,
            accomplishment: 2,
            worry: 3,
            gratitude: 4,
            plan_old: 5,
            extra: 6,
          };
          semRows.sort((a, b) => {
            const ra = dateRank.get(a.entry_date) ?? 999;
            const rb = dateRank.get(b.entry_date) ?? 999;
            if (ra !== rb) return ra - rb;
            return (typeWeight[a.bullet_type] ?? 9) - (typeWeight[b.bullet_type] ?? 9);
          });

          const semList: Array<{ key: string; weight?: number }> = [];
          for (const r of semRows) {
            addCandidate(r, "semantic");
            semList.push({ key: String(r.bullet_id), weight: 1.15 });
          }
          if (semList.length > 0) rrfLists.push(semList);
        }
      }
    } catch {
      // Never fail retrieval if semantic adapter throws; fall back gracefully to FTS5
      retrievalMode = "fts";
    }
  }

  // -------------------------------------------------------------------------
  // Channel D: Scope-Only Baseline (date ranges with no keywords/entities)
  // -------------------------------------------------------------------------
  const hasExplicitNarrowQuery =
    Boolean(ftsQuery) ||
    plan.entityIds.length > 0 ||
    plan.lifeEventIds.length > 0;
  const hasScopeFilter = plan.dateRanges.length > 0;

  if ((!hasExplicitNarrowQuery && hasScopeFilter) || (candidateMap.size === 0 && hasScopeFilter)) {
    const scopeRows = db
      .prepare(
        `${BULLET_BASE_SELECT}
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE 1 = 1
         ${scopeWhere}
         ORDER BY je.entry_date DESC, bp.bullet_index ASC
         LIMIT 200`,
      )
      .all(...scope.params) as unknown as RawBulletDbRow[];

    const list: Array<{ key: string; weight?: number }> = [];
    for (const r of scopeRows) {
      addCandidate(r, "date");
      list.push({ key: String(r.bullet_id), weight: 0.8 });
    }
    if (list.length > 0) rrfLists.push(list);
  }

  // Fallback when user asks a broad question with zero filters & zero hits (e.g., "Summarize my recent journals")
  if (candidateMap.size === 0 && !hasExplicitNarrowQuery && !hasScopeFilter) {
    const recentRows = db
      .prepare(
        `${BULLET_BASE_SELECT}
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         ORDER BY je.entry_date DESC, bp.bullet_index ASC
         LIMIT 120`,
      )
      .all() as unknown as RawBulletDbRow[];
    const list: Array<{ key: string; weight?: number }> = [];
    for (const r of recentRows) {
      addCandidate(r, "date");
      list.push({ key: String(r.bullet_id), weight: 0.6 });
    }
    if (list.length > 0) rrfLists.push(list);
  }

  // Compute Reciprocal Rank Fusion (k = 60) across all populated retrieval channels
  const rrfScores = computeReciprocalRankFusion(rrfLists, RAG_RRF_K);
  for (const [id, cand] of candidateMap.entries()) {
    cand.rrfScore = rrfScores.get(String(id)) ?? 0;
  }

  // -------------------------------------------------------------------------
  // Wiki-First Compression Adjustment (`FR-RAG-04`)
  // -------------------------------------------------------------------------
  if (options.wikiFirstCompression && wikiPages.length > 0) {
    const draftedWikiPages = wikiPages.filter(
      (p) => p.bodyMd.length > 0 && p.lastDraftedAt !== null,
    );
    if (draftedWikiPages.length > 0) {
      const entityDraftCutoff = new Map<number, string>();
      const eventDraftCutoff = new Map<number, string>();
      for (const wp of draftedWikiPages) {
        if (!wp.lastDraftedAt) continue;
        if (wp.targetType === "entity") {
          entityDraftCutoff.set(wp.targetId, wp.lastDraftedAt);
        } else if (wp.targetType === "life_event") {
          eventDraftCutoff.set(wp.targetId, wp.lastDraftedAt);
        }
      }

      // Find bullets covered by drafted Entity or Life Event Wiki pages
      const coveredEntityIds = [...entityDraftCutoff.keys()];
      const coveredEventIds = [...eventDraftCutoff.keys()];
      const preWikiBulletIds = new Set<number>();
      const postWikiBulletIds = new Set<number>();

      if (coveredEntityIds.length > 0) {
        const ph = coveredEntityIds.map(() => "?").join(",");
        const mRows = db
          .prepare(
            `SELECT bem.bullet_id, bem.entity_id, bem.created_at
             FROM bullet_entity_mentions bem
             WHERE bem.entity_id IN (${ph})`,
          )
          .all(...coveredEntityIds) as Array<{
          bullet_id: number;
          entity_id: number;
          created_at: string;
        }>;
        for (const r of mRows) {
          const cutoff = entityDraftCutoff.get(Number(r.entity_id));
          if (!cutoff) continue;
          if (r.created_at > cutoff) {
            postWikiBulletIds.add(Number(r.bullet_id));
          } else {
            preWikiBulletIds.add(Number(r.bullet_id));
          }
        }
      }

      if (coveredEventIds.length > 0) {
        const ph = coveredEventIds.map(() => "?").join(",");
        const evLinkRows = db
          .prepare(
            `SELECT leb.bullet_id, leb.life_event_id, leb.created_at
             FROM life_event_bullets leb
             WHERE leb.life_event_id IN (${ph})`,
          )
          .all(...coveredEventIds) as Array<{
          bullet_id: number;
          life_event_id: number;
          created_at: string;
        }>;
        for (const r of evLinkRows) {
          const cutoff = eventDraftCutoff.get(Number(r.life_event_id));
          if (!cutoff) continue;
          if (r.created_at > cutoff) {
            postWikiBulletIds.add(Number(r.bullet_id));
          } else {
            preWikiBulletIds.add(Number(r.bullet_id));
          }
        }

        const evSpanRows = db
          .prepare(
            `SELECT id, start_date, end_date FROM life_events WHERE id IN (${ph})`,
          )
          .all(...coveredEventIds) as Array<{
          id: number;
          start_date: string;
          end_date: string | null;
        }>;
        for (const ev of evSpanRows) {
          const cutoff = eventDraftCutoff.get(Number(ev.id));
          if (!cutoff) continue;
          const evTo = ev.end_date ?? ev.start_date;
          for (const cand of candidateMap.values()) {
            if (cand.entryDate >= ev.start_date && cand.entryDate <= evTo) {
              if (cand.entryCreatedAt > cutoff) {
                postWikiBulletIds.add(cand.bulletId);
              } else {
                preWikiBulletIds.add(cand.bulletId);
              }
            }
          }
        }
      }

      for (const cand of candidateMap.values()) {
        if (postWikiBulletIds.has(cand.bulletId)) {
          // Strongly boost fresh post-Wiki bullets not yet synthesized into the Wiki page
          // (without mutating `realOccurrenceCount` so prompt display counts stay exact)
          cand.rrfScore += 0.04;
        } else if (
          preWikiBulletIds.has(cand.bulletId) &&
          !cand.isLifeEventLinked &&
          cand.bulletType !== "event" &&
          cand.bulletType !== "worry" &&
          !cand.matchReasons.includes("keyword")
        ) {
          // Gently deprioritize routine pre-wiki mentions so compressed Wiki covers them
          cand.rrfScore *= 0.65;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // 1-Hop Bidirectional Cross-Reference Following (`FR-RAG-04`)
  // -------------------------------------------------------------------------
  if (options.includeCrossRefs) {
    const crossRefLimit = Math.max(
      1,
      options.crossRefLimit ?? RAG_DEFAULT_CROSS_REF_LIMIT,
    );

    // Order primary candidates descending by RRF score so cross-ref budgets prioritize top hits
    const rankedPrimary = [...candidateMap.values()]
      .filter((c) => !excludedSet.has(c.bulletId))
      .sort((a, b) => b.rrfScore - a.rrfScore || b.entryDate.localeCompare(a.entryDate));

    const primaryDates = new Set<string>();
    for (const cand of rankedPrimary) {
      primaryDates.add(cand.entryDate);
    }
    for (const d of pinnedDateSet) primaryDates.add(d);

    let crossRefsAdded = 0;

    // 1. Outgoing 1-hop refs: scan highest-ranked primary bullets first (excluding accomplishment backlog notes)
    const outgoingTargets = new Map<string, string>(); // targetDate -> sourceDate
    for (const cand of rankedPrimary) {
      if (cand.bulletType === "accomplishment") continue;
      const spans = parseJournalDateReferences(cand.text, cand.entryDate);
      for (const span of spans) {
        if (span.isoDate === cand.entryDate) continue;
        if (primaryDates.has(span.isoDate)) continue;
        if (!outgoingTargets.has(span.isoDate)) {
          outgoingTargets.set(span.isoDate, cand.entryDate);
        }
      }
    }

    // Also scan non-accomplishment bullets on top primaryDates that mention "journal"
    if (primaryDates.size > 0 && outgoingTargets.size < crossRefLimit * 2) {
      const pList = [...primaryDates].slice(0, 100);
      const ph = pList.map(() => "?").join(",");
      const extraOut = db
        .prepare(
          `SELECT je.entry_date, bp.text
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           WHERE je.entry_date IN (${ph})
             AND bp.bullet_type != 'accomplishment'
             AND LOWER(bp.text) LIKE '%journal%'`,
        )
        .all(...pList) as Array<{ entry_date: string; text: string }>;
      for (const row of extraOut) {
        const spans = parseJournalDateReferences(row.text, row.entry_date);
        for (const span of spans) {
          if (span.isoDate === row.entry_date) continue;
          if (primaryDates.has(span.isoDate)) continue;
          if (!outgoingTargets.has(span.isoDate)) {
            outgoingTargets.set(span.isoDate, row.entry_date);
          }
        }
      }
    }

    if (outgoingTargets.size > 0 && crossRefsAdded < crossRefLimit) {
      // Do not truncate targetDates to crossRefLimit before verifying which dates exist in SQLite
      const targetDates = [...outgoingTargets.keys()].slice(0, 60);
      const targetOrder = new Map<string, number>();
      targetDates.forEach((d, idx) => targetOrder.set(d, idx));
      const ph = targetDates.map(() => "?").join(",");
      const targetRows = db
        .prepare(
          `${BULLET_BASE_SELECT}
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           JOIN moods m ON m.id = je.mood_id
           WHERE je.entry_date IN (${ph})
             AND bp.bullet_type IN ('main', 'event', 'worry', 'accomplishment', 'gratitude', 'extra')
           ORDER BY je.entry_date ASC,
                    CASE bp.bullet_type
                      WHEN 'main' THEN 0
                      WHEN 'event' THEN 1
                      WHEN 'worry' THEN 2
                      WHEN 'accomplishment' THEN 3
                      ELSE 4
                    END ASC,
                    bp.bullet_index ASC`,
        )
        .all(...targetDates) as unknown as RawBulletDbRow[];

      // Preserve priority ordering of referenced targetDates
      targetRows.sort((a, b) => {
        const oa = targetOrder.get(a.entry_date) ?? 999;
        const ob = targetOrder.get(b.entry_date) ?? 999;
        if (oa !== ob) return oa - ob;
        return a.bullet_index - b.bullet_index;
      });

      const perTargetCount = new Map<string, number>();
      for (const r of targetRows) {
        if (crossRefsAdded >= crossRefLimit) break;
        if (candidateMap.has(Number(r.bullet_id))) continue;
        const alreadyForDay = perTargetCount.get(r.entry_date) ?? 0;
        if (alreadyForDay >= 2) continue;
        const sourceDate = outgoingTargets.get(r.entry_date) ?? "";
        const added = addCandidate(
          r,
          "cross_ref",
          sourceDate ? `Ref from ${sourceDate}` : "Cross-Ref",
        );
        added.rrfScore = Math.max(added.rrfScore, 0.012);
        perTargetCount.set(r.entry_date, alreadyForDay + 1);
        crossRefsAdded += 1;
      }
    }

    // 2. Incoming 1-hop backlinks: lightweight full-history scan (zero 400-row cliff,
    //    zero correlated subqueries until matching <= crossRefLimit IDs are selected)
    if (
      crossRefsAdded < crossRefLimit &&
      (primaryDates.size > 0 || plan.dateRanges.length > 0)
    ) {
      const lightRefRows = db
        .prepare(
          `SELECT bp.id AS bullet_id, je.entry_date, bp.text
           FROM bullet_points bp
           JOIN journal_entries je ON je.id = bp.journal_id
           WHERE bp.bullet_type != 'accomplishment'
             AND LOWER(bp.text) LIKE '%journal%'
           ORDER BY je.entry_date DESC, bp.bullet_index ASC`,
        )
        .all() as Array<{ bullet_id: number; entry_date: string; text: string }>;

      const matchedBacklinkNotes = new Map<number, string>();
      const matchedBacklinkIds: number[] = [];
      for (const r of lightRefRows) {
        if (crossRefsAdded + matchedBacklinkIds.length >= crossRefLimit) break;
        const bId = Number(r.bullet_id);
        if (candidateMap.has(bId)) continue;
        const spans = parseJournalDateReferences(r.text, r.entry_date);
        const matchedTarget = spans.find(
          (s) =>
            s.isoDate !== r.entry_date &&
            (primaryDates.has(s.isoDate) ||
              (plan.dateRanges.length > 0 &&
                dateInRanges(s.isoDate, plan.dateRanges))),
        );
        if (!matchedTarget) continue;
        matchedBacklinkIds.push(bId);
        matchedBacklinkNotes.set(bId, `Ref to ${matchedTarget.isoDate}`);
      }

      if (matchedBacklinkIds.length > 0) {
        const ph = matchedBacklinkIds.map(() => "?").join(",");
        const hydratedRows = db
          .prepare(
            `${BULLET_BASE_SELECT}
             FROM bullet_points bp
             JOIN journal_entries je ON je.id = bp.journal_id
             JOIN moods m ON m.id = je.mood_id
             WHERE bp.id IN (${ph})
             ORDER BY je.entry_date DESC, bp.bullet_index ASC`,
          )
          .all(...matchedBacklinkIds) as unknown as RawBulletDbRow[];

        for (const r of hydratedRows) {
          const bId = Number(r.bullet_id);
          const note = matchedBacklinkNotes.get(bId) ?? "Cross-Ref";
          const added = addCandidate(r, "cross_ref", note);
          added.rrfScore = Math.max(added.rrfScore, 0.012);
          crossRefsAdded += 1;
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Guarantee Inclusion of Manually Pinned Dates
  // -------------------------------------------------------------------------
  if (pinnedDateSet.size > 0) {
    const pDates = [...pinnedDateSet];
    const ph = pDates.map(() => "?").join(",");
    const pinRows = db
      .prepare(
        `${BULLET_BASE_SELECT}
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         JOIN moods m ON m.id = je.mood_id
         WHERE je.entry_date IN (${ph})
         ORDER BY je.entry_date ASC, bp.bullet_index ASC`,
      )
      .all(...pDates) as unknown as RawBulletDbRow[];

    for (const r of pinRows) {
      const added = addCandidate(r, "date");
      added.rrfScore = Math.max(added.rrfScore, 0.02);
    }
  }

  // Apply user per-item exclusions
  let excludedCount = 0;
  const finalCandidates: RetrievedBulletCandidate[] = [];
  for (const cand of candidateMap.values()) {
    if (excludedSet.has(cand.bulletId)) {
      excludedCount += 1;
      continue;
    }
    finalCandidates.push(cand);
  }

  // Encode RRF relevance (+ real entity mention bonus) into `occurrenceCount` salience weight
  // for ALL candidates so wikiPromptRelay's stratified selector honors hybrid RRF + Wiki-First
  // rankings across both keyword/semantic and entity channels (while `realOccurrenceCount`
  // remains untouched for exact display formatting in `ragPromptBuilder.ts`).
  if (finalCandidates.length > 0) {
    const maxRrf = Math.max(...finalCandidates.map((c) => c.rrfScore), 1e-6);
    for (const cand of finalCandidates) {
      const rrfWeight = Math.max(1, Math.round((cand.rrfScore / maxRrf) * 6));
      const entityRepeatBonus =
        cand.realOccurrenceCount !== null && cand.realOccurrenceCount > 1
          ? Math.min(3, cand.realOccurrenceCount - 1)
          : 0;
      cand.occurrenceCount = rrfWeight + entityRepeatBonus;
    }
  }

  // Determine active scope dates for Stats Snapshot
  const scopeDateSet = new Set<string>();
  if (plan.dateRanges.length > 0) {
    const validRanges = plan.dateRanges.filter(
      (r) =>
        /^\d{4}-\d{2}-\d{2}$/.test(r.from) && /^\d{4}-\d{2}-\d{2}$/.test(r.to),
    );
    if (validRanges.length > 0) {
      const orSql = validRanges
        .map(() => "(entry_date >= ? AND entry_date <= ?)")
        .join(" OR ");
      const params: string[] = [];
      for (const r of validRanges) {
        params.push(r.from <= r.to ? r.from : r.to, r.from <= r.to ? r.to : r.from);
      }
      const rows = db
        .prepare(`SELECT DISTINCT entry_date FROM journal_entries WHERE ${orSql}`)
        .all(...params) as Array<{ entry_date: string }>;
      for (const row of rows) scopeDateSet.add(row.entry_date);
    }
  }
  if (scopeDateSet.size === 0) {
    for (const cand of finalCandidates) {
      scopeDateSet.add(cand.entryDate);
    }
  }

  return {
    candidates: finalCandidates,
    wikiPages,
    retrievalMode,
    matchTerms,
    excludedCount,
    scopeDates: [...scopeDateSet].sort(),
    baselineMood,
    baselineMeaningfulness,
  };
}
