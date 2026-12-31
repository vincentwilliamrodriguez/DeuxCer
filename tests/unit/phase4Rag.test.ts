import { describe, expect, it } from "vitest";
import {
  buildDeterministicRetrievalPlan,
  extractDateRangesFromQuestion,
  extractKeywordsFromQuestion,
  type PlannerCatalog,
} from "../../server/src/rag/queryPlanner.js";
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

    expect(
      extractDateRangesFromQuestion("from Nov 2025 to Jan 2026", anchorNow),
    ).toEqual([
      { from: "2025-11-01", to: "2026-01-31", label: "from Nov 2025 to Jan 2026" },
    ]);

    expect(
      extractDateRangesFromQuestion("What happened on December 18 2025?", anchorNow),
    ).toEqual([
      { from: "2025-12-18", to: "2025-12-18", label: "December 18 2025" },
    ]);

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

  it("matches entities/aliases smart-case and auto-attaches Wiki pages & Life Event spans", () => {
    const t0 = performance.now();
    const res = buildDeterministicRetrievalPlan(
      "I'm wondering how ellie and the Autumn Sprint affected my sleep worries",
      SAMPLE_CATALOG,
      anchorNow,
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

describe("Phase 4 — FTS5 Escaping & Conversational Guidelines (unit)", () => {
  it("escapes arbitrary punctuation and FTS operators safely", () => {
    expect(buildSafeFtsOrQuery(["burn-out", "OR", 'say "hi"', "(test)"])).toBe(
      '"burn-out" OR "OR" OR "say hi" OR "test"',
    );
    expect(buildSafeFtsOrQuery(["", "   ", "***"])).toBeNull();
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
