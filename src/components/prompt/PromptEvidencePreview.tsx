import { useState } from "react";
import type { RagEvidenceItem } from "../../../shared/types.js";
import {
  BULLET_TYPE_LABELS,
  RAG_MATCH_REASON_LABELS,
} from "../../../shared/constants.js";
import { Icon } from "../Icon.js";

export interface PromptEvidencePreviewProps {
  items: RagEvidenceItem[];
  excludedCount: number;
  crossRefBulletsCount?: number;
  pinnedDates: string[];
  onOpenDate?: (isoDate: string) => void;
  onTogglePinDate: (isoDate: string) => void;
  onExcludeBullet: (bulletId: number) => void;
  onRestoreExcluded: () => void;
  testIdPrefix: string;
}

export function PromptEvidencePreview({
  items,
  excludedCount,
  crossRefBulletsCount = 0,
  pinnedDates,
  onOpenDate,
  onTogglePinDate,
  onExcludeBullet,
  onRestoreExcluded,
  testIdPrefix,
}: PromptEvidencePreviewProps) {
  const [expanded, setExpanded] = useState(false);

  return (
    <section
      className="dc-rag-section"
      data-testid={`${testIdPrefix}-evidence-section`}
    >
      <div className="dc-rag-section-head">
        <button
          type="button"
          className="dc-rag-collapse-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          data-testid={`${testIdPrefix}-evidence-toggle`}
        >
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} />
          <span className="dc-rag-section-title">
            Retrieved Evidence Preview ({items.length} items)
          </span>
          {crossRefBulletsCount > 0 && (
            <span className="dc-badge dc-mono">
              {crossRefBulletsCount} cross-ref
            </span>
          )}
        </button>

        {excludedCount > 0 && (
          <button
            type="button"
            className="dc-btn dc-btn-quiet dc-btn-xs"
            onClick={onRestoreExcluded}
            data-testid={`${testIdPrefix}-restore-excluded-btn`}
          >
            Restore {excludedCount} excluded
          </button>
        )}
      </div>

      {expanded && (
        <div
          className="dc-rag-evidence-list"
          data-testid={`${testIdPrefix}-evidence-list`}
        >
          {items.length === 0 ? (
            <div className="dc-empty-compact">
              No bullets matched the current context filters.
            </div>
          ) : (
            items.map((item) => {
              const isPinned = pinnedDates.includes(item.entryDate);
              return (
                <div
                  key={item.bulletId}
                  className="dc-rag-evidence-item"
                  data-testid={`${testIdPrefix}-evidence-item-${item.bulletId}`}
                >
                  <div className="dc-rag-evidence-head">
                    <div className="dc-rag-evidence-meta">
                      {onOpenDate ? (
                        <button
                          type="button"
                          className="dc-date-link dc-mono"
                          onClick={() => onOpenDate(item.entryDate)}
                          title={`Open Day Reader for ${item.entryDate}`}
                          data-testid={`${testIdPrefix}-evidence-date-${item.entryDate}`}
                        >
                          {item.entryDate} · {item.entryTime}
                        </button>
                      ) : (
                        <span className="dc-mono">
                          {item.entryDate} · {item.entryTime}
                        </span>
                      )}
                      <span className="dc-badge">
                        {BULLET_TYPE_LABELS[item.bulletType] ?? item.bulletType}
                      </span>
                      <span className="dc-badge dc-mono">
                        {item.moodName} ({item.moodValue.toFixed(1)})
                      </span>
                      {item.matchReasons.map((reason) => (
                        <span
                          key={reason}
                          className={`dc-badge dc-rag-reason-badge is-${reason}`}
                        >
                          {RAG_MATCH_REASON_LABELS[reason] ?? reason}
                        </span>
                      ))}
                      {item.crossRefNote && (
                        <span className="dc-badge dc-rag-reason-badge is-cross_ref">
                          {item.crossRefNote}
                        </span>
                      )}
                      {item.isFullDayExpanded && (
                        <span className="dc-badge dc-badge-accent">
                          {item.isPinnedDate ? "Pinned Full Day" : "Full Day"}
                        </span>
                      )}
                    </div>

                    <div className="dc-rag-evidence-actions">
                      <button
                        type="button"
                        className={`dc-btn dc-btn-xs ${isPinned ? "dc-btn-primary" : "dc-btn-quiet"}`}
                        aria-pressed={isPinned}
                        onClick={() => onTogglePinDate(item.entryDate)}
                        title={
                          isPinned
                            ? "Unpin full day"
                            : "Pin this day to include full un-excerpted bullets"
                        }
                        data-testid={`${testIdPrefix}-evidence-pin-${item.bulletId}`}
                      >
                        <Icon name="pin" size={11} />
                        {isPinned ? "Pinned" : "Full Day"}
                      </button>
                      <button
                        type="button"
                        className="dc-icon-btn"
                        aria-label={`Exclude bullet ${item.bulletId}`}
                        title="Exclude this bullet from prompt"
                        onClick={() => onExcludeBullet(item.bulletId)}
                        data-testid={`${testIdPrefix}-evidence-exclude-${item.bulletId}`}
                      >
                        <Icon name="x" size={13} />
                      </button>
                    </div>
                  </div>
                  <div className="dc-rag-evidence-text">{item.excerpt}</div>
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
