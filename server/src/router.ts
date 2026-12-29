import type { DatabaseSync } from "node:sqlite";
import express, {
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from "express";
import {
  BULLET_TYPES,
  CLEANUP_PRIORITY_TIERS,
  CLEANUP_PRIVACY_MODES,
  DATE_RANGE_PRESETS,
  DEFAULT_IMPORT_HISTORY_LIMIT,
  DEFAULT_MIN_SAMPLE,
  DEFAULT_PAGE_SIZE,
  ENTITY_REVIEW_STATUSES,
  ENTITY_TYPES,
  LIFE_EVENT_CATEGORIES,
  MAX_UPLOAD_BYTES,
  MOOD_MODES,
  SYNC_SOURCES,
  TREND_GRANULARITIES,
  WIKI_TARGET_TYPES,
} from "../../shared/constants.js";
import type {
  ActivitiesUpdateRequest,
  ApiResult,
  BlocklistAddRequest,
  BulkDeleteEntitiesRequest,
  BulletEntityAttachRequest,
  BulletType,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupRelayApplyRequest,
  ConfigSourcesUpdateRequest,
  ConfigSourceTestRequest,
  CreateEntityRequest,
  CreateLifeEventRequest,
  CreateRagPresetRequest,
  CreateWikiPageRequest,
  DashboardQuery,
  DataMode,
  DateRangePreset,
  EntityReviewStatus,
  EntityType,
  ExplorerQuery,
  LifeEventCategory,
  MergeEntitiesRequest,
  MoodMode,
  MoodScore,
  MoodsUpdateRequest,
  NerJobRequest,
  ParsingRulesUpdateRequest,
  RagEmbedJobRequest,
  RagGenerateRequest,
  RagOllamaConfig,
  RagOllamaExpandRequest,
  RagOllamaTestRequest,
  ScaleFilterClause,
  SyncImportRequest,
  SyncSource,
  TrendGranularity,
  UpdateEntityRequest,
  UpdateLifeEventRequest,
  UpdateRagPresetRequest,
  UpdateWikiPageRequest,
  UploadImportRequest,
  WikiPromptRelayGenerateRequest,
  WikiSettingsUpdateRequest,
  WikiTargetType,
} from "../../shared/types.js";
import { buildDashboardResponse } from "./analytics/aggregator.js";
import {
  getEffectiveConfig,
  getPublicConfigState,
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
  saveLocalConfig,
  toActionableError,
} from "./config.js";
import { createDemoDatabase } from "./db/sampleData.js";
import { fetchGdriveLatestCsv, testGdriveFolder } from "./ingestion/gdriveFetcher.js";
import { ingestCsvText, reparseAllEntries } from "./ingestion/ingestService.js";
import {
  scanLocalFolderLatestCsv,
  testLocalFolder,
} from "./ingestion/localFolder.js";
import {
  getDayDetail,
  queryExplorer,
} from "./repositories/entriesRepository.js";
import {
  addBlocklistEntry,
  addEntityAlias,
  attachEntityToBullet,
  bulkDeleteLowMentionEntities,
  createEntity,
  deleteEntity,
  detachEntityFromBullet,
  getEntityDetail,
  listBlocklist,
  listEntities,
  mergeEntities,
  removeBlocklistEntry,
  removeEntityAlias,
  scanEntityMentions,
  updateEntity,
} from "./repositories/entitiesRepository.js";
import {
  addLifeEventAlias,
  createLifeEvent,
  deleteLifeEvent,
  deleteLifeEventAlias,
  getLifeEventDetail,
  linkBulletToLifeEvent,
  linkEntityToLifeEvent,
  listDailyEventBullets,
  listLifeEvents,
  unlinkBulletFromLifeEvent,
  unlinkEntityFromLifeEvent,
  updateLifeEvent,
} from "./repositories/eventsRepository.js";
import {
  createOrGetWikiPage,
  deleteWikiPage,
  generateWikiPromptRelay,
  getWikiCustomInstructions,
  getWikiPageByTarget,
  getWikiPageDetail,
  getWikiTypographySettings,
  listWikiLinkSuggestions,
  listWikiPages,
  listWikiRevisions,
  previewWikiPromptRelay,
  restoreWikiRevision,
  setWikiCustomInstructions,
  setWikiTypographySettings,
  updateWikiPage,
} from "./repositories/wikiRepository.js";
import {
  applyCleanupPlan,
  buildCleanupBatch,
  listCleanupBatches,
  previewCleanupPlan,
  undoCleanupBatch,
} from "./entities/cleanupRelay.js";
import type { NerModelAdapter } from "./entities/nerExtractor.js";
import type { RagEmbeddingAdapter } from "./rag/ragEmbeddings.js";
import {
  getRagEmbeddingsStatus,
  getStoredEmbeddingModel,
} from "./rag/ragEmbeddings.js";
import {
  expandPlanWithOllama,
  testOllamaConnection,
} from "./rag/queryPlanner.js";
import {
  createRagPreset,
  deleteRagPreset,
  generateRagPrompt,
  getRagOllamaConfig,
  listRagPresets,
  loadPlannerCatalog,
  planRagQuery,
  sanitizeRagPlan,
  setRagOllamaConfig,
  updateRagPreset,
} from "./repositories/ragRepository.js";
import { createJobRunner, type AsyncJobRunner } from "./jobs/index.js";
import { listImportRuns } from "./repositories/importsRepository.js";
import {
  countConfigStats,
  listActivitiesWithStats,
  listHeaderRules,
  listMetricRules,
  listMoods,
  resetAllActivityOffsets,
  saveParsingRules,
  updateActivityOffsets,
  upsertMoods,
} from "./repositories/settingsRepository.js";

export interface DeuxCerRouterOptions {
  db: DatabaseSync;
  demoDbFactory?: () => DatabaseSync;
  configPath?: string;
  now?: () => Date;
  nerAdapter?: NerModelAdapter;
  embeddingAdapter?: RagEmbeddingAdapter;
  ollamaFetch?: typeof fetch;
  jobRunner?: AsyncJobRunner;
}

function sendOk<T>(res: Response, data: T, status = 200): void {
  res.status(status).json({ ok: true, data } satisfies ApiResult<T>);
}

function firstQueryString(val: unknown): string | undefined {
  if (typeof val === "string") return val;
  if (Array.isArray(val) && typeof val[0] === "string") return val[0];
  return undefined;
}

function parseCsvStrings(val: unknown): string[] | undefined {
  if (typeof val === "string") {
    const items = val
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return items.length > 0 ? items : undefined;
  }
  if (Array.isArray(val)) {
    const items = val
      .flatMap((v) => (typeof v === "string" ? v.split(",") : []))
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

function parseIntList(val: unknown): number[] | undefined {
  const parts = parseCsvStrings(val);
  if (!parts) return undefined;
  const nums = parts
    .map((p) => Number.parseInt(p, 10))
    .filter((n) => Number.isInteger(n) && n > 0);
  return nums.length > 0 ? nums : undefined;
}

function parseMoodScoreParam(val: unknown): MoodScore | undefined {
  const raw = firstQueryString(val)?.trim();
  if (!raw) return undefined;
  const num = Number.parseInt(raw, 10);
  if (num >= 1 && num <= 5 && String(num) === raw) {
    return num as MoodScore;
  }
  return undefined;
}

function parseOptionalNumber(val: unknown): number | undefined {
  const raw = firstQueryString(val)?.trim();
  if (!raw) return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function parseIsoDateParam(val: unknown): string | undefined {
  const raw = firstQueryString(val)?.trim();
  if (!raw) return undefined;
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
}

function parseScaleFiltersParam(val: unknown): ScaleFilterClause[] | undefined {
  const raw = firstQueryString(val)?.trim();
  if (!raw) return undefined;

  // Accept JSON array or compact syntax "Productivity:4-7,Energy:3-"
  if (raw.startsWith("[")) {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return undefined;
      const out: ScaleFilterClause[] = [];
      for (const item of parsed) {
        if (
          item &&
          typeof item === "object" &&
          typeof (item as ScaleFilterClause).scaleName === "string" &&
          (item as ScaleFilterClause).scaleName.trim().length > 0
        ) {
          const min =
            typeof (item as ScaleFilterClause).min === "number" &&
            Number.isFinite((item as ScaleFilterClause).min)
              ? (item as ScaleFilterClause).min
              : undefined;
          const max =
            typeof (item as ScaleFilterClause).max === "number" &&
            Number.isFinite((item as ScaleFilterClause).max)
              ? (item as ScaleFilterClause).max
              : undefined;
          out.push({
            scaleName: (item as ScaleFilterClause).scaleName.trim(),
            min,
            max,
          });
        }
      }
      return out.length > 0 ? out : undefined;
    } catch {
      return undefined;
    }
  }

  const out: ScaleFilterClause[] = [];
  for (const seg of raw.split(",")) {
    const idx = seg.indexOf(":");
    if (idx <= 0) continue;
    const scaleName = seg.slice(0, idx).trim();
    const rangeStr = seg.slice(idx + 1).trim();
    if (!scaleName || !rangeStr) continue;
    const [minStr, maxStr] = rangeStr.split("-");
    const min = minStr ? Number(minStr) : undefined;
    const max = maxStr ? Number(maxStr) : undefined;
    out.push({
      scaleName,
      min: min !== undefined && Number.isFinite(min) ? min : undefined,
      max: max !== undefined && Number.isFinite(max) ? max : undefined,
    });
  }
  return out.length > 0 ? out : undefined;
}

function getDataMode(req: Request): DataMode {
  return firstQueryString(req.query.mode)?.trim().toLowerCase() === "demo"
    ? "demo"
    : "live";
}

function assertNotDemoMutation(req: Request): void {
  if (getDataMode(req) === "demo") {
    throw new HttpDomainError(
      makeBadRequestError(
        "Demo mode is read-only",
        "Mutations and imports are disabled while viewing the isolated demo dataset.",
        ["Switch to Live mode to import CSV files or modify settings."],
      ),
    );
  }
}

function parseDashboardQuery(reqQuery: Request["query"]): DashboardQuery {
  const rawRange = firstQueryString(reqQuery.range)?.trim().toLowerCase();
  const range: DateRangePreset =
    rawRange && (DATE_RANGE_PRESETS as readonly string[]).includes(rawRange)
      ? (rawRange as DateRangePreset)
      : "all";

  const rawGran = firstQueryString(reqQuery.granularity)?.trim().toLowerCase();
  const granularity: TrendGranularity =
    rawGran && (TREND_GRANULARITIES as readonly string[]).includes(rawGran)
      ? (rawGran as TrendGranularity)
      : "day";

  const rawMoodMode = firstQueryString(reqQuery.moodMode)?.trim().toLowerCase();
  const moodMode: MoodMode =
    rawMoodMode && (MOOD_MODES as readonly string[]).includes(rawMoodMode)
      ? (rawMoodMode as MoodMode)
      : "adjusted";

  const minSampleRaw = parseOptionalNumber(reqQuery.minSample);
  const minSample =
    minSampleRaw !== undefined ? Math.max(1, Math.floor(minSampleRaw)) : DEFAULT_MIN_SAMPLE;

  const tzRaw = parseOptionalNumber(reqQuery.tzOffsetMinutes);

  const rawBulletTypes = parseCsvStrings(reqQuery.bulletTypes);
  const bulletTypes = rawBulletTypes?.filter((t): t is BulletType =>
    (BULLET_TYPES as readonly string[]).includes(t),
  );

  return {
    range,
    dateFrom: parseIsoDateParam(reqQuery.dateFrom),
    dateTo: parseIsoDateParam(reqQuery.dateTo),
    granularity,
    moodMode,
    moodScore: parseMoodScoreParam(reqQuery.moodScore),
    moodName: firstQueryString(reqQuery.moodName)?.trim() || undefined,
    activityIds: parseIntList(reqQuery.activityIds),
    scaleFilters: parseScaleFiltersParam(reqQuery.scaleFilters),
    q: firstQueryString(reqQuery.q)?.trim() || undefined,
    bulletTypes: bulletTypes && bulletTypes.length > 0 ? bulletTypes : undefined,
    scaleName: firstQueryString(reqQuery.scaleName)?.trim() || undefined,
    scaleMin: parseOptionalNumber(reqQuery.scaleMin),
    scaleMax: parseOptionalNumber(reqQuery.scaleMax),
    singleDate: parseIsoDateParam(reqQuery.singleDate),
    minSample,
    mode:
      firstQueryString(reqQuery.mode)?.trim().toLowerCase() === "demo"
        ? "demo"
        : "live",
    tzOffsetMinutes: tzRaw,
  };
}

function parseExplorerQuery(reqQuery: Request["query"]): ExplorerQuery {
  const rawBulletTypes = parseCsvStrings(reqQuery.bulletTypes);
  const bulletTypes = rawBulletTypes?.filter((t): t is BulletType =>
    (BULLET_TYPES as readonly string[]).includes(t),
  );

  const rawMoodMode = firstQueryString(reqQuery.moodMode)?.trim().toLowerCase();
  const moodMode: MoodMode =
    rawMoodMode && (MOOD_MODES as readonly string[]).includes(rawMoodMode)
      ? (rawMoodMode as MoodMode)
      : "adjusted";

  const pageRaw = parseOptionalNumber(reqQuery.page);
  const pageSizeRaw = parseOptionalNumber(reqQuery.pageSize);

  return {
    q: firstQueryString(reqQuery.q) ?? "",
    bulletTypes: bulletTypes && bulletTypes.length > 0 ? bulletTypes : undefined,
    dateFrom: parseIsoDateParam(reqQuery.dateFrom),
    dateTo: parseIsoDateParam(reqQuery.dateTo),
    singleDate: parseIsoDateParam(reqQuery.singleDate),
    moodScore: parseMoodScoreParam(reqQuery.moodScore),
    moodName: firstQueryString(reqQuery.moodName)?.trim() || undefined,
    activityIds: parseIntList(reqQuery.activityIds),
    scaleName: firstQueryString(reqQuery.scaleName)?.trim() || undefined,
    scaleMin: parseOptionalNumber(reqQuery.scaleMin),
    scaleMax: parseOptionalNumber(reqQuery.scaleMax),
    moodMode,
    mode:
      firstQueryString(reqQuery.mode)?.trim().toLowerCase() === "demo"
        ? "demo"
        : "live",
    page: pageRaw !== undefined ? Math.max(1, Math.floor(pageRaw)) : 1,
    pageSize:
      pageSizeRaw !== undefined
        ? Math.max(1, Math.floor(pageSizeRaw))
        : DEFAULT_PAGE_SIZE,
  };
}

// ---------------------------------------------------------------------------
// Minimal Pure-Node Multipart CSV Reader (up to MAX_UPLOAD_BYTES)
// ---------------------------------------------------------------------------

function readRawRequestBody(req: Request, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;

    req.on("data", (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.destroy();
        reject(
          new HttpDomainError(
            makeBadRequestError(
              "Upload too large",
              `Uploaded file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
              ["Export a smaller CSV range or remove unnecessary attachments."],
            ),
          ),
        );
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      resolve(Buffer.concat(chunks));
    });

    req.on("error", (err) => {
      reject(err);
    });
  });
}

function extractMultipartFile(
  rawBody: Buffer,
  contentType: string,
): { filename: string; csvText: string } {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid multipart upload",
        "Missing multipart boundary in Content-Type header.",
      ),
    );
  }

  const boundaryMarker = Buffer.from(`--${boundary}`);
  let pos = rawBody.indexOf(boundaryMarker);

  let fallbackPart: { filename: string; csvText: string } | null = null;

  while (pos !== -1) {
    const partStart = pos + boundaryMarker.length;
    if (
      rawBody[partStart] === 0x2d &&
      rawBody[partStart + 1] === 0x2d
    ) {
      break; // Closing boundary `--boundary--`
    }

    const headerStart =
      rawBody[partStart] === 0x0d && rawBody[partStart + 1] === 0x0a
        ? partStart + 2
        : rawBody[partStart] === 0x0a
          ? partStart + 1
          : partStart;

    const nextBoundary = rawBody.indexOf(boundaryMarker, headerStart);
    if (nextBoundary === -1) break;

    let partEnd = nextBoundary;
    if (
      rawBody[partEnd - 2] === 0x0d &&
      rawBody[partEnd - 1] === 0x0a
    ) {
      partEnd -= 2;
    } else if (rawBody[partEnd - 1] === 0x0a) {
      partEnd -= 1;
    }

    const headerSepCrlf = rawBody.indexOf(
      Buffer.from("\r\n\r\n"),
      headerStart,
    );
    const headerSepLf = rawBody.indexOf(Buffer.from("\n\n"), headerStart);

    let sepIdx = -1;
    let sepLen = 0;
    if (
      headerSepCrlf !== -1 &&
      headerSepCrlf < partEnd &&
      (headerSepLf === -1 || headerSepCrlf <= headerSepLf)
    ) {
      sepIdx = headerSepCrlf;
      sepLen = 4;
    } else if (headerSepLf !== -1 && headerSepLf < partEnd) {
      sepIdx = headerSepLf;
      sepLen = 2;
    }

    if (sepIdx !== -1) {
      const headersText = rawBody.subarray(headerStart, sepIdx).toString("utf8");
      const filenameMatch = /filename="([^"]*)"/i.exec(headersText);
      const nameMatch = /\bname="([^"]*)"/i.exec(headersText);
      const bodyBuf = rawBody.subarray(sepIdx + sepLen, partEnd);

      if (filenameMatch) {
        const parsed = {
          filename: filenameMatch[1] || "upload.csv",
          csvText: bodyBuf.toString("utf8"),
        };
        if (nameMatch?.[1] === "file") {
          return parsed;
        }
        if (!fallbackPart) {
          fallbackPart = parsed;
        }
      }
    }

    pos = nextBoundary;
  }

  if (fallbackPart) {
    return fallbackPart;
  }

  throw new HttpDomainError(
    makeBadRequestError(
      "No CSV file found",
      "The multipart upload did not contain a file part.",
      ["Select a valid Daylio .csv export file and try again."],
    ),
  );
}

// ---------------------------------------------------------------------------
// Router Factory (Super-App Mount Point)
// ---------------------------------------------------------------------------

function parsePositiveIntParam(raw: unknown, label: string): number {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!/^\d+$/.test(s)) {
    throw new HttpDomainError(
      makeBadRequestError(
        `Invalid ${label}`,
        `Expected a positive integer for ${label}, received "${s}".`,
      ),
    );
  }
  const n = Number.parseInt(s, 10);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        `Invalid ${label}`,
        `Expected a positive integer for ${label}, received "${s}".`,
      ),
    );
  }
  return n;
}

export function createDeuxCerRouter(options: DeuxCerRouterOptions): Router {
  const router = express.Router();
  const { db, configPath } = options;
  const nowFn = options.now ?? (() => new Date());
  const demoFactory = options.demoDbFactory ?? (() => createDemoDatabase(nowFn()));
  const jobRunner =
    options.jobRunner ??
    createJobRunner(db, {
      now: nowFn,
      nerAdapter: options.nerAdapter,
      embeddingAdapter: options.embeddingAdapter,
    });

  let cachedDemoDb: DatabaseSync | null = null;
  function getDemoDb(): DatabaseSync {
    if (!cachedDemoDb) {
      cachedDemoDb = demoFactory();
    }
    return cachedDemoDb;
  }

  function resolveDb(req: Request): DatabaseSync {
    return getDataMode(req) === "demo" ? getDemoDb() : db;
  }

  /**
   * FR-RAG-03: If the user has already opted into local embeddings, automatically
   * enqueue an incremental `rag_embed` job after Daylio syncs/uploads/reparses
   * that add or update journal rows (never triggering ONNX downloads when 0 vectors exist).
   */
  function maybeEnqueueIncrementalRagEmbed(changedRows: number): void {
    if (changedRows <= 0) return;
    const storedModel = getStoredEmbeddingModel(db);
    if (!storedModel) return;
    try {
      jobRunner.enqueueRagEmbed({
        scope: "new_only",
        engine:
          storedModel.modelName === "local-hash-v1" ? "deterministic" : "auto",
      });
    } catch {
      // Non-fatal if another background job is already running
    }
  }

  // -------------------------------------------------------------------------
  // Analytics & Explorer
  // -------------------------------------------------------------------------

  router.get("/dashboard", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      const query = parseDashboardQuery(req.query);
      const data = buildDashboardResponse(targetDb, query, nowFn());
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/explorer", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      const query = parseExplorerQuery(req.query);
      const data = queryExplorer(targetDb, query);
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  router.get("/days/:date", (req: Request, res: Response, next: NextFunction) => {
    try {
      const date = String(req.params.date ?? "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid date format",
            `Expected YYYY-MM-DD date path parameter, received "${date}".`,
          ),
        );
      }
      const targetDb = resolveDb(req);
      const data = getDayDetail(targetDb, date);
      sendOk(res, data);
    } catch (err) {
      next(err);
    }
  });

  // -------------------------------------------------------------------------
  // Imports & Sync
  // -------------------------------------------------------------------------

  router.post(
    "/imports/upload",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();

        let filename = "upload.csv";
        let csvText = "";

        if (contentType.startsWith("multipart/form-data")) {
          const rawBuf = await readRawRequestBody(req, MAX_UPLOAD_BYTES);
          const extracted = extractMultipartFile(
            rawBuf,
            String(req.headers["content-type"] ?? ""),
          );
          filename = extracted.filename;
          csvText = extracted.csvText;
        } else if (
          contentType.startsWith("text/csv") ||
          contentType.startsWith("text/plain")
        ) {
          csvText = typeof req.body === "string" ? req.body : "";
          filename = firstQueryString(req.query.filename)?.trim() || "upload.csv";
        } else {
          const body = (req.body ?? {}) as Partial<UploadImportRequest>;
          filename =
            typeof body.filename === "string" && body.filename.trim().length > 0
              ? body.filename.trim()
              : "upload.csv";
          csvText = typeof body.csvText === "string" ? body.csvText : "";
        }

        if (!csvText.trim()) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Empty CSV upload",
              "No CSV content was provided in the upload request.",
              ["Choose a non-empty Daylio export CSV file and upload again."],
            ),
          );
        }

        const run = ingestCsvText(db, {
          csvText,
          sourceType: "upload",
          sourceLabel: filename,
          now: nowFn,
        });
        maybeEnqueueIncrementalRagEmbed(run.rowsAdded + run.rowsUpdated);
        sendOk(res, run, 200);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/imports/sync",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as Partial<SyncImportRequest>;
        const eff = getEffectiveConfig(configPath);

        const requestedSource: SyncSource =
          body.source && (SYNC_SOURCES as readonly string[]).includes(body.source)
            ? body.source
            : eff.defaultSyncSource;

        let resolvedSource: "local_folder" | "gdrive";
        if (requestedSource === "auto") {
          if (eff.localFolderPath) {
            resolvedSource = "local_folder";
          } else if (eff.gdriveFolderUrl) {
            resolvedSource = "gdrive";
          } else {
            throw new HttpDomainError(
              makeBadRequestError(
                "No sync source configured",
                "Neither a local folder path nor a Google Drive folder URL is configured yet.",
                [
                  "Open Settings -> Sync & Import to configure a local export folder or Google Drive folder URL.",
                  "Alternatively, upload a Daylio CSV export directly using Import.",
                ],
              ),
            );
          }
        } else {
          resolvedSource = requestedSource;
        }

        if (resolvedSource === "local_folder") {
          if (!eff.localFolderPath) {
            throw new HttpDomainError(
              makeBadRequestError(
                "Local folder not configured",
                "Set a local Daylio exports folder path before syncing.",
                ["Open Settings -> Sync & Import and save your local folder path."],
              ),
            );
          }
          const found = scanLocalFolderLatestCsv(eff.localFolderPath);
          const run = ingestCsvText(db, {
            csvText: found.csvText,
            sourceType: "local_folder",
            sourceLabel: found.filename,
            now: nowFn,
          });
          maybeEnqueueIncrementalRagEmbed(run.rowsAdded + run.rowsUpdated);
          sendOk(res, run);
          return;
        }

        if (!eff.gdriveFolderUrl) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Google Drive URL not configured",
              "Set a link-shared Google Drive folder URL before syncing.",
              ["Open Settings -> Sync & Import and save your Google Drive folder URL."],
            ),
          );
        }
        const fetched = await fetchGdriveLatestCsv(eff.gdriveFolderUrl);
        const run = ingestCsvText(db, {
          csvText: fetched.csvText,
          sourceType: "gdrive",
          sourceLabel: fetched.filename,
          now: nowFn,
        });
        maybeEnqueueIncrementalRagEmbed(run.rowsAdded + run.rowsUpdated);
        sendOk(res, run);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/imports/reparse",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const run = reparseAllEntries(db, nowFn);
        maybeEnqueueIncrementalRagEmbed(run.rowsTotal);
        sendOk(res, run);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/imports/history",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const limitRaw = parseOptionalNumber(req.query.limit);
        const limit =
          limitRaw !== undefined
            ? Math.max(1, Math.min(100, Math.floor(limitRaw)))
            : DEFAULT_IMPORT_HISTORY_LIMIT;
        sendOk(res, { runs: listImportRuns(targetDb, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Config & Source Testing
  // -------------------------------------------------------------------------

  router.get("/config", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      if (getDataMode(req) === "demo") {
        const stats = countConfigStats(targetDb);
        sendOk(res, {
          localFolderConfigured: false,
          localFolderHint: null,
          localFolderSource: "none",
          gdriveFolderConfigured: false,
          gdriveFolderHint: null,
          gdriveUrlSource: "none",
          defaultSyncSource: "auto",
          configWritable: false,
          entryCount: stats.entryCount,
          dayCount: stats.dayCount,
          moodCount: stats.moodCount,
          unmappedMoodCount: stats.unmappedMoodCount,
          activityCount: stats.activityCount,
          scaleCount: stats.scaleCount,
          lastImportAt: stats.lastImportAt,
          lastImportStatus: stats.lastImportStatus,
        });
        return;
      }
      sendOk(res, getPublicConfigState(configPath, countConfigStats(targetDb)));
    } catch (err) {
      next(err);
    }
  });

  router.put(
    "/config/sources",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as ConfigSourcesUpdateRequest;
        const saved = saveLocalConfig(configPath, body, countConfigStats(db));
        sendOk(res, saved);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/config/sources/test",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<ConfigSourceTestRequest>;
        const eff = getEffectiveConfig(configPath);

        if (body.source === "local_folder") {
          const targetPath =
            typeof body.value === "string" && body.value.trim().length > 0
              ? body.value.trim()
              : (eff.localFolderPath ?? "");
          const result = testLocalFolder(targetPath);
          sendOk(res, result);
          return;
        }

        if (body.source === "gdrive") {
          const targetUrl =
            typeof body.value === "string" && body.value.trim().length > 0
              ? body.value.trim()
              : (eff.gdriveFolderUrl ?? "");
          const result = await testGdriveFolder(targetUrl);
          sendOk(res, result);
          return;
        }

        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid test source",
            'source must be "local_folder" or "gdrive".',
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Settings: Moods, Activity Offsets, Parsing Rules
  // -------------------------------------------------------------------------

  router.get(
    "/settings/moods",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        sendOk(res, { moods: listMoods(targetDb) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/settings/moods",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as Partial<MoodsUpdateRequest>;
        const result = upsertMoods(db, body.moods ?? [], nowFn);
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/settings/activities",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const search = firstQueryString(req.query.search);
        sendOk(res, { activities: listActivitiesWithStats(targetDb, search) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/settings/activities",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as Partial<ActivitiesUpdateRequest>;
        if (body.resetAll === true) {
          sendOk(res, { activities: resetAllActivityOffsets(db, nowFn) });
          return;
        }
        const updates =
          "updates" in body && Array.isArray(body.updates) ? body.updates : null;
        if (!updates) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Invalid activities payload",
              'Provide either { updates: [...] } or { resetAll: true }.',
            ),
          );
        }
        sendOk(res, { activities: updateActivityOffsets(db, updates, nowFn) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/settings/parsing",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        sendOk(res, {
          headerRules: listHeaderRules(targetDb),
          metricRules: listMetricRules(targetDb),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/settings/parsing",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as ParsingRulesUpdateRequest;
        sendOk(res, saveParsingRules(db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2 — Async Background Jobs (`/jobs/*`)
  // -------------------------------------------------------------------------

  router.post(
    "/jobs/ner",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as NerJobRequest;
        const job = jobRunner.enqueueNer({
          scope: body.scope === "all" ? "all" : "new_only",
          engine:
            body.engine === "onnx" ||
            body.engine === "heuristic" ||
            body.engine === "dictionary_only"
              ? body.engine
              : "auto",
        });
        sendOk(res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/jobs", (req: Request, res: Response, next: NextFunction) => {
    try {
      const limitRaw = parseOptionalNumber(req.query.limit);
      const limit =
        limitRaw !== undefined ? Math.max(1, Math.min(100, Math.floor(limitRaw))) : 20;
      if (getDataMode(req) === "demo") {
        sendOk(res, { jobs: [] });
        return;
      }
      sendOk(res, { jobs: jobRunner.listJobs(limit) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/jobs/:id", (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id ?? "").trim();
      const job = getDataMode(req) === "demo" ? null : jobRunner.getStatus(id);
      if (!job) {
        throw new HttpDomainError(
          makeNotFoundError("Job not found", `No background job found with id "${id}".`),
        );
      }
      sendOk(res, job);
    } catch (err) {
      next(err);
    }
  });

  router.post(
    "/jobs/:id/cancel",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = String(req.params.id ?? "").trim();
        sendOk(res, jobRunner.cancel(id));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2 — Entity Cleanup Prompt Relay (`/entities/cleanup-relay/*`)
  // -------------------------------------------------------------------------

  router.get(
    "/entities/cleanup-relay/batch",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const rawTier = firstQueryString(req.query.priorityTier)?.trim().toLowerCase();
        const priorityTier: CleanupPriorityTier =
          rawTier && (CLEANUP_PRIORITY_TIERS as readonly string[]).includes(rawTier)
            ? (rawTier as CleanupPriorityTier)
            : "all_unreviewed";
        const rawPriv = firstQueryString(req.query.privacyMode)?.trim().toLowerCase();
        const privacyMode: CleanupPrivacyMode =
          rawPriv && (CLEANUP_PRIVACY_MODES as readonly string[]).includes(rawPriv)
            ? (rawPriv as CleanupPrivacyMode)
            : "names_only";
        const rawLimit = firstQueryString(req.query.limit)?.trim().toLowerCase();
        const limit: number | "all" | undefined =
          rawLimit === "all" ? "all" : parseOptionalNumber(req.query.limit);
        sendOk(res, buildCleanupBatch(targetDb, { priorityTier, privacyMode, limit }));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/cleanup-relay/preview",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as { rawJson?: string };
        sendOk(res, previewCleanupPlan(targetDb, body.rawJson ?? ""));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/cleanup-relay/apply",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as CleanupRelayApplyRequest;
        sendOk(res, applyCleanupPlan(db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/entities/cleanup-relay/batches",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const limit = parseOptionalNumber(req.query.limit) ?? 20;
        sendOk(res, { batches: listCleanupBatches(targetDb, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/cleanup-relay/batches/:id/undo",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = String(req.params.id ?? "").trim();
        sendOk(res, undoCleanupBatch(db, id, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2 — Entities Blocklist, Merge & Directory (`/entities/*`)
  // -------------------------------------------------------------------------

  router.get(
    "/entities/blocklist",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        sendOk(res, { items: listBlocklist(targetDb) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/blocklist",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as BlocklistAddRequest;
        sendOk(res, addBlocklistEntry(db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/blocklist/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "blocklist id");
        sendOk(res, removeBlocklistEntry(db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/bulk-delete",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as BulkDeleteEntitiesRequest;
        sendOk(res, bulkDeleteLowMentionEntities(db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/merge",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as Partial<MergeEntitiesRequest>;
        const sourceIds = Array.isArray(body.sourceIds)
          ? body.sourceIds.filter((n): n is number => Number.isInteger(n) && n > 0)
          : [];
        const targetId =
          typeof body.targetId === "number" && Number.isInteger(body.targetId) && body.targetId > 0
            ? body.targetId
            : 0;
        if (!targetId) {
          throw new HttpDomainError(
            makeBadRequestError("Target entity required", "Provide a valid targetId for merge."),
          );
        }
        sendOk(res, mergeEntities(db, sourceIds, targetId, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/entities", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      const rawType = firstQueryString(req.query.entityType)?.trim().toUpperCase();
      const entityType =
        rawType && (ENTITY_TYPES as readonly string[]).includes(rawType)
          ? (rawType as EntityType)
          : undefined;
      const rawStatus = firstQueryString(req.query.reviewStatus)?.trim().toLowerCase();
      const reviewStatus =
        rawStatus && (ENTITY_REVIEW_STATUSES as readonly string[]).includes(rawStatus)
          ? (rawStatus as EntityReviewStatus)
          : undefined;
      const rawSort = firstQueryString(req.query.sortBy)?.trim();
      const sortBy =
        rawSort === "name" || rawSort === "lastSeen" || rawSort === "moodLift"
          ? rawSort
          : "mentions";
      const rawMoodMode = firstQueryString(req.query.moodMode)?.trim().toLowerCase();
      const moodMode: MoodMode = rawMoodMode === "raw" ? "raw" : "adjusted";

      sendOk(
        res,
        listEntities(targetDb, {
          q: firstQueryString(req.query.q)?.trim() || undefined,
          entityType,
          reviewStatus,
          sortBy,
          moodMode,
          mode: getDataMode(req),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post("/entities", (req: Request, res: Response, next: NextFunction) => {
    try {
      assertNotDemoMutation(req);
      const body = (req.body ?? {}) as CreateEntityRequest;
      sendOk(res, createEntity(db, body, nowFn), 201);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/entities/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(res, getEntityDetail(targetDb, id, moodMode));
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/entities/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const body = (req.body ?? {}) as UpdateEntityRequest;
        sendOk(res, updateEntity(db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        sendOk(res, deleteEntity(db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/:id/scan",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        sendOk(res, scanEntityMentions(db, id, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/:id/aliases",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const body = (req.body ?? {}) as { aliasText?: string };
        sendOk(res, addEntityAlias(db, id, body.aliasText ?? "", "manual", nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/:id/aliases/:aliasId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const aliasId = parsePositiveIntParam(req.params.aliasId, "alias id");
        sendOk(res, removeEntityAlias(db, id, aliasId));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2 — Manual Bullet Entity Tagging (`/bullets/:bulletId/entities`)
  // -------------------------------------------------------------------------

  router.post(
    "/bullets/:bulletId/entities",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        const body = (req.body ?? {}) as BulletEntityAttachRequest;
        sendOk(res, attachEntityToBullet(db, bulletId, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/bullets/:bulletId/entities/:entityId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        const entityId = parsePositiveIntParam(req.params.entityId, "entity id");
        sendOk(res, detachEntityFromBullet(db, bulletId, entityId));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 2 — Dual Event Model & Life Events (`/events/*`)
  // -------------------------------------------------------------------------

  router.get(
    "/events/daily",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const unpromotedOnly =
          firstQueryString(req.query.unpromotedOnly)?.trim().toLowerCase() === "true";
        const page = parseOptionalNumber(req.query.page);
        const pageSize = parseOptionalNumber(req.query.pageSize);
        sendOk(
          res,
          listDailyEventBullets(targetDb, {
            q: firstQueryString(req.query.q)?.trim() || undefined,
            dateFrom: parseIsoDateParam(req.query.dateFrom),
            dateTo: parseIsoDateParam(req.query.dateTo),
            unpromotedOnly,
            page,
            pageSize,
          }),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/events/life",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const rawCat = firstQueryString(req.query.category)?.trim().toLowerCase();
        const category =
          rawCat && (LIFE_EVENT_CATEGORIES as readonly string[]).includes(rawCat)
            ? (rawCat as LifeEventCategory)
            : undefined;
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(
          res,
          listLifeEvents(targetDb, {
            q: firstQueryString(req.query.q)?.trim() || undefined,
            category,
            dateFrom: parseIsoDateParam(req.query.dateFrom),
            dateTo: parseIsoDateParam(req.query.dateTo),
            moodMode,
          }),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as CreateLifeEventRequest;
        sendOk(res, createLifeEvent(db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/events/life/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const windowDays = parseOptionalNumber(req.query.windowDays);
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(res, getLifeEventDetail(targetDb, id, { windowDays, moodMode }));
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/events/life/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as UpdateLifeEventRequest;
        sendOk(res, updateLifeEvent(db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        sendOk(res, deleteLifeEvent(db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/bullets",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as { bulletId?: number };
        const bulletId =
          typeof body.bulletId === "number" && Number.isInteger(body.bulletId) && body.bulletId > 0
            ? body.bulletId
            : 0;
        if (!bulletId) {
          throw new HttpDomainError(
            makeBadRequestError("bulletId required", "Provide a positive integer bulletId."),
          );
        }
        sendOk(res, linkBulletToLifeEvent(db, id, bulletId, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/bullets/:bulletId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        sendOk(res, unlinkBulletFromLifeEvent(db, id, bulletId));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/entities",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as { entityId?: number };
        const entityId =
          typeof body.entityId === "number" && Number.isInteger(body.entityId) && body.entityId > 0
            ? body.entityId
            : 0;
        if (!entityId) {
          throw new HttpDomainError(
            makeBadRequestError("entityId required", "Provide a positive integer entityId."),
          );
        }
        sendOk(res, linkEntityToLifeEvent(db, id, entityId, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/entities/:entityId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const entityId = parsePositiveIntParam(req.params.entityId, "entity id");
        sendOk(res, unlinkEntityFromLifeEvent(db, id, entityId));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/aliases",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as { aliasText?: string };
        sendOk(res, addLifeEventAlias(db, id, body.aliasText ?? "", nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/aliases/:aliasId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const aliasId = parsePositiveIntParam(req.params.aliasId, "alias id");
        sendOk(res, deleteLifeEventAlias(db, id, aliasId));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 3 — Personal Wiki (`/wiki/*`)
  // -------------------------------------------------------------------------

  router.get("/wiki", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      const rawTarget = firstQueryString(req.query.targetType)?.trim().toLowerCase();
      const targetType =
        rawTarget && (WIKI_TARGET_TYPES as readonly string[]).includes(rawTarget)
          ? (rawTarget as WikiTargetType)
          : undefined;
      const rawEntityType = firstQueryString(req.query.entityType)?.trim().toUpperCase();
      const entityType =
        rawEntityType && (ENTITY_TYPES as readonly string[]).includes(rawEntityType)
          ? (rawEntityType as EntityType)
          : undefined;
      const rawCat = firstQueryString(req.query.category)?.trim().toLowerCase();
      const category =
        rawCat && (LIFE_EVENT_CATEGORIES as readonly string[]).includes(rawCat)
          ? (rawCat as LifeEventCategory)
          : undefined;
      const staleOnly =
        firstQueryString(req.query.staleOnly)?.trim().toLowerCase() === "true";
      const rawSort = firstQueryString(req.query.sortBy)?.trim();
      const sortBy =
        rawSort === "name" || rawSort === "mentions" || rawSort === "stale"
          ? rawSort
          : "updated";

      sendOk(
        res,
        listWikiPages(targetDb, {
          q: firstQueryString(req.query.q)?.trim() || undefined,
          targetType,
          entityType,
          category,
          staleOnly,
          sortBy,
          mode: getDataMode(req),
        }),
      );
    } catch (err) {
      next(err);
    }
  });

  router.post("/wiki", (req: Request, res: Response, next: NextFunction) => {
    try {
      assertNotDemoMutation(req);
      const body = (req.body ?? {}) as Partial<CreateWikiPageRequest>;
      const targetType =
        body.targetType === "entity" || body.targetType === "life_event"
          ? body.targetType
          : null;
      const targetId =
        typeof body.targetId === "number" &&
        Number.isInteger(body.targetId) &&
        body.targetId > 0
          ? body.targetId
          : 0;
      if (!targetType || !targetId) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid wiki target",
            'Provide targetType ("entity" | "life_event") and a positive integer targetId.',
          ),
        );
      }
      const moodMode: MoodMode =
        firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
          ? "raw"
          : "adjusted";
      sendOk(res, createOrGetWikiPage(db, targetType, targetId, nowFn, moodMode), 201);
    } catch (err) {
      next(err);
    }
  });

  router.get(
    "/wiki/settings",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        sendOk(res, {
          customInstructions: getWikiCustomInstructions(targetDb),
          typography: getWikiTypographySettings(targetDb),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/wiki/settings",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as WikiSettingsUpdateRequest;
        const customInstructions =
          typeof body.customInstructions === "string"
            ? setWikiCustomInstructions(db, body.customInstructions, nowFn)
            : getWikiCustomInstructions(db);
        const typography =
          body.typography && typeof body.typography === "object"
            ? setWikiTypographySettings(db, body.typography, nowFn)
            : getWikiTypographySettings(db);
        sendOk(res, { customInstructions, typography });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/wiki/link-suggestions",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const q = firstQueryString(req.query.q) ?? "";
        const limit = parseOptionalNumber(req.query.limit) ?? 15;
        sendOk(res, { items: listWikiLinkSuggestions(targetDb, q, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/wiki/by-target/:targetType/:targetId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const rawTarget = String(req.params.targetType ?? "").trim().toLowerCase();
        if (rawTarget !== "entity" && rawTarget !== "life_event") {
          throw new HttpDomainError(
            makeBadRequestError(
              "Invalid targetType",
              'targetType must be "entity" or "life_event".',
            ),
          );
        }
        const targetId = parsePositiveIntParam(req.params.targetId, "target id");
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(res, getWikiPageByTarget(targetDb, rawTarget, targetId, moodMode));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get("/wiki/:id", (req: Request, res: Response, next: NextFunction) => {
    try {
      const targetDb = resolveDb(req);
      const id = parsePositiveIntParam(req.params.id, "wiki page id");
      const moodMode: MoodMode =
        firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
          ? "raw"
          : "adjusted";
      sendOk(res, getWikiPageDetail(targetDb, id, moodMode));
    } catch (err) {
      next(err);
    }
  });

  router.put("/wiki/:id", (req: Request, res: Response, next: NextFunction) => {
    try {
      assertNotDemoMutation(req);
      const id = parsePositiveIntParam(req.params.id, "wiki page id");
      const body = (req.body ?? {}) as UpdateWikiPageRequest;
      const moodMode: MoodMode =
        firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
          ? "raw"
          : "adjusted";
      sendOk(res, updateWikiPage(db, id, body, nowFn, moodMode));
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    "/wiki/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        sendOk(res, deleteWikiPage(db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/wiki/:id/revisions",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        const limit = parseOptionalNumber(req.query.limit) ?? 30;
        sendOk(res, { revisions: listWikiRevisions(targetDb, id, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/wiki/:id/revisions/:revId/restore",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        const revId = parsePositiveIntParam(req.params.revId, "revision id");
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(res, restoreWikiRevision(db, id, revId, nowFn, moodMode));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/wiki/:id/prompt-relay/generate",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        const body = (req.body ?? {}) as WikiPromptRelayGenerateRequest;
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendOk(res, generateWikiPromptRelay(targetDb, id, body, moodMode));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/wiki/:id/prompt-relay/preview",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        const body = (req.body ?? {}) as { rawJson?: string; rawMarkdown?: string };
        sendOk(
          res,
          previewWikiPromptRelay(
            targetDb,
            id,
            body.rawJson ?? body.rawMarkdown ?? "",
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 4 — Glass-Box RAG Prompt Generator (`/api/deuxcer/rag/*`)
  // -------------------------------------------------------------------------

  router.post(
    "/rag/plan",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as { question?: string };
        const question = typeof body.question === "string" ? body.question : "";
        const result = await planRagQuery(
          targetDb,
          question,
          nowFn,
          options.embeddingAdapter,
        );
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/rag/plan/ollama-expand",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as Partial<RagOllamaExpandRequest>;
        const question = typeof body.question === "string" ? body.question.trim() : "";
        if (!question) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Question is required",
              "Enter a question before running Local Ollama expansion.",
            ),
          );
        }
        const cfg = getRagOllamaConfig(db);
        const catalog = loadPlannerCatalog(targetDb);
        const currentPlan = sanitizeRagPlan(body.currentPlan);
        const expanded = await expandPlanWithOllama(
          question,
          currentPlan,
          cfg,
          catalog.wikiPages,
          options.ollamaFetch ?? fetch,
        );
        sendOk(res, expanded);
      } catch (err) {
        if (err instanceof HttpDomainError) {
          next(err);
          return;
        }
        next(
          new HttpDomainError(
            makeBadRequestError(
              "Local Ollama expansion failed",
              err instanceof Error ? err.message : String(err),
              [
                "Verify Ollama is running locally and configured under Settings → RAG & AI.",
              ],
            ),
          ),
        );
      }
    },
  );

  router.post(
    "/rag/generate",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as Partial<RagGenerateRequest>;
        const moodMode: MoodMode =
          body.moodMode === "raw" ||
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        const result = await generateRagPrompt(
          targetDb,
          {
            question: typeof body.question === "string" ? body.question : "",
            plan: sanitizeRagPlan(body.plan),
            includeCrossRefs: body.includeCrossRefs,
            includeStatsSnapshot: body.includeStatsSnapshot,
            wikiFirstCompression: body.wikiFirstCompression,
            maxBullets: body.maxBullets,
            includeAll: body.includeAll,
            excerptMode: body.excerptMode,
            fullDayLimit: body.fullDayLimit,
            pinnedDates: body.pinnedDates,
            excludedBulletIds: body.excludedBulletIds,
            moodMode,
          },
          options.embeddingAdapter,
        );
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/rag/embeddings/status",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const activeJob =
          getDataMode(req) === "live"
            ? jobRunner.getActiveJobByKind("rag_embed")
            : null;
        sendOk(res, getRagEmbeddingsStatus(targetDb, activeJob));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/rag/embeddings/index",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as RagEmbedJobRequest;
        const job = jobRunner.enqueueRagEmbed({
          scope: body.scope === "all" ? "all" : "new_only",
          engine:
            body.engine === "onnx" || body.engine === "deterministic"
              ? body.engine
              : "auto",
        });
        sendOk(res, job, 202);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/rag/presets",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        sendOk(res, { presets: listRagPresets(targetDb) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/rag/presets",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as CreateRagPresetRequest;
        sendOk(res, createRagPreset(db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/rag/presets/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "preset id");
        const body = (req.body ?? {}) as UpdateRagPresetRequest;
        sendOk(res, updateRagPreset(db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/rag/presets/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const id = parsePositiveIntParam(req.params.id, "preset id");
        sendOk(res, deleteRagPreset(db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/rag/ollama-config",
    (_req: Request, res: Response, next: NextFunction) => {
      try {
        sendOk(res, getRagOllamaConfig(db));
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/rag/ollama-config",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        assertNotDemoMutation(req);
        const body = (req.body ?? {}) as Partial<RagOllamaConfig>;
        sendOk(res, setRagOllamaConfig(db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/rag/ollama-config/test",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const body = (req.body ?? {}) as Partial<RagOllamaTestRequest>;
        const current = getRagOllamaConfig(db);
        const baseUrl =
          typeof body.baseUrl === "string" && body.baseUrl.trim()
            ? body.baseUrl.trim()
            : current.baseUrl;
        const model =
          typeof body.model === "string" ? body.model.trim() : current.model;
        const result = await testOllamaConnection(
          baseUrl,
          model,
          options.ollamaFetch ?? fetch,
        );
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Unmatched API Routes & Scoped Error Handler
  // -------------------------------------------------------------------------

  router.use((req: Request, _res: Response, next: NextFunction) => {
    next(
      new HttpDomainError(
        makeNotFoundError(
          "API endpoint not found",
          `No DeuxCer route matches ${req.method} ${req.originalUrl}.`,
        ),
      ),
    );
  });

  router.use(
    (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
      const eff = getEffectiveConfig(configPath);
      const { status, error } = toActionableError(err, [
        eff.localFolderPath,
        eff.gdriveFolderUrl,
      ]);
      res.status(status).json({ ok: false, error } satisfies ApiResult<never>);
    },
  );

  return router;
}
