import { useMemo, useRef, useState } from "react";
import type {
  LifeEventTimelineMarker,
  MoodMode,
  ScaleStatRecord,
  TrendGranularity,
  TrendPoint,
} from "../../shared/types.js";
import { LIFE_EVENT_CATEGORY_COLORS } from "../../shared/constants.js";

const SCALE_COLORS = [
  "#c084fc",
  "#f59e0b",
  "#f472b6",
  "#94a3b8",
  "#2dd4bf",
  "#a3e635",
];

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

export interface TrendChartProps {
  trends: TrendPoint[];
  scaleStats: ScaleStatRecord[];
  granularity: TrendGranularity;
  moodMode: MoodMode;
  lifeEventMarkers?: LifeEventTimelineMarker[];
  onSelectDate: (date: string) => void;
  onSelectLifeEvent?: (eventId: number) => void;
}

const SVG_W = 760;
const SVG_H = 260;
const PAD = { top: 18, right: 48, bottom: 32, left: 36 };
const PLOT_W = SVG_W - PAD.left - PAD.right;
const PLOT_H = SVG_H - PAD.top - PAD.bottom;

function computeAdaptiveWindow(
  count: number,
  granularity: TrendGranularity,
): number {
  if (granularity === "day") {
    if (count > 500) return 21;
    if (count > 180) return 14;
    if (count > 60) return 7;
    return 1;
  }
  if (granularity === "week") {
    if (count > 100) return 4;
    return 1;
  }
  return 1;
}

function rollingAverage(
  values: readonly (number | null)[],
  window: number,
): (number | null)[] {
  const n = values.length;
  if (window <= 1 || n === 0) return [...values];
  const leftOffset = Math.floor((window - 1) / 2);
  const rightOffset = Math.floor(window / 2);
  const out = new Array<number | null>(n);
  for (let i = 0; i < n; i += 1) {
    const start = Math.max(0, i - leftOffset);
    const end = Math.min(n - 1, i + rightOffset);
    let sum = 0;
    let cnt = 0;
    for (let j = start; j <= end; j += 1) {
      const v = values[j];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        sum += v;
        cnt += 1;
      }
    }
    out[i] = cnt > 0 ? sum / cnt : null;
  }
  return out;
}

function sampleIndices(count: number, maxPts: number): number[] {
  if (count <= maxPts) {
    const all = new Array<number>(count);
    for (let i = 0; i < count; i += 1) all[i] = i;
    return all;
  }
  const out: number[] = [];
  const step = (count - 1) / (maxPts - 1);
  let prev = -1;
  for (let i = 0; i < maxPts; i += 1) {
    const idx = i === maxPts - 1 ? count - 1 : Math.round(i * step);
    if (idx !== prev) {
      out.push(idx);
      prev = idx;
    }
  }
  return out;
}

function buildPath(points: Array<{ x: number; y: number | null }>): string {
  let d = "";
  let penDown = false;
  for (const pt of points) {
    if (pt.y === null || Number.isNaN(pt.y)) {
      penDown = false;
      continue;
    }
    d += `${penDown ? "L" : "M"} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)} `;
    penDown = true;
  }
  return d.trim();
}

function buildEnvelopePath(
  values: readonly (number | null)[],
  xForIndex: (i: number) => number,
  yForMood: (val: number | null) => number | null,
  binCount = 110,
): string {
  const n = values.length;
  if (n < 2) return "";
  const actualBins = Math.min(n, binCount);
  const segments: Array<Array<{ x: number; yMin: number; yMax: number }>> = [];
  let current: Array<{ x: number; yMin: number; yMax: number }> = [];

  for (let b = 0; b < actualBins; b += 1) {
    const start = Math.floor((b * n) / actualBins);
    const end = Math.max(start, Math.floor(((b + 1) * n) / actualBins) - 1);
    let minV = Infinity;
    let maxV = -Infinity;
    for (let i = start; i <= end; i += 1) {
      const v = values[i];
      if (v !== null && v !== undefined && Number.isFinite(v)) {
        if (v < minV) minV = v;
        if (v > maxV) maxV = v;
      }
    }
    if (!Number.isFinite(minV)) {
      if (current.length > 0) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    const centerIdx = (start + end) / 2;
    const x = xForIndex(centerIdx);
    const yTop = yForMood(maxV)!;
    const yBot = yForMood(minV)!;
    current.push({ x, yMin: yBot, yMax: yTop });
  }
  if (current.length > 0) segments.push(current);

  let d = "";
  for (const seg of segments) {
    if (seg.length < 2) continue;
    d += `M ${seg[0]!.x.toFixed(1)} ${seg[0]!.yMax.toFixed(1)} `;
    for (let i = 1; i < seg.length; i += 1) {
      d += `L ${seg[i]!.x.toFixed(1)} ${seg[i]!.yMax.toFixed(1)} `;
    }
    for (let i = seg.length - 1; i >= 0; i -= 1) {
      d += `L ${seg[i]!.x.toFixed(1)} ${seg[i]!.yMin.toFixed(1)} `;
    }
    d += "Z ";
  }
  return d.trim();
}

function formatTickLabel(
  pt: TrendPoint,
  spansMultipleYears: boolean,
  granularity: TrendGranularity,
): string {
  if (!spansMultipleYears || granularity === "month") {
    return pt.label;
  }
  const iso = granularity === "week" ? pt.bucketKey : pt.startDate;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return pt.label;
  const yearShort = match[1]!.slice(2);
  const monthIdx = Number.parseInt(match[2]!, 10) - 1;
  const monthName = MONTH_SHORT[monthIdx] ?? match[2]!;
  return `${monthName} '${yearShort}`;
}

function cleanWordsCeiling(peak: number): number {
  if (peak <= 0) return 0;
  if (peak <= 100) return Math.ceil(peak / 20) * 20;
  if (peak <= 500) return Math.ceil(peak / 50) * 50;
  return Math.ceil(peak / 100) * 100;
}

export function TrendChart({
  trends,
  scaleStats,
  granularity,
  moodMode,
  lifeEventMarkers = [],
  onSelectDate,
  onSelectLifeEvent,
}: TrendChartProps) {
  const [activeScales, setActiveScales] = useState<string[]>([]);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [showMeaning, setShowMeaning] = useState(true);
  const [showWords, setShowWords] = useState(true);
  const [showLifeEvents, setShowLifeEvents] = useState(true);
  const [smoothMode, setSmoothMode] = useState<"auto" | "raw">("auto");
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const availableScales = useMemo(
    () => scaleStats.filter((s) => s.count > 0),
    [scaleStats],
  );

  const scaleColorMap = useMemo(() => {
    const map = new Map<string, string>();
    availableScales.forEach((s, idx) => {
      map.set(s.name, SCALE_COLORS[idx % SCALE_COLORS.length]!);
    });
    return map;
  }, [availableScales]);

  const toggleScale = (scaleName: string) => {
    setActiveScales((prev) =>
      prev.includes(scaleName)
        ? prev.filter((name) => name !== scaleName)
        : [...prev, scaleName],
    );
  };

  const count = trends.length;
  const unit = granularity === "day" ? "d" : granularity === "week" ? "w" : "m";
  const adaptiveWindow = computeAdaptiveWindow(count, granularity);
  const effectiveWindow = smoothMode === "auto" ? adaptiveWindow : 1;
  const isSmoothed = effectiveWindow > 1;
  const isDenseRaw = !isSmoothed && count > 150;

  const spansMultipleYears = useMemo(() => {
    if (count < 2) return false;
    return (
      trends[0]!.startDate.slice(0, 4) !==
      trends[count - 1]!.endDate.slice(0, 4)
    );
  }, [trends, count]);

  const xForIndex = (i: number) =>
    count <= 1 ? PAD.left + PLOT_W / 2 : PAD.left + (i / (count - 1)) * PLOT_W;

  // Project curated Life Event markers/bands onto the active trend x-axis
  const projectedEvents = useMemo(() => {
    if (!showLifeEvents || lifeEventMarkers.length === 0 || count === 0) return [];
    const firstDate = trends[0]!.startDate;
    const lastDate = trends[count - 1]!.endDate;

    const indexForDate = (iso: string): number => {
      for (let i = 0; i < count; i += 1) {
        const pt = trends[i]!;
        if (iso >= pt.startDate && iso <= pt.endDate) return i;
        if (iso < pt.startDate) return i;
      }
      return count - 1;
    };

    const out: Array<{
      marker: LifeEventTimelineMarker;
      x1: number;
      x2: number;
      isBand: boolean;
      color: string;
    }> = [];

    for (const marker of lifeEventMarkers) {
      const evEnd =
        marker.endDate && marker.endDate >= marker.startDate
          ? marker.endDate
          : marker.startDate;
      if (evEnd < firstDate || marker.startDate > lastDate) continue;
      const clampedStart = marker.startDate < firstDate ? firstDate : marker.startDate;
      const clampedEnd = evEnd > lastDate ? lastDate : evEnd;
      const i1 = indexForDate(clampedStart);
      const i2 = indexForDate(clampedEnd);
      const x1 = xForIndex(i1);
      const x2 = xForIndex(i2);
      out.push({
        marker,
        x1,
        x2,
        isBand: x2 - x1 >= 3,
        color: LIFE_EVENT_CATEGORY_COLORS[marker.category] ?? "#fbbf24",
      });
    }
    return out;
  }, [showLifeEvents, lifeEventMarkers, trends, count]);

  const yForMood = (val: number | null) =>
    val === null
      ? null
      : PAD.top + ((5 - Math.min(5, Math.max(1, val))) / 4) * PLOT_H;

  const yForPct = (pct: number | null) =>
    pct === null
      ? null
      : PAD.top + ((100 - Math.min(100, Math.max(0, pct))) / 100) * PLOT_H;

  const rawMoodValues = useMemo(
    () => trends.map((pt) => pt.avgMood),
    [trends],
  );
  const rawMeaningValues = useMemo(
    () => trends.map((pt) => pt.avgMeaningfulness),
    [trends],
  );
  const rawWordValues = useMemo(
    () => trends.map((pt) => pt.avgWordCount),
    [trends],
  );

  const hasWordData = useMemo(
    () => rawWordValues.some((v) => v !== null && v > 0),
    [rawWordValues],
  );

  const plotMoodValues = useMemo(
    () =>
      isSmoothed
        ? rollingAverage(rawMoodValues, effectiveWindow)
        : rawMoodValues,
    [rawMoodValues, isSmoothed, effectiveWindow],
  );

  const plotMeaningValues = useMemo(
    () =>
      isSmoothed
        ? rollingAverage(rawMeaningValues, effectiveWindow)
        : rawMeaningValues,
    [rawMeaningValues, isSmoothed, effectiveWindow],
  );

  const plotWordValues = useMemo(
    () =>
      isSmoothed
        ? rollingAverage(rawWordValues, effectiveWindow)
        : rawWordValues,
    [rawWordValues, isSmoothed, effectiveWindow],
  );

  const maxWordsAxis = useMemo(() => {
    let peak = 0;
    for (const v of plotWordValues) {
      if (v !== null && v > peak) peak = v;
    }
    return cleanWordsCeiling(peak);
  }, [plotWordValues]);

  const yForWords = (val: number | null) =>
    val === null || maxWordsAxis <= 0
      ? null
      : PAD.top +
        ((maxWordsAxis - Math.min(maxWordsAxis, Math.max(0, val))) /
          maxWordsAxis) *
          PLOT_H;

  const plotIndices = useMemo(
    () => (isSmoothed && count > 220 ? sampleIndices(count, 220) : sampleIndices(count, count)),
    [isSmoothed, count],
  );

  const moodEnvelopePath = useMemo(
    () =>
      isSmoothed
        ? buildEnvelopePath(rawMoodValues, xForIndex, yForMood, 110)
        : "",
    [isSmoothed, rawMoodValues, count],
  );

  const moodPath = useMemo(
    () =>
      buildPath(
        plotIndices.map((i) => ({
          x: xForIndex(i),
          y: yForMood(plotMoodValues[i] ?? null),
        })),
      ),
    [plotIndices, plotMoodValues, count],
  );

  const meaningPath = useMemo(
    () =>
      showMeaning
        ? buildPath(
            plotIndices.map((i) => ({
              x: xForIndex(i),
              y: yForPct(plotMeaningValues[i] ?? null),
            })),
          )
        : "",
    [plotIndices, plotMeaningValues, showMeaning, count],
  );

  const wordsPath = useMemo(
    () =>
      showWords && hasWordData && maxWordsAxis > 0
        ? buildPath(
            plotIndices.map((i) => ({
              x: xForIndex(i),
              y: yForWords(plotWordValues[i] ?? null),
            })),
          )
        : "",
    [plotIndices, plotWordValues, showWords, hasWordData, maxWordsAxis, count],
  );

  const scaleSeries = useMemo(
    () =>
      activeScales
        .filter((name) => scaleColorMap.has(name))
        .map((name) => {
          const rawVals = trends.map(
            (pt) => pt.scales[name]?.normalizedPct ?? null,
          );
          const plotVals = isSmoothed
            ? rollingAverage(rawVals, effectiveWindow)
            : rawVals;
          return {
            name,
            color: scaleColorMap.get(name)!,
            plotVals,
            path: buildPath(
              plotIndices.map((i) => ({
                x: xForIndex(i),
                y: yForPct(plotVals[i] ?? null),
              })),
            ),
          };
        }),
    [activeScales, scaleColorMap, trends, isSmoothed, effectiveWindow, plotIndices, count],
  );

  const xTickIndices = useMemo(() => {
    if (count === 0) return [];
    if (count <= 7) return trends.map((_, i) => i);
    const step = Math.ceil((count - 1) / 6);
    const out: number[] = [];
    for (let i = 0; i < count; i += step) out.push(i);
    if (out[out.length - 1] !== count - 1) out.push(count - 1);
    return out;
  }, [trends, count]);

  const hoveredPoint =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count
      ? trends[hoverIdx]!
      : null;

  const hoveredLifeEvents = useMemo(() => {
    if (!hoveredPoint || !showLifeEvents || lifeEventMarkers.length === 0) return [];
    return lifeEventMarkers.filter((ev) => {
      const evEnd = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
      return evEnd >= hoveredPoint.startDate && ev.startDate <= hoveredPoint.endDate;
    });
  }, [hoveredPoint, showLifeEvents, lifeEventMarkers]);

  const hoveredPlotMood =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count
      ? plotMoodValues[hoverIdx] ?? null
      : null;
  const hoveredPlotMeaning =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count
      ? plotMeaningValues[hoverIdx] ?? null
      : null;
  const hoveredPlotWords =
    hoverIdx !== null && hoverIdx >= 0 && hoverIdx < count
      ? plotWordValues[hoverIdx] ?? null
      : null;

  const hoverX = hoverIdx !== null ? xForIndex(hoverIdx) : 0;
  const hoverPctLeft = (hoverX / SVG_W) * 100;
  const tooltipStyle =
    hoverPctLeft > 62
      ? { right: `${Math.max(2, 100 - hoverPctLeft + 2)}%`, top: 10 }
      : { left: `${Math.max(2, hoverPctLeft + 2)}%`, top: 10 };

  function handlePointerMove(e: React.MouseEvent<SVGSVGElement>) {
    if (count === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const relX = ((e.clientX - rect.left) / rect.width) * SVG_W;
    const clamped = Math.max(PAD.left, Math.min(PAD.left + PLOT_W, relX));
    if (count === 1) {
      setHoverIdx(0);
      return;
    }
    const idx = Math.round(((clamped - PAD.left) / PLOT_W) * (count - 1));
    setHoverIdx(Math.max(0, Math.min(count - 1, idx)));
  }

  function handleClick() {
    if (!hoveredPoint) return;
    onSelectDate(hoveredPoint.endDate || hoveredPoint.startDate);
  }

  const granLabel =
    granularity === "day"
      ? "Daily"
      : granularity === "week"
        ? "Weekly"
        : "Monthly";

  const moodStrokeW = isDenseRaw ? 1.15 : 2.2;
  const overlayStrokeW = isDenseRaw ? 1.0 : 1.6;
  const overlayOpacity = isDenseRaw ? 0.65 : 0.85;

  return (
    <section className="dc-card" data-testid="trend-chart-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Mood &amp; Metric Trends</h2>
          <p className="dc-card-subtitle">
            {granLabel} {moodMode === "adjusted" ? "adjusted" : "raw"} mood (1–5)
            {isSmoothed ? ` · ${effectiveWindow}${unit} moving avg` : ""} ·
            Click any point to inspect day
          </p>
        </div>

        <div className="dc-card-actions">
          {adaptiveWindow > 1 && (
            <div
              className="dc-segmented-group"
              role="group"
              aria-label="Chart smoothing mode"
              data-testid="trend-smooth-toggle"
            >
              <button
                type="button"
                className={`dc-segmented-btn ${smoothMode === "auto" ? "is-accent is-active" : ""}`}
                onClick={() => setSmoothMode("auto")}
                aria-pressed={smoothMode === "auto"}
              >
                Smooth ({adaptiveWindow}
                {unit})
              </button>
              <button
                type="button"
                className={`dc-segmented-btn ${smoothMode === "raw" ? "is-active" : ""}`}
                onClick={() => setSmoothMode("raw")}
                aria-pressed={smoothMode === "raw"}
              >
                Raw
              </button>
            </div>
          )}

          <button
            type="button"
            className={`dc-chip ${showMeaning ? "is-active" : ""}`}
            onClick={() => setShowMeaning((v) => !v)}
            aria-pressed={showMeaning}
          >
            <span
              className="dc-chip-dot"
              style={{ backgroundColor: "var(--dc-series-meaning)" }}
              aria-hidden="true"
            />
            Meaning %
          </button>

          <button
            type="button"
            className={`dc-chip ${showWords ? "is-active" : ""}`}
            onClick={() => setShowWords((v) => !v)}
            aria-pressed={showWords}
            data-testid="trend-words-toggle"
          >
            <span
              className="dc-chip-dot"
              style={{ backgroundColor: "var(--dc-series-words)" }}
              aria-hidden="true"
            />
            Words
          </button>

          {lifeEventMarkers.length > 0 && (
            <button
              type="button"
              className={`dc-chip ${showLifeEvents ? "is-active" : ""}`}
              onClick={() => setShowLifeEvents((v) => !v)}
              aria-pressed={showLifeEvents}
              data-testid="trend-events-toggle"
            >
              <span
                className="dc-chip-dot"
                style={{ backgroundColor: "#fbbf24" }}
                aria-hidden="true"
              />
              Life Events ({lifeEventMarkers.length})
            </button>
          )}

          {availableScales.map((s) => {
            const active = activeScales.includes(s.name);
            const color = scaleColorMap.get(s.name)!;
            return (
              <button
                key={s.id}
                type="button"
                className={`dc-chip ${active ? "is-active" : ""}`}
                onClick={() => toggleScale(s.name)}
                aria-pressed={active}
                data-testid={`trend-scale-toggle-${s.name}`}
              >
                <span
                  className="dc-chip-dot"
                  style={{ backgroundColor: color }}
                  aria-hidden="true"
                />
                {s.name}
              </button>
            );
          })}
        </div>
      </div>

      {trends.length === 0 ? (
        <div className="dc-empty-compact">
          No trend points match the current filters.
        </div>
      ) : (
        <div ref={wrapRef} className="dc-chart-wrap">
          <svg
            viewBox={`0 0 ${SVG_W} ${SVG_H}`}
            className="dc-chart-svg"
            role="img"
            tabIndex={trends.length > 0 ? 0 : -1}
            aria-label="Multi-series trend chart of mood, meaningfulness, word count, and selected scales. Use Left and Right arrow keys to inspect buckets and Enter to open the day."
            onMouseMove={handlePointerMove}
            onMouseLeave={() => setHoverIdx(null)}
            onBlur={() => setHoverIdx(null)}
            onClick={handleClick}
            onKeyDown={(e) => {
              if (trends.length === 0) return;
              if (e.key === "ArrowRight") {
                e.preventDefault();
                setHoverIdx((prev) =>
                  prev === null ? 0 : Math.min(trends.length - 1, prev + 1),
                );
              } else if (e.key === "ArrowLeft") {
                e.preventDefault();
                setHoverIdx((prev) =>
                  prev === null ? trends.length - 1 : Math.max(0, prev - 1),
                );
              } else if (e.key === "Enter" && hoveredPoint) {
                e.preventDefault();
                onSelectDate(hoveredPoint.endDate || hoveredPoint.startDate);
              }
            }}
            style={{ cursor: hoveredPoint ? "pointer" : "default" }}
            data-testid="trend-chart-svg"
          >
            {/* Horizontal gridlines + Left Y-axis (1..5 mood) + Right Y-axis (0..100%) */}
            {[1, 2, 3, 4, 5].map((score) => {
              const y = yForMood(score)!;
              const rightPct = (score - 1) * 25;
              return (
                <g key={score}>
                  <line
                    x1={PAD.left}
                    y1={y}
                    x2={PAD.left + PLOT_W}
                    y2={y}
                    className="dc-chart-gridline"
                    strokeDasharray={score === 3 ? "4 4" : undefined}
                  />
                  <text
                    x={PAD.left - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    className="dc-chart-axis-text"
                  >
                    {score}
                  </text>
                  <text
                    x={PAD.left + PLOT_W + 8}
                    y={y + 3.5}
                    textAnchor="start"
                    className="dc-chart-axis-text"
                  >
                    {rightPct}%
                  </text>
                </g>
              );
            })}

            {/* X-axis ticks */}
            {xTickIndices.map((idx) => {
              const pt = trends[idx]!;
              return (
                <text
                  key={pt.bucketKey}
                  x={xForIndex(idx)}
                  y={SVG_H - 10}
                  textAnchor="middle"
                  className="dc-chart-axis-text"
                >
                  {formatTickLabel(pt, spansMultipleYears, granularity)}
                </text>
              );
            })}

            {/* Curated Life Event subtle timeline bands & markers (FR-EVT-04) */}
            {projectedEvents.map(({ marker, x1, x2, isBand, color }) => (
              <g
                key={`le-${marker.id}`}
                role={onSelectLifeEvent ? "button" : undefined}
                tabIndex={onSelectLifeEvent ? 0 : -1}
                aria-label={
                  onSelectLifeEvent
                    ? `Life Event: ${marker.title} (${marker.startDate}${marker.endDate ? ` to ${marker.endDate}` : ""})`
                    : undefined
                }
                data-testid={`trend-event-marker-${marker.id}`}
                style={{ cursor: onSelectLifeEvent ? "pointer" : "default" }}
                onClick={(e) => {
                  if (!onSelectLifeEvent) return;
                  e.stopPropagation();
                  onSelectLifeEvent(marker.id);
                }}
                onKeyDown={(e) => {
                  if (!onSelectLifeEvent) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    e.stopPropagation();
                    onSelectLifeEvent(marker.id);
                  }
                }}
              >
                <title>
                  {marker.title} ({marker.startDate}
                  {marker.endDate ? ` → ${marker.endDate}` : ""})
                </title>
                {isBand ? (
                  <>
                    <rect
                      x={x1}
                      y={PAD.top}
                      width={Math.max(4, x2 - x1)}
                      height={PLOT_H}
                      fill={color}
                      fillOpacity={0.09}
                      stroke={color}
                      strokeOpacity={0.28}
                      strokeWidth={1}
                    />
                    <rect
                      x={x1}
                      y={PAD.top}
                      width={Math.max(4, x2 - x1)}
                      height={3}
                      fill={color}
                      fillOpacity={0.85}
                    />
                  </>
                ) : (
                  <>
                    <rect
                      x={x1 - 5}
                      y={PAD.top - 5}
                      width={10}
                      height={PLOT_H + 5}
                      fill="transparent"
                    />
                    <line
                      x1={x1}
                      y1={PAD.top}
                      x2={x1}
                      y2={PAD.top + PLOT_H}
                      stroke={color}
                      strokeOpacity={0.55}
                      strokeWidth={1.25}
                      strokeDasharray="3 3"
                    />
                    <polygon
                      points={`${x1},${PAD.top - 4} ${x1 + 4},${PAD.top + 1} ${x1},${PAD.top + 6} ${x1 - 4},${PAD.top + 1}`}
                      fill={color}
                    />
                  </>
                )}
              </g>
            ))}

            {/* Mood min/max envelope band in smoothed dense mode */}
            {moodEnvelopePath && (
              <path
                d={moodEnvelopePath}
                fill="var(--dc-series-mood)"
                fillOpacity={0.11}
                stroke="none"
                data-testid="trend-mood-envelope"
              />
            )}

            {/* Scale overlay paths */}
            {scaleSeries.map((sp) => (
              <path
                key={sp.name}
                d={sp.path}
                fill="none"
                stroke={sp.color}
                strokeWidth={overlayStrokeW}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={overlayOpacity}
              />
            ))}

            {/* Words auto-scaled line */}
            {wordsPath && (
              <path
                d={wordsPath}
                fill="none"
                stroke="var(--dc-series-words)"
                strokeWidth={overlayStrokeW}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={isDenseRaw ? 0.65 : 0.85}
              />
            )}

            {/* Meaningfulness % dashed line */}
            {meaningPath && (
              <path
                d={meaningPath}
                fill="none"
                stroke="var(--dc-series-meaning)"
                strokeWidth={overlayStrokeW}
                strokeDasharray="5 4"
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={overlayOpacity}
              />
            )}

            {/* Mood solid emerald line */}
            {moodPath && (
              <path
                d={moodPath}
                fill="none"
                stroke="var(--dc-series-mood)"
                strokeWidth={moodStrokeW}
                strokeLinejoin="round"
                strokeLinecap="round"
                opacity={isDenseRaw ? 0.9 : 1}
              />
            )}

            {/* Subtle markers when sparse */}
            {count <= 45 &&
              trends.map((pt, i) => {
                const y = yForMood(pt.avgMood);
                if (y === null) return null;
                return (
                  <circle
                    key={pt.bucketKey}
                    cx={xForIndex(i)}
                    cy={y}
                    r={hoverIdx === i ? 4.5 : 2.2}
                    fill="var(--dc-series-mood)"
                    stroke="var(--dc-bg-card)"
                    strokeWidth={1.2}
                  />
                );
              })}

            {/* Crosshair hover guide */}
            {hoveredPoint && hoverIdx !== null && (
              <g pointerEvents="none">
                <line
                  x1={hoverX}
                  y1={PAD.top}
                  x2={hoverX}
                  y2={PAD.top + PLOT_H}
                  stroke="rgba(167, 243, 208, 0.35)"
                  strokeWidth={1}
                  strokeDasharray="3 3"
                />
                {hoveredPlotMood !== null && (
                  <circle
                    cx={hoverX}
                    cy={yForMood(hoveredPlotMood)!}
                    r={5}
                    fill="var(--dc-series-mood)"
                    stroke="var(--dc-text-primary)"
                    strokeWidth={1.5}
                  />
                )}
                {showWords && hasWordData && hoveredPlotWords !== null && (
                  <circle
                    cx={hoverX}
                    cy={yForWords(hoveredPlotWords)!}
                    r={3.5}
                    fill="var(--dc-series-words)"
                    stroke="var(--dc-bg-card)"
                    strokeWidth={1.2}
                  />
                )}
                {showMeaning && hoveredPlotMeaning !== null && (
                  <circle
                    cx={hoverX}
                    cy={yForPct(hoveredPlotMeaning)!}
                    r={3.5}
                    fill="var(--dc-series-meaning)"
                    stroke="var(--dc-bg-card)"
                    strokeWidth={1.2}
                  />
                )}
                {scaleSeries.map((sp) => {
                  const val = sp.plotVals[hoverIdx] ?? null;
                  if (val === null) return null;
                  return (
                    <circle
                      key={sp.name}
                      cx={hoverX}
                      cy={yForPct(val)!}
                      r={3.5}
                      fill={sp.color}
                      stroke="var(--dc-bg-card)"
                      strokeWidth={1.2}
                    />
                  );
                })}
              </g>
            )}
          </svg>

          {hoveredPoint && (
            <div
              className="dc-chart-tooltip"
              style={tooltipStyle}
              role="tooltip"
            >
              <div className="dc-tooltip-title">
                {hoveredPoint.startDate === hoveredPoint.endDate
                  ? hoveredPoint.startDate
                  : `${hoveredPoint.startDate} → ${hoveredPoint.endDate}`}
              </div>
              <div className="dc-tooltip-row">
                <span className="dc-tooltip-key">
                  <span
                    className="dc-tooltip-swatch"
                    style={{ background: "var(--dc-series-mood)" }}
                  />
                  Mood ({moodMode === "adjusted" ? "adj" : "raw"})
                </span>
                <span className="dc-tooltip-val">
                  {hoveredPoint.avgMood !== null
                    ? hoveredPoint.avgMood.toFixed(2)
                    : "—"}
                  {isSmoothed && hoveredPlotMood !== null && (
                    <span style={{ color: "var(--dc-text-muted)", fontWeight: 400 }}>
                      {` (${effectiveWindow}${unit} avg ${hoveredPlotMood.toFixed(2)})`}
                    </span>
                  )}
                </span>
              </div>
              {showMeaning && (
                <div className="dc-tooltip-row">
                  <span className="dc-tooltip-key">
                    <span
                      className="dc-tooltip-swatch"
                      style={{ background: "var(--dc-series-meaning)" }}
                    />
                    Meaningful
                  </span>
                  <span className="dc-tooltip-val">
                    {hoveredPoint.avgMeaningfulness !== null
                      ? `${hoveredPoint.avgMeaningfulness.toFixed(1)}%`
                      : "—"}
                    {isSmoothed && hoveredPlotMeaning !== null && (
                      <span style={{ color: "var(--dc-text-muted)", fontWeight: 400 }}>
                        {` (${effectiveWindow}${unit} avg ${hoveredPlotMeaning.toFixed(1)}%)`}
                      </span>
                    )}
                  </span>
                </div>
              )}
              {showWords && hasWordData && granularity === "day" && (
                <div className="dc-tooltip-row">
                  <span className="dc-tooltip-key">
                    <span
                      className="dc-tooltip-swatch"
                      style={{ background: "var(--dc-series-words)" }}
                    />
                    Words
                  </span>
                  <span className="dc-tooltip-val">
                    {hoveredPoint.avgWordCount !== null
                      ? `${Math.round(hoveredPoint.avgWordCount).toLocaleString()} w`
                      : "—"}
                    {isSmoothed && hoveredPlotWords !== null && (
                      <span style={{ color: "var(--dc-text-muted)", fontWeight: 400 }}>
                        {` (${effectiveWindow}d avg ${Math.round(hoveredPlotWords).toLocaleString()} w)`}
                      </span>
                    )}
                  </span>
                </div>
              )}
              {showWords && hasWordData && granularity !== "day" && (
                <>
                  <div className="dc-tooltip-row">
                    <span className="dc-tooltip-key">
                      <span
                        className="dc-tooltip-swatch"
                        style={{ background: "var(--dc-series-words)" }}
                      />
                      Words (avg/day)
                    </span>
                    <span className="dc-tooltip-val">
                      {hoveredPoint.avgWordCount !== null
                        ? `${Math.round(hoveredPoint.avgWordCount).toLocaleString()} w`
                        : "—"}
                      {isSmoothed && hoveredPlotWords !== null && (
                        <span style={{ color: "var(--dc-text-muted)", fontWeight: 400 }}>
                          {` (${effectiveWindow}${unit} avg ${Math.round(hoveredPlotWords).toLocaleString()} w)`}
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="dc-tooltip-row">
                    <span className="dc-tooltip-key">
                      <span
                        className="dc-tooltip-swatch"
                        style={{
                          background: "var(--dc-series-words)",
                          opacity: 0.55,
                        }}
                      />
                      Words (total)
                    </span>
                    <span className="dc-tooltip-val">
                      {hoveredPoint.totalWordCount !== null
                        ? `${Math.round(hoveredPoint.totalWordCount).toLocaleString()} w`
                        : "—"}
                    </span>
                  </div>
                </>
              )}
              {scaleSeries.map((sp) => {
                const r = hoveredPoint.scales[sp.name];
                return (
                  <div key={sp.name} className="dc-tooltip-row">
                    <span className="dc-tooltip-key">
                      <span
                        className="dc-tooltip-swatch"
                        style={{ background: sp.color }}
                      />
                      {sp.name}
                    </span>
                    <span className="dc-tooltip-val">
                      {r ? `${r.avgValue.toFixed(1)}/${r.maxValue}` : "—"}
                    </span>
                  </div>
                );
              })}
              {hoveredLifeEvents.length > 0 && (
                <div
                  style={{
                    borderTop: "1px solid var(--dc-border-hairline)",
                    paddingTop: 4,
                    marginTop: 2,
                    display: "flex",
                    flexDirection: "column",
                    gap: 2,
                  }}
                >
                  {hoveredLifeEvents.slice(0, 3).map((ev) => (
                    <div key={ev.id} className="dc-tooltip-row">
                      <span className="dc-tooltip-key">
                        <span
                          className="dc-tooltip-swatch"
                          style={{
                            background:
                              LIFE_EVENT_CATEGORY_COLORS[ev.category] ?? "#fbbf24",
                          }}
                        />
                        {ev.title}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              <div
                className="dc-tooltip-row"
                style={{
                  borderTop: "1px solid var(--dc-border-hairline)",
                  paddingTop: 3,
                  color: "var(--dc-text-muted)",
                }}
              >
                <span>Entries</span>
                <span className="dc-mono">{hoveredPoint.entryCount}</span>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="dc-chart-legend">
        <span className="dc-legend-item">
          <span
            className="dc-legend-line"
            style={{ background: "var(--dc-series-mood)" }}
          />
          Mood ({moodMode}
          {isSmoothed ? `, ${effectiveWindow}${unit} avg` : ""})
        </span>
        {moodEnvelopePath && (
          <span className="dc-legend-item">
            <span
              className="dc-legend-line"
              style={{
                background: "var(--dc-series-mood)",
                opacity: 0.25,
                height: 8,
                borderRadius: 2,
              }}
            />
            Mood range
          </span>
        )}
        {showMeaning && (
          <span className="dc-legend-item">
            <span
              className="dc-legend-line is-dashed"
              style={{ color: "var(--dc-series-meaning)" }}
            />
            Meaningfulness %{isSmoothed ? ` (${effectiveWindow}${unit} avg)` : ""}
          </span>
        )}
        {showWords && hasWordData && (
          <span className="dc-legend-item">
            <span
              className="dc-legend-line"
              style={{ background: "var(--dc-series-words)" }}
            />
            Words (0–{maxWordsAxis.toLocaleString()}
            {isSmoothed ? `, ${effectiveWindow}${unit} avg` : ""})
          </span>
        )}
        {scaleSeries.map((sp) => (
          <span key={sp.name} className="dc-legend-item">
            <span
              className="dc-legend-line"
              style={{ background: sp.color }}
            />
            {sp.name} (%)
          </span>
        ))}
      </div>
    </section>
  );
}
