import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type {
  DataMode,
  EntityType,
  LifeEventCategory,
  MoodMode,
  WikiCustomFact,
  WikiHubResponse,
  WikiPageDetailResponse,
  WikiRevisionRecord,
  WikiTargetType,
  WikiTypographySettings,
} from "../../shared/types.js";
import {
  DEFAULT_WIKI_TYPOGRAPHY,
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  ENTITY_TYPES,
  LIFE_EVENT_CATEGORIES,
  LIFE_EVENT_CATEGORY_COLORS,
  LIFE_EVENT_CATEGORY_LABELS,
} from "../../shared/constants.js";
import {
  deleteWikiPageApi,
  fetchWikiHub,
  fetchWikiPageDetail,
  fetchWikiRevisions,
  fetchWikiSettings,
  restoreWikiRevisionApi,
  updateWikiPageApi,
} from "../api/client.js";
import { DropdownSelect, type DropdownOption } from "./DropdownSelect.js";
import { Icon } from "./Icon.js";
import { WikiInfobox } from "./WikiInfobox.js";
import {
  computeClientLineDiff,
  extractTocHeadings,
  WikiMarkdownArticle,
} from "./wikiMarkdown.js";
import { WikiPromptRelayModal } from "./WikiPromptRelayModal.js";

const WikiEditor = lazy(() => import("./WikiEditor.js"));

const HUB_SORT_OPTIONS: DropdownOption[] = [
  { value: "updated", label: "Sort: Updated" },
  { value: "stale", label: "Sort: New Mentions" },
  { value: "mentions", label: "Sort: Mentions" },
  { value: "name", label: "Sort: Name" },
];

export interface WikiViewProps {
  mode: DataMode;
  moodMode: MoodMode;
  selectedPageId: number | null;
  refreshTick: number;
  onSelectPageId: (pageId: number | null) => void;
  onOpenEntity: (entityId: number) => void;
  onOpenLifeEvent: (eventId: number) => void;
  onOpenDate: (isoDate: string) => void;
  onNavigateTab: (tab: "entities" | "events") => void;
  onMutated: () => void;
}

function formatDateTimeShort(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return iso.slice(0, 16).replace("T", " ");
  const d = new Date(ms);
  return `${d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })} ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}

export function WikiView({
  mode,
  moodMode,
  selectedPageId,
  refreshTick,
  onSelectPageId,
  onOpenEntity,
  onOpenLifeEvent,
  onOpenDate,
  onNavigateTab,
  onMutated,
}: WikiViewProps) {
  const isDemo = mode === "demo";

  // Hub state
  const [search, setSearch] = useState("");
  const [targetFilter, setTargetFilter] = useState<WikiTargetType | "">("");
  const [entityTypeFilter, setEntityTypeFilter] = useState<EntityType | "">("");
  const [categoryFilter, setCategoryFilter] = useState<LifeEventCategory | "">("");
  const [staleOnly, setStaleOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"updated" | "name" | "mentions" | "stale">(
    "updated",
  );
  const [hub, setHub] = useState<WikiHubResponse | null>(null);
  const [loadingHub, setLoadingHub] = useState(true);

  // Selected page state
  const [detail, setDetail] = useState<WikiPageDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [tocOpen, setTocOpen] = useState(true);
  const [editing, setEditing] = useState(false);
  const [savingBody, setSavingBody] = useState(false);
  const [savingFacts, setSavingFacts] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Prompt Relay modal state
  const [relayOpen, setRelayOpen] = useState(false);
  const [relayInitialMode, setRelayInitialMode] = useState<
    "full" | "incremental"
  >("full");

  // Revisions panel state
  const [revisionsOpen, setRevisionsOpen] = useState(false);
  const [revisions, setRevisions] = useState<WikiRevisionRecord[]>([]);
  const [loadingRevisions, setLoadingRevisions] = useState(false);
  const [inspectRevId, setInspectRevId] = useState<number | null>(null);
  const [restoringRev, setRestoringRev] = useState(false);
  const [typography, setTypography] = useState<WikiTypographySettings>(
    DEFAULT_WIKI_TYPOGRAPHY,
  );

  useEffect(() => {
    let active = true;
    fetchWikiSettings(mode)
      .then((res) => {
        if (active && res.typography) setTypography(res.typography);
      })
      .catch(() => {
        // non-fatal
      });
    return () => {
      active = false;
    };
  }, [mode, refreshTick]);

  const [notice, setNotice] = useState<{
    kind: "success" | "error" | "warning";
    message: string;
  } | null>(null);

  const hubSeqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const loadHub = useCallback(async () => {
    const seq = ++hubSeqRef.current;
    setLoadingHub(true);
    try {
      const res = await fetchWikiHub({
        q: search.trim() || undefined,
        targetType: targetFilter || undefined,
        entityType:
          targetFilter !== "life_event" && entityTypeFilter
            ? entityTypeFilter
            : undefined,
        category:
          targetFilter === "life_event" && categoryFilter
            ? categoryFilter
            : undefined,
        staleOnly,
        sortBy,
        mode,
      });
      if (hubSeqRef.current !== seq) return;
      setHub(res);
    } catch (err) {
      if (hubSeqRef.current !== seq) return;
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to load Wiki hub.",
      });
    } finally {
      if (hubSeqRef.current === seq) setLoadingHub(false);
    }
  }, [search, targetFilter, entityTypeFilter, categoryFilter, staleOnly, sortBy, mode]);

  const loadDetail = useCallback(
    async (pageId: number | null) => {
      if (!pageId) {
        setDetail(null);
        return;
      }
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      try {
        const res = await fetchWikiPageDetail(pageId, { moodMode, mode });
        if (detailSeqRef.current !== seq) return;
        setDetail(res);
      } catch (err) {
        if (detailSeqRef.current !== seq) return;
        setDetail(null);
        setNotice({
          kind: "error",
          message:
            err instanceof Error ? err.message : "Failed to load wiki page.",
        });
      } finally {
        if (detailSeqRef.current === seq) setLoadingDetail(false);
      }
    },
    [moodMode, mode],
  );

  const loadRevisions = useCallback(
    async (pageId: number) => {
      setLoadingRevisions(true);
      try {
        const res = await fetchWikiRevisions(pageId, { limit: 30, mode });
        setRevisions(res.revisions);
        setInspectRevId((prev) =>
          prev && res.revisions.some((r) => r.id === prev)
            ? prev
            : res.revisions[0]?.id ?? null,
        );
      } catch (err) {
        setRevisions([]);
        setNotice({
          kind: "error",
          message:
            err instanceof Error
              ? err.message
              : "Failed to load revision history.",
        });
      } finally {
        setLoadingRevisions(false);
      }
    },
    [mode],
  );

  useEffect(() => {
    void loadHub();
  }, [loadHub, refreshTick]);

  useEffect(() => {
    setEditing(false);
    setRevisionsOpen(false);
    setConfirmDelete(false);
    setNotice(null);
  }, [selectedPageId, mode]);

  useEffect(() => {
    void loadDetail(selectedPageId);
  }, [selectedPageId, loadDetail, refreshTick]);

  useEffect(() => {
    if (revisionsOpen && selectedPageId) {
      void loadRevisions(selectedPageId);
    }
  }, [revisionsOpen, selectedPageId, loadRevisions]);

  const tocHeadings = useMemo(
    () => (detail?.page.bodyMd ? extractTocHeadings(detail.page.bodyMd) : []),
    [detail?.page.bodyMd],
  );

  async function handleSaveArticle(bodyMd: string, summary: string) {
    if (isDemo || !detail) return;
    setSavingBody(true);
    setNotice(null);
    try {
      const updated = await updateWikiPageApi(
        detail.page.id,
        {
          bodyMd,
          source: "manual",
          summary: summary || undefined,
        },
        moodMode,
      );
      setDetail(updated);
      setEditing(false);
      onMutated();
      void loadHub();
      setNotice({ kind: "success", message: "Wiki article saved." });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to save wiki article.",
      });
    } finally {
      setSavingBody(false);
    }
  }

  async function handleSaveCustomFacts(facts: WikiCustomFact[]) {
    if (isDemo || !detail) return;
    setSavingFacts(true);
    setNotice(null);
    try {
      const updated = await updateWikiPageApi(
        detail.page.id,
        {
          customFacts: facts,
          source: "manual",
          summary: "Updated Info",
        },
        moodMode,
      );
      setDetail(updated);
      onMutated();
      await Promise.all([
        loadHub(),
        revisionsOpen ? loadRevisions(detail.page.id) : Promise.resolve(),
      ]);
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to update Info.",
      });
    } finally {
      setSavingFacts(false);
    }
  }

  async function handleRestoreRevision(revId: number) {
    if (isDemo || !detail) return;
    setRestoringRev(true);
    setNotice(null);
    try {
      const updated = await restoreWikiRevisionApi(
        detail.page.id,
        revId,
        moodMode,
      );
      setDetail(updated);
      onMutated();
      await Promise.all([loadHub(), loadRevisions(detail.page.id)]);
      setNotice({
        kind: "success",
        message: `Restored revision #${revId} (previous state preserved in history).`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to restore revision.",
      });
    } finally {
      setRestoringRev(false);
    }
  }

  async function handleDeletePage() {
    if (isDemo || !detail) return;
    setNotice(null);
    try {
      await deleteWikiPageApi(detail.page.id);
      const label = detail.page.title;
      onSelectPageId(null);
      setDetail(null);
      setConfirmDelete(false);
      onMutated();
      await loadHub();
      setNotice({
        kind: "success",
        message: `Deleted wiki page for "${label}". The underlying ${detail.page.targetType === "entity" ? "Entity" : "Life Event"} was preserved.`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to delete wiki page.",
      });
    }
  }

  // -------------------------------------------------------------------------
  // Split-Anatomy Page View (when a wiki page is selected)
  // -------------------------------------------------------------------------
  if (selectedPageId !== null) {
    const inspectedRev = revisions.find((r) => r.id === inspectRevId) ?? null;
    const revDiffLines =
      inspectedRev && detail
        ? computeClientLineDiff(detail.page.bodyMd, inspectedRev.bodyMd)
        : [];
    const hasBody = Boolean(detail && detail.page.bodyMd.trim().length > 0);

    return (
      <div className="dc-wiki-workspace" data-testid="wiki-page-view">
        {notice && (
          <div className={`dc-alert is-${notice.kind}`} role="status">
            <div className="dc-alert-content">
              <div className="dc-alert-body">{notice.message}</div>
            </div>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Dismiss notice"
              onClick={() => setNotice(null)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>
        )}

        {loadingDetail && !detail ? (
          <div className="dc-card dc-empty-compact">Loading wiki page…</div>
        ) : !detail ? (
          <div className="dc-card dc-empty-compact">
            <p>Wiki page could not be found.</p>
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              onClick={() => onSelectPageId(null)}
            >
              <Icon name="arrowLeft" size={13} />
              Back to Wiki Hub
            </button>
          </div>
        ) : (
          <>
            {/* Top Article Header Bar */}
            <div className="dc-card dc-wiki-page-header">
              <div className="dc-wiki-page-title-block">
                <button
                  type="button"
                  className="dc-btn dc-btn-ghost dc-btn-xs"
                  onClick={() => onSelectPageId(null)}
                  data-testid="wiki-back-to-hub-btn"
                >
                  <Icon name="arrowLeft" size={13} />
                  Wiki
                </button>
                <span className="dc-wiki-page-title" data-testid="wiki-page-title">
                  {detail.page.title}
                </span>
                {detail.page.entityType && (
                  <span
                    className="dc-badge"
                    style={{
                      borderColor: `${ENTITY_TYPE_COLORS[detail.page.entityType]}66`,
                      color: ENTITY_TYPE_COLORS[detail.page.entityType],
                    }}
                  >
                    {ENTITY_TYPE_LABELS[detail.page.entityType]}
                  </span>
                )}
                {detail.page.category && (
                  <span
                    className="dc-badge"
                    style={{
                      borderColor: `${LIFE_EVENT_CATEGORY_COLORS[detail.page.category]}66`,
                      color: LIFE_EVENT_CATEGORY_COLORS[detail.page.category],
                    }}
                  >
                    {LIFE_EVENT_CATEGORY_LABELS[detail.page.category]}
                  </span>
                )}
                <button
                  type="button"
                  className="dc-btn dc-btn-ghost dc-btn-xs"
                  onClick={() =>
                    detail.page.targetType === "entity"
                      ? onOpenEntity(detail.page.targetId)
                      : onOpenLifeEvent(detail.page.targetId)
                  }
                  title={`Open underlying ${detail.page.targetType === "entity" ? "Entity" : "Life Event"} analytics`}
                >
                  View{" "}
                  {detail.page.targetType === "entity" ? "Entity" : "Event"}
                </button>
                {detail.newMentionsCount > 0 && (
                  <button
                    type="button"
                    className="dc-badge dc-badge-warning dc-wiki-stale-pill"
                    onClick={() => {
                      setRelayInitialMode("incremental");
                      setRelayOpen(true);
                    }}
                    title="Launch Incremental Prompt Relay with newly added mentions"
                    data-testid="wiki-stale-badge"
                  >
                    +{detail.newMentionsCount} new mention
                    {detail.newMentionsCount === 1 ? "" : "s"}
                  </button>
                )}
              </div>

              <div className="dc-p2-detail-actions">
                {!isDemo && !editing && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-xs"
                    onClick={() => {
                      setRevisionsOpen(false);
                      setEditing(true);
                    }}
                    data-testid="wiki-edit-btn"
                  >
                    <Icon name="edit" size={12} />
                    Edit
                  </button>
                )}
                <button
                  type="button"
                  className="dc-btn dc-btn-primary dc-btn-xs"
                  onClick={() => {
                    setRelayInitialMode(
                      detail.newMentionsCount > 0 ? "incremental" : "full",
                    );
                    setRelayOpen(true);
                  }}
                  data-testid="wiki-open-relay-btn"
                >
                  <Icon name="sparkles" size={12} />
                  Prompt Relay
                </button>
                <button
                  type="button"
                  className={`dc-btn dc-btn-secondary dc-btn-xs${revisionsOpen ? " is-active" : ""}`}
                  onClick={() => {
                    setEditing(false);
                    setRevisionsOpen((v) => !v);
                  }}
                  data-testid="wiki-revisions-btn"
                >
                  <Icon name="history" size={12} />
                  Revisions ({detail.revisionCount})
                </button>
                {!isDemo && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-ghost dc-btn-xs"
                    onClick={() => setConfirmDelete((v) => !v)}
                    aria-label="Delete wiki page"
                    data-testid="wiki-delete-btn"
                  >
                    <Icon name="trash" size={12} />
                  </button>
                )}
              </div>
            </div>

            {confirmDelete && !isDemo && (
              <div className="dc-alert is-warning" role="alert">
                <div className="dc-alert-content">
                  <div className="dc-alert-title">
                    Delete wiki page for &ldquo;{detail.page.title}&rdquo;?
                  </div>
                  <div className="dc-alert-body">
                    This permanently deletes this wiki article and its revision
                    history. The underlying{" "}
                    {detail.page.targetType === "entity"
                      ? "Entity and all its journal mentions"
                      : "Life Event and all its linked bullets"}{" "}
                    will NOT be deleted.
                  </div>
                </div>
                <div className="dc-alert-actions">
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-xs"
                    onClick={() => setConfirmDelete(false)}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="dc-btn dc-btn-danger dc-btn-xs"
                    onClick={() => void handleDeletePage()}
                    data-testid="wiki-confirm-delete-btn"
                  >
                    Confirm Delete
                  </button>
                </div>
              </div>
            )}

            {/* Split-Anatomy Body (Left: Title + Lead + TOC + Article/Editor + Backlinks OR Revisions, Right: Sticky Live Infobox) */}
            <div className="dc-wiki-split">
              <div className="dc-wiki-main-col">
                {revisionsOpen ? (
                  /* Revision History Focus View — hides article body & backlinks (`FR-WIKI-02`) */
                  <div
                    className="dc-card dc-wiki-revisions"
                    data-testid="wiki-revisions-panel"
                  >
                    <div className="dc-wiki-section-head">
                      <h3 className="dc-section-heading">
                        <Icon name="history" size={13} />
                        Revision History ({revisions.length})
                      </h3>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        aria-label="Close revisions panel"
                        onClick={() => setRevisionsOpen(false)}
                        data-testid="wiki-revisions-back-btn"
                      >
                        <Icon name="arrowLeft" size={12} />
                        Back to Article
                      </button>
                    </div>

                    {loadingRevisions ? (
                      <div className="dc-muted-sm">Loading revisions…</div>
                    ) : revisions.length === 0 ? (
                      <div className="dc-muted-sm">
                        No revisions saved yet. Edit the article, update Info,
                        or apply a Prompt Relay draft to create the first
                        snapshot.
                      </div>
                    ) : (
                      <div className="dc-wiki-rev-split">
                        <div className="dc-wiki-rev-list">
                          {revisions.map((rev) => {
                            const matchesCurrent =
                              rev.bodyMd === detail.page.bodyMd &&
                              JSON.stringify(rev.customFacts) ===
                                JSON.stringify(detail.customFacts);
                            return (
                              <button
                                key={rev.id}
                                type="button"
                                className={`dc-p2-list-row${inspectRevId === rev.id ? " is-selected" : ""}`}
                                onClick={() => setInspectRevId(rev.id)}
                                data-testid={`wiki-revision-row-${rev.id}`}
                              >
                                <div className="dc-p2-row-top">
                                  <span className="dc-badge">
                                    {rev.source === "prompt_relay"
                                      ? "Prompt Relay"
                                      : rev.source === "restore"
                                        ? "Restore"
                                        : "Manual"}
                                  </span>
                                  <span className="dc-mono dc-muted-sm">
                                    {matchesCurrent ? "Current" : `#${rev.id}`}
                                  </span>
                                </div>
                                <div className="dc-wiki-rev-summary">
                                  {rev.summary || "Snapshot"}
                                </div>
                                <div className="dc-muted-sm dc-mono">
                                  {formatDateTimeShort(rev.createdAt)}
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        <div className="dc-wiki-rev-diff-pane">
                          {inspectedRev ? (
                            (() => {
                              const curMap = new Map(
                                detail.customFacts.map((f) => [
                                  f.label.trim().toLowerCase(),
                                  f,
                                ]),
                              );
                              const revMap = new Map(
                                inspectedRev.customFacts.map((f) => [
                                  f.label.trim().toLowerCase(),
                                  f,
                                ]),
                              );
                              const infoDiffRows: Array<{
                                kind: "added" | "removed" | "changed";
                                label: string;
                                text: string;
                              }> = [];
                              for (const f of inspectedRev.customFacts) {
                                const k = f.label.trim().toLowerCase();
                                const cur = curMap.get(k);
                                if (!cur) {
                                  infoDiffRows.push({
                                    kind: "added",
                                    label: f.label,
                                    text: f.value,
                                  });
                                } else if (cur.value !== f.value) {
                                  infoDiffRows.push({
                                    kind: "changed",
                                    label: f.label,
                                    text: `${cur.value} → ${f.value}`,
                                  });
                                }
                              }
                              for (const cur of detail.customFacts) {
                                const k = cur.label.trim().toLowerCase();
                                if (!revMap.has(k)) {
                                  infoDiffRows.push({
                                    kind: "removed",
                                    label: cur.label,
                                    text: cur.value,
                                  });
                                }
                              }

                              return (
                                <>
                                  <div className="dc-wiki-rev-diff-head">
                                    <div>
                                      <div className="dc-field-label">
                                        Restore Preview: Current → Revision #
                                        {inspectedRev.id}
                                      </div>
                                      <div className="dc-muted-sm dc-mono">
                                        {formatDateTimeShort(inspectedRev.createdAt)}{" "}
                                        · {inspectedRev.summary}
                                      </div>
                                    </div>
                                    {!isDemo && (
                                      <button
                                        type="button"
                                        className="dc-btn dc-btn-primary dc-btn-xs"
                                        disabled={
                                          restoringRev ||
                                          inspectedRev.id ===
                                            revisions[0]?.id
                                        }
                                        title={
                                          inspectedRev.id === revisions[0]?.id
                                            ? "This is already the current revision"
                                            : "Restore this revision as the latest version"
                                        }
                                        onClick={() =>
                                          void handleRestoreRevision(
                                            inspectedRev.id,
                                          )
                                        }
                                        data-testid={`wiki-restore-rev-${inspectedRev.id}`}
                                      >
                                        <Icon name="rotateCcw" size={12} />
                                        {restoringRev
                                          ? "Restoring…"
                                          : inspectedRev.id === revisions[0]?.id
                                            ? "Current Version"
                                            : "Restore Revision"}
                                      </button>
                                    )}
                                  </div>

                                  {infoDiffRows.length > 0 && (
                                    <div
                                      className="dc-wiki-info-diff-box"
                                      data-testid="wiki-rev-facts-diff"
                                    >
                                      <div className="dc-field-label">
                                        Info Changes (Current → Revision #
                                        {inspectedRev.id})
                                      </div>
                                      <div className="dc-wiki-info-diff-list dc-mono">
                                        {infoDiffRows.map((row, rIdx) => (
                                          <div
                                            key={`${row.label}-${rIdx}`}
                                            className={`dc-wiki-info-diff-row is-${row.kind}`}
                                          >
                                            <span className="dc-wiki-diff-prefix">
                                              {row.kind === "added"
                                                ? "+"
                                                : row.kind === "removed"
                                                  ? "-"
                                                  : "~"}
                                            </span>
                                            <span className="dc-wiki-info-diff-label">
                                              {row.label}:
                                            </span>
                                            <span className="dc-wiki-info-diff-val">
                                              {row.text}
                                            </span>
                                          </div>
                                        ))}
                                      </div>
                                    </div>
                                  )}

                                  <div className="dc-wiki-info-diff-box">
                                    <div className="dc-field-label">
                                      Info Snapshot (
                                      {inspectedRev.customFacts.length})
                                    </div>
                                    {inspectedRev.customFacts.length === 0 ? (
                                      <div className="dc-muted-sm">
                                        (no Info entries in this revision)
                                      </div>
                                    ) : (
                                      <div className="dc-muted-sm">
                                        {inspectedRev.customFacts
                                          .map((f) => `${f.label}: ${f.value}`)
                                          .join(" · ")}
                                      </div>
                                    )}
                                  </div>

                                  <div className="dc-wiki-diff-lines dc-mono">
                                    {revDiffLines.map((line, i) => (
                                      <div
                                        key={i}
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
                                </>
                              );
                            })()
                          ) : (
                            <div className="dc-muted-sm">
                              Select a revision to inspect its diff.
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="dc-card dc-wiki-article-card">
                      {editing && !isDemo ? (
                        <Suspense
                          fallback={
                            <div className="dc-empty-compact">
                              Loading rich-text editor…
                            </div>
                          }
                        >
                          <WikiEditor
                            initialBodyMd={detail.page.bodyMd}
                            mode={mode}
                            saving={savingBody}
                            onSave={handleSaveArticle}
                            onCancel={() => setEditing(false)}
                          />
                        </Suspense>
                      ) : !hasBody ? (
                        /* Empty-Body Onboarding (`FR-WIKI-01`) */
                        <div
                          className="dc-wiki-empty-onboarding"
                          data-testid="wiki-empty-onboarding"
                        >
                          <Icon name="bookOpen" size={28} />
                          <h3 className="dc-empty-title">
                            This page has no article content yet.
                          </h3>
                          <p className="dc-empty-body">
                            Your Live Infobox is already active on the right.
                            Draft a structured Wikipedia-style article from your
                            journal mentions using the Prompt Relay, or start
                            writing directly.
                          </p>
                          <div className="dc-empty-actions">
                            <button
                              type="button"
                              className="dc-btn dc-btn-primary"
                              onClick={() => {
                                setRelayInitialMode("full");
                                setRelayOpen(true);
                              }}
                              data-testid="wiki-onboarding-relay-btn"
                            >
                              <Icon name="sparkles" size={14} />
                              Open Prompt Relay
                            </button>
                            {!isDemo && (
                              <button
                                type="button"
                                className="dc-btn dc-btn-secondary"
                                onClick={() => setEditing(true)}
                                data-testid="wiki-onboarding-write-btn"
                              >
                                <Icon name="edit" size={14} />
                                Start Writing
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <WikiMarkdownArticle
                          title={detail.page.title}
                          bodyMd={detail.page.bodyMd}
                          resolvedLinks={detail.resolvedLinks}
                          typography={typography}
                          currentTarget={{
                            targetType: detail.page.targetType,
                            targetId: detail.page.targetId,
                          }}
                          tocSlot={
                            tocHeadings.length > 0 ? (
                              <nav
                                className="dc-wiki-toc"
                                aria-label="Table of contents"
                                data-testid="wiki-toc"
                              >
                                <button
                                  type="button"
                                  className="dc-wiki-toc-toggle"
                                  onClick={() => setTocOpen((v) => !v)}
                                  aria-expanded={tocOpen}
                                >
                                  <Icon
                                    name={
                                      tocOpen ? "chevronDown" : "chevronRight"
                                    }
                                    size={13}
                                  />
                                  <span>Contents</span>
                                  <span className="dc-muted-sm dc-mono">
                                    ({tocHeadings.length})
                                  </span>
                                </button>
                                {tocOpen && (
                                  <ol className="dc-wiki-toc-list">
                                    {tocHeadings.map((h) => (
                                      <li
                                        key={h.id}
                                        className={`dc-wiki-toc-item is-lvl-${h.level}`}
                                      >
                                        <a
                                          href={`#${h.id}`}
                                          className="dc-wiki-toc-link"
                                          onClick={(e) => {
                                            e.preventDefault();
                                            document
                                              .getElementById(h.id)
                                              ?.scrollIntoView({
                                                behavior: "smooth",
                                                block: "start",
                                              });
                                          }}
                                        >
                                          {h.text}
                                        </a>
                                      </li>
                                    ))}
                                  </ol>
                                )}
                              </nav>
                            ) : undefined
                          }
                          onOpenWikiPage={(pid) => onSelectPageId(pid)}
                          onOpenEntity={onOpenEntity}
                          onOpenLifeEvent={onOpenLifeEvent}
                          onOpenDate={onOpenDate}
                        />
                      )}
                    </div>

                    {/* Live Backlinks Section (`FR-WIKI-06`) */}
                    <div
                      className="dc-card dc-wiki-backlinks"
                      data-testid="wiki-backlinks"
                    >
                      <div className="dc-wiki-section-head">
                        <h3 className="dc-section-heading">
                          <Icon name="link" size={13} />
                          Backlinks ({detail.backlinks.length})
                        </h3>
                        <span className="dc-muted-sm">
                          Wiki pages linking to {detail.page.title}
                        </span>
                      </div>
                      {detail.backlinks.length === 0 ? (
                        <div className="dc-muted-sm">
                          No other wiki pages link to this page yet.
                        </div>
                      ) : (
                        <div className="dc-chip-row">
                          {detail.backlinks.map((bl) => (
                            <button
                              key={bl.sourcePageId}
                              type="button"
                              className="dc-chip is-active"
                              onClick={() => onSelectPageId(bl.sourcePageId)}
                              data-testid={`wiki-backlink-${bl.sourcePageId}`}
                            >
                              <Icon name="bookOpen" size={11} />
                              {bl.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              {/* Sticky Right-Rail Live Infobox + Custom Pinned Facts */}
              <WikiInfobox
                liveInfobox={detail.liveInfobox}
                customFacts={detail.customFacts}
                mode={mode}
                moodMode={moodMode}
                savingFacts={savingFacts}
                onSaveCustomFacts={handleSaveCustomFacts}
                onOpenWikiPage={(pid) => onSelectPageId(pid)}
                onOpenEntity={onOpenEntity}
                onOpenLifeEvent={onOpenLifeEvent}
              />
            </div>

            <WikiPromptRelayModal
              open={relayOpen}
              pageDetail={detail}
              initialRelayMode={relayInitialMode}
              mode={mode}
              moodMode={moodMode}
              onOpenDate={onOpenDate}
              onClose={() => setRelayOpen(false)}
              onApplied={(updated) => {
                setDetail(updated);
                setEditing(false);
                onMutated();
                void loadHub();
                setNotice({
                  kind: "success",
                  message: "Applied Prompt Relay draft and saved a new revision.",
                });
              }}
            />
          </>
        )}
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // Top-Level Wiki Hub View (`FR-WIKI-01`)
  // -------------------------------------------------------------------------
  return (
    <div className="dc-wiki-workspace" data-testid="wiki-hub-view">
      <div className="dc-card dc-p2-toolbar">
        <div className="dc-p2-toolbar-row">
          <div className="dc-search-box" style={{ flex: "1 1 240px" }}>
            <Icon name="search" size={14} className="dc-search-icon" />
            <input
              type="text"
              role="searchbox"
              aria-label="Search wiki pages"
              className="dc-search-input"
              placeholder="Search wiki pages…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="wiki-hub-search"
            />
            {search && (
              <button
                type="button"
                className="dc-search-clear"
                aria-label="Clear wiki search"
                onClick={() => setSearch("")}
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>

          <div className="dc-p2-toolbar-actions">
            <div
              className="dc-segmented-group"
              role="group"
              aria-label="Filter wiki target type"
            >
              {(
                [
                  { value: "", label: "All" },
                  { value: "entity", label: "Entities" },
                  { value: "life_event", label: "Life Events" },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.value || "all"}
                  type="button"
                  className={`dc-segmented-btn is-accent${targetFilter === opt.value ? " is-active" : ""}`}
                  onClick={() => {
                    setTargetFilter(opt.value);
                    if (opt.value === "life_event") setEntityTypeFilter("");
                    if (opt.value !== "life_event") setCategoryFilter("");
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`dc-chip${staleOnly ? " is-active" : ""}`}
              onClick={() => setStaleOnly((v) => !v)}
              data-testid="wiki-hub-stale-filter"
            >
              <Icon name="sparkles" size={11} />
              Has new mentions ({hub?.staleCount ?? 0})
            </button>

            <DropdownSelect
              ariaLabel="Sort wiki pages"
              value={sortBy}
              onChange={(v) =>
                setSortBy(v as "updated" | "name" | "mentions" | "stale")
              }
              options={HUB_SORT_OPTIONS}
              compact
            />
          </div>
        </div>

        {targetFilter !== "life_event" ? (
          <div className="dc-chip-row" role="group" aria-label="Filter by entity type">
            <button
              type="button"
              className={`dc-chip${entityTypeFilter === "" ? " is-active" : ""}`}
              onClick={() => setEntityTypeFilter("")}
            >
              All Types
            </button>
            {ENTITY_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                className={`dc-chip${entityTypeFilter === t ? " is-active" : ""}`}
                onClick={() =>
                  setEntityTypeFilter(entityTypeFilter === t ? "" : t)
                }
              >
                <span
                  className="dc-chip-dot"
                  style={{ backgroundColor: ENTITY_TYPE_COLORS[t] }}
                  aria-hidden="true"
                />
                {ENTITY_TYPE_LABELS[t]}
              </button>
            ))}
          </div>
        ) : (
          <div className="dc-chip-row" role="group" aria-label="Filter by life event category">
            <button
              type="button"
              className={`dc-chip${categoryFilter === "" ? " is-active" : ""}`}
              onClick={() => setCategoryFilter("")}
            >
              All Categories
            </button>
            {LIFE_EVENT_CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`dc-chip${categoryFilter === cat ? " is-active" : ""}`}
                onClick={() =>
                  setCategoryFilter(categoryFilter === cat ? "" : cat)
                }
                data-testid={`wiki-hub-cat-${cat}`}
              >
                <span
                  className="dc-chip-dot"
                  style={{ backgroundColor: LIFE_EVENT_CATEGORY_COLORS[cat] }}
                  aria-hidden="true"
                />
                {LIFE_EVENT_CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        )}
      </div>

      {notice && (
        <div className={`dc-alert is-${notice.kind}`} role="status">
          <div className="dc-alert-content">
            <div className="dc-alert-body">{notice.message}</div>
          </div>
          <button
            type="button"
            className="dc-icon-btn"
            aria-label="Dismiss notice"
            onClick={() => setNotice(null)}
          >
            <Icon name="x" size={14} />
          </button>
        </div>
      )}

      {loadingHub && !hub ? (
        <div className="dc-card dc-empty-compact">Loading Wiki Hub…</div>
      ) : !hub || hub.items.length === 0 ? (
        <div className="dc-card dc-empty" data-testid="wiki-hub-empty">
          <Icon name="bookOpen" size={28} />
          <h2 className="dc-empty-title">
            {search || targetFilter || entityTypeFilter || categoryFilter || staleOnly
              ? "No wiki pages match these filters"
              : "No wiki pages created yet"}
          </h2>
          <p className="dc-empty-body">
            {search || targetFilter || entityTypeFilter || categoryFilter || staleOnly
              ? "Clear or adjust your filters to view your created personal wiki articles."
              : "Personal Wiki pages are strictly opt-in. Open any Entity or Life Event and click Create Wiki Page to build a living Wikipedia-style page backed by your journal."}
          </p>
          <div className="dc-empty-actions">
            {search || targetFilter || entityTypeFilter || categoryFilter || staleOnly ? (
              <button
                type="button"
                className="dc-btn dc-btn-secondary"
                onClick={() => {
                  setSearch("");
                  setTargetFilter("");
                  setEntityTypeFilter("");
                  setCategoryFilter("");
                  setStaleOnly(false);
                }}
              >
                Clear Filters
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="dc-btn dc-btn-primary"
                  onClick={() => onNavigateTab("entities")}
                >
                  <Icon name="users" size={14} />
                  Browse Entities
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary"
                  onClick={() => onNavigateTab("events")}
                >
                  <Icon name="flag" size={14} />
                  Browse Life Events
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="dc-wiki-hub-grid" data-testid="wiki-hub-grid">
          {hub.items.map((item) => {
            const badgeColor = item.entityType
              ? ENTITY_TYPE_COLORS[item.entityType]
              : item.category
                ? LIFE_EVENT_CATEGORY_COLORS[item.category]
                : "var(--dc-text-muted)";
            const badgeLabel = item.entityType
              ? ENTITY_TYPE_LABELS[item.entityType]
              : item.category
                ? LIFE_EVENT_CATEGORY_LABELS[item.category]
                : item.targetType;

            return (
              <button
                key={item.id}
                type="button"
                className="dc-card dc-wiki-hub-card"
                onClick={() => onSelectPageId(item.id)}
                data-testid={`wiki-hub-card-${item.id}`}
              >
                <div className="dc-wiki-hub-card-head">
                  <span className="dc-wiki-hub-card-title">{item.title}</span>
                  <span
                    className="dc-badge"
                    style={{
                      borderColor: `${badgeColor}66`,
                      color: badgeColor,
                    }}
                  >
                    {badgeLabel}
                  </span>
                </div>

                <p className="dc-wiki-hub-card-excerpt">
                  {item.hasBody
                    ? item.excerpt
                    : "Empty article — open to draft via Prompt Relay or start writing."}
                </p>

                <div className="dc-wiki-hub-card-meta">
                  <span className="dc-mono">
                    {item.mentionCount}{" "}
                    {item.targetType === "entity" ? "mentions" : "bullets"}
                  </span>
                  <span className="dc-mono">
                    {item.backlinksCount} backlink
                    {item.backlinksCount === 1 ? "" : "s"}
                  </span>
                  <span className="dc-mono">
                    {item.revisionCount} rev
                    {item.revisionCount === 1 ? "" : "s"}
                  </span>
                  {item.newMentionsCount > 0 && (
                    <span className="dc-badge dc-badge-warning dc-mono">
                      +{item.newMentionsCount} new
                    </span>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
