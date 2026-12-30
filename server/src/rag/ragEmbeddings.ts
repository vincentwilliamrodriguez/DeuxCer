import {
  RAG_DEFAULT_EMBED_DIMENSIONS,
  RAG_DEFAULT_EMBED_MODEL,
} from "../../../shared/constants.js";
import { sha256HexSync } from "../../../shared/cryptoUtils.js";
import { withTransaction, type SqlDb } from "../../../shared/sqlDb.js";
import type {
  RagEmbedEngine,
  RagEmbedScope,
} from "../../../shared/types.js";
import {
  computeReciprocalRankFusion,
  cosineSimilarity,
  createDeterministicHashEmbeddingAdapter,
  decodeFloat32Vector,
  encodeFloat32Vector,
  getRagEmbeddingsStatus,
  getStoredEmbeddingModel,
  normalizeVector,
  registerOnnxEmbeddingResolver,
  resolveEmbeddingAdapter,
  searchStoredVectors,
  type RagEmbeddingAdapter,
  type RagVectorSearchHit,
  type RrfRankEntry,
} from "./ragVectorStore.js";

export {
  computeReciprocalRankFusion,
  cosineSimilarity,
  createDeterministicHashEmbeddingAdapter,
  decodeFloat32Vector,
  encodeFloat32Vector,
  getRagEmbeddingsStatus,
  getStoredEmbeddingModel,
  normalizeVector,
  resolveEmbeddingAdapter,
  searchStoredVectors,
  type RagEmbeddingAdapter,
  type RagVectorSearchHit,
  type RrfRankEntry,
};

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

// Register server-side ONNX resolver on module load
registerOnnxEmbeddingResolver(async (options) => {
  const modelId =
    options.preferredModelName &&
    options.preferredModelName !== "local-hash-v1"
      ? options.preferredModelName
      : DEFAULT_ONNX_EMBED_MODEL;

  const onnx = createOnnxEmbeddingAdapter(modelId);
  try {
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
});

// ---------------------------------------------------------------------------
// Document Text Assembly & Incremental Indexing
// ---------------------------------------------------------------------------

interface IndexableDoc {
  targetType: "day" | "wiki_page";
  targetKey: string;
  text: string;
  contentHash: string;
}

function buildIndexableDayDocs(db: SqlDb): IndexableDoc[] {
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
      contentHash: sha256HexSync(fullText),
    });
  }

  return docs;
}

function buildIndexableWikiDocs(db: SqlDb): IndexableDoc[] {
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
      contentHash: sha256HexSync(fullText),
    });
  }

  return docs;
}

/**
 * Indexes journal days and Wiki pages into `rag_embeddings` incrementally
 * (skipping rows whose `content_hash` and `model_name` already match when `scope = 'new_only'`).
 */
export async function runRagEmbeddingIndex(
  db: SqlDb,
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
