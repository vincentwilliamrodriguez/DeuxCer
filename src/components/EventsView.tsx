import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DailyEventsStreamResponse,
  DailyEventStreamItem,
  DataMode,
  EntitySummaryRecord,
  LifeEventCategory,
  LifeEventDetailResponse,
  LifeEventSummaryRecord,
  MoodMode,
} from "../../shared/types.js";
import {
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  EVENT_IMPACT_WINDOWS,
  LIFE_EVENT_CATEGORIES,
  LIFE_EVENT_CATEGORY_COLORS,
  LIFE_EVENT_CATEGORY_LABELS,
} from "../../shared/constants.js";
import {
  addLifeEventAliasApi,
  createLifeEventApi,
  deleteLifeEventAliasApi,
  deleteLifeEventApi,
  fetchDailyEventsStream,
  fetchEntities,
  fetchLifeEventDetail,
  fetchLifeEvents,
  linkBulletToLifeEventApi,
  linkEntityToLifeEventApi,
  unlinkBulletFromLifeEventApi,
  unlinkEntityFromLifeEventApi,
  updateLifeEventApi,
} from "../api/client.js";
import { DropdownSelect } from "./DropdownSelect.js";
import { Icon } from "./Icon.js";

export interface PromoteEventDraft {
  title: string;
  startDate: string;
  endDate?: string;
  category?: LifeEventCategory;
  summary?: string;
  bulletIds?: number[];
  entityIds?: number[];
}

export interface EventsViewProps {
  mode: DataMode;
  moodMode: MoodMode;
  initialSelectedEventId?: number | null;
  promoteDraft?: PromoteEventDraft | null;
  refreshTick: number;
  onClearPromoteDraft?: () => void;
  onSelectDate: (date: string) => void;
  onSelectEntity: (entityId: number) => void;
  onOpenOrCreateWikiPage: (
    targetType: "entity" | "life_event",
    targetId: number,
    existingWikiPageId: number | null,
  ) => void;
  onMutated: () => void;
}

function formatDelta(val: number | null, decimals = 2, suffix = ""): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const sign = val >= 0 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}${suffix}`;
}

export function EventsView({
  mode,
  moodMode,
  initialSelectedEventId = null,
  promoteDraft = null,
  refreshTick,
  onClearPromoteDraft,
  onSelectDate,
  onSelectEntity,
  onOpenOrCreateWikiPage,
  onMutated,
}: EventsViewProps) {
  const [subTab, setSubTab] = useState<"curated" | "daily">("curated");

  // Curated Life Events state
  const [lifeSearch, setLifeSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<LifeEventCategory | "">("");
  const [lifeEvents, setLifeEvents] = useState<LifeEventSummaryRecord[]>([]);
  const [loadingLife, setLoadingLife] = useState(true);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(
    initialSelectedEventId,
  );
  const [eventDetail, setEventDetail] = useState<LifeEventDetailResponse | null>(
    null,
  );
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [windowDays, setWindowDays] = useState<number>(14);

  // Daily Event Stream state
  const [dailySearch, setDailySearch] = useState("");
  const [unpromotedOnly, setUnpromotedOnly] = useState(false);
  const [dailyPage, setDailyPage] = useState(1);
  const [dailyStream, setDailyStream] =
    useState<DailyEventsStreamResponse | null>(null);
  const [loadingDaily, setLoadingDaily] = useState(false);

  // Create / Promote form state
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [confirmDeleteEvent, setConfirmDeleteEvent] = useState(false);
  const [formTitle, setFormTitle] = useState("");
  const [formStartDate, setFormStartDate] = useState(
    () => new Date().toISOString().slice(0, 10),
  );
  const [formEndDate, setFormEndDate] = useState("");
  const [formCategory, setFormCategory] =
    useState<LifeEventCategory>("milestone");
  const [formSummary, setFormSummary] = useState("");
  const [formBulletIds, setFormBulletIds] = useState<number[]>([]);
  const [formEntityIds, setFormEntityIds] = useState<number[]>([]);

  // Inline Edit state
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editStartDate, setEditStartDate] = useState("");
  const [editEndDate, setEditEndDate] = useState("");
  const [editCategory, setEditCategory] =
    useState<LifeEventCategory>("milestone");
  const [editSummary, setEditSummary] = useState("");

  // Entity linking dropdown
  const [allEntities, setAllEntities] = useState<EntitySummaryRecord[]>([]);
  const [linkEntityId, setLinkEntityId] = useState("");
  const [newAliasText, setNewAliasText] = useState("");

  const [notice, setNotice] = useState<{
    kind: "success" | "error" | "warning";
    message: string;
  } | null>(null);

  const lifeSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const dailySeqRef = useRef(0);
  const isDemo = mode === "demo";

  useEffect(() => {
    setConfirmDeleteEvent(false);
    setEditing(false);
  }, [selectedEventId]);

  useEffect(() => {
    if (initialSelectedEventId) {
      setSubTab("curated");
      setSelectedEventId(initialSelectedEventId);
    }
  }, [initialSelectedEventId]);

  // Apply external promotion draft (e.g. from DayReaderDrawer or EntitiesView)
  useEffect(() => {
    if (!promoteDraft) return;
    setSubTab("curated");
    setFormTitle(promoteDraft.title);
    setFormStartDate(promoteDraft.startDate);
    setFormEndDate(promoteDraft.endDate ?? "");
    setFormCategory(promoteDraft.category ?? "milestone");
    setFormSummary(promoteDraft.summary ?? "");
    setFormBulletIds(promoteDraft.bulletIds ?? []);
    setFormEntityIds(promoteDraft.entityIds ?? []);
    setShowCreateForm(true);
    onClearPromoteDraft?.();
  }, [promoteDraft, onClearPromoteDraft]);

  const loadLifeEvents = useCallback(async () => {
    const seq = ++lifeSeqRef.current;
    setLoadingLife(true);
    try {
      const res = await fetchLifeEvents({
        q: lifeSearch.trim() || undefined,
        category: categoryFilter || undefined,
        moodMode,
        mode,
      });
      if (lifeSeqRef.current !== seq) return;
      setLifeEvents(res.items);
      setSelectedEventId((prev) => {
        if (prev && res.items.some((e) => e.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      if (lifeSeqRef.current !== seq) return;
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to load Life Events.",
      });
    } finally {
      if (lifeSeqRef.current === seq) setLoadingLife(false);
    }
  }, [lifeSearch, categoryFilter, moodMode, mode]);

  const loadEventDetail = useCallback(
    async (id: number | null) => {
      if (!id) {
        setEventDetail(null);
        return;
      }
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      try {
        const res = await fetchLifeEventDetail(id, {
          windowDays,
          moodMode,
          mode,
        });
        if (detailSeqRef.current !== seq) return;
        setEventDetail(res);
        setEditTitle(res.event.title);
        setEditStartDate(res.event.startDate);
        setEditEndDate(res.event.endDate ?? "");
        setEditCategory(res.event.category);
        setEditSummary(res.event.summary);
        setEditing(false);
      } catch {
        if (detailSeqRef.current !== seq) return;
        setEventDetail(null);
      } finally {
        if (detailSeqRef.current === seq) setLoadingDetail(false);
      }
    },
    [windowDays, moodMode, mode],
  );

  const loadDailyStream = useCallback(async () => {
    const seq = ++dailySeqRef.current;
    setLoadingDaily(true);
    try {
      const res = await fetchDailyEventsStream({
        q: dailySearch.trim() || undefined,
        unpromotedOnly,
        page: dailyPage,
        pageSize: 25,
        mode,
      });
      if (dailySeqRef.current !== seq) return;
      setDailyStream(res);
    } catch (err) {
      if (dailySeqRef.current !== seq) return;
      setNotice({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to load daily event stream.",
      });
    } finally {
      if (dailySeqRef.current === seq) setLoadingDaily(false);
    }
  }, [dailySearch, unpromotedOnly, dailyPage, mode]);

  useEffect(() => {
    void loadLifeEvents();
  }, [loadLifeEvents, refreshTick]);

  useEffect(() => {
    void loadEventDetail(selectedEventId);
  }, [selectedEventId, loadEventDetail, refreshTick]);

  useEffect(() => {
    if (subTab === "daily") {
      void loadDailyStream();
    }
  }, [subTab, loadDailyStream, refreshTick]);

  // Load entity list for linking selector
  useEffect(() => {
    fetchEntities({ mode, moodMode })
      .then((res) => setAllEntities(res.items))
      .catch(() => setAllEntities([]));
  }, [mode, moodMode, refreshTick]);

  async function handleLinkDailyBulletToExisting(
    bulletId: number,
    lifeEventId: number,
  ) {
    if (isDemo || !Number.isInteger(lifeEventId)) return;
    setNotice(null);
    try {
      const updated = await linkBulletToLifeEventApi(lifeEventId, bulletId);
      onMutated();
      await Promise.all([loadDailyStream(), loadLifeEvents()]);
      if (selectedEventId === lifeEventId) {
        setEventDetail(updated);
      }
      setNotice({
        kind: "success",
        message: `Linked bullet to Life Event "${updated.event.title}".`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error
            ? err.message
            : "Failed to link bullet to Life Event.",
      });
    }
  }

  function startPromoteFromDailyBullet(item: DailyEventStreamItem) {
    setFormTitle(item.text.length > 72 ? `${item.text.slice(0, 69)}…` : item.text);
    setFormStartDate(item.entryDate);
    setFormEndDate("");
    setFormCategory("milestone");
    setFormSummary(item.text);
    setFormBulletIds([item.bulletId]);
    setFormEntityIds(item.entities.map((e) => e.entityId));
    setSubTab("curated");
    setShowCreateForm(true);
  }

  async function handleCreateEvent(e: React.FormEvent) {
    e.preventDefault();
    if (isDemo || !formTitle.trim() || !formStartDate) return;
    setNotice(null);
    try {
      const created = await createLifeEventApi({
        title: formTitle.trim(),
        startDate: formStartDate,
        endDate: formEndDate.trim() || null,
        category: formCategory,
        summary: formSummary.trim(),
        bulletIds: formBulletIds,
        entityIds: formEntityIds,
      });
      setShowCreateForm(false);
      setFormTitle("");
      setFormEndDate("");
      setFormSummary("");
      setFormBulletIds([]);
      setFormEntityIds([]);
      setSelectedEventId(created.event.id);
      setEventDetail(created);
      onMutated();
      await loadLifeEvents();
      setNotice({
        kind: "success",
        message: `Created Life Event "${created.event.title}".`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to create Life Event.",
      });
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!eventDetail || isDemo) return;
    try {
      const updated = await updateLifeEventApi(eventDetail.event.id, {
        title: editTitle.trim(),
        startDate: editStartDate,
        endDate: editEndDate.trim() || null,
        category: editCategory,
        summary: editSummary.trim(),
      });
      setEventDetail(updated);
      setEditing(false);
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to update Life Event.",
      });
    }
  }

  async function handleDeleteEvent() {
    if (!eventDetail || isDemo) return;
    try {
      await deleteLifeEventApi(eventDetail.event.id);
      setNotice({
        kind: "success",
        message: `Deleted Life Event "${eventDetail.event.title}".`,
      });
      setSelectedEventId(null);
      setEventDetail(null);
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to delete Life Event.",
      });
    }
  }

  async function handleLinkEntity() {
    if (!eventDetail || isDemo || !linkEntityId) return;
    const eid = Number.parseInt(linkEntityId, 10);
    if (!Number.isInteger(eid)) return;
    try {
      const updated = await linkEntityToLifeEventApi(eventDetail.event.id, eid);
      setEventDetail(updated);
      setLinkEntityId("");
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to link entity.",
      });
    }
  }

  async function handleUnlinkEntity(entityId: number) {
    if (!eventDetail || isDemo) return;
    try {
      const updated = await unlinkEntityFromLifeEventApi(
        eventDetail.event.id,
        entityId,
      );
      setEventDetail(updated);
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to unlink entity.",
      });
    }
  }

  async function handleUnlinkBullet(bulletId: number) {
    if (!eventDetail || isDemo) return;
    try {
      const updated = await unlinkBulletFromLifeEventApi(
        eventDetail.event.id,
        bulletId,
      );
      setEventDetail(updated);
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to unlink bullet.",
      });
    }
  }

  async function handleAddAlias(e: React.FormEvent) {
    e.preventDefault();
    if (!eventDetail || isDemo) return;
    const clean = newAliasText.trim();
    if (!clean) return;
    try {
      const created = await addLifeEventAliasApi(eventDetail.event.id, clean);
      setEventDetail({
        ...eventDetail,
        event: {
          ...eventDetail.event,
          aliases: [...eventDetail.event.aliases, created].sort((a, b) =>
            a.aliasText.localeCompare(b.aliasText),
          ),
        },
      });
      setNewAliasText("");
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to add alias.",
      });
    }
  }

  async function handleRemoveAlias(aliasId: number) {
    if (!eventDetail || isDemo) return;
    try {
      await deleteLifeEventAliasApi(eventDetail.event.id, aliasId);
      setEventDetail({
        ...eventDetail,
        event: {
          ...eventDetail.event,
          aliases: eventDetail.event.aliases.filter((a) => a.id !== aliasId),
        },
      });
      onMutated();
      await loadLifeEvents();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to remove alias.",
      });
    }
  }

  const linkedEntityIdSet = new Set(
    (eventDetail?.event.linkedEntities ?? []).map((e) => e.entityId),
  );
  const linkableEntities = allEntities.filter(
    (e) => !linkedEntityIdSet.has(e.id),
  );

  const totalDailyPages = dailyStream
    ? Math.max(1, Math.ceil(dailyStream.total / dailyStream.pageSize))
    : 1;

  return (
    <section className="dc-p2-workspace" data-testid="events-view">
      {/* Top Toolbar */}
      <div className="dc-card dc-p2-toolbar">
        <div className="dc-p2-toolbar-row">
          <div
            className="dc-segmented-group"
            role="tablist"
            aria-label="Events mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "curated"}
              className={`dc-segmented-btn is-accent${subTab === "curated" ? " is-active" : ""}`}
              onClick={() => setSubTab("curated")}
              data-testid="events-tab-curated"
            >
              Curated Life Events ({lifeEvents.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === "daily"}
              className={`dc-segmented-btn is-accent${subTab === "daily" ? " is-active" : ""}`}
              onClick={() => setSubTab("daily")}
              data-testid="events-tab-daily"
            >
              Daily Event Stream
            </button>
          </div>

          <div className="dc-p2-toolbar-actions">
              <button
                type="button"
                className="dc-btn dc-btn-primary dc-btn-sm"
                disabled={isDemo}
                title={
                  isDemo
                    ? "Switch to Live mode to create Life Events"
                    : "Create a new curated Life Event"
                }
                onClick={() => {
                  setSubTab("curated");
                  setFormTitle("");
                  setFormEndDate("");
                  setFormSummary("");
                  setFormBulletIds([]);
                  setFormEntityIds([]);
                  setShowCreateForm((v) => !v);
                }}
                data-testid="new-life-event-btn"
              >
              <Icon name="plus" size={13} />
              New Life Event
            </button>
          </div>
        </div>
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

      {/* Create / Promote Life Event Form */}
      {showCreateForm && !isDemo && (
        <form
          className="dc-card dc-p2-inline-panel"
          onSubmit={(e) => void handleCreateEvent(e)}
          data-testid="create-life-event-form"
        >
          <div className="dc-card-header">
            <h3 className="dc-card-title">
              {formBulletIds.length > 0
                ? "Promote Bullet to Curated Life Event"
                : "Create Curated Life Event"}
            </h3>
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Close create event form"
              onClick={() => setShowCreateForm(false)}
            >
              <Icon name="x" size={14} />
            </button>
          </div>

          <div className="dc-form-grid">
            <label className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
              <span className="dc-field-label">Event Title</span>
              <input
                type="text"
                className="dc-input"
                required
                placeholder="e.g., Tokyo Solo Trip or Finals Week"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                data-testid="life-event-title-input"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">Start Date</span>
              <input
                type="date"
                className="dc-input"
                required
                value={formStartDate}
                onChange={(e) => setFormStartDate(e.target.value)}
                data-testid="life-event-start-input"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">End Date (optional)</span>
              <input
                type="date"
                className="dc-input"
                min={formStartDate || undefined}
                value={formEndDate}
                onChange={(e) => setFormEndDate(e.target.value)}
                data-testid="life-event-end-input"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">Category</span>
              <DropdownSelect
                ariaLabel="Category"
                value={formCategory}
                onChange={(v) => setFormCategory(v as LifeEventCategory)}
                options={LIFE_EVENT_CATEGORIES.map((c) => ({
                  value: c,
                  label: LIFE_EVENT_CATEGORY_LABELS[c],
                }))}
                fullWidth
                testId="life-event-category-select"
              />
            </label>
            <label className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
              <span className="dc-field-label">Summary</span>
              <textarea
                className="dc-textarea"
                rows={2}
                placeholder="Context, highlights, or reflections..."
                value={formSummary}
                onChange={(e) => setFormSummary(e.target.value)}
                data-testid="life-event-summary-input"
              />
            </label>
          </div>

          {(formBulletIds.length > 0 || formEntityIds.length > 0) && (
            <div className="dc-muted-sm">
              Will auto-link {formBulletIds.length} bullet(s) and{" "}
              {formEntityIds.length} entity tag(s).
            </div>
          )}

          <div className="dc-modal-inline-actions">
            <button
              type="submit"
              className="dc-btn dc-btn-primary dc-btn-sm"
              data-testid="life-event-submit-btn"
            >
              Save Life Event
            </button>
            <button
              type="button"
              className="dc-btn dc-btn-ghost dc-btn-sm"
              onClick={() => setShowCreateForm(false)}
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {subTab === "curated" ? (
        <>
          {/* Category Filter & Search */}
          <div className="dc-card dc-p2-toolbar">
            <div className="dc-p2-filter-row">
              <div className="dc-search-box" style={{ flex: "1 1 220px" }}>
                <Icon name="search" size={14} className="dc-search-icon" />
                <input
                  type="text"
                  role="searchbox"
                  className="dc-search-input"
                  placeholder="Search curated life events..."
                  value={lifeSearch}
                  onChange={(e) => setLifeSearch(e.target.value)}
                />
                {lifeSearch.length > 0 && (
                  <button
                    type="button"
                    className="dc-search-clear"
                    aria-label="Clear life events search"
                    onClick={() => setLifeSearch("")}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
              </div>
              <div className="dc-chip-row" role="group" aria-label="Filter by category">
                <button
                  type="button"
                  className={`dc-chip${categoryFilter === "" ? " is-active" : ""}`}
                  onClick={() => setCategoryFilter("")}
                >
                  All
                </button>
                {LIFE_EVENT_CATEGORIES.map((c) => (
                  <button
                    key={c}
                    type="button"
                    className={`dc-chip${categoryFilter === c ? " is-active" : ""}`}
                    onClick={() =>
                      setCategoryFilter(categoryFilter === c ? "" : c)
                    }
                  >
                    <span
                      className="dc-chip-dot"
                      style={{ backgroundColor: LIFE_EVENT_CATEGORY_COLORS[c] }}
                    />
                    {LIFE_EVENT_CATEGORY_LABELS[c]}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="dc-p2-split">
            {/* Left: Life Events List */}
            <div className="dc-card dc-p2-list-pane" data-testid="life-events-list">
              <div className="dc-card-header">
                <h2 className="dc-card-title">
                  Life Events ({lifeEvents.length})
                </h2>
              </div>

              {loadingLife && lifeEvents.length === 0 ? (
                <div className="dc-empty-compact">Loading life events…</div>
              ) : lifeEvents.length === 0 ? (
                <div className="dc-empty-compact">
                  No curated Life Events yet. Promote a daily event bullet or
                  click + New Life Event.
                </div>
              ) : (
                <div className="dc-p2-list-scroll">
                  {lifeEvents.map((ev) => {
                    const active = ev.id === selectedEventId;
                    const color =
                      LIFE_EVENT_CATEGORY_COLORS[ev.category] ?? "#10b981";
                    return (
                      <button
                        key={ev.id}
                        type="button"
                        className={`dc-p2-list-row${active ? " is-selected" : ""}`}
                        onClick={() => setSelectedEventId(ev.id)}
                        data-testid={`life-event-row-${ev.id}`}
                      >
                        <div className="dc-p2-row-top">
                          <span className="dc-p2-row-title">
                            <span
                              className="dc-chip-dot"
                              style={{ backgroundColor: color }}
                            />
                            {ev.title}
                          </span>
                          {ev.duringAvgMood !== null && (
                            <span className="dc-mono dc-p2-row-count">
                              {ev.duringAvgMood.toFixed(2)}
                            </span>
                          )}
                        </div>
                        <div className="dc-p2-row-meta">
                          <span className="dc-type-tag" style={{ color }}>
                            {LIFE_EVENT_CATEGORY_LABELS[ev.category]}
                          </span>
                          <span className="dc-mono dc-date-range">
                            <span className="dc-date-token">{ev.startDate}</span>
                            {ev.endDate && (
                              <>
                                <span aria-hidden="true">→</span>
                                <span className="dc-date-token">{ev.endDate}</span>
                              </>
                            )}
                            <span className="dc-date-token">({ev.durationDays}d)</span>
                          </span>
                          <span className="dc-mono">
                            {ev.linkedBulletCount} bullet
                            {ev.linkedBulletCount === 1 ? "" : "s"}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Right: Life Event Detail & Mood Impact */}
            <div className="dc-card dc-p2-detail-pane" data-testid="life-event-detail">
              {loadingDetail && !eventDetail ? (
                <div className="dc-empty-compact">Computing mood impact…</div>
              ) : !eventDetail ? (
                <div className="dc-empty-compact">
                  Select a Life Event to inspect its Before / During / After mood
                  impact, linked entities, and evidence bullets.
                </div>
              ) : (
                <div className="dc-p2-detail-content">
                  <div className="dc-p2-detail-header">
                    <div>
                      <div className="dc-p2-detail-title-row">
                        <h2 className="dc-p2-detail-title">
                          {eventDetail.event.title}
                        </h2>
                        <span
                          className="dc-badge"
                          style={{
                            borderColor: `${LIFE_EVENT_CATEGORY_COLORS[eventDetail.event.category]}66`,
                            color:
                              LIFE_EVENT_CATEGORY_COLORS[
                                eventDetail.event.category
                              ],
                          }}
                        >
                          {LIFE_EVENT_CATEGORY_LABELS[eventDetail.event.category]}
                        </span>
                      </div>
                      <div className="dc-muted-sm dc-mono dc-date-range" style={{ marginTop: 4 }}>
                        <span className="dc-date-token">
                          {eventDetail.event.startDate}
                        </span>
                        {eventDetail.event.endDate && (
                          <>
                            <span aria-hidden="true">→</span>
                            <span className="dc-date-token">
                              {eventDetail.event.endDate}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="dc-date-token">
                          {eventDetail.event.durationDays} day
                          {eventDetail.event.durationDays === 1 ? "" : "s"}
                        </span>
                      </div>
                      {eventDetail.event.summary && !editing && (
                        <p className="dc-mention-text" style={{ marginTop: 8 }}>
                          {eventDetail.event.summary}
                        </p>
                      )}
                    </div>

                    <div className="dc-p2-detail-actions">
                      {(eventDetail.wikiPageId !== null || !isDemo) && (
                        <button
                          type="button"
                          className={`dc-btn ${eventDetail.wikiPageId !== null ? "dc-btn-primary" : "dc-btn-secondary"} dc-btn-xs`}
                          onClick={() =>
                            onOpenOrCreateWikiPage(
                              "life_event",
                              eventDetail.event.id,
                              eventDetail.wikiPageId,
                            )
                          }
                          data-testid="life-event-wiki-btn"
                        >
                          <Icon name="bookOpen" size={12} />
                          {eventDetail.wikiPageId !== null
                            ? "Open Wiki Page"
                            : "Create Wiki Page"}
                        </button>
                      )}
                      {!isDemo && (
                        <>
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-xs"
                            onClick={() => setEditing((v) => !v)}
                          >
                            <Icon name="edit" size={12} />
                            Edit
                          </button>
                          <button
                            type="button"
                            className="dc-btn dc-btn-danger dc-btn-xs"
                            onClick={() => setConfirmDeleteEvent((v) => !v)}
                            aria-label="Delete Life Event"
                            data-testid="life-event-delete-btn"
                          >
                            <Icon name="trash" size={12} />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {confirmDeleteEvent && !isDemo && (
                    <div className="dc-alert is-warning" role="alert">
                      <div className="dc-alert-content">
                        <div className="dc-alert-title">
                          Delete Life Event &ldquo;{eventDetail.event.title}&rdquo;?
                        </div>
                        <div className="dc-alert-body">
                          This permanently deletes the curated Life Event and its
                          bullet/entity links.
                        </div>
                      </div>
                      <div className="dc-inline-mini-form" style={{ flexShrink: 0 }}>
                        <button
                          type="button"
                          className="dc-btn dc-btn-secondary dc-btn-xs"
                          onClick={() => setConfirmDeleteEvent(false)}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="dc-btn dc-btn-danger dc-btn-xs"
                          onClick={() => {
                            setConfirmDeleteEvent(false);
                            void handleDeleteEvent();
                          }}
                          data-testid="life-event-confirm-delete-btn"
                        >
                          Confirm Delete
                        </button>
                      </div>
                    </div>
                  )}

                  {editing && !isDemo && (
                    <form
                      className="dc-p2-subbox"
                      onSubmit={(e) => void handleSaveEdit(e)}
                    >
                      <div className="dc-form-grid">
                        <label className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
                          <span className="dc-field-label">Title</span>
                          <input
                            type="text"
                            className="dc-input dc-input-xs"
                            value={editTitle}
                            onChange={(e) => setEditTitle(e.target.value)}
                            required
                          />
                        </label>
                        <label className="dc-form-field">
                          <span className="dc-field-label">Start Date</span>
                          <input
                            type="date"
                            className="dc-input dc-input-xs"
                            value={editStartDate}
                            onChange={(e) => setEditStartDate(e.target.value)}
                            required
                          />
                        </label>
                        <label className="dc-form-field">
                          <span className="dc-field-label">End Date</span>
                          <input
                            type="date"
                            className="dc-input dc-input-xs"
                            value={editEndDate}
                            onChange={(e) => setEditEndDate(e.target.value)}
                          />
                        </label>
                        <label className="dc-form-field">
                          <span className="dc-field-label">Category</span>
                          <DropdownSelect
                            ariaLabel="Edit category"
                            value={editCategory}
                            onChange={(v) => setEditCategory(v as LifeEventCategory)}
                            options={LIFE_EVENT_CATEGORIES.map((c) => ({
                              value: c,
                              label: LIFE_EVENT_CATEGORY_LABELS[c],
                            }))}
                            compact
                            fullWidth
                          />
                        </label>
                        <label className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
                          <span className="dc-field-label">Summary</span>
                          <textarea
                            className="dc-textarea"
                            rows={2}
                            value={editSummary}
                            onChange={(e) => setEditSummary(e.target.value)}
                          />
                        </label>
                      </div>
                      <div className="dc-modal-inline-actions">
                        <button type="submit" className="dc-btn dc-btn-primary dc-btn-xs">
                          Save
                        </button>
                        <button
                          type="button"
                          className="dc-btn dc-btn-ghost dc-btn-xs"
                          onClick={() => setEditing(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Event Aliases (matching Entity aliases, FR-EVT-01) */}
                  <div
                    className="dc-p2-subbox"
                    data-testid="life-event-aliases-section"
                  >
                    <div className="dc-field-label" style={{ marginBottom: 6 }}>
                      Aliases ({eventDetail.event.aliases.length})
                    </div>
                    <div className="dc-chip-row" style={{ marginBottom: isDemo ? 0 : 8 }}>
                      {eventDetail.event.aliases.length === 0 ? (
                        <span className="dc-muted-sm">
                          No aliases yet (e.g., short names or acronyms for{" "}
                          <code>[[Wiki-Links]]</code>).
                        </span>
                      ) : (
                        eventDetail.event.aliases.map((alias) => (
                          <span
                            key={alias.id}
                            className="dc-entity-pill"
                            data-testid={`life-event-alias-${alias.id}`}
                          >
                            <span>{alias.aliasText}</span>
                            {!isDemo && (
                              <button
                                type="button"
                                className="dc-entity-pill-x"
                                aria-label={`Remove alias ${alias.aliasText}`}
                                onClick={() => void handleRemoveAlias(alias.id)}
                              >
                                ×
                              </button>
                            )}
                          </span>
                        ))
                      )}
                    </div>
                    {!isDemo && (
                      <form
                        className="dc-inline-mini-form"
                        onSubmit={(e) => void handleAddAlias(e)}
                      >
                        <input
                          type="text"
                          className="dc-input dc-input-xs"
                          placeholder="Add alias (e.g. NPC 2026)…"
                          value={newAliasText}
                          onChange={(e) => setNewAliasText(e.target.value)}
                          data-testid="life-event-alias-input"
                        />
                        <button
                          type="submit"
                          className="dc-btn dc-btn-secondary dc-btn-xs"
                          disabled={!newAliasText.trim()}
                          data-testid="life-event-alias-add-btn"
                        >
                          Add
                        </button>
                      </form>
                    )}
                  </div>

                  {/* Event Mood Impact Analysis (FR-EVT-03) */}
                  <div className="dc-p2-subbox" data-testid="event-impact-section">
                    <div className="dc-impact-header">
                      <div className="dc-impact-title-stack">
                        <div className="dc-field-label">
                          Mood, Meaningfulness &amp; Scale Impact
                        </div>
                        <p className="dc-muted-sm" style={{ margin: 0 }}>
                          Comparing {eventDetail.impact.windowDays}d before,
                          during, and {eventDetail.impact.windowDays}d after (
                          {moodMode} mood)
                        </p>
                      </div>
                      <div
                        className="dc-segmented-group"
                        role="group"
                        aria-label="Impact comparison window"
                      >
                        {EVENT_IMPACT_WINDOWS.map((w) => (
                          <button
                            key={w}
                            type="button"
                            className={`dc-segmented-btn is-accent${windowDays === w ? " is-active" : ""}`}
                            onClick={() => setWindowDays(w)}
                            data-testid={`impact-window-${w}`}
                          >
                            {w}D
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="dc-impact-grid">
                      {(
                        [
                          {
                            label: "Before",
                            stats: eventDetail.impact.before,
                            moodDelta: null,
                            meaningDelta: null,
                          },
                          {
                            label: "During",
                            stats: eventDetail.impact.during,
                            moodDelta:
                              eventDetail.impact.deltas.duringVsBeforeMood,
                            meaningDelta:
                              eventDetail.impact.deltas
                                .duringVsBeforeMeaningfulness,
                          },
                          {
                            label: "After",
                            stats: eventDetail.impact.after,
                            moodDelta:
                              eventDetail.impact.deltas.afterVsBeforeMood,
                            meaningDelta:
                              eventDetail.impact.deltas
                                .afterVsBeforeMeaningfulness,
                          },
                        ] as const
                      ).map((col) => (
                        <div
                          key={col.label}
                          className={`dc-impact-card${col.label === "During" ? " is-highlight" : ""}`}
                          data-testid={`impact-card-${col.label.toLowerCase()}`}
                        >
                          <div className="dc-impact-card-top">
                            <span className="dc-impact-label">{col.label}</span>
                            <span className="dc-muted-sm dc-mono">
                              {col.stats.dayCount}d / {col.stats.entryCount}e
                            </span>
                          </div>
                          <div
                            className="dc-muted-sm dc-mono dc-date-range"
                            style={{ fontSize: 11 }}
                          >
                            <span className="dc-date-token">
                              {col.stats.dateFrom}
                            </span>
                            <span aria-hidden="true">→</span>
                            <span className="dc-date-token">
                              {col.stats.dateTo}
                            </span>
                          </div>
                          <div className="dc-impact-metric-row">
                            <span>Mood</span>
                            <span className="dc-mono dc-impact-metric-val">
                              <strong>
                                {col.stats.avgMood !== null
                                  ? col.stats.avgMood.toFixed(2)
                                  : "—"}
                              </strong>
                              {col.moodDelta !== null && (
                                <span
                                  className="dc-impact-metric-delta"
                                  style={{
                                    color:
                                      col.moodDelta >= 0
                                        ? "var(--dc-positive)"
                                        : "var(--dc-negative)",
                                  }}
                                >
                                  ({formatDelta(col.moodDelta, 2)})
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="dc-impact-metric-row">
                            <span>Meaningful</span>
                            <span className="dc-mono dc-impact-metric-val">
                              <span>
                                {col.stats.avgMeaningfulness !== null
                                  ? `${col.stats.avgMeaningfulness.toFixed(1)}%`
                                  : "—"}
                              </span>
                              {col.meaningDelta !== null && (
                                <span
                                  className="dc-impact-metric-delta"
                                  style={{
                                    color:
                                      col.meaningDelta >= 0
                                        ? "var(--dc-positive)"
                                        : "var(--dc-negative)",
                                  }}
                                >
                                  ({formatDelta(col.meaningDelta, 1, "%")})
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="dc-impact-metric-row">
                            <span>Avg Words</span>
                            <span className="dc-mono">
                              {col.stats.avgWordCount !== null
                                ? Math.round(col.stats.avgWordCount).toLocaleString()
                                : "—"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>

                    {eventDetail.impact.deltas.scales.length > 0 && (
                      <div className="dc-table-scroll" style={{ marginTop: 10 }}>
                        <table className="dc-table">
                          <thead>
                            <tr>
                              <th>Scale</th>
                              <th style={{ textAlign: "right" }}>Before</th>
                              <th style={{ textAlign: "right" }}>During</th>
                              <th style={{ textAlign: "right" }}>After</th>
                            </tr>
                          </thead>
                          <tbody>
                            {eventDetail.impact.deltas.scales.map((sc) => {
                              const b = eventDetail.impact.before.scales.find(
                                (s) => s.scaleName === sc.scaleName,
                              );
                              const d = eventDetail.impact.during.scales.find(
                                (s) => s.scaleName === sc.scaleName,
                              );
                              const a = eventDetail.impact.after.scales.find(
                                (s) => s.scaleName === sc.scaleName,
                              );
                              return (
                                <tr key={sc.scaleName}>
                                  <td>{sc.scaleName}</td>
                                  <td className="dc-mono" style={{ textAlign: "right" }}>
                                    {b ? b.avgValue.toFixed(2) : "—"}
                                  </td>
                                  <td className="dc-mono" style={{ textAlign: "right" }}>
                                    {d ? d.avgValue.toFixed(2) : "—"}
                                    {sc.duringVsBefore !== null && (
                                      <span
                                        style={{
                                          marginLeft: 4,
                                          fontSize: 11,
                                          color:
                                            sc.duringVsBefore >= 0
                                              ? "var(--dc-positive)"
                                              : "var(--dc-negative)",
                                        }}
                                      >
                                        ({formatDelta(sc.duringVsBefore, 2)})
                                      </span>
                                    )}
                                  </td>
                                  <td className="dc-mono" style={{ textAlign: "right" }}>
                                    {a ? a.avgValue.toFixed(2) : "—"}
                                    {sc.afterVsBefore !== null && (
                                      <span
                                        style={{
                                          marginLeft: 4,
                                          fontSize: 11,
                                          color:
                                            sc.afterVsBefore >= 0
                                              ? "var(--dc-positive)"
                                              : "var(--dc-negative)",
                                        }}
                                      >
                                        ({formatDelta(sc.afterVsBefore, 2)})
                                      </span>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Linked Entities */}
                  <div className="dc-p2-subbox">
                    <div className="dc-field-label" style={{ marginBottom: 6 }}>
                      Linked Entities ({eventDetail.event.linkedEntities.length})
                    </div>
                    <div className="dc-chip-row">
                      {eventDetail.event.linkedEntities.map((ent) => {
                        const color =
                          ENTITY_TYPE_COLORS[ent.entityType] ??
                          "var(--dc-accent)";
                        return (
                          <span
                            key={ent.entityId}
                            className="dc-entity-pill"
                            style={{
                              borderColor: `${color}55`,
                              backgroundColor: `${color}16`,
                            }}
                          >
                            <button
                              type="button"
                              className="dc-entity-pill-btn"
                              onClick={() => onSelectEntity(ent.entityId)}
                            >
                              <span
                                className="dc-chip-dot"
                                style={{ backgroundColor: color }}
                              />
                              {ent.canonicalName}
                            </button>
                            {!isDemo && (
                              <button
                                type="button"
                                className="dc-entity-pill-x"
                                aria-label={`Unlink ${ent.canonicalName}`}
                                onClick={() =>
                                  void handleUnlinkEntity(ent.entityId)
                                }
                              >
                                ×
                              </button>
                            )}
                          </span>
                        );
                      })}
                      {!isDemo && linkableEntities.length > 0 && (
                        <div className="dc-inline-mini-form">
                          <DropdownSelect
                            ariaLabel="Link entity to life event"
                            value={linkEntityId}
                            onChange={setLinkEntityId}
                            placeholder="+ Link entity…"
                            options={[
                              { value: "", label: "+ Link entity…" },
                              ...linkableEntities.map((e) => ({
                                value: String(e.id),
                                label: e.canonicalName,
                                dotColor:
                                  ENTITY_TYPE_COLORS[e.entityType] ??
                                  "var(--dc-accent)",
                                meta: ENTITY_TYPE_LABELS[e.entityType] ?? e.entityType,
                              })),
                            ]}
                            compact
                          />
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-xs"
                            disabled={!linkEntityId}
                            onClick={() => void handleLinkEntity()}
                          >
                            Link
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Linked Journal Bullets */}
                  <div className="dc-p2-subbox">
                    <div className="dc-field-label" style={{ marginBottom: 8 }}>
                      Linked Evidence Bullets ({eventDetail.linkedBullets.length})
                    </div>
                    {eventDetail.linkedBullets.length === 0 ? (
                      <div className="dc-empty-compact">
                        No journal bullets linked yet. Promote a bullet from the
                        Daily Event Stream or Day Reader Drawer.
                      </div>
                    ) : (
                      <div className="dc-mention-list">
                        {eventDetail.linkedBullets.map((b) => (
                          <div key={b.bulletId} className="dc-mention-row">
                            <div className="dc-mention-head">
                              <button
                                type="button"
                                className="dc-date-link dc-mono"
                                onClick={() => onSelectDate(b.entryDate)}
                              >
                                {b.entryDate} · {b.entryTime}
                              </button>
                              <span
                                className="dc-badge"
                                style={{
                                  borderColor: `${b.moodColorHex}55`,
                                  color: b.moodColorHex,
                                }}
                              >
                                {b.moodName}
                              </span>
                              {!isDemo && (
                                <button
                                  type="button"
                                  className="dc-mini-link-btn"
                                  onClick={() =>
                                    void handleUnlinkBullet(b.bulletId)
                                  }
                                >
                                  Unlink
                                </button>
                              )}
                            </div>
                            <p className="dc-mention-text">{b.text}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        /* Daily Event Stream (`Significant events today:`, FR-EVT-01 & FR-EVT-02) */
        <div className="dc-card" data-testid="daily-events-stream">
          <div className="dc-card-header">
            <div>
              <h2 className="dc-card-title">
                Daily Event Stream — Significant Events Today
              </h2>
              <p className="dc-card-subtitle">
                Parsed from your Daylio &ldquo;Significant events today:&rdquo;
                bullets · Promote noteworthy entries into multi-day Life Events
              </p>
            </div>
            <div className="dc-p2-toolbar-actions">
              <div className="dc-search-box" style={{ minWidth: 220 }}>
                <Icon name="search" size={14} className="dc-search-icon" />
                <input
                  type="text"
                  role="searchbox"
                  className="dc-search-input"
                  placeholder="Filter daily events..."
                  value={dailySearch}
                  onChange={(e) => {
                    setDailySearch(e.target.value);
                    setDailyPage(1);
                  }}
                />
                {dailySearch.length > 0 && (
                  <button
                    type="button"
                    className="dc-search-clear"
                    aria-label="Clear daily events search"
                    onClick={() => {
                      setDailySearch("");
                      setDailyPage(1);
                    }}
                  >
                    <Icon name="x" size={12} />
                  </button>
                )}
              </div>
              <label className="dc-checkbox-inline">
                <input
                  type="checkbox"
                  checked={unpromotedOnly}
                  onChange={(e) => {
                    setUnpromotedOnly(e.target.checked);
                    setDailyPage(1);
                  }}
                />
                <span>Unpromoted only</span>
              </label>
            </div>
          </div>

          {loadingDaily && !dailyStream ? (
            <div className="dc-empty-compact">Loading daily events…</div>
          ) : !dailyStream || dailyStream.items.length === 0 ? (
            <div className="dc-empty-compact">
              No daily &ldquo;Significant events today:&rdquo; bullets match the
              current filter.
            </div>
          ) : (
            <>
              <div className="dc-mention-list" style={{ marginTop: 10 }}>
                {dailyStream.items.map((item) => (
                  <div
                    key={item.bulletId}
                    className="dc-mention-row"
                    data-testid={`daily-event-item-${item.bulletId}`}
                  >
                    <div className="dc-mention-head">
                      <button
                        type="button"
                        className="dc-date-link dc-mono"
                        onClick={() => onSelectDate(item.entryDate)}
                      >
                        {item.entryDate} · {item.weekday}
                      </button>
                      <span
                        className="dc-badge dc-mono"
                        style={{
                          borderColor: `${item.moodColorHex}55`,
                          color: item.moodColorHex,
                        }}
                      >
                        {item.moodName} ({item.adjustedMood.toFixed(1)})
                      </span>
                      {item.linkedLifeEvents.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          className="dc-event-pill"
                          onClick={() => {
                            setSubTab("curated");
                            setSelectedEventId(ev.id);
                          }}
                        >
                          <Icon name="flag" size={11} />
                          {ev.title}
                        </button>
                      ))}
                      {!isDemo && (
                        <div
                          className="dc-inline-mini-form"
                          style={{ marginLeft: "auto" }}
                        >
                          {lifeEvents.length > 0 && (
                            <DropdownSelect
                              ariaLabel="Link bullet to existing Life Event"
                              value=""
                              placeholder="+ Link to event…"
                              onChange={(v) => {
                                const eid = Number.parseInt(v, 10);
                                if (Number.isInteger(eid) && eid > 0) {
                                  void handleLinkDailyBulletToExisting(
                                    item.bulletId,
                                    eid,
                                  );
                                }
                              }}
                              options={[
                                { value: "", label: "+ Link to event…" },
                                ...lifeEvents
                                  .filter(
                                    (ev) =>
                                      !item.linkedLifeEvents.some(
                                        (linked) => linked.id === ev.id,
                                      ),
                                  )
                                  .map((ev) => ({
                                    value: String(ev.id),
                                    label: ev.title,
                                    meta: ev.startDate,
                                  })),
                              ]}
                              compact
                              testId={`link-daily-select-${item.bulletId}`}
                            />
                          )}
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-xs"
                            onClick={() => startPromoteFromDailyBullet(item)}
                            data-testid={`promote-daily-btn-${item.bulletId}`}
                          >
                            <Icon name="flag" size={11} />
                            Promote to Life Event
                          </button>
                        </div>
                      )}
                    </div>
                    <p className="dc-mention-text">{item.text}</p>
                    {item.entities.length > 0 && (
                      <div className="dc-bullet-meta-chips">
                        {item.entities.map((ent) => {
                          const color =
                            ENTITY_TYPE_COLORS[ent.entityType] ??
                            "var(--dc-accent)";
                          return (
                            <button
                              key={ent.entityId}
                              type="button"
                              className="dc-entity-pill dc-entity-pill-btn"
                              style={{
                                borderColor: `${color}55`,
                                backgroundColor: `${color}16`,
                              }}
                              onClick={() => onSelectEntity(ent.entityId)}
                            >
                              <span
                                className="dc-chip-dot"
                                style={{ backgroundColor: color }}
                              />
                              {ent.canonicalName}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </div>

              {totalDailyPages > 1 && (
                <nav className="dc-pagination" aria-label="Daily event stream pagination">
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={dailyPage <= 1}
                    onClick={() => setDailyPage((p) => Math.max(1, p - 1))}
                  >
                    <Icon name="chevronLeft" size={13} />
                    Prev
                  </button>
                  <span className="dc-muted-sm dc-mono">
                    Page {dailyPage} of {totalDailyPages} ({dailyStream.total}{" "}
                    events)
                  </span>
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    disabled={dailyPage >= totalDailyPages}
                    onClick={() =>
                      setDailyPage((p) => Math.min(totalDailyPages, p + 1))
                    }
                  >
                    Next
                    <Icon name="chevronRight" size={13} />
                  </button>
                </nav>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
