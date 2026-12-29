import type { ReactNode } from "react";
import { parseJournalDateReferences } from "../../shared/journalDateRefs.js";
import type { ExplorerSnippetSegment } from "../../shared/types.js";

export interface JournalRefTextProps {
  text: string;
  segments?: ExplorerSnippetSegment[];
  entryDate?: string;
  onOpenDate: (isoDate: string) => void;
}

function renderSlicedSegments(
  segments: readonly ExplorerSnippetSegment[],
  rangeStart: number,
  rangeEnd: number,
  keyPrefix: string,
): ReactNode[] {
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let seq = 0;

  for (const seg of segments) {
    const segStart = cursor;
    const segEnd = cursor + seg.text.length;
    cursor = segEnd;

    if (segEnd <= rangeStart) continue;
    if (segStart >= rangeEnd) break;

    const sliceStart = Math.max(segStart, rangeStart) - segStart;
    const sliceEnd = Math.min(segEnd, rangeEnd) - segStart;
    const piece = seg.text.slice(sliceStart, sliceEnd);
    if (!piece) continue;

    const key = `${keyPrefix}-${seq++}`;
    if (seg.matched) {
      nodes.push(
        <mark key={key} className="dc-highlight">
          {piece}
        </mark>,
      );
    } else {
      nodes.push(<span key={key}>{piece}</span>);
    }
  }

  return nodes;
}

/**
 * Renders plain journal text or Explorer snippet segments while turning
 * natural-language past-journal references (e.g., `(refer to the Journal of December 18, 2025)`)
 * into clickable inline links with the reused Wiki ISO-date hover tooltip.
 */
export function JournalRefText({
  text,
  segments,
  entryDate,
  onOpenDate,
}: JournalRefTextProps) {
  const hasSegments = Boolean(segments && segments.length > 0);
  const baseSegments: readonly ExplorerSnippetSegment[] = hasSegments
    ? segments!
    : [{ text, matched: false }];

  const fullText = hasSegments
    ? baseSegments.map((s) => s.text).join("")
    : text;

  const refs = parseJournalDateReferences(fullText, entryDate);

  if (refs.length === 0) {
    if (!hasSegments) {
      return <>{text}</>;
    }
    return (
      <>
        {baseSegments.map((seg, idx) =>
          seg.matched ? (
            <mark key={idx} className="dc-highlight">
              {seg.text}
            </mark>
          ) : (
            <span key={idx}>{seg.text}</span>
          ),
        )}
      </>
    );
  }

  const out: ReactNode[] = [];
  let cursor = 0;

  refs.forEach((ref, idx) => {
    if (ref.start > cursor) {
      out.push(
        <span key={`txt-${idx}`}>
          {hasSegments
            ? renderSlicedSegments(baseSegments, cursor, ref.start, `t-${idx}`)
            : fullText.slice(cursor, ref.start)}
        </span>,
      );
    }

    out.push(
      <a
        key={`ref-${idx}-${ref.isoDate}`}
        href={`#day-${ref.isoDate}`}
        className="dc-journal-ref-link"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onOpenDate(ref.isoDate);
        }}
        title={`Open Day Reader for ${ref.isoDate}`}
        data-testid={`journal-ref-${ref.isoDate}`}
      >
        {hasSegments
          ? renderSlicedSegments(baseSegments, ref.start, ref.end, `r-${idx}`)
          : fullText.slice(ref.start, ref.end)}
        <span className="dc-wiki-cite-tooltip" role="tooltip">
          {ref.isoDate}
        </span>
      </a>,
    );

    cursor = ref.end;
  });

  if (cursor < fullText.length) {
    out.push(
      <span key="txt-tail">
        {hasSegments
          ? renderSlicedSegments(baseSegments, cursor, fullText.length, "t-tail")
          : fullText.slice(cursor)}
      </span>,
    );
  }

  return <>{out}</>;
}
