import { useState } from "react";
import type {
  DataMode,
  MoodMode,
  WikiCustomFact,
  WikiLiveInfobox,
} from "../../shared/types.js";
import {
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  LIFE_EVENT_CATEGORY_COLORS,
  LIFE_EVENT_CATEGORY_LABELS,
} from "../../shared/constants.js";
import { Icon } from "./Icon.js";

export interface WikiInfoboxProps {
  liveInfobox: WikiLiveInfobox;
  customFacts: WikiCustomFact[];
  mode: DataMode;
  moodMode: MoodMode;
  savingFacts: boolean;
  onSaveCustomFacts: (facts: WikiCustomFact[]) => Promise<void>;
  onOpenWikiPage: (pageId: number) => void;
  onOpenEntity: (entityId: number) => void;
  onOpenLifeEvent: (eventId: number) => void;
}

function formatNum(val: number | null, decimals = 2, suffix = ""): string {
  if (val === null || !Number.isFinite(val)) return "—";
  return `${val.toFixed(decimals)}${suffix}`;
}

function formatSigned(val: number | null, decimals = 2, suffix = ""): string {
  if (val === null || !Number.isFinite(val)) return "—";
  const sign = val >= 0 ? "+" : "";
  return `${sign}${val.toFixed(decimals)}${suffix}`;
}

export function WikiInfobox({
  liveInfobox,
  customFacts,
  mode,
  moodMode,
  savingFacts,
  onSaveCustomFacts,
  onOpenWikiPage,
  onOpenEntity,
  onOpenLifeEvent,
}: WikiInfoboxProps) {
  const [addingFact, setAddingFact] = useState(false);
  const [factLabel, setFactLabel] = useState("");
  const [factValue, setFactValue] = useState("");
  const isDemo = mode === "demo";

  async function handleAddFact(e: React.FormEvent) {
    e.preventDefault();
    if (isDemo) return;
    const label = factLabel.trim();
    const value = factValue.trim();
    if (!label || !value) return;
    await onSaveCustomFacts([...customFacts, { label, value }]);
    setFactLabel("");
    setFactValue("");
    setAddingFact(false);
  }

  async function handleRemoveFact(index: number) {
    if (isDemo) return;
    const next = customFacts.filter((_, idx) => idx !== index);
    await onSaveCustomFacts(next);
  }

  return (
    <aside className="dc-wiki-infobox dc-card" data-testid="wiki-infobox">
      <div className="dc-wiki-infobox-head">
        <div className="dc-wiki-infobox-kicker">Live Infobox</div>
        {liveInfobox.kind === "entity" ? (
          <div className="dc-wiki-infobox-title-row">
            <h3 className="dc-wiki-infobox-title">
              {liveInfobox.canonicalName}
            </h3>
            <span
              className="dc-badge"
              style={{
                borderColor: `${ENTITY_TYPE_COLORS[liveInfobox.entityType]}66`,
                color: ENTITY_TYPE_COLORS[liveInfobox.entityType],
              }}
            >
              {ENTITY_TYPE_LABELS[liveInfobox.entityType]}
            </span>
          </div>
        ) : (
          <div className="dc-wiki-infobox-title-row">
            <h3 className="dc-wiki-infobox-title">{liveInfobox.title}</h3>
            <span
              className="dc-badge"
              style={{
                borderColor: `${LIFE_EVENT_CATEGORY_COLORS[liveInfobox.category]}66`,
                color: LIFE_EVENT_CATEGORY_COLORS[liveInfobox.category],
              }}
            >
              {LIFE_EVENT_CATEGORY_LABELS[liveInfobox.category]}
            </span>
          </div>
        )}
      </div>

      {/* Live Auto-Computed Metrics */}
      {liveInfobox.kind === "entity" ? (
        <div className="dc-wiki-infobox-section">
          <div className="dc-wiki-fact-grid">
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Mentions / Days</span>
              <span className="dc-wiki-fact-val dc-mono">
                {liveInfobox.mentionCount} / {liveInfobox.dayCount}d
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">First → Last</span>
              <span className="dc-wiki-fact-val dc-mono">
                {liveInfobox.firstSeen ?? "—"}
                {liveInfobox.lastSeen &&
                liveInfobox.lastSeen !== liveInfobox.firstSeen
                  ? ` → ${liveInfobox.lastSeen}`
                  : ""}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">
                {moodMode === "adjusted" ? "Adj. Mood" : "Raw Mood"}
              </span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.avgMood)}
                {liveInfobox.moodLift !== null && (
                  <span
                    className={`dc-wiki-lift ${liveInfobox.moodLift >= 0 ? "is-pos" : "is-neg"}`}
                  >
                    {" "}
                    ({formatSigned(liveInfobox.moodLift)})
                  </span>
                )}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Meaningfulness</span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.avgMeaningfulness, 1, "%")}
              </span>
            </div>
            {liveInfobox.aliases.length > 0 && (
              <div className="dc-wiki-fact-row">
                <span className="dc-wiki-fact-key">Aliases</span>
                <span className="dc-wiki-fact-val">
                  {liveInfobox.aliases.join(", ")}
                </span>
              </div>
            )}
          </div>

          {liveInfobox.topCoOccurringEntities.length > 0 && (
            <div className="dc-wiki-infobox-sub">
              <div className="dc-wiki-infobox-sublabel">
                Co-occurring Entities
              </div>
              <div className="dc-chip-row">
                {liveInfobox.topCoOccurringEntities.map((co) => (
                  <button
                    key={co.entityId}
                    type="button"
                    className={`dc-chip${co.wikiPageId ? " is-active" : ""}`}
                    onClick={() =>
                      co.wikiPageId
                        ? onOpenWikiPage(co.wikiPageId)
                        : onOpenEntity(co.entityId)
                    }
                    title={
                      co.wikiPageId
                        ? `Open ${co.canonicalName} wiki page`
                        : `Open ${co.canonicalName} in Entities`
                    }
                  >
                    {co.canonicalName} ({co.coCount})
                  </button>
                ))}
              </div>
            </div>
          )}

          {liveInfobox.linkedLifeEvents.length > 0 && (
            <div className="dc-wiki-infobox-sub">
              <div className="dc-wiki-infobox-sublabel">Linked Life Events</div>
              <div className="dc-wiki-infobox-link-list">
                {liveInfobox.linkedLifeEvents.map((le) => (
                  <button
                    key={le.id}
                    type="button"
                    className="dc-wiki-infobox-link"
                    onClick={() =>
                      le.wikiPageId
                        ? onOpenWikiPage(le.wikiPageId)
                        : onOpenLifeEvent(le.id)
                    }
                  >
                    <span>{le.title}</span>
                    <span className="dc-mono dc-muted-sm dc-wiki-infobox-event-date">{le.startDate}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="dc-wiki-infobox-section">
          <div className="dc-wiki-fact-grid">
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Date Span</span>
              <span className="dc-wiki-fact-val dc-mono">
                {liveInfobox.startDate}
                {liveInfobox.endDate ? ` → ${liveInfobox.endDate}` : ""}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Duration</span>
              <span className="dc-wiki-fact-val dc-mono">
                {liveInfobox.durationDays}d · {liveInfobox.linkedBulletCount}{" "}
                linked bullets
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Before Mood</span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.beforeAvgMood)}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">During Mood</span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.duringAvgMood)}
                {liveInfobox.duringVsBeforeMoodDelta !== null && (
                  <span
                    className={`dc-wiki-lift ${liveInfobox.duringVsBeforeMoodDelta >= 0 ? "is-pos" : "is-neg"}`}
                  >
                    {" "}
                    ({formatSigned(liveInfobox.duringVsBeforeMoodDelta)})
                  </span>
                )}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">After Mood</span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.afterAvgMood)}
                {liveInfobox.afterVsBeforeMoodDelta !== null && (
                  <span
                    className={`dc-wiki-lift ${liveInfobox.afterVsBeforeMoodDelta >= 0 ? "is-pos" : "is-neg"}`}
                  >
                    {" "}
                    ({formatSigned(liveInfobox.afterVsBeforeMoodDelta)})
                  </span>
                )}
              </span>
            </div>
            <div className="dc-wiki-fact-row">
              <span className="dc-wiki-fact-key">Meaningfulness</span>
              <span className="dc-wiki-fact-val dc-mono">
                {formatNum(liveInfobox.duringAvgMeaningfulness, 1, "%")}
              </span>
            </div>
            {liveInfobox.aliases && liveInfobox.aliases.length > 0 && (
              <div className="dc-wiki-fact-row">
                <span className="dc-wiki-fact-key">Aliases</span>
                <span className="dc-wiki-fact-val">
                  {liveInfobox.aliases.join(", ")}
                </span>
              </div>
            )}
          </div>

          {liveInfobox.linkedEntities.length > 0 && (
            <div className="dc-wiki-infobox-sub">
              <div className="dc-wiki-infobox-sublabel">Linked Entities</div>
              <div className="dc-chip-row">
                {liveInfobox.linkedEntities.map((ent) => (
                  <button
                    key={ent.entityId}
                    type="button"
                    className={`dc-chip${ent.wikiPageId ? " is-active" : ""}`}
                    onClick={() =>
                      ent.wikiPageId
                        ? onOpenWikiPage(ent.wikiPageId)
                        : onOpenEntity(ent.entityId)
                    }
                  >
                    {ent.canonicalName}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Revisable Infobox Info (`FR-WIKI-02`, renamed from Custom Pinned Facts) */}
      <div
        className="dc-wiki-infobox-section dc-wiki-custom-facts"
        data-testid="wiki-custom-facts"
      >
        <div className="dc-wiki-infobox-sub-head">
          <div className="dc-wiki-infobox-sublabel">
            <Icon name="pin" size={11} />
            Info
          </div>
          {!isDemo && !addingFact && (
            <button
              type="button"
              className="dc-btn dc-btn-ghost dc-btn-xs"
              onClick={() => setAddingFact(true)}
              data-testid="wiki-add-fact-btn"
            >
              <Icon name="plus" size={11} />
              Add
            </button>
          )}
        </div>

        {customFacts.length === 0 && !addingFact ? (
          <div className="dc-muted-sm">
            No info yet (e.g., Role, Birthday, City, Status).
          </div>
        ) : (
          <div className="dc-wiki-fact-grid">
            {customFacts.map((fact, idx) => (
              <div
                key={`${fact.label}-${idx}`}
                className="dc-wiki-fact-row is-custom"
              >
                <span className="dc-wiki-fact-key">{fact.label}</span>
                <span className="dc-wiki-fact-val-wrap">
                  <span className="dc-wiki-fact-val">{fact.value}</span>
                  {!isDemo && (
                    <button
                      type="button"
                      className="dc-entity-pill-x"
                      disabled={savingFacts}
                      aria-label={`Remove fact ${fact.label}`}
                      onClick={() => void handleRemoveFact(idx)}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        {addingFact && !isDemo && (
          <form
            className="dc-wiki-add-fact-form"
            onSubmit={(e) => void handleAddFact(e)}
            data-testid="wiki-add-fact-form"
          >
            <label className="dc-field">
              <span className="dc-sr-only">Fact label</span>
              <input
                type="text"
                className="dc-input dc-input-xs"
                aria-label="Fact label"
                placeholder="Label (e.g. Role)"
                value={factLabel}
                onChange={(e) => setFactLabel(e.target.value)}
                required
                data-testid="wiki-fact-label-input"
              />
            </label>
            <label className="dc-field">
              <span className="dc-sr-only">Fact value</span>
              <input
                type="text"
                className="dc-input dc-input-xs"
                aria-label="Fact value"
                placeholder="Value (e.g. Teammate)"
                value={factValue}
                onChange={(e) => setFactValue(e.target.value)}
                required
                data-testid="wiki-fact-value-input"
              />
            </label>
            <div className="dc-modal-inline-actions" style={{ marginTop: 2 }}>
              <button
                type="submit"
                className="dc-btn dc-btn-primary dc-btn-xs"
                disabled={savingFacts}
                data-testid="wiki-fact-save-btn"
              >
                Pin
              </button>
              <button
                type="button"
                className="dc-btn dc-btn-ghost dc-btn-xs"
                onClick={() => {
                  setAddingFact(false);
                  setFactLabel("");
                  setFactValue("");
                }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
      </div>
    </aside>
  );
}
