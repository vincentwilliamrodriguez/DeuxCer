import {
  NodeType,
  parse as parseHtml,
  type HTMLElement,
  type Node as HtmlNode,
} from "node-html-parser";
import type { BulletType } from "../../../shared/types.js";
import { computeBulletFingerprint } from "./fingerprint.js";

export interface BulletHeaderRuleLookup {
  headerText: string;
  bulletType: BulletType;
}

export interface ExtractedBullet {
  bulletType: BulletType;
  sectionLabel: string;
  bulletIndex: number;
  text: string;
  fingerprint: string;
}

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: "\"",
  apos: "'",
  ndash: "\u2013",
  mdash: "\u2014",
  hellip: "\u2026",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  bull: "\u2022",
  middot: "\u00b7",
};

const BLOCK_TAGS = new Set([
  "DIV",
  "P",
  "LI",
  "OL",
  "UL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "TR",
]);

/**
 * Single-pass HTML entity decoder handling named and numeric (decimal/hex) entities.
 */
export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes("&")) {
    return input.replace(/\u00a0/g, " ");
  }

  return input
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, entity: string) => {
      if (entity.startsWith("#x") || entity.startsWith("#X")) {
        const codePoint = Number.parseInt(entity.slice(2), 16);
        if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
      if (entity.startsWith("#")) {
        const codePoint = Number.parseInt(entity.slice(1), 10);
        if (Number.isFinite(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff) {
          return String.fromCodePoint(codePoint);
        }
        return match;
      }
      const lower = entity.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)) {
        return NAMED_HTML_ENTITIES[lower];
      }
      return match;
    })
    .replace(/\u00a0/g, " ");
}

function normalizeHeaderKey(text: string): string {
  return decodeHtmlEntities(text).replace(/\s+/g, " ").trim().toLowerCase();
}

function normalizeInlineText(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isElementNode(node: HtmlNode): node is HTMLElement {
  return node.nodeType === NodeType.ELEMENT_NODE;
}

function isTextNode(node: HtmlNode): boolean {
  return node.nodeType === NodeType.TEXT_NODE;
}

function getTagName(el: HTMLElement): string {
  return (el.tagName || el.rawTagName || "").toUpperCase();
}

function collectNodeText(node: HtmlNode, skipNestedLists: boolean): string {
  if (isTextNode(node)) {
    return node.rawText ?? "";
  }
  if (!isElementNode(node)) {
    return "";
  }

  const tag = getTagName(node);
  if (skipNestedLists && (tag === "UL" || tag === "OL")) {
    return "";
  }
  if (tag === "BR") {
    return "\n";
  }

  const parts: string[] = [];
  for (const child of node.childNodes) {
    parts.push(collectNodeText(child, skipNestedLists));
  }
  const inner = parts.join("");

  if (BLOCK_TAGS.has(tag)) {
    return `\n${inner}\n`;
  }
  return inner;
}

/**
 * Converts a Daylio HTML (or plain-text) note into sanitized plain text
 * with decoded entities and normalized whitespace/line breaks.
 */
export function extractPlainText(rawHtml: string): string {
  if (!rawHtml || rawHtml.trim().length === 0) {
    return "";
  }

  // Fast path if there are no angle brackets at all.
  if (!rawHtml.includes("<")) {
    return normalizeInlineText(rawHtml);
  }

  const root = parseHtml(rawHtml, {
    blockTextElements: { script: false, noscript: false, style: false, pre: true },
  });
  const rawCollected = collectNodeText(root, false);
  return normalizeInlineText(rawCollected);
}

interface HeaderRuleEntry {
  headerText: string;
  bulletType: BulletType;
}

function buildHeaderLookup(
  rules: readonly BulletHeaderRuleLookup[],
): Map<string, HeaderRuleEntry> {
  const map = new Map<string, HeaderRuleEntry>();
  for (const rule of rules) {
    const key = normalizeHeaderKey(rule.headerText);
    if (key) {
      map.set(key, {
        headerText: rule.headerText.trim(),
        bulletType: rule.bulletType,
      });
    }
    const strippedKey = key.replace(/:+$/, "").trim();
    if (strippedKey && !map.has(strippedKey)) {
      map.set(strippedKey, {
        headerText: rule.headerText.trim(),
        bulletType: rule.bulletType,
      });
    }
  }
  return map;
}

/**
 * Extracts ordered, typed bullet points from a Daylio note using pure-JS
 * DOM-order traversal (`node-html-parser`). Handles `<ol>`/`<ul>` wrapped in
 * nested `<div>` containers while tracking active `<b>`/`<strong>` headers.
 */
export function extractBulletsFromNote(
  rawHtml: string,
  isMainJournal: boolean,
  headerRules: readonly BulletHeaderRuleLookup[],
  options?: { onUnmappedHeader?: (rawHeader: string) => void },
): ExtractedBullet[] {
  if (!rawHtml || rawHtml.trim().length === 0) {
    return [];
  }

  const defaultType: BulletType = isMainJournal ? "main" : "extra";
  const root = parseHtml(rawHtml, {
    blockTextElements: { script: false, noscript: false, style: false, pre: true },
  });

  const hasList = root.querySelector("ul, ol") !== null;
  if (!hasList) {
    const plain = extractPlainText(rawHtml);
    if (!plain) {
      return [];
    }
    return [
      {
        bulletType: defaultType,
        sectionLabel: "",
        bulletIndex: 0,
        text: plain,
        fingerprint: computeBulletFingerprint(defaultType, "", 0, plain),
      },
    ];
  }

  const headerLookup = buildHeaderLookup(headerRules);
  const bullets: ExtractedBullet[] = [];
  let currentHeader = "";
  let currentType: BulletType = defaultType;

  const pushBullet = (text: string): void => {
    const bulletIndex = bullets.length;
    bullets.push({
      bulletType: currentType,
      sectionLabel: currentHeader,
      bulletIndex,
      text,
      fingerprint: computeBulletFingerprint(
        currentType,
        currentHeader,
        bulletIndex,
        text,
      ),
    });
  };

  const walk = (node: HtmlNode): void => {
    if (!isElementNode(node)) {
      return;
    }

    const tag = getTagName(node);

    if (tag === "B" || tag === "STRONG") {
      const rawText = normalizeInlineText(collectNodeText(node, true));
      const key = normalizeHeaderKey(rawText);
      const matched =
        headerLookup.get(key) ?? headerLookup.get(key.replace(/:+$/, "").trim());
      if (matched) {
        currentHeader = matched.headerText;
        currentType = matched.bulletType;
      } else if (
        options?.onUnmappedHeader &&
        rawText.endsWith(":") &&
        rawText.length >= 2 &&
        rawText.length <= 80 &&
        /[a-z0-9]/i.test(rawText)
      ) {
        options.onUnmappedHeader(rawText);
      }
      // Continue walking in case nested list elements appear unexpectedly inside bold tag.
      for (const child of node.childNodes) {
        walk(child);
      }
      return;
    }

    if (tag === "LI") {
      const liRaw = collectNodeText(node, true);
      const cleaned = normalizeInlineText(liRaw).replace(/\n+/g, " ").trim();
      if (cleaned.length > 0) {
        pushBullet(cleaned);
      }
      // Process nested lists inside this <li> if any exist.
      for (const child of node.childNodes) {
        if (isElementNode(child)) {
          const childTag = getTagName(child);
          if (childTag === "UL" || childTag === "OL") {
            walk(child);
          }
        }
      }
      return;
    }

    for (const child of node.childNodes) {
      walk(child);
    }
  };

  walk(root);

  return bullets;
}
