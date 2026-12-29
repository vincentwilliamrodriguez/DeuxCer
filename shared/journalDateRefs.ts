/**
 * Pure parser for natural-language cross-references to past journal entries,
 * such as:
 * - "(refer to the Journal of December 18, 2025)"
 * - "(see the Journal of March 4, 2024)"
 * - "(he was Grade 10 then; refer to the journal of March 3, 2025)"
 * - "Finished the Journal of December 18, 2025"
 * - "in the journal of December 18"
 * - "Journals of May 1, 2025 and May 2, 2025"
 */

export interface JournalDateRefSpan {
  start: number;
  end: number;
  isoDate: string;
  rawText: string;
}

const MONTH_LOOKUP: Record<string, number> = {
  january: 1,
  jan: 1,
  february: 2,
  feb: 2,
  march: 3,
  mar: 3,
  april: 4,
  apr: 4,
  may: 5,
  june: 6,
  jun: 6,
  july: 7,
  jul: 7,
  august: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  october: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const MONTH_PATTERN =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December|Jan\\.?|Feb\\.?|Mar\\.?|Apr\\.?|Jun\\.?|Jul\\.?|Aug\\.?|Sep\\.?|Sept\\.?|Oct\\.?|Nov\\.?|Dec\\.?)";

const DATE1_PATTERN = `(${MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*(\\d{4}))?`;
const DATE2_PATTERN = `(?:(${MONTH_PATTERN})\\s+)?(\\d{1,2})(?:st|nd|rd|th)?(?:,\\s*(\\d{4}))?`;

const PREFIX_PATTERN =
  "(?:(?:refer(?:ring)?\\s+to|see|as\\s+(?:described|elaborated|mentioned|noted|written)\\s+in)\\s+)?(?:the\\s+)?(?:[\\w+\\-]+\\s+){0,2}";

const PURE_PAREN_INNER_RE = new RegExp(
  `^(${PREFIX_PATTERN}journals?\\s+of\\s+)${DATE1_PATTERN}(?:(\\s*(?:and|&)\\s*)${DATE2_PATTERN})?\\.?$`,
  "i",
);

const PROSE_REF_RE = new RegExp(
  `((?:(?:refer(?:ring)?\\s+to|see|as\\s+(?:described|elaborated|mentioned|noted|written)\\s+in)\\s+(?:the\\s+)?(?:[\\w+\\-]+\\s+){0,2})?\\bjournals?\\s+of\\s+)${DATE1_PATTERN}(?:(\\s*(?:and|&)\\s*)${DATE2_PATTERN})?`,
  "gi",
);

const PAREN_RE = /\(([^()]+)\)/g;

/**
 * Resolves a month name, day, and optional explicit year to a validated
 * ISO `YYYY-MM-DD` string. When `explicitYear` is omitted, infers the most
 * recent valid date on or before `anchorEntryDate` (`YYYY-MM-DD`).
 */
export function resolveJournalDateIso(
  monthName: string,
  day: number,
  explicitYear: number | null,
  anchorEntryDate?: string,
): string | null {
  const monthKey = monthName.trim().toLowerCase().replace(/\.$/, "");
  const month = MONTH_LOOKUP[monthKey];
  if (!month || !Number.isInteger(day) || day < 1 || day > 31) {
    return null;
  }

  let year: number;
  if (explicitYear !== null) {
    if (!Number.isInteger(explicitYear) || explicitYear < 1900 || explicitYear > 2100) {
      return null;
    }
    year = explicitYear;
  } else {
    const anchorMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(anchorEntryDate ?? "");
    if (!anchorMatch) {
      return null;
    }
    const anchorYear = Number.parseInt(anchorMatch[1]!, 10);
    const anchorMonth = Number.parseInt(anchorMatch[2]!, 10);
    const anchorDay = Number.parseInt(anchorMatch[3]!, 10);
    year =
      month < anchorMonth || (month === anchorMonth && day <= anchorDay)
        ? anchorYear
        : anchorYear - 1;
  }

  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }

  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function overlapsRange(
  start: number,
  end: number,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): boolean {
  for (const r of ranges) {
    if (start < r.end && end > r.start) return true;
  }
  return false;
}

/**
 * Extracts non-overlapping, chronologically-ordered (by text offset) journal
 * date reference spans from raw journal text.
 *
 * Pass 1 handles pure parentheticals like `(refer to the Journal of December 18, 2025)`
 * (linking the entire `(...)` for single-date mentions, or keeping balanced outer parens
 * outside two separate date links for two-date mentions).
 *
 * Pass 2 handles mixed parentheticals like `(he was Grade 10 then; refer to the journal
 * of March 3, 2025)` and running prose like `Finished the Journal of December 18, 2025`.
 */
export function parseJournalDateReferences(
  text: string,
  anchorEntryDate?: string,
): JournalDateRefSpan[] {
  if (!text || !/journal/i.test(text)) {
    return [];
  }

  const spans: JournalDateRefSpan[] = [];
  const claimedParenRanges: Array<{ start: number; end: number }> = [];

  // Pass 1: Pure parentheticals
  PAREN_RE.lastIndex = 0;
  let parenMatch: RegExpExecArray | null;
  while ((parenMatch = PAREN_RE.exec(text)) !== null) {
    const fullParen = parenMatch[0];
    const innerRaw = parenMatch[1]!;
    const leadingWs = innerRaw.length - innerRaw.trimStart().length;
    const innerTrimmed = innerRaw.trim();
    const innerStartAbs = parenMatch.index + 1 + leadingWs;

    const m = PURE_PAREN_INNER_RE.exec(innerTrimmed);
    if (!m) continue;

    const prefix = m[1]!;
    const mon1 = m[2]!;
    const day1 = Number.parseInt(m[3]!, 10);
    const yr1 = m[4] ? Number.parseInt(m[4], 10) : null;
    const conj = m[5];
    const mon2Raw = m[6];
    const day2Raw = m[7];
    const yr2Raw = m[8];

    const hasSecond = Boolean(conj && day2Raw);
    const yr2 = yr2Raw ? Number.parseInt(yr2Raw, 10) : null;
    const effectiveYr1 = yr1 ?? yr2;
    const effectiveYr2 = yr2 ?? yr1;

    const iso1 = resolveJournalDateIso(mon1, day1, effectiveYr1, anchorEntryDate);

    if (!hasSecond) {
      if (!iso1) continue;
      const start = parenMatch.index;
      const end = parenMatch.index + fullParen.length;
      spans.push({ start, end, isoDate: iso1, rawText: text.slice(start, end) });
      claimedParenRanges.push({ start, end });
    } else {
      const mon2 = mon2Raw || mon1;
      const day2 = Number.parseInt(day2Raw!, 10);
      const iso2 = resolveJournalDateIso(mon2, day2, effectiveYr2, anchorEntryDate);

      if (!iso1 && !iso2) continue;

      const date1TextLen =
        innerTrimmed.length -
        prefix.length -
        (innerTrimmed.endsWith(".") ? 1 : 0);
      const conjIdxInInner = prefix.length + date1TextLen - (conj!.length + innerTrimmed.slice(prefix.length).split(conj!)[1]!.replace(/\.$/, "").length);

      // Compute exact end offset of date1 and start offset of date2 inside innerTrimmed
      const afterPrefix = innerTrimmed.slice(prefix.length);
      const afterPrefixNoDot = afterPrefix.endsWith(".")
        ? afterPrefix.slice(0, -1)
        : afterPrefix;
      const conjPos = afterPrefixNoDot.indexOf(conj!);
      if (conjPos < 0) continue;

      const date1EndAbs = innerStartAbs + prefix.length + conjPos;
      const date2StartAbs = date1EndAbs + conj!.length;
      const date2EndAbs =
        innerStartAbs + prefix.length + afterPrefixNoDot.length;

      // Silence unused variable warning if refactoring later
      void conjIdxInInner;

      if (iso1) {
        spans.push({
          start: innerStartAbs,
          end: date1EndAbs,
          isoDate: iso1,
          rawText: text.slice(innerStartAbs, date1EndAbs),
        });
      }
      if (iso2) {
        spans.push({
          start: date2StartAbs,
          end: date2EndAbs,
          isoDate: iso2,
          rawText: text.slice(date2StartAbs, date2EndAbs),
        });
      }
      claimedParenRanges.push({
        start: parenMatch.index,
        end: parenMatch.index + fullParen.length,
      });
    }
  }

  // Pass 2: Mixed parentheticals & running prose outside claimed pure parens
  PROSE_REF_RE.lastIndex = 0;
  let proseMatch: RegExpExecArray | null;
  while ((proseMatch = PROSE_REF_RE.exec(text)) !== null) {
    const matchStart = proseMatch.index;
    const matchEnd = matchStart + proseMatch[0].length;
    if (overlapsRange(matchStart, matchEnd, claimedParenRanges)) {
      continue;
    }

    const prefix = proseMatch[1]!;
    const mon1 = proseMatch[2]!;
    const day1 = Number.parseInt(proseMatch[3]!, 10);
    const yr1 = proseMatch[4] ? Number.parseInt(proseMatch[4], 10) : null;
    const conj = proseMatch[5];
    const mon2Raw = proseMatch[6];
    const day2Raw = proseMatch[7];
    const yr2Raw = proseMatch[8];

    const hasSecond = Boolean(conj && day2Raw);
    const yr2 = yr2Raw ? Number.parseInt(yr2Raw, 10) : null;
    const effectiveYr1 = yr1 ?? yr2;
    const effectiveYr2 = yr2 ?? yr1;

    const iso1 = resolveJournalDateIso(mon1, day1, effectiveYr1, anchorEntryDate);

    if (!hasSecond) {
      if (!iso1) continue;
      if (!overlapsRange(matchStart, matchEnd, spans)) {
        spans.push({
          start: matchStart,
          end: matchEnd,
          isoDate: iso1,
          rawText: text.slice(matchStart, matchEnd),
        });
      }
    } else {
      const mon2 = mon2Raw || mon1;
      const day2 = Number.parseInt(day2Raw!, 10);
      const iso2 = resolveJournalDateIso(mon2, day2, effectiveYr2, anchorEntryDate);
      const afterPrefix = proseMatch[0].slice(prefix.length);
      const conjPos = afterPrefix.indexOf(conj!);
      if (conjPos < 0) continue;

      const date1EndAbs = matchStart + prefix.length + conjPos;
      const date2StartAbs = date1EndAbs + conj!.length;

      if (iso1 && !overlapsRange(matchStart, date1EndAbs, spans)) {
        spans.push({
          start: matchStart,
          end: date1EndAbs,
          isoDate: iso1,
          rawText: text.slice(matchStart, date1EndAbs),
        });
      }
      if (iso2 && !overlapsRange(date2StartAbs, matchEnd, spans)) {
        spans.push({
          start: date2StartAbs,
          end: matchEnd,
          isoDate: iso2,
          rawText: text.slice(date2StartAbs, matchEnd),
        });
      }
    }
  }

  spans.sort((a, b) => a.start - b.start || b.end - a.end);

  // Final de-overlap pass
  const deduped: JournalDateRefSpan[] = [];
  for (const s of spans) {
    const prev = deduped[deduped.length - 1];
    if (!prev || s.start >= prev.end) {
      deduped.push(s);
    }
  }

  return deduped;
}
