import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  computeInfoDiff,
  computeLineDiff,
  estimateTokens,
  extractDateCitations,
  extractPlainExcerpt,
  extractWikiLinkTokens,
  normalizeWikiMarkdown,
  parseStrictWikiRelayJson,
  parseWikiRelayResponse,
  stripOuterMarkdownFences,
} from "../../server/src/wiki/wikiLinks.js";
import {
  buildHybridExcerpt,
  buildWikiPromptText,
  formatEvidenceLine,
  getTemplateGroupForTarget,
  selectFullTextDates,
  selectStratifiedEvidence,
  type EvidenceBulletCandidate,
} from "../../server/src/wiki/wikiPromptRelay.js";
import {
  extractTocHeadings,
  markdownToTipTapDoc,
  tipTapDocToMarkdown,
  WikiMarkdownArticle,
} from "../../src/components/wikiMarkdown.js";

function makeCandidate(
  id: number,
  entryDate: string,
  overrides: Partial<EvidenceBulletCandidate> = {},
): EvidenceBulletCandidate {
  return {
    bulletId: id,
    journalId: id,
    entryDate,
    entryTime: "20:00",
    bulletIndex: 0,
    bulletType: "main",
    text: `Journal bullet #${id} mentioning Elena on ${entryDate}.`,
    moodName: "meh",
    moodValue: 3.0,
    meaningfulness: 50,
    occurrenceCount: 1,
    isLifeEventLinked: false,
    ...overrides,
  };
}

describe("Phase 3 Unit — wikiLinks utilities", () => {
  it("extracts unique [[Wiki-Links]] including pipe display syntax while ignoring fenced code blocks", () => {
    const md = [
      "Met [[Elena]] and [[Northside Athletics|the gym]] with [[elena]].",
      "```markdown",
      "Ignore [[CodeBlockEntity]] here",
      "```",
      "Later attended [[Autumn Sprint]].",
    ].join("\n");

    expect(extractWikiLinkTokens(md)).toEqual([
      "Elena",
      "Northside Athletics",
      "Autumn Sprint",
    ]);
  });

  it("extracts valid [YYYY-MM-DD] citations and rejects invalid calendar dates or double-bracket links", () => {
    const md =
      "Started on [2026-12-14], repeated [2026-12-14], invalid [2026-02-30], link [[2026-12-15]], valid [2026-12-16].";
    expect(extractDateCitations(md)).toEqual(["2026-12-14", "2026-12-16"]);
  });

  it("strips outer ```markdown fences while preserving inner code blocks", () => {
    const wrapped = [
      "```markdown",
      "Lead paragraph about [[Elena]].",
      "",
      "## Notes",
      "```",
      "inner code sample",
      "```",
      "```",
    ].join("\n");

    const cleaned = stripOuterMarkdownFences(wrapped);
    expect(cleaned.startsWith("Lead paragraph about [[Elena]].")).toBe(true);
    expect(cleaned).toContain("inner code sample");
    expect(cleaned.endsWith("```")).toBe(true);

    expect(stripOuterMarkdownFences("Plain paragraph")).toBe("Plain paragraph");
  });

  it("computes accurate line-level diffs and token estimates", () => {
    const diff = computeLineDiff(
      "Lead v1\n\n## Timeline\n- Old item",
      "Lead v1\n\n## Timeline\n- New item\n- Extra item",
    );
    expect(diff.stats).toEqual({ added: 2, removed: 1, unchanged: 3 });
    expect(diff.diffLines.some((l) => l.kind === "removed" && l.text === "- Old item")).toBe(true);
    expect(diff.diffLines.some((l) => l.kind === "added" && l.text === "- Extra item")).toBe(true);

    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("12345")).toBe(2);
    expect(extractPlainExcerpt("## Heading\nMet **[[Elena]]** today.", 80)).toContain("Elena");
  });
});

describe("Phase 3 Unit — Wiki Prompt Relay templates, stratification & hybrid excerpting", () => {
  it("maps all 9 entity types and life_event to the 5 hardcoded template groups", () => {
    const personTemplate = getTemplateGroupForTarget("entity", "PERSON");
    expect(personTemplate.id).toBe("person");
    expect(personTemplate.sections[0]).toBe("Background & How We Met");
    expect(personTemplate.sections[1]).toBe("Personality");
    expect(getTemplateGroupForTarget("entity", "ORG").id).toBe("organization");
    expect(getTemplateGroupForTarget("entity", "NORP").id).toBe("organization");
    expect(getTemplateGroupForTarget("entity", "LOC").id).toBe("place");
    expect(getTemplateGroupForTarget("entity", "GPE").id).toBe("place");
    expect(getTemplateGroupForTarget("entity", "FAC").id).toBe("place");
    expect(getTemplateGroupForTarget("entity", "PRODUCT").id).toBe("product");
    expect(getTemplateGroupForTarget("entity", "WORK_OF_ART").id).toBe("product");
    expect(getTemplateGroupForTarget("entity", "EVENT").id).toBe("event");
    expect(getTemplateGroupForTarget("life_event", null).id).toBe("event");
  });

  it("uses Chronological Strata + Salience Ranking reserving anchors and emitting chronological order", () => {
    const candidates: EvidenceBulletCandidate[] = [];
    for (let i = 1; i <= 60; i += 1) {
      const month = i <= 30 ? "11" : "12";
      const day = String(((i - 1) % 30) + 1).padStart(2, "0");
      candidates.push(
        makeCandidate(i, `2026-${month}-${day}`, {
          occurrenceCount: i === 25 ? 5 : 1,
          bulletType: i === 25 ? "event" : "main",
          moodValue: i === 40 ? 5.0 : 3.0,
          isLifeEventLinked: i === 15,
        }),
      );
    }

    const res = selectStratifiedEvidence(candidates, {
      targetType: "entity",
      maxBullets: 25,
      includeAll: false,
      baselineMood: 3.0,
      baselineMeaningfulness: 50,
    });

    expect(res.selected).toHaveLength(25);
    const ids = new Set(res.selected.map((c) => c.bulletId));
    // Anchors: earliest 2 (#1, #2), latest 3 (#58, #59, #60), Life Event linked (#15)
    expect(ids.has(1)).toBe(true);
    expect(ids.has(2)).toBe(true);
    expect(ids.has(58)).toBe(true);
    expect(ids.has(59)).toBe(true);
    expect(ids.has(60)).toBe(true);
    expect(ids.has(15)).toBe(true);
    // High salience candidate (#25: 5x occurrence + event type)
    expect(ids.has(25)).toBe(true);

    // Output is strictly chronological ascending
    for (let i = 1; i < res.selected.length; i += 1) {
      expect(
        res.selected[i]!.entryDate >= res.selected[i - 1]!.entryDate,
      ).toBe(true);
    }
  });

  it("guarantees pinnedDates under Bullet Cap and ranks auto Full-Text Days by salience (skipping short-only days)", () => {
    const longText = "This is a detailed main journal reflection about Elena. ".repeat(12).trim();
    expect(longText.length).toBeGreaterThan(350);

    const candidates: EvidenceBulletCandidate[] = [];
    for (let i = 1; i <= 30; i += 1) {
      const day = String(i).padStart(2, "0");
      candidates.push(
        makeCandidate(i, `2026-12-${day}`, {
          text:
            i === 10
              ? "Short note mentioning Elena."
              : longText,
          occurrenceCount: i === 10 ? 20 : i === 12 ? 6 : 1,
          isLifeEventLinked: i === 14,
          moodValue: i === 18 ? 5.0 : 3.0,
          meaningfulness: i === 18 ? 95 : 50,
        }),
      );
    }

    // Guaranteed inclusion of pinned date even under a tiny cap of 5
    const stratified = selectStratifiedEvidence(candidates, {
      targetType: "entity",
      maxBullets: 5,
      includeAll: false,
      pinnedDates: ["2026-12-16"],
      baselineMood: 3.0,
      baselineMeaningfulness: 50,
    });
    expect(stratified.selected.some((c) => c.entryDate === "2026-12-16")).toBe(true);

    // Full-text day ranking over all 30 days with limit 2 + pinned 2026-12-16
    // Scores: Dec 12 = 24.0 (6× occ), Dec 18 = 10.7 (1× + mood/meaning spike), Dec 14 = 10.0 (1× + Life Event)
    const fullDates = selectFullTextDates(candidates, {
      fullDayLimit: 2,
      pinnedDates: ["2026-12-16"],
      baselineMood: 3.0,
      baselineMeaningfulness: 50,
    });
    // Pinned date included; short-only day (2026-12-10, 20×) skipped; top 2 long days (Dec 12 & Dec 18) picked
    expect(fullDates.has("2026-12-16")).toBe(true);
    expect(fullDates.has("2026-12-10")).toBe(false);
    expect(fullDates.has("2026-12-12")).toBe(true);
    expect(fullDates.has("2026-12-18")).toBe(true);
    expect(fullDates.size).toBe(3);

    // Increasing limit to 3 brings in the Life Event day (Dec 14)
    const fullDates3 = selectFullTextDates(candidates, {
      fullDayLimit: 3,
      pinnedDates: ["2026-12-16"],
      baselineMood: 3.0,
      baselineMeaningfulness: 50,
    });
    expect(fullDates3.has("2026-12-14")).toBe(true);
    expect(fullDates3.size).toBe(4);

    // fullDayLimit=0 returns only pinned dates present in selected
    const onlyPinned = selectFullTextDates(candidates, {
      fullDayLimit: 0,
      pinnedDates: ["2026-12-16", "2026-01-01"],
      baselineMood: 3.0,
      baselineMeaningfulness: 50,
    });
    expect([...onlyPinned]).toEqual(["2026-12-16"]);
  });

  it("performs Hybrid Excerpting: verbatim short/structured bullets, ±1-2 sentence windows on long Main Thought essays, and full toggle", () => {
    // 1. Long structured bullet (`event`) stays verbatim even > 350 chars
    const longEvent = "Significant event detail. ".repeat(20).trim();
    expect(
      buildHybridExcerpt(longEvent, "event", ["Elena"], "focused"),
    ).toBe(longEvent);

    // 2. Short Main Thought (<= 350 chars) stays verbatim
    const shortMain = "Brief reflection about Elena and our architecture review.";
    expect(
      buildHybridExcerpt(shortMain, "main", ["Elena"], "focused"),
    ).toBe(shortMain);

    // 3. Long Main Thought (> 350 chars) extracts disjoint windows around mentions joined with ` ... `
    const sentences = [
      "Sentence zero opens the morning routine with quiet focus and warm tea.",
      "Sentence one discusses database benchmarks and latency metrics across queries.",
      "Sentence two mentions Elena suggesting a simpler migration strategy for our release.",
      "Sentence three reflects on how clear that feedback felt during the call.",
      "Sentence four shifts to unrelated grocery errands in the afternoon.",
      "Sentence five describes folding laundry while listening to ambient music.",
      "Sentence six covers reading a chapter of a sci-fi novel before dinner.",
      "Sentence seven describes cooking roasted vegetables and rice for dinner.",
      "Sentence eight describes stretching and mobility drills after dinner.",
      "Sentence nine mentions Ellie texting a link to a helpful design article before bed.",
      "Sentence ten wraps up the evening with gratitude and calm energy.",
    ];
    const longEssay = sentences.join(" ");
    expect(longEssay.length).toBeGreaterThan(350);

    const focused = buildHybridExcerpt(
      longEssay,
      "main",
      ["Elena", "Ellie"],
      "focused",
    );
    expect(focused).toContain("Elena suggesting");
    expect(focused).toContain("Ellie texting");
    expect(focused).toContain(" ... ");
    expect(focused).not.toContain("folding laundry");
    expect(focused.length).toBeLessThan(longEssay.length);

    // 4. Full mode keeps everything verbatim
    expect(
      buildHybridExcerpt(longEssay, "main", ["Elena", "Ellie"], "full"),
    ).toBe(longEssay);
  });

  it("formats evidence lines with/without occurrence count and builds Full & Incremental prompts", () => {
    const lineWithOcc = formatEvidenceLine(
      makeCandidate(1, "2026-12-13", {
        bulletType: "main",
        moodName: "meh",
        moodValue: 3.1,
        occurrenceCount: 4,
      }),
      "Met Elena for coffee.",
    );
    expect(lineWithOcc).toBe(
      "[2026-12-13 | Main Thought | mood: meh (3.1) | 4×] Met Elena for coffee.",
    );

    const lineWithoutOcc = formatEvidenceLine(
      makeCandidate(2, "2026-12-14", {
        bulletType: "event",
        moodName: "good",
        moodValue: 4.0,
        occurrenceCount: null,
      }),
      "Launched the roadmap sprint.",
    );
    expect(lineWithoutOcc).toBe(
      "[2026-12-14 | Event | mood: good (4.0)] Launched the roadmap sprint.",
    );

    const prompt = buildWikiPromptText({
      targetType: "entity",
      title: "Elena",
      entityType: "PERSON",
      category: null,
      aliases: ["Ellie"],
      mode: "incremental",
      existingBodyMd: "Elena is a close product collaborator.",
      lastDraftedAt: "2026-12-12T00:00:00Z",
      letAiDecide: false,
      templateSections: ["Background & How We Met", "Key Moments & Timeline"],
      customHeadings: ["Shared Projects"],
      customInstructions: "Keep prose concise and encyclopedic.",
      headerStats: {
        totalMentions: 12,
        dayCount: 9,
        firstSeen: "2026-10-01",
        lastSeen: "2026-12-14",
        avgMood: 3.85,
        moodLift: 0.35,
        avgMeaningfulness: 62.5,
        topActivities: ["coffee", "coding"],
      },
      coOccurringNames: ["Jordan", "Autumn Sprint"],
      evidenceLines: [lineWithOcc],
      totalAvailableBullets: 1,
      excerptMode: "focused",
    });

    expect(prompt.promptText).toContain("Mandatory Lead Paragraph");
    expect(prompt.promptText).toContain("Hybrid Two-Part Format");
    expect(prompt.promptText).toContain("Thorough Wikipedia-Length Depth");
    expect(prompt.promptText).toContain("No Meta-Stats");
    expect(prompt.promptText).toContain("NO `[[Wiki-Links]]`, NO Markdown links, and NO `[YYYY-MM-DD]` date citations");
    expect(prompt.promptText).toContain("NEVER include `[[Wiki-Links]]`, Markdown links, or `[YYYY-MM-DD]` citations inside the top `Info` JSON array");
    expect(prompt.promptText).toContain("No Backticks");
    expect(prompt.promptText).toContain("Tight, Post-Punctuation, No Backticks");
    expect(prompt.promptText).toContain("NO tables");
    expect(prompt.promptText).toContain("blockquotes");
    expect(prompt.promptText).toContain("in this exact order");
    expect(prompt.promptText).toContain("Background & How We Met");
    expect(prompt.promptText).toContain("Shared Projects");
    expect(prompt.promptText).toContain("[[Jordan]]");
    expect(prompt.promptText).toContain("Existing Wiki Article & Info");
    expect(prompt.promptText).toContain("Keep prose concise and encyclopedic.");
    expect(prompt.estimatedTokens).toBe(estimateTokens(prompt.promptText));
  });

  it("normalizes backticked [[Wiki-Links]] & dates, collapses spaces between citations, and parses hybrid + legacy responses", () => {
    const raw =
      "Met `[[Claire]]` on `[2024-08-30]`, `[2024-09-26, 2024-09-27]` and [2024-10-01] [2024-10-02] [2024-10-03]. Saw `code`.\n```\n`[[Keep]]` `[2024-08-30]` [2024-08-30] [2024-09-26]\n```";
    const norm = normalizeWikiMarkdown(raw);
    expect(norm).toContain("Met [[Claire]] on [2024-08-30], [2024-09-26][2024-09-27] and [2024-10-01][2024-10-02][2024-10-03].");
    expect(norm).toContain("`code`");
    expect(norm).toContain("`[[Keep]]` `[2024-08-30]` [2024-08-30] [2024-09-26]");

    // Primary: Hybrid two-part format (```json Info array + raw unescaped Markdown)
    const hybrid = parseWikiRelayResponse(
      '```json\n[{"label":"Role","value":"Friend"}]\n```\n\nSaw `[[Claire]]` on "quoted" lines.[2024-08-30] [2024-09-26]',
    );
    expect(hybrid.info).toEqual([{ label: "Role", value: "Friend" }]);
    expect(hybrid.bodyMd).toBe('Saw [[Claire]] on "quoted" lines.[2024-08-30][2024-09-26]');

    // Legacy JSON object compatibility
    const parsed = parseStrictWikiRelayJson(
      '```json\n{"info":[{"label":"Role","value":"Friend"}],"bodyMd":"Saw `[[Claire]]` [2024-08-30, 2024-09-26]."}\n```',
    );
    expect(parsed.info).toEqual([{ label: "Role", value: "Friend" }]);
    expect(parsed.bodyMd).toBe("Saw [[Claire]] [2024-08-30][2024-09-26].");

    expect(() => parseWikiRelayResponse("Plain markdown response")).toThrow(/Info array block/i);
    expect(() => parseWikiRelayResponse("```json\n[bad json\n```\n\nBody")).toThrow(/parse the leading JSON/i);
    expect(() => parseWikiRelayResponse('```json\n[{"label":"A","value":"B"}]\n```')).toThrow(/no Markdown article body/i);
    expect(() => parseStrictWikiRelayJson("Plain markdown response")).toThrow(/strict JSON/i);
    expect(() => parseStrictWikiRelayJson('{"info":[]}')).toThrow(/bodyMd/i);
    expect(() => parseStrictWikiRelayJson('{"bodyMd":"Hello"}')).toThrow(/JSON array/i);

    const infoDiff = computeInfoDiff(
      [{ label: "Role", value: "Old" }, { label: "City", value: "Manila" }],
      [{ label: "Role", value: "New" }, { label: "Status", value: "Active" }],
    );
    expect(infoDiff.map((d) => `${d.kind}:${d.label}`)).toEqual([
      "changed:Role",
      "added:Status",
      "removed:City",
    ]);
  });

  it("round-trips canonical Markdown through TipTap JSON and extracts H2/H3 TOC headings", () => {
    const md = [
      "Lead paragraph mentioning [[Jordan]] on [2026-12-14].",
      "",
      "## Key Moments",
      "",
      "- Met at **Northside** with *great* energy",
      "- Wrapped sprint review",
      "",
      "### Reflections",
      "",
      "> [!NOTE]",
      "> High-signal milestone.",
    ].join("\n");

    const toc = extractTocHeadings(md);
    expect(toc.map((h) => ({ level: h.level, text: h.text }))).toEqual([
      { level: 2, text: "Key Moments" },
      { level: 3, text: "Reflections" },
    ]);

    const doc = markdownToTipTapDoc(md);
    const serialized = tipTapDocToMarkdown(doc);
    expect(serialized).toContain("Lead paragraph mentioning [[Jordan]] on [2026-12-14].");
    expect(serialized).toContain("## Key Moments");
    expect(serialized).toContain("- Met at **Northside** with *great* energy");
    expect(serialized).toContain("### Reflections");
    expect(serialized).toContain("> [!NOTE]");
  });

  it("preserves ***bold+italic***, nested lists, and rejects invalid calendar dates in WikiMarkdownArticle and TipTap bridge", () => {
    const complexMd = [
      "Emphasized ***critical insight*** and **bold with *italic* inside** on [2026-02-30] vs [2026-12-14].",
      "",
      "- Parent item",
      "  - Nested bullet A",
      "  - Nested bullet B",
      "    1. Deep ordered 1",
      "    2. Deep ordered 2",
      "- Second parent",
    ].join("\n");

    // 1. TipTap round-trip preserves ***bold+italic*** and nested list indentation
    const doc = markdownToTipTapDoc(complexMd);
    const roundTripped = tipTapDocToMarkdown(doc);
    expect(roundTripped).toContain("***critical insight***");
    expect(roundTripped).toContain("- Parent item\n  - Nested bullet A\n  - Nested bullet B");
    expect(roundTripped).toContain("    1. Deep ordered 1\n    2. Deep ordered 2");

    // 2. Declarative React renderer renders <strong><em>, nested <ul>/<ol>, skips invalid [2026-02-30], keeps valid [2026-12-14]
    const html = renderToStaticMarkup(
      createElement(WikiMarkdownArticle, {
        title: "Elena",
        bodyMd: `${complexMd}\n\n## Details\n\nMet \`[[Jordan]]\` and [[Elena]] on [2026-12-14, 2026-12-16].`,
        resolvedLinks: [
          {
            rawLabel: "Jordan",
            targetType: "entity",
            targetId: 2,
            canonicalLabel: "Jordan",
            entityType: "PERSON",
            category: null,
            hasWikiPage: false,
            wikiPageId: null,
          },
          {
            rawLabel: "Elena",
            targetType: "entity",
            targetId: 1,
            canonicalLabel: "Elena",
            entityType: "PERSON",
            category: null,
            hasWikiPage: true,
            wikiPageId: 10,
          },
        ],
        currentTarget: { targetType: "entity", targetId: 1 },
        typography: {
          fontSizePx: 14,
          lineHeight: 1.65,
          textAlign: "justify",
          paragraphIndent: true,
          listSpacing: "relaxed",
        },
        tocSlot: createElement("nav", { "data-testid": "wiki-toc" }, "TOC"),
        onOpenWikiPage: () => {},
        onOpenEntity: () => {},
        onOpenLifeEvent: () => {},
        onOpenDate: () => {},
      }),
    );
    expect(html).toContain("--dc-wiki-font-size:14px");
    expect(html).toContain("--dc-wiki-text-align:justify");
    expect(html).toContain("--dc-wiki-list-gap:16px");
    // Adjacent citations have NO whitespace between </sup> and <sup
    expect(html).toContain("</sup><sup class=\"dc-wiki-cite-sup\">");
    expect(html).toContain("<strong><em>critical insight</em></strong>");
    expect(html).not.toContain("*<strong>critical insight</strong>*");
    expect(html).toContain("<strong>bold with <em>italic</em> inside</strong>");
    expect(html).not.toContain('data-testid="wiki-cite-2026-02-30"');
    expect(html).toContain("[2026-02-30]");
    // Wikipedia superscript citations: unique per date with tooltip
    expect(html).toContain('data-testid="wiki-cite-2026-12-14" data-cite-num="1"');
    expect(html).toContain('data-testid="wiki-cite-2026-12-16" data-cite-num="2"');
    expect(html).toContain('<span class="dc-wiki-cite-tooltip" role="tooltip">2026-12-14</span>');
    // Unwrapped backticked red link & bold self-link without brackets
    expect(html).toContain('data-testid="wiki-redlink-entity-2">Jordan</button>');
    expect(html).toContain('<strong class="dc-wiki-self-link">Elena</strong>');
    expect(html).not.toContain("[[Jordan]]");
    // Anatomy order: H1 title -> Lead paragraph -> TOC slot -> H2 heading
    const idxH1 = html.indexOf('data-testid="wiki-article-h1"');
    const idxLead = html.indexOf("critical insight");
    const idxToc = html.indexOf('data-testid="wiki-toc"');
    const idxH2 = html.indexOf("Details");
    expect(idxH1).toBeGreaterThan(-1);
    expect(idxH1).toBeLessThan(idxLead);
    expect(idxLead).toBeLessThan(idxToc);
    expect(idxToc).toBeLessThan(idxH2);
    expect(html).toContain("<ol class=\"dc-wiki-ol\">");
    expect(html).toContain("Nested bullet A");
  });
});
