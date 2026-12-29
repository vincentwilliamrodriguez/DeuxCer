import type { DatabaseSync } from "node:sqlite";
import { ENTITY_TYPES } from "../../../shared/constants.js";
import type {
  EntityType,
  NerEngineMode,
  NerScope,
} from "../../../shared/types.js";
import { withTransaction } from "../db/connection.js";
import {
  cleanEntitySurface,
  detectLocalNoiseReason,
  levenshteinDistance,
  normalizeEntityKey,
} from "./nerPreFilter.js";

export interface RawNerSpan {
  text: string;
  entityType: EntityType;
  confidence: number;
  startOffset: number | null;
  endOffset: number | null;
}

export interface NerModelAdapter {
  readonly engineName: string;
  extract(text: string): Promise<RawNerSpan[]>;
  extractBatch?(texts: readonly string[]): Promise<RawNerSpan[][]>;
}

export interface DictionaryLookupEntry {
  entityId: number;
  canonicalName: string;
  entityType: EntityType;
  surfaceTerm: string;
  normalizedTerm: string;
}

export interface DictionaryMatch {
  entityId: number;
  matchedText: string;
  confidence: number;
  startOffset: number;
  endOffset: number;
}

export interface NerExtractionOptions {
  scope?: NerScope;
  engine?: NerEngineMode;
  adapter?: NerModelAdapter;
  now?: () => Date;
  batchSize?: number;
  onProgress?: (processed: number, total: number, message: string) => void;
  isCancelled?: () => boolean;
}

export interface NerExtractionResult {
  bulletsScanned: number;
  mentionsInserted: number;
  entitiesCreated: number;
  dictionaryMatches: number;
  nerMatches: number;
  engineUsed: string;
  fallbackReason: string | null;
  cancelled: boolean;
}

const DEFAULT_ONNX_NER_MODEL =
  process.env.DEUXCER_NER_MODEL?.trim() || "Xenova/bert-base-NER";

const FAC_KEYWORDS =
  /\b(gym|athletics|roasters|cafe|coffee|studio|library|hospital|clinic|airport|station|hotel|restaurant|bistro|bar|hall|theater|theatre|cinema|center|centre|mall|market|bakery|plaza|tower|arena|stadium|school|academy|campus)\b/i;
const LOC_KEYWORDS =
  /\b(park|lake|river|beach|mountain|trail|valley|forest|island|bay|harbor|harbour|bridge|street|st|road|rd|avenue|ave|boulevard|blvd|square|garden|gardens|woods|hill|hills|canyon|falls|creek)\b/i;
const ORG_KEYWORDS =
  /\b(inc|llc|corp|corporation|company|labs|lab|group|partners|foundation|institute|university|college|bank|church|agency|collective|guild|society|association|council|committee|team|club|org)\b/i;
const EVENT_KEYWORDS =
  /\b(meetup|conference|summit|marathon|festival|concert|wedding|party|expo|hackathon|retreat|workshop|seminar|championship|tournament|ceremony|gala|trip|vacation|exam|exams|sprint|launch)\b/i;

export function refineEntityType(
  rawLabel: string,
  surfaceText: string,
  contextBefore = "",
): EntityType {
  const upper = rawLabel.replace(/^[BI]-/i, "").trim().toUpperCase();

  if (upper === "PER" || upper === "PERSON") {
    return "PERSON";
  }
  if (upper === "ORG" || upper === "ORGANIZATION") {
    if (FAC_KEYWORDS.test(surfaceText) && !ORG_KEYWORDS.test(surfaceText)) {
      return "FAC";
    }
    return "ORG";
  }
  if (upper === "LOC" || upper === "LOCATION") {
    if (FAC_KEYWORDS.test(surfaceText)) return "FAC";
    if (LOC_KEYWORDS.test(surfaceText)) return "LOC";
    if (/\b(?:moved to|move to|flew to|flight to|visiting|in)\s*$/i.test(contextBefore)) {
      return "GPE";
    }
    return "LOC";
  }

  if ((ENTITY_TYPES as readonly string[]).includes(upper)) {
    return upper as EntityType;
  }

  // MISC or unknown -> refine using surface cues
  if (EVENT_KEYWORDS.test(surfaceText)) return "EVENT";
  if (FAC_KEYWORDS.test(surfaceText)) return "FAC";
  if (ORG_KEYWORDS.test(surfaceText)) return "ORG";
  if (LOC_KEYWORDS.test(surfaceText)) return "LOC";
  return "PRODUCT";
}

// ---------------------------------------------------------------------------
// Local ONNX NER Adapter (`@huggingface/transformers`)
// ---------------------------------------------------------------------------

export interface TransformersTokenPrediction {
  entity_group?: string;
  entity?: string;
  score?: number;
  index?: number;
  word?: string;
  start?: number;
  end?: number;
}

type TokenClassifierFn = (
  text: string | string[],
  options?: Record<string, unknown>,
) => Promise<TransformersTokenPrediction[] | TransformersTokenPrediction[][]>;

let cachedOnnxClassifierPromise: Promise<TokenClassifierFn> | null = null;
let cachedOnnxModelId: string | null = null;

async function loadOnnxClassifier(modelId: string): Promise<TokenClassifierFn> {
  if (cachedOnnxClassifierPromise && cachedOnnxModelId === modelId) {
    return cachedOnnxClassifierPromise;
  }

  cachedOnnxModelId = modelId;
  cachedOnnxClassifierPromise = (async () => {
    const transformers = await import("@huggingface/transformers");
    const pipe = await transformers.pipeline("token-classification", modelId, {
      dtype: "q8",
    });
    return pipe as unknown as TokenClassifierFn;
  })();

  try {
    return await cachedOnnxClassifierPromise;
  } catch (err) {
    cachedOnnxClassifierPromise = null;
    cachedOnnxModelId = null;
    throw err;
  }
}

function alignTokensToSourceText(
  text: string,
  words: readonly string[],
  cursor: number,
): { start: number; end: number; slice: string; nextCursor: number } | null {
  const nonEmpty = words.filter((w) => w.length > 0);
  if (nonEmpty.length === 0) return null;

  const patternStr = nonEmpty
    .map((w) => escapeRegExp(w))
    .join("[\\s\\u00a0]*");
  const re = new RegExp(patternStr, "gi");
  re.lastIndex = Math.max(0, cursor);
  let match = re.exec(text);
  if (!match && cursor > 0) {
    re.lastIndex = 0;
    match = re.exec(text);
  }
  if (!match) return null;
  const start = match.index;
  const end = start + match[0].length;
  return { start, end, slice: match[0], nextCursor: end };
}

/**
 * Reconstructs whole-word entity spans from raw BIO WordPiece predictions
 * returned by `@huggingface/transformers` (`aggregation_strategy: "none"`).
 *
 * Fixes two upstream quirks in transformers.js v4 `TokenClassificationPipeline`:
 * 1. `aggregation_strategy: "simple"` splits words mid-token when BERT flips
 *    the `I-` label on a `##` continuation (emitting fragments like `"oasters"` / `"up"`).
 * 2. Upstream `TokenClassificationPipeline` does not emit `start`/`end` character offsets;
 *    this function aligns reconstructed spans back onto `text` to recover exact casing,
 *    character offsets, and `contextBefore` for `LOC -> GPE` refinement.
 */
export function aggregateBioTokenPredictions(
  text: string,
  preds: readonly TransformersTokenPrediction[],
  minScore = 0.55,
): RawNerSpan[] {
  if (!text.trim() || !Array.isArray(preds) || preds.length === 0) return [];

  // Normalize & sort by token index if present
  const sorted = preds
    .map((p, fallbackIdx) => ({
      rawLabel: (p.entity ?? p.entity_group ?? "O").trim(),
      score: typeof p.score === "number" ? p.score : 0,
      index: typeof p.index === "number" ? p.index : fallbackIdx,
      word: (p.word ?? "").trim(),
      start: typeof p.start === "number" ? p.start : null,
      end: typeof p.end === "number" ? p.end : null,
    }))
    .filter((p) => p.word.length > 0 && p.rawLabel.toUpperCase() !== "O")
    .sort((a, b) => a.index - b.index);

  if (sorted.length === 0) return [];

  // Step 1: Merge WordPiece `##` continuations into whole words.
  // Discard orphan `##` subwords whose preceding token was not an entity.
  interface ReconstructedWord {
    text: string;
    isBegin: boolean;
    baseLabel: string;
    scoreSum: number;
    tokenCount: number;
    startIdx: number;
    endIdx: number;
    startOffset: number | null;
    endOffset: number | null;
  }

  const words: ReconstructedWord[] = [];
  for (const tok of sorted) {
    const isSubword = tok.word.startsWith("##");
    const baseLabel = tok.rawLabel.replace(/^[BI]-/i, "").toUpperCase();
    const isBegin = /^B-/i.test(tok.rawLabel);
    const prev = words[words.length - 1];

    if (isSubword) {
      if (prev && tok.index === prev.endIdx + 1) {
        prev.text += tok.word.slice(2);
        prev.scoreSum += tok.score;
        prev.tokenCount += 1;
        prev.endIdx = tok.index;
        if (tok.end !== null) prev.endOffset = tok.end;
      }
      // Orphan `##` token (not contiguous with a prior entity token) is skipped.
      continue;
    }

    words.push({
      text: tok.word,
      isBegin,
      baseLabel,
      scoreSum: tok.score,
      tokenCount: 1,
      startIdx: tok.index,
      endIdx: tok.index,
      startOffset: tok.start,
      endOffset: tok.end,
    });
  }

  if (words.length === 0) return [];

  // Step 2: Group contiguous entity words into spans.
  // An adjacent `I-*` word continues the current entity even if BERT flickers class mid-phrase.
  interface EntityGroup {
    words: string[];
    labelVotes: Map<string, number>;
    firstLabel: string;
    scoreSum: number;
    tokenCount: number;
    endIdx: number;
    startOffset: number | null;
    endOffset: number | null;
  }

  const groups: EntityGroup[] = [];
  for (const w of words) {
    const prev = groups[groups.length - 1];
    const isContiguous = prev !== undefined && w.startIdx === prev.endIdx + 1;
    const isPunctConnector = w.text === "-" || w.text === "&" || w.text === "'" || w.text === "’" || w.text === ".";
    const shouldMerge =
      isContiguous &&
      (!w.isBegin || isPunctConnector) &&
      (w.baseLabel === prev.firstLabel || !w.isBegin || isPunctConnector);

    if (shouldMerge && prev) {
      prev.words.push(w.text);
      prev.scoreSum += w.scoreSum;
      prev.tokenCount += w.tokenCount;
      prev.endIdx = w.endIdx;
      prev.labelVotes.set(
        w.baseLabel,
        (prev.labelVotes.get(w.baseLabel) ?? 0) + w.scoreSum,
      );
      if (w.endOffset !== null) prev.endOffset = w.endOffset;
    } else {
      const votes = new Map<string, number>();
      votes.set(w.baseLabel, w.scoreSum);
      groups.push({
        words: [w.text],
        labelVotes: votes,
        firstLabel: w.baseLabel,
        scoreSum: w.scoreSum,
        tokenCount: w.tokenCount,
        endIdx: w.endIdx,
        startOffset: w.startOffset,
        endOffset: w.endOffset,
      });
    }
  }

  // Step 3: Align each span to `text`, compute contextBefore & refined entityType
  const out: RawNerSpan[] = [];
  let cursor = 0;

  for (const g of groups) {
    const avgScore = g.tokenCount > 0 ? g.scoreSum / g.tokenCount : 0;
    if (avgScore < minScore) continue;

    // Pick winning label by cumulative score vote (preferring firstLabel on ties)
    let winningLabel = g.firstLabel;
    let bestVote = -1;
    for (const [lbl, vote] of g.labelVotes.entries()) {
      if (vote > bestVote) {
        bestVote = vote;
        winningLabel = lbl;
      }
    }

    let start = g.startOffset;
    let end = g.endOffset;
    let rawText = g.words.join(" ");

    if (start !== null && end !== null && end > start && end <= text.length) {
      rawText = text.slice(start, end);
      cursor = Math.max(cursor, end);
    } else {
      const aligned = alignTokensToSourceText(text, g.words, cursor);
      if (aligned) {
        start = aligned.start;
        end = aligned.end;
        rawText = aligned.slice;
        cursor = aligned.nextCursor;
      }
    }

    const cleaned = cleanEntitySurface(rawText);
    if (!cleaned || detectLocalNoiseReason(cleaned)) continue;

    const contextBefore =
      start !== null ? text.slice(Math.max(0, start - 28), start) : "";

    out.push({
      text: cleaned,
      entityType: refineEntityType(winningLabel, cleaned, contextBefore),
      confidence: Math.round(avgScore * 1000) / 1000,
      startOffset: start,
      endOffset: end,
    });
  }

  return out;
}

export function createOnnxNerAdapter(
  modelId: string = DEFAULT_ONNX_NER_MODEL,
): NerModelAdapter {
  return {
    engineName: `onnx:${modelId}`,
    async extract(text: string): Promise<RawNerSpan[]> {
      if (!text.trim()) return [];
      const classifier = await loadOnnxClassifier(modelId);
      const preds = (await classifier(text, {
        ignore_labels: ["O"],
        aggregation_strategy: "none",
      })) as TransformersTokenPrediction[];
      return aggregateBioTokenPredictions(text, preds);
    },
    async extractBatch(texts: readonly string[]): Promise<RawNerSpan[][]> {
      if (texts.length === 0) return [];
      const classifier = await loadOnnxClassifier(modelId);
      const nonEmptyIndices: number[] = [];
      const nonEmptyTexts: string[] = [];
      for (let i = 0; i < texts.length; i += 1) {
        const t = texts[i] ?? "";
        if (t.trim().length > 0) {
          nonEmptyIndices.push(i);
          nonEmptyTexts.push(t);
        }
      }
      const results: RawNerSpan[][] = texts.map(() => []);
      if (nonEmptyTexts.length === 0) return results;

      const rawBatch = await classifier(nonEmptyTexts, {
        ignore_labels: ["O"],
        aggregation_strategy: "none",
      });
      // When passing an array of length 1, transformers.js still returns an array of arrays,
      // but guard defensively in case a single array of predictions is ever returned.
      const batchPreds: TransformersTokenPrediction[][] =
        nonEmptyTexts.length === 1 &&
        Array.isArray(rawBatch) &&
        rawBatch.length > 0 &&
        !Array.isArray(rawBatch[0])
          ? [rawBatch as TransformersTokenPrediction[]]
          : (rawBatch as TransformersTokenPrediction[][]);

      for (let k = 0; k < nonEmptyIndices.length; k += 1) {
        const idx = nonEmptyIndices[k]!;
        results[idx] = aggregateBioTokenPredictions(
          nonEmptyTexts[k]!,
          batchPreds[k] ?? [],
        );
      }
      return results;
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministic Local Heuristic Proper-Noun Adapter (Offline / Zero-Download Fallback)
// ---------------------------------------------------------------------------

const SENTENCE_START_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "i",
  "we",
  "he",
  "she",
  "they",
  "it",
  "this",
  "that",
  "these",
  "those",
  "my",
  "our",
  "his",
  "her",
  "their",
  "your",
  "after",
  "before",
  "during",
  "while",
  "when",
  "where",
  "if",
  "because",
  "since",
  "although",
  "though",
  "however",
  "instead",
  "still",
  "also",
  "just",
  "only",
  "even",
  "very",
  "really",
  "pretty",
  "quite",
  "almost",
  "finally",
  "actually",
  "overall",
  "feeling",
  "finished",
  "completed",
  "drafted",
  "shipped",
  "cleared",
  "prepared",
  "reviewed",
  "fixed",
  "met",
  "walked",
  "caught",
  "attended",
  "hosted",
  "tried",
  "biked",
  "helped",
  "went",
  "started",
  "worked",
  "wrapped",
  "unwound",
  "steady",
  "good",
  "clear",
  "honest",
  "having",
  "concerned",
  "sleep",
  "wondering",
  "slightly",
  "consistent",
  "energy",
  "writing",
  "curiosity",
  "small",
  "start",
  "go",
  "wrap",
  "quick",
  "productive",
  "slow",
  "spent",
  "had",
  "got",
  "did",
  "made",
  "took",
  "kept",
  "felt",
  "saw",
  "read",
  "wrote",
  "watched",
  "played",
  "called",
  "talked",
  "spoke",
  "chatted",
  "visited",
  "studied",
  "practiced",
  "cooked",
  "cleaned",
  "organized",
  "planned",
  "decided",
  "learned",
  "found",
  "bought",
  "sent",
  "received",
  "shared",
  "joined",
  "ran",
  "drove",
  "flew",
]);

const PERSON_PREPOSITIONS =
  /\b(?:with|met|called|texted|messaged|emailed|told|asked|helped|thanked|visited|joined|and|&|from|by|for)\s*$/i;
const PLACE_PREPOSITIONS =
  /\b(?:at|in|to|into|through|across|around|near|from|visiting|moved to|move to)\s+(?:the\s+)?$/i;

function classifyHeuristicEntity(
  surface: string,
  contextBefore: string,
  contextAfter: string,
): EntityType {
  if (EVENT_KEYWORDS.test(surface)) return "EVENT";
  if (FAC_KEYWORDS.test(surface)) return "FAC";
  if (ORG_KEYWORDS.test(surface)) return "ORG";
  if (LOC_KEYWORDS.test(surface)) return "LOC";

  if (/^[A-Z]{2,5}$/.test(surface)) {
    return "ORG";
  }

  if (PLACE_PREPOSITIONS.test(contextBefore)) {
    if (/\b(?:move to|moved to|living in|flew to|flight to|trip to)\s*$/i.test(contextBefore)) {
      return "GPE";
    }
    if (surface.includes(" ")) {
      return "FAC";
    }
    return "GPE";
  }

  if (
    PERSON_PREPOSITIONS.test(contextBefore) ||
    /^\s*(?:and\s+[A-Z]|for\s+coffee|over\s+video|move\s+a|said|told|asked|shared|helped)/i.test(
      contextAfter,
    )
  ) {
    return "PERSON";
  }

  if (surface.includes(" ")) {
    return "ORG";
  }

  return "PERSON";
}

/**
 * Extracts proper-noun phrases and contextual entities deterministically in pure JS.
 * Used as an offline fallback when ONNX weights aren't cached or in fast test runs.
 */
export function createHeuristicNerAdapter(): NerModelAdapter {
  return {
    engineName: "heuristic",
    async extract(text: string): Promise<RawNerSpan[]> {
      if (!text.trim()) return [];
      const spans: RawNerSpan[] = [];
      const occupied: Array<{ start: number; end: number }> = [];

      const overlaps = (s: number, e: number): boolean =>
        occupied.some((o) => s < o.end && e > o.start);

      // Pattern 1: Multi-word Title-Cased sequences (e.g., "Cedar Street Roasters", "Northside Athletics", "Harbor Park")
      // Allows small connectors like "of", "the", "&" inside multi-word proper nouns (not "and", which separates people).
      const multiWordRe =
        /\b([A-Z][a-zA-Z0-9'’-]{1,}(?:\s+(?:(?:of|the|&)\s+)?[A-Z][a-zA-Z0-9'’-]{1,})+)\b/g;

      let match: RegExpExecArray | null;
      while ((match = multiWordRe.exec(text)) !== null) {
        const raw = match[1]!;
        const start = match.index;
        const end = start + raw.length;
        const cleaned = cleanEntitySurface(raw);
        if (!cleaned || detectLocalNoiseReason(cleaned)) continue;

        // Trim leading sentence-start verb/stopword if accidentally joined (e.g. "Met Jordan")
        const words = cleaned.split(/\s+/);
        let effectiveText = cleaned;
        let effectiveStart = start;
        while (
          words.length > 1 &&
          SENTENCE_START_STOPWORDS.has(words[0]!.toLowerCase())
        ) {
          const dropped = words.shift()!;
          const relIdx = effectiveText.indexOf(words[0]!, dropped.length);
          if (relIdx > 0) {
            effectiveStart += relIdx;
            effectiveText = effectiveText.slice(relIdx);
          } else {
            effectiveText = words.join(" ");
          }
        }

        if (!effectiveText || detectLocalNoiseReason(effectiveText)) continue;
        if (overlaps(effectiveStart, end)) continue;

        const ctxBefore = text.slice(Math.max(0, effectiveStart - 28), effectiveStart);
        const ctxAfter = text.slice(end, Math.min(text.length, end + 28));
        spans.push({
          text: effectiveText,
          entityType: classifyHeuristicEntity(effectiveText, ctxBefore, ctxAfter),
          confidence: 0.78,
          startOffset: effectiveStart,
          endOffset: end,
        });
        occupied.push({ start: effectiveStart, end });
      }

      // Pattern 2: Standalone uppercase acronyms (2–5 chars, e.g., "CNB", "AWS", "LRT")
      const acronymRe = /\b([A-Z]{2,5})\b/g;
      while ((match = acronymRe.exec(text)) !== null) {
        const raw = match[1]!;
        const start = match.index;
        const end = start + raw.length;
        if (overlaps(start, end)) continue;
        const cleaned = cleanEntitySurface(raw);
        if (!cleaned || detectLocalNoiseReason(cleaned)) continue;
        // Skip common all-caps non-entities
        if (/^(?:AM|PM|OK|NO|OR|IN|ON|AT|TO|IS|IT|IF|AS|BY|US|TV|ID|UI|UX|VS|HR|PR)$/i.test(cleaned)) {
          continue;
        }
        spans.push({
          text: cleaned,
          entityType: "ORG",
          confidence: 0.72,
          startOffset: start,
          endOffset: end,
        });
        occupied.push({ start, end });
      }

      // Pattern 3: Mid-sentence single Title-Cased proper nouns (e.g. "Elena", "Jordan", "Priya", "Marcus", "Portland", "Sam")
      const singleProperRe = /\b([A-Z][a-z]{2,})\b/g;
      while ((match = singleProperRe.exec(text)) !== null) {
        const raw = match[1]!;
        const start = match.index;
        const end = start + raw.length;
        if (overlaps(start, end)) continue;

        const beforeSlice = text.slice(0, start);
        const isSentenceStart =
          start === 0 || /(?:[.!?\n]\s*|:\s*)$/.test(beforeSlice);
        if (isSentenceStart && SENTENCE_START_STOPWORDS.has(raw.toLowerCase())) {
          continue;
        }
        // Require non-sentence-start OR strong person/place context for single words
        if (isSentenceStart) {
          continue;
        }

        const cleaned = cleanEntitySurface(raw);
        if (!cleaned || detectLocalNoiseReason(cleaned)) continue;
        if (SENTENCE_START_STOPWORDS.has(cleaned.toLowerCase())) continue;

        const ctxBefore = text.slice(Math.max(0, start - 28), start);
        const ctxAfter = text.slice(end, Math.min(text.length, end + 28));
        spans.push({
          text: cleaned,
          entityType: classifyHeuristicEntity(cleaned, ctxBefore, ctxAfter),
          confidence: 0.74,
          startOffset: start,
          endOffset: end,
        });
        occupied.push({ start, end });
      }

      return spans;
    },
  };
}

// ---------------------------------------------------------------------------
// Exact & Fuzzy Alias Dictionary Matcher
// ---------------------------------------------------------------------------

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Matches known canonical entities and user-defined aliases against a bullet's text
 * via exact word-boundary matching plus bounded Levenshtein fuzzy matching for typos.
 */
export function matchDictionaryEntities(
  text: string,
  dictionary: readonly DictionaryLookupEntry[],
  blocklist: ReadonlySet<string>,
): DictionaryMatch[] {
  if (!text.trim() || dictionary.length === 0) return [];

  const matches: DictionaryMatch[] = [];
  const matchedEntities = new Set<number>();
  const occupiedRanges: Array<{ start: number; end: number }> = [];

  const isOccupied = (start: number, end: number): boolean =>
    occupiedRanges.some((r) => start < r.end && end > r.start);

  // Sort longest surface terms first so multi-word canonical names win over sub-tokens
  const sortedDict = [...dictionary].sort(
    (a, b) => b.normalizedTerm.length - a.normalizedTerm.length,
  );

  // Pass 1: Exact case-insensitive word-boundary match
  for (const entry of sortedDict) {
    if (!entry.normalizedTerm || entry.normalizedTerm.length < 2) continue;
    if (blocklist.has(entry.normalizedTerm)) continue;

    const pattern = new RegExp(
      `(?<![A-Za-z0-9])${escapeRegExp(entry.surfaceTerm)}(?![A-Za-z0-9])`,
      "gi",
    );
    let m: RegExpExecArray | null;
    while ((m = pattern.exec(text)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (isOccupied(start, end)) continue;
      matches.push({
        entityId: entry.entityId,
        matchedText: m[0],
        confidence: 1.0,
        startOffset: start,
        endOffset: end,
      });
      matchedEntities.add(entry.entityId);
      occupiedRanges.push({ start, end });
      break; // At most one dictionary hit per entity per bullet to avoid double-counting
    }
  }

  // Pass 2: Bounded fuzzy matching for single-word terms (length >= 5) that didn't exact-match
  const singleWordEntries = sortedDict.filter(
    (e) =>
      !matchedEntities.has(e.entityId) &&
      !blocklist.has(e.normalizedTerm) &&
      e.normalizedTerm.length >= 5 &&
      !e.normalizedTerm.includes(" "),
  );

  if (singleWordEntries.length > 0) {
    const tokenRe = /\b([A-Za-z][A-Za-z'’-]{3,})\b/g;
    let tok: RegExpExecArray | null;
    while ((tok = tokenRe.exec(text)) !== null) {
      const start = tok.index;
      const end = start + tok[0].length;
      if (isOccupied(start, end)) continue;
      const normTok = normalizeEntityKey(tok[0]);
      if (normTok.length < 5 || detectLocalNoiseReason(normTok)) continue;

      for (const entry of singleWordEntries) {
        if (matchedEntities.has(entry.entityId)) continue;
        if (Math.abs(normTok.length - entry.normalizedTerm.length) > 1) continue;
        // Require same first character to prevent false-positive fuzzy matches
        if (normTok[0] !== entry.normalizedTerm[0]) continue;
        const dist = levenshteinDistance(normTok, entry.normalizedTerm);
        if (dist === 1) {
          matches.push({
            entityId: entry.entityId,
            matchedText: tok[0],
            confidence: 0.86,
            startOffset: start,
            endOffset: end,
          });
          matchedEntities.add(entry.entityId);
          occupiedRanges.push({ start, end });
          break;
        }
      }
    }
  }

  return matches;
}

// ---------------------------------------------------------------------------
// Full Asynchronous NER + Alias Dictionary Extraction Pipeline
// ---------------------------------------------------------------------------

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function loadBlocklistSet(db: DatabaseSync): Set<string> {
  const rows = db
    .prepare("SELECT normalized_term FROM entity_blocklist")
    .all() as Array<{ normalized_term: string }>;
  return new Set(rows.map((r) => r.normalized_term));
}

function loadDictionaryEntries(db: DatabaseSync): {
  entries: DictionaryLookupEntry[];
  entityIdByNormalized: Map<string, number>;
} {
  const entityRows = db
    .prepare(
      "SELECT id, canonical_name, normalized_name, entity_type FROM entities ORDER BY id ASC",
    )
    .all() as Array<{
    id: number;
    canonical_name: string;
    normalized_name: string;
    entity_type: string;
  }>;

  const aliasRows = db
    .prepare(
      `SELECT ea.entity_id, ea.alias_text, ea.normalized_alias, e.canonical_name, e.entity_type
       FROM entity_aliases ea
       JOIN entities e ON e.id = ea.entity_id`,
    )
    .all() as Array<{
    entity_id: number;
    alias_text: string;
    normalized_alias: string;
    canonical_name: string;
    entity_type: string;
  }>;

  const entries: DictionaryLookupEntry[] = [];
  const entityIdByNormalized = new Map<string, number>();

  for (const row of entityRows) {
    const id = Number(row.id);
    entityIdByNormalized.set(row.normalized_name, id);
    entries.push({
      entityId: id,
      canonicalName: row.canonical_name,
      entityType: row.entity_type as EntityType,
      surfaceTerm: row.canonical_name,
      normalizedTerm: row.normalized_name,
    });
  }

  for (const row of aliasRows) {
    const id = Number(row.entity_id);
    entityIdByNormalized.set(row.normalized_alias, id);
    entries.push({
      entityId: id,
      canonicalName: row.canonical_name,
      entityType: row.entity_type as EntityType,
      surfaceTerm: row.alias_text,
      normalizedTerm: row.normalized_alias,
    });
  }

  return { entries, entityIdByNormalized };
}

/**
 * Runs local ONNX NER + exact/fuzzy alias dictionary extraction across bullets,
 * yielding between batches so Express stays responsive.
 * Strictly preserves `source = 'manual'` mentions and `review_status = 'reviewed'`.
 */
export async function runNerExtraction(
  db: DatabaseSync,
  options: NerExtractionOptions = {},
): Promise<NerExtractionResult> {
  const scope: NerScope = options.scope ?? "new_only";
  const requestedEngine: NerEngineMode =
    options.engine ??
    ((process.env.DEUXCER_NER_ENGINE as NerEngineMode | undefined) || "auto");
  const clock = options.now ?? (() => new Date());
  const batchSize = Math.max(5, Math.min(200, options.batchSize ?? 40));

  // Select target bullets
  const hasScannedTable = Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ner_scanned_bullets'",
      )
      .get(),
  );

  const bullets = (
    scope === "all"
      ? db
          .prepare("SELECT id, text FROM bullet_points ORDER BY id ASC")
          .all()
      : hasScannedTable
        ? db
            .prepare(
              `SELECT bp.id, bp.text
               FROM bullet_points bp
               WHERE NOT EXISTS (
                 SELECT 1 FROM ner_scanned_bullets ns
                 WHERE ns.bullet_id = bp.id
               )
               AND NOT EXISTS (
                 SELECT 1 FROM bullet_entity_mentions m
                 WHERE m.bullet_id = bp.id AND m.source IN ('ner', 'dictionary')
               )
               ORDER BY bp.id ASC`,
            )
            .all()
        : db
            .prepare(
              `SELECT bp.id, bp.text
               FROM bullet_points bp
               WHERE NOT EXISTS (
                 SELECT 1 FROM bullet_entity_mentions m
                 WHERE m.bullet_id = bp.id AND m.source IN ('ner', 'dictionary')
               )
               ORDER BY bp.id ASC`,
            )
            .all()
  ) as Array<{ id: number; text: string }>;

  const total = bullets.length;
  options.onProgress?.(0, total, total === 0 ? "No new bullets to scan" : "Initializing NER engine…");

  let activeAdapter: NerModelAdapter | null = null;
  let engineUsed = "dictionary_only";
  let fallbackReason: string | null = null;

  if (requestedEngine !== "dictionary_only") {
    if (options.adapter) {
      activeAdapter = options.adapter;
      engineUsed = options.adapter.engineName;
    } else if (requestedEngine === "heuristic") {
      activeAdapter = createHeuristicNerAdapter();
      engineUsed = activeAdapter.engineName;
    } else {
      // "auto" or "onnx": attempt local ONNX model via @huggingface/transformers
      const onnx = createOnnxNerAdapter();
      try {
        // Warm up once so any missing local cache / offline download error is handled gracefully
        if (total > 0) {
          await onnx.extract(bullets[0]!.text.slice(0, 64));
        }
        activeAdapter = onnx;
        engineUsed = onnx.engineName;
      } catch (err) {
        if (requestedEngine === "onnx") {
          throw err;
        }
        fallbackReason =
          err instanceof Error
            ? `ONNX model unavailable (${err.message}); used local heuristic + alias dictionary fallback.`
            : "ONNX model unavailable; used local heuristic + alias dictionary fallback.";
        activeAdapter = createHeuristicNerAdapter();
        engineUsed = "heuristic (auto-fallback)";
      }
    }
  }

  if (total === 0) {
    return {
      bulletsScanned: 0,
      mentionsInserted: 0,
      entitiesCreated: 0,
      dictionaryMatches: 0,
      nerMatches: 0,
      engineUsed,
      fallbackReason,
      cancelled: false,
    };
  }

  const blocklist = loadBlocklistSet(db);
  const { entries: dictEntries, entityIdByNormalized } = loadDictionaryEntries(db);

  let processed = 0;
  let mentionsInserted = 0;
  let entitiesCreated = 0;
  let dictionaryMatches = 0;
  let nerMatches = 0;
  let cancelled = false;

  const insertEntityStmt = db.prepare(`
    INSERT INTO entities (canonical_name, normalized_name, entity_type, review_status, notes, created_at, updated_at)
    VALUES (?, ?, ?, 'unreviewed', '', ?, ?)
  `);
  const deleteAutoMentionsStmt = db.prepare(`
    DELETE FROM bullet_entity_mentions
    WHERE bullet_id = ? AND source IN ('ner', 'dictionary')
  `);
  const selectManualEntityIdsStmt = db.prepare(`
    SELECT entity_id FROM bullet_entity_mentions
    WHERE bullet_id = ? AND source = 'manual'
  `);
  const insertMentionStmt = db.prepare(`
    INSERT INTO bullet_entity_mentions (
      bullet_id, entity_id, matched_text, source, confidence, start_offset, end_offset, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const markScannedStmt = hasScannedTable
    ? db.prepare(`
        INSERT OR REPLACE INTO ner_scanned_bullets (bullet_id, scanned_at, engine)
        VALUES (?, ?, ?)
      `)
    : null;

  for (let offset = 0; offset < total; offset += batchSize) {
    if (options.isCancelled?.()) {
      cancelled = true;
      break;
    }

    const slice = bullets.slice(offset, offset + batchSize);
    const extractedBatch: Array<{
      bulletId: number;
      dictHits: DictionaryMatch[];
      nerHits: RawNerSpan[];
    }> = [];

    if (activeAdapter?.extractBatch) {
      // Run ONNX inference in small micro-batches so cancellation stays responsive
      const microSize = 16;
      for (let mOff = 0; mOff < slice.length; mOff += microSize) {
        if (options.isCancelled?.()) {
          cancelled = true;
          break;
        }
        const micro = slice.slice(mOff, mOff + microSize);
        const batchSpans = await activeAdapter.extractBatch(micro.map((b) => b.text));
        for (let i = 0; i < micro.length; i += 1) {
          const bullet = micro[i]!;
          extractedBatch.push({
            bulletId: Number(bullet.id),
            dictHits: matchDictionaryEntities(bullet.text, dictEntries, blocklist),
            nerHits: batchSpans[i] ?? [],
          });
        }
      }
    } else {
      for (const bullet of slice) {
        if (options.isCancelled?.()) {
          cancelled = true;
          break;
        }
        const dictHits = matchDictionaryEntities(bullet.text, dictEntries, blocklist);
        const nerHits = activeAdapter ? await activeAdapter.extract(bullet.text) : [];
        extractedBatch.push({
          bulletId: Number(bullet.id),
          dictHits,
          nerHits,
        });
      }
    }

    if (cancelled) break;

    const nowIso = clock().toISOString();
    withTransaction(db, () => {
      for (const item of extractedBatch) {
        markScannedStmt?.run(item.bulletId, nowIso, engineUsed);
        if (scope === "all") {
          // Clear previous auto mentions only; strictly preserve `source = 'manual'`!
          deleteAutoMentionsStmt.run(item.bulletId);
        }

        const manualRows = selectManualEntityIdsStmt.all(item.bulletId) as Array<{
          entity_id: number;
        }>;
        const alreadyLinked = new Set<number>(
          manualRows.map((r) => Number(r.entity_id)),
        );

        // 1. Insert dictionary matches (exact + fuzzy alias resolution)
        for (const hit of item.dictHits) {
          if (alreadyLinked.has(hit.entityId)) continue;
          insertMentionStmt.run(
            item.bulletId,
            hit.entityId,
            hit.matchedText,
            "dictionary",
            hit.confidence,
            hit.startOffset,
            hit.endOffset,
            nowIso,
          );
          alreadyLinked.add(hit.entityId);
          dictionaryMatches += 1;
          mentionsInserted += 1;
        }

        // 2. Insert NER spans (resolve to existing canonical/alias, else create unreviewed entity)
        for (const span of item.nerHits) {
          const cleaned = cleanEntitySurface(span.text);
          const norm = normalizeEntityKey(cleaned);
          if (!norm || blocklist.has(norm) || detectLocalNoiseReason(cleaned)) {
            continue;
          }

          let entityId = entityIdByNormalized.get(norm);
          if (entityId === undefined) {
            const res = insertEntityStmt.run(
              cleaned,
              norm,
              span.entityType,
              nowIso,
              nowIso,
            );
            entityId = Number(res.lastInsertRowid);
            entityIdByNormalized.set(norm, entityId);
            dictEntries.push({
              entityId,
              canonicalName: cleaned,
              entityType: span.entityType,
              surfaceTerm: cleaned,
              normalizedTerm: norm,
            });
            entitiesCreated += 1;
          }

          if (alreadyLinked.has(entityId)) continue;
          insertMentionStmt.run(
            item.bulletId,
            entityId,
            cleaned,
            "ner",
            span.confidence,
            span.startOffset,
            span.endOffset,
            nowIso,
          );
          alreadyLinked.add(entityId);
          nerMatches += 1;
          mentionsInserted += 1;
        }
      }
    });

    processed += extractedBatch.length;
    options.onProgress?.(
      processed,
      total,
      `Scanned ${processed}/${total} bullets (${mentionsInserted} mentions)`,
    );
    await yieldEventLoop();
  }

  return {
    bulletsScanned: processed,
    mentionsInserted,
    entitiesCreated,
    dictionaryMatches,
    nerMatches,
    engineUsed,
    fallbackReason,
    cancelled,
  };
}
