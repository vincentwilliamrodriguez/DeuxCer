import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import type {
  ApiResult,
  BatchTasksResponse,
  TaskProjectSummaryRecord,
  TaskRecord,
  TasksListResponse,
} from "../../shared/types.js";

async function apiJson<T>(
  baseUrl: string,
  route: string,
  init?: RequestInit,
): Promise<{ status: number; body: ApiResult<T> }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as ApiResult<T>;
  return { status: res.status, body };
}

describe("Phase 7 — Bulk Task Editing (`POST /api/deuxcer/tasks/batch`)", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  const localToday = "2027-01-01";
  const fixedNow = () => new Date("2027-01-01T10:00:00.000Z");

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p7-batch-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "p7-batch.db"),
      configPath: path.join(tmpDir, "config.json"),
      now: fixedNow,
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

  it("supports reschedule, set_priority, set_project, duplicate (with subtask cloning & dedupe), complete (with recurrence), and delete", async () => {
    // Seed two projects
    const { body: p1 } = await apiJson<TaskProjectSummaryRecord>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
      { method: "POST", body: JSON.stringify({ name: "Algorithms", code: "CS301" }) },
    );
    const { body: p2 } = await apiJson<TaskProjectSummaryRecord>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
      { method: "POST", body: JSON.stringify({ name: "Statistics", code: "ST201" }) },
    );
    expect(p1.ok && p2.ok).toBe(true);
    if (!p1.ok || !p2.ok) return;

    // Seed parent + subtask + recurring task
    const { body: parentRes } = await apiJson<TaskRecord>(
      baseUrl,
      "/api/deuxcer/tasks",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Midterm Review",
          projectId: p1.data.id,
          priority: "high",
          doDate: "2027-01-01",
          dueDate: "2027-01-05",
          taskType: "study",
          effortMinutes: 60,
          description: "Chapters 1-4",
        }),
      },
    );
    expect(parentRes.ok).toBe(true);
    if (!parentRes.ok) return;

    const { body: subRes } = await apiJson<TaskRecord>(
      baseUrl,
      "/api/deuxcer/tasks",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Solve DP set",
          parentTaskId: parentRes.data.id,
          doDate: "2027-01-02",
        }),
      },
    );
    expect(subRes.ok).toBe(true);
    if (!subRes.ok) return;

    const { body: recurRes } = await apiJson<TaskRecord>(
      baseUrl,
      "/api/deuxcer/tasks",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Daily recall",
          doDate: "2027-01-01",
          recurrence: { interval: 1, unit: "day" },
        }),
      },
    );
    expect(recurRes.ok).toBe(true);
    if (!recurRes.ok) return;

    // 1. Reschedule single task (Do date -> 2027-01-04) & verify works for N=1
    const { body: rRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [parentRes.data.id],
          action: "reschedule",
          doDate: "2027-01-04",
        }),
      },
    );
    expect(rRes.ok && rRes.data.affectedCount === 1).toBe(true);

    // 2. Set priority across parent + subtask
    const { body: prioRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [parentRes.data.id, subRes.data.id],
          action: "set_priority",
          priority: "urgent",
        }),
      },
    );
    expect(prioRes.ok && prioRes.data.affectedCount === 2).toBe(true);

    // 3. Move parent + subtask together to p2 (subtask stays inheriting p2)
    const { body: projRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [parentRes.data.id, subRes.data.id],
          action: "set_project",
          projectId: p2.data.id,
        }),
      },
    );
    expect(projRes.ok && projRes.data.affectedCount === 2).toBe(true);

    // 4. Duplicate parent + selected child together -> clones parent ONCE + child ONCE (total 2 created)
    const { body: dupRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [parentRes.data.id, subRes.data.id],
          action: "duplicate",
        }),
      },
    );
    expect(dupRes.ok).toBe(true);
    if (!dupRes.ok) return;
    expect(dupRes.data.createdTaskIds).toHaveLength(2);

    // Orphan subtask duplicate clones under the SAME parent
    const { body: dupSubRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [subRes.data.id],
          action: "duplicate",
        }),
      },
    );
    expect(dupSubRes.ok).toBe(true);
    if (!dupSubRes.ok) return;
    expect(dupSubRes.data.createdTaskIds).toHaveLength(1);

    // Verify metadata preserved on cloned parent
    const { body: allAfterDup } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=all&localToday=${localToday}`,
    );
    expect(allAfterDup.ok).toBe(true);
    if (!allAfterDup.ok) return;
    const midterms = allAfterDup.data.tasks.filter(
      (t) => t.title === "Midterm Review" && t.parentTaskId === null,
    );
    expect(midterms).toHaveLength(2);
    for (const m of midterms) {
      expect(m.priority).toBe("urgent");
      expect(m.effectiveProjectId).toBe(p2.data.id);
      expect(m.doDate).toBe("2027-01-04");
      expect(m.dueDate).toBe("2027-01-05");
      expect(m.status).toBe("todo");
    }

    // 5. Complete recurring + cloned parent -> recurring rolls forward to 2027-01-02 & logs completion
    const clonedParentId = dupRes.data.createdTaskIds![0]!;
    const { body: compRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [recurRes.data.id, clonedParentId],
          action: "complete",
          localToday,
        }),
      },
    );
    expect(compRes.ok && compRes.data.affectedCount === 2).toBe(true);

    const { body: todayAfter } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&localToday=${localToday}`,
    );
    expect(todayAfter.ok).toBe(true);
    if (!todayAfter.ok) return;
    expect(todayAfter.data.todayDoneCompletions.length).toBeGreaterThanOrEqual(2);

    const { body: tmrAfter } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=tomorrow&localToday=${localToday}`,
    );
    expect(tmrAfter.ok).toBe(true);
    if (!tmrAfter.ok) return;
    expect(tmrAfter.data.tasks.some((t) => t.title === "Daily recall")).toBe(true);

    // 6. Delete parent cascades its subtasks cleanly
    const { body: delRes } = await apiJson<BatchTasksResponse>(
      baseUrl,
      "/api/deuxcer/tasks/batch",
      {
        method: "POST",
        body: JSON.stringify({
          taskIds: [parentRes.data.id],
          action: "delete",
        }),
      },
    );
    expect(delRes.ok && delRes.data.affectedCount === 1).toBe(true);

    const { body: afterDel } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=all&localToday=${localToday}`,
    );
    expect(afterDel.ok).toBe(true);
    if (!afterDel.ok) return;
    expect(afterDel.data.tasks.some((t) => t.id === parentRes.data.id)).toBe(false);
    expect(afterDel.data.tasks.some((t) => t.id === subRes.data.id)).toBe(false);
  });
});
