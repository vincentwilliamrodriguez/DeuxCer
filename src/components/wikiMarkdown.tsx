import type { CSSProperties, ReactNode } from "react";
import type { JSONContent } from "@tiptap/react";
import { WIKI_LIST_SPACING_PX } from "../../shared/constants.js";
import type {
  WikiResolvedLink,
  WikiTargetType,
  WikiTypographySettings,
} from "../../shared/types.js";

export interface TocHeading {
  id: string;
  level: 2 | 3;
  text: string;
}

export function slugifyHeading(text: string): string {
  const base = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || "section";
}

/**
 * Extracts H2 and H3 headings from canonical Markdown for the auto-generated TOC.
 */
export function extractTocHeadings(bodyMd: string): TocHeading[] {
  const lines = (bodyMd ?? "").replace(/\r\n/g, "\n").split("\n");
  const out: TocHeading[] = [];
  const usedIds = new Map<string, number>();
  let inCode = false;

  for (const line of lines) {
    if (/^```/.test(line.trim())) {
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;

    const m = /^(#{2,3})\s+(.+?)\s*#*$/.exec(line.trim());
    if (!m) continue;
    const level = m[1]!.length as 2 | 3;
    const rawText = m[2]!.trim();
    if (!rawText) continue;

    const cleanText = rawText
      .replace(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_x, t, l) =>
        String(l ?? t),
      )
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/\*([^*]+)\*/g, "$1")
      .replace(/`([^`]+)`/g, "$1");

    const baseId = `wiki-sec-${slugifyHeading(cleanText)}`;
    const count = usedIds.get(baseId) ?? 0;
    usedIds.set(baseId, count + 1);
    const id = count === 0 ? baseId : `${baseId}-${count + 1}`;
    out.push({ id, level, text: cleanText });
  }

  return out;
}

// ---------------------------------------------------------------------------
// Declarative React Markdown Renderer (Zero dangerouslySetInnerHTML)
// ---------------------------------------------------------------------------

export interface WikiMarkdownArticleProps {
  title?: string;
  bodyMd: string;
  resolvedLinks: WikiResolvedLink[];
  currentTarget?: { targetType: WikiTargetType; targetId: number };
  tocSlot?: ReactNode;
  typography?: WikiTypographySettings;
  onOpenWikiPage: (pageId: number) => void;
  onOpenEntity: (entityId: number) => void;
  onOpenLifeEvent: (eventId: number) => void;
  onOpenDate: (isoDate: string) => void;
}

export function wikiTypographyToCssVars(
  typography?: WikiTypographySettings,
): CSSProperties {
  if (!typography) return {};
  return {
    "--dc-wiki-font-size": `${typography.fontSizePx}px`,
    "--dc-wiki-line-height": String(typography.lineHeight),
    "--dc-wiki-text-align": typography.textAlign,
    "--dc-wiki-p-indent": typography.paragraphIndent ? "1.75em" : "0",
    "--dc-wiki-list-gap": `${WIKI_LIST_SPACING_PX[typography.listSpacing] ?? 11}px`,
  } as CSSProperties;
}

type InlineTokenMatch =
  | { kind: "wikilink"; index: number; length: number; rawTarget: string; displayLabel: string }
  | { kind: "date"; index: number; length: number; isoDate: string }
  | { kind: "bolditalic"; index: number; length: number; inner: string }
  | { kind: "bold"; index: number; length: number; inner: string }
  | { kind: "italic"; index: number; length: number; inner: string }
  | { kind: "code"; index: number; length: number; inner: string };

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
 * Defensively normalizes wiki Markdown on the client outside fenced code blocks:
 * 1. Unwraps accidental backticked `` `[[Name]]` `` -> `[[Name]]`
 * 2. Unwraps accidental backticked dates `` `[2026-11-04]` `` -> `[2026-11-04]`
 * 3. Splits comma-separated valid ISO dates tightly (`[d1, d2]` -> `[d1][d2]`)
 * 4. Trims whitespace between adjacent valid ISO date citations (`[d1] [d2]` -> `[d1][d2]`)
 */
export function normalizeWikiMarkdownClient(bodyMd: string): string {
  if (!bodyMd) return "";
  const normalized = bodyMd.replace(/\r\n/g, "\n");
  const parts = normalized.split(/(```[\s\S]*?```)/g);
  for (let i = 0; i < parts.length; i += 2) {
    let seg = parts[i]!;
    seg = seg.replace(/`\[\[([^[\]\r\n]+)\]\]`/g, "[[$1]]");
    seg = seg.replace(
      /`\[(\d{4}-\d{2}-\d{2}(?:\s*,\s*\d{4}-\d{2}-\d{2})*)\]`/g,
      "[$1]",
    );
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
 * Assigns unique 1-based Wikipedia-style citation numbers per distinct valid date
 * in order of first appearance outside fenced code blocks.
 */
export function buildDateCitationNumberMap(bodyMd: string): Map<string, number> {
  const map = new Map<string, number>();
  const cleaned = normalizeWikiMarkdownClient(bodyMd).replace(/```[\s\S]*?```/g, "");
  const regex = /(?<!\[)\[(\d{4}-\d{2}-\d{2})\](?!\])/g;
  let m: RegExpExecArray | null;
  let nextNum = 1;
  while ((m = regex.exec(cleaned)) !== null) {
    const iso = m[1]!;
    if (!isValidIsoCalendarDate(iso)) continue;
    if (!map.has(iso)) {
      map.set(iso, nextNum++);
    }
  }
  return map;
}

function findNextInlineToken(text: string): InlineTokenMatch | null {
  const candidates: InlineTokenMatch[] = [];

  const wl = /\[\[([^[\]\r\n]+)\]\]/.exec(text);
  if (wl) {
    const inside = wl[1]!.trim();
    const pipeIdx = inside.indexOf("|");
    const rawTarget = (pipeIdx >= 0 ? inside.slice(0, pipeIdx) : inside).trim();
    const displayLabel = (pipeIdx >= 0 ? inside.slice(pipeIdx + 1) : inside).trim();
    candidates.push({
      kind: "wikilink",
      index: wl.index,
      length: wl[0].length,
      rawTarget,
      displayLabel: displayLabel || rawTarget,
    });
  }

  const dtRegex = /(?<!\[)\[(\d{4}-\d{2}-\d{2})\](?!\])/g;
  let dtMatch: RegExpExecArray | null;
  while ((dtMatch = dtRegex.exec(text)) !== null) {
    if (isValidIsoCalendarDate(dtMatch[1]!)) {
      candidates.push({
        kind: "date",
        index: dtMatch.index,
        length: dtMatch[0].length,
        isoDate: dtMatch[1]!,
      });
      break;
    }
  }

  const boldItalic = /\*\*\*([^*\r\n]+)\*\*\*/.exec(text);
  if (boldItalic) {
    candidates.push({
      kind: "bolditalic",
      index: boldItalic.index,
      length: boldItalic[0].length,
      inner: boldItalic[1]!,
    });
  }

  const bold = /(?<!\*)\*\*((?:(?!\*\*|\r|\n).)+?)\*\*(?!\*)/.exec(text);
  if (bold) {
    candidates.push({
      kind: "bold",
      index: bold.index,
      length: bold[0].length,
      inner: bold[1]!,
    });
  }

  const italic = /(?<!\*)\*([^*\r\n]+)\*(?!\*)/.exec(text);
  if (italic) {
    candidates.push({
      kind: "italic",
      index: italic.index,
      length: italic[0].length,
      inner: italic[1]!,
    });
  }

  const code = /`([^`\r\n]+)`/.exec(text);
  if (code) {
    candidates.push({
      kind: "code",
      index: code.index,
      length: code[0].length,
      inner: code[1]!,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.index - b.index || b.length - a.length);
  return candidates[0]!;
}

function renderInlineNodes(
  text: string,
  linkByLower: Map<string, WikiResolvedLink>,
  citeNumbers: Map<string, number>,
  currentTarget: { targetType: WikiTargetType; targetId: number } | undefined,
  handlers: {
    onOpenWikiPage: (pageId: number) => void;
    onOpenEntity: (entityId: number) => void;
    onOpenLifeEvent: (eventId: number) => void;
    onOpenDate: (isoDate: string) => void;
  },
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let remaining = text;
  let seq = 0;

  while (remaining.length > 0) {
    const token = findNextInlineToken(remaining);
    if (!token) {
      nodes.push(remaining);
      break;
    }

    if (token.index > 0) {
      nodes.push(remaining.slice(0, token.index));
    }

    const key = `${keyPrefix}-${seq++}`;
    if (token.kind === "wikilink") {
      const resolved = linkByLower.get(token.rawTarget.toLowerCase());
      const isSelfLink =
        currentTarget !== undefined &&
        resolved !== undefined &&
        resolved.targetType === currentTarget.targetType &&
        resolved.targetId === currentTarget.targetId;
      if (isSelfLink) {
        nodes.push(
          <strong key={key} className="dc-wiki-self-link">
            {token.displayLabel}
          </strong>,
        );
      } else if (resolved && resolved.hasWikiPage && resolved.wikiPageId !== null) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="dc-wiki-link is-active"
            onClick={() => handlers.onOpenWikiPage(resolved.wikiPageId!)}
            title={`Open wiki page: ${resolved.canonicalLabel ?? token.displayLabel}`}
            data-testid={`wiki-link-active-${resolved.wikiPageId}`}
          >
            {token.displayLabel}
          </button>,
        );
      } else if (resolved && resolved.targetType === "entity" && resolved.targetId !== null) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="dc-wiki-link is-redlink"
            onClick={() => handlers.onOpenEntity(resolved.targetId!)}
            title={`No wiki page yet — open ${resolved.canonicalLabel ?? token.displayLabel} in Entities`}
            data-testid={`wiki-redlink-entity-${resolved.targetId}`}
          >
            {token.displayLabel}
          </button>,
        );
      } else if (
        resolved &&
        resolved.targetType === "life_event" &&
        resolved.targetId !== null
      ) {
        nodes.push(
          <button
            key={key}
            type="button"
            className="dc-wiki-link is-redlink"
            onClick={() => handlers.onOpenLifeEvent(resolved.targetId!)}
            title={`No wiki page yet — open ${resolved.canonicalLabel ?? token.displayLabel} in Events`}
            data-testid={`wiki-redlink-event-${resolved.targetId}`}
          >
            {token.displayLabel}
          </button>,
        );
      } else {
        nodes.push(
          <span
            key={key}
            className="dc-wiki-link is-unresolved"
            title="Unlinked term (no matching Entity or Life Event)"
          >
            {token.displayLabel}
          </span>,
        );
      }
    } else if (token.kind === "date") {
      const citeNum = citeNumbers.get(token.isoDate) ?? 1;
      nodes.push(
        <sup key={key} className="dc-wiki-cite-sup">
          <button
            type="button"
            className="dc-wiki-cite-btn"
            onClick={() => handlers.onOpenDate(token.isoDate)}
            aria-label={`Open Day Reader for ${token.isoDate}`}
            data-testid={`wiki-cite-${token.isoDate}`}
            data-cite-num={citeNum}
          >
            [{citeNum}]
            <span className="dc-wiki-cite-tooltip" role="tooltip">
              {token.isoDate}
            </span>
          </button>
        </sup>,
      );
    } else if (token.kind === "bolditalic") {
      nodes.push(
        <strong key={key}>
          <em>
            {renderInlineNodes(
              token.inner,
              linkByLower,
              citeNumbers,
              currentTarget,
              handlers,
              `${key}-bi`,
            )}
          </em>
        </strong>,
      );
    } else if (token.kind === "bold") {
      nodes.push(
        <strong key={key}>
          {renderInlineNodes(
            token.inner,
            linkByLower,
            citeNumbers,
            currentTarget,
            handlers,
            `${key}-b`,
          )}
        </strong>,
      );
    } else if (token.kind === "italic") {
      nodes.push(
        <em key={key}>
          {renderInlineNodes(
            token.inner,
            linkByLower,
            citeNumbers,
            currentTarget,
            handlers,
            `${key}-i`,
          )}
        </em>,
      );
    } else if (token.kind === "code") {
      nodes.push(
        <code key={key} className="dc-wiki-inline-code">
          {token.inner}
        </code>,
      );
    }

    remaining = remaining.slice(token.index + token.length);
  }

  return nodes;
}

interface ParsedListItem {
  text: string;
  children: ParsedListBlock[];
}

interface ParsedListBlock {
  ordered: boolean;
  items: ParsedListItem[];
}

function parseListLine(
  rawLine: string,
): { indent: number; ordered: boolean; text: string } | null {
  const expanded = rawLine.replace(/\t/g, "  ");
  const ul = /^(\s*)[-*+]\s+(.*)$/.exec(expanded);
  if (ul) {
    return {
      indent: ul[1]!.length,
      ordered: false,
      text: ul[2]!.trim(),
    };
  }
  const ol = /^(\s*)\d+\.\s+(.*)$/.exec(expanded);
  if (ol) {
    return {
      indent: ol[1]!.length,
      ordered: true,
      text: ol[2]!.trim(),
    };
  }
  return null;
}

function parseMarkdownListBlock(
  lines: readonly string[],
  startIndex: number,
): { block: ParsedListBlock; nextIndex: number } {
  const first = parseListLine(lines[startIndex]!)!;
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const items: ParsedListItem[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const parsed = parseListLine(lines[i]!);
    if (!parsed) break;
    if (parsed.indent < baseIndent) break;

    if (parsed.indent === baseIndent) {
      if (parsed.ordered !== ordered) break;
      items.push({ text: parsed.text, children: [] });
      i += 1;
      continue;
    }

    // Indented sub-list belongs to the most recent item
    if (items.length === 0) break;
    const sub = parseMarkdownListBlock(lines, i);
    items[items.length - 1]!.children.push(sub.block);
    i = sub.nextIndex;
  }

  return {
    block: { ordered, items },
    nextIndex: i,
  };
}

function renderListBlockNode(
  block: ParsedListBlock,
  linkByLower: Map<string, WikiResolvedLink>,
  citeNumbers: Map<string, number>,
  currentTarget: { targetType: WikiTargetType; targetId: number } | undefined,
  handlers: {
    onOpenWikiPage: (pageId: number) => void;
    onOpenEntity: (entityId: number) => void;
    onOpenLifeEvent: (eventId: number) => void;
    onOpenDate: (isoDate: string) => void;
  },
  keyPrefix: string,
): ReactNode {
  const children = block.items.map((item, idx) => {
    const itemKey = `${keyPrefix}-${idx}`;
    return (
      <li key={itemKey}>
        {renderInlineNodes(
          item.text,
          linkByLower,
          citeNumbers,
          currentTarget,
          handlers,
          itemKey,
        )}
        {item.children.map((sub, sIdx) =>
          renderListBlockNode(
            sub,
            linkByLower,
            citeNumbers,
            currentTarget,
            handlers,
            `${itemKey}-sub-${sIdx}`,
          ),
        )}
      </li>
    );
  });

  return block.ordered ? (
    <ol key={keyPrefix} className="dc-wiki-ol">
      {children}
    </ol>
  ) : (
    <ul key={keyPrefix} className="dc-wiki-ul">
      {children}
    </ul>
  );
}

function listBlockToTipTapNode(block: ParsedListBlock): JSONContent {
  return {
    type: block.ordered ? "orderedList" : "bulletList",
    content: block.items.map((item) => {
      const liContent: JSONContent[] = [
        {
          type: "paragraph",
          content: item.text ? parseInlineToTipTapNodes(item.text) : undefined,
        },
      ];
      for (const sub of item.children) {
        liContent.push(listBlockToTipTapNode(sub));
      }
      return {
        type: "listItem",
        content: liContent,
      };
    }),
  };
}

export function WikiMarkdownArticle({
  title,
  bodyMd,
  resolvedLinks,
  currentTarget,
  tocSlot,
  typography,
  onOpenWikiPage,
  onOpenEntity,
  onOpenLifeEvent,
  onOpenDate,
}: WikiMarkdownArticleProps) {
  const normalizedBody = normalizeWikiMarkdownClient(bodyMd ?? "");
  const citeNumbers = buildDateCitationNumberMap(normalizedBody);

  const linkByLower = new Map<string, WikiResolvedLink>();
  for (const link of resolvedLinks) {
    linkByLower.set(link.rawLabel.toLowerCase(), link);
    if (link.canonicalLabel) {
      linkByLower.set(link.canonicalLabel.toLowerCase(), link);
    }
  }

  const handlers = {
    onOpenWikiPage,
    onOpenEntity,
    onOpenLifeEvent,
    onOpenDate,
  };

  const lines = normalizedBody.split("\n");
  const blocks: ReactNode[] = [];
  const usedHeadingIds = new Map<string, number>();
  let tocInserted = false;

  let i = 0;
  let blockKey = 0;

  while (i < lines.length) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (/^```/.test(trimmed)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre key={`blk-${blockKey++}`} className="dc-wiki-code-block">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={`blk-${blockKey++}`} className="dc-wiki-hr" />);
      i += 1;
      continue;
    }

    // Heading (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headingMatch) {
      const hashes = headingMatch[1]!.length;
      const text = headingMatch[2]!.trim();
      const cleanText = text
        .replace(/\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_x, t, l) =>
          String(l ?? t),
        )
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1");
      const baseId = `wiki-sec-${slugifyHeading(cleanText)}`;
      const count = usedHeadingIds.get(baseId) ?? 0;
      usedHeadingIds.set(baseId, count + 1);
      const anchorId = count === 0 ? baseId : `${baseId}-${count + 1}`;
      const k = `blk-${blockKey++}`;
      const children = renderInlineNodes(
        text,
        linkByLower,
        citeNumbers,
        currentTarget,
        handlers,
        k,
      );

      if (tocSlot && !tocInserted && hashes <= 2) {
        blocks.push(
          <div key="wiki-toc-slot" className="dc-wiki-toc-slot">
            {tocSlot}
          </div>,
        );
        tocInserted = true;
      }

      if (hashes <= 2) {
        blocks.push(
          <h2 key={k} id={anchorId} className="dc-wiki-h2">
            {children}
          </h2>,
        );
      } else {
        blocks.push(
          <h3 key={k} id={anchorId} className="dc-wiki-h3">
            {children}
          </h3>,
        );
      }
      i += 1;
      continue;
    }

    // Blockquote / Callout (`> [!NOTE]`)
    if (/^>\s?/.test(trimmed)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      const k = `blk-${blockKey++}`;
      const firstLine = quoteLines[0] ?? "";
      const calloutMatch = /^\[!(NOTE|TIP|INFO|WARNING)\]\s*(.*)$/i.exec(
        firstLine,
      );
      if (calloutMatch) {
        const tag = calloutMatch[1]!.toUpperCase();
        const restLines = [
          calloutMatch[2]!.trim(),
          ...quoteLines.slice(1),
        ].filter(Boolean);
        blocks.push(
          <div key={k} className="dc-wiki-callout">
            <div className="dc-wiki-callout-label">{tag}</div>
            <div className="dc-wiki-callout-body">
              {restLines.map((rl, idx) => (
                <p key={`${k}-c-${idx}`}>
                  {renderInlineNodes(
                    rl,
                    linkByLower,
                    citeNumbers,
                    currentTarget,
                    handlers,
                    `${k}-c-${idx}`,
                  )}
                </p>
              ))}
            </div>
          </div>,
        );
      } else {
        blocks.push(
          <blockquote key={k} className="dc-wiki-blockquote">
            {quoteLines.map((ql, idx) => (
              <p key={`${k}-q-${idx}`}>
                {renderInlineNodes(
                  ql,
                  linkByLower,
                  citeNumbers,
                  currentTarget,
                  handlers,
                  `${k}-q-${idx}`,
                )}
              </p>
            ))}
          </blockquote>,
        );
      }
      continue;
    }

    // Unordered or ordered list (with nested indentation support)
    if (parseListLine(rawLine)) {
      const parsed = parseMarkdownListBlock(lines, i);
      const k = `blk-${blockKey++}`;
      blocks.push(
        renderListBlockNode(
          parsed.block,
          linkByLower,
          citeNumbers,
          currentTarget,
          handlers,
          k,
        ),
      );
      i = parsed.nextIndex;
      continue;
    }

    // Paragraph (join contiguous non-blank non-block lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i]!.trim();
      if (
        !curr ||
        /^```/.test(curr) ||
        /^#{1,3}\s+/.test(curr) ||
        /^>\s?/.test(curr) ||
        /^[-*+]\s+/.test(curr) ||
        /^\d+\.\s+/.test(curr) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curr)
      ) {
        break;
      }
      paraLines.push(curr);
      i += 1;
    }
    const k = `blk-${blockKey++}`;
    blocks.push(
      <p key={k} className="dc-wiki-p">
        {renderInlineNodes(
          paraLines.join(" "),
          linkByLower,
          citeNumbers,
          currentTarget,
          handlers,
          k,
        )}
      </p>,
    );
  }

  return (
    <article
      className="dc-wiki-article"
      style={wikiTypographyToCssVars(typography)}
      data-testid="wiki-article-body"
    >
      {title && (
        <h1 className="dc-wiki-article-title" data-testid="wiki-article-h1">
          {title}
        </h1>
      )}
      {blocks}
    </article>
  );
}

// ---------------------------------------------------------------------------
// Deterministic Markdown <-> TipTap ProseMirror JSON Bridge
// ---------------------------------------------------------------------------

function parseInlineToTipTapNodes(
  text: string,
  inheritedMarks: Array<{ type: string }> = [],
): JSONContent[] {
  const nodes: JSONContent[] = [];
  let remaining = text;

  const mergeMarks = (extra?: Array<{ type: string }>) => {
    const combined = [...inheritedMarks, ...(extra ?? [])];
    const seen = new Set<string>();
    return combined.filter((m) => {
      if (seen.has(m.type)) return false;
      seen.add(m.type);
      return true;
    });
  };

  const pushText = (val: string, extra?: Array<{ type: string }>) => {
    if (!val) return;
    const marks = mergeMarks(extra);
    nodes.push(
      marks.length > 0 ? { type: "text", text: val, marks } : { type: "text", text: val },
    );
  };

  while (remaining.length > 0) {
    const boldItalic = /\*\*\*([^*\r\n]+)\*\*\*/.exec(remaining);
    const bold = /(?<!\*)\*\*((?:(?!\*\*|\r|\n).)+?)\*\*(?!\*)/.exec(remaining);
    const italic = /(?<!\*)\*([^*\r\n]+)\*(?!\*)/.exec(remaining);
    const code = /`([^`\r\n]+)`/.exec(remaining);

    const hits = [
      boldItalic
        ? {
            kind: "bolditalic" as const,
            index: boldItalic.index,
            len: boldItalic[0].length,
            inner: boldItalic[1]!,
          }
        : null,
      bold
        ? {
            kind: "bold" as const,
            index: bold.index,
            len: bold[0].length,
            inner: bold[1]!,
          }
        : null,
      italic
        ? {
            kind: "italic" as const,
            index: italic.index,
            len: italic[0].length,
            inner: italic[1]!,
          }
        : null,
      code
        ? {
            kind: "code" as const,
            index: code.index,
            len: code[0].length,
            inner: code[1]!,
          }
        : null,
    ].filter((h): h is NonNullable<typeof h> => h !== null);

    if (hits.length === 0) {
      pushText(remaining);
      break;
    }

    hits.sort((a, b) => a.index - b.index || b.len - a.len);
    const first = hits[0]!;
    if (first.index > 0) {
      pushText(remaining.slice(0, first.index));
    }
    if (first.kind === "bolditalic") {
      nodes.push(
        ...parseInlineToTipTapNodes(
          first.inner,
          mergeMarks([{ type: "bold" }, { type: "italic" }]),
        ),
      );
    } else if (first.kind === "bold") {
      nodes.push(
        ...parseInlineToTipTapNodes(first.inner, mergeMarks([{ type: "bold" }])),
      );
    } else if (first.kind === "italic") {
      nodes.push(
        ...parseInlineToTipTapNodes(first.inner, mergeMarks([{ type: "italic" }])),
      );
    } else {
      pushText(first.inner, [{ type: "code" }]);
    }
    remaining = remaining.slice(first.index + first.len);
  }

  return nodes;
}

export function markdownToTipTapDoc(bodyMd: string): JSONContent {
  const lines = (bodyMd ?? "").replace(/\r\n/g, "\n").split("\n");
  const content: JSONContent[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i]!.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }

    if (/^```/.test(trimmed)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i]!.trim())) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1;
      content.push({
        type: "codeBlock",
        content: codeLines.length > 0 ? [{ type: "text", text: codeLines.join("\n") }] : [],
      });
      continue;
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      content.push({ type: "horizontalRule" });
      i += 1;
      continue;
    }

    const hm = /^(#{1,3})\s+(.+?)\s*#*$/.exec(trimmed);
    if (hm) {
      const level = hm[1]!.length <= 2 ? 2 : 3;
      const inline = parseInlineToTipTapNodes(hm[2]!.trim());
      content.push({
        type: "heading",
        attrs: { level },
        content: inline.length > 0 ? inline : undefined,
      });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const qLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        qLines.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      content.push({
        type: "blockquote",
        content: qLines.map((ql) => ({
          type: "paragraph",
          content: ql ? parseInlineToTipTapNodes(ql) : undefined,
        })),
      });
      continue;
    }

    if (parseListLine(lines[i]!)) {
      const parsed = parseMarkdownListBlock(lines, i);
      content.push(listBlockToTipTapNode(parsed.block));
      i = parsed.nextIndex;
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i]!.trim();
      if (
        !curr ||
        /^```/.test(curr) ||
        /^#{1,3}\s+/.test(curr) ||
        /^>\s?/.test(curr) ||
        /^[-*+]\s+/.test(curr) ||
        /^\d+\.\s+/.test(curr) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(curr)
      ) {
        break;
      }
      paraLines.push(curr);
      i += 1;
    }
    const inline = parseInlineToTipTapNodes(paraLines.join(" "));
    content.push({
      type: "paragraph",
      content: inline.length > 0 ? inline : undefined,
    });
  }

  return {
    type: "doc",
    content: content.length > 0 ? content : [{ type: "paragraph" }],
  };
}

function serializeTipTapInline(nodes?: JSONContent[]): string {
  if (!nodes || nodes.length === 0) return "";
  return nodes
    .map((node) => {
      if (node.type === "hardBreak") return "  \n";
      if (node.type !== "text") return serializeTipTapInline(node.content);
      let text = node.text ?? "";
      const marks = node.marks ?? [];
      const hasCode = marks.some((m) => m.type === "code");
      const hasBold = marks.some((m) => m.type === "bold");
      const hasItalic = marks.some((m) => m.type === "italic");
      if (hasCode) text = `\`${text}\``;
      if (hasBold) text = `**${text}**`;
      if (hasItalic) text = `*${text}*`;
      return text;
    })
    .join("");
}

function serializeTipTapList(
  node: JSONContent,
  depth = 0,
): string {
  const ordered = node.type === "orderedList";
  const indent = "  ".repeat(depth);
  const lines: string[] = [];

  (node.content ?? []).forEach((li, idx) => {
    const marker = ordered ? `${idx + 1}. ` : "- ";
    const textParts: string[] = [];
    const nestedBlocks: string[] = [];

    for (const child of li.content ?? []) {
      if (child.type === "bulletList" || child.type === "orderedList") {
        const sub = serializeTipTapList(child, depth + 1);
        if (sub) nestedBlocks.push(sub);
      } else {
        const txt = serializeTipTapInline(child.content).trim();
        if (txt) textParts.push(txt);
      }
    }

    const headText = textParts.join(" ");
    if (headText || nestedBlocks.length > 0) {
      lines.push(`${indent}${marker}${headText}`.trimEnd());
      for (const nb of nestedBlocks) {
        lines.push(nb);
      }
    }
  });

  return lines.join("\n");
}

function serializeTipTapBlockquote(node: JSONContent): string {
  const qLines: string[] = [];
  for (const child of node.content ?? []) {
    if (child.type === "bulletList" || child.type === "orderedList") {
      const listMd = serializeTipTapList(child, 0);
      if (listMd) {
        for (const l of listMd.split("\n")) {
          qLines.push(`> ${l}`);
        }
      }
    } else if (child.type === "heading") {
      const level = Number(child.attrs?.level ?? 2);
      const hashes = level <= 2 ? "##" : "###";
      const txt = serializeTipTapInline(child.content).trim();
      if (txt) qLines.push(`> ${hashes} ${txt}`);
    } else {
      const txt = serializeTipTapInline(child.content).trim();
      if (txt) qLines.push(`> ${txt}`);
    }
  }
  return qLines.join("\n");
}

export function tipTapDocToMarkdown(doc: JSONContent): string {
  const blocks: string[] = [];
  for (const node of doc.content ?? []) {
    if (node.type === "heading") {
      const level = Number(node.attrs?.level ?? 2);
      const hashes = level <= 2 ? "##" : "###";
      const text = serializeTipTapInline(node.content).trim();
      if (text) blocks.push(`${hashes} ${text}`);
    } else if (node.type === "paragraph") {
      const text = serializeTipTapInline(node.content).trim();
      if (text) blocks.push(text);
    } else if (node.type === "bulletList" || node.type === "orderedList") {
      const listMd = serializeTipTapList(node, 0);
      if (listMd) blocks.push(listMd);
    } else if (node.type === "blockquote") {
      const bq = serializeTipTapBlockquote(node);
      if (bq) blocks.push(bq);
    } else if (node.type === "codeBlock") {
      const codeText = (node.content ?? []).map((n) => n.text ?? "").join("");
      blocks.push(`\`\`\`\n${codeText}\n\`\`\``);
    } else if (node.type === "horizontalRule") {
      blocks.push("---");
    }
  }
  return blocks.join("\n\n");
}

/**
 * Order-preserving LCS line diff for client-side Revision History comparison.
 */
export function computeClientLineDiff(
  oldText: string,
  newText: string,
): Array<{ kind: "unchanged" | "removed" | "added"; text: string }> {
  const normOld = (oldText ?? "").replace(/\r\n/g, "\n");
  const normNew = (newText ?? "").replace(/\r\n/g, "\n");
  const a = normOld.length === 0 ? [] : normOld.split("\n");
  const b = normNew.length === 0 ? [] : normNew.split("\n");

  const m = a.length;
  const n = b.length;
  const out: Array<{ kind: "unchanged" | "removed" | "added"; text: string }> = [];

  if (m * n > 250_000) {
    for (const line of a) out.push({ kind: "removed", text: line });
    for (const line of b) out.push({ kind: "added", text: line });
    return out;
  }

  const cols = n + 1;
  const dp = new Int32Array((m + 1) * cols);
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j]) {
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
    if (a[i] === b[j]) {
      out.push({ kind: "unchanged", text: a[i]! });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      out.push({ kind: "removed", text: a[i]! });
      i += 1;
    } else {
      out.push({ kind: "added", text: b[j]! });
      j += 1;
    }
  }
  while (i < m) {
    out.push({ kind: "removed", text: a[i]! });
    i += 1;
  }
  while (j < n) {
    out.push({ kind: "added", text: b[j]! });
    j += 1;
  }
  return out;
}
