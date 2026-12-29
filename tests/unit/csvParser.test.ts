import { describe, expect, it } from "vitest";
import {
  normalizeCsvDate,
  normalizeCsvTime,
  parseDaylioCsv,
  parseRfc4180Rows,
  stripUtf8Bom,
} from "../../server/src/ingestion/csvParser.js";
import { HttpDomainError } from "../../server/src/config.js";

describe("csvParser", () => {
  it("strips leading UTF-8 BOM only when present", () => {
    expect(stripUtf8Bom("\uFEFFfull_date,time,mood")).toBe("full_date,time,mood");
    expect(stripUtf8Bom("full_date,time,mood")).toBe("full_date,time,mood");
  });

  it("parses RFC-4180 quoted commas, escaped quotes, embedded newlines, and CRLF/LF", () => {
    const csv = [
      '\uFEFFfull_date,time,mood,note',
      '2026-12-20,9:49 PM,meh,"Line 1, ""quoted""\nLine 2"',
      '12/19/2026,08:05,good,"Simple, note"',
    ].join("\r\n");

    const rows = parseRfc4180Rows(csv);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toEqual(["full_date", "time", "mood", "note"]);
    expect(rows[1][3]).toBe('Line 1, "quoted"\nLine 2');
    expect(rows[2][3]).toBe("Simple, note");
  });

  it("throws PARSE_ERROR on unclosed quoted field", () => {
    expect(() => parseRfc4180Rows('full_date,time,mood\n2026-12-20,09:00,"unclosed')).toThrowError(
      HttpDomainError,
    );
    try {
      parseRfc4180Rows('full_date,time,mood\n2026-12-20,09:00,"unclosed');
    } catch (err) {
      expect((err as HttpDomainError).actionable.code).toBe("PARSE_ERROR");
    }
  });

  it("normalizes YYYY-MM-DD and M/D/YYYY dates and rejects invalid calendar dates", () => {
    expect(normalizeCsvDate("2026-12-20")).toBe("2026-12-20");
    expect(normalizeCsvDate("2026-1-5")).toBe("2026-01-05");
    expect(normalizeCsvDate("12/20/2026")).toBe("2026-12-20");
    expect(normalizeCsvDate("1/5/2022")).toBe("2022-01-05");
    expect(normalizeCsvDate("2026-02-30")).toBeNull();
    expect(normalizeCsvDate("13/01/2026")).toBeNull();
    expect(normalizeCsvDate("not-a-date")).toBeNull();
  });

  it("normalizes 12-hour and 24-hour times and rejects invalid times", () => {
    expect(normalizeCsvTime("9:49 PM")).toBe("21:49");
    expect(normalizeCsvTime("12:05 AM")).toBe("00:05");
    expect(normalizeCsvTime("12:30 PM")).toBe("12:30");
    expect(normalizeCsvTime("12:00\u00a0am")).toBe("00:00");
    expect(normalizeCsvTime("21:49")).toBe("21:49");
    expect(normalizeCsvTime("00:05")).toBe("00:05");
    expect(normalizeCsvTime("24:00")).toBeNull();
    expect(normalizeCsvTime("13:00 PM")).toBeNull();
    expect(normalizeCsvTime("9:61 AM")).toBeNull();
    expect(normalizeCsvTime("")).toBeNull();
  });

  it("throws PARSE_ERROR on empty input or missing required headers", () => {
    expect(() => parseDaylioCsv("   \n\t ")).toThrowError(HttpDomainError);
    try {
      parseDaylioCsv("full_date,activities,note\n2026-12-20,gym,hello");
      expect.fail("expected PARSE_ERROR");
    } catch (err) {
      expect(err).toBeInstanceOf(HttpDomainError);
      expect((err as HttpDomainError).actionable.code).toBe("PARSE_ERROR");
    }
  });

  it("strips BOM, parses valid rows, and skips invalid rows with warnings", () => {
    const csv = [
      "\uFEFFfull_date,time,mood,activities,scales,note_title,note",
      "12/20/2026,9:49 PM,meh,gym | reading,Energy: 4/7 points,Main Title,Hello",
      "2026-02-30,09:00,good,,,,Bad date",
      "2026-12-19,25:10,good,,,,Bad time",
      "2026-12-19,10:00,,,,,Missing mood",
      "2026-12-18,08:15,successful,,,,Second valid row",
    ].join("\n");

    const res = parseDaylioCsv(csv);
    expect(res.rowsTotal).toBe(5);
    expect(res.rowsSkipped).toBe(3);
    expect(res.rows).toHaveLength(2);
    expect(res.rows[0].entryDate).toBe("2026-12-20");
    expect(res.rows[0].entryTime).toBe("21:49");
    expect(res.rows[0].timestampIso).toBe("2026-12-20T21:49:00");
    expect(res.rows[0].weekday).toBe("Sunday");
    expect(res.rows[1].entryDate).toBe("2026-12-18");
    expect(res.rows[1].entryTime).toBe("08:15");
    expect(res.warnings.map((w) => w.code)).toEqual([
      "INVALID_DATE",
      "INVALID_TIME",
      "MISSING_MOOD",
    ]);
  });
});
