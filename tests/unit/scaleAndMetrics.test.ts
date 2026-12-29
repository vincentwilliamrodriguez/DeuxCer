import { describe, expect, it } from "vitest";
import {
  extractRegexMetrics,
  parseScalesString,
} from "../../server/src/ingestion/scaleAndMetrics.js";
import { PRE_SEEDED_METRIC_RULES } from "../../shared/constants.js";

const builtinMetrics = PRE_SEEDED_METRIC_RULES.map((r) => ({ ...r }));

describe("scaleAndMetrics", () => {
  it("parses scales with NBSP, decimal values, and optional units", () => {
    const res = parseScalesString(
      "Productivity: 4.5/7\u00a0points | Energy:&nbsp;5/7 | Focus: 8/10 pts",
      2,
    );
    expect(res.warnings).toHaveLength(0);
    expect(res.scales).toEqual([
      { name: "Productivity", value: 4.5, maxValue: 7, unit: "points" },
      { name: "Energy", value: 5, maxValue: 7, unit: "" },
      { name: "Focus", value: 8, maxValue: 10, unit: "pts" },
    ]);
  });

  it("emits non-fatal SCALE_PARSE_WARNING on malformed fragments or non-positive max", () => {
    const res = parseScalesString("Malformed | Energy: 4/0 pts | Mood: 3/5 pts", 7);
    expect(res.scales).toEqual([{ name: "Mood", value: 3, maxValue: 5, unit: "pts" }]);
    expect(res.warnings).toHaveLength(2);
    expect(res.warnings.every((w) => w.code === "SCALE_PARSE_WARNING")).toBe(true);
    expect(res.warnings[0].rowNumber).toBe(7);
  });

  it("extracts built-in meaningfulness metric case-insensitively", () => {
    const res = extractRegexMetrics("Day summary: 62.5% MEANINGFUL overall", builtinMetrics, 3);
    expect(res.warnings).toHaveLength(0);
    expect(res.metrics).toHaveLength(1);
    expect(res.metrics[0].slug).toBe("meaningfulness");
    expect(res.metrics[0].value).toBe(62.5);
  });

  it("handles out-of-range metrics, disabled rules, and invalid user regexes without throwing", () => {
    const rules = [
      ...builtinMetrics,
      {
        slug: "disabled_rule",
        label: "Disabled",
        pattern: "(\\d+)\\s*cups",
        unit: "cups",
        minValue: 0,
        maxValue: 20,
        enabled: false,
      },
      {
        slug: "broken_rule",
        label: "Broken",
        pattern: "([unclosed",
        unit: "",
        minValue: null,
        maxValue: null,
        enabled: true,
      },
    ];

    const res = extractRegexMetrics("120% meaningful and 4 cups", rules, 5);
    expect(res.metrics).toHaveLength(0);
    expect(res.warnings.map((w) => w.code)).toEqual([
      "INVALID_METRIC_REGEX",
      "METRIC_OUT_OF_RANGE",
    ]);
  });
});
