import type {
  WikiCustomFact,
  WikiDiffLine,
  WikiInfoDiffItem,
} from "../../../shared/types.js";
import { HttpDomainError, makeBadRequestError } from "../../../shared/errors.js";

/**
 * Defensively normalizes wiki Markdown outside fenced code blocks:
 * 1. Unwraps accidental backtick-wrapped wiki-links: `` `[[Name]]` `` -> `[[Name]]`
 * 2. Unwraps accidental backtick-wrapped dates: `` `[2026-11-04]` `` -> `[2026-11-04]`
 * 3. Splits comma-separated valid ISO date brackets tightly: `[2024-08-30, 2024-09-26]` -> `[2024-08-30][2024-09-26]`
 * 4. Trims whitespace between adjacent valid ISO date citations: `[2024-08-30] [2024-09-26]` -> `[2024-08-30][2024-09-26]`
 */
export function normalizeWikiMarkdown(bodyMd: string): string {
  if (!bodyMd) return "";
  const normalized = bodyMd.replace(/\r\n/g, "\n");
  // Split into alternating non-fence / fenced-code segments
  const parts = normalized.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < parts.length; i += 2) {
    let seg = parts[i]!;
    // Unwrap accidental inline code around [[Wiki-Links]]
    seg = seg.replace(/`\[\[([^[\]\r\n]+)\]\]`/g, "[[$1]]");
    // Unwrap accidental inline code around [YYYY-MM-DD] or [YYYY-MM-DD, YYYY-MM-DD]
    seg = seg.replace(
      /`\[(\d{4}-\d{2}-\d{2}(?:\s*,\s*\d{4}-\d{2}-\d{2})*)\]`/g,
      "[$1]",
    );
    // Split comma-separated ISO dates when every entry is a valid calendar date (tight, no spaces)
    seg = seg.replace(
      /(?<!\[)\[(\d{4}-\d{2}-\d{2}(?:\s*,\s*\d{4}-\d{2}-\d{2})+)\](?!\])/g,
      (full, inner: string) => {
        const dates = inner.split(",").map((s) => s.trim());
        if (dates.length > 1 && dates.every((d) => isValidIsoCalendarDate(d))) {
          return dates.map((d) => `[${d}]`).join("");
        }
        return full;
      },
    );
    // Trim spaces/tabs between consecutive valid ISO date citations ([d1] [d2] [d3] -> [d1][d2][d3])
    let prev: string;
    do {
      prev = seg;
      seg = seg.replace(
        /(?<!\[)(\[\d{4}-\d{2}-\d{2}\])[ \t]+(?=\[\d{4}-\d{2}-\d{2}\](?!\]))/g,
        "$1",
      );
    } while (seg !== prev);
    parts[i] = seg;
  }
  return parts.join("");
}

/**
 * Extracts unique trimmed `[[Wiki-Link]]` target labels in order of appearance.
 * Supports optional display pipe syntax `[[Target|Display]]` by taking the target portion.
 * Skips fenced code blocks so code examples do not pollute the link graph.
 */
export function extractWikiLinkTokens(bodyMd: string): string[] {
  if (!bodyMd) return [];
  const cleaned = normalizeWikiMarkdown(bodyMd).replace(/```[\s\S]*?```/g, "");
  const regex = /\[\[([^[\]\r\n]+)\]\]/g;
  const seen = new Set<string>();
  const results: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const rawInside = match[1]?.trim() ?? "";
    if (!rawInside) continue;
    const pipeIdx = rawInside.indexOf("|");
    const target = (pipeIdx >= 0 ? rawInside.slice(0, pipeIdx) : rawInside).trim();
    if (!target) continue;
    const key = target.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      results.push(target);
    }
  }

  return results;
}

function isValidIsoCalendarDate(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const y = Number.parseInt(m[1]!, 10);
  const mo = Number.parseInt(m[2]!, 10);
  const d = Number.parseInt(m[3]!, 10);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

/**
 * Extracts unique valid `[YYYY-MM-DD]` date citations in order of appearance.
 * Ignores double-bracketed `[[YYYY-MM-DD]]` wiki links and fenced code blocks.
 */
export function extractDateCitations(bodyMd: string): string[] {
  if (!bodyMd) return [];
  const cleaned = normalizeWikiMarkdown(bodyMd).replace(/```[\s\S]*?```/g, "");
  const regex = /(?<!\[)\[(\d{4}-\d{2}-\d{2})\](?!\])/g;
  const seen = new Set<string>();
  const results: string[] = [];

  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const iso = match[1]!;
    if (!isValidIsoCalendarDate(iso)) continue;
    if (!seen.has(iso)) {
      seen.add(iso);
      results.push(iso);
    }
  }

  return results;
}

/**
 * Strips an outer ```` ```markdown ... ``` ```` (or ```` ```md ```` / ```` ``` ````) wrapper
 * commonly produced when users copy-paste responses from web LLMs, while preserving any
 * internal fenced blocks.
 */
export function stripOuterMarkdownFences(raw: string): string {
  const normalized = (raw ?? "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return "";

  const openMatch = /^```(?:json|markdown|md|txt)?[ \t]*\n([\s\S]*)\n```[ \t]*$/i.exec(
    normalized,
  );
  if (openMatch && openMatch[1] !== undefined) {
    // Only strip if the opening fence closes at the very end (not a mid-doc block + another block)
    const inner = openMatch[1];
    const fenceLineCount = (inner.match(/^```/gm) ?? []).length;
    if (fenceLineCount % 2 === 0) {
      return inner.trim();
    }
  }
  return normalized;
}

function validateInfoArray(raw: unknown): WikiCustomFact[] {
  if (!Array.isArray(raw)) {
    throw new HttpDomainError(
      makeBadRequestError(
        'Missing "info" array',
        'Expected a JSON array of { "label": "...", "value": "..." } objects.',
      ),
    );
  }
  const info: WikiCustomFact[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid info entry",
          `Item at info[${i}] must be an object with string "label" and "value" fields.`,
        ),
      );
    }
    const obj = entry as Record<string, unknown>;
    if (typeof obj.label !== "string" || typeof obj.value !== "string") {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid info entry",
          `Item at info[${i}] must have string "label" and "value" fields.`,
        ),
      );
    }
    const label = obj.label.trim().slice(0, 80);
    const value = obj.value.trim().slice(0, 240);
    if (label && value) {
      info.push({ label, value });
    }
  }
  return info;
}

/**
 * Parses a Wiki Prompt Relay response in either:
 * 1. **Hybrid Two-Part Format (primary):** leading ` ```json [ ... ] ``` ` array block for `Info`,
 *    followed directly by raw, unescaped Markdown for the article body.
 * 2. **Legacy JSON Object Format (compatible):** `{ "info": [...], "bodyMd": "..." }`.
 */
export function parseWikiRelayResponse(rawInput: string): {
  bodyMd: string;
  info: WikiCustomFact[];
} {
  const normalized = (rawInput ?? "").replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Empty response",
        "Paste the AI response: a leading ```json [...] ``` Info block followed by raw Markdown.",
      ),
    );
  }

  // Case 1: Leading fenced JSON array block + raw Markdown body
  const hybridFenceMatch =
    /^```(?:json)?[ \t]*\n([\s\S]*?)\n```[ \t]*(?:\n+([\s\S]*))?$/i.exec(
      normalized,
    );
  if (hybridFenceMatch && hybridFenceMatch[1] !== undefined) {
    const firstBlock = hybridFenceMatch[1].trim();
    const trailingRaw = (hybridFenceMatch[2] ?? "").trim();

    if (firstBlock.startsWith("[")) {
      let parsedArr: unknown;
      try {
        parsedArr = JSON.parse(firstBlock);
      } catch (err) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid Info JSON block",
            `Could not parse the leading JSON Info array: ${err instanceof Error ? err.message : String(err)}`,
            [
              'Ensure the top ```json block contains a valid JSON array like [{"label": "Role", "value": "Teammate"}].',
              "Make sure it closes with ``` on its own line before the article body.",
            ],
          ),
        );
      }
      const info = validateInfoArray(parsedArr);
      const bodyMd = stripOuterMarkdownFences(trailingRaw);
      if (!bodyMd.trim()) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Missing article body",
            "Found the Info JSON block, but no Markdown article body appeared below the closing ``` fence.",
          ),
        );
      }
      return {
        bodyMd: normalizeWikiMarkdown(bodyMd.trim()),
        info,
      };
    }

    // Fenced legacy `{ "info": [...], "bodyMd": "..." }` object
    if (firstBlock.startsWith("{") && !trailingRaw) {
      return parseStrictWikiRelayJson(normalized);
    }
  }

  // Case 2: Unfenced leading `[...]` JSON array + blank line + raw Markdown body
  if (normalized.startsWith("[")) {
    let depth = 0;
    let inStr = false;
    let escaped = false;
    let endIdx = -1;
    for (let i = 0; i < normalized.length; i += 1) {
      const ch = normalized[i]!;
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "[") depth += 1;
        else if (ch === "]") {
          depth -= 1;
          if (depth === 0) {
            endIdx = i;
            break;
          }
        }
      }
    }
    if (endIdx > 0) {
      const arrText = normalized.slice(0, endIdx + 1);
      const restText = normalized.slice(endIdx + 1).trim();
      let parsedArr: unknown;
      try {
        parsedArr = JSON.parse(arrText);
      } catch (err) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid Info JSON block",
            `Could not parse the leading JSON Info array: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
      }
      const info = validateInfoArray(parsedArr);
      const bodyMd = stripOuterMarkdownFences(restText);
      if (!bodyMd.trim()) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Missing article body",
            "Found the Info JSON array, but no Markdown article body appeared after it.",
          ),
        );
      }
      return {
        bodyMd: normalizeWikiMarkdown(bodyMd.trim()),
        info,
      };
    }
  }

  // Case 3: Legacy strict JSON object `{ "info": [...], "bodyMd": "..." }`
  const stripped = stripOuterMarkdownFences(normalized);
  if (stripped.startsWith("{")) {
    return parseStrictWikiRelayJson(normalized);
  }

  throw new HttpDomainError(
    makeBadRequestError(
      "Unrecognized Prompt Relay format",
      "Expected a leading ```json Info array block followed by raw Markdown article prose (or a legacy { \"info\": [...], \"bodyMd\": \"...\" } JSON object).",
      [
        'Start with: ```json\\n[{ "label": "Role", "value": "Teammate" }]\\n```',
        "Then write the full Markdown article body directly below the closing fence.",
      ],
    ),
  );
}

/**
 * Strictly parses a legacy Prompt Relay JSON payload of shape:
 * `{ "info": [{ "label": "...", "value": "..." }], "bodyMd": "..." }`
 */
export function parseStrictWikiRelayJson(rawInput: string): {
  bodyMd: string;
  info: WikiCustomFact[];
} {
  const stripped = stripOuterMarkdownFences(rawInput ?? "");
  if (!stripped) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Empty response",
        "Paste the JSON object returned by the AI ({ \"info\": [...], \"bodyMd\": \"...\" }).",
      ),
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripped);
  } catch (err) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid JSON response",
        `Expected strict JSON matching { "info": [...], "bodyMd": "..." }. Parse error: ${err instanceof Error ? err.message : String(err)}`,
        [
          "Ensure the pasted response is valid JSON with double-quoted keys and strings.",
          "Tip: Re-generate the prompt to use the simpler two-part format (```json Info array + raw Markdown).",
        ],
      ),
    );
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid JSON shape",
        'Expected a JSON object with "info" (array) and "bodyMd" (non-empty string).',
      ),
    );
  }

  const record = parsed as Record<string, unknown>;
  if (typeof record.bodyMd !== "string" || record.bodyMd.trim().length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        'Missing "bodyMd"',
        'The JSON response must include a non-empty string field named "bodyMd".',
      ),
    );
  }

  const info = validateInfoArray(record.info);
  return {
    bodyMd: normalizeWikiMarkdown(record.bodyMd.trim()),
    info,
  };
}

/**
 * Computes a structured diff between current and proposed Infobox `Info` facts
 * matched case-insensitively by label.
 */
export function computeInfoDiff(
  currentInfo: readonly WikiCustomFact[],
  proposedInfo: readonly WikiCustomFact[],
): WikiInfoDiffItem[] {
  const currentByKey = new Map<string, WikiCustomFact>();
  for (const f of currentInfo) {
    currentByKey.set(f.label.trim().toLowerCase(), f);
  }
  const seenKeys = new Set<string>();
  const diff: WikiInfoDiffItem[] = [];

  for (const next of proposedInfo) {
    const key = next.label.trim().toLowerCase();
    seenKeys.add(key);
    const prev = currentByKey.get(key);
    if (!prev) {
      diff.push({
        kind: "added",
        label: next.label,
        oldValue: null,
        newValue: next.value,
      });
    } else if (prev.value !== next.value || prev.label !== next.label) {
      diff.push({
        kind: "changed",
        label: next.label,
        oldValue: prev.value,
        newValue: next.value,
      });
    } else {
      diff.push({
        kind: "unchanged",
        label: next.label,
        oldValue: prev.value,
        newValue: next.value,
      });
    }
  }

  for (const prev of currentInfo) {
    const key = prev.label.trim().toLowerCase();
    if (!seenKeys.has(key)) {
      diff.push({
        kind: "removed",
        label: prev.label,
        oldValue: prev.value,
        newValue: null,
      });
    }
  }

  return diff;
}

/**
 * Computes a deterministic line-level diff between `oldText` and `newText`
 * using LCS dynamic programming (with a safe fallback for very large files).
 */
export function computeLineDiff(
  oldText: string,
  newText: string,
): {
  diffLines: WikiDiffLine[];
  stats: { added: number; removed: number; unchanged: number };
} {
  const normOld = (oldText ?? "").replace(/\r\n/g, "\n");
  const normNew = (newText ?? "").replace(/\r\n/g, "\n");

  const oldLines = normOld.length === 0 ? [] : normOld.split("\n");
  const newLines = normNew.length === 0 ? [] : normNew.split("\n");

  const diffLines: WikiDiffLine[] = [];

  // Trim common prefix and suffix to keep DP matrix tiny on typical edits
  let prefixLen = 0;
  const minLen = Math.min(oldLines.length, newLines.length);
  while (prefixLen < minLen && oldLines[prefixLen] === newLines[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    oldLines[oldLines.length - 1 - suffixLen] ===
      newLines[newLines.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  for (let i = 0; i < prefixLen; i += 1) {
    diffLines.push({
      kind: "unchanged",
      text: oldLines[i]!,
      oldLineNo: i + 1,
      newLineNo: i + 1,
    });
  }

  const midOld = oldLines.slice(prefixLen, oldLines.length - suffixLen);
  const midNew = newLines.slice(prefixLen, newLines.length - suffixLen);
  const m = midOld.length;
  const n = midNew.length;

  if (m === 0 && n > 0) {
    for (let j = 0; j < n; j += 1) {
      diffLines.push({
        kind: "added",
        text: midNew[j]!,
        oldLineNo: null,
        newLineNo: prefixLen + j + 1,
      });
    }
  } else if (n === 0 && m > 0) {
    for (let i = 0; i < m; i += 1) {
      diffLines.push({
        kind: "removed",
        text: midOld[i]!,
        oldLineNo: prefixLen + i + 1,
        newLineNo: null,
      });
    }
  } else if (m * n <= 400_000) {
    // Standard LCS DP table
    const dp = new Int32Array((m + 1) * (n + 1));
    const cols = n + 1;
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midOld[i] === midNew[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * cols + j]!;
          const right = dp[i * cols + (j + 1)]!;
          dp[i * cols + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midOld[i] === midNew[j]) {
        diffLines.push({
          kind: "unchanged",
          text: midOld[i]!,
          oldLineNo: prefixLen + i + 1,
          newLineNo: prefixLen + j + 1,
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
        diffLines.push({
          kind: "removed",
          text: midOld[i]!,
          oldLineNo: prefixLen + i + 1,
          newLineNo: null,
        });
        i += 1;
      } else {
        diffLines.push({
          kind: "added",
          text: midNew[j]!,
          oldLineNo: null,
          newLineNo: prefixLen + j + 1,
        });
        j += 1;
      }
    }
    while (i < m) {
      diffLines.push({
        kind: "removed",
        text: midOld[i]!,
        oldLineNo: prefixLen + i + 1,
        newLineNo: null,
      });
      i += 1;
    }
    while (j < n) {
      diffLines.push({
        kind: "added",
        text: midNew[j]!,
        oldLineNo: null,
        newLineNo: prefixLen + j + 1,
      });
      j += 1;
    }
  } else {
    // Fallback for extremely large documents
    for (let i = 0; i < m; i += 1) {
      diffLines.push({
        kind: "removed",
        text: midOld[i]!,
        oldLineNo: prefixLen + i + 1,
        newLineNo: null,
      });
    }
    for (let j = 0; j < n; j += 1) {
      diffLines.push({
        kind: "added",
        text: midNew[j]!,
        oldLineNo: null,
        newLineNo: prefixLen + j + 1,
      });
    }
  }

  for (let k = 0; k < suffixLen; k += 1) {
    const oldIdx = oldLines.length - suffixLen + k;
    const newIdx = newLines.length - suffixLen + k;
    diffLines.push({
      kind: "unchanged",
      text: oldLines[oldIdx]!,
      oldLineNo: oldIdx + 1,
      newLineNo: newIdx + 1,
    });
  }

  let added = 0;
  let removed = 0;
  let unchanged = 0;
  for (const line of diffLines) {
    if (line.kind === "added") added += 1;
    else if (line.kind === "removed") removed += 1;
    else unchanged += 1;
  }

  return {
    diffLines,
    stats: { added, removed, unchanged },
  };
}

/**
 * Rough token count estimate (`Math.ceil(text.length / 4)`) per DESIGN Section 3.4.1.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Produces a concise plain-text snippet from canonical Markdown for Wiki Hub cards.
 */
export function extractPlainExcerpt(bodyMd: string, maxLen = 170): string {
  const cleaned = (bodyMd ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s*(\[![A-Z]+\]\s*)?/gm, "")
    .replace(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_m, target, label) =>
      String(label ?? target),
    )
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*+]\s+/gm, "• ")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
}
