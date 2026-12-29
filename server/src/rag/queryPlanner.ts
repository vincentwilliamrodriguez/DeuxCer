import { findSmartCaseMatches } from "../../../shared/smartMatch.js";
import type {
  EntityType,
  LifeEventCategory,
  RagDateRange,
  RagOllamaConfig,
  RagOllamaExpandResponse,
  RagOllamaTestResponse,
  RagPlanEntityChip,
  RagPlanLifeEventChip,
  RagPlanWikiPageChip,
  RagRetrievalPlan,
  WikiTargetType,
} from "../../../shared/types.js";

export interface PlannerEntityCandidate extends RagPlanEntityChip {
  aliases: string[];
}

export interface PlannerLifeEventCandidate extends RagPlanLifeEventChip {
  aliases: string[];
}

export interface PlannerCatalog {
  entities: PlannerEntityCandidate[];
  lifeEvents: PlannerLifeEventCandidate[];
  wikiPages: RagPlanWikiPageChip[];
  moodNames: string[];
}

export interface SemanticWikiSuggestion {
  wikiPageId: number;
  similarity: number;
}

export interface DeterministicPlanResult {
  plan: RagRetrievalPlan;
  resolvedEntities: RagPlanEntityChip[];
  resolvedLifeEvents: RagPlanLifeEventChip[];
  resolvedWikiPages: RagPlanWikiPageChip[];
  suggestedWikiPages: RagPlanWikiPageChip[];
}

const MONTH_MAP: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const MONTH_RE_PART =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan\\.?|Feb\\.?|Mar\\.?|Apr\\.?|Jun\\.?|Jul\\.?|Aug\\.?|Sep\\.?|Sept\\.?|Oct\\.?|Nov\\.?|Dec\\.?)";

const STOPWORDS = new Set([
  "a",
  "about",
  "after",
  "all",
  "also",
  "am",
  "an",
  "analyze",
  "analysis",
  "and",
  "any",
  "are",
  "around",
  "as",
  "at",
  "be",
  "because",
  "been",
  "before",
  "between",
  "both",
  "but",
  "by",
  "can",
  "compare",
  "could",
  "day",
  "days",
  "did",
  "do",
  "does",
  "doing",
  "done",
  "during",
  "each",
  "entries",
  "entry",
  "ever",
  "every",
  "explain",
  "feel",
  "feeling",
  "felt",
  "find",
  "for",
  "from",
  "get",
  "give",
  "go",
  "going",
  "had",
  "happen",
  "happened",
  "has",
  "have",
  "having",
  "he",
  "her",
  "here",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "journal",
  "journals",
  "just",
  "last",
  "like",
  "list",
  "made",
  "make",
  "many",
  "me",
  "month",
  "months",
  "more",
  "most",
  "much",
  "my",
  "myself",
  "no",
  "not",
  "notes",
  "now",
  "of",
  "off",
  "on",
  "one",
  "only",
  "or",
  "other",
  "our",
  "out",
  "over",
  "past",
  "pattern",
  "patterns",
  "really",
  "recent",
  "recently",
  "related",
  "remember",
  "said",
  "see",
  "she",
  "should",
  "show",
  "since",
  "so",
  "some",
  "summarize",
  "summary",
  "tell",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "thing",
  "things",
  "think",
  "this",
  "those",
  "through",
  "time",
  "times",
  "to",
  "today",
  "too",
  "trend",
  "trends",
  "up",
  "us",
  "very",
  "was",
  "we",
  "week",
  "weeks",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "why",
  "will",
  "with",
  "would",
  "write",
  "wrote",
  "year",
  "years",
  "you",
  "your",
  ...Object.keys(MONTH_MAP),
]);

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatUtcIso(dt: Date): string {
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function lastDayOfMonthIso(year: number, month: number): string {
  const dt = new Date(Date.UTC(year, month, 0));
  return formatUtcIso(dt);
}

function firstDayOfMonthIso(year: number, month: number): string {
  return `${String(year).padStart(4, "0")}-${pad2(month)}-01`;
}

function parseMonthNumber(raw: string): number | null {
  const key = raw.trim().toLowerCase().replace(/\.$/, "");
  return MONTH_MAP[key] ?? null;
}

function isValidIsoDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number.parseInt(m[1]!, 10);
  const mo = Number.parseInt(m[2]!, 10);
  const d = Number.parseInt(m[3]!, 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

function shiftDaysIso(anchorDate: Date, deltaDays: number): string {
  const utc = Date.UTC(
    anchorDate.getUTCFullYear(),
    anchorDate.getUTCMonth(),
    anchorDate.getUTCDate(),
  );
  return formatUtcIso(new Date(utc + deltaDays * 86_400_000));
}

function shiftMonthsIso(anchorDate: Date, deltaMonths: number): string {
  const dt = new Date(
    Date.UTC(
      anchorDate.getUTCFullYear(),
      anchorDate.getUTCMonth() + deltaMonths,
      anchorDate.getUTCDate(),
    ),
  );
  return formatUtcIso(dt);
}

function maskSpan(text: string, start: number, end: number): string {
  return `${text.slice(0, start)}${" ".repeat(end - start)}${text.slice(end)}`;
}

/**
 * Extracts normalized date ranges (`YYYY-MM-DD` -> `YYYY-MM-DD`) from
 * natural-language questions (e.g., "December 2025", "2024", "last 30 days",
 * "since Sep 2025", "Oct to Dec 2025", explicit ISO dates/ranges).
 */
export function extractDateRangesFromQuestion(
  question: string,
  now: Date = new Date(),
): RagDateRange[] {
  if (!question.trim()) return [];

  let work = question;
  const ranges: RagDateRange[] = [];
  const todayIso = formatUtcIso(now);

  const pushRange = (from: string, to: string, label?: string) => {
    if (!isValidIsoDate(from) || !isValidIsoDate(to)) return;
    const normFrom = from <= to ? from : to;
    const normTo = from <= to ? to : from;
    if (!ranges.some((r) => r.from === normFrom && r.to === normTo)) {
      ranges.push(label ? { from: normFrom, to: normTo, label } : { from: normFrom, to: normTo });
    }
  };

  // 1. Explicit ISO ranges: "2025-10-01 to 2025-12-31", "between 2025-01-01 and 2025-02-01"
  const isoRangeRe =
    /(?:(?:from|between)\s+)?(\d{4}-\d{2}-\d{2})\s*(?:to|through|until|and|–|—|-)\s*(\d{4}-\d{2}-\d{2})/gi;
  for (const m of [...work.matchAll(isoRangeRe)]) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    pushRange(m[1]!, m[2]!, m[0].trim());
    work = maskSpan(work, start, end);
  }

  // 2. "since <ISO>" / "since <Month> <Year>" / "since <Year>"
  const sinceIsoRe = /\bsince\s+(\d{4}-\d{2}-\d{2})\b/gi;
  for (const m of [...work.matchAll(sinceIsoRe)]) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    pushRange(m[1]!, todayIso, m[0].trim());
    work = maskSpan(work, start, end);
  }

  const sinceMonthYearRe = new RegExp(
    `\\bsince\\s+(${MONTH_RE_PART})\\s+(\\d{4})\\b`,
    "gi",
  );
  for (const m of [...work.matchAll(sinceMonthYearRe)]) {
    const mo = parseMonthNumber(m[1]!);
    const yr = Number.parseInt(m[2]!, 10);
    if (mo && yr >= 1900 && yr <= 2100) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      pushRange(firstDayOfMonthIso(yr, mo), todayIso, m[0].trim());
      work = maskSpan(work, start, end);
    }
  }

  const sinceYearRe = /\bsince\s+((?:19|20)\d{2})\b/gi;
  for (const m of [...work.matchAll(sinceYearRe)]) {
    const yr = Number.parseInt(m[1]!, 10);
    const start = m.index ?? 0;
    const end = start + m[0].length;
    pushRange(`${yr}-01-01`, todayIso, m[0].trim());
    work = maskSpan(work, start, end);
  }

  // 3. Single ISO dates: "2025-12-18"
  const singleIsoRe = /\b(\d{4}-\d{2}-\d{2})\b/g;
  for (const m of [...work.matchAll(singleIsoRe)]) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    pushRange(m[1]!, m[1]!, m[1]!);
    work = maskSpan(work, start, end);
  }

  // 4a. Month+Year to Month+Year range: "November 2025 to January 2026", "Oct 2025 - Dec 2025"
  const monthYearRangeRe = new RegExp(
    `\\b(?:(?:from|between)\\s+)?(${MONTH_RE_PART})\\s+((?:19|20)\\d{2})\\s*(?:to|through|until|and|-|–|—)\\s*(${MONTH_RE_PART})\\s+((?:19|20)\\d{2})\\b`,
    "gi",
  );
  for (const m of [...work.matchAll(monthYearRangeRe)]) {
    const mo1 = parseMonthNumber(m[1]!);
    const yr1 = Number.parseInt(m[2]!, 10);
    const mo2 = parseMonthNumber(m[3]!);
    const yr2 = Number.parseInt(m[4]!, 10);
    if (mo1 && mo2) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const startFirst = firstDayOfMonthIso(yr1, mo1);
      const startLast = lastDayOfMonthIso(yr1, mo1);
      const endFirst = firstDayOfMonthIso(yr2, mo2);
      const endLast = lastDayOfMonthIso(yr2, mo2);
      const from = startFirst <= endFirst ? startFirst : endFirst;
      const to = startLast >= endLast ? startLast : endLast;
      pushRange(from, to, m[0].trim());
      work = maskSpan(work, start, end);
    }
  }

  // 4b. Month-to-month range with shared year: "October to December 2025", "Oct–Dec 2025"
  const monthRangeRe = new RegExp(
    `\\b(${MONTH_RE_PART})\\s*(?:to|through|and|-|–|—)\\s*(${MONTH_RE_PART})\\s+((?:19|20)\\d{2})\\b`,
    "gi",
  );
  for (const m of [...work.matchAll(monthRangeRe)]) {
    const mo1 = parseMonthNumber(m[1]!);
    const mo2 = parseMonthNumber(m[2]!);
    const yr = Number.parseInt(m[3]!, 10);
    if (mo1 && mo2) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      pushRange(
        firstDayOfMonthIso(yr, Math.min(mo1, mo2)),
        lastDayOfMonthIso(yr, Math.max(mo1, mo2)),
        m[0].trim(),
      );
      work = maskSpan(work, start, end);
    }
  }

  // 5. Month + Day + Year (comma optional): "December 18, 2025" or "December 18 2025"
  const monthDayYearRe = new RegExp(
    `\\b(${MONTH_RE_PART})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*|\\s+)((?:19|20)\\d{2})\\b`,
    "gi",
  );
  for (const m of [...work.matchAll(monthDayYearRe)]) {
    const mo = parseMonthNumber(m[1]!);
    const day = Number.parseInt(m[2]!, 10);
    const yr = Number.parseInt(m[3]!, 10);
    if (mo && day >= 1 && day <= 31) {
      const iso = `${yr}-${pad2(mo)}-${pad2(day)}`;
      if (isValidIsoDate(iso)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        pushRange(iso, iso, m[0].trim());
        work = maskSpan(work, start, end);
      }
    }
  }

  // 6. Month + Year: "December 2025", "Sep 2025"
  const monthYearRe = new RegExp(
    `\\b(${MONTH_RE_PART})\\s+((?:19|20)\\d{2})\\b`,
    "gi",
  );
  for (const m of [...work.matchAll(monthYearRe)]) {
    const mo = parseMonthNumber(m[1]!);
    const yr = Number.parseInt(m[2]!, 10);
    if (mo) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      pushRange(
        firstDayOfMonthIso(yr, mo),
        lastDayOfMonthIso(yr, mo),
        m[0].trim(),
      );
      work = maskSpan(work, start, end);
    }
  }

  // 7. Relative durations: "last 30 days", "past 2 weeks", "last 3 months"
  const relNumRe =
    /\b(?:last|past)\s+(\d{1,3})\s+(day|days|week|weeks|month|months|year|years)\b/gi;
  for (const m of [...work.matchAll(relNumRe)]) {
    const count = Math.max(1, Number.parseInt(m[1]!, 10));
    const unit = m[2]!.toLowerCase();
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (unit.startsWith("day")) {
      pushRange(shiftDaysIso(now, -(count - 1)), todayIso, m[0].trim());
    } else if (unit.startsWith("week")) {
      pushRange(shiftDaysIso(now, -(count * 7 - 1)), todayIso, m[0].trim());
    } else if (unit.startsWith("month")) {
      pushRange(shiftMonthsIso(now, -count), todayIso, m[0].trim());
    } else if (unit.startsWith("year")) {
      pushRange(shiftMonthsIso(now, -count * 12), todayIso, m[0].trim());
    }
    work = maskSpan(work, start, end);
  }

  // 8. Named relative periods: "this month", "last month", "this year", "last year"
  const relNamedRe = /\b(this|last)\s+(month|year)\b/gi;
  for (const m of [...work.matchAll(relNamedRe)]) {
    const which = m[1]!.toLowerCase();
    const unit = m[2]!.toLowerCase();
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const curY = now.getUTCFullYear();
    const curM = now.getUTCMonth() + 1;
    if (unit === "month") {
      if (which === "this") {
        pushRange(firstDayOfMonthIso(curY, curM), todayIso, m[0].trim());
      } else {
        const prevM = curM === 1 ? 12 : curM - 1;
        const prevY = curM === 1 ? curY - 1 : curY;
        pushRange(
          firstDayOfMonthIso(prevY, prevM),
          lastDayOfMonthIso(prevY, prevM),
          m[0].trim(),
        );
      }
    } else if (unit === "year") {
      if (which === "this") {
        pushRange(`${curY}-01-01`, todayIso, m[0].trim());
      } else {
        pushRange(`${curY - 1}-01-01`, `${curY - 1}-12-31`, m[0].trim());
      }
    }
    work = maskSpan(work, start, end);
  }

  // 9. Standalone 4-digit year: "2024", "2025"
  const yearOnlyRe = /\b((?:19|20)\d{2})\b/g;
  for (const m of [...work.matchAll(yearOnlyRe)]) {
    const yr = Number.parseInt(m[1]!, 10);
    const start = m.index ?? 0;
    const end = start + m[0].length;
    pushRange(`${yr}-01-01`, `${yr}-12-31`, String(yr));
    work = maskSpan(work, start, end);
  }

  ranges.sort((a, b) => a.from.localeCompare(b.from));
  return ranges;
}

/**
 * Extracts quoted phrases and meaningful non-stopword keywords for SQLite FTS5 search.
 */
export function extractKeywordsFromQuestion(
  question: string,
  excludeTerms: readonly string[] = [],
): string[] {
  if (!question.trim()) return [];

  const excludeNorm = new Set(
    excludeTerms
      .flatMap((t) => [t.trim().toLowerCase(), ...t.toLowerCase().split(/[^a-z0-9]+/)])
      .filter((t) => t.length >= 2),
  );

  const keywords: string[] = [];
  const seen = new Set<string>();

  const pushKw = (raw: string) => {
    const cleaned = raw.trim().replace(/^['".,!?;:()]+|['".,!?;:()]+$/g, "");
    if (!cleaned || cleaned.length < 2) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    keywords.push(cleaned);
  };

  // 1. Preserve quoted phrases verbatim
  let remainder = question;
  const quoteRe = /"([^"]{2,80})"/g;
  for (const m of [...question.matchAll(quoteRe)]) {
    pushKw(m[1]!);
    const idx = m.index ?? 0;
    remainder = maskSpan(remainder, idx, idx + m[0].length);
  }

  // Strip ISO dates, standalone 4-digit years, and ordinal day tokens (e.g. "18th") before tokenizing
  remainder = remainder
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, " ");

  const tokens = remainder.split(/[^A-Za-z0-9'-]+/);
  for (const rawTok of tokens) {
    const tok = rawTok.replace(/^['-]+|['-]+$/g, "");
    if (tok.length < 2) continue;
    if (/^\d+$/.test(tok)) continue;
    const lower = tok.toLowerCase();
    if (STOPWORDS.has(lower)) continue;
    if (excludeNorm.has(lower)) continue;
    pushKw(tok);
    if (keywords.length >= 12) break;
  }

  return keywords;
}

/**
 * Instant deterministic Glass-Box Retrieval Planner (`< 15 ms`, zero LLM calls).
 * Parses keywords, smart-case Entity/Alias/Life Event/Wiki matches, and
 * natural-language date ranges into an editable plan.
 */
export function buildDeterministicRetrievalPlan(
  question: string,
  catalog: PlannerCatalog,
  now: Date = new Date(),
  semanticWikiSuggestions: readonly SemanticWikiSuggestion[] = [],
): DeterministicPlanResult {
  const trimmed = question.trim();
  const lowerTrimmed = trimmed.toLowerCase();

  const hasQuickSubstringHit = (terms: readonly string[]): boolean => {
    for (const raw of terms) {
      const t = raw.trim();
      if (!t) continue;
      if (t.length <= 3 ? trimmed.includes(t) : lowerTrimmed.includes(t.toLowerCase())) {
        return true;
      }
    }
    return false;
  };

  // 1. Natural-language date ranges
  const dateRanges = extractDateRangesFromQuestion(trimmed, now);

  // 2. Smart-case match Entities (canonicalName + aliases)
  const matchedEntities: PlannerEntityCandidate[] = [];
  const consumedEntityTerms: string[] = [];
  for (const ent of catalog.entities) {
    const terms = [ent.canonicalName, ...ent.aliases].filter(
      (t) => t.trim().length > 0,
    );
    if (!hasQuickSubstringHit(terms)) continue;
    const hits = findSmartCaseMatches(trimmed, terms);
    if (hits.length > 0) {
      matchedEntities.push(ent);
      consumedEntityTerms.push(ent.canonicalName, ...hits.map((h) => h.matchedText));
    }
  }

  // 3. Smart-case match Life Events (title + aliases)
  const matchedLifeEvents: PlannerLifeEventCandidate[] = [];
  for (const ev of catalog.lifeEvents) {
    const terms = [ev.title, ...ev.aliases].filter((t) => t.trim().length > 0);
    if (!hasQuickSubstringHit(terms)) continue;
    const hits = findSmartCaseMatches(trimmed, terms);
    if (hits.length > 0) {
      matchedLifeEvents.push(ev);
      consumedEntityTerms.push(ev.title, ...hits.map((h) => h.matchedText));
    }
  }

  // 4. Auto-attach Wiki pages for matched Entities & Life Events
  const wikiById = new Map<number, RagPlanWikiPageChip>();
  for (const wp of catalog.wikiPages) {
    wikiById.set(wp.id, wp);
  }

  const selectedWikiIds = new Set<number>();
  for (const ent of matchedEntities) {
    if (ent.wikiPageId !== null && wikiById.has(ent.wikiPageId)) {
      selectedWikiIds.add(ent.wikiPageId);
    }
  }
  for (const ev of matchedLifeEvents) {
    if (ev.wikiPageId !== null && wikiById.has(ev.wikiPageId)) {
      selectedWikiIds.add(ev.wikiPageId);
    }
    // Auto-propose matched Life Event's [start_date .. end_date] span if not already covered
    const evFrom = ev.startDate;
    const evTo = ev.endDate ?? ev.startDate;
    const alreadyCovered = dateRanges.some(
      (r) => r.from <= evFrom && r.to >= evTo,
    );
    if (!alreadyCovered && isValidIsoDate(evFrom) && isValidIsoDate(evTo)) {
      dateRanges.push({ from: evFrom, to: evTo, label: ev.title });
    }
  }

  // Also check direct Wiki title match (for completeness)
  for (const wp of catalog.wikiPages) {
    if (selectedWikiIds.has(wp.id)) continue;
    if (!hasQuickSubstringHit([wp.title])) continue;
    if (findSmartCaseMatches(trimmed, [wp.title]).length > 0) {
      selectedWikiIds.add(wp.id);
      consumedEntityTerms.push(wp.title);
    }
  }

  // 5. Semantic Wiki page suggestions (topically relevant unnamed pages)
  const suggestedWikiPages: RagPlanWikiPageChip[] = [];
  for (const sug of semanticWikiSuggestions) {
    if (selectedWikiIds.has(sug.wikiPageId)) continue;
    const wp = wikiById.get(sug.wikiPageId);
    if (!wp) continue;
    suggestedWikiPages.push({
      ...wp,
      similarity: Math.round(sug.similarity * 1000) / 1000,
    });
    if (suggestedWikiPages.length >= 5) break;
  }

  // 6. Keywords (exclude exact matched entity tokens so FTS5 focuses on topical words)
  const keywords = extractKeywordsFromQuestion(trimmed, consumedEntityTerms);

  const entityIds = matchedEntities.map((e) => e.id);
  const lifeEventIds = matchedLifeEvents.map((e) => e.id);
  const wikiPageIds = [...selectedWikiIds];

  return {
    plan: {
      keywords,
      entityIds,
      lifeEventIds,
      wikiPageIds,
      dateRanges,
    },
    resolvedEntities: matchedEntities.map(({ aliases: _a, ...rest }) => rest),
    resolvedLifeEvents: matchedLifeEvents.map(({ aliases: _a, ...rest }) => rest),
    resolvedWikiPages: wikiPageIds
      .map((id) => wikiById.get(id))
      .filter((wp): wp is RagPlanWikiPageChip => Boolean(wp)),
    suggestedWikiPages,
  };
}

// ---------------------------------------------------------------------------
// Optional Local Ollama Helpers (Zero Cloud API Keys)
// ---------------------------------------------------------------------------

export async function testOllamaConnection(
  baseUrl: string,
  model?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RagOllamaTestResponse> {
  const trimmedUrl = baseUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/.+/i.test(trimmedUrl)) {
    return {
      ok: false,
      message: "Base URL must start with http:// or https:// (e.g. http://127.0.0.1:11434).",
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetchImpl(`${trimmedUrl}/api/tags`, {
      method: "GET",
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        ok: false,
        message: `Ollama responded with HTTP ${res.status}. Verify Ollama is running at ${trimmedUrl}.`,
      };
    }
    const json = (await res.json()) as {
      models?: Array<{ name?: string; model?: string }>;
    };
    const availableModels = (json.models ?? [])
      .map((m) => (m.name ?? m.model ?? "").trim())
      .filter(Boolean);

    const requested = (model ?? "").trim();
    if (
      requested &&
      availableModels.length > 0 &&
      !availableModels.some(
        (m) => m === requested || m.startsWith(`${requested}:`),
      )
    ) {
      return {
        ok: true,
        availableModels,
        message: `Connected to Ollama (${availableModels.length} model(s)), but "${requested}" was not found locally. Available: ${availableModels.slice(0, 5).join(", ")}.`,
      };
    }

    return {
      ok: true,
      availableModels,
      message: `Connected to Ollama at ${trimmedUrl}${availableModels.length > 0 ? ` (${availableModels.length} local model${availableModels.length === 1 ? "" : "s"} available)` : ""}.`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      message: `Could not reach Ollama at ${trimmedUrl}: ${msg}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function expandPlanWithOllama(
  question: string,
  currentPlan: RagRetrievalPlan,
  config: RagOllamaConfig,
  wikiPages: readonly RagPlanWikiPageChip[],
  fetchImpl: typeof fetch = fetch,
): Promise<RagOllamaExpandResponse> {
  if (!config.enabled) {
    throw new Error(
      "Local Ollama expansion is disabled. Enable and configure Ollama in Settings first.",
    );
  }
  const baseUrl = config.baseUrl.trim().replace(/\/+$/, "");
  const model = config.model.trim();
  if (!baseUrl || !model) {
    throw new Error("Ollama Base URL and Model must be configured in Settings.");
  }

  const wikiListStr =
    wikiPages.length > 0
      ? wikiPages.map((w) => `- ${w.title}`).join("\n")
      : "(none)";

  const prompt = [
    "You are helping expand a personal journal search query into synonyms and related concepts.",
    "Return ONLY valid JSON matching this schema: {\"keywords\": string[], \"wikiTitles\": string[]}.",
    "Suggest 3-6 concise additional keywords or synonyms (1-3 words each) NOT already in currentKeywords, and optionally up to 3 relevant titles from availableWikiPages.",
    "",
    `Question: ${question}`,
    `currentKeywords: ${JSON.stringify(currentPlan.keywords)}`,
    "availableWikiPages:",
    wikiListStr,
  ].join("\n");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetchImpl(`${baseUrl}/api/generate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        prompt,
        stream: false,
        format: "json",
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Ollama returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as { response?: string };
    const raw = (data.response ?? "").trim();
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, "")
      .trim();
    const parsed = JSON.parse(cleaned) as {
      keywords?: unknown;
      wikiTitles?: unknown;
    };

    const existingKw = new Set(
      currentPlan.keywords.map((k) => k.trim().toLowerCase()),
    );
    const suggestedKeywords: string[] = [];
    if (Array.isArray(parsed.keywords)) {
      for (const item of parsed.keywords) {
        if (typeof item !== "string") continue;
        const t = item.trim();
        if (!t || t.length < 2 || t.length > 48) continue;
        const lower = t.toLowerCase();
        if (existingKw.has(lower)) continue;
        existingKw.add(lower);
        suggestedKeywords.push(t);
        if (suggestedKeywords.length >= 8) break;
      }
    }

    const existingWiki = new Set(currentPlan.wikiPageIds);
    const wikiLookup = new Map<string, number>();
    for (const wp of wikiPages) {
      wikiLookup.set(wp.title.trim().toLowerCase(), wp.id);
    }

    const suggestedWikiPageIds: number[] = [];
    if (Array.isArray(parsed.wikiTitles)) {
      for (const title of parsed.wikiTitles) {
        if (typeof title !== "string") continue;
        const id = wikiLookup.get(title.trim().toLowerCase());
        if (id !== undefined && !existingWiki.has(id)) {
          existingWiki.add(id);
          suggestedWikiPageIds.push(id);
        }
      }
    }

    return {
      suggestedKeywords,
      suggestedWikiPageIds,
      modelUsed: model,
    };
  } finally {
    clearTimeout(timer);
  }
}

export type { EntityType, LifeEventCategory, WikiTargetType };
