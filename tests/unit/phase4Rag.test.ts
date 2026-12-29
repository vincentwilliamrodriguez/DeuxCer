import { describe, expect, it } from "vitest";
import {
  buildDeterministicRetrievalPlan,
  expandPlanWithOllama,
  extractDateRangesFromQuestion,
  extractKeywordsFromQuestion,
  testOllamaConnection,
  type PlannerCatalog,
} from "../../server/src/rag/queryPlanner.js";
import {
  computeReciprocalRankFusion,
  cosineSimilarity,
  createDeterministicHashEmbeddingAdapter,
  decodeFloat32Vector,
  encodeFloat32Vector,
  normalizeVector,
} from "../../server/src/rag/ragEmbeddings.js";
import { buildSafeFtsOrQuery } from "../../server/src/rag/ragRetriever.js";
import { buildRagPromptResponse } from "../../server/src/rag/ragPromptBuilder.js";

const SAMPLE_CATALOG: PlannerCatalog = {
  entities: [
    {
      id: 1,
      canonicalName: "Elena",
      entityType: "PERSON",
      wikiPageId: 101,
      aliases: ["Ellie"],
    },
    {
      id: 2,
      canonicalName: "IM",
      entityType: "ORG",
      wikiPageId: null,
      aliases: [],
    },
    {
      id: 3,
      canonicalName: "Northside Athletics",
      entityType: "FAC",
      wikiPageId: 102,
      aliases: ["Northside Gym"],
    },
  ],
  lifeEvents: [
    {
      id: 10,
      title: "Quarterly Roadmap & Architecture Sprint",
      startDate: "2026-11-10",
      endDate: "2026-11-18",
      category: "project",
      wikiPageId: 201,
      aliases: ["Autumn Sprint"],
    },
  ],
  wikiPages: [
    {
      id: 101,
      targetType: "entity",
      targetId: 1,
      title: "Elena",
      entityType: "PERSON",
      category: null,
    },
    {
      id: 102,
      targetType: "entity",
      targetId: 3,
      title: "Northside Athletics",
      entityType: "FAC",
      category: null,
    },
    {
      id: 201,
      targetType: "life_event",
      targetId: 10,
      title: "Quarterly Roadmap & Architecture Sprint",
      entityType: null,
      category: "project",
    },
  ],
  moodNames: ["rad", "good", "meh", "anxious", "bad", "awful"],
};

describe("Phase 4 — Glass-Box RAG Query Planner (unit)", () => {
  const anchorNow = new Date("2026-12-25T12:00:00Z");

  it("extracts natural-language date ranges accurately and rejects invalid dates", () => {
    expect(extractDateRangesFromQuestion("What happened in December 2025?", anchorNow)).toEqual([
      { from: "2025-12-01", to: "2025-12-31", label: "December 2025" },
    ]);

    expect(extractDateRangesFromQuestion("Compare 2024 trends", anchorNow)).toEqual([
      { from: "2024-01-01", to: "2024-12-31", label: "2024" },
    ]);

    expect(extractDateRangesFromQuestion("How was my energy last 30 days?", anchorNow)).toEqual([
      { from: "2026-11-26", to: "2026-12-25", label: "last 30 days" },
    ]);

    expect(extractDateRangesFromQuestion("Progress since Sep 2025", anchorNow)).toEqual([
      { from: "2025-09-01", to: "2026-12-25", label: "since Sep 2025" },
    ]);

    expect(
      extractDateRangesFromQuestion("Between 2025-10-01 and 2025-12-31", anchorNow),
    ).toEqual([
      { from: "2025-10-01", to: "2025-12-31", label: "Between 2025-10-01 and 2025-12-31" },
    ]);

    expect(
      extractDateRangesFromQuestion("Oct to Dec 2025 burnout check", anchorNow),
    ).toEqual([
      { from: "2025-10-01", to: "2025-12-31", label: "Oct to Dec 2025" },
    ]);

    // Cross-year Month+Year to Month+Year range must stay ONE contiguous range (not skip Dec 2025)
    expect(
      extractDateRangesFromQuestion("from Nov 2025 to Jan 2026", anchorNow),
    ).toEqual([
      { from: "2025-11-01", to: "2026-01-31", label: "from Nov 2025 to Jan 2026" },
    ]);

    // Comma-less Month Day Year must match exact day, not fall through to full year 2025
    expect(
      extractDateRangesFromQuestion("What happened on December 18 2025?", anchorNow),
    ).toEqual([
      { from: "2025-12-18", to: "2025-12-18", label: "December 18 2025" },
    ]);

    // Invalid calendar date should be safely ignored
    expect(extractDateRangesFromQuestion("Check 2025-02-30 please", anchorNow)).toEqual([]);
  });

  it("extracts quoted phrases and non-stopword topical keywords cleanly without leaking ordinal days", () => {
    const kws = extractKeywordsFromQuestion(
      'Why did "coffee walk" and burnout spike on December 18th, 2025 with Elena?',
      ["Elena"],
    );
    expect(kws).toEqual(["coffee walk", "burnout", "spike"]);
    expect(kws).not.toContain("18th");
  });

  it("matches entities/aliases smart-case, auto-attaches Wiki pages & Life Event spans, and surfaces semantic suggestions", () => {
    // "I'm" must NOT match short case-sensitive entity "IM"; "ellie" matches "Elena"; "Autumn Sprint" matches Life Event
    const t0 = performance.now();
    const res = buildDeterministicRetrievalPlan(
      "I'm wondering how ellie and the Autumn Sprint affected my sleep worries",
      SAMPLE_CATALOG,
      anchorNow,
      [
        { wikiPageId: 101, similarity: 0.91 }, // already selected -> should not duplicate in suggested
        { wikiPageId: 102, similarity: 0.68 }, // unnamed -> should appear in suggestedWikiPages
      ],
    );
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(15);
    expect(res.plan.entityIds).toEqual([1]); // Elena matched, IM NOT matched
    expect(res.plan.lifeEventIds).toEqual([10]);
    expect(res.plan.wikiPageIds).toEqual([101, 201]);
    expect(res.plan.dateRanges).toEqual([
      {
        from: "2026-11-10",
        to: "2026-11-18",
        label: "Quarterly Roadmap & Architecture Sprint",
      },
    ]);
    expect(res.plan.keywords).toContain("sleep");
    expect(res.suggestedWikiPages.map((w) => w.id)).toEqual([102]);
  });

  it("omits moodFilter and bulletTypes from returned Retrieval Plan (FR-RAG-02)", () => {
    const res = buildDeterministicRetrievalPlan(
      "What caused my worst days and worries in 2026?",
      SAMPLE_CATALOG,
      anchorNow,
    );
    expect("moodFilter" in res.plan).toBe(false);
    expect("bulletTypes" in res.plan).toBe(false);
  });
});

describe("Phase 4 — Vector Encoding, Cosine Similarity, RRF & FTS5 Escaping (unit)", () => {
  it("round-trips Float32Array BLOBs even across unaligned Uint8Array slices", () => {
    const raw = normalizeVector([0.5, -1.25, 3.0, 0.0, 0.75]);
    const encoded = encodeFloat32Vector(raw);

    // Embed encoded bytes inside a larger buffer at a non-multiple-of-4 byteOffset
    const padded = new Uint8Array(encoded.byteLength + 3);
    padded.set(encoded, 3);
    const sliced = padded.subarray(3, 3 + encoded.byteLength);

    const decoded = decodeFloat32Vector(sliced);
    expect(decoded.length).toBe(raw.length);
    for (let i = 0; i < raw.length; i += 1) {
      expect(decoded[i]).toBeCloseTo(raw[i]!, 5);
    }
  });

  it("computes cosine similarity and deterministic hash embeddings accurately", async () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1, 5);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 5);
    expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 5);
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);

    const adapter = createDeterministicHashEmbeddingAdapter(128);
    const v1 = await adapter.embed("strength training gym workout barbell");
    const v2 = await adapter.embed("gym workout strength training routine");
    const v3 = await adapter.embed("tax paperwork spreadsheet quarterly invoice");

    expect(cosineSimilarity(v1, v2)).toBeGreaterThan(cosineSimilarity(v1, v3));
    expect(cosineSimilarity(v1, v2)).toBeGreaterThan(0.5);
  });

  it("fuses ranked channels via Reciprocal Rank Fusion (k = 60)", () => {
    const scores = computeReciprocalRankFusion(
      [
        [{ key: "docA" }, { key: "docB" }, { key: "docA" }], // duplicate docA ignored within list
        [{ key: "docB" }, { key: "docC" }],
      ],
      60,
    );
    // docB appears at rank 2 + rank 1 -> 1/62 + 1/61
    // docA appears at rank 1 only -> 1/61
    expect(scores.get("docB")!).toBeCloseTo(1 / 62 + 1 / 61, 6);
    expect(scores.get("docA")!).toBeCloseTo(1 / 61, 6);
    expect(scores.get("docB")!).toBeGreaterThan(scores.get("docA")!);
    expect(scores.get("docA")!).toBeGreaterThan(scores.get("docC")!);
  });

  it("escapes arbitrary punctuation and FTS operators safely", () => {
    expect(buildSafeFtsOrQuery(["burn-out", "OR", 'say "hi"', "(test)"])).toBe(
      '"burn-out" OR "OR" OR "say hi" OR "test"',
    );
    expect(buildSafeFtsOrQuery(["", "   ", "***"])).toBeNull();
  });
});

describe("Phase 4 — Optional Local Ollama Helpers (unit)", () => {
  it("validates URLs and reports available local models in testOllamaConnection", async () => {
    const bad = await testOllamaConnection("ftp://localhost:11434");
    expect(bad.ok).toBe(false);

    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({ models: [{ name: "llama3.2:latest" }, { name: "qwen2.5:7b" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const ok = await testOllamaConnection("http://127.0.0.1:11434", "llama3.2", mockFetch);
    expect(ok.ok).toBe(true);
    expect(ok.availableModels).toEqual(["llama3.2:latest", "qwen2.5:7b"]);
  });

  it("parses Local Ollama expansion JSON and deduplicates existing keywords & Wiki pages", async () => {
    const mockFetch: typeof fetch = (async () =>
      new Response(
        JSON.stringify({
          response:
            '```json\n{"keywords": ["burnout", "fatigue", "overwork"], "wikiTitles": ["Elena", "Northside Athletics"]}\n```',
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const expanded = await expandPlanWithOllama(
      "Why was I experiencing burnout?",
      {
        keywords: ["burnout"],
        entityIds: [1],
        lifeEventIds: [],
        wikiPageIds: [101],
        dateRanges: [],
      },
      { baseUrl: "http://127.0.0.1:11434", model: "llama3.2", enabled: true },
      SAMPLE_CATALOG.wikiPages,
      mockFetch,
    );

    expect(expanded.suggestedKeywords).toEqual(["fatigue", "overwork"]);
    expect(expanded.suggestedWikiPageIds).toEqual([102]);
    expect(expanded.modelUsed).toBe("llama3.2");

    await expect(
      expandPlanWithOllama(
        "test",
        {
          keywords: [],
          entityIds: [],
          lifeEventIds: [],
          wikiPageIds: [],
          dateRanges: [],
        },
        { baseUrl: "http://127.0.0.1:11434", model: "llama3.2", enabled: false },
        [],
        mockFetch,
      ),
    ).rejects.toThrow(/disabled/i);
  });

  it("uses genuine, conversational, minimal-meta, limited-dates guidelines with no rigid follow-up structure", () => {
    const res = buildRagPromptResponse({
      question: "How did I handle stress this month?",
      plan: {
        keywords: ["stress"],
        entityIds: [],
        lifeEventIds: [],
        wikiPageIds: [],
        dateRanges: [],
      },
      retrieval: {
        candidates: [],
        wikiPages: [],
        matchTerms: ["stress"],
        baselineMood: 3.2,
        baselineMeaningfulness: 50,
        retrievalMode: "fts",
        excludedCount: 0,
      },
      statsSnapshot: null,
      wikiFirstCompression: true,
      includeAll: true,
      excerptMode: "focused",
      fullDayLimit: 10,
      pinnedDates: [],
    });

    expect(res.promptText).toContain("Be genuine and human");
    expect(res.promptText).toContain("NOT write like an objective Wikipedia article");
    expect(res.promptText).toContain("simple");
    expect(res.promptText).toContain("background evidence");
    expect(res.promptText).toContain("Limit date references");
    expect(res.promptText).toContain("No rigid structure on follow-ups");
    expect(res.promptText).not.toContain("cite supporting dates as `[YYYY-MM-DD]`");
  });
});
