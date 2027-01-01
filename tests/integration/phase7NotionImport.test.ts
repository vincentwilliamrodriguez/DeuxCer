import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import {
  createTask,
  listTaskProjects,
  listTasks,
  updateTask,
} from "../../server/src/repositories/tasksRepository.js";
import { undoTaskImportBatch } from "../../server/src/tasks/batchImportRelay.js";
import {
  applyNotionUltimateTasksImport,
  normalizeNotionId,
  previewNotionUltimateTasksImport,
} from "../../server/src/tasks/notionTaskImporter.js";

const IDS = {
  ROOT_PAGE: "11111111-1111-4111-8111-111111111111",
  TASKS_DB: "44444444-4444-4444-8444-444444444444",
  PROJECTS_DB: "55555555-5555-4555-8555-555555555555",
  PROJ_LAUNCH: "66666666-6666-4666-8666-000000000001",
  PROJ_HOME: "66666666-6666-4666-8666-000000000002",
  PROJ_DONE: "66666666-6666-4666-8666-000000000003",
  PROJ_ARCHIVED: "66666666-6666-4666-8666-000000000004",
  TASK_OPEN_DUE_ONLY: "77777777-7777-4777-8777-000000000001",
  TASK_OPEN_BOTH_DATES: "77777777-7777-4777-8777-000000000002",
  TASK_SKIPPED_PROJ: "77777777-7777-4777-8777-000000000003",
  TASK_SUB_OF_OPEN: "77777777-7777-4777-8777-000000000004",
  TASK_NESTED_LVL2: "77777777-7777-4777-8777-000000000005",
  TASK_DONE_STATUS: "77777777-7777-4777-8777-000000000006",
  TASK_DONE_CHECKBOX: "77777777-7777-4777-8777-000000000007",
  TASK_ORPHAN_SUB: "77777777-7777-4777-8777-000000000008",
} as const;

const VALID_TOKEN = "ntn_mock_secret_token_for_tests_123";

function startMockNotionServer(): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const projectPages = [
    {
      object: "page",
      id: IDS.PROJ_LAUNCH,
      icon: { type: "emoji", emoji: "🚀" },
      properties: {
        Name: { type: "title", title: [{ plain_text: "Launch Product" }] },
        Status: { type: "status", status: { name: "Doing", group: "in_progress" } },
      },
    },
    {
      object: "page",
      id: IDS.PROJ_HOME,
      icon: { type: "emoji", emoji: "🏠" },
      properties: {
        Name: { type: "title", title: [{ plain_text: "Home Setup" }] },
        Status: { type: "status", status: { name: "Planned", group: "to_do" } },
      },
    },
    {
      object: "page",
      id: IDS.PROJ_DONE,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Old Finished Project" }] },
        Status: { type: "status", status: { name: "Done", group: "complete" } },
      },
    },
    {
      object: "page",
      id: IDS.PROJ_ARCHIVED,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Archived Checkbox Proj" }] },
        Status: { type: "status", status: { name: "Doing" } },
        Archived: { type: "checkbox", checkbox: true },
      },
    },
  ];

  const taskPages = [
    // 1. Open task w/ Due only -> copied to do_date, direct active project
    {
      object: "page",
      id: IDS.TASK_OPEN_DUE_ONLY,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Ship Beta Release" }] },
        Status: { type: "status", status: { name: "Doing", group: "in_progress" } },
        Priority: { type: "select", select: { name: "High" } },
        Project: { type: "relation", relation: [{ id: IDS.PROJ_LAUNCH }] },
        Due: { type: "date", date: { start: "2027-01-05" } },
        Description: { type: "rich_text", rich_text: [{ plain_text: "Release notes" }] },
      },
    },
    // 2. Open task w/ separate Do Date + Due Date + fixed recurrence
    {
      object: "page",
      id: IDS.TASK_OPEN_BOTH_DATES,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Weekly Cleaning" }] },
        Status: { type: "status", status: { name: "To Do", group: "to_do" } },
        Priority: { type: "select", select: { name: "Medium" } },
        Project: { type: "relation", relation: [{ id: IDS.PROJ_HOME }] },
        "Do Date": { type: "date", date: { start: "2027-01-04" } },
        Due: { type: "date", date: { start: "2027-01-06" } },
        "Recur Interval": { type: "number", number: 1 },
        "Recur Unit": { type: "select", select: { name: "Week(s)" } },
        Days: {
          type: "multi_select",
          multi_select: [{ name: "Monday" }, { name: "Wednesday" }],
        },
      },
    },
    // 3. Open task referencing skipped Done project -> lands in No Project
    {
      object: "page",
      id: IDS.TASK_SKIPPED_PROJ,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Orphan Project Task" }] },
        Status: { type: "status", status: { name: "Waiting", group: "in_progress" } },
        Project: { type: "relation", relation: [{ id: IDS.PROJ_DONE }] },
        Done: { type: "checkbox", checkbox: true }, // Status takes strict precedence -> still OPEN!
      },
    },
    // 4. Open subtask inheriting project via Parent Project rollup
    {
      object: "page",
      id: IDS.TASK_SUB_OF_OPEN,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Smoke Test API" }] },
        Status: { type: "status", status: { name: "To Do" } },
        "Parent Task": { type: "relation", relation: [{ id: IDS.TASK_OPEN_DUE_ONLY }] },
        "Parent Project": {
          type: "rollup",
          rollup: {
            type: "array",
            array: [{ type: "relation", relation: [{ id: IDS.PROJ_LAUNCH }] }],
          },
        },
      },
    },
    // 5. 2nd-level nested open subtask -> flattened to top-level open ancestor
    {
      object: "page",
      id: IDS.TASK_NESTED_LVL2,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Check Auth Headers" }] },
        Status: { type: "status", status: { name: "To Do" } },
        "Parent Task": { type: "relation", relation: [{ id: IDS.TASK_SUB_OF_OPEN }] },
      },
    },
    // 6. Done via Status -> SKIPPED
    {
      object: "page",
      id: IDS.TASK_DONE_STATUS,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Already Done Task" }] },
        Status: { type: "status", status: { name: "Done", group: "complete" } },
      },
    },
    // 7. Done via checkbox fallback (Status absent) -> SKIPPED
    {
      object: "page",
      id: IDS.TASK_DONE_CHECKBOX,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Checkbox Done Task" }] },
        Done: { type: "checkbox", checkbox: true },
      },
    },
    // 8. Open subtask whose parent is Done -> SKIPPED as orphan
    {
      object: "page",
      id: IDS.TASK_ORPHAN_SUB,
      properties: {
        Name: { type: "title", title: [{ plain_text: "Orphan Subtask of Done" }] },
        Status: { type: "status", status: { name: "To Do" } },
        "Parent Task": { type: "relation", relation: [{ id: IDS.TASK_DONE_STATUS }] },
      },
    },
  ];

  const server = http.createServer(async (req, res) => {
    const auth = req.headers.authorization ?? "";
    if (auth !== `Bearer ${VALID_TOKEN}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          code: "unauthorized",
          message: `API token invalid: ${auth}`,
        }),
      );
      return;
    }

    const urlPath = (req.url ?? "/").split("?")[0]!;
    const sendJson = (obj: unknown) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(obj));
    };

    if (req.method === "GET" && urlPath === "/v1/users/me") {
      sendJson({
        id: "bot-1",
        name: "DeuxCer Migrator",
        bot: { workspace_name: "Vincent UT Workspace" },
      });
      return;
    }

    if (req.method === "POST" && urlPath === "/v1/search") {
      let raw = "";
      for await (const chunk of req) raw += String(chunk);
      const body = raw ? (JSON.parse(raw) as { query?: string; filter?: { value?: string } }) : {};
      if (body.filter?.value === "page") {
        sendJson({
          results: [
            {
              object: "page",
              id: IDS.ROOT_PAGE,
              properties: {
                title: {
                  type: "title",
                  title: [{ plain_text: "Ultimate Tasks 3.0" }],
                },
              },
            },
          ],
          next_cursor: null,
          has_more: false,
        });
        return;
      }
      sendJson({ results: [], next_cursor: null, has_more: false });
      return;
    }

    if (req.method === "GET" && urlPath === `/v1/blocks/${IDS.ROOT_PAGE}/children`) {
      sendJson({
        results: [
          {
            object: "block",
            id: IDS.TASKS_DB,
            type: "child_database",
            child_database: { title: "Tasks [UT]" },
          },
          {
            object: "block",
            id: IDS.PROJECTS_DB,
            type: "child_database",
            child_database: { title: "Projects [UT]" },
          },
        ],
        next_cursor: null,
        has_more: false,
      });
      return;
    }

    if (req.method === "GET" && urlPath === `/v1/databases/${IDS.TASKS_DB}`) {
      sendJson({
        object: "database",
        id: IDS.TASKS_DB,
        title: [{ plain_text: "Tasks [UT]" }],
        properties: {
          Name: { type: "title" },
          Project: { type: "relation", relation: { database_id: IDS.PROJECTS_DB } },
        },
      });
      return;
    }

    if (req.method === "GET" && urlPath === `/v1/databases/${IDS.PROJECTS_DB}`) {
      sendJson({
        object: "database",
        id: IDS.PROJECTS_DB,
        title: [{ plain_text: "Projects [UT]" }],
        properties: { Name: { type: "title" } },
      });
      return;
    }

    if (req.method === "POST" && urlPath === `/v1/databases/${IDS.PROJECTS_DB}/query`) {
      sendJson({ results: projectPages, next_cursor: null, has_more: false });
      return;
    }

    if (req.method === "POST" && urlPath === `/v1/databases/${IDS.TASKS_DB}/query`) {
      sendJson({ results: taskPages, next_cursor: null, has_more: false });
      return;
    }

    res.writeHead(404, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ message: `Not found: ${urlPath}` }));
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

describe("Phase 7 — One-Time Notion Ultimate Tasks 3.0 API Import", () => {
  let mockServer: http.Server;
  let notionBaseUrl: string;
  let tmpDir: string;
  let appInstance: AppInstance;
  let appServer: http.Server;
  let appBaseUrl: string;

  beforeAll(async () => {
    const mock = await startMockNotionServer();
    mockServer = mock.server;
    notionBaseUrl = mock.baseUrl;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p7-notion-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "notion.db"),
      configPath: path.join(tmpDir, "config.json"),
      notionApiBaseUrl: notionBaseUrl,
    });
    await new Promise<void>((resolve) => {
      appServer = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = appServer.address() as { port: number };
    appBaseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      appServer.close((err) => (err ? reject(err) : resolve())),
    );
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve())),
    );
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("normalizes Notion IDs from UUIDs and URLs", () => {
    expect(
      normalizeNotionId("https://www.notion.so/Ultimate-Tasks-11111111111141118111111111111111?v=abc"),
    ).toBe(IDS.ROOT_PAGE);
    expect(normalizeNotionId("not-a-uuid")).toBeNull();
  });

  it("previews accurately, imports active/open only with emoji & Due->do_date copy, skips existing on re-import, and undoes cleanly", async () => {
    const db = initializeDatabase(path.join(tmpDir, "direct.db"));
    try {
      // 1. Preview makes ZERO DB writes
      const preview = await previewNotionUltimateTasksImport(
        db,
        { token: VALID_TOKEN },
        { baseUrl: notionBaseUrl },
      );
      expect(preview).toMatchObject({
        workspaceName: "Vincent UT Workspace",
        activeProjectsFound: 2,
        activeProjectsNew: 2,
        openTasksFound: 3,
        openTasksNew: 3,
        openSubtasksFound: 2,
        openSubtasksNew: 2,
        skippedDoneTasks: 2,
        skippedInactiveProjects: 2,
        skippedOrphanSubtasks: 1,
      });
      expect(listTaskProjects(db).projects).toHaveLength(0);
      expect(listTasks(db, { view: "all" }).tasks).toHaveLength(0);

      // 2. Apply imports active projects (with emojis) & open tasks/subtasks (0 completions)
      const applied = await applyNotionUltimateTasksImport(
        db,
        { token: VALID_TOKEN },
        { baseUrl: notionBaseUrl },
      );
      expect(applied.batch).not.toBeNull();
      expect(applied.batch?.source).toBe("notion");
      expect(applied).toMatchObject({
        projectsImported: 2,
        tasksImported: 3,
        subtasksImported: 2,
        skippedDoneTasks: 2,
        skippedInactiveProjects: 2,
        skippedOrphanSubtasks: 1,
      });

      const projects = listTaskProjects(db).projects;
      expect(projects.find((p) => p.name === "Launch Product")?.emoji).toBe("🚀");
      expect(projects.find((p) => p.name === "Home Setup")?.emoji).toBe("🏠");
      expect(projects.some((p) => p.name === "Old Finished Project")).toBe(false);

      const allTasks = listTasks(db, { view: "all" }).tasks;
      const shipTask = allTasks.find((t) => t.title === "Ship Beta Release")!;
      expect(shipTask.doDate).toBe("2027-01-05"); // copied from Due-only
      expect(shipTask.dueDate).toBe("2027-01-05");
      expect(shipTask.priority).toBe("high");
      expect(shipTask.status).toBe("doing");
      expect(shipTask.subtaskCount).toBe(2); // both lvl1 and flattened lvl2 subtasks!
      expect(shipTask.subtasks?.every((s) => s.effectiveProjectId === shipTask.projectId)).toBe(true);

      const weeklyTask = allTasks.find((t) => t.title === "Weekly Cleaning")!;
      expect(weeklyTask.doDate).toBe("2027-01-04");
      expect(weeklyTask.dueDate).toBe("2027-01-06");
      expect(weeklyTask.recurInterval).toBe(1);
      expect(weeklyTask.recurUnit).toBe("week");
      expect(weeklyTask.recurDays).toEqual(["Mon", "Wed"]);

      const orphanProjTask = allTasks.find((t) => t.title === "Orphan Project Task")!;
      expect(orphanProjTask.projectId).toBeNull();
      expect(orphanProjTask.status).toBe("waiting");

      expect(allTasks.some((t) => t.title === "Already Done Task")).toBe(false);
      expect(allTasks.some((t) => t.title === "Checkbox Done Task")).toBe(false);
      expect(allTasks.some((t) => t.title === "Orphan Subtask of Done")).toBe(false);

      const compCount = db
        .prepare("SELECT COUNT(*) AS cnt FROM task_completions")
        .get() as { cnt: number };
      expect(compCount.cnt).toBe(0);

      // 3. Edit locally, then re-import -> skips all existing, preserves local edit!
      updateTask(db, shipTask.id, { title: "Ship Beta Release (Local Edit)" });
      const reimport = await applyNotionUltimateTasksImport(
        db,
        { token: VALID_TOKEN },
        { baseUrl: notionBaseUrl },
      );
      expect(reimport).toMatchObject({
        batch: null,
        projectsImported: 0,
        tasksImported: 0,
        subtasksImported: 0,
        skippedExistingProjects: 2,
        skippedExistingTasks: 5,
      });
      const afterReimport = listTasks(db, { view: "all" }).tasks;
      expect(afterReimport.some((t) => t.title === "Ship Beta Release (Local Edit)")).toBe(true);

      // 4. Add a manual task to Home Setup -> Undo must delete empty Launch Product, keep Home Setup!
      const homeProj = projects.find((p) => p.name === "Home Setup")!;
      createTask(db, { title: "Manual Home Task", projectId: homeProj.id });
      const undone = undoTaskImportBatch(db, applied.batch!.id);
      expect(undone.deletedTaskCount).toBe(5);
      expect(undone.deletedProjectCount).toBe(1);
      const remainingProjects = listTaskProjects(db).projects;
      expect(remainingProjects.some((p) => p.name === "Launch Product")).toBe(false);
      expect(remainingProjects.some((p) => p.name === "Home Setup")).toBe(true);
    } finally {
      db.close();
    }
  });

  it("redacts token on 401 and rejects Demo mode writes on HTTP routes", async () => {
    const badToken = "secret_should_never_leak_999";
    const errRes = await fetch(`${appBaseUrl}/api/deuxcer/tasks/import/notion/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: badToken }),
    });
    expect(errRes.status).toBe(401);
    const errText = await errRes.text();
    expect(errText).not.toContain(badToken);

    const demoApply = await fetch(
      `${appBaseUrl}/api/deuxcer/tasks/import/notion/apply?mode=demo`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: VALID_TOKEN }),
      },
    );
    expect(demoApply.status).toBeGreaterThanOrEqual(400);
  });
});
