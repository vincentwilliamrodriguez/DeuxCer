import { useRef, useState } from "react";
import {
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import { formatRecurrenceSummary } from "../../../shared/taskRecurrence.js";
import type { TaskRecord, UpdateTaskRequest } from "../../../shared/types.js";
import {
  formatEffortMinutes,
  formatTaskDateLabel,
  isTaskOverdue,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";

export interface TaskRowProps {
  task: TaskRecord;
  localToday: string;
  readOnly: boolean;
  showProject?: boolean;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelect?: (task: TaskRecord, shiftKey: boolean) => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
  onComplete: (task: TaskRecord) => void;
  onUncomplete?: (task: TaskRecord) => void;
  onOpenDetail: (task: TaskRecord) => void;
  onOpenProjectDetail?: (projectId: number) => void;
  onQuickUpdate?: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture?: (parentTask: TaskRecord) => void;
}

const STATUS_LABELS: Record<string, string> = {
  doing: "Doing",
  waiting: "Waiting",
};

interface DatePickerState {
  targetTask: TaskRecord;
  field: "doDate" | "dueDate";
  anchorEl: HTMLElement;
}

export function TaskRow({
  task,
  localToday,
  readOnly,
  showProject = true,
  selectMode = false,
  selectedIds,
  onToggleSelect,
  revealedTaskId = null,
  onRevealTask,
  onComplete,
  onUncomplete,
  onOpenDetail,
  onOpenProjectDetail,
  onQuickUpdate,
  onAddSubtaskQuickCapture,
}: TaskRowProps) {
  const [expanded, setExpanded] = useState(true);
  const [datePicker, setDatePicker] = useState<DatePickerState | null>(null);
  const holdTimerRef = useRef<number | null>(null);
  const heldRef = useRef(false);

  const isDone = task.status === "done";
  const overdue = isTaskOverdue(task, localToday);
  const recurSummary = formatRecurrenceSummary(
    task.recurInterval,
    task.recurUnit,
    task.recurDays,
  );
  const effortLabel = formatEffortMinutes(task.effortMinutes);
  const doLabel = formatTaskDateLabel(task.doDate, localToday);
  const dueLabel = formatTaskDateLabel(task.dueDate, localToday);
  const hasSubtasks = task.subtaskCount > 0;
  const subtasks = task.subtasks ?? [];
  const priorityStars = TASK_PRIORITY_ASTERISKS[task.priority];
  const projectDisplay = task.projectCode || task.projectName;

  const isSelected = Boolean(selectMode && !isDone && selectedIds?.has(task.id));
  const isRevealed = Boolean(
    revealedTaskId === task.id ||
      (datePicker && datePicker.targetTask.id === task.id),
  );

  const hasMeta =
    (showProject && Boolean(projectDisplay)) ||
    Boolean(priorityStars) ||
    task.taskType !== "general" ||
    Boolean(STATUS_LABELS[task.status]) ||
    Boolean(effortLabel) ||
    Boolean(recurSummary);

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  const handleRowPointerDown = (
    targetId: number,
    e: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (selectMode || e.pointerType !== "touch") return;
    heldRef.current = false;
    clearHoldTimer();
    holdTimerRef.current = window.setTimeout(() => {
      heldRef.current = true;
      onRevealTask?.(targetId);
    }, 260);
  };

  const handleRowPointerEnd = () => {
    clearHoldTimer();
  };

  const handleRowClick = (
    targetTask: TaskRecord,
    e: React.MouseEvent<HTMLDivElement>,
  ) => {
    if (selectMode && targetTask.status !== "done" && onToggleSelect) {
      onToggleSelect(targetTask, e.shiftKey);
      return;
    }
    if (heldRef.current) {
      heldRef.current = false;
      return;
    }
    // Only toggle reveal when tapping the row background (not buttons inside)
    const target = e.target as HTMLElement | null;
    if (target && target.closest("button")) return;
    if (onRevealTask) {
      onRevealTask(revealedTaskId === targetTask.id ? null : targetTask.id);
    }
  };

  const handleCheckClick = (e: React.MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    if (selectMode && !isDone && onToggleSelect) {
      onToggleSelect(task, e.shiftKey);
      return;
    }
    if (readOnly) return;
    if (isDone) {
      onUncomplete?.(task);
    } else {
      onComplete(task);
    }
  };

  const openDatePicker = (
    targetTask: TaskRecord,
    field: "doDate" | "dueDate",
    e: React.MouseEvent<HTMLButtonElement>,
  ) => {
    if (selectMode) {
      e.stopPropagation();
      if (targetTask.status !== "done" && onToggleSelect) {
        onToggleSelect(targetTask, e.shiftKey);
      }
      return;
    }
    if (readOnly || !onQuickUpdate) return;
    e.stopPropagation();
    const btn = e.currentTarget;
    setDatePicker((prev) =>
      prev &&
      prev.targetTask.id === targetTask.id &&
      prev.field === field
        ? null
        : { targetTask, field, anchorEl: btn },
    );
  };

  return (
    <div
      className={[
        "dc-task-item",
        isDone ? "is-done" : "",
        overdue ? "is-overdue" : "",
        selectMode ? "is-select-mode" : "",
        isSelected ? "is-selected-batch" : "",
        isRevealed ? "is-revealed" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-testid={`task-row-${task.id}`}
    >
      <div
        className="dc-task-row"
        onPointerDown={(e) => handleRowPointerDown(task.id, e)}
        onPointerUp={handleRowPointerEnd}
        onPointerCancel={handleRowPointerEnd}
        onPointerLeave={handleRowPointerEnd}
        onClick={(e) => handleRowClick(task, e)}
      >
        {selectMode && !isDone ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={isSelected}
            className={`dc-task-select-check${isSelected ? " is-checked" : ""}`}
            aria-label={`Select "${task.title}"`}
            onClick={handleCheckClick}
            data-testid={`select-task-${task.id}`}
          >
            {isSelected && <Icon name="check" size={11} />}
          </button>
        ) : (
          <button
            type="button"
            className={`dc-task-check is-prio-${task.priority}${isDone ? " is-checked" : ""}`}
            aria-label={
              isDone
                ? `Mark "${task.title}" incomplete`
                : `Complete "${task.title}"`
            }
            disabled={readOnly}
            onClick={handleCheckClick}
            data-testid={`task-check-${task.id}`}
          >
            {isDone && <Icon name="check" size={11} />}
          </button>
        )}

        <div className="dc-task-main">
          <div className="dc-task-title-line">
            <button
              type="button"
              className="dc-task-title-btn"
              onClick={(e) => {
                if (selectMode && !isDone && onToggleSelect) {
                  e.stopPropagation();
                  onToggleSelect(task, e.shiftKey);
                  return;
                }
                onOpenDetail(task);
              }}
              data-testid={`task-open-${task.id}`}
            >
              {task.title}
            </button>
            {priorityStars && (
              <span
                className={`dc-prio-stars dc-dim-meta is-prio-${task.priority}`}
                title={`${TASK_PRIORITY_LABELS[task.priority]} priority`}
                aria-label={`${TASK_PRIORITY_LABELS[task.priority]} priority`}
                data-testid={`task-priority-${task.id}`}
              >
                {priorityStars}
              </span>
            )}
            {hasSubtasks && (
              <button
                type="button"
                className="dc-task-subtask-toggle dc-dim-meta dc-mono"
                aria-expanded={expanded}
                onClick={(e) => {
                  e.stopPropagation();
                  setExpanded((v) => !v);
                }}
                data-testid={`task-subtasks-toggle-${task.id}`}
                title={expanded ? "Collapse subtasks" : "Expand subtasks"}
              >
                <Icon
                  name={expanded ? "chevronDown" : "chevronRight"}
                  size={12}
                />
                <span>
                  {task.subtaskCompletedCount}/{task.subtaskCount}
                </span>
              </button>
            )}
          </div>

          {hasMeta && (
            <div className="dc-task-meta-inline dc-dim-meta">
              {showProject &&
                projectDisplay &&
                (onOpenProjectDetail && task.effectiveProjectId && !selectMode ? (
                  <button
                    type="button"
                    className="dc-task-meta-item dc-task-meta-project dc-task-project-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenProjectDetail(task.effectiveProjectId!);
                    }}
                    title={`Open ${task.projectName || projectDisplay}`}
                    data-testid={`task-project-btn-${task.id}`}
                  >
                    {task.projectEmoji ? (
                      <span className="dc-project-emoji" aria-hidden="true">
                        {task.projectEmoji}
                      </span>
                    ) : (
                      <span
                        className="dc-task-color-dot"
                        style={{ background: task.projectColorHex ?? "#10b981" }}
                        aria-hidden="true"
                      />
                    )}
                    <span>{projectDisplay}</span>
                  </button>
                ) : (
                  <span className="dc-task-meta-item dc-task-meta-project">
                    {task.projectEmoji ? (
                      <span className="dc-project-emoji" aria-hidden="true">
                        {task.projectEmoji}
                      </span>
                    ) : (
                      <span
                        className="dc-task-color-dot"
                        style={{ background: task.projectColorHex ?? "#10b981" }}
                        aria-hidden="true"
                      />
                    )}
                    <span>{projectDisplay}</span>
                  </span>
                ))}

              {task.taskType !== "general" && (
                <span className="dc-task-meta-item">
                  {TASK_TYPE_LABELS[task.taskType]}
                </span>
              )}

              {STATUS_LABELS[task.status] && (
                <span className="dc-task-meta-item is-status">
                  {STATUS_LABELS[task.status]}
                </span>
              )}

              {effortLabel && (
                <span className="dc-task-meta-item dc-mono">
                  ~{effortLabel}
                </span>
              )}

              {recurSummary && (
                <span
                  className="dc-task-meta-item"
                  title={`Fixed recurrence: ${recurSummary}`}
                >
                  <Icon name="repeat" size={11} />
                  <span>{recurSummary}</span>
                </span>
              )}
            </div>
          )}
        </div>

        <div className="dc-task-right">
          {doLabel && (
            <button
              type="button"
              className={`dc-task-date-btn dc-dim-meta dc-mono${
                !isDone && task.doDate && task.doDate < localToday
                  ? " is-overdue"
                  : task.doDate === localToday
                    ? " is-today"
                    : ""
              }`}
              disabled={readOnly}
              onClick={(e) => openDatePicker(task, "doDate", e)}
              title={readOnly ? `Do date: ${task.doDate}` : "Change Do date"}
              data-testid={`task-do-date-${task.id}`}
            >
              Do {doLabel}
            </button>
          )}
          {dueLabel && (
            <button
              type="button"
              className={`dc-task-date-btn dc-dim-meta dc-mono is-due${
                !isDone && task.dueDate && task.dueDate < localToday
                  ? " is-overdue"
                  : task.dueDate === localToday
                    ? " is-today"
                    : ""
              }`}
              disabled={readOnly}
              onClick={(e) => openDatePicker(task, "dueDate", e)}
              title={readOnly ? `Due date: ${task.dueDate}` : "Change Due date"}
              data-testid={`task-due-date-${task.id}`}
            >
              Due {dueLabel}
            </button>
          )}
          {!doLabel && !dueLabel && !readOnly && onQuickUpdate && !selectMode && (
            <button
              type="button"
              className="dc-task-date-btn dc-dim-meta is-empty-date"
              onClick={(e) => openDatePicker(task, "doDate", e)}
              aria-label="Set Do or Due date"
              title="Set Do or Due date"
              data-testid={`task-set-date-${task.id}`}
            >
              <Icon name="calendar" size={13} />
            </button>
          )}
        </div>
      </div>

      {hasSubtasks &&
        expanded &&
        (subtasks.length > 0 ||
          (!readOnly && Boolean(onAddSubtaskQuickCapture) && !selectMode)) && (
        <div
          className="dc-task-subtasks-list"
          data-testid={`task-subtasks-list-${task.id}`}
        >
          {subtasks.map((sub) => {
            const subDone = sub.status === "done";
            const subDoLabel = formatTaskDateLabel(sub.doDate, localToday);
            const subDueLabel = formatTaskDateLabel(sub.dueDate, localToday);
            const subStars = TASK_PRIORITY_ASTERISKS[sub.priority];
            const subSelected = Boolean(
              selectMode && !subDone && selectedIds?.has(sub.id),
            );
            const subRevealed = Boolean(
              revealedTaskId === sub.id ||
                (datePicker && datePicker.targetTask.id === sub.id),
            );
            return (
              <div
                key={sub.id}
                className={[
                  "dc-task-subtask-row",
                  subDone ? "is-done" : "",
                  subSelected ? "is-selected-batch" : "",
                  subRevealed ? "is-revealed" : "",
                ]
                  .filter(Boolean)
                  .join(" ")}
                data-testid={`subtask-row-${sub.id}`}
                onPointerDown={(e) => handleRowPointerDown(sub.id, e)}
                onPointerUp={handleRowPointerEnd}
                onPointerCancel={handleRowPointerEnd}
                onPointerLeave={handleRowPointerEnd}
                onClick={(e) => handleRowClick(sub, e)}
              >
                {selectMode && !subDone ? (
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={subSelected}
                    className={`dc-task-select-check is-sm${subSelected ? " is-checked" : ""}`}
                    aria-label={`Select subtask "${sub.title}"`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSelect?.(sub, e.shiftKey);
                    }}
                    data-testid={`select-task-${sub.id}`}
                  >
                    {subSelected && <Icon name="check" size={10} />}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={`dc-task-check is-sm is-prio-${sub.priority}${subDone ? " is-checked" : ""}`}
                    aria-label={
                      subDone
                        ? `Mark subtask "${sub.title}" incomplete`
                        : `Complete subtask "${sub.title}"`
                    }
                    disabled={readOnly}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (readOnly) return;
                      if (subDone) {
                        onUncomplete?.(sub);
                      } else {
                        onComplete(sub);
                      }
                    }}
                    data-testid={`task-check-${sub.id}`}
                  >
                    {subDone && <Icon name="check" size={10} />}
                  </button>
                )}
                <div className="dc-task-subtask-main">
                  <button
                    type="button"
                    className="dc-task-subtask-title"
                    onClick={(e) => {
                      if (selectMode && !subDone && onToggleSelect) {
                        e.stopPropagation();
                        onToggleSelect(sub, e.shiftKey);
                        return;
                      }
                      onOpenDetail(sub);
                    }}
                    data-testid={`task-open-${sub.id}`}
                  >
                    {sub.title}
                  </button>
                  {subStars && (
                    <span
                      className={`dc-prio-stars dc-dim-meta is-prio-${sub.priority}`}
                      title={`${TASK_PRIORITY_LABELS[sub.priority]} priority`}
                      aria-label={`${TASK_PRIORITY_LABELS[sub.priority]} priority`}
                    >
                      {subStars}
                    </span>
                  )}
                </div>
                {sub.effortMinutes && (
                  <span className="dc-task-meta-item dc-dim-meta dc-mono">
                    ~{formatEffortMinutes(sub.effortMinutes)}
                  </span>
                )}
                {(subDoLabel || (!subDueLabel && !readOnly && onQuickUpdate && !selectMode)) && (
                  <button
                    type="button"
                    className={`dc-task-date-btn dc-dim-meta is-sm dc-mono${
                      !subDone && sub.doDate && sub.doDate < localToday
                        ? " is-overdue"
                        : sub.doDate === localToday
                          ? " is-today"
                          : !sub.doDate
                            ? " is-empty-date"
                            : ""
                    }`}
                    disabled={readOnly}
                    onClick={(e) => openDatePicker(sub, "doDate", e)}
                    title={
                      sub.doDate
                        ? readOnly
                          ? `Do date: ${sub.doDate}`
                          : "Change Do or Due date"
                        : "Set Do or Due date"
                    }
                    data-testid={`subtask-do-date-${sub.id}`}
                  >
                    {subDoLabel ? (
                      <>Do {subDoLabel}</>
                    ) : (
                      <Icon name="calendar" size={12} />
                    )}
                  </button>
                )}
                {subDueLabel && (
                  <button
                    type="button"
                    className={`dc-task-date-btn dc-dim-meta is-sm is-due dc-mono${
                      !subDone && sub.dueDate && sub.dueDate < localToday
                        ? " is-overdue"
                        : sub.dueDate === localToday
                          ? " is-today"
                          : ""
                    }`}
                    disabled={readOnly}
                    onClick={(e) => openDatePicker(sub, "dueDate", e)}
                    title={
                      readOnly
                        ? `Due date: ${sub.dueDate}`
                        : "Change Do or Due date"
                    }
                    data-testid={`subtask-due-date-${sub.id}`}
                  >
                    Due {subDueLabel}
                  </button>
                )}
              </div>
            );
          })}

          {!readOnly && onAddSubtaskQuickCapture && !selectMode && (
            <button
              type="button"
              className="dc-task-add-wide-btn is-subtask"
              onClick={() => onAddSubtaskQuickCapture(task)}
              data-testid={`subtask-add-trigger-${task.id}`}
            >
              <Icon name="plus" size={12} />
              <span>Add Task</span>
            </button>
          )}
        </div>
      )}

      <TaskDatePopover
        anchorEl={datePicker?.anchorEl ?? null}
        value={
          datePicker
            ? datePicker.field === "doDate"
              ? datePicker.targetTask.doDate
              : datePicker.targetTask.dueDate
            : null
        }
        localToday={localToday}
        label={datePicker?.field === "dueDate" ? "Due date" : "Do date"}
        dualDate={
          datePicker && onQuickUpdate
            ? {
                activeField: datePicker.field,
                doDate: datePicker.targetTask.doDate,
                dueDate: datePicker.targetTask.dueDate,
                onSelectField: (field, nextIso) => {
                  onQuickUpdate(
                    datePicker.targetTask,
                    field === "dueDate"
                      ? { dueDate: nextIso }
                      : { doDate: nextIso },
                  );
                },
              }
            : undefined
        }
        onSelect={(nextIso) => {
          if (!datePicker || !onQuickUpdate) return;
          onQuickUpdate(
            datePicker.targetTask,
            datePicker.field === "dueDate"
              ? { dueDate: nextIso }
              : { doDate: nextIso },
          );
        }}
        onClose={() => setDatePicker(null)}
      />
    </div>
  );
}
