/**
 * Phase 6 — DeuxCer Tasks MVP repository (`task_terms`, `task_projects`,
 * `tasks`, `task_completions`).
 *
 * Strictly uses the universal synchronous `SqlDb` interface with ZERO
 * `node:*` imports so it bundles identically into Node Express and the
 * browser SQLite-WASM (`opfs-sahpool`) Web Worker.
 */

import {
  TASK_PRIORITIES,
  TASK_PRIORITY_RANK,
  TASK_PROJECT_KINDS,
  TASK_PROJECT_STATUSES,
  TASK_RECUR_UNITS,
  TASK_STATUSES,
  TASK_TYPES,
} from "../../../shared/constants.js";
import { randomUuid } from "../../../shared/cryptoUtils.js";
import {
  HttpDomainError,
  makeBadRequestError,
  makeNotFoundError,
} from "../../../shared/errors.js";
import { withTransaction, type SqlDb, type SqlInputValue } from "../../../shared/sqlDb.js";
import { parseQuickCapture } from "../../../shared/taskQuickCapture.js";
import {
  addDaysIso,
  computeNextRecurringDates,
  diffDaysIso,
  formatIsoUtc,
  isValidIsoDate,
  normalizeRecurDays,
} from "../../../shared/taskRecurrence.js";
import type {
  ArchiveTaskTermResponse,
  BatchTasksRequest,
  BatchTasksResponse,
  CompleteTaskResponse,
  CreateTaskProjectRequest,
  CreateTaskRequest,
  CreateTaskTermRequest,
  QuickCaptureTaskRequest,
  QuickCaptureTaskResponse,
  RescheduleOverdueRequest,
  RescheduleOverdueResponse,
  TaskBatchAction,
  TaskCompletionRecord,
  TaskNoProjectCounts,
  TaskPriority,
  TaskProjectKind,
  TaskProjectStatus,
  TaskProjectsListResponse,
  TaskProjectSummaryRecord,
  TaskRecord,
  TaskRecurrenceRule,
  TaskRecurUnit,
  TasksListQuery,
  TasksListResponse,
  TaskStatus,
  TaskTermRecord,
  TaskType,
  TaskWeekday,
  UncompleteTaskRequest,
  UncompleteTaskResponse,
  UpcomingAssessmentRecord,
  UpdateTaskProjectRequest,
  UpdateTaskRequest,
  UpdateTaskTermRequest,
} from "../../../shared/types.js";

// ---------------------------------------------------------------------------
// Validation & Mapping Helpers
// ---------------------------------------------------------------------------

function resolveLocalToday(raw: string | undefined, now: () => Date): string {
  if (raw && isValidIsoDate(raw.trim())) {
    return raw.trim();
  }
  return formatIsoUtc(now());
}

function normalizeOptionalDate(
  raw: string | null | undefined,
  fieldLabel: string,
): string | null {
  if (raw === undefined || raw === null) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!isValidIsoDate(trimmed)) {
    throw new HttpDomainError(
      makeBadRequestError(
        `Invalid ${fieldLabel}`,
        `Expected YYYY-MM-DD for ${fieldLabel}, received "${raw}".`,
      ),
    );
  }
  return trimmed;
}

function assertEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fieldLabel: string,
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new HttpDomainError(
      makeBadRequestError(
        `Invalid ${fieldLabel}`,
        `Expected one of (${allowed.join(", ")}) for ${fieldLabel}.`,
      ),
    );
  }
  return value as T;
}

function safeParseRecurDays(rawJson: string | null | undefined): TaskWeekday[] {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return normalizeRecurDays(parsed.filter((x): x is string => typeof x === "string"));
  } catch {
    return [];
  }
}

function normalizeRecurrence(
  rule: TaskRecurrenceRule | null | undefined,
): { interval: number | null; unit: TaskRecurUnit | null; daysJson: string; days: TaskWeekday[] } {
  if (!rule) {
    return { interval: null, unit: null, daysJson: "[]", days: [] };
  }
  const days = normalizeRecurDays(rule.days);
  const intervalRaw = Number(rule.interval);
  const interval =
    Number.isFinite(intervalRaw) && intervalRaw > 0
      ? Math.trunc(intervalRaw)
      : days.length > 0
        ? 1
        : null;
  const unit: TaskRecurUnit | null = rule.unit
    ? assertEnum(rule.unit, TASK_RECUR_UNITS, "recurrence unit")
    : days.length > 0
      ? "week"
      : null;

  if (!interval || !unit) {
    return { interval: null, unit: null, daysJson: "[]", days: [] };
  }
  return {
    interval,
    unit,
    daysJson: JSON.stringify(days),
    days,
  };
}

function mapTermRow(row: Record<string, unknown>): TaskTermRecord {
  return {
    id: Number(row.id),
    name: String(row.name),
    startDate: row.start_date ? String(row.start_date) : null,
    endDate: row.end_date ? String(row.end_date) : null,
    isArchived: Number(row.is_archived) === 1,
    sortOrder: Number(row.sort_order ?? 0),
    projectCount: Number(row.project_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapCompletionRow(row: Record<string, unknown>): TaskCompletionRecord {
  return {
    id: Number(row.id),
    taskId: row.task_id === null || row.task_id === undefined ? null : Number(row.task_id),
    taskTitleSnapshot: String(row.task_title_snapshot),
    completedAt: String(row.completed_at),
    completedDate: String(row.completed_date),
    dueDateSnapshot: row.due_date_snapshot ? String(row.due_date_snapshot) : null,
    wasOverdue:
      row.was_overdue === null || row.was_overdue === undefined
        ? null
        : Number(row.was_overdue) === 1,
    cycleTimeDays:
      row.cycle_time_days === null || row.cycle_time_days === undefined
        ? null
        : Number(row.cycle_time_days),
    snapshotProjectId:
      row.snapshot_project_id === null || row.snapshot_project_id === undefined
        ? null
        : Number(row.snapshot_project_id),
    snapshotProjectName: String(row.snapshot_project_name ?? "No Project"),
    snapshotProjectCode: row.snapshot_project_code ? String(row.snapshot_project_code) : null,
    snapshotProjectEmoji: row.snapshot_project_emoji ? String(row.snapshot_project_emoji) : null,
    snapshotPriority: (row.snapshot_priority as TaskPriority) ?? "none",
    snapshotTaskType: (row.snapshot_task_type as TaskType) ?? "general",
    snapshotIsRecurring: Number(row.snapshot_is_recurring) === 1,
    snapshotIsSubtask: Number(row.snapshot_is_subtask) === 1,
    parentTaskId:
      row.parent_task_id === null || row.parent_task_id === undefined
        ? null
        : Number(row.parent_task_id),
    parentTask: null,
    createdAt: String(row.created_at),
  };
}

const TASK_SELECT_SQL = `
  SELECT
    t.id,
    t.title,
    t.status,
    t.priority,
    t.project_id,
    COALESCE(t.project_id, parent.project_id) AS effective_project_id,
    p.name AS project_name,
    p.code AS project_code,
    p.emoji AS project_emoji,
    p.kind AS project_kind,
    p.color_hex AS project_color_hex,
    t.parent_task_id,
    t.do_date,
    t.due_date,
    t.task_type,
    t.effort_minutes,
    t.description,
    t.recur_interval,
    t.recur_unit,
    t.recur_days_json,
    t.completed_at,
    t.import_batch_id,
    t.sort_order,
    t.created_at,
    t.updated_at,
    (SELECT COUNT(*) FROM tasks st WHERE st.parent_task_id = t.id) AS subtask_count,
    (SELECT COUNT(*) FROM tasks st WHERE st.parent_task_id = t.id AND st.status = 'done') AS subtask_completed_count
  FROM tasks t
  LEFT JOIN tasks parent ON parent.id = t.parent_task_id
  LEFT JOIN task_projects p ON p.id = COALESCE(t.project_id, parent.project_id)
`;

function mapTaskRow(row: Record<string, unknown>): TaskRecord {
  const recurInterval =
    row.recur_interval === null || row.recur_interval === undefined
      ? null
      : Number(row.recur_interval);
  const recurUnit = row.recur_unit ? (String(row.recur_unit) as TaskRecurUnit) : null;
  const recurDays = safeParseRecurDays(
    typeof row.recur_days_json === "string" ? row.recur_days_json : null,
  );
  const isRecurring =
    (recurInterval !== null && recurInterval > 0 && recurUnit !== null) ||
    recurDays.length > 0;

  return {
    id: Number(row.id),
    title: String(row.title),
    status: String(row.status) as TaskStatus,
    priority: String(row.priority) as TaskPriority,
    projectId:
      row.project_id === null || row.project_id === undefined
        ? null
        : Number(row.project_id),
    effectiveProjectId:
      row.effective_project_id === null || row.effective_project_id === undefined
        ? null
        : Number(row.effective_project_id),
    projectName: row.project_name ? String(row.project_name) : null,
    projectCode: row.project_code ? String(row.project_code) : null,
    projectEmoji: row.project_emoji ? String(row.project_emoji) : null,
    projectKind: row.project_kind ? (String(row.project_kind) as TaskProjectKind) : null,
    projectColorHex: row.project_color_hex ? String(row.project_color_hex) : null,
    parentTaskId:
      row.parent_task_id === null || row.parent_task_id === undefined
        ? null
        : Number(row.parent_task_id),
    doDate: row.do_date ? String(row.do_date) : null,
    dueDate: row.due_date ? String(row.due_date) : null,
    taskType: String(row.task_type) as TaskType,
    effortMinutes:
      row.effort_minutes === null || row.effort_minutes === undefined
        ? null
        : Number(row.effort_minutes),
    description: String(row.description ?? ""),
    recurInterval,
    recurUnit,
    recurDays,
    isRecurring,
    completedAt: row.completed_at ? String(row.completed_at) : null,
    importBatchId: row.import_batch_id ? String(row.import_batch_id) : null,
    sortOrder: Number(row.sort_order ?? 0),
    subtaskCount: Number(row.subtask_count ?? 0),
    subtaskCompletedCount: Number(row.subtask_completed_count ?? 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function getTaskRecordOrThrow(db: SqlDb, id: number): TaskRecord {
  const row = db
    .prepare(`${TASK_SELECT_SQL} WHERE t.id = ?`)
    .get(id);
  if (!row) {
    throw new HttpDomainError(
      makeNotFoundError("Task not found", `No task exists with ID ${id}.`),
    );
  }
  const task = mapTaskRow(row);
  if (task.subtaskCount > 0) {
    const subRows = db
      .prepare(`${TASK_SELECT_SQL} WHERE t.parent_task_id = ? ORDER BY t.sort_order ASC, t.id ASC`)
      .all(id);
    task.subtasks = subRows.map(mapTaskRow);
  }
  return task;
}

function attachSubtasks(
  db: SqlDb,
  tasks: TaskRecord[],
  options: { openOnly?: boolean } = {},
): TaskRecord[] {
  if (tasks.length === 0) return tasks;
  const withSubs = tasks.filter((t) => t.subtaskCount > 0 && t.parentTaskId === null);
  if (withSubs.length === 0) return tasks;

  const ids = withSubs.map((t) => t.id);
  const placeholders = ids.map(() => "?").join(",");
  const openClause = options.openOnly ? " AND t.status != 'done'" : "";
  const subRows = db
    .prepare(
      `${TASK_SELECT_SQL} WHERE t.parent_task_id IN (${placeholders})${openClause} ORDER BY t.sort_order ASC, t.id ASC`,
    )
    .all(...ids);

  const byParent = new Map<number, TaskRecord[]>();
  for (const r of subRows) {
    const sub = mapTaskRow(r);
    if (sub.parentTaskId !== null) {
      const list = byParent.get(sub.parentTaskId) ?? [];
      list.push(sub);
      byParent.set(sub.parentTaskId, list);
    }
  }

  return tasks.map((t) => {
    if (byParent.has(t.id)) {
      return { ...t, subtasks: byParent.get(t.id) };
    }
    if (options.openOnly && t.subtaskCount > 0 && t.parentTaskId === null) {
      return { ...t, subtasks: [] };
    }
    return t;
  });
}

/**
 * Ensures subtasks NEVER stand alone in any date-based list section.
 * - Direct top-level matches keep all of their subtasks attached.
 * - Matched subtasks whose parent is NOT already in this section are wrapped
 *   inside their real parent task (`isContextParent: true`), showing ONLY the
 *   subtasks that matched this section.
 */
function resolveNeverStandaloneTasks(
  db: SqlDb,
  matchedTasks: TaskRecord[],
): TaskRecord[] {
  if (matchedTasks.length === 0) return matchedTasks;

  const directParents: TaskRecord[] = [];
  const directParentIds = new Set<number>();
  const orphanSubtasksByParent = new Map<number, TaskRecord[]>();

  for (const t of matchedTasks) {
    if (t.parentTaskId === null) {
      directParents.push(t);
      directParentIds.add(t.id);
    }
  }

  for (const t of matchedTasks) {
    if (t.parentTaskId !== null && !directParentIds.has(t.parentTaskId)) {
      const list = orphanSubtasksByParent.get(t.parentTaskId) ?? [];
      list.push(t);
      orphanSubtasksByParent.set(t.parentTaskId, list);
    }
  }

  const withDirectSubs = attachSubtasks(db, directParents, { openOnly: true });
  if (orphanSubtasksByParent.size === 0) {
    return withDirectSubs;
  }

  const parentIds = Array.from(orphanSubtasksByParent.keys());
  const placeholders = parentIds.map(() => "?").join(",");
  const parentRows = db
    .prepare(`${TASK_SELECT_SQL} WHERE t.id IN (${placeholders})`)
    .all(...parentIds);

  const contextParents: TaskRecord[] = [];
  for (const pr of parentRows) {
    const parent = mapTaskRow(pr);
    const matchingSubs = (orphanSubtasksByParent.get(parent.id) ?? []).sort(
      (a, b) => (a.sortOrder !== b.sortOrder ? a.sortOrder - b.sortOrder : a.id - b.id),
    );
    contextParents.push({
      ...parent,
      isContextParent: true,
      subtasks: matchingSubs,
    });
  }

  return [...withDirectSubs, ...contextParents];
}

function compareTasksByUrgency(a: TaskRecord, b: TaskRecord): number {
  const pDiff = TASK_PRIORITY_RANK[b.priority] - TASK_PRIORITY_RANK[a.priority];
  if (pDiff !== 0) return pDiff;
  const aDue = a.dueDate ?? "9999-12-31";
  const bDue = b.dueDate ?? "9999-12-31";
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  const aDo = a.doDate ?? "9999-12-31";
  const bDo = b.doDate ?? "9999-12-31";
  if (aDo !== bDo) return aDo < bDo ? -1 : 1;
  if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
  return a.id - b.id;
}

function assertProjectExists(db: SqlDb, projectId: number): void {
  const exists = db
    .prepare("SELECT id FROM task_projects WHERE id = ?")
    .get(projectId);
  if (!exists) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Project not found",
        `No task project exists with ID ${projectId}.`,
      ),
    );
  }
}

function assertTermExists(db: SqlDb, termId: number): void {
  const exists = db
    .prepare("SELECT id FROM task_terms WHERE id = ?")
    .get(termId);
  if (!exists) {
    throw new HttpDomainError(
      makeNotFoundError(
        "Academic term not found",
        `No academic term exists with ID ${termId}.`,
      ),
    );
  }
}

function assertNoParentCycle(
  db: SqlDb,
  taskId: number,
  newParentId: number,
): void {
  if (taskId === newParentId) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid parent task",
        "A task cannot be its own parent.",
      ),
    );
  }
  let cursor: number | null = newParentId;
  const visited = new Set<number>([taskId]);
  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Circular subtask hierarchy",
          "Cannot assign a parent task that is a descendant of this task.",
        ),
      );
    }
    visited.add(cursor);
    const row = db
      .prepare("SELECT parent_task_id FROM tasks WHERE id = ?")
      .get(cursor);
    if (!row) {
      throw new HttpDomainError(
        makeNotFoundError(
          "Parent task not found",
          `No parent task exists with ID ${newParentId}.`,
        ),
      );
    }
    cursor =
      row.parent_task_id === null || row.parent_task_id === undefined
        ? null
        : Number(row.parent_task_id);
  }
}

// ---------------------------------------------------------------------------
// Academic Terms CRUD & 1-Click Archive Semester
// ---------------------------------------------------------------------------

export function listTaskTerms(
  db: SqlDb,
  options: { includeArchived?: boolean } = {},
): TaskTermRecord[] {
  const where = options.includeArchived ? "" : "WHERE tt.is_archived = 0";
  const rows = db
    .prepare(
      `SELECT tt.*,
              (SELECT COUNT(*) FROM task_projects tp WHERE tp.term_id = tt.id) AS project_count
       FROM task_terms tt
       ${where}
       ORDER BY tt.is_archived ASC, tt.sort_order ASC, tt.start_date DESC, tt.id DESC`,
    )
    .all();
  return rows.map(mapTermRow);
}

export function createTaskTerm(
  db: SqlDb,
  input: CreateTaskTermRequest,
  now: () => Date = () => new Date(),
): TaskTermRecord {
  const name = (input.name ?? "").trim();
  if (!name) {
    throw new HttpDomainError(
      makeBadRequestError("Term name required", "Enter a name for the academic term."),
    );
  }
  const startDate = normalizeOptionalDate(input.startDate, "startDate");
  const endDate = normalizeOptionalDate(input.endDate, "endDate");
  if (startDate && endDate && endDate < startDate) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid term date range",
        "Term end date cannot be earlier than start date.",
      ),
    );
  }
  const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0;
  const nowIso = now().toISOString();

  const dup = db
    .prepare("SELECT id FROM task_terms WHERE lower(name) = lower(?)")
    .get(name);
  if (dup) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Duplicate term name",
        `An academic term named "${name}" already exists.`,
      ),
    );
  }

  const res = db
    .prepare(
      `INSERT INTO task_terms (name, start_date, end_date, is_archived, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, ?, ?)`,
    )
    .run(name, startDate, endDate, sortOrder, nowIso, nowIso);

  const row = db
    .prepare(
      `SELECT tt.*, 0 AS project_count FROM task_terms tt WHERE tt.id = ?`,
    )
    .get(Number(res.lastInsertRowid))!;
  return mapTermRow(row);
}

export function updateTaskTerm(
  db: SqlDb,
  id: number,
  input: UpdateTaskTermRequest,
  now: () => Date = () => new Date(),
): TaskTermRecord {
  assertTermExists(db, id);
  const existing = db
    .prepare("SELECT * FROM task_terms WHERE id = ?")
    .get(id)!;

  const name = input.name !== undefined ? input.name.trim() : String(existing.name);
  if (!name) {
    throw new HttpDomainError(
      makeBadRequestError("Term name required", "Term name cannot be empty."),
    );
  }
  const dup = db
    .prepare("SELECT id FROM task_terms WHERE lower(name) = lower(?) AND id != ?")
    .get(name, id);
  if (dup) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Duplicate term name",
        `Another academic term named "${name}" already exists.`,
      ),
    );
  }

  const startDate =
    input.startDate !== undefined
      ? normalizeOptionalDate(input.startDate, "startDate")
      : existing.start_date
        ? String(existing.start_date)
        : null;
  const endDate =
    input.endDate !== undefined
      ? normalizeOptionalDate(input.endDate, "endDate")
      : existing.end_date
        ? String(existing.end_date)
        : null;
  if (startDate && endDate && endDate < startDate) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid term date range",
        "Term end date cannot be earlier than start date.",
      ),
    );
  }
  const isArchived =
    input.isArchived !== undefined
      ? input.isArchived
        ? 1
        : 0
      : Number(existing.is_archived);
  const sortOrder =
    input.sortOrder !== undefined ? Number(input.sortOrder) : Number(existing.sort_order ?? 0);
  const nowIso = now().toISOString();

  db.prepare(
    `UPDATE task_terms
     SET name = ?, start_date = ?, end_date = ?, is_archived = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`,
  ).run(name, startDate, endDate, isArchived, sortOrder, nowIso, id);

  const row = db
    .prepare(
      `SELECT tt.*,
              (SELECT COUNT(*) FROM task_projects tp WHERE tp.term_id = tt.id) AS project_count
       FROM task_terms tt WHERE tt.id = ?`,
    )
    .get(id)!;
  return mapTermRow(row);
}

export function archiveTaskTerm(
  db: SqlDb,
  id: number,
  options: { archiveProjects?: boolean } = {},
  now: () => Date = () => new Date(),
): ArchiveTaskTermResponse {
  assertTermExists(db, id);
  const archiveProjects = options.archiveProjects !== false;
  const nowIso = now().toISOString();

  return withTransaction(db, () => {
    db.prepare(
      "UPDATE task_terms SET is_archived = 1, updated_at = ? WHERE id = ?",
    ).run(nowIso, id);

    let archivedProjectCount = 0;
    if (archiveProjects) {
      const res = db
        .prepare(
          `UPDATE task_projects
           SET status = 'archived', updated_at = ?
           WHERE term_id = ? AND status != 'archived'`,
        )
        .run(nowIso, id);
      archivedProjectCount = Number(res.changes);
    }

    const row = db
      .prepare(
        `SELECT tt.*,
                (SELECT COUNT(*) FROM task_projects tp WHERE tp.term_id = tt.id) AS project_count
         FROM task_terms tt WHERE tt.id = ?`,
      )
      .get(id)!;

    return { term: mapTermRow(row), archivedProjectCount };
  });
}

export function deleteTaskTerm(
  db: SqlDb,
  id: number,
): { deletedId: number } {
  assertTermExists(db, id);
  db.prepare("DELETE FROM task_terms WHERE id = ?").run(id);
  return { deletedId: id };
}

// ---------------------------------------------------------------------------
// Unified Projects (`course | project | area`) CRUD & Live Rollups
// ---------------------------------------------------------------------------

function buildProjectSummaryRow(
  db: SqlDb,
  projectRow: Record<string, unknown>,
  localToday: string,
): TaskProjectSummaryRecord {
  const id = Number(projectRow.id);
  const stats = db
    .prepare(
      `SELECT
         COUNT(*) AS total_tasks,
         SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS completed_tasks,
         SUM(CASE WHEN t.status != 'done' THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN t.status != 'done' AND (
           (t.do_date IS NOT NULL AND t.do_date < ?) OR
           (t.do_date IS NULL AND t.due_date IS NOT NULL AND t.due_date < ?)
         ) THEN 1 ELSE 0 END) AS overdue_tasks,
         MIN(CASE WHEN t.status != 'done' AND t.due_date IS NOT NULL AND t.due_date >= ? THEN t.due_date ELSE NULL END) AS next_due_date
       FROM tasks t
       LEFT JOIN tasks parent ON parent.id = t.parent_task_id
       WHERE COALESCE(t.project_id, parent.project_id) = ?`,
    )
    .get(localToday, localToday, localToday, id)!;

  const totalTasks = Number(stats.total_tasks ?? 0);
  const completedTasks = Number(stats.completed_tasks ?? 0);
  const openTasks = Number(stats.open_tasks ?? 0);
  const overdueTasks = Number(stats.overdue_tasks ?? 0);
  const completionPct =
    totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;

  return {
    id,
    name: String(projectRow.name),
    kind: String(projectRow.kind) as TaskProjectKind,
    termId:
      projectRow.term_id === null || projectRow.term_id === undefined
        ? null
        : Number(projectRow.term_id),
    termName: projectRow.term_name ? String(projectRow.term_name) : null,
    status: String(projectRow.status) as TaskProjectStatus,
    code: String(projectRow.code ?? ""),
    emoji: String(projectRow.emoji ?? ""),
    defaultPriority:
      typeof projectRow.default_priority === "string" &&
      TASK_PRIORITIES.includes(projectRow.default_priority as TaskPriority)
        ? (projectRow.default_priority as TaskPriority)
        : "none",
    colorHex: String(projectRow.color_hex ?? "#10b981"),
    notes: String(projectRow.notes ?? ""),
    sortOrder: Number(projectRow.sort_order ?? 0),
    totalTasks,
    completedTasks,
    openTasks,
    overdueTasks,
    completionPct,
    nextDueDate: projectRow.next_due_date
      ? String(projectRow.next_due_date)
      : stats.next_due_date
        ? String(stats.next_due_date)
        : null,
    createdAt: String(projectRow.created_at),
    updatedAt: String(projectRow.updated_at),
  };
}

export function listTaskProjects(
  db: SqlDb,
  options: {
    termId?: number;
    kind?: TaskProjectKind;
    status?: TaskProjectStatus;
    includeArchived?: boolean;
    localToday?: string;
  } = {},
  now: () => Date = () => new Date(),
): TaskProjectsListResponse {
  const localToday = resolveLocalToday(options.localToday, now);
  const clauses: string[] = [];
  const params: SqlInputValue[] = [];

  if (options.termId !== undefined) {
    clauses.push("tp.term_id = ?");
    params.push(options.termId);
  }
  if (options.kind) {
    clauses.push("tp.kind = ?");
    params.push(assertEnum(options.kind, TASK_PROJECT_KINDS, "project kind"));
  }
  if (options.status) {
    clauses.push("tp.status = ?");
    params.push(assertEnum(options.status, TASK_PROJECT_STATUSES, "project status"));
  } else if (!options.includeArchived) {
    clauses.push("tp.status != 'archived'");
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT tp.*, tt.name AS term_name
       FROM task_projects tp
       LEFT JOIN task_terms tt ON tt.id = tp.term_id
       ${where}
       ORDER BY tp.sort_order ASC, tp.name ASC, tp.id ASC`,
    )
    .all(...params);

  const projects = rows.map((r) => buildProjectSummaryRow(db, r, localToday));

  const noProjRow = db
    .prepare(
      `SELECT
         COUNT(*) AS total_tasks,
         SUM(CASE WHEN t.status = 'done' THEN 1 ELSE 0 END) AS completed_tasks,
         SUM(CASE WHEN t.status != 'done' THEN 1 ELSE 0 END) AS open_tasks,
         SUM(CASE WHEN t.status != 'done' AND (
           (t.do_date IS NOT NULL AND t.do_date < ?) OR
           (t.do_date IS NULL AND t.due_date IS NOT NULL AND t.due_date < ?)
         ) THEN 1 ELSE 0 END) AS overdue_tasks
       FROM tasks t
       LEFT JOIN tasks parent ON parent.id = t.parent_task_id
       WHERE COALESCE(t.project_id, parent.project_id) IS NULL`,
    )
    .get(localToday, localToday)!;

  const noProjectCounts: TaskNoProjectCounts = {
    totalTasks: Number(noProjRow.total_tasks ?? 0),
    completedTasks: Number(noProjRow.completed_tasks ?? 0),
    openTasks: Number(noProjRow.open_tasks ?? 0),
    overdueTasks: Number(noProjRow.overdue_tasks ?? 0),
  };

  return { projects, noProjectCounts };
}

export function createTaskProject(
  db: SqlDb,
  input: CreateTaskProjectRequest,
  now: () => Date = () => new Date(),
): TaskProjectSummaryRecord {
  const name = (input.name ?? "").trim();
  if (!name) {
    throw new HttpDomainError(
      makeBadRequestError("Project name required", "Enter a name for the project or course."),
    );
  }
  const kind = input.kind
    ? assertEnum(input.kind, TASK_PROJECT_KINDS, "project kind")
    : "project";
  const status = input.status
    ? assertEnum(input.status, TASK_PROJECT_STATUSES, "project status")
    : "doing";
  const termId =
    input.termId === undefined || input.termId === null ? null : Number(input.termId);
  if (termId !== null) assertTermExists(db, termId);

  const code = (input.code ?? "").trim();
  const emoji = (input.emoji ?? "").trim().slice(0, 16);
  const defaultPriority = input.defaultPriority
    ? assertEnum(input.defaultPriority, TASK_PRIORITIES, "defaultPriority")
    : "none";
  const colorHex = (input.colorHex ?? "#10b981").trim() || "#10b981";
  const notes = (input.notes ?? "").trim();
  const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0;
  const nowIso = now().toISOString();

  const res = db
    .prepare(
      `INSERT INTO task_projects (name, kind, term_id, status, code, emoji, default_priority, color_hex, notes, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(name, kind, termId, status, code, emoji, defaultPriority, colorHex, notes, sortOrder, nowIso, nowIso);

  const row = db
    .prepare(
      `SELECT tp.*, tt.name AS term_name
       FROM task_projects tp
       LEFT JOIN task_terms tt ON tt.id = tp.term_id
       WHERE tp.id = ?`,
    )
    .get(Number(res.lastInsertRowid))!;
  return buildProjectSummaryRow(db, row, formatIsoUtc(now()));
}

export function updateTaskProject(
  db: SqlDb,
  id: number,
  input: UpdateTaskProjectRequest,
  now: () => Date = () => new Date(),
): TaskProjectSummaryRecord {
  assertProjectExists(db, id);
  const existing = db
    .prepare("SELECT * FROM task_projects WHERE id = ?")
    .get(id)!;

  const name = input.name !== undefined ? input.name.trim() : String(existing.name);
  if (!name) {
    throw new HttpDomainError(
      makeBadRequestError("Project name required", "Project name cannot be empty."),
    );
  }
  const kind =
    input.kind !== undefined
      ? assertEnum(input.kind, TASK_PROJECT_KINDS, "project kind")
      : (String(existing.kind) as TaskProjectKind);
  const status =
    input.status !== undefined
      ? assertEnum(input.status, TASK_PROJECT_STATUSES, "project status")
      : (String(existing.status) as TaskProjectStatus);
  const termId =
    input.termId !== undefined
      ? input.termId === null
        ? null
        : Number(input.termId)
      : existing.term_id === null || existing.term_id === undefined
        ? null
        : Number(existing.term_id);
  if (termId !== null) assertTermExists(db, termId);

  const code = input.code !== undefined ? input.code.trim() : String(existing.code ?? "");
  const emoji =
    input.emoji !== undefined
      ? input.emoji.trim().slice(0, 16)
      : String(existing.emoji ?? "");
  const defaultPriority: TaskPriority =
    input.defaultPriority !== undefined
      ? assertEnum(input.defaultPriority, TASK_PRIORITIES, "defaultPriority")
      : typeof existing.default_priority === "string" &&
          TASK_PRIORITIES.includes(existing.default_priority as TaskPriority)
        ? (existing.default_priority as TaskPriority)
        : "none";
  const colorHex =
    input.colorHex !== undefined
      ? input.colorHex.trim() || "#10b981"
      : String(existing.color_hex ?? "#10b981");
  const notes = input.notes !== undefined ? input.notes : String(existing.notes ?? "");
  const sortOrder =
    input.sortOrder !== undefined ? Number(input.sortOrder) : Number(existing.sort_order ?? 0);
  const nowIso = now().toISOString();

  db.prepare(
    `UPDATE task_projects
     SET name = ?, kind = ?, term_id = ?, status = ?, code = ?, emoji = ?, default_priority = ?, color_hex = ?, notes = ?, sort_order = ?, updated_at = ?
     WHERE id = ?`,
  ).run(name, kind, termId, status, code, emoji, defaultPriority, colorHex, notes, sortOrder, nowIso, id);

  const row = db
    .prepare(
      `SELECT tp.*, tt.name AS term_name
       FROM task_projects tp
       LEFT JOIN task_terms tt ON tt.id = tp.term_id
       WHERE tp.id = ?`,
    )
    .get(id)!;
  return buildProjectSummaryRow(db, row, formatIsoUtc(now()));
}

export function deleteTaskProject(
  db: SqlDb,
  id: number,
): { deletedId: number } {
  assertProjectExists(db, id);
  db.prepare("DELETE FROM task_projects WHERE id = ?").run(id);
  return { deletedId: id };
}

// ---------------------------------------------------------------------------
// Tasks & Subtasks CRUD, Queries, Quick Capture, Recurrence & Undo
// ---------------------------------------------------------------------------

export function listTasks(
  db: SqlDb,
  query: TasksListQuery = {},
  now: () => Date = () => new Date(),
): TasksListResponse {
  const localToday = resolveLocalToday(query.localToday, now);
  const localTomorrow = addDaysIso(localToday, 1);
  const view = query.view ?? "today";

  // Build shared filter SQL clauses
  const filterClauses: string[] = [];
  const filterParams: SqlInputValue[] = [];

  if (query.projectId === "none") {
    filterClauses.push("COALESCE(t.project_id, parent.project_id) IS NULL");
  } else if (typeof query.projectId === "number" && query.projectId > 0) {
    filterClauses.push("COALESCE(t.project_id, parent.project_id) = ?");
    filterParams.push(query.projectId);
  }

  if (query.priority) {
    filterClauses.push("t.priority = ?");
    filterParams.push(assertEnum(query.priority, TASK_PRIORITIES, "priority"));
  }

  if (query.taskType) {
    filterClauses.push("t.task_type = ?");
    filterParams.push(assertEnum(query.taskType, TASK_TYPES, "taskType"));
  }

  const trimmedQ = (query.q ?? "").trim().toLowerCase();
  if (trimmedQ) {
    const like = `%${trimmedQ}%`;
    filterClauses.push("(lower(t.title) LIKE ? OR lower(t.description) LIKE ? OR lower(COALESCE(p.name, '')) LIKE ?)");
    filterParams.push(like, like, like);
  }

  const filterWhere = (extra: string[]) => {
    const all = [...extra, ...filterClauses];
    return all.length > 0 ? `WHERE ${all.join(" AND ")}` : "";
  };

  // Query view-specific primary tasks
  let rawTasks: TaskRecord[] = [];
  if (view === "today") {
    const rows = db
      .prepare(
        `${TASK_SELECT_SQL}
         ${filterWhere([
           "t.status != 'done'",
           "(t.do_date = ? OR (t.due_date = ? AND (t.do_date IS NULL OR t.do_date >= ?)))",
         ])}`,
      )
      .all(localToday, localToday, localToday, ...filterParams);
    rawTasks = resolveNeverStandaloneTasks(
      db,
      rows.map(mapTaskRow).sort(compareTasksByUrgency),
    ).sort(compareTasksByUrgency);
  } else if (view === "tomorrow") {
    const rows = db
      .prepare(
        `${TASK_SELECT_SQL}
         ${filterWhere([
           "t.status != 'done'",
           "(t.do_date = ? OR t.due_date = ?)",
         ])}`,
      )
      .all(localTomorrow, localTomorrow, ...filterParams);
    rawTasks = resolveNeverStandaloneTasks(
      db,
      rows.map(mapTaskRow).sort(compareTasksByUrgency),
    ).sort(compareTasksByUrgency);
  } else if (view === "upcoming") {
    const extra: string[] = ["t.status != 'done'"];
    const extraParams: SqlInputValue[] = [];
    if (query.dateFrom && isValidIsoDate(query.dateFrom)) {
      extra.push("(COALESCE(t.do_date, t.due_date) >= ?)");
      extraParams.push(query.dateFrom);
    } else {
      extra.push("(t.do_date > ? OR t.due_date > ?)");
      extraParams.push(localToday, localToday);
    }
    if (query.dateTo && isValidIsoDate(query.dateTo)) {
      extra.push("(COALESCE(t.do_date, t.due_date) <= ?)");
      extraParams.push(query.dateTo);
    }
    const rows = db
      .prepare(`${TASK_SELECT_SQL} ${filterWhere(extra)}`)
      .all(...extraParams, ...filterParams);
    const getUpcomingAnchor = (t: TaskRecord): string => {
      if (t.doDate && t.doDate > localToday) return t.doDate;
      if (t.dueDate && t.dueDate > localToday) return t.dueDate;
      if (t.isContextParent && t.subtasks && t.subtasks.length > 0) {
        let earliest = "9999-12-31";
        for (const sub of t.subtasks) {
          const sd =
            sub.doDate && sub.doDate > localToday
              ? sub.doDate
              : sub.dueDate && sub.dueDate > localToday
                ? sub.dueDate
                : null;
          if (sd && sd < earliest) earliest = sd;
        }
        if (earliest !== "9999-12-31") return earliest;
      }
      return t.doDate ?? t.dueDate ?? "9999-12-31";
    };
    const resolved = resolveNeverStandaloneTasks(db, rows.map(mapTaskRow));
    rawTasks = resolved.sort((a, b) => {
      const aDate = getUpcomingAnchor(a);
      const bDate = getUpcomingAnchor(b);
      if (aDate !== bDate) return aDate < bDate ? -1 : 1;
      return compareTasksByUrgency(a, b);
    });
  } else if (view === "calendar") {
    const extra: string[] = [
      "t.status != 'done'",
      "(t.do_date IS NOT NULL OR t.due_date IS NOT NULL)",
    ];
    const extraParams: SqlInputValue[] = [];
    const hasFrom = Boolean(query.dateFrom && isValidIsoDate(query.dateFrom));
    const hasTo = Boolean(query.dateTo && isValidIsoDate(query.dateTo));
    if (hasFrom && hasTo) {
      extra.push("((t.do_date BETWEEN ? AND ?) OR (t.due_date BETWEEN ? AND ?))");
      extraParams.push(query.dateFrom!, query.dateTo!, query.dateFrom!, query.dateTo!);
    } else if (hasFrom) {
      extra.push("(t.do_date >= ? OR t.due_date >= ?)");
      extraParams.push(query.dateFrom!, query.dateFrom!);
    } else if (hasTo) {
      extra.push("(t.do_date <= ? OR t.due_date <= ?)");
      extraParams.push(query.dateTo!, query.dateTo!);
    }
    const rows = db
      .prepare(`${TASK_SELECT_SQL} ${filterWhere(extra)}`)
      .all(...extraParams, ...filterParams);
    const resolved = resolveNeverStandaloneTasks(db, rows.map(mapTaskRow));
    rawTasks = resolved.sort((a, b) => {
      const aDate = a.doDate ?? a.dueDate ?? "9999-12-31";
      const bDate = b.doDate ?? b.dueDate ?? "9999-12-31";
      if (aDate !== bDate) return aDate < bDate ? -1 : 1;
      return compareTasksByUrgency(a, b);
    });
  } else if (view === "project") {
    // Show top-level tasks inside the project with nested subtasks attached
    const extra = ["t.parent_task_id IS NULL"];
    const rows = db
      .prepare(`${TASK_SELECT_SQL} ${filterWhere(extra)}`)
      .all(...filterParams);
    const mapped = rows.map(mapTaskRow).sort((a, b) => {
      if (a.status === "done" && b.status !== "done") return 1;
      if (a.status !== "done" && b.status === "done") return -1;
      return compareTasksByUrgency(a, b);
    });
    rawTasks = attachSubtasks(db, mapped);
  } else {
    const rows = db
      .prepare(`${TASK_SELECT_SQL} ${filterWhere([])}`)
      .all(...filterParams);
    rawTasks = attachSubtasks(db, rows.map(mapTaskRow).sort(compareTasksByUrgency));
  }

  // Overdue open tasks (always surfaced for Today banner)
  const overdueRows = db
    .prepare(
      `${TASK_SELECT_SQL}
       WHERE t.status != 'done'
         AND (
           (t.do_date IS NOT NULL AND t.do_date < ?)
           OR (t.do_date IS NULL AND t.due_date IS NOT NULL AND t.due_date < ?)
         )`,
    )
    .all(localToday, localToday);
  const overdueTasks = resolveNeverStandaloneTasks(
    db,
    overdueRows.map(mapTaskRow).sort(compareTasksByUrgency),
  ).sort(compareTasksByUrgency);

  const dedupedTasks = rawTasks;
  const dedupedOverdueTasks = overdueTasks;

  // Unscheduled open tasks (for Upcoming -> Unscheduled section)
  const unschedExtra = [
    "t.status != 'done'",
    "t.do_date IS NULL",
    "t.due_date IS NULL",
    "t.parent_task_id IS NULL",
  ];
  const unschedRows = db
    .prepare(`${TASK_SELECT_SQL} ${filterWhere(unschedExtra)}`)
    .all(...filterParams);
  const unscheduledTasks = attachSubtasks(
    db,
    unschedRows.map(mapTaskRow).sort(compareTasksByUrgency),
    { openOnly: true },
  );

  // Today -> Done completions (earliest to latest), supporting optional `completedDate`
  // so users can browse past completion logs directly from the Today view.
  const completedDate =
    query.completedDate && isValidIsoDate(query.completedDate.trim())
      ? query.completedDate.trim()
      : localToday;
  const compRows = db
    .prepare(
      `SELECT tc.*,
              p.code AS snapshot_project_code,
              p.emoji AS snapshot_project_emoji,
              t.parent_task_id AS parent_task_id
       FROM task_completions tc
       LEFT JOIN task_projects p ON p.id = tc.snapshot_project_id
       LEFT JOIN tasks t ON t.id = tc.task_id
       WHERE tc.completed_date = ?
       ORDER BY tc.completed_at ASC, tc.id ASC`,
    )
    .all(completedDate);
  const mappedCompletions = compRows.map(mapCompletionRow);
  const parentIdsForCompletions = Array.from(
    new Set(
      mappedCompletions
        .map((c) => c.parentTaskId)
        .filter((pid): pid is number => typeof pid === "number" && pid > 0),
    ),
  );
  const completionParentMap = new Map<number, TaskRecord>();
  if (parentIdsForCompletions.length > 0) {
    const placeholders = parentIdsForCompletions.map(() => "?").join(",");
    const pRows = db
      .prepare(`${TASK_SELECT_SQL} WHERE t.id IN (${placeholders})`)
      .all(...parentIdsForCompletions);
    for (const pr of pRows) {
      const parentRec = mapTaskRow(pr);
      completionParentMap.set(parentRec.id, parentRec);
    }
  }
  const todayDoneCompletions = mappedCompletions.map((c) =>
    c.parentTaskId && completionParentMap.has(c.parentTaskId)
      ? { ...c, parentTask: completionParentMap.get(c.parentTaskId) ?? null }
      : c,
  );

  // Upcoming Assessments countdown strip
  const assessRows = db
    .prepare(
      `${TASK_SELECT_SQL}
       WHERE t.status != 'done'
         AND t.task_type = 'assessment'
         AND t.due_date IS NOT NULL
         AND t.due_date >= ?
       ORDER BY t.due_date ASC, t.id ASC
       LIMIT 8`,
    )
    .all(localToday);
  const upcomingAssessments: UpcomingAssessmentRecord[] = assessRows.map((r) => {
    const task = mapTaskRow(r);
    return {
      id: task.id,
      title: task.title,
      projectId: task.effectiveProjectId,
      projectName: task.projectName,
      projectCode: task.projectCode ?? null,
      projectEmoji: task.projectEmoji ?? null,
      projectColorHex: task.projectColorHex,
      dueDate: task.dueDate!,
      doDate: task.doDate,
      daysRemaining: diffDaysIso(localToday, task.dueDate!),
      priority: task.priority,
      subtaskCount: task.subtaskCount,
      subtaskCompletedCount: task.subtaskCompletedCount,
    };
  });

  return {
    localToday,
    localTomorrow,
    tasks: dedupedTasks,
    overdueTasks: dedupedOverdueTasks,
    unscheduledTasks,
    todayDoneCompletions,
    upcomingAssessments,
  };
}

export function createTask(
  db: SqlDb,
  input: CreateTaskRequest,
  now: () => Date = () => new Date(),
): TaskRecord {
  const title = (input.title ?? "").trim();
  if (!title) {
    throw new HttpDomainError(
      makeBadRequestError("Task title required", "Enter a title for the task."),
    );
  }
  const status = input.status
    ? assertEnum(input.status, TASK_STATUSES, "status")
    : "todo";
  const taskType = input.taskType
    ? assertEnum(input.taskType, TASK_TYPES, "taskType")
    : "general";

  let parentTaskId: number | null =
    input.parentTaskId === undefined || input.parentTaskId === null
      ? null
      : Number(input.parentTaskId);
  let projectId: number | null =
    input.projectId === undefined || input.projectId === null
      ? null
      : Number(input.projectId);

  let parentPriority: TaskPriority = "none";
  if (parentTaskId !== null) {
    const parentRow = db
      .prepare("SELECT id, project_id, priority FROM tasks WHERE id = ?")
      .get(parentTaskId);
    if (!parentRow) {
      throw new HttpDomainError(
        makeNotFoundError(
          "Parent task not found",
          `No parent task exists with ID ${parentTaskId}.`,
        ),
      );
    }
    if (
      typeof parentRow.priority === "string" &&
      TASK_PRIORITIES.includes(parentRow.priority as TaskPriority)
    ) {
      parentPriority = parentRow.priority as TaskPriority;
    }
    // Subtasks automatically inherit parent's project when omitted
    if (projectId === null && parentRow.project_id !== null && parentRow.project_id !== undefined) {
      projectId = Number(parentRow.project_id);
    }
  }

  if (projectId !== null) assertProjectExists(db, projectId);

  let priority: TaskPriority;
  if (input.priority !== undefined) {
    priority = assertEnum(input.priority, TASK_PRIORITIES, "priority");
  } else if (parentPriority !== "none") {
    priority = parentPriority;
  } else if (projectId !== null) {
    const projRow = db
      .prepare("SELECT default_priority FROM task_projects WHERE id = ?")
      .get(projectId);
    priority =
      projRow &&
      typeof projRow.default_priority === "string" &&
      TASK_PRIORITIES.includes(projRow.default_priority as TaskPriority)
        ? (projRow.default_priority as TaskPriority)
        : "none";
  } else {
    priority = "none";
  }

  const doDate = normalizeOptionalDate(input.doDate, "doDate");
  const dueDate = normalizeOptionalDate(input.dueDate, "dueDate");

  let effortMinutes: number | null = null;
  if (input.effortMinutes !== undefined && input.effortMinutes !== null) {
    const eff = Math.round(Number(input.effortMinutes));
    if (!Number.isFinite(eff) || eff <= 0) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid effort estimate",
          "Effort minutes must be a positive number.",
        ),
      );
    }
    effortMinutes = eff;
  }

  const description = typeof input.description === "string" ? input.description : "";
  const rec = normalizeRecurrence(input.recurrence);
  const sortOrder = Number.isFinite(input.sortOrder) ? Number(input.sortOrder) : 0;
  const nowIso = now().toISOString();
  const completedAt = status === "done" ? nowIso : null;

  const res = db
    .prepare(
      `INSERT INTO tasks (
         title, status, priority, project_id, parent_task_id, do_date, due_date,
         task_type, effort_minutes, description, recur_interval, recur_unit, recur_days_json,
         completed_at, sort_order, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      title,
      status,
      priority,
      projectId,
      parentTaskId,
      doDate,
      dueDate,
      taskType,
      effortMinutes,
      description,
      rec.interval,
      rec.unit,
      rec.daysJson,
      completedAt,
      sortOrder,
      nowIso,
      nowIso,
    );

  return getTaskRecordOrThrow(db, Number(res.lastInsertRowid));
}

export function quickCaptureTask(
  db: SqlDb,
  input: QuickCaptureTaskRequest,
  now: () => Date = () => new Date(),
): QuickCaptureTaskResponse {
  const localToday = resolveLocalToday(input.localToday, now);
  const projectRows = db
    .prepare("SELECT id, name, code, status FROM task_projects WHERE status != 'archived'")
    .all() as Array<{ id: number; name: string; code: string; status: string }>;
  const parentRows = db
    .prepare("SELECT id, title, project_id AS projectId, priority FROM tasks WHERE parent_task_id IS NULL AND status != 'done'")
    .all() as Array<{ id: number; title: string; projectId: number | null; priority: TaskPriority }>;

  const parsed = parseQuickCapture(input.rawText ?? "", {
    localToday,
    projects: projectRows,
    parentTasks: parentRows,
    defaultToToday: input.overrides?.doDate === undefined,
  });

  const ov = input.overrides ?? {};
  const finalTitle = (ov.title ?? parsed.title).trim();
  if (!finalTitle) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Task title required",
        "Add a short task description alongside your Quick Capture tags.",
      ),
    );
  }

  const resolvedParentTaskId =
    ov.parentTaskId !== undefined ? ov.parentTaskId : parsed.parentTaskId;
  const resolvedProjectId =
    ov.projectId !== undefined ? ov.projectId : parsed.projectId;

  const task = createTask(
    db,
    {
      title: finalTitle,
      status: ov.status ?? "todo",
      priority: ov.priority !== undefined ? ov.priority : (parsed.priority ?? undefined),
      projectId: resolvedProjectId,
      parentTaskId: resolvedParentTaskId,
      doDate: ov.doDate !== undefined ? ov.doDate : parsed.doDate,
      dueDate: ov.dueDate !== undefined ? ov.dueDate : parsed.dueDate,
      taskType: ov.taskType ?? parsed.taskType ?? "general",
      effortMinutes:
        ov.effortMinutes !== undefined ? ov.effortMinutes : parsed.effortMinutes,
      description: ov.description ?? "",
      recurrence: ov.recurrence !== undefined ? ov.recurrence : parsed.recurrence,
      sortOrder: ov.sortOrder,
    },
    now,
  );

  return { task, parsedTokens: parsed };
}

export function updateTask(
  db: SqlDb,
  id: number,
  input: UpdateTaskRequest,
  now: () => Date = () => new Date(),
): TaskRecord {
  const existingRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
  if (!existingRow) {
    throw new HttpDomainError(
      makeNotFoundError("Task not found", `No task exists with ID ${id}.`),
    );
  }

  const title =
    input.title !== undefined ? input.title.trim() : String(existingRow.title);
  if (!title) {
    throw new HttpDomainError(
      makeBadRequestError("Task title required", "Task title cannot be empty."),
    );
  }

  const status =
    input.status !== undefined
      ? assertEnum(input.status, TASK_STATUSES, "status")
      : (String(existingRow.status) as TaskStatus);
  const priority =
    input.priority !== undefined
      ? assertEnum(input.priority, TASK_PRIORITIES, "priority")
      : (String(existingRow.priority) as TaskPriority);
  const taskType =
    input.taskType !== undefined
      ? assertEnum(input.taskType, TASK_TYPES, "taskType")
      : (String(existingRow.task_type) as TaskType);

  let parentTaskId =
    existingRow.parent_task_id === null || existingRow.parent_task_id === undefined
      ? null
      : Number(existingRow.parent_task_id);
  if (input.parentTaskId !== undefined) {
    if (input.parentTaskId === null) {
      parentTaskId = null;
    } else {
      const nextParent = Number(input.parentTaskId);
      assertNoParentCycle(db, id, nextParent);
      parentTaskId = nextParent;
    }
  }

  let projectId =
    existingRow.project_id === null || existingRow.project_id === undefined
      ? null
      : Number(existingRow.project_id);
  const projectExplicitlyChanged = input.projectId !== undefined;
  if (projectExplicitlyChanged) {
    projectId = input.projectId === null ? null : Number(input.projectId);
    if (projectId !== null) assertProjectExists(db, projectId);
  }

  const doDate =
    input.doDate !== undefined
      ? normalizeOptionalDate(input.doDate, "doDate")
      : existingRow.do_date
        ? String(existingRow.do_date)
        : null;
  const dueDate =
    input.dueDate !== undefined
      ? normalizeOptionalDate(input.dueDate, "dueDate")
      : existingRow.due_date
        ? String(existingRow.due_date)
        : null;

  let effortMinutes: number | null =
    existingRow.effort_minutes === null || existingRow.effort_minutes === undefined
      ? null
      : Number(existingRow.effort_minutes);
  if (input.effortMinutes !== undefined) {
    if (input.effortMinutes === null) {
      effortMinutes = null;
    } else {
      const eff = Math.round(Number(input.effortMinutes));
      if (!Number.isFinite(eff) || eff <= 0) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid effort estimate",
            "Effort minutes must be a positive number.",
          ),
        );
      }
      effortMinutes = eff;
    }
  }

  const description =
    input.description !== undefined
      ? input.description
      : String(existingRow.description ?? "");

  let recurInterval =
    existingRow.recur_interval === null || existingRow.recur_interval === undefined
      ? null
      : Number(existingRow.recur_interval);
  let recurUnit = existingRow.recur_unit ? String(existingRow.recur_unit) : null;
  let recurDaysJson = String(existingRow.recur_days_json ?? "[]");

  if (input.recurrence !== undefined) {
    const rec = normalizeRecurrence(input.recurrence);
    recurInterval = rec.interval;
    recurUnit = rec.unit;
    recurDaysJson = rec.daysJson;
  }

  const sortOrder =
    input.sortOrder !== undefined
      ? Number(input.sortOrder)
      : Number(existingRow.sort_order ?? 0);

  const nowIso = now().toISOString();
  const prevStatus = String(existingRow.status);
  const completedAt =
    status === "done"
      ? existingRow.completed_at
        ? String(existingRow.completed_at)
        : nowIso
      : prevStatus === "done"
        ? null
        : existingRow.completed_at
          ? String(existingRow.completed_at)
          : null;

  withTransaction(db, () => {
    db.prepare(
      `UPDATE tasks
       SET title = ?, status = ?, priority = ?, project_id = ?, parent_task_id = ?,
           do_date = ?, due_date = ?, task_type = ?, effort_minutes = ?, description = ?,
           recur_interval = ?, recur_unit = ?, recur_days_json = ?, completed_at = ?,
           sort_order = ?, updated_at = ?
       WHERE id = ?`,
    ).run(
      title,
      status,
      priority,
      projectId,
      parentTaskId,
      doDate,
      dueDate,
      taskType,
      effortMinutes,
      description,
      recurInterval,
      recurUnit,
      recurDaysJson,
      completedAt,
      sortOrder,
      nowIso,
      id,
    );

    // Cascade project reassignment down to direct subtasks so inheritance stays consistent
    if (projectExplicitlyChanged) {
      db.prepare(
        "UPDATE tasks SET project_id = ?, updated_at = ? WHERE parent_task_id = ?",
      ).run(projectId, nowIso, id);
    }
  });

  return getTaskRecordOrThrow(db, id);
}

export function deleteTask(
  db: SqlDb,
  id: number,
): { deletedId: number } {
  const exists = db.prepare("SELECT id FROM tasks WHERE id = ?").get(id);
  if (!exists) {
    throw new HttpDomainError(
      makeNotFoundError("Task not found", `No task exists with ID ${id}.`),
    );
  }
  db.prepare("DELETE FROM tasks WHERE id = ?").run(id);
  return { deletedId: id };
}

function completeTaskCore(
  db: SqlDb,
  id: number,
  localToday: string,
  nowDate: Date,
  nowIso: string,
): CompleteTaskResponse {
  const task = getTaskRecordOrThrow(db, id);

  const restoreStatus = task.status;
  const restoreDoDate = task.doDate;
  const restoreDueDate = task.dueDate;
  const restoreCompletedAt = task.completedAt;

  const wasOverdue =
    task.dueDate !== null ? (task.dueDate < localToday ? 1 : 0) : null;

  const createdDateMs = Date.parse(task.createdAt);
  const cycleTimeDays = Number.isNaN(createdDateMs)
    ? null
    : Math.max(
        0,
        Math.round(((nowDate.getTime() - createdDateMs) / 86_400_000) * 10) / 10,
      );

  const compRes = db
    .prepare(
      `INSERT INTO task_completions (
         task_id, task_title_snapshot, completed_at, completed_date, due_date_snapshot,
         was_overdue, cycle_time_days, snapshot_project_id, snapshot_project_name,
         snapshot_priority, snapshot_task_type, snapshot_is_recurring, snapshot_is_subtask,
         prev_status, prev_do_date, prev_due_date, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      task.id,
      task.title,
      nowIso,
      localToday,
      task.dueDate,
      wasOverdue,
      cycleTimeDays,
      task.effectiveProjectId,
      task.projectName ?? "No Project",
      task.priority,
      task.taskType,
      task.isRecurring ? 1 : 0,
      task.parentTaskId !== null ? 1 : 0,
      restoreStatus,
      restoreDoDate,
      restoreDueDate,
      nowIso,
    );

  const completionId = Number(compRes.lastInsertRowid);

  if (task.isRecurring) {
    const nextDates = computeNextRecurringDates({
      doDate: task.doDate,
      dueDate: task.dueDate,
      completedDate: localToday,
      recurInterval: task.recurInterval,
      recurUnit: task.recurUnit,
      recurDays: task.recurDays,
    });
    if (nextDates) {
      db.prepare(
        `UPDATE tasks
         SET status = 'todo', do_date = ?, due_date = ?, completed_at = ?, updated_at = ?
         WHERE id = ?`,
      ).run(nextDates.nextDoDate, nextDates.nextDueDate, nowIso, nowIso, task.id);
    }
  } else {
    db.prepare(
      `UPDATE tasks
       SET status = 'done', completed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nowIso, nowIso, task.id);
  }

  const updatedTask = getTaskRecordOrThrow(db, task.id);
  const compRow = db
    .prepare("SELECT * FROM task_completions WHERE id = ?")
    .get(completionId)!;

  return {
    task: updatedTask,
    completion: mapCompletionRow(compRow),
    undoPayload: {
      completionId,
      restoreStatus,
      restoreDoDate,
      restoreDueDate,
      restoreCompletedAt,
    },
    undoToken: randomUuid(),
  };
}

export function completeTask(
  db: SqlDb,
  id: number,
  localTodayInput: string | undefined,
  now: () => Date = () => new Date(),
): CompleteTaskResponse {
  const localToday = resolveLocalToday(localTodayInput, now);
  const nowDate = now();
  const nowIso = nowDate.toISOString();

  return withTransaction(db, () =>
    completeTaskCore(db, id, localToday, nowDate, nowIso),
  );
}

export function uncompleteTask(
  db: SqlDb,
  id: number,
  input: UncompleteTaskRequest = {},
  now: () => Date = () => new Date(),
): UncompleteTaskResponse {
  const nowIso = now().toISOString();

  return withTransaction(db, () => {
    const existingRow = db.prepare("SELECT * FROM tasks WHERE id = ?").get(id);
    if (!existingRow) {
      throw new HttpDomainError(
        makeNotFoundError("Task not found", `No task exists with ID ${id}.`),
      );
    }

    let removedCompletionId: number | null = null;
    let deletedCompRow: Record<string, unknown> | undefined;
    if (input.completionId !== undefined && input.completionId !== null) {
      deletedCompRow = db
        .prepare(
          "SELECT id, prev_status, prev_do_date, prev_due_date FROM task_completions WHERE id = ? AND task_id = ?",
        )
        .get(Number(input.completionId), id);
      if (deletedCompRow) {
        db.prepare("DELETE FROM task_completions WHERE id = ? AND task_id = ?").run(
          Number(input.completionId),
          id,
        );
        removedCompletionId = Number(input.completionId);
      }
    } else {
      deletedCompRow = db
        .prepare(
          `SELECT id, prev_status, prev_do_date, prev_due_date FROM task_completions
           WHERE task_id = ?
           ORDER BY completed_at DESC, id DESC
           LIMIT 1`,
        )
        .get(id);
      if (deletedCompRow) {
        removedCompletionId = Number(deletedCompRow.id);
        db.prepare("DELETE FROM task_completions WHERE id = ?").run(removedCompletionId);
      }
    }

    const hasPersistedUndo = Boolean(
      deletedCompRow &&
        typeof deletedCompRow.prev_status === "string" &&
        deletedCompRow.prev_status.length > 0,
    );

    const restoreStatus: TaskStatus = input.restoreStatus
      ? assertEnum(input.restoreStatus, TASK_STATUSES, "restoreStatus")
      : hasPersistedUndo
        ? assertEnum(String(deletedCompRow!.prev_status), TASK_STATUSES, "prev_status")
        : "todo";
    const restoreDoDate =
      input.restoreDoDate !== undefined
        ? normalizeOptionalDate(input.restoreDoDate, "restoreDoDate")
        : hasPersistedUndo
          ? deletedCompRow!.prev_do_date
            ? String(deletedCompRow!.prev_do_date)
            : null
          : existingRow.do_date
            ? String(existingRow.do_date)
            : null;
    const restoreDueDate =
      input.restoreDueDate !== undefined
        ? normalizeOptionalDate(input.restoreDueDate, "restoreDueDate")
        : hasPersistedUndo
          ? deletedCompRow!.prev_due_date
            ? String(deletedCompRow!.prev_due_date)
            : null
          : existingRow.due_date
            ? String(existingRow.due_date)
            : null;

    let restoreCompletedAt: string | null = null;
    if (input.restoreCompletedAt !== undefined) {
      restoreCompletedAt = input.restoreCompletedAt;
    } else {
      const prevComp = db
        .prepare(
          `SELECT completed_at FROM task_completions
           WHERE task_id = ?
           ORDER BY completed_at DESC, id DESC
           LIMIT 1`,
        )
        .get(id);
      restoreCompletedAt = prevComp?.completed_at ? String(prevComp.completed_at) : null;
    }

    db.prepare(
      `UPDATE tasks
       SET status = ?, do_date = ?, due_date = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(restoreStatus, restoreDoDate, restoreDueDate, restoreCompletedAt, nowIso, id);

    return {
      task: getTaskRecordOrThrow(db, id),
      removedCompletionId,
    };
  });
}

export function rescheduleOverdueTasks(
  db: SqlDb,
  input: RescheduleOverdueRequest,
  now: () => Date = () => new Date(),
): RescheduleOverdueResponse {
  const localToday = resolveLocalToday(input.localToday, now);
  const targetDate = normalizeOptionalDate(input.targetDate, "targetDate") ?? localToday;
  const nowIso = now().toISOString();

  return withTransaction(db, () => {
    const overdueRows = db
      .prepare(
        `SELECT id FROM tasks
         WHERE status != 'done'
           AND (
             (do_date IS NOT NULL AND do_date < ?)
             OR (do_date IS NULL AND due_date IS NOT NULL AND due_date < ?)
           )`,
      )
      .all(localToday, localToday);

    const taskIds = overdueRows.map((r) => Number(r.id));
    if (taskIds.length === 0) {
      return { updatedCount: 0, taskIds: [] };
    }

    const placeholders = taskIds.map(() => "?").join(",");
    db.prepare(
      `UPDATE tasks
       SET do_date = ?, updated_at = ?
       WHERE id IN (${placeholders})`,
    ).run(targetDate, nowIso, ...taskIds);

    return { updatedCount: taskIds.length, taskIds };
  });
}

const TASK_BATCH_ACTIONS: readonly TaskBatchAction[] = [
  "complete",
  "reschedule",
  "set_project",
  "set_priority",
  "duplicate",
  "delete",
];

function cloneTaskRowAsOpen(
  db: SqlDb,
  row: Record<string, unknown>,
  parentTaskId: number | null,
  nowIso: string,
): number {
  const res = db
    .prepare(
      `INSERT INTO tasks (
         title, status, priority, project_id, parent_task_id, do_date, due_date,
         task_type, effort_minutes, description, recur_interval, recur_unit, recur_days_json,
         completed_at, import_batch_id, notion_page_id, sort_order, created_at, updated_at
       ) VALUES (?, 'todo', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`,
    )
    .run(
      String(row.title),
      String(row.priority),
      row.project_id === null || row.project_id === undefined
        ? null
        : Number(row.project_id),
      parentTaskId,
      row.do_date ? String(row.do_date) : null,
      row.due_date ? String(row.due_date) : null,
      String(row.task_type),
      row.effort_minutes === null || row.effort_minutes === undefined
        ? null
        : Number(row.effort_minutes),
      String(row.description ?? ""),
      row.recur_interval === null || row.recur_interval === undefined
        ? null
        : Number(row.recur_interval),
      row.recur_unit ? String(row.recur_unit) : null,
      String(row.recur_days_json ?? "[]"),
      Number(row.sort_order ?? 0),
      nowIso,
      nowIso,
    );
  return Number(res.lastInsertRowid);
}

/**
 * Phase 7 — Atomic task-only batch operations (`complete`, `reschedule`,
 * `set_project`, `set_priority`, `duplicate`, `delete`).
 * Works identically for `1` or `N >= 1` task IDs inside a single transaction.
 */
export function batchUpdateTasks(
  db: SqlDb,
  input: BatchTasksRequest,
  now: () => Date = () => new Date(),
): BatchTasksResponse {
  const action = assertEnum(input.action, TASK_BATCH_ACTIONS, "batch action");
  const rawIds = Array.isArray(input.taskIds) ? input.taskIds : [];
  const taskIds = Array.from(
    new Set(
      rawIds
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );
  if (taskIds.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "No tasks selected",
        "Select at least one task before applying a batch action.",
      ),
    );
  }

  const nowDate = now();
  const nowIso = nowDate.toISOString();
  const localToday = resolveLocalToday(input.localToday, now);
  const placeholders = taskIds.map(() => "?").join(",");

  return withTransaction(db, () => {
    const existingRows = db
      .prepare(`SELECT * FROM tasks WHERE id IN (${placeholders}) ORDER BY id ASC`)
      .all(...taskIds);

    if (existingRows.length === 0) {
      return { affectedCount: 0, taskIds: [] };
    }

    const existingIds = existingRows.map((r) => Number(r.id));
    const existingIdSet = new Set(existingIds);

    if (action === "complete") {
      // Complete subtasks before parents for tidy completion order
      const ordered = [...existingRows].sort((a, b) => {
        const aIsSub = a.parent_task_id !== null && a.parent_task_id !== undefined;
        const bIsSub = b.parent_task_id !== null && b.parent_task_id !== undefined;
        if (aIsSub !== bIsSub) return aIsSub ? -1 : 1;
        return Number(a.id) - Number(b.id);
      });
      const completedIds: number[] = [];
      for (const row of ordered) {
        if (String(row.status) === "done") continue;
        const id = Number(row.id);
        completeTaskCore(db, id, localToday, nowDate, nowIso);
        completedIds.push(id);
      }
      return { affectedCount: completedIds.length, taskIds: completedIds };
    }

    if (action === "reschedule") {
      const sets: string[] = [];
      const params: SqlInputValue[] = [];
      if (input.clearDoDate) {
        sets.push("do_date = NULL");
      } else if (input.doDate !== undefined) {
        const nextDo = normalizeOptionalDate(input.doDate, "doDate");
        sets.push("do_date = ?");
        params.push(nextDo);
      }
      if (input.clearDueDate) {
        sets.push("due_date = NULL");
      } else if (input.dueDate !== undefined) {
        const nextDue = normalizeOptionalDate(input.dueDate, "dueDate");
        sets.push("due_date = ?");
        params.push(nextDue);
      }
      if (sets.length === 0) {
        throw new HttpDomainError(
          makeBadRequestError(
            "No date specified",
            "Provide a Do date, Due date, or clear flag to reschedule.",
          ),
        );
      }
      sets.push("updated_at = ?");
      params.push(nowIso);
      const exPlaceholders = existingIds.map(() => "?").join(",");
      db.prepare(
        `UPDATE tasks SET ${sets.join(", ")} WHERE id IN (${exPlaceholders})`,
      ).run(...params, ...existingIds);
      return { affectedCount: existingIds.length, taskIds: existingIds };
    }

    if (action === "set_project") {
      const targetProjectId =
        input.projectId === undefined || input.projectId === null
          ? null
          : Number(input.projectId);
      if (targetProjectId !== null) assertProjectExists(db, targetProjectId);

      const updateStmt = db.prepare(
        "UPDATE tasks SET project_id = ?, updated_at = ? WHERE id = ?",
      );
      for (const row of existingRows) {
        const id = Number(row.id);
        const parentId =
          row.parent_task_id === null || row.parent_task_id === undefined
            ? null
            : Number(row.parent_task_id);
        // Preserve parent inheritance if both parent and child are moved together
        const nextProj =
          parentId !== null && existingIdSet.has(parentId)
            ? null
            : targetProjectId;
        updateStmt.run(nextProj, nowIso, id);
      }
      return { affectedCount: existingIds.length, taskIds: existingIds };
    }

    if (action === "set_priority") {
      const priority = assertEnum(input.priority, TASK_PRIORITIES, "priority");
      const exPlaceholders = existingIds.map(() => "?").join(",");
      db.prepare(
        `UPDATE tasks SET priority = ?, updated_at = ? WHERE id IN (${exPlaceholders})`,
      ).run(priority, nowIso, ...existingIds);
      return { affectedCount: existingIds.length, taskIds: existingIds };
    }

    if (action === "duplicate") {
      const topLevelRows = existingRows.filter(
        (r) => r.parent_task_id === null || r.parent_task_id === undefined,
      );
      const orphanSubtaskRows = existingRows.filter(
        (r) =>
          r.parent_task_id !== null &&
          r.parent_task_id !== undefined &&
          !existingIdSet.has(Number(r.parent_task_id)),
      );

      const createdTaskIds: number[] = [];
      const childQuery = db.prepare(
        "SELECT * FROM tasks WHERE parent_task_id = ? ORDER BY sort_order ASC, id ASC",
      );

      for (const parentRow of topLevelRows) {
        const oldParentId = Number(parentRow.id);
        const newParentId = cloneTaskRowAsOpen(db, parentRow, null, nowIso);
        createdTaskIds.push(newParentId);

        // Clone ALL child subtasks under the cloned parent (deduplicated even if selected)
        const children = childQuery.all(oldParentId);
        for (const childRow of children) {
          const newChildId = cloneTaskRowAsOpen(
            db,
            childRow,
            newParentId,
            nowIso,
          );
          createdTaskIds.push(newChildId);
        }
      }

      for (const subRow of orphanSubtaskRows) {
        const newSubId = cloneTaskRowAsOpen(
          db,
          subRow,
          Number(subRow.parent_task_id),
          nowIso,
        );
        createdTaskIds.push(newSubId);
      }

      return {
        affectedCount: createdTaskIds.length,
        taskIds: existingIds,
        createdTaskIds,
      };
    }

    // action === "delete"
    const topIds = existingRows
      .filter((r) => r.parent_task_id === null || r.parent_task_id === undefined)
      .map((r) => Number(r.id));
    const subIds = existingRows
      .filter((r) => r.parent_task_id !== null && r.parent_task_id !== undefined)
      .map((r) => Number(r.id));

    if (topIds.length > 0) {
      const topPh = topIds.map(() => "?").join(",");
      db.prepare(`DELETE FROM tasks WHERE id IN (${topPh})`).run(...topIds);
    }
    if (subIds.length > 0) {
      const subPh = subIds.map(() => "?").join(",");
      db.prepare(`DELETE FROM tasks WHERE id IN (${subPh})`).run(...subIds);
    }
    return { affectedCount: existingIds.length, taskIds: existingIds };
  });
}
