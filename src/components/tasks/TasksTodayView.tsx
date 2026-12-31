import {
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import type {
  TaskCompletionRecord,
  TaskRecord,
  UpcomingAssessmentRecord,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import {
  formatTaskGroupHeading,
  formatTimeFromIso,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

export interface TasksTodayViewProps {
  localToday: string;
  activeTasks: TaskRecord[];
  overdueTasks: TaskRecord[];
  doneCompletions: TaskCompletionRecord[];
  upcomingAssessments: UpcomingAssessmentRecord[];
  loading: boolean;
  readOnly: boolean;
  reschedulingOverdue: boolean;
  onRescheduleOverdue: () => void;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onUndoCompletion: (completion: TaskCompletionRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onOpenAssessmentById: (taskId: number) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture: (parentTask: TaskRecord) => void;
  onOpenQuickCapture: () => void;
}

export function TasksTodayView({
  localToday,
  activeTasks,
  overdueTasks,
  doneCompletions,
  upcomingAssessments,
  loading,
  readOnly,
  reschedulingOverdue,
  onRescheduleOverdue,
  onCompleteTask,
  onUncompleteTask,
  onUndoCompletion,
  onOpenTaskDetail,
  onOpenAssessmentById,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenQuickCapture,
}: TasksTodayViewProps) {
  const activeCount = activeTasks.length + overdueTasks.length;
  const doneCount = doneCompletions.length;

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
        <span className="dc-tasks-count-meta dc-mono">
          {activeCount} active · {doneCount} done
        </span>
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
          <div className="dc-assessments-cards">
            {upcomingAssessments.map((item) => {
              const countdown =
                item.daysRemaining === 0
                  ? "Due today"
                  : item.daysRemaining === 1
                    ? "1d left"
                    : `${item.daysRemaining}d left`;
              const projLabel = item.projectCode || item.projectName;
              return (
                <button
                  key={item.id}
                  type="button"
                  className={`dc-assessment-card${item.daysRemaining <= 2 ? " is-urgent" : ""}`}
                  onClick={() => onOpenAssessmentById(item.id)}
                  data-testid={`assessment-card-${item.id}`}
                >
                  <div className="dc-assessment-card-top">
                    <span className="dc-assessment-countdown dc-mono">
                      {countdown}
                    </span>
                    {item.subtaskCount > 0 && (
                      <span className="dc-assessment-progress dc-mono">
                        {item.subtaskCompletedCount}/{item.subtaskCount}
                      </span>
                    )}
                  </div>
                  <div className="dc-assessment-title">{item.title}</div>
                  {projLabel && (
                    <div className="dc-assessment-project">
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
                    </div>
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
                  onComplete={onCompleteTask}
                  onUncomplete={onUncompleteTask}
                  onOpenDetail={onOpenTaskDetail}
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
                    onComplete={onCompleteTask}
                    onUncomplete={onUncompleteTask}
                    onOpenDetail={onOpenTaskDetail}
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

        {doneCompletions.length > 0 && (
          <div
            className="dc-tasks-group dc-today-done-section"
            data-testid="today-done-list"
          >
            <div className="dc-tasks-group-head">
              <span>Completed today</span>
              <span className="dc-mono">{doneCompletions.length}</span>
            </div>

            <div className="dc-task-list">
              {doneCompletions.map((comp) => {
                const prioStars = TASK_PRIORITY_ASTERISKS[comp.snapshotPriority];
                const projLabel =
                  comp.snapshotProjectCode || comp.snapshotProjectName;
                return (
                  <div
                    key={comp.id}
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
                          {projLabel && (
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
                          )}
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
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
