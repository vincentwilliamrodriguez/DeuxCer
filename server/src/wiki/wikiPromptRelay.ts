import {
  BULLET_TYPE_LABELS,
  ENTITY_TYPE_LABELS,
  LIFE_EVENT_CATEGORY_LABELS,
  WIKI_DEFAULT_BULLET_CAP,
  WIKI_SHORT_BULLET_THRESHOLD,
  WIKI_TEMPLATE_GROUPS,
  type WikiTemplateGroupDefinition,
} from "../../../shared/constants.js";
import { findSmartCaseMatches } from "../../../shared/smartMatch.js";
import type {
  BulletType,
  EntityType,
  LifeEventCategory,
  WikiCustomFact,
  WikiExcerptMode,
  WikiPromptRelayHeaderStats,
  WikiTargetType,
} from "../../../shared/types.js";
import { estimateTokens } from "./wikiLinks.js";

export interface EvidenceBulletCandidate {
  bulletId: number;
  journalId: number;
  entryDate: string;
  entryTime: string;
  bulletIndex: number;
  bulletType: BulletType;
  text: string;
  moodName: string;
  moodValue: number;
  meaningfulness: number | null;
  /** Number of entity occurrences in this bullet, or null if not applicable (e.g., Life Event date-window bullet). */
  occurrenceCount: number | null;
  /** True when bullet is directly linked to a curated Life Event (`life_event_bullets`). */
  isLifeEventLinked: boolean;
}

export interface SelectEvidenceOptions {
  targetType: WikiTargetType;
  maxBullets?: number;
  includeAll?: boolean;
  pinnedDates?: readonly string[];
  baselineMood: number | null;
  baselineMeaningfulness: number | null;
}

export interface SelectFullTextDatesOptions {
  fullDayLimit: number;
  pinnedDates?: readonly string[];
  baselineMood: number | null;
  baselineMeaningfulness: number | null;
}

export interface SelectEvidenceResult {
  selected: EvidenceBulletCandidate[];
  anchorCount: number;
}

const BULLET_TYPE_SALIENCE_BONUS: Record<BulletType, number> = {
  event: 3.0,
  accomplishment: 2.2,
  worry: 2.0,
  gratitude: 1.8,
  main: 1.0,
  plan_old: 0.6,
  extra: 0.4,
};

/**
 * Resolves the matching hardcoded Wiki template group for an Entity or Life Event.
 */
export function getTemplateGroupForTarget(
  targetType: WikiTargetType,
  entityType: EntityType | null,
): WikiTemplateGroupDefinition {
  if (targetType === "life_event") {
    return WIKI_TEMPLATE_GROUPS.find((g) => g.id === "event")!;
  }
  if (entityType) {
    const found = WIKI_TEMPLATE_GROUPS.find((g) =>
      g.entityTypes.includes(entityType),
    );
    if (found) return found;
  }
  return WIKI_TEMPLATE_GROUPS[0]!;
}

function compareChronological(
  a: EvidenceBulletCandidate,
  b: EvidenceBulletCandidate,
): number {
  if (a.entryDate !== b.entryDate) {
    return a.entryDate.localeCompare(b.entryDate);
  }
  if (a.entryTime !== b.entryTime) {
    return a.entryTime.localeCompare(b.entryTime);
  }
  if (a.bulletIndex !== b.bulletIndex) {
    return a.bulletIndex - b.bulletIndex;
  }
  return a.bulletId - b.bulletId;
}

/**
 * Computes deterministic salience score for an evidence candidate:
 * `occurrence_count` (heaviest weight) + high-signal `bullet_type` bonus +
 * mood & meaningfulness deviation from baseline + Life Event link bonus.
 */
export function computeEvidenceSalienceScore(
  candidate: EvidenceBulletCandidate,
  baselineMood: number | null,
  baselineMeaningfulness: number | null,
): number {
  const occScore = (candidate.occurrenceCount ?? 1) * 4.0;
  const typeScore = BULLET_TYPE_SALIENCE_BONUS[candidate.bulletType] ?? 0.5;
  const moodDev =
    baselineMood !== null && Number.isFinite(baselineMood)
      ? Math.abs(candidate.moodValue - baselineMood) * 1.5
      : 0;
  const meaningDev =
    candidate.meaningfulness !== null &&
    baselineMeaningfulness !== null &&
    Number.isFinite(baselineMeaningfulness)
      ? (Math.abs(candidate.meaningfulness - baselineMeaningfulness) / 25) * 1.2
      : 0;
  const lifeEventBonus = candidate.isLifeEventLinked ? 2.5 : 0;

  return occScore + typeScore + moodDev + meaningDev + lifeEventBonus;
}

/**
 * Selects evidence bullets using Chronological Strata + Salience Ranking:
 * 1. Reserves anchors first (earliest 2 + latest 3 + Life Event-linked bullets for entities;
 *    directly linked `life_event_bullets` + earliest/latest `event`/`main` bullets for Life Events).
 * 2. Splits remaining candidates into evenly spaced chronological strata (5–10 buckets)
 *    and selects highest-salience candidates per stratum until cap is reached.
 * 3. Emits final selection sorted chronologically ascending.
 */
export function selectStratifiedEvidence(
  candidates: readonly EvidenceBulletCandidate[],
  options: SelectEvidenceOptions,
): SelectEvidenceResult {
  const sortedAll = [...candidates].sort(compareChronological);
  const cap =
    options.includeAll || !options.maxBullets || options.maxBullets <= 0
      ? sortedAll.length
      : Math.max(1, Math.floor(options.maxBullets));

  const pinnedSet = new Set(
    (options.pinnedDates ?? []).map((d) => d.trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
  );

  if (options.includeAll || (sortedAll.length <= cap && pinnedSet.size === 0)) {
    return {
      selected: sortedAll,
      anchorCount: Math.min(sortedAll.length, sortedAll.filter((c) => c.isLifeEventLinked).length),
    };
  }

  const chosenIds = new Set<number>();
  const chosen: EvidenceBulletCandidate[] = [];

  // 0. Guaranteed inclusion: reserve all candidate bullets on manually pinned dates first
  if (pinnedSet.size > 0) {
    for (const item of sortedAll) {
      if (pinnedSet.has(item.entryDate) && !chosenIds.has(item.bulletId)) {
        chosenIds.add(item.bulletId);
        chosen.push(item);
      }
    }
  }

  const effectiveCap = Math.max(cap, chosen.length);
  if (options.includeAll || sortedAll.length <= effectiveCap) {
    return {
      selected: sortedAll,
      anchorCount: Math.min(
        sortedAll.length,
        chosen.length +
          sortedAll.filter((c) => !chosenIds.has(c.bulletId) && c.isLifeEventLinked).length,
      ),
    };
  }

  const tryAddAnchor = (item: EvidenceBulletCandidate | undefined): boolean => {
    if (!item || chosenIds.has(item.bulletId) || chosen.length >= effectiveCap) {
      return false;
    }
    chosenIds.add(item.bulletId);
    chosen.push(item);
    return true;
  };

  if (options.targetType === "entity") {
    const anchorBudget = Math.min(
      effectiveCap,
      Math.max(chosen.length, Math.max(5, Math.floor(cap * 0.3))),
    );

    // Reserve earliest 2 mentions
    for (let i = 0; i < Math.min(2, sortedAll.length); i += 1) {
      if (chosen.length >= anchorBudget) break;
      tryAddAnchor(sortedAll[i]);
    }
    // Reserve latest 3 mentions
    for (
      let i = sortedAll.length - 1;
      i >= Math.max(0, sortedAll.length - 3);
      i -= 1
    ) {
      if (chosen.length >= anchorBudget) break;
      tryAddAnchor(sortedAll[i]);
    }
    // Reserve Life Event-linked bullets up to anchorBudget
    const lifeLinked = sortedAll
      .filter((c) => c.isLifeEventLinked && !chosenIds.has(c.bulletId))
      .sort(
        (a, b) =>
          computeEvidenceSalienceScore(
            b,
            options.baselineMood,
            options.baselineMeaningfulness,
          ) -
          computeEvidenceSalienceScore(
            a,
            options.baselineMood,
            options.baselineMeaningfulness,
          ),
      );
    for (const item of lifeLinked) {
      if (chosen.length >= anchorBudget) break;
      tryAddAnchor(item);
    }
  } else {
    // Reserve Life Event-linked bullets up to directBudget
    const directLinked = sortedAll.filter((c) => c.isLifeEventLinked);
    const directBudget = Math.min(
      effectiveCap,
      Math.max(chosen.length, Math.max(5, Math.floor(cap * 0.5))),
    );
    for (const item of directLinked) {
      if (chosen.length >= directBudget) break;
      tryAddAnchor(item);
    }
    // Reserve earliest & latest event/main bullets across the event span
    const keyEventMain = sortedAll.filter(
      (c) =>
        !chosenIds.has(c.bulletId) &&
        (c.bulletType === "event" || c.bulletType === "main"),
    );
    const extraAnchorBudget = Math.min(effectiveCap, chosen.length + 4);
    if (keyEventMain.length > 0 && chosen.length < extraAnchorBudget) {
      tryAddAnchor(keyEventMain[0]);
    }
    if (keyEventMain.length > 1 && chosen.length < extraAnchorBudget) {
      tryAddAnchor(keyEventMain[keyEventMain.length - 1]);
    }
  }

  const anchorCount = chosen.length;
  const remaining = sortedAll.filter((c) => !chosenIds.has(c.bulletId));
  const remainingSlots = effectiveCap - chosen.length;

  if (remainingSlots > 0 && remaining.length > 0) {
    const targetStrata = Math.min(
      10,
      Math.max(5, Math.floor(remainingSlots / 4)),
    );
    const strataCount = Math.min(targetStrata, remaining.length);

    // Partition remaining chronological timeline into evenly spaced buckets
    const buckets: EvidenceBulletCandidate[][] = Array.from(
      { length: strataCount },
      () => [],
    );
    for (let idx = 0; idx < remaining.length; idx += 1) {
      const bucketIdx = Math.min(
        strataCount - 1,
        Math.floor((idx * strataCount) / remaining.length),
      );
      buckets[bucketIdx]!.push(remaining[idx]!);
    }

    // Sort each bucket descending by salience (tie-break: newer date)
    for (const bucket of buckets) {
      bucket.sort((a, b) => {
        const diff =
          computeEvidenceSalienceScore(
            b,
            options.baselineMood,
            options.baselineMeaningfulness,
          ) -
          computeEvidenceSalienceScore(
            a,
            options.baselineMood,
            options.baselineMeaningfulness,
          );
        if (Math.abs(diff) > 1e-6) return diff;
        return compareChronological(b, a);
      });
    }

    // Round-robin pick highest salience from each chronological stratum
    let picked = 0;
    let madeProgress = true;
    while (picked < remainingSlots && madeProgress) {
      madeProgress = false;
      for (const bucket of buckets) {
        if (picked >= remainingSlots) break;
        const next = bucket.shift();
        if (next && !chosenIds.has(next.bulletId)) {
          chosenIds.add(next.bulletId);
          chosen.push(next);
          picked += 1;
          madeProgress = true;
        }
      }
    }
  }

  chosen.sort(compareChronological);
  return { selected: chosen, anchorCount };
}

/**
 * Selects which dates in Focused Excerpts mode should be expanded to full matching bullets
 * (turning off ±1–2 sentence trimming on long `main` essays):
 * 1. Always includes manually pinned dates present in `selected`.
 * 2. Among remaining dates that have at least one long `main` bullet (> 350 chars),
 *    picks the top `fullDayLimit` days ranked by day-level salience:
 *    sum(occurrenceCount * 4.0) + lifeEventLinkBonus (6.0) + max mood deviation (* 2.0)
 *    + max meaningfulness deviation (/ 25 * 1.5).
 */
export function selectFullTextDates(
  selected: readonly EvidenceBulletCandidate[],
  options: SelectFullTextDatesOptions,
): Set<string> {
  const result = new Set<string>();
  const pinnedSet = new Set(
    (options.pinnedDates ?? []).map((d) => d.trim()).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
  );

  const byDate = new Map<string, EvidenceBulletCandidate[]>();
  for (const item of selected) {
    const list = byDate.get(item.entryDate);
    if (list) list.push(item);
    else byDate.set(item.entryDate, [item]);
  }

  for (const date of pinnedSet) {
    if (byDate.has(date)) {
      result.add(date);
    }
  }

  const limit = Math.max(0, Math.floor(options.fullDayLimit || 0));
  if (limit === 0) return result;

  const ranked: Array<{ date: string; score: number }> = [];
  for (const [date, items] of byDate.entries()) {
    if (result.has(date)) continue;
    const hasLongMain = items.some(
      (b) => b.bulletType === "main" && b.text.trim().length > WIKI_SHORT_BULLET_THRESHOLD,
    );
    if (!hasLongMain) continue;

    let occSum = 0;
    let hasLifeEvent = false;
    let maxMoodDev = 0;
    let maxMeaningDev = 0;

    for (const b of items) {
      occSum += (b.occurrenceCount ?? 1) * 4.0;
      if (b.isLifeEventLinked) hasLifeEvent = true;
      if (options.baselineMood !== null && Number.isFinite(options.baselineMood)) {
        maxMoodDev = Math.max(maxMoodDev, Math.abs(b.moodValue - options.baselineMood) * 2.0);
      }
      if (
        b.meaningfulness !== null &&
        options.baselineMeaningfulness !== null &&
        Number.isFinite(options.baselineMeaningfulness)
      ) {
        maxMeaningDev = Math.max(
          maxMeaningDev,
          (Math.abs(b.meaningfulness - options.baselineMeaningfulness) / 25) * 1.5,
        );
      }
    }

    const score = occSum + (hasLifeEvent ? 6.0 : 0) + maxMoodDev + maxMeaningDev;
    ranked.push({ date, score });
  }

  ranked.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 1e-6) return b.score - a.score;
    return b.date.localeCompare(a.date);
  });

  for (let i = 0; i < Math.min(limit, ranked.length); i += 1) {
    result.add(ranked[i]!.date);
  }

  return result;
}

/**
 * Splits a long essay paragraph into sentence units while keeping punctuation attached.
 */
function splitSentences(text: string): string[] {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const chunks: string[] = [];
  const paragraphs = normalized.split(/\n+/);
  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/(?<=[.!?]["')\]]*)\s+/);
    for (const part of parts) {
      const s = part.trim();
      if (s) chunks.push(s);
    }
  }
  return chunks.length > 0 ? chunks : [normalized];
}

/**
 * Hybrid Excerpting (`FR-WIKI-04`):
 * - `full` mode: always returns full verbatim bullet text.
 * - `focused` mode:
 *   - Keeps structured bullets (`bulletType !== 'main'`) OR any bullet `<= 350` chars verbatim.
 *   - Trims long `main` essays (`> 350` chars) to `±1–2` sentence windows around sentences
 *     matching `matchTerms` (merging overlapping windows, joining disjoint windows with ` ... `).
 *   - When no term matches inside a long `main` essay (e.g. Life Event date-window entry),
 *     keeps leading + concluding context capped around ~600 chars.
 */
export function buildHybridExcerpt(
  text: string,
  bulletType: BulletType,
  matchTerms: readonly string[],
  excerptMode: WikiExcerptMode,
): string {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return "";
  if (excerptMode === "full") return trimmed;
  if (bulletType !== "main" || trimmed.length <= WIKI_SHORT_BULLET_THRESHOLD) {
    return trimmed;
  }

  const sentences = splitSentences(trimmed);
  if (sentences.length <= 3) {
    return trimmed;
  }

  const cleanTerms = matchTerms.map((t) => t.trim()).filter((t) => t.length > 0);
  const matchedIndices: number[] = [];

  if (cleanTerms.length > 0) {
    sentences.forEach((sentence, idx) => {
      if (findSmartCaseMatches(sentence, cleanTerms).length > 0) {
        matchedIndices.push(idx);
      }
    });
  }

  if (matchedIndices.length === 0) {
    // Fallback for long date-window Life Event essays without direct term hits:
    // take leading sentences + concluding sentence up to ~600 chars.
    const leading: string[] = [];
    let len = 0;
    for (let i = 0; i < sentences.length; i += 1) {
      const s = sentences[i]!;
      if (leading.length > 0 && len + s.length > 460) break;
      leading.push(s);
      len += s.length + 1;
    }
    const lastIdx = sentences.length - 1;
    if (leading.length < sentences.length && lastIdx >= leading.length) {
      const last = sentences[lastIdx]!;
      if (len + last.length <= 640) {
        return `${leading.join(" ")} ... ${last}`;
      }
      return `${leading.join(" ")} ...`;
    }
    return leading.join(" ");
  }

  // Use ±2 sentence radius if there's only 1–2 short hits, otherwise ±1 to stay concise
  const radius =
    matchedIndices.length <= 2 && trimmed.length < 1800 ? 2 : 1;

  const ranges: Array<[number, number]> = matchedIndices.map((idx) => [
    Math.max(0, idx - radius),
    Math.min(sentences.length - 1, idx + radius),
  ]);

  // Merge overlapping or adjacent ranges
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const prev = merged[merged.length - 1];
    if (!prev || start > prev[1] + 1) {
      merged.push([start, end]);
    } else {
      prev[1] = Math.max(prev[1], end);
    }
  }

  const segments = merged.map(([start, end]) =>
    sentences.slice(start, end + 1).join(" "),
  );

  let out = segments.join(" ... ");
  if (merged[0]![0] > 0) {
    out = `... ${out}`;
  }
  if (merged[merged.length - 1]![1] < sentences.length - 1) {
    out = `${out} ...`;
  }
  return out;
}

/**
 * Formats a single packed evidence line per DESIGN Section 3.4.1:
 * `[2026-12-13 | Main Thought | mood: meh (3.1) | 4×] <excerpt>`
 * (omits `| N×` when `occurrenceCount` is null).
 */
export function formatEvidenceLine(
  bullet: EvidenceBulletCandidate,
  excerpt: string,
): string {
  const typeLabel = BULLET_TYPE_LABELS[bullet.bulletType] ?? bullet.bulletType;
  const moodStr = `${bullet.moodName} (${bullet.moodValue.toFixed(1)})`;
  const parts = [bullet.entryDate, typeLabel, `mood: ${moodStr}`];
  if (bullet.occurrenceCount !== null && bullet.occurrenceCount > 0) {
    parts.push(`${bullet.occurrenceCount}×`);
  }
  const cleanExcerpt = excerpt.replace(/\s*\n+\s*/g, " ").trim();
  return `[${parts.join(" | ")}] ${cleanExcerpt}`;
}

export interface BuildWikiPromptInput {
  targetType: WikiTargetType;
  title: string;
  entityType: EntityType | null;
  category: LifeEventCategory | null;
  aliases?: string[];
  notesOrSummary?: string;
  eventDateSpan?: { startDate: string; endDate: string | null } | null;
  mode: "full" | "incremental";
  existingBodyMd: string;
  existingInfo?: WikiCustomFact[];
  lastDraftedAt: string | null;
  letAiDecide: boolean;
  templateSections: string[];
  customHeadings: string[];
  customInstructions: string;
  headerStats: WikiPromptRelayHeaderStats;
  coOccurringNames: string[];
  evidenceLines: string[];
  totalAvailableBullets: number;
  excerptMode: WikiExcerptMode;
}

export function buildWikiPromptText(input: BuildWikiPromptInput): {
  promptText: string;
  estimatedTokens: number;
} {
  const kindLabel =
    input.targetType === "entity"
      ? `Entity (${input.entityType ? ENTITY_TYPE_LABELS[input.entityType] : "Entity"})`
      : `Life Event (${input.category ? LIFE_EVENT_CATEGORY_LABELS[input.category] : "Event"})`;

  const lines: string[] = [];

  if (input.mode === "incremental") {
    lines.push(
      `You are updating an existing personal Wikipedia-style wiki article in DeuxCer for **${input.title}** (${kindLabel}).`,
    );
    lines.push(
      "Integrate the newly logged journal evidence below into the existing article while preserving the user's manual edits, structure, voice, and existing citations.",
    );
  } else {
    lines.push(
      `You are drafting a personal Wikipedia-style wiki article in DeuxCer for **${input.title}** (${kindLabel}) based solely on the user's private journal excerpts below.`,
    );
  }

  lines.push("");
  lines.push("## Output Format & Authoring Rules");
  lines.push(
    "- **Hybrid Two-Part Format (No Preamble/Postscript):** Output EXACTLY two parts in order:",
  );
  lines.push(
    "  1. A small ` ```json ` fenced array block at the very top containing 3–8 concise real-world Infobox `Info` facts (NO journal statistics, NO `[[Wiki-Links]]`, NO Markdown links, and NO `[YYYY-MM-DD]` date citations — plain text values only):",
  );
  lines.push("```json");
  lines.push(
    JSON.stringify(
      [
        { label: "Role", value: "Short factual value" },
        { label: "Location", value: "Short factual value" },
      ],
      null,
      2,
    ),
  );
  lines.push("```");
  lines.push(
    "  2. Immediately below the closing ```` ``` ```` fence, write the **full, unescaped Markdown** article body directly (do NOT wrap the article inside JSON and do NOT include an `# H1` page title heading).",
  );
  lines.push(
    "- **Thorough Wikipedia-Length Depth:** Write a rich, comprehensive, well-structured article that captures all meaningful details, dates, people, milestones, quotes, and context supported by the supplied evidence—do NOT over-condense.",
  );
  lines.push(
    "- **Mandatory Lead Paragraph:** Always begin the Markdown article with a concise 2–4 sentence Wikipedia-style lead paragraph summarizing who/what this subject is and its real-world significance.",
  );
  lines.push(
    "- **Authentic Real-World Tone (No Meta-Stats):** Write as an authentic real-world encyclopedia article. NEVER mention journal analytics or tracking meta-information—such as mention counts, active day counts, average mood, mood lift, meaningfulness percentages, or journaling statistics—in the article body or `Info` array. The Aggregate Context Header below is strictly for your background context.",
  );

  if (input.letAiDecide) {
    lines.push(
      "- **Sections:** After the mandatory Lead Paragraph, choose clear, natural `##` (H2) and optional `###` (H3) section headings that best fit the available evidence.",
    );
  } else {
    const requestedSections = [
      ...input.templateSections.map((s) => s.trim()).filter(Boolean),
      ...input.customHeadings.map((s) => s.trim()).filter(Boolean),
    ];
    if (requestedSections.length > 0) {
      lines.push(
        `- **Requested Sections (use as \`##\` headings after the Lead Paragraph in this exact order; omit a section only if zero evidence supports it):** ${requestedSections.join(" · ")}`,
      );
    } else {
      lines.push(
        "- **Sections:** After the mandatory Lead Paragraph, organize the remaining content with clear `##` headings.",
      );
    }
  }

  lines.push(
    "- **Wiki-Links (No Backticks):** Reference other known people, places, organizations, products, or curated life events using plain `[[Canonical Name]]` syntax directly in prose (NEVER wrap `[[Name]]` in backticks or inline code). You may also use a subject's own name or alias naturally; the reader handles styling. Use `[[Canonical Name]]` links in the Markdown article body ONLY — NEVER include `[[Wiki-Links]]`, Markdown links, or `[YYYY-MM-DD]` citations inside the top `Info` JSON array (keep all `Info` values plain text).",
  );
  lines.push(
    "- **Date Citations (Wikipedia Style — Tight, Post-Punctuation, No Backticks):** Place `[YYYY-MM-DD]` citations **immediately after** sentence punctuation with **no spaces between consecutive citations** and **never inside backticks**: e.g. `...at APEC Schools.[2024-08-20][2024-11-06]` — NEVER `[2024-08-20, 2024-11-06]`, NEVER `[2024-08-20] [2024-11-06]`, and NEVER `` `[2024-08-20]` ``.",
  );
  lines.push(
    "- **Rich Text Formatting:** Make fuller use of supported rich-text features where natural: use blockquotes (`> ...`) for memorable quotes or reflections, callouts (`> [!NOTE] ...`) for notable takeaways, bold/italic emphasis, and concise bullet or numbered lists.",
  );
  lines.push(
    "- **Unsupported Syntax Forbidden:** Do NOT use unsupported Markdown features: NO tables (`| col |`), NO raw HTML tags, NO footnotes (`[^1]`), NO image embeds, and NO fenced code blocks for prose.",
  );
  lines.push(
    "- **Truthfulness:** Rely strictly on the supplied facts and journal excerpts; do not invent dates, names, or events.",
  );

  // Compact Aggregate Context Header
  lines.push("");
  lines.push("## Aggregate Context Header");
  const stats = input.headerStats;
  lines.push(`- Subject: ${input.title} (${kindLabel})`);
  if (input.aliases && input.aliases.length > 0) {
    lines.push(`- Aliases: ${input.aliases.join(", ")}`);
  }
  if (input.eventDateSpan) {
    const span = input.eventDateSpan.endDate
      ? `${input.eventDateSpan.startDate} to ${input.eventDateSpan.endDate}`
      : input.eventDateSpan.startDate;
    lines.push(`- Event Date Span: ${span}`);
  }
  if (input.notesOrSummary && input.notesOrSummary.trim()) {
    lines.push(`- User Notes / Summary: ${input.notesOrSummary.trim()}`);
  }
  const seenSpan =
    stats.firstSeen && stats.lastSeen
      ? `${stats.firstSeen} → ${stats.lastSeen}`
      : "N/A";
  const moodPart =
    stats.avgMood !== null
      ? `${stats.avgMood.toFixed(2)}/5${stats.moodLift !== null ? ` (${stats.moodLift >= 0 ? "+" : ""}${stats.moodLift.toFixed(2)} vs baseline)` : ""}`
      : "N/A";
  const meaningPart =
    stats.avgMeaningfulness !== null
      ? `${stats.avgMeaningfulness.toFixed(1)}%`
      : "N/A";
  lines.push(
    `- Lifetime Stats: ${stats.totalMentions} mentions across ${stats.dayCount} active day(s) · Span: ${seenSpan} · Avg Mood: ${moodPart} · Meaningfulness: ${meaningPart}`,
  );
  if (stats.topActivities.length > 0) {
    lines.push(`- Top Co-occurring Activities: ${stats.topActivities.join(", ")}`);
  }
  if (input.coOccurringNames.length > 0) {
    lines.push(
      `- Known Co-occurring Names (write directly in prose without backticks): ${input.coOccurringNames.map((n) => `[[${n}]]`).join(", ")}`,
    );
  }

  if (input.mode === "incremental" && (input.existingBodyMd.trim() || (input.existingInfo && input.existingInfo.length > 0))) {
    lines.push("");
    lines.push(
      `## Existing Wiki Article & Info (last drafted: ${input.lastDraftedAt ?? "unknown"})`,
    );
    lines.push("```json");
    lines.push(JSON.stringify(input.existingInfo ?? [], null, 2));
    lines.push("```");
    lines.push("");
    lines.push(input.existingBodyMd.trim());
  }

  lines.push("");
  const excerptLabel =
    input.excerptMode === "focused" ? "Focused Excerpts" : "Full Bullets";
  lines.push(
    input.mode === "incremental"
      ? `## New Journal Evidence Since Last Draft (${input.evidenceLines.length} of ${input.totalAvailableBullets} new mentions · ${excerptLabel})`
      : `## Chronological Journal Evidence (${input.evidenceLines.length} of ${input.totalAvailableBullets} available mentions · ${excerptLabel})`,
  );

  if (input.evidenceLines.length === 0) {
    lines.push("(No matching journal excerpts found for the selected filters.)");
  } else {
    for (const line of input.evidenceLines) {
      lines.push(line);
    }
  }

  const trimmedInstructions = (input.customInstructions ?? "").trim();
  if (trimmedInstructions) {
    lines.push("");
    lines.push("## Custom Instructions");
    lines.push(trimmedInstructions);
  }

  const promptText = lines.join("\n");
  return {
    promptText,
    estimatedTokens: estimateTokens(promptText),
  };
}

export { WIKI_DEFAULT_BULLET_CAP };
