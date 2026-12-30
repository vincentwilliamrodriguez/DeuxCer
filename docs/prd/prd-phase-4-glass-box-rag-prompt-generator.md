# PRD: Phase 4 — Glass-Box RAG Prompt Generator

| Field | Value |
| --- | --- |
| **Phase** | Phase 4 — Glass-Box RAG Prompt Generator |
| **Status** | Implemented — Verified in SRS `v1.9` |
| **Version** | `1.0` (synced with SRS `v1.9` / DESIGN `v4.2`) |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Even with an Analytics Dashboard, FTS5 Explorer, Entities, and Personal Wiki, users often want to ask open-ended reflective questions across years of journals using powerful external AI tools (ChatGPT, Claude, or Gemini) — without paying for API keys, locking themselves into a black-box chatbot, or uploading their entire multi-year diary export every time.

Phase 4 introduces a **100% offline, zero-key, Glass-Box RAG Prompt Generator** accessible from any tab via a fixed bottom-right floating **`Ask`** button. Users type a question, inspect and edit the exact **Retrieval Plan** (keywords, entities/events/wiki pages, dates/ranges via shared `PromptContextChips`), combine bullet-level FTS5 + 1-hop journal cross-references + stats snapshot + Wiki-First compression, preview and curate every retrieved snippet via shared `PromptEvidencePreview`, and copy one clean, grounded prompt ready for any AI. *(Optional Ollama expansion and semantic vector search were removed in migration `006_remove_semantic_and_ollama` to keep the app lean, fast, and 100% offline; Phase 2 ONNX Run NER remains intact.)*

---

## 2. Goals

- Deliver instant (`< 15 ms`), transparent, fully editable query planning with zero cloud API keys and zero chat-thread bloat.
- Support immediate Keyword/Entity/Date retrieval before embeddings exist, progressively upgrading to Hybrid (FTS5 + Semantic via RRF) once indexed.
- Keep context compact and high-signal using **Wiki-First Compression**, **1-hop bidirectional cross-reference following**, and a toggleable **Stats Snapshot**.
- Give users complete control over what leaves their device via a **Retrieved Evidence Preview** with 1-click Exclude and Full Day pins.
- Instruct external AIs to answer warmly, clearly, and humanly (treating meta-stats as background evidence rather than writing an encyclopedic report).

---

## 3. User Stories

### US-P4-01: Floating `Ask` Button, Modal & Saved Query Presets
**Description:** As a user on any tab, I want quick access to a focused prompt generator modal and reusable bookmarked question presets without adding clutter to the top header or storing chat histories.

**Acceptance Criteria:**
- [x] Fixed (`position: fixed`) floating **`Ask`** button anchored at bottom-right opens the modal from any view (with safe bottom padding so content/FAB never overlap).
- [x] Includes lightweight **Saved Query Presets** (create, load, update, inline-confirmed delete) storing question + editable plan/packing defaults.
- [x] Explicitly omits saved conversation threads, AI reply paste-back, and cloud API key fields.
- [x] Uses `useModalFocusTrap` for keyboard initial focus, Tab cycle trap, Escape close, and focus restoration.
- [x] Typecheck and tests pass.
- [x] Verify in browser: FAB opens modal from any tab, clears footer cards at `1280×900` and `768×1024`, and presets round-trip cleanly.

### US-P4-02: Instant Deterministic Retrieval Plan & Optional Local Ollama Expansion
**Description:** As a user, I want to see and freely edit the exact keywords, entities, life events, Wiki pages, and dates DeuxCer plans to search for my question.

**Acceptance Criteria:**
- [x] Typing a question runs an instant (`< 15 ms`) deterministic planner extracting:
  - **Keywords** (meaningful terms & quoted phrases, stopwords stripped)
  - **Entities, Life Events & Wiki Pages** (smart-case canonical + alias matching, auto-attaching existing Wiki pages and Life Event date spans; suggesting topically relevant Wiki pages via vector similarity when indexed)
  - **Dates / Date Ranges** (natural-language parsing such as `"December 2025"`, `"2024"`, `"last 30 days"`, `"since Sep 2025"`, ISO dates)
- [x] Question field uses an auto-resizing multi-line `<textarea>` across all viewports (`Shift+Enter` for newline, `Enter` to run Plan).
- [x] Every extracted chip can be added or removed manually.
- [x] When local Ollama is configured in Settings → **RAG & AI**, **Expand with Local Ollama** suggests extra synonyms, keywords, and Wiki pages directly into the editable chips.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Editing chips updates retrieved evidence and generated prompt immediately.

### US-P4-03: Progressive Local Day-Level & Wiki Embeddings (Hybrid RRF)
**Description:** As a user, I want semantic search to find conceptually related journal days even when they don't contain my exact keywords, without requiring an external vector database.

**Acceptance Criteria:**
- [x] Additive `005_rag_generator` schema stores 1 compact `Float32Array` BLOB per journal day and 1 per Wiki page (`rag_embeddings`).
- [x] Uses lightweight local model (`all-MiniLM-L6-v2`, 384 dims via `@huggingface/transformers`), falling back deterministically to `local-hash-v1` feature hashing when ONNX weights are unavailable offline.
- [x] Runs via existing `background_jobs` queue (`kind = 'rag_embed'`); incrementally indexes new/changed days after Daylio imports once the user opts into indexing.
- [x] Retrieval works immediately via FTS5 + Entities + Dates when `0` vectors exist, and upgrades seamlessly to Hybrid (Keyword + Semantic fused via Reciprocal Rank Fusion) once indexed.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Settings → **RAG & AI** displays embedding index status and triggers indexing cleanly.

### US-P4-04: Cross-Reference Following, Stats Snapshot, Wiki-First Compression & Human Tone
**Description:** As a user, I want the generated prompt to include referenced past/future journals, accurate stats for quantitative questions, compressed Wiki memory, and instructions for a natural, genuine reply.

**Acceptance Criteria:**
- [x] **Include referenced journals** checkbox reuses `shared/journalDateRefs.ts` for 1-hop bidirectional following (both outgoing `(refer to the Journal of ...)` targets and incoming backlinks touching retrieved days, tagged `[Ref from/to YYYY-MM-DD]`).
- [x] **Include Stats Snapshot** toggle injects compact aggregate metrics (avg mood, meaningfulness %, word count, scale averages, top activity lifts) for the active scope.
- [x] **Prioritize Wiki summaries** compresses long-term entity/event context using existing Wiki pages alongside highest-signal or post-wiki raw bullets.
- [x] Prompt **Answering Guidelines** instruct the AI to be genuine and conversational (talking directly to the author), treat stats/meta-info as background evidence, use clear simple human vocabulary, limit inline date citations, stay strictly grounded, and avoid rigid templated structures on follow-ups.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Toggles visibly update the generated prompt text and token count.

### US-P4-05: Always-Expanded Packing Controls & Retrieved Evidence Preview
**Description:** As a user, I want to tune token budgets and exclude irrelevant bullets before copying my prompt to an external AI.

**Acceptance Criteria:**
- [x] Packing controls stay **always expanded** with emerald `is-accent` active pills: **Bullet Cap** (`25 / 50 / 100 / All`, default **`All`**), **Focused Excerpts vs. Full Bullets**, **Full Days** (`0 / 5 / 10 / 20`, default `10`), **Pin Full Date**, and live estimated token meter.
- [x] Collapsible **Retrieved Evidence Preview** sits between the Retrieval Plan and Copy Prompt box.
- [x] Lists matched bullets/days with match-reason badges (`Keyword`, `Semantic`, `Entity`, `Cross-Ref`), clickable dates opening the Day Reader Drawer, and 1-click **Exclude (`×`)** or **Full Day** pin actions.
- [x] One-click **Copy Prompt** copies the complete grounded prompt cleanly.
- [x] Typecheck and tests pass.
- [x] Verify in browser: Default `All` pill is active, excluding an item immediately reduces bullet/token counts, and Day Reader links open properly.

---

## 4. Functional Requirements

- **FR-RAG-01:** Fixed bottom-right floating `Ask` button opening the Glass-Box RAG Prompt Generator modal + Saved Query Presets (zero chat threads, zero reply paste-back, zero cloud API keys).
- **FR-RAG-02:** Instant `< 15 ms` deterministic editable Retrieval Plan from a multi-line auto-resizing question `<textarea>` (with slim dark-green scrollbar) via shared `PromptContextChips` (Keywords, Entities/Life Events/Wiki Pages, natural-language Dates/Ranges; no Mood or bullet-type filters).
- **FR-RAG-03:** 100% offline deterministic retrieval (SQLite FTS5 + Entities/Aliases + Life Events + Dates). *Migration `006_remove_semantic_and_ollama` removed `rag_embeddings`, `rag_embed` jobs, Ollama expansion, and the Settings `RAG & AI` tab.*
- **FR-RAG-04:** 1-hop bidirectional journal cross-reference following (`shared/journalDateRefs.ts`), toggleable Stats Snapshot, Wiki-First Compression, and genuine conversational Answering Guidelines.
- **FR-RAG-05:** Shared `PromptPackingBar` always-expanded packing controls (default `Bullet Cap = All`, Focused vs. Full Bullets, `Full Days`, `Pin Full Date`, wrapping non-overflowing live token meter, one-click Copy Prompt).
- **FR-RAG-06:** Shared collapsible `PromptEvidencePreview` with match-reason badges (`Keyword`, `Entity`, `Life Event`, `Cross-Ref`), Day Reader jump links, and 1-click Exclude / Full Day pin controls.

---

## 5. Non-Goals (Out of Scope)

- Saved chat conversation threads (`rag_conversations` / `rag_messages`) or AI reply paste-back.
- Cloud LLM API key storage or in-app cloud answer synthesis.
- External vector databases (Pinecone, Qdrant, Chroma, pgvector).
- Mood and bullet-type filter controls inside the RAG Retrieval Plan or presets.
- Unexplained technical jargon in modal copy (follow "Show, Not Tell").

---

## 6. Design Considerations

- **Clean Copy:** Modal title reads `"Ask Your Journals"` (no `"Glass-Box RAG"` jargon or SQLite/FTS5/Float32 blurbs in user-facing UI labels).
- **Glass-Box Transparency:** Every retrieval decision is visible as editable chips and preview rows right above the copy box — users never wonder *why* an entry was included.
- **FAB Clearance:** `.dc-main` adds bottom padding (`88px` desktop, `80px` at `<= 780px`) so the floating `Ask` button never covers bottom cards or controls.

---

## 7. Technical Considerations

- **Migration:** `005_rag_generator` (`rag_embeddings`, `rag_presets`, Ollama config inside `app_settings`).
- **Storage Footprint:** ~2.5 MB for ~1,700 days at 384 float32 dims; fits easily inside Google Drive `appDataFolder` snapshots so Railway does not have to burn RAM rebuilding vectors after restore.
- **Reused Modules:** Reuses `shared/smartMatch.ts`, `shared/journalDateRefs.ts`, and `server/src/wiki/wikiPromptRelay.ts` packing functions.
- **Security:** `POST /api/deuxcer/rag/ollama-config/test` is gated to authenticated Live mode (blocked in Demo mode to prevent unauthenticated SSRF probing).

---

## 8. Success Metrics

- Deterministic query planner completes in `< 15 ms`.
- Incremental embedding sync after a Daylio import completes in `< 1 s` (when model already indexed).
- Users can go from clicking `Ask` → reviewing evidence → copying a grounded prompt in `< 10 s`.
- All Phase 4 unit/integration tests (`phase4Rag.test.ts`) and Playwright E2E flows pass.

---

## 9. Open Questions

None — Phase 4 is fully implemented, audited, and reconciled in `SRS.md v1.9`.
