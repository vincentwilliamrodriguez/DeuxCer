# PRD: Phase 2 — Entities & Life Events

| Field | Value |
| --- | --- |
| **Phase** | Phase 2 — Entities & Life Events |
| **Status** | Implemented — Verified in SRS `v1.9` |
| **Version** | `1.0` (synced with SRS `v1.9` / DESIGN `v4.2`) |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Raw Daylio journals mention hundreds of people, places, organizations, media, products, and multi-day life milestones buried inside bullet text. Searching manually only catches exact spelling matches and provides no aggregate mood lift, co-occurrence, or timeline context.

Phase 2 adds **local Named Entity Recognition (NER)** with alias resolution, a **zero-key Entity Cleanup Prompt Relay** for deduplicating messy extractions with any external LLM, a full **Entity Curation & Analytics** directory, and a **Dual Event Model** combining parsed daily `Significant events today:` bullets with curated multi-day **Life Events** overlaid on the Overview trend chart.

---

## 2. Goals

- Extract candidate entities locally with zero mandatory cloud API keys using `@huggingface/transformers` (ONNX) plus exact/smart-case alias dictionary matching.
- Let users clean up hundreds of unreviewed NER candidates safely and reversibly without exporting full journals.
- Provide rich per-entity analytics (occurrence-aware mention counts, daily mention heatmap, mood/meaningfulness lift, co-occurring entities/activities, highlighted mentioning bullets).
- Support both raw daily event streams and curated multi-day Life Events with aliases, linking, mood-impact windows, and trend-chart markers.
- Preserve all entity merges, aliases, blocklist entries, manual tags, and life events across Daylio CSV re-imports.

---

## 3. User Stories

### US-P2-01: Local Asynchronous NER Extraction
**Description:** As a user, I want to extract people, organizations, places, products, events, and media from my journal bullets locally without blocking the UI or paying for API keys.

**Acceptance Criteria:**
- [x] Runs local ONNX NER (`@huggingface/transformers`) plus alias dictionary matching inside an asynchronous `background_jobs` queue (`kind = 'ner_extract'`).
- [x] Supports incremental scanning (`new_only` via `ner_scanned_bullets` tracking) and full rescans (`all`).
- [x] Exposes live job progress polling and cancellation without crashing or blocking API reads.
- [x] Skips terms matching the user's `entity_blocklist`.
- [x] Typecheck and tests pass.
- [x] Verify in browser: **Run NER** shows progress status and populates the Entities directory.

### US-P2-02: Entity Curation, Friendly Type Labels & Similarity Merge
**Description:** As a user, I want to create, edit, re-type, alias, merge, blocklist, and bulk-clean entities quickly using readable labels.

**Acceptance Criteria:**
- [x] Displays concise single-word UI labels for all 9 entity types (`PERSON` → `Person`, `ORG` → `Organization`, `LOC` → `Location`, `GPE` → `Geopolitical`, `FAC` → `Venue`, `PRODUCT` → `Product`, `EVENT` → `Event`, `WORK_OF_ART` → `Media`, `NORP` → `Group`).
- [x] Merge target dropdown orders most similar entities first, then alphabetically; merge confirmation banner freezes source/target names and IDs to prevent accidental cross-entity merges.
- [x] Selecting or editing inside the entity detail pane never snaps selection back to a previous entity after directory refreshes.
- [x] **Mass Delete Low-Mention** modal filters entities with `mentionCount < N` (plus optional type filter) and blocklists terms by default on confirmation.
- [x] All destructive actions (Delete, Blocklist, Merge) require inline confirmation banners.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Entity CRUD, merge, alias add/remove, blocklist, and mass delete work cleanly without selection jumps.

### US-P2-03: Manual Bullet Tagging & Non-NER "Scan Journals"
**Description:** As a user, I want to manually tag entities inside Day Reader bullets and run a fast deterministic scan for an entity (and its aliases) across all journals without waiting on NER.

**Acceptance Criteria:**
- [x] Day Reader supports attaching/detaching entity tags on any bullet (with enlarged hitbox and instant inline **Undo** banner on detach).
- [x] Entity detail pane provides a **Scan Journals** button matching canonical name + all aliases using smart-case whole-word rules (`4+` chars case-insensitive, `1–3` chars case-sensitive).
- [x] Persists exact per-bullet `occurrence_count` into `bullet_entity_mentions` (`source = 'dictionary'`) while preserving `manual` and `ner` tags.
- [x] Typecheck and tests pass.
- [x] Verify in browser: **Scan Journals** updates mention count and populates mentioning bullets immediately.

### US-P2-04: Entity Directory & Analytics Detail View
**Description:** As a user, I want to inspect any entity's mention frequency over time, mood/meaningfulness impact, co-occurrences, and exact mentioning bullets.

**Acceptance Criteria:**
- [x] Entities directory is paginated for smooth performance on thousands of entities, with search aligned cleanly (right-aligned clear `×` button) and type/review-status filters.
- [x] Detail view displays occurrence-aware mentions & active days, first/last seen dates, adjusted avg mood & lift vs. baseline, meaningfulness % & delta, top co-occurring entities & activities, and linked Life Events.
- [x] Includes a **Daily Mention Timeline** calendar heatmap with crisp cell/swatch outlines and unified `--dc-hm-cell`/`--dc-hm-gap` sizing (no vertical overlap on touch/mobile viewports); clicking any active day opens the Day Reader Drawer.
- [x] Paginated **Mentioning Journal Bullets** list highlights matched canonical names and aliases inline and displays per-bullet `N×` occurrence badges; clicking a mentioning entry or daily heatmap cell opens the Day Reader Drawer with canonical name and alias mentions highlighted (and a dismissible highlight badge).
- [x] Typecheck and tests pass.
- [x] Verify in browser: Detail analytics, daily heatmap click-through, highlighting, and pagination render smoothly.

### US-P2-05: Zero-Key Entity Cleanup Prompt Relay
**Description:** As a user, I want to clean up noisy or duplicate entities using ChatGPT, Claude, or Gemini via copy-paste without exposing full journals or storing API keys.

**Acceptance Criteria:**
- [x] Pre-filters obvious noise locally (exact case/whitespace variants, weekdays, months, pure numbers) and clusters look-alike candidates next to existing reviewed canonicals.
- [x] Supports mention-count priority batches (`All Unreviewed`, `High 10+`, `Medium 5–9`, `Low 2–4`, `Singletons 1`) and configurable Batch Size (`40` default · `150` · `250` · `1000` · `All`, warning when `> 250`).
- [x] Privacy slider toggles between `Names + Counts Only` and `1 Snippet (Ambiguous)` (no full journal exports).
- [x] Generated prompt includes the full `CODE (Label)` reference table for all 9 entity types.
- [x] Validates pasted JSON cleanup plans (`merge`, `retype`, `blocklist`, `keep` with `high`/`medium`/`low` confidence) into a confidence-tiered diff preview.
- [x] Applies approved actions transactionally and stores full undo snapshots for 1-click batch undo in Batch History.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Modal switches priority/privacy/batch-size without resize flicker and previews/applies/undoes cleanup batches.

### US-P2-06: Dual Event Model, Aliases & Mood Impact
**Description:** As a user, I want to browse my daily `Significant events today:` stream and promote meaningful milestones into curated multi-day Life Events with aliases, links, and mood-impact analysis.

**Acceptance Criteria:**
- [x] Preserves parsed `Significant events today:` bullets as a browsable daily event stream.
- [x] Supports full CRUD for curated **Life Events** (`title`, `start_date`, optional `end_date`, `category`, `summary`, and searchable **aliases**).
- [x] Offers one-click promotion of daily event bullets or NER `EVENT` entities into curated Life Events, plus many-to-many linking to bullets and entities.
- [x] Computes and displays average mood, meaningfulness %, and scale scores for *before*, *during*, and *after* windows around each Life Event.
- [x] Overlays curated Life Events as subtle markers/bands on the Overview Trend Chart.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Events tab lists daily stream & curated Life Events, aliases save, and Trend Chart displays Life Event markers.

---

## 4. Functional Requirements

- **FR-ENT-01:** Local ONNX NER (`@huggingface/transformers`) + alias dictionary extraction running asynchronously via `background_jobs` with cancellation and progress polling.
- **FR-ENT-02:** Entity CRUD, aliases, similarity-first merge, concise single-word labels for all 9 NER types, low-mention mass delete modal, and blocklist.
- **FR-ENT-03:** Manual bullet entity attach/detach (with Undo) and per-entity non-NER **Scan Journals** storing smart-case whole-word `occurrence_count`.
- **FR-ENT-04:** Paginated Entity directory and analytics (occurrence counts, first/last seen, daily mention calendar heatmap, mood/meaningfulness lift, co-occurrences).
- **FR-ENT-05:** Paginated mentioning journal bullets drill-down with inline canonical/alias highlighting, `N×` count badges, and Day Reader highlight carry-over (including aliases) with a dismissible badge.
- **FR-ENT-06:** Zero-key Entity Cleanup Prompt Relay (local pre-filter, clustering, priority tiers, batch sizes `40 / 150 / 250 / 1000 / All`, privacy slider, confidence-tiered diff preview, transactional apply, and full batch undo).
- **FR-EVT-01:** Dual event model (daily `event` bullets + curated multi-day Life Events with user-managed aliases).
- **FR-EVT-02:** One-click promotion from daily bullets or `EVENT` entities into Life Events, with bullet/entity linking and alias CRUD.
- **FR-EVT-03:** Before / during / after mood, meaningfulness, and scale impact analytics for each Life Event.
- **FR-EVT-04:** Curated Life Event markers/bands overlaid on the Overview Trend Chart.

---

## 5. Non-Goals (Out of Scope)

- Mandatory cloud LLM API keys or in-app automated LLM runners for entity cleanup.
- Exporting full personal journals inside the Entity Cleanup Prompt Relay.
- Automatic deletion of unreviewed entities without explicit user approval.
- Long-form Wikipedia-style articles for entities or events (covered in Phase 3).

---

## 6. Design Considerations

- **Concise Labels:** Single-word entity type labels reduce cognitive load in chips and tables while preserving canonical NER codes (`PERSON`, `FAC`, etc.) in the backend and cleanup JSON.
- **Zero Layout Flicker:** Cleanup Relay controls reserve consistent spacing so toggling priority tiers or privacy slider does not blink/resize the modal.
- **Pagination:** Both the Entities directory and each entity's Mentioning Journal Bullets list paginate to keep DOM rendering snappy even with 3,900+ entities.
- **Custom Dropdowns & Spacing:** Zero native `<select>` elements; consistent `6px` spacing between `Cancel` and `Confirm` pairs in inline confirmation banners.

---

## 7. Technical Considerations

- **Migrations:** `003_entities_events`, `003b_ner_scanned_bullets`, `003c_mention_occurrence_count`, and `004b_life_event_aliases`.
- **Smart-Case Matching:** Shared helper `shared/smartMatch.ts` implements `4+` chars case-insensitive and `1–3` chars case-sensitive whole-word matching across Entity scanning, highlighting, Wiki linking, and RAG query planning.
- **Transaction Safety:** Cleanup batch apply and undo execute inside SQLite transactions using stored `undo_snapshot_json` rows in `entity_cleanup_batches`.
- **Memory Awareness:** On constrained hosts (e.g., Railway 1 GB free trial), heavy local ONNX NER runs are optional and isolated per-user via `AsyncJobRunner`.

---

## 8. Success Metrics

- Non-NER **Scan Journals** completes across thousands of bullets in `< 500 ms`.
- Cleanup Relay batch undo restores prior entity state, aliases, mentions, and blocklist entries with `0` orphaned references.
- Entities directory remains responsive with `3,900+` entities via pagination.
- All unit/integration tests (`phase2Entities.test.ts`, `phase2EntitiesAndEvents.test.ts`) and Playwright E2E flows pass.

---

## 9. Open Questions

None — Phase 2 is fully implemented, audited, and reconciled in `SRS.md v1.9`.
