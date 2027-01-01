import { useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
} from "../../../shared/constants.js";
import type {
  TaskPriority,
  TaskProjectSummaryRecord,
} from "../../../shared/types.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";

export interface TaskBatchBarProps {
  selectMode: boolean;
  selectedCount: number;
  totalSelectableCount: number;
  allVisibleSelected: boolean;
  busy: boolean;
  localToday: string;
  projects: TaskProjectSummaryRecord[];
  onSelectAllToggle: () => void;
  onExitSelectMode: () => void;
  onComplete: () => void;
  onReschedule: (field: "doDate" | "dueDate", isoDate: string | null) => void;
  onSetProject: (projectId: number | null) => void;
  onSetPriority: (priority: TaskPriority) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

type BatchPopoverKind = "project" | "priority" | null;

function compareByUpdatedDesc(
  a: { updatedAt?: string },
  b: { updatedAt?: string },
): number {
  const au = a.updatedAt ?? "";
  const bu = b.updatedAt ?? "";
  if (au === bu) return 0;
  return bu.localeCompare(au);
}

export function TaskBatchBar({
  selectMode,
  selectedCount,
  totalSelectableCount,
  allVisibleSelected,
  busy,
  localToday,
  projects,
  onSelectAllToggle,
  onExitSelectMode,
  onComplete,
  onReschedule,
  onSetProject,
  onSetPriority,
  onDuplicate,
  onDelete,
}: TaskBatchBarProps) {
  const barRef = useRef<HTMLDivElement | null>(null);
  const dateBtnRef = useRef<HTMLButtonElement | null>(null);
  const [activePopover, setActivePopover] = useState<BatchPopoverKind>(null);
  const [dateAnchorEl, setDateAnchorEl] = useState<HTMLElement | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const activeProjects = useMemo(
    () =>
      projects
        .filter((p) => p.status !== "archived")
        .sort(compareByUpdatedDesc),
    [projects],
  );

  // Reset sub-popovers whenever Select mode closes or selection drops to 0
  useEffect(() => {
    if (!selectMode || selectedCount === 0) {
      setActivePopover(null);
      setDateAnchorEl(null);
      setConfirmDelete(false);
    }
  }, [selectMode, selectedCount]);

  // Escape unwinds popovers / delete confirm before exiting Select mode
  useEffect(() => {
    if (!selectMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (dateAnchorEl) {
        return; // TaskDatePopover handles Escape
      }
      if (confirmDelete) {
        e.preventDefault();
        setConfirmDelete(false);
        return;
      }
      if (activePopover) {
        e.preventDefault();
        setActivePopover(null);
        return;
      }
      e.preventDefault();
      onExitSelectMode();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selectMode, dateAnchorEl, confirmDelete, activePopover, onExitSelectMode]);

  // Close inline project/priority popovers on outside click
  useEffect(() => {
    if (!activePopover) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (barRef.current?.contains(target)) return;
      setActivePopover(null);
    };
    document.addEventListener("mousedown", onMouseDown);
    return () => document.removeEventListener("mousedown", onMouseDown);
  }, [activePopover]);

  if (!selectMode) return null;

  const actionsDisabled = busy || selectedCount === 0;

  return (
    <div
      ref={barRef}
      className="dc-batch-bar"
      role="toolbar"
      aria-label="Bulk task actions"
      data-testid="task-batch-bar"
    >
      {/* Inline delete confirmation banner */}
      {confirmDelete && selectedCount > 0 && (
        <div
          className="dc-alert is-error dc-batch-confirm"
          role="alert"
          data-testid="batch-delete-confirm-banner"
        >
          <div className="dc-alert-content">
            <div className="dc-alert-title">
              Delete {selectedCount} {selectedCount === 1 ? "task" : "tasks"}?
            </div>
            <div className="dc-alert-body">
              Subtasks of selected parents will also be deleted.
            </div>
          </div>
          <div className="dc-alert-actions">
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-xs"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-danger dc-btn-xs"
              disabled={busy}
              onClick={() => {
                setConfirmDelete(false);
                onDelete();
              }}
              data-testid="batch-delete-confirm-btn"
            >
              Delete
            </button>
          </div>
        </div>
      )}

      {/* Upward Project popover */}
      {activePopover === "project" && (
        <div
          className="dc-batch-popover"
          role="listbox"
          aria-label="Move selected tasks to project"
          data-testid="batch-popover-project"
        >
          <button
            type="button"
            role="option"
            aria-selected="false"
            className="dc-qc-autocomplete-item"
            onClick={() => {
              setActivePopover(null);
              onSetProject(null);
            }}
            data-testid="batch-project-none"
          >
            <Icon name="inbox" size={13} />
            <span className="dc-qc-ac-label">No Project</span>
          </button>
          {activeProjects.map((p) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected="false"
              className="dc-qc-autocomplete-item"
              onClick={() => {
                setActivePopover(null);
                onSetProject(p.id);
              }}
              data-testid={`batch-project-${p.id}`}
            >
              {p.emoji ? (
                <span className="dc-project-emoji" aria-hidden="true">
                  {p.emoji}
                </span>
              ) : (
                <span
                  className="dc-task-color-dot"
                  style={{ background: p.colorHex || "#10b981" }}
                  aria-hidden="true"
                />
              )}
              <span className="dc-qc-ac-label">
                {p.code ? `${p.code} · ${p.name}` : p.name}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Upward Priority popover */}
      {activePopover === "priority" && (
        <div
          className="dc-batch-popover"
          role="listbox"
          aria-label="Set priority for selected tasks"
          data-testid="batch-popover-priority"
        >
          {TASK_PRIORITIES.map((p) => {
            const stars = TASK_PRIORITY_ASTERISKS[p];
            return (
              <button
                key={p}
                type="button"
                role="option"
                aria-selected="false"
                className="dc-qc-autocomplete-item"
                onClick={() => {
                  setActivePopover(null);
                  onSetPriority(p);
                }}
                data-testid={`batch-priority-${p}`}
              >
                <span className="dc-qc-ac-label">
                  {TASK_PRIORITY_LABELS[p]}
                </span>
                {stars && (
                  <span className={`dc-prio-stars is-prio-${p}`}>{stars}</span>
                )}
              </button>
            );
          })}
        </div>
      )}

      <div className="dc-batch-bar-inner">
        <span
          className={`dc-batch-count dc-mono${selectedCount > 0 ? " is-active" : ""}`}
          data-testid="batch-selected-count"
          title={`${selectedCount} selected`}
        >
          {selectedCount}
        </span>

        {selectedCount > 0 && (
          <div className="dc-batch-actions">
            <button
              type="button"
              className="dc-batch-action-btn"
              disabled={actionsDisabled}
              onClick={() => {
                setActivePopover(null);
                setDateAnchorEl(null);
                setConfirmDelete(false);
                onComplete();
              }}
              aria-label="Complete selected tasks"
              title="Complete"
              data-testid="batch-action-complete"
            >
              <Icon name="checkCircle" size={16} />
              <span className="dc-batch-action-caption">Done</span>
            </button>

            <button
              ref={dateBtnRef}
              type="button"
              className={`dc-batch-action-btn${dateAnchorEl ? " is-open" : ""}`}
              disabled={actionsDisabled}
              onClick={(e) => {
                setActivePopover(null);
                setConfirmDelete(false);
                const btn = e.currentTarget;
                setDateAnchorEl((prev) => (prev ? null : btn));
              }}
              aria-label="Reschedule selected tasks"
              aria-expanded={Boolean(dateAnchorEl)}
              title="Reschedule"
              data-testid="batch-action-date"
            >
              <Icon name="calendar" size={16} />
              <span className="dc-batch-action-caption">Date</span>
            </button>

            <button
              type="button"
              className={`dc-batch-action-btn${activePopover === "project" ? " is-open" : ""}`}
              disabled={actionsDisabled}
              onClick={() => {
                setDateAnchorEl(null);
                setConfirmDelete(false);
                setActivePopover((prev) => (prev === "project" ? null : "project"));
              }}
              aria-label="Move selected tasks to project"
              aria-expanded={activePopover === "project"}
              title="Project"
              data-testid="batch-action-project"
            >
              <Icon name="folder" size={16} />
              <span className="dc-batch-action-caption">Project</span>
            </button>

            <button
              type="button"
              className={`dc-batch-action-btn${activePopover === "priority" ? " is-open" : ""}`}
              disabled={actionsDisabled}
              onClick={() => {
                setDateAnchorEl(null);
                setConfirmDelete(false);
                setActivePopover((prev) => (prev === "priority" ? null : "priority"));
              }}
              aria-label="Set priority for selected tasks"
              aria-expanded={activePopover === "priority"}
              title="Priority"
              data-testid="batch-action-priority"
            >
              <Icon name="flag" size={16} />
              <span className="dc-batch-action-caption">Priority</span>
            </button>

            <button
              type="button"
              className="dc-batch-action-btn"
              disabled={actionsDisabled}
              onClick={() => {
                setActivePopover(null);
                setDateAnchorEl(null);
                setConfirmDelete(false);
                onDuplicate();
              }}
              aria-label="Duplicate selected tasks"
              title="Duplicate"
              data-testid="batch-action-duplicate"
            >
              <Icon name="copy" size={16} />
              <span className="dc-batch-action-caption">Copy</span>
            </button>

            <button
              type="button"
              className={`dc-batch-action-btn is-danger${confirmDelete ? " is-open" : ""}`}
              disabled={actionsDisabled}
              onClick={() => {
                setActivePopover(null);
                setDateAnchorEl(null);
                setConfirmDelete((prev) => !prev);
              }}
              aria-label="Delete selected tasks"
              title="Delete"
              data-testid="batch-action-delete"
            >
              <Icon name="trash" size={16} />
              <span className="dc-batch-action-caption">Delete</span>
            </button>
          </div>
        )}

        <div className="dc-batch-util">
          <button
            type="button"
            className={`dc-icon-btn dc-batch-util-btn${allVisibleSelected && totalSelectableCount > 0 ? " is-active" : ""}`}
            disabled={busy || totalSelectableCount === 0}
            onClick={onSelectAllToggle}
            aria-label={allVisibleSelected ? "Deselect all tasks" : "Select all tasks"}
            title={allVisibleSelected ? "Deselect all" : "Select all"}
            data-testid="batch-select-all-btn"
          >
            <Icon name="listChecks" size={15} />
          </button>
          <button
            type="button"
            className="dc-icon-btn dc-batch-util-btn"
            disabled={busy}
            onClick={onExitSelectMode}
            aria-label="Exit select mode"
            title="Exit select mode"
            data-testid="batch-exit-btn"
          >
            <Icon name="x" size={15} />
          </button>
        </div>
      </div>

      <TaskDatePopover
        anchorEl={dateAnchorEl}
        value={null}
        localToday={localToday}
        label="Do date"
        dualDate={{
          activeField: "doDate",
          doDate: null,
          dueDate: null,
          onSelectField: (field, iso) => {
            onReschedule(field, iso);
          },
        }}
        onSelect={(iso) => {
          onReschedule("doDate", iso);
        }}
        onClose={() => setDateAnchorEl(null)}
      />
    </div>
  );
}
