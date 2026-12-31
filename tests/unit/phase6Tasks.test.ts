import { describe, expect, it } from "vitest";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { applyMigrations } from "../../server/src/db/schema.js";
import {
  archiveTaskTerm,
  completeTask,
  createTask,
  createTaskProject,
  createTaskTerm,
  listTaskProjects,
  listTasks,
  quickCaptureTask,
  rescheduleOverdueTasks,
  uncompleteTask,
  updateTask,
} from "../../server/src/repositories/tasksRepository.js";
import type { SqlDb, SqlInputValue, SqlStatement } from "../../shared/sqlDb.js";
import {
  parseQuickCapture,
  upsertQuickCaptureToken,
} from "../../shared/taskQuickCapture.js";
import {
  addMonthsClampedIso,
  addYearsClampedIso,
  computeNextRecurringDates,
  formatRecurrenceSummary,
} from "../../shared/taskRecurrence.js";

function createStrictSqlDbProxy(inner: SqlDb): SqlDb {
  return {
    exec(sql: string) {
      inner.exec(sql);
    },
    prepare(sql: string): SqlStatement {
      const st = inner.prepare(sql);
      return {
        get: (...params: SqlInputValue[]) => st.get(...params),
        all: (...params: SqlInputValue[]) => st.all(...params),
        run: (...params: SqlInputValue[]) => st.run(...params),
      };
    },
  };
}

describe("Phase 6 — taskQuickCapture (unit)", () => {
  const localToday = "2026-12-31"; // Thursday
  const projects = [
    { id: 1, name: "Data Structures & Algorithms", code: "CS201", status: "doing" },
    { id: 2, name: "Applied Statistics", code: "STAT210", status: "doing" },
    { id: 3, name: "Old Course", code: "OLD101", status: "archived" },
  ];

  it("defaults doDate to localToday when no do: token is supplied", () => {
    const res = parseQuickCapture("Buy index cards", { localToday, projects });
    expect(res.title).toBe("Buy index cards");
    expect(res.doDate).toBe("2026-12-31");
    expect(res.dueDate).toBeNull();
    expect(res.doDateCleared).toBe(false);
  });

  it("parses @Project (code/fuzzy/quoted), !priority, #type, ~effort, do/due, and recurrence", () => {
    const res = parseQuickCapture(
      'Study recursion @CS201 !high #assessment ~1.5h do:tmr due:"Jan 5" every mon wed fri',
      { localToday, projects },
    );
    expect(res.title).toBe("Study recursion");
    expect(res.projectId).toBe(1);
    expect(res.projectName).toBe("Data Structures & Algorithms");
    expect(res.priority).toBe("high");
    expect(res.taskType).toBe("assessment");
    expect(res.effortMinutes).toBe(90);
    expect(res.doDate).toBe("2027-01-01");
    expect(res.dueDate).toBe("2027-01-05");
    expect(res.recurrence).toEqual({
      interval: 1,
      unit: "week",
      days: ["Mon", "Wed", "Fri"],
    });
    expect(res.tokens.length).toBeGreaterThanOrEqual(7);
  });

  it("supports quoted project names, weekday dates, explicit do:none clearing, and interval recurrence", () => {
    const cleared = parseQuickCapture('Read docs @"Applied Statistics" do:none ~45m #study !low', {
      localToday,
      projects,
    });
    expect(cleared.title).toBe("Read docs");
    expect(cleared.projectId).toBe(2);
    expect(cleared.doDate).toBeNull();
    expect(cleared.doDateCleared).toBe(true);
    expect(cleared.effortMinutes).toBe(45);
    expect(cleared.taskType).toBe("study");
    expect(cleared.priority).toBe("low");

    const weekday = parseQuickCapture("Lab prep do:sat every 2 weeks", {
      localToday,
      projects,
    });
    expect(weekday.title).toBe("Lab prep");
    expect(weekday.doDate).toBe("2027-01-02");
    expect(weekday.recurrence).toEqual({ interval: 2, unit: "week", days: [] });
  });

  it("matches fuzzy project prefix and ignores archived projects when active ones exist", () => {
    const res = parseQuickCapture("Check notes @applied every day", {
      localToday,
      projects,
    });
    expect(res.projectId).toBe(2);
    expect(res.recurrence).toEqual({ interval: 1, unit: "day", days: [] });

    const dailyShort = parseQuickCapture("Stretch daily !med ~15m", {
      localToday,
      projects,
    });
    expect(dailyShort.title).toBe("Stretch");
    expect(dailyShort.priority).toBe("medium");
    expect(dailyShort.effortMinutes).toBe(15);
    expect(dailyShort.recurrence).toEqual({ interval: 1, unit: "day", days: [] });
  });

  it("parses compact intervals (every 2w / every 3d) and date tokens followed by digits", () => {
    const compact = parseQuickCapture("Submit lab log every 2w", {
      localToday,
      projects,
    });
    expect(compact.title).toBe("Submit lab log");
    expect(compact.recurrence).toEqual({ interval: 2, unit: "week", days: [] });

    const compactDays = parseQuickCapture("Water plants every 3d", {
      localToday,
      projects,
    });
    expect(compactDays.title).toBe("Water plants");
    expect(compactDays.recurrence).toEqual({ interval: 3, unit: "day", days: [] });

    const followedByDigits = parseQuickCapture("Read do:tmr 3 chapters due:today 5pm", {
      localToday,
      projects,
    });
    expect(followedByDigits.title).toBe("Read 3 chapters 5pm");
    expect(followedByDigits.doDate).toBe("2027-01-01");
    expect(followedByDigits.dueDate).toBe("2026-12-31");
  });

  it("supports do:tom/due:tom, numeric M/D and M/D/YYYY dates, invalid date rejection, sub: parent tokens, and upsertQuickCaptureToken", () => {
    const tom = parseQuickCapture("Draft slides do:tom due:1/8", {
      localToday,
      projects,
    });
    expect(tom.title).toBe("Draft slides");
    expect(tom.doDate).toBe("2027-01-01");
    expect(tom.dueDate).toBe("2027-01-08");

    const explicitYear = parseQuickCapture("Tax form due:12/25/2027 do:1/5/27", {
      localToday,
      projects,
    });
    expect(explicitYear.dueDate).toBe("2027-12-25");
    expect(explicitYear.doDate).toBe("2027-01-05");

    const invalidDate = parseQuickCapture("Bad date due:2/30", {
      localToday,
      projects,
    });
    expect(invalidDate.dueDate).toBeNull();
    expect(invalidDate.title).toBe("Bad date due:2/30");

    const parentTasks = [
      { id: 9, title: "Review graph traversal lecture notes", projectId: 1 },
    ];
    const subParsed = parseQuickCapture(
      'Trace Bellman-Ford sub:"Review graph traversal lecture notes" !high',
      { localToday, projects, parentTasks },
    );
    expect(subParsed.title).toBe("Trace Bellman-Ford");
    expect(subParsed.parentTaskId).toBe(9);
    expect(subParsed.parentTaskTitle).toBe("Review graph traversal lecture notes");
    expect(subParsed.priority).toBe("high");

    const updated = upsertQuickCaptureToken(
      "Study chapter 4 !low @CS201",
      "priority",
      "!urgent",
      { localToday, projects, parentTasks },
    );
    expect(updated).toBe("Study chapter 4 @CS201 !urgent");
    const removed = upsertQuickCaptureToken(
      updated,
      "project",
      null,
      { localToday, projects, parentTasks },
    );
    expect(removed).toBe("Study chapter 4 !urgent");
  });

  it("parses unquoted multi-word project codes/names and sub: parent titles without leaking trailing words into title", () => {
    const spacedProjects = [
      ...projects,
      { id: 4, name: "Networking 1", code: "CIT 2201", status: "doing" },
      { id: 5, name: "Operating Systems", code: "", status: "doing" },
    ];
    const parentTasks = [
      { id: 12, title: "Capstone Presentation", projectId: 4 },
    ];

    const spaced = parseQuickCapture("Testing @CIT 2201", {
      localToday,
      projects: spacedProjects,
      parentTasks,
    });
    expect(spaced.title).toBe("Testing");
    expect(spaced.projectId).toBe(4);
    expect(spaced.projectName).toBe("Networking 1");
    expect(spaced.tokens.find((t) => t.kind === "project")?.raw).toBe("@CIT 2201");

    const spacedWithMore = parseQuickCapture("Testing @CIT 2201 !high due:1/8", {
      localToday,
      projects: spacedProjects,
      parentTasks,
    });
    expect(spacedWithMore.title).toBe("Testing");
    expect(spacedWithMore.projectId).toBe(4);
    expect(spacedWithMore.priority).toBe("high");
    expect(spacedWithMore.dueDate).toBe("2027-01-08");

    const quotedSpaced = parseQuickCapture('Testing @"CIT 2201"', {
      localToday,
      projects: spacedProjects,
      parentTasks,
    });
    expect(quotedSpaced.title).toBe("Testing");
    expect(quotedSpaced.projectId).toBe(4);

    const replaced = upsertQuickCaptureToken(
      "Testing @CIT 2201 !high",
      "project",
      "@CS201",
      { localToday, projects: spacedProjects, parentTasks },
    );
    expect(replaced).toBe("Testing !high @CS201");

    const cleared = upsertQuickCaptureToken(
      "Testing @CIT 2201",
      "project",
      null,
      { localToday, projects: spacedProjects, parentTasks },
    );
    expect(cleared).toBe("Testing");

    const unquotedSub = parseQuickCapture("Slide 1 sub:Capstone Presentation !med", {
      localToday,
      projects: spacedProjects,
      parentTasks,
    });
    expect(unquotedSub.title).toBe("Slide 1");
    expect(unquotedSub.parentTaskId).toBe(12);
    expect(unquotedSub.priority).toBe("medium");
  });
});

describe("Phase 6 — taskRecurrence (unit)", () => {
  it("clamps month-end and leap-year dates accurately without drift", () => {
    expect(addMonthsClampedIso("2027-01-31", 1)).toBe("2027-02-28");
    expect(addMonthsClampedIso("2027-01-31", 2)).toBe("2027-03-31");
    expect(addMonthsClampedIso("2024-01-31", 1)).toBe("2024-02-29");
    expect(addYearsClampedIso("2024-02-29", 1)).toBe("2025-02-28");
    expect(addYearsClampedIso("2024-02-29", 4)).toBe("2028-02-29");

    // Anchor Jan 31 completed on Feb 28 -> rolls directly to Mar 31 (no Feb 28 drift!)
    const next = computeNextRecurringDates({
      doDate: "2027-01-31",
      dueDate: "2027-02-02", // +2 days lead time
      completedDate: "2027-02-28",
      recurInterval: 1,
      recurUnit: "month",
      recurDays: [],
    });
    expect(next).toEqual({
      nextDoDate: "2027-03-31",
      nextDueDate: "2027-04-02",
    });
  });

  it("jumps strictly past completedDate for overdue daily/weekly tasks and preserves lead time", () => {
    const overdueDaily = computeNextRecurringDates({
      doDate: "2026-12-20",
      dueDate: "2026-12-21",
      completedDate: "2026-12-31",
      recurInterval: 1,
      recurUnit: "day",
      recurDays: [],
    });
    expect(overdueDaily).toEqual({
      nextDoDate: "2027-01-01",
      nextDueDate: "2027-01-02",
    });

    const every2w = computeNextRecurringDates({
      doDate: "2026-12-14", // Monday
      dueDate: null,
      completedDate: "2026-12-14",
      recurInterval: 2,
      recurUnit: "week",
      recurDays: ["Mon", "Wed"],
    });
    expect(every2w).toEqual({
      nextDoDate: "2026-12-16", // Wednesday of same active week
      nextDueDate: null,
    });

    const afterWed = computeNextRecurringDates({
      doDate: "2026-12-16", // Wednesday
      dueDate: null,
      completedDate: "2026-12-16",
      recurInterval: 2,
      recurUnit: "week",
      recurDays: ["Mon", "Wed"],
    });
    expect(afterWed).toEqual({
      nextDoDate: "2026-12-28", // Monday 2 weeks later
      nextDueDate: null,
    });
  });

  it("formats recurrence summaries concisely", () => {
    expect(formatRecurrenceSummary(1, "day", [])).toBe("Daily");
    expect(formatRecurrenceSummary(1, "week", ["Mon", "Tue", "Wed", "Thu", "Fri"])).toBe("Weekdays");
    expect(formatRecurrenceSummary(2, "week", ["Tue", "Thu"])).toBe("Every 2w on Tue, Thu");
    expect(formatRecurrenceSummary(3, "day", [])).toBe("Every 3 days");
    expect(formatRecurrenceSummary(null, null, [])).toBeNull();
  });
});

describe("Phase 6 — Universal SqlDb Proxy Parity (unit)", () => {
  it("runs migration 007 and all Stage 1-2 task operations strictly through SqlDb", () => {
    const rawDb = initializeDatabase(":memory:");
    const proxyDb = createStrictSqlDbProxy(rawDb);
    const fixedNow = () => new Date("2026-12-31T10:00:00.000Z");

    try {
      expect(applyMigrations(proxyDb, fixedNow)).toEqual([]);

      const term = createTaskTerm(proxyDb, { name: "Sem 2", startDate: "2026-12-01" }, fixedNow);
      const proj = createTaskProject(
        proxyDb,
        { name: "Algorithms", kind: "course", termId: term.id, code: "CS201" },
        fixedNow,
      );

      // Quick Capture defaults to today and matches @CS201
      const qc = quickCaptureTask(
        proxyDb,
        { rawText: "Review heaps @CS201 !high #study ~30m every day", localToday: "2026-12-31" },
        fixedNow,
      );
      expect(qc.task.projectId).toBe(proj.id);
      expect(qc.task.isRecurring).toBe(true);
      expect(qc.task.doDate).toBe("2026-12-31");

      // Parent + inherited subtask
      const sub = createTask(
        proxyDb,
        { title: "Trace heapify", parentTaskId: qc.task.id, doDate: "2026-12-30" },
        fixedNow,
      );
      expect(sub.projectId).toBe(proj.id);
      expect(sub.effectiveProjectId).toBe(proj.id);

      // Complete recurring task -> logs completion & rolls forward to Jan 1
      const comp = completeTask(proxyDb, qc.task.id, "2026-12-31", fixedNow);
      expect(comp.task.status).toBe("todo");
      expect(comp.task.doDate).toBe("2027-01-01");
      expect(comp.completion.snapshotIsRecurring).toBe(true);

      // Undo restores exact prior state & removes completion (even without passing restoreDoDate/restoreDueDate)
      const undone = uncompleteTask(proxyDb, qc.task.id, { completionId: comp.completion.id }, fixedNow);
      expect(undone.removedCompletionId).toBe(comp.completion.id);
      expect(undone.task.doDate).toBe("2026-12-31");
      expect(undone.task.status).toBe("todo");

      // Task with overdue do_date and due_date = today must appear ONLY in overdueTasks (no duplication)
      const overlap = createTask(
        proxyDb,
        {
          title: "Overdue do but due today",
          doDate: "2026-12-29",
          dueDate: "2026-12-31",
        },
        fixedNow,
      );
      const overlapToday = listTasks(proxyDb, { view: "today", localToday: "2026-12-31" }, fixedNow);
      expect(overlapToday.overdueTasks.some((t) => t.id === overlap.id)).toBe(true);
      expect(overlapToday.tasks.some((t) => t.id === overlap.id)).toBe(false);

      // Task with past do_date and future due_date sorts by future due_date in Upcoming
      const futureDueTask = createTask(
        proxyDb,
        {
          title: "Started yesterday, due Jan 4",
          doDate: "2026-12-30",
          dueDate: "2027-01-04",
        },
        fixedNow,
      );
      const tomorrowTask = createTask(
        proxyDb,
        { title: "Scheduled tomorrow", doDate: "2027-01-01" },
        fixedNow,
      );
      const upcomingRes = listTasks(proxyDb, { view: "upcoming", localToday: "2026-12-31" }, fixedNow);
      const idxTmr = upcomingRes.tasks.findIndex((t) => t.id === tomorrowTask.id);
      const idxFutureDue = upcomingRes.tasks.findIndex((t) => t.id === futureDueTask.id);
      expect(idxTmr).toBeGreaterThanOrEqual(0);
      expect(idxFutureDue).toBeGreaterThan(idxTmr);

      // Inverted term dates are rejected
      expect(() =>
        createTaskTerm(
          proxyDb,
          { name: "Bad Term", startDate: "2027-05-01", endDate: "2027-01-01" },
          fixedNow,
        ),
      ).toThrow(/earlier than start date/i);

      // Reschedule overdue subtask preserves dueDate; parent is also on today so subtask deduplicates cleanly
      updateTask(proxyDb, sub.id, { dueDate: "2026-12-30" }, fixedNow);
      const resched = rescheduleOverdueTasks(
        proxyDb,
        { localToday: "2026-12-31", targetDate: "2026-12-31" },
        fixedNow,
      );
      expect(resched.taskIds).toContain(sub.id);
      const todayView = listTasks(proxyDb, { view: "today", localToday: "2026-12-31" }, fixedNow);
      // Subtask is deduplicated out of flat top-level rows and appears nested inside parent
      expect(todayView.tasks.some((t) => t.id === sub.id)).toBe(false);
      const parentOnToday = todayView.tasks.find((t) => t.id === qc.task.id);
      const subNested = parentOnToday?.subtasks?.find((t) => t.id === sub.id);
      expect(subNested?.doDate).toBe("2026-12-31");
      expect(subNested?.dueDate).toBe("2026-12-30");

      // 1-click Archive Semester archives term and assigned course
      const archived = archiveTaskTerm(proxyDb, term.id, { archiveProjects: true }, fixedNow);
      expect(archived.term.isArchived).toBe(true);
      expect(archived.archivedProjectCount).toBe(1);
      expect(listTaskProjects(proxyDb, { includeArchived: false }, fixedNow).projects).toHaveLength(0);
      expect(listTaskProjects(proxyDb, { includeArchived: true }, fixedNow).projects).toHaveLength(1);
    } finally {
      rawDb.close();
    }
  });
});
