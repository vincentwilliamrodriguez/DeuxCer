import { WEEKDAY_NAMES_SUN_FIRST } from "../../../shared/constants.js";
import type { ImportWarning } from "../../../shared/types.js";
import { HttpDomainError } from "../../../shared/errors.js";

export interface ParsedCsvRow {
  rowNumber: number;
  entryDate: string; // YYYY-MM-DD
  entryTime: string; // HH:mm
  timestampIso: string; // YYYY-MM-DDTHH:mm:00
  weekday: string; // Canonical English weekday name
  mood: string;
  rawActivitiesStr: string;
  rawScalesStr: string;
  noteTitle: string;
  rawNoteHtml: string;
}

export interface ParsedCsvResult {
  headers: string[];
  rows: ParsedCsvRow[];
  rowsTotal: number;
  rowsSkipped: number;
  warnings: ImportWarning[];
}

const REQUIRED_HEADERS = ["full_date", "time", "mood"] as const;

/**
 * Strips a leading UTF-8 BOM (`\uFEFF`) if present.
 */
export function stripUtf8Bom(text: string): string {
  return text.startsWith("\uFEFF") ? text.slice(1) : text;
}

/**
 * Strict RFC-4180 CSV tokenizer supporting quoted fields, embedded newlines,
 * escaped double quotes (`""`), and CRLF / LF / CR line endings.
 */
export function parseRfc4180Rows(rawInput: string): string[][] {
  const input = stripUtf8Bom(rawInput);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === "\"") {
        if (input[i + 1] === "\"") {
          currentField += "\"";
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === "\"") {
      if (currentField.length === 0) {
        inQuotes = true;
      } else {
        // Strict RFC-4180: reject stray quotes inside unquoted fields gracefully by treating as literal.
        currentField += ch;
      }
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r") {
      if (input[i + 1] === "\n") {
        i += 1;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else if (ch === "\n") {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new HttpDomainError({
      code: "PARSE_ERROR",
      title: "Malformed CSV file",
      message: "CSV input ended inside an unclosed quoted field.",
      steps: [
        "Re-export your CSV directly from Daylio without editing quotes manually.",
        "Check the end of the file for a truncated or corrupted row.",
      ],
      httpStatusHint: 400,
    });
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    year < 1970 ||
    year > 2199 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

/**
 * Normalizes `YYYY-MM-DD` or `M/D/YYYY` dates into ISO `YYYY-MM-DD`.
 */
export function normalizeCsvDate(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) {
    return null;
  }

  const isoMatch = cleaned.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (isoMatch) {
    const year = Number.parseInt(isoMatch[1], 10);
    const month = Number.parseInt(isoMatch[2], 10);
    const day = Number.parseInt(isoMatch[3], 10);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  const slashMatch = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const month = Number.parseInt(slashMatch[1], 10);
    const day = Number.parseInt(slashMatch[2], 10);
    const year = Number.parseInt(slashMatch[3], 10);
    if (!isValidCalendarDate(year, month, day)) {
      return null;
    }
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }

  return null;
}

/**
 * Normalizes 12-hour (`h:mm AM/PM`) or 24-hour (`HH:mm`) times into 24-hour `HH:mm`.
 */
export function normalizeCsvTime(raw: string): string | null {
  const cleaned = raw.replace(/\u00a0/g, " ").trim();
  if (!cleaned) {
    return null;
  }

  const twelveHour = cleaned.match(
    /^(\d{1,2}):(\d{2})(?::\d{2})?\s*([AaPp][Mm])$/,
  );
  if (twelveHour) {
    let hour = Number.parseInt(twelveHour[1], 10);
    const minute = Number.parseInt(twelveHour[2], 10);
    const meridiem = twelveHour[3].toUpperCase();
    if (hour < 1 || hour > 12 || minute < 0 || minute > 59) {
      return null;
    }
    if (meridiem === "AM") {
      hour = hour === 12 ? 0 : hour;
    } else {
      hour = hour === 12 ? 12 : hour + 12;
    }
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }

  const twentyFour = cleaned.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (twentyFour) {
    const hour = Number.parseInt(twentyFour[1], 10);
    const minute = Number.parseInt(twentyFour[2], 10);
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
      return null;
    }
    return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
  }

  return null;
}

/**
 * Computes canonical English weekday name from an ISO `YYYY-MM-DD` date.
 */
export function computeCanonicalWeekday(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    return "Monday";
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  const dt = new Date(Date.UTC(year, month - 1, day));
  return WEEKDAY_NAMES_SUN_FIRST[dt.getUTCDay()];
}

function isBlankCsvRow(row: string[]): boolean {
  return row.every((cell) => cell.trim().length === 0);
}

/**
 * Parses a Daylio CSV export string into normalized row records and non-fatal row warnings.
 */
export function parseDaylioCsv(csvText: string): ParsedCsvResult {
  const stripped = stripUtf8Bom(csvText);
  if (stripped.trim().length === 0) {
    throw new HttpDomainError({
      code: "PARSE_ERROR",
      title: "Empty CSV file",
      message: "The provided CSV content is empty.",
      steps: [
        "Export your journal entries from Daylio in CSV format.",
        "Upload or point DeuxCer to the non-empty CSV file.",
      ],
      httpStatusHint: 400,
    });
  }

  const rawRows = parseRfc4180Rows(stripped);
  const headerIndexRow = rawRows.findIndex((row) => !isBlankCsvRow(row));
  if (headerIndexRow === -1) {
    throw new HttpDomainError({
      code: "PARSE_ERROR",
      title: "Missing CSV header row",
      message: "No header row was found in the uploaded CSV file.",
      steps: [
        "Verify the file is a valid Daylio CSV export containing full_date, time, and mood columns.",
      ],
      httpStatusHint: 400,
    });
  }

  const headers = rawRows[headerIndexRow].map((cell) =>
    stripUtf8Bom(cell).trim().toLowerCase(),
  );
  const headerMap = new Map<string, number>();
  headers.forEach((header, idx) => {
    if (header && !headerMap.has(header)) {
      headerMap.set(header, idx);
    }
  });

  const missingHeaders = REQUIRED_HEADERS.filter((h) => !headerMap.has(h));
  if (missingHeaders.length > 0) {
    throw new HttpDomainError({
      code: "PARSE_ERROR",
      title: "Missing required CSV columns",
      message: `CSV header is missing required column(s): ${missingHeaders.join(", ")}.`,
      steps: [
        "Ensure you are importing a standard Daylio CSV export (full_date, time, mood).",
        "Do not remove or rename the header row before importing.",
      ],
      httpStatusHint: 400,
    });
  }

  const getCell = (row: string[], col: string): string => {
    const idx = headerMap.get(col);
    if (idx === undefined || idx >= row.length) {
      return "";
    }
    return row[idx] ?? "";
  };

  const rows: ParsedCsvRow[] = [];
  const warnings: ImportWarning[] = [];
  let rowsTotal = 0;
  let rowsSkipped = 0;

  for (let i = headerIndexRow + 1; i < rawRows.length; i += 1) {
    const rawRow = rawRows[i];
    if (isBlankCsvRow(rawRow)) {
      continue;
    }

    rowsTotal += 1;
    const rowNumber = i + 1; // 1-based line record number (header is 1)
    const rawFullDate = getCell(rawRow, "full_date");
    const rawTime = getCell(rawRow, "time");
    const rawMood = getCell(rawRow, "mood").trim();

    const entryDate = normalizeCsvDate(rawFullDate);
    if (!entryDate) {
      rowsSkipped += 1;
      warnings.push({
        code: "INVALID_DATE",
        message: `Row ${rowNumber}: skipped due to invalid full_date "${rawFullDate.trim()}".`,
        rowNumber,
        value: rawFullDate.trim(),
      });
      continue;
    }

    const entryTime = normalizeCsvTime(rawTime);
    if (!entryTime) {
      rowsSkipped += 1;
      warnings.push({
        code: "INVALID_TIME",
        message: `Row ${rowNumber}: skipped due to invalid time "${rawTime.trim()}".`,
        rowNumber,
        value: rawTime.trim(),
      });
      continue;
    }

    if (!rawMood) {
      rowsSkipped += 1;
      warnings.push({
        code: "MISSING_MOOD",
        message: `Row ${rowNumber}: skipped because mood is empty.`,
        rowNumber,
      });
      continue;
    }

    const weekday = computeCanonicalWeekday(entryDate);
    const timestampIso = `${entryDate}T${entryTime}:00`;

    rows.push({
      rowNumber,
      entryDate,
      entryTime,
      timestampIso,
      weekday,
      mood: rawMood,
      rawActivitiesStr: getCell(rawRow, "activities").trim(),
      rawScalesStr: getCell(rawRow, "scales").trim(),
      noteTitle: getCell(rawRow, "note_title").trim(),
      rawNoteHtml: getCell(rawRow, "note"),
    });
  }

  return {
    headers,
    rows,
    rowsTotal,
    rowsSkipped,
    warnings,
  };
}
