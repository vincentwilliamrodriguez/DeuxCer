import type {
  TaskProjectSummaryRecord,
  TaskRecord,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import { formatTaskGroupHeading } from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

export interface TasksTomorrowViewProps {
  localToday: string;
  localTomorrow: string;
  tasks: TaskRecord[];
  projects: readonly TaskProjectSummaryRecord[];
  loading: boolean;
  readOnly: boolean;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtask: (parentTask: TaskRecord, title: string) => Promise<void>;
  onOpenQuickCaptureForTomorrow: () => void;
}

export function TasksTomorrowView({
  localToday,
  localTomorrow,
  tasks,
  projects,
  loading,
  readOnly,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onQuickUpdateTask,
  onAddSubtask,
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
        <div className="dc-tasks-header-right">
          <span className="dc-badge dc-mono">
            {tasks.length} {tasks.length === 1 ? "task" : "tasks"}
          </span>
          {!readOnly && (
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              onClick={onOpenQuickCaptureForTomorrow}
              data-testid="tomorrow-plan-btn"
            >
              <Icon name="plus" size={13} />
              Plan for Tomorrow
            </button>
          )}
        </div>
      </div>

      {tasks.length > 0 ? (
        <div className="dc-task-list" data-testid="tomorrow-task-list">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              localToday={localToday}
              readOnly={readOnly}
              showQuickToday
              showInlineQuickEdit
              projects={projects}
              onComplete={onCompleteTask}
              onUncomplete={onUncompleteTask}
              onOpenDetail={onOpenTaskDetail}
              onQuickUpdate={onQuickUpdateTask}
              onAddSubtask={onAddSubtask}
            />
          ))}
        </div>
      ) : !loading ? (
        <div className="dc-tasks-empty" data-testid="tomorrow-empty-state">
          <Icon name="sunrise" size={22} />
          <div className="dc-tasks-empty-title">
            Nothing scheduled for tomorrow yet
          </div>
          {!readOnly && (
            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-sm"
              onClick={onOpenQuickCaptureForTomorrow}
            >
              <Icon name="plus" size={14} />
              Add Tomorrow Task
            </button>
          )}
        </div>
      ) : null}
    </section>
  );
}
