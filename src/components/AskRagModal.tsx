import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DataMode,
  MoodMode,
  RagPlanResponse,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  RagRetrievalPlan,
  WikiExcerptMode,
} from "../../shared/types.js";
import { RAG_DEFAULT_FULL_DAY_LIMIT } from "../../shared/constants.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { DropdownSelect } from "./DropdownSelect.js";
import {
  createRagPresetApi,
  deleteRagPresetApi,
  fetchRagPresets,
  generateRagPromptApi,
  planRagQueryApi,
  updateRagPresetApi,
} from "../api/client.js";
import { Icon } from "./Icon.js";
import {
  PromptContextChips,
  type PromptContextValue,
} from "./prompt/PromptContextChips.js";
import { PromptPackingBar } from "./prompt/PromptPackingBar.js";
import { PromptEvidencePreview } from "./prompt/PromptEvidencePreview.js";

export interface AskRagModalProps {
  open: boolean;
  mode: DataMode;
  moodMode: MoodMode;
  isOnline?: boolean;
  /** False when DayReaderDrawer or SettingsModal is layered above this modal */
  isTopLayer: boolean;
  onClose: () => void;
  onOpenDate: (isoDate: string) => void;
}

const EMPTY_PLAN: RagRetrievalPlan = {
  keywords: [],
  entityIds: [],
  lifeEventIds: [],
  wikiPageIds: [],
  dateRanges: [],
};

export function AskRagModal({
  open,
  mode,
  moodMode,
  isTopLayer,
  onClose,
  onOpenDate,
}: AskRagModalProps) {
  const isDemo = mode === "demo";

  // Question & editable retrieval plan
  const [question, setQuestion] = useState("");
  const [plan, setPlan] = useState<RagRetrievalPlan>(EMPTY_PLAN);
  const [hasPlanned, setHasPlanned] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planningMs, setPlanningMs] = useState<number | null>(null);
  const [catalog, setCatalog] = useState<RagPlanResponse["catalog"]>({
    entities: [],
    lifeEvents: [],
    wikiPages: [],
    moodNames: [],
  });

  // Context toggles & shared packing controls
  const [includeCrossRefs, setIncludeCrossRefs] = useState(true);
  const [includeStatsSnapshot, setIncludeStatsSnapshot] = useState(true);
  const [wikiFirstCompression, setWikiFirstCompression] = useState(true);
  const [bulletCap, setBulletCap] = useState<number | "all">("all");
  const [excerptMode, setExcerptMode] = useState<WikiExcerptMode>("focused");
  const [fullDayLimit, setFullDayLimit] = useState<number>(RAG_DEFAULT_FULL_DAY_LIMIT);
  const [pinnedDates, setPinnedDates] = useState<string[]>([]);
  const [excludedBulletIds, setExcludedBulletIds] = useState<number[]>([]);

  // Generated prompt state
  const [generated, setGenerated] = useState<RagPromptGenerateResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "fallback">("idle");

  // Saved Query Presets
  const [presets, setPresets] = useState<RagQueryPresetRecord[]>([]);
  const [activePresetId, setActivePresetId] = useState<number | "">("");
  const [showSavePreset, setShowSavePreset] = useState(false);
  const [confirmDeletePreset, setConfirmDeletePreset] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);

  // Inline feedback
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const planSeqRef = useRef(0);
  const genSeqRef = useRef(0);
  const prevTopLayerRef = useRef(isTopLayer);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const questionTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const el = questionTextareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(160, Math.max(54, el.scrollHeight))}px`;
  }, [open, question]);

  useModalFocusTrap(open, modalRef, {
    enabled: isTopLayer,
    onEscape: () => {
      if (confirmDeletePreset) {
        setConfirmDeletePreset(false);
        return;
      }
      onClose();
    },
  });

  const loadMetadata = useCallback(async () => {
    try {
      const [planBoot, presetsRes] = await Promise.all([
        planRagQueryApi("", mode),
        fetchRagPresets(mode),
      ]);
      setCatalog(planBoot.catalog);
      setPresets(presetsRes.presets);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to initialize Ask modal.",
      );
    }
  }, [mode]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setCopyStatus("idle");
    void loadMetadata();
  }, [open, loadMetadata]);

  useEffect(() => {
    const wasTop = prevTopLayerRef.current;
    prevTopLayerRef.current = isTopLayer;
    if (open && !wasTop && isTopLayer) {
      void loadMetadata();
    }
  }, [open, isTopLayer, loadMetadata]);

  useEffect(() => {
    setActivePresetId("");
    setPlan(EMPTY_PLAN);
    setHasPlanned(false);
    setBulletCap("all");
    setGenerated(null);
    setPinnedDates([]);
    setExcludedBulletIds([]);
  }, [mode]);

  const runDeterministicPlan = useCallback(
    async (nextQuestion: string) => {
      const seq = ++planSeqRef.current;
      setPlanning(true);
      setErrorMsg(null);
      setNoticeMsg(null);
      try {
        const res = await planRagQueryApi(nextQuestion, mode);
        if (planSeqRef.current !== seq) return;
        setPlan(res.plan);
        setCatalog(res.catalog);
        setPlanningMs(res.planningMs);
        setHasPlanned(true);
        setExcludedBulletIds([]);
        setPinnedDates([]);
      } catch (err) {
        if (planSeqRef.current !== seq) return;
        setErrorMsg(
          err instanceof Error ? err.message : "Failed to plan retrieval query.",
        );
      } finally {
        if (planSeqRef.current === seq) setPlanning(false);
      }
    },
    [mode],
  );

  const hasAnyPlanConstraint =
    plan.keywords.length > 0 ||
    plan.entityIds.length > 0 ||
    plan.lifeEventIds.length > 0 ||
    plan.wikiPageIds.length > 0 ||
    plan.dateRanges.length > 0 ||
    pinnedDates.length > 0;

  useEffect(() => {
    if (!open || (!hasPlanned && !hasAnyPlanConstraint)) return;

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const seq = ++genSeqRef.current;
      setGenerating(true);
      setErrorMsg(null);

      generateRagPromptApi(
        {
          question,
          plan,
          includeCrossRefs,
          includeStatsSnapshot,
          wikiFirstCompression,
          maxBullets: bulletCap === "all" ? undefined : bulletCap,
          includeAll: bulletCap === "all",
          excerptMode,
          fullDayLimit: excerptMode === "focused" ? fullDayLimit : undefined,
          pinnedDates,
          excludedBulletIds,
          moodMode,
        },
        mode,
        controller.signal,
      )
        .then((res) => {
          if (genSeqRef.current !== seq) return;
          setGenerated(res);
        })
        .catch((err: unknown) => {
          if (
            controller.signal.aborted ||
            (err && typeof err === "object" && (err as { name?: string }).name === "AbortError")
          ) {
            return;
          }
          if (genSeqRef.current !== seq) return;
          setErrorMsg(
            err instanceof Error ? err.message : "Failed to generate prompt.",
          );
        })
        .finally(() => {
          if (genSeqRef.current === seq) setGenerating(false);
        });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    open,
    hasPlanned,
    hasAnyPlanConstraint,
    question,
    plan,
    includeCrossRefs,
    includeStatsSnapshot,
    wikiFirstCompression,
    bulletCap,
    excerptMode,
    fullDayLimit,
    pinnedDates,
    excludedBulletIds,
    moodMode,
    mode,
  ]);

  if (!open) return null;

  const handleContextChange = (next: PromptContextValue) => {
    setPlan({
      keywords: next.keywords,
      entityIds: next.entityIds,
      lifeEventIds: next.lifeEventIds,
      wikiPageIds: next.wikiPageIds,
      dateRanges: next.dateRanges,
    });
    setHasPlanned(true);
  };

  const togglePinDate = (isoDate: string) => {
    const clean = isoDate.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    setPinnedDates((prev) =>
      prev.includes(clean)
        ? prev.filter((d) => d !== clean)
        : [...prev, clean].sort(),
    );
    setHasPlanned(true);
  };

  const handleExcludeBullet = (bulletId: number) => {
    setExcludedBulletIds((prev) =>
      prev.includes(bulletId) ? prev : [...prev, bulletId],
    );
  };

  const handleSelectPreset = (presetIdStr: string) => {
    if (!presetIdStr) {
      setActivePresetId("");
      return;
    }
    const id = Number.parseInt(presetIdStr, 10);
    const found = presets.find((p) => p.id === id);
    if (!found) return;
    setActivePresetId(found.id);
    setQuestion(found.question);
    setPlan(found.plan);
    setHasPlanned(true);
    setExcludedBulletIds([]);
    setPinnedDates([]);
    if (found.options.includeCrossRefs !== undefined) {
      setIncludeCrossRefs(found.options.includeCrossRefs);
    }
    if (found.options.includeStatsSnapshot !== undefined) {
      setIncludeStatsSnapshot(found.options.includeStatsSnapshot);
    }
    if (found.options.wikiFirstCompression !== undefined) {
      setWikiFirstCompression(found.options.wikiFirstCompression);
    }
    if (found.options.includeAll) {
      setBulletCap("all");
    } else if (found.options.maxBullets) {
      setBulletCap(found.options.maxBullets);
    } else {
      setBulletCap("all");
    }
    if (found.options.excerptMode) {
      setExcerptMode(found.options.excerptMode);
    }
    if (found.options.fullDayLimit !== undefined) {
      setFullDayLimit(found.options.fullDayLimit);
    }
    setNoticeMsg(`Loaded preset "${found.name}".`);
  };

  const handleSavePreset = async () => {
    if (isDemo) return;
    const name = presetNameInput.trim();
    const q = question.trim();
    if (!name || !q) return;
    setSavingPreset(true);
    setErrorMsg(null);
    try {
      const created = await createRagPresetApi({
        name,
        question: q,
        plan,
        options: {
          includeCrossRefs,
          includeStatsSnapshot,
          wikiFirstCompression,
          maxBullets: bulletCap === "all" ? undefined : bulletCap,
          includeAll: bulletCap === "all",
          excerptMode,
          fullDayLimit,
        },
      });
      setPresets((prev) => [created, ...prev]);
      setActivePresetId(created.id);
      setPresetNameInput("");
      setShowSavePreset(false);
      setNoticeMsg(`Saved query preset "${created.name}".`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to save preset.",
      );
    } finally {
      setSavingPreset(false);
    }
  };

  const handleUpdateActivePreset = async () => {
    if (isDemo || typeof activePresetId !== "number" || !question.trim()) return;
    setSavingPreset(true);
    setErrorMsg(null);
    try {
      const updated = await updateRagPresetApi(activePresetId, {
        question: question.trim(),
        plan,
        options: {
          includeCrossRefs,
          includeStatsSnapshot,
          wikiFirstCompression,
          maxBullets: bulletCap === "all" ? undefined : bulletCap,
          includeAll: bulletCap === "all",
          excerptMode,
          fullDayLimit,
        },
      });
      setPresets((prev) =>
        prev.map((p) => (p.id === updated.id ? updated : p)),
      );
      setNoticeMsg(`Updated preset "${updated.name}".`);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to update preset.",
      );
    } finally {
      setSavingPreset(false);
    }
  };

  const handleDeleteActivePreset = async () => {
    if (isDemo || typeof activePresetId !== "number") return;
    try {
      await deleteRagPresetApi(activePresetId);
      setPresets((prev) => prev.filter((p) => p.id !== activePresetId));
      setActivePresetId("");
      setNoticeMsg("Deleted saved preset.");
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to delete preset.",
      );
    }
  };

  const handleCopyPrompt = async () => {
    const text = generated?.promptText ?? "";
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopyStatus("copied");
        window.setTimeout(() => setCopyStatus("idle"), 2000);
        return;
      }
    } catch {
      // Fallback below
    }
    if (promptTextareaRef.current) {
      promptTextareaRef.current.focus();
      promptTextareaRef.current.select();
      setCopyStatus("fallback");
    }
  };

  const tokenSummaryText = generating
    ? "Packing evidence…"
    : generated
      ? `Showing ${generated.includedBulletsCount} of ${generated.totalAvailableBullets} bullets · ${generated.fullDaysCount} full day${generated.fullDaysCount === 1 ? "" : "s"} · ${generated.includedWikiPagesCount} wiki · ~${generated.estimatedTokens.toLocaleString()} est. tokens`
      : "Enter a question and click Plan to pack journal evidence.";

  return (
    <div
      className="dc-modal-backdrop dc-rag-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && isTopLayer) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal dc-modal-xl dc-rag-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-rag-modal-title"
        data-testid="ask-rag-modal"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-rag-modal-title" className="dc-modal-title">
              Ask Your Journals
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close Ask modal"
            onClick={onClose}
            data-testid="rag-close-btn"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-modal-body dc-rag-body">
          {/* Saved Query Presets Utility Bar */}
          <div className="dc-rag-topbar">
            <div className="dc-rag-presets-group">
              <DropdownSelect
                ariaLabel="Saved query presets"
                value={activePresetId === "" ? "" : String(activePresetId)}
                onChange={handleSelectPreset}
                options={[
                  { value: "", label: `Saved Presets (${presets.length})` },
                  ...presets.map((p) => ({ value: String(p.id), label: p.name })),
                ]}
                placeholder={`Saved Presets (${presets.length})`}
                compact
                className="dc-rag-preset-dropdown"
                testId="rag-preset-select"
              />
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                disabled={isDemo || !question.trim()}
                title={
                  isDemo
                    ? "Switch to Live mode to save query presets"
                    : "Save current question & context as a reusable preset"
                }
                onClick={() => {
                  setPresetNameInput((prev) =>
                    prev || question.trim().slice(0, 48),
                  );
                  setShowSavePreset((v) => !v);
                }}
                data-testid="rag-save-preset-btn"
              >
                <Icon name="pin" size={13} />
                Save Preset
              </button>
              {!isDemo && typeof activePresetId === "number" && (
                <>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={savingPreset || !question.trim()}
                    onClick={() => void handleUpdateActivePreset()}
                    title="Update selected preset with current question & context"
                    data-testid="rag-update-preset-btn"
                  >
                    Update
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-danger dc-btn-sm"
                    aria-label="Delete selected preset"
                    onClick={() => setConfirmDeletePreset(true)}
                    title="Delete selected preset"
                    data-testid="rag-delete-preset-btn"
                  >
                    <Icon name="trash" size={13} />
                  </button>
                </>
              )}
            </div>

            {planningMs !== null && (
              <span className="dc-muted-sm dc-mono">
                Planned in {planningMs.toFixed(1)} ms
              </span>
            )}
          </div>

          {confirmDeletePreset && !isDemo && typeof activePresetId === "number" && (
            <div className="dc-alert is-warning" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">
                  Permanently delete the selected query preset?
                </div>
              </div>
              <div className="dc-alert-actions">
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  onClick={() => setConfirmDeletePreset(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-danger dc-btn-sm"
                  onClick={() => {
                    setConfirmDeletePreset(false);
                    void handleDeleteActivePreset();
                  }}
                >
                  Confirm Delete
                </button>
              </div>
            </div>
          )}

          {showSavePreset && !isDemo && (
            <div className="dc-rag-save-preset-bar" data-testid="rag-save-preset-form">
              <input
                type="text"
                className="dc-input"
                aria-label="Preset name"
                placeholder="Preset name (e.g. Monthly Burnout Check-In)"
                value={presetNameInput}
                onChange={(e) => setPresetNameInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleSavePreset();
                  }
                }}
                data-testid="rag-preset-name-input"
              />
              <button
                type="button"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={savingPreset || !presetNameInput.trim() || !question.trim()}
                onClick={() => void handleSavePreset()}
                data-testid="rag-preset-confirm-save"
              >
                {savingPreset ? "Saving…" : "Save"}
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                onClick={() => setShowSavePreset(false)}
              >
                Cancel
              </button>
            </div>
          )}

          {/* Question Input */}
          <form
            className="dc-rag-question-row"
            onSubmit={(e) => {
              e.preventDefault();
              void runDeterministicPlan(question);
            }}
          >
            <textarea
              ref={questionTextareaRef}
              rows={2}
              className="dc-input dc-rag-question-input"
              aria-label="Question about your journals"
              placeholder="Ask anything about your journals (e.g. How did Elena & the Autumn Sprint affect my mood in December 2026?)"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void runDeterministicPlan(question);
                }
              }}
              data-testid="rag-question-input"
            />
            <button
              type="submit"
              className="dc-btn dc-btn-primary"
              disabled={planning}
              data-testid="rag-plan-btn"
            >
              <Icon name="search" size={14} />
              {planning ? "Planning…" : "Plan"}
            </button>
          </form>

          {errorMsg && (
            <div className="dc-alert is-error" role="alert" data-testid="rag-error-alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{errorMsg}</div>
              </div>
            </div>
          )}

          {noticeMsg && (
            <div className="dc-alert is-success" role="status" data-testid="rag-notice-alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{noticeMsg}</div>
              </div>
            </div>
          )}

          {/* Shared Context Chips */}
          <PromptContextChips
            title="Context & Filters"
            value={plan}
            catalog={catalog}
            includeCrossRefs={includeCrossRefs}
            onToggleCrossRefs={setIncludeCrossRefs}
            onChange={handleContextChange}
            testIdPrefix="rag"
            extraToggles={
              <>
                <label
                  className="dc-checkbox-label"
                  title="Include aggregate mood, meaningfulness, word count, and scale averages for the active scope"
                >
                  <input
                    type="checkbox"
                    checked={includeStatsSnapshot}
                    onChange={(e) => setIncludeStatsSnapshot(e.target.checked)}
                    data-testid="rag-toggle-stats"
                  />
                  <span>Include Stats Snapshot</span>
                </label>

                <label
                  className="dc-checkbox-label"
                  title="Include matched Personal Wiki pages first before raw journal excerpts"
                >
                  <input
                    type="checkbox"
                    checked={wikiFirstCompression}
                    onChange={(e) => setWikiFirstCompression(e.target.checked)}
                    data-testid="rag-toggle-wikifirst"
                  />
                  <span>Prioritize Wiki summaries</span>
                </label>

                {hasAnyPlanConstraint && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-xs"
                    style={{ marginLeft: "auto" }}
                    onClick={() => {
                      setPlan(EMPTY_PLAN);
                      setExcludedBulletIds([]);
                      setPinnedDates([]);
                    }}
                  >
                    Clear Context
                  </button>
                )}
              </>
            }
          />

          {/* Shared Packing Bar */}
          <PromptPackingBar
            bulletCap={bulletCap}
            onBulletCapChange={setBulletCap}
            excerptMode={excerptMode}
            onExcerptModeChange={setExcerptMode}
            fullDayLimit={fullDayLimit}
            onFullDayLimitChange={setFullDayLimit}
            pinnedDates={pinnedDates}
            onTogglePinDate={togglePinDate}
            tokenSummaryText={tokenSummaryText}
            testIdPrefix="rag"
          />

          {/* Shared Evidence Preview */}
          <PromptEvidencePreview
            items={generated?.evidenceItems ?? []}
            excludedCount={excludedBulletIds.length}
            crossRefBulletsCount={generated?.crossRefBulletsCount ?? 0}
            pinnedDates={pinnedDates}
            onOpenDate={onOpenDate}
            onTogglePinDate={togglePinDate}
            onExcludeBullet={handleExcludeBullet}
            onRestoreExcluded={() => setExcludedBulletIds([])}
            testIdPrefix="rag"
          />

          {/* Copy-Ready Prompt Output */}
          <section className="dc-rag-section" aria-label="Copy-Ready Prompt">
            <div className="dc-rag-section-head">
              <h3 className="dc-rag-section-title">Copy-Ready Prompt</h3>
              <button
                type="button"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={!generated?.promptText}
                onClick={() => void handleCopyPrompt()}
                data-testid="rag-copy-prompt-btn"
              >
                <Icon
                  name={copyStatus === "copied" ? "check" : "copy"}
                  size={13}
                />
                {copyStatus === "copied"
                  ? "Copied!"
                  : copyStatus === "fallback"
                    ? "Selected — Press Ctrl+C"
                    : "Copy Prompt"}
              </button>
            </div>
            <textarea
              ref={promptTextareaRef}
              readOnly
              aria-label="Generated prompt"
              className="dc-textarea dc-mono dc-rag-prompt-textarea"
              rows={11}
              value={generated?.promptText ?? ""}
              placeholder="Your prompt will appear here once you enter a question and click Plan..."
              data-testid="rag-prompt-output"
            />
          </section>
        </div>

        <div className="dc-modal-footer">
          <span className="dc-field-hint dc-mono" style={{ marginRight: "auto" }}>
            100% local · works offline · paste into any AI tool
          </span>
          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={onClose}
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
