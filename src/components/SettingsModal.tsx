import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionableError,
  ActivityWithStatsRecord,
  AuthMeResponse,
  BulletHeaderRuleInput,
  BulletType,
  CloudSyncState,
  ConfigPublicState,
  ConfigSourceTestResponse,
  DataMode,
  ImportRunRecord,
  LocalEngineSyncStatus,
  MoodScore,
  MoodUpdateInput,
  NotionTaskImportPreview,
  NotionTaskImportResult,
  RegexMetricRuleInput,
  WikiListSpacing,
  WikiTypographySettings,
} from "../../shared/types.js";
import {
  BULLET_TYPES,
  BULLET_TYPE_LABELS,
  DEFAULT_WIKI_TYPOGRAPHY,
  MOOD_TIER_COLORS,
  MOOD_TIER_LABELS,
  WIKI_LIST_SPACING_PX,
} from "../../shared/constants.js";
import {
  ApiClientError,
  applyNotionTasksImportApi,
  downloadLocalOrServerBackupGz,
  fetchActivities,
  fetchMoods,
  fetchParsingSettings,
  fetchWikiSettings,
  getGoogleSignInUrl,
  previewNotionTasksImportApi,
  resetAllActivityOffsets,
  testConfigSource,
  triggerReparse,
  undoTaskImportBatchApi,
  updateActivityOffsets,
  updateConfigSources,
  updateMoods,
  updateParsingSettings,
  updateWikiSettingsApi,
} from "../api/client.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { DropdownSelect } from "./DropdownSelect.js";
import { Icon } from "./Icon.js";

export type SettingsTab =
  | "sync"
  | "moods"
  | "activities"
  | "parsing"
  | "wiki"
  | "tasks";

export interface SettingsModalProps {
  open: boolean;
  initialTab?: SettingsTab;
  mode: DataMode;
  isOnline?: boolean;
  localStatus?: LocalEngineSyncStatus | null;
  refreshTick?: number;
  config: ConfigPublicState | null;
  auth: AuthMeResponse | null;
  cloudSync: CloudSyncState | null;
  cloudSyncBusy: boolean;
  syncing?: boolean;
  onClose: () => void;
  onConfigUpdated: (next: ConfigPublicState) => void;
  onDataChanged: (result?: { reparsed?: ImportRunRecord }) => Promise<void>;
  onModeChange?: (mode: DataMode) => void;
  onSwitchToLive: () => void;
  onOpenImport?: () => void;
  onQuickSync?: () => void;
  onCloudPush: () => Promise<void>;
  onCloudPull: () => Promise<void>;
  onRestoreBackupFile: (file: File) => Promise<void>;
  onRecoverPrevSnapshot?: () => Promise<void>;
  onClaimLegacyDb: () => Promise<void>;
  onOpenSignIn: () => void;
  onSignOut: () => Promise<void>;
}

interface EditableMoodRow {
  localKey: string;
  id?: number;
  name: string;
  score: MoodScore;
  isMapped: boolean;
  colorHex: string;
  sortOrder: number;
  entryCount: number;
}

interface EditableHeaderRule {
  localKey: string;
  id?: number;
  headerText: string;
  bulletType: BulletType;
  isBuiltin: boolean;
  sortOrder: number;
}

interface EditableMetricRule {
  localKey: string;
  id?: number;
  slug: string;
  label: string;
  pattern: string;
  unit: string;
  minValue: string;
  maxValue: string;
  isBuiltin: boolean;
  enabled: boolean;
}

function validateRegexPattern(pattern: string): string | null {
  if (!pattern.trim()) return "Pattern is required.";
  try {
    new RegExp(pattern, "i");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid regular expression.";
  }
}

function roundOffset(value: number): number {
  const clamped = Math.max(-4, Math.min(4, value));
  return Math.round(clamped * 100) / 100;
}

function toActionable(err: unknown, fallback: string): ActionableError {
  if (err instanceof ApiClientError) {
    return {
      code: err.code,
      title: err.title,
      message: err.message,
      steps: err.steps,
      httpStatusHint: err.httpStatus,
      details: err.details,
    };
  }
  return {
    code: "INTERNAL_ERROR",
    title: "Request failed",
    message: err instanceof Error ? err.message : fallback,
    steps: [],
    httpStatusHint: 500,
  };
}

export function SettingsModal({
  open,
  initialTab = "sync",
  mode,
  isOnline = true,
  localStatus = null,
  refreshTick = 0,
  config,
  auth,
  cloudSync,
  cloudSyncBusy,
  syncing = false,
  onClose,
  onConfigUpdated,
  onDataChanged,
  onModeChange,
  onSwitchToLive,
  onOpenImport,
  onQuickSync,
  onCloudPush,
  onCloudPull,
  onRestoreBackupFile,
  onRecoverPrevSnapshot,
  onClaimLegacyDb,
  onOpenSignIn,
  onSignOut,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<ActionableError | null>(null);

  const reqSeqRef = useRef(0);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const keyCounterRef = useRef(1);
  const nextKey = (prefix: string) => `${prefix}-${keyCounterRef.current++}`;
  const [confirmClearGdrive, setConfirmClearGdrive] = useState(false);
  const [confirmResetAllOffsets, setConfirmResetAllOffsets] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [pendingRestoreFile, setPendingRestoreFile] = useState<File | null>(null);
  const [confirmClaimLegacy, setConfirmClaimLegacy] = useState(false);
  const [confirmRecoverPrev, setConfirmRecoverPrev] = useState(false);

  // Tab 1: Sync & Account
  const [gdriveFolderUrl, setGdriveFolderUrl] = useState("");
  const [gdriveTestResult, setGdriveTestResult] =
    useState<ConfigSourceTestResponse | null>(null);
  const [testingGdrive, setTestingGdrive] = useState(false);

  // Tab 2: Moods
  const [moodRows, setMoodRows] = useState<EditableMoodRow[]>([]);

  // Tab 3: Activity Offsets
  const [activities, setActivities] = useState<ActivityWithStatsRecord[]>([]);
  const [activityOffsets, setActivityOffsets] = useState<
    Record<number, number>
  >({});
  const [activitySearch, setActivitySearch] = useState("");

  // Tab 4: Parsing Rules
  const [headerRules, setHeaderRules] = useState<EditableHeaderRule[]>([]);
  const [metricRules, setMetricRules] = useState<EditableMetricRule[]>([]);

  // Tab 5: Personal Wiki (Typography + Global Prompt Instructions)
  const [wikiCustomInstructions, setWikiCustomInstructions] = useState("");
  const [savedWikiInstructions, setSavedWikiInstructions] = useState("");
  const [wikiTypography, setWikiTypography] = useState<WikiTypographySettings>(
    DEFAULT_WIKI_TYPOGRAPHY,
  );
  const [savedWikiTypography, setSavedWikiTypography] =
    useState<WikiTypographySettings>(DEFAULT_WIKI_TYPOGRAPHY);

  // Tab 6: Tasks (One-Time Notion Ultimate Tasks 3.0 API Import — transient token)
  const [notionToken, setNotionToken] = useState("");
  const [notionShowAdvanced, setNotionShowAdvanced] = useState(false);
  const [notionRootPageId, setNotionRootPageId] = useState("");
  const [notionTasksDbId, setNotionTasksDbId] = useState("");
  const [notionProjectsDbId, setNotionProjectsDbId] = useState("");
  const [notionPreview, setNotionPreview] =
    useState<NotionTaskImportPreview | null>(null);
  const [notionPreviewLoading, setNotionPreviewLoading] = useState(false);
  const [notionApplying, setNotionApplying] = useState(false);
  const [notionLastResult, setNotionLastResult] =
    useState<NotionTaskImportResult | null>(null);
  const [notionUndoing, setNotionUndoing] = useState(false);

  const isDemo = mode === "demo";

  useEffect(() => {
    if (open) setActiveTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) {
      // Never retain Notion token in state once Settings closes
      setNotionToken("");
      setNotionPreview(null);
      return;
    }
    setNotionLastResult(null);
    setGdriveFolderUrl("");
    setGdriveTestResult(null);
    setConfirmClearGdrive(false);
    setConfirmResetAllOffsets(false);
    setConfirmDiscard(false);
    setPendingRestoreFile(null);
    setConfirmClaimLegacy(false);
    setConfirmRecoverPrev(false);
    setStatusMessage(null);
    setError(null);
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;

    const seq = ++reqSeqRef.current;
    setLoading(true);

    Promise.all([
      fetchMoods(mode),
      fetchActivities(undefined, mode),
      fetchParsingSettings(mode),
      fetchWikiSettings(mode),
    ])
      .then(([moodsRes, actRes, parseRes, wikiRes]) => {
        if (reqSeqRef.current !== seq) return;
        setWikiCustomInstructions(wikiRes.customInstructions);
        setSavedWikiInstructions(wikiRes.customInstructions);
        if (wikiRes.typography) {
          setWikiTypography(wikiRes.typography);
          setSavedWikiTypography(wikiRes.typography);
        }
        setMoodRows(
          moodsRes.moods.map((m) => ({
            localKey: `mood-${m.id}`,
            id: m.id,
            name: m.name,
            score: m.score,
            isMapped: m.isMapped,
            colorHex: m.colorHex ?? MOOD_TIER_COLORS[m.score],
            sortOrder: m.sortOrder,
            entryCount: m.entryCount ?? 0,
          })),
        );
        setActivities(actRes.activities);
        const initialOffsets: Record<number, number> = {};
        for (const a of actRes.activities) {
          initialOffsets[a.id] = a.moodOffset;
        }
        setActivityOffsets(initialOffsets);
        setHeaderRules(
          parseRes.headerRules.map((h) => ({
            localKey: `hdr-${h.id}`,
            id: h.id,
            headerText: h.headerText,
            bulletType: h.bulletType,
            isBuiltin: h.isBuiltin,
            sortOrder: h.sortOrder,
          })),
        );
        setMetricRules(
          parseRes.metricRules.map((r) => ({
            localKey: `met-${r.id}`,
            id: r.id,
            slug: r.slug,
            label: r.label,
            pattern: r.pattern,
            unit: r.unit,
            minValue: r.minValue === null ? "" : String(r.minValue),
            maxValue: r.maxValue === null ? "" : String(r.maxValue),
            isBuiltin: r.isBuiltin,
            enabled: r.enabled,
          })),
        );
      })
      .catch((err: unknown) => {
        if (reqSeqRef.current !== seq) return;
        setError(toActionable(err, "Failed to load settings."));
      })
      .finally(() => {
        if (reqSeqRef.current === seq) setLoading(false);
      });
  }, [open, mode, refreshTick]);

  const unmappedMoodsCount = useMemo(
    () => moodRows.filter((m) => !m.isMapped).length,
    [moodRows],
  );

  const filteredActivities = useMemo(() => {
    const q = activitySearch.trim().toLowerCase();
    if (!q) return activities;
    return activities.filter((a) => a.name.toLowerCase().includes(q));
  }, [activities, activitySearch]);

  const dirtyActivityCount = useMemo(() => {
    let count = 0;
    for (const a of activities) {
      const edited = activityOffsets[a.id] ?? 0;
      if (Math.abs(edited - a.moodOffset) > 0.0001) count += 1;
    }
    return count;
  }, [activities, activityOffsets]);

  const regexErrors = useMemo(() => {
    const map: Record<string, string | null> = {};
    for (const r of metricRules) {
      map[r.localKey] = validateRegexPattern(r.pattern);
    }
    return map;
  }, [metricRules]);

  const hasRegexError = useMemo(
    () => Object.values(regexErrors).some(Boolean),
    [regexErrors],
  );

  const requestCloseRef = useRef<() => void>(() => onClose());
  useModalFocusTrap(open, modalRef, {
    onEscape: () => requestCloseRef.current(),
  });

  if (!open) return null;

  const clearFeedback = () => {
    setStatusMessage(null);
    setError(null);
  };

  const handleTestGdrive = async () => {
    clearFeedback();
    setTestingGdrive(true);
    try {
      const value = gdriveFolderUrl.trim() || undefined;
      const res = await testConfigSource({ source: "gdrive", value }, mode);
      setGdriveTestResult(res);
    } catch (err) {
      setError(toActionable(err, "Source test failed."));
    } finally {
      setTestingGdrive(false);
    }
  };

  const handleSaveSources = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const payload: { gdriveFolderUrl?: string | null } = {};
      if (gdriveFolderUrl.trim().length > 0) {
        payload.gdriveFolderUrl = gdriveFolderUrl.trim();
      }
      const updated = await updateConfigSources(payload);
      onConfigUpdated(updated);
      setGdriveFolderUrl("");
      setStatusMessage("Google Drive CSV sync URL saved to your database.");
    } catch (err) {
      setError(toActionable(err, "Failed to save sync settings."));
    } finally {
      setSaving(false);
    }
  };

  const handleClearGdrive = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const updated = await updateConfigSources({ gdriveFolderUrl: null });
      onConfigUpdated(updated);
      setGdriveFolderUrl("");
      setGdriveTestResult(null);
      setStatusMessage("Google Drive URL cleared.");
    } catch (err) {
      setError(toActionable(err, "Failed to clear source."));
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRestoreFile = async () => {
    if (!pendingRestoreFile) return;
    const file = pendingRestoreFile;
    setPendingRestoreFile(null);
    clearFeedback();
    setSaving(true);
    try {
      await onRestoreBackupFile(file);
      setStatusMessage(`Restored backup from "${file.name}".`);
    } catch (err) {
      setError(toActionable(err, "Failed to restore backup file."));
    } finally {
      setSaving(false);
    }
  };

  const handleClaimLegacy = async () => {
    setConfirmClaimLegacy(false);
    clearFeedback();
    setSaving(true);
    try {
      await onClaimLegacyDb();
      setStatusMessage("Imported existing local database into your account.");
    } catch (err) {
      setError(toActionable(err, "Failed to import existing local database."));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMoods = async (alsoReparse: boolean) => {
    clearFeedback();
    const trimmed = moodRows.map((m) => ({
      ...m,
      name: m.name.trim().toLowerCase(),
    }));
    if (trimmed.some((m) => !m.name)) {
      setError({
        code: "VALIDATION_ERROR",
        title: "Invalid mood row",
        message: "Every mood row must have a non-empty name.",
        steps: [],
        httpStatusHint: 400,
      });
      return;
    }
    const seen = new Set<string>();
    for (const m of trimmed) {
      if (seen.has(m.name)) {
        setError({
          code: "VALIDATION_ERROR",
          title: "Duplicate mood name",
          message: `Duplicate mood name: "${m.name}".`,
          steps: [],
          httpStatusHint: 400,
        });
        return;
      }
      seen.add(m.name);
    }

    setSaving(true);
    try {
      const payload: MoodUpdateInput[] = trimmed.map((m) => ({
        ...(m.id !== undefined ? { id: m.id } : {}),
        name: m.name,
        score: m.score,
        colorHex: m.colorHex || MOOD_TIER_COLORS[m.score],
        sortOrder: m.sortOrder,
      }));
      const res = await updateMoods({ moods: payload });
      setMoodRows(
        res.moods.map((m) => ({
          localKey: `mood-${m.id}`,
          id: m.id,
          name: m.name,
          score: m.score,
          isMapped: m.isMapped,
          colorHex: m.colorHex ?? MOOD_TIER_COLORS[m.score],
          sortOrder: m.sortOrder,
          entryCount: m.entryCount ?? 0,
        })),
      );
      if (alsoReparse && !isDemo) {
        const reparsed = await triggerReparse();
        await onDataChanged({ reparsed });
        setStatusMessage(
          `Mood mappings saved and ${reparsed.rowsTotal} entries re-parsed.`,
        );
      } else {
        await onDataChanged();
        setStatusMessage("Mood mappings saved.");
      }
    } catch (err) {
      setError(toActionable(err, "Failed to save mood mappings."));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveOffsets = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const updates = activities
        .filter(
          (a) =>
            Math.abs((activityOffsets[a.id] ?? 0) - a.moodOffset) > 0.0001,
        )
        .map((a) => ({
          id: a.id,
          moodOffset: roundOffset(activityOffsets[a.id] ?? 0),
        }));
      if (updates.length === 0) {
        setStatusMessage("No offset changes to save.");
        setSaving(false);
        return;
      }
      const res = await updateActivityOffsets(updates);
      setActivities(res.activities);
      const nextOffsets: Record<number, number> = {};
      for (const a of res.activities) {
        nextOffsets[a.id] = a.moodOffset;
      }
      setActivityOffsets(nextOffsets);
      await onDataChanged();
      setStatusMessage(`Updated ${updates.length} activity mood offset(s).`);
    } catch (err) {
      setError(toActionable(err, "Failed to save activity offsets."));
    } finally {
      setSaving(false);
    }
  };

  const handleResetAllOffsets = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const res = await resetAllActivityOffsets();
      setActivities(res.activities);
      const nextOffsets: Record<number, number> = {};
      for (const a of res.activities) {
        nextOffsets[a.id] = a.moodOffset;
      }
      setActivityOffsets(nextOffsets);
      await onDataChanged();
      setStatusMessage("All activity mood offsets reset to 0.");
    } catch (err) {
      setError(toActionable(err, "Failed to reset activity offsets."));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveParsingRules = async (alsoReparse: boolean) => {
    clearFeedback();
    if (hasRegexError) {
      setError({
        code: "VALIDATION_ERROR",
        title: "Invalid regex pattern",
        message: "Fix invalid regex pattern errors before saving.",
        steps: [],
        httpStatusHint: 400,
      });
      return;
    }
    if (headerRules.some((h) => !h.headerText.trim())) {
      setError({
        code: "VALIDATION_ERROR",
        title: "Invalid header rule",
        message: "Every bullet header rule must have header text.",
        steps: [],
        httpStatusHint: 400,
      });
      return;
    }
    if (metricRules.some((r) => !r.slug.trim() || !r.label.trim())) {
      setError({
        code: "VALIDATION_ERROR",
        title: "Invalid metric rule",
        message: "Every regex metric rule must have a slug and label.",
        steps: [],
        httpStatusHint: 400,
      });
      return;
    }

    setSaving(true);
    try {
      const headerPayload: BulletHeaderRuleInput[] = headerRules.map(
        (h, idx) => ({
          ...(h.id !== undefined ? { id: h.id } : {}),
          headerText: h.headerText.trim(),
          bulletType: h.bulletType,
          sortOrder: h.sortOrder || (idx + 1) * 10,
        }),
      );
      const metricPayload: RegexMetricRuleInput[] = metricRules.map((r) => ({
        ...(r.id !== undefined ? { id: r.id } : {}),
        slug: r.slug.trim(),
        label: r.label.trim(),
        pattern: r.pattern.trim(),
        unit: r.unit.trim(),
        minValue: r.minValue.trim() === "" ? null : Number(r.minValue),
        maxValue: r.maxValue.trim() === "" ? null : Number(r.maxValue),
        enabled: r.enabled,
      }));
      const res = await updateParsingSettings({
        headerRules: headerPayload,
        metricRules: metricPayload,
      });
      setHeaderRules(
        res.headerRules.map((h) => ({
          localKey: `hdr-${h.id}`,
          id: h.id,
          headerText: h.headerText,
          bulletType: h.bulletType,
          isBuiltin: h.isBuiltin,
          sortOrder: h.sortOrder,
        })),
      );
      setMetricRules(
        res.metricRules.map((r) => ({
          localKey: `met-${r.id}`,
          id: r.id,
          slug: r.slug,
          label: r.label,
          pattern: r.pattern,
          unit: r.unit,
          minValue: r.minValue === null ? "" : String(r.minValue),
          maxValue: r.maxValue === null ? "" : String(r.maxValue),
          isBuiltin: r.isBuiltin,
          enabled: r.enabled,
        })),
      );
      if (alsoReparse && !isDemo) {
        const reparsed = await triggerReparse();
        await onDataChanged({ reparsed });
        setStatusMessage(
          `Parsing rules saved and ${reparsed.rowsTotal} entries re-parsed.`,
        );
      } else {
        await onDataChanged();
        setStatusMessage("Parsing rules saved.");
      }
    } catch (err) {
      setError(toActionable(err, "Failed to save parsing rules."));
    } finally {
      setSaving(false);
    }
  };

  const handleReparseOnly = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const reparsed = await triggerReparse();
      await onDataChanged({ reparsed });
      setStatusMessage(
        `Re-parsed ${reparsed.rowsTotal} entries (${reparsed.warnings.length} warning${reparsed.warnings.length === 1 ? "" : "s"}).`,
      );
    } catch (err) {
      setError(toActionable(err, "Failed to re-parse entries."));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveWikiSettings = async () => {
    clearFeedback();
    setSaving(true);
    try {
      const res = await updateWikiSettingsApi({
        customInstructions: wikiCustomInstructions,
        typography: wikiTypography,
      });
      setWikiCustomInstructions(res.customInstructions);
      setSavedWikiInstructions(res.customInstructions);
      setWikiTypography(res.typography);
      setSavedWikiTypography(res.typography);
      await onDataChanged();
      setStatusMessage("Wiki typography and prompt settings saved.");
    } catch (err) {
      setError(toActionable(err, "Failed to save Wiki settings."));
    } finally {
      setSaving(false);
    }
  };

  const handlePreviewNotion = async () => {
    if (isDemo || !isOnline || !notionToken.trim()) return;
    clearFeedback();
    setNotionLastResult(null);
    setNotionPreviewLoading(true);
    try {
      const res = await previewNotionTasksImportApi({
        token: notionToken.trim(),
        rootPageId: notionRootPageId.trim() || undefined,
        tasksDatabaseId: notionTasksDbId.trim() || undefined,
        projectsDatabaseId: notionProjectsDbId.trim() || undefined,
        tzOffsetMinutes: new Date().getTimezoneOffset(),
      });
      setNotionPreview(res);
    } catch (err) {
      setNotionPreview(null);
      setError(toActionable(err, "Failed to preview Notion import."));
    } finally {
      setNotionPreviewLoading(false);
    }
  };

  const handleApplyNotion = async () => {
    if (isDemo || !isOnline || !notionToken.trim()) return;
    clearFeedback();
    setNotionApplying(true);
    try {
      const res = await applyNotionTasksImportApi({
        token: notionToken.trim(),
        rootPageId: notionRootPageId.trim() || undefined,
        tasksDatabaseId: notionTasksDbId.trim() || undefined,
        projectsDatabaseId: notionProjectsDbId.trim() || undefined,
        tzOffsetMinutes: new Date().getTimezoneOffset(),
      });
      setNotionLastResult(res);
      setNotionPreview(null);
      setNotionToken("");
      await onDataChanged();
      if (res.projectsImported + res.tasksImported + res.subtasksImported === 0) {
        setStatusMessage("No new Notion items to import (all already exist).");
      } else {
        setStatusMessage(
          `Imported ${res.projectsImported} project(s), ${res.tasksImported} task(s), and ${res.subtasksImported} subtask(s).`,
        );
      }
    } catch (err) {
      setError(toActionable(err, "Failed to import from Notion."));
    } finally {
      setNotionApplying(false);
    }
  };

  const handleUndoNotionBatch = async () => {
    const batchId = notionLastResult?.batch?.id;
    if (!batchId || isDemo) return;
    clearFeedback();
    setNotionUndoing(true);
    try {
      const res = await undoTaskImportBatchApi(batchId);
      setNotionLastResult(null);
      await onDataChanged();
      setStatusMessage(
        `Undid Notion import — removed ${res.deletedTaskCount} task(s) and ${res.deletedProjectCount ?? 0} empty project(s).`,
      );
    } catch (err) {
      setError(toActionable(err, "Failed to undo Notion import."));
    } finally {
      setNotionUndoing(false);
    }
  };

  const wikiDirty =
    wikiCustomInstructions.trim() !== savedWikiInstructions.trim() ||
    JSON.stringify(wikiTypography) !== JSON.stringify(savedWikiTypography);

  const hasAnyUnsaved =
    !isDemo &&
    (dirtyActivityCount > 0 ||
      wikiDirty ||
      Boolean(gdriveFolderUrl.trim()));

  const requestClose = () => {
    if (saving) return;
    if (hasAnyUnsaved && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };
  requestCloseRef.current = requestClose;

  const nonZeroOffsetsCount = activities.filter(
    (a) => Math.abs(activityOffsets[a.id] ?? a.moodOffset) > 0.0001,
  ).length;

  const settingsTabList: SettingsTab[] = [
    "sync",
    "moods",
    "activities",
    "parsing",
    "wiki",
    "tasks",
  ];

  const handleSettingsTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % settingsTabList.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + settingsTabList.length) % settingsTabList.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = settingsTabList.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      clearFeedback();
      setActiveTab(settingsTabList[nextIdx]);
      const buttons =
        e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
          '[role="tab"]',
        );
      buttons?.[nextIdx]?.focus();
    }
  };

  return (
    <div
      className="dc-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal is-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-settings-modal-title"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-settings-modal-title" className="dc-modal-title">
              Settings
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close settings modal"
            disabled={saving}
            onClick={requestClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        {confirmDiscard && (
          <div
            className="dc-alert is-warning"
            role="alert"
            style={{ margin: "12px 20px 0" }}
          >
            <div className="dc-alert-content">
              <div className="dc-alert-title">Discard unsaved changes?</div>
              <div className="dc-alert-body">
                You have unsaved edits in one or more Settings tabs.
              </div>
            </div>
            <div className="dc-alert-actions">
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep Editing
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-danger dc-btn-sm"
                onClick={() => {
                  setConfirmDiscard(false);
                  onClose();
                }}
              >
                Discard &amp; Close
              </button>
            </div>
          </div>
        )}

        <div className="dc-tabs" role="tablist" aria-label="Settings sections">
          {(
            [
              { id: "sync", label: "Sync & Account" },
              {
                id: "moods",
                label:
                  unmappedMoodsCount > 0
                    ? `Moods (${unmappedMoodsCount})`
                    : "Moods",
              },
              { id: "activities", label: "Activity Offsets" },
              { id: "parsing", label: "Parsing Rules" },
              { id: "wiki", label: "Wiki" },
              { id: "tasks", label: "Tasks" },
            ] as const
          ).map((tab, idx) => {
            const isDirty =
              (tab.id === "activities" && dirtyActivityCount > 0) ||
              (tab.id === "wiki" && wikiDirty) ||
              (tab.id === "sync" && Boolean(gdriveFolderUrl.trim()));
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                tabIndex={activeTab === tab.id ? 0 : -1}
                className={`dc-tab-btn${activeTab === tab.id ? " is-active" : ""}`}
                onClick={() => {
                  clearFeedback();
                  setActiveTab(tab.id);
                }}
                onKeyDown={(e) => handleSettingsTabKeyDown(e, idx)}
                data-testid={`settings-tab-${tab.id}`}
              >
                {tab.label}
                {isDirty && !isDemo && (
                  <span
                    className="dc-dirty-dot"
                    aria-label="Has unsaved changes"
                    title="Unsaved changes"
                  />
                )}
              </button>
            );
          })}
        </div>

        <div className="dc-modal-body">
          {isDemo && (
            <div className="dc-alert is-warning" role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-title">Viewing Demo Mode</div>
                <div className="dc-alert-body">
                  Settings belong to your live SQLite database and are read-only
                  while previewing demo data.
                </div>
              </div>
              <div className="dc-alert-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  onClick={onSwitchToLive}
                >
                  Switch to Live
                </button>
              </div>
            </div>
          )}

          {statusMessage && (
            <div className="dc-alert is-success" role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{statusMessage}</div>
              </div>
            </div>
          )}

          {error && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-title">{error.title}</div>
                <div className="dc-alert-body">{error.message}</div>
              </div>
            </div>
          )}

          {activeTab === "sync" && (
            <>
              {onModeChange && (
                <div
                  className="dc-settings-section"
                  data-testid="settings-data-mode-card"
                >
                  <div className="dc-settings-section-head">
                    <div>
                      <h3 className="dc-settings-section-title">
                        Workspace Data Mode
                      </h3>
                      <p
                        className="dc-field-hint"
                        style={{ margin: "2px 0 0" }}
                      >
                        Switch between the read-only Demo sandbox and your private Live database.
                      </p>
                    </div>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Data source mode"
                    >
                      <button
                        type="button"
                        aria-pressed={isDemo}
                        className={`dc-segmented-btn is-demo ${isDemo ? "is-active" : ""}`}
                        onClick={() => onModeChange("demo")}
                        data-testid="settings-mode-demo"
                      >
                        Demo
                      </button>
                      <button
                        type="button"
                        aria-pressed={!isDemo}
                        className={`dc-segmented-btn is-accent ${!isDemo ? "is-active" : ""}`}
                        onClick={() => onModeChange("live")}
                        data-testid="settings-mode-live"
                      >
                        Live
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Card 1: Google Account & Cross-Device App Backup */}
              <div
                className="dc-settings-section"
                data-testid="settings-cloud-backup-card"
              >
                <div className="dc-settings-section-head">
                  <div>
                    <h3 className="dc-settings-section-title">
                      Google Account &amp; Cross-Device App Backup
                    </h3>
                    <p
                      className="dc-field-hint"
                      style={{ margin: "2px 0 0" }}
                    >
                      Backs up your entire private database (journals, entities,
                      life events, wiki pages, and settings) to your Google
                      Drive App Backup folder (<code className="dc-mono">appDataFolder</code>).
                    </p>
                  </div>
                  <span
                    className={`dc-badge dc-mono ${
                      cloudSync?.status === "synced"
                        ? "dc-badge-positive"
                        : cloudSync?.status === "conflict" ||
                            cloudSync?.status === "reauth_required" ||
                            cloudSync?.status === "error"
                          ? "dc-badge-warning"
                          : ""
                    }`}
                  >
                    {!auth?.authRequired
                      ? "Local Single-DB Mode"
                      : !auth.authenticated
                        ? "Signed Out"
                        : cloudSync?.status === "synced"
                          ? "Synced"
                          : cloudSync?.status === "syncing"
                            ? "Syncing…"
                            : cloudSync?.status === "dirty"
                              ? "Pending Auto-Backup (~15s)"
                              : cloudSync?.status === "conflict"
                                ? "Conflict"
                                : cloudSync?.status === "reauth_required"
                                  ? "Reconnect Required"
                                  : cloudSync?.status === "error"
                                    ? "Error"
                                    : cloudSync?.enabled
                                      ? "Ready"
                                      : "Backup Disabled"}
                  </span>
                </div>

                {auth?.authRequired && !auth.authenticated && (
                  <div className="dc-alert" role="status">
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Sign in to enable Live Mode &amp; Cloud Backup
                      </div>
                      <div className="dc-alert-body">
                        Sign in with any Google account to isolate your data and
                        sync automatically across devices.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-primary dc-btn-sm"
                        disabled={!isOnline}
                        title={!isOnline ? "Offline — Google Sign-In requires internet" : undefined}
                        onClick={onOpenSignIn}
                      >
                        <Icon name="logIn" size={13} />
                        {!isOnline ? "Sign in (Offline)" : "Sign in with Google"}
                      </button>
                    </div>
                  </div>
                )}

                {auth?.authenticated && auth.user && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 12px",
                      border: "1px solid var(--dc-border-hairline)",
                      borderRadius: "var(--dc-radius-control)",
                      background: "var(--dc-bg-raised)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                      {auth.user.avatarUrl ? (
                        <img
                          src={auth.user.avatarUrl}
                          alt=""
                          referrerPolicy="no-referrer"
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: "50%",
                            objectFit: "cover",
                          }}
                        />
                      ) : (
                        <div
                          style={{
                            width: 30,
                            height: 30,
                            borderRadius: "50%",
                            background: "var(--dc-accent-soft)",
                            border: "1px solid var(--dc-accent-border)",
                            color: "var(--dc-accent-text)",
                            display: "inline-flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontWeight: 600,
                          }}
                        >
                          {(auth.user.name || auth.user.email).charAt(0).toUpperCase()}
                        </div>
                      )}
                      <div>
                        <div style={{ fontWeight: 600, fontSize: 13 }}>
                          {auth.user.name}
                        </div>
                        <div className="dc-field-hint dc-mono">
                          {auth.user.email}
                          {cloudSync?.lastSyncedAt
                            ? ` · Last synced ${new Date(cloudSync.lastSyncedAt).toLocaleString()}`
                            : ""}
                          {cloudSync?.remoteRevision
                            ? ` · rev ${cloudSync.remoteRevision}`
                            : ""}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {cloudSync?.status === "reauth_required" && (
                        isOnline ? (
                          <a
                            href={getGoogleSignInUrl("/?mode=live", true)}
                            className="dc-btn dc-btn-primary dc-btn-sm"
                            style={{ textDecoration: "none" }}
                          >
                            Reconnect Google
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="dc-btn dc-btn-primary dc-btn-sm"
                            disabled
                            title="Offline — Reconnect Google requires internet"
                          >
                            Reconnect Google (Offline)
                          </button>
                        )
                      )}
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-sm"
                        disabled={saving || cloudSyncBusy || !isOnline}
                        title={!isOnline ? "Sign out when back online to avoid losing unsynced offline edits" : undefined}
                        onClick={() => void onSignOut()}
                      >
                        <Icon name="logOut" size={13} />
                        Sign Out
                      </button>
                    </div>
                  </div>
                )}

                {!isDemo && cloudSync?.status === "conflict" && cloudSync.conflict && (
                  <div className="dc-alert is-warning" role="alert">
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Cloud Backup Conflict Detected
                      </div>
                      <div className="dc-alert-body">
                        {cloudSync.conflict.reason} Close Settings to choose
                        between your local copy and the Google Drive backup in
                        the top conflict banner.
                      </div>
                    </div>
                  </div>
                )}

                {!isDemo &&
                  (cloudSync?.status === "error" ||
                    cloudSync?.status === "reauth_required") &&
                  cloudSync.lastError && (
                    <div
                      className={`dc-alert ${cloudSync.status === "reauth_required" ? "is-warning" : "is-error"}`}
                      role="alert"
                    >
                      <div className="dc-alert-content">
                        <div className="dc-alert-title">
                          {cloudSync.status === "reauth_required"
                            ? "Google reconnection required"
                            : "Cloud backup error"}
                        </div>
                        <div className="dc-alert-body">
                          {cloudSync.lastError}
                        </div>
                      </div>
                    </div>
                  )}

                {!isDemo && (
                  <div
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                      alignItems: "center",
                    }}
                  >
                    {auth?.authenticated && (
                      <>
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={
                            saving || cloudSyncBusy || !cloudSync?.enabled || !isOnline
                          }
                          title={!isOnline ? "Offline — Cloud backup resumes automatically on reconnect" : undefined}
                          onClick={() => void onCloudPush()}
                          data-testid="settings-cloud-push-btn"
                        >
                          <Icon name="upload" size={13} />
                          {!isOnline
                            ? "Backup Now (Offline)"
                            : cloudSyncBusy
                              ? "Syncing…"
                              : "Backup Now"}
                        </button>
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={
                            saving || cloudSyncBusy || !cloudSync?.enabled || !isOnline
                          }
                          title={!isOnline ? "Offline — Cloud restore requires internet" : undefined}
                          onClick={() => void onCloudPull()}
                          data-testid="settings-cloud-pull-btn"
                        >
                          <Icon name="cloud" size={13} />
                          {!isOnline ? "Restore from Cloud (Offline)" : "Restore from Cloud"}
                        </button>
                      </>
                    )}

                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      disabled={saving || cloudSyncBusy}
                      onClick={async () => {
                        clearFeedback();
                        try {
                          await downloadLocalOrServerBackupGz();
                          setStatusMessage("Backup (.db.gz) download started.");
                        } catch (err) {
                          setError(toActionable(err, "Failed to export backup."));
                        }
                      }}
                      data-testid="settings-download-backup-btn"
                    >
                      <Icon name="download" size={13} />
                      Download Backup (.db.gz)
                    </button>

                    {(auth?.authenticated || localStatus?.engineType === "opfs-sahpool") && (
                      <>
                        <input
                          ref={backupFileInputRef}
                          type="file"
                          accept=".db,.gz,.db.gz"
                          className="dc-sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            if (f) setPendingRestoreFile(f);
                          }}
                        />
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={saving || cloudSyncBusy}
                          onClick={() => backupFileInputRef.current?.click()}
                          data-testid="settings-upload-backup-btn"
                        >
                          <Icon name="upload" size={13} />
                          Restore from File (.db / .db.gz)
                        </button>
                      </>
                    )}

                    {onRecoverPrevSnapshot &&
                      (localStatus?.hasLocalPrevSnapshot ||
                        (isOnline && localStatus?.hasRemotePrevSnapshot)) && (
                        <button
                          type="button"
                          className="dc-btn dc-btn-quiet dc-btn-sm"
                          disabled={saving || cloudSyncBusy}
                          onClick={() => setConfirmRecoverPrev(true)}
                          data-testid="settings-recover-prev-btn"
                          title="Restore the 1-copy rolling previous snapshot saved before your last sync or restore overwrite"
                        >
                          <Icon name="history" size={13} />
                          Recover Previous Snapshot
                        </button>
                      )}
                  </div>
                )}

                {confirmRecoverPrev && onRecoverPrevSnapshot && (
                  <div
                    className="dc-alert is-warning"
                    role="alert"
                    data-testid="settings-recover-prev-confirm"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Recover rolling previous snapshot?
                      </div>
                      <div className="dc-alert-body">
                        Restores the safety snapshot (
                        {localStatus?.hasLocalPrevSnapshot
                          ? "local OPFS prev.db"
                          : "Google Drive deuxcer-backup-prev.db.gz"}
                        ). Your current database will be swapped into the
                        previous slot so you can switch back if needed.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => setConfirmRecoverPrev(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-primary dc-btn-sm"
                        disabled={saving || cloudSyncBusy}
                        onClick={async () => {
                          setConfirmRecoverPrev(false);
                          clearFeedback();
                          setSaving(true);
                          try {
                            await onRecoverPrevSnapshot();
                            setStatusMessage("Previous snapshot recovered.");
                          } catch (err) {
                            setError(
                              toActionable(
                                err,
                                "Failed to recover previous snapshot.",
                              ),
                            );
                          } finally {
                            setSaving(false);
                          }
                        }}
                        data-testid="settings-confirm-recover-prev-btn"
                      >
                        Confirm Recover
                      </button>
                    </div>
                  </div>
                )}

                {pendingRestoreFile && (
                  <div className="dc-alert is-warning" role="alert">
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Replace current database with "{pendingRestoreFile.name}"?
                      </div>
                      <div className="dc-alert-body">
                        This replaces your account's current Live database with
                        the validated backup file and schedules a new cloud
                        backup.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => setPendingRestoreFile(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-danger dc-btn-sm"
                        disabled={saving}
                        onClick={() => void handleConfirmRestoreFile()}
                        data-testid="settings-confirm-restore-file-btn"
                      >
                        Confirm Restore
                      </button>
                    </div>
                  </div>
                )}

                {!isDemo && auth?.authenticated && auth.legacyLocalDbAvailable && (
                  <div
                    className="dc-alert is-warning"
                    role="status"
                    data-testid="settings-legacy-db-banner"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Existing Local Database Detected
                      </div>
                      <div className="dc-alert-body">
                        Copy your existing local <code className="dc-mono">data/deuxcer.db</code>{" "}
                        (and saved Google Drive CSV URL, if any) into this
                        Google account. The original local file is left
                        untouched.
                      </div>
                    </div>
                    {confirmClaimLegacy ? (
                      <div className="dc-alert-actions">
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          onClick={() => setConfirmClaimLegacy(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="dc-btn dc-btn-primary dc-btn-sm"
                          disabled={saving || cloudSyncBusy || !isOnline}
                          title={
                            !isOnline
                              ? "Offline — Importing the server's local database requires internet"
                              : undefined
                          }
                          onClick={() => void handleClaimLegacy()}
                          data-testid="settings-confirm-claim-legacy-btn"
                        >
                          Confirm Import
                        </button>
                      </div>
                    ) : (
                      <div className="dc-alert-actions">
                        <button
                          type="button"
                          className="dc-btn dc-btn-primary dc-btn-sm"
                          disabled={saving || cloudSyncBusy || !isOnline}
                          title={
                            !isOnline
                              ? "Offline — Importing the server's local database requires internet"
                              : undefined
                          }
                          onClick={() => {
                            if ((config?.entryCount ?? 0) > 0) {
                              setConfirmClaimLegacy(true);
                            } else {
                              void handleClaimLegacy();
                            }
                          }}
                          data-testid="settings-claim-legacy-btn"
                        >
                          {!isOnline
                            ? "Import local DB (Offline)"
                            : "Import existing local DB"}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Card 2: Separate Daylio Journal CSV Sync */}
              <div
                className="dc-settings-section"
                data-testid="settings-daylio-csv-card"
              >
                <div className="dc-settings-section-head">
                  <div>
                    <h3 className="dc-settings-section-title">
                      Daylio Journal CSV Sync (Separate)
                    </h3>
                    <p
                      className="dc-field-hint"
                      style={{ margin: "2px 0 0" }}
                    >
                      Fetches the newest dated Daylio CSV export from a
                      link-shared Google Drive folder. Saved inside your private
                      database so it syncs across devices automatically.
                    </p>
                  </div>
                  <span className="dc-badge dc-mono">
                    {config?.gdriveFolderConfigured
                      ? `${config.gdriveFolderHint ?? "Configured"} (${config.gdriveUrlSource})`
                      : "Not configured"}
                  </span>
                </div>
                {(onOpenImport || onQuickSync) && (
                  <div
                    className="dc-settings-quick-actions"
                    data-testid="settings-journal-quick-actions"
                    style={{
                      display: "flex",
                      flexWrap: "wrap",
                      gap: 8,
                    }}
                  >
                    {onOpenImport && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={onOpenImport}
                        data-testid="settings-import-csv-btn"
                      >
                        <Icon name="upload" size={13} />
                        Import Daylio CSV
                      </button>
                    )}
                    {onQuickSync && (
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        disabled={syncing || isDemo || !isOnline}
                        onClick={onQuickSync}
                        data-testid="settings-sync-csv-btn"
                      >
                        <Icon
                          name="refresh"
                          size={13}
                          className={syncing ? "dc-spin" : ""}
                        />
                        {syncing ? "Syncing…" : "Sync Daylio CSV"}
                      </button>
                    )}
                  </div>
                )}
                <div className="dc-settings-row">
                  <div className="dc-field">
                    <label
                      className="dc-field-label"
                      htmlFor="dc-gdrive-url-input"
                    >
                      Link-shared Google Drive folder URL
                    </label>
                    <input
                      id="dc-gdrive-url-input"
                      type="url"
                      className="dc-input dc-mono"
                      placeholder="https://drive.google.com/drive/folders/..."
                      disabled={isDemo || saving}
                      value={gdriveFolderUrl}
                      onChange={(e) => setGdriveFolderUrl(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary"
                    disabled={
                      isDemo ||
                      !isOnline ||
                      testingGdrive ||
                      (!gdriveFolderUrl.trim() &&
                        !config?.gdriveFolderConfigured)
                    }
                    title={!isOnline ? "Offline — Testing Google Drive folder requires internet" : undefined}
                    onClick={() => void handleTestGdrive()}
                  >
                    {!isOnline ? "Offline" : testingGdrive ? "Testing…" : "Test"}
                  </button>
                  {config?.gdriveFolderConfigured && (
                    <button
                      type="button"
                      className="dc-btn dc-btn-quiet"
                      disabled={isDemo || saving}
                      onClick={() => setConfirmClearGdrive(true)}
                    >
                      Clear
                    </button>
                  )}
                </div>
                {confirmClearGdrive && (
                  <div className="dc-alert is-warning" role="alert">
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        Clear saved Google Drive folder URL? You will need to
                        re-paste it to sync Daylio CSV exports.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => setConfirmClearGdrive(false)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-danger dc-btn-sm"
                        disabled={saving}
                        onClick={() => {
                          setConfirmClearGdrive(false);
                          void handleClearGdrive();
                        }}
                      >
                        Confirm Clear
                      </button>
                    </div>
                  </div>
                )}
                {gdriveTestResult && (
                  <div
                    className={`dc-alert ${gdriveTestResult.reachable ? "is-success" : "is-error"}`}
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        {gdriveTestResult.message}
                        {gdriveTestResult.latestFilename && (
                          <span className="dc-mono">
                            {" "}
                            · Latest: {gdriveTestResult.latestFilename}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === "moods" && (
            <>
              {unmappedMoodsCount > 0 && (
                <div className="dc-alert is-warning" role="status">
                  <div className="dc-alert-content">
                    <div className="dc-alert-title">
                      {unmappedMoodsCount} unmapped mood
                      {unmappedMoodsCount === 1 ? "" : "s"} detected
                    </div>
                    <div className="dc-alert-body">
                      Highlighted rows currently use the neutral fallback score
                      (3). Assign each a score from 1–5 and click Save &amp;
                      Re-parse.
                    </div>
                  </div>
                </div>
              )}

              <div className="dc-settings-section">
                <div className="dc-settings-section-head">
                  <h3 className="dc-settings-section-title">
                    Mood Score Mappings (1–5)
                  </h3>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={isDemo || saving}
                    onClick={() =>
                      setMoodRows((prev) => [
                        ...prev,
                        {
                          localKey: nextKey("mood"),
                          name: "",
                          score: 3,
                          isMapped: true,
                          colorHex: MOOD_TIER_COLORS[3],
                          sortOrder: 100 + prev.length,
                          entryCount: 0,
                        },
                      ])
                    }
                  >
                    <Icon name="plus" size={13} />
                    Add Mood
                  </button>
                </div>

                {loading ? (
                  <div className="dc-empty-compact">
                    Loading mood mappings…
                  </div>
                ) : (
                  <div className="dc-table-scroll">
                    <table className="dc-table">
                      <thead>
                        <tr>
                          <th>Mood Name</th>
                          <th>Score (1–5)</th>
                          <th>Status</th>
                          <th className="is-num">Entries</th>
                        </tr>
                      </thead>
                      <tbody>
                        {moodRows.map((row) => (
                          <tr
                            key={row.localKey}
                            className={!row.isMapped ? "is-unmapped" : undefined}
                          >
                            <td>
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 8,
                                }}
                              >
                                <span
                                  className="dc-color-swatch"
                                  style={{
                                    backgroundColor:
                                      row.colorHex ||
                                      MOOD_TIER_COLORS[row.score],
                                  }}
                                  aria-hidden="true"
                                />
                                <input
                                  type="text"
                                  className="dc-input"
                                  style={{ height: 28 }}
                                  aria-label={`Mood name for ${row.name || "new mood"}`}
                                  disabled={
                                    isDemo || saving || row.id !== undefined
                                  }
                                  value={row.name}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    setMoodRows((prev) =>
                                      prev.map((m) =>
                                        m.localKey === row.localKey
                                          ? { ...m, name: val }
                                          : m,
                                      ),
                                    );
                                  }}
                                />
                              </div>
                            </td>
                            <td>
                              <DropdownSelect
                                compact
                                className="dc-settings-select-mood"
                                ariaLabel={`Score for ${row.name || "new mood"}`}
                                disabled={isDemo || saving}
                                value={String(row.score)}
                                onChange={(next) => {
                                  const score = Number(next) as MoodScore;
                                  setMoodRows((prev) =>
                                    prev.map((m) =>
                                      m.localKey === row.localKey
                                        ? {
                                            ...m,
                                            score,
                                            colorHex: MOOD_TIER_COLORS[score],
                                          }
                                        : m,
                                    ),
                                  );
                                }}
                                options={([5, 4, 3, 2, 1] as MoodScore[]).map(
                                  (score) => ({
                                    value: String(score),
                                    label: `${score} — ${MOOD_TIER_LABELS[score]}`,
                                    dotColor: MOOD_TIER_COLORS[score],
                                  }),
                                )}
                              />
                            </td>
                            <td>
                              {row.isMapped ? (
                                <span className="dc-badge dc-badge-positive">
                                  mapped
                                </span>
                              ) : (
                                <span className="dc-badge dc-badge-warning">
                                  unmapped
                                </span>
                              )}
                            </td>
                            <td className="is-num">{row.entryCount}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          )}

          {activeTab === "activities" && (
            <div className="dc-settings-section">
              <div className="dc-settings-section-head">
                <div className="dc-search-box" style={{ flex: "1 1 220px" }}>
                  <Icon name="search" size={14} className="dc-search-icon" />
                  <input
                    type="search"
                    className="dc-search-input"
                    aria-label="Search activities"
                    placeholder="Search activities..."
                    value={activitySearch}
                    onChange={(e) => setActivitySearch(e.target.value)}
                  />
                </div>
                <span className="dc-field-hint">
                  Adjusted mood stays between 1.0 and 5.0
                </span>
                <button
                  type="button"
                  className="dc-btn dc-btn-quiet dc-btn-sm"
                  disabled={
                    isDemo ||
                    saving ||
                    activities.length === 0 ||
                    nonZeroOffsetsCount === 0
                  }
                  onClick={() => setConfirmResetAllOffsets(true)}
                >
                  <Icon name="rotateCcw" size={13} />
                  Reset All to 0
                </button>
              </div>

              {confirmResetAllOffsets && (
                <div className="dc-alert is-warning" role="alert">
                  <div className="dc-alert-content">
                    <div className="dc-alert-title">
                      Reset all {nonZeroOffsetsCount} non-zero offset
                      {nonZeroOffsetsCount === 1 ? "" : "s"} to 0?
                    </div>
                    <div className="dc-alert-body">
                      This immediately clears your calibrated activity mood
                      offsets in the live database.
                    </div>
                  </div>
                  <div className="dc-alert-actions">
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      onClick={() => setConfirmResetAllOffsets(false)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="dc-btn dc-btn-danger dc-btn-sm"
                      disabled={saving}
                      onClick={() => {
                        setConfirmResetAllOffsets(false);
                        void handleResetAllOffsets();
                      }}
                    >
                      Confirm Reset
                    </button>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="dc-empty-compact">Loading activities…</div>
              ) : filteredActivities.length === 0 ? (
                <div className="dc-empty-compact">
                  No matching activities found.
                </div>
              ) : (
                <div className="dc-table-scroll">
                  <table className="dc-table">
                    <thead>
                      <tr>
                        <th>Activity</th>
                        <th className="is-num">Entries</th>
                        <th className="is-num">Avg Raw</th>
                        <th className="is-num">Avg Adj</th>
                        <th>Mood Offset</th>
                        <th className="is-num">Reset</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredActivities.map((act) => {
                        const val = activityOffsets[act.id] ?? 0;
                        const isNonZero = Math.abs(val) > 0.0001;
                        return (
                          <tr key={act.id}>
                            <td style={{ color: "var(--dc-text-primary)" }}>
                              {act.name}
                            </td>
                            <td className="is-num">{act.entryCount}</td>
                            <td className="is-num">
                              {act.avgRawMood !== null
                                ? act.avgRawMood.toFixed(2)
                                : "—"}
                            </td>
                            <td className="is-num">
                              {act.avgAdjustedMood !== null
                                ? act.avgAdjustedMood.toFixed(2)
                                : "—"}
                            </td>
                            <td>
                              <div
                                style={{
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 4,
                                }}
                              >
                                <button
                                  type="button"
                                  className="dc-btn dc-btn-secondary dc-btn-sm dc-mono"
                                  style={{ height: 28, padding: "0 7px" }}
                                  aria-label={`Decrease offset for ${act.name}`}
                                  disabled={isDemo || saving}
                                  onClick={() =>
                                    setActivityOffsets((prev) => ({
                                      ...prev,
                                      [act.id]: roundOffset(
                                        (prev[act.id] ?? 0) - 0.1,
                                      ),
                                    }))
                                  }
                                >
                                  −0.1
                                </button>
                                <input
                                  type="number"
                                  step="0.1"
                                  min="-4"
                                  max="4"
                                  aria-label={`Mood offset for ${act.name}`}
                                  className="dc-input dc-input-number"
                                  style={{
                                    height: 28,
                                    width: 72,
                                    borderColor: isNonZero
                                      ? "var(--dc-accent-border)"
                                      : undefined,
                                    color: isNonZero
                                      ? "var(--dc-accent-text)"
                                      : undefined,
                                  }}
                                  disabled={isDemo || saving}
                                  value={val}
                                  onChange={(e) => {
                                    const next = Number(e.target.value);
                                    setActivityOffsets((prev) => ({
                                      ...prev,
                                      [act.id]: Number.isFinite(next)
                                        ? roundOffset(next)
                                        : 0,
                                    }));
                                  }}
                                />
                                <button
                                  type="button"
                                  className="dc-btn dc-btn-secondary dc-btn-sm dc-mono"
                                  style={{ height: 28, padding: "0 7px" }}
                                  aria-label={`Increase offset for ${act.name}`}
                                  disabled={isDemo || saving}
                                  onClick={() =>
                                    setActivityOffsets((prev) => ({
                                      ...prev,
                                      [act.id]: roundOffset(
                                        (prev[act.id] ?? 0) + 0.1,
                                      ),
                                    }))
                                  }
                                >
                                  +0.1
                                </button>
                              </div>
                            </td>
                            <td className="is-num">
                              <button
                                type="button"
                                className="dc-btn dc-btn-quiet dc-btn-sm"
                                style={{ height: 26, padding: "0 8px" }}
                                disabled={isDemo || saving || !isNonZero}
                                onClick={() =>
                                  setActivityOffsets((prev) => ({
                                    ...prev,
                                    [act.id]: 0,
                                  }))
                                }
                              >
                                Reset
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === "parsing" && (
            <>
              <div className="dc-settings-section">
                <div className="dc-settings-section-head">
                  <h3 className="dc-settings-section-title">
                    Bullet Section Header Rules
                  </h3>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={isDemo || saving}
                    onClick={() =>
                      setHeaderRules((prev) => [
                        ...prev,
                        {
                          localKey: nextKey("hdr"),
                          headerText: "",
                          bulletType: "main",
                          isBuiltin: false,
                          sortOrder: (prev.length + 1) * 10,
                        },
                      ])
                    }
                  >
                    <Icon name="plus" size={13} />
                    Add Header Rule
                  </button>
                </div>

                <div className="dc-table-scroll">
                  <table className="dc-table">
                    <thead>
                      <tr>
                        <th>Header Text (case-insensitive)</th>
                        <th>Bullet Type</th>
                        <th className="is-num">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {headerRules.map((rule) => (
                        <tr key={rule.localKey}>
                          <td>
                            <input
                              type="text"
                              className="dc-input"
                              style={{ height: 28, width: "100%" }}
                              placeholder="e.g. Wins today:"
                              disabled={isDemo || saving}
                              value={rule.headerText}
                              onChange={(e) => {
                                const val = e.target.value;
                                setHeaderRules((prev) =>
                                  prev.map((h) =>
                                    h.localKey === rule.localKey
                                      ? { ...h, headerText: val }
                                      : h,
                                  ),
                                );
                              }}
                            />
                          </td>
                          <td>
                            <DropdownSelect
                              compact
                              className="dc-settings-select-bullet"
                              ariaLabel={`Bullet type for ${rule.headerText || "header rule"}`}
                              disabled={isDemo || saving}
                              value={rule.bulletType}
                              onChange={(next) => {
                                const val = next as BulletType;
                                setHeaderRules((prev) =>
                                  prev.map((h) =>
                                    h.localKey === rule.localKey
                                      ? { ...h, bulletType: val }
                                      : h,
                                  ),
                                );
                              }}
                              options={BULLET_TYPES.map((bt) => ({
                                value: bt,
                                label: BULLET_TYPE_LABELS[bt],
                              }))}
                            />
                          </td>
                          <td className="is-num">
                            <button
                              type="button"
                              className="dc-icon-btn"
                              aria-label="Remove header rule"
                              disabled={isDemo || saving}
                              onClick={() =>
                                setHeaderRules((prev) =>
                                  prev.filter(
                                    (h) => h.localKey !== rule.localKey,
                                  ),
                                )
                              }
                            >
                              <Icon name="trash" size={13} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="dc-settings-section">
                <div className="dc-settings-section-head">
                  <h3 className="dc-settings-section-title">
                    Regex Metric Rules
                  </h3>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={isDemo || saving}
                    onClick={() =>
                      setMetricRules((prev) => [
                        ...prev,
                        {
                          localKey: nextKey("met"),
                          slug: "",
                          label: "",
                          pattern: "(\\d+(?:\\.\\d+)?)%",
                          unit: "%",
                          minValue: "0",
                          maxValue: "100",
                          isBuiltin: false,
                          enabled: true,
                        },
                      ])
                    }
                  >
                    <Icon name="plus" size={13} />
                    Add Metric Rule
                  </button>
                </div>

                <div
                  style={{ display: "flex", flexDirection: "column", gap: 10 }}
                >
                  {metricRules.map((rule) => {
                    const regexErr = regexErrors[rule.localKey];
                    return (
                      <div
                        key={rule.localKey}
                        style={{
                          border: "1px solid var(--dc-border-hairline)",
                          borderRadius: "var(--dc-radius-control)",
                          background: "var(--dc-bg-card)",
                          padding: 12,
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        <div
                          style={{
                            display: "grid",
                            gridTemplateColumns:
                              "minmax(0, 1.3fr) minmax(0, 1.1fr) 72px 72px 72px",
                            gap: 8,
                          }}
                        >
                          <div className="dc-field">
                            <span className="dc-field-label">Label</span>
                            <input
                              type="text"
                              className="dc-input"
                              aria-label="Metric label"
                              style={{ height: 28 }}
                              placeholder="Meaningfulness"
                              disabled={isDemo || saving}
                              value={rule.label}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, label: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                          </div>
                          <div className="dc-field">
                            <span className="dc-field-label">Slug</span>
                            <input
                              type="text"
                              className="dc-input dc-mono"
                              aria-label="Metric slug"
                              style={{ height: 28 }}
                              placeholder="meaningfulness"
                              disabled={
                                isDemo || saving || rule.id !== undefined
                              }
                              value={rule.slug}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, slug: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                          </div>
                          <div className="dc-field">
                            <span className="dc-field-label">Unit</span>
                            <input
                              type="text"
                              className="dc-input dc-mono"
                              aria-label="Metric unit"
                              style={{ height: 28 }}
                              placeholder="%"
                              disabled={isDemo || saving}
                              value={rule.unit}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, unit: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                          </div>
                          <div className="dc-field">
                            <span className="dc-field-label">Min</span>
                            <input
                              type="number"
                              className="dc-input dc-mono"
                              aria-label="Metric minimum value"
                              style={{ height: 28 }}
                              disabled={isDemo || saving}
                              value={rule.minValue}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, minValue: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                          </div>
                          <div className="dc-field">
                            <span className="dc-field-label">Max</span>
                            <input
                              type="number"
                              className="dc-input dc-mono"
                              aria-label="Metric maximum value"
                              style={{ height: 28 }}
                              disabled={isDemo || saving}
                              value={rule.maxValue}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, maxValue: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                          </div>
                        </div>

                        <div className="dc-settings-row">
                          <div className="dc-field">
                            <span className="dc-field-label">
                              Regex Pattern (case-insensitive, capture group 1 =
                              numeric value)
                            </span>
                            <input
                              type="text"
                              className="dc-input dc-mono"
                              aria-label="Regex pattern"
                              aria-invalid={Boolean(regexErr) || undefined}
                              style={{
                                height: 28,
                                borderColor: regexErr
                                  ? "var(--dc-negative)"
                                  : undefined,
                              }}
                              disabled={isDemo || saving}
                              value={rule.pattern}
                              onChange={(e) => {
                                const val = e.target.value;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, pattern: val }
                                      : r,
                                  ),
                                );
                              }}
                            />
                            {regexErr && (
                              <span
                                role="alert"
                                style={{
                                  fontSize: 11.5,
                                  color: "var(--dc-negative)",
                                }}
                              >
                                Invalid regex: {regexErr}
                              </span>
                            )}
                          </div>

                          <label
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 6,
                              height: 28,
                              fontSize: 12.5,
                              color: "var(--dc-text-secondary)",
                              cursor: "pointer",
                            }}
                          >
                            <input
                              type="checkbox"
                              disabled={isDemo || saving}
                              checked={rule.enabled}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setMetricRules((prev) =>
                                  prev.map((r) =>
                                    r.localKey === rule.localKey
                                      ? { ...r, enabled: checked }
                                      : r,
                                  ),
                                );
                              }}
                            />
                            Enabled
                          </label>

                          {!rule.isBuiltin && (
                            <button
                              type="button"
                              className="dc-icon-btn"
                              aria-label="Remove metric rule"
                              disabled={isDemo || saving}
                              onClick={() =>
                                setMetricRules((prev) =>
                                  prev.filter(
                                    (r) => r.localKey !== rule.localKey,
                                  ),
                                )
                              }
                            >
                              <Icon name="trash" size={13} />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}
          {activeTab === "wiki" && (
            <div className="dc-wiki-settings-stack" data-testid="settings-wiki-tab">
              {/* Wiki Typography Controls */}
              <div className="dc-settings-section">
                <div className="dc-settings-section-head">
                  <h3 className="dc-settings-section-title">Wiki Typography</h3>
                  <button
                    type="button"
                    className="dc-btn dc-btn-ghost dc-btn-xs"
                    disabled={isDemo || saving}
                    onClick={() => setWikiTypography({ ...DEFAULT_WIKI_TYPOGRAPHY })}
                    data-testid="settings-wiki-typo-reset"
                  >
                    <Icon name="rotateCcw" size={12} />
                    Reset Defaults
                  </button>
                </div>

                <div className="dc-wiki-typo-grid">
                  <label className="dc-form-field">
                    <span className="dc-field-label">
                      Font Size{" "}
                      <strong className="dc-mono">
                        {wikiTypography.fontSizePx.toFixed(1)}px
                      </strong>
                    </span>
                    <input
                      type="range"
                      min={13}
                      max={18}
                      step={0.5}
                      disabled={isDemo || saving}
                      value={wikiTypography.fontSizePx}
                      onChange={(e) =>
                        setWikiTypography((prev) => ({
                          ...prev,
                          fontSizePx: Number(e.target.value),
                        }))
                      }
                      data-testid="settings-wiki-font-size"
                    />
                  </label>

                  <label className="dc-form-field">
                    <span className="dc-field-label">
                      Line Height{" "}
                      <strong className="dc-mono">
                        {wikiTypography.lineHeight.toFixed(2)}
                      </strong>
                    </span>
                    <input
                      type="range"
                      min={1.5}
                      max={2.0}
                      step={0.01}
                      disabled={isDemo || saving}
                      value={wikiTypography.lineHeight}
                      onChange={(e) =>
                        setWikiTypography((prev) => ({
                          ...prev,
                          lineHeight: Number(e.target.value),
                        }))
                      }
                      data-testid="settings-wiki-line-height"
                    />
                  </label>

                  <div className="dc-form-field">
                    <span className="dc-field-label">Text Alignment</span>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Wiki text alignment"
                    >
                      {(["justify", "left"] as const).map((al) => (
                        <button
                          key={al}
                          type="button"
                          disabled={isDemo || saving}
                          className={`dc-segmented-btn is-accent${wikiTypography.textAlign === al ? " is-active" : ""}`}
                          onClick={() =>
                            setWikiTypography((prev) => ({
                              ...prev,
                              textAlign: al,
                            }))
                          }
                          data-testid={`settings-wiki-align-${al}`}
                        >
                          {al === "justify" ? "Justified" : "Left"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dc-form-field">
                    <span className="dc-field-label">Paragraph Indent</span>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Wiki paragraph indent"
                    >
                      {([true, false] as const).map((ind) => (
                        <button
                          key={String(ind)}
                          type="button"
                          disabled={isDemo || saving}
                          className={`dc-segmented-btn is-accent${wikiTypography.paragraphIndent === ind ? " is-active" : ""}`}
                          onClick={() =>
                            setWikiTypography((prev) => ({
                              ...prev,
                              paragraphIndent: ind,
                            }))
                          }
                          data-testid={`settings-wiki-indent-${ind ? "on" : "off"}`}
                        >
                          {ind ? "On" : "Off"}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
                    <span className="dc-field-label">List Item Spacing</span>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Wiki list item spacing"
                    >
                      {(["compact", "comfortable", "relaxed"] as WikiListSpacing[]).map(
                        (sp) => (
                          <button
                            key={sp}
                            type="button"
                            disabled={isDemo || saving}
                            className={`dc-segmented-btn is-accent${wikiTypography.listSpacing === sp ? " is-active" : ""}`}
                            onClick={() =>
                              setWikiTypography((prev) => ({
                                ...prev,
                                listSpacing: sp,
                              }))
                            }
                            data-testid={`settings-wiki-list-${sp}`}
                          >
                            {sp[0]!.toUpperCase() + sp.slice(1)}
                          </button>
                        ),
                      )}
                    </div>
                  </div>
                </div>

                {/* Live Typography Preview */}
                <div
                  className="dc-wiki-article dc-wiki-typo-preview"
                  style={
                    {
                      "--dc-wiki-font-size": `${wikiTypography.fontSizePx}px`,
                      "--dc-wiki-line-height": String(wikiTypography.lineHeight),
                      "--dc-wiki-text-align": wikiTypography.textAlign,
                      "--dc-wiki-p-indent": wikiTypography.paragraphIndent
                        ? "1.75em"
                        : "0",
                      "--dc-wiki-list-gap": `${WIKI_LIST_SPACING_PX[wikiTypography.listSpacing]}px`,
                    } as React.CSSProperties
                  }
                  data-testid="settings-wiki-typo-preview"
                >
                  <p className="dc-wiki-p">
                    Sample encyclopedia lead paragraph demonstrating tight
                    Wikipedia-style superscript citations placed immediately
                    after punctuation.
                    <sup className="dc-wiki-cite-sup">
                      <span className="dc-wiki-cite-btn">[1]</span>
                    </sup>
                    <sup className="dc-wiki-cite-sup">
                      <span className="dc-wiki-cite-btn">[2]</span>
                    </sup>{" "}
                    Adjusting these sliders updates the reading layout across
                    every Wiki article.
                  </p>
                  <ul className="dc-wiki-ul">
                    <li>
                      First bullet entry demonstrating spacing between
                      chronological timeline milestones.
                    </li>
                    <li>
                      Second bullet entry verifying clean readability on
                      long-form dark-green surfaces.
                    </li>
                  </ul>
                </div>
              </div>

              {/* Global Custom Prompt Instructions */}
              <div className="dc-settings-section">
                <div className="dc-settings-section-head">
                  <h3 className="dc-settings-section-title">
                    Global Wiki Prompt Relay Instructions
                  </h3>
                </div>
                <p className="dc-muted-sm" style={{ margin: 0 }}>
                  Appended to every Wiki Prompt Relay across all Entity and Life
                  Event pages.
                </p>
                <textarea
                  className="dc-textarea"
                  aria-label="Global Wiki Prompt Relay instructions"
                  rows={5}
                  disabled={isDemo || saving}
                  placeholder="Example: Write in concise encyclopedic third-person prose. Keep each section focused on verifiable journal moments and avoid speculative advice."
                  value={wikiCustomInstructions}
                  onChange={(e) => setWikiCustomInstructions(e.target.value)}
                  data-testid="settings-wiki-instructions-input"
                />
              </div>
            </div>
          )}

          {activeTab === "tasks" && (() => {
            const notionBusy =
              notionPreviewLoading || notionApplying || notionUndoing;
            const totalNew = notionPreview
              ? notionPreview.activeProjectsNew +
                notionPreview.openTasksNew +
                notionPreview.openSubtasksNew
              : 0;
            const totalExisting = notionPreview
              ? notionPreview.activeProjectsExisting +
                notionPreview.openTasksExisting +
                notionPreview.openSubtasksExisting
              : 0;
            const notionDisabled = isDemo || !isOnline || notionBusy;

            return (
              <div className="dc-settings-section" data-testid="notion-import-card">
                <div className="dc-notion-head">
                  <div>
                    <h3 className="dc-settings-card-title">
                      One-Time Notion Import
                    </h3>
                    <p className="dc-field-hint">
                      Imports active projects and open tasks from Ultimate Tasks
                      3.0. Token is never saved.
                    </p>
                  </div>
                  {!isOnline && (
                    <span
                      className="dc-notion-offline-badge dc-mono"
                      data-testid="notion-offline-badge"
                    >
                      <Icon name="wifiOff" size={13} />
                      Offline
                    </span>
                  )}
                </div>

                {isDemo && (
                  <div className="dc-alert is-warning" role="status">
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        Switch to Live mode to import from Notion.
                      </div>
                    </div>
                  </div>
                )}

                <div className="dc-field">
                  <label
                    htmlFor="dc-notion-token-input"
                    className="dc-field-label"
                  >
                    Integration token
                  </label>
                  <div className="dc-notion-token-row">
                    <input
                      id="dc-notion-token-input"
                      type="password"
                      autoComplete="off"
                      className="dc-input dc-mono"
                      placeholder="ntn_... or secret_..."
                      disabled={notionDisabled}
                      value={notionToken}
                      onChange={(e) => setNotionToken(e.target.value)}
                      data-testid="notion-token-input"
                    />
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      disabled={notionDisabled || !notionToken.trim()}
                      onClick={() => void handlePreviewNotion()}
                      data-testid="notion-preview-btn"
                    >
                      <Icon name="search" size={13} />
                      {notionPreviewLoading ? "Scanning…" : "Preview"}
                    </button>
                  </div>
                </div>

                <div className="dc-notion-adv-toggle-row">
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    aria-expanded={notionShowAdvanced}
                    onClick={() => setNotionShowAdvanced((v) => !v)}
                    data-testid="notion-advanced-toggle"
                  >
                    <Icon
                      name={notionShowAdvanced ? "chevronDown" : "chevronRight"}
                      size={12}
                    />
                    <span>Database IDs</span>
                  </button>
                </div>

                {notionShowAdvanced && (
                  <div className="dc-notion-adv-grid">
                    <label className="dc-field">
                      <span className="dc-field-label">Root Page ID</span>
                      <input
                        type="text"
                        className="dc-input dc-mono"
                        placeholder="Optional"
                        disabled={notionDisabled}
                        value={notionRootPageId}
                        onChange={(e) => setNotionRootPageId(e.target.value)}
                      />
                    </label>
                    <label className="dc-field">
                      <span className="dc-field-label">Tasks DB ID</span>
                      <input
                        type="text"
                        className="dc-input dc-mono"
                        placeholder="Optional"
                        disabled={notionDisabled}
                        value={notionTasksDbId}
                        onChange={(e) => setNotionTasksDbId(e.target.value)}
                      />
                    </label>
                    <label className="dc-field">
                      <span className="dc-field-label">Projects DB ID</span>
                      <input
                        type="text"
                        className="dc-input dc-mono"
                        placeholder="Optional"
                        disabled={notionDisabled}
                        value={notionProjectsDbId}
                        onChange={(e) => setNotionProjectsDbId(e.target.value)}
                      />
                    </label>
                  </div>
                )}

                {notionPreview && (
                  <div
                    className="dc-notion-preview"
                    data-testid="notion-preview-summary"
                  >
                    <div className="dc-notion-preview-head">
                      <span className="dc-notion-ws">
                        {notionPreview.workspaceName ||
                          notionPreview.rootPageTitle}
                      </span>
                      <span className="dc-field-hint dc-mono">
                        {notionPreview.tasksDatabaseTitle}
                        {notionPreview.projectsDatabaseTitle
                          ? ` · ${notionPreview.projectsDatabaseTitle}`
                          : ""}
                      </span>
                    </div>

                    <div className="dc-notion-stats-grid dc-mono">
                      <div className="dc-notion-stat">
                        <span className="dc-notion-stat-val">
                          {notionPreview.activeProjectsNew}
                        </span>
                        <span className="dc-notion-stat-label">
                          New projects
                        </span>
                      </div>
                      <div className="dc-notion-stat">
                        <span className="dc-notion-stat-val">
                          {notionPreview.openTasksNew}
                        </span>
                        <span className="dc-notion-stat-label">New tasks</span>
                      </div>
                      <div className="dc-notion-stat">
                        <span className="dc-notion-stat-val">
                          {notionPreview.openSubtasksNew}
                        </span>
                        <span className="dc-notion-stat-label">
                          New subtasks
                        </span>
                      </div>
                    </div>

                    <div className="dc-notion-skipped-row dc-mono">
                      <span>{notionPreview.skippedDoneTasks} done skipped</span>
                      <span>
                        {notionPreview.skippedInactiveProjects} inactive
                        projects
                      </span>
                      <span>
                        {notionPreview.skippedOrphanSubtasks} orphan subtasks
                      </span>
                      {totalExisting > 0 && (
                        <span>{totalExisting} already imported</span>
                      )}
                    </div>

                    {notionPreview.sampleProjects.length > 0 && (
                      <div className="dc-notion-samples">
                        <div className="dc-field-label">Projects</div>
                        <div className="dc-notion-sample-list">
                          {notionPreview.sampleProjects.map((p, i) => (
                            <span
                              key={i}
                              className={`dc-notion-sample-chip${p.alreadyImported ? " is-existing" : ""}`}
                            >
                              {p.emoji && (
                                <span aria-hidden="true">{p.emoji}</span>
                              )}
                              <span>{p.name}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {notionPreview.sampleTasks.length > 0 && (
                      <div className="dc-notion-samples">
                        <div className="dc-field-label">Open items</div>
                        <div className="dc-notion-task-list">
                          {notionPreview.sampleTasks.map((t, i) => (
                            <div
                              key={i}
                              className={`dc-notion-task-row${t.alreadyImported ? " is-existing" : ""}`}
                            >
                              <span className="dc-notion-task-title">
                                {t.isSubtask ? "↳ " : ""}
                                {t.title}
                              </span>
                              <span className="dc-field-hint dc-mono">
                                {t.projectName}
                                {t.dueDate ? ` · Due ${t.dueDate}` : ""}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div className="dc-notion-apply-row">
                      <button
                        type="button"
                        className="dc-btn dc-btn-primary dc-btn-sm"
                        disabled={notionDisabled || totalNew === 0}
                        onClick={() => void handleApplyNotion()}
                        data-testid="notion-apply-btn"
                      >
                        <Icon name="download" size={13} />
                        {notionApplying
                          ? "Importing…"
                          : totalNew === 0
                            ? "Nothing new to import"
                            : `Import ${totalNew} ${totalNew === 1 ? "Item" : "Items"}`}
                      </button>
                    </div>
                  </div>
                )}

                {notionLastResult && (
                  <div
                    className="dc-alert is-success"
                    role="status"
                    data-testid="notion-import-result"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-body dc-mono">
                        {notionLastResult.projectsImported} projects ·{" "}
                        {notionLastResult.tasksImported} tasks ·{" "}
                        {notionLastResult.subtasksImported} subtasks imported
                      </div>
                    </div>
                    {notionLastResult.batch && !isDemo && (
                      <div className="dc-alert-actions">
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={notionUndoing}
                          onClick={() => void handleUndoNotionBatch()}
                          data-testid="notion-undo-btn"
                        >
                          <Icon name="undo" size={13} />
                          Undo Import
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        <div className="dc-modal-footer">
          {activeTab === "sync" && (
            <>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={onClose}
              >
                Close
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary"
                disabled={isDemo || saving || !gdriveFolderUrl.trim()}
                onClick={() => void handleSaveSources()}
              >
                {saving ? "Saving…" : "Save Sync Settings"}
              </button>
            </>
          )}

          {activeTab === "moods" && (
            <>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={requestClose}
              >
                Close
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                disabled={isDemo || saving}
                onClick={() => void handleSaveMoods(false)}
              >
                Save
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary"
                disabled={isDemo || saving}
                onClick={() => void handleSaveMoods(true)}
              >
                {saving ? "Saving…" : "Save & Re-parse"}
              </button>
            </>
          )}

          {activeTab === "activities" && (
            <>
              <span
                className="dc-field-hint dc-mono"
                style={{ marginRight: "auto" }}
              >
                {dirtyActivityCount > 0
                  ? `${dirtyActivityCount} unsaved change${dirtyActivityCount === 1 ? "" : "s"}`
                  : "All offsets synced"}
              </span>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={onClose}
              >
                Close
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary"
                disabled={isDemo || saving || dirtyActivityCount === 0}
                onClick={() => void handleSaveOffsets()}
              >
                {saving ? "Saving…" : "Save Offsets"}
              </button>
            </>
          )}

          {activeTab === "parsing" && (
            <>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                style={{ marginRight: "auto" }}
                disabled={isDemo || saving || (config?.entryCount ?? 0) === 0}
                onClick={() => void handleReparseOnly()}
              >
                <Icon name="refresh" size={13} />
                Re-parse All Entries
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={requestClose}
              >
                Close
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                disabled={isDemo || saving || hasRegexError}
                onClick={() => void handleSaveParsingRules(false)}
              >
                Save Rules
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary"
                disabled={isDemo || saving || hasRegexError}
                onClick={() => void handleSaveParsingRules(true)}
              >
                {saving ? "Saving…" : "Save & Re-parse"}
              </button>
            </>
          )}

          {activeTab === "wiki" && (
            <>
              <span
                className="dc-field-hint dc-mono"
                style={{ marginRight: "auto" }}
              >
                {wikiDirty ? "Unsaved changes" : "Synced globally"}
              </span>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={onClose}
              >
                Close
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary"
                disabled={isDemo || saving}
                onClick={() => void handleSaveWikiSettings()}
                data-testid="settings-wiki-save-btn"
              >
                {saving ? "Saving…" : "Save Wiki Settings"}
              </button>
            </>
          )}

          {activeTab === "tasks" && (
            <button
              type="button"
              className="dc-btn dc-btn-secondary"
              onClick={onClose}
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
