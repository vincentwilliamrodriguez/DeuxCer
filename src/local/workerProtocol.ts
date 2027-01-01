/**
 * Typed RPC protocol between main thread (`localEngine.ts`) and dedicated
 * SQLite-WASM Web Worker (`sqliteWorker.ts`).
 */

import type { ActionableError } from "../../shared/types.js";

export type WorkerRpcMethod =
  // Lifecycle & OPFS storage management
  | "init"
  | "getDbStats"
  | "exportRawDb"
  | "importRawDb"
  | "savePrevSnapshot"
  | "restorePrevSnapshot"
  | "hasPrevSnapshot"
  | "wipeAll"
  // Analytics, Explorer & Day Reader
  | "dashboard"
  | "explorer"
  | "dayDetail"
  | "config"
  | "updateConfigSources"
  // Imports & Reparse (offline CSV upload + reparse)
  | "uploadCsv"
  | "reparse"
  | "importHistory"
  // Settings: Moods, Activities, Parsing Rules
  | "moods"
  | "updateMoods"
  | "activities"
  | "updateActivities"
  | "resetActivities"
  | "parsing"
  | "updateParsing"
  // Phase 2 — Entities, Aliases, Merge, Blocklist, Bullet Tagging & Cleanup Relay
  | "entities"
  | "entityDetail"
  | "createEntity"
  | "updateEntity"
  | "deleteEntity"
  | "scanEntity"
  | "bulkDeleteEntities"
  | "addEntityAlias"
  | "removeEntityAlias"
  | "mergeEntities"
  | "blocklist"
  | "addBlocklist"
  | "removeBlocklist"
  | "attachBulletEntity"
  | "detachBulletEntity"
  | "cleanupBatch"
  | "cleanupPreview"
  | "cleanupApply"
  | "cleanupBatches"
  | "cleanupUndo"
  // Phase 2 — Daily Events & Curated Life Events
  | "dailyEvents"
  | "lifeEvents"
  | "lifeEventDetail"
  | "createLifeEvent"
  | "updateLifeEvent"
  | "deleteLifeEvent"
  | "linkBulletEvent"
  | "unlinkBulletEvent"
  | "linkEntityEvent"
  | "unlinkEntityEvent"
  | "addEventAlias"
  | "deleteEventAlias"
  // Phase 3 — Personal Wiki
  | "wikiHub"
  | "createWikiPage"
  | "wikiPageDetail"
  | "wikiPageByTarget"
  | "updateWikiPage"
  | "deleteWikiPage"
  | "wikiRevisions"
  | "restoreWikiRevision"
  | "wikiLinkSuggestions"
  | "wikiSettings"
  | "updateWikiSettings"
  | "wikiRelayGenerate"
  | "wikiRelayPreview"
  // Phase 4 — Glass-Box RAG (Offline keyword + synced vectors)
  | "ragPlan"
  | "ragGenerate"
  | "ragPresets"
  | "createRagPreset"
  | "updateRagPreset"
  | "deleteRagPreset"
  // Phase 6 — DeuxCer Tasks MVP (100% offline-first)
  | "taskTerms"
  | "createTaskTerm"
  | "updateTaskTerm"
  | "archiveTaskTerm"
  | "deleteTaskTerm"
  | "taskProjects"
  | "createTaskProject"
  | "updateTaskProject"
  | "deleteTaskProject"
  | "tasksList"
  | "createTask"
  | "quickCaptureTask"
  | "updateTask"
  | "deleteTask"
  | "completeTask"
  | "uncompleteTask"
  | "rescheduleOverdueTasks"
  | "batchUpdateTasks"
  // Phase 7 — AI Batch Import & Pacing Prompt Relay (100% offline-first)
  | "taskRelayGenerate"
  | "taskRelayPreview"
  | "taskRelayApply"
  | "taskRelayBatches"
  | "taskRelayUndo";

export interface WorkerRequestMessage {
  id: number;
  method: WorkerRpcMethod;
  payload?: unknown;
}

export type WorkerResponseMessage =
  | { id: number; ok: true; data: unknown }
  | { id: number; ok: false; error: ActionableError };
