# PRD: Phase 3 — Personal Wiki

| Field | Value |
| --- | --- |
| **Phase** | Phase 3 — Personal Wiki |
| **Status** | Implemented — Verified in SRS `v1.9` |
| **Version** | `1.0` (synced with SRS `v1.9` / DESIGN `v4.2`) |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Analytics and raw bullet lists tell *how often* a person, place, project, or life event appeared, but not the cohesive narrative behind them. Over months and years of journaling, manually synthesizing scattered mentions into a readable reference page is tedious.

Phase 3 adds an opt-in, Wikipedia-style **Personal Wiki** attached directly to DeuxCer's Entities and Life Events. It combines a clean split-anatomy read view with live auto-computed Infobox metrics, a TipTap WYSIWYG editor with `[[` autocomplete, a zero-key **Wiki Prompt Relay** that packs smartly selected journal evidence for external LLMs, active `[[Wiki-Links]]` and tight superscript Day Reader citations, live Backlinks, and full revision history with 1-click restore.

---

## 2. Goals

- Keep the Wiki strictly opt-in (zero auto-generated clutter pages until a user explicitly creates one).
- Render authentic, highly readable encyclopedia-style articles backed by canonical Markdown (`body_md`) and always-fresh Infobox statistics.
- Enable rich manual editing alongside a zero-key Prompt Relay capable of drafting full pages or incremental updates from only new mentions.
- Prevent tracking meta-jargon, unsupported Markdown tables, and broken citations from polluting written prose.
- Maintain complete editability and reversibility via timestamped revision snapshots of both `Info` facts and article body.

---

## 3. User Stories

### US-P3-01: Opt-In Wiki Page Lifecycle & Hub
**Description:** As a user, I want to create wiki pages only for Entities and Life Events I care about and browse them from a dedicated `Wiki` hub.

**Acceptance Criteria:**
- [x] Zero wiki pages exist by default.
- [x] Every Entity and Life Event detail pane shows **Create Wiki Page** (switching to **Open Wiki Page** once created).
- [x] Newly created pages mount the sticky Live Infobox immediately alongside an empty body offering **Open Prompt Relay** and **Start Writing**.
- [x] Top-level `Wiki` tab (`Overview | Explorer | Entities | Events | Wiki`) offers search, target/entity type filters, sorting, and a **Has new mentions** staleness filter.
- [x] Deleting a Wiki page deletes only the article, revisions, and link edges — never the underlying Entity or Life Event.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Creating, filtering, opening, and deleting a Wiki page work cleanly.

### US-P3-02: Split-Anatomy Read View, Live Infobox & Adjustable Typography
**Description:** As a reader, I want a clean Wikipedia-style article layout with a sticky live Infobox, customizable reading typography, and an unobtrusive Revisions view.

**Acceptance Criteria:**
- [x] Single-row page header bar uses a non-heading breadcrumb title so the article body `<h1>` remains the sole primary heading.
- [x] Article anatomy order: `H1` Title → Lead Paragraph(s) → Collapsible Table of Contents (`H2`/`H3` anchors clearing sticky header) → Sections, with white `H3` subheadings.
- [x] Sticky right-rail **Live Infobox** displays fresh auto-computed metrics (no Top Activities block) plus a revisable **`Info`** key-value section.
- [x] Clicking **Revisions** hides the article body and Backlinks in the main column and shows the Revisions panel in their place.
- [x] Settings → **Wiki** tab controls typography defaults: font size (`13–18px`), line height (`1.5–2.0`), alignment (`Justified` default w/ `hyphens: auto` / `Left`), paragraph indent (`On`/`Off`), and list spacing (`Compact`/`Comfortable`/`Relaxed`), with live preview and **Reset Defaults**.
- [x] Renders canonical Markdown via declarative React nodes (never raw `dangerouslySetInnerHTML`).
- [x] Typecheck and tests pass.
- [x] Verify in browser: Read layout, TOC jumps, Infobox date nowrap, Revisions toggle, and typography settings render cleanly.

### US-P3-03: TipTap WYSIWYG Editor & `[[` Autocomplete
**Description:** As a user, I want to edit wiki pages visually or in raw Markdown and quickly insert links to any Entity or Life Event.

**Acceptance Criteria:**
- [x] TipTap WYSIWYG editor syncs seamlessly with canonical `body_md`.
- [x] Formatting toolbar provides `H2`, `H3`, bold, italic, bullet/numbered lists, blockquote, callout, undo/redo, and a **Raw Markdown** toggle.
- [x] Typing `[[` opens a caret-anchored autocomplete popup searching canonical names and aliases across all Entities and Life Events.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Rich-text formatting, Raw Markdown round-trip, and `[[` autocomplete insert valid links.

### US-P3-04: 5-Template Wiki Prompt Relay & Smart Evidence Packing
**Description:** As a user, I want to generate rich, well-packed prompts for external AI tools to draft or incrementally update a Wiki page without copying full journals or managing API keys.

**Acceptance Criteria:**
- [x] Always enforces a mandatory Lead Paragraph, plus toggle between **Let AI decide remaining sections** and **Select from Template** across 5 template groups: **Person** (incl. `Personality`), **Organization / Group**, **Place / Venue**, **Product / Media**, and **Event / Life Event**.
- [x] Template section headings support toggling, ad-hoc custom heading addition, **drag-and-drop reordering**, and **keyboard `←`/`→` reordering**.
- [x] Persistent global **Custom Instructions** (`wiki_custom_prompt_instructions`) editable in both modal and Settings → **Wiki**.
- [x] Prompt explicitly forbids journal tracking meta-stats in prose/Info, forbids links or dates inside `Info`, forbids tables/HTML/footnotes/images/backticked tokens, encourages blockquotes/callouts/lists, and enforces tight post-punctuation `[YYYY-MM-DD][YYYY-MM-DD]` citations.
- [x] Packing controls share `PromptContextChips` (collapsible extra keywords, entities, life events, reference Wiki pages, date ranges, and 1-hop cross-references), `PromptPackingBar` (**Bullet Cap** `25 / 50 / 100 / All`, default **`All`**, optional Date Range, **Focused Excerpts vs. Full Bullets**, **Full Days** `0 / 5 / 10 / 20`, default `10`, **Pin Full Date**, and a wrapping non-overflowing live token meter), and `PromptEvidencePreview` (exclude bullets, pin full days, click dates to open Day Reader).
- [x] Uses Chronological Strata + Salience Ranking when capped and Hybrid Excerpting (`<= 350 chars` verbatim; long `Main Thought` trimmed to `±1–2` sentence windows around mentions).
- [x] Typecheck and tests pass.
- [x] Verify in browser: Modal packing controls, template reorder, and token meter update accurately.

### US-P3-05: Hybrid Two-Part AI Output, Incremental Update & Combined Diff Preview
**Description:** As a user, I want to paste the AI's structured response, preview changes to both `Info` facts and article body, and update only new mentions when a page grows stale.

**Acceptance Criteria:**
- [x] Displays **`+N new mentions`** staleness badge on Wiki hub cards and page headers with 1-click launch into **Incremental Update** mode (packing existing `Info`, existing `bodyMd`, and only mentions added after `last_drafted_at`).
- [x] Parses **Hybrid Two-Part Output**: top ` ```json ` array for `Info` (`[{ "label": "...", "value": "..." }]`) followed directly by raw unescaped Markdown body (also accepting legacy `{ "info", "bodyMd" }` JSON).
- [x] Surfaces validation errors inline inside Step 2 next to **Validate & Preview Diff**.
- [x] Opens combined **Info + Body Diff Preview** before atomically saving and snapshotting the prior revision.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Paste validation, diff preview, and atomic apply update both Info and article body.

### US-P3-06: `[[Wiki-Links]]`, Red Links, Tight `[1][2]` Citations, Backlinks & Revisions
**Description:** As a reader, I want interconnected wiki navigation, clean Wikipedia-style date citations jumping to Day Reader, live Backlinks, and safe revision rollback.

**Acceptance Criteria:**
- [x] `[[Target]]` resolves against canonical names and aliases of both Entities and Life Events (defensively unwrapping accidental backticks).
- [x] Self-links render as bold plain text without brackets and never create self-backlinks.
- [x] Collisions prefer a target with an existing Wiki page (or curated Life Event over an uncreated same-named `EVENT` entity).
- [x] Existing targets render as active Wiki links; uncreated targets render as distinct "red links" opening the Entity/Life Event detail pane.
- [x] Inline `[YYYY-MM-DD]` citations render as **tight Wikipedia-style superscript numbers** (`[1][2]`, zero space between adjacent superscripts), unique per distinct date in first-appearance order, with instant hover date tooltip and click opening Day Reader (no References section).
- [x] Saves materialize outgoing edges in `wiki_links` to power live **Backlinks** on target pages.
- [x] Every save (`manual`, `prompt_relay`, `restore`) stores `body_md`, `custom_facts_json`, `source`, and `summary` in `wiki_revisions` with 1-click restore.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Wiki-links, red links, tight `[1][2]` tooltips, Backlinks, and 1-click revision restore all work cleanly.

---

## 4. Functional Requirements

- **FR-WIKI-01:** Opt-in Wiki page lifecycle for Entities and Life Events + top-level `Wiki` hub with search, type filters, sort, and `Has new mentions` filter.
- **FR-WIKI-02:** Split-anatomy read view (`H1` → Lead → Collapsible TOC → Sections, white `H3`s, sticky Live Infobox without Top Activities, revisable `Info` facts, Revisions hides body & backlinks) + adjustable Wiki Typography in Settings.
- **FR-WIKI-03:** TipTap WYSIWYG editor synced to canonical `body_md` with formatting toolbar, Raw Markdown toggle, and caret-anchored `[[` autocomplete.
- **FR-WIKI-04:** Zero-key 5-template Wiki Prompt Relay with draggable/keyboard heading reorder, persistent global Custom Instructions, strict authoring rules (no meta-stats, no links/dates in `Info`, no tables, tight post-punctuation citations, rich-text encouragement), Chronological Strata + Salience Ranking, Hybrid Excerpting, default `Bullet Cap = All`, `Full Days`, `Pin Full Date`, and live token meter.
- **FR-WIKI-05:** Full Draft & `+N new mentions` Incremental Update modes, Hybrid Two-Part Output parser (`Info` JSON + raw Markdown + legacy JSON fallback), inline validation errors, and combined Info + Body diff preview.
- **FR-WIKI-06:** `[[Wiki-Links]]` (entities + life events + aliases, self-link suppression, collision tie-breaking, red links), tight unique `[1][2]` superscript Day Reader citations (no References section), and materialized `wiki_links` Backlinks.
- **FR-WIKI-07:** Full `wiki_revisions` history (body + `Info` facts) with timestamped diffs and 1-click restore; safe page deletion leaving underlying Entities/Life Events intact.

---

## 5. Non-Goals (Out of Scope)

- Standalone non-entity/non-event concept wiki pages.
- Per-page custom prompt instruction overrides (uses one global setting).
- Obsidian `.zip` or bulk Markdown vault export.
- In-app cloud LLM API key runners.
- Rendered Markdown tables, raw HTML, footnotes (`[^1]`), or embedded images inside wiki articles.

---

## 6. Design Considerations

- **Wikipedia Authenticity:** Tight `[1][2]` superscripts (`margin-left: 0; padding: 3px 0.5px`), justified paragraphs with automatic hyphenation, crisp white `H3` subheadings, and comfortable list item spacing.
- **Single-Row Header:** Prevents wrapping awkwardness on desktop and keeps focus on the article body.
- **Safe Editing:** Both `Info` and `body_md` travel together in every revision snapshot so no accidental Prompt Relay paste can lose curated facts.

---

## 7. Technical Considerations

- **Migrations:** `004_personal_wiki` and `004b_life_event_aliases`.
- **Shared Packing Engine:** `server/src/wiki/wikiPromptRelay.ts` defines evidence packing, Hybrid Excerpting, token estimation, and `Full Days` expansion — directly reused by Phase 4 RAG Prompt Generator.
- **Citation Normalization:** `src/components/wikiMarkdown.tsx` unwraps accidental backticked `` `[YYYY-MM-DD]` `` / `` `[[Name]]` `` tokens, splits comma-separated date brackets, and strips inter-citation whitespace.
- **WYSIWYG Dependency:** `@tiptap/react`, `@tiptap/starter-kit`, `@tiptap/pm` (lazy-chunked in Vite build).

---

## 8. Success Metrics

- Wiki hub search and filtering render in `< 100 ms`.
- Prompt Relay generates copy-ready prompts with accurate live token counts and zero truncation leaks in `All` mode.
- `100%` of valid Hybrid Two-Part AI outputs parse both `Info` facts and `body_md` cleanly.
- All Phase 3 unit/integration tests (`phase3Wiki.test.ts`) and Playwright E2E flows pass.

---

## 9. Open Questions

None — Phase 3 is fully implemented, audited, and reconciled in `SRS.md v1.9`.
