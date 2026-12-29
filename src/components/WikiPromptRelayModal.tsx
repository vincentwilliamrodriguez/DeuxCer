import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DataMode,
  MoodMode,
  WikiExcerptMode,
  WikiPageDetailResponse,
  WikiPromptRelayGenerateResponse,
  WikiPromptRelayPreviewResponse,
} from "../../shared/types.js";
import {
  WIKI_BULLET_CAPS,
  WIKI_DEFAULT_FULL_DAY_LIMIT,
  WIKI_FULL_DAY_LIMITS,
  WIKI_TEMPLATE_GROUPS,
} from "../../shared/constants.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import {
  fetchWikiSettings,
  generateWikiPromptRelayApi,
  previewWikiPromptRelayApi,
  updateWikiPageApi,
  updateWikiSettingsApi,
} from "../api/client.js";
import { Icon } from "./Icon.js";

interface SectionChipItem {
  id: string;
  text: string;
  enabled: boolean;
  isCustom: boolean;
}

function buildInitialSectionItems(
  sections: readonly string[],
): SectionChipItem[] {
  return sections.map((sec, idx) => ({
    id: `tpl-${idx}-${sec}`,
    text: sec,
    enabled: true,
    isCustom: false,
  }));
}

export interface WikiPromptRelayModalProps {
  open: boolean;
  pageDetail: WikiPageDetailResponse;
  initialRelayMode: "full" | "incremental";
  mode: DataMode;
  moodMode: MoodMode;
  onClose: () => void;
  onApplied: (updated: WikiPageDetailResponse) => void;
}

function getInitialTemplateGroup(detail: WikiPageDetailResponse) {
  if (detail.page.targetType === "life_event") {
    return WIKI_TEMPLATE_GROUPS.find((g) => g.id === "event")!;
  }
  const et = detail.page.entityType;
  if (et) {
    const found = WIKI_TEMPLATE_GROUPS.find((g) => g.entityTypes.includes(et));
    if (found) return found;
  }
  return WIKI_TEMPLATE_GROUPS[0]!;
}

export function WikiPromptRelayModal({
  open,
  pageDetail,
  initialRelayMode,
  mode,
  moodMode,
  onClose,
  onApplied,
}: WikiPromptRelayModalProps) {
  const isDemo = mode === "demo";
  const canIncremental = Boolean(pageDetail.page.lastDraftedAt);
  const templateGroup = getInitialTemplateGroup(pageDetail);

  const [relayMode, setRelayMode] = useState<"full" | "incremental">(
    initialRelayMode === "incremental" && canIncremental
      ? "incremental"
      : "full",
  );
  const [letAiDecide, setLetAiDecide] = useState<boolean>(true);
  const [sectionItems, setSectionItems] = useState<SectionChipItem[]>(() =>
    buildInitialSectionItems(templateGroup.sections),
  );
  const [customHeadingInput, setCustomHeadingInput] = useState("");
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);

  // Evidence controls
  const [bulletCap, setBulletCap] = useState<number | "all">("all");
  const [excerptMode, setExcerptMode] = useState<WikiExcerptMode>("focused");
  const [fullDayLimit, setFullDayLimit] = useState<number>(
    WIKI_DEFAULT_FULL_DAY_LIMIT,
  );
  const [pinnedDates, setPinnedDates] = useState<string[]>([]);
  const [pinDateInput, setPinDateInput] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");

  // Persistent global Custom Instructions
  const [showInstructions, setShowInstructions] = useState(false);
  const [customInstructions, setCustomInstructions] = useState("");
  const [savedInstructions, setSavedInstructions] = useState("");
  const [savingInstructions, setSavingInstructions] = useState(false);

  // Prompt generation state
  const [generated, setGenerated] =
    useState<WikiPromptRelayGenerateResponse | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "fallback">(
    "idle",
  );
  const [resetGeneration, setResetGeneration] = useState(0);

  // Paste-back & Diff Preview state
  const [rawPaste, setRawPaste] = useState("");
  const [preview, setPreview] =
    useState<WikiPromptRelayPreviewResponse | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [pasteError, setPasteError] = useState<string | null>(null);

  const genSeqRef = useRef(0);
  const modalRef = useRef<HTMLDivElement | null>(null);
  const promptTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [reorderAnnounce, setReorderAnnounce] = useState("");
  const [confirmCloseDirty, setConfirmCloseDirty] = useState(false);

  const requestClose = () => {
    if (applying) return;
    if (rawPaste.trim() && !confirmCloseDirty) {
      setConfirmCloseDirty(true);
      return;
    }
    setConfirmCloseDirty(false);
    onClose();
  };

  useModalFocusTrap(open, modalRef, {
    onEscape: requestClose,
  });

  // Reset modal state on open
  useEffect(() => {
    if (!open) {
      setResetGeneration(0);
      return;
    }
    const grp = getInitialTemplateGroup(pageDetail);
    setRelayMode(
      initialRelayMode === "incremental" && Boolean(pageDetail.page.lastDraftedAt)
        ? "incremental"
        : "full",
    );
    setLetAiDecide(true);
    setSectionItems(buildInitialSectionItems(grp.sections));
    setCustomHeadingInput("");
    setDragIndex(null);
    setDragOverIndex(null);
    setBulletCap("all");
    setExcerptMode("focused");
    setFullDayLimit(WIKI_DEFAULT_FULL_DAY_LIMIT);
    setPinnedDates([]);
    setPinDateInput("");
    setDateFrom("");
    setDateTo("");
    setRawPaste("");
    setPreview(null);
    setErrorMsg(null);
    setPasteError(null);
    setCopyStatus("idle");
    setResetGeneration((g) => g + 1);

    fetchWikiSettings(mode)
      .then((res) => {
        setCustomInstructions(res.customInstructions);
        setSavedInstructions(res.customInstructions);
        if (res.customInstructions.trim()) {
          setShowInstructions(true);
        }
      })
      .catch(() => {
        // non-fatal
      });
  }, [
    open,
    pageDetail.page.id,
    pageDetail.page.lastDraftedAt,
    pageDetail.page.entityType,
    initialRelayMode,
    mode,
  ]);

  const regeneratePrompt = useCallback(async () => {
    if (!open) return;
    const seq = ++genSeqRef.current;
    setGenerating(true);
    setErrorMsg(null);
    try {
      const res = await generateWikiPromptRelayApi(
        pageDetail.page.id,
        {
          mode: relayMode,
          letAiDecide,
          templateSections: letAiDecide
            ? undefined
            : sectionItems.filter((s) => s.enabled).map((s) => s.text),
          customHeadings: letAiDecide ? undefined : [],
          maxBullets: bulletCap === "all" ? undefined : bulletCap,
          includeAll: bulletCap === "all",
          excerptMode,
          fullDayLimit: excerptMode === "focused" ? fullDayLimit : undefined,
          pinnedDates:
            excerptMode === "focused" && pinnedDates.length > 0
              ? pinnedDates
              : undefined,
          dateFrom: dateFrom || undefined,
          dateTo: dateTo || undefined,
        },
        { moodMode, mode },
      );
      if (genSeqRef.current !== seq) return;
      setGenerated(res);
    } catch (err) {
      if (genSeqRef.current !== seq) return;
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to generate wiki prompt.",
      );
    } finally {
      if (genSeqRef.current === seq) setGenerating(false);
    }
  }, [
    open,
    pageDetail.page.id,
    relayMode,
    letAiDecide,
    sectionItems,
    bulletCap,
    excerptMode,
    fullDayLimit,
    pinnedDates,
    dateFrom,
    dateTo,
    moodMode,
    mode,
  ]);

  // Regenerate live whenever controls or saved global instructions change (only after open reset)
  useEffect(() => {
    if (!open || resetGeneration === 0) return;
    void regeneratePrompt();
  }, [open, resetGeneration, regeneratePrompt, savedInstructions]);

  if (!open) return null;

  async function handleSaveCustomInstructions() {
    if (isDemo) return;
    setSavingInstructions(true);
    setErrorMsg(null);
    try {
      const res = await updateWikiSettingsApi({ customInstructions });
      setCustomInstructions(res.customInstructions);
      setSavedInstructions(res.customInstructions);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Failed to save custom instructions.",
      );
    } finally {
      setSavingInstructions(false);
    }
  }

  function handleToggleSectionItem(id: string) {
    setSectionItems((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, enabled: !item.enabled } : item,
      ),
    );
  }

  function handleRemoveCustomHeading(id: string) {
    setSectionItems((prev) => prev.filter((item) => item.id !== id));
  }

  function handleAddCustomHeading() {
    const clean = customHeadingInput.trim();
    if (!clean) return;
    const exists = sectionItems.some(
      (item) => item.text.toLowerCase() === clean.toLowerCase(),
    );
    if (!exists) {
      setSectionItems((prev) => [
        ...prev,
        {
          id: `custom-${Date.now()}-${clean}`,
          text: clean,
          enabled: true,
          isCustom: true,
        },
      ]);
    }
    setCustomHeadingInput("");
  }

  function handleSectionDragStart(
    e: React.DragEvent<HTMLDivElement>,
    idx: number,
  ) {
    setDragIndex(idx);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", String(idx));
  }

  function handleSectionDragOver(
    e: React.DragEvent<HTMLDivElement>,
    idx: number,
  ) {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (dragOverIndex !== idx) {
      setDragOverIndex(idx);
    }
  }

  function handleSectionDrop(
    e: React.DragEvent<HTMLDivElement>,
    toIdx: number,
  ) {
    e.preventDefault();
    const raw = e.dataTransfer.getData("text/plain");
    const parsed = raw ? Number.parseInt(raw, 10) : NaN;
    const fromIdx =
      dragIndex !== null ? dragIndex : Number.isInteger(parsed) ? parsed : null;
    if (fromIdx !== null && fromIdx !== toIdx) {
      setSectionItems((prev) => {
        if (
          fromIdx < 0 ||
          fromIdx >= prev.length ||
          toIdx < 0 ||
          toIdx >= prev.length
        ) {
          return prev;
        }
        const next = [...prev];
        const [moved] = next.splice(fromIdx, 1);
        if (!moved) return prev;
        next.splice(toIdx, 0, moved);
        return next;
      });
    }
    setDragIndex(null);
    setDragOverIndex(null);
  }

  function handleSectionDragEnd() {
    setDragIndex(null);
    setDragOverIndex(null);
  }

  function handleAddPinnedDate() {
    const clean = pinDateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    setPinnedDates((prev) =>
      prev.includes(clean) ? prev : [...prev, clean].sort(),
    );
    setPinDateInput("");
  }

  function handleRemovePinnedDate(date: string) {
    setPinnedDates((prev) => prev.filter((d) => d !== date));
  }

  async function handleCopyPrompt() {
    if (!generated?.promptText) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(generated.promptText);
        setCopyStatus("copied");
        window.setTimeout(() => setCopyStatus("idle"), 1800);
        return;
      }
    } catch {
      // Fall through to textarea selection fallback
    }
    const ta = promptTextareaRef.current;
    if (ta) {
      ta.focus();
      ta.select();
      try {
        if (document.execCommand("copy")) {
          setCopyStatus("copied");
          window.setTimeout(() => setCopyStatus("idle"), 1800);
          return;
        }
      } catch {
        // ignore
      }
    }
    setCopyStatus("fallback");
    window.setTimeout(() => setCopyStatus("idle"), 2600);
  }

  async function handlePreviewDiff() {
    if (!rawPaste.trim()) {
      setPasteError(
        "Paste the AI response (leading ```json Info block + raw Markdown body) before previewing.",
      );
      return;
    }
    setPreviewing(true);
    setPasteError(null);
    setErrorMsg(null);
    try {
      const res = await previewWikiPromptRelayApi(
        pageDetail.page.id,
        rawPaste,
        mode,
      );
      setPreview(res);
    } catch (err) {
      setPreview(null);
      setPasteError(
        err instanceof Error ? err.message : "Failed to parse Prompt Relay response.",
      );
    } finally {
      setPreviewing(false);
    }
  }

  async function handleApplyDraft() {
    if (isDemo || !preview) return;
    setApplying(true);
    setErrorMsg(null);
    try {
      const updated = await updateWikiPageApi(
        pageDetail.page.id,
        {
          bodyMd: preview.cleanedMarkdown,
          customFacts: preview.proposedInfo,
          source: "prompt_relay",
          markDrafted: true,
          summary:
            relayMode === "incremental"
              ? `Incremental Prompt Relay update (+${pageDetail.newMentionsCount} new mentions)`
              : "Full Prompt Relay draft",
        },
        moodMode,
      );
      onApplied(updated);
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : "Failed to apply wiki draft.",
      );
    } finally {
      setApplying(false);
    }
  }

  const instructionsDirty =
    customInstructions.trim() !== savedInstructions.trim();

  return (
    <div
      className="dc-modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={modalRef}
        className="dc-modal dc-modal-xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-wiki-relay-modal-title"
        data-testid="wiki-prompt-relay-modal"
      >
        <div className="dc-modal-header">
          <div>
            <h2 id="dc-wiki-relay-modal-title" className="dc-modal-title">
              Wiki Prompt Relay — {pageDetail.page.title}
            </h2>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Close wiki prompt relay modal"
            onClick={requestClose}
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="dc-modal-body">
          {confirmCloseDirty && (
            <div className="dc-alert is-warning" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">
                  Discard your unapplied pasted AI draft?
                </div>
              </div>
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
          )}
          {errorMsg && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{errorMsg}</div>
              </div>
            </div>
          )}

          {/* Mode + Sections Config */}
          <div className="dc-settings-section">
            <div className="dc-wiki-relay-top-controls">
              <div className="dc-wiki-relay-control-group">
                <span className="dc-field-label">Draft Mode</span>
                <div className="dc-segmented-group" role="group" aria-label="Draft mode">
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${relayMode === "full" ? " is-active" : ""}`}
                    onClick={() => setRelayMode("full")}
                    data-testid="wiki-relay-mode-full"
                  >
                    Full Draft / Rewrite
                  </button>
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${relayMode === "incremental" ? " is-active" : ""}`}
                    disabled={!canIncremental}
                    title={
                      canIncremental
                        ? "Pack existing article + only mentions added since last draft"
                        : "Available after applying your first Prompt Relay draft"
                    }
                    onClick={() => setRelayMode("incremental")}
                    data-testid="wiki-relay-mode-incremental"
                  >
                    Incremental Update
                    {pageDetail.newMentionsCount > 0 && (
                      <span className="dc-btn-pill-count">
                        +{pageDetail.newMentionsCount}
                      </span>
                    )}
                  </button>
                </div>
              </div>

              <div className="dc-wiki-relay-control-group">
                <span className="dc-field-label">Section Structure</span>
                <div className="dc-segmented-group" role="group" aria-label="Section structure">
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${letAiDecide ? " is-active" : ""}`}
                    onClick={() => setLetAiDecide(true)}
                    data-testid="wiki-relay-ai-sections"
                  >
                    Let AI decide
                  </button>
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${!letAiDecide ? " is-active" : ""}`}
                    onClick={() => setLetAiDecide(false)}
                    data-testid="wiki-relay-template-sections"
                  >
                    Select from Template ({templateGroup.label})
                  </button>
                </div>
              </div>
            </div>

            {!letAiDecide && (
              <div
                className="dc-wiki-template-picker"
                data-testid="wiki-template-picker"
              >
                <div className="dc-muted-sm">
                  <strong>Lead Paragraph</strong> is always mandatory. Toggle
                  optional <code className="dc-wiki-inline-code">##</code>{" "}
                  sections, drag to reorder, or add custom headings:
                </div>
                <div className="dc-chip-row">
                  {sectionItems.map((item, idx) => (
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => handleSectionDragStart(e, idx)}
                      onDragOver={(e) => handleSectionDragOver(e, idx)}
                      onDrop={(e) => handleSectionDrop(e, idx)}
                      onDragEnd={handleSectionDragEnd}
                      className={`dc-chip dc-wiki-section-chip${item.enabled ? " is-active" : ""}${dragIndex === idx ? " is-dragging" : ""}${dragOverIndex === idx && dragIndex !== idx ? " is-drag-over" : ""}`}
                      data-testid={`wiki-section-chip-${idx}`}
                      title="Drag to reorder section"
                    >
                      <span
                        className="dc-wiki-drag-handle"
                        aria-hidden="true"
                      >
                        <Icon name="gripVertical" size={11} />
                      </span>
                      <button
                        type="button"
                        className="dc-wiki-section-toggle"
                        onClick={() => handleToggleSectionItem(item.id)}
                        aria-pressed={item.enabled}
                      >
                        <Icon name={item.enabled ? "check" : "plus"} size={11} />
                        <span>{item.text}</span>
                      </button>
                      <button
                        type="button"
                        className="dc-entity-pill-x"
                        disabled={idx === 0}
                        aria-label={`Move ${item.text} earlier`}
                        title="Move earlier"
                        onClick={() => {
                          if (idx === 0) return;
                          setSectionItems((prev) => {
                            const next = [...prev];
                            const [moved] = next.splice(idx, 1);
                            next.splice(idx - 1, 0, moved);
                            return next;
                          });
                          setReorderAnnounce(
                            `Moved ${item.text} to position ${idx}`,
                          );
                        }}
                      >
                        ←
                      </button>
                      <button
                        type="button"
                        className="dc-entity-pill-x"
                        disabled={idx === sectionItems.length - 1}
                        aria-label={`Move ${item.text} later`}
                        title="Move later"
                        onClick={() => {
                          if (idx >= sectionItems.length - 1) return;
                          setSectionItems((prev) => {
                            const next = [...prev];
                            const [moved] = next.splice(idx, 1);
                            next.splice(idx + 1, 0, moved);
                            return next;
                          });
                          setReorderAnnounce(
                            `Moved ${item.text} to position ${idx + 2}`,
                          );
                        }}
                      >
                        →
                      </button>
                      {item.isCustom && (
                        <button
                          type="button"
                          className="dc-entity-pill-x"
                          onClick={() => handleRemoveCustomHeading(item.id)}
                          aria-label={`Remove custom heading ${item.text}`}
                          title="Remove custom heading"
                        >
                          <Icon name="x" size={11} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <span className="dc-sr-only" role="status" aria-live="polite">
                  {reorderAnnounce}
                </span>
                <div className="dc-inline-form-row" style={{ maxWidth: 420 }}>
                  <input
                    type="text"
                    aria-label="Add custom section heading"
                    className="dc-input dc-input-xs"
                    placeholder="Add custom heading (e.g. Shared Projects)…"
                    value={customHeadingInput}
                    onChange={(e) => setCustomHeadingInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddCustomHeading();
                      }
                    }}
                    data-testid="wiki-custom-heading-input"
                  />
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-xs"
                    onClick={handleAddCustomHeading}
                    data-testid="wiki-custom-heading-add"
                  >
                    Add Heading
                  </button>
                </div>
              </div>
            )}

            {/* Minimal Evidence Packing Controls + Live Token Meter */}
            <div className="dc-wiki-evidence-bar">
              <div className="dc-wiki-relay-control-group">
                <span className="dc-field-label">Bullet Cap</span>
                <div className="dc-segmented-group" role="group" aria-label="Bullet cap">
                  {WIKI_BULLET_CAPS.map((cap) => (
                    <button
                      key={cap}
                      type="button"
                      className={`dc-segmented-btn is-accent${bulletCap === cap ? " is-active" : ""}`}
                      onClick={() => setBulletCap(cap)}
                      data-testid={`wiki-cap-${cap}`}
                    >
                      {cap}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${bulletCap === "all" ? " is-active" : ""}`}
                    onClick={() => setBulletCap("all")}
                    data-testid="wiki-cap-all"
                  >
                    All
                  </button>
                </div>
              </div>

              <div className="dc-wiki-relay-control-group">
                <span className="dc-field-label">Excerpt Mode</span>
                <div className="dc-segmented-group" role="group" aria-label="Excerpt mode">
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${excerptMode === "focused" ? " is-active" : ""}`}
                    onClick={() => setExcerptMode("focused")}
                    data-testid="wiki-excerpt-focused"
                  >
                    Focused Excerpts
                  </button>
                  <button
                    type="button"
                    className={`dc-segmented-btn is-accent${excerptMode === "full" ? " is-active" : ""}`}
                    onClick={() => setExcerptMode("full")}
                    data-testid="wiki-excerpt-full"
                  >
                    Full Bullets
                  </button>
                </div>
              </div>

              {excerptMode === "focused" && (
                <>
                  <div className="dc-wiki-relay-control-group">
                    <span className="dc-field-label">Full Days</span>
                    <div className="dc-segmented-group" role="group" aria-label="Auto full-text days">
                      {WIKI_FULL_DAY_LIMITS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`dc-segmented-btn is-accent${fullDayLimit === n ? " is-active" : ""}`}
                          onClick={() => setFullDayLimit(n)}
                          data-testid={`wiki-fulldays-${n}`}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="dc-wiki-relay-control-group">
                    <span className="dc-field-label">Pin Full Date</span>
                    <div className="dc-inline-mini-form">
                      <input
                        type="date"
                        className="dc-input dc-input-xs"
                        aria-label="Pin full-text date"
                        value={pinDateInput}
                        onChange={(e) => setPinDateInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddPinnedDate();
                          }
                        }}
                        data-testid="wiki-pin-date-input"
                      />
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        disabled={!/^\d{4}-\d{2}-\d{2}$/.test(pinDateInput)}
                        onClick={handleAddPinnedDate}
                        data-testid="wiki-pin-date-btn"
                      >
                        Pin
                      </button>
                    </div>
                    {pinnedDates.length > 0 && (
                      <div className="dc-chip-row" style={{ marginTop: 4 }}>
                        {pinnedDates.map((d) => (
                          <span key={d} className="dc-badge dc-mono">
                            {d}
                            <button
                              type="button"
                              className="dc-entity-pill-x"
                              aria-label={`Unpin date ${d}`}
                              onClick={() => handleRemovePinnedDate(d)}
                            >
                              <Icon name="x" size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="dc-wiki-relay-control-group">
                <span className="dc-field-label">Date Range (optional)</span>
                <div className="dc-inline-mini-form">
                  <input
                    type="date"
                    className="dc-input dc-input-xs"
                    aria-label="Evidence date from"
                    max={dateTo || undefined}
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                  />
                  <span className="dc-muted-sm">→</span>
                  <input
                    type="date"
                    className="dc-input dc-input-xs"
                    aria-label="Evidence date to"
                    min={dateFrom || undefined}
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                  />
                  {(dateFrom || dateTo) && (
                    <button
                      type="button"
                      className="dc-btn dc-btn-ghost dc-btn-xs"
                      onClick={() => {
                        setDateFrom("");
                        setDateTo("");
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <div
                className="dc-wiki-token-meter dc-mono"
                data-testid="wiki-token-meter"
              >
                {generating
                  ? "Packing evidence…"
                  : generated
                    ? `Showing ${generated.includedBulletsCount} of ${generated.totalAvailableBullets} mentions${excerptMode === "focused" && generated.fullDaysCount > 0 ? ` · ${generated.fullDaysCount} full day${generated.fullDaysCount === 1 ? "" : "s"}` : ""} · ~${generated.estimatedTokens.toLocaleString()} est. tokens`
                    : "—"}
              </div>
            </div>

            {/* Persistent Global Custom Instructions */}
            <div className="dc-wiki-instructions-bar">
              <button
                type="button"
                className="dc-btn dc-btn-ghost dc-btn-xs"
                onClick={() => setShowInstructions((v) => !v)}
                data-testid="wiki-toggle-instructions-btn"
              >
                <Icon
                  name={showInstructions ? "chevronDown" : "chevronRight"}
                  size={12}
                />
                Global Custom Instructions{" "}
                {savedInstructions.trim() ? "(active)" : "(optional)"}
              </button>

              {showInstructions && (
                <div className="dc-wiki-instructions-box">
                  <textarea
                    className="dc-textarea"
                    rows={2}
                    disabled={isDemo}
                    placeholder="Appended to every Wiki Prompt Relay (e.g. 'Write in warm, concise third-person prose; avoid bullet spam.')…"
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    data-testid="wiki-custom-instructions-input"
                  />
                  {!isDemo && (
                    <div className="dc-inline-form-row" style={{ justifyContent: "space-between" }}>
                      <span className="dc-muted-sm">
                        Saved globally in Settings and applied to all Wiki pages.
                      </span>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        disabled={savingInstructions || !instructionsDirty}
                        onClick={() => void handleSaveCustomInstructions()}
                        data-testid="wiki-save-instructions-btn"
                      >
                        {savingInstructions
                          ? "Saving…"
                          : instructionsDirty
                            ? "Save Instructions"
                            : "Saved"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Step 1: Copy Generated Prompt */}
          <div className="dc-settings-section">
            <div className="dc-settings-section-head">
              <h3 className="dc-settings-section-title">
                1. Copy Prompt for Your Web LLM / Ollama
              </h3>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-xs"
                disabled={!generated?.promptText}
                onClick={() => void handleCopyPrompt()}
                data-testid="wiki-copy-prompt-btn"
              >
                <Icon name={copyStatus === "copied" ? "check" : "copy"} size={12} />
                {copyStatus === "copied"
                  ? "Copied!"
                  : copyStatus === "fallback"
                    ? "Selected — Ctrl+C"
                    : "Copy Prompt"}
              </button>
            </div>
            <textarea
              ref={promptTextareaRef}
              className="dc-textarea dc-mono"
              rows={8}
              readOnly
              value={generated?.promptText ?? ""}
              data-testid="wiki-relay-prompt-text"
            />
          </div>

          {/* Step 2: Paste Hybrid Response (Info JSON + Markdown) & Preview Diff */}
          <div className="dc-settings-section">
            <div className="dc-settings-section-head">
              <h3 className="dc-settings-section-title">
                2. Paste Response (Info JSON + Markdown) &amp; Preview Diff
              </h3>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-xs"
                disabled={previewing || !rawPaste.trim()}
                onClick={() => void handlePreviewDiff()}
                data-testid="wiki-preview-diff-btn"
              >
                <Icon name="sparkles" size={12} />
                {previewing ? "Validating…" : "Validate & Preview Diff"}
              </button>
            </div>
            <textarea
              className="dc-textarea dc-mono"
              rows={6}
              placeholder={'Paste the two-part AI output here (legacy { "info", "bodyMd" } JSON also accepted):\n```json\n[{ "label": "Role", "value": "Classmate" }]\n```\n\nLead paragraph.[2024-08-30][2024-09-26]'}
              value={rawPaste}
              onChange={(e) => {
                setRawPaste(e.target.value);
                if (preview) setPreview(null);
                if (pasteError) setPasteError(null);
              }}
              data-testid="wiki-relay-paste-input"
            />

            {pasteError && (
              <div
                className="dc-alert is-error"
                role="alert"
                data-testid="wiki-paste-error"
              >
                <div className="dc-alert-content">
                  <div className="dc-alert-body">{pasteError}</div>
                </div>
              </div>
            )}

            {preview && (
              <div
                className="dc-wiki-diff-preview"
                data-testid="wiki-diff-preview"
              >
                {/* Info Diff Preview */}
                <div
                  className="dc-wiki-info-diff-box"
                  data-testid="wiki-info-diff-preview"
                >
                  <div className="dc-field-label">
                    Info Updates ({preview.proposedInfo.length} item
                    {preview.proposedInfo.length === 1 ? "" : "s"} — replaces
                    existing Info)
                  </div>
                  {preview.infoDiff.length === 0 ? (
                    <div className="dc-muted-sm">
                      No Info items proposed (existing Info will be cleared).
                    </div>
                  ) : (
                    <div className="dc-wiki-info-diff-list dc-mono">
                      {preview.infoDiff.map((item, idx) => (
                        <div
                          key={`${item.label}-${idx}`}
                          className={`dc-wiki-info-diff-row is-${item.kind}`}
                        >
                          <span className="dc-wiki-diff-prefix">
                            {item.kind === "added"
                              ? "+"
                              : item.kind === "removed"
                                ? "-"
                                : item.kind === "changed"
                                  ? "~"
                                  : " "}
                          </span>
                          <span className="dc-wiki-info-diff-label">
                            {item.label}:
                          </span>
                          <span className="dc-wiki-info-diff-val">
                            {item.kind === "changed"
                              ? `${item.oldValue} → ${item.newValue}`
                              : item.kind === "removed"
                                ? item.oldValue
                                : item.newValue}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="dc-wiki-diff-stats">
                  <span className="dc-badge dc-badge-positive dc-mono">
                    +{preview.stats.added} added
                  </span>
                  <span className="dc-badge dc-badge-negative dc-mono">
                    -{preview.stats.removed} removed
                  </span>
                  <span className="dc-badge dc-mono">
                    {preview.stats.unchanged} unchanged
                  </span>
                  <span className="dc-muted-sm">
                    · {preview.resolvedLinks.length} wiki-link(s) ·{" "}
                    {preview.dateCitations.length} date citation(s)
                  </span>
                </div>

                {preview.resolvedLinks.length > 0 && (
                  <div className="dc-chip-row">
                    {preview.resolvedLinks.map((lnk, idx) => (
                      <span
                        key={`${lnk.rawLabel}-${idx}`}
                        className={`dc-badge${lnk.hasWikiPage ? " dc-badge-positive" : " dc-badge-warning"}`}
                      >
                        [[{lnk.rawLabel}]]{" "}
                        {lnk.hasWikiPage
                          ? "→ Wiki"
                          : lnk.targetType
                            ? "→ Red link"
                            : "→ Unmatched"}
                      </span>
                    ))}
                  </div>
                )}

                <div className="dc-wiki-diff-lines dc-mono">
                  {preview.diffLines.map((line, idx) => (
                    <div
                      key={idx}
                      className={`dc-wiki-diff-line is-${line.kind}`}
                    >
                      <span className="dc-wiki-diff-prefix">
                        {line.kind === "added"
                          ? "+"
                          : line.kind === "removed"
                            ? "-"
                            : " "}
                      </span>
                      <span className="dc-wiki-diff-text">
                        {line.text || " "}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="dc-modal-footer">
          <button
            type="button"
            className="dc-btn dc-btn-secondary"
            onClick={requestClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-primary"
            disabled={isDemo || applying || !preview}
            title={
              isDemo
                ? "Switch to Live mode to save wiki drafts"
                : !preview
                  ? "Paste and validate an AI response first"
                  : "Save this draft as a new revision"
            }
            onClick={() => void handleApplyDraft()}
            data-testid="wiki-apply-draft-btn"
          >
            <Icon name="check" size={13} />
            {applying ? "Saving Draft…" : "Apply & Save Draft"}
          </button>
        </div>
      </div>
    </div>
  );
}
