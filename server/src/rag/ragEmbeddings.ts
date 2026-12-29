import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  RAG_DEFAULT_EMBED_DIMENSIONS,
  RAG_DEFAULT_EMBED_MODEL,
  RAG_RRF_K,
} from "../../../shared/constants.js";
import type {
  BackgroundJobRecord,
  RagEmbedEngine,
  RagEmbedScope,
  RagEmbeddingsStatusResponse,
} from "../../../shared/types.js";
import { withTransaction } from "../db/connection.js";

export interface RagEmbeddingAdapter {
  readonly modelName: string;
  readonly dimensions: number;
  embed(text: string): Promise<Float32Array>;
  embedBatch?(texts: readonly string[]): Promise<Float32Array[]>;
}

export interface RagVectorSearchHit {
  targetKey: string;
  similarity: number;
}

export interface RagEmbeddingIndexOptions {
  scope?: RagEmbedScope;
  engine?: RagEmbedEngine;
  adapter?: RagEmbeddingAdapter;
  now?: () => Date;
  batchSize?: number;
  onProgress?: (processed: number, total: number, message: string) => void;
  isCancelled?: () => boolean;
}

export interface RagEmbeddingIndexResult {
  daysIndexed: number;
  daysSkipped: number;
  wikiPagesIndexed: number;
  wikiPagesSkipped: number;
  orphansPruned: number;
  modelName: string;
  dimensions: number;
  engineUsed: string;
  fallbackReason: string | null;
  cancelled: boolean;
}

const DEFAULT_ONNX_EMBED_MODEL =
  process.env.DEUXCER_RAG_EMBED_MODEL?.trim() || RAG_DEFAULT_EMBED_MODEL;

// ---------------------------------------------------------------------------
// Vector Encoding, Cosine Similarity & Reciprocal Rank Fusion
// ---------------------------------------------------------------------------

/**
 * L2-normalizes a vector into a fresh Float32Array.
 * Returns a zero vector unchanged if the input norm is 0.
 */
export function normalizeVector(vec: Float32Array | readonly number[]): Float32Array {
  const out = new Float32Array(vec.length);
  let sumSq = 0;
  for (let i = 0; i < vec.length; i += 1) {
    const v = Number(vec[i] ?? 0);
    const finite = Number.isFinite(v) ? v : 0;
    out[i] = finite;
    sumSq += finite * finite;
  }
  const norm = Math.sqrt(sumSq);
  if (norm > 1e-12) {
    for (let i = 0; i < out.length; i += 1) {
      out[i] = out[i]! / norm;
    }
  }
  return out;
}

/**
 * Encodes a Float32Array into a compact little-endian byte array for SQLite BLOB storage.
 */
export function encodeFloat32Vector(
  vec: Float32Array | readonly number[],
): Uint8Array {
  const buf = new ArrayBuffer(vec.length * 4);
  const view = new DataView(buf);
  for (let i = 0; i < vec.length; i += 1) {
    view.setFloat32(i * 4, Number(vec[i] ?? 0), true);
  }
  return new Uint8Array(buf);
}

/**
 * Decodes a SQLite BLOB (Uint8Array / Buffer) into a Float32Array safely
 * regardless of underlying ArrayBuffer byteOffset alignment.
 */
export function decodeFloat32Vector(blob: Uint8Array): Float32Array {
  const byteLength = blob.byteLength;
  const count = Math.floor(byteLength / 4);
  const view = new DataView(blob.buffer, blob.byteOffset, count * 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

/**
 * Computes cosine similarity in [-1, 1] between two equal-length vectors.
 */
export function cosineSimilarity(
  a: Float32Array | readonly number[],
  b: Float32Array | readonly number[],
): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i += 1) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom <= 1e-12) return 0;
  return dot / denom;
}

export interface RrfRankEntry {
  key: string;
  weight?: number;
}

/**
 * Reciprocal Rank Fusion (`k = 60` by default) across 1..N ranked candidate lists.
 * Score(doc) = sum_r (weight_r / (k + rank_r)), where rank_r is 1-indexed.
 */
export function computeReciprocalRankFusion(
  rankings: ReadonlyArray<ReadonlyArray<RrfRankEntry>>,
  k = RAG_RRF_K,
): Map<string, number> {
  const safeK = Math.max(1, k);
  const scores = new Map<string, number>();

  for (const list of rankings) {
    const seenInList = new Set<string>();
    let rank = 0;
    for (const item of list) {
      if (!item.key || seenInList.has(item.key)) continue;
      seenInList.add(item.key);
      rank += 1;
      const weight = item.weight ?? 1;
      const contribution = weight / (safeK + rank);
      scores.set(item.key, (scores.get(item.key) ?? 0) + contribution);
    }
  }

  return scores;
}

// ---------------------------------------------------------------------------
// Local Deterministic Hash Embedder (offline fallback & unit/test adapter)
// ---------------------------------------------------------------------------

function fnv1aHash(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/**
 * Fast, zero-dependency local deterministic feature-hashing embedder (token +
 * character trigram signed projection) used as a resilient offline fallback
 * when ONNX weights are unavailable or during tests.
 */
export function createDeterministicHashEmbeddingAdapter(
  dimensions = RAG_DEFAULT_EMBED_DIMENSIONS,
  modelName = "local-hash-v1",
): RagEmbeddingAdapter {
  const dims = Math.max(32, Math.floor(dimensions));

  function embedSync(text: string): Float32Array {
    const vec = new Float32Array(dims);
    const cleaned = text
      .toLowerCase()
      .replace(/[^a-z0-9\s'-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return vec;

    const tokens = cleaned.split(" ").filter((t) => t.length >= 2);
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i]!;
      // Word feature (heavier weight)
      const h1 = fnv1aHash(`w:${tok}`, 2166136261);
      const sign1 = (fnv1aHash(`s:${tok}`, 374761393) & 1) === 0 ? 1 : -1;
      vec[h1 % dims] = (vec[h1 % dims] ?? 0) + sign1 * 2.0;

      // Stem prefix for morphological overlap (e.g. "running" / "run", "burnout" / "burned")
      if (tok.length >= 5) {
        const stem = tok.slice(0, 5);
        const hs = fnv1aHash(`st:${stem}`, 2166136261);
        const signS = (fnv1aHash(`ss:${stem}`, 374761393) & 1) === 0 ? 1 : -1;
        vec[hs % dims] = (vec[hs % dims] ?? 0) + signS * 1.1;
      }

      // Character trigrams for fuzzy similarity
      if (tok.length >= 4) {
        for (let c = 0; c <= tok.length - 3; c += 1) {
          const tri = tok.slice(c, c + 3);
          const ht = fnv1aHash(`t:${tri}`, 2166136261);
          const signT = (fnv1aHash(`ts:${tri}`, 374761393) & 1) === 0 ? 1 : -1;
          vec[ht % dims] = (vec[ht % dims] ?? 0) + signT * 0.35;
        }
      }

      // Adjacent bigram
      if (i + 1 < tokens.length) {
        const bi = `${tok}_${tokens[i + 1]!}`;
        const hb = fnv1aHash(`b:${bi}`, 2166136261);
        const signB = (fnv1aHash(`bs:${bi}`, 374761393) & 1) === 0 ? 1 : -1;
        vec[hb % dims] = (vec[hb % dims] ?? 0) + signB * 0.9;
      }
    }

    return normalizeVector(vec);
  }

  return {
    modelName,
    dimensions: dims,
    async embed(text: string): Promise<Float32Array> {
      return embedSync(text);
    },
    async embedBatch(texts: readonly string[]): Promise<Float32Array[]> {
      return texts.map((t) => embedSync(t));
    },
  };
}

// ---------------------------------------------------------------------------
// Local ONNX Embedding Adapter (`@huggingface/transformers`)
// ---------------------------------------------------------------------------

type FeatureExtractorFn = (
  input: string | string[],
  options?: Record<string, unknown>,
) => Promise<{
  data: Float32Array | number[];
  dims: number[];
}>;

let cachedEmbedPipelinePromise: Promise<FeatureExtractorFn> | null = null;
let cachedEmbedModelId: string | null = null;

async function loadOnnxFeatureExtractor(
  modelId: string,
): Promise<FeatureExtractorFn> {
  if (cachedEmbedPipelinePromise && cachedEmbedModelId === modelId) {
    return cachedEmbedPipelinePromise;
  }

  cachedEmbedModelId = modelId;
  cachedEmbedPipelinePromise = (async () => {
    const transformers = await import("@huggingface/transformers");
    const pipe = await transformers.pipeline("feature-extraction", modelId, {
      dtype: "q8",
    });
    return pipe as unknown as FeatureExtractorFn;
  })();

  try {
    return await cachedEmbedPipelinePromise;
  } catch (err) {
    cachedEmbedPipelinePromise = null;
    cachedEmbedModelId = null;
    throw err;
  }
}

export function createOnnxEmbeddingAdapter(
  modelId = DEFAULT_ONNX_EMBED_MODEL,
  dimensions = RAG_DEFAULT_EMBED_DIMENSIONS,
): RagEmbeddingAdapter {
  async function embedSingle(text: string): Promise<Float32Array> {
    const extractor = await loadOnnxFeatureExtractor(modelId);
    const trimmed = text.trim().slice(0, 4000);
    if (!trimmed) return new Float32Array(dimensions);
    const output = await extractor(trimmed, {
      pooling: "mean",
      normalize: true,
    });
    const raw = output.data;
    const vec = new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      vec[i] = Number(raw[i] ?? 0);
    }
    return normalizeVector(vec);
  }

  return {
    modelName: modelId,
    dimensions,
    embed: embedSingle,
    async embedBatch(texts: readonly string[]): Promise<Float32Array[]> {
      const out: Float32Array[] = [];
      for (const t of texts) {
        out.push(await embedSingle(t));
      }
      return out;
    },
  };
}

export async function resolveEmbeddingAdapter(options: {
  engine?: RagEmbedEngine;
  adapter?: RagEmbeddingAdapter;
  preferredModelName?: string | null;
}): Promise<{
  adapter: RagEmbeddingAdapter;
  engineUsed: string;
  fallbackReason: string | null;
}> {
  if (options.adapter) {
    return {
      adapter: options.adapter,
      engineUsed: options.adapter.modelName,
      fallbackReason: null,
    };
  }

  if (
    options.engine === "deterministic" ||
    options.preferredModelName === "local-hash-v1"
  ) {
    const adapter = createDeterministicHashEmbeddingAdapter();
    return {
      adapter,
      engineUsed: "deterministic",
      fallbackReason: null,
    };
  }

  const modelId =
    options.preferredModelName &&
    options.preferredModelName !== "local-hash-v1"
      ? options.preferredModelName
      : DEFAULT_ONNX_EMBED_MODEL;

  const onnx = createOnnxEmbeddingAdapter(modelId);
  try {
    // Warm / probe the pipeline once so we can fall back cleanly if offline/uncached
    await onnx.embed("warmup");
    return {
      adapter: onnx,
      engineUsed: "onnx",
      fallbackReason: null,
    };
  } catch (err) {
    if (options.engine === "onnx") {
      throw err;
    }
    const reason = err instanceof Error ? err.message : String(err);
    const fallback = createDeterministicHashEmbeddingAdapter();
    return {
      adapter: fallback,
      engineUsed: "deterministic",
      fallbackReason: `ONNX model unavailable (${reason.slice(0, 140)}); used local hash embeddings.`,
    };
  }
}

// ---------------------------------------------------------------------------
// Document Text Assembly & Incremental Indexing
// ---------------------------------------------------------------------------

interface IndexableDoc {
  targetType: "day" | "wiki_page";
  targetKey: string;
  text: string;
  contentHash: string;
}

function sha256Hex(text: string): string {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function buildIndexableDayDocs(db: DatabaseSync): IndexableDoc[] {
  const entryRows = db
    .prepare(
      `SELECT je.id, je.entry_date, je.note_title, m.name AS mood_name,
              je.raw_activities_str
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       ORDER BY je.entry_date ASC, je.timestamp_iso ASC`,
    )
    .all() as Array<{
    id: number;
    entry_date: string;
    note_title: string;
    mood_name: string;
    raw_activities_str: string;
  }>;

  const bulletRows = db
    .prepare(
      `SELECT bp.journal_id, je.entry_date, bp.bullet_type, bp.text
       FROM bullet_points bp
       JOIN journal_entries je ON je.id = bp.journal_id
       ORDER BY je.entry_date ASC, je.timestamp_iso ASC, bp.bullet_index ASC`,
    )
    .all() as Array<{
    journal_id: number;
    entry_date: string;
    bullet_type: string;
    text: string;
  }>;

  const byDate = new Map<
    string,
    { moods: Set<string>; activities: Set<string>; lines: string[] }
  >();

  for (const row of entryRows) {
    let bucket = byDate.get(row.entry_date);
    if (!bucket) {
      bucket = { moods: new Set(), activities: new Set(), lines: [] };
      byDate.set(row.entry_date, bucket);
    }
    if (row.mood_name) bucket.moods.add(row.mood_name);
    if (row.raw_activities_str) {
      for (const act of row.raw_activities_str.split("|")) {
        const t = act.trim();
        if (t) bucket.activities.add(t);
      }
    }
  }

  for (const b of bulletRows) {
    let bucket = byDate.get(b.entry_date);
    if (!bucket) {
      bucket = { moods: new Set(), activities: new Set(), lines: [] };
      byDate.set(b.entry_date, bucket);
    }
    const clean = (b.text ?? "").trim();
    if (clean) bucket.lines.push(clean);
  }

  const docs: IndexableDoc[] = [];
  for (const [entryDate, bucket] of byDate.entries()) {
    const header = [
      `Date: ${entryDate}`,
      bucket.moods.size > 0 ? `Moods: ${[...bucket.moods].join(", ")}` : "",
      bucket.activities.size > 0
        ? `Activities: ${[...bucket.activities].join(", ")}`
        : "",
    ]
      .filter(Boolean)
      .join(" | ");
    const fullText = [header, ...bucket.lines].join("\n").trim();
    docs.push({
      targetType: "day",
      targetKey: entryDate,
      text: fullText,
      contentHash: sha256Hex(fullText),
    });
  }

  return docs;
}

function buildIndexableWikiDocs(db: DatabaseSync): IndexableDoc[] {
  const rows = db
    .prepare(
      `SELECT wp.id, wp.target_type, wp.target_id, wp.body_md, wp.custom_facts_json,
              COALESCE(e.canonical_name, le.title, '') AS title
       FROM wiki_pages wp
       LEFT JOIN entities e ON wp.target_type = 'entity' AND e.id = wp.target_id
       LEFT JOIN life_events le ON wp.target_type = 'life_event' AND le.id = wp.target_id
       ORDER BY wp.id ASC`,
    )
    .all() as Array<{
    id: number;
    target_type: string;
    target_id: number;
    body_md: string;
    custom_facts_json: string;
    title: string;
  }>;

  const docs: IndexableDoc[] = [];
  for (const r of rows) {
    let factsText = "";
    try {
      const parsed = JSON.parse(r.custom_facts_json || "[]");
      if (Array.isArray(parsed)) {
        factsText = parsed
          .map((f: { label?: string; value?: string }) =>
            f?.label && f?.value ? `${f.label}: ${f.value}` : "",
          )
          .filter(Boolean)
          .join("; ");
      }
    } catch {
      factsText = "";
    }
    const fullText = [r.title, factsText, (r.body_md ?? "").trim()]
      .filter(Boolean)
      .join("\n")
      .trim();
    if (!fullText) continue;
    docs.push({
      targetType: "wiki_page",
      targetKey: String(r.id),
      text: fullText,
      contentHash: sha256Hex(fullText),
    });
  }

  return docs;
}

/**
 * Indexes journal days and Wiki pages into `rag_embeddings` incrementally
 * (skipping rows whose `content_hash` and `model_name` already match when `scope = 'new_only'`).
 */
export async function runRagEmbeddingIndex(
  db: DatabaseSync,
  options: RagEmbeddingIndexOptions = {},
): Promise<RagEmbeddingIndexResult> {
  const scope: RagEmbedScope = options.scope === "all" ? "all" : "new_only";
  const clock = options.now ?? (() => new Date());
  const batchSize = Math.max(1, Math.min(64, options.batchSize ?? 16));

  const { adapter, engineUsed, fallbackReason } = await resolveEmbeddingAdapter(
    {
      engine: options.engine ?? "auto",
      adapter: options.adapter,
    },
  );

  const dayDocs = buildIndexableDayDocs(db);
  const wikiDocs = buildIndexableWikiDocs(db);
  const allDocs = [...dayDocs, ...wikiDocs];

  // Existing hash lookup for incremental skipping
  const existingRows = db
    .prepare(
      `SELECT target_type, target_key, content_hash, model_name
       FROM rag_embeddings`,
    )
    .all() as Array<{
    target_type: string;
    target_key: string;
    content_hash: string;
    model_name: string;
  }>;

  const existingMap = new Map<string, { hash: string; model: string }>();
  for (const row of existingRows) {
    existingMap.set(`${row.target_type}:${row.target_key}`, {
      hash: row.content_hash,
      model: row.model_name,
    });
  }

  // Prune orphaned embeddings for deleted days/wiki pages
  const liveKeys = new Set(allDocs.map((d) => `${d.targetType}:${d.targetKey}`));
  let orphansPruned = 0;
  withTransaction(db, () => {
    const delStmt = db.prepare(
      "DELETE FROM rag_embeddings WHERE target_type = ? AND target_key = ?",
    );
    for (const row of existingRows) {
      const composite = `${row.target_type}:${row.target_key}`;
      if (!liveKeys.has(composite)) {
        delStmt.run(row.target_type, row.target_key);
        orphansPruned += 1;
      }
    }
  });

  const toIndex: IndexableDoc[] = [];
  let daysSkipped = 0;
  let wikiPagesSkipped = 0;

  for (const doc of allDocs) {
    const existing = existingMap.get(`${doc.targetType}:${doc.targetKey}`);
    if (
      scope === "new_only" &&
      existing &&
      existing.hash === doc.contentHash &&
      existing.model === adapter.modelName
    ) {
      if (doc.targetType === "day") daysSkipped += 1;
      else wikiPagesSkipped += 1;
      continue;
    }
    toIndex.push(doc);
  }

  const total = toIndex.length;
  let processed = 0;
  let daysIndexed = 0;
  let wikiPagesIndexed = 0;
  let actualDimensions = adapter.dimensions;
  let cancelled = false;

  options.onProgress?.(
    0,
    total,
    total === 0
      ? "All journal days and Wiki pages are already up to date."
      : `Indexing ${total} documents (${engineUsed})…`,
  );

  const upsertStmt = db.prepare(`
    INSERT INTO rag_embeddings (
      target_type, target_key, content_hash, model_name, dimensions, vector_blob, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(target_type, target_key) DO UPDATE SET
      content_hash = excluded.content_hash,
      model_name = excluded.model_name,
      dimensions = excluded.dimensions,
      vector_blob = excluded.vector_blob,
      updated_at = excluded.updated_at
  `);

  for (let i = 0; i < toIndex.length; i += batchSize) {
    if (options.isCancelled?.()) {
      cancelled = true;
      break;
    }

    const slice = toIndex.slice(i, i + batchSize);
    const vectors = adapter.embedBatch
      ? await adapter.embedBatch(slice.map((d) => d.text))
      : await Promise.all(slice.map((d) => adapter.embed(d.text)));

    if (options.isCancelled?.()) {
      cancelled = true;
      break;
    }

    const nowIso = clock().toISOString();
    withTransaction(db, () => {
      for (let j = 0; j < slice.length; j += 1) {
        const doc = slice[j]!;
        const vec = normalizeVector(vectors[j]!);
        actualDimensions = vec.length;
        const blob = encodeFloat32Vector(vec);
        upsertStmt.run(
          doc.targetType,
          doc.targetKey,
          doc.contentHash,
          adapter.modelName,
          vec.length,
          blob,
          nowIso,
        );
        if (doc.targetType === "day") daysIndexed += 1;
        else wikiPagesIndexed += 1;
      }
    });

    processed += slice.length;
    options.onProgress?.(
      processed,
      total,
      `Indexed ${processed} of ${total} documents (${engineUsed})…`,
    );

    // Yield between batches so dashboard/API requests stay responsive
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  return {
    daysIndexed,
    daysSkipped,
    wikiPagesIndexed,
    wikiPagesSkipped,
    orphansPruned,
    modelName: adapter.modelName,
    dimensions: actualDimensions,
    engineUsed,
    fallbackReason,
    cancelled,
  };
}

// ---------------------------------------------------------------------------
// Vector Querying & Status Reporting
// ---------------------------------------------------------------------------

export function getStoredEmbeddingModel(db: DatabaseSync): {
  modelName: string;
  dimensions: number;
} | null {
  const row = db
    .prepare(
      `SELECT model_name, dimensions
       FROM rag_embeddings
       ORDER BY updated_at DESC
       LIMIT 1`,
    )
    .get() as { model_name: string; dimensions: number } | undefined;
  if (!row) return null;
  return {
    modelName: row.model_name,
    dimensions: Number(row.dimensions),
  };
}

export function searchStoredVectors(
  db: DatabaseSync,
  queryVector: Float32Array,
  targetType: "day" | "wiki_page",
  options: {
    topK?: number;
    minSimilarity?: number;
    modelName?: string;
    allowedKeys?: ReadonlySet<string> | null;
  } = {},
): RagVectorSearchHit[] {
  const topK = Math.max(1, options.topK ?? 25);
  const minSim = options.minSimilarity ?? 0.05;

  const rows = options.modelName
    ? (db
        .prepare(
          `SELECT target_key, vector_blob
           FROM rag_embeddings
           WHERE target_type = ? AND model_name = ?`,
        )
        .all(targetType, options.modelName) as Array<{
        target_key: string;
        vector_blob: Uint8Array;
      }>)
    : (db
        .prepare(
          `SELECT target_key, vector_blob
           FROM rag_embeddings
           WHERE target_type = ?`,
        )
        .all(targetType) as Array<{
        target_key: string;
        vector_blob: Uint8Array;
      }>);

  if (rows.length === 0) return [];

  const normQ = normalizeVector(queryVector);
  const hits: RagVectorSearchHit[] = [];

  for (const row of rows) {
    if (options.allowedKeys && !options.allowedKeys.has(row.target_key)) {
      continue;
    }
    const vec = decodeFloat32Vector(row.vector_blob);
    if (vec.length !== normQ.length) continue;
    const sim = cosineSimilarity(normQ, vec);
    if (sim >= minSim) {
      hits.push({ targetKey: row.target_key, similarity: sim });
    }
  }

  hits.sort((a, b) => {
    if (Math.abs(b.similarity - a.similarity) > 1e-6) {
      return b.similarity - a.similarity;
    }
    return b.targetKey.localeCompare(a.targetKey);
  });

  return hits.slice(0, topK);
}

export function getRagEmbeddingsStatus(
  db: DatabaseSync,
  activeJob: BackgroundJobRecord | null = null,
): RagEmbeddingsStatusResponse {
  const modelInfo = getStoredEmbeddingModel(db);
  const statsRows = modelInfo
    ? (db
        .prepare(
          `SELECT target_type, COUNT(*) AS cnt, MAX(updated_at) AS last_updated
           FROM rag_embeddings
           WHERE model_name = ?
           GROUP BY target_type`,
        )
        .all(modelInfo.modelName) as Array<{
        target_type: string;
        cnt: number;
        last_updated: string | null;
      }>)
    : [];

  let dayVectorsCount = 0;
  let wikiVectorsCount = 0;
  let lastIndexedAt: string | null = null;

  for (const row of statsRows) {
    if (row.target_type === "day") dayVectorsCount = Number(row.cnt);
    else if (row.target_type === "wiki_page") wikiVectorsCount = Number(row.cnt);
    if (
      row.last_updated &&
      (!lastIndexedAt || row.last_updated > lastIndexedAt)
    ) {
      lastIndexedAt = row.last_updated;
    }
  }

  const totalDaysRow = db
    .prepare("SELECT COUNT(DISTINCT entry_date) AS cnt FROM journal_entries")
    .get() as { cnt: number } | undefined;
  const totalWikiRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM wiki_pages")
    .get() as { cnt: number } | undefined;

  return {
    modelName: modelInfo?.modelName ?? DEFAULT_ONNX_EMBED_MODEL,
    dimensions: modelInfo?.dimensions ?? RAG_DEFAULT_EMBED_DIMENSIONS,
    dayVectorsCount,
    wikiVectorsCount,
    totalDays: Number(totalDaysRow?.cnt ?? 0),
    totalWikiPages: Number(totalWikiRow?.cnt ?? 0),
    lastIndexedAt,
    activeJob,
  };
}
