/**
 * Pure calendar month grid, task-to-day bucketing, and selected-day filtering
 * helpers for Phase 7 — Calendar View (`Tasks -> Upcoming`).
 *
 * Zero Node or React imports so this module bundles cleanly into tests and client.
 */

import { TASK_PRIORITY_RANK } from "./constants.js";
import { isValidIsoDate } from "./taskRecurrence.js";
import type { TaskRecord } from "./types.js";

export type CalendarPlotKind = "do" | "due" | "both";

export interface CalendarDayItem {
  key: string;
  task: TaskRecord;
  parentTask: TaskRecord | null;
  date: string;
  plotKind: CalendarPlotKind;
  isAssessment: boolean;
  isOverdue: boolean;
  isSubtask: boolean;
}

export interface CalendarDayBucket {
  date: string;
  items: CalendarDayItem[];
  assessmentCount: number;
  overdueCount: number;
  totalEffortMinutes: number;
}

export interface CalendarGridCell {
  iso: string;
  day: number;
  inMonth: boolean;
  isToday: boolean;
}

function toIsoDateUtc(year: number, monthIndex: number, day: number): string {
  const dt = new Date(Date.UTC(year, monthIndex, day));
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Builds a complete Sunday–Saturday calendar month grid (35 or 42 cells),
 * including leading/trailing out-of-month dates.
 */
export function buildCalendarMonthGrid(
  year: number,
  monthIndex: number,
  localToday: string,
): CalendarGridCell[] {
  const firstDayUtc = new Date(Date.UTC(year, monthIndex, 1));
  const leadingOffset = firstDayUtc.getUTCDay();
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const totalSlots = Math.ceil((leadingOffset + daysInMonth) / 7) * 7;

  const cells: CalendarGridCell[] = [];
  for (let i = 0; i < totalSlots; i++) {
    const dayNum = i - leadingOffset + 1;
    const dt = new Date(Date.UTC(year, monthIndex, dayNum));
    const iso = toIsoDateUtc(
      dt.getUTCFullYear(),
      dt.getUTCMonth(),
      dt.getUTCDate(),
    );
    cells.push({
      iso,
      day: dt.getUTCDate(),
      inMonth: dt.getUTCFullYear() === year && dt.getUTCMonth() === monthIndex,
      isToday: iso === localToday,
    });
  }
  return cells;
}

function plotKindRank(kind: CalendarPlotKind): number {
  if (kind === "both") return 0;
  if (kind === "due") return 1;
  return 2;
}

function compareCalendarDayItems(a: CalendarDayItem, b: CalendarDayItem): number {
  if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
  if (a.isAssessment !== b.isAssessment) return a.isAssessment ? -1 : 1;
  const plotDiff = plotKindRank(a.plotKind) - plotKindRank(b.plotKind);
  if (plotDiff !== 0) return plotDiff;
  const prioDiff =
    TASK_PRIORITY_RANK[a.task.priority] - TASK_PRIORITY_RANK[b.task.priority];
  if (prioDiff !== 0) return prioDiff;
  return a.task.title.localeCompare(b.task.title);
}

function isCalendarTaskOverdue(task: TaskRecord, localToday: string): boolean {
  if (task.status === "done") return false;
  if (task.doDate && task.doDate < localToday) return true;
  if (task.dueDate && task.dueDate < localToday) return true;
  return false;
}

/**
 * Buckets tasks and open subtasks by ISO date (`do_date` and/or `due_date`).
 * Deduplicates when a task's `do_date === due_date` (`plotKind: "both"`).
 */
export function buildCalendarDayMap(
  tasks: TaskRecord[],
  localToday: string,
): Map<string, CalendarDayBucket> {
  const map = new Map<string, CalendarDayBucket>();
  const seenKeys = new Set<string>();
  const effortSeenByDate = new Map<string, Set<number>>();

  const addPlot = (
    task: TaskRecord,
    parentTask: TaskRecord | null,
    date: string,
    plotKind: CalendarPlotKind,
    isSubtask: boolean,
  ) => {
    if (!isValidIsoDate(date)) return;
    const key = `${date}:${task.id}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);

    let bucket = map.get(date);
    if (!bucket) {
      bucket = {
        date,
        items: [],
        assessmentCount: 0,
        overdueCount: 0,
        totalEffortMinutes: 0,
      };
      map.set(date, bucket);
    }

    const isAssessment = task.taskType === "assessment";
    const isOverdue = isCalendarTaskOverdue(task, localToday);

    bucket.items.push({
      key,
      task,
      parentTask,
      date,
      plotKind,
      isAssessment,
      isOverdue,
      isSubtask,
    });
    if (isAssessment) bucket.assessmentCount += 1;
    if (isOverdue) bucket.overdueCount += 1;

    let effortSeen = effortSeenByDate.get(date);
    if (!effortSeen) {
      effortSeen = new Set<number>();
      effortSeenByDate.set(date, effortSeen);
    }
    if (!effortSeen.has(task.id) && task.effortMinutes && task.effortMinutes > 0) {
      effortSeen.add(task.id);
      bucket.totalEffortMinutes += task.effortMinutes;
    }
  };

  const plotTaskDates = (
    task: TaskRecord,
    parentTask: TaskRecord | null,
    isSubtask: boolean,
  ) => {
    const doDate = task.doDate && isValidIsoDate(task.doDate) ? task.doDate : null;
    const dueDate = task.dueDate && isValidIsoDate(task.dueDate) ? task.dueDate : null;
    if (doDate && dueDate && doDate === dueDate) {
      addPlot(task, parentTask, doDate, "both", isSubtask);
    } else {
      if (doDate) addPlot(task, parentTask, doDate, "do", isSubtask);
      if (dueDate) addPlot(task, parentTask, dueDate, "due", isSubtask);
    }
  };

  for (const task of tasks) {
    if (!task.isContextParent && task.status !== "done") {
      plotTaskDates(task, null, task.parentTaskId !== null);
    }
    if (task.subtasks && task.subtasks.length > 0) {
      for (const sub of task.subtasks) {
        if (sub.status === "done") continue;
        plotTaskDates(sub, task, true);
      }
    }
  }

  for (const bucket of map.values()) {
    bucket.items.sort(compareCalendarDayItems);
  }

  return map;
}

/**
 * Returns `TaskRecord[]` matching `selectedDate` for `<TaskRow>`, preserving the
 * never-standalone subtask rule (matching subtasks are wrapped in their parent row).
 */
export function getCalendarDayTasks(
  tasks: TaskRecord[],
  selectedDate: string,
): TaskRecord[] {
  if (!isValidIsoDate(selectedDate)) return [];
  const result: TaskRecord[] = [];
  const seenParentIds = new Set<number>();

  for (const task of tasks) {
    if (seenParentIds.has(task.id)) continue;

    const parentMatches =
      !task.isContextParent &&
      task.status !== "done" &&
      (task.doDate === selectedDate || task.dueDate === selectedDate);

    if (parentMatches) {
      seenParentIds.add(task.id);
      result.push(task);
      continue;
    }

    const matchingSubtasks = (task.subtasks ?? []).filter(
      (sub) =>
        sub.status !== "done" &&
        (sub.doDate === selectedDate || sub.dueDate === selectedDate),
    );
    if (matchingSubtasks.length > 0) {
      seenParentIds.add(task.id);
      result.push({
        ...task,
        isContextParent: true,
        subtasks: matchingSubtasks,
      });
    }
  }

  return result;
}
