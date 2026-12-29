import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_MIN_SAMPLE,
  LOW_CORRELATION_SAMPLE_THRESHOLD,
  MOOD_TIER_COLORS,
  MOOD_TIER_LABELS,
  WEEKDAY_ORDER_MON_FIRST,
} from "../../../shared/constants.js";
import {
  computeDailyMoodAverage,
  computePearsonCorrelation,
} from "../../../shared/moodMath.js";
import { parseJournalDateReferences } from "../../../shared/journalDateRefs.js";
import type {
  ActivityStatRecord,
  BulletType,
  CalendarDayCell,
  CarriedExplorerFilters,
  CorrelationCell,
  CorrelationMatrix,
  CorrelationVariable,
  DashboardMeta,
  DashboardQuery,
  DashboardResponse,
  DashboardSummary,
  DateRangePreset,
  FilterOptions,
  JournalReferenceArc,
  JournalReferenceDayBar,
  JournalReferenceGraph,
  MoodDistribution,
  MoodLabelBreakdown,
  MoodMode,
  MoodScore,
  MoodTierBreakdown,
  ScaleFilterClause,
  ScaleSparklinePoint,
  ScaleStatRecord,
  TrendGranularity,
  TrendPoint,
  WeekdayProfilePoint,
} from "../../../shared/types.js";
import {
  getDateBounds,
  listAllEntryDates,
  loadDashboardEntries,
  resolveCarriedFilterDates,
  type DashboardEntryRow,
} from "../repositories/entriesRepository.js";
import { getLatestImportRun } from "../repositories/importsRepository.js";
import { listTimelineMarkers } from "../repositories/eventsRepository.js";

const DAY_MS = 86_400_000;
const MONTH_SHORT_NAMES = [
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

const WEEKDAY_SHORT_MON_FIRST = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
] as const;

const PRESET_DAYS: Partial<Record<DateRangePreset, number>> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
  "365d": 365,
};

function roundTo(val: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

function roundOrNull(val: number | null, decimals = 3): number | null {
  return val === null || !Number.isFinite(val) ? null : roundTo(val, decimals);
}

function meanOf(values: readonly number[]): number | null {
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += v;
      count += 1;
    }
  }
  return count === 0 ? null : sum / count;
}

function parseIsoDateUtcMs(isoDate: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const dt = Date.UTC(year, month - 1, day);
  return Number.isFinite(dt) ? dt : null;
}

function formatUtcMsAsIsoDate(ms: number): string {
  const dt = new Date(ms);
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysIso(isoDate: string, deltaDays: number): string {
  const ms = parseIsoDateUtcMs(isoDate);
  if (ms === null) return isoDate;
  return formatUtcMsAsIsoDate(ms + deltaDays * DAY_MS);
}

function diffDaysInclusive(dateFrom: string, dateTo: string): number {
  const start = parseIsoDateUtcMs(dateFrom);
  const end = parseIsoDateUtcMs(dateTo);
  if (start === null || end === null || end < start) return 0;
  return Math.round((end - start) / DAY_MS) + 1;
}

function getTodayIsoInTz(now: Date, tzOffsetMinutes?: number): string {
  // JavaScript's Date.prototype.getTimezoneOffset returns (UTC - local) in minutes.
  const offsetMin =
    tzOffsetMinutes !== undefined && Number.isFinite(tzOffsetMinutes)
      ? Math.max(-840, Math.min(840, tzOffsetMinutes))
      : 0;
  const localMs = now.getTime() - offsetMin * 60_000;
  return formatUtcMsAsIsoDate(localMs);
}

function getIsoWeekStartMonday(isoDate: string): string {
  const ms = parseIsoDateUtcMs(isoDate);
  if (ms === null) return isoDate;
  const dt = new Date(ms);
  const utcDay = dt.getUTCDay(); // 0=Sun, 1=Mon..6=Sat
  const offsetFromMon = utcDay === 0 ? -6 : 1 - utcDay;
  return formatUtcMsAsIsoDate(ms + offsetFromMon * DAY_MS);
}

function formatShortDateLabel(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) return isoDate;
  const monthIdx = Number.parseInt(match[2], 10) - 1;
  const day = Number.parseInt(match[3], 10);
  const monthName = MONTH_SHORT_NAMES[monthIdx] ?? match[2];
  return `${monthName} ${day}`;
}

function formatMonthLabel(yearMonth: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(yearMonth);
  if (!match) return yearMonth;
  const monthIdx = Number.parseInt(match[2], 10) - 1;
  const monthName = MONTH_SHORT_NAMES[monthIdx] ?? match[2];
  return `${monthName} ${match[1]}`;
}

function getMonFirstDayIndex(isoDate: string): number {
  const ms = parseIsoDateUtcMs(isoDate);
  if (ms === null) return 0;
  const utcDay = new Date(ms).getUTCDay(); // 0=Sun..6=Sat
  return utcDay === 0 ? 6 : utcDay - 1; // 0=Mon..6=Sun
}

// ---------------------------------------------------------------------------
// Streaks (Full DB)
// ---------------------------------------------------------------------------

export function computeStreaks(
  sortedUniqueDates: readonly string[],
  anchorTodayIso: string,
): { currentStreak: number; longestStreak: number } {
  if (sortedUniqueDates.length === 0) {
    return { currentStreak: 0, longestStreak: 0 };
  }

  let longestStreak = 1;
  let running = 1;

  for (let i = 1; i < sortedUniqueDates.length; i += 1) {
    const prevMs = parseIsoDateUtcMs(sortedUniqueDates[i - 1]);
    const currMs = parseIsoDateUtcMs(sortedUniqueDates[i]);
    if (prevMs !== null && currMs !== null && currMs - prevMs === DAY_MS) {
      running += 1;
      if (running > longestStreak) {
        longestStreak = running;
      }
    } else if (prevMs !== currMs) {
      running = 1;
    }
  }

  const dateSet = new Set(sortedUniqueDates);
  const yesterdayIso = addDaysIso(anchorTodayIso, -1);

  let cursorIso: string | null = null;
  if (dateSet.has(anchorTodayIso)) {
    cursorIso = anchorTodayIso;
  } else if (dateSet.has(yesterdayIso)) {
    cursorIso = yesterdayIso;
  }

  let currentStreak = 0;
  while (cursorIso && dateSet.has(cursorIso)) {
    currentStreak += 1;
    cursorIso = addDaysIso(cursorIso, -1);
  }

  return { currentStreak, longestStreak };
}

// ---------------------------------------------------------------------------
// Date Range Resolution
// ---------------------------------------------------------------------------

interface ResolvedDateWindow {
  range: DateRangePreset;
  dateFrom: string | null;
  dateTo: string | null;
  previousDateFrom: string | null;
  previousDateTo: string | null;
}

function resolveDateWindow(
  query: DashboardQuery,
  minDate: string | null,
  maxDate: string | null,
  todayIso: string,
): ResolvedDateWindow {
  if (query.singleDate && /^\d{4}-\d{2}-\d{2}$/.test(query.singleDate)) {
    return {
      range: "custom",
      dateFrom: query.singleDate,
      dateTo: query.singleDate,
      previousDateFrom: null,
      previousDateTo: null,
    };
  }

  const range: DateRangePreset = query.range ?? "all";

  if (range === "all") {
    return {
      range,
      dateFrom: minDate,
      dateTo: maxDate,
      previousDateFrom: null,
      previousDateTo: null,
    };
  }

  if (range === "custom") {
    const dateFrom = query.dateFrom ?? minDate;
    const dateTo = query.dateTo ?? maxDate;
    if (dateFrom && dateTo && dateFrom <= dateTo) {
      const span = diffDaysInclusive(dateFrom, dateTo);
      const prevEnd = addDaysIso(dateFrom, -1);
      const prevStart = addDaysIso(prevEnd, -(span - 1));
      return {
        range,
        dateFrom,
        dateTo,
        previousDateFrom: prevStart,
        previousDateTo: prevEnd,
      };
    }
    return {
      range,
      dateFrom,
      dateTo,
      previousDateFrom: null,
      previousDateTo: null,
    };
  }

  // Preset windows (7d, 30d, 90d, 365d): anchor to latest logged date when
  // available so presets always surface data on historical or demo exports.
  const days = PRESET_DAYS[range] ?? 30;
  const anchorEnd = maxDate ?? todayIso;
  const dateFrom = addDaysIso(anchorEnd, -(days - 1));
  const prevEnd = addDaysIso(dateFrom, -1);
  const prevStart = addDaysIso(prevEnd, -(days - 1));

  return {
    range,
    dateFrom,
    dateTo: anchorEnd,
    previousDateFrom: prevStart,
    previousDateTo: prevEnd,
  };
}

// ---------------------------------------------------------------------------
// Entry Filtering
// ---------------------------------------------------------------------------

function matchesFacetFilters(
  entry: DashboardEntryRow,
  query: DashboardQuery,
): boolean {
  if (query.moodScore !== undefined && entry.moodScore !== query.moodScore) {
    return false;
  }

  if (query.moodName && query.moodName.trim().length > 0) {
    if (entry.moodName.toLowerCase() !== query.moodName.trim().toLowerCase()) {
      return false;
    }
  }

  if (query.activityIds && query.activityIds.length > 0) {
    const wanted = new Set(query.activityIds);
    const hasMatch = entry.activities.some((a) => wanted.has(a.id));
    if (!hasMatch) {
      return false;
    }
  }

  if (query.scaleFilters && query.scaleFilters.length > 0) {
    for (const clause of query.scaleFilters) {
      if (!matchesScaleClause(entry, clause)) {
        return false;
      }
    }
  }

  return true;
}

function matchesScaleClause(
  entry: DashboardEntryRow,
  clause: ScaleFilterClause,
): boolean {
  const target = clause.scaleName.trim().toLowerCase();
  if (!target) return true;
  const reading = entry.scales.find((s) => s.name.toLowerCase() === target);
  if (!reading) return false;
  if (clause.min !== undefined && Number.isFinite(clause.min)) {
    if (reading.value < clause.min) return false;
  }
  if (clause.max !== undefined && Number.isFinite(clause.max)) {
    if (reading.value > clause.max) return false;
  }
  return true;
}

function getActiveMood(entry: DashboardEntryRow, moodMode: MoodMode): number {
  return moodMode === "raw" ? entry.rawMood : entry.adjustedMood;
}

// ---------------------------------------------------------------------------
// Filter Options (Full DB)
// ---------------------------------------------------------------------------

function buildFilterOptions(
  db: DatabaseSync,
  minDate: string | null,
  maxDate: string | null,
): { filterOptions: FilterOptions; unmappedMoodCount: number } {
  const moodRows = db
    .prepare(
      `SELECT
         m.id,
         m.name,
         m.score,
         m.color_hex,
         m.is_mapped,
         COUNT(je.id) AS cnt
       FROM moods m
       LEFT JOIN journal_entries je ON je.mood_id = m.id
       GROUP BY m.id
       ORDER BY m.score DESC, cnt DESC, m.name ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    score: number;
    color_hex: string | null;
    is_mapped: number;
    cnt: number;
  }>;

  const activityRows = db
    .prepare(
      `SELECT
         a.id,
         a.name,
         a.mood_offset,
         COUNT(ja.journal_id) AS cnt
       FROM activities a
       LEFT JOIN journal_activities ja ON ja.activity_id = a.id
       GROUP BY a.id
       HAVING cnt > 0
       ORDER BY cnt DESC, a.name ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    mood_offset: number;
    cnt: number;
  }>;

  const scaleRows = db
    .prepare(
      `SELECT
         s.id,
         s.name,
         s.default_max,
         s.unit,
         COUNT(js.journal_id) AS cnt
       FROM scales s
       LEFT JOIN journal_scales js ON js.scale_id = s.id
       GROUP BY s.id
       HAVING cnt > 0
       ORDER BY s.name ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    default_max: number;
    unit: string;
    cnt: number;
  }>;

  let unmappedMoodCount = 0;
  const moods = moodRows.map((row) => {
    const rawScore = Number(row.score);
    const score: MoodScore =
      rawScore <= 1 ? 1 : rawScore === 2 ? 2 : rawScore === 3 ? 3 : rawScore === 4 ? 4 : 5;
    const isMapped = Number(row.is_mapped) === 1;
    if (!isMapped) {
      unmappedMoodCount += 1;
    }
    return {
      id: Number(row.id),
      name: row.name,
      score,
      colorHex: row.color_hex ?? MOOD_TIER_COLORS[score],
      isMapped,
      count: Number(row.cnt),
    };
  });

  return {
    unmappedMoodCount,
    filterOptions: {
      moods,
      activities: activityRows.map((row) => ({
        id: Number(row.id),
        name: row.name,
        moodOffset: Number(row.mood_offset),
        count: Number(row.cnt),
      })),
      scales: scaleRows.map((row) => ({
        id: Number(row.id),
        name: row.name,
        defaultMax: Number(row.default_max),
        unit: row.unit ?? "",
        count: Number(row.cnt),
      })),
      dateBounds: { minDate, maxDate },
    },
  };
}

// ---------------------------------------------------------------------------
// Summary, Trends, Distributions, Calendar, Weekday, Lift, Scales, Matrix
// ---------------------------------------------------------------------------

function buildMoodDistribution(
  entries: readonly DashboardEntryRow[],
): MoodDistribution {
  const total = entries.length;
  const tierCounts = new Map<MoodScore, number>([
    [5, 0],
    [4, 0],
    [3, 0],
    [2, 0],
    [1, 0],
  ]);

  const labelCounts = new Map<
    number,
    {
      moodId: number;
      name: string;
      score: MoodScore;
      colorHex: string;
      isMapped: boolean;
      count: number;
    }
  >();

  for (const e of entries) {
    tierCounts.set(e.moodScore, (tierCounts.get(e.moodScore) ?? 0) + 1);
    let label = labelCounts.get(e.moodId);
    if (!label) {
      label = {
        moodId: e.moodId,
        name: e.moodName,
        score: e.moodScore,
        colorHex: e.moodColorHex,
        isMapped: e.moodIsMapped,
        count: 0,
      };
      labelCounts.set(e.moodId, label);
    }
    label.count += 1;
  }

  const tiers: MoodTierBreakdown[] = ([5, 4, 3, 2, 1] as const).map(
    (score) => {
      const count = tierCounts.get(score) ?? 0;
      return {
        score,
        label: MOOD_TIER_LABELS[score],
        colorHex: MOOD_TIER_COLORS[score],
        count,
        pct: total > 0 ? roundTo((count / total) * 100, 1) : 0,
      };
    },
  );

  const labels: MoodLabelBreakdown[] = [...labelCounts.values()]
    .map((item) => ({
      ...item,
      pct: total > 0 ? roundTo((item.count / total) * 100, 1) : 0,
    }))
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    });

  return { totalEntries: total, tiers, labels };
}

function buildTrends(
  entries: readonly DashboardEntryRow[],
  granularity: TrendGranularity,
  moodMode: MoodMode,
): TrendPoint[] {
  interface Bucket {
    bucketKey: string;
    label: string;
    startDate: string;
    endDate: string;
    dates: Set<string>;
    rawMoods: number[];
    adjMoods: number[];
    meaningfulValues: number[];
    wordCountValues: number[];
    scales: Map<string, { sum: number; maxSum: number; count: number }>;
  }

  const buckets = new Map<string, Bucket>();

  for (const e of entries) {
    let key: string;
    let label: string;
    if (granularity === "week") {
      key = getIsoWeekStartMonday(e.entryDate);
      label = `Wk ${formatShortDateLabel(key)}`;
    } else if (granularity === "month") {
      key = e.entryDate.slice(0, 7);
      label = formatMonthLabel(key);
    } else {
      key = e.entryDate;
      label = formatShortDateLabel(key);
    }

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        bucketKey: key,
        label,
        startDate: e.entryDate,
        endDate: e.entryDate,
        dates: new Set<string>(),
        rawMoods: [],
        adjMoods: [],
        meaningfulValues: [],
        wordCountValues: [],
        scales: new Map(),
      };
      buckets.set(key, bucket);
    }

    if (e.entryDate < bucket.startDate) bucket.startDate = e.entryDate;
    if (e.entryDate > bucket.endDate) bucket.endDate = e.entryDate;
    bucket.dates.add(e.entryDate);
    bucket.rawMoods.push(e.rawMood);
    bucket.adjMoods.push(e.adjustedMood);
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      bucket.meaningfulValues.push(e.meaningfulness);
    }
    if (
      e.isMainJournal &&
      e.wordCount !== null &&
      Number.isFinite(e.wordCount) &&
      e.wordCount > 0
    ) {
      bucket.wordCountValues.push(e.wordCount);
    }

    for (const s of e.scales) {
      let sb = bucket.scales.get(s.name);
      if (!sb) {
        sb = { sum: 0, maxSum: 0, count: 0 };
        bucket.scales.set(s.name, sb);
      }
      sb.sum += s.value;
      sb.maxSum += s.maxValue;
      sb.count += 1;
    }
  }

  return [...buckets.values()]
    .sort((a, b) => a.bucketKey.localeCompare(b.bucketKey))
    .map((bucket) => {
      const avgMoodRaw = computeDailyMoodAverage(bucket.rawMoods);
      const avgMoodAdjusted = computeDailyMoodAverage(bucket.adjMoods);
      const avgMood = moodMode === "raw" ? avgMoodRaw : avgMoodAdjusted;
      const avgMeaningfulness = meanOf(bucket.meaningfulValues);

      const scalesOut: TrendPoint["scales"] = {};
      for (const [name, sb] of bucket.scales.entries()) {
        if (sb.count === 0) continue;
        const avgValue = sb.sum / sb.count;
        const maxValue = sb.maxSum / sb.count;
        const normalizedPct =
          maxValue > 0 ? Math.min(100, Math.max(0, (avgValue / maxValue) * 100)) : 0;
        scalesOut[name] = {
          avgValue: roundTo(avgValue, 2),
          maxValue: roundTo(maxValue, 2),
          normalizedPct: roundTo(normalizedPct, 1),
          count: sb.count,
        };
      }

      return {
        bucketKey: bucket.bucketKey,
        label: bucket.label,
        startDate: bucket.startDate,
        endDate: bucket.endDate,
        entryCount: bucket.rawMoods.length,
        dayCount: bucket.dates.size,
        avgMood: roundOrNull(avgMood, 3),
        avgMoodRaw: roundOrNull(avgMoodRaw, 3),
        avgMoodAdjusted: roundOrNull(avgMoodAdjusted, 3),
        avgMeaningfulness: roundOrNull(avgMeaningfulness, 1),
        avgWordCount: roundOrNull(meanOf(bucket.wordCountValues), 1),
        totalWordCount:
          bucket.wordCountValues.length > 0
            ? bucket.wordCountValues.reduce((s, v) => s + v, 0)
            : null,
        scales: scalesOut,
      };
    });
}

function buildCalendar(
  entries: readonly DashboardEntryRow[],
  moodMode: MoodMode,
): CalendarDayCell[] {
  const byDate = new Map<
    string,
    {
      weekday: string;
      rawMoods: number[];
      adjMoods: number[];
      meaningful: number[];
      wordCount: number | null;
    }
  >();

  for (const e of entries) {
    let day = byDate.get(e.entryDate);
    if (!day) {
      day = {
        weekday: e.weekday,
        rawMoods: [],
        adjMoods: [],
        meaningful: [],
        wordCount: null,
      };
      byDate.set(e.entryDate, day);
    }
    day.rawMoods.push(e.rawMood);
    day.adjMoods.push(e.adjustedMood);
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      day.meaningful.push(e.meaningfulness);
    }
    if (
      e.isMainJournal &&
      e.wordCount !== null &&
      Number.isFinite(e.wordCount) &&
      e.wordCount > 0
    ) {
      day.wordCount = e.wordCount;
    }
  }

  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, day]) => {
      const rawDailyMood = computeDailyMoodAverage(day.rawMoods);
      const adjustedDailyMood = computeDailyMoodAverage(day.adjMoods);
      const activeMood = moodMode === "raw" ? rawDailyMood : adjustedDailyMood;
      return {
        date,
        weekday: day.weekday,
        entryCount: day.rawMoods.length,
        rawDailyMood: roundOrNull(rawDailyMood, 3),
        adjustedDailyMood: roundOrNull(adjustedDailyMood, 3),
        activeMood: roundOrNull(activeMood, 3),
        avgMeaningfulness: roundOrNull(meanOf(day.meaningful), 1),
        wordCount: day.wordCount,
      };
    });
}

function buildWeekdayProfile(
  entries: readonly DashboardEntryRow[],
  moodMode: MoodMode,
): WeekdayProfilePoint[] {
  const buckets = WEEKDAY_ORDER_MON_FIRST.map((weekday, idx) => ({
    weekday,
    shortLabel: WEEKDAY_SHORT_MON_FIRST[idx],
    dayIndex: idx,
    dates: new Set<string>(),
    moods: [] as number[],
    meaningful: [] as number[],
  }));

  for (const e of entries) {
    const idx = getMonFirstDayIndex(e.entryDate);
    const bucket = buckets[idx];
    if (!bucket) continue;
    bucket.dates.add(e.entryDate);
    bucket.moods.push(getActiveMood(e, moodMode));
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      bucket.meaningful.push(e.meaningfulness);
    }
  }

  return buckets.map((b) => ({
    weekday: b.weekday,
    shortLabel: b.shortLabel,
    dayIndex: b.dayIndex,
    entryCount: b.moods.length,
    dayCount: b.dates.size,
    avgMood: roundOrNull(computeDailyMoodAverage(b.moods), 3),
    avgMeaningfulness: roundOrNull(meanOf(b.meaningful), 1),
  }));
}

function buildActivityStats(
  entries: readonly DashboardEntryRow[],
  moodMode: MoodMode,
  minSample: number,
): ActivityStatRecord[] {
  if (entries.length === 0) return [];

  const totalMoodSum = entries.reduce(
    (sum, e) => sum + getActiveMood(e, moodMode),
    0,
  );
  const totalEntryCount = entries.length;

  let totalMeaningSum = 0;
  let totalMeaningCount = 0;
  for (const e of entries) {
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      totalMeaningSum += e.meaningfulness;
      totalMeaningCount += 1;
    }
  }

  const map = new Map<
    number,
    {
      id: number;
      name: string;
      moodOffset: number;
      count: number;
      dates: Set<string>;
      moodSum: number;
      meaningSum: number;
      meaningCount: number;
    }
  >();

  for (const e of entries) {
    const moodVal = getActiveMood(e, moodMode);
    for (const a of e.activities) {
      let item = map.get(a.id);
      if (!item) {
        item = {
          id: a.id,
          name: a.name,
          moodOffset: a.moodOffset,
          count: 0,
          dates: new Set(),
          moodSum: 0,
          meaningSum: 0,
          meaningCount: 0,
        };
        map.set(a.id, item);
      }
      item.count += 1;
      item.dates.add(e.entryDate);
      item.moodSum += moodVal;
      if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
        item.meaningSum += e.meaningfulness;
        item.meaningCount += 1;
      }
    }
  }

  const results: ActivityStatRecord[] = [];
  for (const item of map.values()) {
    if (item.count < minSample) continue;
    const avgMoodWith = item.moodSum / item.count;
    const withoutCount = totalEntryCount - item.count;
    const avgMoodWithout =
      withoutCount > 0 ? (totalMoodSum - item.moodSum) / withoutCount : null;
    const moodLift =
      avgMoodWithout !== null ? avgMoodWith - avgMoodWithout : null;

    const avgMeaningWith =
      item.meaningCount > 0 ? item.meaningSum / item.meaningCount : null;
    const withoutMeaningCount = totalMeaningCount - item.meaningCount;
    const avgMeaningWithout =
      withoutMeaningCount > 0
        ? (totalMeaningSum - item.meaningSum) / withoutMeaningCount
        : null;
    const meaningfulnessDelta =
      avgMeaningWith !== null && avgMeaningWithout !== null
        ? avgMeaningWith - avgMeaningWithout
        : null;

    results.push({
      id: item.id,
      name: item.name,
      moodOffset: item.moodOffset,
      count: item.count,
      dayCount: item.dates.size,
      avgMoodWith: roundTo(avgMoodWith, 3),
      avgMoodWithout: roundOrNull(avgMoodWithout, 3),
      moodLift: roundOrNull(moodLift, 3),
      avgMeaningfulnessWith: roundOrNull(avgMeaningWith, 1),
      meaningfulnessDelta: roundOrNull(meaningfulnessDelta, 1),
    });
  }

  results.sort((a, b) => {
    const liftA = a.moodLift ?? -Infinity;
    const liftB = b.moodLift ?? -Infinity;
    if (liftB !== liftA) return liftB - liftA;
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name);
  });

  return results;
}

function buildScaleStats(
  entries: readonly DashboardEntryRow[],
): ScaleStatRecord[] {
  interface ScaleAcc {
    id: number;
    name: string;
    defaultMax: number;
    unit: string;
    values: number[];
    dist: Map<number, number>;
    byDate: Map<string, { sum: number; maxSum: number; count: number }>;
  }

  const scales = new Map<string, ScaleAcc>();

  for (const e of entries) {
    for (const s of e.scales) {
      let acc = scales.get(s.name);
      if (!acc) {
        acc = {
          id: s.scaleId,
          name: s.name,
          defaultMax: s.maxValue,
          unit: s.unit,
          values: [],
          dist: new Map(),
          byDate: new Map(),
        };
        scales.set(s.name, acc);
      }
      if (s.maxValue > acc.defaultMax) {
        acc.defaultMax = s.maxValue;
      }
      acc.values.push(s.value);
      const bucketVal = Math.round(s.value * 10) / 10;
      acc.dist.set(bucketVal, (acc.dist.get(bucketVal) ?? 0) + 1);

      let dayAcc = acc.byDate.get(e.entryDate);
      if (!dayAcc) {
        dayAcc = { sum: 0, maxSum: 0, count: 0 };
        acc.byDate.set(e.entryDate, dayAcc);
      }
      dayAcc.sum += s.value;
      dayAcc.maxSum += s.maxValue;
      dayAcc.count += 1;
    }
  }

  return [...scales.values()]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((acc) => {
      const count = acc.values.length;
      const avgValue = meanOf(acc.values);
      const minValue = count > 0 ? Math.min(...acc.values) : null;
      const maxValue = count > 0 ? Math.max(...acc.values) : null;

      const distribution = [...acc.dist.entries()]
        .sort(([a], [b]) => a - b)
        .map(([val, cnt]) => ({
          bucket: String(val),
          value: val,
          count: cnt,
        }));

      const sparkline: ScaleSparklinePoint[] = [...acc.byDate.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, dayAcc]) => {
          const v = dayAcc.sum / dayAcc.count;
          const m = dayAcc.maxSum / dayAcc.count;
          const pct = m > 0 ? Math.min(100, Math.max(0, (v / m) * 100)) : 0;
          return {
            date,
            value: roundTo(v, 2),
            maxValue: roundTo(m, 2),
            normalizedPct: roundTo(pct, 1),
          };
        });

      return {
        id: acc.id,
        name: acc.name,
        defaultMax: acc.defaultMax,
        unit: acc.unit,
        count,
        avgValue: roundOrNull(avgValue, 2),
        minValue: roundOrNull(minValue, 2),
        maxValue: roundOrNull(maxValue, 2),
        distribution,
        sparkline,
      };
    });
}

function buildCorrelationMatrix(
  entries: readonly DashboardEntryRow[],
  moodMode: MoodMode,
  scaleStats: readonly ScaleStatRecord[],
): CorrelationMatrix {
  const variables: CorrelationVariable[] = [
    { key: "mood", label: "Mood", kind: "mood" },
    { key: "meaningfulness", label: "Meaningfulness", kind: "metric" },
    { key: "wordCount", label: "Words", kind: "metric" },
    ...scaleStats.map((s) => ({
      key: `scale:${s.name}`,
      label: s.name,
      kind: "scale" as const,
    })),
  ];

  // Aggregate daily averages so correlations compare aligned calendar days
  const dailyMap = new Map<
    string,
    {
      moods: number[];
      meaningful: number[];
      wordCounts: number[];
      scales: Map<string, number[]>;
    }
  >();

  for (const e of entries) {
    let day = dailyMap.get(e.entryDate);
    if (!day) {
      day = { moods: [], meaningful: [], wordCounts: [], scales: new Map() };
      dailyMap.set(e.entryDate, day);
    }
    day.moods.push(getActiveMood(e, moodMode));
    if (e.meaningfulness !== null && Number.isFinite(e.meaningfulness)) {
      day.meaningful.push(e.meaningfulness);
    }
    if (
      e.isMainJournal &&
      e.wordCount !== null &&
      Number.isFinite(e.wordCount) &&
      e.wordCount > 0
    ) {
      day.wordCounts.push(e.wordCount);
    }
    for (const s of e.scales) {
      let arr = day.scales.get(s.name);
      if (!arr) {
        arr = [];
        day.scales.set(s.name, arr);
      }
      arr.push(s.value);
    }
  }

  const dailyVectors = new Map<string, Array<number | null>>();
  for (const v of variables) {
    dailyVectors.set(v.key, []);
  }

  const sortedDates = [...dailyMap.keys()].sort((a, b) => a.localeCompare(b));
  for (const date of sortedDates) {
    const day = dailyMap.get(date)!;
    dailyVectors.get("mood")!.push(computeDailyMoodAverage(day.moods));
    dailyVectors.get("meaningfulness")!.push(meanOf(day.meaningful));
    dailyVectors.get("wordCount")!.push(meanOf(day.wordCounts));
    for (const s of scaleStats) {
      const arr = day.scales.get(s.name);
      dailyVectors.get(`scale:${s.name}`)!.push(arr ? meanOf(arr) : null);
    }
  }

  const cells: CorrelationCell[] = [];
  for (const rowVar of variables) {
    const rowVec = dailyVectors.get(rowVar.key) ?? [];
    for (const colVar of variables) {
      const colVec = dailyVectors.get(colVar.key) ?? [];
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < sortedDates.length; i += 1) {
        const x = rowVec[i];
        const y = colVec[i];
        if (x !== null && x !== undefined && y !== null && y !== undefined) {
          xs.push(x);
          ys.push(y);
        }
      }

      if (rowVar.key === colVar.key) {
        const n = xs.length;
        cells.push({
          rowKey: rowVar.key,
          colKey: colVar.key,
          r: n >= 1 ? 1 : null,
          n,
          lowConfidence: n < LOW_CORRELATION_SAMPLE_THRESHOLD,
        });
      } else {
        const { r, n } = computePearsonCorrelation(xs, ys);
        cells.push({
          rowKey: rowVar.key,
          colKey: colVar.key,
          r: roundOrNull(r, 3),
          n,
          lowConfidence: n < LOW_CORRELATION_SAMPLE_THRESHOLD,
        });
      }
    }
  }

  return { variables, cells };
}

function extractRefSnippet(
  text: string,
  refStart: number,
  refEnd: number,
  maxLen = 115,
): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const center = Math.floor((refStart + refEnd) / 2);
  let start = Math.max(0, center - Math.floor(maxLen / 2));
  let end = Math.min(text.length, start + maxLen);
  if (end - start < maxLen) {
    start = Math.max(0, end - maxLen);
  }
  if (start > 0) {
    const spaceAfter = text.indexOf(" ", start);
    if (spaceAfter > start && spaceAfter < refStart) {
      start = spaceAfter + 1;
    }
  }
  if (end < text.length) {
    const spaceBefore = text.lastIndexOf(" ", end);
    if (spaceBefore > refEnd && spaceBefore < end) {
      end = spaceBefore;
    }
  }
  const slice = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${slice}${end < text.length ? "…" : ""}`;
}

function buildJournalReferenceGraph(
  db: DatabaseSync,
  bounds: { minDate: string | null; maxDate: string | null },
  allDates: readonly string[],
  uniqueFilteredDates: ReadonlySet<string>,
  hasActiveFilter: boolean,
): JournalReferenceGraph {
  const wordRows = db
    .prepare(
      `SELECT entry_date, COALESCE(MAX(word_count), 0) AS word_count
       FROM journal_entries
       WHERE is_main_journal = 1
       GROUP BY entry_date
       ORDER BY entry_date ASC`,
    )
    .all() as Array<{ entry_date: string; word_count: number }>;

  const wordsByDate = new Map<string, number>();
  for (const r of wordRows) {
    wordsByDate.set(r.entry_date, Math.max(0, Number(r.word_count) || 0));
  }

  const bulletRows = db
    .prepare(
      `SELECT bp.text, bp.bullet_type, je.entry_date
       FROM bullet_points bp
       JOIN journal_entries je ON je.id = bp.journal_id
       WHERE bp.bullet_type != 'accomplishment'
         AND LOWER(bp.text) LIKE '%journal%'
       ORDER BY je.entry_date ASC, bp.id ASC`,
    )
    .all() as Array<{ text: string; bullet_type: string; entry_date: string }>;

  const edgeMap = new Map<string, JournalReferenceArc>();
  const targetCounts = new Map<string, number>();
  let graphMinDate = bounds.minDate;
  let graphMaxDate = bounds.maxDate;
  let longestSpanDays = 0;

  for (const row of bulletRows) {
    const refs = parseJournalDateReferences(row.text, row.entry_date);
    for (const ref of refs) {
      if (ref.isoDate === row.entry_date) continue; // skip same-day self-refs

      const sourceDate = row.entry_date;
      const targetDate = ref.isoDate;
      const edgeKey = `${sourceDate}->${targetDate}`;
      if (edgeMap.has(edgeKey)) continue;

      const spanDays = Math.abs(
        Math.round((Date.parse(sourceDate) - Date.parse(targetDate)) / 86_400_000),
      );
      if (spanDays === 0) continue;

      const snippet = extractRefSnippet(row.text, ref.start, ref.end);
      const inFilter = !hasActiveFilter || uniqueFilteredDates.has(sourceDate);
      edgeMap.set(edgeKey, {
        id: edgeKey,
        sourceDate,
        targetDate,
        bulletType: row.bullet_type as BulletType,
        spanDays,
        snippet,
        inFilter,
      });

      targetCounts.set(targetDate, (targetCounts.get(targetDate) ?? 0) + 1);
      if (spanDays > longestSpanDays) longestSpanDays = spanDays;
      if (!graphMinDate || targetDate < graphMinDate) graphMinDate = targetDate;
      if (!graphMaxDate || targetDate > graphMaxDate) graphMaxDate = targetDate;
      if (!graphMinDate || sourceDate < graphMinDate) graphMinDate = sourceDate;
      if (!graphMaxDate || sourceDate > graphMaxDate) graphMaxDate = sourceDate;
    }
  }

  let mostReferencedDate: { date: string; count: number } | null = null;
  for (const [date, count] of targetCounts.entries()) {
    if (
      !mostReferencedDate ||
      count > mostReferencedDate.count ||
      (count === mostReferencedDate.count && date > mostReferencedDate.date)
    ) {
      mostReferencedDate = { date, count };
    }
  }

  const days: JournalReferenceDayBar[] = allDates.map((date) => ({
    date,
    wordCount: wordsByDate.get(date) ?? 0,
    inFilter: !hasActiveFilter || uniqueFilteredDates.has(date),
  }));

  const arcs = [...edgeMap.values()].sort(
    (a, b) => b.spanDays - a.spanDays || a.sourceDate.localeCompare(b.sourceDate),
  );

  return {
    minDate: graphMinDate,
    maxDate: graphMaxDate,
    totalCallbacks: arcs.length,
    longestSpanDays,
    mostReferencedDate,
    arcs,
    days,
  };
}

// ---------------------------------------------------------------------------
// Public Entry Point
// ---------------------------------------------------------------------------

export function buildDashboardResponse(
  db: DatabaseSync,
  query: DashboardQuery = {},
  now: Date = new Date(),
): DashboardResponse {
  const moodMode: MoodMode = query.moodMode === "raw" ? "raw" : "adjusted";
  const granularity: TrendGranularity =
    query.granularity === "week" || query.granularity === "month"
      ? query.granularity
      : "day";
  const minSample = Math.max(
    1,
    Math.floor(
      query.minSample !== undefined && Number.isFinite(query.minSample)
        ? query.minSample
        : DEFAULT_MIN_SAMPLE,
    ),
  );

  const bounds = getDateBounds(db);
  const allDates = listAllEntryDates(db);
  const todayIso = getTodayIsoInTz(now, query.tzOffsetMinutes);
  const { currentStreak, longestStreak } = computeStreaks(allDates, todayIso);

  const window = resolveDateWindow(
    query,
    bounds.minDate,
    bounds.maxDate,
    todayIso,
  );

  // Normalize optional carried-over Explorer filters (day-level matching)
  const carriedRawQ = (query.q ?? "").trim();
  const carriedBulletTypes =
    query.bulletTypes && query.bulletTypes.length > 0
      ? query.bulletTypes
      : undefined;
  const carriedScaleName = (query.scaleName ?? "").trim() || undefined;
  const carriedScaleMin =
    carriedScaleName &&
    query.scaleMin !== undefined &&
    Number.isFinite(query.scaleMin)
      ? query.scaleMin
      : undefined;
  const carriedScaleMax =
    carriedScaleName &&
    query.scaleMax !== undefined &&
    Number.isFinite(query.scaleMax)
      ? query.scaleMax
      : undefined;
  const carriedSingleDate =
    query.singleDate && /^\d{4}-\d{2}-\d{2}$/.test(query.singleDate)
      ? query.singleDate
      : undefined;

  const hasCarried = Boolean(
    carriedRawQ ||
      carriedBulletTypes ||
      carriedScaleName ||
      carriedSingleDate,
  );
  const carriedFilters: CarriedExplorerFilters | null = hasCarried
    ? {
        ...(carriedRawQ ? { q: carriedRawQ } : {}),
        ...(carriedBulletTypes ? { bulletTypes: carriedBulletTypes } : {}),
        ...(carriedScaleName ? { scaleName: carriedScaleName } : {}),
        ...(carriedScaleMin !== undefined ? { scaleMin: carriedScaleMin } : {}),
        ...(carriedScaleMax !== undefined ? { scaleMax: carriedScaleMax } : {}),
        ...(carriedSingleDate ? { singleDate: carriedSingleDate } : {}),
      }
    : null;

  const allowedDates = carriedFilters
    ? resolveCarriedFilterDates(db, carriedFilters)
    : null;

  const rawEntries = loadDashboardEntries(db, {
    dateFrom: window.dateFrom ?? undefined,
    dateTo: window.dateTo ?? undefined,
    allowedDates,
  });
  const filteredEntries = rawEntries.filter((e) =>
    matchesFacetFilters(e, query),
  );

  // Previous period for delta calculation
  let prevAvgMood: number | null = null;
  let prevAvgMeaningfulness: number | null = null;
  let prevAvgWordCount: number | null = null;
  if (window.previousDateFrom && window.previousDateTo) {
    const prevRaw = loadDashboardEntries(db, {
      dateFrom: window.previousDateFrom,
      dateTo: window.previousDateTo,
      allowedDates,
    });
    const prevFiltered = prevRaw.filter((e) => matchesFacetFilters(e, query));
    if (prevFiltered.length > 0) {
      prevAvgMood = computeDailyMoodAverage(
        prevFiltered.map((e) => getActiveMood(e, moodMode)),
      );
      const prevMeaningVals = prevFiltered
        .map((e) => e.meaningfulness)
        .filter((v): v is number => v !== null && Number.isFinite(v));
      prevAvgMeaningfulness = meanOf(prevMeaningVals);
      const prevWordVals = prevFiltered
        .filter(
          (e) =>
            e.isMainJournal &&
            e.wordCount !== null &&
            Number.isFinite(e.wordCount) &&
            e.wordCount > 0,
        )
        .map((e) => e.wordCount as number);
      prevAvgWordCount = meanOf(prevWordVals);
    }
  }

  const uniqueFilteredDates = new Set(filteredEntries.map((e) => e.entryDate));
  const avgMoodRaw = computeDailyMoodAverage(
    filteredEntries.map((e) => e.rawMood),
  );
  const avgMoodAdjusted = computeDailyMoodAverage(
    filteredEntries.map((e) => e.adjustedMood),
  );
  const avgMood = moodMode === "raw" ? avgMoodRaw : avgMoodAdjusted;
  const avgMoodDelta =
    avgMood !== null && prevAvgMood !== null ? avgMood - prevAvgMood : null;

  const meaningVals = filteredEntries
    .map((e) => e.meaningfulness)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const avgMeaningfulness = meanOf(meaningVals);
  const meaningfulnessDelta =
    avgMeaningfulness !== null && prevAvgMeaningfulness !== null
      ? avgMeaningfulness - prevAvgMeaningfulness
      : null;

  const wordVals = filteredEntries
    .filter(
      (e) =>
        e.isMainJournal &&
        e.wordCount !== null &&
        Number.isFinite(e.wordCount) &&
        e.wordCount > 0,
    )
    .map((e) => e.wordCount as number);
  const avgWordCount = meanOf(wordVals);
  const wordCountDelta =
    avgWordCount !== null && prevAvgWordCount !== null
      ? avgWordCount - prevAvgWordCount
      : null;
  const totalWordCount = wordVals.reduce((sum, v) => sum + v, 0);
  const maxWordCount = wordVals.length > 0 ? Math.max(...wordVals) : null;
  const wordCountDays = wordVals.length;

  const moodDistribution = buildMoodDistribution(filteredEntries);
  const topLabel =
    [...moodDistribution.labels].sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      if (b.score !== a.score) return b.score - a.score;
      return a.name.localeCompare(b.name);
    })[0] ?? null;

  // Top activity by frequency within filtered entries
  const actCountMap = new Map<
    number,
    { id: number; name: string; count: number; moodSum: number }
  >();
  for (const e of filteredEntries) {
    const moodVal = getActiveMood(e, moodMode);
    for (const a of e.activities) {
      let item = actCountMap.get(a.id);
      if (!item) {
        item = { id: a.id, name: a.name, count: 0, moodSum: 0 };
        actCountMap.set(a.id, item);
      }
      item.count += 1;
      item.moodSum += moodVal;
    }
  }
  const topAct =
    [...actCountMap.values()].sort((a, b) => {
      if (b.count !== a.count) return b.count - a.count;
      return a.name.localeCompare(b.name);
    })[0] ?? null;

  const summary: DashboardSummary = {
    entryCount: filteredEntries.length,
    dayCount: uniqueFilteredDates.size,
    currentStreak,
    longestStreak,
    avgMood: roundOrNull(avgMood, 3),
    avgMoodRaw: roundOrNull(avgMoodRaw, 3),
    avgMoodAdjusted: roundOrNull(avgMoodAdjusted, 3),
    avgMoodDelta: roundOrNull(avgMoodDelta, 3),
    avgMeaningfulness: roundOrNull(avgMeaningfulness, 1),
    meaningfulnessDelta: roundOrNull(meaningfulnessDelta, 1),
    avgWordCount: roundOrNull(avgWordCount, 1),
    wordCountDelta: roundOrNull(wordCountDelta, 1),
    totalWordCount,
    maxWordCount,
    wordCountDays,
    topMood: topLabel
      ? {
          name: topLabel.name,
          score: topLabel.score,
          colorHex: topLabel.colorHex,
          count: topLabel.count,
          pct: topLabel.pct,
        }
      : null,
    topActivity: topAct
      ? {
          id: topAct.id,
          name: topAct.name,
          count: topAct.count,
          avgMood: roundOrNull(topAct.moodSum / topAct.count, 3),
        }
      : null,
  };

  const trends = buildTrends(filteredEntries, granularity, moodMode);
  const calendar = buildCalendar(filteredEntries, moodMode);
  const weekdayProfile = buildWeekdayProfile(filteredEntries, moodMode);
  const activityStats = buildActivityStats(filteredEntries, moodMode, minSample);
  const scaleStats = buildScaleStats(filteredEntries);
  const correlationMatrix = buildCorrelationMatrix(
    filteredEntries,
    moodMode,
    scaleStats,
  );
  const { filterOptions, unmappedMoodCount } = buildFilterOptions(
    db,
    bounds.minDate,
    bounds.maxDate,
  );
  const latestImport = getLatestImportRun(db);

  const meta: DashboardMeta = {
    mode: query.mode === "demo" ? "demo" : "live",
    range: window.range,
    dateFrom: window.dateFrom,
    dateTo: window.dateTo,
    previousDateFrom: window.previousDateFrom,
    previousDateTo: window.previousDateTo,
    granularity,
    moodMode,
    minSample,
    totalEntriesInDb: bounds.totalEntries,
    totalDaysInDb: bounds.totalDays,
    filteredEntryCount: filteredEntries.length,
    filteredDayCount: uniqueFilteredDates.size,
    lastImportAt: latestImport?.finishedAt ?? latestImport?.startedAt ?? null,
    unmappedMoodCount,
    carriedFilters,
  };

  const lifeEventMarkers = listTimelineMarkers(db, window.dateFrom, window.dateTo);

  const hasActiveFilter = Boolean(
    window.range !== "all" ||
      query.moodScore !== undefined ||
      (query.moodName && query.moodName.trim().length > 0) ||
      (query.activityIds && query.activityIds.length > 0) ||
      carriedFilters,
  );
  const journalReferences = buildJournalReferenceGraph(
    db,
    bounds,
    allDates,
    uniqueFilteredDates,
    hasActiveFilter,
  );

  return {
    meta,
    summary,
    trends,
    moodDistribution,
    calendar,
    weekdayProfile,
    activityStats,
    scaleStats,
    correlationMatrix,
    filterOptions,
    lifeEventMarkers,
    journalReferences,
  };
}
