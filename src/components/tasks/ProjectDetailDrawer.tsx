import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_PROJECT_STATUSES,
} from "../../../shared/constants.js";
import type {
  CreateTaskProjectRequest,
  TaskNoProjectCounts,
  TaskPriority,
  TaskProjectStatus,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskTermRecord,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
} from "../../../shared/types.js";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap.js";
import { formatTaskDateLabel } from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";
import { EmojiPickerPopover } from "./EmojiPickerPopover.js";
import { TaskRow } from "./TaskRow.js";

export type OpenProjectDrawerKey = number | "none" | "new" | null;

export interface ProjectDetailDrawerProps {
  projectKey: OpenProjectDrawerKey;
  projects: TaskProjectSummaryRecord[];
  terms: TaskTermRecord[];
  noProjectCounts: TaskNoProjectCounts;
  projectTasks: TaskRecord[];
  projectTasksLoading: boolean;
  localToday: string;
  readOnly: boolean;
  stackDisabled?: boolean;
  selectMode?: boolean;
  selectedIds?: ReadonlySet<number>;
  onToggleSelectMode?: () => void;
  onToggleSelectTask?: (task: TaskRecord, shiftKey: boolean) => void;
  revealedTaskId?: number | null;
  onRevealTask?: (taskId: number | null) => void;
  onClose: () => void;
  onSwitchToProjectKey: (key: number | "none") => void;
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
  onOpenBatchRelay?: (projectId: number | null) => void;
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

export function ProjectDetailDrawer({
  projectKey,
  projects,
  terms,
  noProjectCounts,
  projectTasks,
  projectTasksLoading,
  localToday,
  readOnly,
  stackDisabled = false,
  selectMode = false,
  selectedIds,
  onToggleSelectMode,
  onToggleSelectTask,
  revealedTaskId = null,
  onRevealTask,
  onClose,
  onSwitchToProjectKey,
  onCreateProject,
  onUpdateProject,
  onDeleteProject,
  onOpenQuickCaptureForProject,
  onCompleteTask,
  onUncompleteTask,
  onOpenTaskDetail,
  onQuickUpdateTask,
  onAddSubtaskQuickCapture,
  onOpenBatchRelay,
}: ProjectDetailDrawerProps) {
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Form state (used for both in-place Edit and New Project creation)
  const [projName, setProjName] = useState("");
  const [projCode, setProjCode] = useState("");
  const [projTermId, setProjTermId] = useState("");
  const [projStatus, setProjStatus] = useState<TaskProjectStatus>("doing");
  const [projDefaultPriority, setProjDefaultPriority] =
    useState<TaskPriority>("none");
  const [projEmoji, setProjEmoji] = useState("");
  const [projColor, setProjColor] = useState("#10b981");
  const [projNotes, setProjNotes] = useState("");
  const [emojiAnchorEl, setEmojiAnchorEl] = useState<HTMLElement | null>(null);

  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const loadedKeyRef = useRef<OpenProjectDrawerKey>(null);
  const projTimerRef = useRef<number | null>(null);
  const pendingPatchRef = useRef<{
    id: number;
    patch: UpdateTaskProjectRequest;
  } | null>(null);

  const selectedProject = useMemo(
    () =>
      typeof projectKey === "number"
        ? projects.find((p) => p.id === projectKey) ?? null
        : null,
    [projectKey, projects],
  );

  const flushAutoSave = useCallback(async () => {
    if (projTimerRef.current !== null) {
      window.clearTimeout(projTimerRef.current);
      projTimerRef.current = null;
    }
    const pending = pendingPatchRef.current;
    pendingPatchRef.current = null;
    if (!pending || readOnly) return;

    setSaveState("saving");
    setFormError(null);
    try {
      await onUpdateProject(pending.id, pending.patch);
      setSaveState("saved");
    } catch (err) {
      setSaveState("idle");
      setFormError(
        err instanceof Error ? err.message : "Could not save project.",
      );
    }
  }, [onUpdateProject, readOnly]);

  const scheduleAutoSave = useCallback(
    (id: number, patch: UpdateTaskProjectRequest, immediate = false) => {
      if (readOnly) return;
      const merged =
        pendingPatchRef.current && pendingPatchRef.current.id === id
          ? { ...pendingPatchRef.current.patch, ...patch }
          : { ...patch };
      pendingPatchRef.current = { id, patch: merged };

      if (projTimerRef.current !== null) {
        window.clearTimeout(projTimerRef.current);
        projTimerRef.current = null;
      }

      if (immediate) {
        void flushAutoSave();
      } else {
        setSaveState("saving");
        projTimerRef.current = window.setTimeout(() => {
          void flushAutoSave();
        }, 400);
      }
    },
    [flushAutoSave, readOnly],
  );

  const populateFormFromProject = useCallback(
    (proj: TaskProjectSummaryRecord) => {
      setProjName(proj.name);
      setProjCode(proj.code);
      setProjTermId(proj.termId ? String(proj.termId) : "");
      setProjStatus(proj.status);
      setProjDefaultPriority(proj.defaultPriority ?? "none");
      setProjEmoji(proj.emoji ?? "");
      setProjColor(proj.colorHex || "#10b981");
      setProjNotes(proj.notes);
      setSaveState("saved");
      setFormError(null);
    },
    [],
  );

  // Reset mode cleanly whenever drawer opens on a different key
  useEffect(() => {
    if (projectKey === null) {
      loadedKeyRef.current = null;
      setEditing(false);
      setConfirmDelete(false);
      setEmojiAnchorEl(null);
      setFormError(null);
      setSaveState("idle");
      return;
    }

    if (loadedKeyRef.current !== projectKey) {
      if (pendingPatchRef.current) {
        void flushAutoSave();
      }
      loadedKeyRef.current = projectKey;
      setConfirmDelete(false);
      setEmojiAnchorEl(null);
      setFormError(null);
      if (projectKey === "new") {
        setEditing(false);
        setProjName("");
        setProjCode("");
        setProjTermId("");
        setProjStatus("doing");
        setProjDefaultPriority("none");
        setProjEmoji("");
        setProjColor("#10b981");
        setProjNotes("");
        setSaveState("idle");
      } else {
        setEditing(false);
        setSaveState("idle");
      }
    }
  }, [projectKey, flushAutoSave]);

  useEffect(() => {
    return () => {
      if (projTimerRef.current !== null) {
        window.clearTimeout(projTimerRef.current);
      }
    };
  }, []);

  const handleClose = useCallback(() => {
    if (editing && selectedProject) {
      void flushAutoSave();
    }
    setEmojiAnchorEl(null);
    onClose();
  }, [editing, selectedProject, flushAutoSave, onClose]);

  const handleBackFromEdit = useCallback(() => {
    void flushAutoSave();
    setEmojiAnchorEl(null);
    setEditing(false);
    setFormError(null);
  }, [flushAutoSave]);

  useModalFocusTrap(projectKey !== null, drawerRef, {
    enabled: !stackDisabled,
    onEscape: () => {
      if (emojiAnchorEl) {
        setEmojiAnchorEl(null);
      } else if (editing && projectKey !== "new") {
        handleBackFromEdit();
      } else {
        handleClose();
      }
    },
  });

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

  const priorityOptions = useMemo(
    () =>
      TASK_PRIORITIES.map((p) => ({
        value: p,
        label: TASK_PRIORITY_LABELS[p],
        stars: TASK_PRIORITY_ASTERISKS[p] || undefined,
        starClass: `is-prio-${p}`,
      })),
    [],
  );

  if (projectKey === null) return null;

  const isCreating = projectKey === "new";
  const isEditingExisting = !isCreating && editing && selectedProject !== null;
  const isFormMode = isCreating || isEditingExisting;
  const activeProjectId = isEditingExisting ? selectedProject!.id : null;

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCreating || !projName.trim() || readOnly) return;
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
        defaultPriority: projDefaultPriority,
        colorHex: projColor,
        notes: projNotes.trim(),
      });
      if (created) {
        onSwitchToProjectKey(created.id);
      } else {
        onClose();
      }
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : "Could not create project.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="dc-drawer-backdrop is-project-drawer"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div
        ref={drawerRef}
        className="dc-drawer dc-project-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={
          isCreating
            ? "New project"
            : isEditingExisting
              ? "Edit project"
              : selectedProject
                ? `${selectedProject.name} project details`
                : "No Project details"
        }
        data-testid="project-detail-drawer"
      >
        {/* Header */}
        <div className="dc-drawer-header">
          {isEditingExisting ? (
            <div className="dc-drawer-title-row">
              <div className="dc-drawer-title-left">
                <button
                  type="button"
                  className="dc-icon-btn"
                  aria-label="Back to project details"
                  onClick={handleBackFromEdit}
                  data-testid="project-drawer-back-btn"
                >
                  <Icon name="arrowLeft" size={16} />
                </button>
                <h2 className="dc-drawer-title">Edit project</h2>
              </div>
              <div className="dc-drawer-header-right">
                {saveState !== "idle" && (
                  <span
                    className="dc-autosave-indicator dc-mono"
                    data-testid="project-autosave-status"
                  >
                    {saveState === "saving" ? "Saving…" : "Saved"}
                  </span>
                )}
              </div>
            </div>
          ) : isCreating ? (
            <div className="dc-drawer-title-row">
              <h2 className="dc-drawer-title">New project</h2>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close new project drawer"
                onClick={handleClose}
                data-testid="project-drawer-close"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ) : selectedProject ? (
            <div className="dc-drawer-title-row">
              <div className="dc-project-drawer-head-info">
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
                  <h2 className="dc-drawer-title dc-project-detail-title">
                    {selectedProject.name}
                  </h2>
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
                  {selectedProject.defaultPriority &&
                    selectedProject.defaultPriority !== "none" && (
                      <span
                        className="dc-task-meta-item"
                        data-testid="project-detail-default-priority"
                      >
                        <span>Default</span>
                        <span
                          className={`dc-prio-stars is-prio-${selectedProject.defaultPriority}`}
                        >
                          {TASK_PRIORITY_ASTERISKS[selectedProject.defaultPriority]}
                        </span>
                      </span>
                    )}
                </div>
              </div>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close project details"
                onClick={handleClose}
                data-testid="project-drawer-close"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          ) : (
            <div className="dc-drawer-title-row">
              <div className="dc-project-drawer-head-info">
                <div className="dc-project-detail-title-row">
                  <Icon name="inbox" size={16} />
                  <h2 className="dc-drawer-title dc-project-detail-title">
                    No Project
                  </h2>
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
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close project details"
                onClick={handleClose}
                data-testid="project-drawer-close"
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          )}
        </div>

        {/* Body */}
        <div className="dc-drawer-body dc-task-drawer-form">
          {formError && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{formError}</div>
              </div>
            </div>
          )}

          {isFormMode ? (
            <form
              className="dc-task-drawer-form"
              onSubmit={(e) => void handleCreateSubmit(e)}
              data-testid="project-form"
            >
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
                    if (activeProjectId !== null && val.trim()) {
                      scheduleAutoSave(activeProjectId, { name: val.trim() });
                    }
                  }}
                  onBlur={() => {
                    if (activeProjectId !== null) void flushAutoSave();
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
                    if (activeProjectId !== null) {
                      scheduleAutoSave(activeProjectId, { code: val.trim() });
                    }
                  }}
                  onBlur={() => {
                    if (activeProjectId !== null) void flushAutoSave();
                  }}
                  data-testid="project-code-input"
                />
              </label>

              <div className="dc-task-drawer-fields-stack">
                <div className="dc-field">
                  <span className="dc-field-label">Academic term</span>
                  <DropdownSelect
                    value={projTermId}
                    options={termOptions}
                    ariaLabel="Academic term"
                    fullWidth
                    preferDirection="down"
                    onChange={(val) => {
                      setProjTermId(val);
                      if (activeProjectId !== null) {
                        scheduleAutoSave(
                          activeProjectId,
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
                    fullWidth
                    preferDirection="down"
                    onChange={(v) => {
                      const nextStatus = v as TaskProjectStatus;
                      setProjStatus(nextStatus);
                      if (activeProjectId !== null) {
                        scheduleAutoSave(
                          activeProjectId,
                          { status: nextStatus },
                          true,
                        );
                      }
                    }}
                    testId="project-status-select"
                  />
                </div>

                <div className="dc-field">
                  <span className="dc-field-label">Default priority</span>
                  <DropdownSelect
                    value={projDefaultPriority}
                    options={priorityOptions}
                    ariaLabel="Default priority"
                    fullWidth
                    preferDirection="down"
                    onChange={(v) => {
                      const nextPrio = v as TaskPriority;
                      setProjDefaultPriority(nextPrio);
                      if (activeProjectId !== null) {
                        scheduleAutoSave(
                          activeProjectId,
                          { defaultPriority: nextPrio },
                          true,
                        );
                      }
                    }}
                    testId="project-default-priority-select"
                  />
                </div>
              </div>

              <div className="dc-project-appearance-row">
                <div className="dc-field">
                  <span className="dc-field-label">Emoji</span>
                  <div className="dc-emoji-trigger-wrap">
                    <button
                      type="button"
                      className="dc-emoji-trigger-btn"
                      aria-label="Choose project emoji"
                      aria-expanded={Boolean(emojiAnchorEl)}
                      onClick={(e) => {
                        const btn = e.currentTarget;
                        setEmojiAnchorEl((prev) => (prev ? null : btn));
                      }}
                      data-testid="project-emoji-trigger"
                    >
                      {projEmoji ? (
                        <span
                          className="dc-project-emoji is-lg"
                          aria-hidden="true"
                        >
                          {projEmoji}
                        </span>
                      ) : (
                        <Icon name="plus" size={14} />
                      )}
                    </button>
                    <EmojiPickerPopover
                      anchorEl={emojiAnchorEl}
                      value={projEmoji}
                      onSelect={(nextEmoji) => {
                        setProjEmoji(nextEmoji);
                        if (activeProjectId !== null) {
                          scheduleAutoSave(
                            activeProjectId,
                            { emoji: nextEmoji },
                            true,
                          );
                        }
                      }}
                      onClose={() => setEmojiAnchorEl(null)}
                    />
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
                          if (activeProjectId !== null) {
                            scheduleAutoSave(
                              activeProjectId,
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
                  rows={3}
                  placeholder="Syllabus links, office hours, project scope"
                  value={projNotes}
                  onChange={(e) => {
                    const val = e.target.value;
                    setProjNotes(val);
                    if (activeProjectId !== null) {
                      scheduleAutoSave(activeProjectId, { notes: val });
                    }
                  }}
                  onBlur={() => {
                    if (activeProjectId !== null) void flushAutoSave();
                  }}
                  data-testid="project-notes-input"
                />
              </label>

              {isCreating && (
                <div className="dc-inline-form-actions">
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-sm"
                    onClick={handleClose}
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
          ) : (
            <div
              className="dc-project-drawer-content"
              data-testid="project-detail-pane"
            >
              {!readOnly && (selectedProject || projectTasks.length > 0) ? (
                <div className="dc-project-drawer-actions">
                  {onOpenBatchRelay && !selectMode && (
                    <button
                      type="button"
                      className="dc-icon-btn dc-select-toggle-btn"
                      aria-label="Batch Import Relay"
                      title="Batch Import Relay"
                      onClick={() =>
                        onOpenBatchRelay(
                          typeof projectKey === "number" ? projectKey : null,
                        )
                      }
                      data-testid="project-batch-relay-btn"
                    >
                      <Icon name="sparkles" size={14} />
                    </button>
                  )}
                  {onToggleSelectMode && projectTasks.some((t) => t.status !== "done") && (
                    <button
                      type="button"
                      className={`dc-icon-btn dc-select-toggle-btn${selectMode ? " is-active" : ""}`}
                      aria-label={selectMode ? "Exit select mode" : "Select tasks"}
                      title={selectMode ? "Exit select mode" : "Select tasks"}
                      aria-pressed={selectMode}
                      onClick={onToggleSelectMode}
                      data-testid="project-select-toggle"
                    >
                      <Icon name="checkSquare" size={14} />
                    </button>
                  )}
                  {selectedProject && (
                    <>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-sm"
                        onClick={() => {
                          populateFormFromProject(selectedProject);
                          setConfirmDelete(false);
                          setEditing(true);
                        }}
                        data-testid="edit-project-btn"
                      >
                        <Icon name="edit" size={13} />
                        Edit
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-quiet dc-btn-sm"
                        onClick={() => setConfirmDelete(true)}
                        data-testid="delete-project-btn"
                      >
                        <Icon name="trash" size={13} />
                        Delete
                      </button>
                    </>
                  )}
                </div>
              ) : (
                onOpenBatchRelay &&
                selectedProject && (
                  <div className="dc-project-drawer-actions">
                    <button
                      type="button"
                      className="dc-icon-btn dc-select-toggle-btn"
                      aria-label="Batch Import Relay"
                      title="Batch Import Relay"
                      onClick={() => onOpenBatchRelay(selectedProject.id)}
                      data-testid="project-batch-relay-btn"
                    >
                      <Icon name="sparkles" size={14} />
                    </button>
                  </div>
                )
              )}

              {selectedProject && confirmDelete && (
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
                      onClick={() => setConfirmDelete(false)}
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
                          setConfirmDelete(false);
                          onClose();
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

              {selectedProject && (
                <>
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
              )}

              {projectTasks.length > 0 ? (
                <div className="dc-tasks-group">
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
                        selectMode={selectMode}
                        selectedIds={selectedIds}
                        onToggleSelect={onToggleSelectTask}
                        revealedTaskId={revealedTaskId}
                        onRevealTask={onRevealTask}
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
                          typeof projectKey === "number" ? projectKey : null,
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
                          typeof projectKey === "number" ? projectKey : null,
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
          )}
        </div>
      </div>
    </div>
  );
}
