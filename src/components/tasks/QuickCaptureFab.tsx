import { useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import { parseQuickCapture } from "../../../shared/taskQuickCapture.js";
import {
  addDaysIso,
  formatRecurrenceSummary,
} from "../../../shared/taskRecurrence.js";
import type {
  CreateTaskRequest,
  TaskPriority,
  TaskProjectSummaryRecord,
  TaskType,
} from "../../../shared/types.js";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap.js";
import {
  formatEffortMinutes,
  formatTaskDateLabel,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";

export interface QuickCaptureFabProps {
  open: boolean;
  initialDoDate?: string | null;
  localToday: string;
  projects: TaskProjectSummaryRecord[];
  readOnly: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSubmit: (
    rawText: string,
    overrides: Partial<CreateTaskRequest>,
  ) => Promise<void>;
}

const EFFORT_OPTIONS = [15, 30, 60, 120] as const;

export function QuickCaptureFab({
  open,
  initialDoDate,
  localToday,
  projects,
  readOnly,
  onOpen,
  onClose,
  onSubmit,
}: QuickCaptureFabProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [rawText, setRawText] = useState("");
  const [chipDoDate, setChipDoDate] = useState<string | null | undefined>(
    undefined,
  );
  const [chipProjectId, setChipProjectId] = useState<number | null | undefined>(
    undefined,
  );
  const [chipPriority, setChipPriority] = useState<TaskPriority | undefined>(
    undefined,
  );
  const [chipTaskType, setChipTaskType] = useState<TaskType | undefined>(
    undefined,
  );
  const [chipEffort, setChipEffort] = useState<number | null | undefined>(
    undefined,
  );
  const [activePicker, setActivePicker] = useState<
    "project" | "priority" | "type" | "effort" | null
  >(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const localTomorrow = useMemo(() => addDaysIso(localToday, 1), [localToday]);

  const activeProjects = useMemo(
    () => projects.filter((p) => p.status !== "archived"),
    [projects],
  );

  // Reset form & auto-focus input whenever popover opens
  useEffect(() => {
    if (!open) {
      setActivePicker(null);
      return;
    }
    setRawText("");
    setChipDoDate(initialDoDate !== undefined ? initialDoDate : undefined);
    setChipProjectId(undefined);
    setChipPriority(undefined);
    setChipTaskType(undefined);
    setChipEffort(undefined);
    setActivePicker(null);
    setError(null);

    const frame = window.requestAnimationFrame(() => {
      inputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open, initialDoDate]);

  useModalFocusTrap(open, sheetRef, {
    onEscape: () => {
      if (activePicker) {
        setActivePicker(null);
        inputRef.current?.focus();
      } else {
        onClose();
      }
    },
    initialFocusRef: inputRef,
  });

  // Live parsed preview on every keystroke
  const parsed = useMemo(
    () =>
      parseQuickCapture(rawText, {
        localToday,
        projects: activeProjects,
        defaultToToday: chipDoDate === undefined,
      }),
    [rawText, localToday, activeProjects, chipDoDate],
  );

  // Detect active `@query` at end of input for fuzzy project autocomplete
  const mentionAutocomplete = useMemo(() => {
    const match = /(?:^|\s)@([^\s@]*)$/.exec(rawText);
    if (!match) return null;
    const q = (match[1] ?? "").toLowerCase();
    const candidates = activeProjects.filter((p) => {
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.code && p.code.toLowerCase().includes(q))
      );
    });
    if (candidates.length === 0) return null;
    return {
      query: match[1] ?? "",
      candidates: candidates.slice(0, 6),
    };
  }, [rawText, activeProjects]);

  const hasExplicitDoToken = useMemo(
    () => parsed.tokens.some((t) => t.kind === "doDate"),
    [parsed.tokens],
  );

  const effectiveDoDate = hasExplicitDoToken
    ? parsed.doDate
    : chipDoDate !== undefined
      ? chipDoDate
      : parsed.doDate;
  const effectiveDueDate = parsed.dueDate;
  const effectiveProjectId =
    parsed.projectId !== null
      ? parsed.projectId
      : chipProjectId !== undefined
        ? chipProjectId
        : null;
  const effectiveProject = useMemo(
    () =>
      effectiveProjectId !== null
        ? activeProjects.find((p) => p.id === effectiveProjectId) ?? null
        : null,
    [effectiveProjectId, activeProjects],
  );
  const effectivePriority = parsed.priority ?? chipPriority ?? null;
  const effectiveTaskType = parsed.taskType ?? chipTaskType ?? null;
  const effectiveEffort =
    parsed.effortMinutes !== null
      ? parsed.effortMinutes
      : chipEffort !== undefined
        ? chipEffort
        : null;
  const effectiveRecurrence = parsed.recurrence;
  const recurLabel = effectiveRecurrence
    ? formatRecurrenceSummary(
        effectiveRecurrence.interval,
        effectiveRecurrence.unit,
        effectiveRecurrence.days,
      )
    : null;

  const stripParsedTokens = (
    text: string,
    kind: "doDate" | "project" | "priority" | "taskType" | "effort",
  ): string => {
    const matching = parsed.tokens.filter((t) => t.kind === kind);
    if (matching.length === 0) return text;
    let next = text;
    for (const tok of matching) {
      const idx = next.indexOf(tok.raw);
      if (idx >= 0) {
        next = `${next.slice(0, idx)}${next.slice(idx + tok.raw.length)}`;
      }
    }
    return next.replace(/\s{2,}/g, " ").trim();
  };

  const applyChipDoDate = (nextDate: string | null) => {
    if (hasExplicitDoToken) {
      setRawText((prev) => stripParsedTokens(prev, "doDate"));
    }
    setChipDoDate(nextDate);
  };

  const applyChipProject = (nextProjId: number | null) => {
    if (parsed.projectId !== null) {
      setRawText((prev) => stripParsedTokens(prev, "project"));
    }
    setChipProjectId(nextProjId);
    setActivePicker(null);
  };

  const applyChipPriority = (nextPrio: TaskPriority) => {
    if (parsed.priority !== null) {
      setRawText((prev) => stripParsedTokens(prev, "priority"));
    }
    setChipPriority(nextPrio);
    setActivePicker(null);
  };

  const applyChipTaskType = (nextType: TaskType) => {
    if (parsed.taskType !== null) {
      setRawText((prev) => stripParsedTokens(prev, "taskType"));
    }
    setChipTaskType(nextType);
    setActivePicker(null);
  };

  const applyChipEffort = (nextEffort: number | null) => {
    if (parsed.effortMinutes !== null) {
      setRawText((prev) => stripParsedTokens(prev, "effort"));
    }
    setChipEffort(nextEffort);
    setActivePicker(null);
  };

  const insertProjectMention = (proj: TaskProjectSummaryRecord) => {
    const token = proj.code
      ? `@${proj.code}`
      : proj.name.includes(" ")
        ? `@"${proj.name}"`
        : `@${proj.name}`;
    const next = rawText.replace(/(?:^|\s)@([^\s@]*)$/, (m) =>
      m.startsWith(" ") ? ` ${token} ` : `${token} `,
    );
    setRawText(next);
    setChipProjectId(undefined);
    inputRef.current?.focus();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const cleanTitle = parsed.title.trim();
    if (!cleanTitle) {
      setError("Add a task title.");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const overrides: Partial<CreateTaskRequest> = {};
      if (!hasExplicitDoToken && chipDoDate !== undefined) {
        overrides.doDate = chipDoDate;
      }
      if (parsed.projectId === null && chipProjectId !== undefined) {
        overrides.projectId = chipProjectId;
      }
      if (parsed.priority === null && chipPriority !== undefined) {
        overrides.priority = chipPriority;
      }
      if (parsed.taskType === null && chipTaskType !== undefined) {
        overrides.taskType = chipTaskType;
      }
      if (parsed.effortMinutes === null && chipEffort !== undefined) {
        overrides.effortMinutes = chipEffort;
      }

      await onSubmit(rawText, overrides);
      setRawText("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save task.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {open && (
        <div
          className="dc-qc-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onClose();
          }}
        >
          <div
            ref={sheetRef}
            className="dc-qc-popover"
            role="dialog"
            aria-modal="true"
            aria-label="Quick capture task"
            data-testid="quick-capture-popover"
          >
            <form onSubmit={(e) => void handleSubmit(e)}>
              <div className="dc-qc-input-row">
                <input
                  ref={inputRef}
                  type="text"
                  className="dc-input dc-qc-input"
                  placeholder="Task title  @Project !high #study ~30m due:fri every day"
                  aria-label="Quick capture task input"
                  value={rawText}
                  disabled={submitting}
                  onChange={(e) => {
                    setRawText(e.target.value);
                    if (error) setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (
                      e.key === "Tab" &&
                      mentionAutocomplete &&
                      mentionAutocomplete.candidates.length > 0
                    ) {
                      e.preventDefault();
                      insertProjectMention(mentionAutocomplete.candidates[0]!);
                    }
                  }}
                  data-testid="quick-capture-input"
                />
                <button
                  type="submit"
                  className="dc-btn dc-btn-primary dc-btn-sm"
                  disabled={readOnly || submitting || !parsed.title.trim()}
                  data-testid="quick-capture-submit"
                >
                  {submitting ? "Adding…" : "Add"}
                </button>
              </div>

              {mentionAutocomplete && (
                <div
                  className="dc-qc-autocomplete"
                  role="listbox"
                  aria-label="Project suggestions"
                  data-testid="quick-capture-autocomplete"
                >
                  {mentionAutocomplete.candidates.map((proj) => (
                    <button
                      key={proj.id}
                      type="button"
                      role="option"
                      className="dc-qc-autocomplete-item"
                      onClick={() => insertProjectMention(proj)}
                    >
                      <span
                        className="dc-task-color-dot"
                        style={{ background: proj.colorHex || "#10b981" }}
                        aria-hidden="true"
                      />
                      {proj.code && (
                        <span className="dc-mono dc-qc-ac-code">
                          {proj.code}
                        </span>
                      )}
                      <span>{proj.name}</span>
                    </button>
                  ))}
                </div>
              )}

              <div
                className="dc-qc-preview-pills"
                aria-label="Parsed task preview"
                data-testid="quick-capture-preview-pills"
              >
                {effectiveDoDate ? (
                  <span
                    className="dc-task-pill is-accent-pill dc-mono"
                    data-testid="qc-pill-do-date"
                  >
                    Do: {formatTaskDateLabel(effectiveDoDate, localToday)}
                    <button
                      type="button"
                      className="dc-pill-x"
                      aria-label="Clear Do Date"
                      onClick={() => applyChipDoDate(null)}
                    >
                      ×
                    </button>
                  </span>
                ) : (
                  <span
                    className="dc-task-pill is-muted dc-mono"
                    data-testid="qc-pill-unscheduled"
                  >
                    Unscheduled
                  </span>
                )}

                {effectiveDueDate && (
                  <span
                    className="dc-task-pill is-due-pill dc-mono"
                    data-testid="qc-pill-due-date"
                  >
                    Due: {formatTaskDateLabel(effectiveDueDate, localToday)}
                  </span>
                )}

                {effectiveProject && (
                  <span
                    className="dc-task-pill is-project"
                    data-testid="qc-pill-project"
                  >
                    <span
                      className="dc-task-color-dot"
                      style={{
                        background: effectiveProject.colorHex || "#10b981",
                      }}
                      aria-hidden="true"
                    />
                    <span>{effectiveProject.name}</span>
                  </span>
                )}

                {effectivePriority && effectivePriority !== "none" && (
                  <span
                    className={`dc-task-pill is-prio-${effectivePriority}`}
                    data-testid="qc-pill-priority"
                  >
                    !{TASK_PRIORITY_LABELS[effectivePriority]}
                  </span>
                )}

                {effectiveTaskType && (
                  <span
                    className={`dc-task-pill is-type-${effectiveTaskType}`}
                    data-testid="qc-pill-type"
                  >
                    #{TASK_TYPE_LABELS[effectiveTaskType]}
                  </span>
                )}

                {effectiveEffort && (
                  <span
                    className="dc-task-pill dc-mono is-muted"
                    data-testid="qc-pill-effort"
                  >
                    ~{formatEffortMinutes(effectiveEffort)}
                  </span>
                )}

                {recurLabel && (
                  <span
                    className="dc-task-pill is-recur"
                    data-testid="qc-pill-recurrence"
                  >
                    <Icon name="repeat" size={11} />
                    <span>{recurLabel}</span>
                  </span>
                )}
              </div>

              <div
                className="dc-qc-chips-row"
                data-testid="quick-capture-chips"
              >
                <button
                  type="button"
                  className={`dc-chip${effectiveDoDate === localToday ? " is-active" : ""}`}
                  onClick={() => applyChipDoDate(localToday)}
                  data-testid="qc-chip-today"
                >
                  Today
                </button>
                <button
                  type="button"
                  className={`dc-chip${effectiveDoDate === localTomorrow ? " is-active" : ""}`}
                  onClick={() => applyChipDoDate(localTomorrow)}
                  data-testid="qc-chip-tomorrow"
                >
                  Tomorrow
                </button>
                <button
                  type="button"
                  className={`dc-chip${effectiveDoDate === null ? " is-active" : ""}`}
                  onClick={() => applyChipDoDate(null)}
                  data-testid="qc-chip-clear-date"
                >
                  Clear Date
                </button>
                <button
                  type="button"
                  className={`dc-chip${activePicker === "project" || effectiveProject ? " is-active" : ""}`}
                  onClick={() =>
                    setActivePicker((p) => (p === "project" ? null : "project"))
                  }
                  data-testid="qc-chip-project"
                >
                  Project ▾
                </button>
                <button
                  type="button"
                  className={`dc-chip${activePicker === "priority" || (effectivePriority && effectivePriority !== "none") ? " is-active" : ""}`}
                  onClick={() =>
                    setActivePicker((p) =>
                      p === "priority" ? null : "priority",
                    )
                  }
                  data-testid="qc-chip-priority"
                >
                  Priority ▾
                </button>
                <button
                  type="button"
                  className={`dc-chip${activePicker === "type" || effectiveTaskType ? " is-active" : ""}`}
                  onClick={() =>
                    setActivePicker((p) => (p === "type" ? null : "type"))
                  }
                  data-testid="qc-chip-type"
                >
                  Type ▾
                </button>
                <button
                  type="button"
                  className={`dc-chip${activePicker === "effort" || effectiveEffort ? " is-active" : ""}`}
                  onClick={() =>
                    setActivePicker((p) => (p === "effort" ? null : "effort"))
                  }
                  data-testid="qc-chip-effort"
                >
                  Effort ▾
                </button>
              </div>

              {activePicker === "project" && (
                <div
                  className="dc-qc-picker-tray"
                  data-testid="qc-picker-project"
                >
                  <button
                    type="button"
                    className={`dc-chip${effectiveProjectId === null ? " is-active" : ""}`}
                    onClick={() => applyChipProject(null)}
                  >
                    No Project
                  </button>
                  {activeProjects.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className={`dc-chip${effectiveProjectId === p.id ? " is-active" : ""}`}
                      onClick={() => applyChipProject(p.id)}
                    >
                      <span
                        className="dc-task-color-dot"
                        style={{ background: p.colorHex || "#10b981" }}
                        aria-hidden="true"
                      />
                      <span>{p.code || p.name}</span>
                    </button>
                  ))}
                </div>
              )}

              {activePicker === "priority" && (
                <div
                  className="dc-qc-picker-tray"
                  data-testid="qc-picker-priority"
                >
                  {TASK_PRIORITIES.map((p) => (
                    <button
                      key={p}
                      type="button"
                      className={`dc-chip${effectivePriority === p ? " is-active" : ""}`}
                      onClick={() => applyChipPriority(p)}
                    >
                      {TASK_PRIORITY_LABELS[p]}
                    </button>
                  ))}
                </div>
              )}

              {activePicker === "type" && (
                <div
                  className="dc-qc-picker-tray"
                  data-testid="qc-picker-type"
                >
                  {TASK_TYPES.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={`dc-chip${effectiveTaskType === t ? " is-active" : ""}`}
                      onClick={() => applyChipTaskType(t)}
                    >
                      {TASK_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>
              )}

              {activePicker === "effort" && (
                <div
                  className="dc-qc-picker-tray"
                  data-testid="qc-picker-effort"
                >
                  <button
                    type="button"
                    className={`dc-chip${!effectiveEffort ? " is-active" : ""}`}
                    onClick={() => applyChipEffort(null)}
                  >
                    None
                  </button>
                  {EFFORT_OPTIONS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`dc-chip dc-mono${effectiveEffort === m ? " is-active" : ""}`}
                      onClick={() => applyChipEffort(m)}
                    >
                      {formatEffortMinutes(m)}
                    </button>
                  ))}
                </div>
              )}

              {readOnly && (
                <div className="dc-qc-readonly-note">
                  Demo Mode is read-only — switch to Live to save tasks.
                </div>
              )}

              {error && (
                <div className="dc-qc-error" role="alert">
                  {error}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      <button
        type="button"
        className={`dc-tasks-fab${open ? " is-open" : ""}`}
        aria-label={open ? "Close quick capture" : "Quick capture task"}
        aria-expanded={open}
        onClick={() => (open ? onClose() : onOpen())}
        data-testid="tasks-quick-capture-fab"
      >
        <Icon name={open ? "x" : "plus"} size={22} />
      </button>
    </>
  );
}
