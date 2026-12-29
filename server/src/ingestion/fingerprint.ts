import crypto from "node:crypto";

export interface EntryFingerprintInput {
  entryDate: string;
  entryTime: string;
  mood: string;
  noteTitle: string;
  rawActivitiesStr: string;
  rawScalesStr: string;
  rawNoteHtml: string;
}

/**
 * Splits a pipe-delimited Daylio activities string into trimmed, deduplicated,
 * deterministically sorted activity names.
 */
export function normalizeActivitiesList(rawActivities: string): string[] {
  if (!rawActivities) {
    return [];
  }
  const unique = new Set<string>();
  for (const part of rawActivities.split("|")) {
    const cleaned = part.replace(/\u00a0/g, " ").trim();
    if (cleaned.length > 0) {
      unique.add(cleaned);
    }
  }
  return Array.from(unique).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Normalizes a Daylio scales string (replacing `\u00a0` / `&nbsp;` with normal
 * spaces, collapsing internal whitespace, and sorting pipe-delimited items).
 */
export function normalizeScalesList(rawScales: string): string[] {
  if (!rawScales) {
    return [];
  }
  const normalized = rawScales
    .replace(/&nbsp;/gi, " ")
    .replace(/\u00a0/g, " ");
  const items: string[] = [];
  for (const part of normalized.split("|")) {
    const cleaned = part.replace(/\s+/g, " ").trim();
    if (cleaned.length > 0) {
      items.push(cleaned);
    }
  }
  return items.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Normalizes note HTML/text before hashing (line endings, NBSP, outer whitespace).
 */
export function normalizeNoteHtml(rawNoteHtml: string): string {
  if (!rawNoteHtml) {
    return "";
  }
  return rawNoteHtml
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\u00a0/g, " ")
    .trim();
}

/**
 * Computes the base SHA-256 hex digest for a normalized Daylio journal entry
 * without the per-batch duplicate occurrence suffix.
 */
export function computeEntryBaseHash(input: EntryFingerprintInput): string {
  const sortedActivities = normalizeActivitiesList(input.rawActivitiesStr);
  const normalizedScales = normalizeScalesList(input.rawScalesStr);
  const normalizedNoteHtml = normalizeNoteHtml(input.rawNoteHtml);

  const payload = [
    input.entryDate.trim(),
    input.entryTime.trim(),
    input.mood.trim().toLowerCase(),
    input.noteTitle.trim(),
    sortedActivities.join("|"),
    normalizedScales.join("|"),
    normalizedNoteHtml,
  ].join("\x1f");

  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Computes a collision-safe entry fingerprint with `#<occurrence>` suffix.
 */
export function computeEntryFingerprint(
  input: EntryFingerprintInput,
  occurrenceIndex = 1,
): string {
  const baseHash = computeEntryBaseHash(input);
  return `${baseHash}#${occurrenceIndex}`;
}

/**
 * Assigns distinct, deterministic fingerprints to every row in an import batch,
 * handling same-minute duplicates including byte-identical rows.
 */
export function assignBatchFingerprints(
  rows: readonly EntryFingerprintInput[],
): string[] {
  const seenCounts = new Map<string, number>();
  const fingerprints: string[] = [];

  for (const row of rows) {
    const baseHash = computeEntryBaseHash(row);
    const nextCount = (seenCounts.get(baseHash) ?? 0) + 1;
    seenCounts.set(baseHash, nextCount);
    fingerprints.push(`${baseHash}#${nextCount}`);
  }

  return fingerprints;
}

/**
 * Computes a stable SHA-256 fingerprint for an extracted journal bullet point
 * so re-parsing reconciles bullets in place and preserves `bullet_points.id`.
 */
export function computeBulletFingerprint(
  bulletType: string,
  sectionLabel: string,
  bulletIndex: number,
  text: string,
): string {
  const payload = [
    bulletType.trim(),
    sectionLabel.trim().toLowerCase(),
    String(bulletIndex),
    text.replace(/\s+/g, " ").trim(),
  ].join("\x1f");

  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}
