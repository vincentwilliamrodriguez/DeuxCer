import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ActionableError,
  AuthMeResponse,
  BulletType,
  CarriedExplorerFilters,
  CloudSyncState,
  ConfigPublicState,
  DashboardResponse,
  DataMode,
  DateRangePreset,
  DayDetailResponse,
  DayEntryBullet,
  EntityType,
  ExplorerResponse,
  ImportRunRecord,
  LocalEngineSyncStatus,
  MoodMode,
  MoodScore,
  TrendGranularity,
} from "../shared/types.js";
import {
  BULLET_TYPE_LABELS,
  DEFAULT_MIN_SAMPLE,
  DEFAULT_PAGE_SIZE,
} from "../shared/constants.js";
import {
  ApiClientError,
  attachBulletEntityApi,
  claimLegacyLocalDbApi,
  createWikiPageApi,
  detachBulletEntityApi,
  fetchAuthMe,
  fetchCloudSyncStatus,
  fetchConfig,
  fetchDashboard,
  fetchDayDetail,
  fetchEntities,
  fetchExplorer,
  fetchImportHistory,
  logoutApi,
  pullCloudBackupApi,
  pushCloudBackupApi,
  recoverPreviousSnapshotApi,
  resolveCloudSyncConflictApi,
  restoreCloudBackupFileApi,
  triggerReparse,
  triggerSyncImport,
  uploadCsvImport,
} from "./api/client.js";
import {
  HeaderBar,
  type ActiveViewTab,
  type TasksViewTab,
  type WorkspaceKind,
} from "./components/HeaderBar.js";
import { MobileBottomNav } from "./components/MobileBottomNav.js";
import { TasksWorkspace } from "./components/tasks/TasksWorkspace.js";
import { useIsMobileViewport } from "./hooks/useIsMobileViewport.js";
import {
  localEngine,
  type LocalSyncToast,
} from "./local/localEngine.js";
import {
  FilterStrip,
  type MoodFilterSelection,
} from "./components/FilterStrip.js";
import { SummaryCards } from "./components/SummaryCards.js";
import { TrendChart } from "./components/TrendChart.js";
import { MoodDistribution } from "./components/MoodDistribution.js";
import { CalendarHeatmap } from "./components/CalendarHeatmap.js";
import { WeekdayProfile } from "./components/WeekdayProfile.js";
import { ActivityLiftTable } from "./components/ActivityLiftTable.js";
import { ScaleCorrelations } from "./components/ScaleCorrelations.js";
import { ExplorerView } from "./components/ExplorerView.js";
import { EntitiesView } from "./components/EntitiesView.js";
import { EventsView, type PromoteEventDraft } from "./components/EventsView.js";
import { WikiView } from "./components/WikiView.js";
import { AskRagModal } from "./components/AskRagModal.js";
import {
  DayReaderDrawer,
  type DayReaderHighlightContext,
} from "./components/DayReaderDrawer.js";
import { JournalReferenceArcChart } from "./components/JournalReferenceArcChart.js";
import { ImportModal } from "./components/ImportModal.js";
import {
  SettingsModal,
  type SettingsTab,
} from "./components/SettingsModal.js";
import { SignInModal } from "./components/SignInModal.js";
import { SyncConflictBanner } from "./components/SyncConflictBanner.js";
import { Icon } from "./components/Icon.js";

export interface DeuxCerModuleProps {
  initialMode?: DataMode;
}

function getInitialMode(explicitMode?: DataMode): DataMode {
  if (explicitMode === "demo" || explicitMode === "live") {
    return explicitMode;
  }
  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mode") === "demo") {
      return "demo";
    }
  }
  return "live";
}

function toActionableError(err: unknown, fallback: string): ActionableError {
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
    steps: ["Check that the DeuxCer backend server is running and retry."],
    httpStatusHint: 500,
  };
}

function getInitialWorkspaceAndTabs(): {
  workspace: WorkspaceKind;
  tasksTab: TasksViewTab;
  journalTab: ActiveViewTab;
} {
  let workspace: WorkspaceKind = "tasks";
  let tasksTab: TasksViewTab = "today";
  let journalTab: ActiveViewTab = "overview";

  if (typeof window !== "undefined") {
    const params = new URLSearchParams(window.location.search);
    const ws = params.get("workspace");
    if (ws === "journal" || ws === "tasks") {
      workspace = ws;
    }
    const tab = params.get("tab");
    if (
      tab === "today" ||
      tab === "tomorrow" ||
      tab === "upcoming" ||
      tab === "projects"
    ) {
      workspace = "tasks";
      tasksTab = tab;
    } else if (
      tab === "overview" ||
      tab === "explorer" ||
      tab === "entities" ||
      tab === "events" ||
      tab === "wiki"
    ) {
      workspace = "journal";
      journalTab = tab;
    }
  }
  return { workspace, tasksTab, journalTab };
}

export function DeuxCerModule({ initialMode }: DeuxCerModuleProps) {
  const initialNav = useMemo(() => getInitialWorkspaceAndTabs(), []);
  const [workspace, setWorkspace] = useState<WorkspaceKind>(
    initialNav.workspace,
  );
  const [tasksTab, setTasksTab] = useState<TasksViewTab>(initialNav.tasksTab);
  const [activeTab, setActiveTab] = useState<ActiveViewTab>(
    initialNav.journalTab,
  );
  const [mode, setMode] = useState<DataMode>(() => getInitialMode(initialMode));
  const [auth, setAuth] = useState<AuthMeResponse | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [cloudSync, setCloudSync] = useState<CloudSyncState | null>(null);
  const [cloudSyncBusy, setCloudSyncBusy] = useState<boolean>(false);
  const [signInOpen, setSignInOpen] = useState<boolean>(false);
  const [localStatus, setLocalStatus] = useState<LocalEngineSyncStatus>(() =>
    localEngine.getStatus(),
  );
  const [syncToast, setSyncToast] = useState<LocalSyncToast | null>(null);
  const isMobileViewport = useIsMobileViewport();
  const isOnline = localStatus.isOnline;

  // Shared filter state
  const [range, setRange] = useState<DateRangePreset>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [granularity, setGranularity] = useState<TrendGranularity>("day");
  const [moodMode, setMoodMode] = useState<MoodMode>("adjusted");
  const [moodFilter, setMoodFilter] = useState<MoodFilterSelection>({});
  const [activityIds, setActivityIds] = useState<number[]>([]);
  const [minSample, setMinSample] = useState<number>(DEFAULT_MIN_SAMPLE);

  // Explorer-specific filter state (isolated from Overview until "Analyze in Overview")
  const [explorerQueryRaw, setExplorerQueryRaw] = useState<string>("");
  const [explorerQueryDebounced, setExplorerQueryDebounced] =
    useState<string>("");
  const [explorerBulletTypes, setExplorerBulletTypes] = useState<BulletType[]>(
    [],
  );
  const [explorerScaleName, setExplorerScaleName] = useState<string | null>(
    null,
  );
  const [explorerScaleMin, setExplorerScaleMin] = useState<string>("");
  const [explorerScaleMax, setExplorerScaleMax] = useState<string>("");
  const [explorerSingleDate, setExplorerSingleDate] = useState<string>("");
  const [explorerPage, setExplorerPage] = useState<number>(1);

  // Explicitly carried-over Explorer filters applied at day level on Overview
  const [overviewCarriedFilters, setOverviewCarriedFilters] =
    useState<CarriedExplorerFilters | null>(null);

  // Server data state
  const [config, setConfig] = useState<ConfigPublicState | null>(null);
  const [dashboard, setDashboard] = useState<DashboardResponse | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState<boolean>(true);
  const [dashboardError, setDashboardError] = useState<ActionableError | null>(
    null,
  );

  const [explorer, setExplorer] = useState<ExplorerResponse | null>(null);
  const [explorerLoading, setExplorerLoading] = useState<boolean>(false);
  const [explorerError, setExplorerError] = useState<ActionableError | null>(
    null,
  );

  // Day Reader Drawer state
  const [selectedDayDate, setSelectedDayDate] = useState<string | null>(null);
  const [dayHighlight, setDayHighlight] =
    useState<DayReaderHighlightContext | null>(null);
  const [dayDetail, setDayDetail] = useState<DayDetailResponse | null>(null);
  const [dayLoading, setDayLoading] = useState<boolean>(false);
  const [dayError, setDayError] = useState<ActionableError | null>(null);

  const openDayReader = useCallback(
    (date: string, highlight: DayReaderHighlightContext | null = null) => {
      setSelectedDayDate(date);
      setDayHighlight(highlight);
    },
    [],
  );

  // Import, Settings & Ask RAG modal state
  const [importOpen, setImportOpen] = useState<boolean>(false);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false);
  const [askRagOpen, setAskRagOpen] = useState<boolean>(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("sync");
  const [importHistory, setImportHistory] = useState<ImportRunRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [activeImportRun, setActiveImportRun] =
    useState<ImportRunRecord | null>(null);
  const [importBusy, setImportBusy] = useState<
    "upload" | "gdrive" | "reparse" | null
  >(null);
  const [importError, setImportError] = useState<ActionableError | null>(null);
  const [quickSyncing, setQuickSyncing] = useState<boolean>(false);
  const [bannerNotice, setBannerNotice] = useState<{
    kind: "success" | "warning" | "error";
    title: string;
    message: string;
  } | null>(null);

  // Reload counter to force refreshes after import/sync/settings mutations
  const [refreshTick, setRefreshTick] = useState<number>(0);

  // Phase 2 & 3 cross-navigation state (Entities, Life Events & Personal Wiki)
  const [selectedEntityId, setSelectedEntityId] = useState<number | null>(null);
  const [selectedLifeEventId, setSelectedLifeEventId] = useState<number | null>(null);
  const [selectedWikiPageId, setSelectedWikiPageId] = useState<number | null>(null);
  const [promoteEventDraft, setPromoteEventDraft] = useState<PromoteEventDraft | null>(null);
  const [entitySuggestions, setEntitySuggestions] = useState<string[]>([]);

  // Stale-response guards
  const dashboardSeqRef = useRef<number>(0);
  const explorerSeqRef = useRef<number>(0);
  const daySeqRef = useRef<number>(0);
  const configSeqRef = useRef<number>(0);
  const historySeqRef = useRef<number>(0);

  // Debounce Explorer FTS5 search by 250ms
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setExplorerQueryDebounced(explorerQueryRaw);
      setExplorerPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [explorerQueryRaw]);

  // Initial Auth check: auto-load Demo mode for signed-out visitors when auth is required
  const refreshAuthState = useCallback(async (): Promise<AuthMeResponse | null> => {
    try {
      const me = await fetchAuthMe();
      setAuth(me);
      setCloudSync(me.cloudSync);
      return me;
    } catch {
      return null;
    }
  }, []);

  // Subscribe to Local-First OPFS engine status, sync toasts, data updates & reconnect auth checks
  useEffect(() => {
    const unsubStatus = localEngine.subscribeStatus((st) => setLocalStatus(st));
    const unsubData = localEngine.subscribeDataChanged(() => {
      setRefreshTick((t) => t + 1);
    });
    const unsubCloud = localEngine.subscribeCloudSync((nextCloud) => {
      if (nextCloud) setCloudSync(nextCloud);
    });
    const unsubAuth = localEngine.subscribeAuthRevalidated((me) => {
      setAuth(me);
      if (me.cloudSync) setCloudSync(me.cloudSync);
    });
    let toastTimer: number | null = null;
    const unsubToast = localEngine.subscribeToast((toast) => {
      setSyncToast(toast);
      if (toastTimer !== null) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => {
        setSyncToast((cur) => (cur?.id === toast.id ? null : cur));
      }, 5500);
    });
    return () => {
      unsubStatus();
      unsubData();
      unsubCloud();
      unsubAuth();
      unsubToast();
      if (toastTimer !== null) window.clearTimeout(toastTimer);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const urlParams =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : null;
    const authErrorParam = urlParams?.get("authError");
    const explicitDemoParam =
      initialMode === "demo" || urlParams?.get("mode") === "demo";

    if (authErrorParam && typeof window !== "undefined") {
      setBannerNotice({
        kind: "error",
        title: "Google Sign-In did not complete",
        message:
          authErrorParam === "access_denied"
            ? "Google Sign-In was cancelled. You can continue exploring Demo Mode or try signing in again."
            : `Authentication returned error: ${authErrorParam}. Please try signing in again.`,
      });
      urlParams?.delete("authError");
      const nextSearch = urlParams?.toString();
      const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}${window.location.hash}`;
      window.history.replaceState({}, "", nextUrl);
    }

    const boot = async () => {
      const browserOffline =
        typeof navigator !== "undefined" && navigator.onLine === false;

      // Instant local-first boot: if this device already holds a cached OPFS DB
      // for the user, render local tasks immediately while auth & cloud sync run
      // asynchronously in the background.
      if (!explicitDemoParam) {
        const cached = localEngine.getCachedProfile();
        if (cached.hasLocalDb && (!cached.authRequired || Boolean(cached.user))) {
          const fastLocal = await localEngine.bootLocalFromCache();
          if (cancelled) return;
          if (fastLocal.ready && fastLocal.offlineAuthMe) {
            setAuth(fastLocal.offlineAuthMe);
            setCloudSync(fastLocal.offlineAuthMe.cloudSync);
            setMode("live");
            setAuthReady(true);

            if (!browserOffline) {
              void (async () => {
                try {
                  const me = await fetchAuthMe();
                  if (cancelled) return;
                  await localEngine.bootstrap({ authMe: me, offlineBoot: false });
                  if (cancelled) return;
                  setAuth(me);
                  setCloudSync(me.cloudSync);
                  if (me.authRequired && !me.authenticated) {
                    const st = localEngine.getStatus();
                    if (!st.dirty || st.pendingEditCount === 0) {
                      setMode("demo");
                    }
                  }
                } catch {
                  // Network unreachable — keep showing local OPFS state seamlessly
                }
              })();
            }
            return;
          }
        }
      }

      if (!browserOffline) {
        try {
          const me = await fetchAuthMe();
          if (cancelled) return;

          // Always run localEngine.bootstrap even when signed out so cached
          // unsynced OPFS edits from an expired session are detected & surfaced.
          if (!explicitDemoParam || me.authenticated || me.authRequired) {
            await localEngine.bootstrap({ authMe: me, offlineBoot: false });
          }

          if (cancelled) return;
          setAuth(me);
          setCloudSync(me.cloudSync);
          if (explicitDemoParam) {
            setMode("demo");
          } else if (me.authRequired && !me.authenticated) {
            setMode("demo");
          } else {
            setMode("live");
          }
          return;
        } catch {
          // Network unreachable — fall through to Offline Cold Launch from OPFS
        }
      }

      const offlineBoot = await localEngine.bootstrap({
        authMe: null,
        offlineBoot: true,
      });
      if (cancelled) return;
      if (offlineBoot.ready && offlineBoot.offlineAuthMe) {
        setAuth(offlineBoot.offlineAuthMe);
        setCloudSync(offlineBoot.offlineAuthMe.cloudSync);
        setMode("live");
      }
    };

    void boot().finally(() => {
      if (!cancelled) {
        setAuthReady(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [initialMode]);

  // Refresh cloudSync status after Live mutations & poll gently while pending/syncing
  // (Only needed in Part A server-fallback mode; in OPFS primary mode, localEngine
  // updates cloudSync via /api/auth/me revalidation and syncNow without racing 401s.)
  useEffect(() => {
    if (
      !authReady ||
      !auth?.authRequired ||
      !auth.authenticated ||
      !isOnline ||
      localStatus.engineType === "opfs-sahpool"
    ) {
      return;
    }
    let cancelled = false;
    fetchCloudSyncStatus()
      .then((state) => {
        if (!cancelled) setCloudSync(state);
      })
      .catch(() => {
        // Non-fatal background sync status poll
      });
    return () => {
      cancelled = true;
    };
  }, [
    authReady,
    auth?.authRequired,
    auth?.authenticated,
    isOnline,
    localStatus.engineType,
    refreshTick,
  ]);

  useEffect(() => {
    if (
      !authReady ||
      !auth?.authRequired ||
      !auth.authenticated ||
      !isOnline ||
      localStatus.engineType === "opfs-sahpool"
    ) {
      return;
    }
    if (cloudSync?.status !== "dirty" && cloudSync?.status !== "syncing") {
      return;
    }
    const timer = window.setInterval(() => {
      fetchCloudSyncStatus()
        .then((state) => setCloudSync(state))
        .catch(() => {
          // Ignore transient poll errors
        });
    }, 4000);
    return () => window.clearInterval(timer);
  }, [
    authReady,
    auth?.authRequired,
    auth?.authenticated,
    isOnline,
    localStatus.engineType,
    cloudSync?.status,
  ]);

  // Fetch public config state (mode-isolated so Demo never leaks Live metadata)
  const loadConfig = useCallback(async () => {
    if (!authReady) return;
    const seq = ++configSeqRef.current;
    try {
      const next = await fetchConfig(mode);
      if (configSeqRef.current === seq) {
        setConfig(next);
      }
    } catch {
      // Non-fatal; dashboard fetch surfaces primary backend error.
    }
  }, [authReady, mode]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig, refreshTick]);

  // Dynamically track sticky HeaderBar height so FilterStrip, Wiki Infobox, and TOC clear it
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(".dc-root");
    const topbar = document.querySelector<HTMLElement>(".dc-topbar");
    if (!root || !topbar) return;
    const syncHeight = () => {
      const h = Math.ceil(topbar.getBoundingClientRect().height);
      if (h > 0) root.style.setProperty("--dc-topbar-height", `${h}px`);
    };
    syncHeight();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncHeight);
    ro.observe(topbar);
    return () => ro.disconnect();
  }, []);

  // Fetch dashboard analytics whenever shared or carried-over filters change (Journal workspace only)
  useEffect(() => {
    if (!authReady || workspace !== "journal") return;
    const seq = ++dashboardSeqRef.current;
    const controller = new AbortController();
    setDashboardLoading(true);
    setDashboardError(null);

    const carried = overviewCarriedFilters;

    fetchDashboard(
      {
        range: carried?.singleDate ? "custom" : range,
        dateFrom: carried?.singleDate
          ? carried.singleDate
          : range === "custom"
            ? dateFrom || undefined
            : undefined,
        dateTo: carried?.singleDate
          ? carried.singleDate
          : range === "custom"
            ? dateTo || undefined
            : undefined,
        granularity,
        moodMode,
        moodScore: moodFilter.score,
        moodName: moodFilter.name,
        activityIds: activityIds.length > 0 ? activityIds : undefined,
        q: carried?.q || undefined,
        bulletTypes:
          carried?.bulletTypes && carried.bulletTypes.length > 0
            ? carried.bulletTypes
            : undefined,
        scaleName: carried?.scaleName || undefined,
        scaleMin: carried?.scaleMin,
        scaleMax: carried?.scaleMax,
        singleDate: carried?.singleDate || undefined,
        minSample,
        mode,
      },
      controller.signal,
    )
      .then((res) => {
        if (dashboardSeqRef.current !== seq) return;
        setDashboard(res);
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err && typeof err === "object" && (err as { name?: string }).name === "AbortError")
        ) {
          return;
        }
        if (dashboardSeqRef.current !== seq) return;
        if (err instanceof ApiClientError && err.code === "AUTH_REQUIRED") {
          setMode("demo");
          setSignInOpen(true);
          void refreshAuthState();
          return;
        }
        setDashboardError(
          toActionableError(err, "Unable to load dashboard analytics."),
        );
      })
      .finally(() => {
        if (dashboardSeqRef.current === seq) {
          setDashboardLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    authReady,
    workspace,
    range,
    dateFrom,
    dateTo,
    granularity,
    moodMode,
    moodFilter.score,
    moodFilter.name,
    activityIds,
    overviewCarriedFilters,
    minSample,
    mode,
    refreshTick,
    refreshAuthState,
  ]);

  const explorerDateFrom =
    explorerSingleDate || range === "all"
      ? undefined
      : range === "custom"
        ? dateFrom || undefined
        : dashboard?.meta.dateFrom || undefined;
  const explorerDateTo =
    explorerSingleDate || range === "all"
      ? undefined
      : range === "custom"
        ? dateTo || undefined
        : dashboard?.meta.dateTo || undefined;

  // Fetch Explorer results when Explorer tab is active (or filters change)
  useEffect(() => {
    if (!authReady || workspace !== "journal" || activeTab !== "explorer") return;
    const seq = ++explorerSeqRef.current;
    const controller = new AbortController();
    setExplorerLoading(true);
    setExplorerError(null);

    const parsedMin =
      explorerScaleMin.trim() !== "" && Number.isFinite(Number(explorerScaleMin))
        ? Number(explorerScaleMin)
        : undefined;
    const parsedMax =
      explorerScaleMax.trim() !== "" && Number.isFinite(Number(explorerScaleMax))
        ? Number(explorerScaleMax)
        : undefined;

    fetchExplorer(
      {
        q: explorerQueryDebounced.trim() || undefined,
        bulletTypes:
          explorerBulletTypes.length > 0 ? explorerBulletTypes : undefined,
        dateFrom: explorerDateFrom,
        dateTo: explorerDateTo,
        singleDate: explorerSingleDate || undefined,
        moodScore: moodFilter.score,
        moodName: moodFilter.name,
        activityIds: activityIds.length > 0 ? activityIds : undefined,
        scaleName: explorerScaleName || undefined,
        scaleMin: parsedMin,
        scaleMax: parsedMax,
        moodMode,
        mode,
        page: explorerPage,
        pageSize: DEFAULT_PAGE_SIZE,
      },
      controller.signal,
    )
      .then((res) => {
        if (explorerSeqRef.current !== seq) return;
        setExplorer(res);
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err && typeof err === "object" && (err as { name?: string }).name === "AbortError")
        ) {
          return;
        }
        if (explorerSeqRef.current !== seq) return;
        if (err instanceof ApiClientError && err.code === "AUTH_REQUIRED") {
          setMode("demo");
          setSignInOpen(true);
          void refreshAuthState();
          return;
        }
        setExplorerError(
          toActionableError(err, "Unable to query journal explorer."),
        );
      })
      .finally(() => {
        if (explorerSeqRef.current === seq) {
          setExplorerLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    authReady,
    workspace,
    activeTab,
    explorerQueryDebounced,
    explorerBulletTypes,
    explorerScaleName,
    explorerScaleMin,
    explorerScaleMax,
    explorerSingleDate,
    explorerPage,
    explorerDateFrom,
    explorerDateTo,
    moodFilter.score,
    moodFilter.name,
    activityIds,
    moodMode,
    mode,
    refreshTick,
  ]);

  // Load entity name suggestions for manual tagging when Day Reader Drawer is open
  useEffect(() => {
    if (!selectedDayDate || mode !== "live") return;
    fetchEntities({ mode })
      .then((res) => {
        const names = new Set<string>();
        for (const item of res.items) {
          names.add(item.canonicalName);
          for (const alias of item.aliases) names.add(alias.aliasText);
        }
        setEntitySuggestions([...names].sort((a, b) => a.localeCompare(b)));
      })
      .catch(() => {
        // Non-fatal autocomplete hint
      });
  }, [selectedDayDate, mode, refreshTick]);

  // Fetch Day Reader details when a date is selected
  useEffect(() => {
    if (!selectedDayDate) {
      setDayDetail(null);
      setDayError(null);
      return;
    }
    const seq = ++daySeqRef.current;
    setDayLoading(true);
    setDayError(null);

    fetchDayDetail(selectedDayDate, mode)
      .then((res) => {
        if (daySeqRef.current !== seq) return;
        setDayDetail(res);
      })
      .catch((err: unknown) => {
        if (daySeqRef.current !== seq) return;
        setDayError(
          toActionableError(err, `Unable to load entries for ${selectedDayDate}.`),
        );
      })
      .finally(() => {
        if (daySeqRef.current === seq) {
          setDayLoading(false);
        }
      });
  }, [selectedDayDate, mode, refreshTick]);

  // Load import history whenever ImportModal opens (isolated by mode)
  const loadImportHistory = useCallback(async () => {
    const seq = ++historySeqRef.current;
    setHistoryLoading(true);
    try {
      const res = await fetchImportHistory(20, mode);
      if (historySeqRef.current === seq) {
        setImportHistory(res.runs);
      }
    } catch {
      // Keep UI responsive; modal displays errors for active actions.
    } finally {
      if (historySeqRef.current === seq) {
        setHistoryLoading(false);
      }
    }
  }, [mode]);

  useEffect(() => {
    if (importOpen) {
      void loadImportHistory();
    }
  }, [importOpen, loadImportHistory]);

  const availableDates = useMemo(
    () => (dashboard?.calendar ?? []).map((c) => c.date).sort(),
    [dashboard?.calendar],
  );

  const hasExplorerCarryFilters =
    explorerQueryRaw.trim().length > 0 ||
    explorerBulletTypes.length > 0 ||
    Boolean(explorerScaleName) ||
    explorerSingleDate.trim().length > 0;

  const hasCarriedOverviewFilters = Boolean(
    overviewCarriedFilters &&
      (overviewCarriedFilters.q ||
        (overviewCarriedFilters.bulletTypes &&
          overviewCarriedFilters.bulletTypes.length > 0) ||
        overviewCarriedFilters.scaleName ||
        overviewCarriedFilters.singleDate),
  );

  const hasActiveFilters =
    range !== "all" ||
    Boolean(moodFilter.score) ||
    Boolean(moodFilter.name) ||
    activityIds.length > 0 ||
    (activeTab === "explorer"
      ? hasExplorerCarryFilters
      : hasCarriedOverviewFilters);

  const updateCarriedFilters = useCallback(
    (updater: (prev: CarriedExplorerFilters) => CarriedExplorerFilters) => {
      setOverviewCarriedFilters((prev) => {
        const next = updater(prev ?? {});
        const hasAny = Boolean(
          next.q ||
            (next.bulletTypes && next.bulletTypes.length > 0) ||
            next.scaleName ||
            next.singleDate,
        );
        return hasAny ? next : null;
      });
    },
    [],
  );

  const handleAnalyzeInOverview = useCallback(() => {
    const trimmedQ = explorerQueryRaw.trim();
    const parsedMin =
      explorerScaleMin.trim() !== "" && Number.isFinite(Number(explorerScaleMin))
        ? Number(explorerScaleMin)
        : undefined;
    const parsedMax =
      explorerScaleMax.trim() !== "" && Number.isFinite(Number(explorerScaleMax))
        ? Number(explorerScaleMax)
        : undefined;

    const next: CarriedExplorerFilters = {};
    if (trimmedQ) next.q = trimmedQ;
    if (explorerBulletTypes.length > 0) {
      next.bulletTypes = [...explorerBulletTypes];
    }
    if (explorerScaleName) {
      next.scaleName = explorerScaleName;
      if (parsedMin !== undefined) next.scaleMin = parsedMin;
      if (parsedMax !== undefined) next.scaleMax = parsedMax;
    }
    if (explorerSingleDate) next.singleDate = explorerSingleDate;

    const hasAny = Boolean(
      next.q ||
        (next.bulletTypes && next.bulletTypes.length > 0) ||
        next.scaleName ||
        next.singleDate,
    );
    setOverviewCarriedFilters(hasAny ? next : null);
    setActiveTab("overview");
  }, [
    explorerQueryRaw,
    explorerBulletTypes,
    explorerScaleName,
    explorerScaleMin,
    explorerScaleMax,
    explorerSingleDate,
  ]);

  const triggerFullRefresh = useCallback(() => {
    setRefreshTick((t) => t + 1);
  }, []);

  const handleModeChange = useCallback(
    (nextMode: DataMode) => {
      if (nextMode === "live" && auth?.authRequired && !auth.authenticated) {
        setSettingsOpen(false);
        setImportOpen(false);
        setAskRagOpen(false);
        setSignInOpen(true);
        return;
      }
      setMode(nextMode);
      setSelectedDayDate(null);
      setSelectedEntityId(null);
      setSelectedLifeEventId(null);
      setSelectedWikiPageId(null);
      setPromoteEventDraft(null);
      setExplorerPage(1);
      setBannerNotice(null);
    },
    [auth?.authRequired, auth?.authenticated],
  );

  const handleRangeChange = useCallback(
    (nextRange: DateRangePreset) => {
      setRange(nextRange);
      setExplorerSingleDate("");
      updateCarriedFilters((prev) => {
        const { singleDate: _removed, ...rest } = prev;
        return rest;
      });
      setExplorerPage(1);
    },
    [updateCarriedFilters],
  );

  const handleCustomDatesChange = useCallback(
    (from: string, to: string) => {
      setDateFrom(from);
      setDateTo(to);
      setRange("custom");
      setExplorerSingleDate("");
      updateCarriedFilters((prev) => {
        const { singleDate: _removed, ...rest } = prev;
        return rest;
      });
      setExplorerPage(1);
    },
    [updateCarriedFilters],
  );

  const handleToggleMoodTier = useCallback((score: MoodScore) => {
    setMoodFilter((prev) =>
      prev.score === score && !prev.name ? {} : { score },
    );
    setExplorerPage(1);
  }, []);

  const handleToggleMoodName = useCallback((name: string) => {
    setMoodFilter((prev) => (prev.name === name ? {} : { name }));
    setExplorerPage(1);
  }, []);

  const handleToggleActivity = useCallback((id: number) => {
    setActivityIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
    setExplorerPage(1);
  }, []);

  const handleResetFilters = useCallback(() => {
    setRange("all");
    setDateFrom("");
    setDateTo("");
    setMoodFilter({});
    setActivityIds([]);
    setExplorerScaleName(null);
    setExplorerScaleMin("");
    setExplorerScaleMax("");
    setExplorerSingleDate("");
    setExplorerBulletTypes([]);
    setExplorerQueryRaw("");
    setExplorerQueryDebounced("");
    setOverviewCarriedFilters(null);
    setExplorerPage(1);
  }, []);

  const handleOpenSettings = useCallback((tab: SettingsTab = "sync") => {
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const handleOpenImport = useCallback(() => {
    setImportError(null);
    setImportOpen(true);
  }, []);

  const handleQuickSync = useCallback(async () => {
    if (mode === "demo") {
      setBannerNotice({
        kind: "warning",
        title: "Demo mode is read-only",
        message:
          "Switch to Live mode to sync Daylio CSV exports from Google Drive.",
      });
      return;
    }
    setQuickSyncing(true);
    setBannerNotice(null);
    try {
      const run = await triggerSyncImport("gdrive");
      setActiveImportRun(run);
      triggerFullRefresh();
      await loadImportHistory();
      setBannerNotice({
        kind: run.status === "error" ? "error" : run.warnings.length > 0 ? "warning" : "success",
        title: "Sync complete",
        message: `+${run.rowsAdded} added · ${run.rowsUpdated} updated · ${run.rowsUnchanged} unchanged${run.warnings.length > 0 ? ` · ${run.warnings.length} warning(s)` : ""}.`,
      });
    } catch (err) {
      const actionable = toActionableError(err, "Quick sync failed.");
      setImportError(actionable);
      setImportOpen(true);
    } finally {
      setQuickSyncing(false);
    }
  }, [mode, triggerFullRefresh, loadImportHistory]);

  const handleCloudPush = useCallback(async () => {
    setCloudSyncBusy(true);
    setBannerNotice(null);
    try {
      const res = await pushCloudBackupApi(false);
      setCloudSync(res.syncState);
      setBannerNotice({
        kind: res.syncState.status === "conflict" ? "warning" : "success",
        title:
          res.syncState.status === "conflict"
            ? "Cloud backup conflict"
            : "Cloud backup complete",
        message: res.message,
      });
    } catch (err) {
      const actionable = toActionableError(err, "Cloud backup failed.");
      setBannerNotice({
        kind: "error",
        title: actionable.title,
        message: actionable.message,
      });
      void refreshAuthState();
    } finally {
      setCloudSyncBusy(false);
    }
  }, [refreshAuthState]);

  const handleCloudPull = useCallback(async () => {
    setCloudSyncBusy(true);
    setBannerNotice(null);
    try {
      const res = await pullCloudBackupApi(false);
      setCloudSync(res.syncState);
      if (res.syncState.status !== "conflict") {
        triggerFullRefresh();
      }
      setBannerNotice({
        kind: res.syncState.status === "conflict" ? "warning" : "success",
        title:
          res.syncState.status === "conflict"
            ? "Cloud backup conflict"
            : "Cloud backup restored",
        message: res.message,
      });
    } catch (err) {
      const actionable = toActionableError(err, "Cloud restore failed.");
      setBannerNotice({
        kind: "error",
        title: actionable.title,
        message: actionable.message,
      });
      void refreshAuthState();
    } finally {
      setCloudSyncBusy(false);
    }
  }, [triggerFullRefresh, refreshAuthState]);

  const handleResolveConflict = useCallback(
    async (resolution: "keep_local" | "use_cloud") => {
      setCloudSyncBusy(true);
      setBannerNotice(null);
      try {
        const res = await resolveCloudSyncConflictApi(resolution);
        setCloudSync(res.syncState);
        triggerFullRefresh();
        setBannerNotice({
          kind: "success",
          title: "Cloud conflict resolved",
          message: res.message,
        });
      } catch (err) {
        const actionable = toActionableError(err, "Could not resolve conflict.");
        setBannerNotice({
          kind: "error",
          title: actionable.title,
          message: actionable.message,
        });
      } finally {
        setCloudSyncBusy(false);
      }
    },
    [triggerFullRefresh],
  );

  const handleRestoreBackupFile = useCallback(
    async (file: File) => {
      setCloudSyncBusy(true);
      try {
        const res = await restoreCloudBackupFileApi(file);
        setCloudSync(res.syncState);
        triggerFullRefresh();
        await loadConfig();
        setBannerNotice({
          kind: "success",
          title: "Database backup restored",
          message: res.message,
        });
      } finally {
        setCloudSyncBusy(false);
      }
    },
    [triggerFullRefresh, loadConfig],
  );

  const handleRecoverPrevSnapshot = useCallback(async () => {
    setCloudSyncBusy(true);
    try {
      const res = await recoverPreviousSnapshotApi();
      triggerFullRefresh();
      await loadConfig();
      setBannerNotice({
        kind: "success",
        title: "Previous snapshot recovered",
        message: res.message,
      });
    } finally {
      setCloudSyncBusy(false);
    }
  }, [triggerFullRefresh, loadConfig]);

  const handleClaimLegacyDb = useCallback(async () => {
    setCloudSyncBusy(true);
    setBannerNotice(null);
    try {
      const res = await claimLegacyLocalDbApi();
      setCloudSync(res.syncState);
      await refreshAuthState();
      triggerFullRefresh();
      await loadConfig();
      setBannerNotice({
        kind: "success",
        title: "Local database imported",
        message: res.message,
      });
    } catch (err) {
      const actionable = toActionableError(
        err,
        "Could not import existing local database.",
      );
      setBannerNotice({
        kind: "error",
        title: actionable.title,
        message: actionable.message,
      });
      throw err;
    } finally {
      setCloudSyncBusy(false);
    }
  }, [refreshAuthState, triggerFullRefresh, loadConfig]);

  const handleSignOut = useCallback(async () => {
    try {
      await logoutApi();
    } catch {
      // Proceed with local sign-out state transition regardless
    }
    const nextAuth = await refreshAuthState();
    setSettingsOpen(false);
    setImportOpen(false);
    setSelectedDayDate(null);
    setSelectedEntityId(null);
    setSelectedLifeEventId(null);
    setSelectedWikiPageId(null);
    if (nextAuth?.authRequired) {
      setMode("demo");
    }
    setBannerNotice({
      kind: "success",
      title: "Signed out",
      message: "Switched to public Demo Mode. Sign in with Google to access your private workspace.",
    });
  }, [refreshAuthState]);

  const handleUploadCsv = useCallback(
    async (filename: string, csvText: string) => {
      setImportBusy("upload");
      setImportError(null);
      try {
        const run = await uploadCsvImport({ filename, csvText });
        setActiveImportRun(run);
        triggerFullRefresh();
        await loadImportHistory();
      } catch (err) {
        setImportError(toActionableError(err, "CSV upload failed."));
      } finally {
        setImportBusy(null);
      }
    },
    [triggerFullRefresh, loadImportHistory],
  );

  const handleModalSync = useCallback(
    async (source: "gdrive") => {
      setImportBusy(source);
      setImportError(null);
      try {
        const run = await triggerSyncImport(source);
        setActiveImportRun(run);
        triggerFullRefresh();
        await loadImportHistory();
      } catch (err) {
        setImportError(toActionableError(err, "Sync failed."));
      } finally {
        setImportBusy(null);
      }
    },
    [triggerFullRefresh, loadImportHistory],
  );

  const handleReparse = useCallback(async () => {
    setImportBusy("reparse");
    setImportError(null);
    try {
      const run = await triggerReparse();
      setActiveImportRun(run);
      triggerFullRefresh();
      await loadImportHistory();
    } catch (err) {
      setImportError(toActionableError(err, "Re-parse failed."));
    } finally {
      setImportBusy(null);
    }
  }, [triggerFullRefresh, loadImportHistory]);

  const handleOpenEntity = useCallback((entityId: number) => {
    setSelectedEntityId(entityId);
    setSelectedDayDate(null);
    setAskRagOpen(false);
    setActiveTab("entities");
  }, []);

  const handleOpenLifeEvent = useCallback((eventId: number) => {
    setSelectedLifeEventId(eventId);
    setSelectedDayDate(null);
    setAskRagOpen(false);
    setActiveTab("events");
  }, []);

  const handleOpenOrCreateWikiPage = useCallback(
    async (
      targetType: "entity" | "life_event",
      targetId: number,
      existingWikiPageId: number | null,
    ) => {
      if (existingWikiPageId !== null) {
        setSelectedWikiPageId(existingWikiPageId);
        setActiveTab("wiki");
        return;
      }
      if (mode === "demo") return;
      try {
        const created = await createWikiPageApi(
          { targetType, targetId },
          moodMode,
        );
        setSelectedWikiPageId(created.page.id);
        setActiveTab("wiki");
        triggerFullRefresh();
      } catch (err) {
        setBannerNotice({
          kind: "error",
          title: "Could not create Wiki page",
          message:
            err instanceof Error ? err.message : "Failed to create wiki page.",
        });
      }
    },
    [mode, moodMode, triggerFullRefresh],
  );

  const handleAttachBulletEntity = useCallback(
    async (bulletId: number, canonicalName: string, entityType: EntityType) => {
      await attachBulletEntityApi(bulletId, { canonicalName, entityType });
      triggerFullRefresh();
    },
    [triggerFullRefresh],
  );

  const handleDetachBulletEntity = useCallback(
    async (bulletId: number, entityId: number) => {
      await detachBulletEntityApi(bulletId, entityId);
      triggerFullRefresh();
    },
    [triggerFullRefresh],
  );

  const handlePromoteBulletToEvent = useCallback(
    (bullet: DayEntryBullet, entryDate: string) => {
      setPromoteEventDraft({
        title:
          bullet.text.length > 72
            ? `${bullet.text.slice(0, 69)}…`
            : bullet.text,
        startDate: entryDate,
        category: "milestone",
        summary: bullet.text,
        bulletIds: [bullet.id],
        entityIds: (bullet.entities ?? []).map((e) => e.entityId),
      });
      setSelectedDayDate(null);
      setActiveTab("events");
    },
    [],
  );

  const isLiveEmpty =
    mode === "live" &&
    !dashboardError &&
    dashboard !== null &&
    dashboard.meta.totalEntriesInDb === 0;

  const unmappedCount = dashboard?.meta.unmappedMoodCount ?? config?.unmappedMoodCount ?? 0;

  return (
    <div className="dc-root">
      <a href="#dc-main" className="dc-sr-only dc-skip-link">
        Skip to main content
      </a>
      <HeaderBar
        workspace={workspace}
        onWorkspaceChange={(nextWs) => {
          setWorkspace(nextWs);
          if (nextWs === "tasks") {
            setSelectedDayDate(null);
            setAskRagOpen(false);
          }
        }}
        tasksTab={tasksTab}
        onTasksTabChange={setTasksTab}
        activeTab={activeTab}
        onTabChange={(tab) => {
          if (tab === "wiki" && activeTab === "wiki") {
            setSelectedWikiPageId(null);
          }
          setActiveTab(tab);
        }}
        isMobileViewport={isMobileViewport}
        isOnline={isOnline}
        localStatus={localStatus}
        mode={mode}
        onModeChange={handleModeChange}
        meta={dashboard?.meta ?? null}
        config={config}
        syncing={quickSyncing || importBusy !== null}
        auth={auth}
        cloudSync={cloudSync}
        cloudSyncBusy={cloudSyncBusy}
        onOpenImport={handleOpenImport}
        onQuickSync={() => void handleQuickSync()}
        onOpenSettings={() => handleOpenSettings("sync")}
        onOpenSyncAccountSettings={() => handleOpenSettings("sync")}
        onOpenUnmappedMoods={() => handleOpenSettings("moods")}
        onOpenSignIn={() => setSignInOpen(true)}
        onCloudPush={() => void handleCloudPush()}
        onCloudPull={() => void handleCloudPull()}
        onSignOut={() => void handleSignOut()}
      />

      {workspace === "journal" &&
        (activeTab === "overview" || activeTab === "explorer") && (
          <FilterStrip
            range={range}
            dateFrom={dateFrom}
            dateTo={dateTo}
            granularity={granularity}
            showGranularity={activeTab === "overview"}
            singleDateOverride={activeTab === "explorer" ? explorerSingleDate : ""}
            moodMode={moodMode}
            moodFilter={moodFilter}
            activityIds={activityIds}
            filterOptions={dashboard?.filterOptions ?? null}
            hasActiveFilters={hasActiveFilters}
            onRangeChange={handleRangeChange}
            onCustomDatesChange={handleCustomDatesChange}
            onGranularityChange={setGranularity}
            onMoodModeChange={setMoodMode}
            onMoodFilterChange={(next) => {
              setMoodFilter(next);
              setExplorerPage(1);
            }}
            onActivityIdsChange={(ids) => {
              setActivityIds(ids);
              setExplorerPage(1);
            }}
            onResetFilters={handleResetFilters}
          />
        )}

      <div
        className={`dc-loading-bar${workspace === "journal" && (dashboardLoading || explorerLoading) ? " is-active" : ""}`}
        aria-hidden="true"
      />

      <main id="dc-main" className="dc-main" tabIndex={-1}>
        {mode === "live" && auth?.authenticated && (
          <SyncConflictBanner
            cloudSync={cloudSync}
            busy={cloudSyncBusy}
            onUseCloud={() => void handleResolveConflict("use_cloud")}
            onKeepLocal={() => void handleResolveConflict("keep_local")}
          />
        )}

        {bannerNotice && (
          <div
            className={`dc-alert is-${bannerNotice.kind}`}
            role={bannerNotice.kind === "error" ? "alert" : "status"}
          >
            <div className="dc-alert-content">
              <div className="dc-alert-title">{bannerNotice.title}</div>
              <div className="dc-alert-body">{bannerNotice.message}</div>
            </div>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Dismiss notification"
              onClick={() => setBannerNotice(null)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}

        {workspace === "journal" && mode === "live" && unmappedCount > 0 && (
          <div className="dc-alert is-warning" role="status">
            <div className="dc-alert-content">
              <div className="dc-alert-title">
                {unmappedCount} unmapped mood{unmappedCount === 1 ? "" : "s"} in
                your journal
              </div>
              <div className="dc-alert-body">
                Unmapped moods default to score 3 (neutral) until assigned in
                Settings.
              </div>
            </div>
            <div className="dc-alert-actions">
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={() => handleOpenSettings("moods")}
              >
                Map Moods
              </button>
            </div>
          </div>
        )}

        {workspace === "journal" && dashboardError && (
          <div className="dc-alert is-error" role="alert">
            <div className="dc-alert-content">
              <div className="dc-alert-title">{dashboardError.title}</div>
              <div className="dc-alert-body">{dashboardError.message}</div>
              {dashboardError.steps.length > 0 && (
                <ul className="dc-alert-steps">
                  {dashboardError.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ul>
              )}
            </div>
            <div className="dc-alert-actions">
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={triggerFullRefresh}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {workspace === "tasks" ? (
          authReady ? (
            <TasksWorkspace
              activeTab={tasksTab}
              mode={mode}
              refreshTick={refreshTick}
              onMutated={triggerFullRefresh}
            />
          ) : null
        ) : isLiveEmpty ? (
          <div className="dc-empty">
            <h2 className="dc-empty-title">No Daylio entries imported yet</h2>
            <p className="dc-empty-body">
              Upload a Daylio CSV export to populate your local SQLite database,
              or preview the isolated synthetic Demo dataset without modifying
              live storage.
            </p>
            <div className="dc-empty-actions">
              {auth?.authenticated && auth.legacyLocalDbAvailable && (
                <button
                  type="button"
                  className="dc-btn dc-btn-primary"
                  disabled={cloudSyncBusy || !isOnline}
                  title={
                    !isOnline
                      ? "Offline — Importing the server's local database requires internet"
                      : undefined
                  }
                  onClick={() => void handleClaimLegacyDb()}
                  data-testid="empty-claim-legacy-btn"
                >
                  <Icon name="download" size={14} />
                  {!isOnline
                    ? "Import local DB (Offline)"
                    : cloudSyncBusy
                      ? "Importing…"
                      : "Import existing local DB"}
                </button>
              )}
              <button
                type="button"
                className={`dc-btn ${auth?.authenticated && auth.legacyLocalDbAvailable ? "dc-btn-secondary" : "dc-btn-primary"}`}
                onClick={handleOpenImport}
              >
                <Icon name="upload" size={14} />
                Import Daylio CSV
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={() => handleModeChange("demo")}
              >
                <Icon name="sparkles" size={14} />
                Preview Demo Data
              </button>
            </div>
          </div>
        ) : activeTab === "overview" ? (
          <div
            className={`dc-dashboard-grid${dashboardLoading && dashboard ? " dc-is-refreshing" : ""}`}
            aria-busy={dashboardLoading}
          >
            {hasCarriedOverviewFilters && overviewCarriedFilters && (
              <div
                className="dc-carried-bar"
                role="region"
                aria-label="Carried-over Explorer filters"
                data-testid="overview-carried-bar"
              >
                <span className="dc-carried-label">
                  From Explorer (day-level):
                </span>
                <div className="dc-chip-row">
                  {overviewCarriedFilters.q && (
                    <button
                      type="button"
                      className="dc-chip is-active"
                      onClick={() =>
                        updateCarriedFilters((prev) => {
                          const { q: _r, ...rest } = prev;
                          return rest;
                        })
                      }
                      title="Remove carried search filter"
                      data-testid="carried-chip-search"
                    >
                      <span>Search: &ldquo;{overviewCarriedFilters.q}&rdquo;</span>
                      <Icon name="x" size={11} />
                    </button>
                  )}
                  {overviewCarriedFilters.bulletTypes &&
                    overviewCarriedFilters.bulletTypes.length > 0 && (
                      <button
                        type="button"
                        className="dc-chip is-active"
                        onClick={() =>
                          updateCarriedFilters((prev) => {
                            const { bulletTypes: _r, ...rest } = prev;
                            return rest;
                          })
                        }
                        title="Remove carried bullet type filter"
                        data-testid="carried-chip-bullets"
                      >
                        <span>
                          Bullets:{" "}
                          {overviewCarriedFilters.bulletTypes
                            .map((t) => BULLET_TYPE_LABELS[t])
                            .join(", ")}
                        </span>
                        <Icon name="x" size={11} />
                      </button>
                    )}
                  {overviewCarriedFilters.scaleName && (
                    <button
                      type="button"
                      className="dc-chip is-active"
                      onClick={() =>
                        updateCarriedFilters((prev) => {
                          const {
                            scaleName: _sn,
                            scaleMin: _smin,
                            scaleMax: _smax,
                            ...rest
                          } = prev;
                          return rest;
                        })
                      }
                      title="Remove carried scale filter"
                      data-testid="carried-chip-scale"
                    >
                      <span>
                        {overviewCarriedFilters.scaleName}
                        {overviewCarriedFilters.scaleMin !== undefined ||
                        overviewCarriedFilters.scaleMax !== undefined
                          ? `: ${overviewCarriedFilters.scaleMin ?? "any"}–${overviewCarriedFilters.scaleMax ?? "any"}`
                          : ""}
                      </span>
                      <Icon name="x" size={11} />
                    </button>
                  )}
                  {overviewCarriedFilters.singleDate && (
                    <button
                      type="button"
                      className="dc-chip is-active"
                      onClick={() =>
                        updateCarriedFilters((prev) => {
                          const { singleDate: _r, ...rest } = prev;
                          return rest;
                        })
                      }
                      title="Remove carried single-date filter"
                      data-testid="carried-chip-date"
                    >
                      <span>Date: {overviewCarriedFilters.singleDate}</span>
                      <Icon name="x" size={11} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="dc-btn dc-btn-quiet dc-btn-sm"
                  onClick={() => setOverviewCarriedFilters(null)}
                  data-testid="carried-clear-all"
                >
                  Clear all
                </button>
              </div>
            )}

            <SummaryCards
              summary={dashboard?.summary ?? null}
              moodMode={moodMode}
              onSelectMoodName={handleToggleMoodName}
              onSelectActivityId={handleToggleActivity}
            />

            <div className="dc-row-trend">
              <TrendChart
                trends={dashboard?.trends ?? []}
                scaleStats={dashboard?.scaleStats ?? []}
                granularity={granularity}
                moodMode={moodMode}
                lifeEventMarkers={dashboard?.lifeEventMarkers ?? []}
                onSelectDate={(d) => openDayReader(d)}
                onSelectLifeEvent={handleOpenLifeEvent}
              />
              <MoodDistribution
                distribution={dashboard?.moodDistribution ?? null}
                moodFilter={moodFilter}
                onToggleTier={handleToggleMoodTier}
                onToggleMoodName={handleToggleMoodName}
              />
            </div>

            <div className="dc-row-calendar">
              <CalendarHeatmap
                calendar={dashboard?.calendar ?? []}
                moodMode={moodMode}
                selectedDate={selectedDayDate}
                onSelectDate={(d) => openDayReader(d)}
              />
              <WeekdayProfile
                weekdayProfile={dashboard?.weekdayProfile ?? []}
                moodMode={moodMode}
              />
            </div>

            <JournalReferenceArcChart
              graph={dashboard?.journalReferences ?? null}
              hasActiveFilter={Boolean(
                range !== "all" ||
                  moodFilter.score !== undefined ||
                  moodFilter.name ||
                  activityIds.length > 0 ||
                  dashboard?.meta.carriedFilters,
              )}
              onSelectDate={(d) => openDayReader(d)}
            />

            <div className="dc-row-analytics">
              <ActivityLiftTable
                activities={dashboard?.activityStats ?? []}
                minSample={minSample}
                selectedActivityIds={activityIds}
                onMinSampleChange={setMinSample}
                onToggleActivity={handleToggleActivity}
              />
              <ScaleCorrelations
                scaleStats={dashboard?.scaleStats ?? []}
                correlationMatrix={dashboard?.correlationMatrix ?? null}
              />
            </div>
          </div>
        ) : activeTab === "explorer" ? (
          <ExplorerView
            data={explorer}
            loading={explorerLoading}
            error={explorerError}
            onRetry={triggerFullRefresh}
            query={explorerQueryRaw}
            onQueryChange={setExplorerQueryRaw}
            bulletTypes={explorerBulletTypes}
            onToggleBulletType={(type) => {
              setExplorerPage(1);
              if (type === "all") {
                setExplorerBulletTypes([]);
              } else {
                setExplorerBulletTypes((prev) =>
                  prev.includes(type)
                    ? prev.filter((item) => item !== type)
                    : [...prev, type],
                );
              }
            }}
            activityIds={activityIds}
            onToggleActivity={handleToggleActivity}
            scaleName={explorerScaleName}
            scaleMin={explorerScaleMin}
            scaleMax={explorerScaleMax}
            onScaleFilterChange={(patch) => {
              setExplorerPage(1);
              if ("scaleName" in patch) {
                setExplorerScaleName(patch.scaleName ?? null);
              }
              if ("scaleMin" in patch) {
                setExplorerScaleMin(patch.scaleMin ?? "");
              }
              if ("scaleMax" in patch) {
                setExplorerScaleMax(patch.scaleMax ?? "");
              }
            }}
            singleDate={explorerSingleDate}
            onSingleDateChange={(nextDate) => {
              setExplorerSingleDate(nextDate);
              setExplorerPage(1);
            }}
            hasExplorerCarryFilters={hasExplorerCarryFilters}
            onAnalyzeInOverview={handleAnalyzeInOverview}
            moodMode={moodMode}
            page={explorerPage}
            onPageChange={setExplorerPage}
            filterOptions={dashboard?.filterOptions ?? null}
            onSelectDate={(d) => openDayReader(d)}
            onClearFilters={() => {
              setExplorerQueryRaw("");
              setExplorerQueryDebounced("");
              setExplorerBulletTypes([]);
              setMoodFilter({});
              setActivityIds([]);
              setExplorerScaleName(null);
              setExplorerScaleMin("");
              setExplorerScaleMax("");
              setExplorerSingleDate("");
              setExplorerPage(1);
            }}
          />
        ) : activeTab === "entities" ? (
          <EntitiesView
            mode={mode}
            moodMode={moodMode}
            isOnline={isOnline}
            initialSelectedEntityId={selectedEntityId}
            refreshTick={refreshTick}
            onSelectDate={(d, hl) => openDayReader(d, hl ?? null)}
            onSelectLifeEvent={handleOpenLifeEvent}
            onOpenOrCreateWikiPage={(t, id, wpId) =>
              void handleOpenOrCreateWikiPage(t, id, wpId)
            }
            onPromoteEntityToEvent={(ent, mentionBulletIds) => {
              setPromoteEventDraft({
                title: ent.canonicalName,
                startDate:
                  ent.firstSeen ?? new Date().toISOString().slice(0, 10),
                endDate:
                  ent.lastSeen && ent.lastSeen !== ent.firstSeen
                    ? ent.lastSeen
                    : undefined,
                category: ent.entityType === "EVENT" ? "milestone" : "social",
                summary: ent.notes || `Promoted from entity ${ent.canonicalName}`,
                bulletIds: mentionBulletIds,
                entityIds: [ent.id],
              });
              setActiveTab("events");
            }}
            onMutated={triggerFullRefresh}
          />
        ) : activeTab === "events" ? (
          <EventsView
            mode={mode}
            moodMode={moodMode}
            initialSelectedEventId={selectedLifeEventId}
            promoteDraft={promoteEventDraft}
            refreshTick={refreshTick}
            onClearPromoteDraft={() => setPromoteEventDraft(null)}
            onSelectDate={(d) => openDayReader(d)}
            onSelectEntity={handleOpenEntity}
            onOpenOrCreateWikiPage={(t, id, wpId) =>
              void handleOpenOrCreateWikiPage(t, id, wpId)
            }
            onMutated={triggerFullRefresh}
          />
        ) : (
          <WikiView
            mode={mode}
            moodMode={moodMode}
            selectedPageId={selectedWikiPageId}
            refreshTick={refreshTick}
            onSelectPageId={setSelectedWikiPageId}
            onOpenEntity={handleOpenEntity}
            onOpenLifeEvent={handleOpenLifeEvent}
            onOpenDate={(d) => openDayReader(d)}
            onNavigateTab={(t) => setActiveTab(t)}
            onMutated={triggerFullRefresh}
          />
        )}
      </main>

      {workspace === "journal" && (
        <>
          <button
            type="button"
            className="dc-ask-fab"
            aria-label="Ask your journals (RAG Prompt Generator)"
            onClick={() => setAskRagOpen(true)}
            data-testid="floating-ask-btn"
          >
            <Icon name="sparkles" size={16} />
            <span>Ask</span>
          </button>

          <AskRagModal
            open={askRagOpen}
            mode={mode}
            moodMode={moodMode}
            isOnline={isOnline}
            isTopLayer={!selectedDayDate && !settingsOpen && !importOpen && !signInOpen}
            onClose={() => setAskRagOpen(false)}
            onOpenDate={(d) => openDayReader(d)}
          />
        </>
      )}

      <DayReaderDrawer
        date={selectedDayDate}
        onRetry={triggerFullRefresh}
        data={dayDetail}
        loading={dayLoading}
        error={dayError}
        moodMode={moodMode}
        mode={mode}
        availableDates={availableDates}
        entitySuggestions={entitySuggestions}
        highlight={dayHighlight}
        onClearHighlight={() => setDayHighlight(null)}
        onClose={() => {
          setSelectedDayDate(null);
          setDayHighlight(null);
        }}
        onNavigateDate={(d) => setSelectedDayDate(d)}
        onSelectEntity={handleOpenEntity}
        onSelectLifeEvent={handleOpenLifeEvent}
        onAttachBulletEntity={handleAttachBulletEntity}
        onDetachBulletEntity={handleDetachBulletEntity}
        onPromoteBulletToEvent={handlePromoteBulletToEvent}
      />

      <ImportModal
        open={importOpen}
        mode={mode}
        isOnline={isOnline}
        config={config}
        history={importHistory}
        historyLoading={historyLoading}
        activeRun={activeImportRun}
        busyAction={importBusy}
        error={importError}
        onClose={() => setImportOpen(false)}
        onUploadCsv={handleUploadCsv}
        onSync={handleModalSync}
        onReparse={handleReparse}
        onSwitchToLive={() => handleModeChange("live")}
        onOpenSettings={(tab) => handleOpenSettings(tab ?? "sync")}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        mode={mode}
        isOnline={isOnline}
        localStatus={localStatus}
        refreshTick={refreshTick}
        config={config}
        auth={auth}
        cloudSync={cloudSync}
        cloudSyncBusy={cloudSyncBusy}
        syncing={quickSyncing || importBusy !== null}
        onClose={() => setSettingsOpen(false)}
        onConfigUpdated={(next) => setConfig(next)}
        onDataChanged={async (result) => {
          if (result?.reparsed) {
            setActiveImportRun(result.reparsed);
          }
          triggerFullRefresh();
          await loadConfig();
          if (importOpen) {
            await loadImportHistory();
          }
        }}
        onModeChange={handleModeChange}
        onSwitchToLive={() => handleModeChange("live")}
        onOpenImport={() => {
          setSettingsOpen(false);
          setImportOpen(true);
        }}
        onQuickSync={() => void handleQuickSync()}
        onCloudPush={handleCloudPush}
        onCloudPull={handleCloudPull}
        onRestoreBackupFile={handleRestoreBackupFile}
        onRecoverPrevSnapshot={handleRecoverPrevSnapshot}
        onClaimLegacyDb={handleClaimLegacyDb}
        onOpenSignIn={() => {
          setSettingsOpen(false);
          setSignInOpen(true);
        }}
        onSignOut={handleSignOut}
      />

      <SignInModal
        open={signInOpen}
        googleOAuthConfigured={Boolean(auth?.googleOAuthConfigured)}
        onClose={() => setSignInOpen(false)}
        onContinueDemo={() => {
          setSignInOpen(false);
          setMode("demo");
        }}
      />
      {syncToast && (
        <div
          className={`dc-sync-toast is-${syncToast.kind}`}
          role="status"
          aria-live="polite"
          data-testid="sync-toast"
        >
          <div className="dc-sync-toast-body">
            <div className="dc-sync-toast-title">{syncToast.title}</div>
            <div className="dc-sync-toast-msg">{syncToast.message}</div>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Dismiss sync notification"
            onClick={() => setSyncToast(null)}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}

      {isMobileViewport && (
        <MobileBottomNav
          workspace={workspace}
          tasksTab={tasksTab}
          onTasksTabChange={setTasksTab}
          activeTab={activeTab}
          onTabChange={(tab) => {
            if (tab === "wiki" && activeTab === "wiki") {
              setSelectedWikiPageId(null);
            }
            setActiveTab(tab);
          }}
        />
      )}
    </div>
  );
}

export default function App() {
  return <DeuxCerModule />;
}
