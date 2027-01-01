import type {
  BULLET_TYPES,
  CLEANUP_ACTION_TYPES,
  CLEANUP_CONFIDENCE_LEVELS,
  CLEANUP_PRIORITY_TIERS,
  CLEANUP_PRIVACY_MODES,
  CLOUD_SYNC_STATUSES,
  DATA_MODES,
  DATE_RANGE_PRESETS,
  ENTITY_ALIAS_SOURCES,
  ENTITY_MENTION_SOURCES,
  ENTITY_REVIEW_STATUSES,
  ENTITY_TYPES,
  IMPORT_SOURCE_TYPES,
  IMPORT_STATUSES,
  LIFE_EVENT_CATEGORIES,
  MOOD_MODES,
  SYNC_SOURCES,
  TREND_GRANULARITIES,
  WIKI_EXCERPT_MODES,
  WIKI_REVISION_SOURCES,
  WIKI_TARGET_TYPES,
  WIKI_TEMPLATE_GROUP_IDS,
  RAG_MATCH_REASONS,
  TASK_IMPORT_SOURCES,
  TASK_PRIORITIES,
  TASK_PROJECT_KINDS,
  TASK_PROJECT_STATUSES,
  TASK_RECUR_UNITS,
  TASK_STATUSES,
  TASK_TYPES,
  TASK_WEEKDAYS,
} from "./constants.js";

export type DateRangePreset = (typeof DATE_RANGE_PRESETS)[number];
export type TrendGranularity = (typeof TREND_GRANULARITIES)[number];
export type MoodMode = (typeof MOOD_MODES)[number];
export type DataMode = (typeof DATA_MODES)[number];
export type MoodScore = 1 | 2 | 3 | 4 | 5;
export type BulletType = (typeof BULLET_TYPES)[number];
export type ImportSourceType = (typeof IMPORT_SOURCE_TYPES)[number];
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
export type SyncSource = (typeof SYNC_SOURCES)[number];
export type CloudSyncStatus = (typeof CLOUD_SYNC_STATUSES)[number];

export type ErrorCode =
  | "BAD_REQUEST"
  | "NOT_FOUND"
  | "CONFLICT"
  | "VALIDATION_ERROR"
  | "SOURCE_UNREACHABLE"
  | "PARSE_ERROR"
  | "AUTH_REQUIRED"
  | "REAUTH_REQUIRED"
  | "INTERNAL_ERROR";

export interface ActionableError {
  code: ErrorCode | string;
  title: string;
  message: string;
  steps: string[];
  httpStatusHint: number;
  details?: string;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ActionableError };

export interface HealthResponse {
  ok: true;
  status: "ok";
  dbReady: boolean;
  entryCount: number;
  authMode?: "google" | "none";
  googleOAuthConfigured?: boolean;
}

// ---------------------------------------------------------------------------
// Core Settings & Reference Records
// ---------------------------------------------------------------------------

export interface MoodRecord {
  id: number;
  name: string;
  score: MoodScore;
  isMapped: boolean;
  colorHex: string | null;
  sortOrder: number;
  entryCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityWithStatsRecord {
  id: number;
  name: string;
  moodOffset: number;
  entryCount: number;
  avgRawMood: number | null;
  avgAdjustedMood: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScaleRecord {
  id: number;
  name: string;
  defaultMax: number;
  unit: string;
  readingCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface BulletHeaderRuleRecord {
  id: number;
  headerText: string;
  bulletType: BulletType;
  isBuiltin: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface RegexMetricRuleRecord {
  id: number;
  slug: string;
  label: string;
  pattern: string;
  unit: string;
  minValue: number | null;
  maxValue: number | null;
  isBuiltin: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

// ---------------------------------------------------------------------------
// Dashboard DTOs (`GET /api/deuxcer/dashboard`)
// ---------------------------------------------------------------------------

export interface ScaleFilterClause {
  scaleName: string;
  min?: number;
  max?: number;
}

export interface CarriedExplorerFilters {
  q?: string;
  bulletTypes?: BulletType[];
  scaleName?: string;
  scaleMin?: number;
  scaleMax?: number;
  singleDate?: string;
}

export interface DashboardQuery {
  range?: DateRangePreset;
  dateFrom?: string;
  dateTo?: string;
  granularity?: TrendGranularity;
  moodMode?: MoodMode;
  moodScore?: MoodScore;
  moodName?: string;
  activityIds?: number[];
  scaleFilters?: ScaleFilterClause[];
  q?: string;
  bulletTypes?: BulletType[];
  scaleName?: string;
  scaleMin?: number;
  scaleMax?: number;
  singleDate?: string;
  minSample?: number;
  mode?: DataMode;
  tzOffsetMinutes?: number;
}

export interface DashboardMeta {
  mode: DataMode;
  range: DateRangePreset;
  dateFrom: string | null;
  dateTo: string | null;
  previousDateFrom: string | null;
  previousDateTo: string | null;
  granularity: TrendGranularity;
  moodMode: MoodMode;
  minSample: number;
  totalEntriesInDb: number;
  totalDaysInDb: number;
  filteredEntryCount: number;
  filteredDayCount: number;
  lastImportAt: string | null;
  unmappedMoodCount: number;
  carriedFilters: CarriedExplorerFilters | null;
}

export interface DashboardSummary {
  entryCount: number;
  dayCount: number;
  currentStreak: number;
  longestStreak: number;
  avgMood: number | null;
  avgMoodRaw: number | null;
  avgMoodAdjusted: number | null;
  avgMoodDelta: number | null;
  avgMeaningfulness: number | null;
  meaningfulnessDelta: number | null;
  avgWordCount: number | null;
  wordCountDelta: number | null;
  totalWordCount: number;
  maxWordCount: number | null;
  wordCountDays: number;
  topMood: {
    name: string;
    score: MoodScore;
    colorHex: string;
    count: number;
    pct: number;
  } | null;
  topActivity: {
    id: number;
    name: string;
    count: number;
    avgMood: number | null;
  } | null;
}

export interface TrendPoint {
  bucketKey: string;
  label: string;
  startDate: string;
  endDate: string;
  entryCount: number;
  dayCount: number;
  avgMood: number | null;
  avgMoodRaw: number | null;
  avgMoodAdjusted: number | null;
  avgMeaningfulness: number | null;
  avgWordCount: number | null;
  totalWordCount: number | null;
  scales: Record<string, { avgValue: number; maxValue: number; normalizedPct: number; count: number }>;
}

export interface MoodTierBreakdown {
  score: MoodScore;
  label: string;
  colorHex: string;
  count: number;
  pct: number;
}

export interface MoodLabelBreakdown {
  moodId: number;
  name: string;
  score: MoodScore;
  colorHex: string;
  isMapped: boolean;
  count: number;
  pct: number;
}

export interface MoodDistribution {
  totalEntries: number;
  tiers: MoodTierBreakdown[];
  labels: MoodLabelBreakdown[];
}

export interface CalendarDayCell {
  date: string;
  weekday: string;
  entryCount: number;
  rawDailyMood: number | null;
  adjustedDailyMood: number | null;
  activeMood: number | null;
  avgMeaningfulness: number | null;
  wordCount: number | null;
}

export interface WeekdayProfilePoint {
  weekday: string;
  shortLabel: string;
  dayIndex: number; // 0 = Monday .. 6 = Sunday
  entryCount: number;
  dayCount: number;
  avgMood: number | null;
  avgMeaningfulness: number | null;
}

export interface ActivityStatRecord {
  id: number;
  name: string;
  moodOffset: number;
  count: number;
  dayCount: number;
  avgMoodWith: number | null;
  avgMoodWithout: number | null;
  moodLift: number | null;
  avgMeaningfulnessWith: number | null;
  meaningfulnessDelta: number | null;
}

export interface ScaleSparklinePoint {
  date: string;
  value: number;
  maxValue: number;
  normalizedPct: number;
}

export interface ScaleStatRecord {
  id: number;
  name: string;
  defaultMax: number;
  unit: string;
  count: number;
  avgValue: number | null;
  minValue: number | null;
  maxValue: number | null;
  distribution: Array<{ bucket: string; value: number; count: number }>;
  sparkline: ScaleSparklinePoint[];
}

export interface CorrelationVariable {
  key: string;
  label: string;
  kind: "mood" | "metric" | "scale";
}

export interface CorrelationCell {
  rowKey: string;
  colKey: string;
  r: number | null;
  n: number;
  lowConfidence: boolean;
}

export interface CorrelationMatrix {
  variables: CorrelationVariable[];
  cells: CorrelationCell[];
}

export interface FilterOptions {
  moods: Array<{ id: number; name: string; score: MoodScore; colorHex: string; isMapped: boolean; count: number }>;
  activities: Array<{ id: number; name: string; moodOffset: number; count: number }>;
  scales: Array<{ id: number; name: string; defaultMax: number; unit: string; count: number }>;
  dateBounds: { minDate: string | null; maxDate: string | null };
}

export interface JournalReferenceArc {
  id: string;
  sourceDate: string;
  targetDate: string;
  bulletType: BulletType;
  spanDays: number;
  snippet: string;
  inFilter: boolean;
}

export interface JournalReferenceDayBar {
  date: string;
  wordCount: number;
  inFilter: boolean;
}

export interface JournalReferenceGraph {
  minDate: string | null;
  maxDate: string | null;
  totalCallbacks: number;
  longestSpanDays: number;
  mostReferencedDate: { date: string; count: number } | null;
  arcs: JournalReferenceArc[];
  days: JournalReferenceDayBar[];
}

export interface DashboardResponse {
  meta: DashboardMeta;
  summary: DashboardSummary;
  trends: TrendPoint[];
  moodDistribution: MoodDistribution;
  calendar: CalendarDayCell[];
  weekdayProfile: WeekdayProfilePoint[];
  activityStats: ActivityStatRecord[];
  scaleStats: ScaleStatRecord[];
  correlationMatrix: CorrelationMatrix;
  filterOptions: FilterOptions;
  lifeEventMarkers: LifeEventTimelineMarker[];
  journalReferences: JournalReferenceGraph;
}

// ---------------------------------------------------------------------------
// Explorer DTOs (`GET /api/deuxcer/explorer`)
// ---------------------------------------------------------------------------

export interface ExplorerQuery {
  q?: string;
  bulletTypes?: BulletType[];
  dateFrom?: string;
  dateTo?: string;
  singleDate?: string;
  moodScore?: MoodScore;
  moodName?: string;
  activityIds?: number[];
  scaleName?: string;
  scaleMin?: number;
  scaleMax?: number;
  moodMode?: MoodMode;
  mode?: DataMode;
  page?: number;
  pageSize?: number;
}

export interface ExplorerSnippetSegment {
  text: string;
  matched: boolean;
}

export interface ExplorerItem {
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  timestampIso: string;
  weekday: string;
  isMainJournal: boolean;
  noteTitle: string;
  mood: {
    id: number;
    name: string;
    score: MoodScore;
    colorHex: string;
  };
  adjustedMood: number;
  moodOffsetTotal: number;
  bulletType: BulletType;
  sectionLabel: string;
  text: string;
  snippetSegments: ExplorerSnippetSegment[];
  activities: string[];
  meaningfulness: number | null;
}

export interface ExplorerResponse {
  total: number;
  page: number;
  pageSize: number;
  query: string;
  items: ExplorerItem[];
}

// ---------------------------------------------------------------------------
// Day Detail DTOs (`GET /api/deuxcer/days/:date`)
// ---------------------------------------------------------------------------

export interface DayEntryOffsetDetail {
  activityId: number;
  activityName: string;
  offset: number;
}

export interface DayEntryScaleReading {
  scaleId: number;
  name: string;
  value: number;
  maxValue: number;
  unit: string;
}

export interface DayEntryMetricReading {
  slug: string;
  label: string;
  value: number;
  unit: string;
  rawMatch: string;
}

export interface DayEntryBullet {
  id: number;
  bulletType: BulletType;
  sectionLabel: string;
  bulletIndex: number;
  text: string;
  entities?: BulletEntityTag[];
  linkedLifeEvents?: Array<{ id: number; title: string }>;
}

export interface DayEntryBulletGroup {
  bulletType: BulletType;
  sectionLabel: string;
  bullets: DayEntryBullet[];
}

export interface DayEntryDetail {
  id: number;
  entryDate: string;
  entryTime: string;
  timestampIso: string;
  weekday: string;
  isMainJournal: boolean;
  noteTitle: string;
  plainNoteText: string;
  mood: {
    id: number;
    name: string;
    score: MoodScore;
    colorHex: string;
    isMapped: boolean;
  };
  rawMood: number;
  adjustedMood: number;
  moodOffsetTotal: number;
  activeOffsets: DayEntryOffsetDetail[];
  activities: Array<{ id: number; name: string; moodOffset: number }>;
  scales: DayEntryScaleReading[];
  metrics: DayEntryMetricReading[];
  meaningfulness: number | null;
  wordCount: number | null;
  bulletGroups: DayEntryBulletGroup[];
}

export interface DayDetailResponse {
  date: string;
  weekday: string;
  rawDailyMood: number | null;
  adjustedDailyMood: number | null;
  meaningfulness: number | null;
  mainWordCount: number | null;
  entryCount: number;
  entries: DayEntryDetail[];
}

// ---------------------------------------------------------------------------
// Import & Sync DTOs
// ---------------------------------------------------------------------------

export interface ImportWarning {
  code: string;
  message: string;
  rowNumber?: number;
  value?: string;
}

export interface ImportRunRecord {
  id: string;
  sourceType: ImportSourceType;
  sourceLabel: string;
  startedAt: string;
  finishedAt: string | null;
  status: ImportStatus;
  rowsTotal: number;
  rowsAdded: number;
  rowsUpdated: number;
  rowsUnchanged: number;
  rowsSkipped: number;
  warnings: ImportWarning[];
  errorMessage: string | null;
}

export interface ImportHistoryResponse {
  runs: ImportRunRecord[];
}

export interface UploadImportRequest {
  filename: string;
  csvText: string;
}

export interface SyncImportRequest {
  source: SyncSource;
}

// ---------------------------------------------------------------------------
// Config DTOs
// ---------------------------------------------------------------------------

export interface ConfigPublicState {
  gdriveFolderConfigured: boolean;
  gdriveFolderHint: string | null;
  gdriveUrlSource: "db" | "env" | "none";
  configWritable: boolean;
  entryCount: number;
  dayCount: number;
  moodCount: number;
  unmappedMoodCount: number;
  activityCount: number;
  scaleCount: number;
  lastImportAt: string | null;
  lastImportStatus: ImportStatus | null;
}

export interface ConfigSourcesUpdateRequest {
  gdriveFolderUrl?: string | null;
}

export interface ConfigSourceTestRequest {
  source: "gdrive";
  value?: string;
}

export interface ConfigSourceTestResponse {
  reachable: boolean;
  latestFilename: string | null;
  detectedDate: string | null;
  message: string;
}

// ---------------------------------------------------------------------------
// Settings Endpoints DTOs
// ---------------------------------------------------------------------------

export interface MoodsResponse {
  moods: MoodRecord[];
}

export interface MoodUpdateInput {
  id?: number;
  name: string;
  score: MoodScore;
  colorHex?: string;
  sortOrder?: number;
}

export interface MoodsUpdateRequest {
  moods: MoodUpdateInput[];
}

export interface MoodsUpdateResponse {
  moods: MoodRecord[];
  reparsedRecommended: boolean;
}

export interface ActivitiesResponse {
  activities: ActivityWithStatsRecord[];
}

export interface ActivityOffsetUpdate {
  id: number;
  moodOffset: number;
}

export type ActivitiesUpdateRequest =
  | { updates: ActivityOffsetUpdate[]; resetAll?: false }
  | { resetAll: true };

export interface ParsingRulesResponse {
  headerRules: BulletHeaderRuleRecord[];
  metricRules: RegexMetricRuleRecord[];
}

export interface BulletHeaderRuleInput {
  id?: number;
  headerText: string;
  bulletType: BulletType;
  sortOrder?: number;
}

export interface RegexMetricRuleInput {
  id?: number;
  slug: string;
  label: string;
  pattern: string;
  unit?: string;
  minValue?: number | null;
  maxValue?: number | null;
  enabled?: boolean;
}

export interface ParsingRulesUpdateRequest {
  headerRules?: BulletHeaderRuleInput[];
  metricRules?: RegexMetricRuleInput[];
}

// ---------------------------------------------------------------------------
// Phase 2 — Background Jobs, Entities, Cleanup Relay & Life Events DTOs
// ---------------------------------------------------------------------------

export type EntityType = (typeof ENTITY_TYPES)[number];
export type EntityReviewStatus = (typeof ENTITY_REVIEW_STATUSES)[number];
export type EntityMentionSource = (typeof ENTITY_MENTION_SOURCES)[number];
export type EntityAliasSource = (typeof ENTITY_ALIAS_SOURCES)[number];
export type CleanupPriorityTier = (typeof CLEANUP_PRIORITY_TIERS)[number];
export type CleanupPrivacyMode = (typeof CLEANUP_PRIVACY_MODES)[number];
export type CleanupActionType = (typeof CLEANUP_ACTION_TYPES)[number];
export type CleanupConfidence = (typeof CLEANUP_CONFIDENCE_LEVELS)[number];
export type LifeEventCategory = (typeof LIFE_EVENT_CATEGORIES)[number];

export type BackgroundJobKind = "ner_extract";
export type BackgroundJobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export type NerEngineMode = "auto" | "onnx" | "heuristic" | "dictionary_only";
export type NerScope = "new_only" | "all";

export interface BackgroundJobRecord {
  id: string;
  kind: BackgroundJobKind;
  status: BackgroundJobStatus;
  progress: number;
  totalItems: number;
  processedItems: number;
  message: string;
  meta: Record<string, unknown>;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  errorMessage: string | null;
}

export interface NerJobRequest {
  scope?: NerScope;
  engine?: NerEngineMode;
}

export interface BulletEntityTag {
  entityId: number;
  canonicalName: string;
  entityType: EntityType;
  matchedText: string;
  source: EntityMentionSource;
  confidence: number | null;
}

export interface EntityAliasRecord {
  id: number;
  entityId: number;
  aliasText: string;
  normalizedAlias: string;
  source: EntityAliasSource;
  createdAt: string;
}

export interface EntityBlocklistRecord {
  id: number;
  term: string;
  normalizedTerm: string;
  reason: string;
  batchId: string | null;
  createdAt: string;
}

export interface EntitySummaryRecord {
  id: number;
  canonicalName: string;
  normalizedName: string;
  entityType: EntityType;
  reviewStatus: EntityReviewStatus;
  notes: string;
  aliases: EntityAliasRecord[];
  mentionCount: number;
  bulletCount: number;
  dayCount: number;
  firstSeen: string | null;
  lastSeen: string | null;
  avgMood: number | null;
  moodLift: number | null;
  avgMeaningfulness: number | null;
  meaningfulnessDelta: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface EntityDirectoryQuery {
  q?: string;
  entityType?: EntityType;
  reviewStatus?: EntityReviewStatus;
  sortBy?: "mentions" | "name" | "lastSeen" | "moodLift";
  moodMode?: MoodMode;
  mode?: DataMode;
}

export interface EntityDirectoryResponse {
  total: number;
  unreviewedCount: number;
  reviewedCount: number;
  blocklistCount: number;
  baselineMood: number | null;
  baselineMeaningfulness: number | null;
  items: EntitySummaryRecord[];
}

export interface EntityTimelinePoint {
  bucketKey: string;
  label: string;
  mentionCount: number;
  avgMood: number | null;
}

export interface EntityCoOccurrenceRecord {
  entityId: number;
  canonicalName: string;
  entityType: EntityType;
  coCount: number;
  avgMood: number | null;
}

export interface EntityCoActivityRecord {
  activityId: number;
  activityName: string;
  coCount: number;
  avgMood: number | null;
}

export interface EntityMentionBulletRecord {
  mentionId: number;
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  weekday: string;
  bulletType: BulletType;
  sectionLabel: string;
  text: string;
  matchedText: string;
  source: EntityMentionSource;
  confidence: number | null;
  occurrenceCount: number;
  moodName: string;
  moodScore: MoodScore;
  moodColorHex: string;
  adjustedMood: number;
}

export interface EntityDetailResponse {
  entity: EntitySummaryRecord;
  timeline: EntityTimelinePoint[];
  coOccurringEntities: EntityCoOccurrenceRecord[];
  coOccurringActivities: EntityCoActivityRecord[];
  linkedLifeEvents: Array<{
    id: number;
    title: string;
    startDate: string;
    endDate: string | null;
    category: LifeEventCategory;
  }>;
  mentions: EntityMentionBulletRecord[];
  wikiPageId: number | null;
}

export interface CreateEntityRequest {
  canonicalName: string;
  entityType: EntityType;
  aliases?: string[];
  notes?: string;
}

export interface UpdateEntityRequest {
  canonicalName?: string;
  entityType?: EntityType;
  notes?: string;
  reviewStatus?: EntityReviewStatus;
}

export interface MergeEntitiesRequest {
  sourceIds: number[];
  targetId: number;
}

export interface BlocklistAddRequest {
  term?: string;
  entityId?: number;
  reason?: string;
}

export interface BulletEntityAttachRequest {
  entityId?: number;
  canonicalName?: string;
  entityType?: EntityType;
}

export interface EntityScanResult {
  entityId: number;
  canonicalName: string;
  bulletsMatched: number;
  entriesMatched: number;
  totalOccurrences: number;
  added: number;
  updated: number;
  removed: number;
}

export interface BulkDeleteEntitiesRequest {
  maxMentionsExclusive: number;
  entityType?: EntityType;
  addToBlocklist?: boolean;
}

export interface BulkDeleteEntitiesResponse {
  deletedCount: number;
  blocklistedCount: number;
  deletedIds: number[];
}

// ---------------------------------------------------------------------------
// Phase 2 — Entity Cleanup Prompt Relay DTOs
// ---------------------------------------------------------------------------

export interface CleanupCandidateItem {
  entityId: number;
  canonicalName: string;
  entityType: EntityType;
  mentionCount: number;
  aliases: string[];
  ambiguous: boolean;
  contextSnippet: string | null;
  localNoiseReason: string | null;
}

export interface CleanupClusterGroup {
  clusterId: string;
  reason: string;
  candidates: CleanupCandidateItem[];
  existingCanonicalMatches: Array<{
    entityId: number;
    canonicalName: string;
    entityType: EntityType;
    mentionCount: number;
  }>;
}

export interface CleanupTierCounts {
  high: number;
  medium: number;
  low: number;
  singletons: number;
  allUnreviewed: number;
}

export interface CleanupRelayBatchResponse {
  priorityTier: CleanupPriorityTier;
  privacyMode: CleanupPrivacyMode;
  tierCounts: CleanupTierCounts;
  localNoiseFiltered: Array<{
    entityId: number;
    canonicalName: string;
    mentionCount: number;
    reason: string;
  }>;
  clusters: CleanupClusterGroup[];
  standaloneCandidates: CleanupCandidateItem[];
  existingCanonicalsCount: number;
  batchEntityCount: number;
  promptText: string;
}

export interface CleanupProposedAction {
  action: CleanupActionType;
  entityId: number;
  targetEntityId?: number | null;
  targetName?: string | null;
  newType?: EntityType | null;
  confidence: CleanupConfidence;
  reason: string;
}

export interface CleanupDiffItem {
  actionKey: string;
  action: CleanupActionType;
  entityId: number;
  entityName: string;
  entityType: EntityType;
  mentionCount: number;
  targetEntityId: number | null;
  targetName: string | null;
  newType: EntityType | null;
  confidence: CleanupConfidence;
  reason: string;
  summaryText: string;
  defaultApproved: boolean;
}

export interface CleanupRelayPreviewResponse {
  valid: boolean;
  errors: string[];
  warnings: string[];
  highConfidence: CleanupDiffItem[];
  mediumLowConfidence: CleanupDiffItem[];
  summary: {
    totalActions: number;
    highCount: number;
    mediumCount: number;
    lowCount: number;
    merges: number;
    retypes: number;
    blocklists: number;
    keeps: number;
  };
}

export interface CleanupBatchRecord {
  id: string;
  mode: "relay" | "ollama" | "api";
  privacyMode: CleanupPrivacyMode;
  priorityTier: CleanupPriorityTier;
  status: "applied" | "undone";
  actionCount: number;
  merges: number;
  retypes: number;
  blocklists: number;
  keeps: number;
  createdAt: string;
  undoneAt: string | null;
}

export interface CleanupRelayApplyRequest {
  rawJson: string;
  approvedActions: CleanupProposedAction[];
  priorityTier: CleanupPriorityTier;
  privacyMode: CleanupPrivacyMode;
  relayMode?: "relay" | "ollama" | "api";
}

export interface CleanupRelayApplyResponse {
  batch: CleanupBatchRecord;
  appliedCounts: {
    merges: number;
    retypes: number;
    blocklists: number;
    keeps: number;
  };
}

export interface CleanupBatchUndoResponse {
  batch: CleanupBatchRecord;
  restoredEntities: number;
  restoredMentions: number;
  removedBlocklistTerms: number;
}

// ---------------------------------------------------------------------------
// Phase 2 — Dual Event Model & Life Events DTOs
// ---------------------------------------------------------------------------

export interface DailyEventStreamItem {
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  weekday: string;
  text: string;
  sectionLabel: string;
  moodName: string;
  moodScore: MoodScore;
  moodColorHex: string;
  adjustedMood: number;
  entities: BulletEntityTag[];
  linkedLifeEvents: Array<{ id: number; title: string }>;
}

export interface DailyEventsStreamResponse {
  total: number;
  page: number;
  pageSize: number;
  items: DailyEventStreamItem[];
}

export interface LifeEventTimelineMarker {
  id: number;
  title: string;
  startDate: string;
  endDate: string | null;
  category: LifeEventCategory;
  summary: string;
}

export interface LifeEventAliasRecord {
  id: number;
  lifeEventId: number;
  aliasText: string;
  normalizedAlias: string;
  createdAt: string;
}

export interface LifeEventSummaryRecord {
  id: number;
  title: string;
  startDate: string;
  endDate: string | null;
  category: LifeEventCategory;
  summary: string;
  durationDays: number;
  linkedBulletCount: number;
  aliases: LifeEventAliasRecord[];
  linkedEntities: Array<{
    entityId: number;
    canonicalName: string;
    entityType: EntityType;
  }>;
  duringAvgMood: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface EventImpactWindowStats {
  dateFrom: string;
  dateTo: string;
  dayCount: number;
  entryCount: number;
  avgMood: number | null;
  avgMoodRaw: number | null;
  avgMoodAdjusted: number | null;
  avgMeaningfulness: number | null;
  avgWordCount: number | null;
  scales: Array<{
    scaleName: string;
    avgValue: number;
    maxValue: number;
    unit: string;
    count: number;
  }>;
}

export interface LifeEventImpactAnalysis {
  windowDays: number;
  moodMode: MoodMode;
  before: EventImpactWindowStats;
  during: EventImpactWindowStats;
  after: EventImpactWindowStats;
  deltas: {
    duringVsBeforeMood: number | null;
    afterVsBeforeMood: number | null;
    duringVsBeforeMeaningfulness: number | null;
    afterVsBeforeMeaningfulness: number | null;
    scales: Array<{
      scaleName: string;
      duringVsBefore: number | null;
      afterVsBefore: number | null;
    }>;
  };
}

export interface LifeEventLinkedBullet {
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  weekday: string;
  bulletType: BulletType;
  sectionLabel: string;
  text: string;
  moodName: string;
  moodScore: MoodScore;
  moodColorHex: string;
}

export interface LifeEventDetailResponse {
  event: LifeEventSummaryRecord;
  linkedBullets: LifeEventLinkedBullet[];
  impact: LifeEventImpactAnalysis;
  wikiPageId: number | null;
}

export interface CreateLifeEventRequest {
  title: string;
  startDate: string;
  endDate?: string | null;
  category?: LifeEventCategory;
  summary?: string;
  bulletIds?: number[];
  entityIds?: number[];
}

export interface UpdateLifeEventRequest {
  title?: string;
  startDate?: string;
  endDate?: string | null;
  category?: LifeEventCategory;
  summary?: string;
}

// ---------------------------------------------------------------------------
// Phase 3 — Personal Wiki DTOs (`/api/deuxcer/wiki/*`)
// ---------------------------------------------------------------------------

export type WikiTargetType = (typeof WIKI_TARGET_TYPES)[number];
export type WikiRevisionSource = (typeof WIKI_REVISION_SOURCES)[number];
export type WikiExcerptMode = (typeof WIKI_EXCERPT_MODES)[number];
export type WikiTemplateGroupId = (typeof WIKI_TEMPLATE_GROUP_IDS)[number];

export interface WikiCustomFact {
  label: string;
  value: string;
}

export interface WikiResolvedLink {
  rawLabel: string;
  targetType: WikiTargetType | null;
  targetId: number | null;
  canonicalLabel: string | null;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  hasWikiPage: boolean;
  wikiPageId: number | null;
}

export interface WikiBacklinkRecord {
  sourcePageId: number;
  targetType: WikiTargetType;
  targetId: number;
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  rawLabel: string;
  updatedAt: string;
}

export interface WikiEntityLiveInfobox {
  kind: "entity";
  entityId: number;
  canonicalName: string;
  entityType: EntityType;
  aliases: string[];
  notes: string;
  mentionCount: number;
  bulletCount: number;
  dayCount: number;
  firstSeen: string | null;
  lastSeen: string | null;
  avgMood: number | null;
  moodLift: number | null;
  avgMeaningfulness: number | null;
  meaningfulnessDelta: number | null;
  topCoOccurringEntities: Array<{
    entityId: number;
    canonicalName: string;
    entityType: EntityType;
    coCount: number;
    wikiPageId: number | null;
  }>;
  topActivities: Array<{
    activityId: number;
    activityName: string;
    coCount: number;
  }>;
  linkedLifeEvents: Array<{
    id: number;
    title: string;
    startDate: string;
    endDate: string | null;
    category: LifeEventCategory;
    wikiPageId: number | null;
  }>;
}

export interface WikiLifeEventLiveInfobox {
  kind: "life_event";
  lifeEventId: number;
  title: string;
  aliases: string[];
  startDate: string;
  endDate: string | null;
  durationDays: number;
  category: LifeEventCategory;
  summary: string;
  linkedBulletCount: number;
  beforeAvgMood: number | null;
  duringAvgMood: number | null;
  afterAvgMood: number | null;
  duringVsBeforeMoodDelta: number | null;
  afterVsBeforeMoodDelta: number | null;
  duringAvgMeaningfulness: number | null;
  linkedEntities: Array<{
    entityId: number;
    canonicalName: string;
    entityType: EntityType;
    wikiPageId: number | null;
  }>;
}

export type WikiLiveInfobox = WikiEntityLiveInfobox | WikiLifeEventLiveInfobox;

export interface WikiPageCore {
  id: number;
  targetType: WikiTargetType;
  targetId: number;
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  bodyMd: string;
  lastDraftedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WikiPageSummaryRecord {
  id: number;
  targetType: WikiTargetType;
  targetId: number;
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  excerpt: string;
  hasBody: boolean;
  mentionCount: number;
  newMentionsCount: number;
  customFactsCount: number;
  backlinksCount: number;
  revisionCount: number;
  lastDraftedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WikiHubQuery {
  q?: string;
  targetType?: WikiTargetType;
  entityType?: EntityType;
  category?: LifeEventCategory;
  staleOnly?: boolean;
  sortBy?: "updated" | "name" | "mentions" | "stale";
  mode?: DataMode;
}

export interface WikiHubResponse {
  total: number;
  staleCount: number;
  items: WikiPageSummaryRecord[];
}

export interface WikiPageDetailResponse {
  page: WikiPageCore;
  customFacts: WikiCustomFact[];
  liveInfobox: WikiLiveInfobox;
  resolvedLinks: WikiResolvedLink[];
  backlinks: WikiBacklinkRecord[];
  newMentionsCount: number;
  revisionCount: number;
}

export interface WikiByTargetResponse {
  exists: boolean;
  page: WikiPageDetailResponse | null;
}

export interface CreateWikiPageRequest {
  targetType: WikiTargetType;
  targetId: number;
}

export interface UpdateWikiPageRequest {
  bodyMd?: string;
  customFacts?: WikiCustomFact[];
  summary?: string;
  source?: "manual" | "prompt_relay";
  markDrafted?: boolean;
}

export interface WikiRevisionRecord {
  id: number;
  pageId: number;
  bodyMd: string;
  customFacts: WikiCustomFact[];
  source: WikiRevisionSource;
  summary: string;
  createdAt: string;
}

export interface WikiRevisionsResponse {
  revisions: WikiRevisionRecord[];
}

export interface WikiLinkSuggestion {
  targetType: WikiTargetType;
  targetId: number;
  canonicalName: string;
  matchedAlias: string | null;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  hasWikiPage: boolean;
  wikiPageId: number | null;
}

export interface WikiLinkSuggestionsResponse {
  items: WikiLinkSuggestion[];
}

export type WikiListSpacing = "compact" | "comfortable" | "relaxed";
export type WikiTextAlign = "justify" | "left";

export interface WikiTypographySettings {
  fontSizePx: number;
  lineHeight: number;
  textAlign: WikiTextAlign;
  paragraphIndent: boolean;
  listSpacing: WikiListSpacing;
}

export interface WikiSettingsResponse {
  customInstructions: string;
  typography: WikiTypographySettings;
}

export interface WikiSettingsUpdateRequest {
  customInstructions?: string;
  typography?: Partial<WikiTypographySettings>;
}

export type CleanupBatchLimit = number | "all";

export interface WikiPromptRelayGenerateRequest {
  mode?: "full" | "incremental";
  letAiDecide?: boolean;
  templateSections?: string[];
  customHeadings?: string[];
  maxBullets?: number;
  includeAll?: boolean;
  excerptMode?: WikiExcerptMode;
  fullDayLimit?: number;
  pinnedDates?: string[];
  dateFrom?: string;
  dateTo?: string;
  extraKeywords?: string[];
  extraEntityIds?: number[];
  extraLifeEventIds?: number[];
  extraWikiPageIds?: number[];
  extraDateRanges?: RagDateRange[];
  includeCrossRefs?: boolean;
  excludedBulletIds?: number[];
}

export interface WikiPromptRelayHeaderStats {
  totalMentions: number;
  dayCount: number;
  firstSeen: string | null;
  lastSeen: string | null;
  avgMood: number | null;
  moodLift: number | null;
  avgMeaningfulness: number | null;
  topActivities: string[];
}

export interface WikiPromptRelayGenerateResponse {
  promptText: string;
  includedBulletsCount: number;
  totalAvailableBullets: number;
  anchorCount: number;
  estimatedTokens: number;
  excerptMode: WikiExcerptMode;
  fullDaysCount: number;
  headerStats: WikiPromptRelayHeaderStats;
  coOccurringNames: string[];
  templateGroup: {
    id: WikiTemplateGroupId;
    label: string;
    sections: string[];
  };
  mode: "full" | "incremental";
  customInstructionsApplied: boolean;
  evidenceItems?: RagEvidenceItem[];
  excludedCount?: number;
  crossRefBulletsCount?: number;
}

export interface WikiDiffLine {
  kind: "unchanged" | "added" | "removed";
  text: string;
  oldLineNo: number | null;
  newLineNo: number | null;
}

export interface WikiInfoDiffItem {
  kind: "added" | "removed" | "changed" | "unchanged";
  label: string;
  oldValue: string | null;
  newValue: string | null;
}

export interface WikiPromptRelayPreviewResponse {
  cleanedMarkdown: string;
  diffLines: WikiDiffLine[];
  stats: {
    added: number;
    removed: number;
    unchanged: number;
  };
  proposedInfo: WikiCustomFact[];
  currentInfo: WikiCustomFact[];
  infoDiff: WikiInfoDiffItem[];
  resolvedLinks: WikiResolvedLink[];
  dateCitations: string[];
}

// ---------------------------------------------------------------------------
// Phase 4 — Glass-Box RAG Prompt Generator DTOs (`/api/deuxcer/rag/*`)
// ---------------------------------------------------------------------------

export type RagMatchReason = (typeof RAG_MATCH_REASONS)[number];
export type RagRetrievalMode = "fts";

export interface RagDateRange {
  from: string;
  to: string;
  label?: string;
}

export interface RagRetrievalPlan {
  keywords: string[];
  entityIds: number[];
  lifeEventIds: number[];
  wikiPageIds: number[];
  dateRanges: RagDateRange[];
}

export interface RagPlanEntityChip {
  id: number;
  canonicalName: string;
  entityType: EntityType;
  wikiPageId: number | null;
}

export interface RagPlanLifeEventChip {
  id: number;
  title: string;
  startDate: string;
  endDate: string | null;
  category: LifeEventCategory;
  wikiPageId: number | null;
}

export interface RagPlanWikiPageChip {
  id: number;
  targetType: WikiTargetType;
  targetId: number;
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  similarity?: number | null;
}

export interface RagPlanResponse {
  plan: RagRetrievalPlan;
  resolvedEntities: RagPlanEntityChip[];
  resolvedLifeEvents: RagPlanLifeEventChip[];
  resolvedWikiPages: RagPlanWikiPageChip[];
  planningMs: number;
  catalog: {
    entities: RagPlanEntityChip[];
    lifeEvents: RagPlanLifeEventChip[];
    wikiPages: RagPlanWikiPageChip[];
    moodNames: string[];
  };
}

export interface RagPresetOptions {
  includeCrossRefs?: boolean;
  includeStatsSnapshot?: boolean;
  wikiFirstCompression?: boolean;
  maxBullets?: number;
  includeAll?: boolean;
  excerptMode?: WikiExcerptMode;
  fullDayLimit?: number;
}

export interface RagGenerateRequest extends RagPresetOptions {
  question: string;
  plan: RagRetrievalPlan;
  pinnedDates?: string[];
  excludedBulletIds?: number[];
  moodMode?: MoodMode;
}

export interface RagStatsSnapshot {
  scopeLabel: string;
  entryCount: number;
  dayCount: number;
  dateFrom: string | null;
  dateTo: string | null;
  avgMood: number | null;
  moodMode: MoodMode;
  avgMeaningfulness: number | null;
  avgWordCount: number | null;
  scales: Array<{
    name: string;
    avgValue: number;
    maxValue: number;
    unit: string;
    count: number;
  }>;
  topActivityLifts: Array<{
    name: string;
    count: number;
    avgMood: number;
    lift: number;
  }>;
}

export interface RagEvidenceItem {
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  bulletType: BulletType;
  moodName: string;
  moodValue: number;
  excerpt: string;
  isFullDayExpanded: boolean;
  isPinnedDate: boolean;
  matchReasons: RagMatchReason[];
  crossRefNote: string | null;
  score: number;
}

export interface RagPromptGenerateResponse {
  promptText: string;
  estimatedTokens: number;
  includedBulletsCount: number;
  totalAvailableBullets: number;
  includedWikiPagesCount: number;
  fullDaysCount: number;
  crossRefBulletsCount: number;
  statsSnapshot: RagStatsSnapshot | null;
  evidenceItems: RagEvidenceItem[];
  excludedCount: number;
  retrievalMode: RagRetrievalMode;
}

export interface RagQueryPresetRecord {
  id: number;
  name: string;
  question: string;
  plan: RagRetrievalPlan;
  options: RagPresetOptions;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRagPresetRequest {
  name: string;
  question: string;
  plan: RagRetrievalPlan;
  options?: RagPresetOptions;
}

export interface UpdateRagPresetRequest {
  name?: string;
  question?: string;
  plan?: RagRetrievalPlan;
  options?: RagPresetOptions;
}

// ---------------------------------------------------------------------------
// Phase 5 — Google OAuth Authentication & Drive appDataFolder Cloud Sync DTOs
// ---------------------------------------------------------------------------

export interface AuthUser {
  id: string;
  googleSub: string;
  email: string;
  name: string;
  avatarUrl: string | null;
}

export interface CloudSyncConflictInfo {
  localUpdatedAt: string | null;
  remoteModifiedAt: string | null;
  localEntryCount: number;
  remoteEntryCount: number | null;
  remoteRevision: number;
  localBaseRevision: number;
  reason: string;
}

export interface CloudSyncState {
  status: CloudSyncStatus;
  enabled: boolean;
  dirty: boolean;
  pendingChanges: boolean;
  lastSyncedAt: string | null;
  lastPulledAt: string | null;
  lastPushedAt: string | null;
  localRevision: number;
  remoteRevision: number | null;
  remoteModifiedAt: string | null;
  remoteSizeBytes: number | null;
  conflict: CloudSyncConflictInfo | null;
  lastError: string | null;
}

export interface AuthMeResponse {
  authenticated: boolean;
  authRequired: boolean;
  googleOAuthConfigured: boolean;
  user: AuthUser | null;
  cloudSync: CloudSyncState | null;
  legacyLocalDbAvailable: boolean;
  localDevHandoffAvailable?: boolean;
}

export interface LocalHandoffResponse {
  url: string;
  expiresAt: string;
}

export interface CloudSyncActionResponse {
  action:
    | "push"
    | "pull"
    | "resolve_keep_local"
    | "resolve_use_cloud"
    | "restore_upload"
    | "claim_legacy"
    | "recover_prev";
  syncState: CloudSyncState;
  message: string;
  importedEntries?: number;
  migratedGdriveUrl?: boolean;
}

export interface CloudSyncManifest {
  version: 1;
  revision: number;
  sha256: string;
  sizeBytes: number;
  entryCount: number;
  updatedAt: string;
  schemaVersion: string;
}

// ---------------------------------------------------------------------------
// Phase 5 Part B — Local-First OPFS SQLite-WASM & LWW Sync DTOs
// ---------------------------------------------------------------------------

export interface CloudSyncHeadResponse {
  exists: boolean;
  revision: number;
  sha256: string | null;
  entryCount: number;
  updatedAt: string | null;
  serverTime: string;
  hasRemotePrev: boolean;
  remotePrevModifiedAt: string | null;
  driveEnabled: boolean;
  syncState: CloudSyncState | null;
}

export interface CloudSyncSnapshotPushResponse {
  winner: "local" | "remote";
  isLwwOverride: boolean;
  prevSnapshotSaved: boolean;
  revision: number;
  sha256: string | null;
  entryCount: number;
  updatedAt: string;
  serverTime: string;
  syncState: CloudSyncState | null;
  message: string;
}

export interface LocalEngineSyncStatus {
  engineReady: boolean;
  engineType: "opfs-sahpool" | "server-fallback";
  storagePersisted: boolean;
  isOnline: boolean;
  syncing: boolean;
  dirty: boolean;
  pendingEditCount: number;
  baseRemoteRevision: number;
  lastSyncedAt: string | null;
  localUpdatedAt: string | null;
  hasLocalPrevSnapshot: boolean;
  localPrevSavedAt: string | null;
  hasRemotePrevSnapshot: boolean;
  sessionExpiredOffline: boolean;
  lastError: string | null;
}

// ---------------------------------------------------------------------------
// Phase 6 — DeuxCer Tasks MVP DTOs (`/api/deuxcer/tasks/*`)
// ---------------------------------------------------------------------------

export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskType = (typeof TASK_TYPES)[number];
export type TaskProjectKind = (typeof TASK_PROJECT_KINDS)[number];
export type TaskProjectStatus = (typeof TASK_PROJECT_STATUSES)[number];
export type TaskRecurUnit = (typeof TASK_RECUR_UNITS)[number];
export type TaskWeekday = (typeof TASK_WEEKDAYS)[number];
export type TaskImportSource = (typeof TASK_IMPORT_SOURCES)[number];
export type TaskViewKind = "today" | "tomorrow" | "upcoming" | "calendar" | "project" | "all";
export type TodaySubtab = "active" | "done";

export interface TaskRecurrenceRule {
  interval: number;
  unit: TaskRecurUnit;
  days: TaskWeekday[];
}

export interface TaskTermRecord {
  id: number;
  name: string;
  startDate: string | null;
  endDate: string | null;
  isArchived: boolean;
  sortOrder: number;
  projectCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskTermRequest {
  name: string;
  startDate?: string | null;
  endDate?: string | null;
  sortOrder?: number;
}

export interface UpdateTaskTermRequest {
  name?: string;
  startDate?: string | null;
  endDate?: string | null;
  isArchived?: boolean;
  sortOrder?: number;
}

export interface ArchiveTaskTermResponse {
  term: TaskTermRecord;
  archivedProjectCount: number;
}

export interface TaskProjectSummaryRecord {
  id: number;
  name: string;
  kind: TaskProjectKind;
  termId: number | null;
  termName: string | null;
  status: TaskProjectStatus;
  code: string;
  emoji: string;
  defaultPriority: TaskPriority;
  colorHex: string;
  notes: string;
  sortOrder: number;
  totalTasks: number;
  completedTasks: number;
  openTasks: number;
  overdueTasks: number;
  completionPct: number;
  nextDueDate: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskNoProjectCounts {
  totalTasks: number;
  completedTasks: number;
  openTasks: number;
  overdueTasks: number;
}

export interface TaskProjectsListResponse {
  projects: TaskProjectSummaryRecord[];
  noProjectCounts: TaskNoProjectCounts;
}

export interface CreateTaskProjectRequest {
  name: string;
  kind?: TaskProjectKind;
  termId?: number | null;
  status?: TaskProjectStatus;
  code?: string;
  emoji?: string;
  defaultPriority?: TaskPriority;
  colorHex?: string;
  notes?: string;
  sortOrder?: number;
}

export interface UpdateTaskProjectRequest {
  name?: string;
  kind?: TaskProjectKind;
  termId?: number | null;
  status?: TaskProjectStatus;
  code?: string;
  emoji?: string;
  defaultPriority?: TaskPriority;
  colorHex?: string;
  notes?: string;
  sortOrder?: number;
}

export interface TaskRecord {
  id: number;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  projectId: number | null;
  effectiveProjectId: number | null;
  projectName: string | null;
  projectCode?: string | null;
  projectEmoji?: string | null;
  projectKind: TaskProjectKind | null;
  projectColorHex: string | null;
  parentTaskId: number | null;
  doDate: string | null;
  dueDate: string | null;
  taskType: TaskType;
  effortMinutes: number | null;
  description: string;
  recurInterval: number | null;
  recurUnit: TaskRecurUnit | null;
  recurDays: TaskWeekday[];
  isRecurring: boolean;
  completedAt: string | null;
  importBatchId: string | null;
  sortOrder: number;
  subtaskCount: number;
  subtaskCompletedCount: number;
  subtasks?: TaskRecord[];
  isContextParent?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaskCompletionRecord {
  id: number;
  taskId: number | null;
  taskTitleSnapshot: string;
  completedAt: string;
  completedDate: string;
  dueDateSnapshot: string | null;
  wasOverdue: boolean | null;
  cycleTimeDays: number | null;
  snapshotProjectId: number | null;
  snapshotProjectName: string;
  snapshotProjectCode?: string | null;
  snapshotProjectEmoji?: string | null;
  snapshotPriority: TaskPriority;
  snapshotTaskType: TaskType;
  snapshotIsRecurring: boolean;
  snapshotIsSubtask: boolean;
  parentTaskId?: number | null;
  parentTask?: TaskRecord | null;
  createdAt: string;
}

export interface UpcomingAssessmentRecord {
  id: number;
  title: string;
  projectId: number | null;
  projectName: string | null;
  projectCode?: string | null;
  projectEmoji?: string | null;
  projectColorHex: string | null;
  dueDate: string;
  doDate: string | null;
  daysRemaining: number;
  priority: TaskPriority;
  subtaskCount: number;
  subtaskCompletedCount: number;
}

export interface TasksListQuery {
  view?: TaskViewKind;
  todaySubtab?: TodaySubtab;
  projectId?: number | "none";
  priority?: TaskPriority;
  taskType?: TaskType;
  dateFrom?: string;
  dateTo?: string;
  q?: string;
  localToday?: string;
  completedDate?: string;
  includeArchived?: boolean;
  mode?: DataMode;
}

export interface TasksListResponse {
  localToday: string;
  localTomorrow: string;
  tasks: TaskRecord[];
  overdueTasks: TaskRecord[];
  unscheduledTasks: TaskRecord[];
  todayDoneCompletions: TaskCompletionRecord[];
  upcomingAssessments: UpcomingAssessmentRecord[];
}

export interface CreateTaskRequest {
  title: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  projectId?: number | null;
  parentTaskId?: number | null;
  doDate?: string | null;
  dueDate?: string | null;
  taskType?: TaskType;
  effortMinutes?: number | null;
  description?: string;
  recurrence?: TaskRecurrenceRule | null;
  sortOrder?: number;
}

export interface UpdateTaskRequest {
  title?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  projectId?: number | null;
  parentTaskId?: number | null;
  doDate?: string | null;
  dueDate?: string | null;
  taskType?: TaskType;
  effortMinutes?: number | null;
  description?: string;
  recurrence?: TaskRecurrenceRule | null;
  sortOrder?: number;
}

export interface QuickCaptureToken {
  kind: "project" | "parentTask" | "priority" | "taskType" | "effort" | "doDate" | "dueDate" | "recurrence";
  raw: string;
  label: string;
}

export interface QuickCaptureParseResult {
  title: string;
  projectId: number | null;
  projectName: string | null;
  parentTaskId: number | null;
  parentTaskTitle: string | null;
  priority: TaskPriority | null;
  taskType: TaskType | null;
  effortMinutes: number | null;
  doDate: string | null;
  dueDate: string | null;
  doDateCleared: boolean;
  recurrence: TaskRecurrenceRule | null;
  tokens: QuickCaptureToken[];
}

export interface QuickCaptureTaskRequest {
  rawText: string;
  localToday: string;
  overrides?: Partial<CreateTaskRequest>;
}

export interface QuickCaptureTaskResponse {
  task: TaskRecord;
  parsedTokens: QuickCaptureParseResult;
}

export interface CompleteTaskUndoPayload {
  completionId: number;
  restoreStatus: TaskStatus;
  restoreDoDate: string | null;
  restoreDueDate: string | null;
  restoreCompletedAt: string | null;
}

export interface CompleteTaskResponse {
  task: TaskRecord;
  completion: TaskCompletionRecord;
  undoPayload: CompleteTaskUndoPayload;
  undoToken: string;
}

export interface UncompleteTaskRequest {
  completionId?: number;
  restoreStatus?: TaskStatus;
  restoreDoDate?: string | null;
  restoreDueDate?: string | null;
  restoreCompletedAt?: string | null;
}

export interface UncompleteTaskResponse {
  task: TaskRecord;
  removedCompletionId: number | null;
}

export interface RescheduleOverdueRequest {
  targetDate: string;
  localToday: string;
}

export interface RescheduleOverdueResponse {
  updatedCount: number;
  taskIds: number[];
}

export type TaskBatchAction =
  | "complete"
  | "reschedule"
  | "set_project"
  | "set_priority"
  | "duplicate"
  | "delete";

export interface BatchTasksRequest {
  taskIds: number[];
  action: TaskBatchAction;
  localToday?: string;
  doDate?: string | null;
  dueDate?: string | null;
  clearDoDate?: boolean;
  clearDueDate?: boolean;
  projectId?: number | null;
  priority?: TaskPriority;
}

export interface BatchTasksResponse {
  affectedCount: number;
  taskIds: number[];
  createdTaskIds?: number[];
}

// ---------------------------------------------------------------------------
// Phase 7 — AI Batch Import & Pacing Prompt Relay DTOs
// ---------------------------------------------------------------------------

export type TaskImportBatchSource = "ai_relay" | "notion";
export type TaskImportBatchStatus = "applied" | "undone";
export type TaskBatchRelayOutputMode = "flat" | "subtasks";

export interface TaskImportBatchRecord {
  id: string;
  source: TaskImportBatchSource;
  label: string;
  rawInputSummary: string;
  createdTaskIds: number[];
  createdProjectIds: number[];
  createdTaskCount: number;
  status: TaskImportBatchStatus;
  createdAt: string;
  undoneAt: string | null;
}

export interface TaskBatchRelayGenerateRequest {
  rawInput: string;
  pacingRules: string;
  startDate: string;
  hardDeadline?: string | null;
  targetProjectId?: number | null;
  defaultTaskType?: TaskType;
  outputMode: TaskBatchRelayOutputMode;
  parentTaskTitle?: string;
  includeWorkload: boolean;
  calendarDays?: number;
  mode?: DataMode;
}

export interface TaskBatchRelayWorkloadDay {
  date: string;
  weekday: string;
  taskCount: number;
  effortMinutes: number;
  assessmentCount: number;
}

export interface TaskBatchRelayGenerateResponse {
  promptText: string;
  estimatedTokens: number;
  calendarDays: number;
  startDate: string;
  endDate: string;
  workloadDaysIncluded: number;
  workloadSnapshot: TaskBatchRelayWorkloadDay[];
}

export interface TaskBatchRelayProposedItem {
  index: number;
  title: string;
  doDate: string | null;
  dueDate: string | null;
  effortMinutes: number | null;
  priority: TaskPriority;
  taskType: TaskType;
  notes: string;
}

export interface TaskBatchRelayPreviewRequest {
  rawJson: string;
  defaultProjectId?: number | null;
  defaultTaskType?: TaskType;
  dayShift?: number;
  mode?: DataMode;
}

export interface TaskBatchRelayDayBucket {
  date: string | null;
  weekday: string | null;
  existingEffortMinutes: number;
  existingTaskCount: number;
  existingAssessmentCount: number;
  proposedEffortMinutes: number;
  proposedTaskCount: number;
  items: TaskBatchRelayProposedItem[];
}

export interface TaskBatchRelayPreviewResponse {
  valid: boolean;
  errors: string[];
  warnings: string[];
  parentTitle: string | null;
  items: TaskBatchRelayProposedItem[];
  byDate: TaskBatchRelayDayBucket[];
  totalProposedEffortMinutes: number;
}

export interface TaskBatchRelayApplyItemInput {
  title: string;
  doDate?: string | null;
  dueDate?: string | null;
  effortMinutes?: number | null;
  priority?: TaskPriority;
  taskType?: TaskType;
  notes?: string;
}

export interface TaskBatchRelayApplyRequest {
  items: TaskBatchRelayApplyItemInput[];
  outputMode: TaskBatchRelayOutputMode;
  targetProjectId?: number | null;
  parentTaskTitle?: string;
  defaultTaskType?: TaskType;
  label?: string;
  rawInputSummary?: string;
}

export interface TaskBatchRelayApplyResponse {
  batch: TaskImportBatchRecord;
  createdTaskCount: number;
  parentTaskId: number | null;
}

export interface TaskBatchRelayUndoResponse {
  batch: TaskImportBatchRecord;
  deletedTaskCount: number;
  deletedProjectCount?: number;
}

// ---------------------------------------------------------------------------
// Phase 7 — One-Time Notion Ultimate Tasks 3.0 API Import DTOs (Online-Only)
// ---------------------------------------------------------------------------

export interface NotionTaskImportRequest {
  token: string;
  rootPageId?: string;
  tasksDatabaseId?: string;
  projectsDatabaseId?: string;
  tzOffsetMinutes?: number;
}

export interface NotionTaskImportSampleProject {
  name: string;
  emoji: string;
  status: TaskProjectStatus;
  alreadyImported: boolean;
}

export interface NotionTaskImportSampleTask {
  title: string;
  projectName: string;
  doDate: string | null;
  dueDate: string | null;
  isSubtask: boolean;
  alreadyImported: boolean;
}

export interface NotionTaskImportPreview {
  workspaceName: string | null;
  botName: string | null;
  rootPageTitle: string;
  tasksDatabaseTitle: string;
  projectsDatabaseTitle: string | null;
  activeProjectsFound: number;
  activeProjectsNew: number;
  activeProjectsExisting: number;
  openTasksFound: number;
  openTasksNew: number;
  openTasksExisting: number;
  openSubtasksFound: number;
  openSubtasksNew: number;
  openSubtasksExisting: number;
  skippedDoneTasks: number;
  skippedInactiveProjects: number;
  skippedOrphanSubtasks: number;
  sampleProjects: NotionTaskImportSampleProject[];
  sampleTasks: NotionTaskImportSampleTask[];
}

export interface NotionTaskImportResult {
  batch: TaskImportBatchRecord | null;
  workspaceName: string | null;
  projectsImported: number;
  tasksImported: number;
  subtasksImported: number;
  skippedExistingProjects: number;
  skippedExistingTasks: number;
  skippedDoneTasks: number;
  skippedInactiveProjects: number;
  skippedOrphanSubtasks: number;
}
