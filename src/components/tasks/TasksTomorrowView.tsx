import type { TaskRecord, UpdateTaskRequest } from "../../../shared/types.js";
import { formatTaskGroupHeading } from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

export interface TasksTomorrowViewProps {
  localToday: string;
  localTomorrow: string;
  tasks: TaskRecord[];
  loading: boolean;
  readOnly: boolean;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onOpenProjectDetail: (projectId: number) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture: (parentTask: TaskRecord) => void;
  onOpenQuickCaptureForTomorrow: () => void;
}

export function TasksTomorrowView({
  localToday,
  localTomorrow,
  tasks,
  loading,
  readOnly,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onOpenProjectDetail,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenQuickCaptureForTomorrow,
}: TasksTomorrowViewProps) {
  return (
    <section
      className="dc-tasks-view"
      aria-label="Tomorrow tasks"
      data-testid="tasks-tomorrow-view"
    >
      <div className="dc-tasks-view-header">
        <h2 className="dc-tasks-view-title">
          {formatTaskGroupHeading(localTomorrow, localToday)}
        </h2>
        <span className="dc-tasks-count-meta dc-mono">
          {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
        </span>
      </div>

      {tasks.length > 0 ? (
        <div className="dc-tasks-group">
          <div className="dc-task-list" data-testid="tomorrow-task-list">
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                localToday={localToday}
                readOnly={readOnly}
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
              onClick={onOpenQuickCaptureForTomorrow}
              data-testid="tomorrow-add-task-btn"
            >
              <Icon name="plus" size={13} />
              <span>Add Task</span>
            </button>
          )}
        </div>
      ) : !loading ? (
        <div className="dc-tasks-empty" data-testid="tomorrow-empty-state">
          <Icon name="sunrise" size={20} />
          <div className="dc-tasks-empty-title">
            Nothing scheduled for tomorrow yet
          </div>
          {!readOnly && (
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-sm"
              onClick={onOpenQuickCaptureForTomorrow}
              data-testid="tomorrow-add-task-btn"
            >
              <Icon name="plus" size={14} />
              Add Task
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
