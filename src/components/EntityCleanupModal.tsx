import { useCallback, useEffect, useRef, useState } from "react";
import { CLEANUP_BATCH_LIMIT_OPTIONS } from "../../shared/constants.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import type {
  CleanupBatchLimit,
  CleanupBatchRecord,
  CleanupDiffItem,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupProposedAction,
  CleanupRelayBatchResponse,
  CleanupRelayPreviewResponse,
  DataMode,
} from "../../shared/types.js";
import {
  applyCleanupRelayPlan,
  fetchCleanupBatches,
  fetchCleanupRelayBatch,
  previewCleanupRelayPlan,
  undoCleanupBatchApi,
} from "../api/client.js";
import { Icon } from "./Icon.js";

export interface EntityCleanupModalProps {
  open: boolean;
  mode: DataMode;
  onClose: () => void;
  onAppliedOrUndone: () => void;
}

const TIER_OPTIONS: Array<{
  key: CleanupPriorityTier;
  label: string;
  countKey: keyof CleanupRelayBatchResponse["tierCounts"];
}> = [
  { key: "all_unreviewed", label: "All Unreviewed", countKey: "allUnreviewed" },
  { key: "high", label: "High (10+)", countKey: "high" },
  { key: "medium", label: "Medium (5–9)", countKey: "medium" },
  { key: "low", label: "Low (2–4)", countKey: "low" },
  { key: "singletons", label: "Singletons (1)", countKey: "singletons" },
];

function diffItemToAction(item: CleanupDiffItem): CleanupProposedAction {
  return {
    action: item.action,
    entityId: item.entityId,
    targetEntityId: item.targetEntityId,
    targetName: item.targetName,
    newType: item.newType,
    confidence: item.confidence,
    reason: item.reason,
  };
}

export function EntityCleanupModal({
  open,
  mode,
  onClose,
  onAppliedOrUndone,
}: EntityCleanupModalProps) {
  const [modalTab, setModalTab] = useState<"relay" | "history">("relay");
  const [priorityTier, setPriorityTier] =
    useState<CleanupPriorityTier>("all_unreviewed");
  const [privacyMode, setPrivacyMode] =
    useState<CleanupPrivacyMode>("names_only");
  const [batchLimit, setBatchLimit] = useState<CleanupBatchLimit>(40);

  const [batch, setBatch] = useState<CleanupRelayBatchResponse | null>(null);
  const [loadingBatch, setLoadingBatch] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [rawJson, setRawJson] = useState("");
  const [preview, setPreview] = useState<CleanupRelayPreviewResponse | null>(
    null,
  );
  const [previewing, setPreviewing] = useState(false);
  const [approvedKeys, setApprovedKeys] = useState<Set<string>>(new Set());
  const [highExpanded, setHighExpanded] = useState(false);

  const [applying, setApplying] = useState(false);
  const [batches, setBatches] = useState<CleanupBatchRecord[]>([]);
  const [loadingBatches, setLoadingBatches] = useState(false);
  const [undoBusyId, setUndoBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    kind: "success" | "error" | "warning";
    message: string;
  } | null>(null);

  const isDemo = mode === "demo";

  const loadBatch = useCallback(
    async (preserveFeedback = false) => {
      setLoadingBatch(true);
      if (!preserveFeedback) setFeedback(null);
      try {
        const data = await fetchCleanupRelayBatch({
          priorityTier,
          privacyMode,
          limit: batchLimit,
          mode,
        });
        setBatch(data);
      } catch (err) {
        setFeedback({
          kind: "error",
          message:
            err instanceof Error
              ? err.message
              : "Failed to build cleanup relay batch.",
        });
      } finally {
        setLoadingBatch(false);
      }
    },
    [priorityTier, privacyMode, batchLimit, mode],
  );

  const loadBatches = useCallback(async () => {
    setLoadingBatches(true);
    try {
      const res = await fetchCleanupBatches(20, mode);
      setBatches(res.batches);
    } catch (err) {
      setBatches([]);
      setFeedback({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to load cleanup batch history.",
      });
    } finally {
      setLoadingBatches(false);
    }
  }, [mode]);

  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setRawJson("");
    setApprovedKeys(new Set());
    setFeedback(null);
  }, [open, mode]);

  useEffect(() => {
    if (!open) return;
    void loadBatch();
    void loadBatches();
  }, [open, loadBatch, loadBatches]);

  const modalRef = useRef<HTMLDivElement | null>(null);
  const [confirmCloseDirty, setConfirmCloseDirty] = useState(false);

  const requestClose = () => {
    if (applying || undoBusyId !== null) return;
    if (rawJson.trim() && !confirmCloseDirty) {
      setConfirmCloseDirty(true);
      return;
    }
    setConfirmCloseDirty(false);
    onClose();
  };

  useModalFocusTrap(open, modalRef, {
    onEscape: requestClose,
  });

  if (!open) return null;

  async function handleCopyPrompt() {
    if (!batch?.promptText) return;
    try {
      await navigator.clipboard.writeText(batch.promptText);
      setCopiedPrompt(true);
      window.setTimeout(() => setCopiedPrompt(false), 1800);
    } catch {
      setFeedback({
        kind: "warning",
        message: "Clipboard unavailable — select and copy from the prompt box below.",
      });
    }
  }

  async function handlePreview() {
    setPreviewing(true);
    setFeedback(null);
    try {
      const res = await previewCleanupRelayPlan(rawJson, mode);
      setPreview(res);
      const defaults = new Set<string>();
      for (const item of res.highConfidence) {
        if (item.defaultApproved) defaults.add(item.actionKey);
      }
      setApprovedKeys(defaults);
      setHighExpanded(false);
    } catch (err) {
      setFeedback({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to validate cleanup JSON.",
      });
    } finally {
      setPreviewing(false);
    }
  }

  function toggleActionKey(key: string) {
    setApprovedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function setAllHighApproved(approve: boolean) {
    if (!preview) return;
    setApprovedKeys((prev) => {
      const next = new Set(prev);
      for (const item of preview.highConfidence) {
        if (approve) next.add(item.actionKey);
        else next.delete(item.actionKey);
      }
      return next;
    });
  }

  async function handleApplySelected() {
    if (!preview || isDemo) return;
    const allItems = [...preview.highConfidence, ...preview.mediumLowConfidence];
    const selected = allItems
      .filter((item) => approvedKeys.has(item.actionKey))
      .map(diffItemToAction);

    if (selected.length === 0) {
      setFeedback({
        kind: "warning",
        message: "Select at least one cleanup action to apply.",
      });
      return;
    }

    setApplying(true);
    setFeedback(null);
    try {
      const res = await applyCleanupRelayPlan({
        rawJson,
        approvedActions: selected,
        priorityTier,
        privacyMode,
        relayMode: "relay",
      });
      const c = res.appliedCounts;
      setFeedback({
        kind: "success",
        message: `Applied cleanup batch: ${c.merges} merged · ${c.retypes} retyped · ${c.blocklists} blocklisted · ${c.keeps} marked reviewed. Full undo available in Batch History.`,
      });
      setPreview(null);
      setRawJson("");
      setApprovedKeys(new Set());
      onAppliedOrUndone();
      await loadBatch(true);
      await loadBatches();
    } catch (err) {
      setFeedback({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to apply cleanup plan.",
      });
    } finally {
      setApplying(false);
    }
  }

  async function handleBlocklistLocalNoise() {
    if (isDemo || !batch || batch.localNoiseFiltered.length === 0) return;
    setApplying(true);
    setFeedback(null);
    try {
      const actions: CleanupProposedAction[] = batch.localNoiseFiltered.map((n) => ({
        action: "blocklist",
        entityId: n.entityId,
        confidence: "high",
        reason: `Local noise pre-filter: ${n.reason}`,
      }));
      const res = await applyCleanupRelayPlan({
        rawJson: JSON.stringify({ actions }),
        approvedActions: actions,
        priorityTier,
        privacyMode,
        relayMode: "relay",
      });
      setFeedback({
        kind: "success",
        message: `Blocklisted ${res.appliedCounts.blocklists} locally-flagged noise term(s). Undo available in Batch History.`,
      });
      onAppliedOrUndone();
      await loadBatch(true);
      await loadBatches();
    } catch (err) {
      setFeedback({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to blocklist local noise.",
      });
    } finally {
      setApplying(false);
    }
  }

  async function handleUndoBatch(batchId: string) {
    if (isDemo) return;
    setUndoBusyId(batchId);
    setFeedback(null);
    try {
      const res = await undoCleanupBatchApi(batchId);
      setFeedback({
        kind: "success",
        message: `Batch undone: restored ${res.restoredEntities} entities, ${res.restoredMentions} mentions, and removed ${res.removedBlocklistTerms} blocklist term(s).`,
      });
      onAppliedOrUndone();
      await loadBatch(true);
      await loadBatches();
    } catch (err) {
      setFeedback({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to undo batch.",
      });
    } finally {
      setUndoBusyId(null);
    }
  }

  const allPreviewItems = preview
    ? [...preview.highConfidence, ...preview.mediumLowConfidence]
    : [];
  const selectedCount = allPreviewItems.filter((item) =>
    approvedKeys.has(item.actionKey),
  ).length;
  const highApprovedCount = preview
    ? preview.highConfidence.filter((i) => approvedKeys.has(i.actionKey)).length
    : 0;

  return (
    <div
      className="dc-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal dc-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-cleanup-modal-title"
        data-testid="entity-cleanup-modal"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-cleanup-modal-title" className="dc-modal-title">
              Entity Cleanup Prompt Relay
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close cleanup relay modal"
            onClick={onClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={modalTab === "relay"}
            className={`dc-tab-btn${modalTab === "relay" ? " is-active" : ""}`}
            onClick={() => setModalTab("relay")}
            data-testid="cleanup-tab-relay"
          >
            Prompt Relay &amp; Diff
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={modalTab === "history"}
            className={`dc-tab-btn${modalTab === "history" ? " is-active" : ""}`}
            onClick={() => setModalTab("history")}
            data-testid="cleanup-tab-history"
          >
            Batch History &amp; Undo ({batches.length})
          </button>
        </div>

        <div className="dc-modal-body">
          {confirmCloseDirty && (
            <div className="dc-alert is-warning" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">
                  Discard your unapplied pasted AI cleanup JSON?
                </div>
              </div>
              <div className="dc-alert-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-danger dc-btn-xs"
                  onClick={() => {
                    setConfirmCloseDirty(false);
                    onClose();
                  }}
                >
                  Discard &amp; Close
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-xs"
                  onClick={() => setConfirmCloseDirty(false)}
                >
                  Keep Editing
                </button>
              </div>
            </div>
          )}
          {feedback && (
            <div className={`dc-alert is-${feedback.kind}`} role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{feedback.message}</div>
              </div>
            </div>
          )}

          {modalTab === "relay" ? (
            <div className="dc-cleanup-layout">
              {/* Step 1: Priority Tier & Privacy Controls */}
              <section className="dc-cleanup-step">
                <div className="dc-cleanup-step-head">
                  <span className="dc-step-num">1</span>
                  <h3 className="dc-cleanup-step-title">
                    Select Priority Batch &amp; Privacy Level
                  </h3>
                </div>

                <div className="dc-cleanup-controls-row">
                  <div className="dc-control-block">
                    <span className="dc-field-label">Mention-Count Priority</span>
                    <div className="dc-chip-row">
                      {TIER_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          type="button"
                          className={`dc-chip${priorityTier === opt.key ? " is-active" : ""}`}
                          onClick={() => setPriorityTier(opt.key)}
                          data-testid={`cleanup-tier-${opt.key}`}
                        >
                          {opt.label}
                          {batch && (
                            <span className="dc-mono" style={{ opacity: 0.8 }}>
                              ({batch.tierCounts[opt.countKey]})
                            </span>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dc-control-block">
                    <span className="dc-field-label">
                      <Icon name="shield" size={12} /> Privacy Slider
                    </span>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Prompt relay privacy level"
                    >
                      <button
                        type="button"
                        className={`dc-segmented-btn is-accent${privacyMode === "names_only" ? " is-active" : ""}`}
                        onClick={() => setPrivacyMode("names_only")}
                        data-testid="cleanup-privacy-names"
                      >
                        Names + Counts Only
                      </button>
                      <button
                        type="button"
                        className={`dc-segmented-btn is-accent${privacyMode === "ambiguous_snippets" ? " is-active" : ""}`}
                        onClick={() => setPrivacyMode("ambiguous_snippets")}
                        data-testid="cleanup-privacy-snippets"
                      >
                        1 Snippet (Ambiguous)
                      </button>
                    </div>
                  </div>

                  <div className="dc-control-block">
                    <span className="dc-field-label">Batch Size</span>
                    <div
                      className="dc-segmented-group"
                      role="group"
                      aria-label="Cleanup relay batch size"
                      data-testid="cleanup-batch-size-group"
                    >
                      {CLEANUP_BATCH_LIMIT_OPTIONS.map((opt) => (
                        <button
                          key={String(opt)}
                          type="button"
                          className={`dc-segmented-btn is-accent${batchLimit === opt ? " is-active" : ""}`}
                          onClick={() => setBatchLimit(opt)}
                          data-testid={`cleanup-limit-${opt}`}
                        >
                          {opt === "all" ? "All" : opt}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                {batch && batch.batchEntityCount > 250 && (
                  <div
                    className="dc-alert is-warning"
                    role="alert"
                    data-testid="cleanup-large-batch-warning"
                  >
                    <div className="dc-alert-content">
                      <div className="dc-alert-body">
                        <strong>Large batch warning ({batch.batchEntityCount} entities):</strong>{" "}
                        Prompts over 250 entities may exceed external LLM output
                        token limits and return truncated or invalid JSON.
                        Smaller batches (40–150) are recommended for reliable
                        cleanup rounds.
                      </div>
                    </div>
                  </div>
                )}

                {!batch && loadingBatch ? (
                  <div className="dc-empty-compact">
                    Building pre-filtered batch…
                  </div>
                ) : batch ? (
                  <div
                    className="dc-cleanup-batch-summary"
                    style={{
                      opacity: loadingBatch ? 0.65 : 1,
                      transition: "opacity 120ms ease",
                    }}
                  >
                    <div className="dc-cleanup-stats-strip">
                      <span className="dc-badge dc-mono">
                        {batch.batchEntityCount} unreviewed in batch
                      </span>
                      <span className="dc-badge dc-mono">
                        {batch.clusters.length} look-alike cluster
                        {batch.clusters.length === 1 ? "" : "s"}
                      </span>
                      <span className="dc-badge dc-mono">
                        {batch.existingCanonicalsCount} reviewed canonicals
                      </span>
                      {batch.localNoiseFiltered.length > 0 && (
                        <>
                          <span className="dc-badge dc-badge-warning dc-mono">
                            {batch.localNoiseFiltered.length} local noise flagged
                          </span>
                          {!isDemo && (
                            <button
                              type="button"
                              className="dc-btn dc-btn-secondary dc-btn-xs"
                              disabled={applying}
                              onClick={() => void handleBlocklistLocalNoise()}
                              data-testid="cleanup-blocklist-noise-btn"
                            >
                              Blocklist Local Noise ({batch.localNoiseFiltered.length})
                            </button>
                          )}
                        </>
                      )}
                    </div>

                    {batch.clusters.length > 0 && (
                      <div className="dc-cluster-preview">
                        {batch.clusters.slice(0, 6).map((c) => (
                          <div key={c.clusterId} className="dc-cluster-card">
                            <span className="dc-cluster-reason">{c.reason}</span>
                            <div className="dc-cluster-members">
                              {c.existingCanonicalMatches.map((m) => (
                                <span
                                  key={`canon-${m.entityId}`}
                                  className="dc-badge dc-badge-accent"
                                >
                                  ★ {m.canonicalName} ({m.mentionCount})
                                </span>
                              ))}
                              {c.candidates.map((cand) => (
                                <span
                                  key={`cand-${cand.entityId}`}
                                  className="dc-badge"
                                >
                                  #{cand.entityId} {cand.canonicalName} (
                                  {cand.mentionCount})
                                </span>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="dc-prompt-box-wrap">
                      <div className="dc-prompt-box-bar">
                        <span className="dc-muted-sm">
                          Copy this prompt into ChatGPT, Claude, or Gemini:
                        </span>
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-sm"
                          onClick={() => void handleCopyPrompt()}
                          data-testid="cleanup-copy-prompt-btn"
                        >
                          <Icon name={copiedPrompt ? "check" : "copy"} size={13} />
                          {copiedPrompt ? "Copied!" : "Copy Prompt"}
                        </button>
                      </div>
                      <textarea
                        className="dc-textarea dc-mono"
                        rows={7}
                        readOnly
                        value={batch.promptText}
                        aria-label="Generated entity cleanup prompt"
                        data-testid="cleanup-prompt-text"
                      />
                    </div>
                  </div>
                ) : null}
              </section>

              {/* Step 2: Paste AI JSON Response */}
              <section className="dc-cleanup-step">
                <div className="dc-cleanup-step-head">
                  <span className="dc-step-num">2</span>
                  <h3 className="dc-cleanup-step-title">
                    Paste AI JSON Cleanup Plan
                  </h3>
                </div>
                <textarea
                  className="dc-textarea dc-mono"
                  rows={5}
                  placeholder='Paste the JSON returned by your AI here, e.g. {"actions": [{"action": "merge", "entityId": 5, "targetEntityId": 1, "confidence": "high", "reason": "Nickname"}]}'
                  value={rawJson}
                  onChange={(e) => setRawJson(e.target.value)}
                  aria-label="Paste AI cleanup JSON plan"
                  data-testid="cleanup-json-input"
                />
                <div className="dc-modal-inline-actions">
                  <button
                    type="button"
                    className="dc-btn dc-btn-primary"
                    onClick={() => void handlePreview()}
                    disabled={previewing || !rawJson.trim()}
                    data-testid="cleanup-preview-btn"
                  >
                    {previewing ? "Validating…" : "Validate & Preview Diff"}
                  </button>
                </div>
              </section>

              {/* Step 3: Confidence-Tiered Diff Preview */}
              {preview && (
                <section
                  className="dc-cleanup-step"
                  data-testid="cleanup-diff-preview"
                >
                  <div className="dc-cleanup-step-head">
                    <span className="dc-step-num">3</span>
                    <h3 className="dc-cleanup-step-title">
                      Confidence-Tiered Diff Preview
                    </h3>
                  </div>

                  {preview.errors.length > 0 && (
                    <div className="dc-alert is-error" role="alert">
                      <div className="dc-alert-content">
                        <div className="dc-alert-title">Validation Errors</div>
                        <ul className="dc-alert-steps">
                          {preview.errors.map((err, i) => (
                            <li key={i}>{err}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}

                  {preview.warnings.length > 0 && (
                    <div className="dc-alert is-warning" role="status">
                      <div className="dc-alert-content">
                        <div className="dc-alert-title">Warnings</div>
                        <ul className="dc-alert-steps">
                          {preview.warnings.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}

                  {preview.highConfidence.length > 0 && (
                    <div
                      className="dc-diff-tier-card is-high"
                      data-testid="cleanup-high-tier"
                    >
                      <div className="dc-diff-tier-head">
                        <button
                          type="button"
                          className="dc-diff-collapse-btn"
                          onClick={() => setHighExpanded((v) => !v)}
                          aria-expanded={highExpanded}
                          data-testid="cleanup-high-toggle"
                        >
                          <Icon
                            name={highExpanded ? "chevronDown" : "chevronRight"}
                            size={14}
                          />
                          <span>
                            High Confidence ({highApprovedCount}/
                            {preview.highConfidence.length} selected)
                          </span>
                        </button>
                        <div className="dc-diff-tier-actions">
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-xs"
                            onClick={() => setAllHighApproved(true)}
                            data-testid="cleanup-approve-all-high"
                          >
                            Approve All High
                          </button>
                          <button
                            type="button"
                            className="dc-btn dc-btn-ghost dc-btn-xs"
                            onClick={() => setAllHighApproved(false)}
                          >
                            Clear
                          </button>
                        </div>
                      </div>
                      {highExpanded && (
                        <div className="dc-diff-list">
                          {preview.highConfidence.map((item) => (
                            <label
                              key={item.actionKey}
                              className="dc-diff-row"
                            >
                              <input
                                type="checkbox"
                                checked={approvedKeys.has(item.actionKey)}
                                onChange={() => toggleActionKey(item.actionKey)}
                              />
                              <span className="dc-diff-main">
                                <span className="dc-diff-summary">
                                  {item.summaryText}
                                </span>
                                <span className="dc-diff-reason">
                                  {item.reason}
                                </span>
                              </span>
                              <span className="dc-badge dc-badge-positive">
                                high
                              </span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {preview.mediumLowConfidence.length > 0 && (
                    <div
                      className="dc-diff-tier-card is-review"
                      data-testid="cleanup-medlow-tier"
                    >
                      <div className="dc-diff-tier-head">
                        <span className="dc-diff-tier-label">
                          Medium &amp; Low Confidence — Manual Review (
                          {preview.mediumLowConfidence.length})
                        </span>
                      </div>
                      <div className="dc-diff-list">
                        {preview.mediumLowConfidence.map((item) => (
                          <label key={item.actionKey} className="dc-diff-row">
                            <input
                              type="checkbox"
                              checked={approvedKeys.has(item.actionKey)}
                              onChange={() => toggleActionKey(item.actionKey)}
                              data-testid={`cleanup-check-${item.entityId}`}
                            />
                            <span className="dc-diff-main">
                              <span className="dc-diff-summary">
                                {item.summaryText}
                              </span>
                              <span className="dc-diff-reason">
                                {item.reason}
                              </span>
                            </span>
                            <span
                              className={`dc-badge${item.confidence === "low" ? " dc-badge-warning" : ""}`}
                            >
                              {item.confidence}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="dc-modal-inline-actions">
                    <button
                      type="button"
                      className="dc-btn dc-btn-primary"
                      disabled={
                        isDemo ||
                        applying ||
                        !preview.valid ||
                        selectedCount === 0
                      }
                      onClick={() => void handleApplySelected()}
                      data-testid="cleanup-apply-btn"
                    >
                      {applying
                        ? "Applying transaction…"
                        : isDemo
                          ? "Read-only in Demo Mode"
                          : `Apply ${selectedCount} Approved Action${selectedCount === 1 ? "" : "s"}`}
                    </button>
                  </div>
                </section>
              )}
            </div>
          ) : (
            <div className="dc-cleanup-history" data-testid="cleanup-batch-history">
              {loadingBatches ? (
                <div className="dc-empty-compact">Loading cleanup batches…</div>
              ) : batches.length === 0 ? (
                <div className="dc-empty-compact">
                  No cleanup batches applied yet. Applied batches record a full
                  rollback snapshot so you can undo anytime.
                </div>
              ) : (
                <div className="dc-table-scroll">
                  <table className="dc-table">
                    <thead>
                      <tr>
                        <th>Applied At</th>
                        <th>Tier / Privacy</th>
                        <th>Actions</th>
                        <th>Status</th>
                        <th style={{ textAlign: "right" }}>Rollback</th>
                      </tr>
                    </thead>
                    <tbody>
                      {batches.map((b) => (
                        <tr key={b.id}>
                          <td className="dc-mono">
                            {new Date(b.createdAt).toLocaleString()}
                          </td>
                          <td>
                            <span className="dc-badge">{b.priorityTier}</span>{" "}
                            <span className="dc-muted-sm">
                              {b.privacyMode === "names_only"
                                ? "names only"
                                : "snippets"}
                            </span>
                          </td>
                          <td className="dc-mono">
                            {b.merges} Merge · {b.retypes} Retype ·{" "}
                            {b.blocklists} Blocklist · {b.keeps} Keep
                          </td>
                          <td>
                            <span
                              className={`dc-badge${b.status === "applied" ? " dc-badge-positive" : " dc-badge-warning"}`}
                            >
                              {b.status}
                            </span>
                          </td>
                          <td style={{ textAlign: "right" }}>
                            {b.status === "applied" ? (
                              <button
                                type="button"
                                className="dc-btn dc-btn-secondary dc-btn-xs"
                                disabled={isDemo || undoBusyId === b.id}
                                onClick={() => void handleUndoBatch(b.id)}
                                data-testid={`cleanup-undo-${b.id}`}
                              >
                                <Icon name="rotateCcw" size={12} />
                                {undoBusyId === b.id ? "Undoing…" : "Undo Batch"}
                              </button>
                            ) : (
                              <span className="dc-muted-sm">Undone</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
