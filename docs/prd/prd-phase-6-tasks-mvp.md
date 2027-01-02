# PRD: Phase 6 — DeuxCer Tasks MVP

| Field | Value |
| --- | --- |
| **Phase** | Phase 6 — DeuxCer Tasks MVP |
| **Status** | **Implemented & Verified** (SRS `v2.1` · Migrations `007_tasks_module` + `007b_task_project_emoji`) |
| **Version** | `1.1` |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

Users currently track tasks separately in Notion's **Ultimate Tasks 3.0** template (`Tasks [UT]` & `Projects [UT]`), which suffers from slow mobile loading, clunky manual recurring-date bumping, missing explicit completion timestamps, and lack of a separate scheduled `Do Date` vs. hard `Due Date`.

**Phase 6** introduces a fast, native, **100% offline-first Task Manager** inside DeuxCer as the first half of the unified super-app workspace (**`Tasks | Journal`**). It preserves Ultimate Tasks 3.0's core structure (`Projects → Tasks → Sub-Tasks`, Priorities, Statuses, Due Dates, Fixed Recurrence) while adding focused student improvements (unified `Course`/`Project`/`Area` with **Academic Terms**, separate `Do Date` vs. `Due Date`, simple 4-value Task Types, Effort estimates, an Assessment countdown strip, and a bottom-right circular **Quick Capture FAB**). Because all data lives inside each user's per-user SQLite database on the Phase 5B universal `SqlDb` adapter, everything runs at `0 ms` latency offline in the Android PWA and syncs seamlessly across PC and phone via Google Drive `appDataFolder`.

---

## 2. Goals

- Make **`Tasks → Today`** the clean, immediate default landing view when opening DeuxCer, while keeping the **`Journal`** workspace completely uncluttered.
- Replace Notion's sluggish Ultimate Tasks workflow with a list-first, zero-bloat workspace (`Today`, `Tomorrow`, `Upcoming`, `Projects`) backed by per-user SQLite.
- Eliminate Notion's biggest pain points: separate `Do Date` vs. `Due Date`, automatic explicit `completed_at` timestamps, and true auto-advancing **fixed-schedule recurrence** with immutable completion history and instant Undo.
- Support student workflows cleanly without schema bloat: unified Projects (`Course` / `Project` / `Personal Area`) grouped by **Academic Terms** with 1-click **Archive Semester**, simple Task Types (`General`, `Assessment`, `Study`, `Chore`), Effort estimates, and an upcoming Assessment countdown strip.
- Deliver **100% offline-first operation** (`0 ms` local SQLite-WASM OPFS in Android PWA & desktop) with automatic Phase 5B LWW cloud sync on reconnect.

---

## 3. User Stories

### US-P6-01: Universal `007_tasks_module` SQLite Schema & Demo Dataset
**Description:** As a developer, I need an additive, universal `SqlDb` schema migration for terms, projects, tasks, completions, and import batches plus a synthetic Student Demo dataset so both Node and browser SQLite-WASM run identically.

**Acceptance Criteria:**
- [x] Adds additive migration `007_tasks_module` creating `task_terms`, `task_projects`, `tasks`, `task_completions`, and `task_import_batches` with foreign keys and indexes (preserving all Phases 1–5 tables untouched).
- [x] Schema strictly excludes `smart_list`, `energy_level`, `grade_weight`, and `assignee`.
- [x] All repositories (`tasksRepository.ts`) and pure helpers (`shared/taskQuickCapture.ts`, `shared/taskRecurrence.ts`) depend only on `shared/sqlDb.ts` (zero `node:*` imports).
- [x] `sampleData.ts` seeds a realistic synthetic Student Demo dataset (terms, courses, personal projects, overdue/today/tomorrow/upcoming/unscheduled tasks, subtasks, recurring items, and historical completions) isolated strictly to `mode=demo`.
- [x] Typecheck and unit/integration tests pass.

### US-P6-02: Top-Level `Tasks | Journal` Workspace Switcher & Default Launch
**Description:** As a user opening DeuxCer on desktop or Android, I want to land straight on `Tasks → Today` and switch cleanly between `Tasks` and `Journal` without crowding the header.

**Acceptance Criteria:**
- [x] `HeaderBar` adds a compact **`Tasks | Journal`** workspace switcher.
- [x] Default launch opens **`Tasks → Today`** (while honoring explicit URL params such as `?workspace=journal` or `?mode=demo`).
- [x] On desktop (`> 768px`), both **`Tasks | Journal`** and **`Demo | Live`** remain directly visible in the top bar.
- [x] On mobile (`<= 768px`), **`Demo | Live`** moves into the Account menu popover (and Settings) so **`Tasks | Journal`** occupies its exact 2-button top-bar slot with zero added top-bar items (`[Notch] DeuxCer ·` left ↔ `[Tasks | Journal] [⚙] [Account/Sign in]` right). Signed-out mobile visitors auto-land in Demo Mode (amber status dot) and tap **`Sign in`** to enter Live Mode.
- [x] On mobile (`<= 768px`), toggling **`Tasks | Journal`** swaps the bottom-bar tabs cleanly (`Today / Tomorrow / Upcoming / Projects` — 4 real tabs in Phases 6–7 with zero dead placeholder tab, expanding to 5 with `Analytics` in Phase 8 — ↔ `Overview / Explorer / Entities / Events / Wiki`).
- [x] Switching to `Journal` renders zero task controls or Quick Capture UI.
- [x] Typecheck passes.
- [x] Verify in browser at `1280×900`, `768×1024`, and `390×844` with zero horizontal overflow.

### US-P6-03: Circular Bottom-Right Quick Capture FAB
**Description:** As a student capturing tasks quickly on desktop or phone, I want a bottom-right circular `+` button that expands and auto-focuses a smart capture input defaulting to Today.

**Acceptance Criteria:**
- [x] Circular **`+`** Quick Capture FAB is pinned at the bottom-right in the **`Tasks`** workspace only (matching `Ask` in `Journal` and clearing the mobile bottom tab bar with safe-area padding).
- [x] Clicking/tapping the FAB expands a compact popover/sheet and immediately **auto-focuses** the text input (`Escape` or backdrop click closes cleanly).
- [x] When no date is entered (and user does not clear date), `do_date` defaults to **Today** so the task appears immediately in `Today → Active`.
- [x] Live parsed preview pills update as the user types inline tokens: `@Project` (fuzzy autocomplete against active projects/courses), `!urgent` / `!high` / `!med` / `!low`, `#general` / `#assessment` / `#study` / `#chore`, `~15m` / `~30m` / `~1h` / `~2h`, `do:today|tmr|thu|YYYY-MM-DD`, `due:...`, and `every day / every tue thu / every 2w`.
- [x] Displays a compact 1-tap chip row (`Today`, `Tomorrow`, `Clear Date`, `Project ▾`, `Priority ▾`, `Type ▾`, `Effort ▾`) for fast thumb entry on mobile.
- [x] Submitting saves immediately (`0 ms` locally in OPFS) and closes or clears cleanly for rapid entry.
- [x] Typecheck passes.
- [x] Verify in browser on desktop and mobile viewports.

### US-P6-04: `Today` (`Active | Done`), Overdue Reschedule & Assessment Countdown
**Description:** As a user planning my day, I want `Today` to show what I need to do now, what I already finished today, any overdue items I can reschedule in one click, and upcoming Assessments at a glance.

**Acceptance Criteria:**
- [x] `Today` displays **`Active` | `Done`** subtabs with live item counts.
- [x] `Active` shows tasks with `do_date = today` or `due_date = today` (not `done`), sorted by priority/due urgency, with inline status check-off, subtask expansion, and click-to-edit detail drawer/panel.
- [x] `Done` displays tasks/completion entries completed today (`task_completions.completed_date = today`) with an **Undo / Uncomplete** button.
- [x] When overdue tasks exist (`status != 'done'` and `do_date < today` or `due_date < today`), displays a prominent overdue banner with a 1-click **`Move overdue Do Dates to Today`** action.
- [x] Displays a compact **Upcoming Assessments** countdown strip (next upcoming open tasks with `task_type = 'assessment'` and `due_date >= today`, showing days remaining and subtask completion count e.g. `3/5`).
- [x] Typecheck passes.
- [x] Verify in browser.

### US-P6-05: `Tomorrow` & `Upcoming` (List + Unscheduled + Filters)
**Description:** As a student planning ahead at night or over the weekend, I want a dedicated `Tomorrow` list and a filterable `Upcoming` list that also surfaces unscheduled tasks so nothing slips through the cracks.

**Acceptance Criteria:**
- [x] `Tomorrow` lists open tasks with `do_date = tomorrow` or `due_date = tomorrow`, plus inline quick-edit for dates/priority/project.
- [x] `Upcoming` displays future dated tasks chronologically (grouped by date / next 7 days / later) plus a collapsible **Unscheduled** section for open tasks with `do_date IS NULL AND due_date IS NULL`.
- [x] `Upcoming` provides clean filters by **Project/Course**, **Priority**, **Task Type** (`General`, `Assessment`, `Study`, `Chore`), and text search.
- [x] Typecheck passes.
- [x] Verify in browser.

### US-P6-06: Unified `Projects` (`Course` / `Project` / `Area`), Academic Terms & Subtasks
**Description:** As a student juggling classes and personal projects, I want to group Courses by Academic Term, track progress rollups, manage subtasks, and archive an entire semester in one click.

**Acceptance Criteria:**
- [x] Supports full CRUD for **Academic Terms** (`task_terms`) and unified **Projects** (`task_projects` with `kind`: `course | project | area`, optional `term_id`, `status`, `code`, `color_hex`, `notes`).
- [x] `Projects` tab displays Projects grouped by Term (plus ungrouped Projects/Areas and a `"No Project"` bucket) with live rollups (% completed, open count, overdue count, next deadline).
- [x] Clicking a Project opens its detail & task list supporting nested **Sub-Tasks** (which inherit their parent's Project automatically).
- [x] Provides a 1-click **Archive Semester** action on any Term (with inline confirmation) that marks the term and its assigned courses as `archived`, hiding them from active pickers while keeping them accessible via an "Archived" toggle and historical analytics.
- [x] Deleting a Project or Task uses inline confirmation banners (consistent with DeuxCer's UX rules).
- [x] Typecheck passes.
- [x] Verify in browser.

### US-P6-07: Fixed-Schedule Recurrence & Completion History
**Description:** As a user with daily habits and weekly class routines, I want checking off a recurring task to log my completion for history/streaks and automatically roll the task forward to its next fixed date.

**Acceptance Criteria:**
- [x] Tasks support fixed-schedule recurrence (`recur_interval` + `recur_unit`: `day | week | month | year`, and/or specific weekdays `recur_days_json` e.g. `Mon, Wed, Fri`).
- [x] Checking off a recurring task atomically inserts an immutable `task_completions` record (visible in `Today → Done`) and advances `do_date` (and `due_date`, preserving lead-time offset) strictly past `completed_date` to the next fixed occurrence.
- [x] Checking off any task (one-off or recurring) displays a brief non-blocking toast with **Undo** that removes the `task_completions` entry and restores the exact prior `status`, `do_date`, and `due_date`.
- [x] Typecheck and unit tests (`taskRecurrence.test.ts`) pass.

### US-P6-08: 100% Offline-First PWA Execution & LWW Sync Parity
**Description:** As an Android PWA and desktop user, I want every Phase 6 task workflow to run instantaneously offline and sync seamlessly via Google Drive `appDataFolder` when reconnected.

**Acceptance Criteria:**
- [x] Every Phase 6 API call routes directly through the browser SQLite-WASM (`opfs-sahpool`) Web Worker in Live PWA mode with zero network requests (`0 ms` offline latency).
- [x] All task/project/term mutations mark local OPFS dirty and trigger Phase 5B's existing ~15s debounced / online / foreground LWW Google Drive `appDataFolder` sync.
- [x] Playwright offline emulation test (`context.setOffline(true)` → Quick Capture task → check off recurring task → reload offline → verify persistence → `setOffline(false)`) passes.
- [x] Verify in browser (`390×844` mobile offline emulation).

---

### US-P6-09: Phase 6 UX Overhaul & `/unslop` Redesign (`v1.1`)
**Description:** As a daily user on desktop and Android, I want quiet, scannable task lists, instant Notion-style auto-save, contextual `+ Add Task` triggers, two-way Quick Capture sync with upward autocomplete, project emojis, and inline calendar date pickers.

**Acceptance Criteria:**
- [x] Additive migration `007b_task_project_emoji` adds `emoji TEXT NOT NULL DEFAULT ''` to `task_projects`; demo projects include curated emojis.
- [x] Additive migration `007c_task_project_default_priority` adds `default_priority TEXT NOT NULL DEFAULT 'none'` on `task_projects`; new tasks created in that project inherit it (Quick Capture auto-inserts `!<priority>` on project selection, manually overridable including `!none`).
- [x] Creation-time **subtask priority inheritance**: creating a subtask copies its parent task's priority by default (falling back to the project's `default_priority` if the parent's priority is `None`, manually overridable including `!none`), and selecting a `Parent` in Quick Capture (via chip, `sub:` autocomplete, or contextual `+ Add Task` under a parent) auto-inserts the inherited `!<priority>` token.
- [x] `Kind` selector and `Course` / `Area` badges are removed from the UI (everything is called **Project**; DB `kind` defaults to `'project'`).
- [x] Unified `ProjectDetailDrawer` slide-over drawer (same pattern as `TaskDetailDrawer`) opens both from clicking a main task's project indicator on any tab (without switching tabs) and from clicking a project card on the `Projects` directory tab. Clicking `Edit` replaces the drawer content in-place with a `←` Back arrow instead of `×`, and expands `Academic term`, `Status`, and `Default priority` dropdowns full width to the right.
- [x] Custom `.dc-root`-portaled emoji picker popup (`EmojiPickerPopover`, ~60 categorized emojis in `Academic`, `Tech`, `Life`, `Symbols` + search/custom paste + `Clear`) sits next to color swatches in Project form; project emoji prepends code/name across cards, headers, dropdowns, and task rows.
- [x] `/unslop` task rows replace high-contrast bordered pills with quiet inline metadata, softened/desaturated date (`Do`, `Due`, `Overdue`) and priority asterisk (`*`–`****`) colors, sentence-case headings, wider `Do`/`Due` spacing, and FAB bottom clearance. Secondary metadata (project, type, status, effort, recurrence, Do/Due dates, subtask count, and priority stars) dims uniformly to `opacity: 0.48` at rest (`0.72` for overdue dates) while checkbox & title stay at `100%`, restoring to `100%` on desktop hover, keyboard focus, or mobile tap/hold (without shifting layout).
- [x] All subtasks are expanded by default, **never stand alone** across `Today` (Active, Overdue, Completed), `Tomorrow`, or `Upcoming` (active lists show **open** subtasks only while parent counts e.g. `1/3` still reflect all subtasks; completed subtasks stay limited to `Completed today`, and full open+done subtasks remain visible inside `TaskDetailDrawer` and `ProjectDetailDrawer`; orphan subtasks whose parent isn't already in that section are wrapped inside their real parent row displaying only that section's matching open subtasks), and show clickable `Do` dates.
- [x] Clicking any `Do` or `Due` date on a task or subtask (or the subtle calendar icon on unscheduled rows with neither date set) opens a `.dc-root`-portaled floating calendar popover (`TaskDatePopover`) inheriting dark-green tokens and IBM Plex typography, featuring a unified **`Do | Due`** tab switcher (opening on whichever date pill was clicked so either date can be set/edited without opening Task Details) and generous `Tomorrow` shortcut spacing, saving immediately on click. `TaskDetailDrawer` retains its separate `Do date` / `Due date` 2-column layout while opening the same unified `Do | Due` popover from either trigger.
- [x] Task-row `Today`/`Tmr`, `Edit`, and inline quick-edit bar are removed.
- [x] `Today` unifies Active and Done into one page (`Overdue` with compact right-aligned `Move to Today` button on mobile, `Scheduled for today`, and an always-visible `Completed today ▾` section sorted **earliest to latest** whose subtle date trigger opens `TaskDatePopover` in past-focused mode — `Today`, `Yesterday`, `-7d` — to browse any date's completed tasks); completed items have no strikethrough and clicking a Done checkbox restores them to Active immediately.
- [x] Upcoming Assessments strip renders as a compact vertically-scrollable single-row list (`max-height: 124px`) showing title, optional subtask progress (e.g. `1/2`), short days left (`3d`), and subject/project.
- [x] Quick Capture sits almost flush with the bottom of the screen (desktop `bottom: 8px; right: 86px`, mobile `bottom: calc(6px + env(safe-area-inset-bottom, 0px))`), truncates long project names with `...` in the `Project` toolbar chip, displays a balanced **3×2 grid** on mobile (`<= 600px`), supports `do:tom`/`due:tom`, numeric dates (`do:1/8`, `due:1/8`, `due:1/8/2027`), unquoted multi-word `@Code Name` and `sub:Parent Title` when typed manually alongside quoted `@"Code Name"` / `sub:"Parent Title"` inserted from chips and autocomplete, unified **upward floating autocomplete listbox** across ALL 6 toolbar chips (`Date ▾` including `Pick date…` calendar popover, `Project ▾`, `Parent ▾`, `Priority ▾`, `General ▾`, `Effort ▾`) and inline `@`/`!`/`#`/`~`/`sub:` tokens with two-way sync to `rawText`, and sorts `Project` & `Parent` by `updatedAt DESC` capped to the **top 5**.
- [x] Instant local-first OPFS boot: reopening the app online with a cached local OPFS DB for the current user renders local tasks immediately (`0 ms`) while auth revalidation and LWW cloud sync run asynchronously in the background.
- [x] Task Detail Drawer expands `Status`, `Priority`, `Task type`, `Project`, and new **`Parent`** dropdowns full width to the right (unified downward `DropdownSelect` with all active `Project`/`Parent` options sorted `updatedAt DESC` + search input when `> 8` items; `Parent` disabled when task has subtasks), removes the custom numeric effort input, and shares `TASK_EFFORT_PRESETS = [15, 30, 45, 60, 120, 180]` (`15m`, `30m`, `45m`, `1h`, `2h`, `3h`) with Quick Capture.
- [x] Contextual `+ Add Task` buttons (centered when empty, low-contrast wide bottom button when populated) across Today, Tomorrow, Upcoming, Unscheduled, Projects, expanded Subtasks (defaulting `do_date` to `do:tom` when added from the `Tomorrow` tab), and Drawer open Quick Capture with tokens pre-filled and cursor placed before the first token. `TaskDetailDrawer` always displays **all** subtasks of a parent task regardless of which tab or date filter is active, using the exact same full `<TaskRow>` editor as `ProjectDetailDrawer` (priority stars, effort, clickable `Do`/`Due` dates via `TaskDatePopover`, subtle dimming, open subtasks sorted before done, wide `+ Add Task`, and an icon-only `Select` toggle for batch-editing subtasks).
- [x] Notion-style auto-save applies edits immediately on existing Tasks, Projects, and Terms (zero `"Save Changes"` / `"Save Term"` buttons; `"Create"` kept only for brand-new items).
- [x] Mobile bottom-nav tab switching avoids stale-tab flashes, Term edit grid and Drawer mobile layouts align cleanly, description textarea has balanced padding, and rollover Undo toast never wraps awkwardly.

---

## 4. Functional Requirements

- **FR-TASK-01:** Top-level `Tasks | Journal` workspace switcher in `HeaderBar`; default landing screen is `Tasks → Today`; on desktop (`> 768px`) both `Tasks | Journal` and `Demo | Live` stay in the top bar, while on mobile (`<= 768px`) `Demo | Live` moves into the Account menu popover so `Tasks | Journal` takes its exact top-bar slot with zero added items; mobile bottom bar (`<= 768px`) swaps cleanly between `Today / Tomorrow / Upcoming / Projects` (4 tabs in Phases 6–7, adding `Analytics` in Phase 8) and the 5 Journal tabs; `Journal` workspace stays uncluttered.
- **FR-TASK-02:** Additive SQLite migration `007_tasks_module` (`task_terms`, `task_projects`, `tasks`, `task_completions`, `task_import_batches`) supporting unified Projects (`course | project | area`), Academic Terms w/ 1-click Archive Semester, subtasks inheriting parent Project, separate `do_date` & `due_date`, 4-value `task_type` (`general | assessment | study | chore`), `effort_minutes`, Markdown `description`, explicit `completed_at`, and strictly excluding `smart_list` and `energy_level`.
- **FR-TASK-03:** List-first `Today` (`Active | Done` subtabs, overdue quick-reschedule banner, upcoming Assessment countdown strip), `Tomorrow`, `Upcoming` (chronological list + Unscheduled section + Project/Priority/Type/search filters), and `Projects` (grouped by Term/status, progress rollups, inline task/subtask list, `"No Project"` bucket).
- **FR-TASK-04:** Circular bottom-right Quick Capture FAB in `Tasks` workspace only; click/tap expands and auto-focuses smart input; `do_date` defaults to Today unless specified or cleared; live parsed preview pills (`@Project`, `!priority`, `#type`, `~effort`, `do:`, `due:`, `every ...`) + mobile 1-tap chips.
- **FR-TASK-05:** Fixed-schedule recurrence (`day | week | month | year` + weekday selection) logging immutable `task_completions` rows and auto-rolling `do_date`/`due_date` forward with instant Undo.
- **FR-TASK-06:** Read-only synthetic Student Demo dataset across all Tasks tabs in `mode=demo`.
- **FR-TASK-07 (Offline Functionality):** All Phase 6 reads, writes, Quick Capture parsing, fixed-schedule recurrence advancement, completion logging, and Undo execute 100% offline via `shared/sqlDb.ts` inside the browser SQLite-WASM (`opfs-sahpool`) Web Worker (`0 ms` latency), automatically syncing across devices via Phase 5B LWW Google Drive `appDataFolder` snapshots upon reconnect.

---

## 5. Non-Goals (Out of Scope for Phase 6)

- Calendar view toggle, Batch Editing (`Select` mode), AI Batch Import & Pacing Prompt Relay, and One-Time Notion API Import (deferred to **Phase 7**).
- Task Analytics tab / charts / breakdowns (deferred to **Phase 8**).
- `smart_list`, `energy_level`, Kanban board, Grade Weight %, Groupwork Waiting-On / Assignees, Subtask Templates, and Android home-screen widgets/shortcuts.
- Cross-links between Tasks and Journals / Entities / Wiki / RAG.
- Time Tracking / Windows Document Picture-in-Picture floating timer (future Phase 9).

---

## 6. Design Considerations

- Reuses DeuxCer's techno dark-green tokens (`.dc-root`, `IBM Plex Sans` + `IBM Plex Mono` `tabular-nums`, hairline borders, `useModalFocusTrap`, inline confirmation banners, `DropdownSelect`).
- Circular `+` Quick Capture FAB mirrors `Ask` FAB positioning and clears the mobile bottom tab bar (`<= 768px`) using `env(safe-area-inset-bottom)`.
- Task list rows stay dense, scannable, and uncluttered ("Show, Not Tell" — no verbose helper subtitles).

---

## 7. Technical Considerations

- **Phase 5B Universal `SqlDb` Constraint:** Every domain module in Phase 6 (`shared/taskQuickCapture.ts`, `shared/taskRecurrence.ts`, `server/src/repositories/tasksRepository.ts`) MUST avoid `node:fs`, `node:path`, and `node:crypto` (use `shared/cryptoUtils.ts` if needed) so Vite bundles them cleanly into the SQLite-WASM Web Worker.
- **Local Date Handling:** Always pass `localToday` (`YYYY-MM-DD` computed in the user's browser timezone) to date-sensitive queries (`Today`, `Tomorrow`, overdue checks, recurrence roll-forward) so UTC server clocks on Railway never mismatch the user's local midnight.
- **Subtask Cascade:** Deleting a parent task cascades to its subtasks (`ON DELETE CASCADE`); completed history in `task_completions` sets `task_id = NULL` (`ON DELETE SET NULL`) so historical streaks and Phase 8 analytics are never corrupted when old tasks are deleted.

---

## 8. Success Metrics

- Opening DeuxCer lands on `Tasks → Today` in `< 500 ms` online or offline (Airplane Mode).
- Capturing a task via the Quick Capture FAB takes `< 3` seconds (desktop keyboard or mobile thumb chips) and persists at `0 ms` locally.
- Checking off a recurring task logs history and rolls the next date forward accurately with `0` date-drift bugs across unit tests.
- All unit, integration, and Playwright E2E tests (including offline emulation and `390×844` mobile layout) pass with `0` console errors.

---

## 9. Open Questions

- None — all design decisions were resolved during requirements review.
