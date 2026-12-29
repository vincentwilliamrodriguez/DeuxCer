import type {
  ActionableError,
  BulletType,
  ExplorerItem,
  ExplorerResponse,
  FilterOptions,
  MoodMode,
} from "../../shared/types.js";
import {
  BULLET_TYPES,
  BULLET_TYPE_LABELS,
  MOOD_TIER_COLORS,
} from "../../shared/constants.js";
import { Icon } from "./Icon.js";
import { JournalRefText } from "./JournalRefText.js";
import {
  DropdownSelect,
  type DropdownOption,
} from "./DropdownSelect.js";

export interface ExplorerViewProps {
  data: ExplorerResponse | null;
  loading: boolean;
  error: ActionableError | null;
  onRetry?: () => void;
  query: string;
  onQueryChange: (q: string) => void;
  bulletTypes: BulletType[];
  onToggleBulletType: (type: BulletType | "all") => void;
  activityIds: number[];
  onToggleActivity: (id: number) => void;
  scaleName: string | null;
  scaleMin: string;
  scaleMax: string;
  onScaleFilterChange: (patch: {
    scaleName?: string | null;
    scaleMin?: string;
    scaleMax?: string;
  }) => void;
  singleDate: string;
  onSingleDateChange: (date: string) => void;
  hasExplorerCarryFilters: boolean;
  onAnalyzeInOverview: () => void;
  moodMode: MoodMode;
  page: number;
  onPageChange: (page: number) => void;
  filterOptions: FilterOptions | null;
  onSelectDate: (date: string) => void;
  onClearFilters: () => void;
}

const BULLET_CHIP_SHORT_LABELS: Record<BulletType, string> = {
  accomplishment: "Accomplishment",
  event: "Event",
  gratitude: "Gratitude",
  worry: "Worry",
  main: "Main",
  plan_old: "Plan",
  extra: "Extra",
};

function formatMoodBadge(item: ExplorerItem, moodMode: MoodMode): string {
  const raw = item.mood.score;
  const hasOffset = Math.abs(item.moodOffsetTotal) > 0.001;
  if (moodMode === "adjusted" && hasOffset) {
    return `${raw.toFixed(0)} → ${item.adjustedMood.toFixed(2)}`;
  }
  return raw.toFixed(0);
}

export function ExplorerView({
  data,
  loading,
  error,
  onRetry,
  query = "",
  onQueryChange,
  bulletTypes = [],
  onToggleBulletType,
  activityIds = [],
  onToggleActivity,
  scaleName,
  scaleMin = "",
  scaleMax = "",
  onScaleFilterChange,
  singleDate = "",
  onSingleDateChange,
  hasExplorerCarryFilters = false,
  onAnalyzeInOverview,
  moodMode,
  page,
  onPageChange,
  filterOptions,
  onSelectDate,
  onClearFilters,
}: ExplorerViewProps) {
  const items = data?.items ?? [];
  const total = data?.total ?? 0;
  const pageSize = data?.pageSize ?? 25;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);

  const scaleOptions: DropdownOption[] = [
    { value: "", label: "Any scale" },
    ...(filterOptions?.scales ?? []).map((s) => ({
      value: s.name,
      label: s.name,
      meta: `/${s.defaultMax}`,
    })),
  ];

  const selectedActivities = (filterOptions?.activities ?? []).filter((a) =>
    activityIds.includes(a.id),
  );

  const scaleMinNum =
    scaleMin.trim() !== "" && Number.isFinite(Number(scaleMin))
      ? Number(scaleMin)
      : null;
  const scaleMaxNum =
    scaleMax.trim() !== "" && Number.isFinite(Number(scaleMax))
      ? Number(scaleMax)
      : null;
  const isScaleRangeInverted =
    scaleMinNum !== null && scaleMaxNum !== null && scaleMinNum > scaleMaxNum;

  const hasActiveFilters =
    query.trim().length > 0 ||
    bulletTypes.length > 0 ||
    activityIds.length > 0 ||
    Boolean(scaleName) ||
    scaleMin.trim().length > 0 ||
    scaleMax.trim().length > 0 ||
    singleDate.trim().length > 0;

  return (
    <section className="dc-explorer" aria-label="Journal and Bullet Explorer">
      <div className="dc-explorer-controls">
        <div className="dc-explorer-top-row">
          <div className="dc-explorer-search-wrap">
            <div className="dc-search-box">
              <Icon name="search" size={14} className="dc-search-icon" />
              <input
                type="text"
                className="dc-search-input"
                role="searchbox"
                aria-label="Search journal notes and bullets"
                placeholder="Search notes & bullets..."
                value={query}
                onChange={(e) => onQueryChange(e.target.value)}
              />
              {query.length > 0 && (
                <button
                  type="button"
                  className="dc-search-clear"
                  aria-label="Clear search query"
                  onClick={() => onQueryChange("")}
                >
                  <Icon name="x" size={12} />
                </button>
              )}
            </div>
          </div>

          <span
            className="dc-mono"
            role="status"
            aria-live="polite"
            style={{ fontSize: 12, color: "var(--dc-text-muted)" }}
          >
            {loading
              ? "Searching…"
              : `${total.toLocaleString()} match${total === 1 ? "" : "es"}`}
          </span>

          <button
            type="button"
            className={`dc-btn dc-btn-sm ${hasExplorerCarryFilters ? "dc-btn-primary" : "dc-btn-secondary"}`}
            onClick={onAnalyzeInOverview}
            title="Carry current Explorer filters (search, bullet types, scale range, date) into Overview at the day level"
            data-testid="analyze-in-overview-btn"
          >
            <Icon name="activity" size={13} />
            Analyze in Overview
          </button>
        </div>

        <div
          className="dc-chip-row"
          role="group"
          aria-label="Filter by bullet type"
        >
          <button
            type="button"
            className={`dc-chip${bulletTypes.length === 0 ? " is-active" : ""}`}
            aria-pressed={bulletTypes.length === 0}
            onClick={() => onToggleBulletType("all")}
          >
            All
          </button>
          {BULLET_TYPES.map((type) => {
            const active = bulletTypes.includes(type);
            return (
              <button
                key={type}
                type="button"
                className={`dc-chip${active ? " is-active" : ""}`}
                aria-pressed={active}
                onClick={() => onToggleBulletType(type)}
              >
                {BULLET_CHIP_SHORT_LABELS[type]}
              </button>
            );
          })}
        </div>

        <div className="dc-explorer-facets">
          <DropdownSelect
            ariaLabel="Filter by scale"
            value={scaleName ?? ""}
            options={scaleOptions}
            placeholder="Any scale"
            compact
            onChange={(v) => {
              const next = v || null;
              onScaleFilterChange({
                scaleName: next,
                ...(next ? {} : { scaleMin: "", scaleMax: "" }),
              });
            }}
          />

          {scaleName && (
            <div
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                flexWrap: "wrap",
              }}
            >
              <input
                type="number"
                step="any"
                className="dc-input dc-input-number"
                style={{ height: 28, width: 72 }}
                aria-label="Minimum scale value"
                aria-invalid={isScaleRangeInverted || undefined}
                aria-describedby={
                  isScaleRangeInverted ? "dc-explorer-scale-err" : undefined
                }
                placeholder="Min"
                value={scaleMin}
                onChange={(e) =>
                  onScaleFilterChange({ scaleMin: e.target.value })
                }
              />
              <span className="dc-date-sep">–</span>
              <input
                type="number"
                step="any"
                className="dc-input dc-input-number"
                style={{ height: 28, width: 72 }}
                aria-label="Maximum scale value"
                aria-invalid={isScaleRangeInverted || undefined}
                aria-describedby={
                  isScaleRangeInverted ? "dc-explorer-scale-err" : undefined
                }
                placeholder="Max"
                value={scaleMax}
                onChange={(e) =>
                  onScaleFilterChange({ scaleMax: e.target.value })
                }
              />
              {isScaleRangeInverted && (
                <span
                  id="dc-explorer-scale-err"
                  role="alert"
                  style={{ fontSize: 11.5, color: "var(--dc-negative)" }}
                >
                  Min must be ≤ Max
                </span>
              )}
            </div>
          )}

          <div className="dc-single-date-wrap">
            <input
              type="date"
              className="dc-input dc-single-date-input"
              aria-label="Filter by single date"
              value={singleDate}
              onChange={(e) => onSingleDateChange(e.target.value)}
              data-testid="explorer-single-date"
            />
            {singleDate && (
              <>
                <button
                  type="button"
                  className="dc-icon-btn dc-single-date-btn"
                  aria-label="Clear single date"
                  title="Clear single date"
                  onClick={() => onSingleDateChange("")}
                >
                  <Icon name="x" size={12} />
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm dc-single-date-open"
                  onClick={() => onSelectDate(singleDate)}
                  data-testid="explorer-open-day-btn"
                >
                  Open Day
                </button>
              </>
            )}
          </div>

          {hasActiveFilters && (
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-sm"
              onClick={onClearFilters}
            >
              <Icon name="rotateCcw" size={12} />
              Clear filters
            </button>
          )}
        </div>

        {selectedActivities.length > 0 && (
          <div className="dc-chip-row" aria-label="Active activity filters">
            {selectedActivities.map((act) => (
              <button
                key={act.id}
                type="button"
                className="dc-chip is-active"
                onClick={() => onToggleActivity(act.id)}
                title="Remove activity filter"
              >
                <span>{act.name}</span>
                <Icon name="x" size={11} />
              </button>
            ))}
          </div>
        )}
      </div>

      {error && (
        <div className="dc-alert is-error" role="alert">
          <div className="dc-alert-content">
            <div className="dc-alert-title">{error.title}</div>
            <div className="dc-alert-body">{error.message}</div>
            {error.steps.length > 0 && (
              <ul className="dc-alert-steps">
                {error.steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ul>
            )}
          </div>
          {onRetry && (
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              onClick={onRetry}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <div className="dc-ledger" aria-label="Matching journal bullets">
        <div className="dc-ledger-head">
          <span>
            {query.trim()
              ? `Search matches for "${query.trim()}"`
              : singleDate
                ? `Journal bullets on ${singleDate}`
                : "All indexed journal bullets"}
          </span>
          <span className="dc-mono">
            {total.toLocaleString()} result{total === 1 ? "" : "s"} · Click row to open Day Reader
          </span>
        </div>

        {loading && items.length === 0 ? (
          <div className="dc-empty-compact">Loading journal bullets…</div>
        ) : items.length === 0 ? (
          <div className="dc-empty" style={{ border: "none", borderRadius: 0 }}>
            <div className="dc-empty-title">No matching bullets found</div>
            <p className="dc-empty-body">
              {hasActiveFilters
                ? "Try broadening your search terms or clearing active facet filters."
                : "Import a Daylio CSV export or switch to Demo mode to browse sample entries."}
            </p>
            {hasActiveFilters && (
              <div className="dc-empty-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  onClick={onClearFilters}
                >
                  Reset Explorer Filters
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="dc-ledger-list" role="list">
            {items.map((item) => {
              const colorHex =
                item.mood.colorHex ||
                MOOD_TIER_COLORS[item.mood.score] ||
                "#10b981";
              const hasOffset = Math.abs(item.moodOffsetTotal) > 0.001;

              return (
                <div
                  key={item.bulletId}
                  role="listitem"
                  tabIndex={0}
                  className="dc-ledger-row"
                  onClick={() => onSelectDate(item.entryDate)}
                  onKeyDown={(e) => {
                    if (
                      e.target === e.currentTarget &&
                      (e.key === "Enter" || e.key === " ")
                    ) {
                      e.preventDefault();
                      onSelectDate(item.entryDate);
                    }
                  }}
                >
                  <div className="dc-ledger-meta">
                    <span className="dc-ledger-date">{item.entryDate}</span>
                    <span className="dc-mono">{item.entryTime}</span>
                    <span
                      className="dc-badge dc-badge-mood"
                      style={{
                        borderColor: `${colorHex}55`,
                        backgroundColor: `${colorHex}1a`,
                      }}
                      title={
                        hasOffset
                          ? `Raw ${item.mood.score.toFixed(1)} · Adjusted ${item.adjustedMood.toFixed(2)} (offset ${item.moodOffsetTotal >= 0 ? "+" : ""}${item.moodOffsetTotal.toFixed(2)})`
                          : `Mood ${item.mood.name} (${item.mood.score})`
                      }
                    >
                      <span
                        className="dc-chip-dot"
                        style={{ backgroundColor: colorHex }}
                        aria-hidden="true"
                      />
                      <span>{item.mood.name}</span>
                      <span className="dc-mono">
                        {formatMoodBadge(item, moodMode)}
                      </span>
                    </span>
                    <span className="dc-badge">
                      {BULLET_TYPE_LABELS[item.bulletType] ?? item.bulletType}
                    </span>
                    {item.isMainJournal && (
                      <span className="dc-badge dc-badge-accent">MAIN</span>
                    )}
                    {item.meaningfulness !== null && (
                      <span className="dc-badge dc-badge-positive dc-mono">
                        {item.meaningfulness.toFixed(0)}% meaningful
                      </span>
                    )}
                    {item.sectionLabel && (
                      <span className="dc-ledger-section">
                        {item.sectionLabel}
                      </span>
                    )}
                  </div>

                  <p className="dc-ledger-text">
                    <JournalRefText
                      text={item.text}
                      segments={item.snippetSegments}
                      entryDate={item.entryDate}
                      onOpenDate={onSelectDate}
                    />
                  </p>

                  {item.activities.length > 0 && (
                    <div className="dc-ledger-footer">
                      {item.activities.slice(0, 6).map((act) => (
                        <span key={act} className="dc-badge">
                          {act}
                        </span>
                      ))}
                      {item.activities.length > 6 && (
                        <span>+{item.activities.length - 6} more</span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {total > 0 && (
          <div
            className="dc-pagination"
            role="navigation"
            aria-label="Explorer pagination"
          >
            <div className="dc-pagination-controls">
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                disabled={currentPage <= 1 || loading}
                onClick={() => onPageChange(currentPage - 1)}
              >
                <Icon name="chevronLeft" size={13} />
                Prev
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                disabled={currentPage >= totalPages || loading}
                onClick={() => onPageChange(currentPage + 1)}
              >
                Next
                <Icon name="chevronRight" size={13} />
              </button>
            </div>
            <span className="dc-pagination-info">
              Page {currentPage} of {totalPages} · {total.toLocaleString()}{" "}
              results
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
