import { useState } from "react";
import type { WikiExcerptMode } from "../../../shared/types.js";
import {
  WIKI_BULLET_CAPS,
  WIKI_FULL_DAY_LIMITS,
} from "../../../shared/constants.js";
import { Icon } from "../Icon.js";

export interface PromptPackingBarProps {
  bulletCap: number | "all";
  onBulletCapChange: (next: number | "all") => void;
  excerptMode: WikiExcerptMode;
  onExcerptModeChange: (next: WikiExcerptMode) => void;
  fullDayLimit: number;
  onFullDayLimitChange: (next: number) => void;
  pinnedDates: string[];
  onTogglePinDate: (isoDate: string) => void;
  tokenSummaryText: string;
  /** Optional extra controls rendered at the top of the packing section (e.g., Wiki date range). */
  extraRow?: React.ReactNode;
  testIdPrefix: string;
}

export function PromptPackingBar({
  bulletCap,
  onBulletCapChange,
  excerptMode,
  onExcerptModeChange,
  fullDayLimit,
  onFullDayLimitChange,
  pinnedDates,
  onTogglePinDate,
  tokenSummaryText,
  extraRow,
  testIdPrefix,
}: PromptPackingBarProps) {
  const [pinDateInput, setPinDateInput] = useState("");

  const handlePinAdd = () => {
    const clean = pinDateInput.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return;
    if (!pinnedDates.includes(clean)) {
      onTogglePinDate(clean);
    }
    setPinDateInput("");
  };

  return (
    <section
      className="dc-rag-section"
      data-testid={`${testIdPrefix}-packing-bar`}
    >
      <div className="dc-rag-packing-row">
        <div className="dc-rag-pack-group">
          <span className="dc-field-label">Bullet Cap</span>
          <div className="dc-segmented-group" role="group" aria-label="Bullet cap">
            {WIKI_BULLET_CAPS.map((cap) => (
              <button
                key={cap}
                type="button"
                aria-pressed={bulletCap === cap}
                className={`dc-segmented-btn is-accent${bulletCap === cap ? " is-active" : ""}`}
                onClick={() => onBulletCapChange(cap)}
                data-testid={`${testIdPrefix}-cap-${cap}`}
              >
                {cap}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={bulletCap === "all"}
              className={`dc-segmented-btn is-accent${bulletCap === "all" ? " is-active" : ""}`}
              onClick={() => onBulletCapChange("all")}
              data-testid={`${testIdPrefix}-cap-all`}
            >
              All
            </button>
          </div>
        </div>

        <div className="dc-rag-pack-group">
          <span className="dc-field-label">Excerpts</span>
          <div className="dc-segmented-group" role="group" aria-label="Excerpt mode">
            <button
              type="button"
              aria-pressed={excerptMode === "focused"}
              className={`dc-segmented-btn is-accent${excerptMode === "focused" ? " is-active" : ""}`}
              onClick={() => onExcerptModeChange("focused")}
              data-testid={`${testIdPrefix}-excerpt-focused`}
            >
              Focused Excerpts
            </button>
            <button
              type="button"
              aria-pressed={excerptMode === "full"}
              className={`dc-segmented-btn is-accent${excerptMode === "full" ? " is-active" : ""}`}
              onClick={() => onExcerptModeChange("full")}
              data-testid={`${testIdPrefix}-excerpt-full`}
            >
              Full Bullets
            </button>
          </div>
        </div>

        {excerptMode === "focused" && (
          <div className="dc-rag-pack-group">
            <span className="dc-field-label">Full Days</span>
            <div className="dc-segmented-group" role="group" aria-label="Full days count">
              {WIKI_FULL_DAY_LIMITS.map((lim) => (
                <button
                  key={lim}
                  type="button"
                  aria-pressed={fullDayLimit === lim}
                  className={`dc-segmented-btn is-accent${fullDayLimit === lim ? " is-active" : ""}`}
                  onClick={() => onFullDayLimitChange(lim)}
                  data-testid={`${testIdPrefix}-fullday-${lim}`}
                >
                  {lim}
                </button>
              ))}
            </div>
          </div>
        )}

        <div
          className="dc-rag-token-meter dc-mono"
          data-testid={`${testIdPrefix}-token-meter`}
        >
          {tokenSummaryText}
        </div>
      </div>

      {extraRow}

      {excerptMode === "focused" && (
        <div className="dc-rag-chip-row">
          <span className="dc-rag-row-label">Pin Full Date</span>
          <div className="dc-rag-chip-list">
            {pinnedDates.map((d) => (
              <span key={d} className="dc-rag-chip is-pinned dc-mono">
                <Icon name="pin" size={11} />
                {d}
                <button
                  type="button"
                  className="dc-rag-chip-x"
                  aria-label={`Unpin ${d}`}
                  onClick={() => onTogglePinDate(d)}
                >
                  <Icon name="x" size={11} />
                </button>
              </span>
            ))}
            <div className="dc-rag-inline-add">
              <input
                type="date"
                className="dc-input dc-rag-date-input"
                aria-label="Pin full date"
                value={pinDateInput}
                onChange={(e) => setPinDateInput(e.target.value)}
                data-testid={`${testIdPrefix}-pin-date-input`}
              />
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-xs"
                onClick={handlePinAdd}
                disabled={!pinDateInput}
                data-testid={`${testIdPrefix}-pin-date-add`}
              >
                Pin
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
