# PRD: Phase 7 — Tasks Power Workflows & Imports

| Field | Value |
| --- | --- |
| **Phase** | Phase 7 — Tasks Power Workflows, Batch Editing & Imports |
| **Status** | **Planned** (SRS `v2.1` · Builds on Phase 6 `007_tasks_module`) |
| **Version** | `1.0` |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Once Phase 6 delivers everyday task management, students and heavy planners still face four high-friction workflows: visualizing a crowded week/month of deadlines on a **Calendar**, reorganizing many tasks at once via **Batch Editing**, converting messy syllabi/YouTube playlists/textbook chapters into paced study schedules via an **AI Batch Import & Pacing Prompt Relay**, and migrating existing data from Notion's **Ultimate Tasks 3.0**.

**Phase 7** adds all four power workflows on top of Phase 6's `007_tasks_module` schema—keeping Calendar, Batch Editing, and the AI Batch Import Relay **100% offline-capable** via Phase 5B's SQLite-WASM OPFS engine, while routing the one-time Notion API migration cleanly through the online server bridge.

---

## 2. Goals

- Add a visual **Calendar** view toggle inside `Tasks → Upcoming` for spotting deadline clusters and rescheduling days effortlessly.
- Provide fast, toggleable **Task-only Batch Editing** (`Select` mode) across `Today`, `Tomorrow`, `Upcoming`, and inside any `Project` without cluttering normal task lists.
- Build a zero-API-key **AI Batch Import & Pacing Prompt Relay** (modeled after Entity Cleanup Relay) that turns messy item lists + optional weights + natural-language pacing into validated, previewable, undoable task schedules.
- Enable painless **One-Time Migration from Notion Ultimate Tasks 3.0** inside Settings → Tasks by reusing [Notion Testing](file:///c:/Users/Vincent/Documents/Agentic%20AI%20Projects/Google%20Antigravity/Notion%20Testing)'s discovery and parser logic without permanently storing Notion tokens.
- Maintain **100% offline-first operation** for Calendar, Batch Editing, and AI Batch Import Relay, with clean offline gating for Notion API Import.

---

## 3. User Stories

### US-P7-01: Calendar View Toggle inside `Upcoming`
**Description:** As a student planning around exam weeks and project deadlines, I want to toggle `Upcoming` between List and Calendar views so I can spot heavy days visually.

**Acceptance Criteria:**
- [ ] `Tasks → Upcoming` includes a clean **`List | Calendar`** segmented toggle.
- [ ] Calendar renders a responsive Month grid on desktop/tablet (and compact Month/Week agenda on mobile `<= 640px`) plotting tasks on their `do_date` and/or `due_date`.
- [ ] Visually distinguishes `Assessment` deadlines, overdue items, and daily task counts/effort totals per day cell.
- [ ] Clicking any day cell reveals/filters that day's tasks below or in a side pane with inline completion and quick rescheduling.
- [ ] Respects active `Upcoming` filters (Project/Course, Priority, Task Type).
- [ ] Typecheck passes.
- [ ] Verify in browser at `1280×900` and `390×844`.

### US-P7-02: Toggleable Task-Only Batch Editing (`Select` Mode)
**Description:** As a user who occasionally falls behind or reorganizes a course, I want a simple `Select` button across `Today`, `Tomorrow`, `Upcoming`, and `Projects` so I can bulk-complete, reschedule, re-prioritize, move, or delete multiple tasks at once.

**Acceptance Criteria:**
- [ ] Adds a simple **`Select`** toggle button in the toolbar of `Today`, `Tomorrow`, `Upcoming`, and inside any open `Project`'s task list (does NOT bulk-edit Projects themselves).
- [ ] When active, task rows display checkboxes, clicking a row toggles selection, desktop supports `Shift+Click` range selection, and a **Select All / Clear** control is shown.
- [ ] Renders a compact sticky bottom action bar (clearing mobile bottom navigation) with:
  - **Complete** (marks selected open tasks done, respecting fixed recurrence & logging `task_completions`)
  - **Reschedule** (set `do_date` and/or `due_date` to Today, Tomorrow, custom date, or Clear)
  - **Project** (move selected tasks to any active Project/Course or `No Project`)
  - **Priority** (set `Urgent` / `High` / `Medium` / `Low` / `None`)
  - **Delete** (guarded by inline confirmation banner showing selected count)
- [ ] Executes atomically inside one SQLite transaction (`POST /api/deuxcer/tasks/batch`), exits or clears selection cleanly on completion, and resets selection when switching tabs.
- [ ] Typecheck and unit/integration tests pass.
- [ ] Verify in browser on desktop and mobile.

### US-P7-03: AI Batch Import & Pacing Prompt Relay — Prompt Generation
**Description:** As a student facing a 40-video YouTube playlist or 15-chapter textbook, I want to paste the messy list (with optional lengths/weights) and describe my pacing in plain English so DeuxCer builds a grounded prompt for ChatGPT/Claude/Gemini.

**Acceptance Criteria:**
- [ ] Accessible via a **`Batch Import Relay`** button in the `Tasks` workspace (opens a focus-trapped modal modeled after `EntityCleanupModal`).
- [ ] Step 1 provides:
  - Unified raw input `<textarea>` accepting messy items + embedded weights (video lengths, page ranges, problem counts, or plain lines).
  - Natural-language pacing `<textarea>` (e.g., *"~1 hour/day on Tue & Thu, 2 hours on Wed & Fri; skip Sundays"*).
  - Optional selectors: **Target Project/Course** (existing or let AI propose), **Start Date** (defaults to Today/Tomorrow), **Hard Target Deadline** (optional), **Default Task Type** (`Study` / `Assessment` / `General` / `Chore`), and **Output Mode** (**Flat tasks in Project** vs. **Subtasks under one Parent Task** with optional parent title).
  - Optional toggle: **`Include existing daily scheduled workload`** (summarizes scheduled minutes & Assessments per day in the window so the AI avoids overloading busy days).
- [ ] Generated prompt automatically injects a compact **60–90 day `YYYY-MM-DD (Weekday)` calendar lookup table** starting from Start Date so the external AI never miscomputes weekdays.
- [ ] Prompt instructs returning strict JSON matching DeuxCer's schema (`title`, `doDate`, `dueDate`, `effortMinutes`, `priority`, `taskType`, `notes`) with **no** `smart_list` or `energy_level`, and provides a 1-click **Copy Prompt** button + live estimated token count.
- [ ] Typecheck and unit tests pass.

### US-P7-04: AI Batch Import Relay — JSON Preview, Tweaks, Atomic Apply & Undo
**Description:** As a user pasting back the AI's JSON schedule, I want to inspect each day's total workload, adjust dates or deselect items if needed, import atomically, and undo the entire batch in one click if I change my mind.

**Acceptance Criteria:**
- [ ] Step 2 accepts pasted JSON (tolerating markdown ` ```json ` fences) and validates every item, date (`YYYY-MM-DD`), priority, task type, and effort value—surfacing clear inline errors without closing the modal.
- [ ] Displays an interactive **Day-by-Day Schedule Preview** showing each date's proposed tasks alongside a **daily total effort bar** (and existing workload minutes when available) so overloaded days stand out immediately.
- [ ] Allows unchecking individual items, shifting all proposed dates globally by `±N` days, or overriding Target Project / Task Type before applying.
- [ ] Clicking **`Import N Tasks`** inserts all checked tasks (and optional parent task/new project) inside one SQLite transaction and records a `task_import_batches` row (`source = 'ai_relay'`).
- [ ] Provides a **Batch History & Undo** tab/action with 1-click **`Undo Last Batch`** deleting all tasks created by that batch cleanly.
- [ ] Typecheck and integration tests pass.
- [ ] Verify in browser.

### US-P7-05: One-Time Notion Ultimate Tasks 3.0 API Import (Settings → Tasks)
**Description:** As an existing Ultimate Tasks 3.0 user on Notion, I want to import my Notion projects, tasks, subtasks, recurrence rules, and completed history into DeuxCer once without keeping my Notion token saved.

**Acceptance Criteria:**
- [ ] Settings adds a clean **Tasks** tab containing a **One-Time Notion Import** card (hidden/read-only in Demo Mode; disabled with offline badge when offline).
- [ ] Reuses `Notion Testing`'s discovery (`Ultimate Tasks 3.0` → `Tasks [UT]` & `Projects [UT]`) and parser logic (`Parent Project` rollups, parent-task inheritance, explicit completion dates, fixed recurrence).
- [ ] **Preview** step connects via server-side Notion API and reports counts (Projects found, Active tasks, Accomplished tasks, Subtasks) before modifying SQLite.
- [ ] **Import** step upserts idempotently via `notion_page_id` (so running twice never duplicates rows), populates `task_completions` for accomplished tasks, and **never persists the Notion token** to SQLite or disk.
- [ ] Uses Phase 5B's online heavy-action bridge (flush OPFS → server Notion import → pull updated `.db.gz` back into OPFS).
- [ ] Typecheck and mocked-Notion integration tests pass.
- [ ] Verify in browser.

### US-P7-06: 100% Offline-First Execution (Except Notion Import) & LWW Sync
**Description:** As an Android PWA and desktop user, I want Calendar view, Batch Editing, and the AI Batch Import Relay to work completely offline at `0 ms` latency, while Notion API Import disables gracefully when offline.

**Acceptance Criteria:**
- [ ] Calendar view, Batch Editing (`POST /tasks/batch`), and AI Batch Import Relay (prompt generation, JSON validation, preview, atomic apply, Undo Last Batch) execute 100% offline via `shared/sqlDb.ts` inside the SQLite-WASM (`opfs-sahpool`) Web Worker (`0 ms` latency) and sync via Phase 5B LWW on reconnect.
- [ ] One-Time Notion API Import disables cleanly with an explicit offline indicator when `navigator.onLine === false`, matching Phase 5B's online-only feature gating.
- [ ] Playwright offline emulation test (`context.setOffline(true)` → Calendar switch → Batch Edit reschedule → AI Batch Import JSON paste/apply/undo → reload offline) passes.

---

## 4. Functional Requirements

- **FR-TASK2-01:** `List | Calendar` toggle in `Tasks → Upcoming` with responsive Month/Week grid, assessment/overdue visual cues, day drill-down, and active filter parity.
- **FR-TASK2-02:** Toggleable Task-only **`Select`** batch-edit mode across `Today`, `Tomorrow`, `Upcoming`, and inside any `Project` with checkboxes, Select All, desktop `Shift+Click`, and a sticky bottom bar (**Complete**, **Reschedule Do/Due Date**, **Change Project**, **Change Priority**, **Delete** w/ inline confirmation).
- **FR-TASK2-03:** Zero-key **AI Batch Import & Pacing Prompt Relay** with unified raw items + weights textarea, natural-language pacing input, 60–90d `Date → Weekday` calendar lookup table, optional existing daily workload snapshot, flat vs. parent-subtask output mode, fence-tolerant JSON preview w/ daily effort bars and `±N` day shift, atomic apply, and 1-click **Undo Last Batch**.
- **FR-TASK2-04:** Online-only **One-Time Notion API Import** in Settings → Tasks reusing `Notion Testing`'s discovery/parser with preview, idempotent `notion_page_id` upsert, and zero token persistence.
- **FR-TASK2-05 (Offline Functionality):** Calendar view, Batch Editing, and AI Batch Import Relay (prompt generation, validation, preview, apply, Undo) execute 100% offline via `shared/sqlDb.ts` in browser SQLite-WASM (`opfs-sahpool`) and auto-sync via Phase 5B LWW on reconnect; One-Time Notion API Import is cleanly gated online-only and bridges via Phase 5B's server snapshot sync.

---

## 5. Non-Goals (Out of Scope for Phase 7)

- Bulk editing of Projects or Terms themselves (Batch Editing applies strictly to Tasks).
- Ongoing two-way or scheduled background Notion synchronization.
- Calling cloud LLM APIs directly (Batch Import Relay is strictly zero-key copy-paste).
- Task Analytics tab, charts, and breakdowns (deferred to **Phase 8**).
- `smart_list`, `energy_level`, Kanban drag-and-drop board, or Android widgets.

---

## 6. Design Considerations

- Batch Edit action bar stays single-row on desktop and wraps neatly into at most 2 compact rows on mobile (`<= 640px`), positioned above the mobile bottom tab bar and replacing/hiding the Quick Capture FAB while `Select` mode is active so controls never collide.
- AI Batch Import Relay follows the exact 2-step visual grammar established by `EntityCleanupModal` (`1. Input & Copy Prompt` → `2. Paste JSON & Preview Schedule`, plus `Batch History & Undo`).

---

## 7. Technical Considerations

- `server/src/tasks/batchImportRelay.ts` must remain 100% universal (`SqlDb` only, zero `node:*` imports) so offline PWA users can even generate prompts, copy them when online later, or paste previously generated JSON offline.
- `server/src/tasks/notionTaskImporter.ts` lives strictly server-side because Notion's REST API does not permit browser CORS and requires server-side fetch; it reuses the proven `Notion Testing` parsing logic cleanly refactored for DeuxCer's `007_tasks_module` schema.
- Batch completion of recurring tasks inside `POST /tasks/batch` must invoke the exact same `completeTask()` fixed-recurrence logic as single-task check-off so `task_completions` stays consistent.

---

## 8. Success Metrics

- Rescheduling 10+ overdue tasks takes `< 5` seconds via `Select` → `Reschedule`.
- Converting a 30-item playlist/syllabus via AI Batch Import Relay produces zero weekday-mismatch dates (thanks to the injected calendar anchor) and rolls back cleanly in 1 click via **Undo Last Batch**.
- One-time Notion migration imports `Projects [UT]` & `Tasks [UT]` idempotently with zero duplicated rows on re-run and zero stored Notion tokens.
- Calendar, Batch Edit, and Batch Import Relay pass Playwright offline emulation with `0` network errors.

---

## 9. Open Questions

- None — all design decisions were resolved during requirements review.
