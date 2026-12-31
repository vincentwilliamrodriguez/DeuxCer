import { useRef, useState } from "react";
import type {
  ActionableError,
  DataMode,
  DayDetailResponse,
  DayEntryBullet,
  EntityType,
  MoodMode,
} from "../../shared/types.js";
import {
  BULLET_TYPE_LABELS,
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  ENTITY_TYPES,
  MOOD_TIER_COLORS,
} from "../../shared/constants.js";
import { buildEntityHighlightSegments } from "../../shared/smartMatch.js";
import { useModalFocusTrap } from "../hooks/useModalFocusTrap.js";
import { DropdownSelect } from "./DropdownSelect.js";
import { Icon } from "./Icon.js";
import { JournalRefText } from "./JournalRefText.js";

export interface DayReaderHighlightContext {
  entityName: string;
  terms: string[];
}

function formatReadableDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

export interface DayReaderDrawerProps {
  date: string | null;
  data: DayDetailResponse | null;
  loading: boolean;
  error: ActionableError | null;
  moodMode: MoodMode;
  mode?: DataMode;
  availableDates?: string[];
  entitySuggestions?: string[];
  highlight?: DayReaderHighlightContext | null;
  onClearHighlight?: () => void;
  onClose: () => void;
  onRetry?: () => void;
  onNavigateDate: (date: string) => void;
  onSelectEntity?: (entityId: number) => void;
  onSelectLifeEvent?: (eventId: number) => void;
  onAttachBulletEntity?: (
    bulletId: number,
    canonicalName: string,
    entityType: EntityType,
  ) => Promise<void>;
  onDetachBulletEntity?: (bulletId: number, entityId: number) => Promise<void>;
  onPromoteBulletToEvent?: (bullet: DayEntryBullet, entryDate: string) => void;
}

function shiftIsoDate(dateStr: string, deltaDays: number): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return null;
  const d = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  d.setUTCDate(d.getUTCDate() + deltaDays);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatOffset(offset: number): string {
  const sign = offset >= 0 ? "+" : "";
  return `${sign}${offset.toFixed(1).replace(/\.0$/, "")}`;
}

const BULLET_HEADING_COLORS: Record<string, string> = {
  accomplishment: "var(--dc-positive)",
  event: "#7dd3fc",
  gratitude: "#a3e635",
  worry: "var(--dc-warning)",
  main: "var(--dc-accent-text)",
  plan_old: "var(--dc-text-secondary)",
  extra: "var(--dc-text-secondary)",
};

export function DayReaderDrawer({
  date,
  data,
  loading,
  error,
  moodMode,
  mode = "live",
  availableDates,
  entitySuggestions = [],
  highlight = null,
  onClearHighlight,
  onClose,
  onRetry,
  onNavigateDate,
  onSelectEntity,
  onSelectLifeEvent,
  onAttachBulletEntity,
  onDetachBulletEntity,
  onPromoteBulletToEvent,
}: DayReaderDrawerProps) {
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLElement | null>(null);
  const [taggingBulletId, setTaggingBulletId] = useState<number | null>(null);
  const [tagInput, setTagInput] = useState<string>("");
  const [tagType, setTagType] = useState<EntityType>("PERSON");
  const [tagBusy, setTagBusy] = useState<boolean>(false);
  const [tagError, setTagError] = useState<string | null>(null);
  const [undoDetach, setUndoDetach] = useState<{
    bulletId: number;
    canonicalName: string;
    entityType: EntityType;
  } | null>(null);

  const isLive = mode === "live";

  async function handleSubmitTag(bulletId: number) {
    if (!onAttachBulletEntity || !tagInput.trim()) return;
    setTagBusy(true);
    setTagError(null);
    try {
      await onAttachBulletEntity(bulletId, tagInput.trim(), tagType);
      setTagInput("");
      setTaggingBulletId(null);
    } catch (err) {
      setTagError(
        err instanceof Error ? err.message : "Failed to attach entity tag.",
      );
    } finally {
      setTagBusy(false);
    }
  }

  async function handleDetachTag(
    bulletId: number,
    entityId: number,
    canonicalName?: string,
    entityType?: EntityType,
  ) {
    if (!onDetachBulletEntity) return;
    setTagError(null);
    try {
      await onDetachBulletEntity(bulletId, entityId);
      if (canonicalName && entityType && onAttachBulletEntity) {
        setUndoDetach({ bulletId, canonicalName, entityType });
      }
    } catch (err) {
      setTagError(
        err instanceof Error ? err.message : "Failed to remove entity tag.",
      );
    }
  }

  async function handleUndoDetach() {
    if (!undoDetach || !onAttachBulletEntity) return;
    const item = undoDetach;
    setUndoDetach(null);
    setTagBusy(true);
    setTagError(null);
    try {
      await onAttachBulletEntity(
        item.bulletId,
        item.canonicalName,
        item.entityType,
      );
    } catch (err) {
      setTagError(
        err instanceof Error ? err.message : "Failed to restore entity tag.",
      );
    } finally {
      setTagBusy(false);
    }
  }

  useModalFocusTrap(Boolean(date), drawerRef, {
    initialFocusRef: closeBtnRef,
    onEscape: () => {
      if (taggingBulletId !== null) {
        setTaggingBulletId(null);
        setTagError(null);
        return;
      }
      onClose();
    },
  });

  if (!date) return null;

  let prevDate: string | null = null;
  let nextDate: string | null = null;

  if (availableDates && availableDates.length > 0) {
    const idx = availableDates.indexOf(date);
    if (idx !== -1) {
      prevDate = idx > 0 ? availableDates[idx - 1] : null;
      nextDate =
        idx < availableDates.length - 1 ? availableDates[idx + 1] : null;
    } else {
      prevDate = shiftIsoDate(date, -1);
      nextDate = shiftIsoDate(date, 1);
    }
  } else {
    prevDate = shiftIsoDate(date, -1);
    nextDate = shiftIsoDate(date, 1);
  }

  const rawAvg = data?.rawDailyMood ?? null;
  const adjAvg = data?.adjustedDailyMood ?? null;

  return (
    <div
      className="dc-drawer-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <aside
        ref={drawerRef}
        className="dc-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="dc-day-reader-title"
      >
        <div className="dc-drawer-header">
          <div className="dc-drawer-title-row">
            <div>
              <h2 id="dc-day-reader-title" className="dc-drawer-title">
                {formatReadableDate(date)}
              </h2>
              <div className="dc-drawer-subtitle">
                <span className="dc-mono">{date}</span>
                <span className="dc-meta-sep" aria-hidden="true"> · </span>
                <span>{data?.weekday ?? "Loading…"}</span>
                {data && (
                  <>
                    <span className="dc-meta-sep">·</span>
                    <span className="dc-mono">
                      {data.entryCount} entr{data.entryCount === 1 ? "y" : "ies"}
                    </span>
                  </>
                )}
              </div>
            </div>

            <div className="dc-drawer-nav">
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Previous day"
                title="Previous day"
                disabled={!prevDate}
                onClick={() => prevDate && onNavigateDate(prevDate)}
              >
                <Icon name="chevronLeft" size={16} />
              </button>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Next day"
                title="Next day"
                disabled={!nextDate}
                onClick={() => nextDate && onNavigateDate(nextDate)}
              >
                <Icon name="chevronRight" size={16} />
              </button>
              <button
                ref={closeBtnRef}
                type="button"
                className="dc-icon-btn"
                aria-label="Close day reader"
                title="Close (Esc)"
                onClick={onClose}
              >
                <Icon name="x" size={16} />
              </button>
            </div>
          </div>

          {data && (
            <div className="dc-drawer-metrics">
              <span
                className={`dc-badge dc-mono${moodMode === "raw" ? " dc-badge-accent" : ""}`}
              >
                Raw {rawAvg !== null ? rawAvg.toFixed(2) : "—"}
              </span>
              <span
                className={`dc-badge dc-mono${moodMode === "adjusted" ? " dc-badge-accent" : ""}`}
              >
                Adjusted {adjAvg !== null ? adjAvg.toFixed(2) : "—"}
              </span>
              {data.meaningfulness !== null && (
                <span className="dc-badge dc-badge-positive dc-mono">
                  {data.meaningfulness.toFixed(1)}% meaningful
                </span>
              )}
              {data.mainWordCount !== null && (
                <span className="dc-badge dc-mono" data-testid="drawer-word-count">
                  {data.mainWordCount.toLocaleString()} words
                </span>
              )}
              {highlight && highlight.terms.length > 0 && (
                <span
                  className="dc-badge dc-badge-accent"
                  data-testid="drawer-highlight-badge"
                >
                  <span>Highlighting: {highlight.entityName}</span>
                  {onClearHighlight && (
                    <button
                      type="button"
                      className="dc-icon-btn"
                      style={{ width: 16, height: 16, padding: 0, marginLeft: 4 }}
                      aria-label={`Clear ${highlight.entityName} highlight`}
                      onClick={onClearHighlight}
                    >
                      <Icon name="x" size={11} />
                    </button>
                  )}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="dc-drawer-body">
          {entitySuggestions.length > 0 && (
            <datalist id="dc-entity-suggestions">
              {entitySuggestions.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          )}
          {tagError && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-body">{tagError}</div>
              </div>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Dismiss tag error"
                onClick={() => setTagError(null)}
              >
                <Icon name="x" size={14} />
              </button>
            </div>
          )}
          {undoDetach && (
            <div className="dc-alert is-info" role="status">
              <div className="dc-alert-content">
                <div className="dc-alert-body">
                  Removed tag <strong>{undoDetach.canonicalName}</strong>.
                </div>
              </div>
              <button
                type="button"
                className="dc-btn dc-btn-secondary dc-btn-xs"
                onClick={() => void handleUndoDetach()}
                disabled={tagBusy}
              >
                Undo
              </button>
              <button
                type="button"
                className="dc-icon-btn"
                aria-label="Dismiss undo notice"
                onClick={() => setUndoDetach(null)}
              >
                <Icon name="x" size={13} />
              </button>
            </div>
          )}

          {loading && (
            <div className="dc-empty-compact">Loading entries for {date}…</div>
          )}

          {!loading && error && (
            <div className="dc-alert is-error" role="alert">
              <div className="dc-alert-content">
                <div className="dc-alert-title">{error.title}</div>
                <div className="dc-alert-body">{error.message}</div>
                {error.steps.length > 0 && (
                  <ul className="dc-alert-steps">
                    {error.steps.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                )}
              </div>
              {onRetry && (
                <div className="dc-alert-actions">
                  <button
                    type="button"
                    className="dc-btn dc-btn-secondary dc-btn-sm"
                    onClick={onRetry}
                  >
                    Retry
                  </button>
                </div>
              )}
            </div>
          )}

          {!loading && !error && data && data.entries.length === 0 && (
            <div className="dc-empty">
              <div className="dc-empty-title">No entries logged on {date}</div>
              <p className="dc-empty-body">
                Use the previous / next controls to browse neighboring days with
                Daylio entries.
              </p>
            </div>
          )}

          {!loading &&
            !error &&
            data &&
            data.entries.map((entry) => {
              const colorHex =
                entry.mood.colorHex ||
                MOOD_TIER_COLORS[entry.mood.score] ||
                "#10b981";
              const hasOffsets = entry.activeOffsets.length > 0;
              const offsetByActivity = new Map(
                entry.activeOffsets.map((o) => [o.activityId, o.offset]),
              );

              return (
                <article
                  key={entry.id}
                  className={`dc-entry-card${entry.isMainJournal ? " is-main" : ""}`}
                >
                  <header className="dc-entry-head">
                    <div
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                    >
                      <span className="dc-entry-time">{entry.entryTime}</span>
                      {entry.isMainJournal && (
                        <span className="dc-badge dc-badge-accent">MAIN</span>
                      )}
                      {entry.noteTitle && (
                        <h3 className="dc-entry-title">{entry.noteTitle}</h3>
                      )}
                      {entry.isMainJournal && entry.wordCount !== null && (
                        <span
                          className="dc-mono"
                          style={{
                            fontSize: 11,
                            color: "var(--dc-text-muted)",
                          }}
                        >
                          · {entry.wordCount.toLocaleString()} word{entry.wordCount === 1 ? "" : "s"}
                        </span>
                      )}
                    </div>

                    <span
                      className="dc-badge dc-badge-mood"
                      style={{
                        borderColor: `${colorHex}55`,
                        backgroundColor: `${colorHex}1a`,
                      }}
                    >
                      <span
                        className="dc-chip-dot"
                        style={{ backgroundColor: colorHex }}
                        aria-hidden="true"
                      />
                      <span>{entry.mood.name}</span>
                      <span className="dc-mono">
                        {entry.rawMood.toFixed(1)}
                      </span>
                      {!entry.mood.isMapped && (
                        <span className="dc-badge dc-badge-warning">
                          unmapped
                        </span>
                      )}
                    </span>
                  </header>

                  {hasOffsets && (
                    <div
                      className="dc-entry-offsets"
                      aria-label="Active mood offsets"
                    >
                      <span>
                        raw {entry.rawMood.toFixed(1)} → adj{" "}
                        <strong style={{ color: "var(--dc-accent-text)" }}>
                          {entry.adjustedMood.toFixed(2)}
                        </strong>
                      </span>
                      {entry.activeOffsets.map((off) => (
                        <span
                          key={off.activityId}
                          style={{
                            color:
                              off.offset >= 0
                                ? "var(--dc-positive)"
                                : "var(--dc-negative)",
                          }}
                        >
                          {off.activityName} {formatOffset(off.offset)}
                        </span>
                      ))}
                    </div>
                  )}

                  {entry.activities.length > 0 && (
                    <div className="dc-entry-activities" aria-label="Activities">
                      {entry.activities.map((act) => {
                        const off = offsetByActivity.get(act.id);
                        return (
                          <span
                            key={act.id}
                            className={`dc-entry-act-tag${off ? " is-offset" : ""}`}
                          >
                            {act.name}
                            {off ? ` ${formatOffset(off)}` : ""}
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {(entry.scales.length > 0 || entry.metrics.length > 0) && (
                    <dl className="dc-entry-metrics-strip" aria-label="Scales and metrics">
                      {entry.scales.map((scale) => (
                        <div key={scale.scaleId} className="dc-entry-kv">
                          <dt className="dc-entry-kv-key">{scale.name}</dt>
                          <dd className="dc-entry-kv-val dc-mono">
                            {scale.value}/{scale.maxValue}
                            {scale.unit ? ` ${scale.unit}` : ""}
                          </dd>
                        </div>
                      ))}
                      {entry.metrics.map((metric) => (
                        <div key={metric.slug} className="dc-entry-kv is-metric">
                          <dt className="dc-entry-kv-key">{metric.label}</dt>
                          <dd className="dc-entry-kv-val dc-mono">
                            {metric.value}
                            {metric.unit}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}

                  {entry.bulletGroups.length > 0 ? (
                    entry.bulletGroups.map((group, gIdx) => (
                      <div
                        key={`${group.bulletType}-${group.sectionLabel}-${gIdx}`}
                        className="dc-bullet-group"
                      >
                        <div
                          className="dc-bullet-group-label"
                          style={{
                            color:
                              BULLET_HEADING_COLORS[group.bulletType] ??
                              "var(--dc-accent-text)",
                          }}
                        >
                          {group.sectionLabel ||
                            BULLET_TYPE_LABELS[group.bulletType] ||
                            group.bulletType}
                        </div>
                        <ul className="dc-bullet-list">
                          {group.bullets.map((bullet) => {
                            const tags = bullet.entities ?? [];
                            const linkedEvents = bullet.linkedLifeEvents ?? [];
                            const isTagging = taggingBulletId === bullet.id;
                            const highlightSegments =
                              highlight && highlight.terms.length > 0
                                ? buildEntityHighlightSegments(
                                    bullet.text,
                                    highlight.terms,
                                  )
                                : undefined;
                            return (
                              <li key={bullet.id} className="dc-bullet-item-rich">
                                <div className="dc-bullet-text-row">
                                  <span>
                                    <JournalRefText
                                      text={bullet.text}
                                      segments={highlightSegments}
                                      entryDate={entry.entryDate}
                                      onOpenDate={onNavigateDate}
                                    />
                                  </span>
                                  {isLive && (
                                    <span className="dc-bullet-inline-actions">
                                      {onAttachBulletEntity && (
                                        <button
                                          type="button"
                                          className="dc-mini-link-btn"
                                          onClick={() => {
                                            setTaggingBulletId(
                                              isTagging ? null : bullet.id,
                                            );
                                            setTagInput("");
                                          }}
                                          data-testid={`drawer-tag-btn-${bullet.id}`}
                                          title="Tag an entity on this bullet"
                                        >
                                          + Tag
                                        </button>
                                      )}
                                      {onPromoteBulletToEvent &&
                                        bullet.bulletType === "event" && (
                                          <button
                                            type="button"
                                            className="dc-mini-link-btn is-accent"
                                            onClick={() =>
                                              onPromoteBulletToEvent(
                                                bullet,
                                                entry.entryDate,
                                              )
                                            }
                                            data-testid={`drawer-promote-btn-${bullet.id}`}
                                            title="Promote to curated Life Event"
                                          >
                                            Promote
                                          </button>
                                        )}
                                    </span>
                                  )}
                                </div>

                                {(tags.length > 0 || linkedEvents.length > 0) && (
                                  <div className="dc-bullet-meta-chips">
                                    {tags.map((tag) => {
                                      const color =
                                        ENTITY_TYPE_COLORS[tag.entityType] ??
                                        "var(--dc-accent)";
                                      return (
                                        <span
                                          key={`${bullet.id}-e-${tag.entityId}`}
                                          className="dc-entity-pill"
                                          style={{
                                            borderColor: `${color}55`,
                                            backgroundColor: `${color}16`,
                                          }}
                                          data-testid={`bullet-entity-chip-${bullet.id}-${tag.entityId}`}
                                        >
                                          <button
                                            type="button"
                                            className="dc-entity-pill-btn"
                                            onClick={() =>
                                              onSelectEntity?.(tag.entityId)
                                            }
                                            title={`${tag.canonicalName} (${ENTITY_TYPE_LABELS[tag.entityType] ?? tag.entityType}, ${tag.source})`}
                                          >
                                            <span
                                              className="dc-chip-dot"
                                              style={{ backgroundColor: color }}
                                              aria-hidden="true"
                                            />
                                            <span>{tag.canonicalName}</span>
                                          </button>
                                          {isLive && onDetachBulletEntity && (
                                            <button
                                              type="button"
                                              className="dc-entity-pill-x"
                                              aria-label={`Remove ${tag.canonicalName} tag`}
                                              onClick={() =>
                                                void handleDetachTag(
                                                  bullet.id,
                                                  tag.entityId,
                                                  tag.canonicalName,
                                                  tag.entityType,
                                                )
                                              }
                                            >
                                              <Icon name="x" size={11} />
                                            </button>
                                          )}
                                        </span>
                                      );
                                    })}
                                    {linkedEvents.map((ev) => (
                                      <button
                                        key={`${bullet.id}-le-${ev.id}`}
                                        type="button"
                                        className="dc-event-pill"
                                        onClick={() => onSelectLifeEvent?.(ev.id)}
                                        title={`Linked Life Event: ${ev.title}`}
                                      >
                                        <Icon name="flag" size={11} />
                                        {ev.title}
                                      </button>
                                    ))}
                                  </div>
                                )}

                                {isTagging && isLive && (
                                  <form
                                    className="dc-inline-tag-form"
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void handleSubmitTag(bullet.id);
                                    }}
                                  >
                                    <input
                                      type="text"
                                      className="dc-input dc-input-xs"
                                      aria-label="Entity name to tag"
                                      placeholder="Entity name..."
                                      list="dc-entity-suggestions"
                                      value={tagInput}
                                      onChange={(e) => {
                                        setTagInput(e.target.value);
                                        if (tagError) setTagError(null);
                                      }}
                                      autoFocus
                                      data-testid={`drawer-tag-input-${bullet.id}`}
                                    />
                                    <DropdownSelect
                                      ariaLabel="Entity type"
                                      value={tagType}
                                      onChange={(v) => setTagType(v as EntityType)}
                                      options={ENTITY_TYPES.map((t) => ({
                                        value: t,
                                        label: ENTITY_TYPE_LABELS[t],
                                        dotColor: ENTITY_TYPE_COLORS[t],
                                      }))}
                                      compact
                                    />
                                    <button
                                      type="submit"
                                      className="dc-btn dc-btn-primary dc-btn-xs"
                                      disabled={tagBusy || !tagInput.trim()}
                                      data-testid={`drawer-tag-save-${bullet.id}`}
                                    >
                                      Add
                                    </button>
                                    <button
                                      type="button"
                                      className="dc-btn dc-btn-ghost dc-btn-xs"
                                      onClick={() => setTaggingBulletId(null)}
                                    >
                                      Cancel
                                    </button>
                                  </form>
                                )}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))
                  ) : entry.plainNoteText ? (
                    <p
                      className="dc-ledger-text"
                      style={{
                        borderTop: "1px solid var(--dc-border-hairline)",
                        paddingTop: 8,
                        whiteSpace: "pre-wrap",
                      }}
                    >
                      <JournalRefText
                        text={entry.plainNoteText}
                        segments={
                          highlight && highlight.terms.length > 0
                            ? buildEntityHighlightSegments(
                                entry.plainNoteText,
                                highlight.terms,
                              )
                            : undefined
                        }
                        entryDate={entry.entryDate}
                        onOpenDate={onNavigateDate}
                      />
                    </p>
                  ) : null}
                </article>
              );
            })}
        </div>
      </aside>
    </div>
  );
}
