import { useMemo, useState } from "react";
import { MOOD_TIER_COLORS } from "../../shared/constants.js";
import type { CalendarDayCell, MoodMode } from "../../shared/types.js";

type HeatmapMetric = "mood" | "meaningfulness" | "wordCount";

export interface CalendarHeatmapProps {
  calendar: CalendarDayCell[];
  moodMode: MoodMode;
  selectedDate: string | null;
  onSelectDate: (date: string) => void;
}

interface GridCell {
  date: string;
  data: CalendarDayCell | null;
  outside: boolean;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function parseIsoUtc(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
}

function formatIsoUtc(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function mondayRowIndex(d: Date): number {
  // JS getUTCDay: 0=Sun..6=Sat -> 0=Mon..6=Sun
  return (d.getUTCDay() + 6) % 7;
}

function colorForMood(val: number | null): string {
  if (val === null) return "transparent";
  if (val >= 4.4) return MOOD_TIER_COLORS[5];
  if (val >= 3.6) return MOOD_TIER_COLORS[4];
  if (val >= 2.7) return MOOD_TIER_COLORS[3];
  if (val >= 1.9) return MOOD_TIER_COLORS[2];
  return MOOD_TIER_COLORS[1];
}

function colorForMeaning(val: number | null): string {
  if (val === null) return "transparent";
  if (val >= 80) return "#10b981";
  if (val >= 60) return "#059669";
  if (val >= 40) return "#047857";
  if (val >= 20) return "#065f46";
  return "#164e3d";
}

const WORDS_SCALE_COLORS = [
  "#13394a",
  "#155470",
  "#0284c7",
  "#0ea5e9",
  "#38bdf8",
];

function colorForWords(val: number | null, maxWords: number): string {
  if (val === null || val <= 0 || maxWords <= 0) return "transparent";
  const ratio = val / maxWords;
  if (ratio > 0.8) return WORDS_SCALE_COLORS[4]!;
  if (ratio > 0.6) return WORDS_SCALE_COLORS[3]!;
  if (ratio > 0.4) return WORDS_SCALE_COLORS[2]!;
  if (ratio > 0.2) return WORDS_SCALE_COLORS[1]!;
  return WORDS_SCALE_COLORS[0]!;
}

export function CalendarHeatmap({
  calendar,
  moodMode,
  selectedDate,
  onSelectDate,
}: CalendarHeatmapProps) {
  const [metric, setMetric] = useState<HeatmapMetric>("mood");
  const [hovered, setHovered] = useState<CalendarDayCell | null>(null);

  const maxWords = useMemo(() => {
    let peak = 0;
    for (const c of calendar) {
      if (c.wordCount !== null && c.wordCount > peak) peak = c.wordCount;
    }
    return peak;
  }, [calendar]);

  const { columns, monthLabels } = useMemo(() => {
    if (calendar.length === 0) {
      return { columns: [] as GridCell[][], monthLabels: [] as Array<{ col: number; label: string }> };
    }
    const map = new Map<string, CalendarDayCell>();
    let minStr = calendar[0]!.date;
    let maxStr = calendar[0]!.date;
    for (const c of calendar) {
      map.set(c.date, c);
      if (c.date < minStr) minStr = c.date;
      if (c.date > maxStr) maxStr = c.date;
    }

    const startDate = parseIsoUtc(minStr);
    const endDate = parseIsoUtc(maxStr);

    // Align start backward to Monday, end forward to Sunday
    const gridStart = new Date(startDate.getTime());
    gridStart.setUTCDate(gridStart.getUTCDate() - mondayRowIndex(startDate));
    const gridEnd = new Date(endDate.getTime());
    gridEnd.setUTCDate(gridEnd.getUTCDate() + (6 - mondayRowIndex(endDate)));

    const cols: GridCell[][] = [];
    const labels: Array<{ col: number; label: string }> = [];
    let lastMonth = -1;
    const cursor = new Date(gridStart.getTime());

    while (cursor.getTime() <= gridEnd.getTime()) {
      const colIdx = cols.length;
      const col: GridCell[] = [];
      for (let r = 0; r < 7; r++) {
        const iso = formatIsoUtc(cursor);
        const outside = iso < minStr || iso > maxStr;
        if (r === 0 && !outside) {
          const mo = cursor.getUTCMonth();
          if (mo !== lastMonth) {
            const label = MONTH_SHORT[mo] ?? "";
            const prev = labels[labels.length - 1];
            if (!prev || colIdx - prev.col >= 2) {
              labels.push({ col: colIdx, label });
            } else if (prev.col === 0) {
              labels[labels.length - 1] = { col: colIdx, label };
            }
            lastMonth = mo;
          }
        }
        col.push({
          date: iso,
          data: map.get(iso) ?? null,
          outside,
        });
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
      cols.push(col);
    }

    return { columns: cols, monthLabels: labels };
  }, [calendar]);

  return (
    <section className="dc-card" data-testid="calendar-heatmap-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Calendar Heatmap</h2>
          <p className="dc-card-subtitle">
            {metric === "mood"
              ? `Daily ${moodMode} mood · Click a cell to open Day Reader`
              : metric === "meaningfulness"
                ? "Daily meaningfulness % · Click a cell to open Day Reader"
                : "Main journal word count · Click a cell to open Day Reader"}
          </p>
        </div>
        <div
          className="dc-segmented-group"
          role="group"
          aria-label="Heatmap metric"
        >
          <button
            type="button"
            className={`dc-segmented-btn is-accent ${metric === "mood" ? "is-active" : ""}`}
            onClick={() => setMetric("mood")}
            aria-pressed={metric === "mood"}
          >
            Mood
          </button>
          <button
            type="button"
            className={`dc-segmented-btn is-accent ${metric === "meaningfulness" ? "is-active" : ""}`}
            onClick={() => setMetric("meaningfulness")}
            aria-pressed={metric === "meaningfulness"}
          >
            Meaningful
          </button>
          <button
            type="button"
            className={`dc-segmented-btn is-accent ${metric === "wordCount" ? "is-active" : ""}`}
            onClick={() => setMetric("wordCount")}
            aria-pressed={metric === "wordCount"}
            data-testid="heatmap-metric-words"
          >
            Words
          </button>
        </div>
      </div>

      {columns.length === 0 ? (
        <div className="dc-empty-compact">No calendar days in range.</div>
      ) : (
        <>
          <div className="dc-heatmap-scroll">
            <div className="dc-heatmap-wrap">
              <div className="dc-heatmap-months">
                {monthLabels.map((ml) => (
                  <span
                    key={`${ml.col}-${ml.label}`}
                    style={{
                      position: "absolute",
                      left: `calc(30px + ${ml.col} * (var(--dc-hm-cell, 13px) + var(--dc-hm-gap, 3px)))`,
                    }}
                  >
                    {ml.label}
                  </span>
                ))}
              </div>
              <div className="dc-heatmap-body">
                <div className="dc-heatmap-weekdays" aria-hidden="true">
                  <span>M</span>
                  <span></span>
                  <span>W</span>
                  <span></span>
                  <span>F</span>
                  <span></span>
                  <span>S</span>
                </div>
                <div className="dc-heatmap-grid">
                  {columns.map((col, colIdx) => (
                    <div key={colIdx} className="dc-heatmap-col">
                      {col.map((cell) => {
                        if (cell.outside) {
                          return (
                            <span
                              key={cell.date}
                              className="dc-heatmap-cell is-outside"
                              aria-hidden="true"
                            />
                          );
                        }
                        if (!cell.data || cell.data.entryCount === 0) {
                          return (
                            <span
                              key={cell.date}
                              className="dc-heatmap-cell is-empty"
                              title={`${cell.date} · No entries`}
                            />
                          );
                        }
                        const val =
                          metric === "mood"
                            ? cell.data.activeMood
                            : metric === "meaningfulness"
                              ? cell.data.avgMeaningfulness
                              : cell.data.wordCount;
                        const bg =
                          metric === "mood"
                            ? colorForMood(val)
                            : metric === "meaningfulness"
                              ? colorForMeaning(val)
                              : colorForWords(val, maxWords);
                        const isSelected = selectedDate === cell.date;
                        const titleText =
                          metric === "mood"
                            ? `${cell.date} · ${cell.data.weekday} · Mood ${val !== null ? val.toFixed(2) : "—"} (${cell.data.entryCount})`
                            : metric === "meaningfulness"
                              ? `${cell.date} · ${cell.data.weekday} · Meaning ${val !== null ? `${val.toFixed(0)}%` : "—"} (${cell.data.entryCount})`
                              : `${cell.date} · ${cell.data.weekday} · ${val !== null ? `${val.toLocaleString()} words` : "No words"} (${cell.data.entryCount})`;

                        return (
                          <button
                            key={cell.date}
                            type="button"
                            className={`dc-heatmap-cell ${isSelected ? "is-selected" : ""}`}
                            style={{ backgroundColor: bg }}
                            title={titleText}
                            aria-label={titleText}
                            onMouseEnter={() => setHovered(cell.data)}
                            onMouseLeave={() => setHovered(null)}
                            onFocus={() => setHovered(cell.data)}
                            onBlur={() => setHovered(null)}
                            onClick={() => onSelectDate(cell.date)}
                            data-testid={`heatmap-cell-${cell.date}`}
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="dc-heatmap-legend">
            <span className="dc-mono" aria-live="polite" style={{ minHeight: 16 }}>
              {hovered
                ? `${hovered.date} (${hovered.weekday.slice(0, 3)}) · ${hovered.entryCount} ${hovered.entryCount === 1 ? "entry" : "entries"} · Mood ${hovered.activeMood !== null ? hovered.activeMood.toFixed(2) : "—"}${hovered.avgMeaningfulness !== null ? ` · ${hovered.avgMeaningfulness.toFixed(0)}%` : ""}${hovered.wordCount !== null ? ` · ${hovered.wordCount.toLocaleString()} w` : ""}`
                : "Hover a day for summary"}
            </span>
            <div className="dc-heatmap-scale">
              <span>
                {metric === "mood" ? "1" : metric === "meaningfulness" ? "0%" : "0"}
              </span>
              {(metric === "mood"
                ? [
                    MOOD_TIER_COLORS[1],
                    MOOD_TIER_COLORS[2],
                    MOOD_TIER_COLORS[3],
                    MOOD_TIER_COLORS[4],
                    MOOD_TIER_COLORS[5],
                  ]
                : metric === "meaningfulness"
                  ? ["#164e3d", "#065f46", "#047857", "#059669", "#10b981"]
                  : WORDS_SCALE_COLORS
              ).map((hex) => (
                <span
                  key={hex}
                  className="dc-heatmap-swatch"
                  style={{ backgroundColor: hex }}
                />
              ))}
              <span>
                {metric === "mood"
                  ? "5"
                  : metric === "meaningfulness"
                    ? "100%"
                    : maxWords > 0
                      ? maxWords.toLocaleString()
                      : "—"}
              </span>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
