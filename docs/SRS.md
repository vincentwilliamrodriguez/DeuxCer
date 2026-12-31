# DeuxCer — Software Requirements Specification (SRS)

| Field | Value |
| --- | --- |
| **Project** | DeuxCer — Second Brain & Journal Analytics Web App |
| **Version** | `2.1` |
| **Status** | Phases 1–6 Implemented · Phases 7–8 (DeuxCer Tasks) Specified |
| **Date** | 2026-12-30 |
| **Module Path** | `deuxcer/` |
| **Sibling Modules** | `Notion Testing` (`Ultimate Tasks 3.0`, `5173`/`3456`), `Events Tracker` (`LRT Events Tracker`, `5174`/`3457`) |

---

## 1. Document Overview & SDLC Context

**DeuxCer** is a local-first "second brain" web application built around the journaling app **Daylio**. Its primary goal is to surface clear, interactive statistics across moods, custom scales, activities, structured journal sections, entities, and life events—laying the foundation for a personal Wikipedia-style wiki and a zero-key, glass-box RAG Prompt Generator.

- **Product Role:** **Daylio companion first.** Daylio CSV exports remain the authoritative source of truth for journal entries. DeuxCer never overwrites or destroys user curations (mood offsets, entity merges/aliases/blocklists, curated life events, wiki pages, or saved RAG query presets) when new exports are imported.
- **Super-App Alignment:** Built as a standalone module sharing the exact runtime, database engine, typography, and API conventions of sibling apps `Notion Testing` and `Events Tracker` so future unification into a single super-app requires minimal refactoring.
- **SDLC Cadence:**
  1. **Stage 1:** SRS *(this document)* → **Sign-off**
  2. **Stage 2:** System & Database Design Spec (ERD, API contracts, UI wireframes) → **Sign-off**
  3. **Stage 3:** Phase 1 Implementation → **Sign-off**
  4. **Stage 4:** Testing & Verification (unit, integration, E2E) → repeat Stages 2–4 for Phases 2–4.

---

## 2. Phased Roadmap Summary

| Phase | Scope | Key Deliverables |
| --- | --- | --- |
| **Phase 1 (MVP)** | Core Analytics & Explorer | Resilient Daylio CSV parser, UI upload + Google Drive URL sync (local folder sync removed in v1.9), Demo mode, Settings (moods, headers, regex metrics, activity `+/-` mood offsets), KPI/Trend/Activity/Scale dashboard, FTS5 Journal & Bullet Explorer |
| **Phase 2** | Entities & Life Events | Local ONNX NER + alias dictionary engine, **Entity Cleanup Prompt Relay** (zero-key copy-paste relay w/ pre-filtering, clustering, priority batches, privacy slider, confidence-tiered diff & batch undo), entity curation (merge, alias, re-type, blocklist, manual tag), entity analytics, daily `Significant events today:` stream + curated multi-day Life Events with mood impact |
| **Phase 3** | Personal Wiki | Opt-in Wikipedia-style pages per Entity & Life Event (zero pages by default), top-level `Wiki` hub w/ staleness filter, split-anatomy read view (auto-TOC, declarative React Markdown, sticky live auto-computed infobox + revisable `Info` key-value facts), TipTap WYSIWYG rich-text editor w/ raw Markdown toggle & `[[` autocomplete, 5-template Wiki Prompt Relay (mandatory Lead Paragraph, `"Personality"` in Person template, draggable & keyboard-accessible heading order, persistent global custom instructions, hybrid-excerpted & salience-ranked evidence packing w/ `Full Days`, `Pin Full Date`, default `Bullet Cap = All`, live token meter, Full Draft vs. `+N new mentions` Incremental Update, diff preview), active `[[Wiki-Links]]` + uncreated "red links" + clickable tight `[1][2]` Day Reader citations + live backlinks, and revision history w/ 1-click restore |
| **Phase 4** | Glass-Box RAG Prompt Generator | Fixed bottom-right floating **`Ask`** button opening a modal (accessible from any tab) focused 100% on prompt generation + **Saved Query Presets** (zero chat threads, zero reply paste-back, zero cloud API keys, 100% offline deterministic FTS5 + Entities + Dates); transparent editable **Retrieval Plan** (instant `< 15 ms` deterministic planner); shared prompt UI components (`PromptContextChips`, `PromptPackingBar`, `PromptEvidencePreview`) unified with Wiki Prompt Relay; 1-hop bidirectional journal cross-reference following; toggleable **Stats Snapshot**; **Wiki-First Compression**; wrapping non-overflowing token meter & slim dark-green textarea scrollbars; collapsible **Retrieved Evidence Preview** with 1-click Exclude & Full Day pins *(Ollama query expansion & semantic vector embeddings removed in migration `006_remove_semantic_and_ollama`; Phase 2 ONNX Run NER preserved)* |
| **Phase 5** | Cloud Auth, Drive App Backup & Android Offline-First PWA | **Part A:** Open Google Sign-In OAuth 2.0 (PKCE S256, `openid email profile drive.appdata`), per-user SQLite tenant pool (`<dataDir>/users/<subHash>/deuxcer.db`) + central `auth.db` (AES-256-GCM tokens, hashed HTTP-only sessions), Google Drive `appDataFolder` backup (`deuxcer-backup.db.gz` + `deuxcer-manifest.json`), manual backup/restore, legacy local DB claim, and Local Folder removal. **Part B:** Universal synchronous `SqlDb` core adapter, browser SQLite-WASM (`@sqlite.org/sqlite-wasm` + `opfs-sahpool`) Web Worker as primary `0 ms` Live engine, offline cold launch auth cache, automatic Last-Write-Wins (LWW) sync with clock-skew normalization & 1-copy rolling safety snapshot (`prev.db` / `deuxcer-backup-prev.db.gz`) + **Recover Previous Snapshot**, online heavy-action bridge (`Run NER`, `Sync Daylio Drive Folder`), installable Android PWA shell (`manifest.webmanifest`, SW precaching app shell/fonts/WASM), header offline/sync status pill, ultra-compact 1-row mobile top bar (`<= 768px`) with Import/Sync surfaced in Account Menu & Settings → Sync & Account, responsive stacked mobile `.dc-alert` boxes (`<= 640px`), and mobile bottom tab bar (`<= 768px`) |
| **Phase 6** | DeuxCer Tasks MVP | Top-level **`Tasks \| Journal`** workspace switcher (defaulting to **`Tasks → Today`** on launch; on mobile `<= 768px`, **`Demo \| Live`** moves into the Account menu popover so **`Tasks \| Journal`** takes its exact top-bar slot with zero added clutter, while the bottom bar swaps between 4 Tasks tabs in P6–7 / 5 in P8 and 5 Journal tabs), native Ultimate Tasks 3.0 core on universal `SqlDb` (`007_tasks_module`, 100% offline `0 ms` in Android PWA OPFS + LWW Drive sync): **`Today`** (`Active \| Done` subtabs, overdue quick-reschedule banner, upcoming Assessment countdown strip), **`Tomorrow`**, **`Upcoming`** (list + Unscheduled section + Project/Priority/Type filters), **`Projects`** (unified `Course`/`Project`/`Area` + Academic Terms w/ 1-click Archive Semester + subtasks inheriting Project + `"No Project"` bucket), circular bottom-right **Quick Capture FAB** (expands & auto-focuses; `do_date` defaults to Today; inline tokens + mobile chips), **Fixed-Schedule Recurrence** w/ immutable `task_completions` log & Undo, and synthetic Student Demo dataset |
| **Phase 7** *(Planned)* | Tasks Power Workflows & Imports | **Calendar view** toggle inside `Upcoming`, toggleable Task-only **Batch Editing** (`Select` mode + sticky action bar across `Today`, `Tomorrow`, `Upcoming`, and inside any `Project`), zero-key **AI Batch Import & Pacing Prompt Relay** (unified raw items + weights box, natural-language pacing, 60–90d calendar anchor, optional existing daily workload snapshot, flat vs. parent-subtask output, day-by-day preview w/ effort bars, `±N` day shift, atomic apply & Undo Last Batch — 100% offline), and online-only **One-Time Notion API Import** (`Tasks [UT]` & `Projects [UT]` via Settings → Tasks) |
| **Phase 8** *(Planned)* | Task Analytics | Dedicated **`Analytics`** tab inside `Tasks` (ported from `Notion Testing`, running 100% offline via universal `SqlDb` in OPFS): Accomplished KPIs (today/week/month, completion rate, daily streaks, median cycle time, on-time rate), Day/Week/Month trend charts stacked by Priority, attribute breakdowns (Project, Priority, Task Type, Cadence, Hierarchy, Due Compliance, Day of Week), and searchable/filterable completed tasks history |

---

## 3. Data Source Specification & Domain Rules

Requirements below are grounded in inspection of the real sample export `daylio_export_2026_12_21.csv` (**513 rows**, **265 unique dates**, spanning 2022 and 2026).

### 3.1 CSV Structure & Ingestion Edge Cases

| Aspect | Observed Reality / Requirement |
| --- | --- |
| **Columns** | `full_date`, `date`, `weekday`, `time`, `mood`, `activities`, `scales`, `note_title`, `note` |
| **Encoding / BOM** | First header carries a UTF-8 BOM (`\uFEFFfull_date`); parser MUST strip leading BOM before header matching |
| **Date & Time Formats** | Sample uses `M/D/YYYY` and 12-hour `h:mm AM/PM`; parser MUST accept both `M/D/YYYY` and `YYYY-MM-DD`, plus 12h and 24h (`HH:mm`) times, normalizing to ISO `YYYY-MM-DD` and ISO-8601 local timestamps |
| **Same-Minute Duplicates** | **56 duplicate `(full_date, time)` pairs** observed (up to 6 entries/day). Incremental upsert MUST use a deterministic, collision-safe content fingerprint (date, time, mood, title, normalized activities/scales/note hash, plus per-minute occurrence index for identical rows)—never keying solely on `(date, time)` |
| **Non-Destructive Upsert** | Re-importing overlapping or newer exports inserts new rows and updates modified Daylio rows without deleting user curations or historical metadata |
| **Historical Variance** | Older entries (e.g., 2022) lack `scales` and often contain plain-text prose instead of HTML lists; parser MUST treat missing fields gracefully |

### 3.2 Pre-Seeded & Configurable Parsing Rules

All mappings below are **pre-seeded** to match the user's Daylio template and **editable in Settings** so future template drift never breaks an import.

- **Mood Mapping (`1–5` scale, 19 pre-seeded moods):**
  - `5`: `rad`
  - `4`: `good`, `successful`, `energetic`, `confident`, `delighted`, `generous`
  - `3`: `meh`, `boring`, `tired`
  - `2`: `bad`, `anxious`, `annoyed`, `tempted`, `sad`, `overwhelmed`, `disappointed`
  - `1`: `awful`, `depressed`
  - **Unmapped mood handling:** Must NOT throw or abort import. Flag unmapped moods in the import summary and Settings with a neutral fallback score (`3`) until explicitly mapped by the user.
- **Main Journal Detection:**
  - Any entry with a non-empty `note_title` (e.g., `🐕‍🦺 Awaw Template`) is flagged `is_main_journal = true`.
  - If a date has no titled entry, the earliest entry of that date becomes main.
  - If a date ever contains multiple titled entries, the earliest titled entry is selected without failing import.
- **HTML Bullet Extraction:**
  - Parse HTML DOM in document order while tracking the active bold (`<b>`) header—handling `<ol>`/`<ul>` wrapped inside nested `<div>` containers (observed in 104 of 204 HTML notes in the sample).
  - Discard empty placeholder list items (e.g., `<li><br></li>`).
  - Pre-seeded header mappings:
    - `Accomplishments for today:` → `accomplishment`
    - `Significant events today:` → `event`
    - `Grateful for:` → `gratitude`
    - `Worries:` → `worry`
    - `Probing thoughts/ideas:` → `main`
    - `Plans for tomorrow:` → `plan_old`
    - `Thoughts:` → `main` *(legacy alias observed in sample)*
  - Plain-text or listless non-empty notes (195 rows in sample) become a single bullet (`main` if main journal, else `extra`).
- **Activities:** Pipe-delimited (` | `), trimmed, stored with entry-level foreign key (`journal_id`). (50 unique activities observed in sample.)
- **Scales:** Pipe-delimited (` | `). Normalize non-breaking spaces (`\u00a0` / `&nbsp;`) and parse `Name: value/max [unit]` (e.g., `Productivity: 4/7 points`). Pre-observed scales: `Productivity`, `Internal Initiative`, `External Treatment`, `Energy`, `Butterflies`. Stored with entry-level foreign key (`journal_id`), numeric `value`, `max`, and optional `unit`.
- **Custom Regex Metrics:** Pre-seeded `meaningfulness` rule matching `([\d.]+)% meaningful` (case-insensitive, numeric `0–100`). Extensible via Settings for future inline metrics.
- **Main Journal Word Count:** For each main journal entry (`is_main_journal = 1`), count whitespace-delimited words across **all extracted bullet content** of that entry (including `accomplishment`, `event`, `gratitude`, `worry`, `main`, and `plan_old`), **excluding boilerplate section headings**. Main journals with `0` words (and all non-main entries) record `null` and are **excluded** from averages, trend points, and correlations.

### 3.3 Mood Aggregation & Activity Offset Rules

All journal entries logged on a date—**including** standalone `X% meaningful` rows recorded with mood `successful` (`4`)—**count** equally toward that day's mood average.

Let $E_d$ be the set of all entries on date $d$, $m_e \in [1, 5]$ be entry $e$'s raw Daylio mood score, $A_e$ be the set of activities tagged on entry $e$, and $\delta_a \in \mathbb{R}$ be the optional manual mood offset configured for activity $a$ (default $\delta_a = 0$):

$$\text{RawDailyMood}(d) = \frac{1}{|E_d|} \sum_{e \in E_d} m_e$$

$$\text{AdjustedEntryMood}(e) = \min\!\Big(5,\; \max\!\big(1,\; m_e + \sum_{a \in A_e} \delta_a\big)\Big)$$

$$\text{AdjustedDailyMood}(d) = \frac{1}{|E_d|} \sum_{e \in E_d} \text{AdjustedEntryMood}(e)$$

- Adjusted entry mood is **strictly clamped** to `[1, 5]` before daily averaging.
- The dashboard provides a global toggle between **Adjusted Mood** and **Raw Daylio Mood**.

---

## 4. Functional Requirements

### 4.1 Phase 1 — Ingestion & Sync

| ID | Requirement |
| --- | --- |
| `FR-ING-01` | **UI CSV Upload:** Users can upload or drag-and-drop a `daylio_export*.csv` file in the web UI for immediate parsing and incremental import. |
| `FR-ING-02` | **Local Folder Sync *(Removed in v1.9)*:** Local folder path configuration and scanning are removed from Settings, Import Modal, backend config, and shared sync sources so DeuxCer deploys cleanly on cloud hosts (e.g., Railway). Historical `'local_folder'` values in migrated `import_runs` rows remain readable for audit history. |
| `FR-ING-03` | **Google Drive Folder URL Sync (Separate from App Backup):** Users can configure a link-shared Google Drive folder URL per user in Settings (persisted in SQLite `app_settings` under `sync.gdrive_folder_url`, keeping OAuth scopes strictly non-sensitive `drive.appdata`); Sync discovers and downloads the newest dated (`YYYY_MM_DD`) CSV export natively in Node.js without Python or `gdown`. |
| `FR-ING-04` | **Non-Destructive Incremental Upsert & Audit Log:** Each sync/import runs inside a SQLite transaction, records an `import_runs` audit entry (source, timestamp, rows added, updated, unchanged, skipped, `UNMAPPED_MOOD` warnings, and deduplicated `UNMAPPED_HEADER` warnings for unrecognized colon-terminated `<b>`/`<strong>` section headers), and preserves all user curations. |
| `FR-ING-05` | **Demo / Sample Mode:** Ships with an isolated, realistic synthetic sample dataset toggleable from the UI (mirroring sibling apps) so layouts and charts can be explored without touching live personal journals. Config, sync source hints, import history, and settings reads (`?mode=demo`) are strictly isolated from the live database. |
| `FR-ING-06` | **In-Place Re-Parse:** When parsing rules (mood mappings, bullet headers, regex metrics) change in Settings, users can trigger a one-click re-parse over stored raw entries without re-uploading CSV files. |

### 4.2 Phase 1 — Settings & Configuration

| ID | Requirement |
| --- | --- |
| `FR-CFG-01` | **Sync & Account Settings:** Configure and test the per-user link-shared Google Drive Daylio CSV folder URL (stored in SQLite `app_settings`), inspect last import status, manage Google Account & Cross-Device App Backup (sync/restore/download/upload), and optionally claim a legacy local DB when running locally. |
| `FR-CFG-02` | **Mood Mapping Editor:** View, add, and edit mood-name-to-score (`1–5`) mappings, with a prominent banner/resolver for any unmapped moods detected during import. |
| `FR-CFG-03` | **Activity Mood Offset Editor:** Searchable list of all known activities allowing manual `+/-` numeric mood offsets (unset defaults to `0`), quick single-row or global reset, and immediate effect on Adjusted Mood calculations. |
| `FR-CFG-04` | **Template & Regex Metric Editor:** Edit bullet section header-to-type mappings and custom regex metric extraction rules (name, pattern, min/max, unit). |
| `FR-CFG-05` | **Safe Public Config State:** Config APIs redact secrets/tokens and sensitive absolute credentials from public responses and error logs, following the pattern established in `Notion Testing` and `Events Tracker`. |

### 4.3 Phase 1 — Overview Dashboard & Statistics

| ID | Requirement |
| --- | --- |
| `FR-STAT-01` | **Sticky Filter Strip:** Single source of truth for shared filters across Overview and Explorer: Date range presets (`7D`, `30D`, `90D`, `1Y`, `All`, `Custom`), trend granularity (`Day` / `Week` / `Month`, hidden on Explorer where it has no effect), **Adjusted vs. Raw Mood** toggle, Mood filter, **multi-select Activity** filter, and unified `Reset` (including Explorer-only filters when on Explorer). |
| `FR-STAT-02` | **KPI Summary Cards:** Total entries & unique days, current & longest logging streak, average mood (with period-over-period delta), average meaningfulness %, **average word count** (with total/max word count subtitle), top mood, and top activity. |
| `FR-STAT-03` | **Multi-Series Trend Chart:** Interactive SVG time-series chart plotting Mood, Meaningfulness %, **`Words`** (auto-scaled overlay pill with exact word count in tooltips), and user-selectable Scale overlays with normalized axes, crosshair hover tooltips, date drill-down, and proportional gap-free sizing on narrow viewports (`.dc-chart-wrap { min-height: 0 }`). |
| `FR-STAT-04` | **Mood Distribution & Temporal Patterns:** Tier (`1–5`) and granular mood label breakdown, GitHub-style calendar heatmap with **`Mood | Meaningful | Words`** toggle, and day-of-week mood/activity profile. |
| `FR-STAT-05` | **Activity Analytics & Mood Lift:** Frequency table and chart showing avg mood when present, **mood lift** (difference vs. entries/days without the activity), configurable minimum-occurrence filter (to suppress noisy 1-off activities), and meaningfulness delta. |
| `FR-STAT-06` | **Scale Analytics & Correlations:** Per-scale trend sparklines, score distributions, and a **Pearson `r` correlation matrix** across Mood, Meaningfulness %, **`Words`**, and all Scales (computed over daily-aligned non-null pairs). |
| `FR-STAT-07` | **Cross-Filtering:** Clicking a mood tier, activity row, calendar cell, or trend point applies or clears the corresponding filter / opens the matching day in the Journal Reader. |
| `FR-STAT-08` | **Carried-Over Explorer Filters on Overview:** Overview supports optional carried-over Explorer filters (`search query`, `bullet types`, `scale range`, and `single date`) applied via **day-level matching** (retaining all entries on every day that has at least one match so daily mood, Meaningfulness %, and Word Count remain intact), displayed as dismissible active-filter chips with a `"Clear all"` button. |
| `FR-STAT-09` | **Journal Cross-Reference Arc Chart (Overview):** Compact full-width interactive Bible-style arc diagram rendered directly below the Calendar Heatmap row on Overview. Visualizes **narrative callbacks only** (`main`, `event`, `gratitude`, `worry`, `extra` — excluding `accomplishment` backlog notes such as `"Finished the Journal of ..."` and same-day self-references). Always spans the full all-time journal timeline (`minDate` → `maxDate`); when an Overview date, mood, activity, or carried-over filter is active, arcs originating from filtered days stay bright while out-of-filter arcs gently dim. Uses a log-scaled distance color spectrum tuned for DeuxCer's dark-green palette, alternating year/month baseline blocks, and hanging inverted word-count bars. Hovering an arc or day spotlights connected arcs and shows a floating tooltip (`sourceDate → targetDate · N days apart` + snippet); clicking an arc pins a compact footer bar with **`Open Source`** and **`Open Target`** buttons; clicking a baseline day bar opens that day in Day Reader. |

### 4.4 Phase 1 — Journal & Bullet Explorer

| ID | Requirement |
| --- | --- |
| `FR-EXP-01` | **Full-Text Search (FTS5):** Fast SQLite FTS5 search across journal notes, titles, and extracted bullets with highlighted matching snippets. Search input placeholder reads `"Search notes & bullets..."` (no `(FTS5 full-text search)` jargon). |
| `FR-EXP-02` | **Faceted Filtering:** Shared Mood, multi-select Activity, and Date Range filters live in the sticky `FilterStrip` (single source of truth); Explorer adds bullet-type (`accomplishment`, `event`, `gratitude`, `worry`, `main`, `plan_old`, `extra`) and scale value range (`min`/`max` cross-validated) facets below it. |
| `FR-EXP-03` | **Day / Entry Reader Panel:** Selecting a date displays all entries for that day chronologically, showing timestamp, raw & adjusted mood badges (with breakdown of active activity offsets), **`X words`** on main journal entry cards, activities, scales, meaningfulness %, and cleanly grouped bullet sections. |
| `FR-EXP-04` | **Safe Content Rendering:** Render structured journal HTML/text strictly via sanitized allowlist parsing or declarative React nodes—never raw `dangerouslySetInnerHTML`. |
| `FR-EXP-05` | **Single-Date Lookup:** Compact single-date picker directly in Explorer's facet row (with quick clear `×` and `"Open Day"` shortcut) filtering Explorer to that exact date; picking a date preset clears it, and picking a single date overrides the preset without crowding the shared Filter Strip. |
| `FR-EXP-06` | **"Analyze in Overview" Carry-Over:** Explicit `"Analyze in Overview"` button in Explorer that carries active Explorer filters (`search`, `bullet types`, `scale range`, `single date`, plus shared mood/activity/range filters) into Overview and switches tabs. Without clicking `"Analyze in Overview"`, Explorer's search/bullet/scale/single-date filters do NOT affect Overview. |
| `FR-EXP-07` | **Inline Journal Date Reference Links (Day Reader & Explorer):** Parses natural-language references to past journals in **Day Reader** (bullets + plain-note fallback) and **Explorer** (ledger snippets) only — including pure parentheticals (`(refer to the Journal of December 18, 2025)`, `(see the Journal of ...)` linking the full `(...)`), mixed parentheticals (`(context; refer to the journal of March 3, 2025)` linking only the reference clause), running prose (`Journal of December 18, 2025`), yearless mentions (inferring the most recent valid calendar date on or before `entryDate`), and two-date phrases (`Journals of <Date1> and <Date2>`). Keeps original phrase text visible (no `[1]` superscript), styles as an inline accent link with dotted underline, reuses `.dc-wiki-cite-tooltip` showing only the ISO date (`YYYY-MM-DD`) on hover/focus, preserves Explorer `<mark className="dc-highlight">` search highlights inside links, stops click propagation from Explorer rows, and jumps directly in Day Reader without a back-history stack. |

### 4.5 Phase 2 — Entities & Life Events

| ID | Requirement |
| --- | --- |
| `FR-ENT-01` | **Local ONNX NER + Alias Dictionary:** Run Named Entity Recognition locally in Node.js via `@huggingface/transformers` (ONNX) plus exact/fuzzy dictionary matching for user-defined aliases; execute asynchronously with job status polling. |
| `FR-ENT-02` | **Entity Curation UI:** Create canonical entities, add/remove aliases, merge duplicate entities (with similarity-first candidate ordering, then alphabetical), re-type using concise single-word UI labels (`PERSON` → `Person`, `ORG` → `Organization`, `LOC` → `Location`, `GPE` → `Geopolitical`, `FAC` → `Venue`, `PRODUCT` → `Product`, `EVENT` → `Event`, `WORK_OF_ART` → `Media`, `NORP` → `Group`), mass-delete low-mention entities (`mentionCount < N`, optional type filter, blocklist-by-default), and ignore/blocklist false positives. |
| `FR-ENT-03` | **Manual Entity Tagging & Non-NER Scan:** Manually attach/detach entities on any journal bullet; trigger a per-entity non-NER **Scan Journals** action that matches the canonical name and all aliases across all bullets using smart-case whole-word rules (`4+` chars case-insensitive, `1–3` chars case-sensitive), persisting exact per-bullet `occurrence_count` directly into `bullet_entity_mentions` (`source = 'dictionary'`) while preserving `manual`/`ner` sources. All curations persist across Daylio re-imports. |
| `FR-ENT-04` | **Entity Analytics:** Searchable directory with occurrence-aware mention counts, first/last seen dates, **daily mention calendar heatmap timeline** (clickable cells open Day Reader), mood & meaningfulness lift vs. baseline, and top co-occurring entities/activities. |
| `FR-ENT-05` | **Mentioning Bullets Drill-Down:** Every entity detail view links back to a paginated chronological list of exact journal bullets mentioning it, with inline smart-case highlighting of the entity/aliases and per-bullet occurrence count badges (`N×`). Clicking a mentioning entry or daily heatmap cell opens the Day Reader Drawer with canonical name and alias mentions highlighted (dismissible badge). |
| `FR-ENT-06` | **Entity Cleanup Prompt Relay:** Support external AI cleanup of extracted entities via a **zero-key copy-paste prompt relay** (no mandatory API keys or in-app cloud runners) without exporting full journals. Locally pre-filter obvious noise (exact case/whitespace variants, weekdays, months, numbers), pre-group look-alike candidates alongside existing canonical entities, include the full `CODE (Label)` reference mapping for all 9 entity types in the generated prompt, and queue unreviewed entities in mention-count priority batches (prioritizing frequent entities and deferring 1-mention noise) with a configurable **Batch Size** (`40` default · `150` · `250` · `1000` · `All`, warning when `> 250` entities may exceed LLM output limits) and a privacy slider (`names + counts only` vs. `1 short context snippet for ambiguous terms`). Validate returned JSON cleanup plans (`merge`, `retype`, `blocklist`, `keep` with `high`/`medium`/`low` confidence) into a confidence-tiered diff preview (one-click bulk approve for collapsed high-confidence changes; expanded review for medium/low-confidence edge cases), apply approved actions transactionally with full batch undo (and anytime manual edits later), and run incrementally on future Daylio syncs to surface only newly discovered unreviewed names. |
| `FR-EVT-01` | **Dual Event Model & Aliases:** Preserve parsed `Significant events today:` bullets as a browsable daily event stream AND support first-class curated **Life Events** (`title`, `start_date`, optional `end_date`, `category`, `summary`, and user-managed **aliases** matching Entity aliases). Life Event aliases are searchable, displayed in the Wiki Infobox, used in `[[Wiki-Link]]` resolution / `[[` autocomplete, and included in Prompt Relay excerpt matching. |
| `FR-EVT-02` | **Promotion & Linking:** One-click promotion of daily event bullets or NER `EVENT` mentions into curated Life Events, with many-to-many links to bullets and entities plus alias management (`add`/`remove`). |
| `FR-EVT-03` | **Event Mood Impact:** Compute average mood, meaningfulness, and scale scores for *before*, *during*, and *after* windows around any Life Event. |
| `FR-EVT-04` | **Timeline Markers:** Overlay curated Life Events as subtle markers/bands on the main Dashboard trend chart. |

### 4.6 Phase 3 — Personal Wiki

| ID | Requirement |
| --- | --- |
| `FR-WIKI-01` | **Opt-In Page Lifecycle & Top-Level `Wiki` Hub:** Zero wiki pages exist by default until explicitly created. Every Entity and Life Event detail pane provides a **`Create Wiki Page`** button (switching to **`Open Wiki Page`** once created). Creating a page immediately mounts its live auto-computed Infobox alongside an empty article body offering two onboarding actions: **`Open Prompt Relay`** and **`Start Writing`**. A top-level **`Wiki`** tab (`Overview \| Explorer \| Entities \| Events \| Wiki`) provides a searchable, filterable hub of **created Entity & Life Event pages only** with target/entity type filters, sort controls, and a **`Has new mentions`** staleness filter. |
| `FR-WIKI-02` | **Split-Anatomy Read View, Adjustable Typography & Info:** Read mode uses a **single-row page header bar** (non-heading breadcrumb title so the article `<h1>` stays the sole primary heading) and a Wikipedia-style article anatomy: (a) **Article Title (`H1`) → Lead Paragraph(s) → Collapsible Table of Contents** (from `H2`/`H3` headings with smooth jump anchors clearing the sticky header) **→ Sections**, with **white `H3` subheadings** and sensible defaults (**justified** alignment with CSS `hyphens: auto`, `14.5px` font size, `1.72` line height, indented paragraphs `On`, and `Comfortable` list item spacing); (b) **adjustable Wiki Typography** inside Settings' **`Wiki`** tab (alongside Global Custom Prompt Instructions): font size (`13–18px`), line height (`1.5–2.0`), text alignment (`Justified`/`Left`), paragraph indent (`On`/`Off`), and list spacing (`Compact`/`Comfortable`/`Relaxed`), with live preview and `Reset Defaults`; (c) declarative React rendering of canonical Markdown (`body_md`, strictly never raw `dangerouslySetInnerHTML`); and (d) a sticky right-rail **Live Infobox** (clearing the sticky header) combining always-fresh auto-computed metrics (no Top Activities block) with a revisable **`Info`** key-value section. Clicking **Revisions** hides the article body and backlinks in the main column and displays the Revisions panel in their place. |
| `FR-WIKI-03` | **TipTap WYSIWYG Rich-Text Editor & `[[` Autocomplete:** Manual editing uses a **TipTap** WYSIWYG editor backed by canonical Markdown (`body_md`) so manual edits, Prompt Relay diffs, links, and revision history share one source of truth. Includes a formatting toolbar (`H2`, `H3`, bold, italic, bullet/numbered lists, blockquote, callout, undo/redo), a **Raw Markdown** source toggle, and a `[[` autocomplete popup searching canonical names and aliases across all Entities and Life Events to insert clean `[[Wiki-Links]]`. |
| `FR-WIKI-04` | **Wiki Prompt Relay (Templates, Custom Instructions, Authentic Tone & Smart Evidence Packing):** Zero-key copy-paste Prompt Relay modal for drafting or updating wiki articles via external web LLMs (or local Ollama). Every prompt enforces a **mandatory Lead Paragraph**, plus a toggle between **`Let AI decide remaining sections`** and **`Select from Template`** (section checkboxes, **draggable + keyboard `←`/`→` heading reordering**, and optional ad-hoc custom heading input) across **5 hardcoded template groups**: (1) **Person** (`PERSON`): *Background & How We Met · Personality · Key Moments & Timeline · Relationship Dynamics · Memorable Quotes / Notes · Open Threads*; (2) **Organization / Group** (`ORG`, `NORP`): *Involvement & Role · Key People · Notable Events & Milestones · Impressions & Takeaways*; (3) **Place / Venue** (`LOC`, `GPE`, `FAC`): *Visits & Routine · Atmosphere & Impressions · People & Activities Here · Notable Memories*; (4) **Product / Media** (`PRODUCT`, `WORK_OF_ART`): *Context & Usage · Impressions & Critique · Impact & Takeaways*; (5) **Event / Life Event** (`EVENT`, Curated Life Events): *Lead-Up & Context · Key Moments · People Involved · Reflections & Aftermath*. Includes a persistent global **Custom Instructions** field (`wiki_custom_prompt_instructions` in `app_settings`) appended to every generated prompt and editable both inside the modal and in Settings' **`Wiki`** tab. **Prompt authoring rules:** keep the compact aggregate context header for AI background context, while strictly forbidding journal tracking meta-stats (average mood, mood lift, meaningfulness %, mention counts, active days) inside the written article prose or `Info`; require plain text only inside **`Info`** (**no `[[Wiki-Links]]`, no Markdown links, and no `[YYYY-MM-DD]` citations**); instruct thorough, Wikipedia-length detail; forbid wrapping `[[Wiki-Links]]` or `[YYYY-MM-DD]` dates in backticks; require **tight post-punctuation date citations with no spaces between consecutive brackets** (e.g., `...sentence.[2024-08-30][2024-09-26]`, never comma-separated or spaced); encourage rich-text features (blockquotes `> ...`, callouts `> [!NOTE] ...`, bold/italic, lists); and explicitly forbid unsupported Markdown features (tables `\| col \|`, raw HTML, footnotes `[^1]`, images). **Evidence packing** pulls from `bullet_entity_mentions` for Entity pages, and from the deduplicated union of `life_event_bullets` plus all bullets recorded during `[start_date .. end_date ?? start_date]` for Curated Life Event pages (including Life Event aliases in excerpt matching). When candidates exceed the cap, selection uses **Chronological Strata + Salience Ranking** (reserving earliest/latest anchors and Life Event-linked bullets first, then scoring per-stratum candidates by `occurrence_count`, high-signal `bullet_type`, and mood/meaningfulness deviation, emitted in chronological order). **Hybrid Excerpting** keeps short structured bullets (`<= 350 chars`) verbatim and trims long `Main Thought` essays to `±1–2` sentence windows around matching mentions (merging overlaps; ` ... ` between disjoint windows), with a toggle to send full bullets. Modal controls expose **Bullet Cap** (`25 / 50 / 100 / All`, **default `All`**), optional **Date Range**, **Focused Excerpts vs. Full Bullets** toggle, **`Full Days`** (`0 / 5 / 10 / 20`, default `10`) + **`Pin Full Date`** overrides, and a **live estimated token meter** (`X of Y mentions · ~N est. tokens`). |
| `FR-WIKI-05` | **Full Draft vs. Incremental Update, Hybrid Two-Part Output & Diff Preview:** Supports both **Full Draft / Rewrite** and **Incremental Update** modes. When new journal mentions arrive after a page's `last_drafted_at`, a **`+N new mentions`** staleness badge appears on the Wiki hub card and page header with a 1-click launch into Incremental Update mode (packing existing `Info`, existing `bodyMd`, and only mentions added since `last_drafted_at`). The AI outputs a **Hybrid Two-Part Format**: a small ` ```json ` array block at the top for **`Info`** (`[{ "label": "...", "value": "..." }]`) followed directly by **raw, unescaped Markdown** for the article body (also accepting legacy `{ "info", "bodyMd" }` JSON objects for compatibility). Validation errors render **inline inside Step 2** right next to `Validate & Preview Diff`. Valid pastes open a combined **Info + Body Diff Preview** before atomically replacing both `Info` and `bodyMd` and snapshotting the prior revision automatically. |
| `FR-WIKI-06` | **`[[Wiki-Links]]`, Self-Links, Red Links, Tight Superscript Date Citations & Backlinks:** `[[Target]]` tokens resolve against canonical names and aliases of both **Entities** and **Life Events** (defensively unwrapping accidental backticked `` `[[Name]]` `` tokens): **`currentTarget` (title/name + aliases) matches first** so self-links render as **bold plain text** without brackets and never create self-backlinks; on collisions between an Entity and a Life Event on another page, resolution prefers whichever already has a Wiki page (or the curated Life Event over an uncreated same-named `EVENT` entity). Targets with an existing wiki page render as **active wiki links** navigating directly to that Wiki page; targets without a wiki page yet render distinctly as **uncreated "red links"** navigating directly to that Entity or Life Event's detail pane. Inline `[YYYY-MM-DD]` date citations (defensively unwrapping backticked dates `` `[2026-11-04]` ``, splitting comma-separated brackets, and trimming whitespace between adjacent citations) render as **tight Wikipedia-style superscript numbers** (`[1][2]`, **no spaces between adjacent citations**), **unique per distinct date** in order of first appearance, with a **styled instant hover tooltip** showing the date and click opening the **Day Reader Drawer** (no References section). Outgoing links are materialized on save (`wiki_links`) to power a live **Backlinks** section at the bottom of every target Wiki page. |
| `FR-WIKI-07` | **Revision History & 1-Click Restore:** Every save (`manual`, `prompt_relay`, or `restore`) persists a timestamped snapshot (`body_md`, `custom_facts_json`, `source`, `summary`) in `wiki_revisions`. Users can inspect timestamped diffs against the current version and restore any prior revision in one click without losing history. Deleting a Wiki page deletes only the wiki article, revisions, and link edges—never the underlying Entity or Life Event. |

### 4.7 Phase 4 — Glass-Box RAG Prompt Generator

| ID | Requirement |
| --- | --- |
| `FR-RAG-01` | **Floating `Ask` Button, Modal & Saved Query Presets (Zero Chat Bloat):** Provides a fixed (`position: fixed`) floating **`Ask`** button anchored to the bottom-right corner of the screen—accessible from any tab without crowding the top header—that opens the Glass-Box RAG Prompt Generator modal. Focused 100% on generating clean, copy-ready RAG prompts for any external AI tool, with lightweight **Saved Query Presets** (bookmarked question + editable filter/plan defaults). Explicitly omits saved conversation threads, AI reply paste-back, and cloud API key management. |
| `FR-RAG-02` | **Transparent, Editable Query Planner:** Typing a question in a multi-line auto-resizing `<textarea>` (with slim dark-green scrollbar & transparent resize corner; `Shift+Enter` newline, `Enter` to plan) runs an instant deterministic planner (`< 15 ms`, zero extra models) that populates a visible, fully editable **Retrieval Plan** via shared `PromptContextChips`: (a) **Keywords** (meaningful terms & quoted phrases, stopwords stripped) for FTS5; (b) **Entities, Life Events & Wiki Pages** (smart-case canonical & alias matching, auto-attaching existing Wiki pages and auto-proposing a matched Life Event's date span); and (c) **Dates / Date Ranges** (natural-language parsing such as `"December 2025"`, `"2024"`, `"last 30 days"`, `"since Sep 2025"`, and ISO dates). Mood and bullet-type filters are intentionally omitted. Users can freely add or remove any chip. |
| `FR-RAG-03` | **100% Offline Deterministic Retrieval (`006_remove_semantic_and_ollama`):** Optional Ollama query expansion, semantic vector embeddings (`rag_embeddings`), `rag_embed` background jobs, and the Settings `RAG & AI` tab were removed in migration `006_remove_semantic_and_ollama` (Phase 2 ONNX `Run NER` remains intact). Retrieval runs 100% locally and offline using SQLite FTS5 + Entities/Aliases + Life Events + Dates + 1-hop cross-references + Wiki-First compression. |
| `FR-RAG-04` | **1-Hop Cross-Reference Following, Stats Snapshot, Wiki-First Compression & Conversational Guidelines:** Provides three context toggles/behaviors: (a) **`Include referenced journals (1-hop)`** checkbox reusing `shared/journalDateRefs.ts` to bidirectionally pull both outgoing `(refer to the Journal of ...)` targets and incoming backlinks touching retrieved days/ranges (safely capped and tagged `[Ref from/to YYYY-MM-DD]`); (b) **`Include Stats Snapshot`** toggle injecting a compact aggregate stats header (avg mood, meaningfulness %, word count, scale averages, and top activity lifts for the active scope) so external LLMs answer quantitative questions accurately; and (c) **Wiki-First Compression**, including selected Wiki pages as compressed long-term memory alongside only the highest-signal or post-wiki raw journal bullets. Generated prompts include explicit **Answering Guidelines** instructing external AIs to be genuine and conversational (talking directly to the author), treat stats/meta-info as background evidence only, use clear simple human vocabulary, limit inline date citations, stay strictly grounded, and avoid rigid templated structures on follow-up questions. |
| `FR-RAG-05` | **Unified Shared Packing Controls & Wrapping Token Meter:** Both Ask Your Journals and Wiki Prompt Relay share `PromptContextChips`, `PromptPackingBar` (always expanded with emerald `is-accent` active pills: **Bullet Cap** `25 / 50 / 100 / All` default **`All`**, **Focused Excerpts vs. Full Bullets**, **Full Days** `0 / 5 / 10 / 20` default `10` + **Pin Full Date**, wrapping non-overflowing live token meter), and `PromptEvidencePreview`. Wiki Prompt Relay additionally gains optional extra keywords, entities, life events, reference Wiki pages, date ranges, 1-hop cross-refs, and excluded bullets. |
| `FR-RAG-06` | **Collapsible "Retrieved Evidence Preview":** Shared across Ask Your Journals and Wiki Prompt Relay between the packing bar and Copy Prompt box, listing each matched day/bullet with match-reason badges (`Keyword` / `Entity` / `Life Event` / `Cross-Ref`), clickable dates opening the **Day Reader Drawer**, and 1-click **Exclude (`×`)** or **Full Day** pin actions before copying. |

### 4.8 Phase 5 — Google Authentication, Per-User Isolation & Drive App Backup (`v1.9`)

| ID | Requirement |
| --- | --- |
| `FR-AUTH-01` | **Open Google Sign-In OAuth 2.0 (Live Gated, Demo Public):** Live mode (`/api/deuxcer/*` when `mode=live`) requires an authenticated Google session (`401 AUTH_REQUIRED` when unauthenticated), open to any Google account with no email allowlist. Demo mode (`?mode=demo`) remains public and strictly read-only. OAuth uses Authorization Code + PKCE S256 + single-use `oauth_states` and requests only `openid email profile https://www.googleapis.com/auth/drive.appdata`. |
| `FR-AUTH-02` | **Per-User Tenant Isolation & Encrypted Token Storage:** Each authenticated Google `sub` owns an isolated SQLite database at `<dataDir>/users/<sha256(sub).slice(0,32)>/deuxcer.db` managed via an LRU `UserDbManager` pool with per-user `AsyncJobRunner` and exclusive DB lock/swap. Central `<dataDir>/auth.db` stores `users`, SHA-256 hashed HTTP-only sessions (`SameSite=Lax`, `Secure` over HTTPS), `oauth_states`, AES-256-GCM encrypted Google refresh/access tokens, and `user_sync_state`. |
| `FR-AUTH-03` | **Google Drive `appDataFolder` Cross-Device Backup & Conflict Resolution:** Stores compressed atomic SQLite snapshots (`deuxcer-backup.db.gz`, created via `VACUUM INTO` after stripping transient `background_jobs`) alongside `deuxcer-manifest.json` (`revision`, `sha256`, `entryCount`, `updatedAt`, `schemaVersion`) in the user's hidden Google Drive `appDataFolder`. Automatically pulls newer cloud backups on sign-in, schedules a ~15s debounced auto-backup after every Live mutation and background job completion, detects concurrent divergence via optimistic revision checks, and surfaces a non-destructive conflict prompt (`Use Cloud Backup`, `Overwrite Cloud with Local`, or `Download Local Copy`). |
| `FR-AUTH-04` | **Manual Backup/Restore & Legacy Local DB Migration:** Settings → **Sync & Account** provides manual `Backup Now`, `Restore from Cloud`, `Download Backup (.db.gz)`, and `Restore from File (.db / .db.gz)` (strictly validating SQLite header, DeuxCer schema, and `PRAGMA integrity_check` before atomic swap). When running locally with an existing legacy `data/deuxcer.db`, signed-in users see a one-click **"Import existing local DB"** migration CTA that copies the legacy DB into their tenant slot (leaving the legacy file untouched) and migrates any saved `gdriveFolderUrl` from `.deuxcer.local.json`. |
| `FR-AUTH-05` | **Signed-Out Landing UX & Account Popover:** Signed-out visitors automatically load **Demo Mode** so they can explore DeuxCer immediately. Clicking **Live** or **Sign in with Google** opens `SignInModal` / triggers OAuth. When signed in, the header displays an **Account & Cloud Sync** trigger with sync status indicator, manual backup/pull actions, Settings shortcut, and Sign Out. |
| `FR-AUTH-06` | **Railway & Reverse-Proxy Readiness:** Express enables `trust proxy`, binds `0.0.0.0` on Railway, exposes `authMode` / `googleOAuthConfigured` on `/api/health`, and supports configurable `DEUXCER_DATA_DIR`, `PUBLIC_BASE_URL`, `SESSION_SECRET`, and `TOKEN_ENCRYPTION_KEY`. |

### 4.9 Phase 5 Part B — Android Offline-First Installable PWA & SQLite-WASM Engine (`v2.0`)

| ID | Requirement |
| --- | --- |
| `FR-PWA-01` | **Universal SQLite Core Adapter:** Thin synchronous `SqlDb` interface (`shared/sqlDb.ts`), pure synchronous SHA-256/UUID helpers (`shared/cryptoUtils.ts`), and runtime-agnostic error helpers (`shared/errors.ts`) let all core analytics, repository, ingestion, wiki, and RAG modules run identically on Node `DatabaseSync` and browser SQLite-WASM without `node:*` imports. |
| `FR-PWA-02` | **Local-First SQLite-WASM Web Worker & OPFS (`opfs-sahpool`):** Primary Live engine runs `@sqlite.org/sqlite-wasm` (with FTS5) inside a dedicated ES Web Worker persisted in OPFS via `opfs-sahpool` (no `SharedArrayBuffer` / COOP-COEP headers required) and requests `navigator.storage.persist()` on first Live boot. Gracefully falls back to Part A server mode if OPFS is unavailable. |
| `FR-PWA-03` | **Offline vs. Online-Only Feature Gate:** Overview, Explorer FTS5, Day Reader, manual Daylio `.csv` import, Entities CRUD/`Scan Journals`/Cleanup Relay, Life Events, Wiki read/edit/revisions/Relay, Glass-Box RAG over synced vectors, Settings, and manual `.db`/`.db.gz` export/restore run 100% offline at `0 ms` latency. Online-only controls (Google Sign-In/Reconnect, Drive App Backup sync, Daylio Drive folder fetch, Neural NER ONNX, Semantic Embedding Re-Indexing ONNX, remote Ollama) disable cleanly with clear offline indicators. |
| `FR-PWA-04` | **Offline Cold Launch Auth Cache:** Persists a lightweight auth & sync profile alongside OPFS so Airplane Mode launches boot directly into Live Mode. On reconnect, quietly re-validates `/api/auth/me` and preserves all offline OPFS edits safely if the session expired until the user signs back in; explicit Sign Out wipes OPFS for strict multi-account isolation. |
| `FR-PWA-05` | **Last-Write-Wins (LWW) Sync & 1-Copy Rolling Safety Net:** Auto-syncs on browser `online`, `visibilitychange`, and ~15s idle after local writes. Compares clock-skew-normalized `localUpdatedAt` vs. `remoteUpdatedAt` (`shared/lwwSync.ts`) when diverged, applying LWW automatically without blocking conflict modals, quietly saving a 1-copy rolling previous snapshot (`prev.db` in OPFS / `deuxcer-backup-prev.db.gz` in Drive), showing a non-blocking `"Synced — newer copy applied"` toast, and exposing **Recover Previous Snapshot** in Settings → **Sync & Account**. |
| `FR-PWA-06` | **Online Heavy-Action Bridge:** Clicking `Run NER`, `Re-index Embeddings`, or `Sync Daylio Drive Folder` online flushes pending OPFS changes to Railway (`POST /api/deuxcer/cloud-sync/snapshot`), runs the server job/fetch, and pulls the updated `.db.gz` snapshot back into OPFS on completion. |
| `FR-PWA-07` | **Installable Android PWA Shell & Mobile Bottom Navigation:** Provides `manifest.webmanifest` (`display: "standalone"`, `#0b120e` theme/background, maskable dark-emerald icons), Service Worker (`public/sw.js`) precaching the complete app shell, IBM Plex fonts, and `sqlite3.wasm` binary via build-time `precache-manifest.json`, a compact mobile top bar (`<= 768px` hiding verbose subtitle behind a status dot, tightening spacing/buttons, collapsing secondary button text at `<= 480px`), a mobile bottom tab bar (`<= 768px`) with safe-area inset padding and elevated `Ask` FAB clearance, and a header offline/sync status pill (`Offline · N unsynced edits` → `Syncing…` → `Cloud Synced`). |

### 4.10 Phase 6 — DeuxCer Tasks MVP (`v2.1`, Implemented)

| ID | Requirement |
| --- | --- |
| `FR-TASK-01` | **Top-Level Workspace Switcher & Default Launch Screen:** Adds a compact **`Tasks \| Journal`** workspace switcher in `HeaderBar`. Opening DeuxCer defaults to **`Tasks → Today`** (while preserving URL deep-links such as `?workspace=journal` or `?mode=demo`). On desktop (`> 768px`), both **`Tasks \| Journal`** and **`Demo \| Live`** stay in the top bar. On mobile (`<= 768px`), **`Demo \| Live`** moves into the Account menu popover (and Settings) for signed-in users so **`Tasks \| Journal`** takes its exact top-bar slot with zero added controls (signed-out mobile visitors auto-land in Demo Mode with an amber status dot and enter Live via `Sign in`), and toggling workspaces swaps the bottom tab bar cleanly (`Today / Tomorrow / Upcoming / Projects` in Phases 6–7, adding `Analytics` as the 5th tab in Phase 8, vs. `Overview / Explorer / Entities / Events / Wiki`). The **`Journal`** workspace remains completely free of task UI or Quick Capture chrome. |
| `FR-TASK-02` | **Unified Projects, Academic Terms & Task Hierarchy (`007_tasks_module` + `007b_task_project_emoji`):** Models `task_terms` (academic semesters/terms with `name`, `start_date`, `end_date`, `is_archived`), unified `task_projects` (optional `term_id`, `status`: `'planned' \| 'doing' \| 'ongoing' \| 'on_hold' \| 'done' \| 'archived'`, `code`, `color_hex`, `emoji`, `notes`; DB `kind` column retained defaulted to `'project'` for backward compatibility while **removed from UI** so everything is simply a **Project**), and `tasks` (`title`, `status`: `'todo' \| 'doing' \| 'waiting' \| 'done'`, `priority`: `'urgent' \| 'high' \| 'medium' \| 'low' \| 'none'`, `project_id`, `parent_task_id`, `do_date`, `due_date`, `task_type`: `'general' \| 'assessment' \| 'study' \| 'chore'`, `effort_minutes`, `description` Markdown, explicit `completed_at`). Sub-tasks automatically inherit their parent's `project_id` when none is set. Supports 1-click **Archive Semester** by term and custom project emoji prepended before project code/name across cards, headers, dropdowns, and task rows. Explicitly excludes `smart_list` and `energy_level`. |
| `FR-TASK-03` | **List-First Core Task Views (`Today`, `Tomorrow`, `Upcoming`, `Projects`) & `/unslop` UI:** (a) **`Today`** unifies Active and Done into a single page with separate sections (`Overdue` with compact right-aligned `Move to Today` button on mobile/desktop, `Scheduled for today`, and `Completed today` — no `Active \| Done` subtab). Completed items display **without strikethrough**, and clicking a Done task's green checkbox restores it to Active immediately. Includes the compact upcoming **`Assessment` countdown strip**; (b) **`Tomorrow`** lists tasks scheduled or due tomorrow (task-row `Today`/`Tmr`, `Edit`, and inline quick-edit bar removed); (c) **`Upcoming`** provides a chronological list of future tasks plus a collapsible **Unscheduled** section, filterable by Project, Priority, Task Type, and search query; (d) **`Projects`** groups Projects by Term plus ungrouped Projects and a `"No Project"` bucket with live progress rollups, emoji picker next to color swatches, clear mobile section dividers, and Notion-style **auto-save** on editing existing Tasks, Projects, and Academic Terms (zero `"Save Changes"` / `"Save Term"` buttons; `"Create"` kept only for brand-new Projects/Terms). Across all views, task rows use quiet inline metadata (no high-contrast bordered pills), coloured priority asterisks (`*`–`****`), sentence-case headings, wider `Do`/`Due` spacing, clickable `Do`/`Due` **inline floating calendar popover** (`TaskDatePopover`) on both main tasks and subtasks, and **subtasks expanded by default** (deduplicated when their parent is already visible in the same date view). |
| `FR-TASK-04` | **Quick Capture FAB, Two-Way Sync, Upward Autocomplete & Contextual `+ Add Task` Triggers:** Renders a circular **`+`** floating action button pinned at the bottom-right in the **`Tasks`** workspace only (with bottom scroll clearance so it never overlaps the last row). Also places contextual **`+ Add Task`** buttons across `Today`, `Tomorrow`, `Upcoming`, `Unscheduled`, `Projects`, expanded Subtasks, and the Task Detail Drawer (centered action button when empty, low-contrast wide bottom button when populated) that open Quick Capture pre-filled with contextual tokens (`@Project`, `do:tom`, `do:none`, `sub:"Parent"`) and place the cursor **right before** the first pre-filled token. Quick Capture keeps a single-row toolbar (`Date ▾` unifying Today/Tomorrow/Unscheduled/calendar, `Project ▾`, `Parent ▾`, `Priority ▾`, `General ▾` default Type, `Effort ▾`) with **true two-way sync** to `rawText`. Parses inline tokens including `do:tom`/`due:tom`, numeric dates (`do:1/8`, `due:1/8`, `due:1/8/2027`), `@Project`, `!priority`, `#type`, `~effort`, `sub:"Parent"`, and `every ...`, with **upward floating autocomplete** (`position: absolute`, zero layout shift) for `@`, `!`, `#`, `~`, and `sub:`. |
| `FR-TASK-05` | **Fixed-Schedule Recurrence & Completion Log:** Supports fixed-schedule recurrence (`recur_interval`, `recur_unit`: `'day' \| 'week' \| 'month' \| 'year'`, `recur_days_json` for specific weekdays). Checking off any task records an immutable entry in `task_completions` (`task_id`, `completed_at`, `completed_date`, `was_overdue`, `snapshot_project_id`, `snapshot_priority`, `snapshot_task_type`, `snapshot_is_recurring`, `snapshot_is_subtask`) and displays it under `Today → Done`. For recurring tasks, checking off automatically rolls `do_date` (and `due_date` preserving lead-time offset) forward to the next fixed-schedule occurrence with an instant **Undo** toast. |
| `FR-TASK-06` | **Synthetic Student Demo Mode Dataset:** `sampleData.ts` seeds realistic read-only Demo terms, courses, personal projects, overdue/today/tomorrow/upcoming/unscheduled tasks, subtasks, recurring habits, and historical `task_completions` so all Tasks views can be explored safely in `mode=demo`. |
| `FR-TASK-07` | **100% Offline-First Universal `SqlDb` Operation (Phase 5B Parity):** Every Phase 6 task/project/term CRUD operation, Quick Capture parser, fixed-schedule recurrence roll-forward, completion logging, and Undo runs synchronously against `shared/sqlDb.ts` (zero `node:*` imports) inside the browser SQLite-WASM (`opfs-sahpool`) Web Worker at `0 ms` latency in Airplane Mode, persisting to OPFS and auto-syncing cross-device via Phase 5B's LWW Google Drive `appDataFolder` sync on reconnect. |

### 4.11 Phase 7 — Tasks Power Workflows & Imports (`v2.1`, Planned)

| ID | Requirement |
| --- | --- |
| `FR-TASK2-01` | **Calendar View Toggle in `Upcoming`:** Adds a clean **List \| Calendar** switcher inside `Tasks → Upcoming` displaying a responsive Month (and mobile Week/Agenda) calendar grid plotting tasks by `do_date` / `due_date` with distinct assessment/overdue indicators, clicking a day to inspect/filter tasks, and quick date rescheduling. |
| `FR-TASK2-02` | **Toggleable Task-Only Batch Editing (`Select` Mode):** Adds a simple **`Select`** toggle button across **`Today`**, **`Tomorrow`**, **`Upcoming`**, and inside any **`Project`**'s task list (skipping bulk editing of Projects themselves). Entering Select mode displays per-task checkboxes, **Select All** (plus desktop `Shift+Click` range select), and a compact sticky bottom action bar supporting: **Complete**, **Reschedule Do/Due Date** (Today / Tomorrow / custom date / Clear), **Change Project**, **Change Priority**, and **Delete** (with inline confirmation). |
| `FR-TASK2-03` | **AI Batch Import & Pacing Prompt Relay (`task_import_batches`):** Zero-key copy-paste relay modeled after Entity Cleanup Relay. Accepts: (a) a single unified textarea for messy raw items + optional weights (YouTube playlist durations, textbook chapters/pages, syllabus items); (b) a natural-language pacing box (e.g., *"~1h Tue/Thu, 2h Wed/Fri; skip Sundays"*); (c) optional Target Project/Course, Start Date, Hard Deadline, Default Task Type, output mode (**Flat tasks in Project** or **Subtasks under one Parent Task**), and an optional toggle to **include existing daily scheduled workload** (scheduled minutes & assessments per day). Generates a copy-ready prompt injecting a 60–90 day `Date → Weekday` calendar reference table and strict JSON output schema (excluding `smart_list` and `energy_level`). Pasting AI JSON (tolerating code fences) renders an interactive **Day-by-Day Schedule Preview** with daily effort bars, per-item checkboxes, global `±N` day date-shift controls, atomic transactional import, and 1-click **Undo Last Batch**. |
| `FR-TASK2-04` | **One-Time Notion API Import (Settings → Tasks):** Adds a one-time migration panel inside Settings → **Tasks** reusing `Notion Testing`'s discovery and parser logic for `"Ultimate Tasks 3.0"` (`Tasks [UT]` & `Projects [UT]`). Users paste a Notion integration token (optionally root/DB IDs), preview discovered project/task/completion counts, and import idempotently into SQLite (preserving project relations, subtask hierarchy, fixed recurrence, explicit completion dates, and mapping statuses/priorities cleanly) without permanently storing the Notion token. |
| `FR-TASK2-05` | **Offline-First Execution & Online-Only Notion Bridge (Phase 5B Parity):** Calendar view, Batch Editing, and the entire AI Batch Import & Pacing Prompt Relay (prompt generation, JSON validation, schedule preview, atomic apply, and Undo Last Batch) run 100% offline at `0 ms` latency via universal `SqlDb` in browser SQLite-WASM OPFS and auto-sync via LWW on reconnect. **One-Time Notion API Import** is cleanly gated as an online-only action (disabled with clear offline indicator when disconnected) and uses Phase 5B's online heavy-action bridge (flush OPFS → server Notion fetch & idempotent upsert → pull updated `.db.gz` into OPFS). |

### 4.12 Phase 8 — Task Analytics (`v2.1`, Planned)

| ID | Requirement |
| --- | --- |
| `FR-TSTAT-01` | **Dedicated `Analytics` Tab & Filter Strip:** Adds the 5th tab (**`Analytics`**) inside the `Tasks` workspace with shared analytics filters: date range presets (`7D`, `30D`, `90D`, `1Y`, `All`, `Custom`), granularity (`Day`, `Week`, `Month`), Project/Course, Priority, Task Type (`General`, `Assessment`, `Study`, `Chore`), Cadence/Hierarchy (`All`, `Top-Level`, `Subtask`, `Recurring`), and search query. |
| `FR-TSTAT-02` | **Accomplished Tasks KPI Strip:** Computes global & filtered metrics over `tasks` and `task_completions`: Total Accomplished, Completion Rate %, Completed Today / This Week / This Month, Current & Best Daily Completion Streaks, Average per Active Day, Median Cycle Time (days from creation to completion), and On-Time vs. Overdue Rate % (for tasks with `due_date`). |
| `FR-TSTAT-03` | **Completion Trend Chart & Attribute Breakdowns:** Renders a responsive SVG **Completion Trend Chart** (Day/Week/Month contiguous buckets stacked by Priority with hover/keyboard crosshair tooltip) alongside interactive **Attribute Breakdowns** (click to cross-filter): by Project/Course, Priority, Task Type, Cadence (One-Off vs. Recurring), Hierarchy (Top-Level vs. Sub-Task), Due-Date Compliance (On-Time / Overdue / No Due Date), and Day of Week (Mon–Sun). *(Excludes `Smart List` and `Assignee` breakdowns.)* |
| `FR-TSTAT-04` | **Searchable Completed Tasks Ledger:** Paginated, sortable table of accomplished tasks/completion entries showing Title, Project/Course, Priority, Task Type, Completed Date, Due Compliance badge, Cycle Time, and Recurrence badge, with click-to-inspect details. |
| `FR-TSTAT-05` | **100% Offline-First Analytics Computation (Phase 5B Parity):** The entire Phase 8 task analytics aggregator runs synchronously against `shared/sqlDb.ts` inside the browser SQLite-WASM (`opfs-sahpool`) Web Worker with zero server round-trips (`0 ms` offline latency in Airplane Mode), matching Demo and Live parity across desktop and Android PWA. |

---

## 5. Non-Functional Requirements & Super-App Integration

### 5.1 Architecture & Data Flow

```mermaid
flowchart LR
  subgraph Sources["Data Sources"]
    CSV["UI CSV Upload"]
    GDrive["Google Drive Folder URL (Daylio CSV)"]
    AppBackup["Google Drive appDataFolder (Per-User Backup)"]
    Demo["Sample Demo Dataset"]
  end

  subgraph Core["DeuxCer Backend (Node.js / Express 5)"]
    Auth["Google OAuth 2.0 + auth.db"]
    Ingest["Resilient Parser & Upsert"]
    DB[("Per-User SQLite Pool (WAL + FTS5)")]
    Sync["Drive App Backup SyncManager"]
    API["/api/auth/* & /api/deuxcer/*"]
    Jobs["Per-User Async Local ONNX Jobs"]
  end

  subgraph UI["React 19 + Vite UI (dc- prefix · Offline-First SQLite-WASM OPFS)"]
    P1["Journal Workspace (Phases 1–4): Overview, Explorer, Entities, Events, Wiki, Ask FAB"]
    P5["Phase 5: Sign-In, Account Menu, LWW Sync & Mobile Bottom Nav"]
    P6["Tasks Workspace (Phases 6–8): Today, Tomorrow, Upcoming/Calendar, Projects, Analytics, Quick Capture FAB"]
  end

  CSV --> Ingest
  GDrive --> Ingest
  Demo --> API
  Auth --> API
  Ingest --> DB
  DB <--> Sync
  Sync <--> AppBackup
  DB --> API
  DB <--> Jobs
  API --> P1
  API --> P5
  API --> P6
```

### 5.2 Stack, Ports & Integration Standards

| Attribute | Specification |
| --- | --- |
| **Runtime & Stack** | Node.js `>=20`, TypeScript, React 19, Vite 8, Express 5, `node:sqlite` (WAL mode, `PRAGMA foreign_keys = ON`, versioned migrations), Vitest + Playwright |
| **Module Isolation** | Folder: `deuxcer/` · Vite dev port: `5175` · Express port: `3458` · API mount: `/api/deuxcer/*` + `/api/health` · CSS class prefix: `dc-` |
| **Visual Identity** | **Modernistic techno dark green** palette matching Daylio's dark-green aesthetic (deep pine-obsidian dark surfaces, crisp emerald/mint techno accents, sharp hairline borders) |
| **Shared Design Grammar** | IBM Plex Sans + IBM Plex Mono (`tabular-nums`), nested radii (`4 / 8 / 12 / 16px`), signature `brand-notch` icon mark, `prefers-reduced-motion`, full keyboard focus visibility |
| **Privacy & Security** | Per-user isolated SQLite databases (`<dataDir>/users/<subHash>/deuxcer.db`, gitignored) backed up only to each user's private Google Drive `appDataFolder`; AES-256-GCM encrypted OAuth tokens at rest; SHA-256 hashed HTTP-only session cookies; strict HTML sanitization; secret/token redaction in logs & public config endpoints |
| **Performance** | Incremental import of `1,000+` rows `< 2s`; dashboard/filter API queries `< 150ms`; FTS5 search `< 100ms`; transactional writes; non-blocking async jobs for NER & embeddings |
| **Accessibility & Responsiveness** | Responsive analytical layout from desktop down to tablet (`768px`) and smartphone (`390px`) with a thumb-friendly mobile bottom tab bar (`<= 768px`), safe-area insets, and elevated `Ask` FAB clearance; WCAG AA contrast on dark-green surfaces (`--dc-text-muted: #8ca69a`, capped correlation alpha); shared `useModalFocusTrap` hook across all dialogs/drawers (initial focus, Tab trap, top-layer Escape, return focus); inline confirmation banners for destructive mutations; keyboard-accessible charts, tables, and tablists; semantic HTML, ARIA labels, and accessible SVG chart summaries |

---

## 6. Out of Scope

- Native daily journal authoring/editing replacing Daylio (DeuxCer is companion-first).
- Native mobile apps, shared/collaborative workspaces, or local filesystem folder sync (removed in `v1.9`).
- **Deferred / Excluded from Phase 4 (Glass-Box RAG Prompt Generator):**
  - Saved chat conversation threads (`rag_conversations` / `rag_messages`) and AI reply paste-back.
  - Cloud LLM API key management or in-app cloud answer synthesis.
  - External vector databases (all optional embeddings live locally as `Float32Array` BLOBs in SQLite).
- **Deferred from Phase 3 (Personal Wiki):**
  - Standalone non-entity concept wiki pages (Phase 3 pages strictly attach to an Entity or Life Event).
  - Per-page custom prompt instruction overrides (Phase 3 uses a single global persistent Custom Instructions setting).
  - Obsidian `.zip` or bulk Markdown vault export.
- **Explicitly Excluded from Phases 6–8 (DeuxCer Tasks):**
  - `smart_list` and `energy_level` fields, filters, tokens, and analytics breakdowns.
  - Kanban board layout, Grade Weight %, Groupwork Waiting-On / Assignee fields, and reusable Subtask Templates.
  - Bulk editing of Projects themselves (Batch Editing is strictly Task-only across Today, Tomorrow, Upcoming, and inside a Project's task list).
  - Ongoing two-way Notion sync (migration is strictly a one-time Notion API import).
  - Android home-screen widgets / PWA shortcuts / Share Target (scrapped for now).
  - Cross-links between Journals/Entities/Wiki/RAG and Tasks (deferred until requested later).
  - **Time Tracking** (deferred to a future Phase 9; note: an always-on-top Windows floating timer is confirmed feasible in desktop Chrome/Edge via the Document Picture-in-Picture API).

---

## 7. Implementation & Audit Status (Phases 1–5 Reconciled)

All five phases (`FR-ING-01..06`, `FR-CFG-01..05`, `FR-STAT-01..09`, `FR-EXP-01..07`, `FR-ENT-01..06`, `FR-EVT-01..04`, `FR-WIKI-01..07`, `FR-RAG-01..06`, `FR-AUTH-01..06`, and `FR-PWA-01..07`) are **implemented, audited, and reconciled** as of `v2.0`:

- [x] **Phase 1 / 1.1 — Core Analytics & Explorer:** Unified `FilterStrip` (multi-select Activities, `Day/Wk/Mo` hidden on Explorer), `UNMAPPED_HEADER` import warning, strict Demo Mode isolation (`/config`, `/imports/history`, `/settings/*`), Pearson `r` correlation matrix.
- [x] **Phase 2 — Entities & Life Events:** Zero-key copy-paste Cleanup Relay, inline confirmation banners for Delete/Blocklist/Merge/Mass Delete, daily mention heatmap w/ keyboard focus & legend.
- [x] **Phase 3 — Personal Wiki:** Default `Bullet Cap = All`, `"Personality"` Person heading, draggable + keyboard `←`/`→` heading reordering, `Full Days` + `Pin Full Date`, plain-text `Info` rule, `hyphens: auto` on justified text, caret-anchored `[[` autocomplete, dirty-state protection.
- [x] **Phase 4 — Glass-Box RAG Prompt Generator:** Floating bottom-right `Ask` button & modal, `moodFilter`/`bulletTypes` cleanly removed from Retrieval Plan & presets, `local-hash-v1` offline fallback embedder, 6-bullet conversational Answering Guidelines, default `Bullet Cap = All`, always-expanded emerald `is-accent` packing pills.
- [x] **Shared Accessibility & Contrast:** `useModalFocusTrap` across all dialogs/drawers, WCAG AA contrast (`--dc-text-muted: #8ca69a`, muted `.dc-btn-primary:disabled`), and dynamic `--dc-topbar-height` sticky header clearance.
- [x] **Phase 5 Part A — Google OAuth, Per-User Isolation & Drive `appDataFolder` Sync:** Open Google Sign-In (`openid email profile drive.appdata`), per-user SQLite LRU pool + `auth.db` (AES-256-GCM tokens, hashed HTTP-only sessions), `appDataFolder` gzip backup + manifest with auto-pull, 15s debounced auto-backup, conflict resolution, manual `.db`/`.db.gz` upload/download, one-click legacy local DB migration, signed-out auto-Demo UX, and Local Folder removal.
- [x] **Phase 5 Part B — Android Offline-First PWA & Local-First SQLite-WASM:** Universal `SqlDb` + SHA-256/UUID core, `@sqlite.org/sqlite-wasm` (`opfs-sahpool`) Web Worker with `navigator.storage.persist()`, offline cold-launch auth cache, clock-skew-normalized LWW auto-sync with 1-copy rolling safety snapshot (`prev.db` / `deuxcer-backup-prev.db.gz`) & **Recover Previous Snapshot**, online heavy-action bridge, installable `manifest.webmanifest` + Service Worker precaching app shell/fonts/WASM, offline/sync header status pill, online-only feature gating, and mobile bottom tab bar (`<= 768px`).
- [x] **Phase 6 — DeuxCer Tasks MVP & UX Overhaul (`FR-TASK-01..07`, Implemented & Verified):** Universal `SqlDb` migrations `007_tasks_module` + `007b_task_project_emoji`, `Tasks | Journal` switcher defaulting to `Tasks → Today`, `/unslop` quiet inline metadata with coloured priority asterisks (`*`–`****`), project emojis & unified `"Project"` naming (Kind removed from UI), unified `Today` (`Overdue`, `Scheduled for today`, `Completed today` w/ checkbox undo & no strikethrough), subtasks expanded by default & deduplicated on date views, inline clickable `Do`/`Due` calendar popover (`TaskDatePopover`) on tasks & subtasks, single-row Quick Capture with two-way sync, `do:tom` / `M/D` / `sub:` tokens, upward autocomplete (`@`, `!`, `#`, `~`, `sub:`), contextual `+ Add Task` buttons (cursor placed before pre-filled tokens), and Notion-style auto-save on edits. Specified in [prd-phase-6-tasks-mvp.md](./prd/prd-phase-6-tasks-mvp.md).
- [ ] **Phase 7 — Tasks Power Workflows & Imports (`FR-TASK2-01..05`, Planned):** Specified in [prd-phase-7-tasks-power-workflows-and-imports.md](./prd/prd-phase-7-tasks-power-workflows-and-imports.md).
- [ ] **Phase 8 — Task Analytics (`FR-TSTAT-01..05`, Planned):** Specified in [prd-phase-8-task-analytics.md](./prd/prd-phase-8-task-analytics.md).
