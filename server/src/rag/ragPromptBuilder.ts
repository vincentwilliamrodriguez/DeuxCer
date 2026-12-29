import type { DatabaseSync } from "node:sqlite";
import {
  RAG_DEFAULT_BULLET_CAP,
  RAG_DEFAULT_FULL_DAY_LIMIT,
} from "../../../shared/constants.js";
import { computeAdjustedEntryMood } from "../../../shared/moodMath.js";
import type {
  MoodMode,
  RagEvidenceItem,
  RagPromptGenerateResponse,
  RagRetrievalPlan,
  RagStatsSnapshot,
  WikiExcerptMode,
} from "../../../shared/types.js";
import { estimateTokens } from "../wiki/wikiLinks.js";
import {
  buildHybridExcerpt,
  formatEvidenceLine,
  selectFullTextDates,
  selectStratifiedEvidence,
} from "../wiki/wikiPromptRelay.js";
import type {
  LoadedWikiContextPage,
  RagRetrievalResult,
  RetrievedBulletCandidate,
} from "./ragRetriever.js";

/**
 * Computes a compact aggregate quantitative Stats Snapshot over the given
 * `scopeDates` (or all journal entries if `scopeDates` is empty) so external
 * LLMs can answer quantitative questions accurately alongside qualitative text.
 */
export function computeRagStatsSnapshot(
  db: DatabaseSync,
  scopeDates: readonly string[],
  moodMode: MoodMode,
  scopeLabel: string,
): RagStatsSnapshot | null {
  const uniqueDates = [...new Set(scopeDates)].sort();
  const hasDateFilter = uniqueDates.length > 0;
  const datePlaceholders = uniqueDates.map(() => "?").join(",");
  const whereClause = hasDateFilter
    ? `WHERE je.entry_date IN (${datePlaceholders})`
    : "";

  const entryRows = db
    .prepare(
      `SELECT je.id, je.entry_date, je.is_main_journal, je.word_count,
              m.score AS mood_score,
              COALESCE((
                SELECT SUM(a.mood_offset)
                FROM journal_activities ja
                JOIN activities a ON a.id = ja.activity_id
                WHERE ja.journal_id = je.id
              ), 0.0) AS offset_sum,
              (
                SELECT em.value
                FROM entry_metrics em
                WHERE em.journal_id = je.id AND em.metric_slug = 'meaningfulness'
                LIMIT 1
              ) AS meaningfulness
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       ${whereClause}
       ORDER BY je.entry_date ASC`,
    )
    .all(...(hasDateFilter ? uniqueDates : [])) as Array<{
    id: number;
    entry_date: string;
    is_main_journal: number;
    word_count: number | null;
    mood_score: number;
    offset_sum: number;
    meaningfulness: number | null;
  }>;

  if (entryRows.length === 0) return null;

  const dayMoodBuckets = new Map<string, number[]>();
  const entryMoodById = new Map<number, number>();
  const meaningValues: number[] = [];
  const wordValues: number[] = [];
  let minDate: string | null = null;
  let maxDate: string | null = null;

  for (const row of entryRows) {
    const mVal =
      moodMode === "adjusted"
        ? computeAdjustedEntryMood(Number(row.mood_score), [Number(row.offset_sum)])
        : Number(row.mood_score);
    entryMoodById.set(Number(row.id), mVal);
    const list = dayMoodBuckets.get(row.entry_date);
    if (list) list.push(mVal);
    else dayMoodBuckets.set(row.entry_date, [mVal]);

    if (row.meaningfulness !== null && row.meaningfulness !== undefined) {
      meaningValues.push(Number(row.meaningfulness));
    }
    if (
      Number(row.is_main_journal) === 1 &&
      row.word_count !== null &&
      row.word_count !== undefined &&
      Number(row.word_count) > 0
    ) {
      wordValues.push(Number(row.word_count));
    }
    if (!minDate || row.entry_date < minDate) minDate = row.entry_date;
    if (!maxDate || row.entry_date > maxDate) maxDate = row.entry_date;
  }

  const dailyMeans = [...dayMoodBuckets.values()].map(
    (vals) => vals.reduce((a, b) => a + b, 0) / vals.length,
  );
  const avgMood =
    dailyMeans.length > 0
      ? Math.round(
          (dailyMeans.reduce((a, b) => a + b, 0) / dailyMeans.length) * 100,
        ) / 100
      : null;

  const avgMeaningfulness =
    meaningValues.length > 0
      ? Math.round(
          (meaningValues.reduce((a, b) => a + b, 0) / meaningValues.length) *
            10,
        ) / 10
      : null;

  const avgWordCount =
    wordValues.length > 0
      ? Math.round(
          wordValues.reduce((a, b) => a + b, 0) / wordValues.length,
        )
      : null;

  // Scale averages in scope
  const scaleRows = db
    .prepare(
      `SELECT s.name, AVG(js.value) AS avg_val, MAX(js.max_value) AS max_val,
              MAX(js.unit) AS unit, COUNT(*) AS cnt
       FROM journal_scales js
       JOIN scales s ON s.id = js.scale_id
       JOIN journal_entries je ON je.id = js.journal_id
       ${whereClause}
       GROUP BY s.id
       ORDER BY COUNT(*) DESC, s.name ASC`,
    )
    .all(...(hasDateFilter ? uniqueDates : [])) as Array<{
    name: string;
    avg_val: number;
    max_val: number;
    unit: string;
    cnt: number;
  }>;

  const scales = scaleRows.map((r) => ({
    name: r.name,
    avgValue: Math.round(Number(r.avg_val) * 100) / 100,
    maxValue: Number(r.max_val),
    unit: r.unit ?? "",
    count: Number(r.cnt),
  }));

  // Activity mood lifts in scope
  const actRows = db
    .prepare(
      `SELECT a.name, ja.journal_id
       FROM journal_activities ja
       JOIN activities a ON a.id = ja.activity_id
       JOIN journal_entries je ON je.id = ja.journal_id
       ${whereClause}`,
    )
    .all(...(hasDateFilter ? uniqueDates : [])) as Array<{
    name: string;
    journal_id: number;
  }>;

  const allEntryIds = [...entryMoodById.keys()];
  const totalMoodSum = allEntryIds.reduce(
    (acc, id) => acc + (entryMoodById.get(id) ?? 0),
    0,
  );
  const totalEntryCount = allEntryIds.length;

  const byAct = new Map<string, Set<number>>();
  for (const r of actRows) {
    let set = byAct.get(r.name);
    if (!set) {
      set = new Set();
      byAct.set(r.name, set);
    }
    set.add(Number(r.journal_id));
  }

  const minActCount = totalEntryCount >= 8 ? 2 : 1;
  const lifts: Array<{
    name: string;
    count: number;
    avgMood: number;
    lift: number;
  }> = [];

  for (const [name, ids] of byAct.entries()) {
    const cnt = ids.size;
    if (cnt < minActCount || cnt >= totalEntryCount) continue;
    let withSum = 0;
    for (const id of ids) withSum += entryMoodById.get(id) ?? 0;
    const avgWith = withSum / cnt;
    const avgWithout = (totalMoodSum - withSum) / (totalEntryCount - cnt);
    const lift = avgWith - avgWithout;
    lifts.push({
      name,
      count: cnt,
      avgMood: Math.round(avgWith * 100) / 100,
      lift: Math.round(lift * 100) / 100,
    });
  }

  lifts.sort((a, b) => Math.abs(b.lift) - Math.abs(a.lift) || b.count - a.count);

  return {
    scopeLabel,
    entryCount: entryRows.length,
    dayCount: dayMoodBuckets.size,
    dateFrom: minDate,
    dateTo: maxDate,
    avgMood,
    moodMode,
    avgMeaningfulness,
    avgWordCount,
    scales,
    topActivityLifts: lifts.slice(0, 5),
  };
}

export interface BuildRagPromptOptions {
  question: string;
  plan: RagRetrievalPlan;
  retrieval: RagRetrievalResult;
  statsSnapshot: RagStatsSnapshot | null;
  wikiFirstCompression: boolean;
  maxBullets?: number;
  includeAll?: boolean;
  excerptMode?: WikiExcerptMode;
  fullDayLimit?: number;
  pinnedDates?: string[];
}

function formatWikiContextBlock(pages: readonly LoadedWikiContextPage[]): string[] {
  if (pages.length === 0) return [];
  const lines: string[] = [];
  lines.push("## Personal Wiki Context (Compressed Long-Term Memory)");
  for (const page of pages) {
    lines.push(`### ${page.title} (${page.targetType === "life_event" ? "Life Event" : "Entity"} Wiki)`);
    if (page.customFacts.length > 0) {
      const factStr = page.customFacts
        .map((f) => `${f.label}: ${f.value}`)
        .join(" · ");
      lines.push(`Info: ${factStr}`);
    }
    if (page.bodyMd) {
      lines.push(page.bodyMd);
    } else {
      lines.push("(Wiki page created, no article body written yet.)");
    }
    lines.push("");
  }
  return lines;
}

function formatStatsSnapshotBlock(stats: RagStatsSnapshot | null): string[] {
  if (!stats) return [];
  const lines: string[] = [];
  lines.push("## Stats Snapshot");
  const rangeStr =
    stats.dateFrom && stats.dateTo
      ? `${stats.dateFrom} → ${stats.dateTo}`
      : "N/A";
  const parts: string[] = [
    `Scope: ${stats.scopeLabel} (${stats.entryCount} entries across ${stats.dayCount} days, ${rangeStr})`,
  ];
  if (stats.avgMood !== null) {
    parts.push(
      `Avg Mood (${stats.moodMode === "adjusted" ? "Adjusted" : "Raw"}): ${stats.avgMood.toFixed(2)} / 5`,
    );
  }
  if (stats.avgMeaningfulness !== null) {
    parts.push(`Avg Meaningfulness: ${stats.avgMeaningfulness.toFixed(1)}%`);
  }
  if (stats.avgWordCount !== null) {
    parts.push(`Avg Main Journal Word Count: ${stats.avgWordCount} words`);
  }
  lines.push(`- ${parts.join(" | ")}`);

  if (stats.scales.length > 0) {
    const scaleStr = stats.scales
      .map(
        (s) =>
          `${s.name}: ${s.avgValue}/${s.maxValue}${s.unit ? ` ${s.unit}` : ""} (n=${s.count})`,
      )
      .join(" · ");
    lines.push(`- Scales: ${scaleStr}`);
  }

  if (stats.topActivityLifts.length > 0) {
    const liftStr = stats.topActivityLifts
      .map(
        (a) =>
          `${a.name} (${a.lift >= 0 ? "+" : ""}${a.lift.toFixed(2)}, avg ${a.avgMood.toFixed(2)}, n=${a.count})`,
      )
      .join(" · ");
    lines.push(`- Notable Activity Mood Lifts: ${liftStr}`);
  }

  lines.push("");
  return lines;
}

/**
 * Packs retrieved RAG evidence using `wikiPromptRelay.ts` stratified selection,
 * full-day expansion, and hybrid excerpting, returning both the copy-ready prompt
 * and structured `evidenceItems[]` for the interactive Glass-Box preview.
 */
export function buildRagPromptResponse(
  options: BuildRagPromptOptions,
): RagPromptGenerateResponse {
  const { retrieval, plan, question } = options;
  const excerptMode: WikiExcerptMode =
    options.excerptMode === "full" ? "full" : "focused";
  const maxBullets =
    options.maxBullets !== undefined && options.maxBullets > 0
      ? Math.floor(options.maxBullets)
      : RAG_DEFAULT_BULLET_CAP;
  const includeAll =
    options.includeAll !== undefined
      ? Boolean(options.includeAll)
      : options.maxBullets === undefined;
  const fullDayLimit =
    options.fullDayLimit !== undefined && options.fullDayLimit >= 0
      ? Math.floor(options.fullDayLimit)
      : RAG_DEFAULT_FULL_DAY_LIMIT;
  const pinnedDates = (options.pinnedDates ?? [])
    .map((d) => d.trim())
    .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d));
  const pinnedSet = new Set(pinnedDates);

  // Reuse wikiPromptRelay stratified chronological evidence selector
  const { selected } = selectStratifiedEvidence(retrieval.candidates, {
    targetType: "entity",
    maxBullets,
    includeAll,
    pinnedDates,
    baselineMood: retrieval.baselineMood,
    baselineMeaningfulness: retrieval.baselineMeaningfulness,
  });

  const selectedTyped = selected as RetrievedBulletCandidate[];

  // Reuse wikiPromptRelay full-day expansion selector
  const fullTextDates =
    excerptMode === "focused"
      ? selectFullTextDates(selectedTyped, {
          fullDayLimit,
          pinnedDates,
          baselineMood: retrieval.baselineMood,
          baselineMeaningfulness: retrieval.baselineMeaningfulness,
        })
      : new Set<string>(selectedTyped.map((b) => b.entryDate));

  const evidenceItems: RagEvidenceItem[] = [];
  const evidenceLines: string[] = [];
  let crossRefBulletsCount = 0;

  for (const cand of selectedTyped) {
    const isFullDay =
      excerptMode === "full" || fullTextDates.has(cand.entryDate);
    const effectiveMode: WikiExcerptMode = isFullDay ? "full" : "focused";
    const excerpt = buildHybridExcerpt(
      cand.text,
      cand.bulletType,
      retrieval.matchTerms,
      effectiveMode,
    );

    // Always format with the authentic DB entity occurrence count (never the internal RRF salience weight)
    const displayCandidate = {
      ...cand,
      occurrenceCount: cand.matchReasons.includes("entity")
        ? cand.realOccurrenceCount
        : null,
    };
    let line = formatEvidenceLine(displayCandidate, excerpt);
    if (cand.crossRefNote) {
      crossRefBulletsCount += 1;
      line = line.replace(/^\[/, `[${cand.crossRefNote} | `);
    }

    evidenceLines.push(line);
    evidenceItems.push({
      bulletId: cand.bulletId,
      journalId: cand.journalId,
      entryDate: cand.entryDate,
      entryTime: cand.entryTime,
      bulletType: cand.bulletType,
      moodName: cand.moodName,
      moodValue: Math.round(cand.moodValue * 100) / 100,
      excerpt,
      isFullDayExpanded: isFullDay,
      isPinnedDate: pinnedSet.has(cand.entryDate),
      matchReasons: [...cand.matchReasons],
      crossRefNote: cand.crossRefNote,
      score: Math.round(cand.rrfScore * 10000) / 10000,
    });
  }

  // Assemble clean, structured prompt for external web LLMs / local models
  const lines: string[] = [];
  lines.push(
    "You are having a genuine, direct conversation with the author of these private Daylio journals. Use the Personal Wiki memory, stats, and journal entries below to answer their question thoughtfully.",
  );
  lines.push("");
  lines.push("## Answering Guidelines");
  lines.push(
    "- **Be genuine and human:** Speak directly to the author like a thoughtful, down-to-earth friend who read their journals—warm, natural, and honest. Do NOT write like an objective Wikipedia article, clinical summary, or textbook.",
  );
  lines.push(
    "- **Keep it clear and simple:** Use plain, everyday vocabulary and natural sentences that sound like how a real person actually talks.",
  );
  lines.push(
    "- **Use meta information as background evidence:** Stats (like average mood, mood lift, meaningfulness percentages, word counts, and mention counts) are there to inform your understanding—do not mention them heavily. Only bring up specific numbers when the user directly asks for them or when a number genuinely helps clarify a point.",
  );
  lines.push(
    "- **Limit date references:** Do not pepper your reply with dates after every sentence. Mention a date sparingly only when knowing the exact date truly matters.",
  );
  lines.push(
    "- **Stay honest and grounded:** Base everything on the provided Wiki context, stats, and journal evidence. Do not invent events, people, or details, and simply mention if something isn't covered.",
  );
  lines.push(
    "- **No rigid structure on follow-ups:** When answering follow-up questions, do NOT repeat or lock into whatever structure, headings, or formatting you used in earlier answers—just reply naturally in whatever way best fits the follow-up.",
  );
  lines.push("");

  lines.push("## Question");
  lines.push(question.trim() || "(Summarize the retrieved journal context below.)");
  lines.push("");

  // Active Retrieval Plan summary
  const planNotes: string[] = [
    `Mode: ${retrieval.retrievalMode === "hybrid" ? "Hybrid (FTS5 + Semantic RRF)" : "FTS5 Keyword + Entities"}`,
  ];
  if (plan.keywords.length > 0) {
    planNotes.push(`Keywords: ${plan.keywords.join(", ")}`);
  }
  if (plan.dateRanges.length > 0) {
    planNotes.push(
      `Dates: ${plan.dateRanges.map((r) => `${r.from}..${r.to}`).join(", ")}`,
    );
  }
  lines.push(`<!-- Retrieval Scope: ${planNotes.join(" | ")} -->`);
  lines.push("");

  // Stats Snapshot (toggleable)
  lines.push(...formatStatsSnapshotBlock(options.statsSnapshot));

  // Wiki-First Compression: emit selected Wiki pages first when enabled
  if (options.wikiFirstCompression && retrieval.wikiPages.length > 0) {
    lines.push(...formatWikiContextBlock(retrieval.wikiPages));
  }

  // Journal Evidence
  lines.push(
    `## Retrieved Journal Evidence (${evidenceLines.length} of ${retrieval.candidates.length} matched bullets · ${excerptMode === "full" ? "Full Bullets" : `Focused Excerpts, ${fullTextDates.size} Full Day${fullTextDates.size === 1 ? "" : "s"}`})`,
  );
  if (evidenceLines.length === 0) {
    lines.push(
      "(No journal bullets matched the current Retrieval Plan filters.)",
    );
  } else {
    lines.push(...evidenceLines);
  }

  // If Wiki-First Compression is toggled OFF, still include selected Wiki pages after raw evidence
  if (!options.wikiFirstCompression && retrieval.wikiPages.length > 0) {
    lines.push("");
    lines.push(...formatWikiContextBlock(retrieval.wikiPages));
  }

  const promptText = lines.join("\n").trim() + "\n";
  const estimatedTokens = estimateTokens(promptText);

  return {
    promptText,
    estimatedTokens,
    includedBulletsCount: evidenceItems.length,
    totalAvailableBullets: retrieval.candidates.length,
    includedWikiPagesCount: retrieval.wikiPages.length,
    fullDaysCount: fullTextDates.size,
    crossRefBulletsCount,
    statsSnapshot: options.statsSnapshot,
    evidenceItems,
    excludedCount: retrieval.excludedCount,
    retrievalMode: retrieval.retrievalMode,
  };
}
