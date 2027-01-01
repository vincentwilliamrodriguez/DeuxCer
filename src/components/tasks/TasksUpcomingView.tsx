import { useMemo, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import { addDaysIso } from "../../../shared/taskRecurrence.js";
import type {
  TaskPriority,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskType,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import { formatTaskGroupHeading } from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";
import { TasksCalendarView } from "./TasksCalendarView.js";

export type UpcomingViewMode = "list" | "calendar";

export interface TasksUpcomingFilters {
  q: string;
  projectId: string; // "" | "none" | String(id)
  priority: TaskPriority | "";
  taskType: TaskType | "";
}

export interface TasksUpcomingViewProps {
  localToday: string;
  tasks: TaskRecord[];
  unscheduledTasks: TaskRecord[];
  projects: TaskProjectSummaryRecord[];
  filters: TasksUpcomingFilters;
  onFiltersChange: (next: TasksUpcomingFilters) => void;
  loading: boolean;
  readOnly: boolean;
  viewMode: UpcomingViewMode;
  onViewModeChange: (mode: UpcomingViewMode) => void;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelectMode?: () => void;
  onToggleSelectTask?: (task: TaskRecord, shiftKey: boolean) => void;
  onOpenBatchRelay?: () => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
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

export function TasksUpcomingView({
  localToday,
  tasks,
  unscheduledTasks,
  projects,
  filters,
  onFiltersChange,
  loading,
  readOnly,
  viewMode,
  onViewModeChange,
  selectMode = false,
  selectedIds,
  onToggleSelectMode,
  onToggleSelectTask,
  onOpenBatchRelay,
  revealedTaskId = null,
  onRevealTask,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onOpenProjectDetail,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenQuickCaptureWithPreset,
}: TasksUpcomingViewProps) {
  const [unscheduledOpen, setUnscheduledOpen] = useState(true);

  const hasActiveFilters = Boolean(
    filters.q.trim() ||
      filters.projectId ||
      filters.priority ||
      filters.taskType,
  );

  const next7Cutoff = useMemo(() => addDaysIso(localToday, 7), [localToday]);

  const { nearGroups, laterTasks } = useMemo(() => {
    const byDate = new Map<string, TaskRecord[]>();
    const later: TaskRecord[] = [];

    for (const task of tasks) {
      let anchor: string | null =
        task.doDate && task.doDate > localToday
          ? task.doDate
          : task.dueDate && task.dueDate > localToday
            ? task.dueDate
            : null;
      if (!anchor && task.isContextParent && task.subtasks && task.subtasks.length > 0) {
        let earliest = "9999-12-31";
        for (const sub of task.subtasks) {
          const sd =
            sub.doDate && sub.doDate > localToday
              ? sub.doDate
              : sub.dueDate && sub.dueDate > localToday
                ? sub.dueDate
                : null;
          if (sd && sd < earliest) earliest = sd;
        }
        if (earliest !== "9999-12-31") anchor = earliest;
      }
      if (!anchor) {
        anchor = task.doDate ?? task.dueDate;
      }
      if (!anchor || anchor > next7Cutoff) {
        later.push(task);
      } else {
        const list = byDate.get(anchor) ?? [];
        list.push(task);
        byDate.set(anchor, list);
      }
    }

    const sortedDates = [...byDate.keys()].sort();
    return {
      nearGroups: sortedDates.map((date) => ({
        date,
        label: formatTaskGroupHeading(date, localToday),
        items: byDate.get(date)!,
      })),
      laterTasks: later,
    };
  }, [tasks, next7Cutoff, localToday]);

  const projectOptions = useMemo(
    () => [
      { value: "", label: "All Projects" },
      { value: "none", label: "No Project" },
      ...projects
        .filter((p) => p.status !== "archived")
        .map((p) => ({
          value: String(p.id),
          label: `${p.emoji ? `${p.emoji} ` : ""}${p.code ? `${p.code} · ${p.name}` : p.name}`,
        })),
    ],
    [projects],
  );

  const priorityOptions = useMemo(
    () => [
      { value: "", label: "All Priorities" },
      ...TASK_PRIORITIES.map((p) => ({
        value: p,
        label: TASK_PRIORITY_LABELS[p],
      })),
    ],
    [],
  );

  const typeOptions = useMemo(
    () => [
      { value: "", label: "All Types" },
      ...TASK_TYPES.map((t) => ({
        value: t,
        label: TASK_TYPE_LABELS[t],
      })),
    ],
    [],
  );

  const activeFilterPreset = useMemo(
    () => ({
      projectId:
        filters.projectId && filters.projectId !== "none"
          ? Number(filters.projectId)
          : undefined,
      priority: filters.priority || undefined,
      taskType: filters.taskType || undefined,
    }),
    [filters.projectId, filters.priority, filters.taskType],
  );

  const hasDatedTasks = nearGroups.length > 0 || laterTasks.length > 0;

  return (
    <section
      className="dc-tasks-view"
      aria-label="Upcoming tasks"
      data-testid="tasks-upcoming-view"
    >
      <div className="dc-tasks-view-header">
        <h2 className="dc-tasks-view-title">Upcoming</h2>
        <div className="dc-tasks-header-right">
          <span className="dc-tasks-count-meta dc-mono">
            {viewMode === "calendar"
              ? `${tasks.length} dated`
              : `${tasks.length} scheduled · ${unscheduledTasks.length} unscheduled`}
          </span>
          <div
            className="dc-segmented dc-icon-segmented"
            role="group"
            aria-label="Upcoming view mode"
          >
            <button
              type="button"
              className={`dc-segmented-btn dc-icon-seg-btn${viewMode === "list" ? " is-active" : ""}`}
              aria-label="List view"
              title="List view"
              aria-pressed={viewMode === "list"}
              onClick={() => onViewModeChange("list")}
              data-testid="upcoming-view-list"
            >
              <Icon name="list" size={14} />
            </button>
            <button
              type="button"
              className={`dc-segmented-btn dc-icon-seg-btn${viewMode === "calendar" ? " is-active" : ""}`}
              aria-label="Calendar view"
              title="Calendar view"
              aria-pressed={viewMode === "calendar"}
              onClick={() => onViewModeChange("calendar")}
              data-testid="upcoming-view-calendar"
            >
              <Icon name="calendar" size={14} />
            </button>
          </div>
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

      <div className="dc-tasks-filter-bar" data-testid="upcoming-filters">
        <div className="dc-tasks-search-wrap">
          <Icon name="search" size={14} />
          <input
            type="search"
            className="dc-input dc-tasks-search-input"
            placeholder="Search"
            aria-label="Search upcoming tasks"
            value={filters.q}
            onChange={(e) =>
              onFiltersChange({ ...filters, q: e.target.value })
            }
            data-testid="upcoming-search-input"
          />
          {filters.q && (
            <button
              type="button"
              className="dc-icon-btn dc-tasks-search-clear"
              aria-label="Clear search"
              onClick={() => onFiltersChange({ ...filters, q: "" })}
            >
              <Icon name="x" size={12} />
            </button>
          )}
        </div>

        <div className="dc-tasks-filter-selects">
          <DropdownSelect
            value={filters.projectId}
            options={projectOptions}
            ariaLabel="Filter by project"
            onChange={(val) =>
              onFiltersChange({ ...filters, projectId: val })
            }
            testId="upcoming-project-filter"
          />
          <DropdownSelect
            value={filters.priority}
            options={priorityOptions}
            ariaLabel="Filter by priority"
            onChange={(val) =>
              onFiltersChange({
                ...filters,
                priority: val as TaskPriority | "",
              })
            }
            testId="upcoming-priority-filter"
          />
          <DropdownSelect
            value={filters.taskType}
            options={typeOptions}
            ariaLabel="Filter by task type"
            onChange={(val) =>
              onFiltersChange({
                ...filters,
                taskType: val as TaskType | "",
              })
            }
            testId="upcoming-type-filter"
          />
          {hasActiveFilters && (
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-sm"
              onClick={() =>
                onFiltersChange({
                  q: "",
                  projectId: "",
                  priority: "",
                  taskType: "",
                })
              }
              data-testid="upcoming-reset-filters"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {viewMode === "calendar" ? (
        <TasksCalendarView
          localToday={localToday}
          tasks={tasks}
          loading={loading}
          readOnly={readOnly}
          selectMode={selectMode}
          selectedIds={selectedIds}
          onToggleSelectTask={onToggleSelectTask}
          revealedTaskId={revealedTaskId}
          onRevealTask={onRevealTask}
          hasActiveFilters={hasActiveFilters}
          activeFilterPreset={activeFilterPreset}
          onCompleteTask={onCompleteTask}
          onUncompleteTask={onUncompleteTask}
          onOpenTaskDetail={onOpenTaskDetail}
          onOpenProjectDetail={onOpenProjectDetail}
          onQuickUpdateTask={onQuickUpdateTask}
          onAddSubtaskQuickCapture={onAddSubtaskQuickCapture}
          onOpenQuickCaptureWithPreset={onOpenQuickCaptureWithPreset}
        />
      ) : (
        <div className="dc-tasks-sections">
        {nearGroups.map((group) => (
          <div
            key={group.date}
            className="dc-tasks-group"
            data-testid={`upcoming-group-${group.date}`}
          >
            <div className="dc-tasks-group-head">
              <span>{group.label}</span>
              <span className="dc-mono">{group.items.length}</span>
            </div>
            <div className="dc-task-list">
              {group.items.map((task) => (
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
        ))}

        {laterTasks.length > 0 && (
          <div className="dc-tasks-group" data-testid="upcoming-group-later">
            <div className="dc-tasks-group-head">
              <span>Later</span>
              <span className="dc-mono">{laterTasks.length}</span>
            </div>
            <div className="dc-task-list">
              {laterTasks.map((task) => (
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

        {hasDatedTasks && !readOnly && (
          <button
            type="button"
            className="dc-task-add-wide-btn"
            onClick={() => onOpenQuickCaptureWithPreset(activeFilterPreset)}
            data-testid="upcoming-add-task-btn"
          >
            <Icon name="plus" size={13} />
            <span>Add Task</span>
          </button>
        )}

        {!hasDatedTasks && !loading && (
          <div className="dc-tasks-empty" data-testid="upcoming-dated-empty">
            <Icon name="calendar" size={20} />
            <div className="dc-tasks-empty-title">
              {hasActiveFilters
                ? "No scheduled tasks match these filters"
                : "No future dated tasks yet"}
            </div>
            {!readOnly && (
              <button
                type="button"
                className="dc-btn dc-btn-primary dc-btn-sm"
                onClick={() => onOpenQuickCaptureWithPreset(activeFilterPreset)}
                data-testid="upcoming-add-task-btn"
              >
                <Icon name="plus" size={14} />
                Add Task
              </button>
            )}
          </div>
        )}

        <div
          className="dc-tasks-group dc-unscheduled-section"
          data-testid="upcoming-unscheduled-section"
        >
          <button
            type="button"
            className="dc-tasks-collapse-head"
            aria-expanded={unscheduledOpen}
            onClick={() => setUnscheduledOpen((v) => !v)}
            data-testid="toggle-unscheduled-btn"
          >
            <span className="dc-tasks-collapse-left">
              <Icon
                name={unscheduledOpen ? "chevronDown" : "chevronRight"}
                size={14}
              />
              <Icon name="inbox" size={14} />
              <span>Unscheduled</span>
            </span>
            <span className="dc-tasks-count-meta dc-mono">
              {unscheduledTasks.length}
            </span>
          </button>

          {unscheduledOpen &&
            (unscheduledTasks.length > 0 ? (
              <>
                <div
                  className="dc-task-list"
                  data-testid="upcoming-unscheduled-list"
                >
                  {unscheduledTasks.map((task) => (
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
                        doDate: null,
                      })
                    }
                    data-testid="unscheduled-add-task-btn"
                  >
                    <Icon name="plus" size={13} />
                    <span>Add Task</span>
                  </button>
                )}
              </>
            ) : (
              <div className="dc-tasks-empty">
                <div className="dc-tasks-empty-title">
                  No unscheduled tasks
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    onClick={() =>
                      onOpenQuickCaptureWithPreset({
                        ...activeFilterPreset,
                        doDate: null,
                      })
                    }
                    data-testid="unscheduled-add-task-btn"
                  >
                    <Icon name="plus" size={13} />
                    Add Task
                  </button>
                )}
              </div>
            ))}
        </div>
      </div>
      )}
    </section>
  );
}
