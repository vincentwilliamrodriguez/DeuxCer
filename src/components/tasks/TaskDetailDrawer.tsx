import { useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_RECUR_UNITS,
  TASK_STATUSES,
  TASK_TYPES,
  TASK_TYPE_LABELS,
  TASK_WEEKDAYS,
} from "../../../shared/constants.js";
import {
  addDaysIso,
  formatRecurrenceSummary,
} from "../../../shared/taskRecurrence.js";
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
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";

export interface TaskDetailDrawerProps {
  task: TaskRecord | null;
  projects: TaskProjectSummaryRecord[];
  localToday: string;
  readOnly: boolean;
  onClose: () => void;
  onSave: (id: number, body: UpdateTaskRequest) => Promise<void>;
  onDelete: (id: number) => Promise<void>;
  onComplete: (task: TaskRecord) => void;
  onUncomplete: (task: TaskRecord) => void;
  onAddSubtask: (parentTask: TaskRecord, title: string) => Promise<void>;
  onSelectSubtask: (subtask: TaskRecord) => void;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "To Do",
  doing: "Doing",
  waiting: "Waiting",
  done: "Done",
};

const EFFORT_PRESETS = [15, 30, 60, 120] as const;

export function TaskDetailDrawer({
  task,
  projects,
  localToday,
  readOnly,
  onClose,
  onSave,
  onDelete,
  onComplete,
  onUncomplete,
  onAddSubtask,
  onSelectSubtask,
}: TaskDetailDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<TaskStatus>("todo");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [taskType, setTaskType] = useState<TaskType>("general");
  const [projectId, setProjectId] = useState<string>("");
  const [doDate, setDoDate] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [effortMinutes, setEffortMinutes] = useState<string>("");
  const [description, setDescription] = useState("");

  const [recurEnabled, setRecurEnabled] = useState(false);
  const [recurInterval, setRecurInterval] = useState<string>("1");
  const [recurUnit, setRecurUnit] = useState<TaskRecurUnit>("day");
  const [recurDays, setRecurDays] = useState<TaskWeekday[]>([]);

  const [subtaskTitle, setSubtaskTitle] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadedTaskIdRef = useRef<number | null>(null);

  useEffect(() => {
    if (!task) {
      loadedTaskIdRef.current = null;
      return;
    }
    if (loadedTaskIdRef.current === task.id) {
      return;
    }
    loadedTaskIdRef.current = task.id;
    setTitle(task.title);
    setStatus(task.status);
    setPriority(task.priority);
    setTaskType(task.taskType);
    setProjectId(task.effectiveProjectId ? String(task.effectiveProjectId) : "");
    setDoDate(task.doDate ?? "");
    setDueDate(task.dueDate ?? "");
    setEffortMinutes(task.effortMinutes ? String(task.effortMinutes) : "");
    setDescription(task.description ?? "");
    setRecurEnabled(task.isRecurring);
    setRecurInterval(String(task.recurInterval ?? 1));
    setRecurUnit(task.recurUnit ?? "day");
    setRecurDays(task.recurDays ?? []);
    setSubtaskTitle("");
    setConfirmDelete(false);
    setError(null);
  }, [task]);

  useModalFocusTrap(Boolean(task), drawerRef, {
    onEscape: onClose,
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
        .map((p) => ({
          value: String(p.id),
          label: p.code ? `${p.code} · ${p.name}` : p.name,
        })),
    ],
    [projects, task?.effectiveProjectId],
  );

  const statusOptions = useMemo(
    () => TASK_STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] })),
    [],
  );

  const priorityOptions = useMemo(
    () =>
      TASK_PRIORITIES.map((p) => ({
        value: p,
        label: TASK_PRIORITY_LABELS[p],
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

  const localTomorrow = addDaysIso(localToday, 1);

  const recurPreview = recurEnabled
    ? formatRecurrenceSummary(
        Math.max(1, Number(recurInterval) || 1),
        recurUnit,
        recurUnit === "week" ? recurDays : [],
      )
    : null;

  const toggleWeekday = (day: TaskWeekday) => {
    setRecurDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly || !title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      let recurrence: TaskRecurrenceRule | null = null;
      if (recurEnabled) {
        const parsedInt = Math.max(1, Math.trunc(Number(recurInterval) || 1));
        recurrence = {
          interval: parsedInt,
          unit: recurUnit,
          days: recurUnit === "week" ? recurDays : [],
        };
      }
      const parsedEff =
        effortMinutes.trim() === ""
          ? null
          : Math.max(1, Math.round(Number(effortMinutes)));

      await onSave(task.id, {
        title: title.trim(),
        status,
        priority,
        taskType,
        projectId: projectId ? Number(projectId) : null,
        doDate: doDate || null,
        dueDate: dueDate || null,
        effortMinutes:
          parsedEff !== null && Number.isFinite(parsedEff) ? parsedEff : null,
        description,
        recurrence,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save task.");
    } finally {
      setSaving(false);
    }
  };

  const handleSubtaskAdd = async () => {
    const clean = subtaskTitle.trim();
    if (!clean || readOnly) return;
    setSaving(true);
    try {
      await onAddSubtask(task, clean);
      setSubtaskTitle("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add subtask.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="dc-drawer-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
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
              {task.parentTaskId ? "Subtask Details" : "Task Details"}
            </h2>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Close task details"
              onClick={onClose}
              data-testid="task-drawer-close"
            >
              <Icon name="x" size={16} />
            </button>
          </div>
          {task.completedAt && (
            <div className="dc-drawer-subtitle dc-mono">
              Completed {new Date(task.completedAt).toLocaleString()}
            </div>
          )}
        </div>

        <form
          className="dc-drawer-body dc-task-drawer-form"
          onSubmit={(e) => void handleSave(e)}
        >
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
              onChange={(e) => setTitle(e.target.value)}
              data-testid="drawer-task-title-input"
            />
          </label>

          <div className="dc-task-drawer-grid">
            <div className="dc-field">
              <span className="dc-field-label">Status</span>
              <DropdownSelect
                value={status}
                options={statusOptions}
                ariaLabel="Task status"
                disabled={readOnly}
                onChange={(v) => setStatus(v as TaskStatus)}
                testId="drawer-task-status"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Priority</span>
              <DropdownSelect
                value={priority}
                options={priorityOptions}
                ariaLabel="Task priority"
                disabled={readOnly}
                onChange={(v) => setPriority(v as TaskPriority)}
                testId="drawer-task-priority"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Task Type</span>
              <DropdownSelect
                value={taskType}
                options={typeOptions}
                ariaLabel="Task type"
                disabled={readOnly}
                onChange={(v) => setTaskType(v as TaskType)}
                testId="drawer-task-type"
              />
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Project / Course</span>
              <DropdownSelect
                value={projectId}
                options={projectOptions}
                ariaLabel="Task project"
                disabled={readOnly}
                onChange={setProjectId}
                testId="drawer-task-project"
              />
            </div>
          </div>

          <div className="dc-task-drawer-grid">
            <div className="dc-field">
              <span className="dc-field-label">Do Date (Scheduled)</span>
              <input
                type="date"
                className="dc-input dc-mono"
                disabled={readOnly}
                value={doDate}
                onChange={(e) => setDoDate(e.target.value)}
                data-testid="drawer-task-do-date"
              />
              {!readOnly && (
                <div className="dc-date-shortcuts">
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDoDate(localToday)}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDoDate(localTomorrow)}
                  >
                    Tmr
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDoDate("")}
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Due Date (Hard Deadline)</span>
              <input
                type="date"
                className="dc-input dc-mono"
                disabled={readOnly}
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                data-testid="drawer-task-due-date"
              />
              {!readOnly && (
                <div className="dc-date-shortcuts">
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDueDate(localToday)}
                  >
                    Today
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDueDate(localTomorrow)}
                  >
                    Tmr
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    onClick={() => setDueDate("")}
                  >
                    Clear
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="dc-field">
            <span className="dc-field-label">Effort Estimate (minutes)</span>
            <div className="dc-effort-editor">
              <input
                type="number"
                min={1}
                step={1}
                className="dc-input dc-mono"
                style={{ width: 92 }}
                placeholder="min"
                disabled={readOnly}
                value={effortMinutes}
                onChange={(e) => setEffortMinutes(e.target.value)}
                data-testid="drawer-task-effort"
              />
              <div className="dc-chip-row">
                {EFFORT_PRESETS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    disabled={readOnly}
                    className={`dc-chip${effortMinutes === String(m) ? " is-active" : ""}`}
                    onClick={() =>
                      setEffortMinutes(effortMinutes === String(m) ? "" : String(m))
                    }
                  >
                    {m >= 60 ? `${m / 60}h` : `${m}m`}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="dc-field dc-recur-box">
            <div className="dc-recur-head">
              <label className="dc-checkbox-label">
                <input
                  type="checkbox"
                  checked={recurEnabled}
                  disabled={readOnly}
                  onChange={(e) => setRecurEnabled(e.target.checked)}
                  data-testid="drawer-recur-toggle"
                />
                <span>Fixed-Schedule Recurrence</span>
              </label>
              {recurPreview && (
                <span className="dc-badge dc-mono">{recurPreview}</span>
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
                    className="dc-input dc-mono"
                    style={{ width: 68 }}
                    disabled={readOnly}
                    value={recurInterval}
                    onChange={(e) => setRecurInterval(e.target.value)}
                    data-testid="drawer-recur-interval"
                  />
                  <DropdownSelect
                    value={recurUnit}
                    options={recurUnitOptions}
                    ariaLabel="Recurrence unit"
                    disabled={readOnly}
                    onChange={(v) => setRecurUnit(v as TaskRecurUnit)}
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
            <span className="dc-field-label">Description (Markdown)</span>
            <textarea
              className="dc-input"
              rows={4}
              placeholder="Notes, links, acceptance criteria..."
              disabled={readOnly}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              data-testid="drawer-task-description"
            />
          </label>

          {task.parentTaskId === null && (
            <div className="dc-field dc-drawer-subtasks">
              <div className="dc-drawer-subtasks-head">
                <span className="dc-field-label">
                  Sub-Tasks ({task.subtaskCompletedCount}/{task.subtaskCount})
                </span>
              </div>
              {(task.subtasks ?? []).length > 0 && (
                <div className="dc-drawer-subtasks-list">
                  {(task.subtasks ?? []).map((sub) => {
                    const subDone = sub.status === "done";
                    return (
                      <div
                        key={sub.id}
                        className={`dc-task-subtask-row${subDone ? " is-done" : ""}`}
                      >
                        <button
                          type="button"
                          className={`dc-task-check is-sm is-prio-${sub.priority}${subDone ? " is-checked" : ""}`}
                          disabled={readOnly}
                          aria-label={
                            subDone
                              ? `Mark subtask "${sub.title}" incomplete`
                              : `Complete subtask "${sub.title}"`
                          }
                          onClick={() => {
                            if (readOnly) return;
                            if (subDone) onUncomplete(sub);
                            else onComplete(sub);
                          }}
                        >
                          {subDone && <Icon name="check" size={10} />}
                        </button>
                        <button
                          type="button"
                          className="dc-task-subtask-title"
                          onClick={() => onSelectSubtask(sub)}
                        >
                          {sub.title}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {!readOnly && (
                <div className="dc-task-subtask-add">
                  <input
                    type="text"
                    className="dc-input dc-input-sm"
                    placeholder="Add subtask (inherits project)..."
                    value={subtaskTitle}
                    onChange={(e) => setSubtaskTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        void handleSubtaskAdd();
                      }
                    }}
                    data-testid="drawer-add-subtask-input"
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={saving || !subtaskTitle.trim()}
                    onClick={() => void handleSubtaskAdd()}
                    data-testid="drawer-add-subtask-btn"
                  >
                    Add
                  </button>
                </div>
              )}
            </div>
          )}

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
                  disabled={saving}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await onDelete(task.id);
                      onClose();
                    } finally {
                      setSaving(false);
                    }
                  }}
                  data-testid="drawer-confirm-delete-btn"
                >
                  Delete Task
                </button>
              </div>
            </div>
          )}

          <div className="dc-task-drawer-footer">
            {!readOnly && (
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
            )}

            <div className="dc-task-drawer-footer-right">
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={onClose}
              >
                {readOnly ? "Close" : "Cancel"}
              </button>
              {!readOnly && (
                <button
                  type="submit"
                  className="dc-btn dc-btn-primary dc-btn-sm"
                  disabled={saving || !title.trim()}
                  data-testid="drawer-save-task-btn"
                >
                  {saving ? "Saving…" : "Save Changes"}
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
