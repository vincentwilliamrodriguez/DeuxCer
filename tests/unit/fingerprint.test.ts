import { describe, expect, it } from "vitest";
import {
  assignBatchFingerprints,
  computeBulletFingerprint,
  normalizeActivitiesList,
  normalizeScalesList,
} from "../../server/src/ingestion/fingerprint.js";

describe("fingerprint", () => {
  it("normalizes, deduplicates, and deterministically sorts activities", () => {
    expect(normalizeActivitiesList("reading | gym\u00a0|  gym | coding | ")).toEqual([
      "coding",
      "gym",
      "reading",
    ]);
    expect(normalizeActivitiesList("")).toEqual([]);
  });

  it("normalizes NBSP and sorts scales deterministically", () => {
    expect(
      normalizeScalesList("Productivity:&nbsp;4/7\u00a0points | Energy:  3/7\u00a0points"),
    ).toEqual(["Energy: 3/7 points", "Productivity: 4/7 points"]);
    expect(normalizeScalesList("")).toEqual([]);
  });

  it("assigns distinct deterministic fingerprints for same-minute and byte-identical rows", () => {
    const baseRow = {
      entryDate: "2026-12-20",
      entryTime: "21:49",
      mood: "meh",
      noteTitle: "Main",
      rawActivitiesStr: "gym | reading",
      rawScalesStr: "Energy: 4/7 points",
      rawNoteHtml: "<div>Same note</div>",
    };
    const reorderedRow = {
      ...baseRow,
      rawActivitiesStr: "reading | gym",
      mood: "MEH",
    };
    const differentSameMinute = {
      ...baseRow,
      noteTitle: "",
      rawNoteHtml: "<div>Different note same minute</div>",
    };

    const fps = assignBatchFingerprints([
      baseRow,
      reorderedRow,
      baseRow,
      differentSameMinute,
    ]);

    expect(fps).toHaveLength(4);
    expect(new Set(fps).size).toBe(4);
    expect(fps[0].endsWith("#1")).toBe(true);
    expect(fps[1].endsWith("#2")).toBe(true);
    expect(fps[2].endsWith("#3")).toBe(true);
    expect(fps[0].split("#")[0]).toBe(fps[1].split("#")[0]);
    expect(fps[0].split("#")[0]).not.toBe(fps[3].split("#")[0]);
  });

  it("computes stable bullet fingerprints across whitespace changes and distinct per index/type", () => {
    const fp1 = computeBulletFingerprint("event", "Significant events today:", 0, "Went  to   gym.");
    const fp2 = computeBulletFingerprint("event", "significant events today:", 0, "Went to gym.");
    const fpDiffIdx = computeBulletFingerprint("event", "Significant events today:", 1, "Went to gym.");
    const fpDiffType = computeBulletFingerprint("main", "Significant events today:", 0, "Went to gym.");

    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fpDiffIdx);
    expect(fp1).not.toBe(fpDiffType);
  });
});
