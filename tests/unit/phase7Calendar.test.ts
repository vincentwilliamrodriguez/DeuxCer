import { describe, expect, it } from "vitest";
import {
  buildCalendarDayMap,
  buildCalendarMonthGrid,
  getCalendarDayTasks,
} from "../../shared/taskCalendar.js";
import type { TaskRecord } from "../../shared/types.js";

function makeTask(overrides: Partial<TaskRecord> & { id: number; title: string }): TaskRecord {
  return {
    status: "todo",
    priority: "none",
    projectId: null,
    effectiveProjectId: null,
    projectName: null,
    projectCode: null,
    projectEmoji: null,
    projectKind: null,
    projectColorHex: "#10b981",
    parentTaskId: null,
    doDate: null,
    dueDate: null,
    taskType: "general",
    effortMinutes: null,
    description: "",
    recurInterval: null,
    recurUnit: null,
    recurDays: [],
    isRecurring: false,
    completedAt: null,
    importBatchId: null,
    sortOrder: 0,
    subtaskCount: 0,
    subtaskCompletedCount: 0,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("Phase 7 — Calendar View helpers (`shared/taskCalendar.ts`)", () => {
  it("builds a complete Sun-Sat month grid with leading/trailing outside days and today flag", () => {
    // January 2027 starts on Friday (index 5) and has 31 days => 5 + 31 = 36 => 42 cells
    const cells = buildCalendarMonthGrid(2027, 0, "2027-01-05");
    expect(cells).toHaveLength(42);
    expect(cells[0]).toEqual({
      iso: "2026-12-27",
      day: 27,
      inMonth: false,
      isToday: false,
    });
    expect(cells[5]).toEqual({
      iso: "2027-01-01",
      day: 1,
      inMonth: true,
      isToday: false,
    });
    expect(cells[9]).toEqual({
      iso: "2027-01-05",
      day: 5,
      inMonth: true,
      isToday: true,
    });
    expect(cells[35]).toEqual({
      iso: "2027-01-31",
      day: 31,
      inMonth: true,
      isToday: false,
    });
    expect(cells[41]).toEqual({
      iso: "2027-02-06",
      day: 6,
      inMonth: false,
      isToday: false,
    });
  });

  it("plots tasks on both doDate and dueDate, deduplicating equal dates into plotKind='both'", () => {
    const tasks: TaskRecord[] = [
      makeTask({
        id: 1,
        title: "Lab Report",
        doDate: "2027-01-04",
        dueDate: "2027-01-07",
        taskType: "assessment",
        effortMinutes: 60,
      }),
      makeTask({
        id: 2,
        title: "Quiz 1",
        doDate: "2027-01-07",
        dueDate: "2027-01-07",
        taskType: "assessment",
        effortMinutes: 30,
      }),
      makeTask({
        id: 3,
        title: "Overdue reading",
        doDate: "2026-12-30",
        effortMinutes: 20,
      }),
      makeTask({
        id: 4,
        title: "Already done",
        status: "done",
        doDate: "2027-01-04",
      }),
    ];

    const map = buildCalendarDayMap(tasks, "2027-01-01");

    // 2027-01-04: only open task 1 (do)
    const jan4 = map.get("2027-01-04")!;
    expect(jan4.items).toHaveLength(1);
    expect(jan4.items[0]?.plotKind).toBe("do");
    expect(jan4.items[0]?.isAssessment).toBe(true);
    expect(jan4.assessmentCount).toBe(1);
    expect(jan4.totalEffortMinutes).toBe(60);

    // 2027-01-07: task 2 deduplicated as "both" + task 1 plotted as "due"
    const jan7 = map.get("2027-01-07")!;
    expect(jan7.items).toHaveLength(2);
    expect(jan7.items[0]?.task.id).toBe(2);
    expect(jan7.items[0]?.plotKind).toBe("both");
    expect(jan7.items[1]?.task.id).toBe(1);
    expect(jan7.items[1]?.plotKind).toBe("due");
    expect(jan7.assessmentCount).toBe(2);
    expect(jan7.totalEffortMinutes).toBe(90);

    // 2026-12-30: overdue task flagged
    const dec30 = map.get("2026-12-30")!;
    expect(dec30.overdueCount).toBe(1);
    expect(dec30.items[0]?.isOverdue).toBe(true);
  });

  it("plots subtasks and wraps them under their parent in getCalendarDayTasks", () => {
    const subA = makeTask({
      id: 11,
      title: "Draft intro",
      parentTaskId: 10,
      doDate: "2027-01-08",
      effortMinutes: 25,
    });
    const subB = makeTask({
      id: 12,
      title: "Final proof",
      parentTaskId: 10,
      doDate: "2027-01-12",
      effortMinutes: 15,
    });
    const parent = makeTask({
      id: 10,
      title: "Term Paper",
      doDate: "2027-01-10",
      isContextParent: true,
      subtasks: [subA, subB],
    });

    const map = buildCalendarDayMap([parent], "2027-01-01");
    // Context parent itself should NOT be plotted on Jan 10
    expect(map.get("2027-01-10")).toBeUndefined();
    expect(map.get("2027-01-08")?.items.map((i) => i.task.id)).toEqual([11]);
    expect(map.get("2027-01-08")?.items[0]?.isSubtask).toBe(true);
    expect(map.get("2027-01-08")?.items[0]?.parentTask?.id).toBe(10);

    const jan8Tasks = getCalendarDayTasks([parent], "2027-01-08");
    expect(jan8Tasks).toHaveLength(1);
    expect(jan8Tasks[0]?.id).toBe(10);
    expect(jan8Tasks[0]?.isContextParent).toBe(true);
    expect(jan8Tasks[0]?.subtasks?.map((s) => s.id)).toEqual([11]);
  });
});
