import type { ActiveViewTab } from "./HeaderBar.js";
import { Icon, type IconName } from "./Icon.js";

export interface MobileBottomNavProps {
  activeTab: ActiveViewTab;
  onTabChange: (tab: ActiveViewTab) => void;
}

const MOBILE_TABS: Array<{ id: ActiveViewTab; label: string; icon: IconName }> = [
  { id: "overview", label: "Overview", icon: "activity" },
  { id: "explorer", label: "Explorer", icon: "search" },
  { id: "entities", label: "Entities", icon: "users" },
  { id: "events", label: "Events", icon: "flag" },
  { id: "wiki", label: "Wiki", icon: "bookOpen" },
];

export function MobileBottomNav({
  activeTab,
  onTabChange,
}: MobileBottomNavProps) {
  const handleKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    idx: number,
  ) => {
    let nextIdx = -1;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % MOBILE_TABS.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + MOBILE_TABS.length) % MOBILE_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = MOBILE_TABS.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      onTabChange(MOBILE_TABS[nextIdx]!.id);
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
    >
      <div
        className="dc-mobile-bottom-tablist"
        role="tablist"
        aria-label="Primary view"
      >
        {MOBILE_TABS.map((tab, idx) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              className={`dc-mobile-tab-btn${isActive ? " is-active" : ""}`}
              onClick={() => onTabChange(tab.id)}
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
