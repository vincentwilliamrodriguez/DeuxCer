import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { TASK_PRIORITY_ASTERISKS } from "../../../shared/constants.js";
import type {
  CreateTaskTermRequest,
  TaskNoProjectCounts,
  TaskProjectSummaryRecord,
  TaskTermRecord,
  UpdateTaskTermRequest,
} from "../../../shared/types.js";
import { formatTaskDateLabel } from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import type { OpenProjectDrawerKey } from "./ProjectDetailDrawer.js";

export interface TasksProjectsViewProps {
  localToday: string;
  terms: TaskTermRecord[];
  projects: TaskProjectSummaryRecord[];
  noProjectCounts: TaskNoProjectCounts;
  includeArchived: boolean;
  onToggleIncludeArchived: () => void;
  activeProjectKey: OpenProjectDrawerKey;
  onOpenProjectDetail: (key: Exclude<OpenProjectDrawerKey, null>) => void;
  readOnly: boolean;
  onCreateTerm: (body: CreateTaskTermRequest) => Promise<void>;
  onUpdateTerm: (id: number, body: UpdateTaskTermRequest) => Promise<void>;
  onArchiveTerm: (id: number) => Promise<void>;
  onDeleteTerm: (id: number) => Promise<void>;
  onOpenBatchRelay?: () => void;
}

type SaveState = "idle" | "saving" | "saved";

export function TasksProjectsView({
  localToday,
  terms,
  projects,
  noProjectCounts,
  includeArchived,
  onToggleIncludeArchived,
  activeProjectKey,
  onOpenProjectDetail,
  readOnly,
  onCreateTerm,
  onUpdateTerm,
  onArchiveTerm,
  onDeleteTerm,
  onOpenBatchRelay,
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
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const termTimerRef = useRef<number | null>(null);
  const pendingTermPatchRef = useRef<{
    id: number;
    patch: UpdateTaskTermRequest;
  } | null>(null);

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
      if (termTimerRef.current !== null) {
        window.clearTimeout(termTimerRef.current);
      }
    };
  }, []);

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

  const closeTermForm = () => {
    if (editingTermId !== null) {
      void flushTermAutoSave();
    }
    setShowTermForm(false);
    setEditingTermId(null);
    setTermSaveState("idle");
  };

  const openNewTermForm = () => {
    void flushTermAutoSave();
    setFormError(null);
    setEditingTermId(null);
    setTermName("");
    setTermStart("");
    setTermEnd("");
    setTermSaveState("idle");
    setShowTermForm(true);
  };

  const openEditTermForm = (term: TaskTermRecord) => {
    void flushTermAutoSave();
    setFormError(null);
    setEditingTermId(term.id);
    setTermName(term.name);
    setTermStart(term.startDate ?? "");
    setTermEnd(term.endDate ?? "");
    setTermSaveState("saved");
    setShowTermForm(true);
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
    const isSelected = activeProjectKey === proj.id;
    const defStars = TASK_PRIORITY_ASTERISKS[proj.defaultPriority ?? "none"];
    return (
      <button
        key={proj.id}
        type="button"
        className={`dc-project-card${isSelected ? " is-active" : ""}${proj.status === "archived" ? " is-archived" : ""}`}
        onClick={() => onOpenProjectDetail(proj.id)}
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
            {defStars && (
              <span
                className={`dc-prio-stars is-prio-${proj.defaultPriority}`}
                title={`Default priority: ${proj.defaultPriority}`}
              >
                {defStars}
              </span>
            )}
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
          {onOpenBatchRelay && (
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
                onClick={() => onOpenProjectDetail("new")}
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

      <div className="dc-projects-directory" data-testid="projects-sidebar">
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

              <div className="dc-project-card-grid">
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
            <div className="dc-project-card-grid">
              {projectsByTerm.ungrouped.map(renderProjectCard)}
            </div>
          </div>
        )}

        <div className="dc-term-group">
          <div className="dc-project-card-grid">
            <button
              type="button"
              className={`dc-project-card${activeProjectKey === "none" ? " is-active" : ""}`}
              onClick={() => onOpenProjectDetail("none")}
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
      </div>
    </section>
  );
}
