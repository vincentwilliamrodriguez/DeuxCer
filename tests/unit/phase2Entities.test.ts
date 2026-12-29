import { describe, expect, it } from "vitest";
import {
  buildMinimalContextSnippet,
  cleanEntitySurface,
  detectLocalNoiseReason,
  detectLookalikeReason,
  isAmbiguousEntity,
  levenshteinDistance,
  normalizeEntityKey,
} from "../../server/src/entities/nerPreFilter.js";
import {
  aggregateBioTokenPredictions,
  createHeuristicNerAdapter,
  matchDictionaryEntities,
  refineEntityType,
  type DictionaryLookupEntry,
  type TransformersTokenPrediction,
} from "../../server/src/entities/nerExtractor.js";
import {
  buildEntityHighlightSegments,
  computeEntityMergeSimilarity,
  findSmartCaseMatches,
} from "../../shared/smartMatch.js";
import { ENTITY_TYPE_LABELS } from "../../shared/constants.js";

describe("Phase 2 NER pre-filter & clustering utilities", () => {
  it("normalizes surface names, strips possessives & punctuation, and filters noise", () => {
    expect(cleanEntitySurface("  Elena's, ")).toBe("Elena");
    expect(normalizeEntityKey("Cedar   Street Roasters’s.")).toBe(
      "cedar street roasters",
    );

    expect(detectLocalNoiseReason("Tuesday")).toMatch(/Weekday/i);
    expect(detectLocalNoiseReason("December")).toMatch(/Month/i);
    expect(detectLocalNoiseReason("45%")).toMatch(/number|measurement/i);
    expect(detectLocalNoiseReason("Module 8")).toMatch(/section|boilerplate/i);
    expect(detectLocalNoiseReason("Accomplishments for today:")).toMatch(
      /boilerplate/i,
    );
    expect(detectLocalNoiseReason("a")).toMatch(/Too short/i);

    expect(detectLocalNoiseReason("Elena")).toBeNull();
    expect(detectLocalNoiseReason("Mom")).toBeNull();
    expect(detectLocalNoiseReason("Dad")).toBeNull();
    expect(detectLocalNoiseReason("Cedar Street Roasters")).toBeNull();
    expect(detectLocalNoiseReason("Plus Ultra Fitness Gym")).toBeNull();
  });

  it("computes Levenshtein distance and detects look-alike entity variants", () => {
    expect(levenshteinDistance("elena", "elena")).toBe(0);
    expect(levenshteinDistance("elena", "elenaa")).toBe(1);
    expect(levenshteinDistance("jordan", "jordyn")).toBe(1);

    expect(detectLookalikeReason("Elena", "Elena R.")).toMatch(/Shared token/i);
    expect(detectLookalikeReason("Jordan", "Jordyn")).toMatch(/Close spelling/i);
    expect(detectLookalikeReason("PUF", "Plus Ultra Fitness")).toMatch(
      /Initials|acronym/i,
    );
    expect(detectLookalikeReason("Cedar Street Roasters", "Harbor Park")).toBeNull();
  });

  it("identifies ambiguous names and builds bounded minimal context snippets", () => {
    expect(isAmbiguousEntity("Sam", "PERSON", false)).toBe(true);
    expect(isAmbiguousEntity("CNB", "ORG", false)).toBe(true);
    expect(isAmbiguousEntity("Northside Athletics", "FAC", false)).toBe(false);
    expect(isAmbiguousEntity("Northside Athletics", "FAC", true)).toBe(true);

    const longText =
      "Started the day early with a long walk, then met Elena at Cedar Street Roasters to discuss the entire quarterly systems architecture roadmap and benchmarks in detail.";
    const snippet = buildMinimalContextSnippet(longText, "Elena", 80);
    expect(snippet.length).toBeLessThanOrEqual(84);
    expect(snippet).toContain("Elena");
  });
});

describe("Phase 2 NER extractor & alias dictionary matcher", () => {
  it("maps BIO ONNX labels and contextual cues to the 9-type taxonomy", () => {
    expect(refineEntityType("B-PER", "Elena")).toBe("PERSON");
    expect(refineEntityType("I-ORG", "Cedar Street Roasters")).toBe("FAC");
    expect(refineEntityType("ORG", "Anthropic Inc")).toBe("ORG");
    expect(refineEntityType("LOC", "Harbor Park")).toBe("LOC");
    expect(refineEntityType("LOC", "Portland", "about his move to ")).toBe("GPE");
    expect(refineEntityType("MISC", "Robotics Meetup")).toBe("EVENT");
  });

  it("matches exact canonicals, aliases, and bounded fuzzy typos while honoring blocklist", () => {
    const dict: DictionaryLookupEntry[] = [
      {
        entityId: 1,
        canonicalName: "Elena",
        entityType: "PERSON",
        surfaceTerm: "Elena",
        normalizedTerm: "elena",
      },
      {
        entityId: 1,
        canonicalName: "Elena",
        entityType: "PERSON",
        surfaceTerm: "Ellie",
        normalizedTerm: "ellie",
      },
      {
        entityId: 2,
        canonicalName: "Northside Athletics",
        entityType: "FAC",
        surfaceTerm: "Northside Athletics",
        normalizedTerm: "northside athletics",
      },
      {
        entityId: 3,
        canonicalName: "IgnoredTerm",
        entityType: "ORG",
        surfaceTerm: "IgnoredTerm",
        normalizedTerm: "ignoredterm",
      },
    ];
    const blocklist = new Set(["ignoredterm"]);

    const exact = matchDictionaryEntities(
      "Trained with Ellie at Northside Athletics and saw IgnoredTerm.",
      dict,
      blocklist,
    );
    expect(exact.map((m) => m.entityId).sort()).toEqual([1, 2]);

    // Bounded fuzzy match (1-char typo on 5+ char term)
    const fuzzy = matchDictionaryEntities(
      "Shared roadmap notes with Elenaa today.",
      dict,
      blocklist,
    );
    expect(fuzzy).toHaveLength(1);
    expect(fuzzy[0]!.entityId).toBe(1);
    expect(fuzzy[0]!.matchedText).toBe("Elenaa");
    expect(fuzzy[0]!.confidence).toBeLessThan(1);
  });

  it("extracts proper nouns and acronyms deterministically with heuristic fallback adapter", async () => {
    const adapter = createHeuristicNerAdapter();
    const spans = await adapter.extract(
      "Met Jordan and Priya at Cedar Street Roasters before the CNB review in Portland.",
    );
    const names = spans.map((s) => s.text);
    expect(names).toContain("Cedar Street Roasters");
    expect(names).toContain("CNB");
    expect(names).toContain("Jordan");
    expect(names).toContain("Priya");
    expect(names).toContain("Portland");
    // Must not extract sentence-start verb "Met"
    expect(names).not.toContain("Met");
  });

  it("reconstructs whole WordPiece entities across mid-word BIO flips and aligns offsets/contextBefore", () => {
    const text =
      "Met Elena and Jordan at Cedar Street Roasters in Portland for the Robotics Meetup.";
    // Exact raw token shape returned by Xenova/bert-base-NER under aggregation_strategy: "none"
    const rawTokens: TransformersTokenPrediction[] = [
      { entity: "B-PER", score: 0.996, index: 2, word: "Elena" },
      { entity: "B-PER", score: 0.989, index: 4, word: "Jordan" },
      { entity: "B-LOC", score: 0.734, index: 6, word: "Cedar" },
      { entity: "I-LOC", score: 0.583, index: 7, word: "Street" },
      { entity: "I-LOC", score: 0.538, index: 8, word: "R" },
      { entity: "I-ORG", score: 0.806, index: 9, word: "##oast" },
      { entity: "I-ORG", score: 0.693, index: 10, word: "##ers" },
      { entity: "B-LOC", score: 0.994, index: 12, word: "Portland" },
      { entity: "B-MISC", score: 0.561, index: 15, word: "Robot" },
      { entity: "I-MISC", score: 0.520, index: 16, word: "##ics" },
      { entity: "I-MISC", score: 0.699, index: 17, word: "Meet" },
      { entity: "I-ORG", score: 0.688, index: 18, word: "##up" },
      // Orphan ## fragment whose preceding token was O (index 25 != 19) must be discarded
      { entity: "I-ORG", score: 0.91, index: 25, word: "##fragment" },
    ];

    const spans = aggregateBioTokenPredictions(text, rawTokens);
    expect(spans.map((s) => ({ text: s.text, type: s.entityType }))).toEqual([
      { text: "Elena", type: "PERSON" },
      { text: "Jordan", type: "PERSON" },
      { text: "Cedar Street Roasters", type: "FAC" },
      { text: "Portland", type: "GPE" },
      { text: "Robotics Meetup", type: "EVENT" },
    ]);

    // Exact character offsets aligned back to source text
    const roasters = spans.find((s) => s.text === "Cedar Street Roasters")!;
    expect(text.slice(roasters.startOffset!, roasters.endOffset!)).toBe(
      "Cedar Street Roasters",
    );
    const portland = spans.find((s) => s.text === "Portland")!;
    expect(text.slice(portland.startOffset!, portland.endOffset!)).toBe("Portland");
  });

  it("matches entities with smart-case whole-word rules, highlights declaratively, and ranks merge similarity", () => {
    const text = "Talked to claire, then Claire again. CC called, not access or cc.";
    const spans = findSmartCaseMatches(text, ["Claire", "CC"]);
    expect(spans.map((s) => s.matchedText)).toEqual(["claire", "Claire", "CC"]);

    const segments = buildEntityHighlightSegments(text, ["Claire", "CC"]);
    expect(segments.filter((s) => s.matched).map((s) => s.text)).toEqual([
      "claire",
      "Claire",
      "CC",
    ]);

    expect(ENTITY_TYPE_LABELS.GPE).toBe("Geopolitical");
    expect(ENTITY_TYPE_LABELS.FAC).toBe("Venue");
    expect(ENTITY_TYPE_LABELS.WORK_OF_ART).toBe("Media");
    expect(ENTITY_TYPE_LABELS.NORP).toBe("Group");

    const source = { canonicalName: "Nicole", entityType: "PERSON" as const, aliases: [] };
    const simVariant = computeEntityMergeSimilarity(source, {
      canonicalName: "Nicole Anne",
      entityType: "PERSON",
      aliases: [],
    });
    const simUnrelated = computeEntityMergeSimilarity(source, {
      canonicalName: "Zuriel",
      entityType: "PERSON",
      aliases: [],
    });
    expect(simVariant).toBeGreaterThan(0.6);
    expect(simVariant).toBeGreaterThan(simUnrelated);
  });
});
