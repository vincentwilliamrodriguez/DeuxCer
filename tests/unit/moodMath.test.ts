import { describe, expect, it } from "vitest";
import {
  clampMoodScore,
  computeAdjustedEntryMood,
  computeDailyMoodAverage,
  computeEntryWordCount,
  computePearsonCorrelation,
  countWords,
} from "../../shared/moodMath.js";

describe("moodMath", () => {
  it("clamps mood scores strictly to [1, 5] and handles non-finite inputs", () => {
    expect(clampMoodScore(6.5)).toBe(5);
    expect(clampMoodScore(-2)).toBe(1);
    expect(clampMoodScore(3.4)).toBe(3.4);
    expect(clampMoodScore(Number.NaN)).toBe(3);
    expect(clampMoodScore(Number.POSITIVE_INFINITY)).toBe(3);
  });

  it("computes adjusted entry mood with strict [1, 5] clamping", () => {
    expect(computeAdjustedEntryMood(4, [0.8, 0.7])).toBe(5);
    expect(computeAdjustedEntryMood(2, [-1.5, -0.5])).toBe(1);
    expect(computeAdjustedEntryMood(3, [0.4, -0.1, Number.NaN])).toBeCloseTo(3.3, 5);
    expect(computeAdjustedEntryMood(Number.NaN, [0.5])).toBeCloseTo(3.5, 5);
  });

  it("computes unweighted daily mean across all entries including standalone meaningful rows", () => {
    expect(computeDailyMoodAverage([3, 4])).toBeCloseTo(3.5, 5);
    expect(computeDailyMoodAverage([2, 4, Number.NaN])).toBeCloseTo(3, 5);
    expect(computeDailyMoodAverage([])).toBeNull();
  });

  it("computes Pearson correlation and handles n < 2 or zero variance", () => {
    expect(computePearsonCorrelation([1, 2, 3, 4], [2, 4, 6, 8])).toEqual({ r: 1, n: 4 });
    expect(computePearsonCorrelation([1, 2, 3, 4], [8, 6, 4, 2])).toEqual({ r: -1, n: 4 });
    expect(computePearsonCorrelation([1], [2])).toEqual({ r: null, n: 1 });
    expect(computePearsonCorrelation([3, 3, 3], [1, 2, 3])).toEqual({ r: null, n: 3 });
    expect(
      computePearsonCorrelation([1, Number.NaN, 3], [2, 99, 6]),
    ).toEqual({ r: 1, n: 2 });
  });

  it("counts words across main journal bullets and returns null for non-main or 0-word journals", () => {
    expect(countWords("  hello   world\tagain\nnow ")).toBe(4);
    expect(countWords("   ")).toBe(0);
    expect(computeEntryWordCount(false, ["one two three"])).toBeNull();
    expect(computeEntryWordCount(true, ["", "   "])).toBeNull();
    expect(computeEntryWordCount(true, ["Shipped feature today.", "Good sleep tonight."])).toBe(6);
  });
});
