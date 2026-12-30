/**
 * Pure, browser-safe RAG vector storage, cosine similarity, Reciprocal Rank
 * Fusion (RRF), and deterministic local hash embedder. Runs identically on
 * Node `DatabaseSync` and browser SQLite-WASM (`opfs-sahpool`) with zero
 * Node-only or ONNX dependencies.
 */

import {
  RAG_DEFAULT_EMBED_DIMENSIONS,
  RAG_DEFAULT_EMBED_MODEL,
  RAG_RRF_K,
} from "../../../shared/constants.js";
import type { SqlDb } from "../../../shared/sqlDb.js";
import type {
  BackgroundJobRecord,
  RagEmbedEngine,
  RagEmbeddingsStatusResponse,
} from "../../../shared/types.js";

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

export interface RrfRankEntry {
  key: string;
  weight?: number;
}

export type OnnxEmbeddingResolverFn = (options: {
  engine?: RagEmbedEngine;
  preferredModelName?: string | null;
}) => Promise<{
  adapter: RagEmbeddingAdapter;
  engineUsed: string;
  fallbackReason: string | null;
}>;

let registeredOnnxResolver: OnnxEmbeddingResolverFn | null = null;

/**
 * Registers the Node-side ONNX embedding resolver when running on the server.
 * In browser/offline Web Workers, this remains null so no ONNX weights are
 * imported or fetched.
 */
export function registerOnnxEmbeddingResolver(
  resolver: OnnxEmbeddingResolverFn,
): void {
  registeredOnnxResolver = resolver;
}

// ---------------------------------------------------------------------------
// Vector Encoding, Cosine Similarity & Reciprocal Rank Fusion
// ---------------------------------------------------------------------------

export function normalizeVector(
  vec: Float32Array | readonly number[],
): Float32Array {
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
// Local Deterministic Hash Embedder (offline fallback & browser/test adapter)
// ---------------------------------------------------------------------------

function fnv1aHash(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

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
      const h1 = fnv1aHash(`w:${tok}`, 2166136261);
      const sign1 = (fnv1aHash(`s:${tok}`, 374761393) & 1) === 0 ? 1 : -1;
      vec[h1 % dims] = (vec[h1 % dims] ?? 0) + sign1 * 2.0;

      if (tok.length >= 5) {
        const stem = tok.slice(0, 5);
        const hs = fnv1aHash(`st:${stem}`, 2166136261);
        const signS = (fnv1aHash(`ss:${stem}`, 374761393) & 1) === 0 ? 1 : -1;
        vec[hs % dims] = (vec[hs % dims] ?? 0) + signS * 1.1;
      }

      if (tok.length >= 4) {
        for (let c = 0; c <= tok.length - 3; c += 1) {
          const tri = tok.slice(c, c + 3);
          const ht = fnv1aHash(`t:${tri}`, 2166136261);
          const signT = (fnv1aHash(`ts:${tri}`, 374761393) & 1) === 0 ? 1 : -1;
          vec[ht % dims] = (vec[ht % dims] ?? 0) + signT * 0.35;
        }
      }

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

export async function resolveEmbeddingAdapter(options: {
  engine?: RagEmbedEngine;
  adapter?: RagEmbeddingAdapter;
  preferredModelName?: string | null;
  preferredDimensions?: number;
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
    options.preferredModelName === "local-hash-v1" ||
    (options.preferredModelName && options.preferredModelName.includes("hash"))
  ) {
    const adapter = createDeterministicHashEmbeddingAdapter(
      options.preferredDimensions ?? RAG_DEFAULT_EMBED_DIMENSIONS,
      options.preferredModelName || "local-hash-v1",
    );
    return {
      adapter,
      engineUsed: "deterministic",
      fallbackReason: null,
    };
  }

  if (registeredOnnxResolver) {
    return registeredOnnxResolver({
      engine: options.engine,
      preferredModelName: options.preferredModelName,
    });
  }

  const fallback = createDeterministicHashEmbeddingAdapter(
    options.preferredDimensions ?? RAG_DEFAULT_EMBED_DIMENSIONS,
  );
  return {
    adapter: fallback,
    engineUsed: "deterministic",
    fallbackReason:
      "ONNX runtime is only available online on the server; used local deterministic embeddings.",
  };
}

// ---------------------------------------------------------------------------
// Vector Querying & Status Reporting
// ---------------------------------------------------------------------------

export function getStoredEmbeddingModel(db: SqlDb): {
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
  db: SqlDb,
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
  db: SqlDb,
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
    modelName: modelInfo?.modelName ?? RAG_DEFAULT_EMBED_MODEL,
    dimensions: modelInfo?.dimensions ?? RAG_DEFAULT_EMBED_DIMENSIONS,
    dayVectorsCount,
    wikiVectorsCount,
    totalDays: Number(totalDaysRow?.cnt ?? 0),
    totalWikiPages: Number(totalWikiRow?.cnt ?? 0),
    lastIndexedAt,
    activeJob,
  };
}
