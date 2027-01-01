import type {
  ActionableError,
  ActivitiesResponse,
  ActivitiesUpdateRequest,
  ApiResult,
  ArchiveTaskTermResponse,
  AuthMeResponse,
  BackgroundJobRecord,
  BatchTasksRequest,
  BatchTasksResponse,
  BlocklistAddRequest,
  BulkDeleteEntitiesRequest,
  BulkDeleteEntitiesResponse,
  BulletEntityAttachRequest,
  BulletEntityTag,
  CleanupBatchRecord,
  CleanupBatchUndoResponse,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupRelayApplyRequest,
  CleanupRelayApplyResponse,
  CleanupRelayBatchResponse,
  CleanupRelayPreviewResponse,
  CloudSyncActionResponse,
  CloudSyncState,
  CompleteTaskResponse,
  ConfigPublicState,
  ConfigSourcesUpdateRequest,
  ConfigSourceTestRequest,
  ConfigSourceTestResponse,
  CreateEntityRequest,
  CreateLifeEventRequest,
  CreateRagPresetRequest,
  CreateTaskProjectRequest,
  CreateTaskRequest,
  CreateTaskTermRequest,
  CreateWikiPageRequest,
  DailyEventsStreamResponse,
  DashboardQuery,
  DashboardResponse,
  DataMode,
  DayDetailResponse,
  EntityAliasRecord,
  EntityBlocklistRecord,
  EntityDetailResponse,
  EntityDirectoryQuery,
  EntityDirectoryResponse,
  EntityScanResult,
  ExplorerQuery,
  ExplorerResponse,
  HealthResponse,
  ImportHistoryResponse,
  ImportRunRecord,
  LifeEventAliasRecord,
  LifeEventCategory,
  LifeEventDetailResponse,
  LifeEventSummaryRecord,
  LocalHandoffResponse,
  MergeEntitiesRequest,
  MoodMode,
  MoodsResponse,
  MoodsUpdateRequest,
  MoodsUpdateResponse,
  NerJobRequest,
  NotionTaskImportPreview,
  NotionTaskImportRequest,
  NotionTaskImportResult,
  ParsingRulesResponse,
  ParsingRulesUpdateRequest,
  QuickCaptureTaskRequest,
  QuickCaptureTaskResponse,
  RagGenerateRequest,
  RagPlanResponse,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  RescheduleOverdueRequest,
  RescheduleOverdueResponse,
  SyncSource,
  TaskBatchRelayApplyRequest,
  TaskBatchRelayApplyResponse,
  TaskBatchRelayGenerateRequest,
  TaskBatchRelayGenerateResponse,
  TaskBatchRelayPreviewRequest,
  TaskBatchRelayPreviewResponse,
  TaskBatchRelayUndoResponse,
  TaskImportBatchRecord,
  TaskProjectKind,
  TaskProjectStatus,
  TaskProjectsListResponse,
  TaskProjectSummaryRecord,
  TaskRecord,
  TasksListQuery,
  TasksListResponse,
  TaskTermRecord,
  UncompleteTaskRequest,
  UncompleteTaskResponse,
  UpdateEntityRequest,
  UpdateLifeEventRequest,
  UpdateRagPresetRequest,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
  UpdateWikiPageRequest,
  UploadImportRequest,
  WikiByTargetResponse,
  WikiHubQuery,
  WikiHubResponse,
  WikiLinkSuggestionsResponse,
  WikiPageDetailResponse,
  WikiPromptRelayGenerateRequest,
  WikiPromptRelayGenerateResponse,
  WikiPromptRelayPreviewResponse,
  WikiRevisionsResponse,
  WikiSettingsResponse,
  WikiSettingsUpdateRequest,
  WikiTargetType,
} from "../../shared/types.js";
import { localEngine } from "../local/localEngine.js";
import type { WorkerRpcMethod } from "../local/workerProtocol.js";

const API_BASE = "/api/deuxcer";

// Tracks server-side heavy jobs (`ner_extract`) that need an OPFS pull upon completion.
// Runs a lightweight background poller per job so closing Settings/Ask/Entities modals mid-job
// still pulls the updated server snapshot back into OPFS automatically.
const pendingHeavyJobIds = new Set<string>();
const heavyJobPollTimers = new Map<string, ReturnType<typeof setTimeout>>();

function clearHeavyJobPoller(jobId: string): void {
  const timer = heavyJobPollTimers.get(jobId);
  if (timer !== undefined) {
    clearTimeout(timer);
    heavyJobPollTimers.delete(jobId);
  }
}

async function finalizeHeavyJob(
  jobId: string,
  status: BackgroundJobRecord["status"],
): Promise<void> {
  if (!pendingHeavyJobIds.has(jobId)) return;
  pendingHeavyJobIds.delete(jobId);
  clearHeavyJobPoller(jobId);
  if (status === "completed" && localEngine.isLocalPrimaryActive()) {
    await localEngine.pullAfterHeavyAction().catch(() => {});
  }
}

function trackPendingHeavyJob(job: BackgroundJobRecord): void {
  if (!localEngine.isLocalPrimaryActive()) return;
  if (
    job.status === "completed" ||
    job.status === "failed" ||
    job.status === "cancelled"
  ) {
    return;
  }
  pendingHeavyJobIds.add(job.id);
  clearHeavyJobPoller(job.id);

  let polls = 0;
  const maxPolls = 600; // ~10 minutes ceiling
  const scheduleNext = () => {
    if (!pendingHeavyJobIds.has(job.id) || polls >= maxPolls) {
      clearHeavyJobPoller(job.id);
      return;
    }
    const timer = setTimeout(async () => {
      heavyJobPollTimers.delete(job.id);
      if (!pendingHeavyJobIds.has(job.id)) return;
      polls += 1;
      if (!localEngine.getStatus().isOnline) {
        scheduleNext();
        return;
      }
      try {
        const latest = await requestEnvelope<BackgroundJobRecord>(
          `${API_BASE}/jobs/${encodeURIComponent(job.id)}?mode=live`,
        );
        if (
          latest.status === "completed" ||
          latest.status === "failed" ||
          latest.status === "cancelled"
        ) {
          await finalizeHeavyJob(job.id, latest.status);
          return;
        }
      } catch {
        // Retry on transient error until maxPolls
      }
      scheduleNext();
    }, 1000);
    heavyJobPollTimers.set(job.id, timer);
  };
  scheduleNext();
}

export class ApiClientError extends Error {
  readonly code: string;
  readonly title: string;
  readonly steps: string[];
  readonly httpStatus: number;
  readonly details?: string;

  constructor(err: ActionableError, status: number) {
    super(err.message);
    this.name = "ApiClientError";
    this.code = err.code;
    this.title = err.title;
    this.steps = err.steps ?? [];
    this.httpStatus = status;
    this.details = err.details;
  }
}

function buildNetworkError(err: unknown): ApiClientError {
  const message =
    err instanceof Error ? err.message : "Unable to reach the DeuxCer server.";
  return new ApiClientError(
    {
      code: "NETWORK_ERROR",
      title: "Server unreachable",
      message,
      steps: [
        "Confirm the DeuxCer backend is running on port 3458.",
        "Check your network or Vite proxy settings and retry.",
      ],
      httpStatusHint: 0,
    },
    0,
  );
}

function toApiClientError(err: unknown): ApiClientError {
  if (err instanceof ApiClientError) return err;
  if (err && typeof err === "object" && "code" in err && "title" in err) {
    const actionable = err as ActionableError;
    return new ApiClientError(actionable, actionable.httpStatusHint ?? 400);
  }
  return new ApiClientError(
    {
      code: "INTERNAL_ERROR",
      title: "Local database error",
      message: err instanceof Error ? err.message : String(err),
      steps: ["Reload the page and try again."],
      httpStatusHint: 500,
    },
    500,
  );
}

async function shouldUseLocalLive(mode: DataMode = "live"): Promise<boolean> {
  if (mode === "demo") return false;
  await localEngine.waitForBootstrap();
  return localEngine.isLocalPrimaryActive();
}

function useLocalLive(mode: DataMode = "live"): boolean {
  return mode !== "demo" && localEngine.isLocalPrimaryActive();
}

async function runLocalRpc<T>(
  method: WorkerRpcMethod,
  payload?: unknown,
  options: { isMutation?: boolean } = {},
): Promise<T> {
  try {
    return await localEngine.executeRpc<T>(method, payload, options);
  } catch (err) {
    throw toApiClientError(err);
  }
}

async function requestEnvelope<T>(
  url: string,
  init?: RequestInit,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: "same-origin",
      ...init,
      headers: {
        ...(init?.body && !(init.body instanceof FormData)
          ? { "Content-Type": "application/json" }
          : {}),
        ...init?.headers,
      },
    });
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err && typeof err === "object" && (err as { name?: string }).name === "AbortError")
    ) {
      throw err;
    }
    throw buildNetworkError(err);
  }

  let payload: ApiResult<T> | null = null;
  try {
    payload = (await response.json()) as ApiResult<T>;
  } catch {
    throw new ApiClientError(
      {
        code: "INVALID_RESPONSE",
        title: "Unexpected server response",
        message: `HTTP ${response.status} returned a non-JSON response.`,
        steps: [
          "Verify the DeuxCer API server is running and returning valid JSON.",
          "Inspect the server terminal output for details.",
        ],
        httpStatusHint: response.status,
      },
      response.status,
    );
  }

  if (!payload || typeof payload !== "object" || !("ok" in payload)) {
    throw new ApiClientError(
      {
        code: "INVALID_RESPONSE",
        title: "Malformed API envelope",
        message: `HTTP ${response.status} did not match the expected ApiResult shape.`,
        steps: ["Restart the DeuxCer server and retry."],
        httpStatusHint: response.status,
      },
      response.status,
    );
  }

  if (!payload.ok) {
    throw new ApiClientError(payload.error, response.status);
  }

  return payload.data;
}

function appendIfDefined(
  params: URLSearchParams,
  key: string,
  value: string | number | undefined | null,
) {
  if (value === undefined || value === null || value === "") return;
  params.set(key, String(value));
}

// ---------------------------------------------------------------------------
// Health & Config
// ---------------------------------------------------------------------------

export async function fetchHealth(): Promise<HealthResponse> {
  let response: Response;
  try {
    response = await fetch("/api/health", { credentials: "same-origin" });
  } catch (err) {
    if (
      (err instanceof DOMException && err.name === "AbortError") ||
      (err && typeof err === "object" && (err as { name?: string }).name === "AbortError")
    ) {
      throw err;
    }
    throw buildNetworkError(err);
  }
  const data = (await response.json()) as HealthResponse;
  if (!response.ok || !data?.ok) {
    throw new ApiClientError(
      {
        code: "HEALTH_FAILED",
        title: "Health check failed",
        message: `GET /api/health returned HTTP ${response.status}.`,
        steps: ["Check that the DeuxCer backend process is running."],
        httpStatusHint: response.status,
      },
      response.status,
    );
  }
  return data;
}

export async function fetchConfig(mode: DataMode = "live"): Promise<ConfigPublicState> {
  if (await shouldUseLocalLive(mode)) {
    return runLocalRpc<ConfigPublicState>("config");
  }
  const params = new URLSearchParams();
  if (mode === "demo") params.set("mode", "demo");
  const qs = params.toString();
  return requestEnvelope<ConfigPublicState>(`${API_BASE}/config${qs ? `?${qs}` : ""}`);
}

export function updateConfigSources(
  patch: ConfigSourcesUpdateRequest,
): Promise<ConfigPublicState> {
  if (useLocalLive("live")) {
    return runLocalRpc<ConfigPublicState>(
      "updateConfigSources",
      { patch },
      { isMutation: true },
    );
  }
  return requestEnvelope<ConfigPublicState>(`${API_BASE}/config/sources`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export async function testConfigSource(
  body: ConfigSourceTestRequest,
  mode: DataMode = "live",
): Promise<ConfigSourceTestResponse> {
  if (mode === "live" && localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.flushBeforeHeavyAction("Testing Google Drive CSV folder");
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<ConfigSourceTestResponse>(
    `${API_BASE}/config/sources/test${qs}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

// ---------------------------------------------------------------------------
// Dashboard, Explorer & Day Reader
// ---------------------------------------------------------------------------

export async function fetchDashboard(
  query: DashboardQuery = {},
  signal?: AbortSignal,
): Promise<DashboardResponse> {
  if (await shouldUseLocalLive(query.mode ?? "live")) {
    return runLocalRpc<DashboardResponse>("dashboard", {
      query: {
        ...query,
        tzOffsetMinutes: query.tzOffsetMinutes ?? new Date().getTimezoneOffset(),
      },
    });
  }

  const params = new URLSearchParams();
  appendIfDefined(params, "range", query.range);
  appendIfDefined(params, "dateFrom", query.dateFrom);
  appendIfDefined(params, "dateTo", query.dateTo);
  appendIfDefined(params, "granularity", query.granularity);
  appendIfDefined(params, "moodMode", query.moodMode);
  appendIfDefined(params, "moodScore", query.moodScore);
  appendIfDefined(params, "moodName", query.moodName);
  if (query.activityIds && query.activityIds.length > 0) {
    params.set("activityIds", query.activityIds.join(","));
  }
  if (query.scaleFilters && query.scaleFilters.length > 0) {
    params.set("scaleFilters", JSON.stringify(query.scaleFilters));
  }
  appendIfDefined(params, "q", query.q);
  if (query.bulletTypes && query.bulletTypes.length > 0) {
    params.set("bulletTypes", query.bulletTypes.join(","));
  }
  appendIfDefined(params, "scaleName", query.scaleName);
  appendIfDefined(params, "scaleMin", query.scaleMin);
  appendIfDefined(params, "scaleMax", query.scaleMax);
  appendIfDefined(params, "singleDate", query.singleDate);
  appendIfDefined(params, "minSample", query.minSample);
  appendIfDefined(params, "mode", query.mode);
  const tzOffset = query.tzOffsetMinutes ?? new Date().getTimezoneOffset();
  params.set("tzOffsetMinutes", String(tzOffset));

  const qs = params.toString();
  return requestEnvelope<DashboardResponse>(
    `${API_BASE}/dashboard${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export async function fetchExplorer(
  query: ExplorerQuery = {},
  signal?: AbortSignal,
): Promise<ExplorerResponse> {
  if (await shouldUseLocalLive(query.mode ?? "live")) {
    return runLocalRpc<ExplorerResponse>("explorer", { query });
  }

  const params = new URLSearchParams();
  appendIfDefined(params, "q", query.q);
  if (query.bulletTypes && query.bulletTypes.length > 0) {
    params.set("bulletTypes", query.bulletTypes.join(","));
  }
  appendIfDefined(params, "dateFrom", query.dateFrom);
  appendIfDefined(params, "dateTo", query.dateTo);
  appendIfDefined(params, "singleDate", query.singleDate);
  appendIfDefined(params, "moodScore", query.moodScore);
  appendIfDefined(params, "moodName", query.moodName);
  if (query.activityIds && query.activityIds.length > 0) {
    params.set("activityIds", query.activityIds.join(","));
  }
  appendIfDefined(params, "scaleName", query.scaleName);
  appendIfDefined(params, "scaleMin", query.scaleMin);
  appendIfDefined(params, "scaleMax", query.scaleMax);
  appendIfDefined(params, "moodMode", query.moodMode);
  appendIfDefined(params, "mode", query.mode);
  appendIfDefined(params, "page", query.page);
  appendIfDefined(params, "pageSize", query.pageSize);

  const qs = params.toString();
  return requestEnvelope<ExplorerResponse>(
    `${API_BASE}/explorer${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export function fetchDayDetail(
  date: string,
  mode: DataMode = "live",
): Promise<DayDetailResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<DayDetailResponse>("dayDetail", { date });
  }
  const params = new URLSearchParams({ mode });
  return requestEnvelope<DayDetailResponse>(
    `${API_BASE}/days/${encodeURIComponent(date)}?${params.toString()}`,
  );
}

// ---------------------------------------------------------------------------
// Imports & Sync
// ---------------------------------------------------------------------------

export async function uploadCsvImport(
  input: UploadImportRequest | File,
): Promise<ImportRunRecord> {
  if (await shouldUseLocalLive("live")) {
    const normalized: UploadImportRequest =
      input instanceof File
        ? { filename: input.name, csvText: await input.text() }
        : input;
    return runLocalRpc<ImportRunRecord>(
      "uploadCsv",
      { input: normalized },
      { isMutation: true },
    );
  }

  if (input instanceof File) {
    const form = new FormData();
    form.append("file", input, input.name);
    return requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/upload`, {
      method: "POST",
      body: form,
    });
  }
  return requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/upload`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function triggerSyncImport(
  source: SyncSource = "gdrive",
): Promise<ImportRunRecord> {
  // Online Heavy-Action Bridge: flush OPFS -> Railway fetches Drive CSV -> pull updated .db.gz into OPFS
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.flushBeforeHeavyAction("Syncing Daylio Drive folder");
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  const run = await requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/sync`, {
    method: "POST",
    body: JSON.stringify({ source }),
  });
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.pullAfterHeavyAction();
    } catch {
      // Non-fatal; next focus/sync will reconcile
    }
  }
  return run;
}

// ---------------------------------------------------------------------------
// Phase 5 — Google OAuth Authentication & Cloud Sync (Drive appDataFolder)
// ---------------------------------------------------------------------------

export function fetchAuthMe(): Promise<AuthMeResponse> {
  return requestEnvelope<AuthMeResponse>("/api/auth/me");
}

export async function logoutApi(): Promise<{ loggedOut: boolean }> {
  const res = await requestEnvelope<{ loggedOut: boolean }>("/api/auth/logout", {
    method: "POST",
    body: JSON.stringify({}),
  });
  await localEngine.onSignOutClearLocal();
  return res;
}

export function createLocalHandoffApi(): Promise<LocalHandoffResponse> {
  return requestEnvelope<LocalHandoffResponse>("/api/auth/local-handoff", {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function getGoogleSignInUrl(
  returnTo = "/?mode=live",
  reauth = false,
): string {
  const params = new URLSearchParams({ returnTo });
  if (reauth) params.set("reauth", "1");
  return `/api/auth/google/start?${params.toString()}`;
}

export function fetchCloudSyncStatus(): Promise<CloudSyncState> {
  return requestEnvelope<CloudSyncState>(`${API_BASE}/cloud-sync/status`);
}

export async function pushCloudBackupApi(
  force = false,
): Promise<CloudSyncActionResponse> {
  if (localEngine.isLocalPrimaryActive()) {
    const st = localEngine.getStatus();
    if (!st.isOnline) {
      throw toApiClientError({
        code: "SOURCE_UNREACHABLE",
        title: "Offline — Cloud backup unavailable",
        message: "Your edits are safely saved locally in OPFS and will sync automatically when you reconnect.",
        steps: ["Reconnect to the internet to push to Google Drive."],
        httpStatusHint: 503,
      } satisfies ActionableError);
    }
    if (st.dirty) {
      await localEngine.syncNow({ trigger: "manual", forcePush: force });
    }
  }
  return requestEnvelope<CloudSyncActionResponse>(`${API_BASE}/cloud-sync/push`, {
    method: "POST",
    body: JSON.stringify({ force }),
  });
}

export async function pullCloudBackupApi(
  force = false,
): Promise<CloudSyncActionResponse> {
  const res = await requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/pull`,
    {
      method: "POST",
      body: JSON.stringify({ force }),
    },
  );
  if (localEngine.isLocalPrimaryActive() && res.syncState.status !== "conflict") {
    try {
      await localEngine.pullSnapshotFromServer({ saveLocalPrev: true });
    } catch {
      // Non-fatal
    }
  }
  return res;
}

export async function resolveCloudSyncConflictApi(
  resolution: "keep_local" | "use_cloud",
): Promise<CloudSyncActionResponse> {
  if (resolution === "keep_local" && localEngine.isLocalPrimaryActive()) {
    const st = localEngine.getStatus();
    if (st.dirty) {
      await localEngine.syncNow({ trigger: "manual", forcePush: true });
    }
  }
  const res = await requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/resolve`,
    {
      method: "POST",
      body: JSON.stringify({ resolution }),
    },
  );
  if (resolution === "use_cloud" && localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.pullSnapshotFromServer({ saveLocalPrev: true });
    } catch {
      // Non-fatal
    }
  }
  return res;
}

export function getCloudBackupDownloadUrl(): string {
  return `${API_BASE}/cloud-sync/export`;
}

/**
 * Downloads a `.db.gz` backup directly from OPFS (works 100% offline!) when
 * the local SQLite-WASM engine is active, or falls back to the server endpoint.
 */
export async function downloadLocalOrServerBackupGz(): Promise<void> {
  if (localEngine.isLocalPrimaryActive()) {
    try {
      const { blob, filename } = await localEngine.exportLocalBackupGz();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return;
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  window.location.assign(getCloudBackupDownloadUrl());
}

export async function restoreCloudBackupFileApi(
  file: File,
): Promise<CloudSyncActionResponse> {
  if (localEngine.isLocalPrimaryActive()) {
    try {
      const restored = await localEngine.restoreLocalBackupFile(file);
      const st = localEngine.getStatus();
      return {
        action: "restore_upload",
        importedEntries: restored.entryCount,
        message: restored.message,
        syncState: {
          status: st.isOnline ? "dirty" : "dirty",
          enabled: true,
          dirty: true,
          pendingChanges: true,
          lastSyncedAt: st.lastSyncedAt,
          lastPulledAt: st.lastSyncedAt,
          lastPushedAt: st.lastSyncedAt,
          localRevision: st.baseRemoteRevision + 1,
          remoteRevision: st.baseRemoteRevision || null,
          remoteModifiedAt: st.lastSyncedAt,
          remoteSizeBytes: null,
          conflict: null,
          lastError: null,
        },
      };
    } catch (err) {
      throw toApiClientError(err);
    }
  }

  const form = new FormData();
  form.append("file", file, file.name);
  return requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/restore`,
    {
      method: "POST",
      body: form,
    },
  );
}

export async function recoverPreviousSnapshotApi(): Promise<{
  entryCount: number;
  source: "opfs" | "cloud";
  message: string;
}> {
  try {
    return await localEngine.recoverPreviousSnapshot();
  } catch (err) {
    throw toApiClientError(err);
  }
}

export async function claimLegacyLocalDbApi(): Promise<CloudSyncActionResponse> {
  const res = await requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/claim-legacy`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.pullAfterHeavyAction();
    } catch {
      // Non-fatal
    }
  }
  return res;
}

export function triggerReparse(): Promise<ImportRunRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<ImportRunRecord>("reparse", undefined, {
      isMutation: true,
    });
  }
  return requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/reparse`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function fetchImportHistory(
  limit = 20,
  mode: DataMode = "live",
): Promise<ImportHistoryResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<ImportHistoryResponse>("importHistory", { limit });
  }
  const params = new URLSearchParams({ limit: String(limit) });
  if (mode === "demo") params.set("mode", "demo");
  return requestEnvelope<ImportHistoryResponse>(
    `${API_BASE}/imports/history?${params.toString()}`,
  );
}

// ---------------------------------------------------------------------------
// Settings: Moods, Activities & Parsing Rules
// ---------------------------------------------------------------------------

export function fetchMoods(mode: DataMode = "live"): Promise<MoodsResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<MoodsResponse>("moods");
  }
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<MoodsResponse>(`${API_BASE}/settings/moods${qs}`);
}

export function updateMoods(
  body: MoodsUpdateRequest,
): Promise<MoodsUpdateResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<MoodsUpdateResponse>(
      "updateMoods",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<MoodsUpdateResponse>(`${API_BASE}/settings/moods`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function fetchActivities(
  search?: string,
  mode: DataMode = "live",
): Promise<ActivitiesResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<ActivitiesResponse>("activities", { search });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "search", search);
  if (mode === "demo") params.set("mode", "demo");
  const qs = params.toString();
  return requestEnvelope<ActivitiesResponse>(
    `${API_BASE}/settings/activities${qs ? `?${qs}` : ""}`,
  );
}

export function updateActivityOffsets(
  updates: Array<{ id: number; moodOffset: number }>,
): Promise<ActivitiesResponse> {
  const body: ActivitiesUpdateRequest = { updates };
  if (useLocalLive("live")) {
    return runLocalRpc<ActivitiesResponse>(
      "updateActivities",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<ActivitiesResponse>(`${API_BASE}/settings/activities`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function resetAllActivityOffsets(): Promise<ActivitiesResponse> {
  const body: ActivitiesUpdateRequest = { resetAll: true };
  if (useLocalLive("live")) {
    return runLocalRpc<ActivitiesResponse>(
      "resetActivities",
      undefined,
      { isMutation: true },
    );
  }
  return requestEnvelope<ActivitiesResponse>(`${API_BASE}/settings/activities`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function fetchParsingSettings(
  mode: DataMode = "live",
): Promise<ParsingRulesResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<ParsingRulesResponse>("parsing");
  }
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<ParsingRulesResponse>(`${API_BASE}/settings/parsing${qs}`);
}

export function updateParsingSettings(
  body: ParsingRulesUpdateRequest,
): Promise<ParsingRulesResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<ParsingRulesResponse>(
      "updateParsing",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<ParsingRulesResponse>(`${API_BASE}/settings/parsing`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// Phase 2 — Background Jobs (NER — Online Heavy-Action Bridge)
// ---------------------------------------------------------------------------

export async function startNerJob(
  body: NerJobRequest = {},
): Promise<BackgroundJobRecord> {
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.flushBeforeHeavyAction("Neural NER extraction");
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  const job = await requestEnvelope<BackgroundJobRecord>(`${API_BASE}/jobs/ner`, {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (localEngine.isLocalPrimaryActive()) {
    if (job.status === "completed") {
      await localEngine.pullAfterHeavyAction().catch(() => {});
    } else {
      trackPendingHeavyJob(job);
    }
  }
  return job;
}

export async function fetchJobs(
  limit = 20,
  mode: DataMode = "live",
): Promise<{ jobs: BackgroundJobRecord[] }> {
  if (mode === "live" && !localEngine.getStatus().isOnline) {
    return { jobs: [] };
  }
  const params = new URLSearchParams({ limit: String(limit), mode });
  return requestEnvelope<{ jobs: BackgroundJobRecord[] }>(
    `${API_BASE}/jobs?${params.toString()}`,
  );
}

export async function fetchJobStatus(
  jobId: string,
  mode: DataMode = "live",
): Promise<BackgroundJobRecord> {
  const params = new URLSearchParams({ mode });
  const job = await requestEnvelope<BackgroundJobRecord>(
    `${API_BASE}/jobs/${encodeURIComponent(jobId)}?${params.toString()}`,
  );
  if (
    mode === "live" &&
    localEngine.isLocalPrimaryActive() &&
    pendingHeavyJobIds.has(jobId) &&
    (job.status === "completed" ||
      job.status === "failed" ||
      job.status === "cancelled")
  ) {
    await finalizeHeavyJob(jobId, job.status);
  }
  return job;
}

export function cancelJob(jobId: string): Promise<BackgroundJobRecord> {
  pendingHeavyJobIds.delete(jobId);
  clearHeavyJobPoller(jobId);
  return requestEnvelope<BackgroundJobRecord>(
    `${API_BASE}/jobs/${encodeURIComponent(jobId)}/cancel`,
    { method: "POST" },
  );
}

// ---------------------------------------------------------------------------
// Phase 2 — Entities, Aliases, Merge, Blocklist & Manual Bullet Tagging
// ---------------------------------------------------------------------------

export function fetchEntities(
  query: EntityDirectoryQuery = {},
  signal?: AbortSignal,
): Promise<EntityDirectoryResponse> {
  if (useLocalLive(query.mode ?? "live")) {
    return runLocalRpc<EntityDirectoryResponse>("entities", { query });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "q", query.q);
  appendIfDefined(params, "entityType", query.entityType);
  appendIfDefined(params, "reviewStatus", query.reviewStatus);
  appendIfDefined(params, "sortBy", query.sortBy);
  appendIfDefined(params, "moodMode", query.moodMode);
  appendIfDefined(params, "mode", query.mode);
  const qs = params.toString();
  return requestEnvelope<EntityDirectoryResponse>(
    `${API_BASE}/entities${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export function fetchEntityDetail(
  id: number,
  moodMode: MoodMode = "adjusted",
  mode: DataMode = "live",
): Promise<EntityDetailResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<EntityDetailResponse>("entityDetail", { id, moodMode });
  }
  const params = new URLSearchParams({ moodMode, mode });
  return requestEnvelope<EntityDetailResponse>(
    `${API_BASE}/entities/${id}?${params.toString()}`,
  );
}

export function createEntityApi(
  body: CreateEntityRequest,
): Promise<EntityDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<EntityDetailResponse>(
      "createEntity",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateEntityApi(
  id: number,
  body: UpdateEntityRequest,
): Promise<EntityDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<EntityDetailResponse>(
      "updateEntity",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function deleteEntityApi(id: number): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteEntity",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(`${API_BASE}/entities/${id}`, {
    method: "DELETE",
  });
}

export function scanEntityMentionsApi(id: number): Promise<EntityScanResult> {
  if (useLocalLive("live")) {
    return runLocalRpc<EntityScanResult>(
      "scanEntity",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<EntityScanResult>(`${API_BASE}/entities/${id}/scan`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function bulkDeleteEntitiesApi(
  body: BulkDeleteEntitiesRequest,
): Promise<BulkDeleteEntitiesResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<BulkDeleteEntitiesResponse>(
      "bulkDeleteEntities",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<BulkDeleteEntitiesResponse>(
    `${API_BASE}/entities/bulk-delete`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function addEntityAliasApi(
  entityId: number,
  aliasText: string,
): Promise<EntityAliasRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<EntityAliasRecord>(
      "addEntityAlias",
      { entityId, aliasText },
      { isMutation: true },
    );
  }
  return requestEnvelope<EntityAliasRecord>(
    `${API_BASE}/entities/${entityId}/aliases`,
    {
      method: "POST",
      body: JSON.stringify({ aliasText }),
    },
  );
}

export function removeEntityAliasApi(
  entityId: number,
  aliasId: number,
): Promise<{ deletedAliasId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedAliasId: number }>(
      "removeEntityAlias",
      { entityId, aliasId },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedAliasId: number }>(
    `${API_BASE}/entities/${entityId}/aliases/${aliasId}`,
    { method: "DELETE" },
  );
}

export function mergeEntitiesApi(
  body: MergeEntitiesRequest,
): Promise<EntityDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<EntityDetailResponse>(
      "mergeEntities",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities/merge`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchEntityBlocklist(
  mode: DataMode = "live",
): Promise<{ items: EntityBlocklistRecord[] }> {
  if (useLocalLive(mode)) {
    return runLocalRpc<{ items: EntityBlocklistRecord[] }>("blocklist");
  }
  const params = new URLSearchParams({ mode });
  return requestEnvelope<{ items: EntityBlocklistRecord[] }>(
    `${API_BASE}/entities/blocklist?${params.toString()}`,
  );
}

export function addEntityBlocklistApi(
  body: BlocklistAddRequest,
): Promise<{ entry: EntityBlocklistRecord; deletedEntityId: number | null }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{
      entry: EntityBlocklistRecord;
      deletedEntityId: number | null;
    }>("addBlocklist", { body }, { isMutation: true });
  }
  return requestEnvelope<{
    entry: EntityBlocklistRecord;
    deletedEntityId: number | null;
  }>(`${API_BASE}/entities/blocklist`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function removeEntityBlocklistApi(
  id: number,
): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "removeBlocklist",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/entities/blocklist/${id}`,
    { method: "DELETE" },
  );
}

export function attachBulletEntityApi(
  bulletId: number,
  body: BulletEntityAttachRequest,
): Promise<{ bulletId: number; mentions: BulletEntityTag[] }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ bulletId: number; mentions: BulletEntityTag[] }>(
      "attachBulletEntity",
      { bulletId, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ bulletId: number; mentions: BulletEntityTag[] }>(
    `${API_BASE}/bullets/${bulletId}/entities`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function detachBulletEntityApi(
  bulletId: number,
  entityId: number,
): Promise<{ bulletId: number; mentions: BulletEntityTag[] }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ bulletId: number; mentions: BulletEntityTag[] }>(
      "detachBulletEntity",
      { bulletId, entityId },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ bulletId: number; mentions: BulletEntityTag[] }>(
    `${API_BASE}/bullets/${bulletId}/entities/${entityId}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// Phase 2 — Entity Cleanup Prompt Relay
// ---------------------------------------------------------------------------

export function fetchCleanupRelayBatch(options: {
  priorityTier?: CleanupPriorityTier;
  privacyMode?: CleanupPrivacyMode;
  limit?: number | "all";
  mode?: DataMode;
} = {}): Promise<CleanupRelayBatchResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<CleanupRelayBatchResponse>("cleanupBatch", { options });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "priorityTier", options.priorityTier);
  appendIfDefined(params, "privacyMode", options.privacyMode);
  appendIfDefined(params, "limit", options.limit);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<CleanupRelayBatchResponse>(
    `${API_BASE}/entities/cleanup-relay/batch${qs ? `?${qs}` : ""}`,
  );
}

export function previewCleanupRelayPlan(
  rawJson: string,
  mode: DataMode = "live",
): Promise<CleanupRelayPreviewResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<CleanupRelayPreviewResponse>("cleanupPreview", {
      rawJson,
    });
  }
  const params = new URLSearchParams({ mode });
  return requestEnvelope<CleanupRelayPreviewResponse>(
    `${API_BASE}/entities/cleanup-relay/preview?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify({ rawJson }),
    },
  );
}

export function applyCleanupRelayPlan(
  body: CleanupRelayApplyRequest,
): Promise<CleanupRelayApplyResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<CleanupRelayApplyResponse>(
      "cleanupApply",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<CleanupRelayApplyResponse>(
    `${API_BASE}/entities/cleanup-relay/apply`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function fetchCleanupBatches(
  limit = 20,
  mode: DataMode = "live",
): Promise<{ batches: CleanupBatchRecord[] }> {
  if (useLocalLive(mode)) {
    return runLocalRpc<{ batches: CleanupBatchRecord[] }>("cleanupBatches", {
      limit,
    });
  }
  const params = new URLSearchParams({ limit: String(limit), mode });
  return requestEnvelope<{ batches: CleanupBatchRecord[] }>(
    `${API_BASE}/entities/cleanup-relay/batches?${params.toString()}`,
  );
}

export function undoCleanupBatchApi(
  batchId: string,
): Promise<CleanupBatchUndoResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<CleanupBatchUndoResponse>(
      "cleanupUndo",
      { batchId },
      { isMutation: true },
    );
  }
  return requestEnvelope<CleanupBatchUndoResponse>(
    `${API_BASE}/entities/cleanup-relay/batches/${encodeURIComponent(batchId)}/undo`,
    { method: "POST" },
  );
}

// ---------------------------------------------------------------------------
// Phase 2 — Daily Event Stream & Curated Life Events
// ---------------------------------------------------------------------------

export function fetchDailyEventsStream(
  query: {
    q?: string;
    dateFrom?: string;
    dateTo?: string;
    unpromotedOnly?: boolean;
    page?: number;
    pageSize?: number;
    mode?: DataMode;
  } = {},
  signal?: AbortSignal,
): Promise<DailyEventsStreamResponse> {
  if (useLocalLive(query.mode ?? "live")) {
    return runLocalRpc<DailyEventsStreamResponse>("dailyEvents", { query });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "q", query.q);
  appendIfDefined(params, "dateFrom", query.dateFrom);
  appendIfDefined(params, "dateTo", query.dateTo);
  if (query.unpromotedOnly) params.set("unpromotedOnly", "true");
  appendIfDefined(params, "page", query.page);
  appendIfDefined(params, "pageSize", query.pageSize);
  appendIfDefined(params, "mode", query.mode);
  const qs = params.toString();
  return requestEnvelope<DailyEventsStreamResponse>(
    `${API_BASE}/events/daily${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export function fetchLifeEvents(
  query: {
    q?: string;
    category?: LifeEventCategory;
    dateFrom?: string;
    dateTo?: string;
    moodMode?: MoodMode;
    mode?: DataMode;
  } = {},
  signal?: AbortSignal,
): Promise<{ total: number; items: LifeEventSummaryRecord[] }> {
  if (useLocalLive(query.mode ?? "live")) {
    return runLocalRpc<{ total: number; items: LifeEventSummaryRecord[] }>(
      "lifeEvents",
      { query },
    );
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "q", query.q);
  appendIfDefined(params, "category", query.category);
  appendIfDefined(params, "dateFrom", query.dateFrom);
  appendIfDefined(params, "dateTo", query.dateTo);
  appendIfDefined(params, "moodMode", query.moodMode);
  appendIfDefined(params, "mode", query.mode);
  const qs = params.toString();
  return requestEnvelope<{ total: number; items: LifeEventSummaryRecord[] }>(
    `${API_BASE}/events/life${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export function fetchLifeEventDetail(
  id: number,
  options: { windowDays?: number; moodMode?: MoodMode; mode?: DataMode } = {},
): Promise<LifeEventDetailResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<LifeEventDetailResponse>("lifeEventDetail", {
      id,
      options,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "windowDays", options.windowDays);
  appendIfDefined(params, "moodMode", options.moodMode);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${id}${qs ? `?${qs}` : ""}`,
  );
}

export function createLifeEventApi(
  body: CreateLifeEventRequest,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "createLifeEvent",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(`${API_BASE}/events/life`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateLifeEventApi(
  id: number,
  body: UpdateLifeEventRequest,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "updateLifeEvent",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function deleteLifeEventApi(id: number): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteLifeEvent",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/events/life/${id}`,
    { method: "DELETE" },
  );
}

export function linkBulletToLifeEventApi(
  lifeEventId: number,
  bulletId: number,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "linkBulletEvent",
      { lifeEventId, bulletId },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/bullets`,
    {
      method: "POST",
      body: JSON.stringify({ bulletId }),
    },
  );
}

export function unlinkBulletFromLifeEventApi(
  lifeEventId: number,
  bulletId: number,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "unlinkBulletEvent",
      { lifeEventId, bulletId },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/bullets/${bulletId}`,
    { method: "DELETE" },
  );
}

export function linkEntityToLifeEventApi(
  lifeEventId: number,
  entityId: number,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "linkEntityEvent",
      { lifeEventId, entityId },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/entities`,
    {
      method: "POST",
      body: JSON.stringify({ entityId }),
    },
  );
}

export function unlinkEntityFromLifeEventApi(
  lifeEventId: number,
  entityId: number,
): Promise<LifeEventDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventDetailResponse>(
      "unlinkEntityEvent",
      { lifeEventId, entityId },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/entities/${entityId}`,
    { method: "DELETE" },
  );
}

export function addLifeEventAliasApi(
  lifeEventId: number,
  aliasText: string,
): Promise<LifeEventAliasRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<LifeEventAliasRecord>(
      "addEventAlias",
      { lifeEventId, aliasText },
      { isMutation: true },
    );
  }
  return requestEnvelope<LifeEventAliasRecord>(
    `${API_BASE}/events/life/${lifeEventId}/aliases`,
    {
      method: "POST",
      body: JSON.stringify({ aliasText }),
    },
  );
}

export function deleteLifeEventAliasApi(
  lifeEventId: number,
  aliasId: number,
): Promise<{ deletedAliasId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedAliasId: number }>(
      "deleteEventAlias",
      { lifeEventId, aliasId },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedAliasId: number }>(
    `${API_BASE}/events/life/${lifeEventId}/aliases/${aliasId}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// Phase 3 — Personal Wiki API (`/api/deuxcer/wiki/*`)
// ---------------------------------------------------------------------------

export function fetchWikiHub(
  query: WikiHubQuery = {},
  signal?: AbortSignal,
): Promise<WikiHubResponse> {
  if (useLocalLive(query.mode ?? "live")) {
    return runLocalRpc<WikiHubResponse>("wikiHub", { query });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "q", query.q);
  appendIfDefined(params, "targetType", query.targetType);
  appendIfDefined(params, "entityType", query.entityType);
  appendIfDefined(params, "category", query.category);
  if (query.staleOnly) params.set("staleOnly", "true");
  appendIfDefined(params, "sortBy", query.sortBy);
  appendIfDefined(params, "mode", query.mode);
  const qs = params.toString();
  return requestEnvelope<WikiHubResponse>(
    `${API_BASE}/wiki${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export function createWikiPageApi(
  body: CreateWikiPageRequest,
  moodMode: MoodMode = "adjusted",
): Promise<WikiPageDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<WikiPageDetailResponse>(
      "createWikiPage",
      { body, moodMode },
      { isMutation: true },
    );
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", moodMode);
  return requestEnvelope<WikiPageDetailResponse>(
    `${API_BASE}/wiki?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function fetchWikiPageDetail(
  pageId: number,
  options: { moodMode?: MoodMode; mode?: DataMode } = {},
  signal?: AbortSignal,
): Promise<WikiPageDetailResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<WikiPageDetailResponse>("wikiPageDetail", {
      pageId,
      moodMode: options.moodMode,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", options.moodMode);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<WikiPageDetailResponse>(
    `${API_BASE}/wiki/${pageId}${qs ? `?${qs}` : ""}`,
    { signal },
  );
}

export function fetchWikiPageByTarget(
  targetType: WikiTargetType,
  targetId: number,
  options: { moodMode?: MoodMode; mode?: DataMode } = {},
): Promise<WikiByTargetResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<WikiByTargetResponse>("wikiPageByTarget", {
      targetType,
      targetId,
      moodMode: options.moodMode,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", options.moodMode);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<WikiByTargetResponse>(
    `${API_BASE}/wiki/by-target/${targetType}/${targetId}${qs ? `?${qs}` : ""}`,
  );
}

export function updateWikiPageApi(
  pageId: number,
  body: UpdateWikiPageRequest,
  moodMode: MoodMode = "adjusted",
): Promise<WikiPageDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<WikiPageDetailResponse>(
      "updateWikiPage",
      { pageId, body, moodMode },
      { isMutation: true },
    );
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", moodMode);
  return requestEnvelope<WikiPageDetailResponse>(
    `${API_BASE}/wiki/${pageId}?${params.toString()}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function deleteWikiPageApi(
  pageId: number,
): Promise<{ deletedPageId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedPageId: number }>(
      "deleteWikiPage",
      { pageId },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedPageId: number }>(
    `${API_BASE}/wiki/${pageId}`,
    { method: "DELETE" },
  );
}

export function fetchWikiRevisions(
  pageId: number,
  options: { limit?: number; mode?: DataMode } = {},
): Promise<WikiRevisionsResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<WikiRevisionsResponse>("wikiRevisions", {
      pageId,
      limit: options.limit,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "limit", options.limit);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<WikiRevisionsResponse>(
    `${API_BASE}/wiki/${pageId}/revisions${qs ? `?${qs}` : ""}`,
  );
}

export function restoreWikiRevisionApi(
  pageId: number,
  revId: number,
  moodMode: MoodMode = "adjusted",
): Promise<WikiPageDetailResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<WikiPageDetailResponse>(
      "restoreWikiRevision",
      { pageId, revId, moodMode },
      { isMutation: true },
    );
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", moodMode);
  return requestEnvelope<WikiPageDetailResponse>(
    `${API_BASE}/wiki/${pageId}/revisions/${revId}/restore?${params.toString()}`,
    { method: "POST" },
  );
}

export function fetchWikiLinkSuggestions(
  q: string,
  options: { limit?: number; mode?: DataMode } = {},
): Promise<WikiLinkSuggestionsResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<WikiLinkSuggestionsResponse>("wikiLinkSuggestions", {
      q,
      limit: options.limit ?? 15,
    });
  }
  const params = new URLSearchParams();
  params.set("q", q);
  appendIfDefined(params, "limit", options.limit ?? 15);
  appendIfDefined(params, "mode", options.mode);
  return requestEnvelope<WikiLinkSuggestionsResponse>(
    `${API_BASE}/wiki/link-suggestions?${params.toString()}`,
  );
}

export function fetchWikiSettings(
  mode: DataMode = "live",
): Promise<WikiSettingsResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<WikiSettingsResponse>("wikiSettings");
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<WikiSettingsResponse>(
    `${API_BASE}/wiki/settings?${params.toString()}`,
  );
}

export function updateWikiSettingsApi(
  input: string | WikiSettingsUpdateRequest,
): Promise<WikiSettingsResponse> {
  const body: WikiSettingsUpdateRequest =
    typeof input === "string" ? { customInstructions: input } : input;
  if (useLocalLive("live")) {
    return runLocalRpc<WikiSettingsResponse>(
      "updateWikiSettings",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<WikiSettingsResponse>(`${API_BASE}/wiki/settings`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function generateWikiPromptRelayApi(
  pageId: number,
  body: WikiPromptRelayGenerateRequest,
  options: { moodMode?: MoodMode; mode?: DataMode } = {},
): Promise<WikiPromptRelayGenerateResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<WikiPromptRelayGenerateResponse>("wikiRelayGenerate", {
      pageId,
      body,
      moodMode: options.moodMode,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "moodMode", options.moodMode);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<WikiPromptRelayGenerateResponse>(
    `${API_BASE}/wiki/${pageId}/prompt-relay/generate${qs ? `?${qs}` : ""}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function previewWikiPromptRelayApi(
  pageId: number,
  rawJson: string,
  mode: DataMode = "live",
): Promise<WikiPromptRelayPreviewResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<WikiPromptRelayPreviewResponse>("wikiRelayPreview", {
      pageId,
      rawJson,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<WikiPromptRelayPreviewResponse>(
    `${API_BASE}/wiki/${pageId}/prompt-relay/preview?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify({ rawJson }),
    },
  );
}

// ---------------------------------------------------------------------------
// Phase 4 — Glass-Box RAG Prompt Generator API (`/api/deuxcer/rag/*`)
// ---------------------------------------------------------------------------

export function planRagQueryApi(
  question: string,
  mode: DataMode = "live",
  signal?: AbortSignal,
): Promise<RagPlanResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<RagPlanResponse>("ragPlan", { question });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<RagPlanResponse>(
    `${API_BASE}/rag/plan?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify({ question }),
      signal,
    },
  );
}

export function generateRagPromptApi(
  body: RagGenerateRequest,
  mode: DataMode = "live",
  signal?: AbortSignal,
): Promise<RagPromptGenerateResponse> {
  if (useLocalLive(mode)) {
    return runLocalRpc<RagPromptGenerateResponse>("ragGenerate", { body });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<RagPromptGenerateResponse>(
    `${API_BASE}/rag/generate?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    },
  );
}

export function fetchRagPresets(
  mode: DataMode = "live",
): Promise<{ presets: RagQueryPresetRecord[] }> {
  if (useLocalLive(mode)) {
    return runLocalRpc<{ presets: RagQueryPresetRecord[] }>("ragPresets");
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<{ presets: RagQueryPresetRecord[] }>(
    `${API_BASE}/rag/presets?${params.toString()}`,
  );
}

export function createRagPresetApi(
  body: CreateRagPresetRequest,
): Promise<RagQueryPresetRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<RagQueryPresetRecord>(
      "createRagPreset",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<RagQueryPresetRecord>(`${API_BASE}/rag/presets`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateRagPresetApi(
  id: number,
  body: UpdateRagPresetRequest,
): Promise<RagQueryPresetRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<RagQueryPresetRecord>(
      "updateRagPreset",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<RagQueryPresetRecord>(
    `${API_BASE}/rag/presets/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function deleteRagPresetApi(
  id: number,
): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteRagPreset",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/rag/presets/${id}`,
    { method: "DELETE" },
  );
}

// ---------------------------------------------------------------------------
// Phase 6 — DeuxCer Tasks MVP API (`/api/deuxcer/tasks/*`)
// ---------------------------------------------------------------------------

export function fetchTaskTerms(
  options: { includeArchived?: boolean; mode?: DataMode } = {},
): Promise<{ terms: TaskTermRecord[] }> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<{ terms: TaskTermRecord[] }>("taskTerms", {
      includeArchived: options.includeArchived,
    });
  }
  const params = new URLSearchParams();
  if (options.includeArchived) params.set("includeArchived", "true");
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<{ terms: TaskTermRecord[] }>(
    `${API_BASE}/tasks/terms${qs ? `?${qs}` : ""}`,
  );
}

export function createTaskTermApi(
  body: CreateTaskTermRequest,
): Promise<TaskTermRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskTermRecord>(
      "createTaskTerm",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskTermRecord>(`${API_BASE}/tasks/terms`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateTaskTermApi(
  id: number,
  body: UpdateTaskTermRequest,
): Promise<TaskTermRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskTermRecord>(
      "updateTaskTerm",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskTermRecord>(`${API_BASE}/tasks/terms/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function archiveTaskTermApi(
  id: number,
  options: { archiveProjects?: boolean } = {},
): Promise<ArchiveTaskTermResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<ArchiveTaskTermResponse>(
      "archiveTaskTerm",
      { id, archiveProjects: options.archiveProjects },
      { isMutation: true },
    );
  }
  return requestEnvelope<ArchiveTaskTermResponse>(
    `${API_BASE}/tasks/terms/${id}/archive`,
    {
      method: "POST",
      body: JSON.stringify(options),
    },
  );
}

export function deleteTaskTermApi(id: number): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteTaskTerm",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/tasks/terms/${id}`,
    { method: "DELETE" },
  );
}

export function fetchTaskProjects(
  options: {
    termId?: number;
    kind?: TaskProjectKind;
    status?: TaskProjectStatus;
    includeArchived?: boolean;
    localToday?: string;
    mode?: DataMode;
  } = {},
): Promise<TaskProjectsListResponse> {
  if (useLocalLive(options.mode ?? "live")) {
    return runLocalRpc<TaskProjectsListResponse>("taskProjects", options);
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "termId", options.termId);
  appendIfDefined(params, "kind", options.kind);
  appendIfDefined(params, "status", options.status);
  if (options.includeArchived) params.set("includeArchived", "true");
  appendIfDefined(params, "localToday", options.localToday);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<TaskProjectsListResponse>(
    `${API_BASE}/tasks/projects${qs ? `?${qs}` : ""}`,
  );
}

export function createTaskProjectApi(
  body: CreateTaskProjectRequest,
): Promise<TaskProjectSummaryRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskProjectSummaryRecord>(
      "createTaskProject",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskProjectSummaryRecord>(
    `${API_BASE}/tasks/projects`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function updateTaskProjectApi(
  id: number,
  body: UpdateTaskProjectRequest,
): Promise<TaskProjectSummaryRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskProjectSummaryRecord>(
      "updateTaskProject",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskProjectSummaryRecord>(
    `${API_BASE}/tasks/projects/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function deleteTaskProjectApi(
  id: number,
): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteTaskProject",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/tasks/projects/${id}`,
    { method: "DELETE" },
  );
}

export function fetchTasks(
  query: TasksListQuery = {},
  signal?: AbortSignal,
): Promise<TasksListResponse> {
  if (useLocalLive(query.mode ?? "live")) {
    return runLocalRpc<TasksListResponse>("tasksList", { query });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "view", query.view);
  appendIfDefined(params, "todaySubtab", query.todaySubtab);
  appendIfDefined(params, "projectId", query.projectId);
  appendIfDefined(params, "priority", query.priority);
  appendIfDefined(params, "taskType", query.taskType);
  appendIfDefined(params, "dateFrom", query.dateFrom);
  appendIfDefined(params, "dateTo", query.dateTo);
  appendIfDefined(params, "q", query.q);
  appendIfDefined(params, "localToday", query.localToday);
  appendIfDefined(params, "completedDate", query.completedDate);
  appendIfDefined(params, "mode", query.mode);
  const qs = params.toString();
  return requestEnvelope<TasksListResponse>(
    `${API_BASE}/tasks${qs ? `?${qs}` : ""}`,
    signal ? { signal } : undefined,
  );
}

export function createTaskApi(body: CreateTaskRequest): Promise<TaskRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskRecord>(
      "createTask",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskRecord>(`${API_BASE}/tasks`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function quickCaptureTaskApi(
  body: QuickCaptureTaskRequest,
): Promise<QuickCaptureTaskResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<QuickCaptureTaskResponse>(
      "quickCaptureTask",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<QuickCaptureTaskResponse>(
    `${API_BASE}/tasks/quick-capture`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function updateTaskApi(
  id: number,
  body: UpdateTaskRequest,
): Promise<TaskRecord> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskRecord>(
      "updateTask",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskRecord>(`${API_BASE}/tasks/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function deleteTaskApi(id: number): Promise<{ deletedId: number }> {
  if (useLocalLive("live")) {
    return runLocalRpc<{ deletedId: number }>(
      "deleteTask",
      { id },
      { isMutation: true },
    );
  }
  return requestEnvelope<{ deletedId: number }>(`${API_BASE}/tasks/${id}`, {
    method: "DELETE",
  });
}

export function completeTaskApi(
  id: number,
  localToday: string,
): Promise<CompleteTaskResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<CompleteTaskResponse>(
      "completeTask",
      { id, localToday },
      { isMutation: true },
    );
  }
  return requestEnvelope<CompleteTaskResponse>(
    `${API_BASE}/tasks/${id}/complete`,
    {
      method: "POST",
      body: JSON.stringify({ localToday }),
    },
  );
}

export function uncompleteTaskApi(
  id: number,
  body: UncompleteTaskRequest = {},
): Promise<UncompleteTaskResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<UncompleteTaskResponse>(
      "uncompleteTask",
      { id, body },
      { isMutation: true },
    );
  }
  return requestEnvelope<UncompleteTaskResponse>(
    `${API_BASE}/tasks/${id}/uncomplete`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function rescheduleOverdueTasksApi(
  body: RescheduleOverdueRequest,
): Promise<RescheduleOverdueResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<RescheduleOverdueResponse>(
      "rescheduleOverdueTasks",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<RescheduleOverdueResponse>(
    `${API_BASE}/tasks/reschedule-overdue`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function batchUpdateTasksApi(
  body: BatchTasksRequest,
): Promise<BatchTasksResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<BatchTasksResponse>(
      "batchUpdateTasks",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<BatchTasksResponse>(`${API_BASE}/tasks/batch`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function generateTaskBatchRelayApi(
  body: TaskBatchRelayGenerateRequest,
): Promise<TaskBatchRelayGenerateResponse> {
  const mode = body.mode ?? "live";
  if (useLocalLive(mode)) {
    return runLocalRpc<TaskBatchRelayGenerateResponse>("taskRelayGenerate", {
      body,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", body.mode);
  const qs = params.toString();
  return requestEnvelope<TaskBatchRelayGenerateResponse>(
    `${API_BASE}/tasks/batch-import-relay/generate${qs ? `?${qs}` : ""}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function previewTaskBatchRelayApi(
  body: TaskBatchRelayPreviewRequest,
): Promise<TaskBatchRelayPreviewResponse> {
  const mode = body.mode ?? "live";
  if (useLocalLive(mode)) {
    return runLocalRpc<TaskBatchRelayPreviewResponse>("taskRelayPreview", {
      body,
    });
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", body.mode);
  const qs = params.toString();
  return requestEnvelope<TaskBatchRelayPreviewResponse>(
    `${API_BASE}/tasks/batch-import-relay/preview${qs ? `?${qs}` : ""}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function applyTaskBatchRelayApi(
  body: TaskBatchRelayApplyRequest,
): Promise<TaskBatchRelayApplyResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskBatchRelayApplyResponse>(
      "taskRelayApply",
      { body },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskBatchRelayApplyResponse>(
    `${API_BASE}/tasks/batch-import-relay/apply`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function fetchTaskImportBatchesApi(
  options: { limit?: number; mode?: DataMode } = {},
): Promise<{ batches: TaskImportBatchRecord[] }> {
  const mode = options.mode ?? "live";
  if (useLocalLive(mode)) {
    return runLocalRpc<{ batches: TaskImportBatchRecord[] }>(
      "taskRelayBatches",
      { limit: options.limit ?? 20 },
    );
  }
  const params = new URLSearchParams();
  appendIfDefined(params, "limit", options.limit);
  appendIfDefined(params, "mode", options.mode);
  const qs = params.toString();
  return requestEnvelope<{ batches: TaskImportBatchRecord[] }>(
    `${API_BASE}/tasks/batch-import-relay/batches${qs ? `?${qs}` : ""}`,
  );
}

export function undoTaskImportBatchApi(
  batchId: string,
): Promise<TaskBatchRelayUndoResponse> {
  if (useLocalLive("live")) {
    return runLocalRpc<TaskBatchRelayUndoResponse>(
      "taskRelayUndo",
      { batchId },
      { isMutation: true },
    );
  }
  return requestEnvelope<TaskBatchRelayUndoResponse>(
    `${API_BASE}/tasks/batch-import-relay/batches/${encodeURIComponent(batchId)}/undo`,
    { method: "POST" },
  );
}

// ---------------------------------------------------------------------------
// Phase 7 — One-Time Notion Ultimate Tasks 3.0 API Import (Online-Only Bridge)
// ---------------------------------------------------------------------------

export async function previewNotionTasksImportApi(
  body: NotionTaskImportRequest,
): Promise<NotionTaskImportPreview> {
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.flushBeforeHeavyAction("Previewing Notion import");
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  return requestEnvelope<NotionTaskImportPreview>(
    `${API_BASE}/tasks/import/notion/preview`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export async function applyNotionTasksImportApi(
  body: NotionTaskImportRequest,
): Promise<NotionTaskImportResult> {
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.flushBeforeHeavyAction("Importing Notion tasks");
    } catch (err) {
      throw toApiClientError(err);
    }
  }
  const result = await requestEnvelope<NotionTaskImportResult>(
    `${API_BASE}/tasks/import/notion/apply`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  if (localEngine.isLocalPrimaryActive()) {
    try {
      await localEngine.pullAfterHeavyAction();
    } catch {
      // Non-fatal; next focus/sync will reconcile
    }
  }
  return result;
}
