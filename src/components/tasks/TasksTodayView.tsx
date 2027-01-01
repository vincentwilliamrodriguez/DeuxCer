import { useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import { addDaysIso } from "../../../shared/taskRecurrence.js";
import type {
  TaskCompletionRecord,
  TaskRecord,
  UpcomingAssessmentRecord,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import {
  formatTaskDateLabel,
  formatTaskGroupHeading,
  formatTimeFromIso,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";
import { TaskRow } from "./TaskRow.js";

export interface TasksTodayViewProps {
  localToday: string;
  completedDate: string;
  onCompletedDateChange: (nextDate: string) => void;
  activeTasks: TaskRecord[];
  overdueTasks: TaskRecord[];
  doneCompletions: TaskCompletionRecord[];
  upcomingAssessments: UpcomingAssessmentRecord[];
  loading: boolean;
  readOnly: boolean;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelectMode?: () => void;
  onToggleSelectTask?: (task: TaskRecord, shiftKey: boolean) => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
  reschedulingOverdue: boolean;
  onRescheduleOverdue: () => void;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onUndoCompletion: (completion: TaskCompletionRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onOpenProjectDetail: (projectId: number) => void;
  onOpenAssessmentById: (taskId: number) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture: (parentTask: TaskRecord) => void;
  onOpenQuickCapture: () => void;
  onOpenBatchRelay?: () => void;
}

type DoneGroup =
  | {
      kind: "parent_completion";
      key: string;
      completion: TaskCompletionRecord;
      subtasks: TaskCompletionRecord[];
    }
  | {
      kind: "context_parent";
      key: string;
      parentTask: TaskRecord;
      subtasks: TaskCompletionRecord[];
    };

export function TasksTodayView({
  localToday,
  completedDate,
  onCompletedDateChange,
  activeTasks,
  overdueTasks,
  doneCompletions,
  upcomingAssessments,
  loading,
  readOnly,
  selectMode = false,
  selectedIds,
  onToggleSelectMode,
  onToggleSelectTask,
  revealedTaskId = null,
  onRevealTask,
  reschedulingOverdue,
  onRescheduleOverdue,
  onCompleteTask,
  onUncompleteTask,
  onUndoCompletion,
  onOpenTaskDetail,
  onOpenProjectDetail,
  onOpenAssessmentById,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenQuickCapture,
  onOpenBatchRelay,
}: TasksTodayViewProps) {
  const completedDateBtnRef = useRef<HTMLButtonElement | null>(null);
  const [completedPickerAnchor, setCompletedPickerAnchor] =
    useState<HTMLElement | null>(null);

  const localYesterday = useMemo(() => addDaysIso(localToday, -1), [localToday]);
  const completedDateLabel =
    completedDate === localToday
      ? "today"
      : completedDate === localYesterday
        ? "yesterday"
        : formatTaskDateLabel(completedDate, localToday) || completedDate;

  const activeCount = activeTasks.length + overdueTasks.length;
  const doneCount = doneCompletions.length;

  // Group Completed today chronologically (earliest -> latest) so completed
  // subtasks ALWAYS render nested under their real parent task row.
  const doneGroups = useMemo<DoneGroup[]>(() => {
    const groups: DoneGroup[] = [];
    const parentCompGroupByTaskId = new Map<
      number,
      Extract<DoneGroup, { kind: "parent_completion" }>
    >();
    const contextGroupByParentId = new Map<
      number,
      Extract<DoneGroup, { kind: "context_parent" }>
    >();

    // Pre-register top-level parent completions so subtasks completed earlier
    // still nest under the parent's completion row rather than duplicating.
    for (const comp of doneCompletions) {
      if (!comp.parentTaskId && comp.taskId !== null) {
        if (!parentCompGroupByTaskId.has(comp.taskId)) {
          const grp: Extract<DoneGroup, { kind: "parent_completion" }> = {
            kind: "parent_completion",
            key: `comp-${comp.id}`,
            completion: comp,
            subtasks: [],
          };
          parentCompGroupByTaskId.set(comp.taskId, grp);
        }
      }
    }

    const pushedParentIds = new Set<number>();

    for (const comp of doneCompletions) {
      if (comp.parentTaskId) {
        const parentCompGrp = parentCompGroupByTaskId.get(comp.parentTaskId);
        if (parentCompGrp) {
          parentCompGrp.subtasks.push(comp);
          if (!pushedParentIds.has(comp.parentTaskId)) {
            pushedParentIds.add(comp.parentTaskId);
            groups.push(parentCompGrp);
          }
          continue;
        }
        if (comp.parentTask) {
          const existingCtx = contextGroupByParentId.get(comp.parentTaskId);
          if (existingCtx) {
            existingCtx.subtasks.push(comp);
          } else {
            const ctxGrp: Extract<DoneGroup, { kind: "context_parent" }> = {
              kind: "context_parent",
              key: `ctx-parent-${comp.parentTaskId}`,
              parentTask: comp.parentTask,
              subtasks: [comp],
            };
            contextGroupByParentId.set(comp.parentTaskId, ctxGrp);
            groups.push(ctxGrp);
          }
          continue;
        }
      }

      if (!comp.parentTaskId && comp.taskId !== null) {
        const registered = parentCompGroupByTaskId.get(comp.taskId);
        if (registered && registered.completion.id === comp.id) {
          if (!pushedParentIds.has(comp.taskId)) {
            pushedParentIds.add(comp.taskId);
            groups.push(registered);
          }
          continue;
        }
      }

      groups.push({
        kind: "parent_completion",
        key: `comp-${comp.id}`,
        completion: comp,
        subtasks: [],
      });
    }

    return groups;
  }, [doneCompletions]);

  return (
    <section
      className="dc-tasks-view"
      aria-label="Today tasks"
      data-testid="tasks-today-view"
    >
      <div className="dc-tasks-view-header">
        <h2 className="dc-tasks-view-title">
          {formatTaskGroupHeading(localToday, localToday)}
        </h2>
        <div className="dc-tasks-header-right">
          <span className="dc-tasks-count-meta dc-mono">
            {activeCount} active · {doneCount} done
          </span>
          {onOpenBatchRelay && !selectMode && (
            <button
              type="button"
              className="dc-icon-btn dc-select-toggle-btn"
              aria-label="Batch Import Relay"
              title="Batch Import Relay"
              onClick={onOpenBatchRelay}
              data-testid="tasks-batch-relay-btn"
            >
              <Icon name="sparkles" size={14} />
            </button>
          )}
          {!readOnly && onToggleSelectMode && (
            <button
              type="button"
              className={`dc-icon-btn dc-select-toggle-btn${selectMode ? " is-active" : ""}`}
              aria-label={selectMode ? "Exit select mode" : "Select tasks"}
              title={selectMode ? "Exit select mode" : "Select tasks"}
              aria-pressed={selectMode}
              onClick={onToggleSelectMode}
              data-testid="tasks-select-toggle"
            >
              <Icon name="checkSquare" size={14} />
            </button>
          )}
        </div>
      </div>

      {upcomingAssessments.length > 0 && (
        <div
          className="dc-assessments-strip"
          role="region"
          aria-label="Upcoming assessments"
          data-testid="assessments-countdown-strip"
        >
          <div className="dc-assessments-strip-head">
            <span className="dc-assessments-strip-label">
              <Icon name="graduationCap" size={14} />
              Upcoming assessments
            </span>
            <span className="dc-mono dc-muted-sm">
              {upcomingAssessments.length}
            </span>
          </div>
          <div className="dc-assessments-list">
            {upcomingAssessments.map((item) => {
              const countdown = `${item.daysRemaining}d`;
              const projLabel = item.projectCode || item.projectName;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`dc-assessment-row${item.daysRemaining <= 2 ? " is-urgent" : ""}`}
                  onClick={() => onOpenAssessmentById(item.id)}
                  data-testid={`assessment-card-${item.id}`}
                >
                  <span className="dc-assessment-row-title">{item.title}</span>
                  {item.subtaskCount > 0 && (
                    <span className="dc-assessment-row-progress dc-mono">
                      {item.subtaskCompletedCount}/{item.subtaskCount}
                    </span>
                  )}
                  <span className="dc-assessment-row-days dc-mono">
                    {countdown}
                  </span>
                  {projLabel && (
                    <span className="dc-assessment-row-project">
                      {item.projectEmoji ? (
                        <span className="dc-project-emoji" aria-hidden="true">
                          {item.projectEmoji}
                        </span>
                      ) : (
                        <span
                          className="dc-task-color-dot"
                          style={{
                            background: item.projectColorHex ?? "#10b981",
                          }}
                          aria-hidden="true"
                        />
                      )}
                      <span>{projLabel}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="dc-tasks-sections">
        {overdueTasks.length > 0 && (
          <div className="dc-tasks-group" data-testid="overdue-section">
            <div
              className="dc-alert is-warning dc-overdue-banner"
              role="status"
              data-testid="overdue-banner"
            >
              <div className="dc-alert-content">
                <div className="dc-alert-title">
                  {overdueTasks.length} overdue{" "}
                  {overdueTasks.length === 1 ? "task" : "tasks"}
                </div>
              </div>
              <div className="dc-alert-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  disabled={readOnly || reschedulingOverdue}
                  onClick={onRescheduleOverdue}
                  data-testid="reschedule-overdue-btn"
                >
                  <Icon name="calendar" size={13} />
                  <span>
                    {reschedulingOverdue ? "Moving…" : "Move to Today"}
                  </span>
                </button>
              </div>
            </div>

            <div className="dc-task-list">
              {overdueTasks.map((task) => (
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
          </div>
        )}

        <div className="dc-tasks-group" data-testid="today-active-list">
          {(overdueTasks.length > 0 || doneCompletions.length > 0) &&
            activeTasks.length > 0 && (
              <div className="dc-tasks-group-head">
                <span>Scheduled for today</span>
                <span className="dc-mono">{activeTasks.length}</span>
              </div>
            )}

          {activeTasks.length > 0 ? (
            <>
              <div className="dc-task-list">
                {activeTasks.map((task) => (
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
                  onClick={onOpenQuickCapture}
                  data-testid="today-add-task-btn"
                >
                  <Icon name="plus" size={13} />
                  <span>Add Task</span>
                </button>
              )}
            </>
          ) : overdueTasks.length === 0 && !loading ? (
            <div className="dc-tasks-empty" data-testid="today-empty-state">
              <Icon name="checkCircle" size={20} />
              <div className="dc-tasks-empty-title">All clear for today</div>
              {!readOnly && (
                <button
                  type="button"
                  className="dc-btn dc-btn-primary dc-btn-sm"
                  onClick={onOpenQuickCapture}
                  data-testid="today-add-task-btn"
                >
                  <Icon name="plus" size={14} />
                  Add Task
                </button>
              )}
            </div>
          ) : !readOnly && overdueTasks.length > 0 ? (
            <button
              type="button"
              className="dc-task-add-wide-btn"
              onClick={onOpenQuickCapture}
              data-testid="today-add-task-btn"
            >
              <Icon name="plus" size={13} />
              <span>Add Task</span>
            </button>
          ) : null}
        </div>

        <div
          className="dc-tasks-group dc-today-done-section"
          data-testid="today-done-list"
        >
          <div className="dc-tasks-group-head">
            <span className="dc-completed-head-wrap">
              <span>Completed</span>
              <button
                ref={completedDateBtnRef}
                type="button"
                className="dc-completed-date-trigger"
                aria-label={`Change completed tasks date (currently ${completedDateLabel})`}
                aria-expanded={Boolean(completedPickerAnchor)}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  setCompletedPickerAnchor((prev) => (prev ? null : btn));
                }}
                data-testid="completed-date-trigger"
              >
                <span>{completedDateLabel}</span>
                <Icon name="chevronDown" size={12} />
              </button>
            </span>
            <span className="dc-mono">{doneCompletions.length}</span>
          </div>

          {doneCompletions.length > 0 ? (
            <div className="dc-task-list">
              {doneGroups.map((group) => {
                const renderDoneSubtasks = (subs: TaskCompletionRecord[]) => (
                  <div className="dc-task-subtasks-list">
                    {subs.map((subComp) => {
                      const subStars =
                        TASK_PRIORITY_ASTERISKS[subComp.snapshotPriority];
                      return (
                        <div
                          key={subComp.id}
                          className="dc-task-subtask-row is-done"
                          data-testid={`done-completion-${subComp.id}`}
                        >
                          <button
                            type="button"
                            className="dc-task-check is-sm is-checked"
                            aria-label={`Restore "${subComp.taskTitleSnapshot}" to active`}
                            disabled={readOnly || subComp.taskId === null}
                            onClick={() => onUndoCompletion(subComp)}
                            data-testid={`undo-completion-${subComp.id}`}
                            title={
                              readOnly
                                ? "Completed"
                                : "Click to mark incomplete and return to Active"
                            }
                          >
                            <Icon name="check" size={10} />
                          </button>
                          <div className="dc-task-subtask-main">
                            <span className="dc-task-subtask-title is-static">
                              {subComp.taskTitleSnapshot}
                            </span>
                            {subStars && (
                              <span
                                className={`dc-prio-stars is-prio-${subComp.snapshotPriority}`}
                                title={`${TASK_PRIORITY_LABELS[subComp.snapshotPriority]} priority`}
                              >
                                {subStars}
                              </span>
                            )}
                          </div>
                          <span className="dc-task-meta-item dc-mono">
                            {formatTimeFromIso(subComp.completedAt)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                );

                if (group.kind === "context_parent") {
                  const parent = group.parentTask;
                  const parentDone = parent.status === "done";
                  const parentStars = TASK_PRIORITY_ASTERISKS[parent.priority];
                  const parentProjLabel =
                    parent.projectCode || parent.projectName;
                  const parentDoLabel = formatTaskDateLabel(
                    parent.doDate,
                    localToday,
                  );
                  return (
                    <div
                      key={group.key}
                      className={`dc-task-item is-context-parent${parentDone ? " is-done" : ""}`}
                      data-testid={`done-parent-wrapper-${parent.id}`}
                    >
                      <div className="dc-task-row">
                        <button
                          type="button"
                          className={`dc-task-check is-prio-${parent.priority}${parentDone ? " is-checked" : ""}`}
                          aria-label={
                            parentDone
                              ? `Mark "${parent.title}" incomplete`
                              : `Complete "${parent.title}"`
                          }
                          disabled={readOnly}
                          onClick={() => {
                            if (readOnly) return;
                            if (parentDone) onUncompleteTask(parent);
                            else onCompleteTask(parent);
                          }}
                          data-testid={`done-parent-check-${parent.id}`}
                        >
                          {parentDone && <Icon name="check" size={11} />}
                        </button>
                        <div className="dc-task-main">
                          <div className="dc-task-title-line">
                            <button
                              type="button"
                              className="dc-task-title-btn"
                              onClick={() => onOpenTaskDetail(parent)}
                            >
                              {parent.title}
                            </button>
                            {parentStars && (
                              <span
                                className={`dc-prio-stars is-prio-${parent.priority}`}
                                title={`${TASK_PRIORITY_LABELS[parent.priority]} priority`}
                              >
                                {parentStars}
                              </span>
                            )}
                          </div>
                          {parentProjLabel && (
                            <div className="dc-task-meta-inline">
                              {parent.effectiveProjectId ? (
                                <button
                                  type="button"
                                  className="dc-task-meta-item dc-task-meta-project dc-task-project-btn"
                                  onClick={() =>
                                    onOpenProjectDetail(parent.effectiveProjectId!)
                                  }
                                >
                                  {parent.projectEmoji ? (
                                    <span
                                      className="dc-project-emoji"
                                      aria-hidden="true"
                                    >
                                      {parent.projectEmoji}
                                    </span>
                                  ) : (
                                    <span
                                      className="dc-task-color-dot"
                                      style={{
                                        background:
                                          parent.projectColorHex ?? "#10b981",
                                      }}
                                      aria-hidden="true"
                                    />
                                  )}
                                  <span>{parentProjLabel}</span>
                                </button>
                              ) : (
                                <span className="dc-task-meta-item dc-task-meta-project">
                                  <span>{parentProjLabel}</span>
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                        {parentDoLabel && (
                          <div className="dc-task-right">
                            <span
                              className={`dc-task-meta-item dc-mono${
                                !parentDone &&
                                parent.doDate &&
                                parent.doDate < localToday
                                  ? " is-overdue"
                                  : parent.doDate === localToday
                                    ? " is-today"
                                    : ""
                              }`}
                            >
                              Do {parentDoLabel}
                            </span>
                          </div>
                        )}
                      </div>
                      {renderDoneSubtasks(group.subtasks)}
                    </div>
                  );
                }

                const comp = group.completion;
                const prioStars = TASK_PRIORITY_ASTERISKS[comp.snapshotPriority];
                const projLabel =
                  comp.snapshotProjectCode || comp.snapshotProjectName;
                return (
                  <div
                    key={group.key}
                    className="dc-task-item is-done"
                    data-testid={`done-completion-${comp.id}`}
                  >
                    <div className="dc-task-row">
                      <button
                        type="button"
                        className="dc-task-check is-checked"
                        aria-label={`Restore "${comp.taskTitleSnapshot}" to active`}
                        disabled={readOnly || comp.taskId === null}
                        onClick={() => onUndoCompletion(comp)}
                        data-testid={`undo-completion-${comp.id}`}
                        title={
                          readOnly
                            ? "Completed"
                            : "Click to mark incomplete and return to Active"
                        }
                      >
                        <Icon name="check" size={11} />
                      </button>
                      <div className="dc-task-main">
                        <div className="dc-task-title-line">
                          <span className="dc-task-title-static">
                            {comp.taskTitleSnapshot}
                          </span>
                          {prioStars && (
                            <span
                              className={`dc-prio-stars is-prio-${comp.snapshotPriority}`}
                              title={`${TASK_PRIORITY_LABELS[comp.snapshotPriority]} priority`}
                            >
                              {prioStars}
                            </span>
                          )}
                        </div>
                        <div className="dc-task-meta-inline">
                          {projLabel &&
                            (comp.snapshotProjectId ? (
                              <button
                                type="button"
                                className="dc-task-meta-item dc-task-meta-project dc-task-project-btn"
                                onClick={() =>
                                  onOpenProjectDetail(comp.snapshotProjectId!)
                                }
                              >
                                {comp.snapshotProjectEmoji && (
                                  <span
                                    className="dc-project-emoji"
                                    aria-hidden="true"
                                  >
                                    {comp.snapshotProjectEmoji}
                                  </span>
                                )}
                                <span>{projLabel}</span>
                              </button>
                            ) : (
                              <span className="dc-task-meta-item dc-task-meta-project">
                                {comp.snapshotProjectEmoji && (
                                  <span
                                    className="dc-project-emoji"
                                    aria-hidden="true"
                                  >
                                    {comp.snapshotProjectEmoji}
                                  </span>
                                )}
                                <span>{projLabel}</span>
                              </span>
                            ))}
                          {comp.snapshotTaskType !== "general" && (
                            <span className="dc-task-meta-item">
                              {TASK_TYPE_LABELS[comp.snapshotTaskType]}
                            </span>
                          )}
                          {comp.snapshotIsRecurring && (
                            <span className="dc-task-meta-item">
                              <Icon name="repeat" size={11} />
                              <span>Recurring</span>
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="dc-task-right">
                        <span className="dc-task-meta-item dc-mono">
                          {formatTimeFromIso(comp.completedAt)}
                        </span>
                      </div>
                    </div>
                    {group.subtasks.length > 0 &&
                      renderDoneSubtasks(group.subtasks)}
                  </div>
                );
              })}
            </div>
          ) : (
            <div
              className="dc-completed-empty"
              data-testid="completed-empty-note"
            >
              No tasks completed{" "}
              {completedDate === localToday
                ? "today"
                : `on ${completedDateLabel}`}
            </div>
          )}
        </div>

        <TaskDatePopover
          anchorEl={completedPickerAnchor}
          value={completedDate}
          localToday={localToday}
          label="Completed date"
          mode="past"
          onSelect={(iso) => {
            if (iso) onCompletedDateChange(iso);
          }}
          onClose={() => setCompletedPickerAnchor(null)}
        />
      </div>
    </section>
  );
}
