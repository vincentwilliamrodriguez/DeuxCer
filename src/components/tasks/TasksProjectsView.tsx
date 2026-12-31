import { useEffect, useMemo, useState } from "react";
import {
  TASK_PROJECT_KINDS,
  TASK_PROJECT_KIND_LABELS,
  TASK_PROJECT_STATUSES,
} from "../../../shared/constants.js";
import type {
  CreateTaskProjectRequest,
  CreateTaskTermRequest,
  TaskNoProjectCounts,
  TaskProjectKind,
  TaskProjectStatus,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskTermRecord,
  UpdateTaskProjectRequest,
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
  onCreateProject: (body: CreateTaskProjectRequest) => Promise<TaskProjectSummaryRecord | null>;
  onUpdateProject: (id: number, body: UpdateTaskProjectRequest) => Promise<void>;
  onDeleteProject: (id: number) => Promise<void>;
  onQuickAddTask: (title: string, projectId: number | null) => Promise<void>;
  onCompleteTask: (task: TaskRecord) => void;
  onUncompleteTask: (task: TaskRecord) => void;
  onOpenTaskDetail: (task: TaskRecord) => void;
  onQuickUpdateTask: (
    task: TaskRecord,
    patch: { doDate?: string | null; dueDate?: string | null },
  ) => void;
  onAddSubtask: (parentTask: TaskRecord, title: string) => Promise<void>;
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
  onQuickAddTask,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onQuickUpdateTask,
  onAddSubtask,
}: TasksProjectsViewProps) {
  const [showNewTermForm, setShowNewTermForm] = useState(false);
  const [termName, setTermName] = useState("");
  const [termStart, setTermStart] = useState("");
  const [termEnd, setTermEnd] = useState("");
  const [editingTermId, setEditingTermId] = useState<number | null>(null);
  const [confirmArchiveTermId, setConfirmArchiveTermId] = useState<number | null>(null);
  const [confirmDeleteTermId, setConfirmDeleteTermId] = useState<number | null>(null);

  const [showProjectForm, setShowProjectForm] = useState(false);
  const [editingProjectId, setEditingProjectId] = useState<number | null>(null);
  const [projName, setProjName] = useState("");
  const [projKind, setProjKind] = useState<TaskProjectKind>("course");
  const [projTermId, setProjTermId] = useState<string>("");
  const [projStatus, setProjStatus] = useState<TaskProjectStatus>("doing");
  const [projCode, setProjCode] = useState("");
  const [projColor, setProjColor] = useState("#10b981");
  const [projNotes, setProjNotes] = useState("");
  const [confirmDeleteProjectId, setConfirmDeleteProjectId] = useState<number | null>(null);

  const [quickAddTitle, setQuickAddTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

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

  const openNewProjectForm = (defaultTermId?: number | null) => {
    setFormError(null);
    setEditingProjectId(null);
    setProjName("");
    setProjKind(defaultTermId ? "course" : "project");
    setProjTermId(defaultTermId ? String(defaultTermId) : "");
    setProjStatus("doing");
    setProjCode("");
    setProjColor("#10b981");
    setProjNotes("");
    setShowProjectForm(true);
    setShowNewTermForm(false);
  };

  const openEditProjectForm = (proj: TaskProjectSummaryRecord) => {
    setFormError(null);
    setEditingProjectId(proj.id);
    setProjName(proj.name);
    setProjKind(proj.kind);
    setProjTermId(proj.termId ? String(proj.termId) : "");
    setProjStatus(proj.status);
    setProjCode(proj.code);
    setProjColor(proj.colorHex || "#10b981");
    setProjNotes(proj.notes);
    setShowProjectForm(true);
    setShowNewTermForm(false);
  };

  const openNewTermForm = () => {
    setFormError(null);
    setEditingTermId(null);
    setTermName("");
    setTermStart("");
    setTermEnd("");
    setShowNewTermForm(true);
    setShowProjectForm(false);
  };

  const openEditTermForm = (term: TaskTermRecord) => {
    setFormError(null);
    setEditingTermId(term.id);
    setTermName(term.name);
    setTermStart(term.startDate ?? "");
    setTermEnd(term.endDate ?? "");
    setShowNewTermForm(true);
    setShowProjectForm(false);
  };

  const handleTermSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!termName.trim() || readOnly) return;
    setBusy(true);
    setFormError(null);
    try {
      if (editingTermId !== null) {
        await onUpdateTerm(editingTermId, {
          name: termName.trim(),
          startDate: termStart || null,
          endDate: termEnd || null,
        });
      } else {
        await onCreateTerm({
          name: termName.trim(),
          startDate: termStart || null,
          endDate: termEnd || null,
        });
      }
      setShowNewTermForm(false);
      setEditingTermId(null);
      setTermName("");
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save term.");
    } finally {
      setBusy(false);
    }
  };

  const handleProjectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim() || readOnly) return;
    setBusy(true);
    setFormError(null);
    try {
      const payload = {
        name: projName.trim(),
        kind: projKind,
        termId: projTermId ? Number(projTermId) : null,
        status: projStatus,
        code: projCode.trim(),
        colorHex: projColor,
        notes: projNotes.trim(),
      };
      if (editingProjectId !== null) {
        await onUpdateProject(editingProjectId, payload);
      } else {
        const created = await onCreateProject(payload);
        if (created) {
          onSelectProjectKey(created.id);
        }
      }
      setShowProjectForm(false);
      setEditingProjectId(null);
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not save project.",
      );
    } finally {
      setBusy(false);
    }
  };

  const handleQuickAddSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = quickAddTitle.trim();
    if (!title || readOnly) return;
    setBusy(true);
    try {
      await onQuickAddTask(
        title,
        typeof selectedProjectKey === "number" ? selectedProjectKey : null,
      );
      setQuickAddTitle("");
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

  const kindOptions = useMemo(
    () =>
      TASK_PROJECT_KINDS.map((k) => ({
        value: k,
        label: TASK_PROJECT_KIND_LABELS[k],
      })),
    [],
  );

  const statusOptions = useMemo(
    () =>
      TASK_PROJECT_STATUSES.map((s) => ({
        value: s,
        label: PROJECT_STATUS_LABELS[s],
      })),
    [],
  );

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
            <span
              className="dc-task-color-dot"
              style={{ background: proj.colorHex || "#10b981" }}
              aria-hidden="true"
            />
            {proj.code && (
              <span className="dc-project-code dc-mono">{proj.code}</span>
            )}
            <span className="dc-project-name">{proj.name}</span>
          </div>
          <span className={`dc-project-kind-badge is-${proj.kind}`}>
            {TASK_PROJECT_KIND_LABELS[proj.kind]}
          </span>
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
      aria-label="Projects and courses"
      data-testid="tasks-projects-view"
    >
      <div className="dc-tasks-view-header">
        <h2 className="dc-tasks-view-title">Projects &amp; Courses</h2>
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

      {showNewTermForm && !readOnly && (
        <form
          className="dc-card dc-inline-form-card"
          onSubmit={(e) => void handleTermSubmit(e)}
          data-testid="term-form"
        >
          <div className="dc-inline-form-head">
            <h3>
              {editingTermId !== null
                ? "Edit Academic Term"
                : "New Academic Term"}
            </h3>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Close term form"
              onClick={() => setShowNewTermForm(false)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="dc-inline-form-grid">
            <label className="dc-field">
              <span className="dc-field-label">Term Name</span>
              <input
                type="text"
                className="dc-input"
                placeholder="e.g. AY 2026–2027 · Sem 2"
                required
                value={termName}
                onChange={(e) => setTermName(e.target.value)}
                data-testid="term-name-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">Start Date</span>
              <input
                type="date"
                className="dc-input dc-mono"
                value={termStart}
                onChange={(e) => setTermStart(e.target.value)}
                data-testid="term-start-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">End Date</span>
              <input
                type="date"
                className="dc-input dc-mono"
                value={termEnd}
                onChange={(e) => setTermEnd(e.target.value)}
                data-testid="term-end-input"
              />
            </label>
          </div>
          <div className="dc-inline-form-actions">
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-sm"
              onClick={() => setShowNewTermForm(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="dc-btn dc-btn-primary dc-btn-sm"
              disabled={busy || !termName.trim()}
              data-testid="term-submit-btn"
            >
              {editingTermId !== null ? "Save Term" : "Create Term"}
            </button>
          </div>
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
              {editingProjectId !== null
                ? "Edit Project / Course"
                : "New Project / Course"}
            </h3>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Close project form"
              onClick={() => setShowProjectForm(false)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="dc-inline-form-grid">
            <label className="dc-field">
              <span className="dc-field-label">Name</span>
              <input
                type="text"
                className="dc-input"
                placeholder="e.g. Operating Systems"
                required
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                data-testid="project-name-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-field-label">Code (optional)</span>
              <input
                type="text"
                className="dc-input dc-mono"
                placeholder="e.g. CS301"
                value={projCode}
                onChange={(e) => setProjCode(e.target.value)}
                data-testid="project-code-input"
              />
            </label>
            <div className="dc-field">
              <span className="dc-field-label">Kind</span>
              <DropdownSelect
                value={projKind}
                options={kindOptions}
                ariaLabel="Project kind"
                onChange={(v) => setProjKind(v as TaskProjectKind)}
                testId="project-kind-select"
              />
            </div>
            <div className="dc-field">
              <span className="dc-field-label">Academic Term</span>
              <DropdownSelect
                value={projTermId}
                options={termOptions}
                ariaLabel="Academic term"
                onChange={setProjTermId}
                testId="project-term-select"
              />
            </div>
            <div className="dc-field">
              <span className="dc-field-label">Status</span>
              <DropdownSelect
                value={projStatus}
                options={statusOptions}
                ariaLabel="Project status"
                onChange={(v) => setProjStatus(v as TaskProjectStatus)}
                testId="project-status-select"
              />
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
                    onClick={() => setProjColor(hex)}
                  />
                ))}
              </div>
            </div>
          </div>
          <label className="dc-field" style={{ marginTop: 8 }}>
            <span className="dc-field-label">Notes</span>
            <textarea
              className="dc-input dc-textarea-sm"
              rows={2}
              placeholder="Syllabus links, office hours, project scope..."
              value={projNotes}
              onChange={(e) => setProjNotes(e.target.value)}
              data-testid="project-notes-input"
            />
          </label>
          <div className="dc-inline-form-actions">
            <button
              type="button"
              className="dc-btn dc-btn-quiet dc-btn-sm"
              onClick={() => setShowProjectForm(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="dc-btn dc-btn-primary dc-btn-sm"
              disabled={busy || !projName.trim()}
              data-testid="project-submit-btn"
            >
              {editingProjectId !== null ? "Save Changes" : "Create Project"}
            </button>
          </div>
        </form>
      )}

      <div className="dc-projects-split">
        <div
          className="dc-projects-sidebar"
          data-testid="projects-sidebar"
        >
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
                      <span className="dc-badge">Archived</span>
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
                          title="Archive semester & its courses"
                        >
                          <Icon name="archive" size={12} />
                          Archive Semester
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
                        {termProjects.length === 1 ? "course" : "courses"}?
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
                        Delete term <strong>{term.name}</strong>? Courses will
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
                    <div className="dc-term-empty">No courses in this term.</div>
                  )}
                </div>
              </div>
            );
          })}

          {projectsByTerm.ungrouped.length > 0 && (
            <div className="dc-term-group" data-testid="ungrouped-projects-group">
              <div className="dc-term-group-head">
                <span className="dc-term-group-name">Projects &amp; Areas</span>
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

        <div
          className="dc-project-detail-pane dc-card"
          data-testid="project-detail-pane"
        >
          {selectedProject ? (
            <>
              <div className="dc-project-detail-head">
                <div>
                  <div className="dc-project-detail-title-row">
                    <span
                      className="dc-task-color-dot is-lg"
                      style={{ background: selectedProject.colorHex || "#10b981" }}
                      aria-hidden="true"
                    />
                    {selectedProject.code && (
                      <span className="dc-badge dc-mono">
                        {selectedProject.code}
                      </span>
                    )}
                    <h3 className="dc-project-detail-title">
                      {selectedProject.name}
                    </h3>
                  </div>
                  <div className="dc-project-detail-badges">
                    <span className={`dc-project-kind-badge is-${selectedProject.kind}`}>
                      {TASK_PROJECT_KIND_LABELS[selectedProject.kind]}
                    </span>
                    <span className="dc-badge">
                      {PROJECT_STATUS_LABELS[selectedProject.status]}
                    </span>
                    {selectedProject.termName && (
                      <span className="dc-badge">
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
                  <span className="dc-project-stat-label">Next Due</span>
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
                  <span className="dc-badge">
                    {noProjectCounts.openTasks} open
                  </span>
                  <span className="dc-badge">
                    {noProjectCounts.completedTasks} done
                  </span>
                </div>
              </div>
            </div>
          )}

          {!readOnly && (
            <form
              className="dc-project-quick-add"
              onSubmit={(e) => void handleQuickAddSubmit(e)}
            >
              <input
                type="text"
                className="dc-input"
                placeholder={
                  selectedProject
                    ? `Add task to ${selectedProject.name}...`
                    : "Add unassigned task..."
                }
                value={quickAddTitle}
                disabled={busy}
                onChange={(e) => setQuickAddTitle(e.target.value)}
                data-testid="project-quick-add-input"
              />
              <button
                type="submit"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={busy || !quickAddTitle.trim()}
                data-testid="project-quick-add-submit"
              >
                <Icon name="plus" size={13} />
                Add
              </button>
            </form>
          )}

          {projectTasks.length > 0 ? (
            <div
              className="dc-task-list"
              data-testid="project-task-list"
            >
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
                  onAddSubtask={onAddSubtask}
                />
              ))}
            </div>
          ) : !projectTasksLoading ? (
            <div className="dc-tasks-empty" data-testid="project-tasks-empty">
              <Icon name="checkCircle" size={20} />
              <div className="dc-tasks-empty-title">No tasks here yet</div>
            </div>
          ) : null}
        </div>
      </div>
    </section>
  );
}
