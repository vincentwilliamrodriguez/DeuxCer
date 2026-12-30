# PRD: Phase 1 — Core Analytics & Journal Explorer

| Field | Value |
| --- | --- |
| **Phase** | Phase 1 (MVP) — Core Analytics & Explorer |
| **Status** | Implemented — Verified in SRS `v1.9` |
| **Version** | `1.0` (synced with SRS `v1.9` / DESIGN `v4.2`) |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

DeuxCer is a local-first "second brain" web app designed as a companion to the journaling app **Daylio**. While Daylio excels at quick daily logging, it offers limited analytical flexibility across custom inline scales, activity-adjusted moods, extracted HTML bullet sections, word counts, and cross-entry references.

Phase 1 delivers the core foundation: resilient, non-destructive Daylio CSV ingestion, configurable parsing rules and activity mood offsets, an interactive multi-chart Overview dashboard with cross-filtering and a journal cross-reference arc chart, a fast SQLite FTS5 Explorer with Day Reader drawer, and an isolated Demo Mode for safe exploration.

---

## 2. Goals

- Ingest real Daylio CSV exports reliably without failing on UTF-8 BOMs, mixed date/time formats, nested HTML lists, missing historical fields, or same-minute duplicates.
- Preserve Daylio as the authoritative journal source while guaranteeing all user curations survive re-imports.
- Surface actionable mood, meaningfulness %, word count, activity lift, and Pearson correlation insights in under `150 ms` per query.
- Support instant full-text search and single-date lookup across years of journal entries and extracted bullets.
- Establish a dark-green, super-app-ready visual design system (`dc-` CSS prefix, IBM Plex Sans + Mono, modular Express API).

---

## 3. User Stories

### US-P1-01: Resilient Daylio CSV Upload & Incremental Sync
**Description:** As a journaler, I want to upload a `daylio_export*.csv` file or sync from a link-shared Google Drive folder URL so that my latest entries appear without duplicating existing records or losing settings.

**Acceptance Criteria:**
- [x] Strips leading UTF-8 BOM (`\uFEFF`) before matching CSV headers.
- [x] Accepts both `M/D/YYYY` and `YYYY-MM-DD` dates and both 12-hour (`h:mm AM/PM`) and 24-hour (`HH:mm`) times.
- [x] Handles same-minute duplicate `(full_date, time)` pairs via collision-safe content fingerprinting plus per-minute occurrence index.
- [x] Executes every import inside a SQLite transaction and logs an `import_runs` audit row (`rows_added`, `rows_updated`, `rows_unchanged`, `rows_skipped`, `UNMAPPED_MOOD`, and deduplicated `UNMAPPED_HEADER` warnings).
- [x] Supports link-shared Google Drive folder URL sync natively in Node.js without Python or `gdown` (local folder sync removed in `v1.9`).
- [x] Typecheck and tests pass.
- [x] Verify in browser: Import modal uploads CSV and shows structured run summary.

### US-P1-02: Isolated Demo Mode
**Description:** As a visitor, I want to explore a realistic synthetic sample dataset without risking or exposing real personal journals.

**Acceptance Criteria:**
- [x] Toggling Demo Mode (`?mode=demo`) serves an isolated in-memory sample dataset.
- [x] Config, sync hints, import history, and settings reads in Demo Mode never leak live DB values or file paths.
- [x] Mutations and outbound sync probes in Demo Mode are blocked with clear read-only messaging.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Demo Mode renders full Overview and Explorer with zero live data leaks.

### US-P1-03: Configurable Moods, Activity Offsets & Parsing Rules
**Description:** As a user whose Daylio template evolves over time, I want to edit mood mappings, activity `+/-` mood offsets, bullet section headers, and regex metrics in Settings and re-parse in place.

**Acceptance Criteria:**
- [x] Pre-seeds 19 mood mappings across tiers `1–5` and flags any unknown moods with neutral fallback score `3` without aborting import.
- [x] Allows searching activities and setting numeric `+/-` mood offsets (`[-4, +4]`), strictly clamping adjusted entry mood to `[1, 5]` before daily averaging.
- [x] Pre-seeds bullet header mappings (`accomplishment`, `event`, `gratitude`, `worry`, `main`, `plan_old`, legacy `Thoughts:`) and `meaningfulness` regex (`([\d.]+)% meaningful`).
- [x] One-click **Re-parse** re-evaluates stored raw entries without requiring CSV re-upload.
- [x] Secret/token redaction protects public config responses and error messages.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Settings modal tabs save cleanly with inline validation and dirty indicators.

### US-P1-04: Interactive Overview Dashboard & Cross-Filtering
**Description:** As a user, I want a unified dashboard showing KPI cards, trends, mood distribution, calendar heatmap, weekday profile, activity mood lift, and scale correlations so I can spot patterns at a glance.

**Acceptance Criteria:**
- [x] Sticky `FilterStrip` acts as the single source of truth for Date Range (`7D`, `30D`, `90D`, `1Y`, `All`, `Custom`), Granularity (`Day` / `Wk` / `Mo`, hidden on Explorer), `Adjusted` vs. `Raw` mood toggle, Mood filter, multi-select Activity filter, and unified `Reset`.
- [x] KPI summary cards display entries/days, current & longest streak, average mood + delta, meaningfulness % + delta, average/max/total main-journal word count, top mood, and top activity.
- [x] Multi-series SVG Trend Chart plots Mood, Meaningfulness %, `Words`, and selectable Scale overlays with normalized axes, crosshair tooltips, date drill-down, and gap-free proportional sizing on narrow viewports.
- [x] Calendar heatmap toggles between `Mood | Meaningful | Words` views with crisp cell/swatch outlines and unified `--dc-hm-cell`/`--dc-hm-gap` sizing (zero overlap on coarse/mobile pointers).
- [x] Activity Analytics & Mood Lift table computes mood with vs. without activity, supports configurable minimum-occurrence threshold (`Min n`), and matches adjacent card height cleanly.
- [x] Scale Analytics displays a Pearson `r` correlation matrix across Mood, Meaningfulness %, `Words`, and all Scales over daily-aligned non-null pairs.
- [x] Clicking mood tiers, activity rows, calendar cells, or trend points cross-filters or opens the Day Reader.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Overview renders cleanly at `1280×900` and `768×1024` with zero horizontal overflow.

### US-P1-05: Journal Cross-Reference Arc Chart
**Description:** As a writer who frequently references past entries, I want a Bible-style arc visualization below the calendar heatmap so I can see how my journal days connect across time.

**Acceptance Criteria:**
- [x] Visualizes narrative callbacks only (`main`, `event`, `gratitude`, `worry`, `extra`), excluding `accomplishment` backlog notes and same-day self-references.
- [x] Always spans the full timeline (`minDate` → `maxDate`); out-of-filter arcs gently dim when Overview filters are active.
- [x] Uses a log-scaled distance color spectrum, alternating year/month baseline blocks, hanging inverted word-count bars, and horizontal zoom in/out controls.
- [x] Supports hovering for tooltips, clicking an arc to pin a footer bar with **Open Source** / **Open Target**, and anchoring a day so only arcs touching that day are clickable until dismissed.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Arc chart renders and responds to hover, zoom, and day anchoring.

### US-P1-06: FTS5 Explorer, Single-Date Lookup & Filter Carry-Over
**Description:** As a user, I want to search across all journal notes and bullets, jump to a single date, read full entries in a slide-over drawer, and optionally carry Explorer filters into Overview analytics.

**Acceptance Criteria:**
- [x] SQLite FTS5 search returns highlighted snippets in `< 100 ms` with clean placeholder `"Search notes & bullets..."`.
- [x] Facet row adds bullet-type chips, scale min/max range filter, and a single-date picker with `×` clear and **Open Day** shortcut.
- [x] Explicit **Analyze in Overview** button carries active Explorer filters (`q`, `bulletTypes`, `scale range`, `singleDate`) to Overview using day-level matching, displayed as dismissible chips.
- [x] Day Reader Drawer shows all entries on a date chronologically with raw & adjusted mood breakdowns, active activity offsets, `X words` on main journals, scales, meaningfulness %, grouped bullets, and optional dismissible entity/alias highlight context when opened from Entities.
- [x] Parses natural-language references (`(refer to the Journal of December 18, 2025)`, mixed parentheticals, running prose, yearless dates, two-date phrases) as clickable inline accent links with ISO hover tooltips (`YYYY-MM-DD`) in Day Reader and Explorer.
- [x] Renders all user journal content via safe declarative React nodes (never raw `dangerouslySetInnerHTML`).
- [x] Typecheck and tests pass.
- [x] Verify in browser: Explorer search, single-date filter, carry-over chips, and Day Reader links all work cleanly.

---

## 4. Functional Requirements

- **FR-ING-01:** UI drag-and-drop and file-picker upload for `daylio_export*.csv` (max 25 MB).
- **FR-ING-02 *(Removed in v1.9)*:** Local folder path scanning removed from Settings, Import Modal, and backend; historical `'local_folder'` `import_runs` rows remain readable.
- **FR-ING-03:** Native Node.js fetcher for link-shared Google Drive CSV folders (stored per-user in SQLite `app_settings` as `sync.gdrive_folder_url`).
- **FR-ING-04:** Transactional non-destructive incremental upsert with `import_runs` audit log, `UNMAPPED_MOOD` warnings, and deduplicated `UNMAPPED_HEADER` warnings.
- **FR-ING-05:** Isolated, read-only Demo Mode (`?mode=demo`) across all read/config/history endpoints.
- **FR-ING-06:** In-place re-parse endpoint applying updated mood, header, and regex rules over stored raw entries.
- **FR-CFG-01:** Sync & Import settings UI and API with reachability testing and last-import status.
- **FR-CFG-02:** Mood mapping editor (`1–5` scale) with unmapped-mood indicator badge and resolver.
- **FR-CFG-03:** Searchable activity mood offset editor (`+/-` numeric offset, single-row and global reset).
- **FR-CFG-04:** Bullet header rule editor and custom regex metric rule editor with live regex validation.
- **FR-CFG-05:** Secret/token and sensitive path redaction across public config payloads and logs.
- **FR-STAT-01:** Sticky shared `FilterStrip` (`7D`, `30D`, `90D`, `1Y`, `All`, `Custom`, `Day/Wk/Mo`, `Adjusted/Raw`, Mood, multi-select Activities, `Reset`).
- **FR-STAT-02:** KPI summary cards including period deltas, streaks, meaningfulness %, and main-journal word count.
- **FR-STAT-03:** Multi-series interactive SVG Trend Chart with Mood, Meaningfulness %, `Words`, and Scale overlays, scaling cleanly with zero bottom gap on narrow viewports (`.dc-chart-wrap { min-height: 0 }`).
- **FR-STAT-04:** Mood distribution breakdown, calendar heatmap (`Mood | Meaningful | Words`), and weekday profile.
- **FR-STAT-05:** Activity Analytics & Mood Lift table with configurable `Min n` filter.
- **FR-STAT-06:** Scale trend sparklines, score distributions, and Pearson `r` correlation matrix.
- **FR-STAT-07:** Interactive cross-filtering across charts, tables, and heatmap cells.
- **FR-STAT-08:** Explicit Explorer-to-Overview carried-over filters using day-level matching.
- **FR-STAT-09:** Full-width interactive Journal Cross-Reference Arc Chart below the Calendar Heatmap with horizontal zoom and day anchoring.
- **FR-EXP-01:** SQLite FTS5 full-text search with debounced queries and highlighted snippets.
- **FR-EXP-02:** Bullet-type and scale-range Explorer facets paired with shared `FilterStrip` controls.
- **FR-EXP-03:** Chronological Day Reader Drawer showing raw/adjusted mood breakdown, word count, scales, meaningfulness %, and bullets.
- **FR-EXP-04:** Safe allowlist parsing and declarative React rendering (no `dangerouslySetInnerHTML`).
- **FR-EXP-05:** Single-date Explorer picker overriding date range preset cleanly.
- **FR-EXP-06:** Explicit `"Analyze in Overview"` carry-over action with dismissible chips.
- **FR-EXP-07:** Inline natural-language journal date reference links in Day Reader and Explorer preserving `<mark>` highlights and showing ISO date tooltips.

---

## 5. Non-Goals (Out of Scope)

- Native journal authoring or editing to replace Daylio.
- Entity extraction, life events, wiki pages, or RAG prompt generation (covered in Phases 2–4).
- Authentication, cloud deployment, or offline PWA support (covered in Phase 5).
- Local filesystem folder sync (removed in `v1.9`).
- Non-Pearson correlation metrics (e.g., Spearman rank).

---

## 6. Design Considerations

- **Visual Theme:** Modernistic techno dark green palette matching Daylio's aesthetic (`--dc-bg-base`, pine-obsidian raised surfaces, emerald/mint accents, sharp hairline borders, `--dc-text-muted: #8ca69a` for WCAG AA contrast).
- **Typography:** IBM Plex Sans for UI/prose and IBM Plex Mono (`tabular-nums`) for metrics, timestamps, and charts.
- **Accessibility:** Shared `useModalFocusTrap` across Import, Settings, and Day Reader; keyboard-accessible tabs, trend scrubbing, and arc chart focus; semantic ARIA labels and skip link.
- **Layout:** Responsive down to `768px` tablet width; dynamic `--dc-topbar-height` tracking so sticky bars clear the header cleanly; custom slim scrollbars inside scrollable tables.

---

## 7. Technical Considerations

- **Stack:** Node.js `>= 20` (Node 24 in Railway/dev), Express 5, React 19, Vite 8, TypeScript, built-in `node:sqlite` (WAL mode, `PRAGMA foreign_keys = ON`, FTS5 with `unicode61 remove_diacritics 2`).
- **Schema Migrations:** `001_phase1_core` and `002_phase1_word_count`.
- **Mood Math:** Shared pure helpers in `shared/moodMath.ts` guaranteeing identical calculations across backend, tests, and UI. Standalone `X% meaningful` entries with mood `successful` (`4`) count equally in daily averages.
- **Word Count Rule:** Counts whitespace-delimited words across all extracted bullets of entries where `is_main_journal = 1`, excluding boilerplate headings. Zero-word main entries and non-main entries record `null`.
- **Journal Date Reference Parser:** Shared pure parser in `shared/journalDateRefs.ts` reused by Phase 1 UI, Arc Chart, and Phase 4 RAG cross-reference following.

---

## 8. Success Metrics

- Incremental import of `1,000+` CSV rows completes in `< 2 s`.
- Dashboard and filter API queries respond in `< 150 ms`.
- FTS5 Explorer searches respond in `< 100 ms`.
- `0` unhandled errors on BOM headers, mixed date/time formats, nested HTML lists, unmapped moods, or same-minute duplicates.
- `100%` passing Vitest unit/integration tests and Playwright E2E flows.

---

## 9. Open Questions

None — Phase 1 is fully implemented, audited, and reconciled in `SRS.md v1.9`.
