/**
 * Phase 6 — Pure Quick Capture inline token parser.
 * Zero `node:*` imports so it runs identically on every keystroke in React,
 * inside the browser SQLite-WASM Web Worker, and in Node.
 */

import { TASK_WEEKDAYS } from "./constants.js";
import {
  addDaysIso,
  getWeekdayFromIso,
  isValidIsoDate,
  normalizeRecurDays,
} from "./taskRecurrence.js";
import type {
  QuickCaptureParseResult,
  QuickCaptureToken,
  TaskPriority,
  TaskRecurrenceRule,
  TaskType,
  TaskWeekday,
} from "./types.js";

export interface QuickCaptureProjectCandidate {
  id: number;
  name: string;
  code: string;
  status?: string;
  defaultPriority?: TaskPriority;
  updatedAt?: string;
}

export interface QuickCaptureParentTaskCandidate {
  id: number;
  title: string;
  projectId?: number | null;
  priority?: TaskPriority;
  updatedAt?: string;
}

export interface QuickCaptureOptions {
  localToday: string;
  projects?: readonly QuickCaptureProjectCandidate[];
  parentTasks?: readonly QuickCaptureParentTaskCandidate[];
  defaultToToday?: boolean;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const WEEKDAY_MAP: Record<string, TaskWeekday> = {
  sun: "Sun",
  sunday: "Sun",
  mon: "Mon",
  monday: "Mon",
  tue: "Tue",
  tues: "Tue",
  tuesday: "Tue",
  wed: "Wed",
  weds: "Wed",
  wednesday: "Wed",
  thu: "Thu",
  thur: "Thu",
  thurs: "Thu",
  thursday: "Thu",
  fri: "Fri",
  friday: "Fri",
  sat: "Sat",
  saturday: "Sat",
};

const PRIORITY_MAP: Record<string, TaskPriority> = {
  urgent: "urgent",
  p1: "urgent",
  high: "high",
  p2: "high",
  med: "medium",
  medium: "medium",
  p3: "medium",
  low: "low",
  p4: "low",
  none: "none",
};

const TYPE_MAP: Record<string, TaskType> = {
  general: "general",
  assessment: "assessment",
  exam: "assessment",
  quiz: "assessment",
  study: "study",
  chore: "chore",
};

const PRIORITY_LABELS: Record<TaskPriority, string> = {
  urgent: "Urgent",
  high: "High",
  medium: "Medium",
  low: "Low",
  none: "None",
};

const TYPE_LABELS: Record<TaskType, string> = {
  general: "General",
  assessment: "Assessment",
  study: "Study",
  chore: "Chore",
};

function resolveDateExpr(rawExpr: string, localToday: string): string | "clear" | null {
  const clean = rawExpr.trim().toLowerCase().replace(/^["']|["']$/g, "");
  if (!clean) return null;

  if (clean === "none" || clean === "clear" || clean === "unscheduled") {
    return "clear";
  }
  if (clean === "today" || clean === "tod") {
    return localToday;
  }
  if (clean === "tom" || clean === "tmr" || clean === "tmrw" || clean === "tomorrow") {
    return addDaysIso(localToday, 1);
  }
  if (isValidIsoDate(clean)) {
    return clean;
  }

  // Numeric slash dates: M/D, M/D/YY, M/D/YYYY (e.g., 1/8, 12/25/2027)
  const slashMatch = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?$/.exec(clean);
  if (slashMatch) {
    const month = Number(slashMatch[1]);
    const day = Number(slashMatch[2]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const todayYear = Number(localToday.slice(0, 4));
      const explicitYearStr = slashMatch[3];
      const explicitYear = explicitYearStr
        ? explicitYearStr.length === 2
          ? 2000 + Number(explicitYearStr)
          : Number(explicitYearStr)
        : null;
      const year = explicitYear ?? todayYear;
      let candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (!isValidIsoDate(candidate)) return null;
      if (explicitYear === null && candidate < localToday) {
        candidate = `${String(year + 1).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
      if (isValidIsoDate(candidate)) return candidate;
    }
    return null;
  }

  // Weekday: next occurrence >= localToday (if today is Mon and user types mon -> today;
  // wait: in Quick Capture, "next" or weekday prefers upcoming within 7 days)
  const weekday = WEEKDAY_MAP[clean];
  if (weekday) {
    const todayW = getWeekdayFromIso(localToday);
    const todayIdx = TASK_WEEKDAYS.indexOf(todayW);
    const targetIdx = TASK_WEEKDAYS.indexOf(weekday);
    let delta = (targetIdx - todayIdx + 7) % 7;
    if (delta === 0) delta = 0; // same day stays today
    return addDaysIso(localToday, delta);
  }

  // "Jan 15" / "Jan15" / "December 3" / "Dec 3 2027"
  const monthDayMatch = /^([a-z]+)[-\s]?(\d{1,2})(?:[,\s]+(\d{4}))?$/i.exec(clean);
  if (monthDayMatch) {
    const month = MONTH_MAP[monthDayMatch[1]!.toLowerCase()];
    const day = Number(monthDayMatch[2]);
    if (month && day >= 1 && day <= 31) {
      const todayYear = Number(localToday.slice(0, 4));
      const explicitYear = monthDayMatch[3] ? Number(monthDayMatch[3]) : null;
      const year = explicitYear ?? todayYear;
      let candidate = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      if (!explicitYear && isValidIsoDate(candidate) && candidate < localToday) {
        candidate = `${String(year + 1).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
      if (isValidIsoDate(candidate)) return candidate;
    }
  }

  return null;
}

function matchUnquotedCandidateAt<T>(
  text: string,
  afterPrefixIndex: number,
  entries: ReadonlyArray<{ label: string; value: T }>,
): { value: T; length: number } | null {
  const remainder = text.slice(afterPrefixIndex);
  if (!remainder) return null;
  const lowerRem = remainder.toLowerCase();

  const sorted = [...entries]
    .filter((e) => e.label.trim().length > 0)
    .sort((a, b) => b.label.trim().length - a.label.trim().length);

  for (const entry of sorted) {
    const clean = entry.label.trim();
    const lowerLabel = clean.toLowerCase();
    if (!lowerRem.startsWith(lowerLabel)) continue;
    const end = afterPrefixIndex + clean.length;
    if (end === text.length || /[\s,.;!?)]/.test(text[end]!)) {
      return { value: entry.value, length: clean.length };
    }
  }
  return null;
}

function matchProject(
  query: string,
  projects: readonly QuickCaptureProjectCandidate[],
): QuickCaptureProjectCandidate | null {
  const active = projects.filter((p) => p.status !== "archived");
  const pool = active.length > 0 ? active : projects;
  if (pool.length === 0) return null;

  const q = query.trim().toLowerCase();
  if (!q) return null;

  // 1. Exact code or name match
  const exactCode = pool.find((p) => p.code && p.code.toLowerCase() === q);
  if (exactCode) return exactCode;

  const exactName = pool.find((p) => p.name.toLowerCase() === q);
  if (exactName) return exactName;

  // 2. Prefix match on code or name (normalized without spaces/punctuation)
  const normQ = q.replace(/[^a-z0-9]/g, "");
  const prefixCode = pool.find((p) =>
    p.code && p.code.toLowerCase().replace(/[^a-z0-9]/g, "").startsWith(normQ),
  );
  if (prefixCode) return prefixCode;

  const prefixName = pool.find((p) =>
    p.name.toLowerCase().replace(/[^a-z0-9]/g, "").startsWith(normQ),
  );
  if (prefixName) return prefixName;

  // 3. Substring match on code or name
  const sub = pool.find(
    (p) =>
      p.name.toLowerCase().includes(q) ||
      p.name.toLowerCase().replace(/[^a-z0-9]/g, "").includes(normQ) ||
      (p.code && p.code.toLowerCase().includes(q)),
  );
  return sub ?? null;
}

function matchParentTask(
  query: string,
  parentTasks: readonly QuickCaptureParentTaskCandidate[],
): QuickCaptureParentTaskCandidate | null {
  if (parentTasks.length === 0) return null;
  const q = query.trim().toLowerCase();
  if (!q) return null;

  const exact = parentTasks.find((t) => t.title.toLowerCase() === q);
  if (exact) return exact;

  const normQ = q.replace(/[^a-z0-9]/g, "");
  if (normQ) {
    const prefix = parentTasks.find((t) =>
      t.title.toLowerCase().replace(/[^a-z0-9]/g, "").startsWith(normQ),
    );
    if (prefix) return prefix;

    const sub = parentTasks.find(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        t.title.toLowerCase().replace(/[^a-z0-9]/g, "").includes(normQ),
    );
    return sub ?? null;
  }

  return parentTasks.find((t) => t.title.toLowerCase().includes(q)) ?? null;
}

function parseEffortToken(raw: string): number | null {
  const match = /^~(\d+(?:\.\d+)?)(m|min|mins|h|hr|hrs)$/i.exec(raw.trim());
  if (!match) return null;
  const val = Number(match[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = match[2]!.toLowerCase();
  const minutes = unit.startsWith("h") ? val * 60 : val;
  const rounded = Math.round(minutes);
  return rounded > 0 ? rounded : null;
}

function formatEffort(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}h ${m}m`;
  }
  return `${minutes}m`;
}

function parseWeekdayList(raw: string): TaskWeekday[] {
  const parts = raw
    .split(/[\s,]+|\band\b/i)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const found: TaskWeekday[] = [];
  for (const part of parts) {
    const w = WEEKDAY_MAP[part];
    if (!w) return [];
    found.push(w);
  }
  return normalizeRecurDays(found);
}

interface Span {
  start: number;
  end: number;
}

function overlaps(spans: readonly Span[], start: number, end: number): boolean {
  return spans.some((s) => start < s.end && end > s.start);
}

/**
 * Parses inline Quick Capture syntax into structured task fields + preview pills.
 */
export function parseQuickCapture(
  rawText: string,
  options: QuickCaptureOptions,
): QuickCaptureParseResult {
  const localToday = isValidIsoDate(options.localToday)
    ? options.localToday
    : new Date().toISOString().slice(0, 10);
  const projects = options.projects ?? [];
  const parentTasks = options.parentTasks ?? [];
  const defaultToToday = options.defaultToToday !== false;

  const text = rawText;
  const consumed: Span[] = [];
  const tokens: QuickCaptureToken[] = [];

  let projectId: number | null = null;
  let projectName: string | null = null;
  let parentTaskId: number | null = null;
  let parentTaskTitle: string | null = null;
  let priority: TaskPriority | null = null;
  let taskType: TaskType | null = null;
  let effortMinutes: number | null = null;
  let doDate: string | null = null;
  let dueDate: string | null = null;
  let doDateCleared = false;
  let recurrence: TaskRecurrenceRule | null = null;

  // 1. Multi-word recurrence phrases FIRST so weekdays aren't missed
  const recurPatterns: Array<{
    re: RegExp;
    build: (m: RegExpExecArray) => TaskRecurrenceRule | null;
  }> = [
    {
      // "every 2 weeks on mon wed fri" or "every week on tue, thu"
      re: /\bevery\s+(?:(\d+)\s*(?:w|wk|wks|week|weeks)\s+(?:on\s+)?)?((?:(?:sun|mon|tue|tues|wed|weds|thu|thur|thurs|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:[\s,]+(?:and\s+)?|\b)){1,7})/gi,
      build: (m) => {
        const days = parseWeekdayList(m[2] ?? "");
        if (days.length === 0) return null;
        const interval = m[1] ? Math.max(1, Number(m[1])) : 1;
        return { interval, unit: "week", days };
      },
    },
    {
      // "every weekday(s)"
      re: /\bevery\s+weekdays?\b/gi,
      build: () => ({
        interval: 1,
        unit: "week",
        days: ["Mon", "Tue", "Wed", "Thu", "Fri"],
      }),
    },
    {
      // "every 3 days", "every 2 weeks", "every 2w", "every month", "every year"
      re: /\bevery\s+(?:(\d+)\s*)?(day|days|d|week|weeks|w|month|months|mo|year|years|y)\b/gi,
      build: (m) => {
        const interval = m[1] ? Math.max(1, Number(m[1])) : 1;
        const u = m[2]!.toLowerCase();
        const unit =
          u.startsWith("d")
            ? "day"
            : u.startsWith("w")
              ? "week"
              : u.startsWith("mo")
                ? "month"
                : "year";
        return { interval, unit, days: [] };
      },
    },
    {
      // "daily" / "weekly" / "monthly" / "yearly"
      re: /\b(daily|weekly|monthly|yearly)\b/gi,
      build: (m) => {
        const w = m[1]!.toLowerCase();
        const unit =
          w === "daily"
            ? "day"
            : w === "weekly"
              ? "week"
              : w === "monthly"
                ? "month"
                : "year";
        return { interval: 1, unit, days: [] };
      },
    },
  ];

  for (const pat of recurPatterns) {
    pat.re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = pat.re.exec(text)) !== null) {
      if (recurrence) break;
      const start = m.index;
      // Trim trailing whitespace captured by optional weekday list delimiter
      const rawMatched = m[0].replace(/[\s,]+$/, "");
      const end = start + rawMatched.length;
      if (overlaps(consumed, start, end)) continue;
      // Require word boundary before token
      if (start > 0 && !/[\s(]/.test(text[start - 1]!)) continue;
      const built = pat.build(m);
      if (!built) continue;
      recurrence = built;
      consumed.push({ start, end });
      const label =
        built.days.length > 0
          ? built.interval === 1
            ? `Every ${built.days.join(", ")}`
            : `Every ${built.interval}w · ${built.days.join(", ")}`
          : built.interval === 1
            ? `Every ${built.unit}`
            : `Every ${built.interval} ${built.unit}s`;
      tokens.push({ kind: "recurrence", raw: rawMatched, label });
    }
  }

  // 2. Date tokens: do:<expr> and due:<expr> (supports quoted `"Jan 15"` or two-word `Jan 15`)
  const monthNamesPattern =
    "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
  const dateRe = new RegExp(
    `(?:^|(?<=\\s))(do|due):(?:"([^"]+)"|'([^']+)'|(\\d{4}-\\d{2}-\\d{2}|${monthNamesPattern}\\s+\\d{1,2}(?:,?\\s+\\d{4})?|\\S+))`,
    "gi",
  );
  let dm: RegExpExecArray | null;
  while ((dm = dateRe.exec(text)) !== null) {
    const start = dm.index;
    const end = start + dm[0].length;
    if (overlaps(consumed, start, end)) continue;
    const field = dm[1]!.toLowerCase();
    const expr = (dm[2] ?? dm[3] ?? dm[4] ?? "").replace(/[.,;!?]+$/, "");
    const resolved = resolveDateExpr(expr, localToday);
    if (resolved === null) continue;
    consumed.push({ start, end });
    if (field === "do") {
      if (resolved === "clear") {
        doDate = null;
        doDateCleared = true;
        tokens.push({ kind: "doDate", raw: dm[0], label: "No Do Date" });
      } else {
        doDate = resolved;
        doDateCleared = false;
        tokens.push({
          kind: "doDate",
          raw: dm[0],
          label: `Do: ${resolved === localToday ? "Today" : resolved}`,
        });
      }
    } else if (resolved === "clear") {
      dueDate = null;
      tokens.push({ kind: "dueDate", raw: dm[0], label: "No Due Date" });
    } else {
      dueDate = resolved;
      tokens.push({
        kind: "dueDate",
        raw: dm[0],
        label: `Due: ${resolved === localToday ? "Today" : resolved}`,
      });
    }
  }

  // 3. @Project (supports @"Quoted Name", unquoted multi-word exact code/name, or fuzzy single token)
  const activeProjPool = projects.filter((p) => p.status !== "archived");
  const projPool = activeProjPool.length > 0 ? activeProjPool : projects;
  const projPhraseEntries: Array<{
    label: string;
    value: QuickCaptureProjectCandidate;
  }> = [];
  for (const p of projPool) {
    if (p.code && p.code.trim()) {
      projPhraseEntries.push({ label: p.code.trim(), value: p });
    }
    if (p.name && p.name.trim()) {
      projPhraseEntries.push({ label: p.name.trim(), value: p });
    }
  }

  const projStartRe = /(?:^|(?<=\s))@/g;
  let pm: RegExpExecArray | null;
  while ((pm = projStartRe.exec(text)) !== null) {
    if (projectId !== null) break;
    const start = pm.index;
    const afterAt = start + 1;
    if (afterAt >= text.length) continue;

    const firstChar = text[afterAt]!;
    if (firstChar === '"' || firstChar === "'") {
      const closeIdx = text.indexOf(firstChar, afterAt + 1);
      if (closeIdx <= afterAt + 1) continue;
      const end = closeIdx + 1;
      if (overlaps(consumed, start, end)) continue;
      const rawQuery = text.slice(afterAt + 1, closeIdx);
      const matched = matchProject(rawQuery, projects);
      if (!matched) continue;
      projectId = matched.id;
      projectName = matched.name;
      consumed.push({ start, end });
      tokens.push({
        kind: "project",
        raw: text.slice(start, end),
        label: matched.name,
      });
      continue;
    }

    // Try exact longest unquoted code/name match first (handles `@CIT 2201`, `@Operating Systems`)
    const phraseMatch = matchUnquotedCandidateAt(text, afterAt, projPhraseEntries);
    if (phraseMatch) {
      const end = afterAt + phraseMatch.length;
      if (!overlaps(consumed, start, end)) {
        projectId = phraseMatch.value.id;
        projectName = phraseMatch.value.name;
        consumed.push({ start, end });
        tokens.push({
          kind: "project",
          raw: text.slice(start, end),
          label: phraseMatch.value.name,
        });
        continue;
      }
    }

    // Fallback to single-word fuzzy/prefix token match
    const singleMatch = /^([^\s,]+)/.exec(text.slice(afterAt));
    if (!singleMatch) continue;
    const rawQuery = singleMatch[1]!;
    const end = afterAt + rawQuery.length;
    if (overlaps(consumed, start, end)) continue;
    const matched = matchProject(rawQuery, projects);
    if (!matched) continue;
    projectId = matched.id;
    projectName = matched.name;
    consumed.push({ start, end });
    tokens.push({
      kind: "project",
      raw: text.slice(start, end),
      label: matched.name,
    });
  }

  // 3b. sub:<parent> (supports sub:"Quoted Title", unquoted multi-word exact title, or fuzzy single token)
  const parentPhraseEntries = parentTasks.map((t) => ({
    label: t.title,
    value: t,
  }));
  const subStartRe = /(?:^|(?<=\s))sub:/gi;
  let sm: RegExpExecArray | null;
  while ((sm = subStartRe.exec(text)) !== null) {
    if (parentTaskId !== null) break;
    const start = sm.index;
    const afterPrefix = start + sm[0].length;
    if (afterPrefix >= text.length) continue;

    const firstChar = text[afterPrefix]!;
    if (firstChar === '"' || firstChar === "'") {
      const closeIdx = text.indexOf(firstChar, afterPrefix + 1);
      if (closeIdx <= afterPrefix + 1) continue;
      const end = closeIdx + 1;
      if (overlaps(consumed, start, end)) continue;
      const rawQuery = text.slice(afterPrefix + 1, closeIdx);
      const matched = matchParentTask(rawQuery, parentTasks);
      if (!matched) continue;
      parentTaskId = matched.id;
      parentTaskTitle = matched.title;
      consumed.push({ start, end });
      tokens.push({
        kind: "parentTask",
        raw: text.slice(start, end),
        label: matched.title,
      });
      continue;
    }

    const phraseMatch = matchUnquotedCandidateAt(
      text,
      afterPrefix,
      parentPhraseEntries,
    );
    if (phraseMatch) {
      const end = afterPrefix + phraseMatch.length;
      if (!overlaps(consumed, start, end)) {
        parentTaskId = phraseMatch.value.id;
        parentTaskTitle = phraseMatch.value.title;
        consumed.push({ start, end });
        tokens.push({
          kind: "parentTask",
          raw: text.slice(start, end),
          label: phraseMatch.value.title,
        });
        continue;
      }
    }

    const singleMatch = /^([^\s,]+)/.exec(text.slice(afterPrefix));
    if (!singleMatch) continue;
    const rawQuery = singleMatch[1]!;
    const end = afterPrefix + rawQuery.length;
    if (overlaps(consumed, start, end)) continue;
    const matched = matchParentTask(rawQuery, parentTasks);
    if (!matched) continue;
    parentTaskId = matched.id;
    parentTaskTitle = matched.title;
    consumed.push({ start, end });
    tokens.push({
      kind: "parentTask",
      raw: text.slice(start, end),
      label: matched.title,
    });
  }

  // 4. !priority
  const prioRe = /(?:^|(?<=\s))!([a-z0-9]+)\b/gi;
  let prm: RegExpExecArray | null;
  while ((prm = prioRe.exec(text)) !== null) {
    if (priority !== null) break;
    const start = prm.index;
    const end = start + prm[0].length;
    if (overlaps(consumed, start, end)) continue;
    const mapped = PRIORITY_MAP[prm[1]!.toLowerCase()];
    if (!mapped) continue;
    priority = mapped;
    consumed.push({ start, end });
    tokens.push({
      kind: "priority",
      raw: prm[0],
      label: PRIORITY_LABELS[mapped],
    });
  }

  // 5. #type
  const typeRe = /(?:^|(?<=\s))#([a-z]+)\b/gi;
  let tm: RegExpExecArray | null;
  while ((tm = typeRe.exec(text)) !== null) {
    if (taskType !== null) break;
    const start = tm.index;
    const end = start + tm[0].length;
    if (overlaps(consumed, start, end)) continue;
    const mapped = TYPE_MAP[tm[1]!.toLowerCase()];
    if (!mapped) continue;
    taskType = mapped;
    consumed.push({ start, end });
    tokens.push({
      kind: "taskType",
      raw: tm[0],
      label: TYPE_LABELS[mapped],
    });
  }

  // 6. ~effort (e.g. ~15m, ~1h, ~1.5h)
  const effortRe = /(?:^|(?<=\s))(~\d+(?:\.\d+)?(?:m|min|mins|h|hr|hrs))\b/gi;
  let em: RegExpExecArray | null;
  while ((em = effortRe.exec(text)) !== null) {
    if (effortMinutes !== null) break;
    const start = em.index;
    const end = start + em[0].length;
    if (overlaps(consumed, start, end)) continue;
    const parsed = parseEffortToken(em[1]!);
    if (!parsed) continue;
    effortMinutes = parsed;
    consumed.push({ start, end });
    tokens.push({
      kind: "effort",
      raw: em[0],
      label: formatEffort(parsed),
    });
  }

  // Build cleaned title by removing consumed spans
  const sorted = [...consumed].sort((a, b) => a.start - b.start);
  let title = "";
  let cursor = 0;
  for (const s of sorted) {
    if (s.start > cursor) {
      title += text.slice(cursor, s.start);
    }
    cursor = Math.max(cursor, s.end);
  }
  title += text.slice(cursor);
  title = title.replace(/\s{2,}/g, " ").trim();

  // Default doDate to Today when no `do:` token and not explicitly cleared
  if (!doDate && !doDateCleared && defaultToToday) {
    doDate = localToday;
  }

  return {
    title,
    projectId,
    projectName,
    parentTaskId,
    parentTaskTitle,
    priority,
    taskType,
    effortMinutes,
    doDate,
    dueDate,
    doDateCleared,
    recurrence,
    tokens,
  };
}

/**
 * Pure two-way sync helper: removes any existing tokens of `kind` from `rawText`
 * and optionally appends `replacementToken` cleanly separated by a single space.
 */
export function upsertQuickCaptureToken(
  rawText: string,
  kind: QuickCaptureToken["kind"],
  replacementToken: string | null,
  options: QuickCaptureOptions,
): string {
  const parsed = parseQuickCapture(rawText, options);
  const matching = parsed.tokens.filter((t) => t.kind === kind);
  let next = rawText;

  for (const tok of matching) {
    const idx = next.indexOf(tok.raw);
    if (idx >= 0) {
      next = `${next.slice(0, idx)} ${next.slice(idx + tok.raw.length)}`;
    }
  }

  next = next.replace(/\s{2,}/g, " ").trim();

  if (replacementToken && replacementToken.trim()) {
    next = next ? `${next} ${replacementToken.trim()}` : ` ${replacementToken.trim()}`;
  }

  return next;
}
