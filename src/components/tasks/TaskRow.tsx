import { useMemo, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import { formatRecurrenceSummary } from "../../../shared/taskRecurrence.js";
import type {
  TaskPriority,
  TaskProjectSummaryRecord,
  TaskRecord,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import {
  formatEffortMinutes,
  formatTaskDateLabel,
  isTaskOverdue,
} from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";

export interface TaskRowProps {
  task: TaskRecord;
  localToday: string;
  readOnly: boolean;
  showProject?: boolean;
  showQuickToday?: boolean;
  showQuickTomorrow?: boolean;
  showInlineQuickEdit?: boolean;
  projects?: readonly TaskProjectSummaryRecord[];
  onComplete: (task: TaskRecord) => void;
  onUncomplete?: (task: TaskRecord) => void;
  onOpenDetail: (task: TaskRecord) => void;
  onQuickUpdate?: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtask?: (parentTask: TaskRecord, title: string) => Promise<void>;
}

const STATUS_LABELS: Record<string, string> = {
  doing: "Doing",
  waiting: "Waiting",
};

export function TaskRow({
  task,
  localToday,
  readOnly,
  showProject = true,
  showQuickToday = false,
  showQuickTomorrow = false,
  showInlineQuickEdit = false,
  projects = [],
  onComplete,
  onUncomplete,
  onOpenDetail,
  onQuickUpdate,
  onAddSubtask,
}: TaskRowProps) {
  const [expanded, setExpanded] = useState(false);
  const [inlineEditOpen, setInlineEditOpen] = useState(false);
  const [subtaskDraft, setSubtaskDraft] = useState("");
  const [addingSubtask, setAddingSubtask] = useState(false);

  const priorityOptions = useMemo(
    () =>
      TASK_PRIORITIES.map((p) => ({
        value: p,
        label: TASK_PRIORITY_LABELS[p],
      })),
    [],
  );

  const projectOptions = useMemo(
    () => [
      { value: "", label: "No Project" },
      ...projects
        .filter(
          (p) =>
            p.status !== "archived" ||
            (task.effectiveProjectId && p.id === task.effectiveProjectId),
        )
        .map((p) => ({
          value: String(p.id),
          label: p.code ? `${p.code} · ${p.name}` : p.name,
        })),
    ],
    [projects, task.effectiveProjectId],
  );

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

  const handleCheckClick = () => {
    if (readOnly) return;
    if (isDone) {
      onUncomplete?.(task);
    } else {
      onComplete(task);
    }
  };

  const handleSubtaskSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = subtaskDraft.trim();
    if (!title || !onAddSubtask || readOnly) return;
    setAddingSubtask(true);
    try {
      await onAddSubtask(task, title);
      setSubtaskDraft("");
    } finally {
      setAddingSubtask(false);
    }
  };

  return (
    <div
      className={`dc-task-item${isDone ? " is-done" : ""}${overdue ? " is-overdue" : ""}`}
      data-testid={`task-row-${task.id}`}
    >
      <div className="dc-task-row">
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

        <div className="dc-task-main">
          <div className="dc-task-title-line">
            <button
              type="button"
              className="dc-task-title-btn"
              onClick={() => onOpenDetail(task)}
              data-testid={`task-open-${task.id}`}
            >
              {task.title}
            </button>
            {hasSubtasks && (
              <button
                type="button"
                className="dc-task-subtask-toggle dc-mono"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
                data-testid={`task-subtasks-toggle-${task.id}`}
                title="Toggle subtasks"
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

          <div className="dc-task-meta-row">
            {showProject && task.projectName && (
              <span className="dc-task-pill is-project">
                <span
                  className="dc-task-color-dot"
                  style={{ background: task.projectColorHex ?? "#10b981" }}
                  aria-hidden="true"
                />
                <span>{task.projectName}</span>
              </span>
            )}

            {task.priority !== "none" && (
              <span className={`dc-task-pill is-prio-${task.priority}`}>
                {TASK_PRIORITY_LABELS[task.priority]}
              </span>
            )}

            {task.taskType !== "general" && (
              <span className={`dc-task-pill is-type-${task.taskType}`}>
                {TASK_TYPE_LABELS[task.taskType]}
              </span>
            )}

            {STATUS_LABELS[task.status] && (
              <span className="dc-task-pill is-status">
                {STATUS_LABELS[task.status]}
              </span>
            )}

            {effortLabel && (
              <span className="dc-task-pill dc-mono is-muted">
                ~{effortLabel}
              </span>
            )}

            {recurSummary && (
              <span
                className="dc-task-pill is-recur"
                title={`Fixed recurrence: ${recurSummary}`}
              >
                <Icon name="repeat" size={11} />
                <span>{recurSummary}</span>
              </span>
            )}
          </div>
        </div>

        <div className="dc-task-right">
          {doLabel && (
            <span
              className={`dc-task-date-tag dc-mono${
                !isDone && task.doDate && task.doDate < localToday
                  ? " is-overdue"
                  : task.doDate === localToday
                    ? " is-today"
                    : ""
              }`}
              title={`Do Date: ${task.doDate}`}
            >
              Do {doLabel}
            </span>
          )}
          {dueLabel && (
            <span
              className={`dc-task-date-tag dc-mono is-due${
                !isDone && task.dueDate && task.dueDate < localToday
                  ? " is-overdue"
                  : task.dueDate === localToday
                    ? " is-today"
                    : ""
              }`}
              title={`Hard Due Date: ${task.dueDate}`}
            >
              Due {dueLabel}
            </span>
          )}

          {!readOnly && onQuickUpdate && showQuickToday && (
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-xs dc-task-quick-action"
              onClick={() => onQuickUpdate(task, { doDate: localToday })}
              title="Move Do Date to Today"
              data-testid={`task-move-today-${task.id}`}
            >
              Today
            </button>
          )}
          {!readOnly && onQuickUpdate && showQuickTomorrow && (
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-xs dc-task-quick-action"
              onClick={() => {
                const dt = new Date(`${localToday}T00:00:00Z`);
                dt.setUTCDate(dt.getUTCDate() + 1);
                const tmr = dt.toISOString().slice(0, 10);
                onQuickUpdate(task, { doDate: tmr });
              }}
              title="Move Do Date to Tomorrow"
              data-testid={`task-move-tmr-${task.id}`}
            >
              Tmr
            </button>
          )}
          {!readOnly && onQuickUpdate && showInlineQuickEdit && (
            <button
              type="button"
              className={`dc-btn dc-btn-quiet dc-btn-xs dc-task-quick-action${inlineEditOpen ? " is-active" : ""}`}
              aria-expanded={inlineEditOpen}
              onClick={() => setInlineEditOpen((v) => !v)}
              title="Inline quick-edit dates, priority, or project"
              data-testid={`task-inline-edit-toggle-${task.id}`}
            >
              <Icon name="edit" size={11} />
              Edit
            </button>
          )}
        </div>
      </div>

      {!readOnly && onQuickUpdate && showInlineQuickEdit && inlineEditOpen && (
        <div
          className="dc-task-inline-edit"
          data-testid={`task-inline-edit-bar-${task.id}`}
        >
          <label className="dc-task-inline-field">
            <span>Do</span>
            <input
              type="date"
              className="dc-input dc-input-sm dc-mono"
              aria-label={`Do date for ${task.title}`}
              value={task.doDate ?? ""}
              onChange={(e) =>
                onQuickUpdate(task, { doDate: e.target.value || null })
              }
              data-testid={`inline-edit-do-${task.id}`}
            />
          </label>
          <label className="dc-task-inline-field">
            <span>Due</span>
            <input
              type="date"
              className="dc-input dc-input-sm dc-mono"
              aria-label={`Due date for ${task.title}`}
              value={task.dueDate ?? ""}
              onChange={(e) =>
                onQuickUpdate(task, { dueDate: e.target.value || null })
              }
              data-testid={`inline-edit-due-${task.id}`}
            />
          </label>
          <div className="dc-task-inline-field">
            <span>Priority</span>
            <DropdownSelect
              value={task.priority}
              options={priorityOptions}
              ariaLabel={`Priority for ${task.title}`}
              onChange={(val) =>
                onQuickUpdate(task, { priority: val as TaskPriority })
              }
              testId={`inline-edit-priority-${task.id}`}
            />
          </div>
          <div className="dc-task-inline-field">
            <span>Project</span>
            <DropdownSelect
              value={task.effectiveProjectId ? String(task.effectiveProjectId) : ""}
              options={projectOptions}
              ariaLabel={`Project for ${task.title}`}
              onChange={(val) =>
                onQuickUpdate(task, { projectId: val ? Number(val) : null })
              }
              testId={`inline-edit-project-${task.id}`}
            />
          </div>
        </div>
      )}

      {expanded && (
        <div
          className="dc-task-subtasks-list"
          data-testid={`task-subtasks-list-${task.id}`}
        >
          {subtasks.map((sub) => {
            const subDone = sub.status === "done";
            return (
              <div
                key={sub.id}
                className={`dc-task-subtask-row${subDone ? " is-done" : ""}`}
                data-testid={`subtask-row-${sub.id}`}
              >
                <button
                  type="button"
                  className={`dc-task-check is-sm is-prio-${sub.priority}${subDone ? " is-checked" : ""}`}
                  aria-label={
                    subDone
                      ? `Mark subtask "${sub.title}" incomplete`
                      : `Complete subtask "${sub.title}"`
                  }
                  disabled={readOnly}
                  onClick={() => {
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
                <button
                  type="button"
                  className="dc-task-subtask-title"
                  onClick={() => onOpenDetail(sub)}
                  data-testid={`task-open-${sub.id}`}
                >
                  {sub.title}
                </button>
                {sub.effortMinutes && (
                  <span className="dc-task-pill dc-mono is-muted">
                    ~{formatEffortMinutes(sub.effortMinutes)}
                  </span>
                )}
              </div>
            );
          })}

          {!readOnly && onAddSubtask && (
            <form
              className="dc-task-subtask-add"
              onSubmit={(e) => void handleSubtaskSubmit(e)}
            >
              <input
                type="text"
                className="dc-input dc-input-sm"
                placeholder="Add subtask..."
                value={subtaskDraft}
                disabled={addingSubtask}
                onChange={(e) => setSubtaskDraft(e.target.value)}
                data-testid={`subtask-add-input-${task.id}`}
              />
              <button
                type="submit"
                className="dc-btn dc-btn-secondary dc-btn-xs"
                disabled={addingSubtask || !subtaskDraft.trim()}
                data-testid={`subtask-add-submit-${task.id}`}
              >
                Add
              </button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
