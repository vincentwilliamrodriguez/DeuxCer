import type {
  ActiveViewTab,
  TasksViewTab,
  WorkspaceKind,
} from "./HeaderBar.js";
import { Icon, type IconName } from "./Icon.js";

export interface MobileBottomNavProps {
  workspace: WorkspaceKind;
  tasksTab: TasksViewTab;
  onTasksTabChange: (tab: TasksViewTab) => void;
  activeTab: ActiveViewTab;
  onTabChange: (tab: ActiveViewTab) => void;
}

const TASKS_MOBILE_TABS: Array<{
  id: TasksViewTab;
  label: string;
  icon: IconName;
}> = [
  { id: "today", label: "Today", icon: "sun" },
  { id: "tomorrow", label: "Tomorrow", icon: "sunrise" },
  { id: "upcoming", label: "Upcoming", icon: "calendar" },
  { id: "projects", label: "Projects", icon: "folder" },
];

const JOURNAL_MOBILE_TABS: Array<{
  id: ActiveViewTab;
  label: string;
  icon: IconName;
}> = [
  { id: "overview", label: "Overview", icon: "activity" },
  { id: "explorer", label: "Explorer", icon: "search" },
  { id: "entities", label: "Entities", icon: "users" },
  { id: "events", label: "Events", icon: "flag" },
  { id: "wiki", label: "Wiki", icon: "bookOpen" },
];

export function MobileBottomNav({
  workspace,
  tasksTab,
  onTasksTabChange,
  activeTab,
  onTabChange,
}: MobileBottomNavProps) {
  const isTasks = workspace === "tasks";
  const tabs = isTasks ? TASKS_MOBILE_TABS : JOURNAL_MOBILE_TABS;

  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      if (isTasks) {
        onTasksTabChange(TASKS_MOBILE_TABS[nextIdx]!.id);
      } else {
        onTabChange(JOURNAL_MOBILE_TABS[nextIdx]!.id);
      }
      const container = e.currentTarget.parentElement;
      const buttons =
        container?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
      buttons?.[nextIdx]?.focus();
    }
  };

  return (
    <nav
      className="dc-mobile-bottom-nav"
      aria-label="Primary navigation"
      data-testid="mobile-bottom-nav"
      data-workspace={workspace}
    >
      <div
        className={`dc-mobile-bottom-tablist${isTasks ? " is-cols-4" : ""}`}
        role="tablist"
        aria-label={isTasks ? "Tasks views" : "Journal views"}
      >
        {tabs.map((tab, idx) => {
          const isActive = isTasks
            ? tasksTab === tab.id
            : activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`dc-mobile-tab-btn${isActive ? " is-active" : ""}`}
              onClick={() => {
                if (isTasks) {
                  onTasksTabChange(tab.id as TasksViewTab);
                } else {
                  onTabChange(tab.id as ActiveViewTab);
                }
              }}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              data-testid={`tab-${tab.id}`}
            >
              <Icon name={tab.icon} size={17} />
              <span className="dc-mobile-tab-label">{tab.label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
