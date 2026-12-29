import { useMemo } from "react";
import {
  DATE_RANGE_PRESET_LABELS,
  DATE_RANGE_PRESETS,
  MOOD_TIER_COLORS,
  MOOD_TIER_LABELS,
  TREND_GRANULARITIES,
} from "../../shared/constants.js";
import type {
  DateRangePreset,
  FilterOptions,
  MoodMode,
  MoodScore,
  TrendGranularity,
} from "../../shared/types.js";
import {
  DropdownSelect,
  type DropdownOption,
  type DropdownOptionGroup,
} from "./DropdownSelect.js";
import { Icon } from "./Icon.js";

const GRANULARITY_LABELS: Record<TrendGranularity, string> = {
  day: "Day",
  week: "Wk",
  month: "Mo",
};

export interface MoodFilterSelection {
  score?: MoodScore;
  name?: string;
}

export interface FilterStripProps {
  range: DateRangePreset;
  dateFrom: string;
  dateTo: string;
  granularity: TrendGranularity;
  showGranularity?: boolean;
  singleDateOverride?: string;
  moodMode: MoodMode;
  moodFilter: MoodFilterSelection;
  activityIds: number[];
  filterOptions: FilterOptions | null;
  hasActiveFilters: boolean;
  onRangeChange: (preset: DateRangePreset) => void;
  onCustomDatesChange: (dateFrom: string, dateTo: string) => void;
  onGranularityChange: (granularity: TrendGranularity) => void;
  onMoodModeChange: (moodMode: MoodMode) => void;
  onMoodFilterChange: (next: MoodFilterSelection) => void;
  onActivityIdsChange: (nextIds: number[]) => void;
  onResetFilters: () => void;
}

function encodeMoodFilter(filter: MoodFilterSelection): string {
  if (filter.name) return `name:${filter.name}`;
  if (filter.score) return `score:${filter.score}`;
  return "";
}

function decodeMoodFilter(encoded: string): MoodFilterSelection {
  if (encoded.startsWith("score:")) {
    const num = Number(encoded.slice(6));
    if (num >= 1 && num <= 5) {
      return { score: num as MoodScore };
    }
  }
  if (encoded.startsWith("name:")) {
    const name = encoded.slice(5);
    if (name) return { name };
  }
  return {};
}

export function FilterStrip({
  range,
  dateFrom,
  dateTo,
  granularity,
  showGranularity = true,
  singleDateOverride = "",
  moodMode,
  moodFilter,
  activityIds,
  filterOptions,
  hasActiveFilters,
  onRangeChange,
  onCustomDatesChange,
  onGranularityChange,
  onMoodModeChange,
  onMoodFilterChange,
  onActivityIdsChange,
  onResetFilters,
}: FilterStripProps) {
  const moodGroups = useMemo<DropdownOptionGroup[]>(() => {
    const tierOptions: DropdownOption[] = ([5, 4, 3, 2, 1] as const).map(
      (score) => ({
        value: `score:${score}`,
        label: `${score} · ${MOOD_TIER_LABELS[score]}`,
        dotColor: MOOD_TIER_COLORS[score],
      }),
    );

    const specificMoods: DropdownOption[] = (filterOptions?.moods ?? []).map(
      (m) => ({
        value: `name:${m.name}`,
        label: m.name,
        dotColor: m.colorHex || MOOD_TIER_COLORS[m.score],
        meta: String(m.count),
      }),
    );

    const groups: DropdownOptionGroup[] = [
      { label: "Mood Tiers", options: tierOptions },
    ];
    if (specificMoods.length > 0) {
      groups.push({ label: "Specific Moods", options: specificMoods });
    }
    return groups;
  }, [filterOptions?.moods]);

  const activityOptions = useMemo<DropdownOption[]>(() => {
    const labelForZero = "All activities";
    const base: DropdownOption[] = [{ value: "", label: labelForZero }];
    for (const act of filterOptions?.activities ?? []) {
      const selected = activityIds.includes(act.id);
      base.push({
        value: String(act.id),
        label: act.name,
        dotColor: selected ? "var(--dc-accent)" : undefined,
        meta: selected ? `Selected · ${act.count}` : String(act.count),
      });
    }
    return base;
  }, [filterOptions?.activities, activityIds]);

  const activityPlaceholder = useMemo(() => {
    if (activityIds.length === 0) return "All activities";
    if (activityIds.length === 1) {
      const found = (filterOptions?.activities ?? []).find(
        (a) => a.id === activityIds[0],
      );
      return found ? found.name : "1 activity";
    }
    return `${activityIds.length} activities`;
  }, [activityIds, filterOptions?.activities]);

  const hasSingleDateOverride = singleDateOverride.trim().length > 0;

  return (
    <section
      className="dc-filter-strip"
      aria-label="Dashboard filters"
      data-testid="filter-strip"
    >
      <div className="dc-filter-row">
        <div className="dc-filter-group">
          <div
            className="dc-segmented-group"
            role="group"
            aria-label="Date range preset"
            style={hasSingleDateOverride ? { opacity: 0.62 } : undefined}
            title={
              hasSingleDateOverride
                ? `Overridden by pinned date ${singleDateOverride}. Click any preset to clear.`
                : undefined
            }
          >
            {DATE_RANGE_PRESETS.map((preset) => (
              <button
                key={preset}
                type="button"
                className={`dc-segmented-btn is-accent ${!hasSingleDateOverride && range === preset ? "is-active" : ""}`}
                onClick={() => onRangeChange(preset)}
                aria-pressed={!hasSingleDateOverride && range === preset}
                data-testid={`range-${preset}`}
              >
                {DATE_RANGE_PRESET_LABELS[preset]}
              </button>
            ))}
          </div>

          {hasSingleDateOverride && (
            <span className="dc-badge dc-badge-accent dc-mono" title="Explorer single-date filter overrides the date range preset">
              Pinned: {singleDateOverride}
            </span>
          )}

          {showGranularity && (
            <div
              className="dc-segmented-group"
              role="group"
              aria-label="Trend granularity"
            >
              {TREND_GRANULARITIES.map((g) => (
                <button
                  key={g}
                  type="button"
                  className={`dc-segmented-btn ${granularity === g ? "is-active" : ""}`}
                  onClick={() => onGranularityChange(g)}
                  aria-pressed={granularity === g}
                  data-testid={`granularity-${g}`}
                >
                  {GRANULARITY_LABELS[g]}
                </button>
              ))}
            </div>
          )}

          <div
            className="dc-segmented-group"
            role="group"
            aria-label="Mood calculation mode"
          >
            <button
              type="button"
              className={`dc-segmented-btn is-accent ${moodMode === "adjusted" ? "is-active" : ""}`}
              onClick={() => onMoodModeChange("adjusted")}
              aria-pressed={moodMode === "adjusted"}
              title="Includes user-configured activity mood offsets (clamped 1–5)"
              data-testid="mood-mode-adjusted"
            >
              Adjusted
            </button>
            <button
              type="button"
              className={`dc-segmented-btn ${moodMode === "raw" ? "is-active" : ""}`}
              onClick={() => onMoodModeChange("raw")}
              aria-pressed={moodMode === "raw"}
              title="Unmodified Daylio mood scores (1–5)"
              data-testid="mood-mode-raw"
            >
              Raw
            </button>
          </div>
        </div>

        <div className="dc-filter-group dc-filter-group-right">
          <DropdownSelect
            ariaLabel="Filter by mood"
            value={encodeMoodFilter(moodFilter)}
            onChange={(next) => onMoodFilterChange(decodeMoodFilter(next))}
            options={[{ value: "", label: "All moods" }]}
            groups={moodGroups}
            placeholder="All moods"
            testId="filter-mood"
          />

          <DropdownSelect
            ariaLabel="Filter by activity (multi-select)"
            value=""
            onChange={(next) => {
              if (!next) {
                onActivityIdsChange([]);
                return;
              }
              const id = Number(next);
              if (!Number.isFinite(id) || id <= 0) return;
              onActivityIdsChange(
                activityIds.includes(id)
                  ? activityIds.filter((x) => x !== id)
                  : [...activityIds, id],
              );
            }}
            options={activityOptions}
            placeholder={activityPlaceholder}
            testId="filter-activity"
          />

          <button
            type="button"
            className={`dc-btn dc-btn-quiet dc-filter-reset${hasActiveFilters ? " is-active" : ""}`}
            onClick={onResetFilters}
            disabled={!hasActiveFilters}
            aria-disabled={!hasActiveFilters}
            title={hasActiveFilters ? "Reset all filters" : "No active filters"}
            data-testid="reset-filters-btn"
          >
            <Icon name="rotateCcw" size={13} />
            Reset
          </button>
        </div>
      </div>

      {range === "custom" && (
        <div className="dc-filter-subrow" data-testid="custom-date-inputs">
          <span className="dc-filter-subrow-label">Custom range</span>
          <div className="dc-custom-dates">
            <input
              type="date"
              className="dc-input"
              aria-label="Start date"
              value={dateFrom}
              max={dateTo || undefined}
              onChange={(e) => onCustomDatesChange(e.target.value, dateTo)}
              data-testid="filter-date-from"
            />
            <span className="dc-date-sep" aria-hidden="true">
              –
            </span>
            <input
              type="date"
              className="dc-input"
              aria-label="End date"
              value={dateTo}
              min={dateFrom || undefined}
              onChange={(e) => onCustomDatesChange(dateFrom, e.target.value)}
              data-testid="filter-date-to"
            />
          </div>
        </div>
      )}
    </section>
  );
}
