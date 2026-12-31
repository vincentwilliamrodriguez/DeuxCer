import { useState } from "react";
import type {
  RagDateRange,
  RagPlanEntityChip,
  RagPlanLifeEventChip,
  RagPlanWikiPageChip,
} from "../../../shared/types.js";
import {
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
} from "../../../shared/constants.js";
import { DropdownSelect } from "../DropdownSelect.js";
import { Icon } from "../Icon.js";

export interface PromptContextCatalog {
  entities: RagPlanEntityChip[];
  lifeEvents: RagPlanLifeEventChip[];
  wikiPages: RagPlanWikiPageChip[];
}

export interface PromptContextValue {
  keywords: string[];
  entityIds: number[];
  lifeEventIds: number[];
  wikiPageIds: number[];
  dateRanges: RagDateRange[];
}

export interface PromptContextChipsProps {
  title: string;
  value: PromptContextValue;
  catalog: PromptContextCatalog;
  includeCrossRefs: boolean;
  onToggleCrossRefs: (checked: boolean) => void;
  onChange: (next: PromptContextValue) => void;
  /** Optional subject shown as a locked pill (used by Wiki Prompt Relay). */
  lockedSubjectLabel?: string;
  /** Hide the primary wiki page ID from selectable dropdowns. */
  excludeWikiPageId?: number;
  /** Hide the primary entity ID from selectable dropdowns. */
  excludeEntityId?: number;
  /** Hide the primary life event ID from selectable dropdowns. */
  excludeLifeEventId?: number;
  /** When set, wraps the section inside a collapsible header starting collapsed. */
  collapsible?: boolean;
  /** Optional extra footer toggles (e.g. Ask-only Stats Snapshot / Wiki-First Compression). */
  extraToggles?: React.ReactNode;
  /** Prefix for data-testid attributes ("rag" or "wiki"). */
  testIdPrefix: string;
}

export function PromptContextChips({
  title,
  value,
  catalog,
  includeCrossRefs,
  onToggleCrossRefs,
  onChange,
  lockedSubjectLabel,
  excludeWikiPageId,
  excludeEntityId,
  excludeLifeEventId,
  collapsible = false,
  extraToggles,
  testIdPrefix,
}: PromptContextChipsProps) {
  const [expanded, setExpanded] = useState(!collapsible);
  const [keywordInput, setKeywordInput] = useState("");
  const [rangeFromInput, setRangeFromInput] = useState("");
  const [rangeToInput, setRangeToInput] = useState("");

  const entityMap = new Map<number, RagPlanEntityChip>(
    catalog.entities.map((e) => [e.id, e]),
  );
  const lifeEventMap = new Map<number, RagPlanLifeEventChip>(
    catalog.lifeEvents.map((ev) => [ev.id, ev]),
  );
  const wikiMap = new Map<number, RagPlanWikiPageChip>(
    catalog.wikiPages.map((wp) => [wp.id, wp]),
  );

  const activeExtraCount =
    value.keywords.length +
    value.entityIds.length +
    value.lifeEventIds.length +
    value.wikiPageIds.length +
    value.dateRanges.length +
    (includeCrossRefs ? 1 : 0);

  const addKeyword = () => {
    const trimmed = keywordInput.trim();
    if (!trimmed) return;
    if (!value.keywords.some((k) => k.toLowerCase() === trimmed.toLowerCase())) {
      onChange({ ...value, keywords: [...value.keywords, trimmed] });
    }
    setKeywordInput("");
  };

  const addDateRange = () => {
    const from = rangeFromInput.trim();
    const to = rangeToInput.trim() || from;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
      return;
    }
    const normFrom = from <= to ? from : to;
    const normTo = from <= to ? to : from;
    if (!value.dateRanges.some((r) => r.from === normFrom && r.to === normTo)) {
      onChange({
        ...value,
        dateRanges: [...value.dateRanges, { from: normFrom, to: normTo }],
      });
    }
    setRangeFromInput("");
    setRangeToInput("");
  };

  const addEntity = (id: number) => {
    if (!id || value.entityIds.includes(id)) return;
    const ent = entityMap.get(id);
    const nextWikiIds =
      ent?.wikiPageId &&
      ent.wikiPageId !== excludeWikiPageId &&
      !value.wikiPageIds.includes(ent.wikiPageId)
        ? [...value.wikiPageIds, ent.wikiPageId]
        : value.wikiPageIds;
    onChange({
      ...value,
      entityIds: [...value.entityIds, id],
      wikiPageIds: nextWikiIds,
    });
  };

  const addLifeEvent = (id: number) => {
    if (!id || value.lifeEventIds.includes(id)) return;
    const ev = lifeEventMap.get(id);
    const nextWikiIds =
      ev?.wikiPageId &&
      ev.wikiPageId !== excludeWikiPageId &&
      !value.wikiPageIds.includes(ev.wikiPageId)
        ? [...value.wikiPageIds, ev.wikiPageId]
        : value.wikiPageIds;
    onChange({
      ...value,
      lifeEventIds: [...value.lifeEventIds, id],
      wikiPageIds: nextWikiIds,
    });
  };

  const addWikiPage = (id: number) => {
    if (!id || id === excludeWikiPageId || value.wikiPageIds.includes(id)) return;
    onChange({ ...value, wikiPageIds: [...value.wikiPageIds, id] });
  };

  return (
    <section
      className="dc-rag-section"
      data-testid={`${testIdPrefix}-retrieval-plan`}
    >
      <div className="dc-rag-section-head">
        {collapsible ? (
          <button
            type="button"
            className="dc-rag-collapse-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            data-testid={`${testIdPrefix}-context-toggle`}
          >
            <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} />
            <span className="dc-rag-section-title">{title}</span>
            {activeExtraCount > 0 && (
              <span className="dc-badge dc-badge-accent dc-mono">
                {activeExtraCount} active
              </span>
            )}
          </button>
        ) : (
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h3 className="dc-rag-section-title">{title}</h3>
          </div>
        )}
        {lockedSubjectLabel && (
          <span className="dc-badge dc-mono" title="Primary page subject is always included">
            Primary: {lockedSubjectLabel}
          </span>
        )}
      </div>

      {expanded && (
        <>
          {/* Keywords */}
          <div className="dc-rag-chip-row">
            <span className="dc-rag-row-label">Keywords</span>
            <div
              className="dc-rag-chip-list"
              data-testid={`${testIdPrefix}-keywords-chips`}
            >
              {value.keywords.map((kw) => (
                <span key={kw} className="dc-rag-chip is-keyword">
                  {kw}
                  <button
                    type="button"
                    className="dc-rag-chip-x"
                    aria-label={`Remove keyword ${kw}`}
                    onClick={() =>
                      onChange({
                        ...value,
                        keywords: value.keywords.filter((k) => k !== kw),
                      })
                    }
                  >
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ))}
              <div className="dc-rag-inline-add">
                <input
                  type="text"
                  className="dc-input dc-rag-mini-input"
                  aria-label="Add keyword"
                  placeholder="Add keyword..."
                  value={keywordInput}
                  onChange={(e) => setKeywordInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addKeyword();
                    }
                  }}
                  data-testid={`${testIdPrefix}-add-keyword-input`}
                />
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-xs"
                  onClick={addKeyword}
                  data-testid={`${testIdPrefix}-add-keyword-btn`}
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          {/* Entities */}
          <div className="dc-rag-chip-row">
            <span className="dc-rag-row-label">Entities</span>
            <div
              className="dc-rag-chip-list"
              data-testid={`${testIdPrefix}-entities-chips`}
            >
              {value.entityIds.map((id) => {
                const ent = entityMap.get(id);
                if (!ent) return null;
                return (
                  <span key={id} className="dc-rag-chip">
                    <span
                      className="dc-chip-dot"
                      style={{ backgroundColor: ENTITY_TYPE_COLORS[ent.entityType] }}
                      aria-hidden="true"
                    />
                    <span>{ent.canonicalName}</span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Remove entity ${ent.canonicalName}`}
                      onClick={() =>
                        onChange({
                          ...value,
                          entityIds: value.entityIds.filter((e) => e !== id),
                        })
                      }
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                );
              })}
              <DropdownSelect
                ariaLabel="Add entity filter"
                value=""
                onChange={(val) => addEntity(Number(val))}
                options={catalog.entities
                  .filter(
                    (e) =>
                      e.id !== excludeEntityId && !value.entityIds.includes(e.id),
                  )
                  .slice(0, 120)
                  .map((e) => ({
                    value: String(e.id),
                    label: `${e.canonicalName} (${ENTITY_TYPE_LABELS[e.entityType]})`,
                    dotColor: ENTITY_TYPE_COLORS[e.entityType],
                  }))}
                placeholder="+ Add entity"
                compact
                className="dc-rag-mini-dropdown"
              />
            </div>
          </div>

          {/* Life Events */}
          <div className="dc-rag-chip-row">
            <span className="dc-rag-row-label">Life Events</span>
            <div
              className="dc-rag-chip-list"
              data-testid={`${testIdPrefix}-events-chips`}
            >
              {value.lifeEventIds.map((id) => {
                const ev = lifeEventMap.get(id);
                if (!ev) return null;
                return (
                  <span key={id} className="dc-rag-chip">
                    <Icon name="flag" size={11} />
                    <span>{ev.title}</span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Remove life event ${ev.title}`}
                      onClick={() =>
                        onChange({
                          ...value,
                          lifeEventIds: value.lifeEventIds.filter((e) => e !== id),
                        })
                      }
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                );
              })}
              <DropdownSelect
                ariaLabel="Add life event filter"
                value=""
                onChange={(val) => addLifeEvent(Number(val))}
                options={catalog.lifeEvents
                  .filter(
                    (ev) =>
                      ev.id !== excludeLifeEventId &&
                      !value.lifeEventIds.includes(ev.id),
                  )
                  .slice(0, 100)
                  .map((ev) => ({
                    value: String(ev.id),
                    label: `${ev.title} (${ev.startDate})`,
                  }))}
                placeholder="+ Add life event"
                compact
                className="dc-rag-mini-dropdown"
              />
            </div>
          </div>

          {/* Wiki Pages */}
          <div className="dc-rag-chip-row">
            <span className="dc-rag-row-label">Wiki Pages</span>
            <div
              className="dc-rag-chip-list"
              data-testid={`${testIdPrefix}-wiki-chips`}
            >
              {value.wikiPageIds.map((id) => {
                const wp = wikiMap.get(id);
                if (!wp) return null;
                return (
                  <span key={id} className="dc-rag-chip is-wiki">
                    <Icon name="bookOpen" size={11} />
                    <span>{wp.title}</span>
                    <button
                      type="button"
                      className="dc-rag-chip-x"
                      aria-label={`Remove wiki page ${wp.title}`}
                      onClick={() =>
                        onChange({
                          ...value,
                          wikiPageIds: value.wikiPageIds.filter((w) => w !== id),
                        })
                      }
                    >
                      <Icon name="x" size={11} />
                    </button>
                  </span>
                );
              })}
              <DropdownSelect
                ariaLabel="Add wiki page"
                value=""
                onChange={(val) => addWikiPage(Number(val))}
                options={catalog.wikiPages
                  .filter(
                    (wp) =>
                      wp.id !== excludeWikiPageId &&
                      !value.wikiPageIds.includes(wp.id),
                  )
                  .map((wp) => ({
                    value: String(wp.id),
                    label: wp.title,
                  }))}
                placeholder="+ Add wiki page"
                compact
                className="dc-rag-mini-dropdown"
              />
            </div>
          </div>

          {/* Date Ranges */}
          <div className="dc-rag-chip-row">
            <span className="dc-rag-row-label">Dates</span>
            <div
              className="dc-rag-chip-list"
              data-testid={`${testIdPrefix}-dates-chips`}
            >
              {value.dateRanges.map((r, idx) => (
                <span key={`${r.from}-${r.to}-${idx}`} className="dc-rag-chip dc-mono">
                  {r.from === r.to ? r.from : `${r.from} → ${r.to}`}
                  <button
                    type="button"
                    className="dc-rag-chip-x"
                    aria-label={`Remove date range ${r.from} to ${r.to}`}
                    onClick={() =>
                      onChange({
                        ...value,
                        dateRanges: value.dateRanges.filter((_, i) => i !== idx),
                      })
                    }
                  >
                    <Icon name="x" size={11} />
                  </button>
                </span>
              ))}
              <div className="dc-rag-inline-add">
                <input
                  type="date"
                  className="dc-input dc-rag-date-input"
                  aria-label="Date range start"
                  value={rangeFromInput}
                  onChange={(e) => setRangeFromInput(e.target.value)}
                />
                <span className="dc-muted-sm">to</span>
                <input
                  type="date"
                  className="dc-input dc-rag-date-input"
                  aria-label="Date range end"
                  value={rangeToInput}
                  onChange={(e) => setRangeToInput(e.target.value)}
                />
                <button
                  type="button"
                  className="dc-btn dc-btn-secondary dc-btn-xs"
                  onClick={addDateRange}
                  disabled={!rangeFromInput}
                >
                  Add
                </button>
              </div>
            </div>
          </div>

          {/* Context Toggles */}
          <div className="dc-rag-toggles-row">
            <label className="dc-checkbox-label">
              <input
                type="checkbox"
                checked={includeCrossRefs}
                onChange={(e) => onToggleCrossRefs(e.target.checked)}
                data-testid={`${testIdPrefix}-toggle-crossrefs`}
              />
              <span>Include referenced journals</span>
            </label>
            {extraToggles}
          </div>
        </>
      )}
    </section>
  );
}
