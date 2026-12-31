import { useEffect, useRef, useState } from "react";
import type {
  AuthMeResponse,
  CloudSyncState,
  ConfigPublicState,
  DashboardMeta,
  DataMode,
  LocalEngineSyncStatus,
} from "../../shared/types.js";
import { createLocalHandoffApi } from "../api/client.js";
import { Icon } from "./Icon.js";

export type WorkspaceKind = "tasks" | "journal";

export type TasksViewTab = "today" | "tomorrow" | "upcoming" | "projects";

export type ActiveViewTab =
  | "overview"
  | "explorer"
  | "entities"
  | "events"
  | "wiki";

export interface HeaderBarProps {
  workspace: WorkspaceKind;
  onWorkspaceChange: (ws: WorkspaceKind) => void;
  tasksTab: TasksViewTab;
  onTasksTabChange: (tab: TasksViewTab) => void;
  activeTab: ActiveViewTab;
  onTabChange: (tab: ActiveViewTab) => void;
  isMobileViewport?: boolean;
  isOnline?: boolean;
  localStatus?: LocalEngineSyncStatus | null;
  mode: DataMode;
  onModeChange: (mode: DataMode) => void;
  meta: DashboardMeta | null;
  config: ConfigPublicState | null;
  syncing: boolean;
  auth: AuthMeResponse | null;
  cloudSync: CloudSyncState | null;
  cloudSyncBusy: boolean;
  onOpenImport: () => void;
  onQuickSync: () => void;
  onOpenSettings: () => void;
  onOpenSyncAccountSettings?: () => void;
  onOpenUnmappedMoods?: () => void;
  onOpenSignIn: () => void;
  onCloudPush: () => void;
  onCloudPull: () => void;
  onSignOut: () => void;
}

function formatSyncTime(iso: string | null | undefined): string {
  if (!iso) return "Never synced";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso;
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `Synced ${d.toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    })}`;
  }
  return `Synced ${d.toLocaleDateString([], {
    month: "short",
    day: "numeric",
  })} ${d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })}`;
}

function getCloudStatusBadge(cloudSync: CloudSyncState | null): {
  label: string;
  dotClass: string;
} {
  if (!cloudSync) return { label: "Cloud", dotClass: "is-idle" };
  switch (cloudSync.status) {
    case "synced":
      return { label: "Cloud Synced", dotClass: "is-live" };
    case "syncing":
      return { label: "Backing up…", dotClass: "is-demo" };
    case "dirty":
      return { label: "Pending backup", dotClass: "is-demo" };
    case "conflict":
      return { label: "Sync Conflict", dotClass: "is-error" };
    case "reauth_required":
      return { label: "Reconnect", dotClass: "is-error" };
    case "error":
      return { label: "Backup Error", dotClass: "is-error" };
    case "disabled":
      return { label: "Backup Off", dotClass: "is-idle" };
    default:
      return { label: "Cloud Ready", dotClass: "is-idle" };
  }
}

export function HeaderBar({
  workspace,
  onWorkspaceChange,
  tasksTab,
  onTasksTabChange,
  activeTab,
  onTabChange,
  isMobileViewport = false,
  isOnline = true,
  localStatus = null,
  mode,
  onModeChange,
  meta,
  config,
  syncing,
  auth,
  cloudSync,
  cloudSyncBusy,
  onOpenImport,
  onQuickSync,
  onOpenSettings,
  onOpenSyncAccountSettings,
  onOpenUnmappedMoods,
  onOpenSignIn,
  onCloudPush,
  onCloudPull,
  onSignOut,
}: HeaderBarProps) {
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [handoffBusy, setHandoffBusy] = useState(false);
  const [handoffUrl, setHandoffUrl] = useState<string | null>(null);
  const [handoffStatus, setHandoffStatus] = useState<string | null>(null);
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!accountMenuOpen) {
      setHandoffUrl(null);
      setHandoffStatus(null);
      setHandoffError(null);
      return;
    }
    const handleClickOutside = (e: MouseEvent) => {
      if (
        accountMenuRef.current &&
        !accountMenuRef.current.contains(e.target as Node)
      ) {
        setAccountMenuOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleKey);
    };
  }, [accountMenuOpen]);

  const journalTabOrder: ActiveViewTab[] = [
    "overview",
    "explorer",
    "entities",
    "events",
    "wiki",
  ];
  const tasksTabOrder: TasksViewTab[] = [
    "today",
    "tomorrow",
    "upcoming",
    "projects",
  ];

  const handleJournalTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % journalTabOrder.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + journalTabOrder.length) % journalTabOrder.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = journalTabOrder.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onTabChange(journalTabOrder[nextIdx]!);
      const container = e.currentTarget.parentElement;
      const buttons =
        container?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIdx]?.focus();
    }
  };

  const handleTasksTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tasksTabOrder.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + tasksTabOrder.length) % tasksTabOrder.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tasksTabOrder.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onTasksTabChange(tasksTabOrder[nextIdx]!);
      const container = e.currentTarget.parentElement;
      const buttons =
        container?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIdx]?.focus();
    }
  };

  const isTasksWorkspace = workspace === "tasks";

  const isDemo = mode === "demo";
  const totalEntries = meta?.totalEntriesInDb ?? config?.entryCount ?? 0;
  const totalDays = meta?.totalDaysInDb ?? config?.dayCount ?? 0;
  const lastImportAt = meta?.lastImportAt ?? config?.lastImportAt ?? null;
  const unmappedCount =
    meta?.unmappedMoodCount ?? config?.unmappedMoodCount ?? 0;

  const statusDotClass = isDemo
    ? "is-demo"
    : config?.lastImportStatus === "error"
      ? "is-error"
      : totalEntries > 0
        ? "is-live"
        : "is-idle";

  const statusLabel = isDemo
    ? "Demo Sandbox"
    : totalEntries > 0
      ? "Live DB"
      : "Empty DB";

  const showAuthControls = Boolean(auth?.authRequired);
  const isSignedIn = Boolean(auth?.authenticated && auth?.user);
  const cloudBadge = getCloudStatusBadge(cloudSync);
  const userInitial = (auth?.user?.name || auth?.user?.email || "U")
    .trim()
    .charAt(0)
    .toUpperCase();

  const offlinePill = (() => {
    if (
      localStatus?.sessionExpiredOffline &&
      (localStatus?.pendingEditCount ?? 0) > 0
    ) {
      return {
        kind: "offline" as const,
        label: `Sign in to sync · ${localStatus.pendingEditCount} saved`,
        dotClass: "is-error",
      };
    }
    if (isDemo) return null;
    if (!isOnline) {
      const pending = localStatus?.pendingEditCount ?? 0;
      return {
        kind: "offline" as const,
        label:
          pending > 0
            ? `Offline · ${pending} unsynced ${pending === 1 ? "edit" : "edits"}`
            : "Offline",
        dotClass: "is-demo",
      };
    }
    if (localStatus?.syncing) {
      return {
        kind: "syncing" as const,
        label: "Syncing…",
        dotClass: "is-demo",
      };
    }
    if (localStatus?.dirty && (localStatus?.pendingEditCount ?? 0) > 0) {
      return {
        kind: "dirty" as const,
        label: `Pending · ${localStatus.pendingEditCount} unsynced`,
        dotClass: "is-demo",
      };
    }
    if (
      localStatus?.engineType === "opfs-sahpool" &&
      localStatus.lastSyncedAt &&
      !showAuthControls
    ) {
      return {
        kind: "synced" as const,
        label: "Cloud Synced",
        dotClass: "is-live",
      };
    }
    return null;
  })();

  return (
    <header className="dc-topbar" data-testid="header-bar">
      <div className="dc-brand-block">
        <div className="dc-brand-notch" aria-hidden="true">
          <Icon name="activity" size={15} />
        </div>
        <div className="dc-brand-copy">
          <div className="dc-brand-title-row">
            <h1 className="dc-header-title">DeuxCer</h1>
            <span
              className={`dc-status-dot ${statusDotClass} dc-show-mobile-only`}
              title={statusLabel}
              aria-hidden="true"
            />
            {offlinePill && (
              <span
                className={`dc-offline-pill is-${offlinePill.kind} dc-hide-mobile`}
                data-testid="offline-sync-pill"
                role="status"
                aria-live="polite"
              >
                {offlinePill.kind === "offline" ? (
                  <Icon name="wifiOff" size={11} />
                ) : (
                  <span
                    className={`dc-status-dot ${offlinePill.dotClass}`}
                    aria-hidden="true"
                  />
                )}
                <span>{offlinePill.label}</span>
              </span>
            )}
            {!isDemo && !isTasksWorkspace && unmappedCount > 0 && (
              <button
                type="button"
                className="dc-badge dc-badge-warning dc-hide-mobile"
                onClick={onOpenUnmappedMoods ?? onOpenSettings}
                title="Unmapped moods detected — click to configure in Settings → Moods"
                style={{ cursor: "pointer" }}
              >
                {unmappedCount} unmapped
              </button>
            )}
          </div>
          <div className="dc-header-subtitle">
            <span className="dc-status-inline">
              <span
                className={`dc-status-dot ${statusDotClass}`}
                aria-hidden="true"
              />
              {statusLabel}
            </span>
            {isTasksWorkspace ? (
              <>
                <span className="dc-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="dc-mono">
                  {isDemo ? "Student Demo Tasks" : "Offline-First Tasks"}
                </span>
              </>
            ) : (
              <>
                <span className="dc-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="dc-mono">
                  {isDemo ? "In-memory sample" : formatSyncTime(lastImportAt)}
                </span>
                <span className="dc-meta-sep" aria-hidden="true">
                  ·
                </span>
                <span className="dc-mono">
                  {totalEntries} {totalEntries === 1 ? "entry" : "entries"} /{" "}
                  {totalDays} {totalDays === 1 ? "day" : "days"}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      <nav className="dc-header-nav" aria-label="Primary navigation">
        <div
          className="dc-segmented-group dc-workspace-switcher"
          role="group"
          aria-label="Workspace switcher"
          data-testid="workspace-switcher"
        >
          <button
            type="button"
            aria-pressed={isTasksWorkspace}
            className={`dc-segmented-btn is-accent ${isTasksWorkspace ? "is-active" : ""}`}
            onClick={() => onWorkspaceChange("tasks")}
            data-testid="workspace-tasks"
          >
            Tasks
          </button>
          <button
            type="button"
            aria-pressed={!isTasksWorkspace}
            className={`dc-segmented-btn is-accent ${!isTasksWorkspace ? "is-active" : ""}`}
            onClick={() => onWorkspaceChange("journal")}
            data-testid="workspace-journal"
          >
            Journal
          </button>
        </div>

        {!isMobileViewport &&
          (isTasksWorkspace ? (
            <div
              className="dc-segmented-group"
              role="tablist"
              aria-label="Tasks views"
            >
              {(
                [
                  ["today", "Today"],
                  ["tomorrow", "Tomorrow"],
                  ["upcoming", "Upcoming"],
                  ["projects", "Projects"],
                ] as Array<[TasksViewTab, string]>
              ).map(([tabId, label], idx) => (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  aria-selected={tasksTab === tabId}
                  tabIndex={tasksTab === tabId ? 0 : -1}
                  className={`dc-segmented-btn is-accent ${tasksTab === tabId ? "is-active" : ""}`}
                  onClick={() => onTasksTabChange(tabId)}
                  onKeyDown={(e) => handleTasksTabKeyDown(e, idx)}
                  data-testid={`tab-${tabId}`}
                >
                  {label}
                </button>
              ))}
            </div>
          ) : (
            <div
              className="dc-segmented-group"
              role="tablist"
              aria-label="Primary view"
            >
              {(
                [
                  ["overview", "Overview"],
                  ["explorer", "Explorer"],
                  ["entities", "Entities"],
                  ["events", "Events"],
                  ["wiki", "Wiki"],
                ] as Array<[ActiveViewTab, string]>
              ).map(([tabId, label], idx) => (
                <button
                  key={tabId}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === tabId}
                  tabIndex={activeTab === tabId ? 0 : -1}
                  className={`dc-segmented-btn is-accent ${activeTab === tabId ? "is-active" : ""}`}
                  onClick={() => onTabChange(tabId)}
                  onKeyDown={(e) => handleJournalTabKeyDown(e, idx)}
                  data-testid={`tab-${tabId}`}
                >
                  {label}
                </button>
              ))}
            </div>
          ))}

        {!isMobileViewport && (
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
              data-testid="mode-demo"
            >
              Demo
            </button>
            <button
              type="button"
              aria-pressed={!isDemo}
              className={`dc-segmented-btn is-accent ${!isDemo ? "is-active" : ""}`}
              onClick={() => onModeChange("live")}
              data-testid="mode-live"
            >
              Live
            </button>
          </div>
        )}

        <div className="dc-header-actions">
          {!isTasksWorkspace && (
            <>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-hide-mobile"
                onClick={onOpenImport}
                data-testid="open-import-btn"
              >
                <Icon name="upload" size={14} />
                Import
              </button>

              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-hide-mobile"
                onClick={onQuickSync}
                disabled={syncing || isDemo || !isOnline}
                style={
                  !isDemo && !syncing && isOnline
                    ? {
                        borderColor: "var(--dc-accent-border)",
                        color: "var(--dc-accent-text)",
                        background: "var(--dc-accent-soft)",
                      }
                    : undefined
                }
                title={
                  !isOnline
                    ? "Offline — Daylio Google Drive folder sync requires internet"
                    : isDemo
                      ? "Switch to Live mode to sync Daylio CSV from Google Drive"
                      : "Sync latest Daylio CSV from Google Drive folder URL"
                }
                data-testid="sync-btn"
              >
                <Icon
                  name="refresh"
                  size={14}
                  className={syncing ? "dc-spin" : ""}
                />
                {syncing ? "Syncing" : "Sync"}
              </button>
            </>
          )}

          <button
            type="button"
            className="dc-btn dc-btn-quiet dc-header-settings-btn"
            aria-label="Settings"
            title="Settings"
            onClick={onOpenSettings}
            data-testid="settings-btn"
          >
            <Icon name="sliders" size={14} />
            <span className="dc-hide-mobile">Settings</span>
          </button>

          {showAuthControls && !isSignedIn && (
            <button
              type="button"
              className="dc-btn dc-btn-primary"
              disabled={!isOnline}
              title={!isOnline ? "Offline — Google Sign-In requires internet" : undefined}
              onClick={onOpenSignIn}
              data-testid="header-sign-in-btn"
            >
              <Icon name="logIn" size={14} />
              <span>
                Sign in<span className="dc-hide-xs"> with Google</span>
              </span>
            </button>
          )}

          {showAuthControls && isSignedIn && auth?.user && (
            <div
              ref={accountMenuRef}
              style={{ position: "relative", display: "inline-flex" }}
            >
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                aria-haspopup="menu"
                aria-expanded={accountMenuOpen}
                onClick={() => setAccountMenuOpen((open) => !open)}
                data-testid="account-menu-btn"
                style={{ gap: 7, paddingLeft: 8, paddingRight: 10 }}
              >
                {auth.user.avatarUrl ? (
                  <img
                    src={auth.user.avatarUrl}
                    alt=""
                    referrerPolicy="no-referrer"
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: "50%",
                      objectFit: "cover",
                    }}
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    style={{
                      width: 18,
                      height: 18,
                      borderRadius: "50%",
                      background: "var(--dc-accent-soft)",
                      border: "1px solid var(--dc-accent-border)",
                      color: "var(--dc-accent-text)",
                      display: "inline-flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontSize: 11,
                      fontWeight: 600,
                    }}
                  >
                    {userInitial}
                  </span>
                )}
                <span
                  className={`dc-status-dot ${cloudBadge.dotClass}`}
                  aria-hidden="true"
                />
                <span className="dc-hide-xs" style={{ fontSize: 12.5 }}>
                  {cloudBadge.label}
                </span>
                <Icon name="chevronDown" size={12} />
              </button>

              {accountMenuOpen && (
                <div
                  role="menu"
                  data-testid="account-menu-popover"
                  style={{
                    position: "absolute",
                    top: "calc(100% + 6px)",
                    right: 0,
                    width: 280,
                    zIndex: 80,
                    background: "var(--dc-bg-raised)",
                    border: "1px solid var(--dc-border-control)",
                    borderRadius: "var(--dc-radius-card)",
                    boxShadow: "var(--dc-shadow-popover)",
                    padding: 12,
                    display: "grid",
                    gap: 10,
                  }}
                >
                  <div
                    style={{
                      display: "grid",
                      gap: 2,
                      paddingBottom: 8,
                      borderBottom: "1px solid var(--dc-border-hairline)",
                    }}
                  >
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 13.5,
                        color: "var(--dc-text-primary)",
                      }}
                    >
                      {auth.user.name}
                    </div>
                    <div
                      className="dc-mono"
                      style={{
                        fontSize: 11.5,
                        color: "var(--dc-text-muted)",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {auth.user.email}
                    </div>
                  </div>

                  <div style={{ display: "grid", gap: 4, fontSize: 12 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        color: "var(--dc-text-secondary)",
                      }}
                    >
                      <span>Google Drive Backup</span>
                      <span
                        className="dc-status-inline dc-mono"
                        style={{ fontSize: 11.5 }}
                      >
                        <span
                          className={`dc-status-dot ${cloudBadge.dotClass}`}
                          aria-hidden="true"
                        />
                        {cloudBadge.label}
                      </span>
                    </div>
                    <div
                      className="dc-mono"
                      style={{ fontSize: 11.5, color: "var(--dc-text-muted)" }}
                    >
                      {cloudSync?.lastSyncedAt
                        ? formatSyncTime(cloudSync.lastSyncedAt)
                        : "Not backed up yet"}
                      {cloudSync?.remoteRevision
                        ? ` · rev ${cloudSync.remoteRevision}`
                        : ""}
                    </div>
                    {cloudSync?.lastError && (
                      <div
                        style={{
                          fontSize: 11.5,
                          color: "var(--dc-negative)",
                          marginTop: 2,
                        }}
                      >
                        {cloudSync.lastError}
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      display: "grid",
                      gap: 6,
                      paddingTop: 6,
                      borderTop: "1px solid var(--dc-border-hairline)",
                    }}
                  >
                    {isMobileViewport && (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingBottom: 6,
                          borderBottom: "1px solid var(--dc-border-hairline)",
                        }}
                      >
                        <span
                          style={{
                            fontSize: 12,
                            color: "var(--dc-text-secondary)",
                            fontWeight: 500,
                          }}
                        >
                          Data Mode
                        </span>
                        <div
                          className="dc-segmented-group"
                          role="group"
                          aria-label="Data source mode"
                        >
                          <button
                            type="button"
                            aria-pressed={isDemo}
                            className={`dc-segmented-btn is-demo ${isDemo ? "is-active" : ""}`}
                            onClick={() => {
                              onModeChange("demo");
                              setAccountMenuOpen(false);
                            }}
                            data-testid="account-mode-demo"
                          >
                            Demo
                          </button>
                          <button
                            type="button"
                            aria-pressed={!isDemo}
                            className={`dc-segmented-btn is-accent ${!isDemo ? "is-active" : ""}`}
                            onClick={() => {
                              onModeChange("live");
                              setAccountMenuOpen(false);
                            }}
                            data-testid="account-mode-live"
                          >
                            Live
                          </button>
                        </div>
                      </div>
                    )}
                    {isMobileViewport && !isTasksWorkspace && (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          onClick={() => {
                            setAccountMenuOpen(false);
                            onOpenImport();
                          }}
                          data-testid="account-import-csv-btn"
                          style={{ justifyContent: "flex-start" }}
                        >
                          <Icon name="upload" size={13} />
                          Import CSV
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={syncing || isDemo || !isOnline}
                          onClick={() => {
                            setAccountMenuOpen(false);
                            onQuickSync();
                          }}
                          data-testid="account-sync-csv-btn"
                          style={{ justifyContent: "flex-start" }}
                        >
                          <Icon
                            name="refresh"
                            size={13}
                            className={syncing ? "dc-spin" : ""}
                          />
                          {syncing ? "Syncing…" : "Sync Daylio CSV"}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      disabled={cloudSyncBusy || !cloudSync?.enabled || !isOnline}
                      title={!isOnline ? "Offline — Cloud backup resumes automatically on reconnect" : undefined}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onCloudPush();
                      }}
                      data-testid="account-backup-now-btn"
                      style={{ justifyContent: "flex-start" }}
                    >
                      <Icon name="upload" size={13} />
                      {!isOnline
                        ? "Back up Now (Offline)"
                        : cloudSyncBusy
                          ? "Syncing…"
                          : "Back up Now"}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      disabled={cloudSyncBusy || !cloudSync?.enabled || !isOnline}
                      title={!isOnline ? "Offline — Cloud restore requires internet" : undefined}
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onCloudPull();
                      }}
                      data-testid="account-restore-cloud-btn"
                      style={{ justifyContent: "flex-start" }}
                    >
                      <Icon name="cloud" size={13} />
                      {!isOnline ? "Restore from Cloud (Offline)" : "Restore from Cloud"}
                    </button>
                    {auth.localDevHandoffAvailable && (
                      <div style={{ display: "grid", gap: 4 }}>
                        <button
                          type="button"
                          role="menuitem"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          disabled={handoffBusy}
                          onClick={async () => {
                            setHandoffBusy(true);
                            setHandoffError(null);
                            setHandoffStatus(null);
                            try {
                              const res = await createLocalHandoffApi();
                              let copied = false;
                              try {
                                await navigator.clipboard?.writeText(res.url);
                                copied = true;
                              } catch {
                                copied = false;
                              }
                              setHandoffUrl(res.url);
                              setHandoffStatus(
                                copied
                                  ? "Copied! Paste in Antigravity's browser (2 min)"
                                  : "Link ready — copy & paste into Antigravity's browser (2 min)",
                              );
                            } catch (err) {
                              setHandoffError(
                                err instanceof Error
                                  ? err.message
                                  : "Could not create login link.",
                              );
                            } finally {
                              setHandoffBusy(false);
                            }
                          }}
                          data-testid="account-local-handoff-btn"
                          style={{ justifyContent: "flex-start" }}
                        >
                          <Icon name="copy" size={13} />
                          {handoffBusy
                            ? "Generating…"
                            : "Copy Local Browser Login Link"}
                        </button>
                        {handoffUrl && (
                          <input
                            type="text"
                            readOnly
                            value={handoffUrl}
                            aria-label="Local browser login link"
                            onFocus={(e) => e.currentTarget.select()}
                            className="dc-input dc-mono"
                            style={{ fontSize: 11, padding: "4px 6px" }}
                          />
                        )}
                        {handoffStatus && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--dc-accent-text)",
                            }}
                          >
                            {handoffStatus}
                          </div>
                        )}
                        {handoffError && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--dc-negative)",
                            }}
                          >
                            {handoffError}
                          </div>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      className="dc-btn dc-btn-quiet dc-btn-sm"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        (onOpenSyncAccountSettings ?? onOpenSettings)();
                      }}
                      style={{ justifyContent: "flex-start" }}
                    >
                      <Icon name="sliders" size={13} />
                      Sync &amp; Account Settings
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="dc-btn dc-btn-quiet dc-btn-sm"
                      disabled={!isOnline}
                      title={
                        !isOnline
                          ? "Sign out when back online to avoid losing unsynced offline edits"
                          : undefined
                      }
                      onClick={() => {
                        setAccountMenuOpen(false);
                        onSignOut();
                      }}
                      data-testid="account-sign-out-btn"
                      style={{
                        justifyContent: "flex-start",
                        color: "var(--dc-negative)",
                      }}
                    >
                      <Icon name="logOut" size={13} />
                      {!isOnline ? "Sign Out (Offline)" : "Sign Out"}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </nav>
      {isMobileViewport && (offlinePill || (!isDemo && !isTasksWorkspace && unmappedCount > 0)) && (
        <div className="dc-header-status-subrow">
          {offlinePill && (
            <span
              className={`dc-offline-pill is-${offlinePill.kind}`}
              data-testid="offline-sync-pill-mobile"
              role="status"
              aria-live="polite"
            >
              {offlinePill.kind === "offline" ? (
                <Icon name="wifiOff" size={11} />
              ) : (
                <span
                  className={`dc-status-dot ${offlinePill.dotClass}`}
                  aria-hidden="true"
                />
              )}
              <span>{offlinePill.label}</span>
            </span>
          )}
          {!isDemo && !isTasksWorkspace && unmappedCount > 0 && (
            <button
              type="button"
              className="dc-badge dc-badge-warning"
              onClick={onOpenUnmappedMoods ?? onOpenSettings}
              title="Unmapped moods detected — click to configure in Settings → Moods"
              style={{ cursor: "pointer" }}
            >
              {unmappedCount} unmapped
            </button>
          )}
        </div>
      )}
    </header>
  );
}
