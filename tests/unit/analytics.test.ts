import { describe, expect, it } from "vitest";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import { buildDashboardResponse } from "../../server/src/analytics/aggregator.js";

function makeAnalyticsCsv(): string {
  const rows = [
    "full_date,time,mood,activities,scales,note_title,note",
    // Week 1 (Mon 2026-12-07 .. Sun 2026-12-13)
    '2026-12-07,21:00,good,gym | reading,Energy: 5/7 points | Productivity: 6/7 points,Main W1D1,"<div><b>Accomplishments for today:</b><ol><li>One two three four</li></ol><b>Plans for tomorrow:</b><ol><li>Five six</li></ol></div>"',
    '2026-12-07,22:00,successful,reading,,"" ,60% meaningful',
    '2026-12-08,21:00,meh,gym | coding,Energy: 3/7 points | Productivity: 4/7 points,Main W1D2,"<div><b>Accomplishments for today:</b><ol><li>Alpha beta gamma delta</li></ol></div>"',
    // Week 2 (Mon 2026-12-14 .. Sun 2026-12-20)
    '2026-12-14,21:00,awful,late night,Energy: 1/7 points | Productivity: 2/7 points,Main W2D1,"<div><b>Worries:</b><ol><li>Short note</li></ol></div>"',
    '2026-12-15,21:00,meh,gym,Energy: 4/7 points | Productivity: 5/7 points,Main W2D2,"<div><b>Main:</b><ol><li>Word one two three four five</li></ol></div>"',
    '2026-12-15,22:30,successful,reading,,,40% meaningful',
    '2026-12-16,21:00,rad,gym | reading,Energy: 7/7 points | Productivity: 7/7 points,Main W2D3,"<div><b>Accomplishments for today:</b><ol><li>Ten nine eight seven six five four three</li></ol></div>"',
  ];
  return rows.join("\n");
}

describe("analytics aggregator", () => {
  it("computes summary KPIs, streaks, adjusted mood, weekly word totals, lift, and correlations", () => {
    const db = initializeDatabase(":memory:");
    try {
      ingestCsvText(db, {
        csvText: makeAnalyticsCsv(),
        sourceType: "upload",
        sourceLabel: "analytics.csv",
        now: () => new Date("2026-12-16T23:00:00Z"),
      });

      // Set mood_offset for gym = +0.5 so adjusted mood differs from raw mood
      db.prepare("UPDATE activities SET mood_offset = 0.5 WHERE name = 'gym'").run();

      const dayDash = buildDashboardResponse(
        db,
        { range: "all", granularity: "day", moodMode: "adjusted", minSample: 3 },
        new Date("2026-12-16T23:00:00Z"),
      );

      expect(dayDash.summary.entryCount).toBe(7);
      expect(dayDash.summary.dayCount).toBe(5);
      expect(dayDash.summary.currentStreak).toBe(3); // 14, 15, 16
      expect(dayDash.summary.longestStreak).toBe(3);
      // Raw moods: 4,4,3,1,3,4,5 => sum = 24 / 7 = 3.429
      expect(dayDash.summary.avgMoodRaw).toBeCloseTo(24 / 7, 2);
      // Adjusted moods: 4.5, 4, 3.5, 1, 3.5, 4, 5 (clamped) => sum = 25.5 / 7 = 3.643
      expect(dayDash.summary.avgMoodAdjusted).toBeCloseTo(25.5 / 7, 2);
      expect(dayDash.summary.avgMeaningfulness).toBeCloseTo(50, 1);
      // Main journal word counts: 6, 4, 2, 6, 8 => total 26, avg 5.2, max 8, days 5
      expect(dayDash.summary.totalWordCount).toBe(26);
      expect(dayDash.summary.avgWordCount).toBeCloseTo(5.2, 1);
      expect(dayDash.summary.maxWordCount).toBe(8);
      expect(dayDash.summary.wordCountDays).toBe(5);
      // Tie at count 2 between 'successful' (score 4) and 'meh' (score 3); higher score wins
      expect(dayDash.summary.topMood?.name).toBe("successful");
      expect(dayDash.summary.topMood?.count).toBe(2);
      expect(dayDash.summary.topActivity?.name).toBe("gym");
      expect(dayDash.summary.topActivity?.count).toBe(4);

      // Weekly trend points carry BOTH avgWordCount and totalWordCount
      const weekDash = buildDashboardResponse(
        db,
        { range: "all", granularity: "week", moodMode: "raw", minSample: 3 },
        new Date("2026-12-16T23:00:00Z"),
      );
      expect(weekDash.trends).toHaveLength(2);
      expect(weekDash.trends[0].avgWordCount).toBeCloseTo(5, 1); // (6+4)/2
      expect(weekDash.trends[0].totalWordCount).toBe(10); // 6+4
      expect(weekDash.trends[1].avgWordCount).toBeCloseTo(16 / 3, 1); // (2+6+8)/3
      expect(weekDash.trends[1].totalWordCount).toBe(16); // 2+6+8

      // Activity lift respects minSample=3 (suppresses 'coding' and 'late night' with n=1)
      const names = weekDash.activityStats.map((a) => a.name);
      expect(names).toContain("gym");
      expect(names).toContain("reading");
      expect(names).not.toContain("coding");
      expect(names).not.toContain("late night");

      const gymStat = weekDash.activityStats.find((a) => a.name === "gym")!;
      // Raw with gym: (4+3+3+5)/4 = 3.75; without gym: (4+1+4)/3 = 3.0 => lift +0.75
      expect(gymStat.moodLift).toBeCloseTo(0.75, 2);

      // Correlation matrix places Words right after Meaningfulness %
      const varKeys = dayDash.correlationMatrix.variables.map((v) => v.key);
      const meaningIdx = varKeys.indexOf("meaningfulness");
      const wordsIdx = varKeys.indexOf("wordCount");
      expect(meaningIdx).toBeGreaterThanOrEqual(0);
      expect(wordsIdx).toBe(meaningIdx + 1);

      const moodWordsCell = dayDash.correlationMatrix.cells.find(
        (c) => c.rowKey === "mood" && c.colKey === "wordCount",
      )!;
      expect(moodWordsCell.n).toBe(5);
      expect(moodWordsCell.r).not.toBeNull();
      expect(moodWordsCell.lowConfidence).toBe(false);

      const moodMeaningCell = dayDash.correlationMatrix.cells.find(
        (c) => c.rowKey === "mood" && c.colKey === "meaningfulness",
      )!;
      expect(moodMeaningCell.n).toBe(2);
      expect(moodMeaningCell.lowConfidence).toBe(true);
    } finally {
      db.close();
    }
  });

  it("builds journalReferences graph excluding accomplishment notes and self-references", () => {
    const db = initializeDatabase(":memory:");
    try {
      const csv = [
        "full_date,time,mood,activities,scales,note_title,note",
        '2025-12-18,21:00,good,reading,,Main,"<div><b>Probing thoughts/ideas:</b><ol><li>Big milestone reflection day.</li></ol></div>"',
        '2025-12-20,21:00,meh,coding,,Main,"<div><b>Accomplishments for today:</b><ol><li>Finished the Journal of December 18, 2025.</li></ol><b>Probing thoughts/ideas:</b><ol><li>Echoed yesterday (refer to the Journal of December 18, 2025).</li></ol></div>"',
        '2026-01-05,21:00,rad,walk,,Main,"<div><b>Significant events today:</b><ol><li>Looked back in the journal of December 18 and checked today (refer to the Journal of January 5, 2026).</li></ol></div>"',
      ].join("\n");

      ingestCsvText(db, {
        csvText: csv,
        sourceType: "upload",
        sourceLabel: "refs.csv",
        now: () => new Date("2026-01-05T23:00:00Z"),
      });

      const allDash = buildDashboardResponse(
        db,
        { range: "all", granularity: "day", moodMode: "raw" },
        new Date("2026-01-05T23:00:00Z"),
      );
      expect(allDash.journalReferences.totalCallbacks).toBe(2);
      expect(allDash.journalReferences.longestSpanDays).toBe(18);
      expect(allDash.journalReferences.mostReferencedDate).toEqual({
        date: "2025-12-18",
        count: 2,
      });
      expect(allDash.journalReferences.arcs.every((a) => a.inFilter)).toBe(true);
      expect(
        allDash.journalReferences.arcs.every(
          (a) => a.bulletType !== "accomplishment" && a.sourceDate !== a.targetDate,
        ),
      ).toBe(true);

      // Narrow 7D window keeps all-time graph but dims out-of-window source arcs
      const weekDash = buildDashboardResponse(
        db,
        { range: "7d", granularity: "day", moodMode: "raw" },
        new Date("2026-01-05T23:00:00Z"),
      );
      expect(weekDash.journalReferences.totalCallbacks).toBe(2);
      const janArc = weekDash.journalReferences.arcs.find(
        (a) => a.sourceDate === "2026-01-05",
      )!;
      const decArc = weekDash.journalReferences.arcs.find(
        (a) => a.sourceDate === "2025-12-20",
      )!;
      expect(janArc.inFilter).toBe(true);
      expect(decArc.inFilter).toBe(false);
    } finally {
      db.close();
    }
  });
});
