import {
  MOOD_SCORE_MAX,
  MOOD_SCORE_MIN,
  UNMAPPED_MOOD_FALLBACK_SCORE,
} from "./constants.js";

/**
 * Clamps a numeric mood score strictly into the Daylio [1, 5] range.
 * Non-finite inputs fall back to the neutral score (3).
 */
export function clampMoodScore(score: number): number {
  if (!Number.isFinite(score)) {
    return UNMAPPED_MOOD_FALLBACK_SCORE;
  }
  return Math.min(MOOD_SCORE_MAX, Math.max(MOOD_SCORE_MIN, score));
}

/**
 * Computes an entry's adjusted mood score by summing all active activity
 * offsets onto its raw Daylio score and strictly clamping to [1, 5].
 */
export function computeAdjustedEntryMood(
  rawScore: number,
  activityOffsets: readonly number[],
): number {
  const base = Number.isFinite(rawScore)
    ? rawScore
    : UNMAPPED_MOOD_FALLBACK_SCORE;
  let offsetSum = 0;
  for (const offset of activityOffsets) {
    if (Number.isFinite(offset)) {
      offsetSum += offset;
    }
  }
  return clampMoodScore(base + offsetSum);
}

/**
 * Computes the unweighted mean of all entry mood scores on a day.
 * Returns null if the array is empty or contains no finite numbers.
 */
export function computeDailyMoodAverage(
  scores: readonly number[],
): number | null {
  let sum = 0;
  let count = 0;
  for (const score of scores) {
    if (Number.isFinite(score)) {
      sum += score;
      count += 1;
    }
  }
  if (count === 0) {
    return null;
  }
  return sum / count;
}

/**
 * Computes the Pearson correlation coefficient r across aligned pairs (xs[i], ys[i]).
 * Returns { r: null, n } when fewer than 2 valid pairs exist or variance is zero.
 */
export function computePearsonCorrelation(
  xs: readonly number[],
  ys: readonly number[],
): { r: number | null; n: number } {
  const len = Math.min(xs.length, ys.length);
  const validX: number[] = [];
  const validY: number[] = [];

  for (let i = 0; i < len; i += 1) {
    const x = xs[i];
    const y = ys[i];
    if (Number.isFinite(x) && Number.isFinite(y)) {
      validX.push(x);
      validY.push(y);
    }
  }

  const n = validX.length;
  if (n < 2) {
    return { r: null, n };
  }

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += validX[i];
    sumY += validY[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = validX[i] - meanX;
    const dy = validY[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  if (varX === 0 || varY === 0) {
    return { r: null, n };
  }

  const r = cov / Math.sqrt(varX * varY);
  if (!Number.isFinite(r)) {
    return { r: null, n };
  }
  return { r: Math.max(-1, Math.min(1, r)), n };
}

/**
 * Counts whitespace-delimited words in a single bullet or plain-text snippet.
 */
export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) {
    return 0;
  }
  return trimmed.split(/\s+/).length;
}

/**
 * Computes the word count of a main journal entry across ALL of its bullet
 * texts (excluding boilerplate section headings). Returns null for non-main
 * entries or main journals with 0 words.
 */
export function computeEntryWordCount(
  isMainJournal: boolean,
  bulletTexts: readonly string[],
): number | null {
  if (!isMainJournal) {
    return null;
  }
  let total = 0;
  for (const text of bulletTexts) {
    total += countWords(text);
  }
  return total > 0 ? total : null;
}
