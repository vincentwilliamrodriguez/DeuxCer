import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { addDaysIso, isValidIsoDate } from "../../../shared/taskRecurrence.js";
import { Icon } from "../Icon.js";

export interface TaskDatePopoverDualConfig {
  activeField: "doDate" | "dueDate";
  doDate: string | null;
  dueDate: string | null;
  onSelectField: (field: "doDate" | "dueDate", isoDate: string | null) => void;
}

export interface TaskDatePopoverProps {
  anchorEl: HTMLElement | null;
  value: string | null;
  localToday: string;
  label: string;
  mode?: "schedule" | "past";
  dualDate?: TaskDatePopoverDualConfig;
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
  dualDate,
  onSelect,
  onClose,
}: TaskDatePopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const [activeField, setActiveField] = useState<"doDate" | "dueDate">(
    dualDate?.activeField ?? "doDate",
  );
  const effectiveValue = dualDate
    ? activeField === "dueDate"
      ? dualDate.dueDate
      : dualDate.doDate
    : value;
  const effectiveLabel = dualDate
    ? activeField === "dueDate"
      ? "Due date"
      : "Do date"
    : label;
  const initialDate =
    effectiveValue && isValidIsoDate(effectiveValue)
      ? effectiveValue
      : localToday;
  const [view, setView] = useState<{ year: number; month: number }>(() =>
    parseYearMonth(initialDate),
  );
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  useEffect(() => {
    if (!anchorEl) return;
    const nextField = dualDate?.activeField ?? "doDate";
    setActiveField(nextField);
    const fieldVal = dualDate
      ? nextField === "dueDate"
        ? dualDate.dueDate
        : dualDate.doDate
      : value;
    const nextIso = fieldVal && isValidIsoDate(fieldVal) ? fieldVal : localToday;
    setView(parseYearMonth(nextIso));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorEl, dualDate?.activeField, localToday]);

  useLayoutEffect(() => {
    if (!anchorEl) return;
    const updatePosition = () => {
      const rect = anchorEl.getBoundingClientRect();
      const popWidth = 316;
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
    if (dualDate) {
      dualDate.onSelectField(activeField, iso);
    } else {
      onSelect(iso);
    }
    onClose();
  };

  const handleSwitchField = (nextField: "doDate" | "dueDate") => {
    if (!dualDate) return;
    setActiveField(nextField);
    const fieldVal =
      nextField === "dueDate" ? dualDate.dueDate : dualDate.doDate;
    const nextIso =
      fieldVal && isValidIsoDate(fieldVal) ? fieldVal : localToday;
    setView(parseYearMonth(nextIso));
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="dc-date-popover"
      role="dialog"
      aria-label={`Select ${effectiveLabel}`}
      style={{ top: coords.top, left: coords.left }}
      data-testid="task-date-popover"
      onClick={(e) => e.stopPropagation()}
    >
      {dualDate && mode !== "past" ? (
        <div className="dc-date-popover-topbar">
          <div
            className="dc-date-popover-tabs"
            role="tablist"
            aria-label="Choose Do or Due date"
            data-testid="date-popover-field-tabs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeField === "doDate"}
              className={`dc-date-popover-tab${activeField === "doDate" ? " is-active" : ""}`}
              onClick={() => handleSwitchField("doDate")}
              data-testid="date-popover-tab-do"
            >
              Do
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeField === "dueDate"}
              className={`dc-date-popover-tab${activeField === "dueDate" ? " is-active" : ""}`}
              onClick={() => handleSwitchField("dueDate")}
              data-testid="date-popover-tab-due"
            >
              Due
            </button>
          </div>
          <div className="dc-date-popover-shortcuts">
            <button
              type="button"
              className={`dc-date-shortcut-btn${effectiveValue === localToday ? " is-active" : ""}`}
              onClick={() => handlePick(localToday)}
              data-testid="date-popover-today"
            >
              Today
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${effectiveValue === localTomorrow ? " is-active" : ""}`}
              onClick={() => handlePick(localTomorrow)}
              title="Tomorrow"
              data-testid="date-popover-tomorrow"
            >
              Tom
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${effectiveValue === nextWeek ? " is-active" : ""}`}
              onClick={() => handlePick(nextWeek)}
              data-testid="date-popover-next-week"
            >
              +7d
            </button>
            <button
              type="button"
              className={`dc-date-shortcut-btn${effectiveValue === null ? " is-active" : ""}`}
              onClick={() => handlePick(null)}
              data-testid="date-popover-clear"
            >
              Clear
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="dc-date-popover-title">{effectiveLabel}</div>
          <div
            className={`dc-date-popover-shortcuts${mode === "past" ? " is-past" : ""}`}
          >
            {mode === "past" ? (
              <>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === localToday ? " is-active" : ""}`}
                  onClick={() => handlePick(localToday)}
                  data-testid="date-popover-today"
                >
                  Today
                </button>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === localYesterday ? " is-active" : ""}`}
                  onClick={() => handlePick(localYesterday)}
                  data-testid="date-popover-yesterday"
                >
                  Yesterday
                </button>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === lastWeek ? " is-active" : ""}`}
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
                  className={`dc-date-shortcut-btn${effectiveValue === localToday ? " is-active" : ""}`}
                  onClick={() => handlePick(localToday)}
                  data-testid="date-popover-today"
                >
                  Today
                </button>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === localTomorrow ? " is-active" : ""}`}
                  onClick={() => handlePick(localTomorrow)}
                  title="Tomorrow"
                  data-testid="date-popover-tomorrow"
                >
                  Tom
                </button>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === nextWeek ? " is-active" : ""}`}
                  onClick={() => handlePick(nextWeek)}
                  data-testid="date-popover-next-week"
                >
                  +7d
                </button>
                <button
                  type="button"
                  className={`dc-date-shortcut-btn${effectiveValue === null ? " is-active" : ""}`}
                  onClick={() => handlePick(null)}
                  data-testid="date-popover-clear"
                >
                  Clear
                </button>
              </>
            )}
          </div>
        </>
      )}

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
                cell.iso === effectiveValue ? " is-selected" : ""
              }${cell.iso === localToday ? " is-today" : ""}`}
              onClick={() => handlePick(cell.iso)}
              data-testid={`date-popover-day-${cell.iso}`}
              aria-label={cell.iso}
              aria-pressed={cell.iso === effectiveValue}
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
