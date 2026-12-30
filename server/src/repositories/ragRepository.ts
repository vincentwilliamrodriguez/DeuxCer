import type { SqlDb } from "../../../shared/sqlDb.js";
import {
  DEFAULT_RAG_OLLAMA_CONFIG,
  RAG_OLLAMA_CONFIG_SETTING_KEY,
} from "../../../shared/constants.js";
import type {
  CreateRagPresetRequest,
  EntityType,
  LifeEventCategory,
  MoodMode,
  RagDateRange,
  RagGenerateRequest,
  RagOllamaConfig,
  RagPlanEntityChip,
  RagPlanLifeEventChip,
  RagPlanResponse,
  RagPlanWikiPageChip,
  RagPresetOptions,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  RagRetrievalPlan,
  UpdateRagPresetRequest,
  WikiTargetType,
} from "../../../shared/types.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../../../shared/errors.js";
import {
  buildDeterministicRetrievalPlan,
  type PlannerCatalog,
  type SemanticWikiSuggestion,
} from "../rag/queryPlanner.js";
import {
  getStoredEmbeddingModel,
  resolveEmbeddingAdapter,
  searchStoredVectors,
  type RagEmbeddingAdapter,
} from "../rag/ragVectorStore.js";
import {
  buildRagPromptResponse,
  computeRagStatsSnapshot,
} from "../rag/ragPromptBuilder.js";
import { retrieveRagEvidence } from "../rag/ragRetriever.js";

// ---------------------------------------------------------------------------
// Sanitization Helpers
// ---------------------------------------------------------------------------

export function sanitizeRagPlan(raw: Partial<RagRetrievalPlan> | null | undefined): RagRetrievalPlan {
  const keywords: string[] = [];
  const seenKw = new Set<string>();
  if (Array.isArray(raw?.keywords)) {
    for (const item of raw.keywords) {
      if (typeof item !== "string") continue;
      const t = item.trim().slice(0, 80);
      if (!t) continue;
      const key = t.toLowerCase();
      if (seenKw.has(key)) continue;
      seenKw.add(key);
      keywords.push(t);
    }
  }

  const cleanIntArray = (arr: unknown): number[] => {
    if (!Array.isArray(arr)) return [];
    return [
      ...new Set(
        arr
          .map((v) => Number(v))
          .filter((n) => Number.isInteger(n) && n > 0),
      ),
    ];
  };

  const dateRanges: RagDateRange[] = [];
  if (Array.isArray(raw?.dateRanges)) {
    for (const r of raw.dateRanges) {
      if (
        r &&
        typeof r === "object" &&
        typeof r.from === "string" &&
        typeof r.to === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(r.from.trim()) &&
        /^\d{4}-\d{2}-\d{2}$/.test(r.to.trim())
      ) {
        const from = r.from.trim();
        const to = r.to.trim();
        const normFrom = from <= to ? from : to;
        const normTo = from <= to ? to : from;
        if (!dateRanges.some((d) => d.from === normFrom && d.to === normTo)) {
          dateRanges.push(
            typeof r.label === "string" && r.label.trim()
              ? { from: normFrom, to: normTo, label: r.label.trim().slice(0, 80) }
              : { from: normFrom, to: normTo },
          );
        }
      }
    }
  }

  return {
    keywords,
    entityIds: cleanIntArray(raw?.entityIds),
    lifeEventIds: cleanIntArray(raw?.lifeEventIds),
    wikiPageIds: cleanIntArray(raw?.wikiPageIds),
    dateRanges,
  };
}

function sanitizePresetOptions(
  raw: RagPresetOptions | null | undefined,
): RagPresetOptions {
  if (!raw || typeof raw !== "object") return {};
  const out: RagPresetOptions = {};
  if (typeof raw.includeCrossRefs === "boolean") {
    out.includeCrossRefs = raw.includeCrossRefs;
  }
  if (typeof raw.includeStatsSnapshot === "boolean") {
    out.includeStatsSnapshot = raw.includeStatsSnapshot;
  }
  if (typeof raw.wikiFirstCompression === "boolean") {
    out.wikiFirstCompression = raw.wikiFirstCompression;
  }
  if (typeof raw.maxBullets === "number" && Number.isFinite(raw.maxBullets) && raw.maxBullets > 0) {
    out.maxBullets = Math.floor(raw.maxBullets);
  }
  if (typeof raw.includeAll === "boolean") {
    out.includeAll = raw.includeAll;
  }
  if (raw.excerptMode === "focused" || raw.excerptMode === "full") {
    out.excerptMode = raw.excerptMode;
  }
  if (
    typeof raw.fullDayLimit === "number" &&
    Number.isFinite(raw.fullDayLimit) &&
    raw.fullDayLimit >= 0
  ) {
    out.fullDayLimit = Math.floor(raw.fullDayLimit);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Optional Local Ollama Config (`app_settings`)
// ---------------------------------------------------------------------------

export function getRagOllamaConfig(db: SqlDb): RagOllamaConfig {
  const row = db
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .get(RAG_OLLAMA_CONFIG_SETTING_KEY) as { value_json: string } | undefined;

  if (!row) {
    return { ...DEFAULT_RAG_OLLAMA_CONFIG };
  }

  try {
    const parsed = JSON.parse(row.value_json) as Partial<RagOllamaConfig>;
    return {
      baseUrl:
        typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()
          ? parsed.baseUrl.trim()
          : DEFAULT_RAG_OLLAMA_CONFIG.baseUrl,
      model:
        typeof parsed.model === "string" && parsed.model.trim()
          ? parsed.model.trim()
          : DEFAULT_RAG_OLLAMA_CONFIG.model,
      enabled: Boolean(parsed.enabled),
    };
  } catch {
    return { ...DEFAULT_RAG_OLLAMA_CONFIG };
  }
}

export function setRagOllamaConfig(
  db: SqlDb,
  patch: Partial<RagOllamaConfig>,
  now: () => Date = () => new Date(),
): RagOllamaConfig {
  const current = getRagOllamaConfig(db);
  const next: RagOllamaConfig = {
    baseUrl:
      typeof patch.baseUrl === "string"
        ? patch.baseUrl.trim().replace(/\/+$/, "") || DEFAULT_RAG_OLLAMA_CONFIG.baseUrl
        : current.baseUrl,
    model:
      typeof patch.model === "string"
        ? patch.model.trim() || DEFAULT_RAG_OLLAMA_CONFIG.model
        : current.model,
    enabled:
      typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
  };

  if (!/^https?:\/\/.+/i.test(next.baseUrl)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid Ollama Base URL",
        "Ollama Base URL must begin with http:// or https://.",
        ["Example: http://127.0.0.1:11434"],
      ),
    );
  }

  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
  ).run(RAG_OLLAMA_CONFIG_SETTING_KEY, JSON.stringify(next), now().toISOString());

  return next;
}

// ---------------------------------------------------------------------------
// Saved Query Presets CRUD (`rag_query_presets`)
// ---------------------------------------------------------------------------

interface PresetRow {
  id: number;
  name: string;
  question: string;
  plan_json: string;
  created_at: string;
  updated_at: string;
}

function rowToPreset(row: PresetRow): RagQueryPresetRecord {
  let plan: RagRetrievalPlan = sanitizeRagPlan(null);
  let options: RagPresetOptions = {};
  try {
    const parsed = JSON.parse(row.plan_json) as
      | ({ plan?: Partial<RagRetrievalPlan>; options?: RagPresetOptions } & Partial<RagRetrievalPlan>)
      | null;
    if (parsed && typeof parsed === "object") {
      if ("plan" in parsed && parsed.plan && typeof parsed.plan === "object") {
        plan = sanitizeRagPlan(parsed.plan);
        options = sanitizePresetOptions(parsed.options);
      } else {
        plan = sanitizeRagPlan(parsed);
      }
    }
  } catch {
    // Keep safe empty plan
  }

  return {
    id: Number(row.id),
    name: row.name,
    question: row.question,
    plan,
    options,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listRagPresets(db: SqlDb): RagQueryPresetRecord[] {
  const rows = db
    .prepare(
      `SELECT id, name, question, plan_json, created_at, updated_at
       FROM rag_query_presets
       ORDER BY updated_at DESC, id DESC`,
    )
    .all() as unknown as PresetRow[];
  return rows.map(rowToPreset);
}

export function createRagPreset(
  db: SqlDb,
  req: CreateRagPresetRequest,
  now: () => Date = () => new Date(),
): RagQueryPresetRecord {
  const name = (req.name ?? "").trim();
  const question = (req.question ?? "").trim();
  if (!name) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Preset name is required",
        "Provide a short name for this saved query preset.",
      ),
    );
  }
  if (!question) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Preset question is required",
        "Enter a question before saving a query preset.",
      ),
    );
  }

  const plan = sanitizeRagPlan(req.plan);
  const options = sanitizePresetOptions(req.options);
  const nowIso = now().toISOString();
  const payloadJson = JSON.stringify({ plan, options });

  const info = db
    .prepare(
      `INSERT INTO rag_query_presets (name, question, plan_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(name.slice(0, 120), question.slice(0, 2000), payloadJson, nowIso, nowIso);

  const created = db
    .prepare(
      `SELECT id, name, question, plan_json, created_at, updated_at
       FROM rag_query_presets WHERE id = ?`,
    )
    .get(Number(info.lastInsertRowid)) as unknown as PresetRow;
  return rowToPreset(created);
}

export function updateRagPreset(
  db: SqlDb,
  id: number,
  req: UpdateRagPresetRequest,
  now: () => Date = () => new Date(),
): RagQueryPresetRecord {
  const existingRow = db
    .prepare(
      `SELECT id, name, question, plan_json, created_at, updated_at
       FROM rag_query_presets WHERE id = ?`,
    )
    .get(id) as unknown as PresetRow | undefined;
  if (!existingRow) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Query preset not found",
        `No saved query preset found with id ${id}.`,
      ),
    );
  }

  const current = rowToPreset(existingRow);
  const nextName =
    req.name !== undefined ? req.name.trim() : current.name;
  const nextQuestion =
    req.question !== undefined ? req.question.trim() : current.question;
  if (!nextName) {
    throw new HttpDomainError(
      makeBadRequestError("Preset name is required", "Preset name cannot be empty."),
    );
  }
  if (!nextQuestion) {
    throw new HttpDomainError(
      makeBadRequestError("Preset question is required", "Preset question cannot be empty."),
    );
  }

  const nextPlan =
    req.plan !== undefined ? sanitizeRagPlan(req.plan) : current.plan;
  const nextOptions =
    req.options !== undefined
      ? sanitizePresetOptions(req.options)
      : current.options;
  const nowIso = now().toISOString();

  db.prepare(
    `UPDATE rag_query_presets
     SET name = ?, question = ?, plan_json = ?, updated_at = ?
     WHERE id = ?`,
  ).run(
    nextName.slice(0, 120),
    nextQuestion.slice(0, 2000),
    JSON.stringify({ plan: nextPlan, options: nextOptions }),
    nowIso,
    id,
  );

  const updated = db
    .prepare(
      `SELECT id, name, question, plan_json, created_at, updated_at
       FROM rag_query_presets WHERE id = ?`,
    )
    .get(id) as unknown as PresetRow;
  return rowToPreset(updated);
}

export function deleteRagPreset(
  db: SqlDb,
  id: number,
): { deletedId: number } {
  const existing = db
    .prepare("SELECT id FROM rag_query_presets WHERE id = ?")
    .get(id) as { id: number } | undefined;
  if (!existing) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Query preset not found",
        `No saved query preset found with id ${id}.`,
      ),
    );
  }
  db.prepare("DELETE FROM rag_query_presets WHERE id = ?").run(id);
  return { deletedId: id };
}

// ---------------------------------------------------------------------------
// Catalog Loader, Planner & Prompt Generation Orchestration
// ---------------------------------------------------------------------------

export function loadPlannerCatalog(db: SqlDb): PlannerCatalog {
  const wikiRows = db
    .prepare(
      `SELECT wp.id, wp.target_type, wp.target_id,
              COALESCE(e.canonical_name, le.title, '') AS title,
              e.entity_type,
              le.category
       FROM wiki_pages wp
       LEFT JOIN entities e ON wp.target_type = 'entity' AND e.id = wp.target_id
       LEFT JOIN life_events le ON wp.target_type = 'life_event' AND le.id = wp.target_id
       ORDER BY LOWER(COALESCE(e.canonical_name, le.title, '')) ASC`,
    )
    .all() as Array<{
    id: number;
    target_type: string;
    target_id: number;
    title: string;
    entity_type: string | null;
    category: string | null;
  }>;

  const wikiByTarget = new Map<string, number>();
  const wikiPages: RagPlanWikiPageChip[] = wikiRows.map((r) => {
    const targetType: WikiTargetType =
      r.target_type === "life_event" ? "life_event" : "entity";
    wikiByTarget.set(`${targetType}:${r.target_id}`, Number(r.id));
    return {
      id: Number(r.id),
      targetType,
      targetId: Number(r.target_id),
      title: r.title || `Wiki Page #${r.id}`,
      entityType: (r.entity_type as EntityType | null) ?? null,
      category: (r.category as LifeEventCategory | null) ?? null,
    };
  });

  const entityRows = db
    .prepare(
      `SELECT id, canonical_name, entity_type
       FROM entities
       ORDER BY LOWER(canonical_name) ASC`,
    )
    .all() as Array<{ id: number; canonical_name: string; entity_type: string }>;

  const aliasRows = db
    .prepare("SELECT entity_id, alias_text FROM entity_aliases")
    .all() as Array<{ entity_id: number; alias_text: string }>;

  const aliasesByEntity = new Map<number, string[]>();
  for (const a of aliasRows) {
    const id = Number(a.entity_id);
    const list = aliasesByEntity.get(id);
    if (list) list.push(a.alias_text);
    else aliasesByEntity.set(id, [a.alias_text]);
  }

  const entities = entityRows.map((e) => ({
    id: Number(e.id),
    canonicalName: e.canonical_name,
    entityType: e.entity_type as EntityType,
    wikiPageId: wikiByTarget.get(`entity:${e.id}`) ?? null,
    aliases: aliasesByEntity.get(Number(e.id)) ?? [],
  }));

  const evRows = db
    .prepare(
      `SELECT id, title, start_date, end_date, category
       FROM life_events
       ORDER BY start_date DESC, LOWER(title) ASC`,
    )
    .all() as Array<{
    id: number;
    title: string;
    start_date: string;
    end_date: string | null;
    category: string;
  }>;

  const evAliasRows = db
    .prepare("SELECT life_event_id, alias_text FROM life_event_aliases")
    .all() as Array<{ life_event_id: number; alias_text: string }>;

  const aliasesByEvent = new Map<number, string[]>();
  for (const a of evAliasRows) {
    const id = Number(a.life_event_id);
    const list = aliasesByEvent.get(id);
    if (list) list.push(a.alias_text);
    else aliasesByEvent.set(id, [a.alias_text]);
  }

  const lifeEvents = evRows.map((ev) => ({
    id: Number(ev.id),
    title: ev.title,
    startDate: ev.start_date,
    endDate: ev.end_date ?? null,
    category: ev.category as LifeEventCategory,
    wikiPageId: wikiByTarget.get(`life_event:${ev.id}`) ?? null,
    aliases: aliasesByEvent.get(Number(ev.id)) ?? [],
  }));

  const moodRows = db
    .prepare("SELECT name FROM moods ORDER BY sort_order ASC, name ASC")
    .all() as Array<{ name: string }>;

  return {
    entities,
    lifeEvents,
    wikiPages,
    moodNames: moodRows.map((m) => m.name),
  };
}

export async function planRagQuery(
  db: SqlDb,
  question: string,
  now: () => Date = () => new Date(),
  embeddingAdapter?: RagEmbeddingAdapter,
): Promise<RagPlanResponse> {
  const startMs = performance.now();
  const catalog = loadPlannerCatalog(db);

  // Check if embeddings exist; if wiki vectors exist, suggest topically relevant Wiki pages
  const storedModel = getStoredEmbeddingModel(db);
  const embeddingsAvailable = storedModel !== null;
  let semanticWikiSuggestions: SemanticWikiSuggestion[] = [];

  if (storedModel && question.trim().length >= 3) {
    const wikiVecCount = db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM rag_embeddings
         WHERE target_type = 'wiki_page' AND model_name = ?`,
      )
      .get(storedModel.modelName) as { cnt: number } | undefined;

    if (Number(wikiVecCount?.cnt ?? 0) > 0) {
      try {
        const { adapter } = await resolveEmbeddingAdapter({
          adapter: embeddingAdapter,
          preferredModelName: storedModel.modelName,
          preferredDimensions: storedModel.dimensions,
        });
        if (adapter.modelName === storedModel.modelName) {
          const qVec = await adapter.embed(question.trim());
          const hits = searchStoredVectors(db, qVec, "wiki_page", {
            topK: 5,
            minSimilarity: 0.14,
            modelName: storedModel.modelName,
          });
          semanticWikiSuggestions = hits
            .map((h) => ({
              wikiPageId: Number.parseInt(h.targetKey, 10),
              similarity: h.similarity,
            }))
            .filter((s) => Number.isInteger(s.wikiPageId) && s.wikiPageId > 0);
        }
      } catch {
        // Non-fatal: fall back to deterministic plan only
      }
    }
  }

  // Anchor relative date phrases ("last 30 days") against latest journal date if in the past/future
  // or `now()` when no entries exist.
  const latestRow = db
    .prepare("SELECT MAX(entry_date) AS max_date FROM journal_entries")
    .get() as { max_date: string | null } | undefined;
  let anchorDate = now();
  if (latestRow?.max_date && /^\d{4}-\d{2}-\d{2}$/.test(latestRow.max_date)) {
    // Use `now()` normally, unless the DB's newest entry is far from wall-clock `now()` (e.g. demo or historical export)
    const maxUtc = Date.parse(`${latestRow.max_date}T00:00:00Z`);
    const nowUtc = anchorDate.getTime();
    if (Math.abs(nowUtc - maxUtc) > 45 * 86_400_000) {
      anchorDate = new Date(maxUtc);
    }
  }

  const planned = buildDeterministicRetrievalPlan(
    question,
    catalog,
    anchorDate,
    semanticWikiSuggestions,
  );

  const planningMs = Math.round((performance.now() - startMs) * 100) / 100;

  return {
    plan: planned.plan,
    resolvedEntities: planned.resolvedEntities,
    resolvedLifeEvents: planned.resolvedLifeEvents,
    resolvedWikiPages: planned.resolvedWikiPages,
    suggestedWikiPages: planned.suggestedWikiPages,
    embeddingsAvailable,
    planningMs,
    catalog: {
      entities: catalog.entities.map(({ aliases: _a, ...rest }): RagPlanEntityChip => rest),
      lifeEvents: catalog.lifeEvents.map(({ aliases: _a, ...rest }): RagPlanLifeEventChip => rest),
      wikiPages: catalog.wikiPages,
      moodNames: catalog.moodNames,
    },
  };
}

export async function generateRagPrompt(
  db: SqlDb,
  req: RagGenerateRequest,
  embeddingAdapter?: RagEmbeddingAdapter,
): Promise<RagPromptGenerateResponse> {
  const question = (req.question ?? "").trim();
  const plan = sanitizeRagPlan(req.plan);
  const includeCrossRefs = req.includeCrossRefs !== false;
  const includeStatsSnapshot = req.includeStatsSnapshot !== false;
  const wikiFirstCompression = req.wikiFirstCompression !== false;
  const moodMode: MoodMode = req.moodMode === "raw" ? "raw" : "adjusted";
  const pinnedDates = Array.isArray(req.pinnedDates)
    ? req.pinnedDates
        .filter((d): d is string => typeof d === "string")
        .map((d) => d.trim())
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    : [];
  const excludedBulletIds = Array.isArray(req.excludedBulletIds)
    ? req.excludedBulletIds
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const retrieval = await retrieveRagEvidence(db, question, plan, {
    includeCrossRefs,
    wikiFirstCompression,
    pinnedDates,
    excludedBulletIds,
    moodMode,
    embeddingAdapter,
  });

  const scopeLabel =
    plan.dateRanges.length > 0
      ? plan.dateRanges
          .map((r) => r.label || `${r.from} → ${r.to}`)
          .join(", ")
      : retrieval.scopeDates.length > 0
        ? "Matched Journal Days"
        : "All Journals";

  const statsSnapshot = includeStatsSnapshot
    ? computeRagStatsSnapshot(db, retrieval.scopeDates, moodMode, scopeLabel)
    : null;

  return buildRagPromptResponse({
    question,
    plan,
    retrieval,
    statsSnapshot,
    wikiFirstCompression,
    maxBullets: req.maxBullets,
    includeAll: req.includeAll,
    excerptMode: req.excerptMode,
    fullDayLimit: req.fullDayLimit,
    pinnedDates,
  });
}
