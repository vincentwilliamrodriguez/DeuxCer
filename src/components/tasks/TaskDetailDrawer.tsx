import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  formatEffortMinutes as formatSharedEffort,
  TASK_EFFORT_PRESETS,
  TASK_PRIORITIES,
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_RECUR_UNITS,
  TASK_STATUSES,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  TASK_WEEKDAYS,
} from "../../../shared/constants.js";
import type { QuickCaptureParentTaskCandidate } from "../../../shared/taskQuickCapture.js";
import { formatRecurrenceSummary } from "../../../shared/taskRecurrence.js";
import type {
  TaskPriority,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskRecurrenceRule,
  TaskRecurUnit,
  TaskStatus,
  TaskType,
  TaskWeekday,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap.js";
import { formatTaskDateLabel } from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";
import { TaskRow } from "./TaskRow.js";

export interface TaskDetailDrawerProps {
  task: TaskRecord | null;
  projects: TaskProjectSummaryRecord[];
  parentTaskCandidates?: readonly QuickCaptureParentTaskCandidate[];
  localToday: string;
  readOnly: boolean;
  quickCaptureOpen?: boolean;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelectMode?: () => void;
  onToggleSelectTask?: (task: TaskRecord, shiftKey: boolean) => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
  onClose: () => void;
  onSave: (id: number, body: UpdateTaskRequest) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onComplete: (task: TaskRecord) => void;
  onUncomplete: (task: TaskRecord) => void;
  onQuickUpdate?: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onOpenQuickCaptureForSubtask: (parentTask: TaskRecord) => void;
  onSelectSubtask: (subtask: TaskRecord) => void;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To Do",
  doing: "Doing",
  waiting: "Waiting",
  done: "Done",
};

function compareByUpdatedDesc(
  a: { updatedAt?: string },
  b: { updatedAt?: string },
): number {
  const au = a.updatedAt ?? "";
  const bu = b.updatedAt ?? "";
  if (au === bu) return 0;
  return bu.localeCompare(au);
}

type SaveState = "idle" | "saving" | "saved";

export function TaskDetailDrawer({
  task,
  projects,
  parentTaskCandidates = [],
  localToday,
  readOnly,
  quickCaptureOpen = false,
  selectMode = false,
  selectedIds,
  onToggleSelectMode,
  onToggleSelectTask,
  revealedTaskId = null,
  onRevealTask,
  onClose,
  onSave,
  onDelete,
  onComplete,
  onUncomplete,
  onQuickUpdate,
  onOpenQuickCaptureForSubtask,
  onSelectSubtask,
}: TaskDetailDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<TaskStatus>("todo");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [taskType, setTaskType] = useState<TaskType>("general");
  const [projectId, setProjectId] = useState<string>("");
  const [parentTaskId, setParentTaskId] = useState<string>("");
  const [doDate, setDoDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [effortMinutes, setEffortMinutes] = useState<number | null>(null);
  const [description, setDescription] = useState("");

  const [recurEnabled, setRecurEnabled] = useState(false);
  const [recurInterval, setRecurInterval] = useState<string>("1");
  const [recurUnit, setRecurUnit] = useState<TaskRecurUnit>("day");
  const [recurDays, setRecurDays] = useState<TaskWeekday[]>([]);

  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drawerDatePicker, setDrawerDatePicker] = useState<{
    anchorEl: HTMLElement;
    field: "doDate" | "dueDate";
  } | null>(null);

  const loadedTaskIdRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<{
    id: number;
    patch: UpdateTaskRequest;
  } | null>(null);
  const dirtyTextFieldsRef = useRef<Set<string>>(new Set());

  const flushAutoSave = useCallback(async () => {
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    const pending = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (!pending || readOnly) return;

    setSaveState("saving");
    setError(null);
    try {
      await onSave(pending.id, pending.patch);
      dirtyTextFieldsRef.current.clear();
      setSaveState("saved");
    } catch (err) {
      setSaveState("idle");
      setError(err instanceof Error ? err.message : "Could not save task.");
    }
  }, [onSave, readOnly]);

  const scheduleAutoSave = useCallback(
    (id: number, patch: UpdateTaskRequest, immediate = false) => {
      if (readOnly) return;
      const merged =
        pendingPatchRef.current && pendingPatchRef.current.id === id
          ? { ...pendingPatchRef.current.patch, ...patch }
          : { ...patch };
      pendingPatchRef.current = { id, patch: merged };

      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }

      if (immediate) {
        void flushAutoSave();
      } else {
        setSaveState("saving");
        debounceTimerRef.current = window.setTimeout(() => {
          void flushAutoSave();
        }, 400);
      }
    },
    [flushAutoSave, readOnly],
  );

  // Sync incoming task into local inputs; never clobber active typing in dirty text fields
  useEffect(() => {
    if (!task) {
      loadedTaskIdRef.current = null;
      pendingPatchRef.current = null;
      dirtyTextFieldsRef.current.clear();
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      return;
    }

    if (loadedTaskIdRef.current !== task.id) {
      // Flush previous task edits before loading new task
      if (loadedTaskIdRef.current !== null && pendingPatchRef.current) {
        void flushAutoSave();
      }
      loadedTaskIdRef.current = task.id;
      dirtyTextFieldsRef.current.clear();
      setTitle(task.title);
      setStatus(task.status);
      setPriority(task.priority);
      setTaskType(task.taskType);
      setProjectId(
        task.effectiveProjectId ? String(task.effectiveProjectId) : "",
      );
      setParentTaskId(task.parentTaskId ? String(task.parentTaskId) : "");
      setDoDate(task.doDate ?? "");
      setDueDate(task.dueDate ?? "");
      setEffortMinutes(task.effortMinutes ?? null);
      setDescription(task.description ?? "");
      setRecurEnabled(task.isRecurring);
      setRecurInterval(String(task.recurInterval ?? 1));
      setRecurUnit(task.recurUnit ?? "day");
      setRecurDays(task.recurDays ?? []);
      setConfirmDelete(false);
      setDrawerDatePicker(null);
      setError(null);
      setSaveState("idle");
      return;
    }

    // Same task updated externally (e.g., subtask toggle or date update)
    const dirty = dirtyTextFieldsRef.current;
    if (!dirty.has("title")) setTitle(task.title);
    if (!dirty.has("description")) setDescription(task.description ?? "");
    if (!dirty.has("recurInterval"))
      setRecurInterval(String(task.recurInterval ?? 1));
    setStatus(task.status);
    setPriority(task.priority);
    setTaskType(task.taskType);
    setProjectId(task.effectiveProjectId ? String(task.effectiveProjectId) : "");
    setParentTaskId(task.parentTaskId ? String(task.parentTaskId) : "");
    setDoDate(task.doDate ?? "");
    setDueDate(task.dueDate ?? "");
    setEffortMinutes(task.effortMinutes ?? null);
    setRecurEnabled(task.isRecurring);
    setRecurUnit(task.recurUnit ?? "day");
    setRecurDays(task.recurDays ?? []);
  }, [task, flushAutoSave]);

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current !== null) {
        window.clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  const handleClose = useCallback(() => {
    setDrawerDatePicker(null);
    void flushAutoSave();
    onClose();
  }, [flushAutoSave, onClose]);

  useModalFocusTrap(Boolean(task), drawerRef, {
    enabled: !quickCaptureOpen && !drawerDatePicker && !selectMode,
    onEscape: () => {
      if (document.querySelector(".dc-date-popover")) return;
      handleClose();
    },
  });

  const projectOptions = useMemo(
    () => [
      { value: "", label: "No Project" },
      ...projects
        .filter(
          (p) =>
            p.status !== "archived" ||
            (task?.effectiveProjectId && p.id === task.effectiveProjectId),
        )
        .sort(compareByUpdatedDesc)
        .map((p) => ({
          value: String(p.id),
          label: p.code ? `${p.code} · ${p.name}` : p.name,
          emoji: p.emoji || undefined,
          dotColor: !p.emoji ? p.colorHex || "#10b981" : undefined,
        })),
    ],
    [projects, task?.effectiveProjectId],
  );

  const hasSubtasks = Boolean(task && task.subtaskCount > 0);

  const parentOptions = useMemo(() => {
    if (hasSubtasks) {
      return [{ value: "", label: "Cannot nest (has subtasks)", disabled: true }];
    }
    const eligible = parentTaskCandidates
      .filter((t) => t.id !== task?.id)
      .sort(compareByUpdatedDesc);
    return [
      { value: "", label: "None (top-level)" },
      ...eligible.map((t) => ({
        value: String(t.id),
        label: t.title,
      })),
    ];
  }, [parentTaskCandidates, task?.id, hasSubtasks]);

  const statusOptions = useMemo(
    () => TASK_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
    [],
  );

  const priorityOptions = useMemo(
    () =>
      TASK_PRIORITIES.map((p) => ({
        value: p,
        label: TASK_PRIORITY_LABELS[p],
        stars: TASK_PRIORITY_ASTERISKS[p] || undefined,
        starClass: `is-prio-${p}`,
      })),
    [],
  );

  const typeOptions = useMemo(
    () =>
      TASK_TYPES.map((t) => ({
        value: t,
        label: TASK_TYPE_LABELS[t],
      })),
    [],
  );

  const recurUnitOptions = useMemo(
    () =>
      TASK_RECUR_UNITS.map((u) => ({
        value: u,
        label:
          u === "day"
            ? "Day(s)"
            : u === "week"
              ? "Week(s)"
              : u === "month"
                ? "Month(s)"
                : "Year(s)",
      })),
    [],
  );

  if (!task) return null;

  const buildRecurrence = (
    enabled: boolean,
    intervalStr: string,
    unit: TaskRecurUnit,
    days: TaskWeekday[],
  ): TaskRecurrenceRule | null => {
    if (!enabled) return null;
    const parsedInt = Math.max(1, Math.trunc(Number(intervalStr) || 1));
    return {
      interval: parsedInt,
      unit,
      days: unit === "week" ? days : [],
    };
  };

  const recurPreview = recurEnabled
    ? formatRecurrenceSummary(
        Math.max(1, Number(recurInterval) || 1),
        recurUnit,
        recurUnit === "week" ? recurDays : [],
      )
    : null;

  const toggleWeekday = (day: TaskWeekday) => {
    const nextDays = recurDays.includes(day)
      ? recurDays.filter((d) => d !== day)
      : [...recurDays, day];
    setRecurDays(nextDays);
    scheduleAutoSave(
      task.id,
      {
        recurrence: buildRecurrence(
          recurEnabled,
          recurInterval,
          recurUnit,
          nextDays,
        ),
      },
      true,
    );
  };

  return (
    <div
      className="dc-drawer-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        ref={drawerRef}
        className="dc-drawer dc-task-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-task-drawer-title"
        data-testid="task-detail-drawer"
      >
        <div className="dc-drawer-header">
          <div className="dc-drawer-title-row">
            <h2 id="dc-task-drawer-title" className="dc-drawer-title">
              {task.parentTaskId ? "Subtask details" : "Task details"}
            </h2>
            <div className="dc-drawer-header-right">
              {!readOnly && saveState !== "idle" && (
                <span
                  className="dc-autosave-indicator dc-mono"
                  data-testid="drawer-autosave-status"
                >
                  {saveState === "saving" ? "Saving…" : "Saved"}
                </span>
              )}
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close task details"
                onClick={handleClose}
                data-testid="task-drawer-close"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </div>
          {task.completedAt && (
            <div className="dc-drawer-subtitle dc-mono">
              Completed {new Date(task.completedAt).toLocaleString()}
            </div>
          )}
        </div>

        <div className="dc-drawer-body dc-task-drawer-form">
          {error && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{error}</div>
              </div>
            </div>
          )}

          <label className="dc-field">
            <span className="dc-field-label">Title</span>
            <input
              type="text"
              className="dc-input"
              required
              disabled={readOnly}
              value={title}
              onChange={(e) => {
                const next = e.target.value;
                setTitle(next);
                dirtyTextFieldsRef.current.add("title");
                if (next.trim()) {
                  scheduleAutoSave(task.id, { title: next.trim() });
                }
              }}
              onBlur={() => {
                if (title.trim()) void flushAutoSave();
              }}
              data-testid="drawer-task-title-input"
            />
          </label>

          <div className="dc-task-drawer-fields-stack">
            <div className="dc-field">
              <span className="dc-field-label">Status</span>
              <DropdownSelect
                value={status}
                options={statusOptions}
                ariaLabel="Task status"
                fullWidth
                preferDirection="down"
                disabled={readOnly}
                onChange={(v) => {
                  const next = v as TaskStatus;
                  setStatus(next);
                  scheduleAutoSave(task.id, { status: next }, true);
                }}
                testId="drawer-task-status"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Priority</span>
              <DropdownSelect
                value={priority}
                options={priorityOptions}
                ariaLabel="Task priority"
                fullWidth
                preferDirection="down"
                disabled={readOnly}
                onChange={(v) => {
                  const next = v as TaskPriority;
                  setPriority(next);
                  scheduleAutoSave(task.id, { priority: next }, true);
                }}
                testId="drawer-task-priority"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Task type</span>
              <DropdownSelect
                value={taskType}
                options={typeOptions}
                ariaLabel="Task type"
                fullWidth
                preferDirection="down"
                disabled={readOnly}
                onChange={(v) => {
                  const next = v as TaskType;
                  setTaskType(next);
                  scheduleAutoSave(task.id, { taskType: next }, true);
                }}
                testId="drawer-task-type"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Project</span>
              <DropdownSelect
                value={projectId}
                options={projectOptions}
                ariaLabel="Task project"
                fullWidth
                preferDirection="down"
                searchable
                disabled={readOnly}
                onChange={(val) => {
                  setProjectId(val);
                  scheduleAutoSave(
                    task.id,
                    { projectId: val ? Number(val) : null },
                    true,
                  );
                }}
                testId="drawer-task-project"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Parent</span>
              <DropdownSelect
                value={hasSubtasks ? "" : parentTaskId}
                options={parentOptions}
                placeholder={
                  hasSubtasks
                    ? "Cannot nest (has subtasks)"
                    : "None (top-level)"
                }
                ariaLabel="Parent task"
                fullWidth
                preferDirection="down"
                searchable
                disabled={readOnly || hasSubtasks}
                onChange={(val) => {
                  setParentTaskId(val);
                  scheduleAutoSave(
                    task.id,
                    { parentTaskId: val ? Number(val) : null },
                    true,
                  );
                }}
                testId="drawer-task-parent"
              />
            </div>
          </div>

          <div className="dc-task-drawer-grid">
            <div className="dc-field">
              <span className="dc-field-label">Do date</span>
              <button
                type="button"
                className={`dc-input dc-mono dc-drawer-date-btn${!doDate ? " is-empty" : ""}`}
                disabled={readOnly}
                aria-haspopup="dialog"
                aria-expanded={drawerDatePicker?.field === "doDate"}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  setDrawerDatePicker((prev) =>
                    prev?.field === "doDate"
                      ? null
                      : { anchorEl: btn, field: "doDate" },
                  );
                }}
                data-testid="drawer-task-do-date"
              >
                <span>
                  {doDate
                    ? formatTaskDateLabel(doDate, localToday) || doDate
                    : "Set date"}
                </span>
                <Icon name="calendar" size={13} />
              </button>
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Due date</span>
              <button
                type="button"
                className={`dc-input dc-mono dc-drawer-date-btn${!dueDate ? " is-empty" : ""}`}
                disabled={readOnly}
                aria-haspopup="dialog"
                aria-expanded={drawerDatePicker?.field === "dueDate"}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  setDrawerDatePicker((prev) =>
                    prev?.field === "dueDate"
                      ? null
                      : { anchorEl: btn, field: "dueDate" },
                  );
                }}
                data-testid="drawer-task-due-date"
              >
                <span>
                  {dueDate
                    ? formatTaskDateLabel(dueDate, localToday) || dueDate
                    : "Set date"}
                </span>
                <Icon name="calendar" size={13} />
              </button>
            </div>
          </div>

          <div className="dc-field">
            <span className="dc-field-label">Effort</span>
            <div className="dc-chip-row" data-testid="drawer-effort-presets">
              {TASK_EFFORT_PRESETS.map((m) => {
                const active = effortMinutes === m;
                return (
                  <button
                    key={m}
                    type="button"
                    disabled={readOnly}
                    aria-pressed={active}
                    className={`dc-chip dc-mono${active ? " is-active" : ""}`}
                    onClick={() => {
                      const next = active ? null : m;
                      setEffortMinutes(next);
                      scheduleAutoSave(task.id, { effortMinutes: next }, true);
                    }}
                    data-testid={`drawer-effort-${m}`}
                  >
                    {formatSharedEffort(m)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="dc-field dc-recur-box">
            <div className="dc-recur-head">
              <label className="dc-checkbox-label">
                <input
                  type="checkbox"
                  checked={recurEnabled}
                  disabled={readOnly}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setRecurEnabled(checked);
                    scheduleAutoSave(
                      task.id,
                      {
                        recurrence: buildRecurrence(
                          checked,
                          recurInterval,
                          recurUnit,
                          recurDays,
                        ),
                      },
                      true,
                    );
                  }}
                  data-testid="drawer-recur-toggle"
                />
                <span>Fixed-schedule recurrence</span>
              </label>
              {recurPreview && (
                <span className="dc-tasks-count-meta dc-mono">
                  {recurPreview}
                </span>
              )}
            </div>
            {recurEnabled && (
              <div className="dc-recur-controls">
                <div className="dc-recur-interval-row">
                  <span className="dc-muted-sm">Every</span>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    className="dc-input dc-mono dc-recur-num-input"
                    disabled={readOnly}
                    value={recurInterval}
                    onChange={(e) => {
                      const val = e.target.value;
                      setRecurInterval(val);
                      dirtyTextFieldsRef.current.add("recurInterval");
                      scheduleAutoSave(task.id, {
                        recurrence: buildRecurrence(
                          recurEnabled,
                          val,
                          recurUnit,
                          recurDays,
                        ),
                      });
                    }}
                    onBlur={() => void flushAutoSave()}
                    data-testid="drawer-recur-interval"
                  />
                  <DropdownSelect
                    value={recurUnit}
                    options={recurUnitOptions}
                    ariaLabel="Recurrence unit"
                    disabled={readOnly}
                    onChange={(v) => {
                      const nextUnit = v as TaskRecurUnit;
                      setRecurUnit(nextUnit);
                      scheduleAutoSave(
                        task.id,
                        {
                          recurrence: buildRecurrence(
                            recurEnabled,
                            recurInterval,
                            nextUnit,
                            recurDays,
                          ),
                        },
                        true,
                      );
                    }}
                    testId="drawer-recur-unit"
                  />
                </div>
                {recurUnit === "week" && (
                  <div
                    className="dc-weekday-pills"
                    role="group"
                    aria-label="Recurrence weekdays"
                  >
                    {TASK_WEEKDAYS.map((day) => {
                      const active = recurDays.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          disabled={readOnly}
                          aria-pressed={active}
                          className={`dc-chip dc-mono${active ? " is-active" : ""}`}
                          onClick={() => toggleWeekday(day)}
                          data-testid={`drawer-recur-day-${day}`}
                        >
                          {day}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          <label className="dc-field">
            <span className="dc-field-label">Description</span>
            <textarea
              className="dc-input dc-textarea"
              rows={4}
              placeholder="Notes, links, acceptance criteria"
              disabled={readOnly}
              value={description}
              onChange={(e) => {
                const val = e.target.value;
                setDescription(val);
                dirtyTextFieldsRef.current.add("description");
                scheduleAutoSave(task.id, { description: val });
              }}
              onBlur={() => void flushAutoSave()}
              data-testid="drawer-task-description"
            />
          </label>

          {task.parentTaskId === null && (() => {
            const subtasks = task.subtasks ?? [];
            const sortedSubtasks = [
              ...subtasks.filter((s) => s.status !== "done"),
              ...subtasks.filter((s) => s.status === "done"),
            ];
            const hasOpenSubtasks = subtasks.some((s) => s.status !== "done");
            return (
              <div className="dc-field dc-drawer-subtasks">
                <div className="dc-drawer-subtasks-head">
                  <span className="dc-field-label">
                    Subtasks ({task.subtaskCompletedCount}/{task.subtaskCount})
                  </span>
                  {!readOnly && onToggleSelectMode && hasOpenSubtasks && (
                    <button
                      type="button"
                      className={`dc-icon-btn dc-select-toggle-btn${selectMode ? " is-active" : ""}`}
                      aria-label={
                        selectMode ? "Exit select mode" : "Select subtasks"
                      }
                      title={
                        selectMode ? "Exit select mode" : "Select subtasks"
                      }
                      aria-pressed={selectMode}
                      onClick={onToggleSelectMode}
                      data-testid="drawer-subtasks-select-toggle"
                    >
                      <Icon name="checkSquare" size={14} />
                    </button>
                  )}
                </div>

                {sortedSubtasks.length > 0 ? (
                  <div className="dc-tasks-group">
                    <div
                      className="dc-task-list"
                      data-testid="drawer-subtasks-list"
                    >
                      {sortedSubtasks.map((sub) => (
                        <TaskRow
                          key={sub.id}
                          task={sub}
                          localToday={localToday}
                          readOnly={readOnly}
                          showProject={false}
                          selectMode={selectMode}
                          selectedIds={selectedIds}
                          onToggleSelect={onToggleSelectTask}
                          revealedTaskId={revealedTaskId}
                          onRevealTask={onRevealTask}
                          onComplete={onComplete}
                          onUncomplete={onUncomplete}
                          onOpenDetail={onSelectSubtask}
                          onQuickUpdate={onQuickUpdate}
                        />
                      ))}
                    </div>

                    {!readOnly && !selectMode && (
                      <button
                        type="button"
                        className="dc-task-add-wide-btn"
                        onClick={() => onOpenQuickCaptureForSubtask(task)}
                        data-testid="drawer-add-subtask-trigger"
                      >
                        <Icon name="plus" size={13} />
                        <span>Add Task</span>
                      </button>
                    )}
                  </div>
                ) : (
                  !readOnly &&
                  !selectMode && (
                    <button
                      type="button"
                      className="dc-task-add-wide-btn"
                      onClick={() => onOpenQuickCaptureForSubtask(task)}
                      data-testid="drawer-add-subtask-trigger"
                    >
                      <Icon name="plus" size={13} />
                      <span>Add Task</span>
                    </button>
                  )
                )}
              </div>
            );
          })()}

          <TaskDatePopover
            anchorEl={drawerDatePicker?.anchorEl ?? null}
            value={
              drawerDatePicker?.field === "dueDate"
                ? dueDate || null
                : doDate || null
            }
            localToday={localToday}
            label={
              drawerDatePicker?.field === "dueDate" ? "Due date" : "Do date"
            }
            dualDate={
              drawerDatePicker
                ? {
                    activeField: drawerDatePicker.field,
                    doDate: doDate || null,
                    dueDate: dueDate || null,
                    onSelectField: (field, nextIso) => {
                      if (field === "dueDate") {
                        setDueDate(nextIso ?? "");
                        scheduleAutoSave(
                          task.id,
                          { dueDate: nextIso },
                          true,
                        );
                      } else {
                        setDoDate(nextIso ?? "");
                        scheduleAutoSave(
                          task.id,
                          { doDate: nextIso },
                          true,
                        );
                      }
                    },
                  }
                : undefined
            }
            onSelect={(nextIso) => {
              if (!drawerDatePicker) return;
              if (drawerDatePicker.field === "dueDate") {
                setDueDate(nextIso ?? "");
                scheduleAutoSave(task.id, { dueDate: nextIso }, true);
              } else {
                setDoDate(nextIso ?? "");
                scheduleAutoSave(task.id, { doDate: nextIso }, true);
              }
            }}
            onClose={() => setDrawerDatePicker(null)}
          />

          {confirmDelete && !readOnly && (
            <div
              className="dc-alert is-error"
              role="alert"
              data-testid="drawer-delete-confirm-banner"
            >
              <div className="dc-alert-content">
                <div className="dc-alert-title">Delete this task?</div>
                <div className="dc-alert-body">
                  {task.subtaskCount > 0
                    ? `This will also delete its ${task.subtaskCount} subtask(s). Past completion history is preserved.`
                    : "Past completion history is preserved."}
                </div>
              </div>
              <div className="dc-alert-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-danger dc-btn-sm"
                  disabled={deleting}
                  onClick={async () => {
                    setDeleting(true);
                    try {
                      await onDelete(task.id);
                      onClose();
                    } finally {
                      setDeleting(false);
                    }
                  }}
                  data-testid="drawer-confirm-delete-btn"
                >
                  Delete Task
                </button>
              </div>
            </div>
          )}

          {!readOnly && (
            <div className="dc-task-drawer-footer">
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                style={{ color: "var(--dc-negative)" }}
                onClick={() => setConfirmDelete(true)}
                data-testid="drawer-delete-task-btn"
              >
                <Icon name="trash" size={13} />
                Delete
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
