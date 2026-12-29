import { useState } from "react";
import { MOOD_TIER_COLORS } from "../../shared/constants.js";
import type {
  MoodDistribution as MoodDistributionData,
  MoodScore,
} from "../../shared/types.js";
import type { MoodFilterSelection } from "./FilterStrip.js";

export interface MoodDistributionProps {
  distribution: MoodDistributionData | null;
  moodFilter: MoodFilterSelection;
  onToggleTier: (score: MoodScore) => void;
  onToggleMoodName: (name: string) => void;
}

export function MoodDistribution({
  distribution,
  moodFilter,
  onToggleTier,
  onToggleMoodName,
}: MoodDistributionProps) {
  const [expanded, setExpanded] = useState(false);
  const tiers = distribution?.tiers ?? [];
  const labels = (distribution?.labels ?? []).filter((l) => l.count > 0);
  const visibleLabels = expanded ? labels : labels.slice(0, 8);
  const hasMore = labels.length > 8;

  return (
    <section className="dc-card" data-testid="mood-distribution-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Mood Distribution</h2>
          <p className="dc-card-subtitle">
            {distribution?.totalEntries ?? 0} entries · Click a tier or chip to cross-filter
          </p>
        </div>
      </div>

      {!distribution || distribution.totalEntries === 0 ? (
        <div className="dc-empty-compact">No mood data in selected range.</div>
      ) : (
        <>
          <div className="dc-tier-list">
            {tiers.map((tier) => {
              const active =
                !moodFilter.name && moodFilter.score === tier.score;
              const color = tier.colorHex || MOOD_TIER_COLORS[tier.score];
              return (
                <button
                  key={tier.score}
                  type="button"
                  className={`dc-tier-row ${active ? "is-active" : ""}`}
                  onClick={() => onToggleTier(tier.score)}
                  aria-pressed={active}
                  data-testid={`mood-tier-${tier.score}`}
                >
                  <span className="dc-tier-label">
                    <span className="dc-tier-score">{tier.score}</span>
                    <span>{tier.label}</span>
                  </span>
                  <div className="dc-bar-track">
                    <div
                      className="dc-bar-fill"
                      style={{
                        width: `${Math.max(tier.count > 0 ? 2 : 0, tier.pct)}%`,
                        backgroundColor: color,
                      }}
                    />
                  </div>
                  <span className="dc-tier-stat">
                    {Math.round(tier.pct)}% ({tier.count})
                  </span>
                </button>
              );
            })}
          </div>

          {labels.length > 0 && (
            <div className="dc-mood-chips-section">
              <div className="dc-sublabel-row">
                <span>Granular moods</span>
                {hasMore && (
                  <button
                    type="button"
                    className="dc-btn dc-btn-quiet dc-btn-sm"
                    style={{ height: 22, padding: "0 6px", fontSize: 11 }}
                    onClick={() => setExpanded((v) => !v)}
                  >
                    {expanded ? "Show less" : `Show all (${labels.length})`}
                  </button>
                )}
              </div>
              <div className="dc-chip-row">
                {visibleLabels.map((lbl) => {
                  const active = moodFilter.name === lbl.name;
                  return (
                    <button
                      key={lbl.moodId}
                      type="button"
                      className={`dc-chip ${active ? "is-active" : ""}`}
                      onClick={() => onToggleMoodName(lbl.name)}
                      aria-pressed={active}
                      title={`${lbl.name} (${lbl.score}/5) · ${lbl.pct.toFixed(1)}%`}
                      data-testid={`mood-chip-${lbl.name}`}
                    >
                      <span
                        className="dc-chip-dot"
                        style={{
                          backgroundColor:
                            lbl.colorHex || MOOD_TIER_COLORS[lbl.score],
                        }}
                        aria-hidden="true"
                      />
                      <span>{lbl.name}</span>
                      <span className="dc-chip-count">{lbl.count}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
