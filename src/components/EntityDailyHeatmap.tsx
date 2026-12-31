import { useMemo, useState } from "react";
import type { EntityTimelinePoint } from "../../shared/types.js";

export interface EntityDailyHeatmapProps {
  timeline: EntityTimelinePoint[];
  onSelectDate: (date: string) => void;
}

interface GridCell {
  date: string;
  data: EntityTimelinePoint | null;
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
] as const;

const MENTION_COLORS = [
  "#0e3a2d",
  "#065f46",
  "#047857",
  "#059669",
  "#10b981",
] as const;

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
  return (d.getUTCDay() + 6) % 7;
}

function colorForCount(count: number, maxCount: number): string {
  if (count <= 0 || maxCount <= 0) return "transparent";
  const ratio = count / maxCount;
  if (ratio > 0.8) return MENTION_COLORS[4];
  if (ratio > 0.6) return MENTION_COLORS[3];
  if (ratio > 0.4) return MENTION_COLORS[2];
  if (ratio > 0.2) return MENTION_COLORS[1];
  return MENTION_COLORS[0];
}

export function EntityDailyHeatmap({
  timeline,
  onSelectDate,
}: EntityDailyHeatmapProps) {
  const [hovered, setHovered] = useState<EntityTimelinePoint | null>(null);

  const { columns, monthLabels, maxCount } = useMemo(() => {
    if (timeline.length === 0) {
      return {
        columns: [] as GridCell[][],
        monthLabels: [] as Array<{ col: number; label: string }>,
        maxCount: 0,
      };
    }

    const map = new Map<string, EntityTimelinePoint>();
    let minStr = timeline[0]!.bucketKey;
    let maxStr = timeline[0]!.bucketKey;
    let peak = 0;

    for (const pt of timeline) {
      map.set(pt.bucketKey, pt);
      if (pt.bucketKey < minStr) minStr = pt.bucketKey;
      if (pt.bucketKey > maxStr) maxStr = pt.bucketKey;
      if (pt.mentionCount > peak) peak = pt.mentionCount;
    }

    const spansMultipleYears = minStr.slice(0, 4) !== maxStr.slice(0, 4);
    const startDate = parseIsoUtc(minStr);
    const endDate = parseIsoUtc(maxStr);

    const gridStart = new Date(startDate.getTime());
    gridStart.setUTCDate(gridStart.getUTCDate() - mondayRowIndex(startDate));
    const gridEnd = new Date(endDate.getTime());
    gridEnd.setUTCDate(gridEnd.getUTCDate() + (6 - mondayRowIndex(endDate)));

    const cols: GridCell[][] = [];
    const labels: Array<{ col: number; label: string }> = [];
    let lastMonthKey = "";
    const cursor = new Date(gridStart.getTime());

    while (cursor.getTime() <= gridEnd.getTime()) {
      const colIdx = cols.length;
      const col: GridCell[] = [];
      for (let r = 0; r < 7; r += 1) {
        const iso = formatIsoUtc(cursor);
        const outside = iso < minStr || iso > maxStr;
        if (r === 0 && !outside) {
          const mo = cursor.getUTCMonth();
          const yrShort = String(cursor.getUTCFullYear()).slice(2);
          const monthKey = `${cursor.getUTCFullYear()}-${mo}`;
          if (monthKey !== lastMonthKey) {
            const label = spansMultipleYears
              ? `${MONTH_SHORT[mo]} '${yrShort}`
              : `${MONTH_SHORT[mo]}`;
            const prev = labels[labels.length - 1];
            if (!prev || colIdx - prev.col >= (spansMultipleYears ? 3 : 2)) {
              labels.push({ col: colIdx, label });
            } else if (prev.col === 0) {
              labels[labels.length - 1] = { col: colIdx, label };
            }
            lastMonthKey = monthKey;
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

    return { columns: cols, monthLabels: labels, maxCount: peak };
  }, [timeline]);

  if (columns.length === 0) return null;

  return (
    <div className="dc-p2-subbox" data-testid="entity-daily-timeline">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          marginBottom: 6,
        }}
      >
        <div className="dc-field-label">Daily Mention Timeline</div>
        <div className="dc-muted-sm dc-mono" aria-live="polite" style={{ fontSize: 11 }}>
          {hovered
            ? `${hovered.bucketKey} · ${hovered.mentionCount} mention${hovered.mentionCount === 1 ? "" : "s"}${hovered.avgMood !== null ? ` · mood ${hovered.avgMood.toFixed(2)}` : ""}`
            : `Click active day to open Day Reader (peak ${maxCount})`}
        </div>
      </div>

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
                    if (!cell.data || cell.data.mentionCount <= 0) {
                      return (
                        <span
                          key={cell.date}
                          className="dc-heatmap-cell is-empty"
                          title={`${cell.date} · 0 mentions`}
                        />
                      );
                    }
                    const pt = cell.data;
                    return (
                      <button
                        key={cell.date}
                        type="button"
                        className="dc-heatmap-cell"
                        style={{
                          backgroundColor: colorForCount(pt.mentionCount, maxCount),
                        }}
                        title={`${pt.bucketKey} · ${pt.mentionCount} mention${pt.mentionCount === 1 ? "" : "s"}${pt.avgMood !== null ? ` · mood ${pt.avgMood.toFixed(2)}` : ""}`}
                        aria-label={`${pt.bucketKey}: ${pt.mentionCount} mention${pt.mentionCount === 1 ? "" : "s"}`}
                        onMouseEnter={() => setHovered(pt)}
                        onMouseLeave={() => setHovered(null)}
                        onFocus={() => setHovered(pt)}
                        onBlur={() => setHovered(null)}
                        onClick={() => onSelectDate(pt.bucketKey)}
                        data-testid={`entity-heatmap-cell-${pt.bucketKey}`}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="dc-heatmap-legend" style={{ marginTop: 6, justifyContent: "flex-end" }}>
        <div className="dc-heatmap-scale" aria-hidden="true">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lvl) => (
            <span
              key={lvl}
              className="dc-heatmap-swatch"
              style={{
                backgroundColor:
                  lvl === 0
                    ? "rgba(167, 243, 208, 0.05)"
                    : colorForCount((lvl / 4) * maxCount, maxCount),
              }}
            />
          ))}
          <span>More</span>
        </div>
      </div>
    </div>
  );
}
