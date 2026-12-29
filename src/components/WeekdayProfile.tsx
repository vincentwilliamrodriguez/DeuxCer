import { MOOD_TIER_COLORS } from "../../shared/constants.js";
import type { MoodMode, WeekdayProfilePoint } from "../../shared/types.js";

export interface WeekdayProfileProps {
  weekdayProfile: WeekdayProfilePoint[];
  moodMode: MoodMode;
}

function moodBarColor(val: number | null): string {
  if (val === null) return "var(--dc-bg-raised)";
  if (val >= 4.2) return MOOD_TIER_COLORS[5];
  if (val >= 3.5) return MOOD_TIER_COLORS[4];
  if (val >= 2.7) return MOOD_TIER_COLORS[3];
  if (val >= 2.0) return MOOD_TIER_COLORS[2];
  return MOOD_TIER_COLORS[1];
}

export function WeekdayProfile({
  weekdayProfile,
  moodMode,
}: WeekdayProfileProps) {
  const hasEntries = weekdayProfile.some((d) => d.entryCount > 0);

  return (
    <section className="dc-card" data-testid="weekday-profile-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Weekday Profile</h2>
          <p className="dc-card-subtitle">
            Mon–Sun avg {moodMode} mood (dashed mark = 3.0)
          </p>
        </div>
      </div>

      {!hasEntries ? (
        <div className="dc-empty-compact">No weekday breakdown in range.</div>
      ) : (
        <div className="dc-weekday-list">
          {weekdayProfile.map((day) => {
            const widthPct =
              day.avgMood === null
                ? 0
                : Math.max(4, Math.min(100, ((day.avgMood - 1) / 4) * 100));
            return (
              <div
                key={day.weekday}
                className="dc-weekday-row"
                title={`${day.weekday}: ${day.entryCount} entries across ${day.dayCount} days${day.avgMood !== null ? ` · Avg ${day.avgMood.toFixed(2)}` : ""}`}
              >
                <span className="dc-weekday-label">{day.shortLabel}</span>
                <div className="dc-weekday-track">
                  <span className="dc-weekday-mid" aria-hidden="true" />
                  <div
                    className="dc-weekday-fill"
                    style={{
                      width: `${widthPct}%`,
                      backgroundColor: moodBarColor(day.avgMood),
                    }}
                  />
                </div>
                <span className="dc-weekday-stat">
                  <span>
                    {day.avgMood !== null ? day.avgMood.toFixed(2) : "—"}
                  </span>
                  <span className="dc-weekday-count">n={day.entryCount}</span>
                </span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
