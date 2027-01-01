import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { openDatabase } from "../../server/src/db/connection.js";
import {
  applyMigrations,
  MIGRATION_001_PHASE1_CORE,
  MIGRATION_002_PHASE1_WORD_COUNT,
  MIGRATION_003_ENTITIES_EVENTS,
  MIGRATION_003B_NER_SCANNED_BULLETS,
  MIGRATION_004_PERSONAL_WIKI,
  MIGRATION_004B_LIFE_EVENT_ALIASES,
  MIGRATION_005_RAG_GENERATOR,
  MIGRATION_006_REMOVE_SEMANTIC_OLLAMA,
} from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import {
  SCHEMA_VERSION_PHASE1,
  SCHEMA_VERSION_PHASE1_WORD_COUNT,
  SCHEMA_VERSION_PHASE2,
  SCHEMA_VERSION_PHASE2_NER_SCANNED,
  SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT,
  SCHEMA_VERSION_PHASE3_WIKI,
  SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
  SCHEMA_VERSION_PHASE4_RAG,
  SCHEMA_VERSION_PHASE6_TASKS,
  SCHEMA_VERSION_PHASE6B_PROJECT_EMOJI,
  SCHEMA_VERSION_PHASE6C_PROJECT_DEFAULT_PRIORITY,
  SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA,
} from "../../shared/constants.js";
import type {
  ApiResult,
  ArchiveTaskTermResponse,
  CompleteTaskResponse,
  QuickCaptureTaskResponse,
  RescheduleOverdueResponse,
  TaskProjectsListResponse,
  TaskProjectSummaryRecord,
  TaskRecord,
  TasksListResponse,
  TaskTermRecord,
  UncompleteTaskResponse,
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

describe("Phase 6 — DeuxCer Tasks MVP REST API & Migration 007 (integration)", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  const localToday = "2026-12-31";
  const fixedNow = () => new Date("2026-12-31T10:00:00.000Z");

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p6-int-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "p6-int.db"),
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

  it("applies migration 007_tasks_module additively and strictly omits excluded columns", () => {
    const db = openDatabase(":memory:");
    try {
      // Build a pre-007 DB
      db.exec(`
        ${MIGRATION_001_PHASE1_CORE}
        ${MIGRATION_002_PHASE1_WORD_COUNT}
        ${MIGRATION_003_ENTITIES_EVENTS}
        ${MIGRATION_003B_NER_SCANNED_BULLETS}
        ALTER TABLE bullet_entity_mentions ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1;
        ${MIGRATION_004_PERSONAL_WIKI}
        ${MIGRATION_004B_LIFE_EVENT_ALIASES}
        ${MIGRATION_005_RAG_GENERATOR}
        ${MIGRATION_006_REMOVE_SEMANTIC_OLLAMA}
      `);
      const ins = db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      );
      for (const v of [
        SCHEMA_VERSION_PHASE1,
        SCHEMA_VERSION_PHASE1_WORD_COUNT,
        SCHEMA_VERSION_PHASE2,
        SCHEMA_VERSION_PHASE2_NER_SCANNED,
        SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT,
        SCHEMA_VERSION_PHASE3_WIKI,
        SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
        SCHEMA_VERSION_PHASE4_RAG,
        SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA,
      ]) {
        ins.run(v, "2026-12-30T00:00:00Z");
      }
      seedBuiltinDefaults(db);

      const applied = applyMigrations(db, fixedNow);
      expect(applied).toEqual([
        SCHEMA_VERSION_PHASE6_TASKS,
        SCHEMA_VERSION_PHASE6B_PROJECT_EMOJI,
        SCHEMA_VERSION_PHASE6C_PROJECT_DEFAULT_PRIORITY,
      ]);
      expect(applyMigrations(db, fixedNow)).toEqual([]);

      const taskCols = (
        db.prepare("PRAGMA table_info(tasks)").all() as Array<{ name: string }>
      ).map((r) => r.name);

      const projCols = (
        db.prepare("PRAGMA table_info(task_projects)").all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(projCols).toContain("emoji");
      expect(projCols).toContain("default_priority");

      expect(taskCols).toContain("do_date");
      expect(taskCols).toContain("due_date");
      expect(taskCols).toContain("task_type");
      expect(taskCols).toContain("effort_minutes");
      expect(taskCols).toContain("completed_at");
      // Explicitly excluded per SRS / PRD
      expect(taskCols).not.toContain("smart_list");
      expect(taskCols).not.toContain("energy_level");
      expect(taskCols).not.toContain("grade_weight");
      expect(taskCols).not.toContain("assignee");

      const tables = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name);
      for (const expected of [
        "task_terms",
        "task_projects",
        "tasks",
        "task_completions",
        "task_import_batches",
        "journal_entries",
        "entities",
        "wiki_pages",
      ]) {
        expect(tables).toContain(expected);
      }
    } finally {
      db.close();
    }
  });

  it("supports Terms CRUD, 1-click Archive Semester, Projects rollups, subtask inheritance & cascade", async () => {
    const termRes = await apiJson<TaskTermRecord>(baseUrl, "/api/deuxcer/tasks/terms", {
      method: "POST",
      body: JSON.stringify({
        name: "AY 2026-2027 Sem 2",
        startDate: "2026-12-01",
        endDate: "2027-04-30",
      }),
    });
    expect(termRes.status).toBe(201);
    expect(termRes.body.ok).toBe(true);
    if (!termRes.body.ok) return;
    const termId = termRes.body.data.id;

    const proj1Res = await apiJson<TaskProjectSummaryRecord>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Software Engineering",
          kind: "project",
          termId,
          code: "CS301",
          emoji: "⚙️",
        }),
      },
    );
    expect(proj1Res.status).toBe(201);
    if (!proj1Res.body.ok) return;
    const proj1Id = proj1Res.body.data.id;
    expect(proj1Res.body.data.emoji).toBe("⚙️");

    const proj2Res = await apiJson<TaskProjectSummaryRecord>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Personal Side Project",
          kind: "project",
          code: "SIDE",
        }),
      },
    );
    expect(proj2Res.status).toBe(201);
    if (!proj2Res.body.ok) return;
    const proj2Id = proj2Res.body.data.id;

    // Create parent task in proj1 + subtask omitting projectId (should inherit proj1)
    const parentRes = await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Design database schema",
        projectId: proj1Id,
        doDate: localToday,
        dueDate: "2027-01-03",
        taskType: "assessment",
        priority: "high",
      }),
    });
    expect(parentRes.status).toBe(201);
    if (!parentRes.body.ok) return;
    const parentId = parentRes.body.data.id;

    const subRes = await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Draw ERD diagram",
        parentTaskId: parentId,
        doDate: localToday,
      }),
    });
    expect(subRes.status).toBe(201);
    if (!subRes.body.ok) return;
    expect(subRes.body.data.projectId).toBe(proj1Id);
    expect(subRes.body.data.effectiveProjectId).toBe(proj1Id);
    expect(subRes.body.data.projectEmoji).toBe("⚙️");

    // Quick Capture with sub: resolves parent task & inherits project
    const qcSubRes = await apiJson<QuickCaptureTaskResponse>(
      baseUrl,
      "/api/deuxcer/tasks/quick-capture",
      {
        method: "POST",
        body: JSON.stringify({
          rawText: 'Verify foreign keys sub:"Design database schema" do:tom',
          localToday,
        }),
      },
    );
    expect(qcSubRes.status).toBe(201);
    if (qcSubRes.body.ok) {
      expect(qcSubRes.body.data.task.parentTaskId).toBe(parentId);
      expect(qcSubRes.body.data.task.effectiveProjectId).toBe(proj1Id);
      expect(qcSubRes.body.data.task.doDate).toBe("2027-01-01");
    }

    // Today deduplicates subtask when parent is also on today
    const todayCheck = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&localToday=${localToday}`,
    );
    expect(todayCheck.status).toBe(200);
    if (todayCheck.body.ok) {
      expect(todayCheck.body.data.tasks.some((t) => t.id === parentId)).toBe(true);
      expect(todayCheck.body.data.tasks.some((t) => t.id === subRes.body.data!.id)).toBe(false);
    }

    // Self-parenting must return 400
    const cycleRes = await apiJson<TaskRecord>(baseUrl, `/api/deuxcer/tasks/${parentId}`, {
      method: "PUT",
      body: JSON.stringify({ parentTaskId: parentId }),
    });
    expect(cycleRes.status).toBe(400);

    // Reassigning parent's project cascades to direct subtasks
    const reassignRes = await apiJson<TaskRecord>(baseUrl, `/api/deuxcer/tasks/${parentId}`, {
      method: "PUT",
      body: JSON.stringify({ projectId: proj2Id }),
    });
    expect(reassignRes.status).toBe(200);
    if (reassignRes.body.ok) {
      expect(reassignRes.body.data.subtasks?.[0]?.projectId).toBe(proj2Id);
    }

    // Move back to proj1 for Archive Semester check
    await apiJson<TaskRecord>(baseUrl, `/api/deuxcer/tasks/${parentId}`, {
      method: "PUT",
      body: JSON.stringify({ projectId: proj1Id }),
    });

    // Unassigned ("No Project") task
    const looseRes = await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({ title: "Clean desk drawer" }),
    });
    expect(looseRes.status).toBe(201);

    const listProj = await apiJson<TaskProjectsListResponse>(
      baseUrl,
      `/api/deuxcer/tasks/projects?localToday=${localToday}`,
    );
    expect(listProj.status).toBe(200);
    if (!listProj.body.ok) return;
    expect(listProj.body.data.noProjectCounts.openTasks).toBe(1);
    const cs301 = listProj.body.data.projects.find((p) => p.id === proj1Id);
    expect(cs301?.totalTasks).toBe(3);

    // Archive Semester archives term and CS301
    const archRes = await apiJson<ArchiveTaskTermResponse>(
      baseUrl,
      `/api/deuxcer/tasks/terms/${termId}/archive`,
      {
        method: "POST",
        body: JSON.stringify({ archiveProjects: true }),
      },
    );
    expect(archRes.status).toBe(200);
    if (archRes.body.ok) {
      expect(archRes.body.data.term.isArchived).toBe(true);
      expect(archRes.body.data.archivedProjectCount).toBe(1);
    }

    const activeOnly = await apiJson<TaskProjectsListResponse>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
    );
    expect(activeOnly.body.ok && activeOnly.body.data.projects.some((p) => p.id === proj1Id)).toBe(
      false,
    );
  });

  it("handles Quick Capture, views, overdue reschedule, recurring complete + Undo, and upcoming Assessments", async () => {
    // Quick capture recurring task defaulting to Today
    const qcRes = await apiJson<QuickCaptureTaskResponse>(
      baseUrl,
      "/api/deuxcer/tasks/quick-capture",
      {
        method: "POST",
        body: JSON.stringify({
          rawText: "Daily review !med #study ~20m every day",
          localToday,
        }),
      },
    );
    expect(qcRes.status).toBe(201);
    if (!qcRes.body.ok) return;
    const recurTaskId = qcRes.body.data.task.id;
    expect(qcRes.body.data.task.doDate).toBe(localToday);
    expect(qcRes.body.data.task.isRecurring).toBe(true);

    // Overdue task with hard dueDate yesterday
    const overdueRes = await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Overdue lab sheet",
        doDate: "2026-12-29",
        dueDate: "2026-12-30",
        priority: "urgent",
      }),
    });
    expect(overdueRes.status).toBe(201);
    if (!overdueRes.body.ok) return;
    const overdueId = overdueRes.body.data.id;

    // Tomorrow task
    await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Tomorrow prep",
        doDate: "2027-01-01",
      }),
    });

    // Today view surfaces overdue, recurring, and upcoming assessments
    const todayRes = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&localToday=${localToday}`,
    );
    expect(todayRes.status).toBe(200);
    if (!todayRes.body.ok) return;
    expect(todayRes.body.data.overdueTasks.some((t) => t.id === overdueId)).toBe(true);
    expect(todayRes.body.data.tasks.some((t) => t.id === recurTaskId)).toBe(true);
    expect(todayRes.body.data.upcomingAssessments.length).toBeGreaterThanOrEqual(1);
    expect(todayRes.body.data.unscheduledTasks.some((t) => t.title === "Clean desk drawer")).toBe(true);

    // Tomorrow view
    const tmrRes = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=tomorrow&localToday=${localToday}`,
    );
    expect(tmrRes.status).toBe(200);
    if (tmrRes.body.ok) {
      expect(tmrRes.body.data.tasks.some((t) => t.title === "Tomorrow prep")).toBe(true);
    }

    // Move overdue Do Dates to Today (hard dueDate remains 2026-12-30)
    const moveRes = await apiJson<RescheduleOverdueResponse>(
      baseUrl,
      "/api/deuxcer/tasks/reschedule-overdue",
      {
        method: "POST",
        body: JSON.stringify({ localToday, targetDate: localToday }),
      },
    );
    expect(moveRes.status).toBe(200);
    if (moveRes.body.ok) {
      expect(moveRes.body.data.updatedCount).toBeGreaterThanOrEqual(1);
    }

    const afterMove = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&localToday=${localToday}`,
    );
    expect(afterMove.body.ok).toBe(true);
    if (afterMove.body.ok) {
      const moved = afterMove.body.data.tasks.find((t) => t.id === overdueId);
      expect(moved?.doDate).toBe(localToday);
      expect(moved?.dueDate).toBe("2026-12-30");
    }

    // Complete recurring task -> logs completion & rolls doDate to 2027-01-01
    const compRes = await apiJson<CompleteTaskResponse>(
      baseUrl,
      `/api/deuxcer/tasks/${recurTaskId}/complete`,
      {
        method: "POST",
        body: JSON.stringify({ localToday }),
      },
    );
    expect(compRes.status).toBe(200);
    if (!compRes.body.ok) return;
    expect(compRes.body.data.task.status).toBe("todo");
    expect(compRes.body.data.task.doDate).toBe("2027-01-01");
    const undoPayload = compRes.body.data.undoPayload;

    // Verify completion appears in Today -> Done
    const doneCheck = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&todaySubtab=done&localToday=${localToday}`,
    );
    expect(
      doneCheck.body.ok &&
        doneCheck.body.data.todayDoneCompletions.some(
          (c) => c.id === compRes.body.data.completion.id,
        ),
    ).toBe(true);

    // Undo / uncomplete restores exact prior doDate and deletes completion
    const undoRes = await apiJson<UncompleteTaskResponse>(
      baseUrl,
      `/api/deuxcer/tasks/${recurTaskId}/uncomplete`,
      {
        method: "POST",
        body: JSON.stringify(undoPayload),
      },
    );
    expect(undoRes.status).toBe(200);
    if (undoRes.body.ok) {
      expect(undoRes.body.data.removedCompletionId).toBe(undoPayload.completionId);
      expect(undoRes.body.data.task.doDate).toBe(localToday);
    }
  });

  it("seeds synthetic Student Demo dataset in mode=demo and blocks Demo mutations with 400", async () => {
    const demoTerms = await apiJson<{ terms: TaskTermRecord[] }>(
      baseUrl,
      "/api/deuxcer/tasks/terms?includeArchived=true&mode=demo",
    );
    expect(demoTerms.status).toBe(200);
    expect(demoTerms.body.ok && demoTerms.body.data.terms.length).toBeGreaterThanOrEqual(2);

    const demoProjs = await apiJson<TaskProjectsListResponse>(
      baseUrl,
      `/api/deuxcer/tasks/projects?includeArchived=true&localToday=${localToday}&mode=demo`,
    );
    expect(demoProjs.status).toBe(200);
    expect(demoProjs.body.ok && demoProjs.body.data.projects.length).toBeGreaterThanOrEqual(5);

    const demoToday = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=today&localToday=${localToday}&mode=demo`,
    );
    expect(demoToday.status).toBe(200);
    if (demoToday.body.ok) {
      expect(demoToday.body.data.overdueTasks.length).toBeGreaterThanOrEqual(2);
      expect(demoToday.body.data.tasks.length).toBeGreaterThanOrEqual(4);
      expect(demoToday.body.data.todayDoneCompletions.length).toBeGreaterThanOrEqual(2);
      expect(demoToday.body.data.upcomingAssessments.length).toBeGreaterThanOrEqual(2);
      expect(demoToday.body.data.unscheduledTasks.length).toBeGreaterThanOrEqual(2);
    }

    const demoMut = await apiJson<TaskRecord>(
      baseUrl,
      "/api/deuxcer/tasks?mode=demo",
      {
        method: "POST",
        body: JSON.stringify({ title: "Should be blocked" }),
      },
    );
    expect(demoMut.status).toBe(400);
  });

  it("wraps orphan subtasks under their real parent across sections and sorts Completed today earliest-to-latest", async () => {
    const db = openDatabase(":memory:");
    try {
      applyMigrations(db, fixedNow);
      seedBuiltinDefaults(db);

      const { createTask, completeTask, listTasks } = await import(
        "../../server/src/repositories/tasksRepository.js"
      );

      let tick = 0;
      const advancingNow = () => {
        tick += 1;
        return new Date(Date.parse("2026-12-31T08:00:00.000Z") + tick * 60_000);
      };

      // Parent scheduled far in the future (2027-01-20)
      const parent = createTask(
        db,
        {
          title: "Capstone Presentation",
          doDate: "2027-01-20",
          priority: "high",
        },
        advancingNow,
      );

      // Subtask A scheduled Today
      const subToday = createTask(
        db,
        {
          title: "Outline slide deck",
          parentTaskId: parent.id,
          doDate: localToday,
        },
        advancingNow,
      );

      // Subtask B scheduled Tomorrow
      const subTomorrow = createTask(
        db,
        {
          title: "Record demo clip",
          parentTaskId: parent.id,
          doDate: "2027-01-01",
        },
        advancingNow,
      );

      // Subtask C scheduled in Upcoming (2027-01-05)
      const subUpcoming = createTask(
        db,
        {
          title: "Rehearse Q&A",
          parentTaskId: parent.id,
          doDate: "2027-01-05",
        },
        advancingNow,
      );

      // Today must wrap subToday inside parent (`isContextParent: true`), showing ONLY subToday
      const todayRes = listTasks(db, { view: "today", localToday }, advancingNow);
      expect(todayRes.tasks.some((t) => t.id === subToday.id)).toBe(false);
      const todayWrapper = todayRes.tasks.find((t) => t.id === parent.id);
      expect(todayWrapper).toBeDefined();
      expect(todayWrapper?.isContextParent).toBe(true);
      expect(todayWrapper?.subtasks?.map((s) => s.id)).toEqual([subToday.id]);

      // Tomorrow must wrap subTomorrow inside parent showing ONLY subTomorrow
      const tmrRes = listTasks(db, { view: "tomorrow", localToday }, advancingNow);
      expect(tmrRes.tasks.some((t) => t.id === subTomorrow.id)).toBe(false);
      const tmrWrapper = tmrRes.tasks.find((t) => t.id === parent.id);
      expect(tmrWrapper?.isContextParent).toBe(true);
      expect(tmrWrapper?.subtasks?.map((s) => s.id)).toEqual([subTomorrow.id]);

      // Upcoming must include parent and subUpcoming without standalone subtask
      const upRes = listTasks(db, { view: "upcoming", localToday }, advancingNow);
      expect(upRes.tasks.some((t) => t.id === subUpcoming.id)).toBe(false);
      expect(upRes.tasks.some((t) => t.id === parent.id)).toBe(true);

      // Complete an earlier top-level task, then complete subToday later
      const firstDone = createTask(
        db,
        { title: "Morning stretch", doDate: localToday },
        advancingNow,
      );
      const c1 = completeTask(db, firstDone.id, localToday, advancingNow);
      const c2 = completeTask(db, subToday.id, localToday, advancingNow);

      const doneList = listTasks(db, { view: "today", localToday }, advancingNow).todayDoneCompletions;
      // Earliest to latest order!
      expect(doneList.map((c) => c.id)).toEqual([c1.completion.id, c2.completion.id]);
      // Subtask completion carries parentTaskId and live parentTask record
      expect(doneList[1]?.parentTaskId).toBe(parent.id);
      expect(doneList[1]?.parentTask?.title).toBe("Capstone Presentation");

      // Completed date filter returns only completions logged on that date
      const yestDone = listTasks(
        db,
        { view: "today", localToday, completedDate: "2026-12-30" },
        advancingNow,
      ).todayDoneCompletions;
      expect(yestDone).toHaveLength(0);
      const cPrev = completeTask(db, subTomorrow.id, "2026-12-30", advancingNow);
      const yestDoneAfter = listTasks(
        db,
        { view: "today", localToday, completedDate: "2026-12-30" },
        advancingNow,
      ).todayDoneCompletions;
      expect(yestDoneAfter.map((c) => c.id)).toEqual([cPrev.completion.id]);
    } finally {
      db.close();
    }
  });

  it("inherits project default_priority on create and Quick Capture while allowing manual override including !none", async () => {
    const db = openDatabase(":memory:");
    try {
      applyMigrations(db, fixedNow);
      seedBuiltinDefaults(db);

      const { createTaskProject, createTask, quickCaptureTask } = await import(
        "../../server/src/repositories/tasksRepository.js"
      );

      const proj = createTaskProject(
        db,
        { name: "Compiler Lab", code: "CS401", defaultPriority: "high" },
        fixedNow,
      );
      expect(proj.defaultPriority).toBe("high");

      const inherited = createTask(
        db,
        { title: "Build lexer", projectId: proj.id, doDate: localToday },
        fixedNow,
      );
      expect(inherited.priority).toBe("high");

      const overridden = createTask(
        db,
        { title: "Read preface", projectId: proj.id, priority: "none", doDate: localToday },
        fixedNow,
      );
      expect(overridden.priority).toBe("none");

      const qcInherited = quickCaptureTask(
        db,
        { rawText: "Write parser @CS401", localToday },
        fixedNow,
      );
      expect(qcInherited.task.priority).toBe("high");

      const qcOverrideLow = quickCaptureTask(
        db,
        { rawText: "Format comments @CS401 !low", localToday },
        fixedNow,
      );
      expect(qcOverrideLow.task.priority).toBe("low");

      const qcOverrideNone = quickCaptureTask(
        db,
        { rawText: "Optional reading @CS401 !none", localToday },
        fixedNow,
      );
      expect(qcOverrideNone.task.priority).toBe("none");
    } finally {
      db.close();
    }
  });

  it("supports view='calendar' with dateFrom/dateTo OR semantics, filters, and excludes done/unscheduled tasks", async () => {
    const { body: projRes } = await apiJson<TaskProjectSummaryRecord>(
      baseUrl,
      "/api/deuxcer/tasks/projects",
      {
        method: "POST",
        body: JSON.stringify({ name: "Discrete Math", code: "DM101" }),
      },
    );
    expect(projRes.ok).toBe(true);
    if (!projRes.ok) return;

    const projId = projRes.data.id;

    // Dated task spanning Dec 29 (overdue) -> Jan 3 (in range)
    await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Cal Overdue Span",
        projectId: projId,
        doDate: "2026-12-29",
        dueDate: "2027-01-03",
        taskType: "assessment",
        priority: "high",
      }),
    });

    // Future due-only task inside Jan range
    await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Cal Due Only",
        projectId: projId,
        doDate: null,
        dueDate: "2027-01-12",
        taskType: "study",
      }),
    });

    // Unscheduled task (must never appear in calendar)
    await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Cal Unscheduled",
        projectId: projId,
        doDate: null,
        dueDate: null,
      }),
    });

    // Done dated task (must never appear in calendar)
    const { body: doneCreated } = await apiJson<TaskRecord>(
      baseUrl,
      "/api/deuxcer/tasks",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Cal Already Done",
          projectId: projId,
          doDate: "2027-01-05",
        }),
      },
    );
    if (doneCreated.ok) {
      await apiJson<CompleteTaskResponse>(
        baseUrl,
        `/api/deuxcer/tasks/${doneCreated.data.id}/complete`,
        {
          method: "POST",
          body: JSON.stringify({ localToday }),
        },
      );
    }

    // Outside-window task
    await apiJson<TaskRecord>(baseUrl, "/api/deuxcer/tasks", {
      method: "POST",
      body: JSON.stringify({
        title: "Cal Far Future",
        projectId: projId,
        doDate: "2027-03-10",
      }),
    });

    // Unfiltered January window
    const { body: janRes } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=calendar&localToday=${localToday}&dateFrom=2027-01-01&dateTo=2027-01-31`,
    );
    expect(janRes.ok).toBe(true);
    if (!janRes.ok) return;
    const janTitles = janRes.data.tasks.map((t) => t.title);
    expect(janTitles).toContain("Cal Overdue Span");
    expect(janTitles).toContain("Cal Due Only");
    expect(janTitles).not.toContain("Cal Unscheduled");
    expect(janTitles).not.toContain("Cal Already Done");
    expect(janTitles).not.toContain("Cal Far Future");

    // Filtered by taskType=assessment
    const { body: assessRes } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=calendar&localToday=${localToday}&dateFrom=2027-01-01&dateTo=2027-01-31&taskType=assessment&projectId=${projId}`,
    );
    expect(assessRes.ok).toBe(true);
    if (!assessRes.ok) return;
    expect(assessRes.data.tasks.map((t) => t.title)).toEqual(["Cal Overdue Span"]);

    // Filtered by search query q
    const { body: qRes } = await apiJson<TasksListResponse>(
      baseUrl,
      `/api/deuxcer/tasks?view=calendar&localToday=${localToday}&q=due%20only`,
    );
    expect(qRes.ok).toBe(true);
    if (!qRes.ok) return;
    expect(qRes.data.tasks.map((t) => t.title)).toEqual(["Cal Due Only"]);
  });

  it("inherits parent priority on subtasks (falling back to project defaultPriority, overridable including !none)", async () => {
    const db = openDatabase(":memory:");
    try {
      applyMigrations(db, fixedNow);
      seedBuiltinDefaults(db);

      const { createTaskProject, createTask, quickCaptureTask } = await import(
        "../../server/src/repositories/tasksRepository.js"
      );

      const proj = createTaskProject(
        db,
        { name: "Systems Engineering", code: "SE301", defaultPriority: "medium" },
        fixedNow,
      );

      // Parent with explicit Urgent priority overrides project's medium default
      const urgentParent = createTask(
        db,
        { title: "Capstone Demo", projectId: proj.id, priority: "urgent", doDate: localToday },
        fixedNow,
      );

      // Subtask created without explicit priority inherits parent's urgent priority
      const subInherited = createTask(
        db,
        { title: "Build slide deck", parentTaskId: urgentParent.id, doDate: localToday },
        fixedNow,
      );
      expect(subInherited.priority).toBe("urgent");
      expect(subInherited.projectId).toBe(proj.id);

      // Quick Capture subtask inherits parent's urgent priority
      const qcSubInherited = quickCaptureTask(
        db,
        { rawText: 'Record backup video sub:"Capstone Demo"', localToday },
        fixedNow,
      );
      expect(qcSubInherited.task.priority).toBe("urgent");

      // Explicit override (!low / !none) beats parent priority
      const qcSubLow = quickCaptureTask(
        db,
        { rawText: 'Print handout sub:"Capstone Demo" !low', localToday },
        fixedNow,
      );
      expect(qcSubLow.task.priority).toBe("low");

      const qcSubNone = quickCaptureTask(
        db,
        { rawText: 'Optional notes sub:"Capstone Demo" !none', localToday },
        fixedNow,
      );
      expect(qcSubNone.task.priority).toBe("none");

      // Parent with explicit None priority falls back to project defaultPriority ("medium")
      const noneParent = createTask(
        db,
        { title: "Weekly Sync", projectId: proj.id, priority: "none", doDate: localToday },
        fixedNow,
      );
      const subFallback = createTask(
        db,
        { title: "Draft agenda", parentTaskId: noneParent.id, doDate: localToday },
        fixedNow,
      );
      expect(subFallback.priority).toBe("medium");
    } finally {
      db.close();
    }
  });
});
