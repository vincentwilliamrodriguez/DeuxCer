import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  parseJournalDateReferences,
  resolveJournalDateIso,
} from "../../shared/journalDateRefs.js";
import { JournalRefText } from "../../src/components/JournalRefText.js";

describe("shared/journalDateRefs", () => {
  it("resolves explicit and inferred years and rejects invalid calendar dates", () => {
    expect(resolveJournalDateIso("December", 18, 2025, "2026-01-05")).toBe(
      "2025-12-18",
    );
    expect(resolveJournalDateIso("Dec.", 18, null, "2025-12-20")).toBe(
      "2025-12-18",
    );
    // Cross-year wrap: writing in Jan 2026 about Dec 18 -> 2025-12-18
    expect(resolveJournalDateIso("December", 18, null, "2026-01-05")).toBe(
      "2025-12-18",
    );
    // Same day counts as current year
    expect(resolveJournalDateIso("January", 5, null, "2026-01-05")).toBe(
      "2026-01-05",
    );
    // Invalid calendar date rejected
    expect(resolveJournalDateIso("February", 30, 2025, "2025-03-01")).toBeNull();
    // Yearless without anchor rejected
    expect(resolveJournalDateIso("May", 1, null)).toBeNull();
  });

  it("parses pure parenthetical references including outer parentheses", () => {
    const text =
      "We finally talked (refer to the Journal of December 18, 2025) and laughed (see the Journal of March 4, 2024).";
    const refs = parseJournalDateReferences(text, "2026-01-10");
    expect(refs.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      {
        raw: "(refer to the Journal of December 18, 2025)",
        iso: "2025-12-18",
      },
      {
        raw: "(see the Journal of March 4, 2024)",
        iso: "2024-03-04",
      },
    ]);

    const desc = parseJournalDateReferences(
      "Exact match (as elaborated in the 2000+ words journal of December 18).",
      "2026-01-02",
    );
    expect(desc.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      {
        raw: "(as elaborated in the 2000+ words journal of December 18)",
        iso: "2025-12-18",
      },
    ]);
  });

  it("links only the reference clause in mixed parentheticals and running prose", () => {
    const mixed =
      "He mentioned it (he was Grade 10 then; refer to the journal of March 3, 2025) after lunch.";
    const mixedRefs = parseJournalDateReferences(mixed, "2025-12-01");
    expect(mixedRefs.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      { raw: "refer to the journal of March 3, 2025", iso: "2025-03-03" },
    ]);

    const prose =
      "Finished the Journal of December 18, 2025 and checked notes in the journal of December 18.";
    const proseRefs = parseJournalDateReferences(prose, "2025-12-20");
    expect(proseRefs.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      { raw: "Journal of December 18, 2025", iso: "2025-12-18" },
      { raw: "journal of December 18", iso: "2025-12-18" },
    ]);
  });

  it("handles two-date phrases and skips invalid calendar dates", () => {
    const both = parseJournalDateReferences(
      "Spent time writing the Journals of May 1, 2025 and May 2, 2025.",
      "2025-05-10",
    );
    expect(both.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      { raw: "Journals of May 1, 2025", iso: "2025-05-01" },
      { raw: "May 2, 2025", iso: "2025-05-02" },
    ]);

    const shared = parseJournalDateReferences(
      "(refer to the Journals of May 5 and 6, 2025)",
      "2025-05-10",
    );
    expect(shared.map((r) => ({ raw: r.rawText, iso: r.isoDate }))).toEqual([
      { raw: "refer to the Journals of May 5", iso: "2025-05-05" },
      { raw: "6, 2025", iso: "2025-05-06" },
    ]);

    expect(
      parseJournalDateReferences(
        "Bad date (refer to the Journal of February 30, 2025).",
        "2025-03-01",
      ),
    ).toEqual([]);
  });

  it("renders JournalRefText with reused Wiki tooltip and preserves Explorer <mark> highlights inside links", () => {
    const html = renderToStaticMarkup(
      createElement(JournalRefText, {
        text: "Talked (refer to the Journal of December 18, 2025).",
        segments: [
          { text: "Talked (refer to the ", matched: false },
          { text: "Journal", matched: true },
          { text: " of December 18, 2025).", matched: false },
        ],
        entryDate: "2026-01-10",
        onOpenDate: () => {},
      }),
    );

    expect(html).toContain('<a href="#day-2025-12-18"');
    expect(html).not.toContain("<button");
    expect(html).toContain('class="dc-journal-ref-link"');
    expect(html).toContain('data-testid="journal-ref-2025-12-18"');
    expect(html).toContain('<mark class="dc-highlight">Journal</mark>');
    expect(html).toContain(
      '<span class="dc-wiki-cite-tooltip" role="tooltip">2025-12-18</span>',
    );
    // Ensure opening paren and "refer to the" are inside the link anchor
    expect(html).toContain('title="Open Day Reader for 2025-12-18"');
    expect(html).toContain("<span>(refer to the </span><mark class=\"dc-highlight\">Journal</mark><span> of December 18, 2025)</span>");
  });
});
