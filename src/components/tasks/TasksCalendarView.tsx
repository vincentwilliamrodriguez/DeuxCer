import { useEffect, useMemo, useState } from "react";
import {
  buildCalendarDayMap,
  buildCalendarMonthGrid,
  getCalendarDayTasks,
  type CalendarDayItem,
} from "../../../shared/taskCalendar.js";
import type {
  TaskPriority,
  TaskRecord,
  TaskType,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import {
  formatEffortMinutes,
  formatTaskGroupHeading,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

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

const WEEKDAYS_LONG = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const WEEKDAYS_SHORT = ["S", "M", "T", "W", "T", "F", "S"] as const;

const MAX_DESKTOP_CHIPS = 3;
const MAX_MOBILE_DOTS = 3;

function parseYearMonth(iso: string): { year: number; month: number } {
  const parts = iso.split("-");
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  return {
    year: Number.isFinite(year) ? year : new Date().getFullYear(),
    month: Number.isFinite(month) && month >= 0 && month <= 11 ? month : 0,
  };
}

function getChipTitle(item: CalendarDayItem): string {
  const prefix =
    item.plotKind === "both"
      ? "Do & Due: "
      : item.plotKind === "due"
        ? "Due: "
        : "Do: ";
  const parentNote =
    item.isSubtask && item.parentTask ? ` (${item.parentTask.title})` : "";
  return `${prefix}${item.task.title}${parentNote}`;
}

export interface TasksCalendarViewProps {
  localToday: string;
  tasks: TaskRecord[];
  loading: boolean;
  readOnly: boolean;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelectTask?: (task: TaskRecord, shiftKey: boolean) => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
  hasActiveFilters: boolean;
  activeFilterPreset: {
    projectId?: number;
    priority?: TaskPriority;
    taskType?: TaskType;
  };
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onOpenProjectDetail: (projectId: number) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture: (parentTask: TaskRecord) => void;
  onOpenQuickCaptureWithPreset: (preset: {
    doDate?: string | null;
    projectId?: number | null;
    priority?: TaskPriority;
    taskType?: TaskType;
  }) => void;
}

export function TasksCalendarView({
  localToday,
  tasks,
  loading,
  readOnly,
  selectMode = false,
  selectedIds,
  onToggleSelectTask,
  revealedTaskId = null,
  onRevealTask,
  hasActiveFilters,
  activeFilterPreset,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onOpenProjectDetail,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenQuickCaptureWithPreset,
}: TasksCalendarViewProps) {
  const [viewMonth, setViewMonth] = useState<{ year: number; month: number }>(
    () => parseYearMonth(localToday),
  );
  const [selectedDate, setSelectedDate] = useState<string>(localToday);

  // Keep today selection aligned if localToday rolls over while untouched
  useEffect(() => {
    setSelectedDate((cur) => cur || localToday);
  }, [localToday]);

  const gridCells = useMemo(
    () => buildCalendarMonthGrid(viewMonth.year, viewMonth.month, localToday),
    [viewMonth.year, viewMonth.month, localToday],
  );

  const dayMap = useMemo(
    () => buildCalendarDayMap(tasks, localToday),
    [tasks, localToday],
  );

  const selectedBucket = dayMap.get(selectedDate) ?? null;
  const selectedDayTasks = useMemo(
    () => getCalendarDayTasks(tasks, selectedDate),
    [tasks, selectedDate],
  );

  const shiftMonth = (delta: number) => {
    setViewMonth((prev) => {
      const dt = new Date(Date.UTC(prev.year, prev.month + delta, 1));
      return { year: dt.getUTCFullYear(), month: dt.getUTCMonth() };
    });
  };

  const handleJumpToday = () => {
    setViewMonth(parseYearMonth(localToday));
    setSelectedDate(localToday);
  };

  const handleSelectCell = (iso: string, inMonth: boolean) => {
    setSelectedDate(iso);
    if (!inMonth) {
      setViewMonth(parseYearMonth(iso));
    }
  };

  const selectedEffortLabel = selectedBucket
    ? formatEffortMinutes(selectedBucket.totalEffortMinutes)
    : "";

  const isViewingCurrentMonth = (() => {
    const cur = parseYearMonth(localToday);
    return cur.year === viewMonth.year && cur.month === viewMonth.month;
  })();

  return (
    <div className="dc-cal-wrap" data-testid="tasks-calendar-view">
      {/* Minimalist Month Navigation & Micro-Legend */}
      <div className="dc-cal-header" data-testid="calendar-header">
        <div className="dc-cal-nav">
          <button
            type="button"
            className="dc-icon-btn dc-cal-nav-btn"
            aria-label="Previous month"
            title="Previous month"
            onClick={() => shiftMonth(-1)}
            data-testid="calendar-prev-month"
          >
            <Icon name="chevronLeft" size={15} />
          </button>
          <h3 className="dc-cal-month-label" data-testid="calendar-month-label">
            {MONTH_NAMES[viewMonth.month]} {viewMonth.year}
          </h3>
          <button
            type="button"
            className="dc-icon-btn dc-cal-nav-btn"
            aria-label="Next month"
            title="Next month"
            onClick={() => shiftMonth(1)}
            data-testid="calendar-next-month"
          >
            <Icon name="chevronRight" size={15} />
          </button>
          <button
            type="button"
            className={`dc-icon-btn dc-cal-nav-btn${isViewingCurrentMonth && selectedDate === localToday ? " is-active" : ""}`}
            aria-label="Jump to today"
            title="Jump to today"
            onClick={handleJumpToday}
            data-testid="calendar-jump-today"
          >
            <Icon name="sun" size={14} />
          </button>
        </div>

        <div className="dc-cal-legend" aria-label="Calendar markers">
          <span
            className="dc-cal-legend-item is-assessment"
            title="Assessment"
          >
            <Icon name="graduationCap" size={12} />
          </span>
          <span className="dc-cal-legend-item is-due" title="Due date">
            <Icon name="flag" size={11} />
          </span>
          <span className="dc-cal-legend-item" title="Overdue task">
            <span className="dc-cal-dot is-overdue" aria-hidden="true" />
          </span>
        </div>
      </div>

      {/* Month Grid */}
      <div
        className="dc-cal-grid-card"
        role="grid"
        aria-label={`${MONTH_NAMES[viewMonth.month]} ${viewMonth.year} calendar`}
        data-testid="calendar-month-grid"
      >
        <div className="dc-cal-weekdays" role="row">
          {WEEKDAYS_LONG.map((dayLong, idx) => (
            <div key={dayLong} className="dc-cal-weekday" role="columnheader">
              <span className="dc-cal-weekday-long">{dayLong}</span>
              <span className="dc-cal-weekday-short" aria-hidden="true">
                {WEEKDAYS_SHORT[idx]}
              </span>
            </div>
          ))}
        </div>

        <div className="dc-cal-grid">
          {gridCells.map((cell) => {
            const bucket = dayMap.get(cell.iso);
            const items = bucket?.items ?? [];
            const isSelected = cell.iso === selectedDate;
            const effortLabel = bucket
              ? formatEffortMinutes(bucket.totalEffortMinutes)
              : "";
            const overflowDesktop = Math.max(0, items.length - MAX_DESKTOP_CHIPS);
            const overflowMobile = Math.max(0, items.length - MAX_MOBILE_DOTS);

            const ariaParts = [cell.iso];
            if (items.length > 0) {
              ariaParts.push(
                `${items.length} ${items.length === 1 ? "task" : "tasks"}`,
              );
            }
            if (bucket?.assessmentCount) {
              ariaParts.push(`${bucket.assessmentCount} assessment`);
            }
            if (bucket?.overdueCount) {
              ariaParts.push(`${bucket.overdueCount} overdue`);
            }

            return (
              <button
                key={cell.iso}
                type="button"
                className={[
                  "dc-cal-cell",
                  !cell.inMonth ? "is-outside" : "",
                  cell.isToday ? "is-today" : "",
                  isSelected ? "is-selected" : "",
                  bucket && bucket.overdueCount > 0 ? "has-overdue" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                aria-label={ariaParts.join(", ")}
                aria-pressed={isSelected}
                onClick={() => handleSelectCell(cell.iso, cell.inMonth)}
                data-testid={`calendar-day-${cell.iso}`}
              >
                <div className="dc-cal-cell-top">
                  <span className="dc-cal-day-num dc-mono">{cell.day}</span>
                  {effortLabel && (
                    <span className="dc-cal-effort dc-mono">{effortLabel}</span>
                  )}
                </div>

                {items.length > 0 && (
                  <>
                    <div className="dc-cal-chips">
                      {items.slice(0, MAX_DESKTOP_CHIPS).map((item) => {
                        const chipClasses = [
                          "dc-cal-chip",
                          item.isOverdue ? "is-overdue" : "",
                          item.isAssessment ? "is-assessment" : "",
                          !item.isOverdue &&
                          !item.isAssessment &&
                          (item.plotKind === "due" || item.plotKind === "both")
                            ? "is-due"
                            : "",
                          item.isSubtask ? "is-subtask" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");

                        return (
                          <span
                            key={item.key}
                            className={chipClasses}
                            title={getChipTitle(item)}
                          >
                            {item.isAssessment ? (
                              <Icon
                                name="graduationCap"
                                size={10}
                                className="dc-cal-chip-icon"
                              />
                            ) : item.plotKind === "due" ||
                              item.plotKind === "both" ? (
                              <Icon
                                name="flag"
                                size={9}
                                className="dc-cal-chip-icon"
                              />
                            ) : item.task.projectEmoji ? (
                              <span
                                className="dc-cal-chip-emoji"
                                aria-hidden="true"
                              >
                                {item.task.projectEmoji}
                              </span>
                            ) : (
                              <span
                                className="dc-cal-chip-dot"
                                style={{
                                  background:
                                    item.task.projectColorHex ?? "#10b981",
                                }}
                                aria-hidden="true"
                              />
                            )}
                            <span className="dc-cal-chip-text">
                              {item.task.title}
                            </span>
                          </span>
                        );
                      })}
                      {overflowDesktop > 0 && (
                        <span className="dc-cal-more dc-mono">
                          +{overflowDesktop}
                        </span>
                      )}
                    </div>

                    <div className="dc-cal-dots" aria-hidden="true">
                      {items.slice(0, MAX_MOBILE_DOTS).map((item) => {
                        const dotCls = item.isOverdue
                          ? "is-overdue"
                          : item.isAssessment
                            ? "is-assessment"
                            : item.plotKind === "due" || item.plotKind === "both"
                              ? "is-due"
                              : "is-do";
                        return (
                          <span
                            key={item.key}
                            className={`dc-cal-dot ${dotCls}`}
                          />
                        );
                      })}
                      {overflowMobile > 0 && (
                        <span className="dc-cal-dots-more">+</span>
                      )}
                    </div>
                  </>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Day Detail List */}
      <div
        className="dc-tasks-group dc-cal-detail"
        data-testid="calendar-day-detail"
      >
        <div className="dc-tasks-group-head">
          <span>{formatTaskGroupHeading(selectedDate, localToday)}</span>
          <span className="dc-cal-detail-meta">
            <span className="dc-mono">
              {selectedBucket ? selectedBucket.items.length : 0}
              {selectedEffortLabel ? ` · ~${selectedEffortLabel}` : ""}
            </span>
            {!readOnly && (
              <button
                type="button"
                className="dc-icon-btn dc-cal-add-icon-btn"
                aria-label={`Add task for ${selectedDate}`}
                title="Add task"
                onClick={() =>
                  onOpenQuickCaptureWithPreset({
                    ...activeFilterPreset,
                    doDate: selectedDate,
                  })
                }
                data-testid="calendar-day-add-btn"
              >
                <Icon name="plus" size={13} />
              </button>
            )}
          </span>
        </div>

        {selectedDayTasks.length > 0 ? (
          <>
            <div className="dc-task-list" data-testid="calendar-day-task-list">
              {selectedDayTasks.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  localToday={localToday}
                  readOnly={readOnly}
                  selectMode={selectMode}
                  selectedIds={selectedIds}
                  onToggleSelect={onToggleSelectTask}
                  revealedTaskId={revealedTaskId}
                  onRevealTask={onRevealTask}
                  onComplete={onCompleteTask}
                  onUncomplete={onUncompleteTask}
                  onOpenDetail={onOpenTaskDetail}
                  onOpenProjectDetail={onOpenProjectDetail}
                  onQuickUpdate={onQuickUpdateTask}
                  onAddSubtaskQuickCapture={onAddSubtaskQuickCapture}
                />
              ))}
            </div>
            {!readOnly && (
              <button
                type="button"
                className="dc-task-add-wide-btn"
                onClick={() =>
                  onOpenQuickCaptureWithPreset({
                    ...activeFilterPreset,
                    doDate: selectedDate,
                  })
                }
                data-testid="calendar-day-add-wide-btn"
              >
                <Icon name="plus" size={13} />
                <span>Add Task</span>
              </button>
            )}
          </>
        ) : !loading ? (
          <div className="dc-tasks-empty" data-testid="calendar-day-empty">
            <Icon name="calendar" size={18} />
            <div className="dc-tasks-empty-title">
              {hasActiveFilters
                ? "No matching tasks on this day"
                : `No tasks on ${formatTaskGroupHeading(selectedDate, localToday)}`}
            </div>
            {!readOnly && (
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={() =>
                  onOpenQuickCaptureWithPreset({
                    ...activeFilterPreset,
                    doDate: selectedDate,
                  })
                }
                data-testid="calendar-day-add-wide-btn"
              >
                <Icon name="plus" size={13} />
                Add Task
              </button>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
