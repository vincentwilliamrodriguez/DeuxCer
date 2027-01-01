import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import type {
  DataMode,
  TaskBatchRelayGenerateResponse,
  TaskBatchRelayOutputMode,
  TaskBatchRelayPreviewResponse,
  TaskImportBatchRecord,
  TaskProjectSummaryRecord,
  TaskType,
} from "../../../shared/types.js";
import {
  applyTaskBatchRelayApi,
  fetchTaskImportBatchesApi,
  generateTaskBatchRelayApi,
  previewTaskBatchRelayApi,
  undoTaskImportBatchApi,
} from "../../api/client.js";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap.js";
import {
  formatEffortMinutes,
  formatTaskDateLabel,
} from "../../utils/taskDates.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";

export interface TaskBatchImportModalProps {
  open: boolean;
  mode: DataMode;
  localToday: string;
  initialStartDate?: string | null;
  initialProjectId?: number | null;
  projects: TaskProjectSummaryRecord[];
  onClose: () => void;
  onMutated: () => void;
}

const EFFORT_BAR_MAX_MIN = 240;

export function TaskBatchImportModal({
  open,
  mode,
  localToday,
  initialStartDate = null,
  initialProjectId = null,
  projects,
  onClose,
  onMutated,
}: TaskBatchImportModalProps) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const isDemo = mode === "demo";

  const [modalTab, setModalTab] = useState<"relay" | "history">("relay");

  // Step 1 — Prompt Generation
  const [rawInput, setRawInput] = useState("");
  const [pacingRules, setPacingRules] = useState("");
  const [targetProjectId, setTargetProjectId] = useState("");
  const [startDate, setStartDate] = useState(localToday);
  const [hardDeadline, setHardDeadline] = useState("");
  const [defaultTaskType, setDefaultTaskType] = useState<TaskType>("study");
  const [outputMode, setOutputMode] =
    useState<TaskBatchRelayOutputMode>("flat");
  const [parentTaskTitle, setParentTaskTitle] = useState("");
  const [includeWorkload, setIncludeWorkload] = useState(true);

  const [datePicker, setDatePicker] = useState<{
    anchorEl: HTMLElement;
    field: "startDate" | "hardDeadline";
  } | null>(null);

  const [generated, setGenerated] =
    useState<TaskBatchRelayGenerateResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // Step 2 — JSON Validation, Preview & Tweaks
  const [rawJson, setRawJson] = useState("");
  const [preview, setPreview] = useState<TaskBatchRelayPreviewResponse | null>(
    null,
  );
  const [previewing, setPreviewing] = useState(false);
  const [dayShift, setDayShift] = useState(0);
  const [previewProjectId, setPreviewProjectId] = useState("");
  const [previewTaskType, setPreviewTaskType] = useState<TaskType>("study");
  const [uncheckedIndices, setUncheckedIndices] = useState<Set<number>>(
    () => new Set(),
  );

  // Apply & Undo History
  const [applying, setApplying] = useState(false);
  const [lastAppliedBatchId, setLastAppliedBatchId] = useState<string | null>(
    null,
  );
  const [batches, setBatches] = useState<TaskImportBatchRecord[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [undoBusyId, setUndoBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error" | "warning";
    message: string;
  } | null>(null);

  const loadBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const res = await fetchTaskImportBatchesApi({ limit: 20, mode });
      setBatches(res.batches);
    } catch {
      // Non-fatal on modal open
    } finally {
      setLoadingBatches(false);
    }
  }, [mode]);

  useEffect(() => {
    if (!open) return;
    const projStr = initialProjectId ? String(initialProjectId) : "";
    setModalTab("relay");
    setStartDate(initialStartDate || localToday);
    setTargetProjectId(projStr);
    setPreviewProjectId(projStr);
    setDatePicker(null);
    setCopiedPrompt(false);
    setFeedback(null);
    setLastAppliedBatchId(null);
    void loadBatches();
  }, [open, initialStartDate, initialProjectId, localToday, loadBatches]);

  useModalFocusTrap(open, modalRef, {
    enabled: open && !datePicker,
    onEscape: () => {
      if (document.querySelector(".dc-date-popover")) return;
      onClose();
    },
  });

  const projectOptions = useMemo(
    () => [
      { value: "", label: "No Project" },
      ...projects
        .filter((p) => p.status !== "archived")
        .map((p) => ({
          value: String(p.id),
          label: p.code ? `${p.code} · ${p.name}` : p.name,
          emoji: p.emoji || undefined,
          dotColor: !p.emoji ? p.colorHex || "#10b981" : undefined,
        })),
    ],
    [projects],
  );

  const typeOptions = useMemo(
    () =>
      TASK_TYPES.map((t) => ({
        value: t,
        label: TASK_TYPE_LABELS[t],
      })),
    [],
  );

  const handleGenerate = async () => {
    setGenerating(true);
    setFeedback(null);
    setCopiedPrompt(false);
    try {
      const res = await generateTaskBatchRelayApi({
        rawInput,
        pacingRules,
        startDate,
        hardDeadline: hardDeadline || null,
        targetProjectId: targetProjectId ? Number(targetProjectId) : null,
        defaultTaskType,
        outputMode,
        parentTaskTitle: parentTaskTitle.trim() || undefined,
        includeWorkload,
        mode,
      });
      setGenerated(res);
      setPreviewProjectId(targetProjectId);
      setPreviewTaskType(defaultTaskType);
    } catch (err) {
      setFeedback({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Could not generate prompt.",
      });
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyPrompt = async () => {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.promptText);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 2000);
    } catch {
      setFeedback({
        kind: "warning",
        message: "Select and copy the prompt text manually.",
      });
    }
  };

  const runPreview = useCallback(
    async (opts: {
      json: string;
      shift: number;
      projId: string;
      taskType: TaskType;
      resetUnchecked?: boolean;
    }) => {
      setPreviewing(true);
      setFeedback(null);
      setLastAppliedBatchId(null);
      try {
        const res = await previewTaskBatchRelayApi({
          rawJson: opts.json,
          defaultProjectId: opts.projId ? Number(opts.projId) : null,
          defaultTaskType: opts.taskType,
          dayShift: opts.shift,
          mode,
        });
        setPreview(res);
        if (opts.resetUnchecked) {
          setUncheckedIndices(new Set());
        }
        if (
          outputMode === "subtasks" &&
          !parentTaskTitle.trim() &&
          res.parentTitle
        ) {
          setParentTaskTitle(res.parentTitle);
        }
      } catch (err) {
        setFeedback({
          kind: "error",
          message:
            err instanceof Error ? err.message : "Could not validate JSON.",
        });
      } finally {
        setPreviewing(false);
      }
    },
    [mode, outputMode, parentTaskTitle],
  );

  const handleValidateClick = () => {
    setDayShift(0);
    const projToUse = previewProjectId || targetProjectId;
    const typeToUse = previewTaskType || defaultTaskType;
    setPreviewProjectId(projToUse);
    setPreviewTaskType(typeToUse);
    void runPreview({
      json: rawJson,
      shift: 0,
      projId: projToUse,
      taskType: typeToUse,
      resetUnchecked: true,
    });
  };

  const handleShiftChange = (nextShift: number) => {
    setDayShift(nextShift);
    if (!rawJson.trim()) return;
    void runPreview({
      json: rawJson,
      shift: nextShift,
      projId: previewProjectId,
      taskType: previewTaskType,
      resetUnchecked: false,
    });
  };

  const handlePreviewProjectChange = (nextProjId: string) => {
    setPreviewProjectId(nextProjId);
    if (!preview || !rawJson.trim()) return;
    void runPreview({
      json: rawJson,
      shift: dayShift,
      projId: nextProjId,
      taskType: previewTaskType,
      resetUnchecked: false,
    });
  };

  const handlePreviewTypeChange = (nextType: TaskType) => {
    setPreviewTaskType(nextType);
    if (!preview || !rawJson.trim()) return;
    void runPreview({
      json: rawJson,
      shift: dayShift,
      projId: previewProjectId,
      taskType: nextType,
      resetUnchecked: false,
    });
  };

  const toggleItemChecked = (idx: number) => {
    setUncheckedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const checkedItems = useMemo(() => {
    if (!preview?.valid) return [];
    return preview.items.filter((it) => !uncheckedIndices.has(it.index));
  }, [preview, uncheckedIndices]);

  const handleApply = async () => {
    if (isDemo || checkedItems.length === 0) return;
    setApplying(true);
    setFeedback(null);
    try {
      const resolvedParentTitle =
        outputMode === "subtasks"
          ? parentTaskTitle.trim() ||
            preview?.parentTitle ||
            "Imported Task Group"
          : undefined;
      const res = await applyTaskBatchRelayApi({
        items: checkedItems.map((it) => ({
          title: it.title,
          doDate: it.doDate,
          dueDate: it.dueDate,
          effortMinutes: it.effortMinutes,
          priority: it.priority,
          taskType: it.taskType,
          notes: it.notes,
        })),
        outputMode,
        targetProjectId: previewProjectId ? Number(previewProjectId) : null,
        parentTaskTitle: resolvedParentTitle,
        defaultTaskType: previewTaskType,
        label:
          outputMode === "subtasks" && resolvedParentTitle
            ? resolvedParentTitle
            : `${checkedItems.length} task${checkedItems.length === 1 ? "" : "s"}`,
        rawInputSummary: rawInput.trim().slice(0, 200),
      });
      setLastAppliedBatchId(res.batch.id);
      setFeedback({
        kind: "success",
        message: `Imported ${res.createdTaskCount} task${res.createdTaskCount === 1 ? "" : "s"}${outputMode === "subtasks" ? " under a new parent task" : ""}.`,
      });
      void loadBatches();
      onMutated();
    } catch (err) {
      setFeedback({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Could not import tasks.",
      });
    } finally {
      setApplying(false);
    }
  };

  const handleUndoBatch = async (batchId: string) => {
    if (isDemo) return;
    setUndoBusyId(batchId);
    setFeedback(null);
    try {
      const res = await undoTaskImportBatchApi(batchId);
      if (lastAppliedBatchId === batchId) {
        setLastAppliedBatchId(null);
      }
      setFeedback({
        kind: "success",
        message: `Undid batch — removed ${res.deletedTaskCount} task${res.deletedTaskCount === 1 ? "" : "s"}.`,
      });
      void loadBatches();
      onMutated();
    } catch (err) {
      setFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Could not undo batch.",
      });
    } finally {
      setUndoBusyId(null);
    }
  };

  if (!open) return null;

  const appliedBatchCount = batches.filter((b) => b.status === "applied").length;

  return (
    <div
      className="dc-modal-backdrop dc-relay-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal dc-relay-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-relay-modal-title"
        data-testid="task-batch-relay-modal"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-relay-modal-title" className="dc-modal-title">
              Batch Import Relay
            </h2>
            <p className="dc-modal-subtitle">
              Schedule playlists, syllabi, or checklists with any external AI.
            </p>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close batch import relay"
            onClick={onClose}
            data-testid="relay-close-btn"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-relay-tabs" role="tablist" aria-label="Relay views">
          <button
            type="button"
            role="tab"
            aria-selected={modalTab === "relay"}
            className={`dc-relay-tab${modalTab === "relay" ? " is-active" : ""}`}
            onClick={() => setModalTab("relay")}
            data-testid="relay-tab-prompt"
          >
            <Icon name="sparkles" size={13} />
            <span>Prompt &amp; Preview</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modalTab === "history"}
            className={`dc-relay-tab${modalTab === "history" ? " is-active" : ""}`}
            onClick={() => {
              setModalTab("history");
              void loadBatches();
            }}
            data-testid="relay-tab-history"
          >
            <Icon name="history" size={13} />
            <span>
              History &amp; Undo{appliedBatchCount > 0 ? ` (${appliedBatchCount})` : ""}
            </span>
          </button>
        </div>

        <div className="dc-modal-body dc-relay-body">
          {feedback && (
            <div
              className={`dc-alert is-${feedback.kind}`}
              role={feedback.kind === "error" ? "alert" : "status"}
              data-testid="relay-feedback"
            >
              <div className="dc-alert-content">
                <div className="dc-alert-body">{feedback.message}</div>
              </div>
              {feedback.kind === "success" && lastAppliedBatchId && !isDemo && (
                <div className="dc-alert-actions">
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={undoBusyId === lastAppliedBatchId}
                    onClick={() => void handleUndoBatch(lastAppliedBatchId)}
                    data-testid="relay-undo-last-btn"
                  >
                    <Icon name="undo" size={13} />
                    Undo Last Batch
                  </button>
                </div>
              )}
            </div>
          )}

          {modalTab === "relay" ? (
            <>
              {/* Step 1 — Raw Items, Pacing & Prompt Generation */}
              <section className="dc-relay-section">
                <div className="dc-relay-step-head">
                  <span className="dc-relay-step-num dc-mono">1</span>
                  <h3 className="dc-relay-step-title">Items &amp; pacing</h3>
                </div>

                <label className="dc-field">
                  <span className="dc-field-label">Raw items &amp; durations</span>
                  <textarea
                    className="dc-input dc-textarea dc-mono"
                    rows={4}
                    placeholder={
                      "Ep 1: Intro & Setup (18m)\nEp 2: Core Concepts (42m)\nCh 3: Practice Problems (pp. 45–68)"
                    }
                    value={rawInput}
                    onChange={(e) => setRawInput(e.target.value)}
                    data-testid="relay-raw-input"
                  />
                </label>

                <label className="dc-field">
                  <span className="dc-field-label">Pacing rules</span>
                  <textarea
                    className="dc-input dc-textarea"
                    rows={2}
                    placeholder="~1h Tue & Thu, 2h Wed & Fri; skip Sundays"
                    value={pacingRules}
                    onChange={(e) => setPacingRules(e.target.value)}
                    data-testid="relay-pacing-input"
                  />
                </label>

                <div className="dc-relay-config-grid">
                  <div className="dc-field">
                    <span className="dc-field-label">Project</span>
                    <DropdownSelect
                      value={targetProjectId}
                      options={projectOptions}
                      ariaLabel="Target project"
                      fullWidth
                      preferDirection="down"
                      searchable
                      onChange={setTargetProjectId}
                      testId="relay-target-project"
                    />
                  </div>

                  <div className="dc-field">
                    <span className="dc-field-label">Task type</span>
                    <DropdownSelect
                      value={defaultTaskType}
                      options={typeOptions}
                      ariaLabel="Default task type"
                      fullWidth
                      preferDirection="down"
                      onChange={(v) => setDefaultTaskType(v as TaskType)}
                      testId="relay-default-type"
                    />
                  </div>

                  <div className="dc-field">
                    <span className="dc-field-label">Start date</span>
                    <button
                      type="button"
                      className="dc-input dc-mono dc-drawer-date-btn"
                      onClick={(e) => {
                        const btn = e.currentTarget;
                        setDatePicker((prev) =>
                          prev?.field === "startDate"
                            ? null
                            : { anchorEl: btn, field: "startDate" },
                        );
                      }}
                      data-testid="relay-start-date-btn"
                    >
                      <span>{formatTaskDateLabel(startDate, localToday) || startDate}</span>
                      <Icon name="calendar" size={13} />
                    </button>
                  </div>

                  <div className="dc-field">
                    <span className="dc-field-label">Deadline (optional)</span>
                    <button
                      type="button"
                      className={`dc-input dc-mono dc-drawer-date-btn${!hardDeadline ? " is-empty" : ""}`}
                      onClick={(e) => {
                        const btn = e.currentTarget;
                        setDatePicker((prev) =>
                          prev?.field === "hardDeadline"
                            ? null
                            : { anchorEl: btn, field: "hardDeadline" },
                        );
                      }}
                      data-testid="relay-deadline-btn"
                    >
                      <span>
                        {hardDeadline
                          ? formatTaskDateLabel(hardDeadline, localToday) ||
                            hardDeadline
                          : "None"}
                      </span>
                      <Icon name="calendar" size={13} />
                    </button>
                  </div>
                </div>

                <div className="dc-relay-options-row">
                  <div
                    className="dc-segmented dc-relay-output-toggle"
                    role="group"
                    aria-label="Output mode"
                  >
                    <button
                      type="button"
                      className={`dc-segmented-btn${outputMode === "flat" ? " is-active" : ""}`}
                      aria-pressed={outputMode === "flat"}
                      onClick={() => setOutputMode("flat")}
                      data-testid="relay-mode-flat"
                    >
                      Flat
                    </button>
                    <button
                      type="button"
                      className={`dc-segmented-btn${outputMode === "subtasks" ? " is-active" : ""}`}
                      aria-pressed={outputMode === "subtasks"}
                      onClick={() => setOutputMode("subtasks")}
                      data-testid="relay-mode-subtasks"
                    >
                      Subtasks
                    </button>
                  </div>

                  <label className="dc-checkbox-label dc-relay-workload-toggle">
                    <input
                      type="checkbox"
                      checked={includeWorkload}
                      onChange={(e) => setIncludeWorkload(e.target.checked)}
                      data-testid="relay-include-workload"
                    />
                    <span>Include existing workload</span>
                  </label>
                </div>

                {outputMode === "subtasks" && (
                  <label className="dc-field">
                    <span className="dc-field-label">
                      New parent task title (optional)
                    </span>
                    <input
                      type="text"
                      className="dc-input"
                      placeholder="Leave blank to let AI suggest a title"
                      value={parentTaskTitle}
                      onChange={(e) => setParentTaskTitle(e.target.value)}
                      data-testid="relay-parent-title-input"
                    />
                  </label>
                )}

                <div className="dc-relay-action-row">
                  <button
                    type="button"
                    className="dc-btn dc-btn-primary dc-btn-sm"
                    disabled={generating || !rawInput.trim()}
                    onClick={() => void handleGenerate()}
                    data-testid="relay-generate-btn"
                  >
                    <Icon name="sparkles" size={13} />
                    <span>{generating ? "Generating…" : "Generate Prompt"}</span>
                  </button>
                  {generated && (
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      onClick={() => void handleCopyPrompt()}
                      data-testid="relay-copy-btn"
                    >
                      <Icon name={copiedPrompt ? "check" : "copy"} size={13} />
                      <span>{copiedPrompt ? "Copied" : "Copy Prompt"}</span>
                    </button>
                  )}
                </div>

                {generated && (
                  <div className="dc-relay-prompt-box">
                    <div
                      className="dc-relay-meta-strip dc-mono"
                      data-testid="relay-prompt-meta"
                    >
                      <span>~{generated.estimatedTokens.toLocaleString()} est. tokens</span>
                      <span>{generated.calendarDays}d calendar</span>
                      {includeWorkload && (
                        <span>
                          {generated.workloadDaysIncluded} busy{" "}
                          {generated.workloadDaysIncluded === 1 ? "day" : "days"}
                        </span>
                      )}
                    </div>
                    <textarea
                      readOnly
                      className="dc-input dc-textarea dc-mono dc-relay-prompt-out"
                      rows={6}
                      value={generated.promptText}
                      data-testid="relay-prompt-output"
                    />
                  </div>
                )}
              </section>

              {/* Step 2 — Paste AI JSON & Day-by-Day Preview */}
              <section className="dc-relay-section">
                <div className="dc-relay-step-head">
                  <span className="dc-relay-step-num dc-mono">2</span>
                  <h3 className="dc-relay-step-title">Paste JSON &amp; preview</h3>
                </div>

                <textarea
                  className="dc-input dc-textarea dc-mono"
                  rows={4}
                  placeholder={'Paste AI JSON output here (```json fences allowed)'}
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  data-testid="relay-json-input"
                />

                <div className="dc-relay-action-row">
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={previewing || !rawJson.trim()}
                    onClick={handleValidateClick}
                    data-testid="relay-preview-btn"
                  >
                    <Icon name="checkCircle" size={13} />
                    <span>
                      {previewing ? "Validating…" : "Validate & Preview"}
                    </span>
                  </button>
                </div>

                {preview && !preview.valid && (
                  <div
                    className="dc-alert is-error"
                    role="alert"
                    data-testid="relay-preview-errors"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-title">Invalid JSON schedule</div>
                      <ul className="dc-relay-error-list">
                        {preview.errors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                {preview && preview.warnings.length > 0 && (
                  <div className="dc-alert is-warning" role="status">
                    <div className="dc-alert-content">
                      <ul className="dc-relay-error-list">
                        {preview.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}

                {preview && preview.valid && (
                  <div
                    className="dc-relay-preview"
                    data-testid="relay-schedule-preview"
                  >
                    <div className="dc-relay-tweak-bar">
                      <div className="dc-relay-shift-group">
                        <span className="dc-field-label">Shift</span>
                        <button
                          type="button"
                          className="dc-icon-btn dc-relay-shift-btn"
                          aria-label="Shift dates earlier by 1 day"
                          onClick={() => handleShiftChange(dayShift - 1)}
                          data-testid="relay-shift-minus"
                        >
                          <Icon name="chevronLeft" size={13} />
                        </button>
                        <button
                          type="button"
                          className="dc-chip dc-mono"
                          title="Reset date shift"
                          onClick={() => handleShiftChange(0)}
                          data-testid="relay-shift-reset"
                        >
                          {dayShift === 0
                            ? "0d"
                            : dayShift > 0
                              ? `+${dayShift}d`
                              : `${dayShift}d`}
                        </button>
                        <button
                          type="button"
                          className="dc-icon-btn dc-relay-shift-btn"
                          aria-label="Shift dates later by 1 day"
                          onClick={() => handleShiftChange(dayShift + 1)}
                          data-testid="relay-shift-plus"
                        >
                          <Icon name="chevronRight" size={13} />
                        </button>
                      </div>

                      <div className="dc-relay-tweak-selects">
                        <DropdownSelect
                          value={previewProjectId}
                          options={projectOptions}
                          ariaLabel="Override target project"
                          preferDirection="down"
                          searchable
                          onChange={handlePreviewProjectChange}
                          testId="relay-preview-project"
                        />
                        <DropdownSelect
                          value={previewTaskType}
                          options={typeOptions}
                          ariaLabel="Override default task type"
                          preferDirection="down"
                          onChange={(v) => handlePreviewTypeChange(v as TaskType)}
                          testId="relay-preview-type"
                        />
                      </div>
                    </div>

                    <div className="dc-relay-meta-strip dc-mono">
                      <span>
                        {checkedItems.length}/{preview.items.length} selected
                      </span>
                      <span>
                        ~
                        {formatEffortMinutes(
                          checkedItems.reduce(
                            (s, it) => s + (it.effortMinutes ?? 0),
                            0,
                          ),
                        ) || "0m"}{" "}
                        total
                      </span>
                      {outputMode === "subtasks" && (
                        <span>
                          Parent:{" "}
                          {parentTaskTitle.trim() ||
                            preview.parentTitle ||
                            "Imported Task Group"}
                        </span>
                      )}
                    </div>

                    <div className="dc-relay-days-list">
                      {preview.byDate.map((bucket) => {
                        const key = bucket.date ?? "unscheduled";
                        const checkedBucketEffort = bucket.items
                          .filter((it) => !uncheckedIndices.has(it.index))
                          .reduce((s, it) => s + (it.effortMinutes ?? 0), 0);
                        const combined =
                          bucket.existingEffortMinutes + checkedBucketEffort;
                        const existingPct = Math.min(
                          100,
                          (bucket.existingEffortMinutes / EFFORT_BAR_MAX_MIN) *
                            100,
                        );
                        const proposedPct = Math.min(
                          100 - existingPct,
                          (checkedBucketEffort / EFFORT_BAR_MAX_MIN) * 100,
                        );
                        const barTone =
                          combined > 240
                            ? " is-overloaded"
                            : combined > 180
                              ? " is-heavy"
                              : "";
                        return (
                          <div
                            key={key}
                            className="dc-relay-day-card"
                            data-testid={`relay-day-card-${key}`}
                          >
                            <div className="dc-relay-day-head">
                              <div className="dc-relay-day-title">
                                {bucket.date ? (
                                  <>
                                    <span className="dc-mono">
                                      {formatTaskDateLabel(
                                        bucket.date,
                                        localToday,
                                      ) || bucket.date}
                                    </span>
                                    <span className="dc-relay-day-weekday">
                                      {bucket.weekday}
                                    </span>
                                  </>
                                ) : (
                                  <span>Unscheduled</span>
                                )}
                              </div>
                              <span className="dc-relay-day-effort dc-mono">
                                {bucket.existingEffortMinutes > 0
                                  ? `${bucket.existingEffortMinutes}m + `
                                  : ""}
                                {checkedBucketEffort}m
                              </span>
                            </div>

                            {bucket.date && (
                              <div
                                className={`dc-relay-effort-bar${barTone}`}
                                role="img"
                                aria-label={`Scheduled workload ${combined} minutes`}
                              >
                                {existingPct > 0 && (
                                  <div
                                    className="dc-relay-effort-existing"
                                    style={{ width: `${existingPct}%` }}
                                  />
                                )}
                                {proposedPct > 0 && (
                                  <div
                                    className="dc-relay-effort-proposed"
                                    style={{ width: `${proposedPct}%` }}
                                  />
                                )}
                              </div>
                            )}

                            <div className="dc-relay-day-items">
                              {bucket.items.map((item) => {
                                const checked = !uncheckedIndices.has(
                                  item.index,
                                );
                                const stars =
                                  TASK_PRIORITY_ASTERISKS[item.priority];
                                return (
                                  <label
                                    key={item.index}
                                    className={`dc-relay-item-row${checked ? "" : " is-unchecked"}`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={() =>
                                        toggleItemChecked(item.index)
                                      }
                                      data-testid={`relay-item-check-${item.index}`}
                                    />
                                    <div className="dc-relay-item-main">
                                      <div className="dc-relay-item-title-line">
                                        <span className="dc-relay-item-title">
                                          {item.title}
                                        </span>
                                        {stars && (
                                          <span
                                            className={`dc-prio-stars is-prio-${item.priority}`}
                                            title={
                                              TASK_PRIORITY_LABELS[
                                                item.priority
                                              ]
                                            }
                                          >
                                            {stars}
                                          </span>
                                        )}
                                      </div>
                                      <div className="dc-relay-item-meta dc-mono">
                                        <span>
                                          {TASK_TYPE_LABELS[item.taskType]}
                                        </span>
                                        {item.effortMinutes && (
                                          <span>
                                            ~
                                            {formatEffortMinutes(
                                              item.effortMinutes,
                                            )}
                                          </span>
                                        )}
                                        {item.dueDate && (
                                          <span>
                                            Due{" "}
                                            {formatTaskDateLabel(
                                              item.dueDate,
                                              localToday,
                                            )}
                                          </span>
                                        )}
                                      </div>
                                      {item.notes && (
                                        <div className="dc-relay-item-notes">
                                          {item.notes}
                                        </div>
                                      )}
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="dc-relay-apply-bar">
                      {isDemo && (
                        <span className="dc-tasks-count-meta">
                          Switch to Live mode to import tasks.
                        </span>
                      )}
                      <button
                        type="button"
                        className="dc-btn dc-btn-primary dc-btn-sm"
                        disabled={
                          isDemo || applying || checkedItems.length === 0
                        }
                        onClick={() => void handleApply()}
                        data-testid="relay-apply-btn"
                      >
                        <Icon name="plus" size={13} />
                        <span>
                          {applying
                            ? "Importing…"
                            : `Import ${checkedItems.length} ${checkedItems.length === 1 ? "Task" : "Tasks"}`}
                        </span>
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          ) : (
            <section
              className="dc-relay-history"
              data-testid="relay-history-list"
            >
              {loadingBatches ? (
                <div className="dc-tasks-count-meta">Loading batches…</div>
              ) : batches.length === 0 ? (
                <div className="dc-tasks-empty">
                  <Icon name="history" size={20} />
                  <div className="dc-tasks-empty-title">No import batches yet</div>
                </div>
              ) : (
                batches.map((b) => (
                  <div
                    key={b.id}
                    className={`dc-relay-history-row${b.status === "undone" ? " is-undone" : ""}`}
                    data-testid={`relay-history-row-${b.id}`}
                  >
                    <div className="dc-relay-history-main">
                      <div className="dc-relay-history-title">
                        <span>{b.label || "Batch import"}</span>
                        {b.source === "notion" && (
                          <span className="dc-relay-status-pill dc-mono is-notion">
                            Notion
                          </span>
                        )}
                        <span
                          className={`dc-relay-status-pill dc-mono${b.status === "undone" ? " is-undone" : ""}`}
                        >
                          {b.status}
                        </span>
                      </div>
                      <div className="dc-relay-history-meta dc-mono">
                        <span>
                          {b.createdTaskCount} task
                          {b.createdTaskCount === 1 ? "" : "s"}
                        </span>
                        <span>
                          {new Date(b.createdAt).toLocaleString()}
                        </span>
                      </div>
                    </div>
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-sm"
                      disabled={
                        isDemo ||
                        b.status === "undone" ||
                        undoBusyId === b.id
                      }
                      onClick={() => void handleUndoBatch(b.id)}
                      data-testid={`relay-undo-batch-${b.id}`}
                    >
                      <Icon name="undo" size={13} />
                      <span>Undo Batch</span>
                    </button>
                  </div>
                ))
              )}
            </section>
          )}
        </div>

        <TaskDatePopover
          anchorEl={datePicker?.anchorEl ?? null}
          value={
            datePicker?.field === "hardDeadline"
              ? hardDeadline || null
              : startDate
          }
          localToday={localToday}
          label={
            datePicker?.field === "hardDeadline" ? "Deadline" : "Start date"
          }
          onSelect={(iso) => {
            if (!datePicker) return;
            if (datePicker.field === "hardDeadline") {
              setHardDeadline(iso ?? "");
            } else if (iso) {
              setStartDate(iso);
            }
          }}
          onClose={() => setDatePicker(null)}
        />
      </div>
    </div>
  );
}
