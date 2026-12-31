import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  PROJECT_EMOJI_PRESETS,
  TASK_PROJECT_STATUSES,
} from "../../../shared/constants.js";
import type {
  CreateTaskProjectRequest,
  CreateTaskTermRequest,
  TaskNoProjectCounts,
  TaskProjectStatus,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskTermRecord,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
} from "../../../shared/types.js";
import { formatTaskDateLabel } from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";
import { TaskRow } from "./TaskRow.js";

export type SelectedProjectKey = number | "none" | null;

export interface TasksProjectsViewProps {
  localToday: string;
  terms: TaskTermRecord[];
  projects: TaskProjectSummaryRecord[];
  projectsLoaded: boolean;
  noProjectCounts: TaskNoProjectCounts;
  includeArchived: boolean;
  onToggleIncludeArchived: () => void;
  selectedProjectKey: SelectedProjectKey;
  onSelectProjectKey: (key: SelectedProjectKey) => void;
  projectTasks: TaskRecord[];
  projectTasksLoading: boolean;
  readOnly: boolean;
  onCreateTerm: (body: CreateTaskTermRequest) => Promise<void>;
  onUpdateTerm: (id: number, body: UpdateTaskTermRequest) => Promise<void>;
  onArchiveTerm: (id: number) => Promise<void>;
  onDeleteTerm: (id: number) => Promise<void>;
  onCreateProject: (
    body: CreateTaskProjectRequest,
  ) => Promise<TaskProjectSummaryRecord | null>;
  onUpdateProject: (
    id: number,
    body: UpdateTaskProjectRequest,
  ) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
  onOpenQuickCaptureForProject: (projectId: number | null) => void;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onQuickUpdateTask: (task: TaskRecord, patch: UpdateTaskRequest) => void;
  onAddSubtaskQuickCapture: (parentTask: TaskRecord) => void;
}

const COLOR_SWATCHES = [
  "#10b981",
  "#38bdf8",
  "#84cc16",
  "#f59e0b",
  "#f472b6",
  "#c084fc",
  "#fb7185",
  "#94a3b8",
];

const PROJECT_STATUS_LABELS: Record<TaskProjectStatus, string> = {
  planned: "Planned",
  doing: "Doing",
  ongoing: "Ongoing",
  on_hold: "On Hold",
  done: "Done",
  archived: "Archived",
};

type SaveState = "idle" | "saving" | "saved";

export function TasksProjectsView({
  localToday,
  terms,
  projects,
  projectsLoaded,
  noProjectCounts,
  includeArchived,
  onToggleIncludeArchived,
  selectedProjectKey,
  onSelectProjectKey,
  projectTasks,
  projectTasksLoading,
  readOnly,
  onCreateTerm,
  onUpdateTerm,
  onArchiveTerm,
  onDeleteTerm,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onOpenQuickCaptureForProject,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
}: TasksProjectsViewProps) {
  const [showTermForm, setShowTermForm] = useState(false);
  const [termName, setTermName] = useState("");
  const [termStart, setTermStart] = useState("");
  const [termEnd, setTermEnd] = useState("");
  const [editingTermId, setEditingTermId] = useState<number | null>(null);
  const [termSaveState, setTermSaveState] = useState<SaveState>("idle");
  const [confirmArchiveTermId, setConfirmArchiveTermId] = useState<
    number | null
  >(null);
  const [confirmDeleteTermId, setConfirmDeleteTermId] = useState<number | null>(
    null,
  );

  const [showProjectForm, setShowProjectForm] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<number | null>(null);
  const [projName, setProjName] = useState("");
  const [projTermId, setProjTermId] = useState<string>("");
  const [projStatus, setProjStatus] = useState<TaskProjectStatus>("doing");
  const [projCode, setProjCode] = useState("");
  const [projEmoji, setProjEmoji] = useState("");
  const [projColor, setProjColor] = useState("#10b981");
  const [projNotes, setProjNotes] = useState("");
  const [projSaveState, setProjSaveState] = useState<SaveState>("idle");
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<
    number | null
  >(null);

  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const projTimerRef = useRef<number | null>(null);
  const termTimerRef = useRef<number | null>(null);
  const pendingProjPatchRef = useRef<{
    id: number;
    patch: UpdateTaskProjectRequest;
  } | null>(null);
  const pendingTermPatchRef = useRef<{
    id: number;
    patch: UpdateTaskTermRequest;
  } | null>(null);

  // Auto-select first active project (or "none") once initial catalog has loaded
  useEffect(() => {
    if (!projectsLoaded) return;
    if (selectedProjectKey !== null) {
      if (
        typeof selectedProjectKey === "number" &&
        !projects.some((p) => p.id === selectedProjectKey)
      ) {
        onSelectProjectKey(projects[0]?.id ?? "none");
      }
      return;
    }
    if (projects.length > 0) {
      onSelectProjectKey(projects[0]!.id);
    } else {
      onSelectProjectKey("none");
    }
  }, [projectsLoaded, selectedProjectKey, projects, onSelectProjectKey]);

  const flushProjectAutoSave = useCallback(async () => {
    if (projTimerRef.current !== null) {
      window.clearTimeout(projTimerRef.current);
      projTimerRef.current = null;
    }
    const pending = pendingProjPatchRef.current;
    pendingProjPatchRef.current = null;
    if (!pending || readOnly) return;
    setProjSaveState("saving");
    setFormError(null);
    try {
      await onUpdateProject(pending.id, pending.patch);
      setProjSaveState("saved");
    } catch (err) {
      setProjSaveState("idle");
      setFormError(
        err instanceof Error ? err.message : "Could not save project.",
      );
    }
  }, [onUpdateProject, readOnly]);

  const scheduleProjectAutoSave = useCallback(
    (id: number, patch: UpdateTaskProjectRequest, immediate = false) => {
      if (readOnly) return;
      const merged =
        pendingProjPatchRef.current && pendingProjPatchRef.current.id === id
          ? { ...pendingProjPatchRef.current.patch, ...patch }
          : { ...patch };
      pendingProjPatchRef.current = { id, patch: merged };

      if (projTimerRef.current !== null) {
        window.clearTimeout(projTimerRef.current);
        projTimerRef.current = null;
      }

      if (immediate) {
        void flushProjectAutoSave();
      } else {
        setProjSaveState("saving");
        projTimerRef.current = window.setTimeout(() => {
          void flushProjectAutoSave();
        }, 400);
      }
    },
    [flushProjectAutoSave, readOnly],
  );

  const flushTermAutoSave = useCallback(async () => {
    if (termTimerRef.current !== null) {
      window.clearTimeout(termTimerRef.current);
      termTimerRef.current = null;
    }
    const pending = pendingTermPatchRef.current;
    pendingTermPatchRef.current = null;
    if (!pending || readOnly) return;
    setTermSaveState("saving");
    setFormError(null);
    try {
      await onUpdateTerm(pending.id, pending.patch);
      setTermSaveState("saved");
    } catch (err) {
      setTermSaveState("idle");
      setFormError(
        err instanceof Error ? err.message : "Could not save term.",
      );
    }
  }, [onUpdateTerm, readOnly]);

  const scheduleTermAutoSave = useCallback(
    (id: number, patch: UpdateTaskTermRequest, immediate = false) => {
      if (readOnly) return;
      const merged =
        pendingTermPatchRef.current && pendingTermPatchRef.current.id === id
          ? { ...pendingTermPatchRef.current.patch, ...patch }
          : { ...patch };
      pendingTermPatchRef.current = { id, patch: merged };

      if (termTimerRef.current !== null) {
        window.clearTimeout(termTimerRef.current);
        termTimerRef.current = null;
      }

      if (immediate) {
        void flushTermAutoSave();
      } else {
        setTermSaveState("saving");
        termTimerRef.current = window.setTimeout(() => {
          void flushTermAutoSave();
        }, 400);
      }
    },
    [flushTermAutoSave, readOnly],
  );

  useEffect(() => {
    return () => {
      if (projTimerRef.current !== null) window.clearTimeout(projTimerRef.current);
      if (termTimerRef.current !== null) window.clearTimeout(termTimerRef.current);
    };
  }, []);

  const selectedProject = useMemo(
    () =>
      typeof selectedProjectKey === "number"
        ? projects.find((p) => p.id === selectedProjectKey) ?? null
        : null,
    [selectedProjectKey, projects],
  );

  const projectsByTerm = useMemo(() => {
    const map = new Map<number, TaskProjectSummaryRecord[]>();
    const ungrouped: TaskProjectSummaryRecord[] = [];
    for (const p of projects) {
      if (p.termId !== null) {
        const list = map.get(p.termId) ?? [];
        list.push(p);
        map.set(p.termId, list);
      } else {
        ungrouped.push(p);
      }
    }
    return { byTerm: map, ungrouped };
  }, [projects]);

  const closeProjectForm = () => {
    if (editingProjectId !== null) {
      void flushProjectAutoSave();
    }
    setShowProjectForm(false);
    setEditingProjectId(null);
    setProjSaveState("idle");
  };

  const closeTermForm = () => {
    if (editingTermId !== null) {
      void flushTermAutoSave();
    }
    setShowTermForm(false);
    setEditingTermId(null);
    setTermSaveState("idle");
  };

  const openNewProjectForm = (defaultTermId?: number | null) => {
    void flushTermAutoSave();
    void flushProjectAutoSave();
    setFormError(null);
    setEditingProjectId(null);
    setProjName("");
    setProjTermId(defaultTermId ? String(defaultTermId) : "");
    setProjStatus("doing");
    setProjCode("");
    setProjEmoji("");
    setProjColor("#10b981");
    setProjNotes("");
    setProjSaveState("idle");
    setShowProjectForm(true);
    setShowTermForm(false);
  };

  const openEditProjectForm = (proj: TaskProjectSummaryRecord) => {
    void flushTermAutoSave();
    void flushProjectAutoSave();
    setFormError(null);
    setEditingProjectId(proj.id);
    setProjName(proj.name);
    setProjTermId(proj.termId ? String(proj.termId) : "");
    setProjStatus(proj.status);
    setProjCode(proj.code);
    setProjEmoji(proj.emoji ?? "");
    setProjColor(proj.colorHex || "#10b981");
    setProjNotes(proj.notes);
    setProjSaveState("saved");
    setShowProjectForm(true);
    setShowTermForm(false);
  };

  const openNewTermForm = () => {
    void flushProjectAutoSave();
    void flushTermAutoSave();
    setFormError(null);
    setEditingTermId(null);
    setTermName("");
    setTermStart("");
    setTermEnd("");
    setTermSaveState("idle");
    setShowTermForm(true);
    setShowProjectForm(false);
  };

  const openEditTermForm = (term: TaskTermRecord) => {
    void flushProjectAutoSave();
    void flushTermAutoSave();
    setFormError(null);
    setEditingTermId(term.id);
    setTermName(term.name);
    setTermStart(term.startDate ?? "");
    setTermEnd(term.endDate ?? "");
    setTermSaveState("saved");
    setShowTermForm(true);
    setShowProjectForm(false);
  };

  const handleTermSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editingTermId !== null) {
      await flushTermAutoSave();
      return;
    }
    if (!termName.trim() || readOnly) return;
    if (termStart && termEnd && termStart > termEnd) {
      setFormError("Term end date must be on or after the start date.");
      return;
    }
    setBusy(true);
    setFormError(null);
    try {
      await onCreateTerm({
        name: termName.trim(),
        startDate: termStart || null,
        endDate: termEnd || null,
      });
      setShowTermForm(false);
      setTermName("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save term.");
    } finally {
      setBusy(false);
    }
  };

  const handleProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (editingProjectId !== null) {
      await flushProjectAutoSave();
      return;
    }
    if (!projName.trim() || readOnly) return;
    setBusy(true);
    setFormError(null);
    try {
      const created = await onCreateProject({
        name: projName.trim(),
        kind: "project",
        termId: projTermId ? Number(projTermId) : null,
        status: projStatus,
        code: projCode.trim(),
        emoji: projEmoji.trim(),
        colorHex: projColor,
        notes: projNotes.trim(),
      });
      if (created) {
        onSelectProjectKey(created.id);
      }
      setShowProjectForm(false);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not save project.",
      );
    } finally {
      setBusy(false);
    }
  };

  const termOptions = useMemo(
    () => [
      { value: "", label: "No Academic Term" },
      ...terms
        .filter((t) => !t.isArchived || String(t.id) === projTermId)
        .map((t) => ({ value: String(t.id), label: t.name })),
    ],
    [terms, projTermId],
  );

  const statusOptions = useMemo(
    () =>
      TASK_PROJECT_STATUSES.map((s) => ({
        value: s,
        label: PROJECT_STATUS_LABELS[s],
      })),
    [],
  );

  const handleTermDateChange = (
    field: "startDate" | "endDate",
    nextVal: string,
  ) => {
    const nextStart = field === "startDate" ? nextVal : termStart;
    const nextEnd = field === "endDate" ? nextVal : termEnd;
    if (field === "startDate") setTermStart(nextVal);
    else setTermEnd(nextVal);

    if (editingTermId === null) return;
    if (nextStart && nextEnd && nextStart > nextEnd) {
      setFormError("Term end date must be on or after the start date.");
      return;
    }
    setFormError(null);
    scheduleTermAutoSave(
      editingTermId,
      field === "startDate"
        ? { startDate: nextVal || null }
        : { endDate: nextVal || null },
      true,
    );
  };

  const renderProjectCard = (proj: TaskProjectSummaryRecord) => {
    const isSelected = selectedProjectKey === proj.id;
    return (
      <button
        key={proj.id}
        type="button"
        className={`dc-project-card${isSelected ? " is-active" : ""}${proj.status === "archived" ? " is-archived" : ""}`}
        onClick={() => {
          onSelectProjectKey(proj.id);
          setConfirmDeleteProjectId(null);
        }}
        data-testid={`project-card-${proj.id}`}
      >
        <div className="dc-project-card-top">
          <div className="dc-project-card-title-row">
            {proj.emoji ? (
              <span className="dc-project-emoji" aria-hidden="true">
                {proj.emoji}
              </span>
            ) : (
              <span
                className="dc-task-color-dot"
                style={{ background: proj.colorHex || "#10b981" }}
                aria-hidden="true"
              />
            )}
            {proj.code && (
              <span className="dc-project-code dc-mono">{proj.code}</span>
            )}
            <span className="dc-project-name">{proj.name}</span>
          </div>
        </div>

        <div className="dc-project-progress-bar" aria-hidden="true">
          <div
            className="dc-project-progress-fill"
            style={{
              width: `${proj.completionPct}%`,
              background: proj.colorHex || "var(--dc-accent)",
            }}
          />
        </div>

        <div className="dc-project-card-meta dc-mono">
          <span>
            {proj.completionPct}% ({proj.completedTasks}/{proj.totalTasks})
          </span>
          <span>{proj.openTasks} open</span>
          {proj.overdueTasks > 0 && (
            <span className="is-overdue">{proj.overdueTasks} overdue</span>
          )}
          {proj.nextDueDate && (
            <span>Next {formatTaskDateLabel(proj.nextDueDate, localToday)}</span>
          )}
        </div>
      </button>
    );
  };

  return (
    <section
      className="dc-tasks-view dc-projects-view"
      aria-label="Projects"
      data-testid="tasks-projects-view"
    >
      <div className="dc-tasks-view-header">
        <h2 className="dc-tasks-view-title">Projects</h2>
        <div className="dc-tasks-header-right">
          <button
            type="button"
            className={`dc-chip${includeArchived ? " is-active" : ""}`}
            aria-pressed={includeArchived}
            onClick={onToggleIncludeArchived}
            data-testid="toggle-archived-projects"
          >
            <Icon name="archive" size={12} />
            <span>{includeArchived ? "Showing Archived" : "Show Archived"}</span>
          </button>
          {!readOnly && (
            <>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                onClick={openNewTermForm}
                data-testid="new-term-btn"
              >
                <Icon name="plus" size={13} />
                New Term
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-primary dc-btn-sm"
                onClick={() => openNewProjectForm(null)}
                data-testid="new-project-btn"
              >
                <Icon name="plus" size={13} />
                New Project
              </button>
            </>
          )}
        </div>
      </div>

      {formError && (
        <div className="dc-alert is-error" role="alert">
          <div className="dc-alert-content">
            <div className="dc-alert-body">{formError}</div>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Dismiss error"
            onClick={() => setFormError(null)}
          >
            <Icon name="x" size={13} />
          </button>
        </div>
      )}

      {showTermForm && !readOnly && (
        <form
          className="dc-card dc-inline-form-card"
          onSubmit={(e) => void handleTermSubmit(e)}
          data-testid="term-form"
        >
          <div className="dc-inline-form-head">
            <h3>
              {editingTermId !== null
                ? "Edit academic term"
                : "New academic term"}
            </h3>
            <div className="dc-inline-form-head-right">
              {editingTermId !== null && termSaveState !== "idle" && (
                <span
                  className="dc-autosave-indicator dc-mono"
                  data-testid="term-autosave-status"
                >
                  {termSaveState === "saving" ? "Saving…" : "Saved"}
                </span>
              )}
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close term form"
                onClick={closeTermForm}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>
          <div className="dc-term-form-grid">
            <label className="dc-field">
              <span className="dc-field-label">Term name</span>
              <input
                type="text"
                className="dc-input"
                placeholder="AY 2026–2027 · Sem 2"
                required
                value={termName}
                onChange={(e) => {
                  const val = e.target.value;
                  setTermName(val);
                  if (editingTermId !== null && val.trim()) {
                    scheduleTermAutoSave(editingTermId, { name: val.trim() });
                  }
                }}
                onBlur={() => {
                  if (editingTermId !== null) void flushTermAutoSave();
                }}
                data-testid="term-name-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">Start date</span>
              <input
                type="date"
                className="dc-input dc-mono"
                value={termStart}
                onChange={(e) =>
                  handleTermDateChange("startDate", e.target.value)
                }
                data-testid="term-start-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">End date</span>
              <input
                type="date"
                className="dc-input dc-mono"
                value={termEnd}
                onChange={(e) =>
                  handleTermDateChange("endDate", e.target.value)
                }
                data-testid="term-end-input"
              />
            </label>
          </div>
          {editingTermId === null && (
            <div className="dc-inline-form-actions">
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                onClick={closeTermForm}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={busy || !termName.trim()}
                data-testid="term-submit-btn"
              >
                Create Term
              </button>
            </div>
          )}
        </form>
      )}

      {showProjectForm && !readOnly && (
        <form
          className="dc-card dc-inline-form-card"
          onSubmit={(e) => void handleProjectSubmit(e)}
          data-testid="project-form"
        >
          <div className="dc-inline-form-head">
            <h3>
              {editingProjectId !== null ? "Edit project" : "New project"}
            </h3>
            <div className="dc-inline-form-head-right">
              {editingProjectId !== null && projSaveState !== "idle" && (
                <span
                  className="dc-autosave-indicator dc-mono"
                  data-testid="project-autosave-status"
                >
                  {projSaveState === "saving" ? "Saving…" : "Saved"}
                </span>
              )}
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close project form"
                onClick={closeProjectForm}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          </div>
          <div className="dc-inline-form-grid">
            <label className="dc-field">
              <span className="dc-field-label">Name</span>
              <input
                type="text"
                className="dc-input"
                placeholder="Operating Systems"
                required
                value={projName}
                onChange={(e) => {
                  const val = e.target.value;
                  setProjName(val);
                  if (editingProjectId !== null && val.trim()) {
                    scheduleProjectAutoSave(editingProjectId, {
                      name: val.trim(),
                    });
                  }
                }}
                onBlur={() => {
                  if (editingProjectId !== null) void flushProjectAutoSave();
                }}
                data-testid="project-name-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">Code (optional)</span>
              <input
                type="text"
                className="dc-input dc-mono"
                placeholder="CS301"
                value={projCode}
                onChange={(e) => {
                  const val = e.target.value;
                  setProjCode(val);
                  if (editingProjectId !== null) {
                    scheduleProjectAutoSave(editingProjectId, {
                      code: val.trim(),
                    });
                  }
                }}
                onBlur={() => {
                  if (editingProjectId !== null) void flushProjectAutoSave();
                }}
                data-testid="project-code-input"
              />
            </label>
            <div className="dc-field">
              <span className="dc-field-label">Academic term</span>
              <DropdownSelect
                value={projTermId}
                options={termOptions}
                ariaLabel="Academic term"
                onChange={(val) => {
                  setProjTermId(val);
                  if (editingProjectId !== null) {
                    scheduleProjectAutoSave(
                      editingProjectId,
                      { termId: val ? Number(val) : null },
                      true,
                    );
                  }
                }}
                testId="project-term-select"
              />
            </div>
            <div className="dc-field">
              <span className="dc-field-label">Status</span>
              <DropdownSelect
                value={projStatus}
                options={statusOptions}
                ariaLabel="Project status"
                onChange={(v) => {
                  const nextStatus = v as TaskProjectStatus;
                  setProjStatus(nextStatus);
                  if (editingProjectId !== null) {
                    scheduleProjectAutoSave(
                      editingProjectId,
                      { status: nextStatus },
                      true,
                    );
                  }
                }}
                testId="project-status-select"
              />
            </div>
          </div>

          <div className="dc-project-appearance-row">
            <div className="dc-field">
              <span className="dc-field-label">Emoji</span>
              <div className="dc-emoji-picker-row">
                <input
                  type="text"
                  className="dc-input dc-emoji-input"
                  placeholder="😀"
                  aria-label="Project emoji"
                  value={projEmoji}
                  onChange={(e) => {
                    const val = e.target.value.slice(0, 16);
                    setProjEmoji(val);
                    if (editingProjectId !== null) {
                      scheduleProjectAutoSave(
                        editingProjectId,
                        { emoji: val.trim() },
                        true,
                      );
                    }
                  }}
                  data-testid="project-emoji-input"
                />
                {projEmoji && (
                  <button
                    type="button"
                    className="dc-icon-btn"
                    aria-label="Clear emoji"
                    onClick={() => {
                      setProjEmoji("");
                      if (editingProjectId !== null) {
                        scheduleProjectAutoSave(
                          editingProjectId,
                          { emoji: "" },
                          true,
                        );
                      }
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
                <div className="dc-emoji-presets">
                  {PROJECT_EMOJI_PRESETS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      className={`dc-emoji-preset-btn${projEmoji === em ? " is-active" : ""}`}
                      aria-label={`Set emoji ${em}`}
                      aria-pressed={projEmoji === em}
                      onClick={() => {
                        setProjEmoji(em);
                        if (editingProjectId !== null) {
                          scheduleProjectAutoSave(
                            editingProjectId,
                            { emoji: em },
                            true,
                          );
                        }
                      }}
                    >
                      {em}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="dc-field">
              <span className="dc-field-label">Color</span>
              <div className="dc-color-swatch-row">
                {COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    className={`dc-color-swatch${projColor === hex ? " is-active" : ""}`}
                    style={{ background: hex }}
                    aria-label={`Color ${hex}`}
                    aria-pressed={projColor === hex}
                    onClick={() => {
                      setProjColor(hex);
                      if (editingProjectId !== null) {
                        scheduleProjectAutoSave(
                          editingProjectId,
                          { colorHex: hex },
                          true,
                        );
                      }
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          <label className="dc-field">
            <span className="dc-field-label">Notes</span>
            <textarea
              className="dc-input dc-textarea"
              rows={2}
              placeholder="Syllabus links, office hours, project scope"
              value={projNotes}
              onChange={(e) => {
                const val = e.target.value;
                setProjNotes(val);
                if (editingProjectId !== null) {
                  scheduleProjectAutoSave(editingProjectId, { notes: val });
                }
              }}
              onBlur={() => {
                if (editingProjectId !== null) void flushProjectAutoSave();
              }}
              data-testid="project-notes-input"
            />
          </label>

          {editingProjectId === null && (
            <div className="dc-inline-form-actions">
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                onClick={closeProjectForm}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={busy || !projName.trim()}
                data-testid="project-submit-btn"
              >
                Create Project
              </button>
            </div>
          )}
        </form>
      )}

      <div className="dc-projects-split">
        <div className="dc-projects-sidebar" data-testid="projects-sidebar">
          {terms.map((term) => {
            const termProjects = projectsByTerm.byTerm.get(term.id) ?? [];
            return (
              <div
                key={term.id}
                className={`dc-term-group${term.isArchived ? " is-archived" : ""}`}
                data-testid={`term-group-${term.id}`}
              >
                <div className="dc-term-group-head">
                  <div className="dc-term-group-title-wrap">
                    <span className="dc-term-group-name">{term.name}</span>
                    {term.isArchived && (
                      <span className="dc-tasks-count-meta">Archived</span>
                    )}
                  </div>
                  {!readOnly && (
                    <div className="dc-term-group-actions">
                      {!term.isArchived && (
                        <button
                          type="button"
                          className="dc-btn dc-btn-quiet dc-btn-xs"
                          onClick={() => {
                            setConfirmArchiveTermId(term.id);
                            setConfirmDeleteTermId(null);
                          }}
                          data-testid={`archive-term-btn-${term.id}`}
                          title="Archive semester & its projects"
                        >
                          <Icon name="archive" size={12} />
                          Archive
                        </button>
                      )}
                      <button
                        type="button"
                        className="dc-icon-btn"
                        aria-label={`Edit term ${term.name}`}
                        onClick={() => openEditTermForm(term)}
                      >
                        <Icon name="edit" size={12} />
                      </button>
                      <button
                        type="button"
                        className="dc-icon-btn"
                        aria-label={`Delete term ${term.name}`}
                        onClick={() => {
                          setConfirmDeleteTermId(term.id);
                          setConfirmArchiveTermId(null);
                        }}
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {confirmArchiveTermId === term.id && (
                  <div
                    className="dc-alert is-warning dc-compact-confirm"
                    role="alert"
                    data-testid={`confirm-archive-term-${term.id}`}
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        Archive <strong>{term.name}</strong> and its{" "}
                        {termProjects.length} assigned{" "}
                        {termProjects.length === 1 ? "project" : "projects"}?
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-xs"
                        onClick={() => setConfirmArchiveTermId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-primary dc-btn-xs"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onArchiveTerm(term.id);
                            setConfirmArchiveTermId(null);
                          } finally {
                            setBusy(false);
                          }
                        }}
                        data-testid={`confirm-archive-term-btn-${term.id}`}
                      >
                        Archive Semester
                      </button>
                    </div>
                  </div>
                )}

                {confirmDeleteTermId === term.id && (
                  <div
                    className="dc-alert is-error dc-compact-confirm"
                    role="alert"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        Delete term <strong>{term.name}</strong>? Projects will
                        remain ungrouped.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-xs"
                        onClick={() => setConfirmDeleteTermId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-danger dc-btn-xs"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onDeleteTerm(term.id);
                            setConfirmDeleteTermId(null);
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                )}

                <div className="dc-project-card-list">
                  {termProjects.length > 0 ? (
                    termProjects.map(renderProjectCard)
                  ) : (
                    <div className="dc-term-empty">
                      No projects in this term
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          {projectsByTerm.ungrouped.length > 0 && (
            <div
              className="dc-term-group"
              data-testid="ungrouped-projects-group"
            >
              <div className="dc-term-group-head">
                <span className="dc-term-group-name">Other projects</span>
              </div>
              <div className="dc-project-card-list">
                {projectsByTerm.ungrouped.map(renderProjectCard)}
              </div>
            </div>
          )}

          <div className="dc-term-group">
            <button
              type="button"
              className={`dc-project-card${selectedProjectKey === "none" ? " is-active" : ""}`}
              onClick={() => {
                onSelectProjectKey("none");
                setConfirmDeleteProjectId(null);
              }}
              data-testid="project-bucket-none"
            >
              <div className="dc-project-card-top">
                <div className="dc-project-card-title-row">
                  <Icon name="inbox" size={14} />
                  <span className="dc-project-name">No Project</span>
                </div>
              </div>
              <div className="dc-project-card-meta dc-mono">
                <span>{noProjectCounts.openTasks} open</span>
                <span>{noProjectCounts.completedTasks} done</span>
                {noProjectCounts.overdueTasks > 0 && (
                  <span className="is-overdue">
                    {noProjectCounts.overdueTasks} overdue
                  </span>
                )}
              </div>
            </button>
          </div>
        </div>

        <div className="dc-project-detail-separator">
          <div
            className="dc-project-detail-pane dc-card"
            data-testid="project-detail-pane"
          >
            {selectedProject ? (
              <>
                <div className="dc-project-detail-head">
                  <div>
                    <div className="dc-project-detail-title-row">
                      {selectedProject.emoji ? (
                        <span
                          className="dc-project-emoji is-lg"
                          aria-hidden="true"
                        >
                          {selectedProject.emoji}
                        </span>
                      ) : (
                        <span
                          className="dc-task-color-dot is-lg"
                          style={{
                            background: selectedProject.colorHex || "#10b981",
                          }}
                          aria-hidden="true"
                        />
                      )}
                      {selectedProject.code && (
                        <span className="dc-project-code dc-mono">
                          {selectedProject.code}
                        </span>
                      )}
                      <h3 className="dc-project-detail-title">
                        {selectedProject.name}
                      </h3>
                    </div>
                    <div className="dc-project-detail-badges">
                      <span className="dc-task-meta-item">
                        {PROJECT_STATUS_LABELS[selectedProject.status]}
                      </span>
                      {selectedProject.termName && (
                        <span className="dc-task-meta-item">
                          {selectedProject.termName}
                        </span>
                      )}
                    </div>
                  </div>

                  {!readOnly && (
                    <div className="dc-project-detail-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => openEditProjectForm(selectedProject)}
                        data-testid="edit-project-btn"
                      >
                        <Icon name="edit" size={13} />
                        Edit
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-sm"
                        onClick={() =>
                          setConfirmDeleteProjectId(selectedProject.id)
                        }
                        data-testid="delete-project-btn"
                      >
                        <Icon name="trash" size={13} />
                        Delete
                      </button>
                    </div>
                  )}
                </div>

                {confirmDeleteProjectId === selectedProject.id && (
                  <div
                    className="dc-alert is-error"
                    role="alert"
                    data-testid="confirm-delete-project-banner"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">
                        Delete &ldquo;{selectedProject.name}&rdquo;?
                      </div>
                      <div className="dc-alert-body">
                        Existing tasks will stay in &ldquo;No Project&rdquo;.
                      </div>
                    </div>
                    <div className="dc-alert-actions">
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => setConfirmDeleteProjectId(null)}
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-danger dc-btn-sm"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await onDeleteProject(selectedProject.id);
                            setConfirmDeleteProjectId(null);
                            onSelectProjectKey("none");
                          } finally {
                            setBusy(false);
                          }
                        }}
                        data-testid="confirm-delete-project-btn"
                      >
                        Delete Project
                      </button>
                    </div>
                  </div>
                )}

                <div className="dc-project-stats-strip dc-mono">
                  <div className="dc-project-stat">
                    <span className="dc-project-stat-label">Progress</span>
                    <span className="dc-project-stat-val">
                      {selectedProject.completionPct}%
                    </span>
                  </div>
                  <div className="dc-project-stat">
                    <span className="dc-project-stat-label">Open</span>
                    <span className="dc-project-stat-val">
                      {selectedProject.openTasks}
                    </span>
                  </div>
                  <div className="dc-project-stat">
                    <span className="dc-project-stat-label">Overdue</span>
                    <span
                      className={`dc-project-stat-val${selectedProject.overdueTasks > 0 ? " is-overdue" : ""}`}
                    >
                      {selectedProject.overdueTasks}
                    </span>
                  </div>
                  <div className="dc-project-stat">
                    <span className="dc-project-stat-label">Next due</span>
                    <span className="dc-project-stat-val">
                      {selectedProject.nextDueDate
                        ? formatTaskDateLabel(
                            selectedProject.nextDueDate,
                            localToday,
                          )
                        : "—"}
                    </span>
                  </div>
                </div>

                {selectedProject.notes && (
                  <p className="dc-project-notes">{selectedProject.notes}</p>
                )}
              </>
            ) : (
              <div className="dc-project-detail-head">
                <div>
                  <div className="dc-project-detail-title-row">
                    <Icon name="inbox" size={16} />
                    <h3 className="dc-project-detail-title">No Project</h3>
                  </div>
                  <div className="dc-project-detail-badges dc-mono">
                    <span className="dc-task-meta-item">
                      {noProjectCounts.openTasks} open
                    </span>
                    <span className="dc-task-meta-item">
                      {noProjectCounts.completedTasks} done
                    </span>
                  </div>
                </div>
              </div>
            )}

            {projectTasks.length > 0 ? (
              <div className="dc-tasks-group">
                <div className="dc-task-list" data-testid="project-task-list">
                  {projectTasks.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      localToday={localToday}
                      readOnly={readOnly}
                      showProject={false}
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
                    onClick={() =>
                      onOpenQuickCaptureForProject(
                        typeof selectedProjectKey === "number"
                          ? selectedProjectKey
                          : null,
                      )
                    }
                    data-testid="project-add-task-btn"
                  >
                    <Icon name="plus" size={13} />
                    <span>Add Task</span>
                  </button>
                )}
              </div>
            ) : !projectTasksLoading ? (
              <div
                className="dc-tasks-empty"
                data-testid="project-tasks-empty"
              >
                <Icon name="checkCircle" size={20} />
                <div className="dc-tasks-empty-title">No tasks here yet</div>
                {!readOnly && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-primary dc-btn-sm"
                    onClick={() =>
                      onOpenQuickCaptureForProject(
                        typeof selectedProjectKey === "number"
                          ? selectedProjectKey
                          : null,
                      )
                    }
                    data-testid="project-add-task-btn"
                  >
                    <Icon name="plus" size={14} />
                    Add Task
                  </button>
                )}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}
