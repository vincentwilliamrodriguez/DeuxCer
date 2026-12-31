/**
 * Phase 6 — Pure fixed-schedule recurrence & UTC calendar date helpers.
 * Zero `node:*` imports so this module bundles identically in Node and the
 * browser SQLite-WASM Web Worker.
 */

import { TASK_WEEKDAYS } from "./constants.js";
import type { TaskRecurUnit, TaskWeekday } from "./types.js";

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 86_400_000;

export function isValidIsoDate(value: string | null | undefined): value is string {
  if (!value) return false;
  const match = ISO_DATE_RE.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

function parseIsoUtc(iso: string): Date {
  const match = ISO_DATE_RE.exec(iso.trim());
  if (!match) {
    throw new Error(`Invalid ISO date "${iso}"`);
  }
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
}

export function formatIsoUtc(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0");
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function daysInMonthUtc(year: number, monthIndex0: number): number {
  return new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
}

export function addDaysIso(iso: string, days: number): string {
  const d = parseIsoUtc(iso);
  d.setUTCDate(d.getUTCDate() + Math.trunc(days));
  return formatIsoUtc(d);
}

export function diffDaysIso(fromIso: string, toIso: string): number {
  const a = parseIsoUtc(fromIso).getTime();
  const b = parseIsoUtc(toIso).getTime();
  return Math.round((b - a) / MS_PER_DAY);
}

export function addMonthsClampedIso(iso: string, months: number): string {
  const d = parseIsoUtc(iso);
  const origDay = d.getUTCDate();
  const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth() + Math.trunc(months);
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonth = ((totalMonths % 12) + 12) % 12;
  const maxDay = daysInMonthUtc(targetYear, targetMonth);
  const clampedDay = Math.min(origDay, maxDay);
  return formatIsoUtc(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function addYearsClampedIso(iso: string, years: number): string {
  const d = parseIsoUtc(iso);
  const targetYear = d.getUTCFullYear() + Math.trunc(years);
  const targetMonth = d.getUTCMonth();
  const maxDay = daysInMonthUtc(targetYear, targetMonth);
  const clampedDay = Math.min(d.getUTCDate(), maxDay);
  return formatIsoUtc(new Date(Date.UTC(targetYear, targetMonth, clampedDay)));
}

export function getWeekdayFromIso(iso: string): TaskWeekday {
  const d = parseIsoUtc(iso);
  return TASK_WEEKDAYS[d.getUTCDay()]!;
}

export function getWeekdayIndex(day: TaskWeekday): number {
  return TASK_WEEKDAYS.indexOf(day);
}

export function normalizeRecurDays(days: readonly string[] | null | undefined): TaskWeekday[] {
  if (!days || days.length === 0) return [];
  const seen = new Set<TaskWeekday>();
  for (const raw of days) {
    const clean = raw.trim().slice(0, 3).toLowerCase();
    const found = TASK_WEEKDAYS.find((w) => w.toLowerCase() === clean);
    if (found) seen.add(found);
  }
  // Return in canonical Mon..Sun order or Sun..Sat index order
  return TASK_WEEKDAYS.filter((w) => seen.has(w));
}

export interface ComputeNextRecurringInput {
  doDate: string | null;
  dueDate: string | null;
  completedDate: string;
  recurInterval: number | null;
  recurUnit: TaskRecurUnit | null;
  recurDays: readonly TaskWeekday[];
}

export interface NextRecurringDates {
  nextDoDate: string;
  nextDueDate: string | null;
}

/**
 * Computes the next fixed-schedule occurrence strictly after `completedDate`.
 * Steps from the original anchor date (`k = 1, 2, ...`) so month-end dates
 * (e.g. Jan 31 -> Feb 28 -> Mar 31) never drift, and preserves any lead-time
 * gap `dueDate - doDate`.
 */
export function computeNextRecurringDates(
  input: ComputeNextRecurringInput,
): NextRecurringDates | null {
  const interval =
    input.recurInterval && input.recurInterval > 0
      ? Math.trunc(input.recurInterval)
      : input.recurDays.length > 0
        ? 1
        : null;
  const unit: TaskRecurUnit | null =
    input.recurUnit ?? (input.recurDays.length > 0 ? "week" : null);

  if (!interval || !unit) return null;
  if (!isValidIsoDate(input.completedDate)) return null;

  const hasDo = isValidIsoDate(input.doDate);
  const hasDue = isValidIsoDate(input.dueDate);
  const leadDays = hasDo && hasDue ? diffDaysIso(input.doDate!, input.dueDate!) : null;
  const anchor = hasDo ? input.doDate! : hasDue ? input.dueDate! : input.completedDate;
  const normDays = normalizeRecurDays(input.recurDays);

  let nextPrimary: string;

  if (unit === "week" && normDays.length > 0) {
    const allowedIndices = new Set(normDays.map((w) => getWeekdayIndex(w)));
    // Align to Sunday of the anchor's week so `weekIndex % interval === 0` defines active weeks
    const anchorDate = parseIsoUtc(anchor);
    const anchorWeekStartMs =
      anchorDate.getTime() - anchorDate.getUTCDay() * MS_PER_DAY;

    let candidate = addDaysIso(anchor, 1);
    // Walk forward until candidate is strictly > completedDate AND falls on an allowed weekday in a matching interval week
    if (candidate <= input.completedDate) {
      candidate = addDaysIso(input.completedDate, 1);
    }

    let found: string | null = null;
    const maxSteps = interval * 7 + 14;
    for (let step = 0; step < maxSteps; step += 1) {
      const cDate = parseIsoUtc(candidate);
      const dow = cDate.getUTCDay();
      if (allowedIndices.has(dow)) {
        const cWeekStartMs = cDate.getTime() - dow * MS_PER_DAY;
        const weeksDiff = Math.round(
          (cWeekStartMs - anchorWeekStartMs) / (7 * MS_PER_DAY),
        );
        if (weeksDiff >= 0 && weeksDiff % interval === 0) {
          found = candidate;
          break;
        }
      }
      candidate = addDaysIso(candidate, 1);
    }
    nextPrimary = found ?? addDaysIso(input.completedDate, interval * 7);
  } else {
    let k = 1;
    let candidate = anchor;
    // Safety cap of 5000 steps avoids runaway loops for extremely old anchors
    while (k <= 5000) {
      if (unit === "day") {
        candidate = addDaysIso(anchor, k * interval);
      } else if (unit === "week") {
        candidate = addDaysIso(anchor, k * interval * 7);
      } else if (unit === "month") {
        candidate = addMonthsClampedIso(anchor, k * interval);
      } else {
        candidate = addYearsClampedIso(anchor, k * interval);
      }
      if (candidate > input.completedDate) {
        break;
      }
      k += 1;
    }
    if (candidate <= input.completedDate) {
      candidate = addDaysIso(input.completedDate, 1);
    }
    nextPrimary = candidate;
  }

  if (hasDo) {
    return {
      nextDoDate: nextPrimary,
      nextDueDate: leadDays !== null ? addDaysIso(nextPrimary, leadDays) : null,
    };
  }
  if (hasDue) {
    return {
      nextDoDate: nextPrimary,
      nextDueDate: nextPrimary,
    };
  }
  return {
    nextDoDate: nextPrimary,
    nextDueDate: null,
  };
}

export function formatRecurrenceSummary(
  recurInterval: number | null,
  recurUnit: TaskRecurUnit | null,
  recurDays: readonly TaskWeekday[],
): string | null {
  const normDays = normalizeRecurDays(recurDays);
  const interval =
    recurInterval && recurInterval > 0
      ? Math.trunc(recurInterval)
      : normDays.length > 0
        ? 1
        : null;
  const unit: TaskRecurUnit | null =
    recurUnit ?? (normDays.length > 0 ? "week" : null);

  if (!interval || !unit) return null;

  if (unit === "week" && normDays.length > 0) {
    const isWeekdays =
      normDays.length === 5 &&
      !normDays.includes("Sat") &&
      !normDays.includes("Sun");
    if (interval === 1 && isWeekdays) return "Weekdays";
    if (interval === 1 && normDays.length === 7) return "Daily";
    const dayStr = normDays.join(", ");
    return interval === 1
      ? `Every ${dayStr}`
      : `Every ${interval}w on ${dayStr}`;
  }

  if (interval === 1) {
    if (unit === "day") return "Daily";
    if (unit === "week") return "Weekly";
    if (unit === "month") return "Monthly";
    return "Yearly";
  }

  return `Every ${interval} ${unit}s`;
}
