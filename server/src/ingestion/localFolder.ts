import fs from "node:fs";
import path from "node:path";
import type { ConfigSourceTestResponse } from "../../../shared/types.js";
import { HttpDomainError, redactLocalPathHint } from "../config.js";

export interface LocalCsvCandidate {
  filePath: string;
  filename: string;
  detectedDate: string | null;
  mtimeMs: number;
}

export interface LocalCsvResult {
  filePath: string;
  filename: string;
  detectedDate: string | null;
  csvText: string;
}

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

function validateFolderPath(folderPath: string): string {
  if (typeof folderPath !== "string" || folderPath.trim().length === 0) {
    throw new HttpDomainError({
      code: "BAD_REQUEST",
      title: "Local folder not configured",
      message: "Please configure a local folder path containing your Daylio CSV exports.",
      steps: [
        "Open Settings -> Sync & Import.",
        "Enter the directory path where Daylio CSV exports are saved (e.g., Google Drive for Desktop folder).",
        "Click Test to verify access, then Save.",
      ],
      httpStatusHint: 400,
    });
  }

  const trimmed = folderPath.trim();
  if (/[\r\n\0]/.test(trimmed)) {
    throw new HttpDomainError({
      code: "BAD_REQUEST",
      title: "Invalid local folder path",
      message: "The local folder path contains invalid control characters.",
      steps: ["Remove any line breaks or control characters from the folder path."],
      httpStatusHint: 400,
    });
  }

  const resolved = path.resolve(trimmed);
  let stats: fs.Stats;
  try {
    stats = fs.statSync(resolved);
  } catch {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Local folder not found",
      message: `The configured folder (${redactLocalPathHint(resolved) ?? "folder"}) does not exist or cannot be accessed.`,
      steps: [
        "Verify the folder path in Settings -> Sync & Import.",
        "Confirm Google Drive for Desktop (if used) is running and mounted.",
        "Alternatively, upload a Daylio CSV directly via the Import modal.",
      ],
      httpStatusHint: 404,
    });
  }

  if (!stats.isDirectory()) {
    throw new HttpDomainError({
      code: "BAD_REQUEST",
      title: "Path is not a directory",
      message: `The configured path (${redactLocalPathHint(resolved) ?? "path"}) is a file, not a folder.`,
      steps: [
        "Select the parent folder containing your daylio_export_*.csv files rather than a single file.",
      ],
      httpStatusHint: 400,
    });
  }

  return resolved;
}

/**
 * Discovers the newest `*.csv` file inside a local directory without reading its contents.
 */
export function findLatestCsvInFolder(folderPath: string): LocalCsvCandidate {
  const resolvedDir = validateFolderPath(folderPath);
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(resolvedDir, { withFileTypes: true });
  } catch {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Cannot read local folder",
      message: `Permission denied or I/O error reading ${redactLocalPathHint(resolvedDir) ?? "folder"}.`,
      steps: [
        "Check folder read permissions for the current user.",
        "Alternatively, upload the CSV directly via the Import modal.",
      ],
      httpStatusHint: 403,
    });
  }

  const candidates: LocalCsvCandidate[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".csv")) {
      continue;
    }
    const candidatePath = path.join(resolvedDir, entry.name);
    let mtimeMs = 0;
    try {
      mtimeMs = fs.statSync(candidatePath).mtimeMs;
    } catch {
      continue;
    }
    candidates.push({
      filePath: candidatePath,
      filename: entry.name,
      detectedDate: extractDateFromFilename(entry.name),
      mtimeMs,
    });
  }

  const newest = selectNewestCsvCandidate(candidates);
  if (!newest) {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "No CSV files found",
      message: `No *.csv files were found inside ${redactLocalPathHint(resolvedDir) ?? "the configured folder"}.`,
      steps: [
        "Export a CSV from Daylio into this folder (e.g., daylio_export_2026_12_21.csv).",
        "If syncing through Google Drive for Desktop, verify the files have finished syncing.",
      ],
      httpStatusHint: 404,
    });
  }

  return newest;
}

/**
 * Scans a local directory, picks the newest `*.csv` file (preferring `YYYY_MM_DD`
 * or `YYYY-MM-DD` filename date, falling back to `mtimeMs`), and reads its UTF-8 text.
 */
export function scanLocalFolderLatestCsv(folderPath: string): LocalCsvResult {
  const newest = findLatestCsvInFolder(folderPath);
  let csvText: string;
  try {
    csvText = fs.readFileSync(newest.filePath, "utf8");
  } catch {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Failed to read CSV file",
      message: `Found "${newest.filename}" but could not read its contents.`,
      steps: [
        "Ensure the file is not locked by another application or still downloading from the cloud.",
        "Retry Sync or upload the file manually.",
      ],
      httpStatusHint: 500,
    });
  }

  return {
    filePath: newest.filePath,
    filename: newest.filename,
    detectedDate: newest.detectedDate,
    csvText,
  };
}

/**
 * Tests reachability of a local folder and reports the latest CSV discovered.
 */
export function testLocalFolder(folderPath: string): ConfigSourceTestResponse {
  try {
    const newest = findLatestCsvInFolder(folderPath);
    const dateSuffix = newest.detectedDate ? ` (${newest.detectedDate})` : "";
    return {
      reachable: true,
      latestFilename: newest.filename,
      detectedDate: newest.detectedDate,
      message: `Folder is readable. Latest CSV: ${newest.filename}${dateSuffix}.`,
    };
  } catch (err) {
    if (err instanceof HttpDomainError) {
      return {
        reachable: false,
        latestFilename: null,
        detectedDate: null,
        message: err.actionable.message,
      };
    }
    return {
      reachable: false,
      latestFilename: null,
      detectedDate: null,
      message: "Unable to access the specified local folder.",
    };
  }
}
