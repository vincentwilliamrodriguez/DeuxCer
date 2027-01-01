# PRD: Phase 7 — Tasks Power Workflows & Imports

| Field | Value |
| --- | --- |
| **Phase** | Phase 7 — Tasks Power Workflows, Batch Editing & Imports |
| **Status** | **Planned** (SRS `v2.1` · Builds on Phase 6 `007_tasks_module`) |
| **Version** | `1.1` |
| **Date** | 2027-01-01 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Once Phase 6 delivers everyday task management, students and heavy planners still face four high-friction workflows: visualizing a crowded week/month of deadlines on a **Calendar**, reorganizing many tasks at once via **Batch Editing**, converting messy syllabi/YouTube playlists/textbook chapters into paced study schedules via an **AI Batch Import & Pacing Prompt Relay**, and migrating existing data from Notion's **Ultimate Tasks 3.0**.

**Phase 7** adds all four power workflows on top of Phase 6's `007_tasks_module` schema—keeping Calendar, Batch Editing, and the AI Batch Import Relay **100% offline-capable** via Phase 5B's SQLite-WASM OPFS engine, while routing the one-time Notion API migration cleanly through the online server bridge.

---

## 2. Goals

- Add a minimalist visual **Calendar** view toggle (icon-only **`List | Calendar`**) inside `Tasks → Upcoming` for spotting deadline clusters and rescheduling days effortlessly—showing truncated title chips on desktop and compact dots on mobile across both `do_date` and `due_date`.
- Provide fast, toggleable **Task-only Batch Editing** (icon-only **`Select`** mode) across `Today`, `Tomorrow`, `Upcoming`, and inside any `Project`—working identically for **`1`** or multiple tasks, supporting subtasks, and adding **`Duplicate`** (cloning child subtasks as open `todo`).
- Build a zero-API-key **AI Batch Import & Pacing Prompt Relay** (icon-only toolbar button next to `Select`, modeled after Entity Cleanup Relay) that turns messy item lists + optional weights + natural-language pacing into validated, previewable, undoable task schedules.
- Enable painless **One-Time Migration of active tasks from Notion Ultimate Tasks 3.0** inside Settings → Tasks by reusing [Notion Testing](file:///c:/Users/Vincent/Documents/Agentic%20AI%20Projects/Google%20Antigravity/Notion%20Testing)'s discovery and parser logic—importing only **active Notion projects** and **non-done tasks** (skipping accomplished tasks and subtasks whose parent is Done) without permanently storing Notion tokens.
- Keep UI chrome minimalist and **icon-first** across all Phase 7 features (icon-only top toolbar toggles; icons with tiny captions underneath on the sticky batch action bar).
- Maintain **100% offline-first operation** for Calendar, Batch Editing, and AI Batch Import Relay, with clean offline gating for Notion API Import.

---

## 3. User Stories

### US-P7-01: Minimalist Calendar View Toggle inside `Upcoming` *(Implemented & Verified)*
**Description:** As a student planning around exam weeks and project deadlines, I want to toggle `Upcoming` between List and Calendar views with icon-only controls so I can spot heavy days visually without extra clutter.

**Acceptance Criteria:**
- [x] `Tasks → Upcoming` includes a clean, icon-only **`List | Calendar`** segmented toggle (with hover tooltips & accessible `aria-label`s).
- [x] Calendar renders a responsive Month grid on desktop/tablet (showing up to **2–3 truncated task title chips** + **`+N`** overflow count per day cell) and up to **3 compact colored dots** (+ `+` overflow) on mobile (`<= 640px`).
- [x] Plots tasks on **both `do_date` and `due_date`** (deduplicated when `do_date === due_date`), with distinct colors: muted **purple/indigo** strictly for `Assessment` items (chips, mobile dots, legend), warm **yellow/amber** strictly for `Due` dates (`flag`), **sage/green** for `Do` dates, and softened **rose** for overdue items.
- [x] Clicking any day cell reveals/filters that day's full task list below with inline completion and quick rescheduling.
- [x] Respects active `Upcoming` filters (Project, Priority, Task Type).
- [x] Typecheck passes.
- [x] Verify in browser at `1280×900` and `390×844`.

### US-P7-02: Toggleable Task-Only Batch Editing (`Select` Mode) *(Implemented & Verified)*
**Description:** As a user who occasionally falls behind or reorganizes a course, I want a minimalist `Select` icon button across `Today`, `Tomorrow`, `Upcoming`, and `Projects` so I can act on one or multiple tasks (including subtasks) at once—complete, reschedule, move, re-prioritize, duplicate, or delete.

**Acceptance Criteria:**
- [x] Adds an icon-only **`Select`** toggle button (with tooltip & `aria-label`) in the toolbar of `Today`, `Tomorrow`, `Upcoming`, and inside any open `Project`'s task list (does NOT bulk-edit Projects themselves).
- [x] When active, both **main tasks and visible subtasks** display checkboxes, clicking a row toggles selection, checking a parent task **automatically selects/deselects its open child subtasks**, desktop supports `Shift+Click` range selection, and icon-only **Select All / Clear** controls are shown.
- [x] Works identically whether **`1`** or **multiple (`N >= 1`)** tasks are selected: the compact sticky bottom action bar appears as soon as `>= 1` task is selected (clearing mobile bottom navigation, hiding Quick Capture FAB while active).
- [x] Sticky batch action bar uses **icons with tiny captions underneath** (plus compact selection count badge):
  - **Done** (marks selected open tasks done, respecting fixed recurrence & logging `task_completions`)
  - **Date** (unified `Do | Due` popover to set or clear Do/Due dates)
  - **Project** (move selected tasks to any active Project or `No Project`)
  - **Priority** (set `Urgent` / `High` / `Medium` / `Low` / `None`)
  - **Copy** (**Duplicate**: clones selected tasks with exact title, dates, priority, project, type, effort, description, and recurrence as open `todo` with `completed_at = NULL`, `notion_page_id = NULL`; when a selected parent task has child subtasks, **also duplicates its child subtasks** as open `todo` under the cloned parent; if both a parent and its subtask are selected, clones the subtask only once under the cloned parent; if a subtask is selected without its parent, clones it under the same `parent_task_id`)
  - **Delete** (guarded by opaque inline confirmation banner showing selected count)
- [x] Post-action UX: finishing/destructive actions (**Done**, **Copy**, **Delete**) clear selection and **exit `Select` mode**; property edits (**Date**, **Project**, **Priority**) **keep `Select` mode & selection active** for chaining.
- [x] Executes atomically inside one SQLite transaction (`POST /api/deuxcer/tasks/batch`), exits or clears selection cleanly on completion, and resets selection when switching tabs.
- [x] Typecheck and unit/integration tests pass.
- [x] Verify in browser on desktop and mobile.

### US-P7-03: AI Batch Import & Pacing Prompt Relay — Prompt Generation
**Description:** As a student facing a 40-video YouTube playlist or 15-chapter textbook, I want to paste the messy list (with optional lengths/weights) and describe my pacing in plain English so DeuxCer builds a grounded prompt for ChatGPT/Claude/Gemini.

**Acceptance Criteria:**
- [ ] Accessible via an icon-only **`Batch Import Relay`** button (with tooltip & `aria-label`) placed right next to the `Select` icon button across `Today`, `Tomorrow`, `Upcoming`, `Projects`, AND inside **`ProjectDetailDrawer`** (auto-preselecting that project; visible in Demo mode for prompt/preview with `Apply`/`Undo` disabled; opens a focus-trapped modal modeled after `EntityCleanupModal`).
- [ ] Step 1 uses compact icon-forward controls and provides:
  - Unified raw input `<textarea>` accepting messy items + embedded weights (video lengths, page ranges, problem counts, or plain lines).
  - Natural-language pacing `<textarea>` (e.g., *"~1 hour/day on Tue & Thu, 2 hours on Wed & Fri; skip Sundays"*).
  - Optional selectors: **Target Project** (existing active project or `"No Project"` — never auto-creates projects), **Start Date** (defaults to Today, or Tomorrow when opened from the `Tomorrow` tab), **Hard Target Deadline** (optional), **Default Task Type** (`Study` / `Assessment` / `General` / `Chore`), and **Output Mode** (**Flat tasks in Project** vs. **Subtasks under a brand-new Parent Task** with optional parent title, falling back to AI `parentTitle` or `"Imported Task Group"`).
  - Optional toggle: **`Include existing daily scheduled workload`** (summarizes scheduled minutes & Assessments per day in the window so the AI avoids overloading busy days).
- [ ] Generated prompt automatically injects a compact **60–90 day `YYYY-MM-DD (Weekday)` calendar lookup table** starting from Start Date so the external AI never miscomputes weekdays.
- [ ] Prompt guides the AI to prefer DeuxCer's preset effort values (`15, 30, 45, 60, 120, 180` minutes) while accepting any positive integer (`1..1440`) on import, instructs returning strict JSON matching DeuxCer's schema (`title`, `doDate`, `dueDate`, `effortMinutes`, `priority`, `taskType`, `notes`) with **no** `smart_list` or `energy_level`, and provides a 1-click **Copy Prompt** button + live estimated token count.
- [ ] Typecheck and unit tests pass.

### US-P7-04: AI Batch Import Relay — JSON Preview, Tweaks, Atomic Apply & Undo
**Description:** As a user pasting back the AI's JSON schedule, I want to inspect each day's total workload, adjust dates or deselect items if needed, import atomically, and undo the entire batch in one click if I change my mind.

**Acceptance Criteria:**
- [ ] Step 2 accepts pasted JSON (tolerating markdown ` ```json ` fences) and validates every item, date (`YYYY-MM-DD`), priority, task type, and effort value—surfacing clear inline errors without closing the modal.
- [ ] Displays an interactive **Day-by-Day Schedule Preview** showing each date's proposed tasks alongside a **daily total effort bar** (and existing workload minutes when available) so overloaded days stand out immediately.
- [ ] Allows unchecking individual items, shifting all proposed dates globally by `±N` days, or overriding Target Project / Task Type before applying.
- [ ] Clicking **`Import N Tasks`** inserts all checked tasks (plus a brand-new parent task in `Subtasks` mode; never auto-creates projects, falling back to `"No Project"` unless an existing project is selected, and inheriting the target project's `defaultPriority` when an item's priority is omitted or `"none"`) inside one SQLite transaction and records a `task_import_batches` row (`source = 'ai_relay'`).
- [ ] Provides a **Batch History & Undo** tab/action with 1-click **`Undo Last Batch`** deleting all tasks created by that batch cleanly.
- [ ] Typecheck and integration tests pass.
- [ ] Verify in browser.

### US-P7-05: One-Time Notion Ultimate Tasks 3.0 API Import (Settings → Tasks)
**Description:** As an existing Ultimate Tasks 3.0 user on Notion, I want to import my active Notion projects, open tasks, open subtasks, and recurrence rules into DeuxCer once—skipping already accomplished tasks—without keeping my Notion token saved.

**Acceptance Criteria:**
- [ ] Settings adds a clean **Tasks** tab containing a minimalist icon-forward **One-Time Notion Import** card (hidden/read-only in Demo Mode; disabled with offline badge when offline).
- [ ] Reuses `Notion Testing`'s discovery (`Ultimate Tasks 3.0` → `Tasks [UT]` & `Projects [UT]`) and parser logic (`Parent Project` rollups, parent-task inheritance, fixed recurrence).
- [ ] Strictly imports **active projects only** and **incomplete/open tasks only** (Status NOT marked Done/Complete):
  - Skips any Notion task marked Done/Complete in its `Status` property (does **not** backfill `task_completions`).
  - Skips Done/Archived projects in `Projects [UT]`; if an open task references a skipped project, leaves `project_id = NULL` (`No Project`).
  - Skips any open subtask whose parent task is already Done in Notion.
- [ ] **Preview** step connects via server-side Notion API and reports counts (active projects found/new/existing, open tasks found/new/existing, open subtasks found/new/existing, plus skipped Done tasks, skipped inactive projects, and skipped orphan subtasks) before modifying SQLite.
- [ ] **Date mapping:** Maps Notion `Do Date` / `Do` → `do_date` and Notion `Due` / `Due Date` → `due_date`; if a task has only `Due` and no `Do Date`, **also copies `Due` into `do_date`** so it appears in `Today` / `Tomorrow` / `Upcoming` instead of `Unscheduled`.
- [ ] **Import** step inserts **new items only** via `notion_page_id` (skipping any row whose `notion_page_id` already exists in DeuxCer so local edits are never overwritten), copies Notion project page native emoji icons (`icon.emoji`) into `task_projects.emoji`, records a `task_import_batches` row (`source = 'notion'`) enabling **1-click Undo** (deleting newly created tasks and any newly created projects with no other tasks), and **never persists the Notion token** to SQLite or disk.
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

- **FR-TASK2-01:** Icon-only `List | Calendar` toggle in `Tasks → Upcoming` plotting tasks on **both `do_date` and `due_date`** (deduplicated when equal), with distinct muted **purple/indigo** strictly for `Assessment` items, **yellow/amber** strictly for `Due` dates, **sage/green** for `Do` dates, and **rose** for overdue items, rendering up to 2–3 truncated title chips + `+N` on desktop/tablet and up to **3** compact colored dots (+ `+` overflow) on mobile (`<= 640px`), with day drill-down and active filter parity.
- **FR-TASK2-02:** Toggleable Task-only icon-only **`Select`** batch-edit mode across `Today`, `Tomorrow`, `Upcoming`, inside any open `Project`, and inside **`TaskDetailDrawer`'s Subtasks section** (main tasks + visible subtasks; checking a parent **auto-selects/deselects its open child subtasks**; works identically for **`1`** or **`N >= 1`** selected tasks) with checkboxes, icon-only Select All/Clear, desktop `Shift+Click`, and a sticky bottom bar using **icons with tiny captions underneath** (**Done**, **Date**, **Project**, **Priority**, **Copy / Duplicate** cloning child subtasks as open `todo`, **Delete** w/ inline confirmation). Finishing/destructive actions (**Done**, **Copy**, **Delete**) exit `Select` mode; property edits (**Date**, **Project**, **Priority**) keep selection open for chaining.
- **FR-TASK2-03:** Zero-key **AI Batch Import & Pacing Prompt Relay** (icon-only toolbar button next to `Select` across `Today`, `Tomorrow`, `Upcoming`, `Projects`, and inside `ProjectDetailDrawer` pre-selecting that project; `Start Date` defaults to Today or Tomorrow from `Tomorrow`) with unified raw items + weights textarea, natural-language pacing input, 60–90d `Date → Weekday` calendar lookup table, optional existing daily workload snapshot, preset effort guidance (`15–180m`, accepting any positive integer `1..1440`), no auto-created projects (`No Project` fallback + `defaultPriority` inheritance), flat vs. brand-new parent-subtask output mode, fence-tolerant JSON preview w/ daily effort bars and `±N` day shift, atomic apply, and 1-click **Undo Last Batch**.
- **FR-TASK2-04:** Online-only **One-Time Notion API Import** in Settings → Tasks reusing `Notion Testing`'s discovery/parser with preview, insert-new-only `notion_page_id` deduplication (skipping existing rows so local edits are never overwritten), `Due`-only copy into `do_date` (when no `Do Date` exists), project page emoji import, `task_import_batches` (`source = 'notion'`) 1-click Undo (deleting batch tasks and empty batch projects), and zero token persistence—strictly importing **active projects only** and **open (non-Done) tasks only**, skipping all Done tasks (no `task_completions` backfill) and skipping open subtasks of Done parents (leaving open tasks referencing skipped projects in `No Project`).
- **FR-TASK2-05 (Offline Functionality):** Calendar view, Batch Editing (incl. Duplicate), and AI Batch Import Relay (prompt generation, validation, preview, apply, Undo) execute 100% offline via `shared/sqlDb.ts` in browser SQLite-WASM (`opfs-sahpool`) and auto-sync via Phase 5B LWW on reconnect; One-Time Notion API Import is cleanly gated online-only and bridges via Phase 5B's server snapshot sync.

---

## 5. Non-Goals (Out of Scope for Phase 7)

- Bulk editing of Projects or Terms themselves (Batch Editing applies strictly to Tasks).
- Importing already accomplished/Done tasks, Done/Archived projects, or historical `task_completions` from Notion.
- Ongoing two-way or scheduled background Notion synchronization.
- Calling cloud LLM APIs directly (Batch Import Relay is strictly zero-key copy-paste).
- Task Analytics tab, charts, and breakdowns (deferred to **Phase 8**).
- `smart_list`, `energy_level`, Kanban drag-and-drop board, or Android widgets.

---

## 6. Design Considerations

- **Minimalist Icon-First Chrome:** Top toolbar controls (`List | Calendar`, `Select`, `Batch Import Relay`) are strictly **icon-only** with hover tooltips and accessible `aria-label`s. Inside the sticky batch action bar, use crisp **icons with tiny captions underneath** (`Done`, `Date`, `Project`, `Priority`, `Copy`, `Delete`) plus a compact count badge. Prefer compact icons over verbose labels across the Calendar grid, Batch Import modal, and Settings → Tasks Notion import card.
- Batch Edit action bar stays single-row on desktop and wraps neatly into at most 2 compact rows on mobile (`<= 640px`), positioned above the mobile bottom tab bar and replacing/hiding the Quick Capture FAB while `Select` mode is active so controls never collide.
- AI Batch Import Relay follows the exact 2-step visual grammar established by `EntityCleanupModal` (`1. Input & Copy Prompt` → `2. Paste JSON & Preview Schedule`, plus `Batch History & Undo`).

---

## 7. Technical Considerations

- `server/src/tasks/batchImportRelay.ts` must remain 100% universal (`SqlDb` only, zero `node:*` imports) so offline PWA users can even generate prompts, copy them when online later, or paste previously generated JSON offline.
- `server/src/tasks/notionTaskImporter.ts` lives strictly server-side because Notion's REST API does not permit browser CORS and requires server-side fetch; it reuses the proven `Notion Testing` discovery/parser logic cleanly filtered to active projects and non-Done tasks (skipping subtasks of Done parents and omitting `task_completions` backfill).
- Batch completion of recurring tasks inside `POST /tasks/batch` must invoke the exact same `completeTask()` fixed-recurrence logic as single-task check-off so `task_completions` stays consistent.
- Batch duplication (`action: "duplicate"`) runs in one SQLite transaction, clears `completed_at` and `notion_page_id`, forces `status = 'todo'`, clones child subtasks when a parent is selected, deduplicates if both parent and child are selected, and keeps the existing `parent_task_id` if only a subtask is selected.

---

## 8. Success Metrics

- Rescheduling 10+ overdue tasks takes `< 5` seconds via `Select` → `Date`, and duplicating 1+ task (with subtasks) takes 1 click via `Copy`.
- Converting a 30-item playlist/syllabus via AI Batch Import Relay produces zero weekday-mismatch dates (thanks to the injected calendar anchor) and rolls back cleanly in 1 click via **Undo Last Batch**.
- One-time Notion migration imports only active `Projects [UT]` & open `Tasks [UT]` (zero Done tasks, zero orphan subtasks of Done parents) idempotently with zero duplicated rows on re-run and zero stored Notion tokens.
- Calendar, Batch Edit (incl. Duplicate), and Batch Import Relay pass Playwright offline emulation with `0` network errors.

---

## 9. Open Questions

- None — all design decisions were resolved during requirements review.
