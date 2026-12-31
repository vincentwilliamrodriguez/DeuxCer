# PRD: Phase 8 — Task Analytics

| Field | Value |
| --- | --- |
| **Phase** | Phase 8 — Accomplished Tasks Analytics & History |
| **Status** | **Planned** (SRS `v2.1` · Builds on Phases 6–7 `007_tasks_module`) |
| **Version** | `1.0` |
| **Date** | 2026-12-30 |
| **Reference Specs** | [SRS.md](../SRS.md) · [DESIGN.md](../DESIGN.md) |

---

## 1. Introduction / Overview

The sibling app [Notion Testing](file:///c:/Users/Vincent/Documents/Agentic%20AI%20Projects/Google%20Antigravity/Notion%20Testing) provided rich analytics over accomplished tasks (streaks, completion rates, cycle times, on-time rates, priority-stacked trends, and attribute breakdowns), but relied on slow Notion API polling and fell back to `last_edited_time` whenever Notion lacked an explicit completion date.

**Phase 8** brings the full **Accomplished Tasks Analytics** suite natively into DeuxCer as the **`Analytics`** tab of the `Tasks` workspace—powered directly by Phase 6's explicit `completed_at` timestamps and immutable `task_completions` history. Because `taskAggregator.ts` runs against Phase 5B's universal `SqlDb` adapter, every chart, streak, breakdown, and cross-filter computes **100% offline at `0 ms` latency** on both desktop and the Android PWA.

---

## 2. Goals

- Absorb and upgrade the full analytical power of `Notion Testing` directly inside DeuxCer's techno dark-green design system.
- Deliver accurate completion streaks, cycle times, and on-time rates backed by explicit `task_completions` records (eliminating Notion's `last_edited_time` distortion and preserving recurring task history).
- Provide fast, interactive cross-filtering across date presets, Projects/Courses, Priorities, Task Types, Cadence, and Hierarchy.
- Compute all analytics **100% offline** in browser SQLite-WASM (`opfs-sahpool`) with zero server round-trips.

---

## 3. User Stories

### US-P8-01: Universal `taskAggregator.ts` Analytics Engine
**Description:** As a developer, I need a pure `SqlDb` task analytics aggregator that computes KPIs, streaks, contiguous trend buckets, breakdowns, and paginated completed rows identically on Node and browser SQLite-WASM.

**Acceptance Criteria:**
- [ ] `server/src/analytics/taskAggregator.ts` uses only `shared/sqlDb.ts` (zero `node:*` imports) and accepts `localToday` (`YYYY-MM-DD`) so streaks and "today/this week/this month" counts respect the user's local timezone.
- [ ] Computes global & filtered KPIs: `totalAllAccomplished`, `totalTasksInDatabase`, `completionRatePct`, `completedToday`, `completedThisWeek`, `completedThisMonth`, `currentStreakDays`, `bestStreakDays`, `avgPerActiveDay`, `medianCycleTimeDays`, and `onTimeRatePct` (excluding tasks with no `due_date`).
- [ ] Generates contiguous `Day`, `Week`, and `Month` trend buckets with per-priority stacked counts (`byPriority`).
- [ ] Computes 7 breakdowns (`byProject`, `byPriority`, `byTaskType`, `byCadence`, `byHierarchy`, `byDueCompliance`, `byDayOfWeek`), strictly omitting `bySmartList` and `byAssignee`.
- [ ] Typecheck and comprehensive unit tests (`taskAggregator.test.ts`, covering timezone edge cases, recurring completion streaks, empty states, and filtered vs. global KPIs) pass.

### US-P8-02: `Tasks → Analytics` Filter Strip & KPI Cards
**Description:** As a student reviewing my semester or weekly output, I want clear top-level KPIs and quick filters by date range, course/project, priority, and task type.

**Acceptance Criteria:**
- [ ] Activates the 5th tab (**`Analytics`**) in the `Tasks` workspace (and mobile bottom tab bar at `<= 768px`).
- [ ] Renders a compact filter strip matching DeuxCer's `FilterStrip` grammar: Date Range presets (`7D`, `30D`, `90D`, `1Y`, `All`, `Custom`), Granularity (`Day`, `Wk`, `Mo`), **Project/Course** (including archived terms/projects for historical review), **Priority**, **Task Type** (`General`, `Assessment`, `Study`, `Chore`), **Cadence/Hierarchy** (`All`, `Top-Level`, `Subtask`, `Recurring`), search input, and **Reset** button.
- [ ] Displays responsive KPI cards using `tabular-nums`: Total Accomplished (+ Completion Rate %), Today / Week / Month velocity, Daily Streak (Current + Best), Median Cycle Time (days), and On-Time Rate %.
- [ ] Typecheck passes.
- [ ] Verify in browser at `1280×900` and `390×844`.

### US-P8-03: Interactive Completion Trend Chart & Attribute Breakdowns
**Description:** As a user tracking my productivity patterns, I want a priority-stacked trend chart and clickable attribute breakdowns to see where my effort goes.

**Acceptance Criteria:**
- [ ] Renders a responsive SVG **Completion Trend Chart** matching DeuxCer's techno dark-green aesthetic with contiguous buckets stacked by Priority (`Urgent`, `High`, `Medium`, `Low`, `None`), clean tick thinning for long ranges, and hover + keyboard-accessible crosshair tooltip.
- [ ] Renders interactive horizontal breakdown cards for:
  1. **By Project / Course** (using each project's color dot & count/percentage)
  2. **By Priority**
  3. **By Task Type** (`General`, `Assessment`, `Study`, `Chore`)
  4. **By Cadence** (`One-Off` vs. `Recurring`)
  5. **By Hierarchy** (`Top-Level` vs. `Sub-Task`)
  6. **By Due-Date Compliance** (`On-Time`, `Overdue`, `No Due Date`)
  7. **By Day of Week** (`Mon`–`Sun`)
- [ ] Clicking a Project, Priority, Task Type, or Cadence breakdown bar cross-filters the Analytics view cleanly (clicking again clears the filter).
- [ ] Typecheck passes.
- [ ] Verify in browser.

### US-P8-04: Searchable Accomplished Tasks Ledger
**Description:** As a user looking back at what I finished in a course or week, I want a paginated, sortable table of accomplished tasks with clear due-compliance and cycle-time badges.

**Acceptance Criteria:**
- [ ] Displays a paginated, sortable table of filtered `task_completions` rows showing Title, Project/Course, Priority, Task Type, Completed Date, Due Compliance (`On-Time` / `Overdue` / `—`), Cycle Time, and Recurring badge.
- [ ] Supports sorting by Completed Date (default descending), Cycle Time, Priority, and Title with accessible `aria-sort` attributes.
- [ ] Clicking a row opens a lightweight detail view (showing notes, parent/subtasks if task still exists, or snapshot metadata if deleted).
- [ ] Works identically on Demo Mode's synthetic historical completions dataset.
- [ ] Typecheck passes.
- [ ] Verify in browser.

### US-P8-05: 100% Offline-First Execution in Android PWA & Desktop
**Description:** As an Android PWA user checking my streaks or semester stats on a commute with no signal, I want the entire Task Analytics dashboard to compute instantaneously offline.

**Acceptance Criteria:**
- [ ] `GET /api/deuxcer/tasks/analytics` executes 100% locally via `shared/sqlDb.ts` inside the browser SQLite-WASM (`opfs-sahpool`) Web Worker (`0 ms` network latency, zero online dependency).
- [ ] All filters, trend granularities, cross-filters, and paginated ledger queries work seamlessly in Airplane Mode.
- [ ] Playwright offline emulation test (`context.setOffline(true)` → open `Tasks → Analytics` → switch `7D`/`30D`/`All` & `Day`/`Wk`/`Mo` → click breakdown bar to cross-filter → verify KPIs & table update with `0` network errors) passes.

---

## 4. Functional Requirements

- **FR-TSTAT-01:** Dedicated `Analytics` tab inside `Tasks` with filter strip (`7D`/`30D`/`90D`/`1Y`/`All`/`Custom`, `Day`/`Wk`/`Mo`, Project/Course, Priority, Task Type, Cadence/Hierarchy, Search, Reset).
- **FR-TSTAT-02:** Global and filtered Accomplished Tasks KPIs (total accomplished, completion rate %, today/week/month counts, current & best daily streaks, avg per active day, median cycle time in days, on-time completion rate %).
- **FR-TSTAT-03:** Interactive SVG Completion Trend Chart stacked by Priority + 7 clickable cross-filtering Attribute Breakdowns (Project/Course, Priority, Task Type, Cadence, Hierarchy, Due Compliance, Day of Week; explicitly omitting `Smart List` and `Assignee`).
- **FR-TSTAT-04:** Paginated, sortable Completed Tasks Ledger backed by immutable `task_completions` snapshots.
- **FR-TSTAT-05 (Offline Functionality):** Full Task Analytics aggregation, chart generation, cross-filtering, and ledger pagination run 100% offline via `shared/sqlDb.ts` in browser SQLite-WASM (`opfs-sahpool`) at `0 ms` latency with zero server dependency.

---

## 5. Non-Goals (Out of Scope for Phase 8)

- Journal × Task mood/scale/meaningfulness correlations or Day Reader cross-links (deferred until cross-workspace integration is requested).
- `Smart List` and `Assignee` breakdowns (those fields do not exist in DeuxCer Tasks).
- Time-tracked hours / Pomodoro duration charts (deferred to future Phase 9 Time Tracking).
- PDF/CSV export of analytics charts.

---

## 6. Design Considerations

- Reuse DeuxCer's exact SVG chart patterns (`TrendChart` crosshair tooltips, tick thinning, `tabular-nums`, accessible keyboard scrubbing) and `MoodDistribution` / `WeekdayProfile` bar aesthetics rather than introducing external charting libraries.
- Breakdown grid stacks cleanly into 2 columns on desktop and 1 column on mobile (`<= 768px`) with zero horizontal overflow.

---

## 7. Technical Considerations

- **Immutable Snapshot Integrity:** Reading historical breakdowns from `task_completions` snapshots ensures that even if a user archives a Term, deletes an old task, or changes a recurring task's future priority, past completion stats remain historically accurate.
- **Zero-Allocation Speed:** With indexed `completed_date` queries on `task_completions` in SQLite-WASM, aggregating `10,000+` completion records executes in `< 25 ms` locally in the Web Worker.

---

## 8. Success Metrics

- Analytics tab renders and cross-filters in `< 50 ms` locally in Airplane Mode.
- Streak, median cycle time, and on-time rate calculations achieve 100% parity against unit test fixtures (including recurring tasks and timezone boundaries).
- All Vitest unit/integration tests and Playwright E2E tests (including offline emulation and `390×844` mobile layout) pass with `0` console errors.

---

## 9. Open Questions

- None — all design decisions were resolved during requirements review.
