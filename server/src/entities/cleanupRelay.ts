import crypto from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  CLEANUP_ACTION_TYPES,
  CLEANUP_CONFIDENCE_LEVELS,
  ENTITY_TYPE_LABELS,
  ENTITY_TYPES,
} from "../../../shared/constants.js";
import type {
  CleanupActionType,
  CleanupBatchRecord,
  CleanupBatchUndoResponse,
  CleanupCandidateItem,
  CleanupClusterGroup,
  CleanupConfidence,
  CleanupDiffItem,
  CleanupPriorityTier,
  CleanupPrivacyMode,
  CleanupProposedAction,
  CleanupRelayApplyRequest,
  CleanupRelayApplyResponse,
  CleanupRelayBatchResponse,
  CleanupRelayPreviewResponse,
  CleanupTierCounts,
  EntityType,
} from "../../../shared/types.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeConflictError,
  makeNotFoundError,
} from "../config.js";
import { withTransaction } from "../db/connection.js";
import {
  buildMinimalContextSnippet,
  detectLocalNoiseReason,
  detectLookalikeReason,
  isAmbiguousEntity,
  normalizeEntityKey,
} from "./nerPreFilter.js";
import {
  cleanupWikiOnTargetDelete,
  hasWikiTables,
  reconcileWikiOnEntityMerge,
} from "../wiki/wikiIntegrity.js";

interface LoadedEntityRow {
  id: number;
  canonical_name: string;
  normalized_name: string;
  entity_type: EntityType;
  review_status: "unreviewed" | "reviewed";
  notes: string;
  created_at: string;
  updated_at: string;
  mention_count: number;
}

interface UndoSnapshot {
  entities: Array<{
    id: number;
    canonical_name: string;
    normalized_name: string;
    entity_type: string;
    review_status: string;
    notes: string;
    created_at: string;
    updated_at: string;
  }>;
  aliases: Array<{
    id: number;
    entity_id: number;
    alias_text: string;
    normalized_alias: string;
    source: string;
    created_at: string;
  }>;
  mentions: Array<{
    id: number;
    bullet_id: number;
    entity_id: number;
    matched_text: string;
    source: string;
    confidence: number | null;
    start_offset: number | null;
    end_offset: number | null;
    created_at: string;
  }>;
  lifeEventEntities: Array<{
    life_event_id: number;
    entity_id: number;
    created_at: string;
  }>;
  addedAliasNormalized: string[];
  addedLifeEventEntities?: Array<{
    life_event_id: number;
    entity_id: number;
  }>;
  affectedEntityIds: number[];
  wikiPages?: Array<{
    id: number;
    target_type: string;
    target_id: number;
    body_md: string;
    custom_facts_json: string;
    last_drafted_at: string | null;
    created_at: string;
    updated_at: string;
  }>;
  wikiRevisions?: Array<{
    id: number;
    page_id: number;
    body_md: string;
    custom_facts_json: string;
    source: string;
    summary: string;
    created_at: string;
  }>;
  wikiLinks?: Array<{
    source_page_id: number;
    target_type: string;
    target_id: number;
    raw_label: string;
  }>;
  addedWikiRevisionIds?: number[];
}

function matchesPriorityTier(
  mentionCount: number,
  tier: CleanupPriorityTier,
): boolean {
  switch (tier) {
    case "high":
      return mentionCount >= 10;
    case "medium":
      return mentionCount >= 5 && mentionCount <= 9;
    case "low":
      return mentionCount >= 2 && mentionCount <= 4;
    case "singletons":
      return mentionCount <= 1;
    case "all_unreviewed":
      return true;
  }
}

function loadEntitiesWithCounts(db: DatabaseSync): LoadedEntityRow[] {
  const rows = db
    .prepare(
      `SELECT
         e.id,
         e.canonical_name,
         e.normalized_name,
         e.entity_type,
         e.review_status,
         e.notes,
         e.created_at,
         e.updated_at,
         COUNT(m.id) AS mention_count
       FROM entities e
       LEFT JOIN bullet_entity_mentions m ON m.entity_id = e.id
       GROUP BY e.id
       ORDER BY mention_count DESC, e.canonical_name ASC`,
    )
    .all() as Array<{
    id: number;
    canonical_name: string;
    normalized_name: string;
    entity_type: string;
    review_status: string;
    notes: string;
    created_at: string;
    updated_at: string;
    mention_count: number;
  }>;

  return rows.map((r) => ({
    id: Number(r.id),
    canonical_name: r.canonical_name,
    normalized_name: r.normalized_name,
    entity_type: r.entity_type as EntityType,
    review_status: r.review_status === "reviewed" ? "reviewed" : "unreviewed",
    notes: r.notes ?? "",
    created_at: r.created_at,
    updated_at: r.updated_at,
    mention_count: Number(r.mention_count),
  }));
}

function loadAliasesMap(db: DatabaseSync): Map<number, string[]> {
  const rows = db
    .prepare("SELECT entity_id, alias_text FROM entity_aliases ORDER BY alias_text ASC")
    .all() as Array<{ entity_id: number; alias_text: string }>;
  const map = new Map<number, string[]>();
  for (const row of rows) {
    const id = Number(row.entity_id);
    const list = map.get(id);
    if (list) list.push(row.alias_text);
    else map.set(id, [row.alias_text]);
  }
  return map;
}

function loadSampleBulletTextByEntity(
  db: DatabaseSync,
  entityIds: readonly number[],
): Map<number, string> {
  const out = new Map<number, string>();
  if (entityIds.length === 0) return out;
  const placeholders = entityIds.map(() => "?").join(", ");
  const rows = db
    .prepare(
      `SELECT m.entity_id, bp.text
       FROM bullet_entity_mentions m
       JOIN bullet_points bp ON bp.id = m.bullet_id
       WHERE m.entity_id IN (${placeholders})
       ORDER BY LENGTH(bp.text) ASC`,
    )
    .all(...entityIds) as Array<{ entity_id: number; text: string }>;

  for (const row of rows) {
    const id = Number(row.entity_id);
    if (!out.has(id) && row.text && row.text.trim().length > 0) {
      out.set(id, row.text.trim());
    }
  }
  return out;
}

/**
 * Generates a prioritized, locally pre-filtered, pre-clustered Entity Cleanup Prompt Relay batch.
 */
export function buildCleanupBatch(
  db: DatabaseSync,
  options: {
    priorityTier?: CleanupPriorityTier;
    privacyMode?: CleanupPrivacyMode;
    limit?: number | "all";
  } = {},
): CleanupRelayBatchResponse {
  const priorityTier: CleanupPriorityTier = options.priorityTier ?? "all_unreviewed";
  const privacyMode: CleanupPrivacyMode = options.privacyMode ?? "names_only";
  const includeAll = options.limit === "all";
  const numericLimit = typeof options.limit === "number" ? options.limit : 40;
  const limit = includeAll
    ? Number.MAX_SAFE_INTEGER
    : Math.max(5, Math.min(10000, Math.floor(numericLimit)));

  const allEntities = loadEntitiesWithCounts(db);
  const aliasesMap = loadAliasesMap(db);

  const unreviewedAll = allEntities.filter((e) => e.review_status === "unreviewed");
  const reviewedAll = allEntities.filter((e) => e.review_status === "reviewed");

  // Local pre-filter: flag obvious rule-based noise among unreviewed entities
  const localNoiseFiltered: CleanupRelayBatchResponse["localNoiseFiltered"] = [];
  const cleanUnreviewed: LoadedEntityRow[] = [];

  for (const e of unreviewedAll) {
    const noiseReason = detectLocalNoiseReason(e.canonical_name);
    if (noiseReason) {
      localNoiseFiltered.push({
        entityId: e.id,
        canonicalName: e.canonical_name,
        mentionCount: e.mention_count,
        reason: noiseReason,
      });
    } else {
      cleanUnreviewed.push(e);
    }
  }

  // Compute tier counts from selectable (non-noise) unreviewed entities so pill counts match batch content
  const tierCounts: CleanupTierCounts = {
    high: 0,
    medium: 0,
    low: 0,
    singletons: 0,
    allUnreviewed: cleanUnreviewed.length,
  };

  for (const e of cleanUnreviewed) {
    if (e.mention_count >= 10) tierCounts.high += 1;
    else if (e.mention_count >= 5) tierCounts.medium += 1;
    else if (e.mention_count >= 2) tierCounts.low += 1;
    else tierCounts.singletons += 1;
  }

  const tierPool = cleanUnreviewed
    .filter((e) => matchesPriorityTier(e.mention_count, priorityTier))
    .slice(0, limit);

  // Union-Find clustering among selected unreviewed candidates
  const parent = new Map<number, number>();
  const edgeReason = new Map<string, string>();
  for (const e of tierPool) parent.set(e.id, e.id);

  const find = (x: number): number => {
    let curr = x;
    while (parent.get(curr) !== curr) {
      curr = parent.get(curr)!;
    }
    let node = x;
    while (parent.get(node) !== curr) {
      const next = parent.get(node)!;
      parent.set(node, curr);
      node = next;
    }
    return curr;
  };

  const union = (a: number, b: number, reason: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent.set(rb, ra);
      edgeReason.set(`${Math.min(ra, rb)}:${Math.max(ra, rb)}`, reason);
    }
  };

  const pairReasons = new Map<number, string>();
  if (tierPool.length <= 250) {
    for (let i = 0; i < tierPool.length; i += 1) {
      for (let j = i + 1; j < tierPool.length; j += 1) {
        const reason = detectLookalikeReason(
          tierPool[i]!.canonical_name,
          tierPool[j]!.canonical_name,
        );
        if (reason) {
          union(tierPool[i]!.id, tierPool[j]!.id, reason);
          pairReasons.set(tierPool[i]!.id, reason);
          pairReasons.set(tierPool[j]!.id, reason);
        }
      }
    }
  } else {
    // O(n) shared-token bucket clustering for large / "All" batches so 4,000+ entities stay instant
    const byToken = new Map<string, LoadedEntityRow[]>();
    for (const e of tierPool) {
      const tokens = e.normalized_name
        .split(/\s+/)
        .filter((t) => t.length >= 3);
      for (const tok of tokens) {
        const list = byToken.get(tok);
        if (list) list.push(e);
        else byToken.set(tok, [e]);
      }
    }
    for (const [tok, members] of byToken.entries()) {
      if (members.length < 2 || members.length > 40) continue;
      const head = members[0]!;
      const reason = `Shared token ("${tok}")`;
      for (let i = 1; i < members.length; i += 1) {
        union(head.id, members[i]!.id, reason);
        pairReasons.set(head.id, reason);
        pairReasons.set(members[i]!.id, reason);
      }
    }
  }

  // Check matches against existing reviewed canonical entities
  const canonicalMatchesByEntity = new Map<
    number,
    Array<{
      entityId: number;
      canonicalName: string;
      entityType: EntityType;
      mentionCount: number;
      reason: string;
    }>
  >();

  if (tierPool.length <= 500) {
    for (const cand of tierPool) {
      const matches: Array<{
        entityId: number;
        canonicalName: string;
        entityType: EntityType;
        mentionCount: number;
        reason: string;
      }> = [];
      for (const rev of reviewedAll) {
        const reason = detectLookalikeReason(cand.canonical_name, rev.canonical_name);
        if (reason) {
          matches.push({
            entityId: rev.id,
            canonicalName: rev.canonical_name,
            entityType: rev.entity_type,
            mentionCount: rev.mention_count,
            reason,
          });
        }
      }
      if (matches.length > 0) {
        canonicalMatchesByEntity.set(cand.id, matches);
      }
    }
  } else {
    const revByNorm = new Map<string, LoadedEntityRow>();
    const revByToken = new Map<string, LoadedEntityRow[]>();
    for (const rev of reviewedAll) {
      revByNorm.set(rev.normalized_name, rev);
      for (const tok of rev.normalized_name.split(/\s+/).filter((t) => t.length >= 3)) {
        const list = revByToken.get(tok);
        if (list) list.push(rev);
        else revByToken.set(tok, [rev]);
      }
    }
    for (const cand of tierPool) {
      const seenRev = new Set<number>();
      const matches: Array<{
        entityId: number;
        canonicalName: string;
        entityType: EntityType;
        mentionCount: number;
        reason: string;
      }> = [];
      const exact = revByNorm.get(cand.normalized_name);
      if (exact) {
        seenRev.add(exact.id);
        matches.push({
          entityId: exact.id,
          canonicalName: exact.canonical_name,
          entityType: exact.entity_type,
          mentionCount: exact.mention_count,
          reason: "Exact normalized match",
        });
      }
      for (const tok of cand.normalized_name.split(/\s+/).filter((t) => t.length >= 3)) {
        const bucket = revByToken.get(tok);
        if (!bucket || bucket.length > 25) continue;
        for (const rev of bucket) {
          if (seenRev.has(rev.id)) continue;
          seenRev.add(rev.id);
          matches.push({
            entityId: rev.id,
            canonicalName: rev.canonical_name,
            entityType: rev.entity_type,
            mentionCount: rev.mention_count,
            reason: `Shared token ("${tok}")`,
          });
        }
      }
      if (matches.length > 0) {
        canonicalMatchesByEntity.set(cand.id, matches.slice(0, 5));
      }
    }
  }

  // Group into clusters vs standalones
  const groupMembers = new Map<number, LoadedEntityRow[]>();
  for (const e of tierPool) {
    const root = find(e.id);
    const list = groupMembers.get(root);
    if (list) list.push(e);
    else groupMembers.set(root, [e]);
  }

  const clusteredEntityIds = new Set<number>();
  for (const members of groupMembers.values()) {
    const hasCanonicalMatch = members.some((m) =>
      canonicalMatchesByEntity.has(m.id),
    );
    if (members.length > 1 || hasCanonicalMatch) {
      for (const m of members) clusteredEntityIds.add(m.id);
    }
  }

  const sampleTexts =
    privacyMode === "ambiguous_snippets"
      ? loadSampleBulletTextByEntity(
          db,
          tierPool.map((e) => e.id),
        )
      : new Map<number, string>();

  const toCandidateItem = (e: LoadedEntityRow): CleanupCandidateItem => {
    const inCluster = clusteredEntityIds.has(e.id);
    const ambiguous = isAmbiguousEntity(e.canonical_name, e.entity_type, inCluster);
    let contextSnippet: string | null = null;
    if (privacyMode === "ambiguous_snippets" && ambiguous) {
      const rawBullet = sampleTexts.get(e.id);
      if (rawBullet) {
        contextSnippet = buildMinimalContextSnippet(rawBullet, e.canonical_name, 120);
      }
    }
    return {
      entityId: e.id,
      canonicalName: e.canonical_name,
      entityType: e.entity_type,
      mentionCount: e.mention_count,
      aliases: aliasesMap.get(e.id) ?? [],
      ambiguous,
      contextSnippet,
      localNoiseReason: null,
    };
  };

  const clusters: CleanupClusterGroup[] = [];
  const standaloneCandidates: CleanupCandidateItem[] = [];
  let clusterCounter = 1;

  for (const members of groupMembers.values()) {
    const canonicalMap = new Map<
      number,
      { entityId: number; canonicalName: string; entityType: EntityType; mentionCount: number }
    >();
    let clusterReason = "";

    for (const m of members) {
      if (!clusterReason && pairReasons.has(m.id)) {
        clusterReason = pairReasons.get(m.id)!;
      }
      const canonList = canonicalMatchesByEntity.get(m.id) ?? [];
      for (const c of canonList) {
        if (!clusterReason) clusterReason = c.reason;
        canonicalMap.set(c.entityId, {
          entityId: c.entityId,
          canonicalName: c.canonicalName,
          entityType: c.entityType,
          mentionCount: c.mentionCount,
        });
      }
    }

    if (members.length > 1 || canonicalMap.size > 0) {
      clusters.push({
        clusterId: `cluster_${clusterCounter++}`,
        reason: clusterReason || "Look-alike entity group",
        candidates: members.map(toCandidateItem),
        existingCanonicalMatches: [...canonicalMap.values()],
      });
    } else if (members.length === 1) {
      standaloneCandidates.push(toCandidateItem(members[0]!));
    }
  }

  const promptText = buildCleanupPromptText({
    priorityTier,
    privacyMode,
    clusters,
    standaloneCandidates,
    reviewedTop: reviewedAll.slice(0, 30),
    localNoiseFiltered,
  });

  return {
    priorityTier,
    privacyMode,
    tierCounts,
    localNoiseFiltered,
    clusters,
    standaloneCandidates,
    existingCanonicalsCount: reviewedAll.length,
    batchEntityCount: tierPool.length,
    promptText,
  };
}

function buildCleanupPromptText(input: {
  priorityTier: CleanupPriorityTier;
  privacyMode: CleanupPrivacyMode;
  clusters: CleanupClusterGroup[];
  standaloneCandidates: CleanupCandidateItem[];
  reviewedTop: LoadedEntityRow[];
  localNoiseFiltered: CleanupRelayBatchResponse["localNoiseFiltered"];
}): string {
  const payload: Record<string, unknown> = {
    allowedTypes: [...ENTITY_TYPES],
    allowedTypeLabels: ENTITY_TYPE_LABELS,
    privacyMode: input.privacyMode,
    existingReviewedCanonicals: input.reviewedTop.map((r) => ({
      id: r.id,
      name: r.canonical_name,
      type: r.entity_type,
      mentions: r.mention_count,
    })),
    lookalikeClusters: input.clusters.map((c) => ({
      clusterId: c.clusterId,
      hint: c.reason,
      existingCanonicals: c.existingCanonicalMatches.map((m) => ({
        id: m.entityId,
        name: m.canonicalName,
        type: m.entityType,
        mentions: m.mentionCount,
      })),
      unreviewed: c.candidates.map((item) => ({
        id: item.entityId,
        name: item.canonicalName,
        type: item.entityType,
        mentions: item.mentionCount,
        ...(item.contextSnippet ? { snippet: item.contextSnippet } : {}),
      })),
    })),
    standaloneUnreviewed: input.standaloneCandidates.map((item) => ({
      id: item.entityId,
      name: item.canonicalName,
      type: item.entityType,
      mentions: item.mentionCount,
      ...(item.contextSnippet ? { snippet: item.contextSnippet } : {}),
    })),
    localNoiseSuggestions: input.localNoiseFiltered.slice(0, 20).map((n) => ({
      id: n.entityId,
      name: n.canonicalName,
      mentions: n.mentionCount,
      reason: n.reason,
    })),
  };

  return [
    "You are cleaning up named entities extracted from a personal journal (DeuxCer).",
    "Return ONLY valid JSON matching the exact schema below — no prose before or after.",
    "",
    "Rules:",
    "- Allowed actions: `merge`, `retype`, `blocklist`, `keep`.",
    `- Allowed entity types: ${ENTITY_TYPES.map((t) => `${t} (${ENTITY_TYPE_LABELS[t]})`).join(", ")}.`,
    "- For `merge`: set `entityId` (the duplicate/variant) and `targetEntityId` (the canonical entity to keep, preferring existingReviewedCanonicals or the higher-mention entity).",
    "- For `retype`: set `entityId` and `newType`.",
    "- For `blocklist`: set `entityId` for false positives / non-entities.",
    "- For `keep`: set `entityId` for valid canonical entities that need no change.",
    "- Set `confidence` to `high`, `medium`, or `low` and provide a short `reason`.",
    "",
    "Output JSON schema:",
    "```json",
    JSON.stringify(
      {
        actions: [
          {
            action: "merge",
            entityId: 12,
            targetEntityId: 4,
            confidence: "high",
            reason: "Nickname/variant of canonical entity",
          },
          {
            action: "retype",
            entityId: 15,
            newType: "FAC",
            confidence: "high",
            reason: "Coffee shop / venue",
          },
          {
            action: "blocklist",
            entityId: 18,
            confidence: "high",
            reason: "Generic non-entity word",
          },
          {
            action: "keep",
            entityId: 20,
            confidence: "high",
            reason: "Valid person entity",
          },
        ],
      },
      null,
      2,
    ),
    "```",
    "",
    "Batch Data:",
    "```json",
    JSON.stringify(payload, null, 2),
    "```",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// JSON Extraction, Validation & Confidence-Tiered Diff Preview
// ---------------------------------------------------------------------------

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  // Strip markdown ```json ... ``` fences if present
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fenceMatch && fenceMatch[1]) {
    return fenceMatch[1].trim();
  }
  // If prose wraps JSON, extract outermost { ... } or [ ... ]
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  const firstBracket = trimmed.indexOf("[");
  const lastBracket = trimmed.lastIndexOf("]");
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    return trimmed.slice(firstBracket, lastBracket + 1);
  }
  return trimmed;
}

export function previewCleanupPlan(
  db: DatabaseSync,
  rawJson: string,
): CleanupRelayPreviewResponse {
  const errors: string[] = [];
  const warnings: string[] = [];
  const highConfidence: CleanupDiffItem[] = [];
  const mediumLowConfidence: CleanupDiffItem[] = [];

  const emptySummary = {
    totalActions: 0,
    highCount: 0,
    mediumCount: 0,
    lowCount: 0,
    merges: 0,
    retypes: 0,
    blocklists: 0,
    keeps: 0,
  };

  if (!rawJson || !rawJson.trim()) {
    return {
      valid: false,
      errors: ["Paste a JSON cleanup plan before previewing."],
      warnings: [],
      highConfidence: [],
      mediumLowConfidence: [],
      summary: emptySummary,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonText(rawJson));
  } catch (err) {
    return {
      valid: false,
      errors: [
        `Invalid JSON syntax: ${err instanceof Error ? err.message : String(err)}`,
      ],
      warnings: [],
      highConfidence: [],
      mediumLowConfidence: [],
      summary: emptySummary,
    };
  }

  let rawActions: unknown[];
  if (Array.isArray(parsed)) {
    rawActions = parsed;
  } else if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { actions?: unknown }).actions)
  ) {
    rawActions = (parsed as { actions: unknown[] }).actions;
  } else {
    return {
      valid: false,
      errors: ['JSON must be an object with an "actions" array (or a top-level array of actions).'],
      warnings: [],
      highConfidence: [],
      mediumLowConfidence: [],
      summary: emptySummary,
    };
  }

  const allEntities = loadEntitiesWithCounts(db);
  const byId = new Map<number, LoadedEntityRow>();
  const byNorm = new Map<string, LoadedEntityRow>();
  for (const e of allEntities) {
    byId.set(e.id, e);
    byNorm.set(e.normalized_name, e);
  }

  const seenEntityIds = new Set<number>();
  const mergeTargets = new Map<number, number>();
  const validatedItems: CleanupDiffItem[] = [];

  rawActions.forEach((rawItem, idx) => {
    const label = `Action #${idx + 1}`;
    if (!rawItem || typeof rawItem !== "object") {
      errors.push(`${label} must be a JSON object.`);
      return;
    }
    const obj = rawItem as Record<string, unknown>;
    const rawAction = typeof obj.action === "string" ? obj.action.trim().toLowerCase() : "";
    if (!(CLEANUP_ACTION_TYPES as readonly string[]).includes(rawAction)) {
      errors.push(
        `${label}: unsupported action "${String(obj.action ?? "")}". Expected merge, retype, blocklist, or keep.`,
      );
      return;
    }
    const action = rawAction as CleanupActionType;

    // Resolve entity by ID or fallback entityName
    let entity: LoadedEntityRow | undefined;
    if (typeof obj.entityId === "number" && Number.isInteger(obj.entityId)) {
      entity = byId.get(obj.entityId);
    } else if (typeof obj.entityId === "string" && /^\d+$/.test(obj.entityId.trim())) {
      entity = byId.get(Number.parseInt(obj.entityId.trim(), 10));
    } else if (typeof obj.entityName === "string" && obj.entityName.trim()) {
      entity = byNorm.get(normalizeEntityKey(obj.entityName));
    }

    if (!entity) {
      warnings.push(
        `${label}: entityId ${String(obj.entityId ?? "?")} not found in database (may already be merged or deleted); skipped.`,
      );
      return;
    }

    if (seenEntityIds.has(entity.id)) {
      warnings.push(
        `${label}: duplicate action for entity #${entity.id} ("${entity.canonical_name}"); keeping first.`,
      );
      return;
    }
    seenEntityIds.add(entity.id);

    const rawConf =
      typeof obj.confidence === "string" ? obj.confidence.trim().toLowerCase() : "medium";
    const confidence: CleanupConfidence = (
      CLEANUP_CONFIDENCE_LEVELS as readonly string[]
    ).includes(rawConf)
      ? (rawConf as CleanupConfidence)
      : "medium";
    const reason =
      typeof obj.reason === "string" && obj.reason.trim()
        ? obj.reason.trim().slice(0, 240)
        : "Proposed by AI cleanup plan";

    let targetEntityId: number | null = null;
    let targetName: string | null = null;
    let newType: EntityType | null = null;
    let summaryText = "";

    if (action === "merge") {
      let target: LoadedEntityRow | undefined;
      if (typeof obj.targetEntityId === "number" && Number.isInteger(obj.targetEntityId)) {
        target = byId.get(obj.targetEntityId);
      } else if (
        typeof obj.targetEntityId === "string" &&
        /^\d+$/.test(obj.targetEntityId.trim())
      ) {
        target = byId.get(Number.parseInt(obj.targetEntityId.trim(), 10));
      } else if (typeof obj.targetName === "string" && obj.targetName.trim()) {
        target = byNorm.get(normalizeEntityKey(obj.targetName));
      }

      if (!target) {
        errors.push(
          `${label}: merge for "${entity.canonical_name}" requires a valid targetEntityId or existing targetName.`,
        );
        return;
      }
      if (target.id === entity.id) {
        warnings.push(
          `${label}: self-merge for "${entity.canonical_name}" skipped.`,
        );
        return;
      }
      targetEntityId = target.id;
      targetName = target.canonical_name;
      mergeTargets.set(entity.id, target.id);
      summaryText = `Merge "${entity.canonical_name}" (${entity.mention_count} mentions) → "${target.canonical_name}" (alias preserved)`;
    } else if (action === "retype") {
      const rawType =
        typeof obj.newType === "string" ? obj.newType.trim().toUpperCase() : "";
      if (!(ENTITY_TYPES as readonly string[]).includes(rawType)) {
        errors.push(
          `${label}: retype for "${entity.canonical_name}" has invalid newType "${String(obj.newType ?? "")}".`,
        );
        return;
      }
      newType = rawType as EntityType;
      summaryText = `Retype "${entity.canonical_name}": ${ENTITY_TYPE_LABELS[entity.entity_type] ?? entity.entity_type} → ${ENTITY_TYPE_LABELS[newType] ?? newType}`;
    } else if (action === "blocklist") {
      summaryText = `Blocklist "${entity.canonical_name}" & remove ${entity.mention_count} mention(s)`;
    } else {
      summaryText = `Keep "${entity.canonical_name}" [${ENTITY_TYPE_LABELS[entity.entity_type] ?? entity.entity_type}] & mark reviewed`;
    }

    validatedItems.push({
      actionKey: `${action}:${entity.id}:${targetEntityId ?? newType ?? "ok"}`,
      action,
      entityId: entity.id,
      entityName: entity.canonical_name,
      entityType: entity.entity_type,
      mentionCount: entity.mention_count,
      targetEntityId,
      targetName,
      newType,
      confidence,
      reason,
      summaryText,
      defaultApproved: confidence === "high",
    });
  });

  // Detect circular merges (A -> B and B -> A)
  for (const [src, tgt] of mergeTargets.entries()) {
    const visited = new Set<number>([src]);
    let curr: number | undefined = tgt;
    while (curr !== undefined) {
      if (visited.has(curr)) {
        errors.push(`Circular merge cycle detected involving entity #${src}.`);
        break;
      }
      visited.add(curr);
      curr = mergeTargets.get(curr);
    }
  }

  let highCount = 0;
  let mediumCount = 0;
  let lowCount = 0;
  let merges = 0;
  let retypes = 0;
  let blocklists = 0;
  let keeps = 0;

  for (const item of validatedItems) {
    if (item.confidence === "high") {
      highCount += 1;
      highConfidence.push(item);
    } else {
      if (item.confidence === "medium") mediumCount += 1;
      else lowCount += 1;
      mediumLowConfidence.push(item);
    }
    if (item.action === "merge") merges += 1;
    else if (item.action === "retype") retypes += 1;
    else if (item.action === "blocklist") blocklists += 1;
    else keeps += 1;
  }

  return {
    valid: errors.length === 0 && validatedItems.length > 0,
    errors,
    warnings,
    highConfidence,
    mediumLowConfidence,
    summary: {
      totalActions: validatedItems.length,
      highCount,
      mediumCount,
      lowCount,
      merges,
      retypes,
      blocklists,
      keeps,
    },
  };
}

// ---------------------------------------------------------------------------
// Transactional Apply & Full Batch Undo
// ---------------------------------------------------------------------------

function parseBatchRecord(row: {
  id: string;
  mode: string;
  privacy_mode: string;
  priority_tier: string;
  applied_actions_json: string;
  status: string;
  created_at: string;
  undone_at: string | null;
}): CleanupBatchRecord {
  let actions: CleanupProposedAction[] = [];
  try {
    const parsed = JSON.parse(row.applied_actions_json);
    if (Array.isArray(parsed)) actions = parsed as CleanupProposedAction[];
  } catch {
    actions = [];
  }

  let merges = 0;
  let retypes = 0;
  let blocklists = 0;
  let keeps = 0;
  for (const a of actions) {
    if (a.action === "merge") merges += 1;
    else if (a.action === "retype") retypes += 1;
    else if (a.action === "blocklist") blocklists += 1;
    else if (a.action === "keep") keeps += 1;
  }

  return {
    id: row.id,
    mode:
      row.mode === "ollama" || row.mode === "api" ? row.mode : "relay",
    privacyMode:
      row.privacy_mode === "ambiguous_snippets"
        ? "ambiguous_snippets"
        : "names_only",
    priorityTier: row.priority_tier as CleanupPriorityTier,
    status: row.status === "undone" ? "undone" : "applied",
    actionCount: actions.length,
    merges,
    retypes,
    blocklists,
    keeps,
    createdAt: row.created_at,
    undoneAt: row.undone_at ?? null,
  };
}

export function applyCleanupPlan(
  db: DatabaseSync,
  req: CleanupRelayApplyRequest,
  now: () => Date = () => new Date(),
): CleanupRelayApplyResponse {
  if (!Array.isArray(req.approvedActions) || req.approvedActions.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "No actions selected",
        "Select at least one cleanup action to apply.",
      ),
    );
  }

  const batchId = crypto.randomUUID();
  const nowIso = now().toISOString();
  const relayMode =
    req.relayMode === "ollama" || req.relayMode === "api" ? req.relayMode : "relay";

  return withTransaction(db, () => {
    // Collect every entity ID touched (sources & merge targets) for complete rollback snapshot
    const affectedIds = new Set<number>();
    for (const act of req.approvedActions) {
      if (Number.isInteger(act.entityId)) affectedIds.add(act.entityId);
      if (act.targetEntityId && Number.isInteger(act.targetEntityId)) {
        affectedIds.add(act.targetEntityId);
      }
    }

    const idList = [...affectedIds];
    const placeholders = idList.map(() => "?").join(", ");

    const snapEntities = idList.length
      ? (db
          .prepare(
            `SELECT id, canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at
             FROM entities WHERE id IN (${placeholders})`,
          )
          .all(...idList) as UndoSnapshot["entities"])
      : [];

    const snapAliases = idList.length
      ? (db
          .prepare(
            `SELECT id, entity_id, alias_text, normalized_alias, source, created_at
             FROM entity_aliases WHERE entity_id IN (${placeholders})`,
          )
          .all(...idList) as UndoSnapshot["aliases"])
      : [];

    const snapMentions = idList.length
      ? (db
          .prepare(
            `SELECT id, bullet_id, entity_id, matched_text, source, confidence, start_offset, end_offset, created_at
             FROM bullet_entity_mentions WHERE entity_id IN (${placeholders})`,
          )
          .all(...idList) as UndoSnapshot["mentions"])
      : [];

    const snapLifeEventEntities = idList.length
      ? (db
          .prepare(
            `SELECT life_event_id, entity_id, created_at
             FROM life_event_entities WHERE entity_id IN (${placeholders})`,
          )
          .all(...idList) as UndoSnapshot["lifeEventEntities"])
      : [];

    const wikiEnabled = hasWikiTables(db);
    const snapWikiPages: NonNullable<UndoSnapshot["wikiPages"]> =
      wikiEnabled && idList.length
        ? (db
            .prepare(
              `SELECT id, target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at
               FROM wiki_pages
               WHERE target_type = 'entity' AND target_id IN (${placeholders})`,
            )
            .all(...idList) as NonNullable<UndoSnapshot["wikiPages"]>)
        : [];

    const snapWikiPageIds = snapWikiPages.map((p) => Number(p.id));
    const wikiPagePlaceholders = snapWikiPageIds.map(() => "?").join(", ");

    const snapWikiRevisions: NonNullable<UndoSnapshot["wikiRevisions"]> =
      wikiEnabled && snapWikiPageIds.length
        ? (db
            .prepare(
              `SELECT id, page_id, body_md, custom_facts_json, source, summary, created_at
               FROM wiki_revisions
               WHERE page_id IN (${wikiPagePlaceholders})`,
            )
            .all(...snapWikiPageIds) as NonNullable<UndoSnapshot["wikiRevisions"]>)
        : [];

    const snapWikiLinks: NonNullable<UndoSnapshot["wikiLinks"]> = [];
    if (wikiEnabled && (idList.length > 0 || snapWikiPageIds.length > 0)) {
      const seenLinkKeys = new Set<string>();
      const pushLink = (row: {
        source_page_id: number;
        target_type: string;
        target_id: number;
        raw_label: string;
      }) => {
        const key = `${row.source_page_id}:${row.target_type}:${row.target_id}`;
        if (seenLinkKeys.has(key)) return;
        seenLinkKeys.add(key);
        snapWikiLinks.push({
          source_page_id: Number(row.source_page_id),
          target_type: row.target_type,
          target_id: Number(row.target_id),
          raw_label: row.raw_label,
        });
      };

      if (idList.length > 0) {
        const incoming = db
          .prepare(
            `SELECT source_page_id, target_type, target_id, raw_label
             FROM wiki_links
             WHERE target_type = 'entity' AND target_id IN (${placeholders})`,
          )
          .all(...idList) as NonNullable<UndoSnapshot["wikiLinks"]>;
        for (const r of incoming) pushLink(r);
      }
      if (snapWikiPageIds.length > 0) {
        const outgoing = db
          .prepare(
            `SELECT source_page_id, target_type, target_id, raw_label
             FROM wiki_links
             WHERE source_page_id IN (${wikiPagePlaceholders})`,
          )
          .all(...snapWikiPageIds) as NonNullable<UndoSnapshot["wikiLinks"]>;
        for (const r of outgoing) pushLink(r);
      }
    }

    const addedAliasNormalized: string[] = [];
    const addedLifeEventEntities: Array<{ life_event_id: number; entity_id: number }> = [];
    const addedWikiRevisionIds: number[] = [];
    const appliedActions: CleanupProposedAction[] = [];

    // Insert placeholder batch row first so blocklist FK references succeed
    db.prepare(`
      INSERT INTO entity_cleanup_batches (
        id, mode, privacy_mode, priority_tier, proposal_json,
        applied_actions_json, undo_snapshot_json, status, created_at, undone_at
      ) VALUES (?, ?, ?, ?, ?, '[]', '{}', 'applied', ?, NULL)
    `).run(
      batchId,
      relayMode,
      req.privacyMode ?? "names_only",
      req.priorityTier ?? "all_unreviewed",
      req.rawJson ?? "{}",
      nowIso,
    );

    const appliedCounts = { merges: 0, retypes: 0, blocklists: 0, keeps: 0 };

    // Resolve merge chains if A->B and B->C
    const mergeMap = new Map<number, number>();
    for (const act of req.approvedActions) {
      if (act.action === "merge" && act.targetEntityId && act.targetEntityId !== act.entityId) {
        mergeMap.set(act.entityId, act.targetEntityId);
      }
    }
    const resolveFinalTarget = (id: number): number => {
      let curr = id;
      const seen = new Set<number>();
      while (mergeMap.has(curr) && !seen.has(curr)) {
        seen.add(curr);
        curr = mergeMap.get(curr)!;
      }
      return curr;
    };

    const getEntityStmt = db.prepare(
      "SELECT id, canonical_name, normalized_name, entity_type FROM entities WHERE id = ?",
    );
    const updateEntityTypeStmt = db.prepare(
      "UPDATE entities SET entity_type = ?, review_status = 'reviewed', updated_at = ? WHERE id = ?",
    );
    const markReviewedStmt = db.prepare(
      "UPDATE entities SET review_status = 'reviewed', updated_at = ? WHERE id = ?",
    );
    const deleteEntityStmt = db.prepare("DELETE FROM entities WHERE id = ?");
    const insertAliasIgnoreStmt = db.prepare(`
      INSERT OR IGNORE INTO entity_aliases (entity_id, alias_text, normalized_alias, source, created_at)
      VALUES (?, ?, ?, 'relay', ?)
    `);
    const insertBlocklistIgnoreStmt = db.prepare(`
      INSERT OR IGNORE INTO entity_blocklist (term, normalized_term, reason, batch_id, created_at)
      VALUES (?, ?, ?, ?, ?)
    `);
    const promoteManualMentionStmt = db.prepare(`
      UPDATE bullet_entity_mentions
      SET source = 'manual'
      WHERE entity_id = ?
        AND source != 'manual'
        AND bullet_id IN (
          SELECT bullet_id FROM bullet_entity_mentions
          WHERE entity_id = ? AND source = 'manual'
        )
    `);
    const deleteDuplicateMentionsStmt = db.prepare(`
      DELETE FROM bullet_entity_mentions
      WHERE entity_id = ?
        AND bullet_id IN (
          SELECT bullet_id FROM bullet_entity_mentions WHERE entity_id = ?
        )
    `);
    const moveMentionsStmt = db.prepare(
      "UPDATE bullet_entity_mentions SET entity_id = ? WHERE entity_id = ?",
    );
    const moveAliasesStmt = db.prepare(
      "UPDATE entity_aliases SET entity_id = ? WHERE entity_id = ?",
    );
    const insertLifeEventEntityIgnoreStmt = db.prepare(`
      INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at)
      VALUES (?, ?, ?)
    `);
    const selectLifeEventsForEntityStmt = db.prepare(
      "SELECT life_event_id, created_at FROM life_event_entities WHERE entity_id = ?",
    );

    // Execute retypes & keeps first, then merges, then blocklists
    const ordered = [
      ...req.approvedActions.filter((a) => a.action === "retype" || a.action === "keep"),
      ...req.approvedActions.filter((a) => a.action === "merge"),
      ...req.approvedActions.filter((a) => a.action === "blocklist"),
    ];

    for (const act of ordered) {
      const entity = getEntityStmt.get(act.entityId) as
        | { id: number; canonical_name: string; normalized_name: string; entity_type: string }
        | undefined;
      if (!entity) continue;

      if (act.action === "retype" && act.newType) {
        if (!(ENTITY_TYPES as readonly string[]).includes(act.newType)) {
          throw new HttpDomainError(
            makeBadRequestError("Invalid entity type", `Unsupported entity type "${act.newType}".`),
          );
        }
        updateEntityTypeStmt.run(act.newType, nowIso, entity.id);
        appliedCounts.retypes += 1;
        appliedActions.push(act);
      } else if (act.action === "keep") {
        markReviewedStmt.run(nowIso, entity.id);
        appliedCounts.keeps += 1;
        appliedActions.push(act);
      } else if (act.action === "merge" && act.targetEntityId) {
        const finalTargetId = resolveFinalTarget(act.targetEntityId);
        if (finalTargetId === entity.id) continue;
        const target = getEntityStmt.get(finalTargetId) as
          | { id: number; canonical_name: string; normalized_name: string }
          | undefined;
        if (!target) continue;

        // Deduplicate mentions on bullets shared by both source and target, preserving manual source priority
        promoteManualMentionStmt.run(target.id, entity.id);
        deleteDuplicateMentionsStmt.run(entity.id, target.id);
        moveMentionsStmt.run(target.id, entity.id);
        moveAliasesStmt.run(target.id, entity.id);

        const leRows = selectLifeEventsForEntityStmt.all(entity.id) as Array<{
          life_event_id: number;
          created_at: string;
        }>;
        for (const le of leRows) {
          const insLe = insertLifeEventEntityIgnoreStmt.run(
            le.life_event_id,
            target.id,
            le.created_at,
          );
          if (Number(insLe.changes ?? 0) > 0) {
            addedLifeEventEntities.push({
              life_event_id: Number(le.life_event_id),
              entity_id: target.id,
            });
          }
        }

        // Reconcile wiki pages/links & delete source entity BEFORE inserting its canonical name as an alias of target
        const wikiMergeRes = reconcileWikiOnEntityMerge(
          db,
          entity.id,
          entity.canonical_name,
          target.id,
          nowIso,
        );
        if (wikiMergeRes.archivedRevisionId !== null) {
          addedWikiRevisionIds.push(wikiMergeRes.archivedRevisionId);
        }
        deleteEntityStmt.run(entity.id);

        if (entity.normalized_name !== target.normalized_name) {
          const insAlias = insertAliasIgnoreStmt.run(
            target.id,
            entity.canonical_name,
            entity.normalized_name,
            nowIso,
          );
          if (Number(insAlias.changes ?? 0) > 0) {
            addedAliasNormalized.push(entity.normalized_name);
          }
        }
        markReviewedStmt.run(nowIso, target.id);

        appliedCounts.merges += 1;
        appliedActions.push({ ...act, targetEntityId: target.id });
      } else if (act.action === "blocklist") {
        insertBlocklistIgnoreStmt.run(
          entity.canonical_name,
          entity.normalized_name,
          act.reason || "Blocklisted via Cleanup Relay",
          batchId,
          nowIso,
        );
        cleanupWikiOnTargetDelete(db, "entity", entity.id);
        deleteEntityStmt.run(entity.id);
        appliedCounts.blocklists += 1;
        appliedActions.push(act);
      }
    }

    const snapshot: UndoSnapshot = {
      entities: snapEntities,
      aliases: snapAliases,
      mentions: snapMentions,
      lifeEventEntities: snapLifeEventEntities,
      addedAliasNormalized,
      addedLifeEventEntities,
      affectedEntityIds: idList,
      wikiPages: snapWikiPages,
      wikiRevisions: snapWikiRevisions,
      wikiLinks: snapWikiLinks,
      addedWikiRevisionIds,
    };

    db.prepare(
      `UPDATE entity_cleanup_batches
       SET applied_actions_json = ?, undo_snapshot_json = ?
       WHERE id = ?`,
    ).run(JSON.stringify(appliedActions), JSON.stringify(snapshot), batchId);

    const row = db
      .prepare(
        `SELECT id, mode, privacy_mode, priority_tier, applied_actions_json, status, created_at, undone_at
         FROM entity_cleanup_batches WHERE id = ?`,
      )
      .get(batchId) as {
      id: string;
      mode: string;
      privacy_mode: string;
      priority_tier: string;
      applied_actions_json: string;
      status: string;
      created_at: string;
      undone_at: string | null;
    };

    return {
      batch: parseBatchRecord(row),
      appliedCounts,
    };
  });
}

export function listCleanupBatches(
  db: DatabaseSync,
  limit = 20,
): CleanupBatchRecord[] {
  const rows = db
    .prepare(
      `SELECT id, mode, privacy_mode, priority_tier, applied_actions_json, status, created_at, undone_at
       FROM entity_cleanup_batches
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .all(Math.max(1, Math.min(100, limit))) as Array<{
    id: string;
    mode: string;
    privacy_mode: string;
    priority_tier: string;
    applied_actions_json: string;
    status: string;
    created_at: string;
    undone_at: string | null;
  }>;

  return rows.map(parseBatchRecord);
}

/**
 * Transactionally rolls back a previously applied Entity Cleanup batch using its saved snapshot.
 */
export function undoCleanupBatch(
  db: DatabaseSync,
  batchId: string,
  now: () => Date = () => new Date(),
): CleanupBatchUndoResponse {
  const existing = db
    .prepare(
      `SELECT id, mode, privacy_mode, priority_tier, applied_actions_json, undo_snapshot_json, status, created_at, undone_at
       FROM entity_cleanup_batches WHERE id = ?`,
    )
    .get(batchId) as
    | {
        id: string;
        mode: string;
        privacy_mode: string;
        priority_tier: string;
        applied_actions_json: string;
        undo_snapshot_json: string;
        status: string;
        created_at: string;
        undone_at: string | null;
      }
    | undefined;

  if (!existing) {
    throw new HttpDomainError(
      makeNotFoundError("Cleanup batch not found", `No cleanup batch found with id "${batchId}".`),
    );
  }
  if (existing.status === "undone") {
    throw new HttpDomainError(
      makeBadRequestError("Batch already undone", "This cleanup batch has already been rolled back."),
    );
  }

  let snapshot: UndoSnapshot;
  try {
    snapshot = JSON.parse(existing.undo_snapshot_json) as UndoSnapshot;
  } catch {
    throw new HttpDomainError(
      makeBadRequestError("Invalid undo snapshot", "Stored rollback snapshot is malformed."),
    );
  }

  const nowIso = now().toISOString();

  return withTransaction(db, () => {
    // 1. Remove blocklist entries added by this batch
    const delBlock = db
      .prepare("DELETE FROM entity_blocklist WHERE batch_id = ?")
      .run(batchId);
    const removedBlocklistTerms = Number(delBlock.changes ?? 0);

    // 2. Remove relay aliases and merge-added life_event_entities introduced by this batch
    if (snapshot.addedAliasNormalized?.length) {
      const delAlias = db.prepare(
        "DELETE FROM entity_aliases WHERE normalized_alias = ? AND source = 'relay'",
      );
      for (const norm of snapshot.addedAliasNormalized) {
        delAlias.run(norm);
      }
    }
    if (snapshot.addedLifeEventEntities?.length) {
      const delLeEnt = db.prepare(
        "DELETE FROM life_event_entities WHERE life_event_id = ? AND entity_id = ?",
      );
      for (const link of snapshot.addedLifeEventEntities) {
        delLeEnt.run(link.life_event_id, link.entity_id);
      }
    }

    // 3. Check for post-batch entity normalized_name collisions before restoring so we fail cleanly (409) instead of SQLITE_CONSTRAINT
    const checkNameConflict = db.prepare(
      "SELECT id, canonical_name FROM entities WHERE normalized_name = ? AND id != ?",
    );
    for (const e of snapshot.entities) {
      const conflict = checkNameConflict.get(e.normalized_name, e.id) as
        | { id: number; canonical_name: string }
        | undefined;
      if (conflict) {
        throw new HttpDomainError(
          makeConflictError(
            "Undo blocked by newer entity",
            `Cannot restore "${e.canonical_name}" because a newer entity #${conflict.id} ("${conflict.canonical_name}") now uses the same name. Rename or delete it first, then retry Undo.`,
          ),
        );
      }
    }

    // Restore all snapshotted entities (upsert with original IDs & review_status/type)
    const upsertEntity = db.prepare(`
      INSERT INTO entities (id, canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        canonical_name = excluded.canonical_name,
        normalized_name = excluded.normalized_name,
        entity_type = excluded.entity_type,
        review_status = excluded.review_status,
        notes = excluded.notes,
        updated_at = excluded.updated_at
    `);
    for (const e of snapshot.entities) {
      upsertEntity.run(
        e.id,
        e.canonical_name,
        e.normalized_name,
        e.entity_type,
        e.review_status,
        e.notes,
        e.created_at,
        e.updated_at,
      );
    }

    // 4. Restore snapshotted aliases to their original entity_id (conflict-safe on normalized_alias)
    const checkAliasConflict = db.prepare(
      "SELECT id FROM entity_aliases WHERE normalized_alias = ? AND id != ?",
    );
    const restoreAlias = db.prepare(`
      INSERT INTO entity_aliases (id, entity_id, alias_text, normalized_alias, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        entity_id = excluded.entity_id,
        alias_text = excluded.alias_text,
        normalized_alias = excluded.normalized_alias,
        source = excluded.source
    `);
    for (const a of snapshot.aliases) {
      const aliasConflict = checkAliasConflict.get(a.normalized_alias, a.id) as
        | { id: number }
        | undefined;
      if (aliasConflict) {
        db.prepare("DELETE FROM entity_aliases WHERE id = ?").run(aliasConflict.id);
      }
      restoreAlias.run(
        a.id,
        a.entity_id,
        a.alias_text,
        a.normalized_alias,
        a.source,
        a.created_at,
      );
    }

    // 5. Restore snapshotted mentions (only if bullet still exists)
    const bulletExists = db.prepare("SELECT 1 FROM bullet_points WHERE id = ?");
    const restoreMention = db.prepare(`
      INSERT INTO bullet_entity_mentions (id, bullet_id, entity_id, matched_text, source, confidence, start_offset, end_offset, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        entity_id = excluded.entity_id,
        matched_text = excluded.matched_text,
        source = excluded.source,
        confidence = excluded.confidence,
        start_offset = excluded.start_offset,
        end_offset = excluded.end_offset
    `);
    let restoredMentions = 0;
    for (const m of snapshot.mentions) {
      if (!bulletExists.get(m.bullet_id)) continue;
      restoreMention.run(
        m.id,
        m.bullet_id,
        m.entity_id,
        m.matched_text,
        m.source,
        m.confidence,
        m.start_offset,
        m.end_offset,
        m.created_at,
      );
      restoredMentions += 1;
    }

    // 6. Restore life_event_entities links (only if life_event still exists)
    const leExists = db.prepare("SELECT 1 FROM life_events WHERE id = ?");
    const restoreLeEnt = db.prepare(`
      INSERT OR IGNORE INTO life_event_entities (life_event_id, entity_id, created_at)
      VALUES (?, ?, ?)
    `);
    for (const le of snapshot.lifeEventEntities) {
      if (!leExists.get(le.life_event_id)) continue;
      restoreLeEnt.run(le.life_event_id, le.entity_id, le.created_at);
    }

    // 6b. Restore Personal Wiki pages, revisions & links touched by merges/blocklists
    if (hasWikiTables(db)) {
      if (snapshot.addedWikiRevisionIds?.length) {
        const delAddedRev = db.prepare(
          "DELETE FROM wiki_revisions WHERE id = ?",
        );
        for (const revId of snapshot.addedWikiRevisionIds) {
          delAddedRev.run(revId);
        }
      }

      if (snapshot.wikiPages?.length) {
        // First revert any transferred pages (same id, now pointing to a merge target)
        // so UNIQUE(target_type, target_id) is freed before inserting deleted pages.
        const pageByIdStmt = db.prepare(
          "SELECT id, target_type, target_id FROM wiki_pages WHERE id = ?",
        );
        const pageByTargetStmt = db.prepare(
          "SELECT id FROM wiki_pages WHERE target_type = ? AND target_id = ?",
        );
        const updateWikiPageStmt = db.prepare(`
          UPDATE wiki_pages
          SET target_type = ?, target_id = ?, body_md = ?, custom_facts_json = ?,
              last_drafted_at = ?, updated_at = ?
          WHERE id = ?
        `);
        const insertWikiPageStmt = db.prepare(`
          INSERT INTO wiki_pages (
            id, target_type, target_id, body_md, custom_facts_json, last_drafted_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `);

        // Pass 1: move existing transferred pages back to their original targets if unclaimed
        for (const wp of snapshot.wikiPages) {
          const existingPage = pageByIdStmt.get(wp.id) as
            | { id: number; target_type: string; target_id: number }
            | undefined;
          if (!existingPage) continue;
          const owner = pageByTargetStmt.get(wp.target_type, wp.target_id) as
            | { id: number }
            | undefined;
          if (!owner || Number(owner.id) === Number(wp.id)) {
            updateWikiPageStmt.run(
              wp.target_type,
              wp.target_id,
              wp.body_md,
              wp.custom_facts_json,
              wp.last_drafted_at,
              wp.updated_at,
              wp.id,
            );
          }
        }

        // Pass 2: re-insert wiki pages that were deleted by blocklist or archive-merge
        for (const wp of snapshot.wikiPages) {
          const existingPage = pageByIdStmt.get(wp.id) as
            | { id: number }
            | undefined;
          if (existingPage) continue;
          const owner = pageByTargetStmt.get(wp.target_type, wp.target_id) as
            | { id: number }
            | undefined;
          if (owner) continue;
          insertWikiPageStmt.run(
            wp.id,
            wp.target_type,
            wp.target_id,
            wp.body_md,
            wp.custom_facts_json,
            wp.last_drafted_at,
            wp.created_at,
            wp.updated_at,
          );
        }
      }

      if (snapshot.wikiRevisions?.length) {
        const pageExistsStmt = db.prepare(
          "SELECT 1 FROM wiki_pages WHERE id = ?",
        );
        const restoreWikiRev = db.prepare(`
          INSERT OR IGNORE INTO wiki_revisions (
            id, page_id, body_md, custom_facts_json, source, summary, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        for (const rev of snapshot.wikiRevisions) {
          if (!pageExistsStmt.get(rev.page_id)) continue;
          restoreWikiRev.run(
            rev.id,
            rev.page_id,
            rev.body_md,
            rev.custom_facts_json,
            rev.source,
            rev.summary,
            rev.created_at,
          );
        }
      }

      if (snapshot.wikiLinks?.length) {
        const affectedSet = snapshot.affectedEntityIds ?? [];
        const snapPageIdSet = new Set(
          (snapshot.wikiPages ?? []).map((p) => Number(p.id)),
        );
        const linkSourceIds = [
          ...new Set(snapshot.wikiLinks.map((l) => Number(l.source_page_id))),
        ];

        // Clear re-pointed/stale incoming links for affected entities on touched source pages
        if (affectedSet.length > 0 && linkSourceIds.length > 0) {
          const affPh = affectedSet.map(() => "?").join(", ");
          const delIncoming = db.prepare(
            `DELETE FROM wiki_links
             WHERE source_page_id = ?
               AND target_type = 'entity'
               AND target_id IN (${affPh})`,
          );
          for (const spId of linkSourceIds) {
            delIncoming.run(spId, ...affectedSet);
          }
        }
        // Clear outgoing links on restored/reverted pages before re-inserting exact snapshot
        if (snapPageIdSet.size > 0) {
          const delOutgoing = db.prepare(
            "DELETE FROM wiki_links WHERE source_page_id = ?",
          );
          for (const spId of snapPageIdSet) {
            delOutgoing.run(spId);
          }
        }

        const pageExistsStmt = db.prepare(
          "SELECT 1 FROM wiki_pages WHERE id = ?",
        );
        const linkExistsStmt = db.prepare(
          `SELECT 1 FROM wiki_links
           WHERE source_page_id = ? AND target_type = ? AND target_id = ?`,
        );
        const insertLinkStmt = db.prepare(
          `INSERT INTO wiki_links (source_page_id, target_type, target_id, raw_label)
           VALUES (?, ?, ?, ?)`,
        );
        for (const lnk of snapshot.wikiLinks) {
          if (!pageExistsStmt.get(lnk.source_page_id)) continue;
          if (
            linkExistsStmt.get(
              lnk.source_page_id,
              lnk.target_type,
              lnk.target_id,
            )
          ) {
            continue;
          }
          insertLinkStmt.run(
            lnk.source_page_id,
            lnk.target_type,
            lnk.target_id,
            lnk.raw_label,
          );
        }
      }
    }

    // 7. Mark batch as undone
    db.prepare(
      "UPDATE entity_cleanup_batches SET status = 'undone', undone_at = ? WHERE id = ?",
    ).run(nowIso, batchId);

    const updated = db
      .prepare(
        `SELECT id, mode, privacy_mode, priority_tier, applied_actions_json, status, created_at, undone_at
         FROM entity_cleanup_batches WHERE id = ?`,
      )
      .get(batchId) as {
      id: string;
      mode: string;
      privacy_mode: string;
      priority_tier: string;
      applied_actions_json: string;
      status: string;
      created_at: string;
      undone_at: string | null;
    };

    return {
      batch: parseBatchRecord(updated),
      restoredEntities: snapshot.entities.length,
      restoredMentions,
      removedBlocklistTerms,
    };
  });
}
