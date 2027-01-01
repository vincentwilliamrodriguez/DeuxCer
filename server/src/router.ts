import fs from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import express, {
  type NextFunction,
  type Request,
  type Response,
  type Router,
} from "express";
import { decideLwwSyncAction } from "../../shared/lwwSync.js";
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
  MAX_BACKUP_UPLOAD_BYTES,
  MAX_UPLOAD_BYTES,
  MOOD_MODES,
  TREND_GRANULARITIES,
  WIKI_TARGET_TYPES,
} from "../../shared/constants.js";
import type {
  ActivitiesUpdateRequest,
  ApiResult,
  AuthUser,
  BatchTasksRequest,
  BlocklistAddRequest,
  BulkDeleteEntitiesRequest,
  BulletEntityAttachRequest,
  BulletType,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupRelayApplyRequest,
  CloudSyncHeadResponse,
  CloudSyncSnapshotPushResponse,
  CloudSyncState,
  ConfigSourcesUpdateRequest,
  ConfigSourceTestRequest,
  CreateEntityRequest,
  CreateLifeEventRequest,
  CreateRagPresetRequest,
  CreateTaskProjectRequest,
  CreateTaskRequest,
  CreateTaskTermRequest,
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
  NotionTaskImportRequest,
  ParsingRulesUpdateRequest,
  QuickCaptureTaskRequest,
  RagGenerateRequest,
  RescheduleOverdueRequest,
  ScaleFilterClause,
  SyncImportRequest,
  TaskBatchRelayApplyRequest,
  TaskBatchRelayGenerateRequest,
  TaskBatchRelayPreviewRequest,
  TaskPriority,
  TaskProjectKind,
  TaskProjectStatus,
  TaskType,
  TaskViewKind,
  TodaySubtab,
  TrendGranularity,
  UncompleteTaskRequest,
  UpdateEntityRequest,
  UpdateLifeEventRequest,
  UpdateRagPresetRequest,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
  UpdateWikiPageRequest,
  UploadImportRequest,
  WikiPromptRelayGenerateRequest,
  WikiSettingsUpdateRequest,
  WikiTargetType,
} from "../../shared/types.js";
import { buildDashboardResponse } from "./analytics/aggregator.js";
import type { AuthDb } from "./auth/authDb.js";
import { resolveAuthenticatedUser } from "./auth/authRouter.js";
import {
  HttpDomainError,
  makeAuthRequiredError,
  makeBadRequestError,
  makeNotFoundError,
  toActionableError,
} from "./config.js";
import { initializeDatabase } from "./db/connection.js";
import { createDemoDatabase } from "./db/sampleData.js";
import type { UserDbManager } from "./db/userDbManager.js";
import { fetchGdriveLatestCsv, testGdriveFolder } from "./ingestion/gdriveFetcher.js";
import { ingestCsvText, reparseAllEntries } from "./ingestion/ingestService.js";
import {
  createCompressedSnapshot,
  validateAndExtractBackupBuffer,
} from "./sync/dbSnapshot.js";
import type { SyncManager } from "./sync/syncManager.js";
import {
  getDayDetail,
  getHealthEntryCount,
  queryExplorer,
} from "./repositories/entriesRepository.js";
import {
  archiveTaskTerm,
  batchUpdateTasks,
  completeTask,
  createTask,
  createTaskProject,
  createTaskTerm,
  deleteTask,
  deleteTaskProject,
  deleteTaskTerm,
  listTaskProjects,
  listTasks,
  listTaskTerms,
  quickCaptureTask,
  rescheduleOverdueTasks,
  uncompleteTask,
  updateTask,
  updateTaskProject,
  updateTaskTerm,
} from "./repositories/tasksRepository.js";
import {
  applyTaskBatchRelay,
  generateTaskBatchRelayPrompt,
  listTaskImportBatches,
  previewTaskBatchRelayJson,
  undoTaskImportBatch,
} from "./tasks/batchImportRelay.js";
import {
  applyNotionUltimateTasksImport,
  previewNotionUltimateTasksImport,
} from "./tasks/notionTaskImporter.js";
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
import {
  createRagPreset,
  deleteRagPreset,
  generateRagPrompt,
  listRagPresets,
  planRagQuery,
  sanitizeRagPlan,
  updateRagPreset,
} from "./repositories/ragRepository.js";
import { createJobRunner, type AsyncJobRunner } from "./jobs/index.js";
import { listImportRuns } from "./repositories/importsRepository.js";
import {
  buildConfigPublicState,
  getEffectiveGdriveFolderUrl,
  listActivitiesWithStats,
  listHeaderRules,
  listMetricRules,
  listMoods,
  resetAllActivityOffsets,
  saveParsingRules,
  setStoredGdriveFolderUrl,
  updateActivityOffsets,
  upsertMoods,
} from "./repositories/settingsRepository.js";

export interface DeuxCerRouterOptions {
  authMode?: "google" | "none";
  db?: DatabaseSync;
  singleDbPath?: string;
  onSingleDbReplaced?: (nextDb: DatabaseSync) => void;
  authDb?: AuthDb | null;
  userDbManager?: UserDbManager | null;
  syncManager?: SyncManager | null;
  demoDbFactory?: () => DatabaseSync;
  now?: () => Date;
  nerAdapter?: NerModelAdapter;
  gdriveFetch?: typeof fetch;
  notionApiBaseUrl?: string;
  notionFetch?: typeof fetch;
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
  if (req.readableEnded) {
    return Promise.resolve(Buffer.alloc(0));
  }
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

function extractMultipartFileBuffer(
  rawBody: Buffer,
  contentType: string,
  defaultFilename = "upload.bin",
): { filename: string; buffer: Buffer } {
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

  let fallbackPart: { filename: string; buffer: Buffer } | null = null;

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
      const bodyBuf = Buffer.from(rawBody.subarray(sepIdx + sepLen, partEnd));

      if (filenameMatch) {
        const parsed = {
          filename: filenameMatch[1] || defaultFilename,
          buffer: bodyBuf,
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
      "No file found",
      "The multipart upload did not contain a file part.",
      ["Select a valid file and try again."],
    ),
  );
}

function extractMultipartFile(
  rawBody: Buffer,
  contentType: string,
): { filename: string; csvText: string } {
  const { filename, buffer } = extractMultipartFileBuffer(
    rawBody,
    contentType,
    "upload.csv",
  );
  return { filename, csvText: buffer.toString("utf8") };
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

interface RequestTenantContext {
  db: DatabaseSync;
  jobRunner: AsyncJobRunner | null;
  user: AuthUser | null;
  isDemo: boolean;
}

interface LiveTenantContext {
  db: DatabaseSync;
  jobRunner: AsyncJobRunner;
  user: AuthUser | null;
}

export function createDeuxCerRouter(options: DeuxCerRouterOptions): Router {
  const router = express.Router();
  const authMode = options.authMode ?? (options.userDbManager ? "google" : "none");
  let singleDb: DatabaseSync | null = options.db ?? null;
  const singleDbPath = options.singleDbPath ?? null;
  const authDb = options.authDb ?? null;
  const userDbManager = options.userDbManager ?? null;
  const syncManager = options.syncManager ?? null;
  const nowFn = options.now ?? (() => new Date());
  const demoFactory = options.demoDbFactory ?? (() => createDemoDatabase(nowFn()));

  // Single-DB LWW revision & rolling prev snapshot tracking (used in authMode: "none")
  let singleDbRevision = singleDb && getHealthEntryCount(singleDb) > 0 ? 1 : 0;
  let singleDbUpdatedAt: string | null =
    singleDbRevision > 0 ? nowFn().toISOString() : null;
  let singleDbSha256: string | null = null;
  let singlePrevSnapshotGz: Buffer | null = null;
  let singlePrevSavedAt: string | null = null;
  let singleDbLock: Promise<void> = Promise.resolve();

  function withSingleDbLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = singleDbLock;
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    singleDbLock = prev.then(() => current);
    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
      }
    });
  }

  const bumpSingleDbRevision = () => {
    singleDbRevision += 1;
    singleDbUpdatedAt = nowFn().toISOString();
    singleDbSha256 = null;
  };

  let singleJobRunner: AsyncJobRunner | null =
    options.jobRunner ??
    (singleDb
      ? createJobRunner(singleDb, {
          now: nowFn,
          nerAdapter: options.nerAdapter,
          onJobCompleted: () => {
            bumpSingleDbRevision();
          },
        })
      : null);

  async function replaceSingleDbFile(
    validatedTempDbPath: string,
    savePrevCopy: boolean,
  ): Promise<DatabaseSync> {
    if (!singleDb) {
      throw new HttpDomainError(
        makeBadRequestError("Database unavailable", "Live database is not initialized."),
      );
    }
    if (singleJobRunner) {
      for (const kind of ["ner_extract"] as const) {
        const active = singleJobRunner.getActiveJobByKind(kind);
        if (active) {
          try {
            singleJobRunner.cancel(active.id);
          } catch {
            // Ignore cancellation race
          }
        }
      }
      await singleJobRunner.waitForIdle();
    }

    if (savePrevCopy) {
      try {
        const prevSnap = createCompressedSnapshot(singleDb, nowFn);
        singlePrevSnapshotGz = prevSnap.gzBuffer;
        singlePrevSavedAt = prevSnap.createdAt;
      } catch {
        // Best-effort rolling prev snapshot
      }
    }

    const isFileDb =
      Boolean(singleDbPath) &&
      singleDbPath !== ":memory:" &&
      !singleDbPath!.startsWith("file::memory:");

    if (isFileDb && singleDbPath) {
      try {
        singleDb.close();
      } catch {
        // Ignore close errors
      }
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        const sidecar = `${singleDbPath}${suffix}`;
        if (fs.existsSync(sidecar)) {
          try {
            fs.unlinkSync(sidecar);
          } catch {
            // Ignore
          }
        }
      }
      fs.copyFileSync(validatedTempDbPath, singleDbPath);
      singleDb = initializeDatabase(singleDbPath);
      singleJobRunner = createJobRunner(singleDb, {
        now: nowFn,
        nerAdapter: options.nerAdapter,
        onJobCompleted: () => {
          bumpSingleDbRevision();
        },
      });
      options.onSingleDbReplaced?.(singleDb);
      return singleDb;
    }

    // In-memory DB fallback: reopen from temp copy
    try {
      singleDb.close();
    } catch {
      // Ignore close errors
    }
    singleDb = initializeDatabase(validatedTempDbPath);
    singleJobRunner = createJobRunner(singleDb, {
      now: nowFn,
      nerAdapter: options.nerAdapter,
      onJobCompleted: () => {
        bumpSingleDbRevision();
      },
    });
    options.onSingleDbReplaced?.(singleDb);
    return singleDb;
  }

  let cachedDemoDb: DatabaseSync | null = null;
  function getDemoDb(): DatabaseSync {
    if (!cachedDemoDb) {
      cachedDemoDb = demoFactory();
    }
    return cachedDemoDb;
  }

  function resolveLiveContext(req: Request): LiveTenantContext {
    assertNotDemoMutation(req);
    if (authMode === "google") {
      if (!authDb || !userDbManager) {
        throw new HttpDomainError(makeAuthRequiredError());
      }
      const user = resolveAuthenticatedUser(req, authDb);
      if (!user) {
        throw new HttpDomainError(makeAuthRequiredError());
      }
      const tenant = userDbManager.getTenant(user.id, user.googleSub);
      return {
        db: tenant.db,
        jobRunner: tenant.jobRunner,
        user,
      };
    }

    if (!singleDb || !singleJobRunner) {
      throw new HttpDomainError({
        code: "INTERNAL_ERROR",
        title: "Database unavailable",
        message: "Live database is not initialized.",
        steps: ["Restart the server and try again."],
        httpStatusHint: 500,
      });
    }
    return { db: singleDb, jobRunner: singleJobRunner, user: null };
  }

  function resolveReadContext(req: Request): RequestTenantContext {
    if (getDataMode(req) === "demo") {
      return { db: getDemoDb(), jobRunner: null, user: null, isDemo: true };
    }
    const live = resolveLiveContext(req);
    return { ...live, isDemo: false };
  }

  function resolveDb(req: Request): DatabaseSync {
    return resolveReadContext(req).db;
  }

  function markLiveDirty(ctx: LiveTenantContext): void {
    if (syncManager && ctx.user) {
      syncManager.markDirty(ctx.user.id, ctx.user.googleSub);
    } else if (authMode === "none") {
      bumpSingleDbRevision();
    }
  }

  function sendMutatedOk<T>(
    res: Response,
    ctx: LiveTenantContext,
    data: T,
    status = 200,
  ): void {
    markLiveDirty(ctx);
    sendOk(res, data, status);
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
        const ctx = resolveLiveContext(req);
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

        const runIngest = async () => {
          const freshCtx = resolveLiveContext(req);
          const run = ingestCsvText(freshCtx.db, {
            csvText,
            sourceType: "upload",
            sourceLabel: filename,
            now: nowFn,
          });
          return { freshCtx, run };
        };

        const { freshCtx, run } =
          userDbManager && ctx.user
            ? await userDbManager.withUserLock(ctx.user.id, runIngest)
            : await runIngest();
        sendMutatedOk(res, freshCtx, run, 200);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/imports/sync",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as Partial<SyncImportRequest> & {
          source?: string;
        };

        if (body.source && body.source !== "gdrive") {
          throw new HttpDomainError(
            makeBadRequestError(
              "Unsupported sync source",
              `Sync source "${body.source}" is not supported. Use Google Drive folder URL ("gdrive") or upload a CSV directly.`,
              [
                "Open Settings -> Sync & Account to configure your link-shared Google Drive Daylio exports folder URL.",
              ],
            ),
          );
        }

        const gdrive = getEffectiveGdriveFolderUrl(ctx.db);
        if (!gdrive.url) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Google Drive URL not configured",
              "Set a link-shared Google Drive folder URL before syncing.",
              [
                "Open Settings -> Sync & Account and save your Google Drive folder URL.",
              ],
            ),
          );
        }
        const fetched = await fetchGdriveLatestCsv(
          gdrive.url,
          options.gdriveFetch,
        );
        const runIngest = async () => {
          const freshCtx = resolveLiveContext(req);
          const run = ingestCsvText(freshCtx.db, {
            csvText: fetched.csvText,
            sourceType: "gdrive",
            sourceLabel: fetched.filename,
            now: nowFn,
          });
          return { freshCtx, run };
        };
        const { freshCtx, run } =
          userDbManager && ctx.user
            ? await userDbManager.withUserLock(ctx.user.id, runIngest)
            : await runIngest();
        sendMutatedOk(res, freshCtx, run);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/imports/reparse",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const run = reparseAllEntries(ctx.db, nowFn);
        sendMutatedOk(res, ctx, run);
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
      const ctx = resolveReadContext(req);
      sendOk(res, buildConfigPublicState(ctx.db, { isDemo: ctx.isDemo }));
    } catch (err) {
      next(err);
    }
  });

  router.put(
    "/config/sources",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as ConfigSourcesUpdateRequest & {
          localFolderPath?: unknown;
        };
        if (body.localFolderPath !== undefined) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Local folder sync removed",
              "Local folder sync is no longer supported. Configure a link-shared Google Drive folder URL or upload CSV exports directly.",
            ),
          );
        }
        if (body.gdriveFolderUrl !== undefined) {
          setStoredGdriveFolderUrl(ctx.db, body.gdriveFolderUrl, nowFn);
          sendMutatedOk(
            res,
            ctx,
            buildConfigPublicState(ctx.db, { isDemo: false }),
          );
          return;
        }
        sendOk(res, buildConfigPublicState(ctx.db, { isDemo: false }));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/config/sources/test",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as Partial<ConfigSourceTestRequest> & {
          source?: string;
        };

        if (body.source === "gdrive") {
          const fallbackUrl = getEffectiveGdriveFolderUrl(ctx.db).url ?? "";
          const targetUrl =
            typeof body.value === "string" && body.value.trim().length > 0
              ? body.value.trim()
              : fallbackUrl;
          const result = await testGdriveFolder(targetUrl, options.gdriveFetch);
          sendOk(res, result);
          return;
        }

        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid test source",
            'source must be "gdrive". Local folder sync has been removed.',
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 5 — Cloud Sync (Google Drive appDataFolder Backup & Restore)
  // -------------------------------------------------------------------------

  router.get(
    "/cloud-sync/head",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (syncManager && ctx.user) {
          const checkRemote =
            firstQueryString(req.query.checkRemote) !== "0";
          const head = await syncManager.getHead(ctx.user.id, ctx.user.googleSub, {
            checkRemote,
          });
          res.setHeader("Cache-Control", "no-store");
          sendOk(res, head);
          return;
        }

        const entryCount = getHealthEntryCount(ctx.db);
        if (entryCount > 0 && singleDbRevision === 0) {
          singleDbRevision = 1;
          singleDbUpdatedAt = nowFn().toISOString();
        }
        const exists = entryCount > 0 || singleDbRevision > 0;
        const payload: CloudSyncHeadResponse = {
          exists,
          revision: exists ? Math.max(1, singleDbRevision) : 0,
          sha256: singleDbSha256,
          entryCount,
          updatedAt: singleDbUpdatedAt,
          serverTime: nowFn().toISOString(),
          hasRemotePrev: singlePrevSnapshotGz !== null,
          remotePrevModifiedAt: singlePrevSavedAt,
          driveEnabled: false,
          syncState: null,
        };
        res.setHeader("Cache-Control", "no-store");
        sendOk(res, payload);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/cloud-sync/snapshot",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (syncManager && ctx.user) {
          const snap = await syncManager.exportSnapshotWithMeta(
            ctx.user.id,
            ctx.user.googleSub,
          );
          res.setHeader("Content-Type", "application/gzip");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-DeuxCer-Revision", String(snap.revision));
          res.setHeader("X-DeuxCer-Updated-At", snap.updatedAt);
          res.setHeader("X-DeuxCer-Sha256", snap.sha256);
          res.setHeader("X-DeuxCer-Entry-Count", String(snap.entryCount));
          res.setHeader("X-DeuxCer-Server-Time", snap.serverTime);
          res.setHeader("X-DeuxCer-Has-Prev", snap.hasPrev ? "1" : "0");
          res.status(200).send(snap.gzBuffer);
          return;
        }

        const snap = await withSingleDbLock(async () => {
          const freshCtx = resolveLiveContext(req);
          const created = createCompressedSnapshot(freshCtx.db, nowFn);
          if (singleDbRevision === 0 && created.entryCount > 0) {
            singleDbRevision = 1;
            singleDbUpdatedAt = created.createdAt;
          }
          singleDbSha256 = created.sha256;
          return created;
        });

        res.setHeader("Content-Type", "application/gzip");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-DeuxCer-Revision", String(Math.max(1, singleDbRevision)));
        res.setHeader("X-DeuxCer-Updated-At", singleDbUpdatedAt ?? snap.createdAt);
        res.setHeader("X-DeuxCer-Sha256", snap.sha256);
        res.setHeader("X-DeuxCer-Entry-Count", String(snap.entryCount));
        res.setHeader("X-DeuxCer-Server-Time", nowFn().toISOString());
        res.setHeader("X-DeuxCer-Has-Prev", singlePrevSnapshotGz ? "1" : "0");
        res.status(200).send(snap.gzBuffer);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/snapshot",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        let fileBuffer: Buffer;

        if (contentType.startsWith("multipart/form-data")) {
          const rawBuf = await readRawRequestBody(req, MAX_BACKUP_UPLOAD_BYTES);
          const extracted = extractMultipartFileBuffer(
            rawBuf,
            String(req.headers["content-type"] ?? ""),
            "snapshot.db.gz",
          );
          fileBuffer = extracted.buffer;
        } else if (Buffer.isBuffer(req.body)) {
          fileBuffer = req.body;
        } else {
          fileBuffer = await readRawRequestBody(req, MAX_BACKUP_UPLOAD_BYTES);
        }

        const clientUpdatedAt =
          typeof req.headers["x-deuxcer-client-updated-at"] === "string"
            ? req.headers["x-deuxcer-client-updated-at"].trim() || null
            : null;
        const baseRevRaw = Number.parseInt(
          String(req.headers["x-deuxcer-base-revision"] ?? "0"),
          10,
        );
        const baseRemoteRevision = Number.isFinite(baseRevRaw)
          ? Math.max(0, baseRevRaw)
          : 0;
        const force =
          String(req.headers["x-deuxcer-sync-mode"] ?? "").toLowerCase() ===
          "force";

        if (syncManager && ctx.user) {
          const result = await syncManager.pushLwwSnapshot(
            ctx.user.id,
            ctx.user.googleSub,
            fileBuffer,
            {
              clientUpdatedAt,
              baseRemoteRevision,
              force,
            },
          );
          sendOk(res, result);
          return;
        }

        const result = await withSingleDbLock(async () => {
          const serverTime = nowFn().toISOString();
          const extracted = validateAndExtractBackupBuffer(fileBuffer);
          try {
            if (!force && singleDbRevision > baseRemoteRevision) {
              const decision = decideLwwSyncAction({
                hasLocalDb: true,
                localDirty: true,
                localEntryCount: extracted.entryCount,
                localUpdatedAt: clientUpdatedAt ?? serverTime,
                baseRemoteRevision,
                localSyncedSha256: null,
                remoteExists: true,
                remoteRevision: singleDbRevision,
                remoteUpdatedAt: singleDbUpdatedAt,
                remoteSha256: singleDbSha256,
              });
              if (decision.winner === "remote") {
                const payload: CloudSyncSnapshotPushResponse = {
                  winner: "remote",
                  isLwwOverride: true,
                  prevSnapshotSaved: false,
                  revision: singleDbRevision,
                  sha256: singleDbSha256,
                  entryCount: singleDb ? getHealthEntryCount(singleDb) : 0,
                  updatedAt: singleDbUpdatedAt ?? serverTime,
                  serverTime,
                  syncState: null,
                  message: "Newer server snapshot available.",
                };
                return payload;
              }
            }

            const isLwwOverride = !force && singleDbRevision > baseRemoteRevision;
            const hadPrevData = singleDbRevision > 0;
            const nextDb = await replaceSingleDbFile(
              extracted.dbPath,
              hadPrevData,
            );
            const snap = createCompressedSnapshot(nextDb, nowFn);
            singleDbRevision = Math.max(singleDbRevision, baseRemoteRevision) + 1;
            singleDbUpdatedAt = snap.createdAt;
            singleDbSha256 = snap.sha256;

            const payload: CloudSyncSnapshotPushResponse = {
              winner: "local",
              isLwwOverride,
              prevSnapshotSaved: hadPrevData,
              revision: singleDbRevision,
              sha256: snap.sha256,
              entryCount: snap.entryCount,
              updatedAt: snap.createdAt,
              serverTime,
              syncState: null,
              message: isLwwOverride
                ? "Synced — newer copy applied"
                : `Synced ${snap.entryCount} entries (rev ${singleDbRevision}).`,
            };
            return payload;
          } finally {
            extracted.cleanup();
          }
        });

        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/cloud-sync/prev-snapshot",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (syncManager && ctx.user) {
          const prev = await syncManager.downloadPrevSnapshotGz(
            ctx.user.id,
            ctx.user.googleSub,
          );
          if (!prev) {
            throw new HttpDomainError(
              makeNotFoundError(
                "No previous snapshot available",
                "There is no rolling previous snapshot stored in Google Drive or on the server yet.",
              ),
            );
          }
          res.setHeader("Content-Type", "application/gzip");
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-DeuxCer-Prev-Source", prev.source);
          res.status(200).send(prev.gzBuffer);
          return;
        }

        if (!singlePrevSnapshotGz) {
          throw new HttpDomainError(
            makeNotFoundError(
              "No previous snapshot available",
              "There is no rolling previous snapshot available yet.",
            ),
          );
        }
        res.setHeader("Content-Type", "application/gzip");
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-DeuxCer-Prev-Source", "server");
        res.status(200).send(singlePrevSnapshotGz);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/recover-prev",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (syncManager && ctx.user) {
          const result = await syncManager.recoverPrevSnapshot(
            ctx.user.id,
            ctx.user.googleSub,
          );
          sendOk(res, result);
          return;
        }

        if (!singlePrevSnapshotGz) {
          throw new HttpDomainError(
            makeNotFoundError(
              "No previous snapshot available",
              "There is no rolling previous snapshot available to recover.",
            ),
          );
        }
        const buf = Buffer.from(singlePrevSnapshotGz);
        const result = await withSingleDbLock(async () => {
          const extracted = validateAndExtractBackupBuffer(buf);
          try {
            const nextDb = await replaceSingleDbFile(extracted.dbPath, true);
            const snap = createCompressedSnapshot(nextDb, nowFn);
            singleDbRevision += 1;
            singleDbUpdatedAt = snap.createdAt;
            singleDbSha256 = snap.sha256;
            return {
              action: "recover_prev" as const,
              syncState: {
                status: "disabled" as const,
                enabled: false,
                dirty: false,
                pendingChanges: false,
                lastSyncedAt: snap.createdAt,
                lastPulledAt: snap.createdAt,
                lastPushedAt: null,
                localRevision: singleDbRevision,
                remoteRevision: singleDbRevision,
                remoteModifiedAt: snap.createdAt,
                remoteSizeBytes: snap.sizeBytes,
                conflict: null,
                lastError: null,
              },
              importedEntries: snap.entryCount,
              message: `Recovered previous snapshot (${snap.entryCount} entries).`,
            };
          } finally {
            extracted.cleanup();
          }
        });
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/cloud-sync/status",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          const disabled: CloudSyncState = {
            status: "disabled",
            enabled: false,
            dirty: false,
            pendingChanges: false,
            lastSyncedAt: null,
            lastPulledAt: null,
            lastPushedAt: null,
            localRevision: 0,
            remoteRevision: null,
            remoteModifiedAt: null,
            remoteSizeBytes: null,
            conflict: null,
            lastError: null,
          };
          sendOk(res, disabled);
          return;
        }
        sendOk(res, syncManager.getStatus(ctx.user.id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/push",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Cloud backup unavailable",
              "Sign in with Google to back up your data to Google Drive.",
            ),
          );
        }
        const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
        const result = await syncManager.push(ctx.user.id, ctx.user.googleSub, {
          force,
        });
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/pull",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Cloud restore unavailable",
              "Sign in with Google to restore your data from Google Drive.",
            ),
          );
        }
        const force = Boolean((req.body as { force?: boolean } | undefined)?.force);
        const result = await syncManager.pull(ctx.user.id, ctx.user.googleSub, {
          force,
        });
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/resolve",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Cloud sync unavailable",
              "Sign in with Google to resolve cloud backup conflicts.",
            ),
          );
        }
        const body = (req.body ?? {}) as { resolution?: string };
        if (body.resolution !== "keep_local" && body.resolution !== "use_cloud") {
          throw new HttpDomainError(
            makeBadRequestError(
              "Invalid conflict resolution",
              'resolution must be "keep_local" or "use_cloud".',
            ),
          );
        }
        const result = await syncManager.resolveConflict(
          ctx.user.id,
          ctx.user.googleSub,
          body.resolution,
        );
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/cloud-sync/export",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        let gzBuffer: Buffer;
        let filename: string;
        if (syncManager && ctx.user) {
          const exported = await syncManager.exportBackupGz(
            ctx.user.id,
            ctx.user.googleSub,
          );
          gzBuffer = exported.gzBuffer;
          filename = exported.filename;
        } else {
          const snap = createCompressedSnapshot(ctx.db, nowFn);
          gzBuffer = snap.gzBuffer;
          filename = `deuxcer-backup-${nowFn().toISOString().slice(0, 10)}.db.gz`;
        }
        res.setHeader("Content-Type", "application/gzip");
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${filename}"`,
        );
        res.setHeader("Cache-Control", "no-store");
        res.status(200).send(gzBuffer);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/restore",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Backup restore requires signed-in tenant",
              "Sign in with Google to restore a .db or .db.gz backup into your workspace.",
            ),
          );
        }
        const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
        let fileBuffer: Buffer;

        if (contentType.startsWith("multipart/form-data")) {
          const rawBuf = await readRawRequestBody(req, MAX_BACKUP_UPLOAD_BYTES);
          const extracted = extractMultipartFileBuffer(
            rawBuf,
            String(req.headers["content-type"] ?? ""),
            "backup.db.gz",
          );
          fileBuffer = extracted.buffer;
        } else if (Buffer.isBuffer(req.body)) {
          fileBuffer = req.body;
        } else if (
          contentType.startsWith("application/json") ||
          contentType.startsWith("text/") ||
          req.readableEnded
        ) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Invalid backup upload format",
              "Upload a DeuxCer .db or .db.gz file using multipart/form-data or application/octet-stream.",
              ["Select a .db or .db.gz backup file in Settings -> Sync & Account."],
            ),
          );
        } else {
          fileBuffer = await readRawRequestBody(req, MAX_BACKUP_UPLOAD_BYTES);
        }

        const result = await syncManager.restoreFromBuffer(
          ctx.user.id,
          ctx.user.googleSub,
          fileBuffer,
        );
        sendOk(res, result);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/cloud-sync/claim-legacy",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        if (!syncManager || !ctx.user) {
          throw new HttpDomainError(
            makeBadRequestError(
              "Sign in required",
              "Sign in with Google before importing your existing local database.",
            ),
          );
        }
        const result = await syncManager.claimLegacyLocalDb(
          ctx.user.id,
          ctx.user.googleSub,
        );
        sendOk(res, result);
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as Partial<MoodsUpdateRequest>;
        const result = upsertMoods(ctx.db, body.moods ?? [], nowFn);
        sendMutatedOk(res, ctx, result);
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as Partial<ActivitiesUpdateRequest>;
        if (body.resetAll === true) {
          sendMutatedOk(res, ctx, {
            activities: resetAllActivityOffsets(ctx.db, nowFn),
          });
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
        sendMutatedOk(res, ctx, {
          activities: updateActivityOffsets(ctx.db, updates, nowFn),
        });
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as ParsingRulesUpdateRequest;
        sendMutatedOk(res, ctx, saveParsingRules(ctx.db, body, nowFn));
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as NerJobRequest;
        const job = ctx.jobRunner.enqueueNer({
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
      const ctx = resolveReadContext(req);
      if (ctx.isDemo || !ctx.jobRunner) {
        sendOk(res, { jobs: [] });
        return;
      }
      sendOk(res, { jobs: ctx.jobRunner.listJobs(limit) });
    } catch (err) {
      next(err);
    }
  });

  router.get("/jobs/:id", (req: Request, res: Response, next: NextFunction) => {
    try {
      const id = String(req.params.id ?? "").trim();
      const ctx = resolveReadContext(req);
      const job = ctx.isDemo || !ctx.jobRunner ? null : ctx.jobRunner.getStatus(id);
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
        const ctx = resolveLiveContext(req);
        const id = String(req.params.id ?? "").trim();
        sendOk(res, ctx.jobRunner.cancel(id));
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CleanupRelayApplyRequest;
        sendMutatedOk(res, ctx, applyCleanupPlan(ctx.db, body, nowFn));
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
        const ctx = resolveLiveContext(req);
        const id = String(req.params.id ?? "").trim();
        sendMutatedOk(res, ctx, undoCleanupBatch(ctx.db, id, nowFn));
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as BlocklistAddRequest;
        sendMutatedOk(res, ctx, addBlocklistEntry(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/blocklist/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "blocklist id");
        sendMutatedOk(res, ctx, removeBlocklistEntry(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/bulk-delete",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as BulkDeleteEntitiesRequest;
        sendMutatedOk(res, ctx, bulkDeleteLowMentionEntities(ctx.db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/merge",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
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
        sendMutatedOk(res, ctx, mergeEntities(ctx.db, sourceIds, targetId, nowFn));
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
      const ctx = resolveLiveContext(req);
      const body = (req.body ?? {}) as CreateEntityRequest;
      sendMutatedOk(res, ctx, createEntity(ctx.db, body, nowFn), 201);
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
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const body = (req.body ?? {}) as UpdateEntityRequest;
        sendMutatedOk(res, ctx, updateEntity(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        sendMutatedOk(res, ctx, deleteEntity(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/:id/scan",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        sendMutatedOk(res, ctx, scanEntityMentions(ctx.db, id, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/entities/:id/aliases",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const body = (req.body ?? {}) as { aliasText?: string };
        sendMutatedOk(
          res,
          ctx,
          addEntityAlias(ctx.db, id, body.aliasText ?? "", "manual", nowFn),
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/entities/:id/aliases/:aliasId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "entity id");
        const aliasId = parsePositiveIntParam(req.params.aliasId, "alias id");
        sendMutatedOk(res, ctx, removeEntityAlias(ctx.db, id, aliasId));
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
        const ctx = resolveLiveContext(req);
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        const body = (req.body ?? {}) as BulletEntityAttachRequest;
        sendMutatedOk(res, ctx, attachEntityToBullet(ctx.db, bulletId, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/bullets/:bulletId/entities/:entityId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        const entityId = parsePositiveIntParam(req.params.entityId, "entity id");
        sendMutatedOk(res, ctx, detachEntityFromBullet(ctx.db, bulletId, entityId));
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CreateLifeEventRequest;
        sendMutatedOk(res, ctx, createLifeEvent(ctx.db, body, nowFn), 201);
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
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as UpdateLifeEventRequest;
        sendMutatedOk(res, ctx, updateLifeEvent(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        sendMutatedOk(res, ctx, deleteLifeEvent(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/bullets",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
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
        sendMutatedOk(res, ctx, linkBulletToLifeEvent(ctx.db, id, bulletId, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/bullets/:bulletId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const bulletId = parsePositiveIntParam(req.params.bulletId, "bullet id");
        sendMutatedOk(res, ctx, unlinkBulletFromLifeEvent(ctx.db, id, bulletId));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/entities",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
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
        sendMutatedOk(res, ctx, linkEntityToLifeEvent(ctx.db, id, entityId, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/entities/:entityId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const entityId = parsePositiveIntParam(req.params.entityId, "entity id");
        sendMutatedOk(res, ctx, unlinkEntityFromLifeEvent(ctx.db, id, entityId));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/events/life/:id/aliases",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const body = (req.body ?? {}) as { aliasText?: string };
        sendMutatedOk(
          res,
          ctx,
          addLifeEventAlias(ctx.db, id, body.aliasText ?? "", nowFn),
          201,
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/events/life/:id/aliases/:aliasId",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "life event id");
        const aliasId = parsePositiveIntParam(req.params.aliasId, "alias id");
        sendMutatedOk(res, ctx, deleteLifeEventAlias(ctx.db, id, aliasId));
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
      const ctx = resolveLiveContext(req);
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
      sendMutatedOk(
        res,
        ctx,
        createOrGetWikiPage(ctx.db, targetType, targetId, nowFn, moodMode),
        201,
      );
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as WikiSettingsUpdateRequest;
        const customInstructions =
          typeof body.customInstructions === "string"
            ? setWikiCustomInstructions(ctx.db, body.customInstructions, nowFn)
            : getWikiCustomInstructions(ctx.db);
        const typography =
          body.typography && typeof body.typography === "object"
            ? setWikiTypographySettings(ctx.db, body.typography, nowFn)
            : getWikiTypographySettings(ctx.db);
        sendMutatedOk(res, ctx, { customInstructions, typography });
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
      const ctx = resolveLiveContext(req);
      const id = parsePositiveIntParam(req.params.id, "wiki page id");
      const body = (req.body ?? {}) as UpdateWikiPageRequest;
      const moodMode: MoodMode =
        firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
          ? "raw"
          : "adjusted";
      sendMutatedOk(res, ctx, updateWikiPage(ctx.db, id, body, nowFn, moodMode));
    } catch (err) {
      next(err);
    }
  });

  router.delete(
    "/wiki/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        sendMutatedOk(res, ctx, deleteWikiPage(ctx.db, id));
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
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "wiki page id");
        const revId = parsePositiveIntParam(req.params.revId, "revision id");
        const moodMode: MoodMode =
          firstQueryString(req.query.moodMode)?.trim().toLowerCase() === "raw"
            ? "raw"
            : "adjusted";
        sendMutatedOk(
          res,
          ctx,
          restoreWikiRevision(ctx.db, id, revId, nowFn, moodMode),
        );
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
        const result = await planRagQuery(targetDb, question, nowFn);
        sendOk(res, result);
      } catch (err) {
        next(err);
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
        const result = await generateRagPrompt(targetDb, {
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
        });
        sendOk(res, result);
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
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CreateRagPresetRequest;
        sendMutatedOk(res, ctx, createRagPreset(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/rag/presets/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "preset id");
        const body = (req.body ?? {}) as UpdateRagPresetRequest;
        sendMutatedOk(res, ctx, updateRagPreset(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/rag/presets/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "preset id");
        sendMutatedOk(res, ctx, deleteRagPreset(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  // -------------------------------------------------------------------------
  // Phase 6 — DeuxCer Tasks MVP (`/api/deuxcer/tasks/*`)
  // -------------------------------------------------------------------------

  // Register static sub-routes (/terms, /projects, /quick-capture, /reschedule-overdue)
  // BEFORE parameterized /tasks/:id routes so Express 5 never treats them as :id.

  router.get(
    "/tasks/terms",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const includeArchived =
          firstQueryString(req.query.includeArchived)?.toLowerCase() === "true";
        sendOk(res, { terms: listTaskTerms(targetDb, { includeArchived }) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/terms",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CreateTaskTermRequest;
        sendMutatedOk(res, ctx, createTaskTerm(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/tasks/terms/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "term id");
        const body = (req.body ?? {}) as UpdateTaskTermRequest;
        sendMutatedOk(res, ctx, updateTaskTerm(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/terms/:id/archive",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "term id");
        const body = (req.body ?? {}) as { archiveProjects?: boolean };
        sendMutatedOk(
          res,
          ctx,
          archiveTaskTerm(ctx.db, id, { archiveProjects: body.archiveProjects }, nowFn),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/tasks/terms/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "term id");
        sendMutatedOk(res, ctx, deleteTaskTerm(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/tasks/projects",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const termIdRaw = parseOptionalNumber(req.query.termId);
        const kind = firstQueryString(req.query.kind) as TaskProjectKind | undefined;
        const status = firstQueryString(req.query.status) as TaskProjectStatus | undefined;
        const includeArchived =
          firstQueryString(req.query.includeArchived)?.toLowerCase() === "true";
        const localToday = firstQueryString(req.query.localToday);
        sendOk(
          res,
          listTaskProjects(
            targetDb,
            {
              termId: termIdRaw !== undefined ? Math.trunc(termIdRaw) : undefined,
              kind: kind || undefined,
              status: status || undefined,
              includeArchived,
              localToday: localToday || undefined,
            },
            nowFn,
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/projects",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CreateTaskProjectRequest;
        sendMutatedOk(res, ctx, createTaskProject(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/tasks/projects/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "project id");
        const body = (req.body ?? {}) as UpdateTaskProjectRequest;
        sendMutatedOk(res, ctx, updateTaskProject(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/tasks/projects/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "project id");
        sendMutatedOk(res, ctx, deleteTaskProject(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/quick-capture",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as QuickCaptureTaskRequest;
        sendMutatedOk(res, ctx, quickCaptureTask(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/reschedule-overdue",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as RescheduleOverdueRequest;
        sendMutatedOk(res, ctx, rescheduleOverdueTasks(ctx.db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/batch",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as BatchTasksRequest;
        sendMutatedOk(res, ctx, batchUpdateTasks(ctx.db, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/batch-import-relay/generate",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as TaskBatchRelayGenerateRequest;
        sendOk(res, generateTaskBatchRelayPrompt(targetDb, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/batch-import-relay/preview",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const body = (req.body ?? {}) as TaskBatchRelayPreviewRequest;
        sendOk(res, previewTaskBatchRelayJson(targetDb, body));
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/tasks/batch-import-relay/batches",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const limitRaw = Number(firstQueryString(req.query.limit) ?? 20);
        sendOk(res, { batches: listTaskImportBatches(targetDb, limitRaw) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/batch-import-relay/apply",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as TaskBatchRelayApplyRequest;
        sendMutatedOk(res, ctx, applyTaskBatchRelay(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/batch-import-relay/batches/:id/undo",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = String(req.params.id ?? "").trim();
        sendMutatedOk(res, ctx, undoTaskImportBatch(ctx.db, id, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/import/notion/preview",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as NotionTaskImportRequest;
        const preview = await previewNotionUltimateTasksImport(ctx.db, body, {
          baseUrl: options.notionApiBaseUrl,
          fetchImpl: options.notionFetch,
          now: nowFn,
        });
        sendOk(res, preview);
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/import/notion/apply",
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as NotionTaskImportRequest;
        const result = await applyNotionUltimateTasksImport(ctx.db, body, {
          baseUrl: options.notionApiBaseUrl,
          fetchImpl: options.notionFetch,
          now: nowFn,
        });
        sendMutatedOk(res, ctx, result, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    "/tasks",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const targetDb = resolveDb(req);
        const view = (firstQueryString(req.query.view) as TaskViewKind | undefined) ?? "today";
        const todaySubtab = firstQueryString(req.query.todaySubtab) as TodaySubtab | undefined;
        const projRaw = firstQueryString(req.query.projectId);
        let projectId: number | "none" | undefined;
        if (projRaw === "none") {
          projectId = "none";
        } else if (projRaw && /^\d+$/.test(projRaw)) {
          projectId = Number(projRaw);
        }
        const priority = firstQueryString(req.query.priority) as TaskPriority | undefined;
        const taskType = firstQueryString(req.query.taskType) as TaskType | undefined;
        const dateFrom = firstQueryString(req.query.dateFrom);
        const dateTo = firstQueryString(req.query.dateTo);
        const q = firstQueryString(req.query.q);
        const localToday = firstQueryString(req.query.localToday);
        const completedDate = firstQueryString(req.query.completedDate);

        sendOk(
          res,
          listTasks(
            targetDb,
            {
              view,
              todaySubtab: todaySubtab || undefined,
              projectId,
              priority: priority || undefined,
              taskType: taskType || undefined,
              dateFrom: dateFrom || undefined,
              dateTo: dateTo || undefined,
              q: q || undefined,
              localToday: localToday || undefined,
              completedDate: completedDate || undefined,
            },
            nowFn,
          ),
        );
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const body = (req.body ?? {}) as CreateTaskRequest;
        sendMutatedOk(res, ctx, createTask(ctx.db, body, nowFn), 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    "/tasks/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "task id");
        const body = (req.body ?? {}) as UpdateTaskRequest;
        sendMutatedOk(res, ctx, updateTask(ctx.db, id, body, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.delete(
    "/tasks/:id",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "task id");
        sendMutatedOk(res, ctx, deleteTask(ctx.db, id));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/:id/complete",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "task id");
        const body = (req.body ?? {}) as { localToday?: string };
        sendMutatedOk(res, ctx, completeTask(ctx.db, id, body.localToday, nowFn));
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    "/tasks/:id/uncomplete",
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const ctx = resolveLiveContext(req);
        const id = parsePositiveIntParam(req.params.id, "task id");
        const body = (req.body ?? {}) as UncompleteTaskRequest;
        sendMutatedOk(res, ctx, uncompleteTask(ctx.db, id, body, nowFn));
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
      const { status, error } = toActionableError(err);
      res.status(status).json({ ok: false, error } satisfies ApiResult<never>);
    },
  );

  return router;
}
