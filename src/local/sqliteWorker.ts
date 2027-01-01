/// <reference lib="webworker" />

import sqlite3InitModule, {
  type Database,
  type SAHPoolUtil,
  type Sqlite3Static,
} from "@sqlite.org/sqlite-wasm";
import sqlite3WasmUrl from "@sqlite.org/sqlite-wasm/sqlite3.wasm?url";
import { HttpDomainError, makeBadRequestError, makeNotFoundError } from "../../shared/errors.js";
import type { SqlDb } from "../../shared/sqlDb.js";
import type {
  ActivitiesUpdateRequest,
  BatchTasksRequest,
  BlocklistAddRequest,
  BulkDeleteEntitiesRequest,
  BulletEntityAttachRequest,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupRelayApplyRequest,
  ConfigSourcesUpdateRequest,
  CreateEntityRequest,
  CreateLifeEventRequest,
  CreateRagPresetRequest,
  CreateTaskProjectRequest,
  CreateTaskRequest,
  CreateTaskTermRequest,
  CreateWikiPageRequest,
  DashboardQuery,
  EntityDirectoryQuery,
  ExplorerQuery,
  LifeEventCategory,
  MergeEntitiesRequest,
  MoodMode,
  MoodsUpdateRequest,
  ParsingRulesUpdateRequest,
  QuickCaptureTaskRequest,
  RagGenerateRequest,
  RescheduleOverdueRequest,
  TaskBatchRelayApplyRequest,
  TaskBatchRelayGenerateRequest,
  TaskBatchRelayPreviewRequest,
  TaskProjectKind,
  TaskProjectStatus,
  TasksListQuery,
  UncompleteTaskRequest,
  UpdateEntityRequest,
  UpdateLifeEventRequest,
  UpdateRagPresetRequest,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
  UpdateWikiPageRequest,
  UploadImportRequest,
  WikiHubQuery,
  WikiPromptRelayGenerateRequest,
  WikiSettingsUpdateRequest,
  WikiTargetType,
} from "../../shared/types.js";
import { buildDashboardResponse } from "../../server/src/analytics/aggregator.js";
import { applyMigrations } from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import {
  applyCleanupPlan,
  buildCleanupBatch,
  listCleanupBatches,
  previewCleanupPlan,
  undoCleanupBatch,
} from "../../server/src/entities/cleanupRelay.js";
import {
  ingestCsvText,
  reparseAllEntries,
} from "../../server/src/ingestion/ingestService.js";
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
} from "../../server/src/repositories/entitiesRepository.js";
import {
  getDayDetail,
  getHealthEntryCount,
  queryExplorer,
} from "../../server/src/repositories/entriesRepository.js";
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
} from "../../server/src/repositories/eventsRepository.js";
import {
  applyTaskBatchRelay,
  generateTaskBatchRelayPrompt,
  listTaskImportBatches,
  previewTaskBatchRelayJson,
  undoTaskImportBatch,
} from "../../server/src/tasks/batchImportRelay.js";
import { listImportRuns } from "../../server/src/repositories/importsRepository.js";
import {
  createRagPreset,
  deleteRagPreset,
  generateRagPrompt,
  listRagPresets,
  planRagQuery,
  sanitizeRagPlan,
  updateRagPreset,
} from "../../server/src/repositories/ragRepository.js";
import {
  buildConfigPublicState,
  listActivitiesWithStats,
  listHeaderRules,
  listMetricRules,
  listMoods,
  resetAllActivityOffsets,
  saveParsingRules,
  setStoredGdriveFolderUrl,
  updateActivityOffsets,
  upsertMoods,
} from "../../server/src/repositories/settingsRepository.js";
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
} from "../../server/src/repositories/wikiRepository.js";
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
} from "../../server/src/repositories/tasksRepository.js";
import { isSqliteHeader } from "./compression.js";
import { createWasmSqlDb } from "./wasmSqlDb.js";
import type {
  WorkerRequestMessage,
  WorkerResponseMessage,
  WorkerRpcMethod,
} from "./workerProtocol.js";

const PRIMARY_DB_PATH = "/deuxcer.db";
const PREV_DB_PATH = "/prev.db";
const REQUIRED_CORE_TABLES = [
  "schema_migrations",
  "app_settings",
  "moods",
  "journal_entries",
  "bullet_points",
] as const;

let sqlite3Instance: Sqlite3Static | null = null;
let poolUtil: SAHPoolUtil | null = null;
let oo1Db: Database | null = null;
let sqlDb: SqlDb | null = null;
let initialized = false;

function openPrimaryDb(): SqlDb {
  if (!sqlite3Instance || !poolUtil) {
    throw new Error("SQLite-WASM OPFS pool is not initialized.");
  }
  const db = new poolUtil.OpfsSAHPoolDb(PRIMARY_DB_PATH);
  const adapted = createWasmSqlDb(sqlite3Instance, db);
  adapted.exec("PRAGMA foreign_keys = ON;");
  applyMigrations(adapted);
  seedBuiltinDefaults(adapted);
  oo1Db = db;
  sqlDb = adapted;
  return adapted;
}

function closePrimaryDb(): void {
  if (oo1Db) {
    try {
      oo1Db.close();
    } catch {
      // Ignore close errors
    }
    oo1Db = null;
    sqlDb = null;
  }
}

async function initEngine(): Promise<{
  entryCount: number;
  hasPrevSnapshot: boolean;
}> {
  if (initialized && sqlDb) {
    return {
      entryCount: getHealthEntryCount(sqlDb),
      hasPrevSnapshot: hasPrevSnapshotFile(),
    };
  }

  const initWithOpts = sqlite3InitModule as unknown as (opts?: {
    locateFile?: (file: string) => string;
  }) => Promise<Sqlite3Static>;
  sqlite3Instance = await initWithOpts({
    locateFile: (file: string) =>
      file.endsWith(".wasm") ? sqlite3WasmUrl : file,
  });

  let lastErr: unknown = null;
  const retryDelays = [0, 80, 160, 260, 400, 600];
  for (let attempt = 0; attempt < retryDelays.length; attempt += 1) {
    const delay = retryDelays[attempt]!;
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    try {
      poolUtil = await sqlite3Instance.installOpfsSAHPoolVfs({
        name: "opfs-sahpool",
        directory: "/deuxcer-opfs",
        initialCapacity: 8,
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!poolUtil) {
    throw lastErr ?? new Error("Failed to install OPFS SAHPool VFS.");
  }
  await poolUtil.reserveMinimumCapacity(8);

  openPrimaryDb();
  initialized = true;
  return {
    entryCount: getHealthEntryCount(sqlDb!),
    hasPrevSnapshot: hasPrevSnapshotFile(),
  };
}

function requireDb(): SqlDb {
  if (!sqlDb || !oo1Db) {
    throw new HttpDomainError({
      code: "INTERNAL_ERROR",
      title: "Local database not ready",
      message: "The browser SQLite-WASM database is not initialized yet.",
      steps: ["Reload the page and try again."],
      httpStatusHint: 500,
    });
  }
  return sqlDb;
}

function hasPrevSnapshotFile(): boolean {
  if (!poolUtil) return false;
  try {
    return poolUtil.getFileNames().includes(PREV_DB_PATH);
  } catch {
    return false;
  }
}

function exportCleanPrimaryBytes(): Uint8Array {
  if (!sqlite3Instance || !oo1Db || !sqlDb) {
    throw new Error("Local database is not open.");
  }
  // Clear transient server job markers if present
  try {
    const hasJobs = sqlDb
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'background_jobs'",
      )
      .get();
    if (hasJobs) {
      sqlDb.exec("DELETE FROM background_jobs;");
    }
  } catch {
    // Non-fatal
  }
  const exported = sqlite3Instance.capi.sqlite3_js_db_export(oo1Db);
  // Copy into a standalone Uint8Array safe for postMessage transfer
  const copy = new Uint8Array(exported.byteLength);
  copy.set(exported);
  return copy;
}

async function savePrevSnapshotNow(): Promise<{ savedAt: string }> {
  if (!poolUtil || !oo1Db) {
    throw new Error("OPFS pool not initialized.");
  }
  const currentBytes = exportCleanPrimaryBytes();
  await poolUtil.reserveMinimumCapacity(8);
  await poolUtil.importDb(PREV_DB_PATH, currentBytes);
  return { savedAt: new Date().toISOString() };
}

async function importRawDbBytes(
  rawBytes: Uint8Array,
  options: { savePrevCopy?: boolean } = {},
): Promise<{
  entryCount: number;
  hasPrevSnapshot: boolean;
  prevSavedAt: string | null;
}> {
  if (!poolUtil || !sqlite3Instance) {
    throw new Error("OPFS pool not initialized.");
  }
  if (!rawBytes || rawBytes.byteLength === 0 || !isSqliteHeader(rawBytes)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid SQLite database file",
        "The file is not a valid SQLite 3 database (.db or .db.gz).",
        ["Select a valid DeuxCer .db or .db.gz backup file and try again."],
      ),
    );
  }

  let previousBytes: Uint8Array | null = null;
  let prevSavedAt: string | null = null;
  if (oo1Db) {
    try {
      previousBytes = exportCleanPrimaryBytes();
    } catch {
      previousBytes = null;
    }
  }

  await poolUtil.reserveMinimumCapacity(8);

  // Normalize WAL-mode header flags (bytes 18 & 19 = 0x02) to rollback journal
  // format (0x01) so raw .db backups taken from WAL-enabled Node SQLite open
  // and remain fully writable under opfs-sahpool (which has no shared-memory WAL).
  let importBytes = rawBytes;
  if (
    rawBytes.byteLength >= 100 &&
    (rawBytes[18] === 2 || rawBytes[19] === 2)
  ) {
    const copy = new Uint8Array(rawBytes.byteLength);
    copy.set(rawBytes);
    copy[18] = 1;
    copy[19] = 1;
    importBytes = copy;
  }

  closePrimaryDb();

  try {
    await poolUtil.importDb(PRIMARY_DB_PATH, importBytes);
    const db = openPrimaryDb();

    // Validate quick_check and required DeuxCer core tables
    const quick = db.prepare("PRAGMA quick_check;").get() as
      | { quick_check?: string }
      | undefined;
    if (quick?.quick_check !== "ok") {
      throw new HttpDomainError(
        makeBadRequestError(
          "SQLite integrity check failed",
          "The restored database failed PRAGMA quick_check.",
        ),
      );
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all() as Array<{ name: string }>;
    const tableSet = new Set(tables.map((t) => t.name));
    const missing = REQUIRED_CORE_TABLES.filter((t) => !tableSet.has(t));
    if (missing.length > 0) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Unrecognized DeuxCer backup schema",
          `The SQLite database is missing required tables: ${missing.join(", ")}.`,
        ),
      );
    }

    try {
      db.exec("PRAGMA journal_mode = DELETE;");
    } catch {
      // Non-fatal on VFS configurations that already enforce rollback journal mode
    }

    if (tableSet.has("background_jobs")) {
      db.exec("DELETE FROM background_jobs;");
    }

    // Only write rolling prev.db AFTER the incoming DB passes full validation
    // so a rejected/corrupt restore never clobbers an existing recovery snapshot.
    if (options.savePrevCopy && previousBytes && previousBytes.byteLength > 0) {
      await poolUtil.importDb(PREV_DB_PATH, previousBytes);
      prevSavedAt = new Date().toISOString();
    }

    return {
      entryCount: getHealthEntryCount(db),
      hasPrevSnapshot: hasPrevSnapshotFile(),
      prevSavedAt,
    };
  } catch (err) {
    // Roll back to previous OPFS bytes on validation error so local data is never corrupted
    closePrimaryDb();
    if (previousBytes && previousBytes.byteLength > 0) {
      try {
        await poolUtil.importDb(PRIMARY_DB_PATH, previousBytes);
        openPrimaryDb();
      } catch {
        // Ignore secondary rollback errors
      }
    }
    throw err;
  }
}

async function restorePrevSnapshotFile(): Promise<{
  entryCount: number;
  hasPrevSnapshot: boolean;
}> {
  if (!poolUtil || !hasPrevSnapshotFile()) {
    throw new HttpDomainError(
      makeNotFoundError(
        "No previous snapshot found",
        "There is no rolling local previous snapshot (prev.db) available yet.",
      ),
    );
  }
  const prevRaw = poolUtil.exportFile(PREV_DB_PATH);
  const prevCopy = new Uint8Array(prevRaw.byteLength);
  prevCopy.set(prevRaw);
  const res = await importRawDbBytes(prevCopy, { savePrevCopy: true });
  return {
    entryCount: res.entryCount,
    hasPrevSnapshot: res.hasPrevSnapshot,
  };
}

async function wipeAllFiles(): Promise<{ wiped: boolean }> {
  closePrimaryDb();
  if (poolUtil) {
    await poolUtil.wipeFiles();
    openPrimaryDb();
  }
  return { wiped: true };
}

async function handleRpc(
  method: WorkerRpcMethod,
  payload: unknown,
): Promise<unknown> {
  const p = (payload ?? {}) as Record<string, unknown>;

  switch (method) {
    case "init":
      return initEngine();

    case "getDbStats": {
      const db = requireDb();
      return {
        entryCount: getHealthEntryCount(db),
        hasPrevSnapshot: hasPrevSnapshotFile(),
      };
    }

    case "exportRawDb": {
      const bytes = exportCleanPrimaryBytes();
      const db = requireDb();
      return {
        bytes,
        entryCount: getHealthEntryCount(db),
      };
    }

    case "importRawDb": {
      const raw = p.bytes as Uint8Array;
      const savePrevCopy = Boolean(p.savePrevCopy);
      return importRawDbBytes(raw, { savePrevCopy });
    }

    case "savePrevSnapshot":
      return savePrevSnapshotNow();

    case "restorePrevSnapshot":
      return restorePrevSnapshotFile();

    case "hasPrevSnapshot":
      return { hasPrevSnapshot: hasPrevSnapshotFile() };

    case "wipeAll":
      return wipeAllFiles();

    // -----------------------------------------------------------------------
    // Analytics, Explorer & Day Reader
    // -----------------------------------------------------------------------

    case "dashboard": {
      const db = requireDb();
      const query = (p.query ?? {}) as DashboardQuery;
      return buildDashboardResponse(db, { ...query, mode: "live" }, new Date());
    }

    case "explorer": {
      const db = requireDb();
      const query = (p.query ?? {}) as ExplorerQuery;
      return queryExplorer(db, { ...query, mode: "live" });
    }

    case "dayDetail": {
      const db = requireDb();
      const date = String(p.date ?? "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid date format",
            `Expected YYYY-MM-DD date, received "${date}".`,
          ),
        );
      }
      return getDayDetail(db, date);
    }

    case "config": {
      const db = requireDb();
      return buildConfigPublicState(db, { isDemo: false });
    }

    case "updateConfigSources": {
      const db = requireDb();
      const patch = (p.patch ?? {}) as ConfigSourcesUpdateRequest;
      if (patch.gdriveFolderUrl !== undefined) {
        setStoredGdriveFolderUrl(db, patch.gdriveFolderUrl);
      }
      return buildConfigPublicState(db, { isDemo: false });
    }

    // -----------------------------------------------------------------------
    // Offline Manual Daylio CSV Upload & Reparse
    // -----------------------------------------------------------------------

    case "uploadCsv": {
      const db = requireDb();
      const input = (p.input ?? {}) as UploadImportRequest;
      const csvText = typeof input.csvText === "string" ? input.csvText : "";
      const filename =
        typeof input.filename === "string" && input.filename.trim()
          ? input.filename.trim()
          : "upload.csv";
      if (!csvText.trim()) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Empty CSV upload",
            "No CSV content was provided in the upload.",
          ),
        );
      }
      return ingestCsvText(db, {
        csvText,
        sourceType: "upload",
        sourceLabel: filename,
      });
    }

    case "reparse": {
      const db = requireDb();
      return reparseAllEntries(db);
    }

    case "importHistory": {
      const db = requireDb();
      const limit = Math.max(1, Math.min(100, Number(p.limit ?? 20)));
      return { runs: listImportRuns(db, limit) };
    }

    // -----------------------------------------------------------------------
    // Settings: Moods, Activities, Parsing Rules
    // -----------------------------------------------------------------------

    case "moods":
      return { moods: listMoods(requireDb()) };

    case "updateMoods": {
      const body = (p.body ?? {}) as MoodsUpdateRequest;
      return upsertMoods(requireDb(), body.moods);
    }

    case "activities": {
      const search = typeof p.search === "string" ? p.search : undefined;
      return { activities: listActivitiesWithStats(requireDb(), search) };
    }

    case "updateActivities": {
      const body = (p.body ?? {}) as ActivitiesUpdateRequest;
      if ("resetAll" in body && body.resetAll) {
        return { activities: resetAllActivityOffsets(requireDb()) };
      }
      const updates = "updates" in body ? body.updates : [];
      return { activities: updateActivityOffsets(requireDb(), updates) };
    }

    case "resetActivities":
      return { activities: resetAllActivityOffsets(requireDb()) };

    case "parsing": {
      const db = requireDb();
      return {
        headerRules: listHeaderRules(db),
        metricRules: listMetricRules(db),
      };
    }

    case "updateParsing": {
      const body = (p.body ?? {}) as ParsingRulesUpdateRequest;
      return saveParsingRules(requireDb(), body);
    }

    // -----------------------------------------------------------------------
    // Phase 2 — Entities, Aliases, Merge, Blocklist & Cleanup Relay
    // -----------------------------------------------------------------------

    case "entities": {
      const query = (p.query ?? {}) as EntityDirectoryQuery;
      return listEntities(requireDb(), { ...query, mode: "live" });
    }

    case "entityDetail": {
      const id = Number(p.id);
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      return getEntityDetail(requireDb(), id, moodMode);
    }

    case "createEntity":
      return createEntity(requireDb(), p.body as CreateEntityRequest);

    case "updateEntity":
      return updateEntity(requireDb(), Number(p.id), p.body as UpdateEntityRequest);

    case "deleteEntity":
      return deleteEntity(requireDb(), Number(p.id));

    case "scanEntity":
      return scanEntityMentions(requireDb(), Number(p.id));

    case "bulkDeleteEntities":
      return bulkDeleteLowMentionEntities(
        requireDb(),
        p.body as BulkDeleteEntitiesRequest,
      );

    case "addEntityAlias":
      return addEntityAlias(
        requireDb(),
        Number(p.entityId),
        String(p.aliasText ?? ""),
        "manual",
      );

    case "removeEntityAlias":
      return removeEntityAlias(
        requireDb(),
        Number(p.entityId),
        Number(p.aliasId),
      );

    case "mergeEntities": {
      const body = p.body as MergeEntitiesRequest;
      return mergeEntities(requireDb(), body.sourceIds, body.targetId);
    }

    case "blocklist":
      return { items: listBlocklist(requireDb()) };

    case "addBlocklist":
      return addBlocklistEntry(requireDb(), p.body as BlocklistAddRequest);

    case "removeBlocklist":
      return removeBlocklistEntry(requireDb(), Number(p.id));

    case "attachBulletEntity":
      return attachEntityToBullet(
        requireDb(),
        Number(p.bulletId),
        p.body as BulletEntityAttachRequest,
      );

    case "detachBulletEntity":
      return detachEntityFromBullet(
        requireDb(),
        Number(p.bulletId),
        Number(p.entityId),
      );

    case "cleanupBatch": {
      const opts = (p.options ?? {}) as {
        priorityTier?: CleanupPriorityTier;
        privacyMode?: CleanupPrivacyMode;
        limit?: number | "all";
      };
      return buildCleanupBatch(requireDb(), opts);
    }

    case "cleanupPreview":
      return previewCleanupPlan(requireDb(), String(p.rawJson ?? ""));

    case "cleanupApply":
      return applyCleanupPlan(requireDb(), p.body as CleanupRelayApplyRequest);

    case "cleanupBatches":
      return { batches: listCleanupBatches(requireDb(), Number(p.limit ?? 20)) };

    case "cleanupUndo":
      return undoCleanupBatch(requireDb(), String(p.batchId ?? ""));

    // -----------------------------------------------------------------------
    // Phase 2 — Daily Events & Curated Life Events
    // -----------------------------------------------------------------------

    case "dailyEvents": {
      const query = (p.query ?? {}) as {
        q?: string;
        dateFrom?: string;
        dateTo?: string;
        unpromotedOnly?: boolean;
        page?: number;
        pageSize?: number;
      };
      return listDailyEventBullets(requireDb(), query);
    }

    case "lifeEvents": {
      const query = (p.query ?? {}) as {
        q?: string;
        category?: LifeEventCategory;
        dateFrom?: string;
        dateTo?: string;
        moodMode?: MoodMode;
      };
      return listLifeEvents(requireDb(), query);
    }

    case "lifeEventDetail": {
      const id = Number(p.id);
      const opts = (p.options ?? {}) as {
        windowDays?: number;
        moodMode?: MoodMode;
      };
      return getLifeEventDetail(requireDb(), id, {
        windowDays: opts.windowDays ?? 14,
        moodMode: opts.moodMode ?? "adjusted",
      });
    }

    case "createLifeEvent":
      return createLifeEvent(requireDb(), p.body as CreateLifeEventRequest);

    case "updateLifeEvent":
      return updateLifeEvent(
        requireDb(),
        Number(p.id),
        p.body as UpdateLifeEventRequest,
      );

    case "deleteLifeEvent":
      return deleteLifeEvent(requireDb(), Number(p.id));

    case "linkBulletEvent":
      return linkBulletToLifeEvent(
        requireDb(),
        Number(p.lifeEventId),
        Number(p.bulletId),
      );

    case "unlinkBulletEvent":
      return unlinkBulletFromLifeEvent(
        requireDb(),
        Number(p.lifeEventId),
        Number(p.bulletId),
      );

    case "linkEntityEvent":
      return linkEntityToLifeEvent(
        requireDb(),
        Number(p.lifeEventId),
        Number(p.entityId),
      );

    case "unlinkEntityEvent":
      return unlinkEntityFromLifeEvent(
        requireDb(),
        Number(p.lifeEventId),
        Number(p.entityId),
      );

    case "addEventAlias":
      return addLifeEventAlias(
        requireDb(),
        Number(p.lifeEventId),
        String(p.aliasText ?? ""),
      );

    case "deleteEventAlias":
      return deleteLifeEventAlias(
        requireDb(),
        Number(p.lifeEventId),
        Number(p.aliasId),
      );

    // -----------------------------------------------------------------------
    // Phase 3 — Personal Wiki
    // -----------------------------------------------------------------------

    case "wikiHub": {
      const query = (p.query ?? {}) as WikiHubQuery;
      return listWikiPages(requireDb(), { ...query, mode: "live" });
    }

    case "createWikiPage": {
      const body = p.body as CreateWikiPageRequest;
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      return createOrGetWikiPage(
        requireDb(),
        body.targetType,
        body.targetId,
        () => new Date(),
        moodMode,
      );
    }

    case "wikiPageDetail": {
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      return getWikiPageDetail(requireDb(), Number(p.pageId), moodMode);
    }

    case "wikiPageByTarget": {
      const targetType = p.targetType as WikiTargetType;
      const targetId = Number(p.targetId);
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      return getWikiPageByTarget(
        requireDb(),
        targetType,
        targetId,
        moodMode,
      );
    }

    case "updateWikiPage": {
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      updateWikiPage(
        requireDb(),
        Number(p.pageId),
        p.body as UpdateWikiPageRequest,
      );
      return getWikiPageDetail(requireDb(), Number(p.pageId), moodMode);
    }

    case "deleteWikiPage":
      return deleteWikiPage(requireDb(), Number(p.pageId));

    case "wikiRevisions":
      return {
        revisions: listWikiRevisions(
          requireDb(),
          Number(p.pageId),
          Number(p.limit ?? 30),
        ),
      };

    case "restoreWikiRevision": {
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      restoreWikiRevision(requireDb(), Number(p.pageId), Number(p.revId));
      return getWikiPageDetail(requireDb(), Number(p.pageId), moodMode);
    }

    case "wikiLinkSuggestions":
      return {
        items: listWikiLinkSuggestions(
          requireDb(),
          String(p.q ?? ""),
          Number(p.limit ?? 15),
        ),
      };

    case "wikiSettings": {
      const db = requireDb();
      return {
        customInstructions: getWikiCustomInstructions(db),
        typography: getWikiTypographySettings(db),
      };
    }

    case "updateWikiSettings": {
      const db = requireDb();
      const body = (p.body ?? {}) as WikiSettingsUpdateRequest;
      if (typeof body.customInstructions === "string") {
        setWikiCustomInstructions(db, body.customInstructions);
      }
      if (body.typography) {
        setWikiTypographySettings(db, body.typography);
      }
      return {
        customInstructions: getWikiCustomInstructions(db),
        typography: getWikiTypographySettings(db),
      };
    }

    case "wikiRelayGenerate": {
      const moodMode = (p.moodMode as MoodMode) ?? "adjusted";
      return generateWikiPromptRelay(
        requireDb(),
        Number(p.pageId),
        (p.body ?? {}) as WikiPromptRelayGenerateRequest,
        moodMode,
      );
    }

    case "wikiRelayPreview":
      return previewWikiPromptRelay(
        requireDb(),
        Number(p.pageId),
        String(p.rawJson ?? ""),
      );

    // -----------------------------------------------------------------------
    // Phase 4 — Glass-Box RAG (Offline Keyword + Synced Vectors)
    // -----------------------------------------------------------------------

    case "ragPlan":
      return planRagQuery(requireDb(), String(p.question ?? ""));

    case "ragGenerate": {
      const body = (p.body ?? {}) as Partial<RagGenerateRequest>;
      return generateRagPrompt(requireDb(), {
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
        moodMode: body.moodMode === "raw" ? "raw" : "adjusted",
      });
    }

    case "ragPresets":
      return { presets: listRagPresets(requireDb()) };

    case "createRagPreset":
      return createRagPreset(requireDb(), p.body as CreateRagPresetRequest);

    case "updateRagPreset":
      return updateRagPreset(
        requireDb(),
        Number(p.id),
        p.body as UpdateRagPresetRequest,
      );

    case "deleteRagPreset":
      return deleteRagPreset(requireDb(), Number(p.id));

    // -----------------------------------------------------------------------
    // Phase 6 — DeuxCer Tasks MVP (100% offline-first OPFS)
    // -----------------------------------------------------------------------

    case "taskTerms":
      return {
        terms: listTaskTerms(requireDb(), {
          includeArchived: Boolean(p.includeArchived),
        }),
      };

    case "createTaskTerm":
      return createTaskTerm(requireDb(), p.body as CreateTaskTermRequest);

    case "updateTaskTerm":
      return updateTaskTerm(
        requireDb(),
        Number(p.id),
        p.body as UpdateTaskTermRequest,
      );

    case "archiveTaskTerm":
      return archiveTaskTerm(requireDb(), Number(p.id), {
        archiveProjects:
          p.archiveProjects === undefined ? true : Boolean(p.archiveProjects),
      });

    case "deleteTaskTerm":
      return deleteTaskTerm(requireDb(), Number(p.id));

    case "taskProjects":
      return listTaskProjects(requireDb(), {
        termId:
          typeof p.termId === "number" && Number.isFinite(p.termId)
            ? p.termId
            : undefined,
        kind: p.kind as TaskProjectKind | undefined,
        status: p.status as TaskProjectStatus | undefined,
        includeArchived: Boolean(p.includeArchived),
        localToday: typeof p.localToday === "string" ? p.localToday : undefined,
      });

    case "createTaskProject":
      return createTaskProject(requireDb(), p.body as CreateTaskProjectRequest);

    case "updateTaskProject":
      return updateTaskProject(
        requireDb(),
        Number(p.id),
        p.body as UpdateTaskProjectRequest,
      );

    case "deleteTaskProject":
      return deleteTaskProject(requireDb(), Number(p.id));

    case "tasksList":
      return listTasks(requireDb(), (p.query ?? {}) as TasksListQuery);

    case "createTask":
      return createTask(requireDb(), p.body as CreateTaskRequest);

    case "quickCaptureTask":
      return quickCaptureTask(requireDb(), p.body as QuickCaptureTaskRequest);

    case "updateTask":
      return updateTask(
        requireDb(),
        Number(p.id),
        p.body as UpdateTaskRequest,
      );

    case "deleteTask":
      return deleteTask(requireDb(), Number(p.id));

    case "completeTask":
      return completeTask(
        requireDb(),
        Number(p.id),
        typeof p.localToday === "string" ? p.localToday : undefined,
      );

    case "uncompleteTask":
      return uncompleteTask(
        requireDb(),
        Number(p.id),
        (p.body ?? {}) as UncompleteTaskRequest,
      );

    case "rescheduleOverdueTasks":
      return rescheduleOverdueTasks(
        requireDb(),
        p.body as RescheduleOverdueRequest,
      );

    case "batchUpdateTasks":
      return batchUpdateTasks(requireDb(), p.body as BatchTasksRequest);

    case "taskRelayGenerate":
      return generateTaskBatchRelayPrompt(
        requireDb(),
        p.body as TaskBatchRelayGenerateRequest,
      );

    case "taskRelayPreview":
      return previewTaskBatchRelayJson(
        requireDb(),
        p.body as TaskBatchRelayPreviewRequest,
      );

    case "taskRelayApply":
      return applyTaskBatchRelay(
        requireDb(),
        p.body as TaskBatchRelayApplyRequest,
      );

    case "taskRelayBatches":
      return {
        batches: listTaskImportBatches(
          requireDb(),
          typeof p.limit === "number" ? p.limit : 20,
        ),
      };

    case "taskRelayUndo":
      return undoTaskImportBatch(requireDb(), String(p.batchId ?? ""));

    default:
      throw new HttpDomainError(
        makeBadRequestError(
          "Unknown local worker method",
          `Method "${String(method)}" is not supported by the local SQLite-WASM worker.`,
        ),
      );
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequestMessage>) => {
  const { id, method, payload } = event.data;
  try {
    const data = await handleRpc(method, payload);
    const response: WorkerResponseMessage = { id, ok: true, data };
    if (
      method === "exportRawDb" &&
      data &&
      typeof data === "object" &&
      "bytes" in data &&
      (data as { bytes: unknown }).bytes instanceof Uint8Array
    ) {
      const buf = (data as { bytes: Uint8Array }).bytes.buffer;
      self.postMessage(response, [buf]);
    } else {
      self.postMessage(response);
    }
  } catch (err) {
    if (err instanceof HttpDomainError) {
      const response: WorkerResponseMessage = {
        id,
        ok: false,
        error: err.actionable,
      };
      self.postMessage(response);
      return;
    }
    const response: WorkerResponseMessage = {
      id,
      ok: false,
      error: {
        code: "INTERNAL_ERROR",
        title: "Local database error",
        message:
          err instanceof Error
            ? err.message
            : "An unexpected error occurred in the local SQLite-WASM worker.",
        steps: ["Retry the action or reload the page."],
        httpStatusHint: 500,
      },
    };
    self.postMessage(response);
  }
};
