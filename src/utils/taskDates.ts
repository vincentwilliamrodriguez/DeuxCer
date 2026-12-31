import { addDaysIso, diffDaysIso, isValidIsoDate } from "../../shared/taskRecurrence.js";
import type { TaskRecord } from "../../shared/types.js";

/**
 * Returns today's date (`YYYY-MM-DD`) in the user's local browser timezone.
 */
export function getLocalTodayIso(now: Date = new Date()): string {
  const y = String(now.getFullYear()).padStart(4, "0");
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function getLocalTomorrowIso(localToday?: string): string {
  return addDaysIso(localToday ?? getLocalTodayIso(), 1);
}

const SHORT_WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SHORT_MONTHS = [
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

export function formatTaskDateLabel(
  iso: string | null | undefined,
  localToday: string,
): string {
  if (!iso || !isValidIsoDate(iso)) return "";
  const delta = diffDaysIso(localToday, iso);
  if (delta === 0) return "Today";
  if (delta === 1) return "Tomorrow";
  if (delta === -1) return "Yesterday";

  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const w = SHORT_WEEKDAYS[dt.getUTCDay()];
  const mon = SHORT_MONTHS[dt.getUTCMonth()];
  const todayYear = Number(localToday.slice(0, 4));
  if (y !== todayYear) {
    return `${mon} ${d}, ${y}`;
  }
  return `${w}, ${mon} ${d}`;
}

export function formatTaskGroupHeading(
  iso: string,
  localToday: string,
): string {
  if (!isValidIsoDate(iso)) return iso;
  const delta = diffDaysIso(localToday, iso);
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  const w = SHORT_WEEKDAYS[dt.getUTCDay()];
  const mon = SHORT_MONTHS[dt.getUTCMonth()];
  const datePart = `${w}, ${mon} ${d}`;
  if (delta === 0) return `Today · ${datePart}`;
  if (delta === 1) return `Tomorrow · ${datePart}`;
  return datePart;
}

export function formatEffortMinutes(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return "";
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`;
  if (minutes > 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return `${h}h ${m}m`;
  }
  return `${minutes}m`;
}

export function isTaskOverdue(task: TaskRecord, localToday: string): boolean {
  if (task.status === "done") return false;
  if (task.doDate && task.doDate < localToday) return true;
  if (task.dueDate && task.dueDate < localToday) return true;
  return false;
}

export function formatTimeFromIso(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return new Date(ms).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}
