import type { ImportWarning } from "../../../shared/types.js";

export interface ParsedScaleReading {
  name: string;
  value: number;
  maxValue: number;
  unit: string;
}

export interface RegexMetricRuleLookup {
  slug: string;
  label: string;
  pattern: string;
  unit: string;
  minValue: number | null;
  maxValue: number | null;
  enabled: boolean;
}

export interface CompiledMetricRule extends RegexMetricRuleLookup {
  regex: RegExp;
}

export interface ParsedMetricReading {
  slug: string;
  label: string;
  value: number;
  unit: string;
  rawMatch: string;
}

const SCALE_PATTERN = /^([^:]+):\s*(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(?:\s*(.*))?$/;

/**
 * Replaces HTML `&nbsp;` entities and Unicode non-breaking spaces (`\u00a0`)
 * with normal ASCII spaces.
 */
export function normalizeSpaces(input: string): string {
  return input.replace(/&nbsp;/gi, " ").replace(/\u00a0/g, " ");
}

/**
 * Parses a Daylio pipe-delimited `scales` string (e.g.
 * `"Productivity: 4/7\u00a0points | Energy: 3/7\u00a0points"`).
 * Unmatched fragments emit non-fatal warnings instead of aborting ingestion.
 */
export function parseScalesString(
  rawScales: string,
  rowNumber?: number,
): { scales: ParsedScaleReading[]; warnings: ImportWarning[] } {
  const scales: ParsedScaleReading[] = [];
  const warnings: ImportWarning[] = [];

  if (!rawScales || rawScales.trim().length === 0) {
    return { scales, warnings };
  }

  const normalized = normalizeSpaces(rawScales);
  const fragments = normalized.split("|");

  for (const rawFragment of fragments) {
    const fragment = rawFragment.replace(/\s+/g, " ").trim();
    if (!fragment) {
      continue;
    }

    const match = fragment.match(SCALE_PATTERN);
    if (!match) {
      warnings.push({
        code: "SCALE_PARSE_WARNING",
        message: rowNumber
          ? `Row ${rowNumber}: could not parse scale fragment "${fragment}".`
          : `Could not parse scale fragment "${fragment}".`,
        rowNumber,
        value: fragment,
      });
      continue;
    }

    const name = match[1].trim();
    const value = Number.parseFloat(match[2]);
    const maxValue = Number.parseFloat(match[3]);
    const unit = (match[4] ?? "").trim();

    if (
      !name ||
      !Number.isFinite(value) ||
      !Number.isFinite(maxValue) ||
      maxValue <= 0
    ) {
      warnings.push({
        code: "SCALE_PARSE_WARNING",
        message: rowNumber
          ? `Row ${rowNumber}: invalid numeric bounds in scale "${fragment}".`
          : `Invalid numeric bounds in scale "${fragment}".`,
        rowNumber,
        value: fragment,
      });
      continue;
    }

    scales.push({ name, value, maxValue, unit });
  }

  return { scales, warnings };
}

/**
 * Compiles enabled regex metric rules with the case-insensitive (`i`) flag,
 * guarding invalid user-configured regexes cleanly with non-fatal warnings.
 */
export function compileMetricRules(
  rules: readonly RegexMetricRuleLookup[],
): { compiled: CompiledMetricRule[]; warnings: ImportWarning[] } {
  const compiled: CompiledMetricRule[] = [];
  const warnings: ImportWarning[] = [];

  for (const rule of rules) {
    if (!rule.enabled) {
      continue;
    }
    try {
      const regex = new RegExp(rule.pattern, "i");
      compiled.push({ ...rule, regex });
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      warnings.push({
        code: "INVALID_METRIC_REGEX",
        message: `Metric rule "${rule.slug}" has an invalid regex (${detail}) and was skipped.`,
        value: rule.pattern,
      });
    }
  }

  return { compiled, warnings };
}

/**
 * Executes pre-compiled regex metric rules against plain note text and validates
 * optional `[minValue, maxValue]` bounds.
 */
export function extractCompiledMetrics(
  plainNoteText: string,
  compiledRules: readonly CompiledMetricRule[],
  rowNumber?: number,
): { metrics: ParsedMetricReading[]; warnings: ImportWarning[] } {
  const metrics: ParsedMetricReading[] = [];
  const warnings: ImportWarning[] = [];

  if (!plainNoteText || compiledRules.length === 0) {
    return { metrics, warnings };
  }

  const normalizedText = normalizeSpaces(plainNoteText);

  for (const rule of compiledRules) {
    const match = normalizedText.match(rule.regex);
    if (!match) {
      continue;
    }

    const rawCapture = match[1] ?? match[0];
    const value = Number.parseFloat(rawCapture);
    if (!Number.isFinite(value)) {
      warnings.push({
        code: "METRIC_PARSE_WARNING",
        message: rowNumber
          ? `Row ${rowNumber}: metric "${rule.slug}" matched "${match[0]}" but could not parse a number.`
          : `Metric "${rule.slug}" matched "${match[0]}" but could not parse a number.`,
        rowNumber,
        value: match[0],
      });
      continue;
    }

    if (rule.minValue !== null && value < rule.minValue) {
      warnings.push({
        code: "METRIC_OUT_OF_RANGE",
        message: rowNumber
          ? `Row ${rowNumber}: metric "${rule.slug}" value ${value} is below minimum ${rule.minValue}.`
          : `Metric "${rule.slug}" value ${value} is below minimum ${rule.minValue}.`,
        rowNumber,
        value: String(value),
      });
      continue;
    }

    if (rule.maxValue !== null && value > rule.maxValue) {
      warnings.push({
        code: "METRIC_OUT_OF_RANGE",
        message: rowNumber
          ? `Row ${rowNumber}: metric "${rule.slug}" value ${value} exceeds maximum ${rule.maxValue}.`
          : `Metric "${rule.slug}" value ${value} exceeds maximum ${rule.maxValue}.`,
        rowNumber,
        value: String(value),
      });
      continue;
    }

    metrics.push({
      slug: rule.slug,
      label: rule.label,
      value,
      unit: rule.unit,
      rawMatch: match[0],
    });
  }

  return { metrics, warnings };
}

/**
 * Convenience wrapper compiling rules and extracting metrics from plain note text.
 */
export function extractRegexMetrics(
  plainNoteText: string,
  rules: readonly RegexMetricRuleLookup[],
  rowNumber?: number,
): { metrics: ParsedMetricReading[]; warnings: ImportWarning[] } {
  const { compiled, warnings: compileWarnings } = compileMetricRules(rules);
  const { metrics, warnings: extractWarnings } = extractCompiledMetrics(
    plainNoteText,
    compiled,
    rowNumber,
  );
  return {
    metrics,
    warnings: [...compileWarnings, ...extractWarnings],
  };
}
