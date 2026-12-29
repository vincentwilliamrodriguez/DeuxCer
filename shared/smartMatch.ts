import type { EntitySummaryRecord, ExplorerSnippetSegment } from "./types.js";

export interface SmartCaseMatchSpan {
  start: number;
  end: number;
  matchedText: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Finds all non-overlapping whole-word matches for the given terms inside `text`
 * using smart-case rules:
 * - Terms of length 1–3 chars are matched case-sensitively (prevents "IM" matching "I'm").
 * - Terms of length 4+ chars are matched case-insensitively.
 * Longer terms take precedence over shorter overlapping terms.
 */
export function findSmartCaseMatches(
  text: string,
  terms: readonly string[],
): SmartCaseMatchSpan[] {
  if (!text || terms.length === 0) return [];

  const unique = new Map<string, string>();
  for (const raw of terms) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.length <= 3 ? `S:${trimmed}` : `I:${trimmed.toLowerCase()}`;
    if (!unique.has(key)) {
      unique.set(key, trimmed);
    }
  }

  const ordered = [...unique.values()].sort((a, b) => b.length - a.length);
  if (ordered.length === 0) return [];

  const rawSpans: SmartCaseMatchSpan[] = [];

  for (const term of ordered) {
    const escaped = escapeRegExp(term);
    const flags = term.length <= 3 ? "gu" : "giu";
    const regex = new RegExp(
      `(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`,
      flags,
    );
    let m: RegExpExecArray | null;
    while ((m = regex.exec(text)) !== null) {
      if (m[0].length === 0) {
        regex.lastIndex += 1;
        continue;
      }
      rawSpans.push({
        start: m.index,
        end: m.index + m[0].length,
        matchedText: m[0],
      });
    }
  }

  if (rawSpans.length === 0) return [];

  // Prefer longer spans first, then earlier start index, discarding overlaps.
  rawSpans.sort((a, b) => {
    const lenDiff = b.end - b.start - (a.end - a.start);
    if (lenDiff !== 0) return lenDiff;
    return a.start - b.start;
  });

  const accepted: SmartCaseMatchSpan[] = [];
  for (const span of rawSpans) {
    const overlaps = accepted.some(
      (existing) => span.start < existing.end && span.end > existing.start,
    );
    if (!overlaps) {
      accepted.push(span);
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  return accepted;
}

/**
 * Splits `text` into declarative highlight segments for rendering entity matches
 * safely via React `<mark>` nodes (never `dangerouslySetInnerHTML`).
 */
export function buildEntityHighlightSegments(
  text: string,
  terms: readonly string[],
): ExplorerSnippetSegment[] {
  if (!text) return [];
  const spans = findSmartCaseMatches(text, terms);
  if (spans.length === 0) {
    return [{ text, matched: false }];
  }

  const segments: ExplorerSnippetSegment[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) {
      segments.push({ text: text.slice(cursor, span.start), matched: false });
    }
    if (span.end > span.start) {
      segments.push({ text: text.slice(span.start, span.end), matched: true });
    }
    cursor = span.end;
  }
  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), matched: false });
  }
  return segments;
}

function levenshteinDistance(a: string, b: string): number {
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
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n]!;
}

function tokenizeNormalized(name: string): Set<string> {
  const tokens = name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  return new Set(tokens);
}

/**
 * Computes a similarity score [0..1+] between a source entity and a merge target candidate,
 * taking canonical names, aliases, shared tokens, substring/prefix overlap, edit distance,
 * and matching entityType into account.
 */
export function computeEntityMergeSimilarity(
  source: Pick<EntitySummaryRecord, "canonicalName" | "entityType" | "aliases">,
  candidate: Pick<EntitySummaryRecord, "canonicalName" | "entityType" | "aliases">,
): number {
  const sourceNames = [
    source.canonicalName,
    ...source.aliases.map((a) => a.aliasText),
  ]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const candNames = [
    candidate.canonicalName,
    ...candidate.aliases.map((a) => a.aliasText),
  ]
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  let best = 0;

  for (const a of sourceNames) {
    const tokA = tokenizeNormalized(a);
    for (const b of candNames) {
      if (a === b) return 1.0;

      let score = 0;

      // Substring / prefix match
      const minLen = Math.min(a.length, b.length);
      if (minLen >= 2 && (a.includes(b) || b.includes(a))) {
        score = Math.max(score, 0.55 + 0.35 * (minLen / Math.max(a.length, b.length)));
      }

      // Shared word tokens (Jaccard-weighted)
      const tokB = tokenizeNormalized(b);
      if (tokA.size > 0 && tokB.size > 0) {
        let shared = 0;
        for (const t of tokA) {
          if (tokB.has(t)) shared += 1;
        }
        if (shared > 0) {
          const unionSize = tokA.size + tokB.size - shared;
          score = Math.max(score, 0.4 + 0.5 * (shared / unionSize));
        }
      }

      // Normalized Levenshtein similarity
      const maxLen = Math.max(a.length, b.length);
      if (maxLen > 0) {
        const dist = levenshteinDistance(a, b);
        const levSim = 1 - dist / maxLen;
        score = Math.max(score, levSim);
      }

      if (score > best) best = score;
    }
  }

  // Slight boost when entity types match and there is meaningful lexical similarity
  if (best >= 0.3 && source.entityType === candidate.entityType) {
    best = Math.min(1.0, best + 0.06);
  }

  return best;
}
