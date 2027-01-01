import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import {
  createTask,
  createTaskProject,
  listTasks,
} from "../../server/src/repositories/tasksRepository.js";
import {
  applyTaskBatchRelay,
  buildCalendarLookupLines,
  extractJsonPayload,
  generateTaskBatchRelayPrompt,
  getWeekdayShortUtc,
  listTaskImportBatches,
  previewTaskBatchRelayJson,
  queryDailyWorkloadSnapshot,
  undoTaskImportBatch,
} from "../../server/src/tasks/batchImportRelay.js";
import type { TaskRecord } from "../../shared/types.js";

function withTempDb(fn: (db: ReturnType<typeof initializeDatabase>) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p7-relay-"));
  const db = initializeDatabase(path.join(dir, "test.db"));
  try {
    fn(db);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("Phase 7 — AI Batch Import & Pacing Prompt Relay (unit + DB)", () => {
  it("builds accurate 60–90 day calendar lookup table across year rollover", () => {
    expect(getWeekdayShortUtc("2026-12-31")).toBe("Thu");
    expect(getWeekdayShortUtc("2027-01-01")).toBe("Fri");
    const lines = buildCalendarLookupLines("2026-12-30", 60);
    expect(lines).toHaveLength(60);
    expect(lines[0]).toBe("2026-12-30 (Wed)");
    expect(lines[1]).toBe("2026-12-31 (Thu)");
    expect(lines[2]).toBe("2027-01-01 (Fri)");
    expect(buildCalendarLookupLines("2027-01-01", 20)).toHaveLength(60);
    expect(buildCalendarLookupLines("2027-01-01", 120)).toHaveLength(90);
  });

  it("queries open daily workload snapshot while ignoring completed tasks", () => {
    withTempDb((db) => {
      createTask(db, {
        title: "Open Study",
        doDate: "2027-01-05",
        effortMinutes: 60,
        taskType: "study",
      });
      createTask(db, {
        title: "Open Exam",
        dueDate: "2027-01-05",
        effortMinutes: 90,
        taskType: "assessment",
      });
      createTask(db, {
        title: "Done Task",
        doDate: "2027-01-05",
        effortMinutes: 120,
        status: "done",
      });

      const snap = queryDailyWorkloadSnapshot(db, "2027-01-01", "2027-01-10");
      expect(snap).toHaveLength(1);
      expect(snap[0]).toMatchObject({
        date: "2027-01-05",
        weekday: "Tue",
        taskCount: 2,
        effortMinutes: 150,
        assessmentCount: 1,
      });
    });
  });

  it("generates grounded prompt with calendar table, preset effort guidance, workload & no forbidden fields", () => {
    withTempDb((db) => {
      const proj = createTaskProject(db, {
        name: "Algorithms",
        code: "CS301",
        defaultPriority: "high",
      });
      createTask(db, {
        title: "Midterm Quiz",
        projectId: proj.id,
        dueDate: "2027-01-08",
        effortMinutes: 45,
        taskType: "assessment",
      });

      const res = generateTaskBatchRelayPrompt(db, {
        rawInput: "Ep 1: Big-O (22m)\nEp 2: Divide & Conquer (35m)",
        pacingRules: "~1h Tue/Thu; skip Sundays",
        startDate: "2027-01-01",
        hardDeadline: "2027-01-15",
        targetProjectId: proj.id,
        defaultTaskType: "study",
        outputMode: "subtasks",
        parentTaskTitle: "Algo Playlist",
        includeWorkload: true,
      });

      expect(res.calendarDays).toBe(60);
      expect(res.workloadDaysIncluded).toBe(1);
      expect(res.estimatedTokens).toBeGreaterThan(50);
      expect(res.promptText).toContain("2027-01-01 (Fri)");
      expect(res.promptText).toContain("15, 30, 45, 60, 120, 180");
      expect(res.promptText).toContain('Strictly omit "smart_list", "energy_level", and "projectName"');
      expect(res.promptText).toContain("2027-01-08 (Fri): 45m · 1 task · 1 Assessment");
      expect(res.promptText).toContain("CS301 · Algorithms");
      expect(res.promptText).toContain('"parentTitle": "Algo Playlist"');
    });
  });

  it("strips markdown fences, validates gracefully, accepts non-preset effort, inherits project defaultPriority & shifts dates", () => {
    withTempDb((db) => {
      const proj = createTaskProject(db, {
        name: "Physics",
        code: "PHY101",
        defaultPriority: "high",
      });
      createTask(db, {
        title: "Existing Lab",
        doDate: "2027-01-06",
        effortMinutes: 60,
        taskType: "study",
      });

      const rawFenced = [
        "Here is your schedule:",
        "```json",
        JSON.stringify({
          parentTitle: "Kinematics Review",
          projectName: "Should Be Ignored",
          tasks: [
            {
              title: "Watch Lecture 1",
              doDate: "2027-01-05",
              dueDate: "2027-01-08",
              effortMinutes: 23,
              priority: "none",
              taskType: "study",
              notes: "Covers 1D motion",
            },
            {
              title: "Watch Lecture 2",
              doDate: "2027-01-06",
              effortMinutes: 45,
              priority: "med",
              taskType: "study",
              smart_list: "ignored",
            },
          ],
        }),
        "```",
      ].join("\n");

      expect(extractJsonPayload(rawFenced)).toContain('"Kinematics Review"');

      const preview = previewTaskBatchRelayJson(db, {
        rawJson: rawFenced,
        defaultProjectId: proj.id,
        defaultTaskType: "study",
        dayShift: 1,
      });

      expect(preview.valid).toBe(true);
      expect(preview.errors).toEqual([]);
      expect(preview.parentTitle).toBe("Kinematics Review");
      expect(preview.items[0]).toMatchObject({
        title: "Watch Lecture 1",
        doDate: "2027-01-06",
        dueDate: "2027-01-09",
        effortMinutes: 23,
        priority: "high", // inherited from PHY101 defaultPriority
        taskType: "study",
      });
      expect(preview.items[1]?.priority).toBe("medium");
      expect(preview.byDate[0]).toMatchObject({
        date: "2027-01-06",
        existingEffortMinutes: 60,
        proposedEffortMinutes: 23,
      });
      expect(preview.warnings.some((w) => w.includes("projectName"))).toBe(true);
      expect(preview.warnings.some((w) => w.includes("smart_list"))).toBe(true);
      expect(preview.warnings.some((w) => w.includes("23m"))).toBe(true);

      const bad = previewTaskBatchRelayJson(db, { rawJson: "{broken json" });
      expect(bad.valid).toBe(false);
      expect(bad.errors.length).toBeGreaterThan(0);
    });
  });

  it("applies Flat and Subtasks batches transactionally and undoes cleanly (rejecting double-undo)", () => {
    withTempDb((db) => {
      const proj = createTaskProject(db, {
        name: "Calculus",
        defaultPriority: "medium",
      });

      // Subtasks mode creates a brand-new parent task
      const subApply = applyTaskBatchRelay(db, {
        outputMode: "subtasks",
        targetProjectId: proj.id,
        parentTaskTitle: "Integration Unit",
        defaultTaskType: "study",
        items: [
          {
            title: "U-Substitution",
            doDate: "2027-01-05",
            effortMinutes: 45,
          },
          {
            title: "Integration by Parts",
            doDate: "2027-01-07",
            effortMinutes: 60,
            priority: "high",
          },
        ],
      });

      expect(subApply.parentTaskId).not.toBeNull();
      expect(subApply.createdTaskCount).toBe(3); // 1 parent + 2 subtasks
      expect(subApply.batch.status).toBe("applied");

      const allAfterApply = listTasks(db, { view: "all", localToday: "2027-01-01" });
      const parent = allAfterApply.tasks.find(
        (t: TaskRecord) => t.id === subApply.parentTaskId,
      );
      expect(parent).toBeTruthy();
      expect(parent?.title).toBe("Integration Unit");
      expect(parent?.subtasks?.length).toBe(2);
      expect(parent?.subtasks?.[0]?.priority).toBe("medium"); // inherited from Calculus

      // Flat mode with no project -> No Project
      const flatApply = applyTaskBatchRelay(db, {
        outputMode: "flat",
        targetProjectId: null,
        items: [{ title: "Buy graph paper", doDate: "2027-01-05", effortMinutes: 15 }],
      });
      expect(flatApply.parentTaskId).toBeNull();
      expect(flatApply.createdTaskCount).toBe(1);

      expect(listTaskImportBatches(db)).toHaveLength(2);

      // Undo subtasks batch removes parent + subtasks cleanly
      const undoRes = undoTaskImportBatch(db, subApply.batch.id);
      expect(undoRes.deletedTaskCount).toBe(3);
      expect(undoRes.batch.status).toBe("undone");

      const allAfterUndo = listTasks(db, { view: "all", localToday: "2027-01-01" });
      expect(allAfterUndo.tasks.some((t) => t.id === subApply.parentTaskId)).toBe(false);
      expect(allAfterUndo.tasks.some((t) => t.title === "Buy graph paper")).toBe(true);

      // Reject double-undo
      expect(() => undoTaskImportBatch(db, subApply.batch.id)).toThrow(/already been undone/i);
    });
  });
});

describe("Phase 7 — AI Batch Import Relay HTTP routes", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p7-relay-http-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "relay.db"),
      configPath: path.join(tmpDir, "config.json"),
    });
    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("supports generate/preview in Demo & Live, and apply/undo in Live only", async () => {
    // Demo generate + preview allowed
    const genDemo = await fetch(`${baseUrl}/api/deuxcer/tasks/batch-import-relay/generate?mode=demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawInput: "Chapter 1 (30m)",
        pacingRules: "Daily 30m",
        startDate: "2027-01-01",
        outputMode: "flat",
        includeWorkload: true,
      }),
    });
    expect(genDemo.status).toBe(200);
    const genBody = (await genDemo.json()) as { ok: boolean; data: { promptText: string } };
    expect(genBody.ok).toBe(true);
    expect(genBody.data.promptText).toContain("Chapter 1");

    const prevDemo = await fetch(`${baseUrl}/api/deuxcer/tasks/batch-import-relay/preview?mode=demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rawJson: JSON.stringify({
          tasks: [{ title: "Read Ch 1", doDate: "2027-01-02", effortMinutes: 30 }],
        }),
      }),
    });
    expect(prevDemo.status).toBe(200);
    const prevBody = (await prevDemo.json()) as { ok: boolean; data: { valid: boolean } };
    expect(prevBody.data.valid).toBe(true);

    // Demo apply rejected
    const applyDemo = await fetch(`${baseUrl}/api/deuxcer/tasks/batch-import-relay/apply?mode=demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        outputMode: "flat",
        items: [{ title: "Blocked", doDate: "2027-01-02" }],
      }),
    });
    expect(applyDemo.status).toBeGreaterThanOrEqual(400);

    // Live apply -> list -> undo
    const applyLive = await fetch(`${baseUrl}/api/deuxcer/tasks/batch-import-relay/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        outputMode: "flat",
        items: [{ title: "HTTP Relay Task", doDate: "2027-01-02", effortMinutes: 30 }],
      }),
    });
    expect(applyLive.status).toBe(201);
    const applyData = (await applyLive.json()) as {
      ok: boolean;
      data: { batch: { id: string }; createdTaskCount: number };
    };
    expect(applyData.data.createdTaskCount).toBe(1);

    const listRes = await fetch(`${baseUrl}/api/deuxcer/tasks/batch-import-relay/batches`);
    expect(listRes.status).toBe(200);
    const listData = (await listRes.json()) as {
      ok: boolean;
      data: { batches: Array<{ id: string; status: string }> };
    };
    expect(listData.data.batches.some((b) => b.id === applyData.data.batch.id)).toBe(true);

    const undoRes = await fetch(
      `${baseUrl}/api/deuxcer/tasks/batch-import-relay/batches/${applyData.data.batch.id}/undo`,
      { method: "POST" },
    );
    expect(undoRes.status).toBe(200);
    const undoData = (await undoRes.json()) as {
      ok: boolean;
      data: { deletedTaskCount: number; batch: { status: string } };
    };
    expect(undoData.data.deletedTaskCount).toBe(1);
    expect(undoData.data.batch.status).toBe("undone");
  });
});
