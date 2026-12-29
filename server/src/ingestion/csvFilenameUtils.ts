/**
 * Pure filename date extraction and newest-CSV selection helpers shared by
 * Daylio ingestion sources (e.g., link-shared Google Drive folder fetcher).
 */

/**
 * Extracts a `YYYY-MM-DD` date from filenames containing `YYYY_MM_DD` or `YYYY-MM-DD`.
 */
export function extractDateFromFilename(filename: string): string | null {
  const match = filename.match(/(20\d{2}|19\d{2})[_-](\d{2})[_-](\d{2})/);
  if (!match) {
    return null;
  }
  const year = Number.parseInt(match[1], 10);
  const month = Number.parseInt(match[2], 10);
  const day = Number.parseInt(match[3], 10);
  if (month < 1 || month > 12 || day < 1 || day > 31) {
    return null;
  }
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Selects the newest CSV candidate: highest `detectedDate` (`YYYY-MM-DD`) wins,
 * breaking ties or undated files by `mtimeMs` descending, then filename descending.
 */
export function selectNewestCsvCandidate<
  T extends { filename: string; detectedDate: string | null; mtimeMs?: number },
>(candidates: readonly T[]): T | null {
  if (candidates.length === 0) {
    return null;
  }
  const sorted = [...candidates].sort((a, b) => {
    if (a.detectedDate && b.detectedDate) {
      if (a.detectedDate !== b.detectedDate) {
        return a.detectedDate > b.detectedDate ? -1 : 1;
      }
    } else if (a.detectedDate && !b.detectedDate) {
      return -1;
    } else if (!a.detectedDate && b.detectedDate) {
      return 1;
    }

    const mtimeDiff = (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0);
    if (mtimeDiff !== 0) {
      return mtimeDiff;
    }
    return b.filename.localeCompare(a.filename);
  });
  return sorted[0];
}
