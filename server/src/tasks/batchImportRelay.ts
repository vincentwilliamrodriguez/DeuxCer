/**
 * Phase 7 — AI Batch Import & Pacing Prompt Relay engine.
 *
 * Strictly uses the universal synchronous `SqlDb` interface with ZERO
 * `node:*` imports so it bundles identically into Node Express and the
 * browser SQLite-WASM (`opfs-sahpool`) Web Worker.
 */

import {
  TASK_EFFORT_PRESETS,
  TASK_PRIORITIES,
  TASK_TYPES,
} from "../../../shared/constants.js";
import { randomUuid } from "../../../shared/cryptoUtils.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../../../shared/errors.js";
import { withTransaction, type SqlDb } from "../../../shared/sqlDb.js";
import {
  addDaysIso,
  diffDaysIso,
  isValidIsoDate,
} from "../../../shared/taskRecurrence.js";
import type {
  TaskBatchRelayApplyItemInput,
  TaskBatchRelayApplyRequest,
  TaskBatchRelayApplyResponse,
  TaskBatchRelayDayBucket,
  TaskBatchRelayGenerateRequest,
  TaskBatchRelayGenerateResponse,
  TaskBatchRelayPreviewRequest,
  TaskBatchRelayPreviewResponse,
  TaskBatchRelayProposedItem,
  TaskBatchRelayUndoResponse,
  TaskBatchRelayWorkloadDay,
  TaskImportBatchRecord,
  TaskImportBatchSource,
  TaskImportBatchStatus,
  TaskPriority,
  TaskType,
} from "../../../shared/types.js";

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const PRIORITY_SET = new Set<string>(TASK_PRIORITIES);
const TYPE_SET = new Set<string>(TASK_TYPES);
const EFFORT_PRESET_SET = new Set<number>(TASK_EFFORT_PRESETS);

const MAX_CALENDAR_DAYS = 90;
const MIN_CALENDAR_DAYS = 60;
const MAX_EFFORT_MINUTES = 1440;
const MAX_APPLY_ITEMS = 500;

interface ProjectLookupRow {
  id: number;
  name: string;
  code: string;
  default_priority: TaskPriority;
}

interface BatchRow {
  id: string;
  source: string;
  label: string;
  raw_input_summary: string;
  created_task_ids_json: string;
  created_project_ids_json: string;
  status: string;
  created_at: string;
  undone_at: string | null;
}

function parseIsoUtc(isoDate: string): Date {
  const parts = isoDate.split("-");
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  return new Date(Date.UTC(y, m - 1, d));
}

export function getWeekdayShortUtc(isoDate: string): string {
  const dt = parseIsoUtc(isoDate);
  return WEEKDAY_SHORT[dt.getUTCDay()] ?? "Sun";
}

function clampCalendarDays(days: number): number {
  const rounded = Math.trunc(days);
  if (!Number.isFinite(rounded)) return MIN_CALENDAR_DAYS;
  return Math.max(MIN_CALENDAR_DAYS, Math.min(MAX_CALENDAR_DAYS, rounded));
}

export function buildCalendarLookupLines(
  startDate: string,
  days: number,
): string[] {
  const count = clampCalendarDays(days);
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const date = addDaysIso(startDate, i);
    lines.push(`${date} (${getWeekdayShortUtc(date)})`);
  }
  return lines;
}

export function queryDailyWorkloadSnapshot(
  db: SqlDb,
  startDate: string,
  endDate: string,
): TaskBatchRelayWorkloadDay[] {
  const rows = db
    .prepare(
      `
      SELECT
        COALESCE(do_date, due_date) AS bucket_date,
        COUNT(*) AS task_count,
        COALESCE(SUM(CASE WHEN effort_minutes IS NOT NULL AND effort_minutes > 0 THEN effort_minutes ELSE 0 END), 0) AS effort_minutes,
        SUM(CASE WHEN task_type = 'assessment' THEN 1 ELSE 0 END) AS assessment_count
      FROM tasks
      WHERE status != 'done'
        AND COALESCE(do_date, due_date) IS NOT NULL
        AND COALESCE(do_date, due_date) BETWEEN ? AND ?
      GROUP BY bucket_date
      ORDER BY bucket_date ASC
      `,
    )
    .all(startDate, endDate) as Array<{
    bucket_date: string;
    task_count: number;
    effort_minutes: number;
    assessment_count: number;
  }>;

  return rows.map((row) => ({
    date: row.bucket_date,
    weekday: getWeekdayShortUtc(row.bucket_date),
    taskCount: Number(row.task_count) || 0,
    effortMinutes: Number(row.effort_minutes) || 0,
    assessmentCount: Number(row.assessment_count) || 0,
  }));
}

function getProjectLookup(
  db: SqlDb,
  projectId: number | null | undefined,
): ProjectLookupRow | null {
  if (projectId === null || projectId === undefined) return null;
  const id = Number(projectId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const row = db
    .prepare(
      "SELECT id, name, code, default_priority FROM task_projects WHERE id = ?",
    )
    .get(id) as ProjectLookupRow | undefined;
  return row ?? null;
}

function formatEffortPresetsList(): string {
  return TASK_EFFORT_PRESETS.join(", ");
}

function normalizePriorityInput(
  raw: unknown,
  fallback: TaskPriority,
): { value: TaskPriority; warning?: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { value: fallback };
  }
  if (typeof raw !== "string") {
    return {
      value: fallback,
      warning: `Ignored invalid priority "${String(raw)}"; defaulted to "${fallback}".`,
    };
  }
  const lowered = raw.trim().toLowerCase();
  if (!lowered || lowered === "none") {
    return { value: fallback };
  }
  const mapped = lowered === "med" ? "medium" : lowered;
  if (PRIORITY_SET.has(mapped)) {
    return { value: mapped as TaskPriority };
  }
  return {
    value: fallback,
    warning: `Unknown priority "${raw}"; defaulted to "${fallback}".`,
  };
}

function normalizeTaskTypeInput(
  raw: unknown,
  fallback: TaskType,
): { value: TaskType; warning?: string } {
  if (raw === null || raw === undefined || raw === "") {
    return { value: fallback };
  }
  if (typeof raw !== "string") {
    return {
      value: fallback,
      warning: `Ignored invalid taskType "${String(raw)}"; defaulted to "${fallback}".`,
    };
  }
  const lowered = raw.trim().toLowerCase();
  if (!lowered) return { value: fallback };
  if (TYPE_SET.has(lowered)) {
    return { value: lowered as TaskType };
  }
  return {
    value: fallback,
    warning: `Unknown taskType "${raw}"; defaulted to "${fallback}".`,
  };
}

function parseJsonIdArray(json: string): number[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n > 0);
  } catch {
    return [];
  }
}

function mapBatchRow(row: BatchRow): TaskImportBatchRecord {
  const createdTaskIds = parseJsonIdArray(row.created_task_ids_json);
  const createdProjectIds = parseJsonIdArray(row.created_project_ids_json);
  return {
    id: row.id,
    source: (row.source === "notion" ? "notion" : "ai_relay") as TaskImportBatchSource,
    label: row.label,
    rawInputSummary: row.raw_input_summary,
    createdTaskIds,
    createdProjectIds,
    createdTaskCount: createdTaskIds.length,
    status: (row.status === "undone" ? "undone" : "applied") as TaskImportBatchStatus,
    createdAt: row.created_at,
    undoneAt: row.undone_at,
  };
}

export function extractJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  // Prefer fenced JSON block when present (```json ... ``` or ``` ... ```)
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1] && fenceMatch[1].trim()) {
    return fenceMatch[1].trim();
  }

  // Otherwise slice from the first '{' or '[' to the matching last '}' or ']'
  const firstObj = trimmed.indexOf("{");
  const firstArr = trimmed.indexOf("[");
  if (firstObj === -1 && firstArr === -1) return trimmed;

  const isObj =
    firstObj !== -1 && (firstArr === -1 || firstObj < firstArr);
  const startIdx = isObj ? firstObj : firstArr;
  const endChar = isObj ? "}" : "]";
  const endIdx = trimmed.lastIndexOf(endChar);
  if (endIdx > startIdx) {
    return trimmed.slice(startIdx, endIdx + 1).trim();
  }
  return trimmed.slice(startIdx).trim();
}

export function generateTaskBatchRelayPrompt(
  db: SqlDb,
  req: TaskBatchRelayGenerateRequest,
  _now: () => Date = () => new Date(),
): TaskBatchRelayGenerateResponse {
  const rawInput = (req.rawInput ?? "").trim();
  if (!rawInput) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Raw items required",
        "Paste at least one task, chapter, video, or syllabus item before generating the prompt.",
      ),
    );
  }

  const startDate = (req.startDate ?? "").trim();
  if (!isValidIsoDate(startDate)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid start date",
        `Expected startDate as YYYY-MM-DD, received "${startDate}".`,
      ),
    );
  }

  const hardDeadline = req.hardDeadline?.trim() || null;
  if (hardDeadline && !isValidIsoDate(hardDeadline)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid deadline date",
        `Expected hardDeadline as YYYY-MM-DD, received "${hardDeadline}".`,
      ),
    );
  }
  if (hardDeadline && hardDeadline < startDate) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Deadline before start date",
        "Hard target deadline must be on or after the start date.",
      ),
    );
  }

  let requestedDays = req.calendarDays ?? MIN_CALENDAR_DAYS;
  if (hardDeadline) {
    const span = diffDaysIso(startDate, hardDeadline) + 1;
    if (span > requestedDays) {
      requestedDays = span;
    }
  }
  const calendarDays = clampCalendarDays(requestedDays);
  const endDate = addDaysIso(startDate, calendarDays - 1);
  const calendarLines = buildCalendarLookupLines(startDate, calendarDays);

  const project = getProjectLookup(db, req.targetProjectId);
  const defaultTaskType: TaskType =
    req.defaultTaskType && TYPE_SET.has(req.defaultTaskType)
      ? req.defaultTaskType
      : "general";
  const outputMode = req.outputMode === "subtasks" ? "subtasks" : "flat";
  const parentTaskTitle = (req.parentTaskTitle ?? "").trim();
  const pacingRules =
    (req.pacingRules ?? "").trim() ||
    "Distribute evenly across days while keeping each day manageable.";

  const workloadSnapshot = req.includeWorkload
    ? queryDailyWorkloadSnapshot(db, startDate, endDate)
    : [];

  const sections: string[] = [];

  sections.push(
    [
      "You are scheduling tasks for the DeuxCer personal task manager.",
      "Turn the raw list below into a clean, realistic day-by-day task schedule using ONLY the exact calendar dates provided below.",
      "Return ONLY valid JSON matching the exact schema—no prose before or after the JSON (a single ```json code fence is fine).",
    ].join("\n"),
  );

  const contextLines: string[] = [
    `- Start date: ${startDate} (${getWeekdayShortUtc(startDate)})`,
    `- Hard target deadline: ${hardDeadline ? `${hardDeadline} (${getWeekdayShortUtc(hardDeadline)})` : "None"}`,
    `- Default taskType: "${defaultTaskType}"`,
    `- Target project: ${
      project
        ? `${project.code ? `${project.code} · ` : ""}${project.name} (default priority: "${project.default_priority}")`
        : "No Project (do NOT invent or include a projectName field)"
    }`,
    `- Output mode: ${
      outputMode === "subtasks"
        ? `Subtasks under ONE brand-new parent task${parentTaskTitle ? ` titled "${parentTaskTitle}"` : " (suggest a concise parentTitle in JSON)"}`
        : "Flat top-level tasks"
    }`,
    `- Effort guidance: Prefer DeuxCer's preset effortMinutes values (${formatEffortPresetsList()}) when estimating duration. Only use another positive integer if an exact duration is explicitly given.`,
    `- Strictly omit "smart_list", "energy_level", and "projectName" fields from the JSON.`,
  ];

  sections.push(["## Scheduling Context", ...contextLines].join("\n"));

  sections.push(["## Pacing Rules", pacingRules].join("\n"));

  sections.push(
    [
      "## Strict JSON Output Schema",
      "```json",
      "{",
      outputMode === "subtasks"
        ? `  "parentTitle": "${parentTaskTitle || "Concise Group Title"}",`
        : null,
      '  "tasks": [',
      "    {",
      '      "title": "Concise actionable task title",',
      '      "doDate": "YYYY-MM-DD",',
      '      "dueDate": null,',
      '      "effortMinutes": 60,',
      `      "priority": "${project?.default_priority ?? "none"}",`,
      `      "taskType": "${defaultTaskType}",`,
      '      "notes": "Optional brief context, URL, or chapter/page notes"',
      "    }",
      "  ]",
      "}",
      "```",
      `Allowed "priority" values: "none", "low", "medium", "high", "urgent".`,
      `Allowed "taskType" values: "general", "study", "assessment", "chore".`,
      `"doDate" and "dueDate" must be "YYYY-MM-DD" or null. "effortMinutes" must be a positive integer (prefer ${formatEffortPresetsList()}) or null.`,
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
  );

  if (req.includeWorkload) {
    const workloadLines =
      workloadSnapshot.length > 0
        ? workloadSnapshot.map((w) => {
            const parts: string[] = [];
            if (w.effortMinutes > 0) parts.push(`${w.effortMinutes}m`);
            parts.push(`${w.taskCount} task${w.taskCount === 1 ? "" : "s"}`);
            if (w.assessmentCount > 0) {
              parts.push(
                `${w.assessmentCount} Assessment${w.assessmentCount === 1 ? "" : "s"}`,
              );
            }
            return `${w.date} (${w.weekday}): ${parts.join(" · ")}`;
          })
        : ["No open scheduled tasks in this date range."];
    sections.push(
      [
        "## Existing Scheduled Workload (Avoid Overloading Busy Days)",
        ...workloadLines,
      ].join("\n"),
    );
  }

  sections.push(
    [
      `## Calendar Lookup Table (${calendarDays} days: ${startDate} to ${endDate})`,
      "Use this table to verify exact weekday-to-date mapping:",
      ...calendarLines,
    ].join("\n"),
  );

  sections.push(["## Raw Items to Schedule", rawInput].join("\n"));

  const promptText = sections.join("\n\n");
  const estimatedTokens = Math.max(1, Math.ceil(promptText.length / 4));

  return {
    promptText,
    estimatedTokens,
    calendarDays,
    startDate,
    endDate,
    workloadDaysIncluded: workloadSnapshot.length,
    workloadSnapshot,
  };
}

export function previewTaskBatchRelayJson(
  db: SqlDb,
  req: TaskBatchRelayPreviewRequest,
): TaskBatchRelayPreviewResponse {
  const emptyFail = (
    errors: string[],
    warnings: string[] = [],
  ): TaskBatchRelayPreviewResponse => ({
    valid: false,
    errors,
    warnings,
    parentTitle: null,
    items: [],
    byDate: [],
    totalProposedEffortMinutes: 0,
  });

  const extracted = extractJsonPayload(req.rawJson ?? "");
  if (!extracted) {
    return emptyFail([
      "Paste the AI's JSON response before validating and previewing.",
    ]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extracted);
  } catch (err) {
    return emptyFail([
      `Could not parse JSON: ${err instanceof Error ? err.message : "Invalid syntax."}`,
    ]);
  }

  let rawTasks: unknown;
  let parentTitle: string | null = null;
  const warnings: string[] = [];

  if (Array.isArray(parsed)) {
    rawTasks = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.parentTitle === "string" && obj.parentTitle.trim()) {
      parentTitle = obj.parentTitle.trim();
    }
    if (obj.projectName !== undefined && obj.projectName !== null) {
      warnings.push(
        `Ignored "projectName" ("${String(obj.projectName)}") — pick an existing Project above or tasks will import to "No Project".`,
      );
    }
    rawTasks = obj.tasks;
  } else {
    return emptyFail([
      'Expected a JSON object with a "tasks" array or a JSON array of task objects.',
    ]);
  }

  if (!Array.isArray(rawTasks) || rawTasks.length === 0) {
    return emptyFail(
      ['JSON must include a non-empty "tasks" array.'],
      warnings,
    );
  }

  if (rawTasks.length > MAX_APPLY_ITEMS) {
    return emptyFail(
      [`Too many tasks (${rawTasks.length}). Maximum per batch is ${MAX_APPLY_ITEMS}.`],
      warnings,
    );
  }

  const project = getProjectLookup(db, req.defaultProjectId);
  const priorityFallback: TaskPriority = project?.default_priority ?? "none";
  const typeFallback: TaskType =
    req.defaultTaskType && TYPE_SET.has(req.defaultTaskType)
      ? req.defaultTaskType
      : "general";
  const dayShift = Number.isFinite(Number(req.dayShift))
    ? Math.trunc(Number(req.dayShift))
    : 0;

  const errors: string[] = [];
  const items: TaskBatchRelayProposedItem[] = [];
  let warnedForbiddenField = false;
  let warnedNonPresetEffort = false;

  rawTasks.forEach((rawItem, idx) => {
    const num = idx + 1;
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      errors.push(`Task #${num} must be an object.`);
      return;
    }
    const obj = rawItem as Record<string, unknown>;

    if (
      !warnedForbiddenField &&
      ("smart_list" in obj ||
        "smartList" in obj ||
        "energy_level" in obj ||
        "energyLevel" in obj)
    ) {
      warnedForbiddenField = true;
      warnings.push(
        'Ignored unsupported "smart_list" / "energy_level" fields from AI output.',
      );
    }

    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!title) {
      errors.push(`Task #${num} is missing a non-empty "title".`);
      return;
    }

    let doDate: string | null = null;
    if (obj.doDate !== null && obj.doDate !== undefined && obj.doDate !== "") {
      if (typeof obj.doDate !== "string" || !isValidIsoDate(obj.doDate.trim())) {
        errors.push(
          `Task #${num} ("${title}") has invalid doDate "${String(obj.doDate)}" (expected YYYY-MM-DD).`,
        );
        return;
      }
      doDate =
        dayShift !== 0
          ? addDaysIso(obj.doDate.trim(), dayShift)
          : obj.doDate.trim();
    }

    let dueDate: string | null = null;
    if (
      obj.dueDate !== null &&
      obj.dueDate !== undefined &&
      obj.dueDate !== ""
    ) {
      if (
        typeof obj.dueDate !== "string" ||
        !isValidIsoDate(obj.dueDate.trim())
      ) {
        errors.push(
          `Task #${num} ("${title}") has invalid dueDate "${String(obj.dueDate)}" (expected YYYY-MM-DD).`,
        );
        return;
      }
      dueDate =
        dayShift !== 0
          ? addDaysIso(obj.dueDate.trim(), dayShift)
          : obj.dueDate.trim();
    }

    let effortMinutes: number | null = null;
    if (
      obj.effortMinutes !== null &&
      obj.effortMinutes !== undefined &&
      obj.effortMinutes !== ""
    ) {
      const parsedEffort = Number(obj.effortMinutes);
      if (
        !Number.isFinite(parsedEffort) ||
        parsedEffort < 1 ||
        parsedEffort > MAX_EFFORT_MINUTES ||
        Math.trunc(parsedEffort) !== parsedEffort
      ) {
        errors.push(
          `Task #${num} ("${title}") has invalid effortMinutes "${String(obj.effortMinutes)}" (expected positive integer 1–${MAX_EFFORT_MINUTES} or null).`,
        );
        return;
      }
      effortMinutes = parsedEffort;
      if (!warnedNonPresetEffort && !EFFORT_PRESET_SET.has(effortMinutes)) {
        warnedNonPresetEffort = true;
        warnings.push(
          `Accepted non-preset effort value (${effortMinutes}m); DeuxCer presets are ${formatEffortPresetsList()}m.`,
        );
      }
    }

    const prioRes = normalizePriorityInput(obj.priority, priorityFallback);
    if (prioRes.warning) warnings.push(`Task #${num}: ${prioRes.warning}`);

    const typeRes = normalizeTaskTypeInput(obj.taskType, typeFallback);
    if (typeRes.warning) warnings.push(`Task #${num}: ${typeRes.warning}`);

    const notes = typeof obj.notes === "string" ? obj.notes.trim() : "";

    items.push({
      index: idx,
      title,
      doDate,
      dueDate,
      effortMinutes,
      priority: prioRes.value,
      taskType: typeRes.value,
      notes,
    });
  });

  if (errors.length > 0) {
    return emptyFail(errors, warnings);
  }

  // Group proposed items by doDate (unscheduled last) and enrich with existing workload
  const datedSet = new Set<string>();
  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const item of items) {
    if (item.doDate) {
      datedSet.add(item.doDate);
      if (!minDate || item.doDate < minDate) minDate = item.doDate;
      if (!maxDate || item.doDate > maxDate) maxDate = item.doDate;
    }
  }

  const workloadMap = new Map<string, TaskBatchRelayWorkloadDay>();
  if (minDate && maxDate) {
    for (const w of queryDailyWorkloadSnapshot(db, minDate, maxDate)) {
      workloadMap.set(w.date, w);
    }
  }

  const bucketMap = new Map<string, TaskBatchRelayProposedItem[]>();
  const unscheduledItems: TaskBatchRelayProposedItem[] = [];

  for (const item of items) {
    if (!item.doDate) {
      unscheduledItems.push(item);
      continue;
    }
    const list = bucketMap.get(item.doDate);
    if (list) list.push(item);
    else bucketMap.set(item.doDate, [item]);
  }

  const sortedDates = Array.from(datedSet).sort((a, b) => a.localeCompare(b));
  const byDate: TaskBatchRelayDayBucket[] = sortedDates.map((date) => {
    const dayItems = bucketMap.get(date) ?? [];
    const existing = workloadMap.get(date);
    const proposedEffort = dayItems.reduce(
      (sum, it) => sum + (it.effortMinutes ?? 0),
      0,
    );
    return {
      date,
      weekday: getWeekdayShortUtc(date),
      existingEffortMinutes: existing?.effortMinutes ?? 0,
      existingTaskCount: existing?.taskCount ?? 0,
      existingAssessmentCount: existing?.assessmentCount ?? 0,
      proposedEffortMinutes: proposedEffort,
      proposedTaskCount: dayItems.length,
      items: dayItems,
    };
  });

  if (unscheduledItems.length > 0) {
    byDate.push({
      date: null,
      weekday: null,
      existingEffortMinutes: 0,
      existingTaskCount: 0,
      existingAssessmentCount: 0,
      proposedEffortMinutes: unscheduledItems.reduce(
        (sum, it) => sum + (it.effortMinutes ?? 0),
        0,
      ),
      proposedTaskCount: unscheduledItems.length,
      items: unscheduledItems,
    });
  }

  const totalProposedEffortMinutes = items.reduce(
    (sum, it) => sum + (it.effortMinutes ?? 0),
    0,
  );

  return {
    valid: true,
    errors: [],
    warnings,
    parentTitle,
    items,
    byDate,
    totalProposedEffortMinutes,
  };
}

function validateApplyItem(
  item: TaskBatchRelayApplyItemInput,
  index: number,
  priorityFallback: TaskPriority,
  typeFallback: TaskType,
): {
  title: string;
  doDate: string | null;
  dueDate: string | null;
  effortMinutes: number | null;
  priority: TaskPriority;
  taskType: TaskType;
  notes: string;
} {
  const num = index + 1;
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!title) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid batch item",
        `Task #${num} is missing a non-empty title.`,
      ),
    );
  }
  const doDate = item.doDate?.trim() || null;
  if (doDate && !isValidIsoDate(doDate)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid do date",
        `Task #${num} ("${title}") has invalid doDate "${doDate}".`,
      ),
    );
  }
  const dueDate = item.dueDate?.trim() || null;
  if (dueDate && !isValidIsoDate(dueDate)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid due date",
        `Task #${num} ("${title}") has invalid dueDate "${dueDate}".`,
      ),
    );
  }
  let effortMinutes: number | null = null;
  if (item.effortMinutes !== null && item.effortMinutes !== undefined) {
    const numEffort = Number(item.effortMinutes);
    if (
      !Number.isInteger(numEffort) ||
      numEffort < 1 ||
      numEffort > MAX_EFFORT_MINUTES
    ) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid effort estimate",
          `Task #${num} ("${title}") effortMinutes must be an integer between 1 and ${MAX_EFFORT_MINUTES}.`,
        ),
      );
    }
    effortMinutes = numEffort;
  }
  const priority = normalizePriorityInput(item.priority, priorityFallback).value;
  const taskType = normalizeTaskTypeInput(item.taskType, typeFallback).value;
  const notes = typeof item.notes === "string" ? item.notes.trim() : "";

  return { title, doDate, dueDate, effortMinutes, priority, taskType, notes };
}

export function applyTaskBatchRelay(
  db: SqlDb,
  req: TaskBatchRelayApplyRequest,
  now: () => Date = () => new Date(),
): TaskBatchRelayApplyResponse {
  if (!Array.isArray(req.items) || req.items.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "No tasks selected",
        "Check at least one task in the preview before importing.",
      ),
    );
  }
  if (req.items.length > MAX_APPLY_ITEMS) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Too many tasks",
        `Maximum ${MAX_APPLY_ITEMS} tasks can be imported in a single batch.`,
      ),
    );
  }

  let targetProjectId: number | null = null;
  let projectDefaultPriority: TaskPriority = "none";
  if (req.targetProjectId !== null && req.targetProjectId !== undefined) {
    const project = getProjectLookup(db, req.targetProjectId);
    if (!project) {
      throw new HttpDomainError(
        makeNotFoundError(
          "Target project not found",
          `Project #${req.targetProjectId} does not exist.`,
        ),
      );
    }
    targetProjectId = project.id;
    projectDefaultPriority = project.default_priority;
  }

  const defaultTaskType: TaskType =
    req.defaultTaskType && TYPE_SET.has(req.defaultTaskType)
      ? req.defaultTaskType
      : "general";
  const outputMode = req.outputMode === "subtasks" ? "subtasks" : "flat";
  const normalizedItems = req.items.map((item, idx) =>
    validateApplyItem(item, idx, projectDefaultPriority, defaultTaskType),
  );

  const label =
    (req.label ?? "").trim() ||
    (outputMode === "subtasks" && (req.parentTaskTitle ?? "").trim()
      ? (req.parentTaskTitle ?? "").trim()
      : `${normalizedItems.length} task${normalizedItems.length === 1 ? "" : "s"}`);
  const rawInputSummary = (req.rawInputSummary ?? "").trim().slice(0, 240);

  return withTransaction(db, () => {
    const batchId = randomUuid();
    const ts = now().toISOString();

    // Insert batch row FIRST so tasks.import_batch_id FK always succeeds
    db.prepare(
      `
      INSERT INTO task_import_batches (
        id, source, label, raw_input_summary,
        created_task_ids_json, created_project_ids_json,
        status, created_at, undone_at
      ) VALUES (?, 'ai_relay', ?, ?, '[]', '[]', 'applied', ?, NULL)
      `,
    ).run(batchId, label, rawInputSummary, ts);

    const insertTaskStmt = db.prepare(
      `
      INSERT INTO tasks (
        title, status, priority, project_id, parent_task_id,
        do_date, due_date, task_type, effort_minutes, description,
        recur_interval, recur_unit, recur_days_json,
        completed_at, import_batch_id, notion_page_id,
        sort_order, created_at, updated_at
      ) VALUES (?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, '[]', NULL, ?, NULL, ?, ?, ?)
      `,
    );

    const createdIds: number[] = [];
    let parentTaskId: number | null = null;

    if (outputMode === "subtasks") {
      const parentTitle =
        (req.parentTaskTitle ?? "").trim() ||
        (req.label ?? "").trim() ||
        "Imported Task Group";

      const doDates = normalizedItems
        .map((i) => i.doDate)
        .filter((d): d is string => Boolean(d))
        .sort();
      const dueDates = normalizedItems
        .map((i) => i.dueDate)
        .filter((d): d is string => Boolean(d))
        .sort();

      const parentRes = insertTaskStmt.run(
        parentTitle,
        projectDefaultPriority,
        targetProjectId,
        null,
        doDates[0] ?? null,
        dueDates[dueDates.length - 1] ?? null,
        defaultTaskType,
        null,
        "",
        batchId,
        0,
        ts,
        ts,
      );
      parentTaskId = Number(parentRes.lastInsertRowid);
      createdIds.push(parentTaskId);
    }

    normalizedItems.forEach((item, idx) => {
      const res = insertTaskStmt.run(
        item.title,
        item.priority,
        targetProjectId,
        parentTaskId,
        item.doDate,
        item.dueDate,
        item.taskType,
        item.effortMinutes,
        item.notes,
        batchId,
        idx,
        ts,
        ts,
      );
      createdIds.push(Number(res.lastInsertRowid));
    });

    db.prepare(
      "UPDATE task_import_batches SET created_task_ids_json = ? WHERE id = ?",
    ).run(JSON.stringify(createdIds), batchId);

    const row = db
      .prepare("SELECT * FROM task_import_batches WHERE id = ?")
      .get(batchId) as unknown as BatchRow;

    return {
      batch: mapBatchRow(row),
      createdTaskCount: createdIds.length,
      parentTaskId,
    };
  });
}

export function listTaskImportBatches(
  db: SqlDb,
  limit = 20,
): TaskImportBatchRecord[] {
  const safeLimit = Math.max(1, Math.min(100, Math.trunc(Number(limit) || 20)));
  const rows = db
    .prepare(
      "SELECT * FROM task_import_batches ORDER BY created_at DESC LIMIT ?",
    )
    .all(safeLimit) as unknown as BatchRow[];
  return rows.map(mapBatchRow);
}

export function undoTaskImportBatch(
  db: SqlDb,
  batchId: string,
  now: () => Date = () => new Date(),
): TaskBatchRelayUndoResponse {
  const id = (batchId ?? "").trim();
  if (!id) {
    throw new HttpDomainError(
      makeBadRequestError("Missing batch id", "Provide a valid batch ID to undo."),
    );
  }

  return withTransaction(db, () => {
    const row = db
      .prepare("SELECT * FROM task_import_batches WHERE id = ?")
      .get(id) as BatchRow | undefined;
    if (!row) {
      throw new HttpDomainError(
        makeNotFoundError(
          "Import batch not found",
          `No task import batch found with id "${id}".`,
        ),
      );
    }
    if (row.status === "undone") {
      throw new HttpDomainError(
        makeBadRequestError(
          "Batch already undone",
          "This task import batch has already been undone.",
        ),
      );
    }

    const recordedIds = parseJsonIdArray(row.created_task_ids_json);
    const matchingRows = db
      .prepare("SELECT id FROM tasks WHERE import_batch_id = ?")
      .all(id) as Array<{ id: number }>;

    const existingBeforeSet = new Set<number>(matchingRows.map((r) => r.id));
    if (recordedIds.length > 0) {
      const placeholders = recordedIds.map(() => "?").join(", ");
      const extraRows = db
        .prepare(`SELECT id FROM tasks WHERE id IN (${placeholders})`)
        .all(...recordedIds) as Array<{ id: number }>;
      for (const r of extraRows) existingBeforeSet.add(r.id);
    }

    const deletedCount = existingBeforeSet.size;
    // Delete by import_batch_id first (ON DELETE CASCADE removes child subtasks)
    db.prepare("DELETE FROM tasks WHERE import_batch_id = ?").run(id);
    if (recordedIds.length > 0) {
      const placeholders = recordedIds.map(() => "?").join(", ");
      db.prepare(`DELETE FROM tasks WHERE id IN (${placeholders})`).run(
        ...recordedIds,
      );
    }

    // Delete newly created projects (e.g. from Notion migration) only if empty
    const recordedProjectIds = parseJsonIdArray(row.created_project_ids_json);
    let deletedProjectCount = 0;
    for (const projId of recordedProjectIds) {
      const countRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM tasks WHERE project_id = ?")
        .get(projId) as { cnt: number } | undefined;
      if ((countRow?.cnt ?? 0) === 0) {
        const delRes = db
          .prepare("DELETE FROM task_projects WHERE id = ?")
          .run(projId);
        if (Number(delRes.changes) > 0) {
          deletedProjectCount += 1;
        }
      }
    }

    const ts = now().toISOString();
    db.prepare(
      "UPDATE task_import_batches SET status = 'undone', undone_at = ? WHERE id = ?",
    ).run(ts, id);

    const updated = db
      .prepare("SELECT * FROM task_import_batches WHERE id = ?")
      .get(id) as unknown as BatchRow;

    return {
      batch: mapBatchRow(updated),
      deletedTaskCount: deletedCount,
      deletedProjectCount,
    };
  });
}
