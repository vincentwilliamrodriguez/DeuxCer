import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  BackgroundJobKind,
  BackgroundJobRecord,
  BackgroundJobStatus,
  NerJobRequest,
  RagEmbedJobRequest,
} from "../../../shared/types.js";
import { HttpDomainError, makeBadRequestError, makeNotFoundError } from "../config.js";
import {
  runNerExtraction,
  type NerModelAdapter,
} from "../entities/nerExtractor.js";
import {
  runRagEmbeddingIndex,
  type RagEmbeddingAdapter,
} from "../rag/ragEmbeddings.js";

export interface AsyncJobRunnerOptions {
  now?: () => Date;
  nerAdapter?: NerModelAdapter;
  embeddingAdapter?: RagEmbeddingAdapter;
  onJobCompleted?: (job: BackgroundJobRecord) => void;
}

export interface AsyncJobRunner {
  enqueueNer: (request?: NerJobRequest) => BackgroundJobRecord;
  enqueueRagEmbed: (request?: RagEmbedJobRequest) => BackgroundJobRecord;
  getActiveJobByKind: (kind: BackgroundJobKind) => BackgroundJobRecord | null;
  getStatus: (jobId: string) => BackgroundJobRecord | null;
  listJobs: (limit?: number) => BackgroundJobRecord[];
  cancel: (jobId: string) => BackgroundJobRecord;
  waitForIdle: () => Promise<void>;
}

interface JobRow {
  id: string;
  kind: string;
  status: string;
  progress: number;
  total_items: number;
  processed_items: number;
  message: string;
  meta_json: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  error_message: string | null;
}

function rowToJobRecord(row: JobRow): BackgroundJobRecord {
  let meta: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.meta_json);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      meta = parsed as Record<string, unknown>;
    }
  } catch {
    meta = {};
  }
  return {
    id: row.id,
    kind: row.kind as BackgroundJobKind,
    status: row.status as BackgroundJobStatus,
    progress: Number(row.progress),
    totalItems: Number(row.total_items),
    processedItems: Number(row.processed_items),
    message: row.message ?? "",
    meta,
    createdAt: row.created_at,
    startedAt: row.started_at ?? null,
    finishedAt: row.finished_at ?? null,
    errorMessage: row.error_message ?? null,
  };
}

export function createJobRunner(
  db: DatabaseSync,
  options: AsyncJobRunnerOptions = {},
): AsyncJobRunner {
  const clock = options.now ?? (() => new Date());
  const cancelledIds = new Set<string>();
  const activePromises = new Map<string, Promise<void>>();

  function getStatus(jobId: string): BackgroundJobRecord | null {
    const row = db
      .prepare(
        `SELECT id, kind, status, progress, total_items, processed_items,
                message, meta_json, created_at, started_at, finished_at, error_message
         FROM background_jobs WHERE id = ?`,
      )
      .get(jobId) as JobRow | undefined;
    return row ? rowToJobRecord(row) : null;
  }

  function listJobs(limit = 20): BackgroundJobRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = db
      .prepare(
        `SELECT id, kind, status, progress, total_items, processed_items,
                message, meta_json, created_at, started_at, finished_at, error_message
         FROM background_jobs
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .all(safeLimit) as unknown as JobRow[];
    return rows.map(rowToJobRecord);
  }

  function safeUpdateJob(
    jobId: string,
    patch: {
      status?: BackgroundJobStatus;
      progress?: number;
      totalItems?: number;
      processedItems?: number;
      message?: string;
      meta?: Record<string, unknown>;
      startedAt?: string | null;
      finishedAt?: string | null;
      errorMessage?: string | null;
    },
  ): void {
    try {
      const sets: string[] = [];
      const params: Array<string | number | null> = [];
      if (patch.status !== undefined) {
        sets.push("status = ?");
        params.push(patch.status);
      }
      if (patch.progress !== undefined) {
        sets.push("progress = ?");
        params.push(Math.max(0, Math.min(100, Math.round(patch.progress * 10) / 10)));
      }
      if (patch.totalItems !== undefined) {
        sets.push("total_items = ?");
        params.push(patch.totalItems);
      }
      if (patch.processedItems !== undefined) {
        sets.push("processed_items = ?");
        params.push(patch.processedItems);
      }
      if (patch.message !== undefined) {
        sets.push("message = ?");
        params.push(patch.message);
      }
      if (patch.meta !== undefined) {
        sets.push("meta_json = ?");
        params.push(JSON.stringify(patch.meta));
      }
      if (patch.startedAt !== undefined) {
        sets.push("started_at = ?");
        params.push(patch.startedAt);
      }
      if (patch.finishedAt !== undefined) {
        sets.push("finished_at = ?");
        params.push(patch.finishedAt);
      }
      if (patch.errorMessage !== undefined) {
        sets.push("error_message = ?");
        params.push(patch.errorMessage);
      }
      if (sets.length === 0) return;
      params.push(jobId);
      db.prepare(`UPDATE background_jobs SET ${sets.join(", ")} WHERE id = ?`).run(
        ...params,
      );
    } catch {
      // Guard against DB being closed during test teardown.
    }
  }

  function enqueueNer(request: NerJobRequest = {}): BackgroundJobRecord {
    // Reject overlapping active NER job while any prior job promise is still in flight
    // (including one winding down from cancellation, to prevent SQLite transaction collisions).
    for (const activeJobId of activePromises.keys()) {
      const existing = getStatus(activeJobId);
      const stateLabel = existing ? `${existing.status} (${existing.progress}%)` : "in progress";
      throw new HttpDomainError(
        makeBadRequestError(
          "NER extraction already running",
          `Job ${activeJobId} is currently ${stateLabel}.`,
          ["Wait for the active extraction job to finish or stop before starting another."],
        ),
      );
    }

    const jobId = crypto.randomUUID();
    const nowIso = clock().toISOString();
    const scope = request.scope === "all" ? "all" : "new_only";
    const engine = request.engine ?? "auto";

    db.prepare(
      `INSERT INTO background_jobs (
         id, kind, status, progress, total_items, processed_items,
         message, meta_json, created_at, started_at, finished_at, error_message
       ) VALUES (?, 'ner_extract', 'queued', 0, 0, 0, ?, ?, ?, NULL, NULL, NULL)`,
    ).run(
      jobId,
      "Queued entity extraction…",
      JSON.stringify({ scope, engine }),
      nowIso,
    );

    const runPromise = new Promise<void>((resolve) => {
      setImmediate(async () => {
        try {
          if (cancelledIds.has(jobId)) {
            safeUpdateJob(jobId, {
              status: "cancelled",
              finishedAt: clock().toISOString(),
              message: "Cancelled before start.",
            });
            return;
          }

          safeUpdateJob(jobId, {
            status: "running",
            startedAt: clock().toISOString(),
            message: "Starting NER & alias dictionary extraction…",
          });

          const result = await runNerExtraction(db, {
            scope,
            engine,
            adapter: options.nerAdapter,
            now: clock,
            isCancelled: () => cancelledIds.has(jobId),
            onProgress: (processed, total, message) => {
              if (cancelledIds.has(jobId)) return;
              const pct = total > 0 ? (processed / total) * 100 : 100;
              safeUpdateJob(jobId, {
                processedItems: processed,
                totalItems: total,
                progress: pct,
                message,
              });
            },
          });

          const finishedAt = clock().toISOString();
          if (result.cancelled || cancelledIds.has(jobId)) {
            safeUpdateJob(jobId, {
              status: "cancelled",
              finishedAt,
              message: `Cancelled after ${result.bulletsScanned} bullets.`,
              meta: { scope, engine, ...result, cancelled: true },
            });
          } else {
            safeUpdateJob(jobId, {
              status: "completed",
              progress: 100,
              processedItems: result.bulletsScanned,
              totalItems: result.bulletsScanned,
              finishedAt,
              message:
                result.bulletsScanned === 0
                  ? "No new bullets to scan."
                  : `Scanned ${result.bulletsScanned} bullets · ${result.entitiesCreated} new entities · ${result.mentionsInserted} mentions`,
              meta: { scope, engine, ...result },
            });
            const completed = getStatus(jobId);
            if (completed && options.onJobCompleted) {
              try {
                options.onJobCompleted(completed);
              } catch {
                // Non-fatal callback error.
              }
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          safeUpdateJob(jobId, {
            status: "failed",
            finishedAt: clock().toISOString(),
            message: "Entity extraction failed.",
            errorMessage: message,
          });
        } finally {
          cancelledIds.delete(jobId);
          activePromises.delete(jobId);
          resolve();
        }
      });
    });

    activePromises.set(jobId, runPromise);
    return getStatus(jobId)!;
  }

  function getActiveJobByKind(kind: BackgroundJobKind): BackgroundJobRecord | null {
    for (const activeJobId of activePromises.keys()) {
      const rec = getStatus(activeJobId);
      if (rec && rec.kind === kind) {
        return rec;
      }
    }
    return null;
  }

  function enqueueRagEmbed(request: RagEmbedJobRequest = {}): BackgroundJobRecord {
    for (const activeJobId of activePromises.keys()) {
      const existing = getStatus(activeJobId);
      const stateLabel = existing
        ? `${existing.kind} ${existing.status} (${existing.progress}%)`
        : "in progress";
      throw new HttpDomainError(
        makeBadRequestError(
          "Background job already running",
          `Job ${activeJobId} is currently ${stateLabel}.`,
          ["Wait for the active background job to finish or cancel it before starting embedding indexing."],
        ),
      );
    }

    const jobId = crypto.randomUUID();
    const nowIso = clock().toISOString();
    const scope = request.scope === "all" ? "all" : "new_only";
    const engine = request.engine ?? "auto";

    db.prepare(
      `INSERT INTO background_jobs (
         id, kind, status, progress, total_items, processed_items,
         message, meta_json, created_at, started_at, finished_at, error_message
       ) VALUES (?, 'rag_embed', 'queued', 0, 0, 0, ?, ?, ?, NULL, NULL, NULL)`,
    ).run(
      jobId,
      "Queued RAG embedding index…",
      JSON.stringify({ scope, engine }),
      nowIso,
    );

    const runPromise = new Promise<void>((resolve) => {
      setImmediate(async () => {
        try {
          if (cancelledIds.has(jobId)) {
            safeUpdateJob(jobId, {
              status: "cancelled",
              finishedAt: clock().toISOString(),
              message: "Cancelled before start.",
            });
            return;
          }

          safeUpdateJob(jobId, {
            status: "running",
            startedAt: clock().toISOString(),
            message: "Preparing day-level & Wiki embeddings…",
          });

          const result = await runRagEmbeddingIndex(db, {
            scope,
            engine,
            adapter: options.embeddingAdapter,
            now: clock,
            isCancelled: () => cancelledIds.has(jobId),
            onProgress: (processed, total, message) => {
              if (cancelledIds.has(jobId)) return;
              const pct = total > 0 ? (processed / total) * 100 : 100;
              safeUpdateJob(jobId, {
                processedItems: processed,
                totalItems: total,
                progress: pct,
                message,
              });
            },
          });

          const finishedAt = clock().toISOString();
          const indexedTotal = result.daysIndexed + result.wikiPagesIndexed;
          if (result.cancelled || cancelledIds.has(jobId)) {
            safeUpdateJob(jobId, {
              status: "cancelled",
              finishedAt,
              message: `Cancelled after indexing ${indexedTotal} documents.`,
              meta: { scope, engine, ...result, cancelled: true },
            });
          } else {
            safeUpdateJob(jobId, {
              status: "completed",
              progress: 100,
              processedItems: indexedTotal,
              totalItems: indexedTotal,
              finishedAt,
              message:
                indexedTotal === 0
                  ? `Embeddings up to date (${result.daysSkipped} days · ${result.wikiPagesSkipped} wiki skipped).`
                  : `Indexed ${result.daysIndexed} days · ${result.wikiPagesIndexed} wiki pages (${result.engineUsed})`,
              meta: { scope, engine, ...result },
            });
            const completed = getStatus(jobId);
            if (completed && options.onJobCompleted) {
              try {
                options.onJobCompleted(completed);
              } catch {
                // Non-fatal callback error.
              }
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          safeUpdateJob(jobId, {
            status: "failed",
            finishedAt: clock().toISOString(),
            message: "RAG embedding index failed.",
            errorMessage: message,
          });
        } finally {
          cancelledIds.delete(jobId);
          activePromises.delete(jobId);
          resolve();
        }
      });
    });

    activePromises.set(jobId, runPromise);
    return getStatus(jobId)!;
  }

  function cancel(jobId: string): BackgroundJobRecord {
    const existing = getStatus(jobId);
    if (!existing) {
      throw new HttpDomainError(
        makeNotFoundError("Job not found", `No background job found with id "${jobId}".`),
      );
    }
    if (existing.status === "queued" || existing.status === "running") {
      cancelledIds.add(jobId);
      safeUpdateJob(jobId, {
        status: "cancelled",
        finishedAt: clock().toISOString(),
        message: "Cancellation requested…",
      });
    }
    return getStatus(jobId)!;
  }

  async function waitForIdle(): Promise<void> {
    await Promise.all([...activePromises.values()]);
  }

  return {
    enqueueNer,
    enqueueRagEmbed,
    getActiveJobByKind,
    getStatus,
    listJobs,
    cancel,
    waitForIdle,
  };
}
