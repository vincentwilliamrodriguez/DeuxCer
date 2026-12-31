import {
  TASK_PRIORITY_LABELS,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import type {
  TaskCompletionRecord,
  TaskRecord,
  TodaySubtab,
  UpcomingAssessmentRecord,
} from "../../../shared/types.js";
import {
  formatTaskGroupHeading,
  formatTimeFromIso,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

export interface TasksTodayViewProps {
  localToday: string;
  subtab: TodaySubtab;
  onSubtabChange: (tab: TodaySubtab) => void;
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
  onQuickUpdateTask: (
    task: TaskRecord,
    patch: { doDate?: string | null; dueDate?: string | null },
  ) => void;
  onAddSubtask: (parentTask: TaskRecord, title: string) => Promise<void>;
  onOpenQuickCapture: () => void;
}

export function TasksTodayView({
  localToday,
  subtab,
  onSubtabChange,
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
  onAddSubtask,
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
        <div>
          <h2 className="dc-tasks-view-title">
            {formatTaskGroupHeading(localToday, localToday)}
          </h2>
        </div>

        <div
          className="dc-segmented-group"
          role="tablist"
          aria-label="Today filter"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subtab === "active"}
            className={`dc-segmented-btn is-accent${subtab === "active" ? " is-active" : ""}`}
            onClick={() => onSubtabChange("active")}
            data-testid="today-subtab-active"
          >
            Active <span className="dc-mono">({activeCount})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subtab === "done"}
            className={`dc-segmented-btn is-accent${subtab === "done" ? " is-active" : ""}`}
            onClick={() => onSubtabChange("done")}
            data-testid="today-subtab-done"
          >
            Done <span className="dc-mono">({doneCount})</span>
          </button>
        </div>
      </div>

      {upcomingAssessments.length > 0 && (
        <div
          className="dc-assessments-strip"
          role="region"
          aria-label="Upcoming Assessments"
          data-testid="assessments-countdown-strip"
        >
          <div className="dc-assessments-strip-head">
            <span className="dc-assessments-strip-label">
              <Icon name="graduationCap" size={13} />
              Upcoming Assessments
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
                  {item.projectName && (
                    <div className="dc-assessment-project">
                      <span
                        className="dc-task-color-dot"
                        style={{
                          background: item.projectColorHex ?? "#10b981",
                        }}
                        aria-hidden="true"
                      />
                      <span>{item.projectName}</span>
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {subtab === "active" ? (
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
                    {reschedulingOverdue
                      ? "Moving…"
                      : "Move overdue Do Dates to Today"}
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
                    showQuickToday
                    onComplete={onCompleteTask}
                    onUncomplete={onUncompleteTask}
                    onOpenDetail={onOpenTaskDetail}
                    onQuickUpdate={onQuickUpdateTask}
                    onAddSubtask={onAddSubtask}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="dc-tasks-group" data-testid="today-active-list">
            {overdueTasks.length > 0 && activeTasks.length > 0 && (
              <div className="dc-tasks-group-head">
                <span>Scheduled for Today</span>
                <span className="dc-mono">{activeTasks.length}</span>
              </div>
            )}

            {activeTasks.length > 0 ? (
              <div className="dc-task-list">
                {activeTasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    localToday={localToday}
                    readOnly={readOnly}
                    showQuickTomorrow
                    onComplete={onCompleteTask}
                    onUncomplete={onUncompleteTask}
                    onOpenDetail={onOpenTaskDetail}
                    onQuickUpdate={onQuickUpdateTask}
                    onAddSubtask={onAddSubtask}
                  />
                ))}
              </div>
            ) : overdueTasks.length === 0 && !loading ? (
              <div className="dc-tasks-empty" data-testid="today-empty-state">
                <Icon name="checkCircle" size={22} />
                <div className="dc-tasks-empty-title">All clear for today</div>
                {!readOnly && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-primary dc-btn-sm"
                    onClick={onOpenQuickCapture}
                  >
                    <Icon name="plus" size={14} />
                    Quick Capture
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div
          className="dc-tasks-group"
          data-testid="today-done-list"
        >
          {doneCompletions.length > 0 ? (
            <div className="dc-task-list">
              {doneCompletions.map((comp) => (
                <div
                  key={comp.id}
                  className="dc-task-item is-done"
                  data-testid={`done-completion-${comp.id}`}
                >
                  <div className="dc-task-row">
                    <span
                      className="dc-task-check is-checked is-static"
                      aria-hidden="true"
                    >
                      <Icon name="check" size={11} />
                    </span>
                    <div className="dc-task-main">
                      <div className="dc-task-title-line">
                        <span className="dc-task-title-static">
                          {comp.taskTitleSnapshot}
                        </span>
                      </div>
                      <div className="dc-task-meta-row">
                        <span className="dc-task-pill is-project">
                          <span>{comp.snapshotProjectName}</span>
                        </span>
                        {comp.snapshotPriority !== "none" && (
                          <span
                            className={`dc-task-pill is-prio-${comp.snapshotPriority}`}
                          >
                            {TASK_PRIORITY_LABELS[comp.snapshotPriority]}
                          </span>
                        )}
                        {comp.snapshotTaskType !== "general" && (
                          <span
                            className={`dc-task-pill is-type-${comp.snapshotTaskType}`}
                          >
                            {TASK_TYPE_LABELS[comp.snapshotTaskType]}
                          </span>
                        )}
                        {comp.snapshotIsRecurring && (
                          <span className="dc-task-pill is-recur">
                            <Icon name="repeat" size={11} />
                            <span>Recurring</span>
                          </span>
                        )}
                        <span className="dc-task-pill dc-mono is-muted">
                          {formatTimeFromIso(comp.completedAt)}
                        </span>
                      </div>
                    </div>
                    <div className="dc-task-right">
                      {!readOnly && comp.taskId !== null && (
                        <button
                          type="button"
                          className="dc-btn dc-btn-quiet dc-btn-xs"
                          onClick={() => onUndoCompletion(comp)}
                          data-testid={`undo-completion-${comp.id}`}
                        >
                          <Icon name="undo" size={12} />
                          Undo
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="dc-tasks-empty" data-testid="today-done-empty">
              <Icon name="circle" size={20} />
              <div className="dc-tasks-empty-title">
                No tasks completed today yet
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
