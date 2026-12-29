import type {
  DashboardSummary,
  MoodMode,
} from "../../shared/types.js";
import { Icon } from "./Icon.js";

export interface SummaryCardsProps {
  summary: DashboardSummary | null;
  moodMode: MoodMode;
  onSelectMoodName?: (name: string) => void;
  onSelectActivityId?: (id: number) => void;
}

function formatNumber(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  return val.toFixed(digits);
}

function formatSigned(
  val: number | null | undefined,
  digits = 2,
  suffix = "",
): string {
  if (val === null || val === undefined || Number.isNaN(val)) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(digits)}${suffix}`;
}

function deltaClass(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val) || Math.abs(val) < 0.005) {
    return "is-flat";
  }
  return val > 0 ? "is-pos" : "is-neg";
}

export function SummaryCards({
  summary,
  moodMode,
  onSelectMoodName,
  onSelectActivityId,
}: SummaryCardsProps) {
  const entryCount = summary?.entryCount ?? 0;
  const dayCount = summary?.dayCount ?? 0;
  const currentStreak = summary?.currentStreak ?? 0;
  const longestStreak = summary?.longestStreak ?? 0;
  const avgMood = summary?.avgMood ?? null;
  const avgMoodDelta = summary?.avgMoodDelta ?? null;
  const avgMeaning = summary?.avgMeaningfulness ?? null;
  const meaningDelta = summary?.meaningfulnessDelta ?? null;
  const avgWordCount = summary?.avgWordCount ?? null;
  const wordCountDelta = summary?.wordCountDelta ?? null;
  const maxWordCount = summary?.maxWordCount ?? null;
  const wordCountDays = summary?.wordCountDays ?? 0;
  const topMood = summary?.topMood ?? null;
  const topActivity = summary?.topActivity ?? null;

  const altMoodLabel =
    moodMode === "adjusted"
      ? summary?.avgMoodRaw !== null && summary?.avgMoodRaw !== undefined
        ? `Raw ${formatNumber(summary.avgMoodRaw)}`
        : "No raw baseline"
      : summary?.avgMoodAdjusted !== null &&
          summary?.avgMoodAdjusted !== undefined
        ? `Adj ${formatNumber(summary.avgMoodAdjusted)}`
        : "No adjusted baseline";

  return (
    <section
      className="dc-kpi-grid"
      aria-label="Summary metrics"
      data-testid="summary-cards"
    >
      <article className="dc-kpi-card" data-testid="kpi-entries">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">Entries / Days</span>
          <Icon name="fileText" size={14} className="dc-kpi-icon" />
        </div>
        <div className="dc-kpi-value-row">
          <span className="dc-kpi-value">
            {entryCount}
            <span className="dc-kpi-slash"> / </span>
            {dayCount}
          </span>
        </div>
        <div className="dc-kpi-foot">
          {dayCount > 0 ? (
            <span className="dc-mono">
              {(entryCount / dayCount).toFixed(2)} entries/day
            </span>
          ) : (
            <span>No logged entries in range</span>
          )}
        </div>
      </article>

      <article className="dc-kpi-card" data-testid="kpi-streak">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">Streak</span>
          <Icon name="calendar" size={14} />
        </div>
        <div className="dc-kpi-value-row">
          <span className="dc-kpi-value">
            {currentStreak}d
            <span className="dc-kpi-slash"> / </span>
            {longestStreak}d
          </span>
        </div>
        <div className="dc-kpi-foot">
          <span>Current vs. all-time best</span>
        </div>
      </article>

      <article className="dc-kpi-card" data-testid="kpi-mood">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">
            Avg Mood ({moodMode === "adjusted" ? "Adj" : "Raw"})
          </span>
          <Icon name="activity" size={14} />
        </div>
        <div className="dc-kpi-value-row">
          <span className="dc-kpi-value" data-testid="kpi-mood-value">
            {formatNumber(avgMood)}
          </span>
          {avgMoodDelta !== null && (
            <span className={`dc-delta ${deltaClass(avgMoodDelta)}`}>
              {formatSigned(avgMoodDelta, 2)}
            </span>
          )}
        </div>
        <div className="dc-kpi-foot">
          <span className="dc-mono">{altMoodLabel}</span>
          {avgMoodDelta !== null && <span>vs. prior period</span>}
        </div>
      </article>

      <article className="dc-kpi-card" data-testid="kpi-meaningfulness">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">Meaningfulness</span>
          <Icon name="sparkles" size={14} />
        </div>
        <div className="dc-kpi-value-row">
          <span className="dc-kpi-value">
            {avgMeaning !== null ? `${formatNumber(avgMeaning, 1)}%` : "—"}
          </span>
          {meaningDelta !== null && (
            <span className={`dc-delta ${deltaClass(meaningDelta)}`}>
              {formatSigned(meaningDelta, 1, "pp")}
            </span>
          )}
        </div>
        <div className="dc-kpi-foot">
          <span>Extracted from daily notes</span>
        </div>
      </article>

      <article className="dc-kpi-card" data-testid="kpi-word-count">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">Avg Word Count</span>
          <Icon name="bookOpen" size={14} />
        </div>
        <div className="dc-kpi-value-row">
          <span className="dc-kpi-value" data-testid="kpi-word-count-value">
            {avgWordCount !== null ? `${Math.round(avgWordCount).toLocaleString()} w` : "—"}
          </span>
          {wordCountDelta !== null && (
            <span className={`dc-delta ${deltaClass(wordCountDelta)}`}>
              {formatSigned(wordCountDelta, 0)}
            </span>
          )}
        </div>
        <div className="dc-kpi-foot">
          {wordCountDays > 0 ? (
            <span className="dc-mono">
              Max {maxWordCount?.toLocaleString() ?? "—"} · {wordCountDays} journal{wordCountDays === 1 ? "" : "s"}
            </span>
          ) : (
            <span>No main journal words in range</span>
          )}
        </div>
      </article>

      <article className="dc-kpi-card" data-testid="kpi-top">
        <div className="dc-kpi-top">
          <span className="dc-kpi-label">Top Mood / Activity</span>
          <Icon name="layers" size={14} />
        </div>
        <div
          className="dc-kpi-value-row"
          style={{ gap: 6, alignItems: "center" }}
        >
          {topMood ? (
            <button
              type="button"
              className="dc-chip"
              onClick={() => onSelectMoodName?.(topMood.name)}
              title={`Filter by mood: ${topMood.name}`}
              style={{ maxWidth: "100%" }}
            >
              <span
                className="dc-chip-dot"
                style={{ backgroundColor: topMood.colorHex }}
                aria-hidden="true"
              />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                {topMood.name}
              </span>
              <span className="dc-chip-count">{Math.round(topMood.pct)}%</span>
            </button>
          ) : (
            <span className="dc-kpi-value is-text">—</span>
          )}
        </div>
        <div className="dc-kpi-foot">
          {topActivity ? (
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-sm"
              style={{
                padding: "0 4px",
                height: 20,
                fontSize: 11.5,
                color: "var(--dc-text-secondary)",
              }}
              onClick={() => onSelectActivityId?.(topActivity.id)}
              title={`Filter by activity: ${topActivity.name}`}
            >
              <span
                style={{
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  maxWidth: 130,
                }}
              >
                {topActivity.name}
              </span>
              <span className="dc-mono" style={{ color: "var(--dc-text-muted)" }}>
                ({topActivity.count})
              </span>
            </button>
          ) : (
            <span>No activities tagged</span>
          )}
        </div>
      </article>
    </section>
  );
}
