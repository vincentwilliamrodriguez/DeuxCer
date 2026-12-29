import type {
  ConfigPublicState,
  DashboardMeta,
  DataMode,
} from "../../shared/types.js";
import { Icon } from "./Icon.js";

export type ActiveViewTab =
  | "overview"
  | "explorer"
  | "entities"
  | "events"
  | "wiki";

export interface HeaderBarProps {
  activeTab: ActiveViewTab;
  onTabChange: (tab: ActiveViewTab) => void;
  mode: DataMode;
  onModeChange: (mode: DataMode) => void;
  meta: DashboardMeta | null;
  config: ConfigPublicState | null;
  syncing: boolean;
  onOpenImport: () => void;
  onQuickSync: () => void;
  onOpenSettings: () => void;
  onOpenUnmappedMoods?: () => void;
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

export function HeaderBar({
  activeTab,
  onTabChange,
  mode,
  onModeChange,
  meta,
  config,
  syncing,
  onOpenImport,
  onQuickSync,
  onOpenSettings,
  onOpenUnmappedMoods,
}: HeaderBarProps) {
  const tabOrder: ActiveViewTab[] = [
    "overview",
    "explorer",
    "entities",
    "events",
    "wiki",
  ];
  const handleTabKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabOrder.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + tabOrder.length) % tabOrder.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabOrder.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const targetTab = tabOrder[nextIdx];
      onTabChange(targetTab);
      const container = e.currentTarget.parentElement;
      const buttons =
        container?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIdx]?.focus();
    }
  };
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

  return (
    <header className="dc-topbar" data-testid="header-bar">
      <div className="dc-brand-block">
        <div className="dc-brand-notch" aria-hidden="true">
          <Icon name="activity" size={15} />
        </div>
        <div className="dc-brand-copy">
          <div className="dc-brand-title-row">
            <h1 className="dc-header-title">DeuxCer</h1>
            {!isDemo && unmappedCount > 0 && (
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
          <div className="dc-header-subtitle">
            <span className="dc-status-inline">
              <span
                className={`dc-status-dot ${statusDotClass}`}
                aria-hidden="true"
              />
              {statusLabel}
            </span>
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
          </div>
        </div>
      </div>

      <nav className="dc-header-nav" aria-label="Primary navigation">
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
              onKeyDown={(e) => handleTabKeyDown(e, idx)}
              data-testid={`tab-${tabId}`}
            >
              {label}
            </button>
          ))}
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

        <div className="dc-header-actions">
          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={onOpenImport}
            data-testid="open-import-btn"
          >
            <Icon name="upload" size={14} />
            Import
          </button>

          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={onQuickSync}
            disabled={syncing || isDemo}
            style={
              !isDemo && !syncing
                ? {
                    borderColor: "var(--dc-accent-border)",
                    color: "var(--dc-accent-text)",
                    background: "var(--dc-accent-soft)",
                  }
                : undefined
            }
            title={
              isDemo
                ? "Switch to Live mode to sync from a configured source"
                : "Sync latest Daylio CSV from configured source"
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

          <button
            type="button"
            className="dc-btn dc-btn-quiet"
            onClick={onOpenSettings}
            data-testid="settings-btn"
          >
            <Icon name="sliders" size={14} />
            Settings
          </button>
        </div>
      </nav>
    </header>
  );
}
