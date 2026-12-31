import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  CompleteTaskUndoPayload,
  CreateTaskProjectRequest,
  CreateTaskRequest,
  CreateTaskTermRequest,
  DataMode,
  TaskCompletionRecord,
  TaskNoProjectCounts,
  TaskProjectSummaryRecord,
  TaskRecord,
  TasksListResponse,
  TaskTermRecord,
  TodaySubtab,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
} from "../../../shared/types.js";
import {
  archiveTaskTermApi,
  completeTaskApi,
  createTaskApi,
  createTaskProjectApi,
  createTaskTermApi,
  deleteTaskApi,
  deleteTaskProjectApi,
  deleteTaskTermApi,
  fetchTaskProjects,
  fetchTasks,
  fetchTaskTerms,
  quickCaptureTaskApi,
  rescheduleOverdueTasksApi,
  uncompleteTaskApi,
  updateTaskApi,
  updateTaskProjectApi,
  updateTaskTermApi,
} from "../../api/client.js";
import {
  formatTaskDateLabel,
  getLocalTodayIso,
  getLocalTomorrowIso,
} from "../../utils/taskDates.js";
import type { TasksViewTab } from "../HeaderBar.js";
import { Icon } from "../Icon.js";
import { QuickCaptureFab } from "./QuickCaptureFab.js";
import { TaskDetailDrawer } from "./TaskDetailDrawer.js";
import {
  TasksProjectsView,
  type SelectedProjectKey,
} from "./TasksProjectsView.js";
import { TasksTodayView } from "./TasksTodayView.js";
import { TasksTomorrowView } from "./TasksTomorrowView.js";
import {
  TasksUpcomingView,
  type TasksUpcomingFilters,
} from "./TasksUpcomingView.js";

export interface TasksWorkspaceProps {
  activeTab: TasksViewTab;
  mode: DataMode;
  refreshTick: number;
  onMutated: () => void;
}

interface TaskUndoToastState {
  id: number;
  taskId: number;
  title: string;
  subtitle: string;
  undoPayload: CompleteTaskUndoPayload;
}

const EMPTY_NO_PROJECT: TaskNoProjectCounts = {
  totalTasks: 0,
  completedTasks: 0,
  openTasks: 0,
  overdueTasks: 0,
};

export function TasksWorkspace({
  activeTab,
  mode,
  refreshTick,
  onMutated,
}: TasksWorkspaceProps) {
  const [localToday, setLocalToday] = useState<string>(() => getLocalTodayIso());
  const localTomorrow = useMemo(
    () => getLocalTomorrowIso(localToday),
    [localToday],
  );
  const readOnly = mode === "demo";

  // Refresh localToday cleanly if the PWA stays open across local midnight
  useEffect(() => {
    const syncDate = () => {
      const next = getLocalTodayIso();
      setLocalToday((prev) => (prev === next ? prev : next));
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") syncDate();
    };
    window.addEventListener("focus", syncDate);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(syncDate, 60_000);
    return () => {
      window.removeEventListener("focus", syncDate);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(timer);
    };
  }, []);

  const [todaySubtab, setTodaySubtab] = useState<TodaySubtab>("active");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [selectedProjectKey, setSelectedProjectKey] =
    useState<SelectedProjectKey>(null);

  const [upcomingFilters, setUpcomingFilters] = useState<TasksUpcomingFilters>({
    q: "",
    projectId: "",
    priority: "",
    taskType: "",
  });
  const [upcomingQueryDebounced, setUpcomingQueryDebounced] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setUpcomingQueryDebounced(upcomingFilters.q);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [upcomingFilters.q]);

  // Core data state
  const [tasksResponse, setTasksResponse] = useState<TasksListResponse | null>(
    null,
  );
  const [tasksLoading, setTasksLoading] = useState(true);
  const [tasksError, setTasksError] = useState<string | null>(null);

  const [terms, setTerms] = useState<TaskTermRecord[]>([]);
  const [projects, setProjects] = useState<TaskProjectSummaryRecord[]>([]);
  const [projectsLoaded, setProjectsLoaded] = useState(false);
  const [noProjectCounts, setNoProjectCounts] =
    useState<TaskNoProjectCounts>(EMPTY_NO_PROJECT);
  const [projectTasks, setProjectTasks] = useState<TaskRecord[]>([]);
  const [projectTasksLoading, setProjectTasksLoading] = useState(false);

  const [editingTask, setEditingTask] = useState<TaskRecord | null>(null);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [quickCaptureInitialDoDate, setQuickCaptureInitialDoDate] = useState<
    string | null | undefined
  >(undefined);
  const [reschedulingOverdue, setReschedulingOverdue] = useState(false);
  const [undoToast, setUndoToast] = useState<TaskUndoToastState | null>(null);

  const [localTick, setLocalTick] = useState(0);
  const undoMapRef = useRef<Map<number, CompleteTaskUndoPayload>>(new Map());
  const toastSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const tasksSeqRef = useRef(0);
  const metaSeqRef = useRef(0);
  const projTasksSeqRef = useRef(0);

  const bumpTasks = useCallback(() => {
    setLocalTick((t) => t + 1);
    onMutated();
  }, [onMutated]);

  // Clear mode-scoped UI state when switching Demo <-> Live so Demo IDs never bleed into Live
  useEffect(() => {
    setEditingTask(null);
    setQuickCaptureOpen(false);
    setUndoToast(null);
    setSelectedProjectKey(null);
    setProjectsLoaded(false);
    undoMapRef.current.clear();
  }, [mode]);

  const refreshEditingTaskById = useCallback(
    async (taskId: number) => {
      try {
        const allRes = await fetchTasks({ view: "all", localToday, mode });
        const found =
          allRes.tasks.find((t) => t.id === taskId) ??
          allRes.tasks
            .flatMap((t) => t.subtasks ?? [])
            .find((s) => s.id === taskId) ??
          null;
        setEditingTask((prev) => (prev && prev.id === taskId ? found : prev));
      } catch {
        // Non-fatal
      }
    },
    [localToday, mode],
  );

  // Fetch Terms & Projects catalog (needed for Projects tab, Upcoming filter, Drawer, Quick Capture @Project)
  useEffect(() => {
    const seq = ++metaSeqRef.current;
    Promise.all([
      fetchTaskTerms({ includeArchived, mode }),
      fetchTaskProjects({ includeArchived, localToday, mode }),
    ])
      .then(([termsRes, projectsRes]) => {
        if (metaSeqRef.current !== seq) return;
        setTerms(termsRes.terms);
        setProjects(projectsRes.projects);
        setNoProjectCounts(projectsRes.noProjectCounts);
        setProjectsLoaded(true);
      })
      .catch((err: unknown) => {
        if (metaSeqRef.current !== seq) return;
        setProjectsLoaded(true);
        setTasksError(
          err instanceof Error ? err.message : "Failed to load task projects.",
        );
      });
  }, [includeArchived, localToday, mode, refreshTick, localTick]);

  // Fetch Tasks for Today / Tomorrow / Upcoming views
  useEffect(() => {
    if (activeTab === "projects") return;
    const seq = ++tasksSeqRef.current;
    const controller = new AbortController();
    setTasksLoading(true);
    setTasksError(null);

    const isUpcoming = activeTab === "upcoming";
    const parsedProjectId =
      isUpcoming && upcomingFilters.projectId
        ? upcomingFilters.projectId === "none"
          ? ("none" as const)
          : Number(upcomingFilters.projectId)
        : undefined;

    fetchTasks(
      {
        view: activeTab,
        todaySubtab: activeTab === "today" ? todaySubtab : undefined,
        projectId: parsedProjectId,
        priority:
          isUpcoming && upcomingFilters.priority
            ? upcomingFilters.priority
            : undefined,
        taskType:
          isUpcoming && upcomingFilters.taskType
            ? upcomingFilters.taskType
            : undefined,
        q:
          isUpcoming && upcomingQueryDebounced.trim()
            ? upcomingQueryDebounced.trim()
            : undefined,
        localToday,
        mode,
      },
      controller.signal,
    )
      .then((res) => {
        if (tasksSeqRef.current !== seq) return;
        setTasksResponse(res);
        // Keep editingTask synced if drawer is currently open
        setEditingTask((prev) => {
          if (!prev) return null;
          const all = [
            ...res.tasks,
            ...res.overdueTasks,
            ...res.unscheduledTasks,
          ];
          for (const t of all) {
            if (t.id === prev.id) return t;
            const sub = t.subtasks?.find((s) => s.id === prev.id);
            if (sub) return sub;
          }
          return prev;
        });
      })
      .catch((err: unknown) => {
        if (
          controller.signal.aborted ||
          (err &&
            typeof err === "object" &&
            (err as { name?: string }).name === "AbortError")
        ) {
          return;
        }
        if (tasksSeqRef.current !== seq) return;
        setTasksError(
          err instanceof Error ? err.message : "Failed to load tasks.",
        );
      })
      .finally(() => {
        if (tasksSeqRef.current === seq) {
          setTasksLoading(false);
        }
      });

    return () => controller.abort();
  }, [
    activeTab,
    todaySubtab,
    upcomingFilters.projectId,
    upcomingFilters.priority,
    upcomingFilters.taskType,
    upcomingQueryDebounced,
    localToday,
    mode,
    refreshTick,
    localTick,
  ]);

  // Fetch Project Tasks when on Projects tab
  useEffect(() => {
    if (activeTab !== "projects" || selectedProjectKey === null) return;
    const seq = ++projTasksSeqRef.current;
    const controller = new AbortController();
    setProjectTasksLoading(true);

    fetchTasks(
      {
        view: "project",
        projectId: selectedProjectKey,
        localToday,
        mode,
      },
      controller.signal,
    )
      .then((res) => {
        if (projTasksSeqRef.current !== seq) return;
        setProjectTasks(res.tasks);
        setEditingTask((prev) => {
          if (!prev) return null;
          for (const t of res.tasks) {
            if (t.id === prev.id) return t;
            const sub = t.subtasks?.find((s) => s.id === prev.id);
            if (sub) return sub;
          }
          return prev;
        });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (projTasksSeqRef.current !== seq) return;
        setTasksError(
          err instanceof Error ? err.message : "Failed to load project tasks.",
        );
      })
      .finally(() => {
        if (projTasksSeqRef.current === seq) {
          setProjectTasksLoading(false);
        }
      });

    return () => controller.abort();
  }, [activeTab, selectedProjectKey, localToday, mode, refreshTick, localTick]);

  // Cleanup toast timer
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const showUndoToast = useCallback((next: Omit<TaskUndoToastState, "id">) => {
    const id = ++toastSeqRef.current;
    setUndoToast({ ...next, id });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setUndoToast((cur) => (cur?.id === id ? null : cur));
    }, 6500);
  }, []);

  const handleCompleteTask = useCallback(
    async (task: TaskRecord) => {
      if (readOnly) return;
      try {
        const res = await completeTaskApi(task.id, localToday);
        undoMapRef.current.set(res.completion.id, res.undoPayload);
        const subtitle = task.isRecurring && res.task.doDate
          ? `Rolled forward to ${formatTaskDateLabel(res.task.doDate, localToday)}`
          : "Logged in Today → Done";
        showUndoToast({
          taskId: task.id,
          title: `Completed "${task.title}"`,
          subtitle,
          undoPayload: res.undoPayload,
        });
        bumpTasks();
        if (editingTask && (editingTask.id === task.id || editingTask.id === task.parentTaskId)) {
          void refreshEditingTaskById(editingTask.id);
        }
      } catch (err) {
        setTasksError(
          err instanceof Error ? err.message : "Could not complete task.",
        );
      }
    },
    [readOnly, localToday, showUndoToast, bumpTasks, editingTask, refreshEditingTaskById],
  );

  const handleUncompleteTask = useCallback(
    async (task: TaskRecord) => {
      if (readOnly) return;
      try {
        await uncompleteTaskApi(task.id, {});
        bumpTasks();
        if (editingTask && (editingTask.id === task.id || editingTask.id === task.parentTaskId)) {
          void refreshEditingTaskById(editingTask.id);
        }
      } catch (err) {
        setTasksError(
          err instanceof Error ? err.message : "Could not reopen task.",
        );
      }
    },
    [readOnly, bumpTasks, editingTask, refreshEditingTaskById],
  );

  const handleUndoCompletion = useCallback(
    async (completion: TaskCompletionRecord) => {
      if (readOnly || completion.taskId === null) return;
      const savedPayload = undoMapRef.current.get(completion.id);
      try {
        await uncompleteTaskApi(
          completion.taskId,
          savedPayload
            ? {
                completionId: savedPayload.completionId,
                restoreStatus: savedPayload.restoreStatus,
                restoreDoDate: savedPayload.restoreDoDate,
                restoreDueDate: savedPayload.restoreDueDate,
                restoreCompletedAt: savedPayload.restoreCompletedAt,
              }
            : { completionId: completion.id },
        );
        undoMapRef.current.delete(completion.id);
        setUndoToast((cur) =>
          cur?.undoPayload.completionId === completion.id ? null : cur,
        );
        bumpTasks();
      } catch (err) {
        setTasksError(
          err instanceof Error ? err.message : "Could not undo completion.",
        );
      }
    },
    [readOnly, bumpTasks],
  );

  const handleUndoToastClick = useCallback(async () => {
    if (!undoToast || readOnly) return;
    const { taskId, undoPayload } = undoToast;
    setUndoToast(null);
    try {
      await uncompleteTaskApi(taskId, {
        completionId: undoPayload.completionId,
        restoreStatus: undoPayload.restoreStatus,
        restoreDoDate: undoPayload.restoreDoDate,
        restoreDueDate: undoPayload.restoreDueDate,
        restoreCompletedAt: undoPayload.restoreCompletedAt,
      });
      undoMapRef.current.delete(undoPayload.completionId);
      bumpTasks();
    } catch (err) {
      setTasksError(
        err instanceof Error ? err.message : "Could not undo completion.",
      );
    }
  }, [undoToast, readOnly, bumpTasks]);

  const handleRescheduleOverdue = useCallback(async () => {
    if (readOnly) return;
    setReschedulingOverdue(true);
    try {
      await rescheduleOverdueTasksApi({ targetDate: localToday, localToday });
      bumpTasks();
    } catch (err) {
      setTasksError(
        err instanceof Error
          ? err.message
          : "Could not reschedule overdue tasks.",
      );
    } finally {
      setReschedulingOverdue(false);
    }
  }, [readOnly, localToday, bumpTasks]);

  const handleQuickUpdateTask = useCallback(
    async (task: TaskRecord, patch: UpdateTaskRequest) => {
      if (readOnly) return;
      try {
        await updateTaskApi(task.id, patch);
        bumpTasks();
      } catch (err) {
        setTasksError(
          err instanceof Error ? err.message : "Could not update task.",
        );
      }
    },
    [readOnly, bumpTasks],
  );

  const handleSaveTask = useCallback(
    async (id: number, body: UpdateTaskRequest) => {
      const prev = editingTask && editingTask.id === id ? editingTask : null;
      const becomingDone =
        body.status === "done" && prev !== null && prev.status !== "done";
      const reopeningFromDone =
        body.status !== undefined &&
        body.status !== "done" &&
        prev !== null &&
        prev.status === "done";

      if (becomingDone) {
        // Persist field edits first while keeping prior status, then run completeTask
        // so task_completions & fixed-schedule recurrence stay 100% consistent.
        await updateTaskApi(id, { ...body, status: prev.status });
        const res = await completeTaskApi(id, localToday);
        undoMapRef.current.set(res.completion.id, res.undoPayload);
        const subtitle =
          res.task.isRecurring && res.task.doDate
            ? `Rolled forward to ${formatTaskDateLabel(res.task.doDate, localToday)}`
            : "Logged in Today → Done";
        showUndoToast({
          taskId: id,
          title: `Completed "${res.task.title}"`,
          subtitle,
          undoPayload: res.undoPayload,
        });
      } else if (reopeningFromDone) {
        await uncompleteTaskApi(id, { restoreStatus: body.status });
        await updateTaskApi(id, body);
      } else {
        await updateTaskApi(id, body);
      }
      bumpTasks();
    },
    [editingTask, localToday, showUndoToast, bumpTasks],
  );

  const handleDeleteTask = useCallback(
    async (id: number) => {
      await deleteTaskApi(id);
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleAddSubtask = useCallback(
    async (parentTask: TaskRecord, title: string) => {
      if (readOnly) return;
      await createTaskApi({
        title,
        parentTaskId: parentTask.id,
        // Omit projectId so repository inherits parentTask's project cleanly
      });
      bumpTasks();
      if (editingTask && editingTask.id === parentTask.id) {
        await refreshEditingTaskById(parentTask.id);
      }
    },
    [readOnly, bumpTasks, editingTask, refreshEditingTaskById],
  );

  const handleQuickCaptureSubmit = useCallback(
    async (rawText: string, overrides: Partial<CreateTaskRequest>) => {
      await quickCaptureTaskApi({
        rawText,
        localToday,
        overrides,
      });
      bumpTasks();
    },
    [localToday, bumpTasks],
  );

  const handleOpenAssessmentById = useCallback(
    async (taskId: number) => {
      // Check current loaded lists first
      const pool = [
        ...(tasksResponse?.tasks ?? []),
        ...(tasksResponse?.overdueTasks ?? []),
        ...(tasksResponse?.unscheduledTasks ?? []),
      ];
      const found = pool.find((t) => t.id === taskId);
      if (found) {
        setEditingTask(found);
        return;
      }
      try {
        const allRes = await fetchTasks({ view: "all", localToday, mode });
        const remoteFound = allRes.tasks.find((t) => t.id === taskId);
        if (remoteFound) setEditingTask(remoteFound);
      } catch {
        // Non-fatal
      }
    },
    [tasksResponse, localToday, mode],
  );

  const handleCreateTerm = useCallback(
    async (body: CreateTaskTermRequest) => {
      const created = await createTaskTermApi(body);
      setTerms((prev) =>
        prev.some((t) => t.id === created.id) ? prev : [...prev, created],
      );
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleUpdateTerm = useCallback(
    async (id: number, body: UpdateTaskTermRequest) => {
      await updateTaskTermApi(id, body);
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleArchiveTerm = useCallback(
    async (id: number) => {
      await archiveTaskTermApi(id, { archiveProjects: true });
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleDeleteTerm = useCallback(
    async (id: number) => {
      await deleteTaskTermApi(id);
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleCreateProject = useCallback(
    async (body: CreateTaskProjectRequest) => {
      const created = await createTaskProjectApi(body);
      setProjects((prev) =>
        prev.some((p) => p.id === created.id) ? prev : [...prev, created],
      );
      bumpTasks();
      return created;
    },
    [bumpTasks],
  );

  const handleUpdateProject = useCallback(
    async (id: number, body: UpdateTaskProjectRequest) => {
      await updateTaskProjectApi(id, body);
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleDeleteProject = useCallback(
    async (id: number) => {
      await deleteTaskProjectApi(id);
      bumpTasks();
    },
    [bumpTasks],
  );

  const handleProjectQuickAdd = useCallback(
    async (title: string, projectId: number | null) => {
      await createTaskApi({
        title,
        projectId,
        doDate: localToday,
      });
      bumpTasks();
    },
    [localToday, bumpTasks],
  );

  return (
    <div className="dc-tasks-workspace" data-testid="tasks-workspace">
      {tasksError && (
        <div className="dc-alert is-error" role="alert">
          <div className="dc-alert-content">
            <div className="dc-alert-body">{tasksError}</div>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Dismiss error"
            onClick={() => setTasksError(null)}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      {activeTab === "today" ? (
        <TasksTodayView
          localToday={localToday}
          subtab={todaySubtab}
          onSubtabChange={setTodaySubtab}
          activeTasks={tasksResponse?.tasks ?? []}
          overdueTasks={tasksResponse?.overdueTasks ?? []}
          doneCompletions={tasksResponse?.todayDoneCompletions ?? []}
          upcomingAssessments={tasksResponse?.upcomingAssessments ?? []}
          loading={tasksLoading}
          readOnly={readOnly}
          reschedulingOverdue={reschedulingOverdue}
          onRescheduleOverdue={() => void handleRescheduleOverdue()}
          onCompleteTask={(t) => void handleCompleteTask(t)}
          onUncompleteTask={(t) => void handleUncompleteTask(t)}
          onUndoCompletion={(c) => void handleUndoCompletion(c)}
          onOpenTaskDetail={setEditingTask}
          onOpenAssessmentById={(id) => void handleOpenAssessmentById(id)}
          onQuickUpdateTask={(t, patch) => void handleQuickUpdateTask(t, patch)}
          onAddSubtask={handleAddSubtask}
          onOpenQuickCapture={() => {
            setQuickCaptureInitialDoDate(undefined);
            setQuickCaptureOpen(true);
          }}
        />
      ) : activeTab === "tomorrow" ? (
        <TasksTomorrowView
          localToday={localToday}
          localTomorrow={localTomorrow}
          tasks={tasksResponse?.tasks ?? []}
          projects={projects}
          loading={tasksLoading}
          readOnly={readOnly}
          onCompleteTask={(t) => void handleCompleteTask(t)}
          onUncompleteTask={(t) => void handleUncompleteTask(t)}
          onOpenTaskDetail={setEditingTask}
          onQuickUpdateTask={(t, patch) => void handleQuickUpdateTask(t, patch)}
          onAddSubtask={handleAddSubtask}
          onOpenQuickCaptureForTomorrow={() => {
            setQuickCaptureInitialDoDate(localTomorrow);
            setQuickCaptureOpen(true);
          }}
        />
      ) : activeTab === "upcoming" ? (
        <TasksUpcomingView
          localToday={localToday}
          tasks={tasksResponse?.tasks ?? []}
          unscheduledTasks={tasksResponse?.unscheduledTasks ?? []}
          projects={projects}
          filters={upcomingFilters}
          onFiltersChange={setUpcomingFilters}
          loading={tasksLoading}
          readOnly={readOnly}
          onCompleteTask={(t) => void handleCompleteTask(t)}
          onUncompleteTask={(t) => void handleUncompleteTask(t)}
          onOpenTaskDetail={setEditingTask}
          onQuickUpdateTask={(t, patch) => void handleQuickUpdateTask(t, patch)}
          onAddSubtask={handleAddSubtask}
        />
      ) : (
        <TasksProjectsView
          localToday={localToday}
          terms={terms}
          projects={projects}
          projectsLoaded={projectsLoaded}
          noProjectCounts={noProjectCounts}
          includeArchived={includeArchived}
          onToggleIncludeArchived={() => setIncludeArchived((v) => !v)}
          selectedProjectKey={selectedProjectKey}
          onSelectProjectKey={setSelectedProjectKey}
          projectTasks={projectTasks}
          projectTasksLoading={projectTasksLoading}
          readOnly={readOnly}
          onCreateTerm={handleCreateTerm}
          onUpdateTerm={handleUpdateTerm}
          onArchiveTerm={handleArchiveTerm}
          onDeleteTerm={handleDeleteTerm}
          onCreateProject={handleCreateProject}
          onUpdateProject={handleUpdateProject}
          onDeleteProject={handleDeleteProject}
          onQuickAddTask={handleProjectQuickAdd}
          onCompleteTask={(t) => void handleCompleteTask(t)}
          onUncompleteTask={(t) => void handleUncompleteTask(t)}
          onOpenTaskDetail={setEditingTask}
          onQuickUpdateTask={(t, patch) => void handleQuickUpdateTask(t, patch)}
          onAddSubtask={handleAddSubtask}
        />
      )}

      <TaskDetailDrawer
        task={editingTask}
        projects={projects}
        localToday={localToday}
        readOnly={readOnly}
        onClose={() => setEditingTask(null)}
        onSave={handleSaveTask}
        onDelete={handleDeleteTask}
        onComplete={(t) => void handleCompleteTask(t)}
        onUncomplete={(t) => void handleUncompleteTask(t)}
        onAddSubtask={handleAddSubtask}
        onSelectSubtask={setEditingTask}
      />

      <QuickCaptureFab
        open={quickCaptureOpen}
        initialDoDate={quickCaptureInitialDoDate}
        localToday={localToday}
        projects={projects}
        readOnly={readOnly}
        onOpen={() => {
          setQuickCaptureInitialDoDate(undefined);
          setQuickCaptureOpen(true);
        }}
        onClose={() => setQuickCaptureOpen(false)}
        onSubmit={handleQuickCaptureSubmit}
      />

      {undoToast && (
        <div
          className="dc-sync-toast dc-task-undo-toast"
          role="status"
          aria-live="polite"
          data-testid="task-undo-toast"
        >
          <div className="dc-sync-toast-body">
            <div className="dc-sync-toast-title">{undoToast.title}</div>
            <div className="dc-sync-toast-msg">{undoToast.subtitle}</div>
          </div>
          <button
            type="button"
            className="dc-btn dc-btn-secondary dc-btn-xs"
            onClick={() => void handleUndoToastClick()}
            data-testid="task-undo-btn"
          >
            <Icon name="undo" size={12} />
            Undo
          </button>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Dismiss undo notification"
            onClick={() => setUndoToast(null)}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
