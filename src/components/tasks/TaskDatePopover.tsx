import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { addDaysIso, isValidIsoDate } from "../../../shared/taskRecurrence.js";
import { Icon } from "../Icon.js";

export interface TaskDatePopoverProps {
  anchorEl: HTMLElement | null;
  value: string | null;
  localToday: string;
  label: string;
  mode?: "schedule" | "past";
  onSelect: (isoDate: string | null) => void;
  onClose: () => void;
}

const WEEKDAY_HEADERS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function parseYearMonth(iso: string): { year: number; month: number } {
  const parts = iso.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  return {
    year: Number.isFinite(year) ? year : new Date().getFullYear(),
    month: Number.isFinite(month) && month >= 0 && month <= 11 ? month : 0,
  };
}

function toIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function TaskDatePopover({
  anchorEl,
  value,
  localToday,
  label,
  mode = "schedule",
  onSelect,
  onClose,
}: TaskDatePopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const initialDate = value && isValidIsoDate(value) ? value : localToday;
  const [view, setView] = useState<{ year: number; month: number }>(() =>
    parseYearMonth(initialDate),
  );
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  useEffect(() => {
    const nextIso = value && isValidIsoDate(value) ? value : localToday;
    setView(parseYearMonth(nextIso));
  }, [value, localToday, anchorEl]);

  useLayoutEffect(() => {
    if (!anchorEl) return;
    const updatePosition = () => {
      const rect = anchorEl.getBoundingClientRect();
      const popWidth = 264;
      const popHeight = 304;
      const pad = 8;

      let left = rect.right - popWidth;
      if (left < pad) left = rect.left;
      if (left + popWidth > window.innerWidth - pad) {
        left = window.innerWidth - popWidth - pad;
      }
      if (left < pad) left = pad;

      let top = rect.bottom + 6;
      if (top + popHeight > window.innerHeight - pad) {
        const above = rect.top - popHeight - 6;
        top = above >= pad ? above : Math.max(pad, window.innerHeight - popHeight - pad);
      }

      setCoords({ top, left });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchorEl]);

  useEffect(() => {
    if (!anchorEl) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    const timer = window.setTimeout(() => {
      document.addEventListener("mousedown", onMouseDown);
    }, 0);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchorEl, onClose]);

  const localTomorrow = useMemo(() => addDaysIso(localToday, 1), [localToday]);
  const nextWeek = useMemo(() => addDaysIso(localToday, 7), [localToday]);
  const localYesterday = useMemo(() => addDaysIso(localToday, -1), [localToday]);
  const lastWeek = useMemo(() => addDaysIso(localToday, -7), [localToday]);

  const calendarCells = useMemo(() => {
    const firstDayWeekday = new Date(Date.UTC(view.year, view.month, 1)).getUTCDay();
    const daysInMonth = new Date(Date.UTC(view.year, view.month + 1, 0)).getUTCDate();
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < firstDayWeekday; i++) {
      cells.push({ iso: null, day: null });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ iso: toIso(view.year, view.month, d), day: d });
    }
    return cells;
  }, [view]);

  if (!anchorEl) return null;

  const shiftMonth = (delta: number) => {
    setView((prev) => {
      const dt = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() };
    });
  };

  const handlePick = (iso: string | null) => {
    onSelect(iso);
    onClose();
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="dc-date-popover"
      role="dialog"
      aria-label={`Select ${label}`}
      style={{ top: coords.top, left: coords.left }}
      data-testid="task-date-popover"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="dc-date-popover-title">{label}</div>

      <div
        className={`dc-date-popover-shortcuts${mode === "past" ? " is-past" : ""}`}
      >
        {mode === "past" ? (
          <>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === localToday ? " is-active" : ""}`}
              onClick={() => handlePick(localToday)}
              data-testid="date-popover-today"
            >
              Today
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === localYesterday ? " is-active" : ""}`}
              onClick={() => handlePick(localYesterday)}
              data-testid="date-popover-yesterday"
            >
              Yesterday
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === lastWeek ? " is-active" : ""}`}
              onClick={() => handlePick(lastWeek)}
              data-testid="date-popover-last-week"
            >
              -7d
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === localToday ? " is-active" : ""}`}
              onClick={() => handlePick(localToday)}
              data-testid="date-popover-today"
            >
              Today
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === localTomorrow ? " is-active" : ""}`}
              onClick={() => handlePick(localTomorrow)}
              data-testid="date-popover-tomorrow"
            >
              Tomorrow
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === nextWeek ? " is-active" : ""}`}
              onClick={() => handlePick(nextWeek)}
              data-testid="date-popover-next-week"
            >
              +7d
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${value === null ? " is-active" : ""}`}
              onClick={() => handlePick(null)}
              data-testid="date-popover-clear"
            >
              Clear
            </button>
          </>
        )}
      </div>

      <div className="dc-date-popover-head">
        <button
          type="button"
          className="dc-icon-btn"
          aria-label="Previous month"
          onClick={() => shiftMonth(-1)}
        >
          <Icon name="chevronLeft" size={14} />
        </button>
        <span className="dc-date-popover-month">
          {MONTH_NAMES[view.month]} {view.year}
        </span>
        <button
          type="button"
          className="dc-icon-btn"
          aria-label="Next month"
          onClick={() => shiftMonth(1)}
        >
          <Icon name="chevronRight" size={14} />
        </button>
      </div>

      <div className="dc-date-popover-weekdays" aria-hidden="true">
        {WEEKDAY_HEADERS.map((wd) => (
          <span key={wd}>{wd}</span>
        ))}
      </div>

      <div className="dc-date-popover-grid">
        {calendarCells.map((cell, idx) =>
          cell.iso ? (
            <button
              key={cell.iso}
              type="button"
              className={`dc-date-popover-day dc-mono${
                cell.iso === value ? " is-selected" : ""
              }${cell.iso === localToday ? " is-today" : ""}`}
              onClick={() => handlePick(cell.iso)}
              data-testid={`date-popover-day-${cell.iso}`}
              aria-label={cell.iso}
              aria-pressed={cell.iso === value}
            >
              {cell.day}
            </button>
          ) : (
            <span key={`pad-${idx}`} className="dc-date-popover-pad" />
          ),
        )}
      </div>
    </div>,
    (document.querySelector(".dc-root") as HTMLElement | null) ?? document.body,
  );
}
