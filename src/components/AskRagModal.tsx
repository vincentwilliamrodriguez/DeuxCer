import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  BackgroundJobRecord,
  DataMode,
  MoodMode,
  RagEmbeddingsStatusResponse,
  RagOllamaConfig,
  RagPlanEntityChip,
  RagPlanLifeEventChip,
  RagPlanResponse,
  RagPlanWikiPageChip,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  RagRetrievalPlan,
  WikiExcerptMode,
} from "../../shared/types.js";
import {
  BULLET_TYPE_LABELS,
  ENTITY_TYPE_LABELS,
  RAG_DEFAULT_FULL_DAY_LIMIT,
  RAG_MATCH_REASON_LABELS,
  WIKI_BULLET_CAPS,
  WIKI_FULL_DAY_LIMITS,
} from "../../shared/constants.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { DropdownSelect } from "./DropdownSelect.js";
import {
  cancelJob,
  createRagPresetApi,
  deleteRagPresetApi,
  expandRagPlanWithOllamaApi,
  fetchJobStatus,
  fetchRagEmbeddingsStatus,
  fetchRagOllamaConfig,
  fetchRagPresets,
  generateRagPromptApi,
  planRagQueryApi,
  startRagEmbeddingsIndexApi,
  updateRagPresetApi,
} from "../api/client.js";
import { Icon } from "./Icon.js";

export interface AskRagModalProps {
  open: boolean;
  mode: DataMode;
  moodMode: MoodMode;
  isOnline?: boolean;
  /** False when DayReaderDrawer or SettingsModal is layered above this modal */
  isTopLayer: boolean;
  onClose: () => void;
  onOpenDate: (isoDate: string) => void;
  onOpenRagSettings: () => void;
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
  isOnline = true,
  isTopLayer,
  onClose,
  onOpenDate,
  onOpenRagSettings,
}: AskRagModalProps) {
  const isDemo = mode === "demo";

  // Question & editable retrieval plan
  const [question, setQuestion] = useState("");
  const [plan, setPlan] = useState<RagRetrievalPlan>(EMPTY_PLAN);
  const [hasPlanned, setHasPlanned] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planningMs, setPlanningMs] = useState<number | null>(null);
  const [suggestedWikiPages, setSuggestedWikiPages] = useState<RagPlanWikiPageChip[]>([]);
  const [catalog, setCatalog] = useState<RagPlanResponse["catalog"]>({
    entities: [],
    lifeEvents: [],
    wikiPages: [],
    moodNames: [],
  });

  // Inline chip-add inputs
  const [keywordInput, setKeywordInput] = useState("");
  const [rangeFromInput, setRangeFromInput] = useState("");
  const [rangeToInput, setRangeToInput] = useState("");
  const [pinDateInput, setPinDateInput] = useState("");

  // Context toggles & reused Wiki Prompt Relay packing controls
  const [includeCrossRefs, setIncludeCrossRefs] = useState(true);
  const [includeStatsSnapshot, setIncludeStatsSnapshot] = useState(true);
  const [wikiFirstCompression, setWikiFirstCompression] = useState(true);
  const [bulletCap, setBulletCap] = useState<number | "all">("all");
  const [excerptMode, setExcerptMode] = useState<WikiExcerptMode>("focused");
  const [fullDayLimit, setFullDayLimit] = useState<number>(RAG_DEFAULT_FULL_DAY_LIMIT);
  const [pinnedDates, setPinnedDates] = useState<string[]>([]);
  const [excludedBulletIds, setExcludedBulletIds] = useState<number[]>([]);

  // Evidence preview & generated prompt state
  const [evidenceExpanded, setEvidenceExpanded] = useState(false);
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

  // Embeddings & Optional Local Ollama state
  const [embedStatus, setEmbedStatus] = useState<RagEmbeddingsStatusResponse | null>(null);
  const [activeEmbedJob, setActiveEmbedJob] = useState<BackgroundJobRecord | null>(null);
  const [ollamaConfig, setOllamaConfig] = useState<RagOllamaConfig | null>(null);
  const [expandingOllama, setExpandingOllama] = useState(false);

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

  // Lookup maps from catalog for chip labels
  const entityMap = useMemo(() => {
    const m = new Map<number, RagPlanEntityChip>();
    for (const e of catalog.entities) m.set(e.id, e);
    return m;
  }, [catalog.entities]);

  const lifeEventMap = useMemo(() => {
    const m = new Map<number, RagPlanLifeEventChip>();
    for (const ev of catalog.lifeEvents) m.set(ev.id, ev);
    return m;
  }, [catalog.lifeEvents]);

  const wikiMap = useMemo(() => {
    const m = new Map<number, RagPlanWikiPageChip>();
    for (const wp of catalog.wikiPages) m.set(wp.id, wp);
    return m;
  }, [catalog.wikiPages]);

  const loadMetadata = useCallback(async () => {
    try {
      const [planBoot, presetsRes, statusRes, ollamaRes] = await Promise.all([
        planRagQueryApi("", mode),
        fetchRagPresets(mode),
        fetchRagEmbeddingsStatus(mode),
        fetchRagOllamaConfig(mode),
      ]);
      setCatalog(planBoot.catalog);
      setPresets(presetsRes.presets);
      setEmbedStatus(statusRes);
      setActiveEmbedJob(statusRes.activeJob);
      setOllamaConfig(ollamaRes);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to initialize Ask modal.",
      );
    }
  }, [mode]);

  // Refresh metadata whenever modal opens or mode changes
  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setCopyStatus("idle");
    void loadMetadata();
  }, [open, loadMetadata]);

  // Reload Ollama config, embeddings status, and catalog when returning from Settings / Day Reader
  useEffect(() => {
    const wasTop = prevTopLayerRef.current;
    prevTopLayerRef.current = isTopLayer;
    if (open && !wasTop && isTopLayer) {
      void loadMetadata();
    }
  }, [open, isTopLayer, loadMetadata]);

  // Reset active plan/generated prompt when switching Demo <-> Live
  useEffect(() => {
    setActivePresetId("");
    setPlan(EMPTY_PLAN);
    setHasPlanned(false);
    setBulletCap("all");
    setGenerated(null);
    setPinnedDates([]);
    setExcludedBulletIds([]);
    setSuggestedWikiPages([]);
  }, [mode]);

  // Poll active RAG embedding job while running
  useEffect(() => {
    if (
      !open ||
      !activeEmbedJob ||
      (activeEmbedJob.status !== "queued" && activeEmbedJob.status !== "running")
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      fetchJobStatus(activeEmbedJob.id, mode)
        .then((job) => {
          setActiveEmbedJob(job);
          if (job.status !== "queued" && job.status !== "running") {
            void fetchRagEmbeddingsStatus(mode).then((st) => {
              setEmbedStatus(st);
            });
            if (job.status === "completed") {
              setNoticeMsg(job.message || "Embeddings updated.");
            } else if (job.status === "failed") {
              setErrorMsg(job.errorMessage || "Embedding index failed.");
            }
          }
        })
        .catch(() => {
          // Non-fatal polling retry
        });
    }, 600);

    return () => window.clearInterval(timer);
  }, [open, activeEmbedJob, mode]);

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
        setSuggestedWikiPages(res.suggestedWikiPages);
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

  // Live prompt generation whenever plan or packing controls change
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
            err instanceof Error ? err.message : "Failed to generate RAG prompt.",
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
    embedStatus?.dayVectorsCount,
  ]);

  if (!open) return null;

  // Chip mutation helpers
  const addKeyword = () => {
    const trimmed = keywordInput.trim();
    if (!trimmed) return;
    if (!plan.keywords.some((k) => k.toLowerCase() === trimmed.toLowerCase())) {
      setPlan((prev) => ({ ...prev, keywords: [...prev.keywords, trimmed] }));
      setHasPlanned(true);
    }
    setKeywordInput("");
  };

  const removeKeyword = (kw: string) => {
    setPlan((prev) => ({
      ...prev,
      keywords: prev.keywords.filter((k) => k !== kw),
    }));
  };

  const addEntityId = (id: number) => {
    if (!id || plan.entityIds.includes(id)) return;
    const ent = entityMap.get(id);
    setPlan((prev) => ({
      ...prev,
      entityIds: [...prev.entityIds, id],
      wikiPageIds:
        ent?.wikiPageId && !prev.wikiPageIds.includes(ent.wikiPageId)
          ? [...prev.wikiPageIds, ent.wikiPageId]
          : prev.wikiPageIds,
    }));
    setHasPlanned(true);
  };

  const removeEntityId = (id: number) => {
    setPlan((prev) => ({
      ...prev,
      entityIds: prev.entityIds.filter((e) => e !== id),
    }));
  };

  const addLifeEventId = (id: number) => {
    if (!id || plan.lifeEventIds.includes(id)) return;
    const ev = lifeEventMap.get(id);
    setPlan((prev) => ({
      ...prev,
      lifeEventIds: [...prev.lifeEventIds, id],
      wikiPageIds:
        ev?.wikiPageId && !prev.wikiPageIds.includes(ev.wikiPageId)
          ? [...prev.wikiPageIds, ev.wikiPageId]
          : prev.wikiPageIds,
    }));
    setHasPlanned(true);
  };

  const removeLifeEventId = (id: number) => {
    setPlan((prev) => ({
      ...prev,
      lifeEventIds: prev.lifeEventIds.filter((e) => e !== id),
    }));
  };

  const addWikiPageId = (id: number) => {
    if (!id || plan.wikiPageIds.includes(id)) return;
    setPlan((prev) => ({ ...prev, wikiPageIds: [...prev.wikiPageIds, id] }));
    setSuggestedWikiPages((prev) => prev.filter((wp) => wp.id !== id));
    setHasPlanned(true);
  };

  const removeWikiPageId = (id: number) => {
    setPlan((prev) => ({
      ...prev,
      wikiPageIds: prev.wikiPageIds.filter((w) => w !== id),
    }));
  };

  const addDateRange = () => {
    const from = rangeFromInput.trim();
    const to = rangeToInput.trim() || from;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return;
    }
    const normFrom = from <= to ? from : to;
    const normTo = from <= to ? to : from;
    if (!plan.dateRanges.some((r) => r.from === normFrom && r.to === normTo)) {
      setPlan((prev) => ({
        ...prev,
        dateRanges: [...prev.dateRanges, { from: normFrom, to: normTo }],
      }));
      setHasPlanned(true);
    }
    setRangeFromInput("");
    setRangeToInput("");
  };

  const removeDateRange = (index: number) => {
    setPlan((prev) => ({
      ...prev,
      dateRanges: prev.dateRanges.filter((_, idx) => idx !== index),
    }));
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

  const handlePinInputAdd = () => {
    const clean = pinDateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    if (!pinnedDates.includes(clean)) {
      setPinnedDates((prev) => [...prev, clean].sort());
      setHasPlanned(true);
    }
    setPinDateInput("");
  };

  const handleExcludeBullet = (bulletId: number) => {
    setExcludedBulletIds((prev) =>
      prev.includes(bulletId) ? prev : [...prev, bulletId],
    );
  };

  const handleOllamaExpand = async () => {
    if (!question.trim()) return;
    setExpandingOllama(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await expandRagPlanWithOllamaApi(
        { question: question.trim(), currentPlan: plan },
        mode,
      );
      setPlan((prev) => {
        const nextKw = [...prev.keywords];
        for (const k of res.suggestedKeywords) {
          if (!nextKw.some((x) => x.toLowerCase() === k.toLowerCase())) {
            nextKw.push(k);
          }
        }
        const nextWiki = [...prev.wikiPageIds];
        for (const wid of res.suggestedWikiPageIds) {
          if (!nextWiki.includes(wid)) nextWiki.push(wid);
        }
        return { ...prev, keywords: nextKw, wikiPageIds: nextWiki };
      });
      setHasPlanned(true);
      const totalAdded =
        res.suggestedKeywords.length + res.suggestedWikiPageIds.length;
      setNoticeMsg(
        totalAdded > 0
          ? `Ollama (${res.modelUsed}) added ${res.suggestedKeywords.length} keyword(s) and ${res.suggestedWikiPageIds.length} Wiki page(s) to your editable plan.`
          : `Ollama (${res.modelUsed}) found no additional chips to suggest.`,
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Local Ollama expansion failed.",
      );
    } finally {
      setExpandingOllama(false);
    }
  };

  const handleStartEmbedIndex = async () => {
    if (isDemo) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const job = await startRagEmbeddingsIndexApi({ scope: "new_only" });
      setActiveEmbedJob(job);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to start embedding index job.",
      );
    }
  };

  const handleCancelEmbedJob = async () => {
    if (!activeEmbedJob) return;
    try {
      const cancelled = await cancelJob(activeEmbedJob.id);
      setActiveEmbedJob(cancelled);
    } catch {
      // ignore
    }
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
    setSuggestedWikiPages([]);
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

  const isIndexing =
    activeEmbedJob !== null &&
    (activeEmbedJob.status === "queued" || activeEmbedJob.status === "running");

  const availableEntitiesToAdd = catalog.entities.filter(
    (e) => !plan.entityIds.includes(e.id),
  );
  const availableEventsToAdd = catalog.lifeEvents.filter(
    (ev) => !plan.lifeEventIds.includes(ev.id),
  );
  const availableWikiToAdd = catalog.wikiPages.filter(
    (wp) => !plan.wikiPageIds.includes(wp.id),
  );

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
        {/* Header */}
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

        {/* Body */}
        <div className="dc-modal-body dc-rag-body">
          {/* Top Utility Bar: Saved Query Presets + Embeddings Status */}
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
                    : "Save current question & retrieval plan as a reusable preset"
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
                    title="Update selected preset with current question & retrieval plan"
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

            <div className="dc-rag-embed-group" data-testid="rag-embed-status">
              <span className="dc-badge dc-mono" title="Search mode used for evidence retrieval">
                {embedStatus && embedStatus.dayVectorsCount > 0
                  ? `Hybrid · ${embedStatus.dayVectorsCount}/${embedStatus.totalDays}d · ${embedStatus.wikiVectorsCount}/${embedStatus.totalWikiPages}w`
                  : "Keyword Search"}
              </span>
              {isIndexing ? (
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  onClick={() => void handleCancelEmbedJob()}
                  data-testid="rag-embed-cancel-btn"
                >
                  Stop ({Math.round(activeEmbedJob.progress)}%)
                </button>
              ) : (
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  disabled={isDemo || !isOnline}
                  title={
                    !isOnline
                      ? "Offline — Semantic re-indexing runs online on the server; existing synced vectors still work offline"
                      : isDemo
                        ? "Switch to Live mode to build local embeddings"
                        : "Build or incrementally update local day-level & Wiki embeddings"
                  }
                  onClick={() => void handleStartEmbedIndex()}
                  data-testid="rag-embed-index-btn"
                >
                  <Icon name={!isOnline ? "wifiOff" : "layers"} size={13} />
                  {!isOnline
                    ? "Index (Offline)"
                    : embedStatus && embedStatus.dayVectorsCount > 0
                      ? "Update Index"
                      : "Build Index"}
                </button>
              )}
            </div>
          </div>

          {confirmDeletePreset && !isDemo && typeof activePresetId === "number" && (
            <div className="dc-alert is-warning" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">
                  Permanently delete the selected query preset?
                </div>
              </div>
              <div className="dc-inline-mini-form" style={{ flexShrink: 0 }}>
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

          {isIndexing && activeEmbedJob && (
            <div className="dc-rag-job-bar" role="status">
              <span className="dc-mono">{activeEmbedJob.message}</span>
              <div className="dc-rag-job-track">
                <div
                  className="dc-rag-job-fill"
                  style={{ width: `${Math.min(100, Math.max(4, activeEmbedJob.progress))}%` }}
                />
              </div>
            </div>
          )}

          {/* Question Input + Plan + Optional Local Ollama Expansion */}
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
            {ollamaConfig?.enabled ? (
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                disabled={expandingOllama || !question.trim() || !isOnline}
                title={
                  !isOnline
                    ? "Offline — Remote Ollama query expansion requires internet"
                    : undefined
                }
                onClick={() => void handleOllamaExpand()}
                data-testid="rag-ollama-expand-btn"
              >
                <Icon name={!isOnline ? "wifiOff" : "sparkles"} size={14} />
                {!isOnline
                  ? "Ollama (Offline)"
                  : expandingOllama
                    ? "Expanding…"
                    : "Expand with Local Ollama"}
              </button>
            ) : (
              <button
                type="button"
                className="dc-btn dc-btn-quiet dc-btn-sm"
                onClick={onOpenRagSettings}
                title="Optionally configure Local Ollama in Settings for synonym expansion"
                data-testid="rag-configure-ollama-btn"
              >
                Local Ollama (off)
              </button>
            )}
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

          {/* Editable Glass-Box Retrieval Plan */}
          <section
            className="dc-rag-section"
            aria-label="Editable Retrieval Plan"
            data-testid="rag-retrieval-plan"
          >
            <div className="dc-rag-section-head">
              <h3 className="dc-rag-section-title">Editable Retrieval Plan</h3>
              <div className="dc-rag-section-meta">
                {planningMs !== null && (
                  <span className="dc-muted-sm dc-mono">
                    Planned in {planningMs.toFixed(1)} ms
                  </span>
                )}
                {hasAnyPlanConstraint && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-sm"
                    onClick={() => {
                      setPlan(EMPTY_PLAN);
                      setExcludedBulletIds([]);
                      setPinnedDates([]);
                      setSuggestedWikiPages([]);
                    }}
                  >
                    Clear Plan
                  </button>
                )}
              </div>
            </div>

            {/* Keywords Row */}
            <div className="dc-rag-plan-row">
              <span className="dc-rag-plan-label">Keywords</span>
              <div className="dc-rag-chip-wrap" data-testid="rag-keywords-chips">
                {plan.keywords.map((kw) => (
                  <span key={kw} className="dc-chip is-active dc-rag-chip">
                    <span>{kw}</span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Remove keyword ${kw}`}
                      onClick={() => removeKeyword(kw)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ))}
                <span className="dc-rag-inline-add">
                  <input
                    type="text"
                    className="dc-input dc-rag-mini-input"
                    placeholder="+ add keyword"
                    value={keywordInput}
                    onChange={(e) => setKeywordInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addKeyword();
                      }
                    }}
                    data-testid="rag-add-keyword-input"
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={!keywordInput.trim()}
                    onClick={addKeyword}
                    data-testid="rag-add-keyword-btn"
                  >
                    Add
                  </button>
                </span>
              </div>
            </div>

            {/* Entities & Life Events Row */}
            <div className="dc-rag-plan-row">
              <span className="dc-rag-plan-label">Entities / Events</span>
              <div className="dc-rag-chip-wrap" data-testid="rag-entities-chips">
                {plan.entityIds.map((id) => {
                  const ent = entityMap.get(id);
                  return (
                    <span key={`ent-${id}`} className="dc-chip is-active dc-rag-chip">
                      <span>
                        {ent?.canonicalName ?? `Entity #${id}`}
                        {ent ? ` (${ENTITY_TYPE_LABELS[ent.entityType]})` : ""}
                      </span>
                      <button
                        type="button"
                        className="dc-rag-chip-x"
                        aria-label={`Remove entity ${ent?.canonicalName ?? id}`}
                        onClick={() => removeEntityId(id)}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  );
                })}
                {plan.lifeEventIds.map((id) => {
                  const ev = lifeEventMap.get(id);
                  return (
                    <span key={`ev-${id}`} className="dc-chip is-active dc-rag-chip is-event">
                      <span>{ev?.title ?? `Event #${id}`}</span>
                      <button
                        type="button"
                        className="dc-rag-chip-x"
                        aria-label={`Remove life event ${ev?.title ?? id}`}
                        onClick={() => removeLifeEventId(id)}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  );
                })}
                {availableEntitiesToAdd.length > 0 && (
                  <DropdownSelect
                    ariaLabel="Add entity to retrieval plan"
                    value=""
                    onChange={(val) => {
                      const num = Number.parseInt(val, 10);
                      if (num > 0) addEntityId(num);
                    }}
                    options={availableEntitiesToAdd.map((e) => ({
                      value: String(e.id),
                      label: e.canonicalName,
                      meta: ENTITY_TYPE_LABELS[e.entityType],
                    }))}
                    placeholder="+ Entity"
                    compact
                    className="dc-rag-mini-dropdown"
                    testId="rag-add-entity-select"
                  />
                )}
                {availableEventsToAdd.length > 0 && (
                  <DropdownSelect
                    ariaLabel="Add life event to retrieval plan"
                    value=""
                    onChange={(val) => {
                      const num = Number.parseInt(val, 10);
                      if (num > 0) addLifeEventId(num);
                    }}
                    options={availableEventsToAdd.map((ev) => ({
                      value: String(ev.id),
                      label: ev.title,
                      meta: ev.startDate,
                    }))}
                    placeholder="+ Life Event"
                    compact
                    className="dc-rag-mini-dropdown"
                    testId="rag-add-event-select"
                  />
                )}
              </div>
            </div>

            {/* Wiki Pages Row */}
            <div className="dc-rag-plan-row">
              <span className="dc-rag-plan-label">Wiki Pages</span>
              <div className="dc-rag-chip-wrap" data-testid="rag-wiki-chips">
                {plan.wikiPageIds.map((id) => {
                  const wp = wikiMap.get(id);
                  return (
                    <span key={`wp-${id}`} className="dc-chip is-active dc-rag-chip is-wiki">
                      <Icon name="bookOpen" size={11} />
                      <span>{wp?.title ?? `Wiki #${id}`}</span>
                      <button
                        type="button"
                        className="dc-rag-chip-x"
                        aria-label={`Remove wiki page ${wp?.title ?? id}`}
                        onClick={() => removeWikiPageId(id)}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </span>
                  );
                })}
                {suggestedWikiPages.map((wp) => (
                  <button
                    key={`sug-${wp.id}`}
                    type="button"
                    className="dc-chip dc-rag-suggested-chip"
                    onClick={() => addWikiPageId(wp.id)}
                    title="Semantic Wiki suggestion — click to attach"
                    data-testid={`rag-suggested-wiki-${wp.id}`}
                  >
                    <Icon name="plus" size={11} />
                    <span>
                      {wp.title}
                      {wp.similarity ? ` (${Math.round(wp.similarity * 100)}%)` : ""}
                    </span>
                  </button>
                ))}
                {availableWikiToAdd.length > 0 && (
                  <DropdownSelect
                    ariaLabel="Add wiki page to retrieval plan"
                    value=""
                    onChange={(val) => {
                      const num = Number.parseInt(val, 10);
                      if (num > 0) addWikiPageId(num);
                    }}
                    options={availableWikiToAdd.map((wp) => ({
                      value: String(wp.id),
                      label: wp.title,
                    }))}
                    placeholder="+ Wiki Page"
                    compact
                    className="dc-rag-mini-dropdown"
                    testId="rag-add-wiki-select"
                  />
                )}
              </div>
            </div>

            {/* Date Ranges Row */}
            <div className="dc-rag-plan-row">
              <span className="dc-rag-plan-label">Date Ranges</span>
              <div className="dc-rag-chip-wrap" data-testid="rag-dates-chips">
                {plan.dateRanges.map((r, idx) => (
                  <span
                    key={`${r.from}-${r.to}-${idx}`}
                    className="dc-chip is-active dc-rag-chip dc-mono"
                  >
                    <span>
                      {r.from === r.to ? r.from : `${r.from} → ${r.to}`}
                      {r.label && r.label !== r.from ? ` (${r.label})` : ""}
                    </span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Remove date range ${r.from} to ${r.to}`}
                      onClick={() => removeDateRange(idx)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ))}
                <span className="dc-rag-inline-add">
                  <input
                    type="date"
                    className="dc-input dc-rag-date-input dc-mono"
                    aria-label="Date range start"
                    value={rangeFromInput}
                    onChange={(e) => setRangeFromInput(e.target.value)}
                    data-testid="rag-range-from-input"
                  />
                  <span className="dc-muted-sm">→</span>
                  <input
                    type="date"
                    className="dc-input dc-rag-date-input dc-mono"
                    aria-label="Date range end"
                    value={rangeToInput}
                    onChange={(e) => setRangeToInput(e.target.value)}
                    data-testid="rag-range-to-input"
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={!rangeFromInput}
                    onClick={addDateRange}
                    data-testid="rag-add-range-btn"
                  >
                    Add
                  </button>
                </span>
              </div>
            </div>

            {/* Context Toggles */}
            <div className="dc-rag-toggles-row">
              <label
                className="dc-checkbox-label"
                title="Automatically pull journals linked via 'refer to the Journal of...' and incoming backlinks touching retrieved days"
              >
                <input
                  type="checkbox"
                  checked={includeCrossRefs}
                  onChange={(e) => setIncludeCrossRefs(e.target.checked)}
                  data-testid="rag-toggle-crossrefs"
                />
                <span>Include referenced journals</span>
              </label>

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
                title="Include matched Personal Wiki pages first as compressed long-term memory before raw journal excerpts"
              >
                <input
                  type="checkbox"
                  checked={wikiFirstCompression}
                  onChange={(e) => setWikiFirstCompression(e.target.checked)}
                  data-testid="rag-toggle-wikifirst"
                />
                <span>Prioritize Wiki summaries</span>
              </label>
            </div>
          </section>

          {/* Reused Wiki Prompt Relay Packing Controls & Live Token Meter */}
          <section className="dc-rag-section" aria-label="Context Packing Controls">
            <div className="dc-rag-packing-row">
              <div className="dc-rag-packing-group">
                <span className="dc-field-label">Bullet Cap</span>
                <div className="dc-segmented-group" role="group" aria-label="Bullet cap">
                  {WIKI_BULLET_CAPS.map((cap) => (
                    <button
                      key={cap}
                      type="button"
                      className={`dc-segmented-btn is-accent${bulletCap === cap ? " is-active" : ""}`}
                      aria-pressed={bulletCap === cap}
                      onClick={() => setBulletCap(cap)}
                      data-testid={`rag-cap-${cap}`}
                    >
                      {cap}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${bulletCap === "all" ? " is-active" : ""}`}
                    aria-pressed={bulletCap === "all"}
                    onClick={() => setBulletCap("all")}
                    data-testid="rag-cap-all"
                  >
                    All
                  </button>
                </div>
              </div>

              <div className="dc-rag-packing-group">
                <span className="dc-field-label">Excerpts</span>
                <div className="dc-segmented-group" role="group" aria-label="Excerpt mode">
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${excerptMode === "focused" ? " is-active" : ""}`}
                    aria-pressed={excerptMode === "focused"}
                    onClick={() => setExcerptMode("focused")}
                    data-testid="rag-excerpt-focused"
                  >
                    Focused
                  </button>
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${excerptMode === "full" ? " is-active" : ""}`}
                    aria-pressed={excerptMode === "full"}
                    onClick={() => setExcerptMode("full")}
                    data-testid="rag-excerpt-full"
                  >
                    Full Bullets
                  </button>
                </div>
              </div>

              {excerptMode === "focused" && (
                <div className="dc-rag-packing-group">
                  <span className="dc-field-label">Full Days</span>
                  <div className="dc-segmented-group" role="group" aria-label="Full days expansion limit">
                    {WIKI_FULL_DAY_LIMITS.map((lim) => (
                      <button
                        key={lim}
                        type="button"
                        className={`dc-segmented-btn is-accent${fullDayLimit === lim ? " is-active" : ""}`}
                        aria-pressed={fullDayLimit === lim}
                        onClick={() => setFullDayLimit(lim)}
                        data-testid={`rag-fulldays-${lim}`}
                      >
                        {lim}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="dc-rag-packing-group">
                <span className="dc-field-label">Pin Full Date</span>
                <span className="dc-rag-inline-add">
                  <input
                    type="date"
                    className="dc-input dc-rag-date-input dc-mono"
                    aria-label="Pin full date"
                    value={pinDateInput}
                    onChange={(e) => setPinDateInput(e.target.value)}
                    data-testid="rag-pin-date-input"
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={!pinDateInput}
                    onClick={handlePinInputAdd}
                    data-testid="rag-pin-date-btn"
                  >
                    Pin
                  </button>
                </span>
              </div>
            </div>

            {pinnedDates.length > 0 && (
              <div className="dc-rag-chip-wrap" style={{ marginTop: 8 }}>
                <span className="dc-muted-sm">Pinned Full Days:</span>
                {pinnedDates.map((d) => (
                  <span key={d} className="dc-chip is-active dc-rag-chip dc-mono">
                    <Icon name="pin" size={11} />
                    <span>{d}</span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Unpin date ${d}`}
                      onClick={() => togglePinDate(d)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Live Token Meter */}
            <div className="dc-rag-token-bar" data-testid="rag-token-meter">
              <span className="dc-mono">
                {generating
                  ? "Packing evidence…"
                  : generated
                    ? `Showing ${generated.includedBulletsCount} of ${generated.totalAvailableBullets} bullets · ${generated.fullDaysCount} full day${generated.fullDaysCount === 1 ? "" : "s"} · ${generated.includedWikiPagesCount} wiki · ~${generated.estimatedTokens.toLocaleString()} est. tokens`
                    : "Enter a question and click Plan to pack journal evidence."}
              </span>
              {generated && (
                <span className="dc-badge dc-mono">
                  {generated.retrievalMode === "hybrid" ? "Hybrid RRF" : "FTS5"}
                </span>
              )}
            </div>
          </section>

          {/* Collapsible Retrieved Evidence Preview */}
          <section
            className="dc-rag-section"
            aria-label="Retrieved Evidence Preview"
            data-testid="rag-evidence-preview"
          >
            <div className="dc-rag-evidence-header">
              <button
                type="button"
                className="dc-rag-evidence-toggle"
                aria-expanded={evidenceExpanded}
                onClick={() => setEvidenceExpanded((v) => !v)}
                data-testid="rag-evidence-toggle"
              >
                <Icon
                  name={evidenceExpanded ? "chevronDown" : "chevronRight"}
                  size={14}
                />
                <span>
                  Retrieved Evidence Preview (
                  {generated ? generated.evidenceItems.length : 0} bullets
                  {generated && generated.crossRefBulletsCount > 0
                    ? ` · ${generated.crossRefBulletsCount} cross-ref`
                    : ""}
                  )
                </span>
              </button>

              {excludedBulletIds.length > 0 && (
                <button
                  type="button"
                  className="dc-btn dc-btn-quiet dc-btn-sm"
                  onClick={() => setExcludedBulletIds([])}
                  data-testid="rag-restore-excluded-btn"
                >
                  Restore {excludedBulletIds.length} excluded
                </button>
              )}
            </div>

            {evidenceExpanded && (
              <div className="dc-rag-evidence-list" data-testid="rag-evidence-list">
                {!generated || generated.evidenceItems.length === 0 ? (
                  <p className="dc-muted-sm" style={{ margin: "6px 0" }}>
                    No evidence bullets packed yet. Plan a question or broaden
                    your Retrieval Plan filters.
                  </p>
                ) : (
                  generated.evidenceItems.map((item) => (
                    <div
                      key={item.bulletId}
                      className="dc-rag-evidence-item"
                      data-testid={`rag-evidence-item-${item.bulletId}`}
                    >
                      <div className="dc-rag-evidence-item-top">
                        <div className="dc-rag-evidence-meta">
                          <button
                            type="button"
                            className="dc-rag-date-link dc-mono"
                            onClick={() => onOpenDate(item.entryDate)}
                            title={`Open ${item.entryDate} in Day Reader`}
                            data-testid={`rag-evidence-date-${item.entryDate}`}
                          >
                            {item.entryDate}
                          </button>
                          <span className="dc-badge">
                            {BULLET_TYPE_LABELS[item.bulletType]}
                          </span>
                          <span className="dc-muted-sm dc-mono">
                            {item.moodName} ({item.moodValue.toFixed(1)})
                          </span>
                          {item.matchReasons.map((reason) => (
                            <span
                              key={reason}
                              className={`dc-rag-reason-badge is-${reason}`}
                            >
                              {RAG_MATCH_REASON_LABELS[reason]}
                            </span>
                          ))}
                          {item.crossRefNote && (
                            <span className="dc-badge dc-mono">
                              {item.crossRefNote}
                            </span>
                          )}
                        </div>

                        <div className="dc-rag-evidence-actions">
                          <button
                            type="button"
                            className={`dc-btn dc-btn-sm ${
                              item.isPinnedDate
                                ? "dc-btn-primary"
                                : "dc-btn-secondary"
                            }`}
                            onClick={() => togglePinDate(item.entryDate)}
                            title={
                              item.isPinnedDate
                                ? `Unpin ${item.entryDate} Full Day`
                                : `Pin ${item.entryDate} as Full Day`
                            }
                            data-testid={`rag-evidence-pin-${item.bulletId}`}
                          >
                            <Icon name="pin" size={11} />
                            {item.isPinnedDate ? "Pinned" : "Full Day"}
                          </button>
                          <button
                            type="button"
                            className="dc-icon-btn"
                            aria-label={`Exclude bullet ${item.bulletId}`}
                            title="Exclude this bullet from prompt"
                            onClick={() => handleExcludeBullet(item.bulletId)}
                            data-testid={`rag-evidence-exclude-${item.bulletId}`}
                          >
                            <Icon name="x" size={13} />
                          </button>
                        </div>
                      </div>
                      <p className="dc-rag-evidence-text">{item.excerpt}</p>
                    </div>
                  ))
                )}
              </div>
            )}
          </section>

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
              aria-label="Generated RAG prompt"
              className="dc-textarea dc-mono dc-rag-prompt-textarea"
              rows={11}
              value={generated?.promptText ?? ""}
              placeholder="Your grounded RAG prompt will appear here once you enter a question and click Plan..."
              data-testid="rag-prompt-output"
            />
          </section>
        </div>

        {/* Footer */}
        <div className="dc-modal-footer">
          <span className="dc-field-hint dc-mono" style={{ marginRight: "auto" }}>
            100% local · zero cloud API keys · paste into any external AI tool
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
