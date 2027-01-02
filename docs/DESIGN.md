# DeuxCer — System & Database Design Specification

| Field | Value |
| --- | --- |
| **Project** | DeuxCer — Second Brain & Journal Analytics Web App |
| **Version** | `6.0` |
| **Status** | Phases 1–6 Implemented · Phases 7–8 (DeuxCer Tasks) Specified |
| **Date** | 2026-12-30 |
| **References** | [SRS v2.1](./SRS.md) |
| **Module Path** | `deuxcer/` · Dev ports `5175` (Vite) / `3458` (Express) · API `/api/deuxcer` |

---

## 1. Document Control & Architecture Principles

This specification translates [SRS v2.1](./SRS.md) into concrete module boundaries, SQLite schema definitions, parsing algorithms, REST API contracts, UI tokens, and wireframes for **Phase 1 / 1.1 (Core Analytics & Explorer)**, **Phase 2 (Entities, Cleanup Prompt Relay & Life Events)**, **Phase 3 (Personal Wiki)**, **Phase 4 (Glass-Box RAG Prompt Generator)**, **Phase 5 Part A (Google OAuth, Per-User Tenant Isolation & Drive `appDataFolder` Cloud Backup)**, **Phase 5 Part B (Android Offline-First Installable PWA & Local-First SQLite-WASM OPFS Engine)**, and **Phases 6–8 (DeuxCer Tasks MVP, Power Workflows & Imports, and Task Analytics)**.

- **Local-First, Zero-Key Default:** Runs entirely on Node.js (`>=20`) + built-in `node:sqlite` (WAL, `PRAGMA foreign_keys = ON`, FTS5). Zero Python runtime, zero external database server, zero mandatory API keys.
- **Non-Destructive Idempotent Ingestion:** Daylio CSV imports upsert/reconcile source rows inside SQLite transactions without deleting user curations (activity offsets, mood/header rules, or future entities, life events, wiki articles, and RAG conversations).
- **Super-App Drop-In Modularity:** Backend mounts as a self-contained Express router (`createDeuxCerRouter`), frontend renders as `<DeuxCerModule />` scoped under `.dc-root` with `dc-` CSS prefixes, matching sibling modules `Notion Testing` (`5173`/`3456`) and `Events Tracker` (`5174`/`3457`).
- **Isolated Demo Mode:** Toggleable `?mode=demo` / header switch runs against an in-memory `:memory:` SQLite database seeded from `sampleData.ts`, ensuring `data/deuxcer.db` is never polluted by preview data.

---

## 2. System Architecture & Repository Layout

```text
deuxcer/
├── docs/
│   ├── SRS.md                          # Stage 1 Software Requirements Spec (v2.1)
│   ├── DESIGN.md                       # Stage 2 System & DB Design Spec (v6.0, this file)
│   └── prd/                            # Phase-by-phase PRD documents (Phases 1–8)
├── public/
│   ├── manifest.webmanifest            # Phase 5B: Standalone dark-emerald Android PWA manifest
│   ├── sw.js                           # Phase 5B: Offline Service Worker (precaches shell, fonts, WASM)
│   └── icons/                          # Phase 5B: icon-192.png, icon-512.png, icon-maskable-512.png, icon.svg
├── shared/
│   ├── constants.ts                    # Presets, bullet types, pre-seeded moods/headers
│   ├── types.ts                        # Shared ApiResult<T>, DTOs, filter/query types
│   ├── sqlDb.ts                        # Phase 5B: Thin synchronous SqlDb interface & withTransaction()
│   ├── cryptoUtils.ts                  # Phase 5B: Universal synchronous SHA-256 & WebCrypto UUID v4
│   ├── errors.ts                       # Phase 5B: Runtime-agnostic HttpDomainError & Drive URL helpers
│   ├── lwwSync.ts                      # Phase 5B: Pure Last-Write-Wins arbitrator w/ clock-skew adjustment
│   ├── moodMath.ts                     # Pure entry/daily mood & offset clamping helpers
│   ├── journalDateRefs.ts              # Pure natural-language journal date reference parser
│   ├── taskQuickCapture.ts             # Phase 6: Pure Quick Capture token parser (@Proj, !prio, #type, ~effort, do/due, every)
│   └── taskRecurrence.ts               # Phase 6: Pure fixed-schedule next-occurrence date calculator
├── server/
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                    # Standalone Express server (port 3458)
│       ├── app.ts                      # createApp(), trust proxy, /api/health, /api/auth & /api/deuxcer
│       ├── router.ts                   # createDeuxCerRouter() (tenant resolution, dirty-marking, cloud-sync)
│       ├── config.ts                   # Env, OAuth, encryption keys, legacy .deuxcer.local.json read-only helper
│       ├── auth/                       # Phase 5 (Google OAuth 2.0 + Sessions)
│       │   ├── crypto.ts               # AES-256-GCM token encryption, PKCE S256, SHA-256 session hashing
│       │   ├── authDb.ts               # <dataDir>/auth.db (users, sessions, oauth_states, user_sync_state)
│       │   ├── googleOAuth.ts          # PKCE auth URL, token exchange/refresh, userinfo, openid+drive.appdata
│       │   └── authRouter.ts           # /api/auth/me, /google/start, /google/callback, /logout
│       ├── db/
│       │   ├── connection.ts           # node:sqlite openDatabase() & withTransaction()
│       │   ├── userDbManager.ts        # Per-user SQLite LRU pool (<dataDir>/users/<subHash>/deuxcer.db) & lock/swap
│       │   ├── schema.ts               # Versioned migrations (001..007 implemented)
│       │   ├── seed.ts                 # Idempotent builtin moods/headers/regex rules
│       │   └── sampleData.ts           # Synthetic :memory: demo dataset + Phase 2–6 demo entities/events/tasks
│       ├── sync/                       # Phase 5 (Google Drive appDataFolder Backup & Restore)
│       │   ├── driveAppDataClient.ts   # spaces=appDataFolder (deuxcer-backup.db.gz + deuxcer-manifest.json)
│       │   ├── dbSnapshot.ts           # Atomic VACUUM INTO + job cleanup + gzip + strict restore validation
│       │   └── syncManager.ts          # Auto-pull on sign-in, 15s debounced push, conflicts, manual/legacy ops
│       ├── ingestion/
│       │   ├── csvParser.ts            # RFC-4180 + BOM strip + dual date/time parser
│       │   ├── csvFilenameUtils.ts     # Pure YYYY_MM_DD filename date parser & newest candidate selector
│       │   ├── fingerprint.ts          # Collision-safe SHA-256 + sequence + reconcile
│       │   ├── htmlBullets.ts          # DOM-order HTML bullet extractor & sanitizer
│       │   ├── scaleAndMetrics.ts      # Scale (\u00a0) & custom regex metric parser
│       │   ├── gdriveFetcher.ts        # Native Node Google Drive folder URL fetcher (per-user app_settings)
│       │   └── ingestService.ts        # Transactional upsert, re-parse & audit log
│       ├── entities/
│       │   ├── nerPreFilter.ts         # Normalization, noise filter, Levenshtein clustering
│       │   ├── nerExtractor.ts         # Local ONNX NER (@huggingface/transformers) + alias/fuzzy matcher
│       │   └── cleanupRelay.ts         # Priority batches, privacy slider, JSON diff preview & batch undo
│       ├── wiki/                       # Phase 3 (Personal Wiki)
│       │   ├── wikiLinks.ts            # [[Wiki-Link]] & [YYYY-MM-DD] parser, fence stripper, line diff
│       │   └── wikiPromptRelay.ts      # 5 template groups, chronological-spread evidence packer, prompts
│       ├── rag/                        # Phase 4 (planned — Glass-Box RAG Prompt Generator)
│       │   ├── queryPlanner.ts         # Deterministic <15ms planner + optional Ollama chip expansion
│       │   ├── ragEmbeddings.ts        # Day-level & Wiki ONNX embeddings (Float32Array) + cosine search
│       │   ├── ragRetriever.ts         # Progressive FTS5/RRF fusion, 1-hop refs, Wiki-First compression
│       │   └── ragPromptBuilder.ts     # Stats snapshot injection + reused wikiPromptRelay packer
│       ├── tasks/                      # Phases 6–7 (planned, universal SqlDb except notionImporter)
│       │   ├── batchImportRelay.ts     # Phase 7: Calendar lookup table, workload snapshot, AI prompt, JSON preview/apply/undo
│       │   └── notionTaskImporter.ts   # Phase 7 (online-only): One-time Notion Ultimate Tasks 3.0 API discovery & import
│       ├── repositories/
│       │   ├── entriesRepository.ts    # Journal entries, FTS5 explorer, day reader (w/ bullet entities)
│       │   ├── entitiesRepository.ts   # Entity directory, curation, analytics, manual bullet tagging
│       │   ├── eventsRepository.ts     # Daily event stream, curated Life Events, before/during/after impact
│       │   ├── wikiRepository.ts       # Phase 3: wiki_pages, revisions, links, staleness, facts
│       │   ├── ragRepository.ts        # Phase 4: rag_query_presets (offline FTS5)
│       │   ├── tasksRepository.ts      # Phase 6 (SqlDb): terms, projects, tasks, subtasks, completions, recurrence & undo
│       │   ├── settingsRepository.ts   # Moods, activities, scales, parsing rules, wiki custom prompt
│       │   └── importsRepository.ts    # import_runs history & warning queries
│       ├── analytics/
│       │   ├── aggregator.ts           # Journal KPIs, trends, streaks, lift, Pearson matrix, timeline markers
│       │   └── taskAggregator.ts       # Phase 8 (planned, SqlDb): Accomplished KPIs, streaks, trends, breakdowns, ledger
│       └── jobs/
│           └── index.ts                # SQLite-backed async job runner for NER & RAG embeddings
├── src/
│   ├── main.tsx
│   ├── index.css                       # .dc-root techno dark-green tokens & layout
│   ├── App.tsx                         # Top-level module shell & global state
│   ├── api/client.ts                   # Typed fetch wrapper for /api/deuxcer/*
│   └── components/
│       ├── HeaderBar.tsx               # Brand notch, sync status, [Overview|Explorer|Entities|Events|Wiki]
│       ├── FilterStrip.tsx             # Range presets, granularity, Raw|Adjusted toggle
│       ├── SummaryCards.tsx            # 6 KPI metric cards (incl. Avg Word Count)
│       ├── TrendChart.tsx              # Multi-series SVG chart w/ crosshair tooltip & Life Event markers
│       ├── MoodDistribution.tsx        # Tier (1–5) & granular mood breakdown bars
│       ├── CalendarHeatmap.tsx         # Daily mood/meaningfulness/words grid + click drill-down
│       ├── JournalReferenceArcChart.tsx # Bible-style narrative cross-reference arc chart + word-count bars
│       ├── JournalRefText.tsx          # Inline clickable journal ref links w/ reused ISO tooltip
│       ├── WeekdayProfile.tsx          # Mon–Sun avg mood & entry density bars
│       ├── ActivityLiftTable.tsx       # Frequency, avg mood, mood lift, min-sample filter
│       ├── ScaleCorrelations.tsx       # Per-scale sparklines & Pearson r matrix
│       ├── ExplorerView.tsx            # FTS5 search, facet chips, bullet results ledger
│       ├── EntitiesView.tsx            # Entity directory, analytics, curation, NER job progress
│       ├── EntityCleanupModal.tsx      # Entity Cleanup Prompt Relay (batch, privacy, diff, undo)
│       ├── EventsView.tsx              # Curated Life Events + mood impact + Daily Event Stream
│       ├── WikiView.tsx                # Phase 3 (planned): Wiki hub + split-anatomy reader, TOC, backlinks, revisions
│       ├── WikiInfobox.tsx             # Phase 3 (planned): Sticky live infobox + editable custom pinned facts
│       ├── WikiEditor.tsx              # Phase 3 (planned): TipTap WYSIWYG + Raw Markdown toggle + [[ autocomplete
│       ├── WikiPromptRelayModal.tsx    # Phase 3: 5 templates, custom instructions, diff preview
│       ├── AskRagModal.tsx             # Phase 4 (planned): Fixed bottom-right floating Ask button + Glass-Box RAG Prompt Generator modal
│       ├── DayReaderDrawer.tsx         # Slide-over day inspector w/ manual entity tags & event promote
│       ├── ImportModal.tsx             # Drag-drop CSV upload, Google Drive CSV sync, run log
│       ├── SettingsModal.tsx           # Sync & Account (Cloud Backup + Daylio CSV), Moods, Offsets, Parsing, Wiki, RAG
│       ├── SignInModal.tsx             # Phase 5: Google Sign-In prompt modal (gated Live mode CTA)
│       ├── SyncConflictBanner.tsx      # Phase 5: Non-destructive cloud sync conflict resolution banner
│       ├── DropdownSelect.tsx          # Accessible keyboard-navigable select
│       └── Icon.tsx                    # Monochrome SVG mask icon helper
└── tests/
    ├── unit/                           # csvParser, fingerprint, htmlBullets, moodMath, analytics, journalDateRefs, phase2Entities, phase3Wiki, phase4Rag
    ├── integration/                    # migrations (001..005), upsert idempotency, REST API routes, phase2EntitiesAndEvents, phase3Wiki, phase4Rag
    └── e2e/                            # Playwright flows (demo, upload, filter, explorer, entities, cleanup relay, events, wiki, 768px)
```

### Super-App Mounting Contract

- **Standalone Mode:** `server/src/index.ts` binds `127.0.0.1:3458`; `vite.config.ts` proxies `/api` to `3458` from dev port `5175`. Production serves `dist/client` with SPA fallback excluding `/api/*`.
- **Mounted Super-App Mode:** Host Express app calls `app.use("/api/deuxcer", createDeuxCerRouter({ db, configPath, now }))` and renders `<DeuxCerModule />` inside the host layout without CSS collisions (all rules scoped to `.dc-root` with `dc-` prefixes).

---

## 3. Database Design (`node:sqlite`, WAL, FK ON, FTS5)

### 3.1 Entity-Relationship Diagram (Phase 1 Core)

```mermaid
erDiagram
  MOODS ||--o{ JOURNAL_ENTRIES : "classifies"
  IMPORT_RUNS |o--o{ JOURNAL_ENTRIES : "first_import"
  IMPORT_RUNS |o--o{ JOURNAL_ENTRIES : "last_import"
  JOURNAL_ENTRIES ||--o{ JOURNAL_ACTIVITIES : "has"
  ACTIVITIES ||--o{ JOURNAL_ACTIVITIES : "tagged_in"
  JOURNAL_ENTRIES ||--o{ JOURNAL_SCALES : "records"
  SCALES ||--o{ JOURNAL_SCALES : "measured_by"
  JOURNAL_ENTRIES ||--o{ ENTRY_METRICS : "extracts"
  REGEX_METRIC_RULES ||--o{ ENTRY_METRICS : "defines"
  JOURNAL_ENTRIES ||--o{ BULLET_POINTS : "contains"
  BULLET_POINTS ||--|| BULLET_POINTS_FTS : "indexed_by"

  MOODS {
    int id PK
    text name UK
    int score
    int is_mapped
    text color_hex
  }
  ACTIVITIES {
    int id PK
    text name UK
    real mood_offset
  }
  SCALES {
    int id PK
    text name UK
    real default_max
    text unit
  }
  JOURNAL_ENTRIES {
    int id PK
    text fingerprint UK
    text entry_date
    text entry_time
    text timestamp_iso
    int mood_id FK
    int is_main_journal
    text note_title
    int word_count
  }
  BULLET_POINTS {
    int id PK
    int journal_id FK
    text bullet_type
    text section_label
    int bullet_index
    text text
    text fingerprint
  }
  IMPORT_RUNS {
    text id PK
    text source_type
    text status
    int rows_added
    int rows_updated
  }
```

### 3.2 Migration `001_phase1_core` — Tables, Constraints & Indexes

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `schema_migrations` | `version TEXT PK`, `applied_at TEXT NOT NULL` | Tracks applied migrations idempotently |
| `app_settings` | `key TEXT PK`, `value_json TEXT NOT NULL`, `updated_at TEXT NOT NULL` | Non-secret app prefs (e.g., default `minSample`, active sync mode) |
| `moods` | `id INTEGER PK`, `name TEXT UNIQUE NOT NULL`, `score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5)`, `is_mapped INTEGER NOT NULL DEFAULT 1`, `color_hex TEXT`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at`, `updated_at` | Pre-seeded 19 Daylio moods + auto-registered unmapped moods (`is_mapped=0`, fallback `score=3`) |
| `activities` | `id INTEGER PK`, `name TEXT UNIQUE NOT NULL`, `mood_offset REAL NOT NULL DEFAULT 0.0`, `created_at`, `updated_at` | Unique Daylio activities + user-configured `+/-` mood offsets (default `0`) |
| `scales` | `id INTEGER PK`, `name TEXT UNIQUE NOT NULL`, `default_max REAL NOT NULL`, `unit TEXT NOT NULL DEFAULT ''`, `created_at`, `updated_at` | Unique custom Daylio scales (e.g., `Productivity`, `Energy`, `Butterflies`) |
| `bullet_header_rules` | `id INTEGER PK`, `header_text TEXT UNIQUE NOT NULL`, `bullet_type TEXT NOT NULL`, `is_builtin INTEGER NOT NULL DEFAULT 0`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at`, `updated_at` | Pre-seeded 6 primary headers + legacy `Thoughts:` → `main`, user-editable |
| `regex_metric_rules` | `id INTEGER PK`, `slug TEXT UNIQUE NOT NULL`, `label TEXT NOT NULL`, `pattern TEXT NOT NULL`, `unit TEXT NOT NULL DEFAULT ''`, `min_value REAL`, `max_value REAL`, `is_builtin INTEGER NOT NULL DEFAULT 0`, `enabled INTEGER NOT NULL DEFAULT 1`, `created_at`, `updated_at` | Pre-seeded `meaningfulness` (`([\d.]+)% meaningful`), extensible |
| `import_runs` | `id TEXT PK`, `source_type TEXT CHECK(source_type IN ('upload','local_folder','gdrive','reparse'))`, `source_label TEXT`, `started_at`, `finished_at`, `status TEXT CHECK(status IN ('running','ok','partial','error'))`, `rows_total`, `rows_added`, `rows_updated`, `rows_unchanged`, `rows_skipped`, `warnings_json TEXT DEFAULT '[]'`, `error_message TEXT` | Audit log for every CSV import, sync, and in-place re-parse |
| `journal_entries` | `id INTEGER PK`, `fingerprint TEXT UNIQUE NOT NULL`, `entry_date TEXT NOT NULL` (`YYYY-MM-DD`), `entry_time TEXT NOT NULL` (`HH:mm`), `timestamp_iso TEXT NOT NULL`, `weekday TEXT NOT NULL`, `mood_id INTEGER NOT NULL REFERENCES moods(id)`, `is_main_journal INTEGER NOT NULL DEFAULT 0`, `note_title TEXT NOT NULL DEFAULT ''`, `raw_note_html TEXT NOT NULL DEFAULT ''`, `plain_note_text TEXT NOT NULL DEFAULT ''`, `raw_activities_str TEXT NOT NULL DEFAULT ''`, `raw_scales_str TEXT NOT NULL DEFAULT ''`, `first_import_run_id TEXT REFERENCES import_runs(id) ON DELETE SET NULL`, `last_import_run_id TEXT REFERENCES import_runs(id) ON DELETE SET NULL`, `created_at`, `updated_at` | Authoritative raw + normalized Daylio entry store |
| `journal_activities` | `journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE`, `activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE`, `PRIMARY KEY (journal_id, activity_id)` | Entry-level activity links (preserves full granularity) |
| `journal_scales` | `journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE`, `scale_id INTEGER NOT NULL REFERENCES scales(id) ON DELETE CASCADE`, `value REAL NOT NULL`, `max_value REAL NOT NULL`, `unit TEXT NOT NULL DEFAULT ''`, `PRIMARY KEY (journal_id, scale_id)` | Entry-level scale readings |
| `entry_metrics` | `journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE`, `metric_slug TEXT NOT NULL REFERENCES regex_metric_rules(slug) ON DELETE CASCADE`, `value REAL NOT NULL`, `raw_match TEXT NOT NULL DEFAULT ''`, `PRIMARY KEY (journal_id, metric_slug)` | Extracted custom regex metrics (e.g., `meaningfulness`) |
| `bullet_points` | `id INTEGER PK`, `journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE`, `bullet_type TEXT NOT NULL`, `section_label TEXT NOT NULL DEFAULT ''`, `bullet_index INTEGER NOT NULL`, `text TEXT NOT NULL`, `fingerprint TEXT NOT NULL` | Ordered, typed bullets derived from `raw_note_html` or plain text |
| `bullet_points_fts` | `VIRTUAL TABLE bullet_points_fts USING fts5(text, section_label, content='bullet_points', content_rowid='id', tokenize='unicode61 remove_diacritics 2')` | Full-text search index kept in sync via `AFTER INSERT`, `AFTER UPDATE`, and `AFTER DELETE` triggers |

**Core Phase 1 Indexes:**
- `idx_entries_date_ts ON journal_entries(entry_date, timestamp_iso)`
- `idx_entries_mood ON journal_entries(mood_id)`
- `idx_entries_date_main ON journal_entries(entry_date, is_main_journal)`
- `idx_ja_activity ON journal_activities(activity_id)`
- `idx_js_scale ON journal_scales(scale_id)`
- `idx_em_metric ON entry_metrics(metric_slug)`
- `idx_bullets_journal_idx ON bullet_points(journal_id, bullet_index)`
- `idx_bullets_type ON bullet_points(bullet_type)`
- `idx_bullets_fingerprint ON bullet_points(fingerprint)`

> **Note on Triggers:** FTS5 external-content triggers handle `INSERT`, `UPDATE` (delete old + insert new), and `DELETE` (`INSERT INTO bullet_points_fts(bullet_points_fts, rowid, text, section_label) VALUES('delete', old.id, old.text, old.section_label)`) so explorer search stays consistent through every re-parse and upsert.

### 3.2.1 Migration `002_phase1_word_count` (Additive, Preserves Live DBs)

Extends `journal_entries` without rebuilding or re-importing existing Phase 1 data:

```sql
ALTER TABLE journal_entries ADD COLUMN word_count INTEGER;

CREATE INDEX IF NOT EXISTS idx_entries_word_count
  ON journal_entries(word_count)
  WHERE word_count IS NOT NULL;
```

- **Nullability:** `NULL` for all non-main entries (`is_main_journal = 0`) and for main journals with `0` words.
- **Transactional Backfill:** During migration `002_phase1_word_count`, iterate all existing `is_main_journal = 1` entries, compute total whitespace-delimited words across all linked `bullet_points.text` rows (excluding `section_label` boilerplate headings), and persist `word_count` (`NULL` if `0`). Existing live databases populate immediately without requiring a CSV re-import.

### 3.3 Migrations `003_entities_events`, `003b_ner_scanned_bullets` & `003c_mention_occurrence_count` (Phase 2 — Additive, Preserves Live DBs)

Phase 2 attaches cleanly onto stable Phase 1 `journal_entries.id` and `bullet_points.id` keys without rebuilding or modifying existing journal data. Migration `003_entities_events` creates the 9 core entity/event/job tables and indexes; follow-up additive migration `003b_ner_scanned_bullets` (`CREATE TABLE IF NOT EXISTS ner_scanned_bullets ...`) adds the 10th Phase 2 table; additive migration `003c_mention_occurrence_count` adds `occurrence_count INTEGER NOT NULL DEFAULT 1` to `bullet_entity_mentions` so per-entity non-NER scans persist exact occurrence counts idempotently.

```mermaid
erDiagram
  BULLET_POINTS ||--o{ BULLET_ENTITY_MENTIONS : "mentions"
  ENTITIES ||--o{ BULLET_ENTITY_MENTIONS : "referenced_by"
  ENTITIES ||--o{ ENTITY_ALIASES : "known_as"
  ENTITY_CLEANUP_BATCHES |o--o{ ENTITY_BLOCKLIST : "suppressed_by"
  LIFE_EVENTS ||--o{ LIFE_EVENT_BULLETS : "evidenced_by"
  BULLET_POINTS ||--o{ LIFE_EVENT_BULLETS : "linked_to"
  LIFE_EVENTS ||--o{ LIFE_EVENT_ENTITIES : "involves"
  ENTITIES ||--o{ LIFE_EVENT_ENTITIES : "participates_in"
```

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `entities` | `id INTEGER PK`, `canonical_name TEXT NOT NULL`, `normalized_name TEXT UNIQUE NOT NULL`, `entity_type TEXT NOT NULL CHECK(entity_type IN ('PERSON','ORG','LOC','GPE','FAC','PRODUCT','EVENT','WORK_OF_ART','NORP'))`, `review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK(review_status IN ('unreviewed','reviewed'))`, `notes TEXT NOT NULL DEFAULT ''`, `created_at`, `updated_at` | Canonical entities; `review_status` isolates newly discovered entities after future Daylio syncs |
| `entity_aliases` | `id INTEGER PK`, `entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE`, `alias_text TEXT NOT NULL`, `normalized_alias TEXT UNIQUE NOT NULL`, `source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('ner','manual','relay'))`, `created_at` | Maps nicknames, abbreviations, and merged variants back to their canonical entity |
| `entity_cleanup_batches` | `id TEXT PK`, `mode TEXT NOT NULL CHECK(mode IN ('relay','ollama','api'))`, `privacy_mode TEXT NOT NULL CHECK(privacy_mode IN ('names_only','ambiguous_snippets'))`, `priority_tier TEXT NOT NULL`, `proposal_json TEXT NOT NULL`, `applied_actions_json TEXT NOT NULL`, `undo_snapshot_json TEXT NOT NULL`, `status TEXT NOT NULL CHECK(status IN ('applied','undone'))`, `created_at`, `undone_at` | Audit log + complete transactional rollback snapshot for one-click batch undo |
| `entity_blocklist` | `id INTEGER PK`, `term TEXT NOT NULL`, `normalized_term TEXT UNIQUE NOT NULL`, `reason TEXT NOT NULL DEFAULT ''`, `batch_id TEXT REFERENCES entity_cleanup_batches(id) ON DELETE SET NULL`, `created_at` | Permanently suppresses false positives across future NER and dictionary runs |
| `bullet_entity_mentions` | `id INTEGER PK`, `bullet_id INTEGER NOT NULL REFERENCES bullet_points(id) ON DELETE CASCADE`, `entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE`, `matched_text TEXT NOT NULL`, `source TEXT NOT NULL CHECK(source IN ('ner','dictionary','manual'))`, `confidence REAL`, `start_offset INTEGER`, `end_offset INTEGER`, `occurrence_count INTEGER NOT NULL DEFAULT 1` *(003c)*, `created_at` | Links extracted (`ner`/`dictionary`) and user-curated (`manual`) mentions to stable `bullet_points.id` rows; `manual` and `ner` sources are preserved across dictionary scans |
| `life_events` | `id INTEGER PK`, `title TEXT NOT NULL`, `start_date TEXT NOT NULL`, `end_date TEXT`, `category TEXT NOT NULL DEFAULT 'milestone'`, `summary TEXT NOT NULL DEFAULT ''`, `created_at`, `updated_at` | First-class curated single-day or multi-day Life Events |
| `life_event_bullets` | `life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE`, `bullet_id INTEGER NOT NULL REFERENCES bullet_points(id) ON DELETE CASCADE`, `created_at`, `PRIMARY KEY (life_event_id, bullet_id)` | Many-to-many link from Life Events to evidence journal bullets (e.g. promoted `Significant events today:` bullets) |
| `life_event_entities` | `life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE`, `entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE`, `created_at`, `PRIMARY KEY (life_event_id, entity_id)` | Many-to-many link between Life Events and participating canonical Entities |
| `background_jobs` | `id TEXT PK`, `kind TEXT NOT NULL CHECK(kind IN ('ner_extract','rag_embed'))`, `status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled'))`, `progress REAL NOT NULL DEFAULT 0`, `total_items INTEGER NOT NULL DEFAULT 0`, `processed_items INTEGER NOT NULL DEFAULT 0`, `message TEXT NOT NULL DEFAULT ''`, `meta_json TEXT NOT NULL DEFAULT '{}'`, `created_at`, `started_at`, `finished_at`, `error_message` | Persistent status and progress polling table for non-blocking local ONNX jobs |
| `ner_scanned_bullets` *(003b)* | `bullet_id INTEGER PK REFERENCES bullet_points(id) ON DELETE CASCADE`, `scanned_at TEXT NOT NULL`, `engine TEXT NOT NULL DEFAULT ''` | Created in additive migration `003b_ner_scanned_bullets`; tracks bullets already scanned by NER so `scope = 'new_only'` stays strictly incremental even for entity-less bullets |

**Phase 2 Indexes:**
- `idx_entities_type ON entities(entity_type)` · `idx_entities_review ON entities(review_status)`
- `idx_entity_aliases_entity ON entity_aliases(entity_id)`
- `idx_mentions_bullet ON bullet_entity_mentions(bullet_id)` · `idx_mentions_entity ON bullet_entity_mentions(entity_id)` · `idx_mentions_source ON bullet_entity_mentions(source)`
- `idx_life_events_dates ON life_events(start_date, end_date)`
- `idx_life_event_bullets_bullet ON life_event_bullets(bullet_id)` · `idx_life_event_entities_entity ON life_event_entities(entity_id)`
- `idx_jobs_kind_created ON background_jobs(kind, created_at DESC)`

**Forward-Compatible Roadmap (`005`):**
- `005_rag_generator` (Phase 4): `rag_embeddings`, `rag_query_presets` *(see Section 3.5)*

#### 3.3.1 Local ONNX NER + Alias Dictionary & Cleanup Relay Pipeline

1. **Async NER + Alias Extraction (`nerExtractor.ts`, `jobs/index.ts`):**
   - Executes inside a background job polled via `GET /api/deuxcer/jobs/:id`, yielding between bullet batches so dashboard and explorer queries remain responsive.
   - **ONNX Pipeline:** Lazily loads `@huggingface/transformers` (`pipeline("token-classification", model, { dtype: "q8" })`, default `Xenova/bert-base-NER`), requests raw BIO WordPiece tokens (`aggregation_strategy: "none"`) in micro-batches, reconstructs whole words & contiguous entity spans via `aggregateBioTokenPredictions` (preventing mid-word `##` splits and aligning character offsets + `contextBefore` back onto source text), and maps labels to DeuxCer's 9-type taxonomy (`PERSON`, `ORG`, `LOC`, `GPE`, `FAC`, `PRODUCT`, `EVENT`, `WORK_OF_ART`, `NORP`). When running offline without cached weights (or when configured via `engine: "heuristic"`), gracefully falls back to a deterministic contextual proper-noun extractor without crashing.
   - **Exact & Fuzzy Alias Dictionary Matcher:** Matches every existing canonical entity and alias (word-boundary exact match + bounded Levenshtein fuzzy match for length ≥ 5) while skipping `entity_blocklist` terms.
   - **Curation Preservation:** Existing `source = 'manual'` mentions and `review_status = 'reviewed'` flags are strictly preserved; newly discovered entities default to `review_status = 'unreviewed'`.
2. **Entity Cleanup Prompt Relay Pipeline (`cleanupRelay.ts`):**
   - **Local Pre-Filter:** Collapses exact case/whitespace variants and filters rule-based non-entities (weekdays, months, numbers, template boilerplate) before prompting.
   - **Pre-Group & Prioritize:** Clusters look-alike `unreviewed` entities (shared tokens, bounded Levenshtein distance, initials) alongside existing canonical entities, ordered into mention-count priority tiers (`high: ≥10`, `medium: 5–9`, `low: 2–4`, `singletons: 1` deferred by default, plus `all_unreviewed`).
   - **Privacy-Controlled Prompt Generation:** Privacy slider selects `names_only` (names, types, counts, clusters only — zero journal text) vs. `ambiguous_snippets` (at most 1 short `≤120`-char snippet only for ambiguous or clustered terms).
   - **Confidence-Tiered Diff Preview & Transactional Apply + Batch Undo:** Parses returned JSON (stripping optional markdown fences), validates against live DB state, groups actions into collapsed `high` confidence (one-click bulk approve) and expanded `medium`/`low` confidence (manual checkbox review), applies inside one SQLite transaction, marks processed entities `reviewed`, and stores a full `undo_snapshot_json` in `entity_cleanup_batches` for one-click rollback.
3. **Life Events & Mood Impact (`eventsRepository.ts`):**
   - Dual model preserves `bullet_type = 'event'` bullets as a browsable Daily Event Stream alongside curated multi-day `life_events` linked via `life_event_bullets` and `life_event_entities`.
   - Computes **Before** (`[start_date - W, start_date - 1]`), **During** (`[start_date, end_date ?? start_date]`), and **After** (`[(end_date ?? start_date) + 1, (end_date ?? start_date) + W]`) averages for mood (raw & adjusted), meaningfulness %, word count, and all scales (`W ∈ {7, 14, 30}`, default `14`).
   - Overlays curated events on `DashboardResponse.lifeEventMarkers` for `TrendChart` timeline bands/markers.

### 3.4 Migration `004_personal_wiki` (Phase 3 — Additive, Preserves Live DBs)

Phase 3 adds opt-in personal wiki tables keyed polymorphically to `entities.id` or `life_events.id` without altering or rebuilding Phase 1/1.1/2 tables. Zero `wiki_pages` rows are pre-populated; pages exist only after explicit user creation.

```mermaid
erDiagram
  ENTITIES |o--o| WIKI_PAGES : "entity_page"
  LIFE_EVENTS |o--o| WIKI_PAGES : "event_page"
  WIKI_PAGES ||--o{ WIKI_REVISIONS : "snapshots"
  WIKI_PAGES ||--o{ WIKI_LINKS : "outgoing_links"
```

| Table / Setting | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `wiki_pages` | `id INTEGER PK`, `target_type TEXT NOT NULL CHECK(target_type IN ('entity','life_event'))`, `target_id INTEGER NOT NULL`, `body_md TEXT NOT NULL DEFAULT ''`, `custom_facts_json TEXT NOT NULL DEFAULT '[]'`, `last_drafted_at TEXT`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL`, `UNIQUE(target_type, target_id)` | Opt-in wiki article attached to exactly one Entity or Life Event; stores canonical Markdown (`body_md`), pinned custom key-value facts (`Array<{ label: string; value: string }>`), and last Prompt Relay draft timestamp for staleness tracking |
| `wiki_revisions` | `id INTEGER PK`, `page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE`, `body_md TEXT NOT NULL`, `custom_facts_json TEXT NOT NULL DEFAULT '[]'`, `source TEXT NOT NULL CHECK(source IN ('manual','prompt_relay','restore'))`, `summary TEXT NOT NULL DEFAULT ''`, `created_at TEXT NOT NULL` | Timestamped immutable snapshots saved on every manual edit, Prompt Relay apply, or revision restore |
| `wiki_links` | `id INTEGER PK`, `source_page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE`, `target_type TEXT NOT NULL CHECK(target_type IN ('entity','life_event'))`, `target_id INTEGER NOT NULL`, `raw_label TEXT NOT NULL` | Materialized outgoing `[[Wiki-Link]]` graph edges updated transactionally on save for instant Backlinks and red-link status |
| `life_event_aliases` *(004b)* | `id INTEGER PK`, `life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE`, `alias_text TEXT NOT NULL`, `normalized_alias TEXT UNIQUE NOT NULL`, `created_at TEXT NOT NULL` | Alternative names/acronyms for curated Life Events (e.g., `NPC`) used in `[[Wiki-Link]]` resolution, self-link bolding, `[[` autocomplete, search, Wiki Infobox, and Prompt Relay matching |
| `app_settings` key | `key = 'wiki_custom_prompt_instructions'` (value: `TEXT`, default `''`) | Global persistent Custom Instructions appended to every generated Wiki Prompt Relay prompt; editable in the Relay modal and in Settings → `Wiki` |
| `app_settings` key | `key = 'wiki_typography_settings'` (value: JSON `WikiTypographySettings`) | Adjustable Wiki reading typography (`fontSizePx` `13–18` default `14.5`, `lineHeight` `1.5–2.0` default `1.72`, `textAlign` `justify\|left` default `justify`, `paragraphIndent` default `true`, `listSpacing` `compact\|comfortable\|relaxed` default `comfortable`) |

**Phase 3 & 3.1 Indexes:**
- `idx_wiki_pages_updated ON wiki_pages(updated_at DESC)` *(uniqueness of `(target_type, target_id)` is enforced by `UNIQUE(target_type, target_id)`)*
- `idx_wiki_revisions_page_created ON wiki_revisions(page_id, created_at DESC)`
- `idx_wiki_links_source ON wiki_links(source_page_id)`
- `idx_wiki_links_target ON wiki_links(target_type, target_id)`
- `idx_life_event_aliases_event ON life_event_aliases(life_event_id)`

#### 3.4.1 Wiki Prompt Relay, Link Materialization, Staleness, Integrity & Editor Architecture

1. **Declarative Markdown, Normalization & Link Resolution (`wikiLinks.ts`):**
   - Canonical storage is Markdown (`body_md`). Never render raw HTML via `dangerouslySetInnerHTML`.
   - `normalizeWikiMarkdown(bodyMd)` (outside fenced code blocks) defensively unwraps accidental backticked `` `[[Name]]` `` tokens to `[[Name]]`, unwraps backticked dates (`` `[2026-11-04]` `` → `[2026-11-04]`), splits comma-separated valid ISO date brackets tightly (`[2024-08-30, 2024-09-26]` → `[2024-08-30][2024-09-26]`), and trims whitespace between consecutive date citations (`[d1] [d2]` → `[d1][d2]`).
   - On every save (`PUT /api/deuxcer/wiki/:id` or revision restore), extract all `[[Label]]` tokens and resolve them case-insensitively: **`currentTarget` (title/name + aliases) matches first** (preventing same-named `EVENT` entities from hijacking Life Event self-links). For non-self targets matching both an Entity and a Life Event, prefer whichever already has a Wiki page (otherwise prefer the curated Life Event over an uncreated `EVENT` entity). Skip self-links when materializing `wiki_links` inside the same SQLite transaction.
   - Read responses attach resolved link metadata (`targetType`, `targetId`, `canonicalLabel`, `hasWikiPage`, `wikiPageId`) so the React article renderer renders:
     - **Active `[[Wiki-Links]]`** → navigate to target Wiki page (no brackets).
     - **Uncreated "red links"** → distinct styling; navigate to the Entity or Life Event detail pane (no brackets).
     - **Self-links** (to the current page or its own aliases) → **bold plain text** without brackets, non-clickable, excluded from Backlinks.
     - **Tight Wikipedia-style superscript date citations** (`[1][2]`, no spaces between adjacent citations), **unique per distinct valid date** in order of first appearance, with a **styled instant hover tooltip** displaying the ISO date and click opening the **Day Reader Drawer** (no References footer section).
   - Read view uses a **single-row header bar**, renders **Title (`H1`) → Lead Paragraph(s) → Collapsible Contents TOC → Sections** with customizable typography (`justify`, `14.5px`, `1.72` line-height, indented paragraphs, `comfortable` list gap by default) and **white `H3` subheadings**, removes **Top Activities** from the Infobox, renames *Custom Pinned Facts* to **`Info`** (displaying Life Event aliases on event pages), and hides article body + backlinks when **Revisions** is open.
2. **5 Hardcoded Template Groups & Evidence Packing (`wikiPromptRelay.ts`):**
   - Every generated prompt enforces a **mandatory Lead Paragraph**.
   - Users toggle between **`Let AI decide remaining sections`** and **`Select from Template`** (section checkboxes + optional ad-hoc custom heading input):
     1. **Person** (`PERSON`): *Background & How We Met · Key Moments & Timeline · Relationship Dynamics · Memorable Quotes / Notes · Open Threads*
     2. **Organization / Group** (`ORG`, `NORP`): *Involvement & Role · Key People · Notable Events & Milestones · Impressions & Takeaways*
     3. **Place / Venue** (`LOC`, `GPE`, `FAC`): *Visits & Routine · Atmosphere & Impressions · People & Activities Here · Notable Memories*
     4. **Product / Media** (`PRODUCT`, `WORK_OF_ART`): *Context & Usage · Impressions & Critique · Impact & Takeaways*
     5. **Event / Life Event** (`EVENT`, Curated Life Events): *Lead-Up & Context · Key Moments · People Involved · Reflections & Aftermath*
   - Appends the global `wiki_custom_prompt_instructions` setting whenever non-empty.
   - **Evidence Selection & Context Packing (Zero-LLM, Deterministic):**
     - **Candidate Pool:**
       - *Entity Page:* All bullets linked via `bullet_entity_mentions` for that entity (filtered by optional `dateFrom`/`dateTo`, or strictly `created_at > last_drafted_at` in **Incremental Update** mode).
       - *Life Event Page:* Deduplicated union (by `bullet_id`) of directly linked `life_event_bullets` **plus** all journal bullets recorded during `[start_date .. end_date ?? start_date]` (filtered by optional `dateFrom`/`dateTo`, or strictly added after `last_drafted_at` in Incremental mode).
     - **Selection Algorithm (when candidate pool > bullet cap; `25 | 50 | 100 | All`, default `50`):**
       1. *Reserve Anchors First:* For **Entities**, reserve earliest `2` mentions + latest `3` mentions + bullets linked to any curated `life_events` (up to ~`30%` of the cap). For **Life Events**, reserve directly linked `life_event_bullets` first, then `event` and `main` bullets across `[start_date .. end_date]`.
       2. *Chronological Strata + Salience Ranking:* Split the remaining candidate timeline into evenly spaced chronological strata (`5–10` buckets scaled to cap). Score each bullet by **Salience**: `occurrence_count` (heaviest weight), high-signal `bullet_type` bonus (`event`, `accomplishment`, `worry`, `gratitude` over casual single mentions), and standout mood or meaningfulness deviation from baseline. Select top-scoring bullets per stratum until the cap is filled.
       3. *Chronological Ordering:* Sort final selected bullets ascending by `(entry_date, entry_time, bullet_index)` so the narrative reads sequentially.
     - **Hybrid Excerpting (Per-Bullet Trimming):**
       - *`Focused Excerpts` Mode (default):* Short structured bullets (`event`, `accomplishment`, `gratitude`, `worry`, `plan_old`, `extra`, or any bullet `<= 350` chars) stay **verbatim**. Long `Main Thought` essays (`> 350` chars) are split into sentences: locate every sentence matching the entity's canonical name or aliases (for Life Events, match linked entity names or take leading + key sentences capped around `~600` chars), extract **`±1–2` surrounding sentences**, merge overlapping windows, and join disjoint windows with ` ... `.
       - *`Full Bullets` Mode (toggle):* Includes each selected bullet verbatim without sentence trimming.
     - **Prompt Header, Excerpt Line Format & Token Meter:**
       - Always prepends a **compact aggregate context header** with lifetime stats (total mentions, active days, first→last seen, adjusted mood & lift, meaningfulness %, top activities, and top co-occurring canonical entities/life events for accurate `[[Wiki-Links]]` and `[YYYY-MM-DD]` citations).
       - Per-excerpt line format: `[2026-12-13 | Main Thought | mood: meh (3.1) | 4×] <excerpt>` (omits `| N×` when not applicable, such as unlinked Life Event date-window bullets).
       - Minimal modal controls: **Bullet Cap** (`25 · 50 · 100 · All`), optional **Date Range** (`From` / `To`), **Excerpt Mode** (`Focused Excerpts` default vs. `Full Bullets`), and a **live estimated token meter** (`Showing X of Y mentions · ~N est. tokens`, computed via `Math.ceil(promptText.length / 4)`).
3. **Staleness Detection, Incremental Update & Diff Preview:**
   - Applying a Prompt Relay draft (`source = 'prompt_relay'`, `markDrafted = true`) updates `wiki_pages.last_drafted_at = now`.
   - `newMentionsCount` counts linked mentions added strictly after `last_drafted_at` (`bullet_entity_mentions.created_at > last_drafted_at` for entities; union of `life_event_bullets.created_at > last_drafted_at` and newly imported bullets inside `[start_date .. end_date ?? start_date]` for life events; `0` when `last_drafted_at IS NULL`).
   - **Incremental Update** mode packs the existing `info` JSON array and `body_md` Markdown block plus only mentions added since `last_drafted_at`, instructing the AI to integrate new facts while preserving manual edits.
   - **Hybrid Two-Part Output & Paste-Back Preview:** The prompt instructs returning a small ` ```json ` array block at the top for `Info` (`[{ "label", "value" }]`) followed directly by **raw, unescaped Markdown** for the article body (also accepts legacy `{ "info", "bodyMd" }` JSON objects for compatibility). The prompt forbids journal meta-stats in prose/`Info` (keeping Context Header for background only), instructs thorough Wikipedia-length depth, forbids backticks around `[[Name]]` and `[YYYY-MM-DD]`, requires tight post-punctuation citations (`...sentence.[2024-08-30][2024-09-26]`), encourages blockquotes/callouts/lists, and forbids tables/raw HTML/footnotes/images. Validation errors render **inline inside Step 2** right next to `Validate & Preview Diff`. Preview computes both **Info Diff** and **Body Line Diff**, and Apply replaces both atomically.
4. **TipTap WYSIWYG Editor (`WikiEditor.tsx`):**
   - Uses `@tiptap/react` + `@tiptap/starter-kit` + a deterministic ProseMirror ↔ Markdown bridge supporting `H2`/`H3`, bold, italic, bullet/ordered lists, blockquote, callout (`> [!NOTE]`), undo/redo, `[[Wiki-Links]]`, and `[YYYY-MM-DD]` citations.
   - Includes a **Raw Markdown** source toggle and a `[[` autocomplete popup powered by `GET /api/deuxcer/wiki/link-suggestions` searching canonical names and aliases across Entities and Life Events.
5. **Polymorphic Referential Integrity (Delete & Merge Housekeeping):**
   - Deleting an Entity or Life Event deletes its attached `wiki_pages` row (cascading `wiki_revisions` and outgoing `wiki_links`) and deletes incoming `wiki_links` referencing `(target_type, target_id)`.
   - Merging Entity `sourceIds` into `targetId` re-points incoming `wiki_links` to `targetId`. If `targetId` lacks a wiki page and a merged source has one, transfer `wiki_pages.target_id` to `targetId`; if both have wiki pages, preserve `targetId`'s page and archive the merged source's body as a timestamped pre-merge snapshot in `wiki_revisions` on `targetId` so no writing is lost.

### 3.5 Migration `005_rag_generator` (Phase 4 — Planned, Additive, Preserves Live DBs)

Phase 4 adds a minimal two-table schema dedicated purely to **Glass-Box RAG Prompt Generation**—explicitly omitting chat thread tables (`rag_conversations`, `rag_messages`) and cloud API key storage. All embeddings are optional/progressive and stored locally as compact `Float32Array` BLOBs inside SQLite (`~1.5 KB` per 384-dim vector; `~2.5 MB` total for `~1,700` journal days + Wiki pages).

```mermaid
erDiagram
  RAG_EMBEDDINGS }o--|| BACKGROUND_JOBS : "indexed_by (kind=rag_embed)"
  RAG_QUERY_PRESETS {
    int id PK
    text name
    text question
    text plan_json
    text created_at
    text updated_at
  }
```

| Table / Setting | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `rag_embeddings` | `id INTEGER PK`, `target_type TEXT NOT NULL CHECK(target_type IN ('day','wiki_page'))`, `target_key TEXT NOT NULL` (`YYYY-MM-DD` for `day`, stringified `wiki_pages.id` for `wiki_page`), `content_hash TEXT NOT NULL`, `model_name TEXT NOT NULL`, `dimensions INTEGER NOT NULL`, `vector_blob BLOB NOT NULL`, `updated_at TEXT NOT NULL`, `UNIQUE(target_type, target_key)` | Optional local semantic vectors (1 per journal day + 1 per Wiki page) using `Float32Array` BLOBs; `content_hash` skips unchanged rows during incremental updates |
| `rag_query_presets` | `id INTEGER PK`, `name TEXT NOT NULL`, `question TEXT NOT NULL`, `plan_json TEXT NOT NULL`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | Bookmarked reusable questions + saved editable retrieval plan/filter defaults (zero saved AI replies) |
| `app_settings` key | `key = 'rag_ollama_config'` (JSON: `{ baseUrl, model, enabled }`, default disabled) | Optional local Ollama endpoint for the one-click **`Expand with Local Ollama`** query-chip helper (zero cloud API keys) |

**Phase 4 Indexes:**
- `idx_rag_embeddings_type_model ON rag_embeddings(target_type, model_name)`
- `idx_rag_presets_updated ON rag_query_presets(updated_at DESC)`

#### 3.5.1 Glass-Box Planning, Progressive Hybrid Retrieval & Packing Pipeline

1. **Instant Deterministic Query Planner (`queryPlanner.ts`, `< 15 ms`, zero extra models):**
   - **Keywords:** Extracts quoted phrases and meaningful terms (stopword-stripped) for SQLite FTS5 bullet search.
   - **Entities, Life Events & Wiki Pages:** Smart-case matches canonical names and aliases (reusing `shared/smartMatch.ts`), auto-attaching existing Wiki pages and auto-proposing a matched Life Event's `[start_date .. end_date]` span. When `rag_embeddings` are populated, cosine similarity over `wiki_page` vectors also suggests topically related Wiki pages even when unnamed.
   - **Dates & Ranges:** Parses natural-language expressions (`"December 2025"`, `"2024"`, `"last 30 days"`, `"since Sep 2025"`, explicit `YYYY-MM-DD` dates).
   - **Optional Local Ollama Chip Expansion:** If `rag_ollama_config.enabled` is true, clicking **`Expand with Local Ollama`** asks the local model to suggest extra synonyms, keywords, or Wiki pages directly into the **same editable chip lists** (user always reviews/edits before generating).
2. **Progressive Hybrid Retrieval (`ragRetriever.ts`):**
   - **Baseline (Zero Embeddings):** Runs immediately via bullet-level **FTS5 + Entity/Alias mentions + Date/Mood/Bullet-Type filters**.
   - **Upgraded Hybrid (Once Indexed):** Runs `background_jobs` (`kind = 'rag_embed'`) via `@huggingface/transformers` (default `Xenova/all-MiniLM-L6-v2`, 384-dim, ~20s initial build, `< 1 s` incremental updates on future Daylio syncs). At query time, embeds the question (~30 ms), computes brute-force cosine similarity across all `day` & `wiki_page` vectors in Node.js (`< 15 ms`), and fuses semantic day hits with bullet-level FTS5 hits using **Reciprocal Rank Fusion** (`k = 60`).
3. **1-Hop Cross-Reference Following, Stats Snapshot & Wiki-First Compression (`ragPromptBuilder.ts`):**
   - **1-Hop Cross-Refs (`includeCrossRefs`, default on/toggleable):** Reuses `shared/journalDateRefs.ts` bidirectionally to pull both **outgoing** `(refer to the Journal of ...)` targets and **incoming** backlinks touching retrieved days/ranges (safely capped and tagged `[Ref from/to YYYY-MM-DD]`).
   - **Stats Snapshot (`includeStatsSnapshot`, toggleable):** Computes a compact aggregate stats header (entry/day count, avg mood, meaningfulness %, word count, scale averages, and top activity lifts) over the active retrieved scope so external LLMs answer quantitative questions accurately.
   - **Wiki-First Compression:** Selected Wiki pages are emitted first as compressed long-term memory, paired with the highest-signal or post-`last_drafted_at` raw journal bullets to maximize token efficiency.
4. **Reused Packing & Interactive Evidence Preview:**
   - Directly reuses `server/src/wiki/wikiPromptRelay.ts` packing mechanics: **Bullet Cap** (`25 · 50 · 100 · All`), **Focused Excerpts vs. Full Bullets**, **Full Days** (`0 · 5 · 10 · 20`, default `10`), **Pin Full Date**, and **live estimated token meter**.
   - Returns structured `evidenceItems[]` with match-reason badges (`Keyword` / `Semantic` / `Entity` / `Cross-Ref`), clickable dates (Day Reader), and client-supplied per-item `excludedBulletIds[]` and `pinnedDates[]` overrides before copying.

### 3.6 Migration `007_tasks_module` (Phases 6–8 — Implemented in Phase 6, Additive, Universal `SqlDb`)

Phases 6–8 introduce a cleanly decoupled, self-contained task management schema built strictly on the universal synchronous `SqlDb` interface (`shared/sqlDb.ts`) so all task operations execute locally at `0 ms` latency inside the Android PWA's SQLite-WASM (`opfs-sahpool`) Web Worker and sync transparently via Phase 5B's LWW Google Drive `appDataFolder` snapshots. Columns explicitly omit `smart_list`, `energy_level`, `grade_weight`, and `assignee`.

```mermaid
erDiagram
  TASK_TERMS ||--o{ TASK_PROJECTS : "groups (optional)"
  TASK_PROJECTS ||--o{ TASKS : "contains"
  TASKS ||--o{ TASKS : "parent_task_id (subtasks)"
  TASKS ||--o{ TASK_COMPLETIONS : "logs history"
  TASK_IMPORT_BATCHES ||--o{ TASKS : "import_batch_id (undo)"
```

| Table | Key Columns & Constraints | Purpose |
| --- | --- | --- |
| `task_terms` | `id INTEGER PK AUTOINCREMENT`, `name TEXT UNIQUE NOT NULL`, `start_date TEXT`, `end_date TEXT`, `is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0,1))`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | Academic terms / semesters (e.g., `AY 2026–2027 · Sem 1`) enabling 1-click **Archive Semester** |
| `task_projects` | `id INTEGER PK AUTOINCREMENT`, `name TEXT NOT NULL`, `kind TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('course','project','area'))`, `term_id INTEGER REFERENCES task_terms(id) ON DELETE SET NULL`, `status TEXT NOT NULL DEFAULT 'doing' CHECK(status IN ('planned','doing','ongoing','on_hold','done','archived'))`, `code TEXT NOT NULL DEFAULT ''`, `color_hex TEXT NOT NULL DEFAULT '#10b981'`, `notes TEXT NOT NULL DEFAULT ''`, `notion_page_id TEXT UNIQUE`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | Unified Courses, Projects, and Personal Areas; `notion_page_id` ensures idempotent Phase 7 Notion imports |
| `tasks` | `id INTEGER PK AUTOINCREMENT`, `title TEXT NOT NULL`, `status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','doing','waiting','done'))`, `priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('urgent','high','medium','low','none'))`, `project_id INTEGER REFERENCES task_projects(id) ON DELETE SET NULL`, `parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE`, `do_date TEXT`, `due_date TEXT`, `task_type TEXT NOT NULL DEFAULT 'general' CHECK(task_type IN ('general','assessment','study','chore'))`, `effort_minutes INTEGER CHECK(effort_minutes IS NULL OR effort_minutes > 0)`, `description TEXT NOT NULL DEFAULT ''`, `recur_interval INTEGER CHECK(recur_interval IS NULL OR recur_interval > 0)`, `recur_unit TEXT CHECK(recur_unit IS NULL OR recur_unit IN ('day','week','month','year'))`, `recur_days_json TEXT NOT NULL DEFAULT '[]'`, `completed_at TEXT`, `import_batch_id TEXT REFERENCES task_import_batches(id) ON DELETE SET NULL`, `notion_page_id TEXT UNIQUE`, `sort_order INTEGER NOT NULL DEFAULT 0`, `created_at TEXT NOT NULL`, `updated_at TEXT NOT NULL` | Core tasks & subtasks (subtasks inherit parent's `project_id` on read/display when `project_id IS NULL`); explicit `completed_at` replaces Notion's edited-time proxy |
| `task_completions` | `id INTEGER PK AUTOINCREMENT`, `task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL`, `task_title_snapshot TEXT NOT NULL`, `completed_at TEXT NOT NULL`, `completed_date TEXT NOT NULL`, `due_date_snapshot TEXT`, `was_overdue INTEGER CHECK(was_overdue IS NULL OR was_overdue IN (0,1))`, `cycle_time_days REAL`, `snapshot_project_id INTEGER REFERENCES task_projects(id) ON DELETE SET NULL`, `snapshot_project_name TEXT NOT NULL DEFAULT 'No Project'`, `snapshot_priority TEXT NOT NULL DEFAULT 'none'`, `snapshot_task_type TEXT NOT NULL DEFAULT 'general'`, `snapshot_is_recurring INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_is_recurring IN (0,1))`, `snapshot_is_subtask INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_is_subtask IN (0,1))`, `prev_status TEXT`, `prev_do_date TEXT`, `prev_due_date TEXT`, `created_at TEXT NOT NULL` | Immutable completion history powering `Today → Done`, lossless post-reload Undo rollbacks, recurring streaks, and Phase 8 Task Analytics |
| `task_import_batches` | `id TEXT PK`, `source TEXT NOT NULL CHECK(source IN ('ai_relay','notion'))`, `label TEXT NOT NULL DEFAULT ''`, `raw_input_summary TEXT NOT NULL DEFAULT ''`, `created_task_ids_json TEXT NOT NULL DEFAULT '[]'`, `created_project_ids_json TEXT NOT NULL DEFAULT '[]'`, `status TEXT NOT NULL DEFAULT 'applied' CHECK(status IN ('applied','undone'))`, `created_at TEXT NOT NULL`, `undone_at TEXT` | Tracks Phase 7 AI Batch Import Relay and Notion migration runs for 1-click **Undo Last Batch** |

**Phase 6–8 Indexes:**
- `idx_task_projects_term_status ON task_projects(term_id, status)`
- `idx_tasks_status_do_date ON tasks(status, do_date)`
- `idx_tasks_status_due_date ON tasks(status, due_date)`
- `idx_tasks_project_parent ON tasks(project_id, parent_task_id)`
- `idx_tasks_type_due ON tasks(task_type, due_date) WHERE status != 'done'`
- `idx_task_completions_date ON task_completions(completed_date DESC)`
- `idx_task_completions_task ON task_completions(task_id, completed_at DESC)`

#### 3.6.1 Quick Capture Parser, Fixed-Schedule Recurrence & Batch Import Relay Algorithms

1. **Quick Capture Inline Token Parser (`shared/taskQuickCapture.ts`):**
   - Pure deterministic tokenizer running on every keystroke (`< 2 ms`) returning `{ title, projectMatch, priority, taskType, effortMinutes, doDate, dueDate, recurrence, tokens[] }`.
   - Recognized tokens: `@ProjectName` / `@"Spaced Code"` (longest-match unquoted multi-word codes/names when typed manually, quoted when inserted by chips/autocomplete, plus fuzzy/prefix fallback against active `task_projects`), `sub:Parent Title` / `sub:"Parent Title"`, `!urgent` / `!high` / `!med` / `!low`, `#general` / `#assessment` / `#study` / `#chore`, `~15m` / `~30m` / `~45m` / `~1h` / `~2h` / `~3h` (effort minutes), `do:today|tom|tmr|mon..sun|M/D|YYYY-MM-DD|Mon DD`, `due:...`, and `every day` / `every N days|weeks|months` / `every mon wed fri`.
   - **Default `do_date` Rule:** When no `do:` token is supplied (and user did not tap **Clear Date**), Quick Capture defaults `do_date` to today's local `YYYY-MM-DD` so newly captured tasks immediately appear in **`Tasks → Today`**. Explicitly clearing `do_date` (with no `due_date`) places the task in **`Upcoming → Unscheduled`**.
2. **Fixed-Schedule Recurrence Engine (`shared/taskRecurrence.ts`):**
   - Only fixed-schedule recurrence is supported (`every N day|week|month|year`, or specific weekdays `recur_days_json` e.g. `["Tue","Thu"]`).
   - On completion of a recurring task:
     1. Compute `nextDoDate` strictly forward from the task's scheduled `do_date` (or `due_date` / today if null) using calendar arithmetic (`Date.UTC`), advancing until `nextDate > completedDate` (preventing overdue catch-up loops).
     2. Preserve lead-time gap `deltaDays = due_date - do_date` (if both existed) so `nextDueDate = nextDoDate + deltaDays`.
     3. Inside one SQLite transaction: insert immutable `task_completions` row (preserving exact `previousDoDate`/`previousDueDate` in Undo payload) and update `tasks` with `do_date = nextDoDate`, `due_date = nextDueDate`, keeping `status = 'todo'`.
     4. Clicking **Undo** deletes that `task_completions` row and restores the exact prior `do_date` / `due_date` / `status`.
3. **AI Batch Import & Pacing Prompt Relay (`server/src/tasks/batchImportRelay.ts` — Universal `SqlDb`):**
   - Accepts `{ rawInput, pacingRules, targetProjectId?, startDate, hardDeadline?, defaultTaskType, outputMode: 'flat' | 'subtasks', parentTaskTitle?, includeWorkload: boolean }`. Never auto-creates projects (`targetProjectId` defaults to `"No Project"`, and items with omitted/`"none"` priority inherit the target project's `defaultPriority`). In `'subtasks'` mode, always creates a brand-new parent task (`parentTaskTitle` → AI `parentTitle` → `"Imported Task Group"`).
   - Always appends a compact 60–90 day `YYYY-MM-DD (Weekday)` calendar lookup table starting at `startDate` so the external AI never miscomputes weekday-to-date alignment.
   - When `includeWorkload === true`, queries active tasks in `[startDate .. endDate]` and appends a compact per-day summary (`2027-01-06 (Wed): 90m · 1 Assessment`) so the AI avoids overloading busy days.
   - Guides the AI to prefer DeuxCer's preset effort values (`15, 30, 45, 60, 120, 180` minutes) while accepting any positive integer (`1..1440`) on import.
   - Strict JSON schema emitted in prompt: `{ parentTitle?, tasks: [{ title, doDate?, dueDate?, effortMinutes?, priority?, taskType?, notes? }] }` (strictly omitting `smart_list` and `energy_level`).
   - Paste-back validator strips markdown fences, validates ISO dates & enums, groups proposed tasks by `doDate` with daily total effort bars, supports client-side item toggling and `±N` day global shift before transactional insert into `task_import_batches` (inserted first for FK safety) + `tasks` (enabling 1-click **Undo Last Batch**).
4. **One-Time Notion API Import (`server/src/tasks/notionTaskImporter.ts` — Online-Only):**
   - Ports `Notion Testing`'s `discovery.ts` and `parser.ts` (targeting `"Ultimate Tasks 3.0"`, `"Tasks [UT]"`, `"Projects [UT]"`) to run one-shot on the Express server.
   - Strictly imports **active projects only** and **open (non-Done) tasks only**: skips tasks marked Done/Complete in `Status` (no `task_completions` backfill), skips Done/Archived projects (open tasks referencing skipped projects get `project_id = NULL`), and skips open subtasks whose parent task is already Done. Flattens 2+ level nesting to the highest open ancestor.
   - **Date mapping:** Maps Notion `Do Date` / `Do` → `do_date` and `Due` / `Due Date` → `due_date`; copies `Due` → `do_date` when no `Do Date` exists.
   - **Preview step** returns discovered active/open (new vs. existing) and skipped counts without writing. **Import step** inserts **new rows only** via `notion_page_id` (skipping existing rows so local edits are never overwritten), copies project page native `icon.emoji` into `task_projects.emoji`, records a `task_import_batches` row (`source = 'notion'`) storing `created_task_ids_json` and `created_project_ids_json` for 1-click Undo (removing batch tasks and empty batch projects), and discards/redacts the Notion token immediately (never persisted to SQLite or disk).
5. **Phase 8 Task Analytics Aggregator (`server/src/analytics/taskAggregator.ts` — Universal `SqlDb`):**
   - Computes global + filtered KPIs (`totalAllAccomplished`, `totalTasksInDatabase`, `completionRatePct`, `completedToday`, `completedThisWeek`, `completedThisMonth`, `currentStreakDays`, `bestStreakDays`, `avgPerActiveDay`, `medianCycleTimeDays`, `onTimeRatePct`), contiguous Day/Week/Month trend buckets stacked by Priority, and 7 interactive breakdowns (`byProject`, `byPriority`, `byTaskType`, `byCadence`, `byHierarchy`, `byDueCompliance`, `byDayOfWeek`) directly from `tasks` + `task_completions` with `0 ms` offline OPFS execution.

---

## 4. Core Ingestion, Parsing & Analytics Algorithms

### 4.1 Resilient CSV Parser (`csvParser.ts`)
1. Strip leading UTF-8 BOM (`\uFEFF`) if present.
2. Parse via strict RFC-4180 state machine (handling quoted newlines, escaped `""`, CRLF/LF).
3. Validate required headers (`full_date`, `time`, `mood`); optional columns (`activities`, `scales`, `note_title`, `note`) default to `""`.
4. Normalize dates: accept `YYYY-MM-DD` and `M/D/YYYY` → ISO `YYYY-MM-DD`.
5. Normalize times: accept 12-hour `h:mm AM/PM` and 24-hour `HH:mm` → 24-hour `HH:mm` and local ISO timestamp `${entry_date}T${entry_time}:00`.
6. Compute canonical English weekday from normalized date if `weekday` column is absent or malformed.

### 4.2 Collision-Safe Fingerprinting & In-Place Reconciliation (`fingerprint.ts`)
Because real Daylio exports contain **same-minute duplicate timestamps** (56 duplicate `(full_date, time)` pairs in the sample CSV), rows are keyed as follows:

1. Compute normalized base hash:
   ```text
   baseHash = sha256([
     entry_date,
     entry_time,
     mood.trim().toLowerCase(),
     note_title.trim(),
     sortedActivities.join("|"),
     normalizedScales.join("|"),
     normalizedNoteHtml
   ].join("\x1f"))
   ```
2. Within a single import batch, track `seenCounts[baseHash]`; append `#${occurrenceIndex}` (`#1`, `#2`, …) so even byte-identical same-minute rows receive distinct, reproducible fingerprints.
3. **Upsert & In-Place Reconciliation:**
   - Exact `fingerprint` match → `unchanged` (no write needed).
   - No exact match, **but** an unmatched existing row on the same `(entry_date, entry_time, is_main_journal)` exists and is absent from the incoming file (common when a user edits a Daylio note after a previous export) → **update that row in place** (preserving `journal_entries.id` and downstream links).
   - Otherwise → **insert** new row.
   - Downstream `bullet_points` are reconciled by `(journal_id, fingerprint)` during re-parse whenever feasible to preserve stable `bullet_id` references for Phases 2–4.

### 4.3 DOM-Order HTML Bullet Extractor (`htmlBullets.ts`)
Uses a lightweight pure-JS HTML parser (`node-html-parser` or `htmlparser2`) with **zero DOM/browser dependency**:
1. Normalize `<br>` inside block separators and decode HTML entities (`&nbsp;` → `\u0020`, `&amp;` → `&`, etc.).
2. If the note contains no `<ul>`/`<ol>` tags: trim plain text; if non-empty, emit 1 bullet with `bullet_type = isMainJournal ? "main" : "extra"`.
3. If list tags exist: perform a **depth-first document-order walk** while tracking `currentHeader` and `currentType`:
   - Whenever encountering `<b>` or `<strong>`, check its normalized text against `bullet_header_rules` (case-insensitive, trimmed). If matched, update `currentHeader` and `currentType` — this correctly handles `<ol>` lists wrapped inside nested `<div>` containers (104/204 HTML notes in the sample).
   - Whenever encountering an `<li>`, extract cleaned text; **skip empty/whitespace-only placeholders** (e.g., `<li><br></li>`).
   - Emit `{ bullet_type: currentType, section_label: currentHeader, bullet_index, text, fingerprint }`.
4. **Main Journal Election (per `entry_date`):** Pick earliest entry with non-empty `note_title`; if none exists, pick earliest entry by `timestamp_iso`. Never throw if multiple titled entries share a date.

### 4.4 Scales, Custom Regex Metrics & Word Count (`scaleAndMetrics.ts`)
- **Scales:** Split `raw_scales_str` on ` | `. Replace `\u00a0` / `&nbsp;` with normal spaces. Match `/^([^:]+):\s*(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)(?:\s*(.*))?$/`. Upsert `scales(name, default_max, unit)` and insert `journal_scales`. Log unmatched fragments as non-fatal import warnings.
- **Regex Metrics:** For each enabled row in `regex_metric_rules`, compile regex with `i` flag (guarding invalid user regexes in Settings) and run against `plain_note_text`. Parse first capture group as float, validate optional `[min_value, max_value]`, and persist to `entry_metrics`.
- **Main Journal Word Count (`countWords`):** Split each trimmed `bullet_points.text` on `/\s+/`, sum word counts across **all** bullets belonging to a main journal entry (`is_main_journal = 1`, including `accomplishment`, `event`, `gratitude`, `worry`, `main`, and `plan_old`, excluding `section_label` boilerplate headings). Store `null` if `0` or non-main. Computed during `ingestCsvText`, `reparseAllEntries`, migration `002_phase1_word_count` backfill, and Demo DB generation.

### 4.5 Sync Source Adapters
- **Local Folder (`localFolder.ts`):** Read directory entries matching `*.csv`; parse `YYYY_MM_DD` (or `YYYY-MM-DD`) from filenames, sort descending by parsed date (fallback: `mtimeMs`), and feed the newest file into `ingestService`. Reject path traversal/non-directory paths cleanly.
- **Google Drive Folder URL (`gdriveFetcher.ts`):** Extract folder ID from configured URL, fetch folder listing HTML natively via `fetch()`, extract candidate CSV file entries with `YYYY_MM_DD` dates, pick the newest file ID, download via `https://drive.google.com/uc?export=download&id=<fileId>` (handling confirm tokens if HTML interstitial appears), and pass buffer to `ingestService`. Errors map to `ActionableError` with local-folder/upload fallback steps.

### 4.6 Analytics Computation (`moodMath.ts` & `aggregator.ts`)
- **Mood Mode:** `mode = "adjusted" | "raw"`.
  - Raw entry mood: $m_e \in [1, 5]$.
  - Adjusted entry mood: $\min(5, \max(1, m_e + \sum_{a \in A_e} \delta_a))$.
  - Daily mood: unweighted mean across **all** entries on `entry_date` (including standalone `X% meaningful` rows).
- **Streaks:** Current streak counts consecutive `entry_date` values ending today (or yesterday if nothing logged today yet); best streak is the longest consecutive run in the full database.
- **Activity Mood Lift:** For each activity with occurrence count $\ge$ `minSample` (default `3`):
  $$\text{Lift}(a) = \bar{m}_{\text{with } a} - \bar{m}_{\text{without } a}$$
  Computed over entries matching the active date range and mood mode, alongside meaningfulness delta.
- **Scale, Word Count & Mood Correlation Matrix:** Compute Pearson correlation $r$ across aligned daily pairs for `(Mood, Meaningfulness, Words, Scale_1…Scale_N)` (with `wordCount` / `Words` placed directly after `meaningfulness`). Return both `r` (`-1..1` or `null` if variance is 0 or $n < 2$) and pair count $n$; UI flags low-confidence cells where $n < 5$.
- **Word Count Aggregations:** Compute `summary` (`avgWordCount`, `totalWordCount`, `maxWordCount`, `wordCountDays` over non-null main journals), `trends[].wordCount` (bucket mean of non-null main journal word counts), and `calendar[].wordCount` (daily main journal word count or `null`).
- **Carried-Over Day-Level Filter Resolution (`entriesRepository.ts` & `aggregator.ts`):** When `DashboardQuery` includes any carried-over Explorer filter (`q`, `bulletTypes`, `scaleName`/`scaleMin`/`scaleMax`, or `singleDate`), resolve matching `entry_date` values via SQL (FTS5 via `bullet_points_fts` for `q`, `bullet_points.bullet_type` for `bulletTypes`, `journal_scales` for scale range, exact `entry_date = singleDate`) and retain **all entries on those matching dates** (intersected with shared range/mood/activity filters) so daily mood averages, Meaningfulness %, and Word Count remain intact.

---

## 5. REST API Contract (`/api/deuxcer/*` + `/api/health`)

Every `/api/deuxcer/*` response uses the shared super-app envelope:

```ts
type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; title: string; message: string; steps: string[]; httpStatusHint: number; details?: string } };
```

### 5.1 Phase 1 Endpoints

| Method | Path | Request (Query / Body) | Response `data` DTO |
| --- | --- | --- | --- |
| `GET` | `/api/health` | — | `{ ok: true, status: "ok", dbReady: boolean, entryCount: number }` |
| `GET` | `/api/deuxcer/dashboard` | `range` (`7d\|30d\|90d\|1y\|all\|custom`), `dateFrom`, `dateTo`, `granularity` (`day\|week\|month`), `moodMode` (`adjusted\|raw`), `moodScore`, `moodName`, `activityIds`, `scaleFilters`, `minSample`, `mode` (`live\|demo`), `tzOffsetMinutes`, plus optional carried-over filters: `q` (FTS5), `bulletTypes`, `scaleName`, `scaleMin`, `scaleMax`, `singleDate` (`YYYY-MM-DD`, overrides range preset) | `{ meta (incl. carriedFilters), summary (incl. avgWordCount, totalWordCount, maxWordCount, wordCountDays), trends[] (incl. wordCount), moodDistribution, calendar[] (incl. wordCount), weekdayProfile[], activityStats[], scaleStats[], correlationMatrix (incl. wordCount after meaningfulness), filterOptions }` |
| `GET` | `/api/deuxcer/explorer` | `q` (FTS5), `bulletTypes`, `dateFrom`, `dateTo`, `singleDate` (`YYYY-MM-DD`, overrides `dateFrom`/`dateTo` when set), `moodScore`, `moodName`, `activityIds`, `scaleName`, `scaleMin`, `scaleMax`, `moodMode`, `mode`, `page`, `pageSize` | `{ total, page, pageSize, items[] }` (each item includes `bulletId`, `journalId`, `entryDate`, `entryTime`, `mood`, `adjustedMood`, `bulletType`, `sectionLabel`, `snippetHtml` safe highlight tokens) |
| `GET` | `/api/deuxcer/days/:date` | `:date` (`YYYY-MM-DD`), `mode` (`live\|demo`) | `{ date, weekday, rawDailyMood, adjustedDailyMood, meaningfulness, entries[] }` (chronological entries w/ `wordCount: number \| null`, active mood offsets, activities, scales, grouped bullets) |
| `POST` | `/api/deuxcer/imports/upload` | `multipart/form-data` (`file`) OR JSON `{ filename, csvText }` (`25 MB` limit) | `ImportRunRecord` (added, updated, unchanged, skipped, warnings[]) |
| `POST` | `/api/deuxcer/imports/sync` | `{ source: "local_folder" \| "gdrive" \| "auto" }` | `ImportRunRecord` |
| `POST` | `/api/deuxcer/imports/reparse` | `{}` | `ImportRunRecord` (`source_type: "reparse"`) |
| `GET` | `/api/deuxcer/imports/history` | `limit` (default `20`) | `{ runs: ImportRunRecord[] }` |
| `GET` | `/api/deuxcer/config` | — | `ConfigPublicState` (redacted local path hint, Drive URL configured flag, active counts, unmapped mood count) |
| `PUT` | `/api/deuxcer/config/sources` | `{ localFolderPath?: string \| null, gdriveFolderUrl?: string \| null, defaultSyncSource?: string }` | `ConfigPublicState` |
| `POST` | `/api/deuxcer/config/sources/test` | `{ source: "local_folder" \| "gdrive", value?: string }` | `{ reachable: boolean, latestFilename: string \| null, detectedDate: string \| null, message: string }` |
| `GET` | `/api/deuxcer/settings/moods` | — | `{ moods: MoodRecord[] }` |
| `PUT` | `/api/deuxcer/settings/moods` | `{ moods: Array<{ id?: number, name: string, score: 1\|2\|3\|4\|5, colorHex?: string }> }` | `{ moods: MoodRecord[], reparsedRecommended: boolean }` |
| `GET` | `/api/deuxcer/settings/activities` | `search?` | `{ activities: ActivityWithStatsRecord[] }` |
| `PUT` | `/api/deuxcer/settings/activities` | `{ updates: Array<{ id: number, moodOffset: number }> }` OR `{ resetAll: true }` | `{ activities: ActivityWithStatsRecord[] }` |
| `GET` | `/api/deuxcer/settings/parsing` | — | `{ headerRules[], metricRules[] }` |
| `PUT` | `/api/deuxcer/settings/parsing` | `{ headerRules?, metricRules? }` (validates regex syntax before save) | `{ headerRules[], metricRules[] }` |

### 5.2 Phase 2 Endpoints — Jobs, Entities, Cleanup Relay & Life Events

| Method | Path | Request (Query / Body) | Response `data` DTO |
| --- | --- | --- | --- |
| `POST` | `/api/deuxcer/jobs/ner` | `{ scope?: "new_only" \| "all", engine?: "auto" \| "onnx" \| "heuristic" \| "dictionary_only" }` | `BackgroundJobRecord` (`202` queued/running) |
| `GET` | `/api/deuxcer/jobs` | `limit` (default `20`), `mode` | `{ jobs: BackgroundJobRecord[] }` |
| `GET` | `/api/deuxcer/jobs/:id` | `:id`, `mode` | `BackgroundJobRecord` |
| `POST` | `/api/deuxcer/jobs/:id/cancel` | `:id` | `BackgroundJobRecord` |
| `GET` | `/api/deuxcer/entities` | `q`, `entityType`, `reviewStatus`, `sortBy` (`mentions\|name\|lastSeen\|moodLift`), `moodMode`, `mode` | `{ total, unreviewedCount, reviewedCount, blocklistCount, baselineMood, baselineMeaningfulness, items: EntitySummaryRecord[] }` |
| `POST` | `/api/deuxcer/entities` | `{ canonicalName, entityType, aliases?, notes? }` | `EntityDetailResponse` |
| `GET` | `/api/deuxcer/entities/:id` | `:id`, `moodMode`, `mode` | `EntityDetailResponse` (KPIs, daily `YYYY-MM-DD` timeline, lift, co-occurring entities/activities, linked life events, aliases, mentioning bullets w/ `occurrenceCount`) |
| `POST` | `/api/deuxcer/entities/:id/scan` | `:id` | `EntityScanResult` (non-NER smart-case whole-word scan across all bullets for canonical name + aliases; persists `occurrence_count`) |
| `POST` | `/api/deuxcer/entities/bulk-delete` | `{ maxMentionsExclusive: number, entityType?: EntityType, addToBlocklist?: boolean }` | `BulkDeleteEntitiesResponse` (`deletedCount`, `blocklistedCount`, `deletedIds`) |
| `PUT` | `/api/deuxcer/entities/:id` | `{ canonicalName?, entityType?, notes?, reviewStatus? }` | `EntityDetailResponse` |
| `DELETE` | `/api/deuxcer/entities/:id` | `:id` | `{ deletedId: number }` |
| `POST` | `/api/deuxcer/entities/:id/aliases` | `{ aliasText }` | `EntityAliasRecord` |
| `DELETE` | `/api/deuxcer/entities/:id/aliases/:aliasId` | `:id`, `:aliasId` | `{ deletedAliasId: number }` |
| `POST` | `/api/deuxcer/entities/merge` | `{ sourceIds: number[], targetId: number }` | `EntityDetailResponse` |
| `GET` | `/api/deuxcer/entities/blocklist` | `mode` | `{ items: EntityBlocklistRecord[] }` |
| `POST` | `/api/deuxcer/entities/blocklist` | `{ term?, entityId?, reason? }` | `{ entry: EntityBlocklistRecord, deletedEntityId: number \| null }` |
| `DELETE` | `/api/deuxcer/entities/blocklist/:id` | `:id` | `{ deletedId: number }` |
| `POST` | `/api/deuxcer/bullets/:bulletId/entities` | `{ entityId?, canonicalName?, entityType? }` | `{ bulletId, mentions: BulletEntityTag[] }` |
| `DELETE` | `/api/deuxcer/bullets/:bulletId/entities/:entityId` | `:bulletId`, `:entityId` | `{ bulletId, mentions: BulletEntityTag[] }` |
| `GET` | `/api/deuxcer/entities/cleanup-relay/batch` | `priorityTier` (`high\|medium\|low\|singletons\|all_unreviewed`), `privacyMode` (`names_only\|ambiguous_snippets`), `limit` (`40\|80\|150\|250\|all`), `mode` | `CleanupRelayBatchResponse` (tier counts, local pre-filter noise suggestions, clusters, promptText) |
| `POST` | `/api/deuxcer/entities/cleanup-relay/preview` | `{ rawJson, priorityTier?, privacyMode? }` | `CleanupRelayPreviewResponse` (`valid`, `errors`, `warnings`, `highConfidence[]`, `mediumLowConfidence[]`, `summary`) |
| `POST` | `/api/deuxcer/entities/cleanup-relay/apply` | `{ rawJson, approvedActions, priorityTier, privacyMode, relayMode? }` | `CleanupRelayApplyResponse` (`batch`, `appliedCounts`) |
| `GET` | `/api/deuxcer/entities/cleanup-relay/batches` | `limit`, `mode` | `{ batches: CleanupBatchRecord[] }` |
| `POST` | `/api/deuxcer/entities/cleanup-relay/batches/:id/undo` | `:id` | `CleanupBatchUndoResponse` |
| `GET` | `/api/deuxcer/events/daily` | `q`, `dateFrom`, `dateTo`, `unpromotedOnly`, `page`, `pageSize`, `mode` | `DailyEventsStreamResponse` (`Significant events today:` bullets w/ promoted links & entity tags) |
| `GET` | `/api/deuxcer/events/life` | `q`, `category`, `dateFrom`, `dateTo`, `moodMode`, `mode` | `{ total, items: LifeEventSummaryRecord[] }` |
| `POST` | `/api/deuxcer/events/life` | `{ title, startDate, endDate?, category?, summary?, bulletIds?, entityIds? }` | `LifeEventDetailResponse` |
| `GET` | `/api/deuxcer/events/life/:id` | `:id`, `windowDays` (`7\|14\|30`), `moodMode`, `mode` | `LifeEventDetailResponse` (incl. `impact: { before, during, after, deltas }`) |
| `PUT` | `/api/deuxcer/events/life/:id` | `{ title?, startDate?, endDate?, category?, summary? }` | `LifeEventDetailResponse` |
| `DELETE` | `/api/deuxcer/events/life/:id` | `:id` | `{ deletedId: number }` |
| `POST` | `/api/deuxcer/events/life/:id/bullets` | `{ bulletId }` | `LifeEventDetailResponse` |
| `DELETE` | `/api/deuxcer/events/life/:id/bullets/:bulletId` | `:id`, `:bulletId` | `LifeEventDetailResponse` |
| `POST` | `/api/deuxcer/events/life/:id/entities` | `{ entityId }` | `LifeEventDetailResponse` |
| `DELETE` | `/api/deuxcer/events/life/:id/entities/:entityId` | `:id`, `:entityId` | `LifeEventDetailResponse` |
| `POST` | `/api/deuxcer/events/life/:id/aliases` | `{ aliasText }` | `LifeEventAliasRecord` (`201`) |
| `DELETE` | `/api/deuxcer/events/life/:id/aliases/:aliasId` | `:id`, `:aliasId` | `{ deletedAliasId: number }` |

### 5.3 Phase 3 Endpoints — Personal Wiki (`/api/deuxcer/wiki/*`)

> **Phase 2 Cross-Reference:** `EntityDetailResponse` and `LifeEventDetailResponse` (Section 5.2) expose `wikiPageId: number | null` so Entity and Life Event detail panes render **`Create Wiki Page`** vs. **`Open Wiki Page`** without extra round-trips.

| Method | Path | Request (Query / Body) | Response `data` DTO |
| --- | --- | --- | --- |
| `GET` | `/api/deuxcer/wiki` | `q`, `targetType` (`entity\|life_event`), `entityType`, `category`, `staleOnly` (`true\|false`), `sortBy` (`updated\|name\|mentions\|stale`), `mode` | `{ total, staleCount, items: WikiPageSummaryRecord[] }` |
| `POST` | `/api/deuxcer/wiki` | `{ targetType: "entity" \| "life_event", targetId: number }` | `WikiPageDetailResponse` *(idempotent: returns existing page if already created)* |
| `GET` | `/api/deuxcer/wiki/settings` | — | `{ customInstructions: string, typography: WikiTypographySettings }` |
| `PUT` | `/api/deuxcer/wiki/settings` | `{ customInstructions?: string, typography?: Partial<WikiTypographySettings> }` | `{ customInstructions: string, typography: WikiTypographySettings }` |
| `GET` | `/api/deuxcer/wiki/link-suggestions` | `q`, `limit` (default `15`), `mode` | `{ items: WikiLinkSuggestion[] }` *(Entities, aliases, Life Events w/ `hasWikiPage`)* |
| `GET` | `/api/deuxcer/wiki/by-target/:targetType/:targetId` | `:targetType`, `:targetId`, `moodMode`, `mode` | `{ exists: boolean, page: WikiPageDetailResponse \| null }` |
| `GET` | `/api/deuxcer/wiki/:id` | `:id`, `moodMode`, `mode` | `WikiPageDetailResponse` *(page, `customFacts[]`, `liveInfobox`, `resolvedLinks[]`, `backlinks[]`, `newMentionsCount`, `revisionCount`)* |
| `PUT` | `/api/deuxcer/wiki/:id` | `{ bodyMd?, customFacts?, summary?, source?: "manual" \| "prompt_relay", markDrafted?: boolean }` | `WikiPageDetailResponse` *(transactional save + `wiki_links` re-materialization + `wiki_revisions` snapshot)* |
| `DELETE` | `/api/deuxcer/wiki/:id` | `:id` | `{ deletedPageId: number }` *(preserves underlying Entity/Life Event)* |
| `GET` | `/api/deuxcer/wiki/:id/revisions` | `:id`, `limit` (default `30`), `mode` | `{ revisions: WikiRevisionRecord[] }` |
| `POST` | `/api/deuxcer/wiki/:id/revisions/:revId/restore` | `:id`, `:revId` | `WikiPageDetailResponse` *(snapshots restored state w/ `source = 'restore'` & re-materializes `wiki_links`)* |
| `POST` | `/api/deuxcer/wiki/:id/prompt-relay/generate` | `{ mode: "full" \| "incremental", letAiDecide: boolean, templateSections?: string[], customHeadings?: string[], maxBullets?: 25 \| 50 \| 100 \| number, includeAll?: boolean, excerptMode?: "focused" \| "full", dateFrom?: string, dateTo?: string }` | `WikiPromptRelayGenerateResponse` (`promptText`, `includedBulletsCount`, `totalAvailableBullets`, `anchorCount`, `estimatedTokens`, `excerptMode`, `headerStats`, `coOccurringNames[]`, `templateGroup`, `mode`) |
| `POST` | `/api/deuxcer/wiki/:id/prompt-relay/preview` | `{ rawJson: string }` *(accepts `{ rawMarkdown }` alias; expects hybrid ` ```json [...] ``` ` + raw Markdown, or legacy `{ info, bodyMd }` JSON)* | `WikiPromptRelayPreviewResponse` (`cleanedMarkdown`, `diffLines[]`, `stats`, `proposedInfo[]`, `currentInfo[]`, `infoDiff[]`, `resolvedLinks[]`, `dateCitations[]`) |

### 5.4 Phase 4 REST API Contracts — `/api/deuxcer/rag/*` *(Ollama & Semantic Search Removed in `006_remove_semantic_and_ollama`)*

| Method | Path | Request / Query | Response (`data`) |
| --- | --- | --- | --- |
| `POST` | `/api/deuxcer/rag/plan` | `{ question: string }` | `RagRetrievalPlan` (`keywords[]`, `entityIds[]`, `lifeEventIds[]`, `wikiPageIds[]`, `dateRanges[]`) |
| `POST` | `/api/deuxcer/rag/generate` | `{ question, plan, includeCrossRefs, includeStatsSnapshot, wikiFirstCompression, maxBullets, includeAll, excerptMode, fullDayLimit, pinnedDates[], excludedBulletIds[] }` | `RagPromptGenerateResponse` (`promptText`, `estimatedTokens`, `includedBulletsCount`, `totalAvailableBullets`, `fullDaysCount`, `statsSnapshot`, `evidenceItems[]` w/ match-reason badges & snippets, `retrievalMode: "fts"`) |
| `GET` | `/api/deuxcer/rag/presets` | `mode` | `{ presets: RagQueryPresetRecord[] }` |
| `POST` | `/api/deuxcer/rag/presets` | `{ name, question, plan }` | `RagQueryPresetRecord` |
| `PUT` | `/api/deuxcer/rag/presets/:id` | `{ name?, question?, plan? }` | `RagQueryPresetRecord` |
| `DELETE` | `/api/deuxcer/rag/presets/:id` | `:id` | `{ deletedId: number }` |

### 5.5 Phases 6–8 REST API Contracts — `/api/deuxcer/tasks/*` *(Phase 6 Implemented; All Except Notion Import Run Offline via `SqlDb`)*

> **Offline-First Parity (`FR-TASK-07`, `FR-TASK2-05`, `FR-TSTAT-05`):** In Live PWA mode, `src/api/client.ts` routes every `/api/deuxcer/tasks/*` endpoint below **directly to the local SQLite-WASM (`opfs-sahpool`) Web Worker** with zero network traffic. The Express router exposes the exact same contracts for server-fallback mode, tests, and the online-only Notion migration endpoints (`/tasks/import/notion/*`).

| Phase | Method | Path | Request (Query / Body) | Response `data` DTO |
| --- | --- | --- | --- | --- |
| **P6** | `GET` | `/api/deuxcer/tasks/terms` | `includeArchived?`, `mode` | `{ terms: TaskTermRecord[] }` |
| **P6** | `POST` | `/api/deuxcer/tasks/terms` | `{ name, startDate?, endDate? }` | `TaskTermRecord` |
| **P6** | `PUT` | `/api/deuxcer/tasks/terms/:id` | `{ name?, startDate?, endDate?, isArchived? }` | `TaskTermRecord` |
| **P6** | `POST` | `/api/deuxcer/tasks/terms/:id/archive` | `{ archiveProjects?: boolean }` | `{ term: TaskTermRecord, archivedProjectCount: number }` |
| **P6** | `DELETE` | `/api/deuxcer/tasks/terms/:id` | `:id` | `{ deletedId: number }` |
| **P6** | `GET` | `/api/deuxcer/tasks/projects` | `termId?`, `kind?`, `status?`, `includeArchived?`, `mode` | `{ projects: TaskProjectSummaryRecord[], noProjectCounts }` |
| **P6** | `POST` | `/api/deuxcer/tasks/projects` | `{ name, kind?, termId?, status?, code?, colorHex?, notes? }` | `TaskProjectSummaryRecord` |
| **P6** | `PUT` | `/api/deuxcer/tasks/projects/:id` | `{ name?, kind?, termId?, status?, code?, colorHex?, notes? }` | `TaskProjectSummaryRecord` |
| **P6** | `DELETE` | `/api/deuxcer/tasks/projects/:id` | `:id` | `{ deletedId: number }` |
| **P6** | `GET` | `/api/deuxcer/tasks` | `view` (`today\|tomorrow\|upcoming\|project\|all`), `todaySubtab?` (`active\|done`), `projectId?`, `priority?`, `taskType?`, `dateFrom?`, `dateTo?`, `q?`, `localToday` (`YYYY-MM-DD`), `mode` | `TasksListResponse` (`tasks[]`, `overdueTasks[]`, `unscheduledTasks[]`, `todayDoneCompletions[]`, `upcomingAssessments[]`) |
| **P6** | `POST` | `/api/deuxcer/tasks` | `{ title, projectId?, parentTaskId?, priority?, taskType?, doDate?, dueDate?, effortMinutes?, description?, recurrence? }` | `TaskRecord` |
| **P6** | `POST` | `/api/deuxcer/tasks/quick-capture` | `{ rawText: string, localToday: string, overrides?: Partial<CreateTaskRequest> }` | `{ task: TaskRecord, parsedTokens }` |
| **P6** | `PUT` | `/api/deuxcer/tasks/:id` | Partial task fields | `TaskRecord` |
| **P6** | `DELETE` | `/api/deuxcer/tasks/:id` | `:id` | `{ deletedId: number }` |
| **P6** | `POST` | `/api/deuxcer/tasks/:id/complete` | `{ localToday: string }` | `{ task: TaskRecord, completion: TaskCompletionRecord, undoToken: string }` |
| **P6** | `POST` | `/api/deuxcer/tasks/:id/uncomplete` | `{ completionId?: number, restoreDoDate?: string \| null, restoreDueDate?: string \| null }` | `{ task: TaskRecord, removedCompletionId: number \| null }` |
| **P6** | `POST` | `/api/deuxcer/tasks/reschedule-overdue` | `{ targetDate: string, localToday: string }` | `{ updatedCount: number, taskIds: number[] }` |
| **P7** | `POST` | `/api/deuxcer/tasks/batch` | `{ taskIds: number[], action: "complete" \| "reschedule" \| "set_project" \| "set_priority" \| "duplicate" \| "delete", localToday?, doDate?, dueDate?, clearDoDate?, clearDueDate?, projectId?, priority? }` (`>= 1` task ID, main or subtask; `duplicate` clones exact metadata as open `todo`, cloning child subtasks and deduplicating parent+child selections) | `{ affectedCount: number, taskIds: number[], createdTaskIds?: number[] }` |
| **P7** | `POST` | `/api/deuxcer/tasks/batch-import-relay/generate` | `{ rawInput, pacingRules, startDate, hardDeadline?, targetProjectId?, defaultTaskType?, outputMode, parentTaskTitle?, includeWorkload, calendarDays? }` | `TaskBatchRelayGenerateResponse` (`promptText`, `estimatedTokens`, `calendarDays`, `startDate`, `endDate`, `workloadDaysIncluded`, `workloadSnapshot[]`) |
| **P7** | `POST` | `/api/deuxcer/tasks/batch-import-relay/preview` | `{ rawJson: string, defaultProjectId?, defaultTaskType?, dayShift?: number }` | `TaskBatchRelayPreviewResponse` (`valid`, `errors[]`, `warnings[]`, `parentTitle`, `items[]`, `byDate[]`, `totalProposedEffortMinutes`) |
| **P7** | `POST` | `/api/deuxcer/tasks/batch-import-relay/apply` | `{ items[], outputMode, targetProjectId?, parentTaskTitle?, defaultTaskType?, label?, rawInputSummary? }` | `TaskBatchRelayApplyResponse` (`batch`, `createdTaskCount`, `parentTaskId`) |
| **P7** | `GET` | `/api/deuxcer/tasks/batch-import-relay/batches` | `limit?` | `{ batches: TaskImportBatchRecord[] }` |
| **P7** | `POST` | `/api/deuxcer/tasks/batch-import-relay/batches/:id/undo` | `:id` | `{ batch: TaskImportBatchRecord, deletedTaskCount: number }` |
| **P7** | `POST` | `/api/deuxcer/tasks/import/notion/preview` | `{ token, rootPageId?, tasksDatabaseId?, projectsDatabaseId?, tzOffsetMinutes? }` *(Online-Only)* | `NotionTaskImportPreview` (`workspaceName`, `botName`, `rootPageTitle`, `tasksDatabaseTitle`, `projectsDatabaseTitle`, active/open found/new/existing counts, skipped counts, `sampleProjects[]`, `sampleTasks[]`) |
| **P7** | `POST` | `/api/deuxcer/tasks/import/notion/apply` | `{ token, rootPageId?, tasksDatabaseId?, projectsDatabaseId?, tzOffsetMinutes? }` *(Online-Only)* | `NotionTaskImportResult` (`batch`, `workspaceName`, `projectsImported`, `tasksImported`, `subtasksImported`, skipped counts) |
| **P8** | `GET` | `/api/deuxcer/tasks/analytics` | `range` (`7d\|30d\|90d\|365d\|all\|custom`), `dateFrom?`, `dateTo?`, `granularity` (`day\|week\|month`), `projectId?`, `priority?`, `taskType?`, `cadence?`, `q?`, `localToday`, `mode` | `TaskAnalyticsResponse` (`summary`, `trends[]`, `breakdowns`, `filterOptions`, `completedTasks[]`) |

---

## 6. UI Architecture, Wireframes & Techno Dark-Green Design System

### 6.1 Design Tokens (Scoped Under `.dc-root`)

Modernistic **techno dark green** aligned with Daylio's dark-green palette—crisp obsidian-pine surfaces, emerald/mint precision accents, structural hairlines, zero fuzzy neon glows.

| Token | Value | Role |
| --- | --- | --- |
| `--dc-bg-page` | `#0b110e` | Deep pine-obsidian canvas |
| `--dc-bg-card` | `#111a16` | Primary panel & card surface |
| `--dc-bg-raised` | `#17241e` | Segmented controls, elevated strips |
| `--dc-bg-hover` | `#1e3028` | Control hover surface |
| `--dc-bg-row-hover` | `#15211b` | Table/ledger row hover |
| `--dc-border-hairline` | `rgba(167, 243, 208, 0.09)` | Subtle dividers & card outlines |
| `--dc-border-control` | `rgba(167, 243, 208, 0.16)` | Inputs, buttons, dropdowns |
| `--dc-border-strong` | `rgba(167, 243, 208, 0.28)` | Active/hover control borders |
| `--dc-text-primary` | `#ecf5f0` | Headings, KPI numerals, primary copy |
| `--dc-text-secondary` | `#a7bdb2` | Labels, metadata, table values |
| `--dc-text-muted` | `#8ca69a` | Captions, axis ticks, timestamps (WCAG AA ≥ 5.4:1 on hover/tinted surfaces) |
| `--dc-accent` | `#10b981` | Daylio emerald primary accent |
| `--dc-accent-hover` | `#34d399` | Hover/active emerald accent |
| `--dc-accent-soft` | `rgba(16, 185, 129, 0.14)` | Active pill/selection wash |
| `--dc-accent-border` | `rgba(16, 185, 129, 0.42)` | Selected focus/active ring |
| `--dc-mood-5` .. `--dc-mood-1` | `#10b981` · `#84cc16` · `#d9a441` · `#e07a3f` · `#e05252` | 5-tier mood scale (`5` rad → `1` awful) |
| `--dc-font-sans` / `--dc-font-mono` | `"IBM Plex Sans"` / `"IBM Plex Mono"` (`tabular-nums`) | Shared super-app typography |
| `--dc-radius-*` | `4px` (xs) · `8px` (control) · `12px` (card) · `16px` (modal) | Shared nested radius grammar |

Shared super-app details: `28x28` `brand-notch` mark in the header, `1px` crisp borders, `cubic-bezier(0.22, 1, 0.36, 1)` transitions honoring `prefers-reduced-motion`, WCAG AA dark-surface contrast (incl. muted `.dc-btn-primary:disabled` and capped correlation alpha `0.42`), keyboard-accessible focus rings (`2px solid var(--dc-accent)`), shared `useModalFocusTrap` hook across all 7 dialogs/drawers (initial focus on closed→open transition only, Tab cycle trap, top-layer Escape, return focus, `onMouseDown` backdrop dismiss), inline confirmation banners (`.dc-btn-danger`) on irreversible Delete/Blocklist/Merge/Reset/Clear actions, and dynamic `--dc-topbar-height` clearance for sticky bars, Wiki Infobox, and TOC anchors.

### 6.2 Wireframes

#### A. Overview Dashboard View

```text
+-----------------------------------------------------------------------------+
| [Notch] DeuxCer · Synced 14:22 · 513 entries / 265 days   [Overview|Explorer]|
|                                         [Demo|Live] [Import] [Sync] [Settings]|
+-----------------------------------------------------------------------------+
| [7D|30D|90D|1Y|All|Custom]  [Day|Wk|Mo]  [Adjusted|Raw]  [Mood v] [Activity v] [Reset]|
+-----------------------------------------------------------------------------+
| (Optional when carried over) [Search: "gym" x] [Bullets: event x] [Date x] [Clear all]|
+-----------------------------------------------------------------------------+
| [Entries/Days] [Streak]   [Avg Mood Δ] [Meaning %] [Avg Words] [Top Mood/Act]|
|  513 / 265      14d/42d    3.48 (+0.14) 41.2%       418 w       meh / coffee |
+-----------------------------------------------------------------------------+
| Multi-Series Trend Chart (1.85fr)              | Mood Distribution (1fr)     |
| - Mood (emerald line)                          | 5 Rad         [===  ]  1%   |
| - Meaningful % (dashed mint)                   | 4 Good/Succ   [=====] 42%   |
| - Selectable overlays [Meaning%][Words][Scales]| 3 Meh         [==== ] 45%   |
|   (interactive SVG + crosshair tooltip)        | 2 Bad/Anx     [==   ] 11%   |
|                                                | 1 Awful       [=    ]  1%   |
+-----------------------------------------------------------------------------+
| Calendar Heatmap (1.4fr)                       | Day-of-Week Profile (1fr)   |
| [Mood | Meaningful | Words] Mon..Sun grid      | Mon..Sun horizontal bars    |
|  Click any cell -> opens Day Reader Drawer     | (avg mood + entry count)    |
+-----------------------------------------------------------------------------+
| Activity Analytics & Mood Lift (1.2fr)         | Scale Correlations (1fr)    |
| Min n: [3 v]   Search activity...              | Sparklines + Pearson r grid |
| Activity      n    Avg   Lift    Meaning%      | (Mood, Meaning, Words,      |
| exercise     42   3.92  +0.51    48.0%         |  Scales; low-n if n < 5)    |
+-----------------------------------------------------------------------------+
```

#### B. Journal & Bullet Explorer + Day Reader Drawer

```text
+----------------------------------------------------+------------------------+
| [🔍 Search notes & bullets...]  [Analyze in Overview]| Day Reader: 2026-12-20 |
| [All] [Accomp] [Event] [Gratitude] [Worry] [Main]  | Sunday · 2 entries     |
| [Mood v] [Activity v] [Scale v] [Date picker x][Open]| Raw: 3.50  Adj: 3.80   |
+----------------------------------------------------+------------------------+
| 2026-12-20 · 21:49 · meh (3 -> 3.30) [accomplish.] | 22:12 · successful (4) |
|   CNB: Accomplished Module 8 and Module 9.         |   30% meaningful       |
| 2026-12-20 · 21:49 · meh (3 -> 3.30) [event]       |------------------------|
|   Went to the Plus Ultra Fitness Gym.              | 21:49 · meh · 482 words|
| 2026-12-19 · 15:41 · meh (3.00)      [gratitude]   |   Raw 3.0 -> Adj 3.3   |
|   My parents for their support.                    |   (exercise +0.3)      |
|                                                    |   Productivity: 4/7    |
|            [< Prev]  Page 1 of 12  [Next >]        |   Energy: 3/7          |
|                                                    |   • Accomplishments...   |
|                                                    |   • Significant events...|
+----------------------------------------------------+------------------------+
```

#### C. Import & Settings Modals
- **Import Modal:** Drag-and-drop CSV zone + quick `"Sync Google Drive"` button (Local Folder card removed in `v4.2`) + live import summary banner + recent `import_runs` audit table (historical `'local_folder'` rows still labeled cleanly for migrated DBs).
- **Settings Modal:**
  1. **Sync & Account:** Two clear cards: (a) **Google Account & Cross-Device App Backup** (signed-in profile, Drive `appDataFolder` status, Backup Now, Restore from Cloud, Download `.db.gz`, Upload & Restore `.db`/`.db.gz`, Sign Out, and one-click "Import existing local DB" migration CTA when running locally with a legacy `data/deuxcer.db`); (b) **Daylio Journal CSV Sync** (per-user link-shared Google Drive folder URL stored in SQLite `app_settings`, Test, Save, Clear — zero Local Folder UI).
  2. **Moods:** Editable `name → score (1–5)` table with highlighted unmapped moods banner and `"Save & Re-parse"` action.
  3. **Activity Offsets:** Searchable activity list with numeric `+/-` offset inputs, instant preview hint (`clamp 1–5`), per-row reset, and `"Reset All to 0"`.
  4. **Parsing Rules:** Editable `bullet_header_rules` and `regex_metric_rules` (with live regex validation and `"Re-parse All Entries"` button).
  5. **Wiki:** Wiki typography settings and global Custom Prompt Instructions (the former `RAG & AI` tab for Ollama & semantic embeddings was removed in migration `006_remove_semantic_and_ollama`).

#### H. Phase 5 — Authentication, Tenant Isolation & Drive `appDataFolder` Cloud Sync (`v4.2`)

- **Central Auth DB (`<dataDir>/auth.db`):**
  - `users(id, google_sub UNIQUE, email, name, avatar_url, encrypted_refresh_token, encrypted_access_token, access_token_expires_at, token_scopes, created_at, updated_at, last_login_at)`
  - `sessions(id, user_id REFERENCES users(id) ON DELETE CASCADE, token_hash UNIQUE, expires_at, created_at, last_seen_at)`
  - `oauth_states(state PRIMARY KEY, code_verifier, return_to, expires_at, created_at)`
  - `user_sync_state(user_id PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, status, dirty, local_revision, base_remote_revision, remote_revision, remote_sha256, remote_modified_at, remote_size_bytes, remote_entry_count, last_synced_at, last_pulled_at, last_pushed_at, conflict_json, last_error, updated_at)`
- **Crypto (`server/src/auth/crypto.ts`):** AES-256-GCM (`v1:<iv_b64url>:<tag_b64url>:<ct_b64url>`) for OAuth tokens at rest, PKCE S256 (`code_verifier` / `code_challenge`), and SHA-256 session token hashing (`deuxcer_session` HTTP-only, `SameSite=Lax`, `Secure` over HTTPS).
- **Per-User SQLite Pool (`server/src/db/userDbManager.ts`):** Maps each user's `googleSub` to `<dataDir>/users/<sha256(sub).slice(0,32)>/deuxcer.db`, maintains an LRU pool of open `DatabaseSync` handles + per-user `AsyncJobRunner`, and serializes backup/restore/swap operations via an exclusive per-user async lock (`withUserLock`, `replaceUserDatabaseFile`).
- **Drive App Backup (`server/src/sync/`):**
  - `driveAppDataClient.ts`: Reads/writes `deuxcer-backup.db.gz` and `deuxcer-manifest.json` in `spaces=appDataFolder`, refreshing expired access tokens automatically and marking `reauth_required` on `invalid_grant`.
  - `dbSnapshot.ts`: Creates atomic `VACUUM INTO` snapshots (clearing transient `background_jobs` rows on the snapshot copy before gzipping), and validates uploaded/downloaded `.db`/`.db.gz` files (magic bytes, SQLite header, core DeuxCer tables, `PRAGMA integrity_check`) before atomic file swap.
  - `syncManager.ts`: Auto-pulls on sign-in when Drive revision > local revision (or sets conflict if both diverged), marks dirty and schedules a ~15s debounced auto-backup after every Live write & background job completion, and exposes manual `push`, `pull`, `resolveConflict("keep_local" | "use_cloud")`, `exportBackupGz`, `restoreFromBuffer`, and `claimLegacyLocalDb` (copying `data/deuxcer.db` without modifying it + migrating `gdriveFolderUrl` from `.deuxcer.local.json`).
- **REST API Additions:**
  - Auth: `GET /api/auth/me`, `GET /api/auth/google/start`, `GET /api/auth/google/callback`, `POST /api/auth/logout`.
  - Cloud Sync (authenticated Live only): `GET /api/deuxcer/cloud-sync/status`, `POST /api/deuxcer/cloud-sync/push`, `POST /api/deuxcer/cloud-sync/pull`, `POST /api/deuxcer/cloud-sync/resolve`, `GET /api/deuxcer/cloud-sync/export`, `POST /api/deuxcer/cloud-sync/restore`, `POST /api/deuxcer/cloud-sync/claim-legacy`.
- **Signed-Out & Signed-In UX:** Signed-out visitors auto-load Demo Mode; clicking Live or "Sign in with Google" opens `SignInModal`; signed-in users see an Account & Cloud Sync popover in `HeaderBar` and `SyncConflictBanner` above the main workspace whenever a conflict is active.

#### I. Phase 5 Part B — Local-First SQLite-WASM OPFS Engine, LWW Sync & Android PWA (`v5.0`)

- **Universal SQLite Core (`shared/` + `server/src/rag/ragVectorStore.ts`):**
  - `shared/sqlDb.ts` defines `SqlDb` (`exec`, `prepare().get/all/run`, `close?`) and `withTransaction()`, structurally satisfied by Node `DatabaseSync` and adapted for `@sqlite.org/sqlite-wasm` in `src/local/wasmSqlDb.ts`.
  - `shared/cryptoUtils.ts` provides pure synchronous FIPS 180-4 `sha256HexSync()` and `randomUuid()`, eliminating `node:crypto` from browser-shared modules.
  - `server/src/rag/ragVectorStore.ts` splits browser-safe cosine similarity, RRF, and `local-hash-v1` deterministic embeddings out of `ragEmbeddings.ts` so `@huggingface/transformers` never enters the browser worker bundle.
- **Browser SQLite-WASM Web Worker (`src/local/`):**
  - `sqliteWorker.ts` runs `@sqlite.org/sqlite-wasm` with FTS5 persisted in OPFS via `opfs-sahpool` (`directory: "/deuxcer-opfs"`, `initialCapacity: 8`, retry backoff on fast reload contention, `pagehide` worker termination for immediate SyncAccessHandle release) — requiring zero `SharedArrayBuffer` / COOP-COEP headers.
  - `compression.ts` compresses/decompresses `.db.gz` snapshots natively using `CompressionStream("gzip")` / `DecompressionStream("gzip")`.
  - `localEngine.ts` coordinates worker RPCs, calls `navigator.storage.persist()` on first Live boot, persists `deuxcer:offline-state:v1` auth/sync cache in `localStorage` for offline cold launch straight into Live Mode, preserves offline edits if the session expires on reconnect, wipes OPFS on explicit Sign Out or account switch, and bridges online-only heavy actions (`Run NER`, `Re-index Embeddings`, `Sync Daylio Drive Folder`) via flush → server execute → pull `.db.gz`.
- **Last-Write-Wins (LWW) Snapshot Sync & 1-Copy Rolling Safety Net:**
  - Endpoints: `GET /api/deuxcer/cloud-sync/head` (returns remote revision, `sha256`, `updatedAt`, `serverTime`, `hasRemotePrev`), `GET /api/deuxcer/cloud-sync/snapshot`, `POST /api/deuxcer/cloud-sync/snapshot` (LWW arbitration + Drive `deuxcer-backup-prev.db.gz` / server `prev.db` archival), `GET /api/deuxcer/cloud-sync/prev-snapshot`, `POST /api/deuxcer/cloud-sync/recover-prev`.
  - `shared/lwwSync.ts` (`decideLwwSyncAction`) normalizes `localUpdatedAt` using `serverTime - clientTime` clock-skew offset, fast-forwards single-device edits, and resolves diverged edits automatically via LWW without blocking modals — quietly saving `/prev.db` (OPFS) or `deuxcer-backup-prev.db.gz` (Drive), emitting a non-blocking `"Synced — newer copy applied"` toast, and exposing **Recover Previous Snapshot** inside Settings → **Sync & Account**.
- **Installable Android PWA Shell & Mobile UX (`<= 768px`):**
  - `public/manifest.webmanifest` (`display: "standalone"`, `#0b120e` theme/background, `192`/`512`/maskable dark-emerald icons) + build-time Vite `deuxcerPwaPrecachePlugin` emitting `precache-manifest.json` + `public/sw.js` precaching the full app shell, IBM Plex fonts, and `sqlite3-*.wasm`.
- **Unified Local-First UI Polish (`2026-12-30`):**
  - **Shared Prompt Components (`src/components/prompt/`):** `PromptContextChips`, `PromptPackingBar`, and `PromptEvidencePreview` unify Ask Your Journals and Wiki Prompt Relay (with collapsible extra context + `lockedSubjectLabel` + date range row in Wiki, wrapping non-overflowing `.dc-rag-token-meter`, and slim dark-green textarea scrollbars with transparent resize corners).
  - **Consistent Single-Row Desktop Top Bar (`> 768px`):** Keeps brand (`DeuxCer` + concise status `Live DB` / `Demo Sandbox` / `Empty DB` only — removing `"Offline-First Tasks"`, `"Student Demo Tasks"`, `"In-memory sample"`, and `"{N} entries / {M} days"`), left-grouped workspace + view tabs, right-aligned `Demo | Live`, compact icon-only `Import` / `Sync` / `Settings`, and compact `Sign in` / cloud account menu (hiding cloud badge text `<= 1180px`) on one row with zero wrapping or overflow across both `Tasks` and `Journal` modes.
- **Ultra-Compact 1-Row Mobile Top Bar (`<= 768px`):** Keeps `[Notch] DeuxCer [status dot]` left ↔ `Demo|Live` + icon-only `Settings` + `Sign in`/Account chip right; hides `Import` and `Sync` from the mobile top bar and surfaces them inside the Account Menu popover (when signed in) and Settings → **Sync & Account** quick actions; places active offline/unmapped badges in a conditional `.dc-header-status-subrow`.
  - **Responsive Alert Stacking (`<= 640px`):** All single/multi-button `.dc-alert` boxes wrap buttons inside `.dc-alert-actions` and stack vertically on narrow screens.
  - **Unified Heatmap Sizing & Crisp Outlines:** `.dc-heatmap-wrap` defines `--dc-hm-cell: 13px` (`16px` on `@media (max-width: 780px), (pointer: coarse)`) and `--dc-hm-gap: 3px`, driving rows, weekday ticks, cell dimensions, and CSS-calc month label offsets in both `CalendarHeatmap` and `EntityDailyHeatmap`, with crisp subtle borders on empty/filled cells and legend swatches (`is-outside` stays invisible/borderless).

#### D. Phase 2 — Entities Directory, Detail & Cleanup Relay Modal

```text
+-----------------------------------------------------------------------------+
| [Notch] DeuxCer ...         [Overview | Explorer | Entities | Events]       |
+-----------------------------------------------------------------------------+
| [🔍 Search entities... x] [All|Person|Organization|Location|Geopolitical|...|
|  Venue|Product|Event|Media|Group]   [All|Unrev|Rev]                         |
| [Sort v] [NER v] [Run NER] [Cleanup Relay] [Blocklist] [🗑] [+ New Entity]  |
+------------------------------------+----------------------------------------+
| Directory (38%)                    | Entity Detail: Elena  [Person] [Rev]   |
| Elena          Person  18  +0.32   | Aliases: [Ellie x] [+ Add alias]       |
| Northside Ath. Venue   14  +0.44   | [Scan Journals][Edit][Merge][Blocklist]|
| Harbor Park    Loc.     9  +0.18   | KPIs: 18 mentions | 15 days | +0.32 Δ  |
| Cedar St Roast Venue    7  +0.21   | Daily Mention Heatmap (click -> Day)   |
| Robotics Meetup Event   5  +0.48   | Co-occurring: Jordan (6), exercise (9) |
|                                    | Mentioning Bullets (highlighted, paged)|
|                                    |  2026-12-18 [accomp][2×] <Elena>...    |
+------------------------------------+----------------------------------------+
```

#### E. Phase 2 — Life Events & Daily Event Stream

```text
+-----------------------------------------------------------------------------+
| [Curated Life Events (4)] [Daily Event Stream (82)]   [+ New Life Event]    |
+------------------------------------+----------------------------------------+
| Curated Life Events                | Life Event: Autumn Architecture Sprint |
| • Autumn Sprint    Nov 10–18  proj | 2026-11-10 -> 2026-11-18 · [project]   |
| • Portland Call    Dec 02     soc  | Mood Impact (Window: [7d|14d|30d])     |
|                                    | [Before: 3.41] [During: 4.12 (+0.71)]  |
|                                    | [After:  3.88 (+0.47)] + scale deltas  |
|                                    | Linked Entities: [Elena] [Marcus] [+]  |
|                                    | Linked Bullets (click -> Day Reader)   |
+------------------------------------+----------------------------------------+
```

#### F. Phase 3 — Personal Wiki Hub, Split-Anatomy Reader/Editor & Onboarding

```text
+-----------------------------------------------------------------------------+
| [Notch] DeuxCer ...    [Overview | Explorer | Entities | Events | Wiki]     |
+-----------------------------------------------------------------------------+
| Wiki Hub: [🔍 Search wiki... x] [All|Entity|Life Event] [Has new mentions]  |
|           [Sort: Updated v]   (created Entity & Life Event pages only)      |
+-----------------------------------------------------------------------------+
| [Elena · Person · +3 new · 18m]   [Autumn Sprint · Event · 0 new · 6 bul.]  |
+-----------------------------------------------------------------------------+

Split-Anatomy Page (Read Mode):
+---------------------------------------------------+-------------------------+
| <- Wiki  Elena [Person] [View Entity] [+3 new] [E][P][R][Del]  (single row) |
+---------------------------------------------------+-------------------------+
| # Elena                                           | Live Infobox            |
|   Lead paragraph mentioning Jordan (active),      | Mentions / Days: 18/15d |
| Harbor Park (red link), and **Elena** (self-link) | First -> Last: .. -> .. |
| with unique superscript citations [1] [2] [1].    | Avg Mood: 3.84 (+0.32)  |
|---------------------------------------------------| Meaning: 48.2%          |
| [v Contents] 1. Background  2. Key Moments ...    | Co-occurring: Jordan    |
|---------------------------------------------------|-------------------------+
| ## Key Moments                                    | Info (revisable)        |
| ### Early Arc (white heading)                     | Role:   Teammate    [x] |
|   Indented body paragraph...                      | City:   Portland    [x] |
|---------------------------------------------------| [+ Add]                 |
| Backlinks (1): • Autumn Architecture Sprint       |                         |
+---------------------------------------------------+-------------------------+
*(Clicking [Revisions] hides Article Body & Backlinks and displays the Revisions panel + Info Diff in the main column.)*

Empty-Body Onboarding (newly created page):
| Live Infobox mounts immediately on right rail; article body shows:          |
| "This page has no article content yet."  [Open Prompt Relay] [Start Writing]|
```

#### G. Phase 4 — Floating `Ask` Button & Glass-Box RAG Prompt Generator Modal

```text
Across all tabs (bottom-right, position: fixed):                       [✨ Ask]

Modal (dc-modal-xl):
+-----------------------------------------------------------------------------+
| Ask Your Journals (RAG Prompt Generator)                                [×] |
| [Presets v] [Save Preset]                Embeddings: 1,687/1,687 [Update]   |
| [Ask anything about your journals...                 ] [Plan] [+ Ollama]    |
+-----------------------------------------------------------------------------+
| Editable Retrieval Plan                                                     |
|  Keywords:    [burnout x] [deadline x] [+ add]                              |
|  Wiki Pages:  [Autumn Sprint x] [Elena x] [Suggested: Sleep +]              |
|  Dates:       [2025-10-01 -> 2025-12-31 x] [+ date range]                   |
|  Context:     [x] Referenced journals (1-hop)   [x] Stats Snapshot          |
|               [x] Wiki-First Compression                                    |
+-----------------------------------------------------------------------------+
| Packing (always expanded, is-accent): [25|50|100|All*] [Focused*|Full] [10] |
| [v] Retrieved Evidence Preview (42 bullets · 8 full days · ~5,120 est. tok) |
|   • 2025-12-18 [Keyword][Entity] ...snippet...          [Full Day] [x]      |
|   • 2025-10-14 [Semantic][Ref from 2025-12-18] ...      [Full Day] [x]      |
+-----------------------------------------------------------------------------+
| Copy-Ready Prompt                                           [Copy Prompt]   |
| [System instructions + Stats Snapshot + Wiki context + Packed evidence...]  |
+-----------------------------------------------------------------------------+
```

#### H. Phases 6–8 — Tasks Workspace (`Tasks | Journal` Switcher, Quick Capture FAB, Batch Edit, Relay & Analytics)

```text
Header (Default Launch = Tasks -> Today):
+-----------------------------------------------------------------------------+
| [Notch] DeuxCer  [Tasks* | Journal]   [Today|Tomorrow|Upcoming|Projects|Ana]|
|                                       [Demo|Live] [Settings] [Account v]    |
+-----------------------------------------------------------------------------+
(Mobile <= 768px: Top bar moves [Demo|Live] into Account Menu so it stays 1 compact row:
 [Notch] DeuxCer · <-> [Tasks|Journal] [⚙] [Account/Sign in];
 Bottom bar swaps cleanly between Tasks (4 tabs in P6-7, +Analytics in P8) & Journal (5 tabs).)

Phase 6 — Tasks -> Today (Unified Active + Done, /unslop Quiet Rows):
+-----------------------------------------------------------------------------+
| Today · Thu, Dec 31                                      5 active · 2 done  |
+-----------------------------------------------------------------------------+
| [!] 2 overdue tasks                                      [Move to Today]    |
| Upcoming Assessments: [AppDev Finals · 4d (3/5)] [DisMath Quiz · 2d (1/2)]  |
+-----------------------------------------------------------------------------+
| Scheduled for today                                                     3   |
| ( ) Finish Lab 4                                    Do Today   Due Fri      |
|     💻 AppDev   ***   Assessment   ~1h                                      |
| ( ) Review Flashcards                               Do Today                |
|     📚 DisMath   Study   ↻ Daily                                            |
|     └─ ( ) Chapter 5 deck                                       Do Today    |
|     └─ [+ Add Task]                                                         |
| [+ Add Task]                                                                |
+-----------------------------------------------------------------------------+
| Completed today                                                         2   |
| (✓) Morning run (no strikethrough, click check -> restore)       07:15 AM   |
+-----------------------------------------------------------------------------+
Bottom-right FAB (Tasks workspace only, mirrors Ask in Journal):         [(+)]

Expanded Quick Capture Popover (upward @ / ! / # / ~ / sub: autocomplete):
+-----------------------------------------------------------------------------+
| [Finish Lab 4 @AppDev !high #assessment ~1h due:1/8 every day        ][Add] |
| [Date ▾] [Project ▾] [Parent ▾] [Priority ▾] [General ▾] [Effort ▾]         |
+-----------------------------------------------------------------------------+

Phase 7 — Minimalist Icon-First Batch Edit Bar (Today / Tomorrow / Upcoming / Project):
  Top toolbar: [List|Calendar icon-only]   [Select icon] [Batch Import icon]
  Sticky bottom bar (appears when >= 1 main task or subtask selected):
+-----------------------------------------------------------------------------+
| [3]  [✓ Done] [📅 Date] [📁 Proj] [⚑ Prio] [⧉ Copy] [🗑 Del]   [All] [×]    |
+-----------------------------------------------------------------------------+

Phase 8 — Tasks -> Analytics (100% Offline SqlDb):
+-----------------------------------------------------------------------------+
| [7D|30D|90D|1Y|All] [Day|Wk|Mo] [Project v] [Priority v] [Type v] [🔍]      |
+-----------------------------------------------------------------------------+
| [Done: 142] [Rate: 78%] [Streak: 9d] [Median: 1.8d] [On-Time: 86%]          |
| [Stacked Priority Completion Trend Chart (SVG)]                             |
| [By Project] [By Priority] [By Task Type] [Cadence] [Due Compliance] [DoW]  |
| [Searchable Completed Tasks Ledger (paginated, sortable)]                   |
+-----------------------------------------------------------------------------+
```

### 6.3 Frontend State Ownership

`App.tsx` owns shared state (`activeTab`, `mode`, `range`, `dateFrom`, `dateTo`, `granularity`, `moodMode`, `moodFilter`, `activityIds`, `selectedDayDate`, `modals`), **isolated Explorer filter state** (`explorerQuery` debounced `180ms`, `explorerBulletTypes`, `explorerScaleName`, `explorerScaleMin`, `explorerScaleMax`, `explorerSingleDate`), and **carried-over Overview filter state** (`overviewCarriedFilters`).

- Explorer filters remain isolated from Overview until the user explicitly clicks **`Analyze in Overview`**, which snapshots the active Explorer filters into `overviewCarriedFilters` and switches `activeTab` to `"overview"`.
- Dismissing any carried-over filter chip updates `overviewCarriedFilters` directly without leaving Overview.
- Picking a date preset in `FilterStrip` clears `explorerSingleDate` (and `overviewCarriedFilters.singleDate`); clicking `Reset` clears both shared filters and `overviewCarriedFilters`.
- Child views remain mostly stateless and receive typed DTOs plus callbacks, guarding async fetches with monotonically incrementing `requestSeqRef` (matching sibling apps) to prevent stale responses.

### 6.4 Journal Date References & Cross-Reference Arc Chart (`v3.4`)

- **Shared Parser (`shared/journalDateRefs.ts`):** Pure two-pass parser returning sorted non-overlapping `JournalDateRefSpan` entries (`{ start, end, isoDate, rawText }`). Pass 1 matches pure parentheticals (single-date links include outer `(...)`; two-date mentions keep outer parens balanced outside two links). Pass 2 matches mixed parentheticals and running prose `journal(s) of <Date>` (with optional leading `refer to` / `see` / `as described|elaborated|mentioned|noted|written in`). Supports full & abbreviated months, optional ordinals, strict `Date.UTC` validation, companion year/month sharing for two-date phrases, and cross-year inference (`<= entryDate`).
- **Inline Renderer (`src/components/JournalRefText.tsx`):** Used in `DayReaderDrawer` (bullets + plain-note fallback) and `ExplorerView` (reconstructing full text from `ExplorerSnippetSegment[]` and slicing `<mark className="dc-highlight">` tags cleanly inside `<button className="dc-journal-ref-link">`). Reuses `.dc-wiki-cite-tooltip` to show only `YYYY-MM-DD`, uses `display: inline` for natural multi-line wrapping, and calls `e.stopPropagation()` so Explorer row clicks never override target navigation.
- **Dashboard Payload (`JournalReferenceGraph` on `DashboardResponse`):** Built by `buildJournalReferenceGraph()` in `server/src/analytics/aggregator.ts`. Queries non-`accomplishment` bullets containing `"journal"` (case-insensitive), excludes same-day self-references (`sourceDate === targetDate`), deduplicates `(sourceDate, targetDate)` keeping a ~110-char context snippet, computes `longestSpanDays`, `mostReferencedDate`, and `inFilter` (`!hasActiveFilter || uniqueFilteredDates.has(sourceDate)`), and attaches all-time daily main word counts (`days: JournalReferenceDayBar[]`).
- **Arc Diagram (`src/components/JournalReferenceArcChart.tsx`):** Responsive SVG (`viewBox="0 0 1000 252"`) placed directly below `.dc-row-calendar` on Overview. Semicircular elliptical arcs (`ry = clamp(14, 160, dx * 0.34)`) use a log-scaled distance spectrum (`#818cf8 → #38bdf8 → #34d399 → #a3e635 → #fbbf24 → #fb7185`), sorted longest-first so shorter arcs sit on top for effortless hovering. Baseline strip alternates by year (`>= 400d`) or month (`< 400d`) above `sqrt`-scaled hanging inverted word-count bars (`maxHeight = 42px`). Hover spotlights connected arcs + shows a clamped floating tooltip; clicking an arc pins a footer bar with `Open Source` / `Open Target` buttons; clicking a baseline day bar opens Day Reader directly.

---

## 7. Testing & Verification Blueprint (Stage 4 Preview)

| Layer | Tool | Key Test Scenarios (Mapped to SRS IDs) |
| --- | --- | --- |
| **Unit** | Vitest | `csvParser`, `fingerprint`, `htmlBullets`, `scaleAndMetrics`, `moodMath`, `aggregator`, `journalDateRefs`, `phase2Entities`, `phase3Wiki` (all implemented & passing), plus planned `phase4Rag`: deterministic query planner (stopwords, quoted phrases, smart-case Entity/Alias/Life Event matching, natural-language date ranges), cosine similarity & Reciprocal Rank Fusion (`k = 60`), 1-hop cross-ref tagging, Stats Snapshot calculation, Wiki-First compression ordering, and `excludedBulletIds` / `pinnedDates` overrides (`FR-RAG-02`..`06`). |
| **Integration** | Vitest | Idempotent migrations `001`..`004b` and planned `005_rag_generator`; re-import & re-parse integrity; REST API envelopes; Demo isolation; `phase2EntitiesAndEvents`; `phase3Wiki`; plus planned `phase4Rag`: `rag_embeddings` upsert/hash-skip incremental job (`kind = 'rag_embed'`), FTS5-only fallback before indexing → hybrid upgrade after indexing, `rag_query_presets` CRUD, optional Ollama config persistence, and end-to-end `/api/deuxcer/rag/generate` (`FR-RAG-01`..`06`). |
| **E2E** | Playwright | 8 existing flows (`tests/e2e/deuxcer.spec.ts`) covering Phases 1–3, plus Phase 4–5B flows (incl. offline reload & mobile `390×844`), plus planned Phases 6–8 flows: default launch into `Tasks → Today`, Quick Capture FAB expansion/token parsing, fixed recurrence completion & Undo, `Select` batch edit bar, `Upcoming` Calendar toggle, Batch Import Relay JSON preview/apply/Undo, `Analytics` cross-filtering, and offline `context.setOffline(true)` verification for all 3 phases. |

---

## 8. Sign-Off Criteria

### Phase 2 — Entities & Life Events (Completed)
- [x] Additive migrations `003_entities_events`, `003b_ner_scanned_bullets`, and `003c_mention_occurrence_count` preserve live Phase 1/1.1 databases untouched.
- [x] Local ONNX NER + alias dictionary, Entity Cleanup Prompt Relay (w/ diff preview & batch undo), and Dual Event Model (w/ Before/During/After impact & Dashboard markers) implemented and verified.

### Phase 3 — Personal Wiki (Completed)
- [x] Additive migrations `004_personal_wiki` and `004b_life_event_aliases`, opt-in `Wiki` hub, split-anatomy read view with adjustable typography, TipTap editor, hybrid two-part Prompt Relay with draggable template ordering & Hybrid Full-Text Days, tight superscript citations, collision-safe links, backlinks, and revision restore implemented and verified.

### Phase 4 — Glass-Box RAG Prompt Generator (Completed & Reconciled)
- [x] Additive migration `005_rag_generator` (`rag_embeddings`, `rag_query_presets`, and optional `app_settings.rag_ollama_config`) with zero chat thread tables and zero cloud API keys implemented.
- [x] Fixed bottom-right floating **`Ask`** button opening the RAG Prompt Generator modal from any tab, with **Saved Query Presets** implemented.
- [x] Instant `< 15 ms` deterministic editable Retrieval Plan (keywords, entities/aliases/Life Events/Wiki pages, natural-language dates — `moodFilter`/`bulletTypes` cleanly removed) + optional **`Expand with Local Ollama`** button implemented.
- [x] Progressive day-level + Wiki local ONNX embeddings (`background_jobs` `kind = 'rag_embed'`, `Float32Array` BLOBs, `local-hash-v1` offline fallback, FTS5-only fallback → RRF hybrid upgrade) implemented.
### Phase 5 — Google OAuth, Tenant Isolation, Drive App Backup & Android Offline-First PWA (Completed)
- [x] Local Folder sync removed across Settings, Import Modal, backend config, and shared sync constants while keeping `'local_folder'` readable for historical `import_runs` rows.
- [x] Open Google OAuth 2.0 (`openid email profile drive.appdata`), `auth.db`, AES-256-GCM token encryption, per-user SQLite LRU pool (`UserDbManager`), `driveAppDataClient`, `dbSnapshot`, and `syncManager` (auto-pull, 15s debounced auto-backup, conflict detection/resolution, `.db`/`.db.gz` backup/restore, and legacy local DB claim) implemented and verified.
- [x] Signed-out auto-Demo UX, `SignInModal`, `HeaderBar` Account & Cloud Sync popover, `SyncConflictBanner`, and two-card Settings → Sync & Account UI implemented and verified.
- [x] Universal `SqlDb` core adapter, browser SQLite-WASM (`opfs-sahpool`) Web Worker, offline cold-launch auth cache, clock-skew-normalized LWW sync with 1-copy rolling safety snapshot (`prev.db` / `deuxcer-backup-prev.db.gz`) & **Recover Previous Snapshot**, online heavy-action bridge, installable PWA shell (`manifest.webmanifest`, SW precache, maskable icons), offline/sync pill, online-only feature gating, and mobile bottom tab bar (`<= 768px`) implemented and verified (`115/115` Vitest + `14/14` Playwright E2E including `390×844` offline cold reload and `768×1024` LWW recovery).
- [x] **QoL Polish (`2026-12-30`):** Compact mobile `.dc-topbar` (`<= 768px` hides verbose subtitle + shows `.dc-show-mobile-only` status dot + tighter padding/buttons; `<= 480px` hides `.dc-hide-xs` secondary Sign-in/Sync labels); multi-line auto-resizing `AskRagModal` question `<textarea>` (`Shift+Enter` newline, `Enter` to plan); Day Reader entity/alias highlight context (`DayReaderHighlightContext`, dismissible badge, `buildEntityHighlightSegments` passed into `JournalRefText` for bullets & plain-note fallback when opened from Entities mentions or daily heatmap); removed `.dc-chart-wrap { min-height: 240px }` → `min-height: 0` so `TrendChart` has zero bottom gap on narrow viewports.

### Phase 6 — DeuxCer Tasks MVP & UX Overhaul (Completed)
- [x] Additive migrations `007_tasks_module` + `007b_task_project_emoji` + `007c_task_project_default_priority` (`task_terms`, `task_projects` with `emoji` & `default_priority`, `tasks`, `task_completions`, `task_import_batches`) run cleanly on both Node `DatabaseSync` and browser SQLite-WASM (`opfs-sahpool`).
- [x] Instant local-first OPFS boot renders cached local tasks immediately (`0 ms`) on online reopen while auth revalidation and LWW cloud sync run asynchronously in the background.
- [x] Top-level `Tasks | Journal` switcher defaults to `Tasks → Today` on launch, moves `Demo | Live` into the Account menu on mobile (`<= 768px`) so the mobile top bar adds zero extra controls, swaps mobile bottom-bar tabs cleanly (4 Tasks tabs in Phases 6–7 vs. 5 Journal tabs), and keeps `Journal` uncluttered.
- [x] `/unslop` task rows with softened/desaturated date (`Do`, `Due`, `Overdue`) and priority asterisk (`*`–`****`) colors (secondary metadata dims uniformly to `opacity: 0.48` at rest / `0.72` overdue while checkbox & title stay `100%`, restored on desktop hover, focus-within, or mobile tap/hold), project emojis & custom `.dc-root`-portaled `EmojiPickerPopover` (~60 categorized emojis + search/custom paste + Clear), unified `"Project"` naming (Kind removed from UI), unified `ProjectDetailDrawer` modal opened from project cards or clickable task project indicators (with in-place `Edit` view, `←` Back arrow, and full-width `Academic term` / `Status` / `Default priority` dropdowns), unified `Today` (`Overdue`, `Scheduled for today`, and always-visible `Completed today ▾` sorted earliest to latest w/ past-focused `TaskDatePopover`, checkbox undo & no strikethrough), compact vertically-scrollable single-row **Upcoming Assessments** list (`max-height: 124px`; title, optional `1/2`, short `3d`, subject/project), **subtasks expanded by default that never stand alone** (active lists — `Today`, `Tomorrow`, `Upcoming`, `Calendar`, `Overdue`, `Unscheduled` — show only **open** subtasks via `attachSubtasks(..., { openOnly: true })` while parent counts e.g. `1/3` still reflect all subtasks; completed subtasks appear in `Completed today`, and full open+done subtasks remain visible inside `TaskDetailDrawer` and `ProjectDetailDrawer`; orphan subtasks wrapped under their real parent row showing only matching open subtasks) and inherit their parent task's priority by default at creation time (falling back to project `defaultPriority` if parent is `None`, overridable including `!none`), inline clickable `Do`/`Due` `.dc-root`-portaled calendar popover (`TaskDatePopover` w/ unified **`Do | Due`** tab switcher on task/subtask rows, subtle calendar icon on unscheduled rows, single-row `[Do|Due] [Today] [Tom] [+7d] [Clear]` with no dots, and preserved 2-column layout in `TaskDetailDrawer` without duplicate shortcut rows) inheriting dark-green tokens & IBM Plex typography, almost-flush Quick Capture popover (desktop `bottom: 8px; right: 86px`, mobile `bottom: calc(6px + env(safe-area-inset-bottom, 0px))`, balanced 3×2 mobile grid `<= 600px`, ellipsis-truncated `Project` chip) with two-way sync, project `defaultPriority` & parent priority auto-fill (overridable including `!none`), `do:tom` / `M/D` / `sub:` tokens, unified upward listbox autocomplete across all 6 chips & inline tokens (`Project`/`Parent` sorted `updatedAt DESC`, top 5 cap), Task Detail Drawer full-width downward unified `DropdownSelect` (`Status`, `Priority`, `Task type`, `Project`, new **`Parent`** field sorted `updatedAt DESC` + search when `> 8` items) & shared `TASK_EFFORT_PRESETS` (`15m`–`3h`, numeric input removed), contextual `+ Add Task` buttons (cursor before pre-filled tokens; subtask `+ Add Task` on `Tomorrow` defaults `do:tom`), `TaskDetailDrawer` always rendering all subtasks regardless of active tab using the exact same full `<TaskRow>` editor as `ProjectDetailDrawer` (priority stars, effort, clickable `Do`/`Due` dates via `TaskDatePopover`, subtle dimming, open subtasks sorted before done, wide `+ Add Task`, and icon-only `Select` batch editing), and Notion-style auto-save on edits.
- [x] **Offline-First Verified:** All Phase 6 reads/writes/recurrence/Quick Capture run 100% offline in browser SQLite-WASM OPFS (`0 ms`) and sync cleanly via Phase 5B LWW on reconnect.

### Phase 7 — Tasks Power Workflows & Imports (Planned)
- [ ] Minimalist icon-first UX (`List | Calendar`, `Select`, and `Batch Import Relay` icon-only top toolbar toggles; icons w/ tiny captions underneath in sticky batch bar), `Upcoming` Calendar plotting both `do_date` & `due_date` (desktop 2–3 truncated chips + `+N`, mobile dots), toggleable Task-only Batch Editing across `Today`, `Tomorrow`, `Upcoming`, `ProjectDetailDrawer`, and `TaskDetailDrawer`'s Subtasks section (`>= 1` task, main + subtasks, incl. **`Duplicate`** cloning child subtasks as open `todo`), AI Batch Import & Pacing Prompt Relay (unified raw input + natural-language pacing + 60–90d calendar anchor + optional workload snapshot + preset effort guidance + no auto-created projects + flat/brand-new parent-subtask mode + day-by-day preview w/ effort bars & `±N` shift + Undo Last Batch; accessible across all 4 tabs & `ProjectDetailDrawer`), and online-only One-Time Notion API Import (`Settings → Tasks`, active projects & non-Done tasks only, skipping Done tasks, Done/Archived projects, and subtasks of Done parents) verified.
- [ ] **Offline-First Verified:** Calendar, Batch Edit (incl. Duplicate), and AI Batch Import Relay run 100% offline in OPFS; One-Time Notion API Import disables cleanly offline and bridges via server online.

### Phase 8 — Task Analytics (Planned)
- [ ] `Tasks → Analytics` tab verified with global & filtered KPIs, streaks, Day/Week/Month stacked Priority trends, 7 attribute breakdowns (excluding `Smart List` and `Assignee`), and searchable completed ledger.
- [ ] **Offline-First Verified:** Full analytics aggregation and cross-filtering run 100% offline in browser SQLite-WASM OPFS (`0 ms`).
