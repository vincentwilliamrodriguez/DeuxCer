import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import type {
  BackgroundJobRecord,
  DataMode,
  EntityBlocklistRecord,
  EntityDetailResponse,
  EntityDirectoryResponse,
  EntityReviewStatus,
  EntitySummaryRecord,
  EntityType,
  MoodMode,
} from "../../shared/types.js";
import {
  BULLET_TYPE_LABELS,
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  ENTITY_TYPES,
} from "../../shared/constants.js";
import {
  buildEntityHighlightSegments,
  computeEntityMergeSimilarity,
} from "../../shared/smartMatch.js";
import {
  addEntityAliasApi,
  addEntityBlocklistApi,
  bulkDeleteEntitiesApi,
  cancelJob,
  createEntityApi,
  deleteEntityApi,
  fetchEntities,
  fetchEntityBlocklist,
  fetchEntityDetail,
  fetchJobStatus,
  mergeEntitiesApi,
  removeEntityAliasApi,
  removeEntityBlocklistApi,
  scanEntityMentionsApi,
  startNerJob,
  updateEntityApi,
} from "../api/client.js";
import type { DayReaderHighlightContext } from "./DayReaderDrawer.js";
import {
  DropdownSelect,
  type DropdownOption,
  type DropdownOptionGroup,
} from "./DropdownSelect.js";
import { EntityCleanupModal } from "./EntityCleanupModal.js";
import { EntityDailyHeatmap } from "./EntityDailyHeatmap.js";
import { Icon } from "./Icon.js";

const ENTITIES_PAGE_SIZE = 25;
const MENTIONS_PAGE_SIZE = 15;

const ENTITY_TYPE_OPTIONS: DropdownOption[] = ENTITY_TYPES.map((t) => ({
  value: t,
  label: ENTITY_TYPE_LABELS[t],
  dotColor: ENTITY_TYPE_COLORS[t],
}));

const SORT_OPTIONS: DropdownOption[] = [
  { value: "mentions", label: "Sort: Mentions" },
  { value: "moodLift", label: "Sort: Mood Lift" },
  { value: "lastSeen", label: "Sort: Last Seen" },
  { value: "name", label: "Sort: Name" },
];

const NER_SCOPE_OPTIONS: DropdownOption[] = [
  { value: "new_only", label: "NER: New bullets" },
  { value: "all", label: "NER: All bullets" },
];

export interface EntitiesViewProps {
  mode: DataMode;
  moodMode: MoodMode;
  isOnline?: boolean;
  initialSelectedEntityId?: number | null;
  refreshTick: number;
  onSelectDate: (date: string, highlight?: DayReaderHighlightContext) => void;
  onSelectLifeEvent: (eventId: number) => void;
  onOpenOrCreateWikiPage: (
    targetType: "entity" | "life_event",
    targetId: number,
    existingWikiPageId: number | null,
  ) => void;
  onPromoteEntityToEvent: (
    entity: EntityDetailResponse["entity"],
    mentionBulletIds: number[],
  ) => void;
  onMutated: () => void;
}

function formatSigned(val: number | null, decimals = 2, suffix = ""): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const sign = val >= 0 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}${suffix}`;
}

export function EntitiesView({
  mode,
  moodMode,
  isOnline = true,
  initialSelectedEntityId = null,
  refreshTick,
  onSelectDate,
  onSelectLifeEvent,
  onOpenOrCreateWikiPage,
  onPromoteEntityToEvent,
  onMutated,
}: EntitiesViewProps) {
  const [search, setSearch] = useState("");
  const [entityType, setEntityType] = useState<EntityType | "">("");
  const [reviewStatus, setReviewStatus] = useState<EntityReviewStatus | "">("");
  const [sortBy, setSortBy] = useState<"mentions" | "name" | "lastSeen" | "moodLift">("mentions");
  const [entitiesPage, setEntitiesPage] = useState<number>(1);

  const [directory, setDirectory] = useState<EntityDirectoryResponse | null>(null);
  const [loadingDir, setLoadingDir] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(initialSelectedEntityId);
  const [detail, setDetail] = useState<EntityDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Panels & modals
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [showBlocklist, setShowBlocklist] = useState(false);
  const [blocklist, setBlocklist] = useState<EntityBlocklistRecord[]>([]);
  const [newBlockTerm, setNewBlockTerm] = useState("");

  // Create entity form
  const [newName, setNewName] = useState("");
  const [newType, setNewType] = useState<EntityType>("PERSON");
  const [newAliases, setNewAliases] = useState("");
  const [newNotes, setNewNotes] = useState("");

  // Edit entity state
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editType, setEditType] = useState<EntityType>("PERSON");
  const [editNotes, setEditNotes] = useState("");
  const [aliasInput, setAliasInput] = useState("");
  const [mergeTargetId, setMergeTargetId] = useState<string>("");
  const [mentionsPage, setMentionsPage] = useState<number>(1);
  const [scanningEntity, setScanningEntity] = useState(false);

  // Mass Delete Low-Mention Entities modal state
  const [massDeleteOpen, setMassDeleteOpen] = useState(false);
  const [massDeleteThreshold, setMassDeleteThreshold] = useState("2");
  const [massDeleteType, setMassDeleteType] = useState<EntityType | "">("");
  const [massDeleteBlocklist, setMassDeleteBlocklist] = useState(true);
  const [massDeleteCandidatesPool, setMassDeleteCandidatesPool] = useState<
    EntitySummaryRecord[]
  >([]);
  const [massDeleteLoadingPool, setMassDeleteLoadingPool] = useState(false);
  const [massDeleteBusy, setMassDeleteBusy] = useState(false);
  const [confirmEntityAction, setConfirmEntityAction] = useState<
    | { kind: "delete" }
    | { kind: "blocklist" }
    | {
        kind: "merge";
        sourceId: number;
        sourceName: string;
        targetId: number;
        targetName: string;
      }
    | null
  >(null);
  const massDeleteModalRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap(massDeleteOpen, massDeleteModalRef, {
    onEscape: () => {
      if (!massDeleteBusy) setMassDeleteOpen(false);
    },
  });

  // NER Async Job polling
  const [activeJob, setActiveJob] = useState<BackgroundJobRecord | null>(null);
  const [nerScope, setNerScope] = useState<"new_only" | "all">("new_only");

  const [notice, setNotice] = useState<{
    kind: "success" | "error" | "warning";
    message: string;
  } | null>(null);

  const dirSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const lastRevealedInitialIdRef = useRef<number | null>(null);
  const lastConsumedInitialIdRef = useRef<number | null>(null);
  const isDemo = mode === "demo";

  const revealEntityOnPage = useCallback(
    (id: number, items: readonly EntitySummaryRecord[]) => {
      const idx = items.findIndex((item) => item.id === id);
      if (idx >= 0) {
        setEntitiesPage(Math.floor(idx / ENTITIES_PAGE_SIZE) + 1);
      }
    },
    [],
  );

  function handleSelectAndRevealEntity(id: number) {
    setSelectedId(id);
    if (directory) {
      revealEntityOnPage(id, directory.items);
    }
  }

  // Consume initialSelectedEntityId ONLY when the prop itself changes to a new entity
  useEffect(() => {
    if (!initialSelectedEntityId) {
      lastConsumedInitialIdRef.current = null;
      lastRevealedInitialIdRef.current = null;
      return;
    }
    if (lastConsumedInitialIdRef.current !== initialSelectedEntityId) {
      lastConsumedInitialIdRef.current = initialSelectedEntityId;
      setSelectedId(initialSelectedEntityId);
    }
  }, [initialSelectedEntityId]);

  // Reveal that entity's page once when directory is loaded (never snaps selectedId back!)
  useEffect(() => {
    if (
      !initialSelectedEntityId ||
      !directory ||
      lastRevealedInitialIdRef.current === initialSelectedEntityId
    ) {
      return;
    }
    const idx = directory.items.findIndex(
      (item) => item.id === initialSelectedEntityId,
    );
    if (idx >= 0) {
      setEntitiesPage(Math.floor(idx / ENTITIES_PAGE_SIZE) + 1);
      lastRevealedInitialIdRef.current = initialSelectedEntityId;
    }
  }, [initialSelectedEntityId, directory]);

  // Reset entity-scoped transient action state whenever selected entity changes
  useEffect(() => {
    setMergeTargetId("");
    setConfirmEntityAction(null);
    setEditing(false);
    setMentionsPage(1);
  }, [selectedId]);

  useEffect(() => {
    setEntitiesPage(1);
  }, [search, entityType, reviewStatus, sortBy, mode]);

  useEffect(() => {
    setActiveJob(null);
    setNotice(null);
    setEditing(false);
    setShowCreateForm(false);
    setMassDeleteOpen(false);
    setConfirmEntityAction(null);
    setMentionsPage(1);
  }, [mode]);

  const loadDirectory = useCallback(async () => {
    const seq = ++dirSeqRef.current;
    setLoadingDir(true);
    try {
      const res = await fetchEntities({
        q: search.trim() || undefined,
        entityType: entityType || undefined,
        reviewStatus: reviewStatus || undefined,
        sortBy,
        moodMode,
        mode,
      });
      if (dirSeqRef.current !== seq) return;
      setDirectory(res);
      setSelectedId((prev) => {
        if (prev && res.items.some((i) => i.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      if (dirSeqRef.current !== seq) return;
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to load entities.",
      });
    } finally {
      if (dirSeqRef.current === seq) setLoadingDir(false);
    }
  }, [search, entityType, reviewStatus, sortBy, moodMode, mode]);

  const loadDetail = useCallback(
    async (id: number | null) => {
      if (!id) {
        setDetail(null);
        return;
      }
      const seq = ++detailSeqRef.current;
      setLoadingDetail(true);
      try {
        const res = await fetchEntityDetail(id, moodMode, mode);
        if (detailSeqRef.current !== seq) return;
        setDetail(res);
        setEditName(res.entity.canonicalName);
        setEditType(res.entity.entityType);
        setEditNotes(res.entity.notes);
        setEditing(false);
      } catch {
        if (detailSeqRef.current !== seq) return;
        setDetail(null);
      } finally {
        if (detailSeqRef.current === seq) setLoadingDetail(false);
      }
    },
    [moodMode, mode],
  );

  const loadBlocklist = useCallback(async () => {
    try {
      const res = await fetchEntityBlocklist(mode);
      setBlocklist(res.items);
    } catch {
      // ignore
    }
  }, [mode]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory, refreshTick]);

  useEffect(() => {
    setMentionsPage(1);
    void loadDetail(selectedId);
  }, [selectedId, loadDetail, refreshTick]);

  // Load unfiltered entity pool when Mass Delete modal opens so preview matches server-side deletion set
  useEffect(() => {
    if (!massDeleteOpen) return;
    let active = true;
    setMassDeleteLoadingPool(true);
    fetchEntities({ moodMode, mode })
      .then((res) => {
        if (active) setMassDeleteCandidatesPool(res.items);
      })
      .catch(() => {
        if (active) setMassDeleteCandidatesPool([]);
      })
      .finally(() => {
        if (active) setMassDeleteLoadingPool(false);
      });
    return () => {
      active = false;
    };
  }, [massDeleteOpen, moodMode, mode]);

  useEffect(() => {
    if (showBlocklist) {
      void loadBlocklist();
    }
  }, [showBlocklist, loadBlocklist, refreshTick]);

  // Poll active background NER job until terminal state
  useEffect(() => {
    if (
      !activeJob ||
      (activeJob.status !== "queued" && activeJob.status !== "running")
    ) {
      return;
    }
    const timer = window.setInterval(async () => {
      try {
        const next = await fetchJobStatus(activeJob.id, mode);
        setActiveJob(next);
        if (
          next.status === "completed" ||
          next.status === "failed" ||
          next.status === "cancelled"
        ) {
          onMutated();
          void loadDirectory();
        }
      } catch {
        // stop polling on error
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [activeJob, mode, onMutated, loadDirectory]);

  async function handleRunNer() {
    if (isDemo) return;
    setNotice(null);
    try {
      const job = await startNerJob({ scope: nerScope, engine: "auto" });
      setActiveJob(job);
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to start NER extraction.",
      });
    }
  }

  async function handleCreateEntity(e: React.FormEvent) {
    e.preventDefault();
    if (isDemo || !newName.trim()) return;
    setNotice(null);
    try {
      const aliases = newAliases
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const created = await createEntityApi({
        canonicalName: newName.trim(),
        entityType: newType,
        aliases,
        notes: newNotes.trim(),
      });
      setNewName("");
      setNewAliases("");
      setNewNotes("");
      setShowCreateForm(false);
      setSelectedId(created.entity.id);
      setDetail(created);
      onMutated();
      await loadDirectory();
      setNotice({
        kind: "success",
        message: `Created canonical entity "${created.entity.canonicalName}".`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to create entity.",
      });
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || isDemo) return;
    try {
      const updated = await updateEntityApi(detail.entity.id, {
        canonicalName: editName.trim(),
        entityType: editType,
        notes: editNotes,
      });
      setDetail(updated);
      setEditing(false);
      onMutated();
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update entity.",
      });
    }
  }

  async function handleToggleReviewStatus() {
    if (!detail || isDemo) return;
    const nextStatus: EntityReviewStatus =
      detail.entity.reviewStatus === "reviewed" ? "unreviewed" : "reviewed";
    try {
      const updated = await updateEntityApi(detail.entity.id, {
        reviewStatus: nextStatus,
      });
      setDetail(updated);
      onMutated();
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to update status.",
      });
    }
  }

  async function handleAddAlias(e: React.FormEvent) {
    e.preventDefault();
    if (!detail || isDemo || !aliasInput.trim()) return;
    try {
      await addEntityAliasApi(detail.entity.id, aliasInput.trim());
      setAliasInput("");
      await loadDetail(detail.entity.id);
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to add alias.",
      });
    }
  }

  async function handleRemoveAlias(aliasId: number) {
    if (!detail || isDemo) return;
    try {
      await removeEntityAliasApi(detail.entity.id, aliasId);
      await loadDetail(detail.entity.id);
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to remove alias.",
      });
    }
  }

  async function handleMergeInto(
    explicitSourceId?: number,
    explicitTargetId?: number,
    explicitSourceName?: string,
  ) {
    if (isDemo) return;
    const sourceId = explicitSourceId ?? detail?.entity.id;
    const sourceName = explicitSourceName ?? detail?.entity.canonicalName;
    const targetId =
      explicitTargetId ?? Number.parseInt(mergeTargetId, 10);
    if (
      !sourceId ||
      !Number.isInteger(targetId) ||
      targetId === sourceId
    ) {
      return;
    }
    try {
      const merged = await mergeEntitiesApi({
        sourceIds: [sourceId],
        targetId,
      });
      setMergeTargetId("");
      setConfirmEntityAction(null);
      setSelectedId(merged.entity.id);
      setDetail(merged);
      onMutated();
      await loadDirectory();
      setNotice({
        kind: "success",
        message: `Merged "${sourceName ?? sourceId}" into "${merged.entity.canonicalName}".`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to merge entities.",
      });
    }
  }

  async function handleBlocklistCurrent() {
    if (!detail || isDemo) return;
    try {
      await addEntityBlocklistApi({
        entityId: detail.entity.id,
        reason: "Ignored false positive",
      });
      setNotice({
        kind: "success",
        message: `Blocklisted "${detail.entity.canonicalName}" and removed its mentions.`,
      });
      setSelectedId(null);
      setDetail(null);
      onMutated();
      await loadDirectory();
      if (showBlocklist) await loadBlocklist();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to blocklist entity.",
      });
    }
  }

  async function handleDeleteCurrent() {
    if (!detail || isDemo) return;
    try {
      await deleteEntityApi(detail.entity.id);
      setNotice({
        kind: "success",
        message: `Deleted entity "${detail.entity.canonicalName}".`,
      });
      setSelectedId(null);
      setDetail(null);
      onMutated();
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to delete entity.",
      });
    }
  }

  async function handleAddBlockTerm(e: React.FormEvent) {
    e.preventDefault();
    if (isDemo || !newBlockTerm.trim()) return;
    try {
      await addEntityBlocklistApi({ term: newBlockTerm.trim() });
      setNewBlockTerm("");
      await loadBlocklist();
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to blocklist term.",
      });
    }
  }

  async function handleUnblockTerm(id: number) {
    if (isDemo) return;
    try {
      await removeEntityBlocklistApi(id);
      await loadBlocklist();
      await loadDirectory();
    } catch (err) {
      setNotice({
        kind: "error",
        message: err instanceof Error ? err.message : "Failed to remove term.",
      });
    }
  }

  async function handleScanEntity() {
    if (!detail || isDemo || scanningEntity) return;
    setScanningEntity(true);
    setNotice(null);
    try {
      const res = await scanEntityMentionsApi(detail.entity.id);
      onMutated();
      await Promise.all([loadDirectory(), loadDetail(detail.entity.id)]);
      setNotice({
        kind: "success",
        message: `Scanned journals for "${res.canonicalName}": ${res.totalOccurrences} occurrence${res.totalOccurrences === 1 ? "" : "s"} across ${res.bulletsMatched} bullet${res.bulletsMatched === 1 ? "" : "s"} (${res.entriesMatched} entr${res.entriesMatched === 1 ? "y" : "ies"}) — +${res.added} added, ${res.updated} updated, ${res.removed} removed.`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to scan journals for entity.",
      });
    } finally {
      setScanningEntity(false);
    }
  }

  async function handleMassDeleteConfirm() {
    if (isDemo || massDeleteBusy) return;
    const thresholdNum = Number.parseInt(massDeleteThreshold, 10);
    if (!Number.isInteger(thresholdNum) || thresholdNum < 1) {
      setNotice({
        kind: "error",
        message: "Enter a whole-number mention threshold (>= 1).",
      });
      return;
    }
    setMassDeleteBusy(true);
    setNotice(null);
    try {
      const res = await bulkDeleteEntitiesApi({
        maxMentionsExclusive: thresholdNum,
        entityType: massDeleteType || undefined,
        addToBlocklist: massDeleteBlocklist,
      });
      setMassDeleteOpen(false);
      if (selectedId && res.deletedIds.includes(selectedId)) {
        setSelectedId(null);
        setDetail(null);
      }
      onMutated();
      await loadDirectory();
      setNotice({
        kind: "success",
        message: `Deleted ${res.deletedCount} entit${res.deletedCount === 1 ? "y" : "ies"} with fewer than ${thresholdNum} mention${thresholdNum === 1 ? "" : "s"}${res.blocklistedCount > 0 ? ` (${res.blocklistedCount} added to blocklist)` : ""}.`,
      });
    } catch (err) {
      setNotice({
        kind: "error",
        message:
          err instanceof Error ? err.message : "Failed to delete low-mention entities.",
      });
    } finally {
      setMassDeleteBusy(false);
    }
  }

  const jobRunning =
    activeJob &&
    (activeJob.status === "queued" || activeJob.status === "running");

  const otherEntities = useMemo(
    () =>
      (directory?.items ?? []).filter(
        (item) => item.id !== detail?.entity.id,
      ),
    [directory?.items, detail?.entity.id],
  );

  // Similarity-first ordering for "Merge into" dropdown, then alphabetical
  const mergeGroups = useMemo<DropdownOptionGroup[]>(() => {
    if (!detail || otherEntities.length === 0) return [];
    const scored = otherEntities.map((cand) => ({
      cand,
      score: computeEntityMergeSimilarity(detail.entity, cand),
    }));
    const similar = scored
      .filter((s) => s.score >= 0.35)
      .sort((a, b) => {
        if (Math.abs(b.score - a.score) > 0.001) return b.score - a.score;
        return a.cand.canonicalName.localeCompare(b.cand.canonicalName);
      })
      .slice(0, 8);
    const similarIds = new Set(similar.map((s) => s.cand.id));
    const rest = otherEntities
      .filter((c) => !similarIds.has(c.id))
      .sort((a, b) => a.canonicalName.localeCompare(b.canonicalName));

    const toOpt = (o: EntitySummaryRecord): DropdownOption => ({
      value: String(o.id),
      label: o.canonicalName,
      dotColor: ENTITY_TYPE_COLORS[o.entityType] ?? "var(--dc-accent)",
      meta: `${ENTITY_TYPE_LABELS[o.entityType] ?? o.entityType} · ${o.mentionCount}`,
    });

    const groups: DropdownOptionGroup[] = [];
    if (similar.length > 0) {
      groups.push({
        label: "Most Similar",
        options: similar.map((s) => toOpt(s.cand)),
      });
    }
    if (rest.length > 0) {
      groups.push({
        label: similar.length > 0 ? "All Other Entities (A–Z)" : "Entities (A–Z)",
        options: rest.map(toOpt),
      });
    }
    return groups;
  }, [detail, otherEntities]);

  const parsedMassThreshold = Number.parseInt(massDeleteThreshold, 10);
  const validMassThreshold =
    Number.isInteger(parsedMassThreshold) && parsedMassThreshold >= 1;
  const massDeleteMatches = useMemo(() => {
    if (!validMassThreshold) return [];
    return massDeleteCandidatesPool
      .filter((e) => {
        if (massDeleteType && e.entityType !== massDeleteType) return false;
        return e.mentionCount < parsedMassThreshold;
      })
      .sort((a, b) => {
        if (a.mentionCount !== b.mentionCount) return a.mentionCount - b.mentionCount;
        return a.canonicalName.localeCompare(b.canonicalName);
      });
  }, [massDeleteCandidatesPool, massDeleteType, parsedMassThreshold, validMassThreshold]);

  const highlightTerms = useMemo(() => {
    if (!detail) return [];
    return [
      detail.entity.canonicalName,
      ...detail.entity.aliases.map((a) => a.aliasText),
    ];
  }, [detail]);

  const totalEntities = directory?.items.length ?? 0;
  const totalEntityPages = Math.max(
    1,
    Math.ceil(totalEntities / ENTITIES_PAGE_SIZE),
  );
  const currentEntitiesPage = Math.min(
    Math.max(1, entitiesPage),
    totalEntityPages,
  );
  const pagedEntities = useMemo(() => {
    if (!directory) return [];
    const start = (currentEntitiesPage - 1) * ENTITIES_PAGE_SIZE;
    return directory.items.slice(start, start + ENTITIES_PAGE_SIZE);
  }, [directory, currentEntitiesPage]);

  useEffect(() => {
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [currentEntitiesPage]);

  const entityRangeStart =
    totalEntities === 0 ? 0 : (currentEntitiesPage - 1) * ENTITIES_PAGE_SIZE + 1;
  const entityRangeEnd = Math.min(
    currentEntitiesPage * ENTITIES_PAGE_SIZE,
    totalEntities,
  );

  const totalMentionsCount = detail?.mentions.length ?? 0;
  const totalMentionPages = Math.max(
    1,
    Math.ceil(totalMentionsCount / MENTIONS_PAGE_SIZE),
  );
  const currentMentionsPage = Math.min(Math.max(1, mentionsPage), totalMentionPages);
  const pagedMentions = useMemo(() => {
    if (!detail) return [];
    const start = (currentMentionsPage - 1) * MENTIONS_PAGE_SIZE;
    return detail.mentions.slice(start, start + MENTIONS_PAGE_SIZE);
  }, [detail, currentMentionsPage]);

  return (
    <section className="dc-p2-workspace" data-testid="entities-view">
      {/* Top Toolbar */}
      <div className="dc-card dc-p2-toolbar">
        <div className="dc-p2-toolbar-row">
          <div className="dc-search-box" style={{ flex: "1 1 240px" }}>
            <Icon name="search" size={14} className="dc-search-icon" />
            <input
              type="text"
              role="searchbox"
              className="dc-search-input"
              placeholder="Search entities & aliases..."
              aria-label="Search entities and aliases"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              data-testid="entities-search-input"
            />
            {search.length > 0 && (
              <button
                type="button"
                className="dc-search-clear"
                aria-label="Clear entity search"
                onClick={() => setSearch("")}
                data-testid="entities-search-clear"
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>

          <div className="dc-p2-toolbar-actions">
            <DropdownSelect
              ariaLabel="Sort entities"
              value={sortBy}
              onChange={(next) =>
                setSortBy(
                  next as "mentions" | "name" | "lastSeen" | "moodLift",
                )
              }
              options={SORT_OPTIONS}
              compact
              testId="entities-sort-select"
            />

            <DropdownSelect
              ariaLabel="NER extraction scope"
              value={nerScope}
              onChange={(next) => setNerScope(next as "new_only" | "all")}
              options={NER_SCOPE_OPTIONS}
              disabled={isDemo || Boolean(jobRunning)}
              compact
              testId="entities-ner-scope-select"
            />

            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              disabled={isDemo || !isOnline || Boolean(jobRunning)}
              onClick={() => void handleRunNer()}
              data-testid="run-ner-btn"
              title={
                !isOnline
                  ? "Offline — Neural NER runs on the server when online (use Scan Journals offline)"
                  : isDemo
                    ? "Switch to Live mode to run local ONNX NER extraction"
                    : "Run local ONNX NER + alias dictionary extraction"
              }
            >
              <Icon
                name={jobRunning ? "refresh" : !isOnline ? "wifiOff" : "play"}
                size={13}
                className={jobRunning ? "dc-spin" : ""}
              />
              {jobRunning
                ? `Extracting ${Math.round(activeJob.progress)}%`
                : !isOnline
                  ? "Run NER (Offline)"
                  : "Run NER"}
            </button>

            <button
              type="button"
              className="dc-btn dc-btn-primary dc-btn-sm"
              onClick={() => setCleanupOpen(true)}
              data-testid="open-cleanup-relay-btn"
            >
              <Icon name="sparkles" size={13} />
              Cleanup Relay
              {(directory?.unreviewedCount ?? 0) > 0 && (
                <span className="dc-btn-pill-count">
                  {directory!.unreviewedCount}
                </span>
              )}
            </button>

            <button
              type="button"
              className={`dc-btn dc-btn-secondary dc-btn-sm${showBlocklist ? " is-active" : ""}`}
              onClick={() => setShowBlocklist((v) => !v)}
              data-testid="toggle-blocklist-btn"
            >
              <Icon name="ban" size={13} />
              Blocklist ({directory?.blocklistCount ?? 0})
            </button>

            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              disabled={isDemo}
              onClick={() => setMassDeleteOpen(true)}
              aria-label="Bulk delete low-mention entities"
              title={
                isDemo
                  ? "Switch to Live mode to bulk delete entities"
                  : "Bulk delete low-mention entities"
              }
              data-testid="mass-delete-entities-btn"
            >
              <Icon name="trash" size={13} />
              Bulk Delete
            </button>

            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-sm"
              disabled={isDemo}
              title={
                isDemo
                  ? "Switch to Live mode to create entities"
                  : "Create a new canonical entity"
              }
              onClick={() => setShowCreateForm((v) => !v)}
              data-testid="new-entity-btn"
            >
              <Icon name="plus" size={13} />
              New Entity
            </button>
          </div>
        </div>

        <div className="dc-p2-filter-row">
          <div className="dc-chip-row" role="group" aria-label="Filter by entity type">
            <button
              type="button"
              className={`dc-chip${entityType === "" ? " is-active" : ""}`}
              onClick={() => setEntityType("")}
            >
              All Types
            </button>
            {ENTITY_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                className={`dc-chip${entityType === t ? " is-active" : ""}`}
                onClick={() => setEntityType(entityType === t ? "" : t)}
                data-testid={`entity-type-filter-${t}`}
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

          <div
            className="dc-segmented-group"
            role="group"
            aria-label="Filter by review status"
          >
            {(
              [
                { value: "", label: `All (${(directory?.reviewedCount ?? 0) + (directory?.unreviewedCount ?? 0)})` },
                { value: "unreviewed", label: `Unreviewed (${directory?.unreviewedCount ?? 0})` },
                { value: "reviewed", label: `Reviewed (${directory?.reviewedCount ?? 0})` },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value || "all"}
                type="button"
                className={`dc-segmented-btn is-accent${reviewStatus === opt.value ? " is-active" : ""}`}
                onClick={() => setReviewStatus(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Active NER Job Progress Strip */}
      {activeJob && (
        <div
          className={`dc-alert is-${activeJob.status === "failed" ? "error" : activeJob.status === "completed" ? "success" : "warning"}`}
          role="status"
          data-testid="ner-job-status"
        >
          <div className="dc-alert-content" style={{ flex: 1 }}>
            <div className="dc-alert-title">
              NER Extraction: {activeJob.status.toUpperCase()} ({Math.round(activeJob.progress)}%)
            </div>
            <div className="dc-alert-body">
              {activeJob.errorMessage || activeJob.message}
            </div>
            {jobRunning && (
              <div className="dc-progress-track">
                <div
                  className="dc-progress-fill"
                  style={{ width: `${Math.min(100, Math.max(4, activeJob.progress))}%` }}
                />
              </div>
            )}
          </div>
          {jobRunning ? (
            <button
              type="button"
              className="dc-btn dc-btn-secondary dc-btn-xs"
              onClick={() => void cancelJob(activeJob.id).then(setActiveJob)}
            >
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className="dc-icon-btn"
              aria-label="Dismiss job banner"
              onClick={() => setActiveJob(null)}
            >
              <Icon name="x" size={14} />
            </button>
          )}
        </div>
      )}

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

      {/* Optional New Entity Form */}
      {showCreateForm && !isDemo && (
        <form
          className="dc-card dc-p2-inline-panel"
          onSubmit={(e) => void handleCreateEntity(e)}
          data-testid="create-entity-form"
        >
          <div className="dc-card-header">
            <h3 className="dc-card-title">Create Canonical Entity</h3>
            <button
              type="button"
              className="dc-icon-btn"
              onClick={() => setShowCreateForm(false)}
              aria-label="Close new entity form"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          <div className="dc-form-grid">
            <label className="dc-form-field">
              <span className="dc-field-label">Canonical Name</span>
              <input
                type="text"
                className="dc-input"
                required
                placeholder="e.g., Plus Ultra Fitness Gym"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                data-testid="create-entity-name"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">Entity Type</span>
              <DropdownSelect
                ariaLabel="Entity Type"
                value={newType}
                onChange={(v) => setNewType(v as EntityType)}
                options={ENTITY_TYPE_OPTIONS}
                fullWidth
                testId="create-entity-type"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">Aliases (comma-separated)</span>
              <input
                type="text"
                className="dc-input"
                placeholder="e.g., Plus Ultra, PUF Gym"
                value={newAliases}
                onChange={(e) => setNewAliases(e.target.value)}
                data-testid="create-entity-aliases"
              />
            </label>
            <label className="dc-form-field">
              <span className="dc-field-label">Notes</span>
              <input
                type="text"
                className="dc-input"
                placeholder="Optional short note"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
              />
            </label>
          </div>
          <div className="dc-modal-inline-actions">
            <button
              type="submit"
              className="dc-btn dc-btn-primary dc-btn-sm"
              data-testid="create-entity-submit"
            >
              Create Entity
            </button>
          </div>
        </form>
      )}

      {/* Optional Blocklist Manager Panel */}
      {showBlocklist && (
        <div className="dc-card dc-p2-inline-panel" data-testid="blocklist-panel">
          <div className="dc-card-header">
            <h3 className="dc-card-title">Ignored / Blocklisted Terms</h3>
            <button
              type="button"
              className="dc-icon-btn"
              onClick={() => setShowBlocklist(false)}
              aria-label="Close blocklist panel"
            >
              <Icon name="x" size={14} />
            </button>
          </div>
          {!isDemo && (
            <form
              className="dc-inline-form-row"
              onSubmit={(e) => void handleAddBlockTerm(e)}
            >
              <input
                type="text"
                className="dc-input"
                placeholder="Add false positive term to blocklist..."
                value={newBlockTerm}
                onChange={(e) => setNewBlockTerm(e.target.value)}
                data-testid="blocklist-add-input"
              />
              <button
                type="submit"
                className="dc-btn dc-btn-secondary dc-btn-sm"
                data-testid="blocklist-add-submit"
              >
                Block Term
              </button>
            </form>
          )}
          {blocklist.length === 0 ? (
            <div className="dc-empty-compact">No blocklisted terms yet.</div>
          ) : (
            <div className="dc-chip-row">
              {blocklist.map((b) => (
                <span key={b.id} className="dc-badge">
                  <span>{b.term}</span>
                  {!isDemo && (
                    <button
                      type="button"
                      className="dc-entity-pill-x"
                      aria-label={`Unblock ${b.term}`}
                      onClick={() => void handleUnblockTerm(b.id)}
                    >
                      ×
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Master-Detail Split */}
      <div className="dc-p2-split">
        {/* Left: Entity Directory */}
        <div className="dc-card dc-p2-list-pane" data-testid="entities-directory">
          <div className="dc-card-header">
            <h2 className="dc-card-title">
              Entities ({directory?.total ?? 0})
            </h2>
            {directory?.baselineMood !== null && directory?.baselineMood !== undefined && (
              <span className="dc-muted-sm dc-mono">
                Baseline {directory.baselineMood.toFixed(2)}
              </span>
            )}
          </div>

          {loadingDir && !directory ? (
            <div className="dc-empty-compact">Loading entities…</div>
          ) : !directory || directory.items.length === 0 ? (
            <div className="dc-empty-compact">
              No entities match your filters.{" "}
              {!isDemo && "Click Run NER or + New Entity to get started."}
            </div>
          ) : (
            <>
              <div ref={listScrollRef} className="dc-p2-list-scroll">
                {pagedEntities.map((item) => {
                  const active = item.id === selectedId;
                  const color =
                    ENTITY_TYPE_COLORS[item.entityType] ?? "var(--dc-accent)";
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`dc-p2-list-row${active ? " is-selected" : ""}`}
                      onClick={() => setSelectedId(item.id)}
                      data-testid={`entity-row-${item.id}`}
                    >
                      <div className="dc-p2-row-top">
                        <span className="dc-p2-row-title">
                          <span
                            className="dc-chip-dot"
                            style={{ backgroundColor: color }}
                            aria-hidden="true"
                          />
                          {item.canonicalName}
                          {item.reviewStatus === "unreviewed" && (
                            <span
                              className="dc-unreviewed-dot"
                              title="Unreviewed entity"
                            />
                          )}
                        </span>
                        <span className="dc-mono dc-p2-row-count">
                          {item.mentionCount}
                        </span>
                      </div>
                      <div className="dc-p2-row-meta">
                        <span className="dc-type-tag" style={{ color }}>
                          {ENTITY_TYPE_LABELS[item.entityType] ?? item.entityType}
                        </span>
                        <span className="dc-mono dc-date-range">
                          {item.firstSeen && item.lastSeen ? (
                            <>
                              <span className="dc-date-token">
                                {item.firstSeen.slice(0, 7)}
                              </span>
                              <span aria-hidden="true">→</span>
                              <span className="dc-date-token">
                                {item.lastSeen.slice(0, 7)}
                              </span>
                            </>
                          ) : (
                            "No mentions yet"
                          )}
                        </span>
                        {item.moodLift !== null && (
                          <span
                            className="dc-mono"
                            style={{
                              color:
                                item.moodLift >= 0
                                  ? "var(--dc-positive)"
                                  : "var(--dc-negative)",
                            }}
                          >
                            {formatSigned(item.moodLift, 2)}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>

              {totalEntities > ENTITIES_PAGE_SIZE && (
                <div
                  className="dc-p2-list-pagination"
                  role="navigation"
                  aria-label="Entities directory pagination"
                  data-testid="entities-directory-pagination"
                >
                  <div className="dc-pagination-controls">
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-xs"
                      disabled={currentEntitiesPage <= 1}
                      onClick={() =>
                        setEntitiesPage((p) => Math.max(1, p - 1))
                      }
                      data-testid="entities-page-prev"
                    >
                      <Icon name="chevronLeft" size={12} />
                      Prev
                    </button>
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-xs"
                      disabled={currentEntitiesPage >= totalEntityPages}
                      onClick={() =>
                        setEntitiesPage((p) =>
                          Math.min(totalEntityPages, p + 1),
                        )
                      }
                      data-testid="entities-page-next"
                    >
                      Next
                      <Icon name="chevronRight" size={12} />
                    </button>
                  </div>
                  <span className="dc-pagination-info">
                    {entityRangeStart}–{entityRangeEnd} of{" "}
                    {totalEntities.toLocaleString()} · Page{" "}
                    {currentEntitiesPage}/{totalEntityPages}
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right: Entity Detail Inspector */}
        <div className="dc-card dc-p2-detail-pane" data-testid="entity-detail-pane">
          {loadingDetail && !detail ? (
            <div className="dc-empty-compact">Loading entity analytics…</div>
          ) : !detail ? (
            <div className="dc-empty-compact">
              Select an entity from the directory to view analytics, aliases,
              co-occurrences, and mentioning bullets.
            </div>
          ) : (
            <div className="dc-p2-detail-content">
              {/* Header & Curation Controls */}
              <div className="dc-p2-detail-header">
                <div>
                  <div className="dc-p2-detail-title-row">
                    <h2 className="dc-p2-detail-title">
                      {detail.entity.canonicalName}
                    </h2>
                    <span
                      className="dc-badge"
                      style={{
                        borderColor: `${ENTITY_TYPE_COLORS[detail.entity.entityType]}66`,
                        color: ENTITY_TYPE_COLORS[detail.entity.entityType],
                      }}
                    >
                      {ENTITY_TYPE_LABELS[detail.entity.entityType] ??
                        detail.entity.entityType}
                    </span>
                    <button
                      type="button"
                      className={`dc-badge${detail.entity.reviewStatus === "reviewed" ? " dc-badge-positive" : " dc-badge-warning"}`}
                      disabled={isDemo}
                      onClick={() => void handleToggleReviewStatus()}
                      style={{ cursor: isDemo ? "default" : "pointer" }}
                      title="Toggle review status"
                    >
                      {detail.entity.reviewStatus}
                    </button>
                  </div>
                  {detail.entity.notes && !editing && (
                    <p className="dc-muted-sm" style={{ margin: "4px 0 0" }}>
                      {detail.entity.notes}
                    </p>
                  )}
                </div>

                <div className="dc-p2-detail-actions">
                  {(detail.wikiPageId !== null || !isDemo) && (
                    <button
                      type="button"
                      className={`dc-btn ${detail.wikiPageId !== null ? "dc-btn-primary" : "dc-btn-secondary"} dc-btn-xs`}
                      onClick={() =>
                        onOpenOrCreateWikiPage(
                          "entity",
                          detail.entity.id,
                          detail.wikiPageId,
                        )
                      }
                      data-testid="entity-wiki-btn"
                    >
                      <Icon name="bookOpen" size={12} />
                      {detail.wikiPageId !== null
                        ? "Open Wiki Page"
                        : "Create Wiki Page"}
                    </button>
                  )}
                  {!isDemo && (
                    <>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        disabled={scanningEntity}
                        onClick={() => void handleScanEntity()}
                        title="Scan all journal bullets for this entity and its aliases (no NER)"
                        data-testid="entity-scan-journals-btn"
                      >
                        <Icon
                          name={scanningEntity ? "refresh" : "search"}
                          size={12}
                          className={scanningEntity ? "dc-spin" : ""}
                        />
                        {scanningEntity ? "Scanning…" : "Scan Journals"}
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        onClick={() => setEditing((v) => !v)}
                        data-testid="entity-edit-btn"
                      >
                        <Icon name="edit" size={12} />
                        Edit
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        onClick={() =>
                          onPromoteEntityToEvent(
                            detail.entity,
                            [...new Set(detail.mentions.map((m) => m.bulletId))],
                          )
                        }
                        data-testid="entity-promote-event-btn"
                      >
                        <Icon name="flag" size={12} />
                        Promote to Event
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        onClick={() => setConfirmEntityAction({ kind: "blocklist" })}
                        data-testid="entity-blocklist-btn"
                      >
                        <Icon name="ban" size={12} />
                        Blocklist
                      </button>
                      <button
                        type="button"
                        className="dc-btn dc-btn-danger dc-btn-xs"
                        onClick={() => setConfirmEntityAction({ kind: "delete" })}
                        aria-label="Delete entity"
                        data-testid="entity-delete-btn"
                      >
                        <Icon name="trash" size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {confirmEntityAction && !isDemo && (
                <div className="dc-alert is-warning" role="alert">
                  <div className="dc-alert-content">
                    <div className="dc-alert-title">
                      {confirmEntityAction.kind === "delete"
                        ? `Delete "${detail.entity.canonicalName}"?`
                        : confirmEntityAction.kind === "blocklist"
                          ? `Blocklist "${detail.entity.canonicalName}"?`
                          : `Merge "${confirmEntityAction.sourceName}" into "${confirmEntityAction.targetName}"?`}
                    </div>
                    <div className="dc-alert-body">
                      {confirmEntityAction.kind === "delete"
                        ? "This permanently deletes the entity, aliases, and mention links (including any linked Wiki page)."
                        : confirmEntityAction.kind === "blocklist"
                          ? "This removes the entity and prevents future NER scans from re-creating it."
                          : "All aliases, mentions, and links will be moved to the target entity and the source entity will be removed."}
                    </div>
                  </div>
                  <div className="dc-inline-mini-form" style={{ flexShrink: 0 }}>
                    <button
                      type="button"
                      className="dc-btn dc-btn-secondary dc-btn-xs"
                      onClick={() => setConfirmEntityAction(null)}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="dc-btn dc-btn-danger dc-btn-xs"
                      onClick={() => {
                        const action = confirmEntityAction;
                        setConfirmEntityAction(null);
                        if (action.kind === "delete") void handleDeleteCurrent();
                        else if (action.kind === "blocklist")
                          void handleBlocklistCurrent();
                        else
                          void handleMergeInto(
                            action.sourceId,
                            action.targetId,
                            action.sourceName,
                          );
                      }}
                      data-testid={`entity-confirm-${confirmEntityAction.kind}-btn`}
                    >
                      Confirm{" "}
                      {confirmEntityAction.kind === "delete"
                        ? "Delete"
                        : confirmEntityAction.kind === "blocklist"
                          ? "Blocklist"
                          : "Merge"}
                    </button>
                  </div>
                </div>
              )}

              {/* Inline Edit Form */}
              {editing && !isDemo && (
                <form
                  className="dc-p2-subbox"
                  onSubmit={(e) => void handleSaveEdit(e)}
                >
                  <div className="dc-form-grid">
                    <label className="dc-form-field">
                      <span className="dc-field-label">Canonical Name</span>
                      <input
                        type="text"
                        className="dc-input dc-input-xs"
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        required
                      />
                    </label>
                    <label className="dc-form-field">
                      <span className="dc-field-label">Type</span>
                      <DropdownSelect
                        ariaLabel="Edit entity type"
                        value={editType}
                        onChange={(v) => setEditType(v as EntityType)}
                        options={ENTITY_TYPE_OPTIONS}
                        compact
                        fullWidth
                        testId="edit-entity-type-select"
                      />
                    </label>
                    <label className="dc-form-field" style={{ gridColumn: "1 / -1" }}>
                      <span className="dc-field-label">Notes</span>
                      <input
                        type="text"
                        className="dc-input dc-input-xs"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="dc-modal-inline-actions">
                    <button type="submit" className="dc-btn dc-btn-primary dc-btn-xs">
                      Save Changes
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

              {/* Aliases & Merge Strip */}
              <div className="dc-p2-curation-strip">
                <div className="dc-p2-alias-bar">
                  <span className="dc-field-label">Aliases:</span>
                  {detail.entity.aliases.length === 0 ? (
                    <span className="dc-muted-sm">None</span>
                  ) : (
                    detail.entity.aliases.map((a) => (
                      <span key={a.id} className="dc-badge">
                        {a.aliasText}
                        {!isDemo && (
                          <button
                            type="button"
                            className="dc-entity-pill-x"
                            aria-label={`Remove alias ${a.aliasText}`}
                            onClick={() => void handleRemoveAlias(a.id)}
                          >
                            ×
                          </button>
                        )}
                      </span>
                    ))
                  )}
                  {!isDemo && (
                    <form
                      className="dc-inline-mini-form"
                      onSubmit={(e) => void handleAddAlias(e)}
                    >
                      <input
                        type="text"
                        className="dc-input dc-input-xs"
                        placeholder="+ Add alias"
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        data-testid="entity-add-alias-input"
                      />
                      <button
                        type="submit"
                        className="dc-btn dc-btn-secondary dc-btn-xs"
                        disabled={!aliasInput.trim()}
                        data-testid="entity-add-alias-btn"
                      >
                        Add
                      </button>
                    </form>
                  )}
                </div>

                {!isDemo && otherEntities.length > 0 && (
                  <div className="dc-p2-merge-bar">
                    <span className="dc-field-label">
                      <Icon name="merge" size={12} /> Merge into:
                    </span>
                    <DropdownSelect
                      ariaLabel="Merge target entity"
                      value={mergeTargetId}
                      onChange={setMergeTargetId}
                      groups={mergeGroups}
                      placeholder="Select target entity…"
                      compact
                      testId="entity-merge-select"
                    />
                    <button
                      type="button"
                      className="dc-btn dc-btn-danger dc-btn-xs"
                      disabled={!mergeTargetId}
                      onClick={() => {
                        const targetId = Number.parseInt(mergeTargetId, 10);
                        const target = otherEntities.find(
                          (e) => e.id === targetId,
                        );
                        if (!target || target.id === detail.entity.id) return;
                        setConfirmEntityAction({
                          kind: "merge",
                          sourceId: detail.entity.id,
                          sourceName: detail.entity.canonicalName,
                          targetId: target.id,
                          targetName: target.canonicalName,
                        });
                      }}
                      data-testid="entity-merge-btn"
                    >
                      Merge
                    </button>
                  </div>
                )}
              </div>

              {/* Analytics KPIs */}
              <div className="dc-p2-kpi-grid">
                <div className="dc-p2-kpi">
                  <span className="dc-kpi-label">Mentions / Days</span>
                  <span className="dc-p2-kpi-val dc-mono">
                    {detail.entity.mentionCount} / {detail.entity.dayCount}d
                  </span>
                </div>
                <div className="dc-p2-kpi">
                  <span className="dc-kpi-label">First → Last Seen</span>
                  <span
                    className="dc-p2-kpi-val dc-mono dc-date-range"
                    data-testid="entity-date-range"
                  >
                    <span className="dc-date-token">
                      {detail.entity.firstSeen ?? "—"}
                    </span>
                    <span aria-hidden="true">→</span>
                    <span className="dc-date-token">
                      {detail.entity.lastSeen ?? "—"}
                    </span>
                  </span>
                </div>
                <div className="dc-p2-kpi">
                  <span className="dc-kpi-label">
                    Avg Mood ({moodMode === "adjusted" ? "Adj" : "Raw"})
                  </span>
                  <span className="dc-p2-kpi-val dc-mono">
                    {detail.entity.avgMood !== null
                      ? detail.entity.avgMood.toFixed(2)
                      : "—"}{" "}
                    {detail.entity.moodLift !== null && (
                      <span
                        className="dc-p2-delta"
                        style={{
                          color:
                            detail.entity.moodLift >= 0
                              ? "var(--dc-positive)"
                              : "var(--dc-negative)",
                        }}
                      >
                        ({formatSigned(detail.entity.moodLift, 2)} lift)
                      </span>
                    )}
                  </span>
                </div>
                <div className="dc-p2-kpi">
                  <span className="dc-kpi-label">Meaningfulness</span>
                  <span className="dc-p2-kpi-val dc-mono">
                    {detail.entity.avgMeaningfulness !== null
                      ? `${detail.entity.avgMeaningfulness.toFixed(1)}%`
                      : "—"}{" "}
                    {detail.entity.meaningfulnessDelta !== null && (
                      <span
                        className="dc-p2-delta"
                        style={{
                          color:
                            detail.entity.meaningfulnessDelta >= 0
                              ? "var(--dc-positive)"
                              : "var(--dc-negative)",
                        }}
                      >
                        ({formatSigned(detail.entity.meaningfulnessDelta, 1, "%")})
                      </span>
                    )}
                  </span>
                </div>
              </div>

              {/* Daily Mention Heatmap Timeline */}
              {detail.timeline.length > 0 && (
                <EntityDailyHeatmap
                  timeline={detail.timeline}
                  onSelectDate={(d) =>
                    onSelectDate(d, {
                      entityName: detail.entity.canonicalName,
                      terms: highlightTerms,
                    })
                  }
                />
              )}

              {/* Co-occurring Entities & Activities */}
              <div className="dc-p2-two-col">
                <div className="dc-p2-subbox">
                  <div className="dc-field-label" style={{ marginBottom: 6 }}>
                    Co-Occurring Entities
                  </div>
                  {detail.coOccurringEntities.length === 0 ? (
                    <div className="dc-muted-sm">None observed yet.</div>
                  ) : (
                    <div className="dc-chip-row">
                      {detail.coOccurringEntities.map((co) => (
                        <button
                          key={co.entityId}
                          type="button"
                          className="dc-chip"
                          onClick={() =>
                            handleSelectAndRevealEntity(co.entityId)
                          }
                        >
                          <span
                            className="dc-chip-dot"
                            style={{
                              backgroundColor:
                                ENTITY_TYPE_COLORS[co.entityType] ??
                                "var(--dc-accent)",
                            }}
                          />
                          {co.canonicalName}
                          <span className="dc-mono" style={{ opacity: 0.75 }}>
                            ({co.coCount})
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="dc-p2-subbox">
                  <div className="dc-field-label" style={{ marginBottom: 6 }}>
                    Co-Occurring Activities
                  </div>
                  {detail.coOccurringActivities.length === 0 ? (
                    <div className="dc-muted-sm">None observed yet.</div>
                  ) : (
                    <div className="dc-chip-row">
                      {detail.coOccurringActivities.map((act) => (
                        <span key={act.activityId} className="dc-badge">
                          {act.activityName}
                          <span className="dc-mono" style={{ opacity: 0.75 }}>
                            {act.coCount}
                          </span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Linked Life Events */}
              {detail.linkedLifeEvents.length > 0 && (
                <div className="dc-p2-subbox">
                  <div className="dc-field-label" style={{ marginBottom: 6 }}>
                    Linked Life Events
                  </div>
                  <div className="dc-chip-row">
                    {detail.linkedLifeEvents.map((ev) => (
                      <button
                        key={ev.id}
                        type="button"
                        className="dc-event-pill"
                        onClick={() => onSelectLifeEvent(ev.id)}
                      >
                        <Icon name="flag" size={12} />
                        {ev.title} ({ev.startDate})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Chronological Mentioning Bullets Drill-Down (FR-ENT-05) */}
              <div className="dc-p2-subbox">
                <div className="dc-field-label" style={{ marginBottom: 8 }}>
                  Mentioning Journal Bullets ({detail.mentions.length})
                </div>
                {detail.mentions.length === 0 ? (
                  <div className="dc-empty-compact">
                    No mentioning bullets recorded yet.
                  </div>
                ) : (
                  <>
                    <div className="dc-mention-list" data-testid="entity-mentions-list">
                      {pagedMentions.map((m) => {
                        const segments = buildEntityHighlightSegments(m.text, [
                          ...highlightTerms,
                          m.matchedText,
                        ]);
                        return (
                          <div key={m.mentionId} className="dc-mention-row">
                            <div className="dc-mention-head">
                              <button
                                type="button"
                                className="dc-date-link dc-mono"
                                onClick={() =>
                                  onSelectDate(m.entryDate, {
                                    entityName: detail.entity.canonicalName,
                                    terms: [...highlightTerms, m.matchedText],
                                  })
                                }
                              >
                                {m.entryDate} · {m.entryTime}
                              </button>
                              <span className="dc-badge">
                                {BULLET_TYPE_LABELS[m.bulletType] ?? m.bulletType}
                              </span>
                              <span className="dc-badge dc-mono">{m.source}</span>
                              {m.occurrenceCount > 1 && (
                                <span
                                  className="dc-badge dc-badge-accent dc-mono"
                                  data-testid="mention-occurrence-badge"
                                >
                                  {m.occurrenceCount}×
                                </span>
                              )}
                              <span
                                className="dc-badge dc-mono"
                                style={{
                                  borderColor: `${m.moodColorHex}55`,
                                  color: m.moodColorHex,
                                }}
                              >
                                {m.moodName} ({m.adjustedMood.toFixed(1)})
                              </span>
                            </div>
                            <p className="dc-mention-text">
                              {segments.map((seg, idx) =>
                                seg.matched ? (
                                  <mark key={idx} className="dc-highlight">
                                    {seg.text}
                                  </mark>
                                ) : (
                                  <span key={idx}>{seg.text}</span>
                                ),
                              )}
                            </p>
                          </div>
                        );
                      })}
                    </div>

                    {totalMentionsCount > MENTIONS_PAGE_SIZE && (
                      <div
                        className="dc-pagination"
                        role="navigation"
                        aria-label="Mentioning bullets pagination"
                        data-testid="entity-mentions-pagination"
                        style={{ marginTop: 10 }}
                      >
                        <div className="dc-pagination-controls">
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-sm"
                            disabled={currentMentionsPage <= 1}
                            onClick={() =>
                              setMentionsPage((p) => Math.max(1, p - 1))
                            }
                          >
                            <Icon name="chevronLeft" size={13} />
                            Prev
                          </button>
                          <button
                            type="button"
                            className="dc-btn dc-btn-secondary dc-btn-sm"
                            disabled={currentMentionsPage >= totalMentionPages}
                            onClick={() =>
                              setMentionsPage((p) =>
                                Math.min(totalMentionPages, p + 1),
                              )
                            }
                          >
                            Next
                            <Icon name="chevronRight" size={13} />
                          </button>
                        </div>
                        <span className="dc-pagination-info">
                          Page {currentMentionsPage} of {totalMentionPages} ·{" "}
                          {totalMentionsCount.toLocaleString()} bullets
                        </span>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      <EntityCleanupModal
        open={cleanupOpen}
        mode={mode}
        onClose={() => setCleanupOpen(false)}
        onAppliedOrUndone={() => {
          onMutated();
          void loadDirectory();
          if (selectedId) void loadDetail(selectedId);
        }}
      />

      {massDeleteOpen && (
        <div
          className="dc-modal-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !massDeleteBusy) {
              setMassDeleteOpen(false);
            }
          }}
        >
          <div
            ref={massDeleteModalRef}
            className="dc-modal"
            style={{ maxWidth: 520 }}
            role="dialog"
            aria-modal="true"
            aria-labelledby="dc-mass-delete-title"
            data-testid="mass-delete-modal"
          >
            <div className="dc-modal-header">
              <div>
                <h2 id="dc-mass-delete-title" className="dc-modal-title">
                  Mass Delete Low-Mention Entities
                </h2>
                <p className="dc-modal-subtitle">
                  Deletes every entity whose mention count is strictly less than
                  the threshold below.
                </p>
              </div>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Close mass delete modal"
                disabled={massDeleteBusy}
                onClick={() => setMassDeleteOpen(false)}
              >
                <Icon name="x" size={16} />
              </button>
            </div>

            <div className="dc-modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              <div className="dc-form-grid">
                <label className="dc-form-field">
                  <span className="dc-field-label">
                    Mention count less than
                  </span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    className="dc-input dc-input-number"
                    value={massDeleteThreshold}
                    onChange={(e) => setMassDeleteThreshold(e.target.value)}
                    data-testid="mass-delete-threshold-input"
                  />
                </label>

                <label className="dc-form-field">
                  <span className="dc-field-label">Entity Type (optional)</span>
                  <DropdownSelect
                    ariaLabel="Filter mass delete by entity type"
                    value={massDeleteType}
                    onChange={(v) => setMassDeleteType(v as EntityType | "")}
                    options={[
                      { value: "", label: "All Types" },
                      ...ENTITY_TYPE_OPTIONS,
                    ]}
                    fullWidth
                    testId="mass-delete-type-select"
                  />
                </label>
              </div>

              <label className="dc-checkbox-inline">
                <input
                  type="checkbox"
                  checked={massDeleteBlocklist}
                  onChange={(e) => setMassDeleteBlocklist(e.target.checked)}
                  data-testid="mass-delete-blocklist-checkbox"
                />
                <span>Also add deleted names to Blocklist</span>
              </label>

              <div className="dc-p2-subbox">
                <div
                  className="dc-field-label"
                  style={{ marginBottom: 6 }}
                  data-testid="mass-delete-count-label"
                >
                  {massDeleteLoadingPool
                    ? "Loading entities…"
                    : validMassThreshold
                      ? `${massDeleteMatches.length} entit${massDeleteMatches.length === 1 ? "y" : "ies"} will be deleted (< ${parsedMassThreshold} mention${parsedMassThreshold === 1 ? "" : "s"})`
                      : "Enter a threshold of 1 or higher"}
                </div>
                {massDeleteMatches.length > 0 && (
                  <div
                    className="dc-p2-list-scroll"
                    style={{ maxHeight: 220 }}
                    data-testid="mass-delete-preview-list"
                  >
                    {massDeleteMatches.slice(0, 100).map((item) => (
                      <div
                        key={item.id}
                        className="dc-p2-row-top"
                        style={{
                          padding: "4px 6px",
                          borderBottom: "1px solid var(--dc-border-hairline)",
                          fontSize: 12,
                        }}
                      >
                        <span style={{ color: "var(--dc-text-primary)" }}>
                          {item.canonicalName}{" "}
                          <span
                            style={{
                              color:
                                ENTITY_TYPE_COLORS[item.entityType] ??
                                "var(--dc-text-muted)",
                              fontSize: 11,
                            }}
                          >
                            {ENTITY_TYPE_LABELS[item.entityType] ??
                              item.entityType}
                          </span>
                        </span>
                        <span className="dc-mono" style={{ color: "var(--dc-text-muted)" }}>
                          {item.mentionCount}
                        </span>
                      </div>
                    ))}
                    {massDeleteMatches.length > 100 && (
                      <div className="dc-muted-sm" style={{ padding: "6px" }}>
                        …and {massDeleteMatches.length - 100} more.
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="dc-modal-inline-actions" style={{ justifyContent: "flex-end" }}>
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-sm"
                  disabled={massDeleteBusy}
                  onClick={() => setMassDeleteOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="dc-btn dc-btn-danger dc-btn-sm"
                  disabled={
                    massDeleteBusy ||
                    !validMassThreshold ||
                    massDeleteMatches.length === 0
                  }
                  onClick={() => void handleMassDeleteConfirm()}
                  data-testid="mass-delete-confirm-btn"
                >
                  {massDeleteBusy
                    ? "Deleting…"
                    : `Confirm Delete (${massDeleteMatches.length})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
