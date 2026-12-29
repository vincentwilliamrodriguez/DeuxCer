import type {
  ActionableError,
  ActivitiesResponse,
  ActivitiesUpdateRequest,
  ApiResult,
  AuthMeResponse,
  BackgroundJobRecord,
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
  ConfigPublicState,
  ConfigSourcesUpdateRequest,
  ConfigSourceTestRequest,
  ConfigSourceTestResponse,
  CreateEntityRequest,
  CreateLifeEventRequest,
  CreateRagPresetRequest,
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
  ParsingRulesResponse,
  ParsingRulesUpdateRequest,
  RagEmbedJobRequest,
  RagEmbeddingsStatusResponse,
  RagGenerateRequest,
  RagOllamaConfig,
  RagOllamaExpandRequest,
  RagOllamaExpandResponse,
  RagOllamaTestRequest,
  RagOllamaTestResponse,
  RagPlanResponse,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  SyncSource,
  UpdateEntityRequest,
  UpdateLifeEventRequest,
  UpdateRagPresetRequest,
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

const API_BASE = "/api/deuxcer";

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

export function fetchConfig(mode: DataMode = "live"): Promise<ConfigPublicState> {
  const params = new URLSearchParams();
  if (mode === "demo") params.set("mode", "demo");
  const qs = params.toString();
  return requestEnvelope<ConfigPublicState>(`${API_BASE}/config${qs ? `?${qs}` : ""}`);
}

export function updateConfigSources(
  patch: ConfigSourcesUpdateRequest,
): Promise<ConfigPublicState> {
  return requestEnvelope<ConfigPublicState>(`${API_BASE}/config/sources`, {
    method: "PUT",
    body: JSON.stringify(patch),
  });
}

export function testConfigSource(
  body: ConfigSourceTestRequest,
  mode: DataMode = "live",
): Promise<ConfigSourceTestResponse> {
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

export function fetchDashboard(
  query: DashboardQuery = {},
  signal?: AbortSignal,
): Promise<DashboardResponse> {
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

export function fetchExplorer(
  query: ExplorerQuery = {},
  signal?: AbortSignal,
): Promise<ExplorerResponse> {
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
  const params = new URLSearchParams({ mode });
  return requestEnvelope<DayDetailResponse>(
    `${API_BASE}/days/${encodeURIComponent(date)}?${params.toString()}`,
  );
}

// ---------------------------------------------------------------------------
// Imports & Sync
// ---------------------------------------------------------------------------

export function uploadCsvImport(
  input: UploadImportRequest | File,
): Promise<ImportRunRecord> {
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

export function triggerSyncImport(
  source: SyncSource = "gdrive",
): Promise<ImportRunRecord> {
  return requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/sync`, {
    method: "POST",
    body: JSON.stringify({ source }),
  });
}

// ---------------------------------------------------------------------------
// Phase 5 — Google OAuth Authentication & Cloud Sync (Drive appDataFolder)
// ---------------------------------------------------------------------------

export function fetchAuthMe(): Promise<AuthMeResponse> {
  return requestEnvelope<AuthMeResponse>("/api/auth/me");
}

export function logoutApi(): Promise<{ loggedOut: boolean }> {
  return requestEnvelope<{ loggedOut: boolean }>("/api/auth/logout", {
    method: "POST",
    body: JSON.stringify({}),
  });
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

export function pushCloudBackupApi(
  force = false,
): Promise<CloudSyncActionResponse> {
  return requestEnvelope<CloudSyncActionResponse>(`${API_BASE}/cloud-sync/push`, {
    method: "POST",
    body: JSON.stringify({ force }),
  });
}

export function pullCloudBackupApi(
  force = false,
): Promise<CloudSyncActionResponse> {
  return requestEnvelope<CloudSyncActionResponse>(`${API_BASE}/cloud-sync/pull`, {
    method: "POST",
    body: JSON.stringify({ force }),
  });
}

export function resolveCloudSyncConflictApi(
  resolution: "keep_local" | "use_cloud",
): Promise<CloudSyncActionResponse> {
  return requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/resolve`,
    {
      method: "POST",
      body: JSON.stringify({ resolution }),
    },
  );
}

export function getCloudBackupDownloadUrl(): string {
  return `${API_BASE}/cloud-sync/export`;
}

export function restoreCloudBackupFileApi(
  file: File,
): Promise<CloudSyncActionResponse> {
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

export function claimLegacyLocalDbApi(): Promise<CloudSyncActionResponse> {
  return requestEnvelope<CloudSyncActionResponse>(
    `${API_BASE}/cloud-sync/claim-legacy`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}

export function triggerReparse(): Promise<ImportRunRecord> {
  return requestEnvelope<ImportRunRecord>(`${API_BASE}/imports/reparse`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function fetchImportHistory(
  limit = 20,
  mode: DataMode = "live",
): Promise<ImportHistoryResponse> {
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
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<MoodsResponse>(`${API_BASE}/settings/moods${qs}`);
}

export function updateMoods(
  body: MoodsUpdateRequest,
): Promise<MoodsUpdateResponse> {
  return requestEnvelope<MoodsUpdateResponse>(`${API_BASE}/settings/moods`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function fetchActivities(
  search?: string,
  mode: DataMode = "live",
): Promise<ActivitiesResponse> {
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
  return requestEnvelope<ActivitiesResponse>(`${API_BASE}/settings/activities`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function resetAllActivityOffsets(): Promise<ActivitiesResponse> {
  const body: ActivitiesUpdateRequest = { resetAll: true };
  return requestEnvelope<ActivitiesResponse>(`${API_BASE}/settings/activities`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function fetchParsingSettings(
  mode: DataMode = "live",
): Promise<ParsingRulesResponse> {
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<ParsingRulesResponse>(`${API_BASE}/settings/parsing${qs}`);
}

export function updateParsingSettings(
  body: ParsingRulesUpdateRequest,
): Promise<ParsingRulesResponse> {
  return requestEnvelope<ParsingRulesResponse>(`${API_BASE}/settings/parsing`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// Phase 2 — Background Jobs (NER)
// ---------------------------------------------------------------------------

export function startNerJob(
  body: NerJobRequest = {},
): Promise<BackgroundJobRecord> {
  return requestEnvelope<BackgroundJobRecord>(`${API_BASE}/jobs/ner`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchJobs(
  limit = 20,
  mode: DataMode = "live",
): Promise<{ jobs: BackgroundJobRecord[] }> {
  const params = new URLSearchParams({ limit: String(limit), mode });
  return requestEnvelope<{ jobs: BackgroundJobRecord[] }>(
    `${API_BASE}/jobs?${params.toString()}`,
  );
}

export function fetchJobStatus(
  jobId: string,
  mode: DataMode = "live",
): Promise<BackgroundJobRecord> {
  const params = new URLSearchParams({ mode });
  return requestEnvelope<BackgroundJobRecord>(
    `${API_BASE}/jobs/${encodeURIComponent(jobId)}?${params.toString()}`,
  );
}

export function cancelJob(jobId: string): Promise<BackgroundJobRecord> {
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
  const params = new URLSearchParams({ moodMode, mode });
  return requestEnvelope<EntityDetailResponse>(
    `${API_BASE}/entities/${id}?${params.toString()}`,
  );
}

export function createEntityApi(
  body: CreateEntityRequest,
): Promise<EntityDetailResponse> {
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateEntityApi(
  id: number,
  body: UpdateEntityRequest,
): Promise<EntityDetailResponse> {
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities/${id}`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function deleteEntityApi(id: number): Promise<{ deletedId: number }> {
  return requestEnvelope<{ deletedId: number }>(`${API_BASE}/entities/${id}`, {
    method: "DELETE",
  });
}

export function scanEntityMentionsApi(id: number): Promise<EntityScanResult> {
  return requestEnvelope<EntityScanResult>(`${API_BASE}/entities/${id}/scan`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export function bulkDeleteEntitiesApi(
  body: BulkDeleteEntitiesRequest,
): Promise<BulkDeleteEntitiesResponse> {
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
  return requestEnvelope<{ deletedAliasId: number }>(
    `${API_BASE}/entities/${entityId}/aliases/${aliasId}`,
    { method: "DELETE" },
  );
}

export function mergeEntitiesApi(
  body: MergeEntitiesRequest,
): Promise<EntityDetailResponse> {
  return requestEnvelope<EntityDetailResponse>(`${API_BASE}/entities/merge`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function fetchEntityBlocklist(
  mode: DataMode = "live",
): Promise<{ items: EntityBlocklistRecord[] }> {
  const params = new URLSearchParams({ mode });
  return requestEnvelope<{ items: EntityBlocklistRecord[] }>(
    `${API_BASE}/entities/blocklist?${params.toString()}`,
  );
}

export function addEntityBlocklistApi(
  body: BlocklistAddRequest,
): Promise<{ entry: EntityBlocklistRecord; deletedEntityId: number | null }> {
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
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/entities/blocklist/${id}`,
    { method: "DELETE" },
  );
}

export function attachBulletEntityApi(
  bulletId: number,
  body: BulletEntityAttachRequest,
): Promise<{ bulletId: number; mentions: BulletEntityTag[] }> {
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
  const params = new URLSearchParams({ limit: String(limit), mode });
  return requestEnvelope<{ batches: CleanupBatchRecord[] }>(
    `${API_BASE}/entities/cleanup-relay/batches?${params.toString()}`,
  );
}

export function undoCleanupBatchApi(
  batchId: string,
): Promise<CleanupBatchUndoResponse> {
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
  return requestEnvelope<LifeEventDetailResponse>(`${API_BASE}/events/life`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateLifeEventApi(
  id: number,
  body: UpdateLifeEventRequest,
): Promise<LifeEventDetailResponse> {
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${id}`,
    {
      method: "PUT",
      body: JSON.stringify(body),
    },
  );
}

export function deleteLifeEventApi(id: number): Promise<{ deletedId: number }> {
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/events/life/${id}`,
    { method: "DELETE" },
  );
}

export function linkBulletToLifeEventApi(
  lifeEventId: number,
  bulletId: number,
): Promise<LifeEventDetailResponse> {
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
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/bullets/${bulletId}`,
    { method: "DELETE" },
  );
}

export function linkEntityToLifeEventApi(
  lifeEventId: number,
  entityId: number,
): Promise<LifeEventDetailResponse> {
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
  return requestEnvelope<LifeEventDetailResponse>(
    `${API_BASE}/events/life/${lifeEventId}/entities/${entityId}`,
    { method: "DELETE" },
  );
}

export function addLifeEventAliasApi(
  lifeEventId: number,
  aliasText: string,
): Promise<LifeEventAliasRecord> {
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
  return requestEnvelope<{ deletedPageId: number }>(
    `${API_BASE}/wiki/${pageId}`,
    { method: "DELETE" },
  );
}

export function fetchWikiRevisions(
  pageId: number,
  options: { limit?: number; mode?: DataMode } = {},
): Promise<WikiRevisionsResponse> {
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

export function expandRagPlanWithOllamaApi(
  body: RagOllamaExpandRequest,
  mode: DataMode = "live",
): Promise<RagOllamaExpandResponse> {
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<RagOllamaExpandResponse>(
    `${API_BASE}/rag/plan/ollama-expand?${params.toString()}`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function generateRagPromptApi(
  body: RagGenerateRequest,
  mode: DataMode = "live",
  signal?: AbortSignal,
): Promise<RagPromptGenerateResponse> {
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

export function fetchRagEmbeddingsStatus(
  mode: DataMode = "live",
): Promise<RagEmbeddingsStatusResponse> {
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<RagEmbeddingsStatusResponse>(
    `${API_BASE}/rag/embeddings/status?${params.toString()}`,
  );
}

export function startRagEmbeddingsIndexApi(
  body: RagEmbedJobRequest = {},
): Promise<BackgroundJobRecord> {
  return requestEnvelope<BackgroundJobRecord>(
    `${API_BASE}/rag/embeddings/index`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}

export function fetchRagPresets(
  mode: DataMode = "live",
): Promise<{ presets: RagQueryPresetRecord[] }> {
  const params = new URLSearchParams();
  appendIfDefined(params, "mode", mode);
  return requestEnvelope<{ presets: RagQueryPresetRecord[] }>(
    `${API_BASE}/rag/presets?${params.toString()}`,
  );
}

export function createRagPresetApi(
  body: CreateRagPresetRequest,
): Promise<RagQueryPresetRecord> {
  return requestEnvelope<RagQueryPresetRecord>(`${API_BASE}/rag/presets`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function updateRagPresetApi(
  id: number,
  body: UpdateRagPresetRequest,
): Promise<RagQueryPresetRecord> {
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
  return requestEnvelope<{ deletedId: number }>(
    `${API_BASE}/rag/presets/${id}`,
    { method: "DELETE" },
  );
}

export function fetchRagOllamaConfig(
  mode: DataMode = "live",
): Promise<RagOllamaConfig> {
  const qs = mode === "demo" ? "?mode=demo" : "";
  return requestEnvelope<RagOllamaConfig>(`${API_BASE}/rag/ollama-config${qs}`);
}

export function updateRagOllamaConfigApi(
  body: Partial<RagOllamaConfig>,
): Promise<RagOllamaConfig> {
  return requestEnvelope<RagOllamaConfig>(`${API_BASE}/rag/ollama-config`, {
    method: "PUT",
    body: JSON.stringify(body),
  });
}

export function testRagOllamaConfigApi(
  body: RagOllamaTestRequest,
): Promise<RagOllamaTestResponse> {
  return requestEnvelope<RagOllamaTestResponse>(
    `${API_BASE}/rag/ollama-config/test`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
}
