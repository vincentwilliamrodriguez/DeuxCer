import type { EntityType } from "../../../shared/types.js";

const WEEKDAYS = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "mon",
  "tue",
  "tues",
  "wed",
  "thu",
  "thur",
  "thurs",
  "fri",
  "sat",
  "sun",
]);

const MONTHS = new Set([
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "jan",
  "feb",
  "mar",
  "apr",
  "jun",
  "jul",
  "aug",
  "sep",
  "sept",
  "oct",
  "nov",
  "dec",
]);

const TEMPLATE_AND_COMMON_NOISE = new Set([
  "today",
  "tomorrow",
  "yesterday",
  "tonight",
  "morning",
  "afternoon",
  "evening",
  "night",
  "midnight",
  "noon",
  "weekend",
  "weekday",
  "week",
  "month",
  "year",
  "daily",
  "weekly",
  "monthly",
  "am",
  "pm",
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "these",
  "those",
  "here",
  "there",
  "just",
  "also",
  "very",
  "really",
  "much",
  "more",
  "most",
  "some",
  "many",
  "none",
  "all",
  "both",
  "each",
  "other",
  "another",
  "good",
  "great",
  "nice",
  "bad",
  "okay",
  "ok",
  "yes",
  "no",
  "not",
  "new",
  "old",
  "big",
  "small",
  "long",
  "short",
  "quick",
  "slow",
  "fast",
  "early",
  "late",
  "first",
  "second",
  "third",
  "last",
  "next",
  "still",
  "again",
  "maybe",
  "probably",
  "actually",
  "finally",
  "overall",
  "feeling",
  "finished",
  "completed",
  "started",
  "worked",
  "went",
  "made",
  "got",
  "had",
  "did",
  "was",
  "were",
  "been",
  "have",
  "has",
  "will",
  "would",
  "could",
  "should",
  "need",
  "want",
  "think",
  "thought",
  "thoughts",
  "plan",
  "plans",
  "plans for tomorrow",
  "accomplishments",
  "accomplishments for today",
  "significant events",
  "significant events today",
  "grateful",
  "grateful for",
  "worries",
  "probing thoughts",
  "probing thoughts/ideas",
  "awaw template",
  "meaningful",
  "energy",
  "productivity",
  "mood",
  "journal",
  "entry",
  "day",
  "time",
  "hour",
  "hours",
  "minute",
  "minutes",
  "home",
  "work",
  "sleep",
  "breakfast",
  "lunch",
  "dinner",
  "coffee",
  "walk",
  "gym",
  "notes",
  "check-in",
  "checkin",
  "update",
  "review",
  "session",
  "meeting",
  "call",
  "family",
  "friends",
  "friend",
  "parents",
  "brother",
  "sister",
  "teammates",
  "neighbors",
]);

const GENERIC_SHARED_TOKENS = new Set([
  "the",
  "of",
  "and",
  "in",
  "at",
  "on",
  "to",
  "for",
  "st",
  "street",
  "road",
  "rd",
  "ave",
  "avenue",
  "park",
  "center",
  "centre",
  "club",
  "group",
  "team",
  "lab",
  "labs",
  "studio",
  "house",
  "hall",
  "cafe",
  "coffee",
  "fitness",
  "gym",
  "project",
  "meeting",
  "meetup",
  "trip",
  "day",
  "new",
  "north",
  "south",
  "east",
  "west",
  "dr",
  "mr",
  "ms",
  "mrs",
  "inc",
  "llc",
  "co",
  "corp",
]);

/**
 * Cleans surface entity text while preserving capitalization for display.
 */
export function cleanEntitySurface(raw: string): string {
  let cleaned = raw
    .replace(/[\u00a0\s]+/g, " ")
    .trim()
    .replace(/^[^A-Za-z0-9\u00C0-\u024F]+/, "")
    .replace(/[^A-Za-z0-9\u00C0-\u024F.&+-]+$/, "");

  // Strip trailing sentence punctuation before possessive check (keep single-letter initials like "R.")
  cleaned = cleaned.replace(/[.,;:!?]+$/, "").trim();
  // Strip trailing English possessive ('s / ’s)
  cleaned = cleaned.replace(/(?:['’]s)$/i, "").trim();
  cleaned = cleaned.replace(/[.,;:!?]+$/, "").trim();
  return cleaned;
}

/**
 * Canonical normalized lookup key (lowercased, collapsed whitespace, cleaned).
 */
export function normalizeEntityKey(raw: string): string {
  return cleanEntitySurface(raw).toLowerCase();
}

/**
 * Returns a human-readable noise reason if a candidate string is rule-based
 * non-entity noise (weekdays, months, numbers, template boilerplate, etc.).
 * Returns `null` if the term should be kept.
 */
export function detectLocalNoiseReason(raw: string): string | null {
  const cleaned = cleanEntitySurface(raw);
  const norm = cleaned.toLowerCase();

  if (!norm || norm.length < 2) {
    return "Too short (< 2 chars)";
  }
  if (/^[\d\s.,:/%+-]+$/.test(norm)) {
    return "Pure number / date / percentage";
  }
  if (/^\d+(?:st|nd|rd|th)$/i.test(norm)) {
    return "Ordinal number";
  }
  if (/^\d+\s*(?:am|pm|min|mins|hr|hrs|h|m|s|km|mi|lbs|kg|%|points?)$/i.test(norm)) {
    return "Numeric measurement or time";
  }
  if (/^(?:module|chapter|part|section|step|phase|sprint|week|day)\s+\d+$/i.test(norm)) {
    return "Numbered section / boilerplate";
  }
  if (WEEKDAYS.has(norm)) {
    return "Weekday name";
  }
  if (MONTHS.has(norm)) {
    return "Month name";
  }
  if (TEMPLATE_AND_COMMON_NOISE.has(norm)) {
    return "Common word or Daylio template boilerplate";
  }
  // Reject strings made solely of digits & non-letter symbols
  if (!/[a-zA-Z\u00C0-\u024F]/.test(norm)) {
    return "Contains no letters";
  }
  return null;
}

/**
 * Bounded iterative Levenshtein edit distance.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;

  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j]! + 1;
      const ins = curr[j - 1]! + 1;
      const sub = prev[j - 1]! + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n]!;
}

function tokenizeSignificant(norm: string): string[] {
  return norm
    .split(/[^a-z0-9]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !GENERIC_SHARED_TOKENS.has(t));
}

function computeInitials(norm: string): string {
  const parts = norm
    .split(/[\s.-]+/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  if (parts.length < 2) return "";
  return parts.map((p) => p[0]).join("");
}

/**
 * Detects whether two normalized entity names look like variants/duplicates
 * (close spelling, shared distinctive tokens, prefix/nickname, or initials).
 */
export function detectLookalikeReason(nameA: string, nameB: string): string | null {
  const a = normalizeEntityKey(nameA);
  const b = normalizeEntityKey(nameB);
  if (!a || !b || a === b) return null;

  // 1. Direct edit distance (typos / minor suffix variations)
  const maxLen = Math.max(a.length, b.length);
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 4) {
    const dist = levenshteinDistance(a, b);
    const maxDist = maxLen >= 10 ? 2 : 1;
    if (dist <= maxDist) {
      return "Close spelling / typo variant";
    }
  }

  // 2. Acronym / initials match (e.g., "CNB" vs "Central National Bank" or "PUF" vs "Plus Ultra Fitness")
  const initA = computeInitials(a);
  const initB = computeInitials(b);
  if (initA.length >= 2 && initA === b) {
    return "Initials / acronym match";
  }
  if (initB.length >= 2 && initB === a) {
    return "Initials / acronym match";
  }

  // 3. Token overlap & prefix / nickname match (e.g., "Elena" vs "Elena R." or "Jordan" vs "Jordy")
  const tokensA = tokenizeSignificant(a);
  const tokensB = tokenizeSignificant(b);

  if (tokensA.length > 0 && tokensB.length > 0) {
    const setB = new Set(tokensB);
    const shared = tokensA.filter((t) => setB.has(t));
    if (shared.length > 0) {
      return `Shared token ("${shared[0]}")`;
    }

    // First-name + initial match (e.g., "Jordan" & "Jordan S")
    const rawPartsA = a.split(/\s+/);
    const rawPartsB = b.split(/\s+/);
    if (
      rawPartsA[0] &&
      rawPartsB[0] &&
      rawPartsA[0].length >= 4 &&
      rawPartsB[0].length >= 4 &&
      (rawPartsA[0].startsWith(rawPartsB[0]) || rawPartsB[0].startsWith(rawPartsA[0]))
    ) {
      return "Shared name prefix";
    }
  }

  return null;
}

/**
 * Determines whether an entity name is ambiguous enough to warrant a single
 * short context snippet when `privacyMode === "ambiguous_snippets"`.
 */
export function isAmbiguousEntity(
  canonicalName: string,
  entityType: EntityType,
  inLookalikeCluster: boolean,
): boolean {
  if (inLookalikeCluster) return true;
  const cleaned = cleanEntitySurface(canonicalName);
  // Short single tokens, acronyms, or potentially overloaded terms
  if (cleaned.length <= 4) return true;
  if (/^[A-Z0-9]{2,5}$/.test(cleaned)) return true;
  if (entityType === "ORG" || entityType === "PRODUCT" || entityType === "EVENT") {
    if (!cleaned.includes(" ")) return true;
  }
  return false;
}

/**
 * Truncates a bullet snippet cleanly around the matched entity name for
 * minimal-exposure context sharing (<= 120 chars).
 */
export function buildMinimalContextSnippet(
  bulletText: string,
  entityName: string,
  maxChars = 120,
): string {
  const cleanText = bulletText.replace(/\s+/g, " ").trim();
  if (cleanText.length <= maxChars) return cleanText;

  const idx = cleanText.toLowerCase().indexOf(entityName.toLowerCase());
  if (idx === -1) {
    return `${cleanText.slice(0, maxChars - 1).trimEnd()}…`;
  }

  const half = Math.floor((maxChars - entityName.length) / 2);
  let start = Math.max(0, idx - half);
  let end = Math.min(cleanText.length, start + maxChars);
  if (end - start < maxChars) {
    start = Math.max(0, end - maxChars);
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < cleanText.length ? "…" : "";
  return `${prefix}${cleanText.slice(start, end).trim()}${suffix}`;
}
