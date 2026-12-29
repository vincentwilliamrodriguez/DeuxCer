import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  JournalReferenceArc,
  JournalReferenceDayBar,
  JournalReferenceGraph,
} from "../../shared/types.js";
import { Icon } from "./Icon.js";

export interface JournalReferenceArcChartProps {
  graph: JournalReferenceGraph | null;
  hasActiveFilter: boolean;
  onSelectDate: (date: string) => void;
}

const ZOOM_LEVELS = [1, 2, 4, 8] as const;
const BASE_SVG_W = 1120;
const SVG_H = 252;
const PAD_X = 20;
const BASELINE_Y = 178;
const BLOCK_H = 7;
const BARS_TOP = BASELINE_Y + BLOCK_H + 2;
const MAX_BAR_H = 42;
const LABEL_Y = BARS_TOP + MAX_BAR_H + 14;
const MAX_ARC_RY = 160;
const MIN_ARC_RY = 14;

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

/** Smoothly interpolates RGB hex colors for distance-scaled Bible-style arcs. */
const SPECTRUM_STOPS: ReadonlyArray<{ t: number; rgb: [number, number, number] }> = [
  { t: 0.0, rgb: [129, 140, 248] }, // violet (#818cf8) - days
  { t: 0.25, rgb: [56, 189, 248] }, // cyan (#38bdf8) - weeks
  { t: 0.5, rgb: [52, 211, 153] }, // emerald (#34d399) - months
  { t: 0.72, rgb: [163, 230, 53] }, // lime (#a3e635) - half-year
  { t: 0.88, rgb: [251, 191, 36] }, // amber (#fbbf24) - ~1 year
  { t: 1.0, rgb: [251, 113, 133] }, // coral (#fb7185) - multi-year
];

function colorForSpanDays(spanDays: number, maxSpanDays: number): string {
  const denom = Math.log1p(Math.max(30, maxSpanDays));
  const t = Math.max(0, Math.min(1, Math.log1p(Math.max(1, spanDays)) / denom));
  for (let i = 1; i < SPECTRUM_STOPS.length; i += 1) {
    const prev = SPECTRUM_STOPS[i - 1]!;
    const next = SPECTRUM_STOPS[i]!;
    if (t <= next.t) {
      const local = (t - prev.t) / (next.t - prev.t || 1);
      const r = Math.round(prev.rgb[0] + (next.rgb[0] - prev.rgb[0]) * local);
      const g = Math.round(prev.rgb[1] + (next.rgb[1] - prev.rgb[1]) * local);
      const b = Math.round(prev.rgb[2] + (next.rgb[2] - prev.rgb[2]) * local);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return "rgb(251, 113, 133)";
}

function parseUtcMs(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return Date.parse(iso);
  return Date.UTC(
    Number.parseInt(m[1]!, 10),
    Number.parseInt(m[2]!, 10) - 1,
    Number.parseInt(m[3]!, 10),
  );
}

interface PeriodBlock {
  key: string;
  label: string;
  x: number;
  width: number;
  alt: boolean;
}

function buildPeriodBlocks(
  minMs: number,
  maxMs: number,
  totalSpanDays: number,
  plotW: number,
  zoom: number,
): PeriodBlock[] {
  const spanMs = Math.max(86_400_000, maxMs - minMs);
  const toX = (ms: number) => PAD_X + ((ms - minMs) / spanMs) * plotW;

  const minDate = new Date(minMs);
  const maxDate = new Date(maxMs);
  const blocks: PeriodBlock[] = [];
  const byYear = totalSpanDays >= 400 && zoom < 2;

  if (byYear) {
    const startYear = minDate.getUTCFullYear();
    const endYear = maxDate.getUTCFullYear();
    for (let y = startYear; y <= endYear; y += 1) {
      const bStart = Math.max(minMs, Date.UTC(y, 0, 1));
      const bEnd = Math.min(maxMs, Date.UTC(y + 1, 0, 1));
      if (bEnd <= bStart) continue;
      blocks.push({
        key: String(y),
        label: String(y),
        x: toX(bStart),
        width: Math.max(1, toX(bEnd) - toX(bStart)),
        alt: (y - startYear) % 2 === 1,
      });
    }
  } else {
    let y = minDate.getUTCFullYear();
    let m = minDate.getUTCMonth();
    const endY = maxDate.getUTCFullYear();
    const endM = maxDate.getUTCMonth();
    let idx = 0;
    while (y < endY || (y === endY && m <= endM)) {
      const bStart = Math.max(minMs, Date.UTC(y, m, 1));
      const nextY = m === 11 ? y + 1 : y;
      const nextM = m === 11 ? 0 : m + 1;
      const bEnd = Math.min(maxMs, Date.UTC(nextY, nextM, 1));
      if (bEnd > bStart) {
        blocks.push({
          key: `${y}-${String(m + 1).padStart(2, "0")}`,
          label: `${MONTH_SHORT[m]} '${String(y).slice(2)}`,
          x: toX(bStart),
          width: Math.max(1, toX(bEnd) - toX(bStart)),
          alt: idx % 2 === 1,
        });
        idx += 1;
      }
      y = nextY;
      m = nextM;
    }
  }

  return blocks;
}

export function JournalReferenceArcChart({
  graph,
  hasActiveFilter,
  onSelectDate,
}: JournalReferenceArcChartProps) {
  const [hoveredArcId, setHoveredArcId] = useState<string | null>(null);
  const [hoveredDayDate, setHoveredDayDate] = useState<string | null>(null);
  const [anchoredDayDate, setAnchoredDayDate] = useState<string | null>(null);
  const [pinnedArcId, setPinnedArcId] = useState<string | null>(null);
  const [zoomIdx, setZoomIdx] = useState<number>(0);
  const [tipPos, setTipPos] = useState<{ xPct: number; yPx: number } | null>(
    null,
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollRatioRef = useRef<number | null>(null);

  const zoom = ZOOM_LEVELS[zoomIdx] ?? 1;
  const svgW = Math.round(BASE_SVG_W * zoom);
  const plotW = svgW - PAD_X * 2;

  const computed = useMemo(() => {
    if (!graph || !graph.minDate || !graph.maxDate) {
      return null;
    }
    const minMs = parseUtcMs(graph.minDate);
    const maxMs = parseUtcMs(graph.maxDate);
    const totalSpanDays = Math.max(1, Math.round((maxMs - minMs) / 86_400_000));
    const spanMs = Math.max(86_400_000, maxMs - minMs);
    const toX = (iso: string) =>
      PAD_X + ((parseUtcMs(iso) - minMs) / spanMs) * plotW;

    let maxWords = 1;
    for (const d of graph.days) {
      if (d.wordCount > maxWords) maxWords = d.wordCount;
    }

    const blocks = buildPeriodBlocks(minMs, maxMs, totalSpanDays, plotW, zoom);
    const maxArcSpan = Math.max(30, graph.longestSpanDays || 30);

    // Render longest arcs first so shorter arcs sit on top for effortless hovering
    const arcs = [...graph.arcs]
      .sort((a, b) => b.spanDays - a.spanDays)
      .map((arc) => {
        const xs = toX(arc.sourceDate);
        const xt = toX(arc.targetDate);
        const xLeft = Math.min(xs, xt);
        const xRight = Math.max(xs, xt);
        const dx = Math.max(4, xRight - xLeft);
        const rx = dx / 2;
        const ry = Math.min(MAX_ARC_RY, Math.max(MIN_ARC_RY, (dx / zoom) * 0.34));
        const d = `M ${xLeft.toFixed(1)} ${BASELINE_Y} A ${rx.toFixed(1)} ${ry.toFixed(1)} 0 0 1 ${xRight.toFixed(1)} ${BASELINE_Y}`;
        const color = colorForSpanDays(arc.spanDays, maxArcSpan);
        const midX = (xLeft + xRight) / 2;
        const peakY = BASELINE_Y - ry;
        return {
          arc,
          xs,
          xt,
          d,
          color,
          midX,
          peakY,
        };
      });

    const barW = Math.max(
      1.2,
      Math.min(8, (plotW / Math.max(1, graph.days.length)) * 0.85),
    );
    const dayBars = graph.days.map((day) => {
      const x = toX(day.date);
      const height =
        day.wordCount > 0
          ? Math.max(3, Math.sqrt(day.wordCount / maxWords) * MAX_BAR_H)
          : 2;
      return { day, x, height, barW };
    });

    const callbacksByDate = new Map<string, number>();
    for (const a of graph.arcs) {
      callbacksByDate.set(
        a.sourceDate,
        (callbacksByDate.get(a.sourceDate) ?? 0) + 1,
      );
      callbacksByDate.set(
        a.targetDate,
        (callbacksByDate.get(a.targetDate) ?? 0) + 1,
      );
    }

    const inFilterCount = graph.arcs.filter((a) => a.inFilter).length;

    return {
      blocks,
      arcs,
      dayBars,
      callbacksByDate,
      maxWords,
      inFilterCount,
      minMs,
      spanMs,
    };
  }, [graph, plotW, zoom]);

  // Clear anchored day if underlying dataset range changes and no longer includes it
  useEffect(() => {
    if (!anchoredDayDate) return;
    if (!graph?.minDate || !graph?.maxDate) {
      setAnchoredDayDate(null);
      setPinnedArcId(null);
      return;
    }
    if (anchoredDayDate < graph.minDate || anchoredDayDate > graph.maxDate) {
      setAnchoredDayDate(null);
      setPinnedArcId(null);
    }
  }, [graph?.minDate, graph?.maxDate, anchoredDayDate]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (zoom === 1) {
      el.scrollLeft = 0;
      pendingScrollRatioRef.current = null;
      return;
    }
    const ratio = pendingScrollRatioRef.current;
    if (ratio !== null) {
      const targetLeft = ratio * el.scrollWidth - el.clientWidth / 2;
      el.scrollLeft = Math.max(
        0,
        Math.min(el.scrollWidth - el.clientWidth, targetLeft),
      );
      pendingScrollRatioRef.current = null;
    }
  }, [zoom]);

  const hoveredArcEntry = useMemo(
    () =>
      hoveredArcId && computed
        ? computed.arcs.find((a) => a.arc.id === hoveredArcId) ?? null
        : null,
    [hoveredArcId, computed],
  );

  const pinnedArcEntry = useMemo(
    () =>
      pinnedArcId && computed
        ? computed.arcs.find((a) => a.arc.id === pinnedArcId) ?? null
        : null,
    [pinnedArcId, computed],
  );

  const hoveredDayEntry = useMemo(
    () =>
      hoveredDayDate && computed
        ? computed.dayBars.find((d) => d.day.date === hoveredDayDate) ?? null
        : null,
    [hoveredDayDate, computed],
  );

  const anchoredDayInfo = useMemo(() => {
    if (!anchoredDayDate || !computed) return null;
    const dayEntry =
      computed.dayBars.find((d) => d.day.date === anchoredDayDate) ?? null;
    const x =
      dayEntry?.x ??
      PAD_X + ((parseUtcMs(anchoredDayDate) - computed.minMs) / computed.spanMs) * plotW;
    const connectedArcs = computed.arcs.filter(
      (a) =>
        a.arc.sourceDate === anchoredDayDate ||
        a.arc.targetDate === anchoredDayDate,
    );
    let outgoingCount = 0;
    let incomingCount = 0;
    for (const a of connectedArcs) {
      if (a.arc.sourceDate === anchoredDayDate) outgoingCount += 1;
      if (a.arc.targetDate === anchoredDayDate) incomingCount += 1;
    }
    return {
      date: anchoredDayDate,
      x,
      wordCount: dayEntry?.day.wordCount ?? null,
      connectedCount: connectedArcs.length,
      outgoingCount,
      incomingCount,
    };
  }, [anchoredDayDate, computed, plotW]);

  const focusDay = hoveredDayDate ?? anchoredDayDate;
  const focusArcId = hoveredArcId ?? pinnedArcId;

  function handleAnchorDay(date: string) {
    setAnchoredDayDate(date);
    setHoveredArcId(null);
    setHoveredDayDate(null);
    setTipPos(null);
    setPinnedArcId((prev) => {
      if (!prev || !computed) return null;
      const found = computed.arcs.find((a) => a.arc.id === prev);
      if (
        found &&
        (found.arc.sourceDate === date || found.arc.targetDate === date)
      ) {
        return prev;
      }
      return null;
    });
  }

  function handleCloseAnchoredDay() {
    setAnchoredDayDate(null);
    setPinnedArcId(null);
    setHoveredArcId(null);
    setHoveredDayDate(null);
    setTipPos(null);
  }

  function isArcHighlighted(arc: JournalReferenceArc): boolean {
    if (hoveredArcId) return arc.id === hoveredArcId;
    if (anchoredDayDate) {
      return (
        arc.sourceDate === anchoredDayDate || arc.targetDate === anchoredDayDate
      );
    }
    if (focusDay) return arc.sourceDate === focusDay || arc.targetDate === focusDay;
    if (pinnedArcId) return arc.id === pinnedArcId;
    return true;
  }

  function changeZoom(nextIdx: number) {
    const clamped = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, nextIdx));
    if (clamped === zoomIdx) return;
    const el = scrollRef.current;
    if (pinnedArcEntry) {
      pendingScrollRatioRef.current =
        ((pinnedArcEntry.xs + pinnedArcEntry.xt) / 2) / svgW;
    } else if (anchoredDayInfo) {
      pendingScrollRatioRef.current = anchoredDayInfo.x / svgW;
    } else if (el && el.scrollWidth > 0) {
      pendingScrollRatioRef.current =
        (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth;
    }
    setHoveredArcId(null);
    setHoveredDayDate(null);
    setTipPos(null);
    setZoomIdx(clamped);
  }

  function svgXToViewportPct(svgX: number): number {
    const el = scrollRef.current;
    if (!el || el.clientWidth <= 0 || el.scrollWidth <= 0) {
      return Math.max(14, Math.min(86, (svgX / svgW) * 100));
    }
    const contentPx = (svgX / svgW) * el.scrollWidth;
    const visiblePct = ((contentPx - el.scrollLeft) / el.clientWidth) * 100;
    return Math.max(14, Math.min(86, visiblePct));
  }

  function updateTipFromArc(entry: { midX: number; peakY: number }) {
    setTipPos({
      xPct: svgXToViewportPct(entry.midX),
      yPx: Math.max(8, (entry.peakY / SVG_H) * 100 - 4),
    });
  }

  function updateTipFromDay(dayBar: { day: JournalReferenceDayBar; x: number }) {
    setTipPos({
      xPct: svgXToViewportPct(dayBar.x),
      yPx: 62,
    });
  }

  if (!graph || !computed || graph.arcs.length === 0) {
    return (
      <section
        className="dc-card dc-ref-arc-card"
        data-testid="journal-ref-arc-chart"
        aria-label="Journal cross-reference arc chart"
      >
        <div className="dc-card-header">
          <div>
            <h2 className="dc-card-title">Journal Cross-References</h2>
            <p className="dc-card-subtitle">
              Narrative callbacks referencing earlier entries (e.g.{" "}
              <code>(refer to the Journal of …)</code>)
            </p>
          </div>
        </div>
        <div className="dc-empty-compact">
          No narrative cross-references detected yet. Accomplishment backlog
          items and same-day self-references are excluded.
        </div>
      </section>
    );
  }

  const mostRef = graph.mostReferencedDate;

  return (
    <section
      className="dc-card dc-ref-arc-card"
      data-testid="journal-ref-arc-chart"
      aria-label="Journal cross-reference arc chart"
    >
      <div className="dc-card-header dc-ref-arc-header">
        <div>
          <h2 className="dc-card-title">Journal Cross-References</h2>
          <p className="dc-card-subtitle">
            <span className="dc-mono">{graph.totalCallbacks}</span> narrative
            callback{graph.totalCallbacks === 1 ? "" : "s"}
            {hasActiveFilter && (
              <>
                {" "}
                (<span className="dc-mono">{computed.inFilterCount}</span> in
                view)
              </>
            )}
            <span className="dc-meta-sep" aria-hidden="true"> · </span>
            Longest span{" "}
            <span className="dc-mono">
              {graph.longestSpanDays.toLocaleString()}d
            </span>
            {mostRef && (
              <>
                <span className="dc-meta-sep" aria-hidden="true"> · </span>
                Most referenced:{" "}
                <button
                  type="button"
                  className="dc-date-link dc-mono"
                  onClick={() => handleAnchorDay(mostRef.date)}
                  data-testid="journal-ref-most-referenced"
                >
                  {mostRef.date}
                </button>{" "}
                (<span className="dc-mono">{mostRef.count}×</span>)
              </>
            )}
          </p>
        </div>

        <div className="dc-ref-arc-header-right">
          <div className="dc-ref-arc-legend" aria-label="Arc distance legend">
            <span>Days</span>
            <span className="dc-ref-arc-gradient" aria-hidden="true" />
            <span>Years</span>
          </div>

          <div
            className="dc-segmented-group dc-ref-arc-zoom"
            role="group"
            aria-label="Horizontal zoom"
          >
            <button
              type="button"
              className="dc-segmented-btn"
              disabled={zoomIdx <= 0}
              onClick={() => changeZoom(zoomIdx - 1)}
              aria-label="Zoom out timeline"
              title="Zoom out"
              data-testid="journal-ref-zoom-out"
            >
              −
            </button>
            <button
              type="button"
              className="dc-segmented-btn dc-mono"
              disabled={zoomIdx === 0}
              onClick={() => changeZoom(0)}
              title="Reset zoom to 1×"
              data-testid="journal-ref-zoom-reset"
            >
              {zoom}×
            </button>
            <button
              type="button"
              className="dc-segmented-btn"
              disabled={zoomIdx >= ZOOM_LEVELS.length - 1}
              onClick={() => changeZoom(zoomIdx + 1)}
              aria-label="Zoom in timeline"
              title="Zoom in"
              data-testid="journal-ref-zoom-in"
            >
              +
            </button>
          </div>
        </div>
      </div>

      <div
        className="dc-ref-arc-stage"
        onMouseLeave={() => {
          setHoveredArcId(null);
          setHoveredDayDate(null);
          setTipPos(null);
        }}
      >
        <div
          ref={scrollRef}
          className="dc-ref-arc-scroll"
          onScroll={() => {
            if (hoveredArcId || hoveredDayDate) {
              setHoveredArcId(null);
              setHoveredDayDate(null);
              setTipPos(null);
            }
          }}
        >
          <svg
            className="dc-ref-arc-svg"
            style={{ width: `${zoom * 100}%` }}
            viewBox={`0 0 ${svgW} ${SVG_H}`}
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`Arc diagram showing ${graph.totalCallbacks} narrative journal cross-references from ${graph.minDate} to ${graph.maxDate}`}
          >
          {/* Baseline arcs */}
          <g className="dc-ref-arc-paths">
            {computed.arcs.map((entry) => {
              const { arc, d, color } = entry;
              const belongsToAnchored =
                !anchoredDayDate ||
                arc.sourceDate === anchoredDayDate ||
                arc.targetDate === anchoredDayDate;
              const isFocused = Boolean(
                hoveredArcId || focusDay || pinnedArcId || anchoredDayDate,
              );
              const spot = isArcHighlighted(arc);
              const isExact = arc.id === hoveredArcId || arc.id === pinnedArcId;

              let opacity = arc.inFilter ? 0.62 : 0.14;
              let strokeWidth = arc.inFilter ? 1.25 : 0.85;
              if (anchoredDayDate) {
                if (!belongsToAnchored) {
                  opacity = 0.05;
                  strokeWidth = 0.8;
                } else if (isExact) {
                  opacity = 1;
                  strokeWidth = 2.6;
                } else if (hoveredArcId || pinnedArcId) {
                  opacity = 0.48;
                  strokeWidth = 1.5;
                } else {
                  opacity = 0.92;
                  strokeWidth = 1.9;
                }
              } else if (isFocused) {
                if (spot) {
                  opacity = 1;
                  strokeWidth = isExact ? 2.5 : 1.9;
                } else {
                  opacity = arc.inFilter ? 0.1 : 0.04;
                  strokeWidth = 0.85;
                }
              }

              return (
                <g key={arc.id}>
                  <path
                    d={d}
                    fill="none"
                    stroke={color}
                    strokeOpacity={opacity}
                    strokeWidth={strokeWidth}
                    className="dc-ref-arc-stroke"
                    data-in-filter={arc.inFilter ? "true" : "false"}
                  />
                  <path
                    d={d}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={9}
                    pointerEvents={belongsToAnchored ? "stroke" : "none"}
                    style={{
                      cursor: belongsToAnchored ? "pointer" : "default",
                    }}
                    role={belongsToAnchored ? "button" : undefined}
                    tabIndex={belongsToAnchored ? 0 : -1}
                    aria-label={
                      belongsToAnchored
                        ? `Reference arc from ${arc.sourceDate} to ${arc.targetDate}, ${arc.spanDays} days apart`
                        : undefined
                    }
                    data-locked={belongsToAnchored ? "false" : "true"}
                    data-testid={`journal-ref-arc-${arc.sourceDate}-${arc.targetDate}`}
                    onFocus={() => {
                      if (!belongsToAnchored) return;
                      setHoveredDayDate(null);
                      setHoveredArcId(arc.id);
                      updateTipFromArc(entry);
                    }}
                    onKeyDown={(e) => {
                      if (!belongsToAnchored) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setPinnedArcId((prev) =>
                          prev === arc.id ? null : arc.id,
                        );
                      }
                    }}
                    onMouseEnter={() => {
                      if (!belongsToAnchored) return;
                      setHoveredDayDate(null);
                      setHoveredArcId(arc.id);
                      updateTipFromArc(entry);
                    }}
                    onClick={() => {
                      if (!belongsToAnchored) return;
                      setPinnedArcId((prev) =>
                        prev === arc.id ? null : arc.id,
                      );
                    }}
                  />
                </g>
              );
            })}
          </g>

          {/* Highlighted endpoint markers */}
          {computed.arcs
            .filter((e) => e.arc.id === focusArcId)
            .map((entry) => (
              <g key={`dots-${entry.arc.id}`} pointerEvents="none">
                <circle
                  cx={entry.xs}
                  cy={BASELINE_Y}
                  r={4.2}
                  fill={entry.color}
                  stroke="var(--dc-bg-card)"
                  strokeWidth={1.5}
                />
                <circle
                  cx={entry.xt}
                  cy={BASELINE_Y}
                  r={4.2}
                  fill="var(--dc-bg-card)"
                  stroke={entry.color}
                  strokeWidth={2}
                />
              </g>
            ))}

          {/* Anchored-day baseline marker */}
          {anchoredDayInfo && (
            <g data-testid="journal-ref-anchored-marker" pointerEvents="none">
              <circle
                cx={anchoredDayInfo.x}
                cy={BASELINE_Y}
                r={7}
                fill="rgba(52, 211, 153, 0.22)"
                stroke="var(--dc-accent)"
                strokeWidth={1.5}
              />
              <circle
                cx={anchoredDayInfo.x}
                cy={BASELINE_Y}
                r={3.2}
                fill="var(--dc-accent-hover)"
              />
            </g>
          )}

          {/* Alternating year / month blocks */}
          <g className="dc-ref-arc-blocks">
            {computed.blocks.map((blk) => (
              <g key={blk.key}>
                <rect
                  x={blk.x}
                  y={BASELINE_Y}
                  width={Math.max(1, blk.width - 0.5)}
                  height={BLOCK_H}
                  rx={1}
                  fill={
                    blk.alt
                      ? "rgba(52, 211, 153, 0.22)"
                      : "rgba(148, 163, 184, 0.2)"
                  }
                />
                {blk.width >= 38 && (
                  <text
                    x={blk.x + blk.width / 2}
                    y={LABEL_Y}
                    textAnchor="middle"
                    className="dc-ref-arc-axis-label"
                  >
                    {blk.label}
                  </text>
                )}
              </g>
            ))}
          </g>

          {/* Hanging inverted word-count bars */}
          <g className="dc-ref-arc-bars">
            {computed.dayBars.map((entry) => {
              const { day, x, height, barW } = entry;
              const isHovered = hoveredDayDate === day.date;
              const isAnchored = anchoredDayDate === day.date;
              const isEndpoint =
                hoveredArcEntry?.arc.sourceDate === day.date ||
                hoveredArcEntry?.arc.targetDate === day.date ||
                pinnedArcEntry?.arc.sourceDate === day.date ||
                pinnedArcEntry?.arc.targetDate === day.date;
              const hitW = Math.max(barW, 8);
              return (
                <g key={day.date}>
                  <rect
                    x={x - barW / 2}
                    y={BARS_TOP}
                    width={barW}
                    height={height}
                    rx={0.6}
                    className="dc-ref-arc-day-bar"
                    fill={
                      isAnchored
                        ? "var(--dc-accent)"
                        : isHovered || isEndpoint
                          ? "var(--dc-accent-hover)"
                          : day.inFilter
                            ? "rgba(148, 163, 184, 0.42)"
                            : "rgba(148, 163, 184, 0.14)"
                    }
                    pointerEvents="none"
                  />
                  <rect
                    x={x - hitW / 2}
                    y={BARS_TOP}
                    width={hitW}
                    height={Math.max(height, 14)}
                    fill="transparent"
                    role="button"
                    tabIndex={isAnchored ? 0 : -1}
                    aria-label={`Anchor day ${day.date}`}
                    style={{ cursor: "pointer" }}
                    data-testid={`journal-ref-day-${day.date}`}
                    onMouseEnter={() => {
                      setHoveredArcId(null);
                      setHoveredDayDate(day.date);
                      updateTipFromDay(entry);
                    }}
                    onFocus={() => {
                      setHoveredArcId(null);
                      setHoveredDayDate(day.date);
                      updateTipFromDay(entry);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        handleAnchorDay(day.date);
                      }
                    }}
                    onClick={() => handleAnchorDay(day.date)}
                  />
                </g>
              );
            })}
          </g>
        </svg>
        </div>

        {tipPos && hoveredArcEntry && (
          <div
            className={`dc-ref-arc-tooltip${tipPos.yPx < 34 ? " is-below" : ""}`}
            style={{
              left: `${tipPos.xPct}%`,
              top: `${tipPos.yPx < 34 ? Math.max(10, tipPos.yPx + 6) : Math.max(4, tipPos.yPx)}%`,
            }}
            role="tooltip"
          >
            <div className="dc-ref-arc-tooltip-head dc-mono">
              <span
                className="dc-chip-dot"
                style={{ backgroundColor: hoveredArcEntry.color }}
              />
              <span>{hoveredArcEntry.arc.sourceDate}</span>
              <span>→</span>
              <span>{hoveredArcEntry.arc.targetDate}</span>
              <span className="dc-muted-sm">
                ({hoveredArcEntry.arc.spanDays}d)
              </span>
            </div>
            <p className="dc-ref-arc-tooltip-body">
              {hoveredArcEntry.arc.snippet}
            </p>
          </div>
        )}

        {tipPos && !hoveredArcEntry && hoveredDayEntry && (
          <div
            className="dc-ref-arc-tooltip"
            style={{
              left: `${tipPos.xPct}%`,
              top: `${tipPos.yPx}%`,
            }}
            role="tooltip"
          >
            <div className="dc-ref-arc-tooltip-head dc-mono">
              <span>{hoveredDayEntry.day.date}</span>
              <span className="dc-muted-sm">
                {hoveredDayEntry.day.wordCount.toLocaleString()} words
              </span>
              {(computed.callbacksByDate.get(hoveredDayEntry.day.date) ?? 0) >
                0 && (
                <span className="dc-muted-sm">
                  · {computed.callbacksByDate.get(hoveredDayEntry.day.date)}{" "}
                  callback
                  {computed.callbacksByDate.get(hoveredDayEntry.day.date) === 1
                    ? ""
                    : "s"}
                </span>
              )}
            </div>
            <div className="dc-muted-sm" style={{ marginTop: 2 }}>
              Click bar to anchor day
            </div>
          </div>
        )}
      </div>

      {anchoredDayInfo && (
        <div
          className="dc-ref-arc-pinned dc-ref-arc-anchored"
          data-testid="journal-ref-day-anchored"
          role="status"
        >
          <div className="dc-ref-arc-pinned-meta">
            <Icon name="pin" size={13} />
            <span className="dc-mono">
              Anchored: <strong>{anchoredDayInfo.date}</strong>
            </span>
            <span className="dc-badge dc-badge-accent dc-mono">
              {anchoredDayInfo.connectedCount} callback
              {anchoredDayInfo.connectedCount === 1 ? "" : "s"}
              {anchoredDayInfo.connectedCount > 0 && (
                <>
                  {" "}
                  ({anchoredDayInfo.outgoingCount} out ·{" "}
                  {anchoredDayInfo.incomingCount} in)
                </>
              )}
            </span>
            {anchoredDayInfo.wordCount !== null && (
              <span className="dc-badge dc-mono">
                {anchoredDayInfo.wordCount.toLocaleString()} words
              </span>
            )}
            <span className="dc-muted-sm">
              Other arcs locked until closed
            </span>
          </div>
          <div className="dc-ref-arc-pinned-actions">
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-xs"
              onClick={() => onSelectDate(anchoredDayInfo.date)}
              data-testid="journal-ref-open-anchored-day"
            >
              Open Day ({anchoredDayInfo.date})
            </button>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Close anchored day"
              title="Unanchor day and unlock all arcs"
              onClick={handleCloseAnchoredDay}
              data-testid="journal-ref-unanchor-day"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>
      )}

      {pinnedArcEntry && (
        <div
          className="dc-ref-arc-pinned"
          data-testid="journal-ref-arc-pinned"
        >
          <div className="dc-ref-arc-pinned-meta">
            <span
              className="dc-chip-dot"
              style={{ backgroundColor: pinnedArcEntry.color }}
              aria-hidden="true"
            />
            <span className="dc-mono">
              <strong>{pinnedArcEntry.arc.sourceDate}</strong> →{" "}
              <strong>{pinnedArcEntry.arc.targetDate}</strong>
            </span>
            <span className="dc-badge dc-mono">
              {pinnedArcEntry.arc.spanDays.toLocaleString()}d apart
            </span>
            <span className="dc-ref-arc-pinned-snippet">
              {pinnedArcEntry.arc.snippet}
            </span>
          </div>
          <div className="dc-ref-arc-pinned-actions">
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-xs"
              onClick={() => onSelectDate(pinnedArcEntry.arc.sourceDate)}
              data-testid="journal-ref-open-source"
            >
              Open Source ({pinnedArcEntry.arc.sourceDate})
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-xs"
              onClick={() => onSelectDate(pinnedArcEntry.arc.targetDate)}
              data-testid="journal-ref-open-target"
            >
              Open Target ({pinnedArcEntry.arc.targetDate})
            </button>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Clear selected arc"
              onClick={() => setPinnedArcId(null)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
