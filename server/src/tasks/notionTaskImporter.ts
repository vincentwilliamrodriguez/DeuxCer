/**
 * Phase 7 — Server-side One-Time Notion Ultimate Tasks 3.0 API Importer.
 *
 * Ports discovery, resilient pagination/retries, and 3-tier project/hierarchy
 * resolution from `Notion Testing`, strictly filtered to:
 *   - Active projects only (skips Done/Complete/Archived projects)
 *   - Open (non-Done) tasks & subtasks only (skips Done tasks, zero
 *     `task_completions` backfill, skips orphan subtasks of Done parents)
 *   - Insert-new-only idempotency on `notion_page_id` (skips existing rows so
 *     local DeuxCer edits are never overwritten)
 *   - `Do Date`/`Do` -> `do_date`, `Due`/`Due Date` -> `due_date`, copying
 *     `Due` into `do_date` when no separate `Do Date` exists
 *   - Copies native project page emoji icons (`page.icon.emoji`) and records a
 *     `task_import_batches` (`source = 'notion'`) row for 1-click Undo
 *   - NEVER persists or leaks the Notion integration token
 *
 * Strictly server-side (Express only) because Notion REST API blocks browser CORS.
 */

import { randomUuid } from "../../../shared/cryptoUtils.js";
import {
  HttpDomainError,
  makeBadRequestError,
} from "../../../shared/errors.js";
import { withTransaction, type SqlDb } from "../../../shared/sqlDb.js";
import {
  isValidIsoDate,
  normalizeRecurDays,
} from "../../../shared/taskRecurrence.js";
import type {
  ActionableError,
  NotionTaskImportPreview,
  NotionTaskImportRequest,
  NotionTaskImportResult,
  NotionTaskImportSampleProject,
  NotionTaskImportSampleTask,
  TaskImportBatchRecord,
  TaskPriority,
  TaskProjectStatus,
  TaskRecurUnit,
  TaskStatus,
} from "../../../shared/types.js";

const NOTION_API_VERSION = "2022-06-28";
const DEFAULT_NOTION_API_BASE_URL = "https://api.notion.com/v1";

const ULTIMATE_TASKS_TITLES = {
  ROOT_PAGE: "Ultimate Tasks 3.0",
  TASKS_DB: "Tasks [UT]",
  PROJECTS_DB: "Projects [UT]",
} as const;

const COMPLETE_STATUS_NAMES = new Set([
  "done",
  "completed",
  "complete",
  "accomplished",
  "archived",
]);

const INACTIVE_PROJECT_STATUSES = new Set([
  ...COMPLETE_STATUS_NAMES,
  "canceled",
  "cancelled",
]);

const CONTAINER_BLOCK_TYPES = new Set([
  "column_list",
  "column",
  "toggle",
  "callout",
  "synced_block",
  "quote",
  "bulleted_list_item",
  "numbered_list_item",
  "template",
]);

const SWATCH_COLORS = [
  "#10b981",
  "#38bdf8",
  "#84cc16",
  "#f59e0b",
  "#f472b6",
  "#c084fc",
  "#fb7185",
  "#94a3b8",
] as const;

const MAX_BFS_DEPTH = 4;
const MAX_BLOCK_REQUESTS = 40;
const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Minimal Notion API Types & Helpers
// ---------------------------------------------------------------------------

interface NotionRichTextItem {
  plain_text?: string;
  text?: { content?: string };
}

interface NotionUser {
  id: string;
  name?: string | null;
  bot?: {
    workspace_name?: string | null;
  };
}

interface NotionDatabase {
  object: "database";
  id: string;
  archived?: boolean;
  in_trash?: boolean;
  title?: NotionRichTextItem[];
  properties?: Record<
    string,
    {
      id?: string;
      name?: string;
      type?: string;
      relation?: { database_id?: string };
    }
  >;
}

interface NotionPropertyValue {
  id?: string;
  type: string;
  title?: NotionRichTextItem[];
  rich_text?: NotionRichTextItem[];
  status?: { name?: string; group?: string } | null;
  select?: { name?: string } | null;
  multi_select?: Array<{ name?: string }>;
  checkbox?: boolean;
  number?: number | null;
  date?: { start?: string | null; end?: string | null } | null;
  relation?: Array<{ id: string }>;
  rollup?: {
    type?: string;
    array?: NotionPropertyValue[];
  };
}

interface NotionPage {
  object: "page";
  id: string;
  url?: string;
  archived?: boolean;
  in_trash?: boolean;
  icon?: {
    type?: string;
    emoji?: string;
  } | null;
  properties?: Record<string, NotionPropertyValue>;
}

interface NotionBlock {
  object: "block";
  id: string;
  type: string;
  has_children?: boolean;
  archived?: boolean;
  in_trash?: boolean;
  child_page?: { title?: string };
  child_database?: { title?: string };
  link_to_page?: {
    type?: "page_id" | "database_id" | "comment_id";
    page_id?: string;
    database_id?: string;
  };
}

interface NotionListResponse<T> {
  results: T[];
  next_cursor: string | null;
  has_more: boolean;
}

export interface NotionImporterOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  now?: () => Date;
}

export function normalizeNotionId(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const stripped = trimmed.replace(/-/g, "").toLowerCase();
  const match = stripped.match(/([0-9a-f]{32})/);
  if (!match || !match[1]) return null;
  const h = match[1];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function redactToken(text: string, token: string): string {
  const clean = token.trim();
  if (!clean) return text;
  return text.split(clean).join("[REDACTED]");
}

function extractPlainText(items?: NotionRichTextItem[] | null): string {
  if (!Array.isArray(items) || items.length === 0) return "";
  return items
    .map((item) => item.plain_text ?? item.text?.content ?? "")
    .join("")
    .trim();
}

function isNotArchivedOrTrashed(item: {
  archived?: boolean;
  in_trash?: boolean;
}): boolean {
  return !item.archived && !item.in_trash;
}

function findProperty(
  properties: Record<string, NotionPropertyValue> | undefined,
  ...names: string[]
): NotionPropertyValue | undefined {
  if (!properties) return undefined;
  for (const name of names) {
    if (properties[name] !== undefined) return properties[name];
  }
  const lower = new Map<string, NotionPropertyValue>();
  for (const [k, v] of Object.entries(properties)) {
    lower.set(k.trim().toLowerCase(), v);
  }
  for (const name of names) {
    const match = lower.get(name.trim().toLowerCase());
    if (match !== undefined) return match;
  }
  return undefined;
}

function extractTitle(
  properties: Record<string, NotionPropertyValue> | undefined,
  fallback = "",
): string {
  if (!properties) return fallback;
  const preferred = findProperty(properties, "Name", "Task", "Title");
  if (preferred?.type === "title") {
    const txt = extractPlainText(preferred.title);
    if (txt) return txt;
  }
  for (const prop of Object.values(properties)) {
    if (prop?.type === "title") {
      const txt = extractPlainText(prop.title);
      if (txt) return txt;
    }
  }
  return fallback;
}

function extractDatabaseTitle(db: NotionDatabase): string {
  return extractPlainText(db.title) || "Untitled Database";
}

function findBestTitleMatch<T>(
  items: T[],
  getTitle: (item: T) => string,
  targetTitle: string,
): T | null {
  const lower = targetTitle.trim().toLowerCase();
  const exact = items.find((item) => getTitle(item).trim().toLowerCase() === lower);
  if (exact) return exact;
  return (
    items.find((item) => getTitle(item).trim().toLowerCase().includes(lower)) ??
    null
  );
}

function clampTzOffsetMinutes(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(-840, Math.min(840, Math.trunc(value)));
}

function toCalendarDate(
  isoOrDate: string | null | undefined,
  tzOffsetMinutes = 0,
): string | null {
  if (!isoOrDate) return null;
  const trimmed = isoOrDate.trim();
  if (!trimmed) return null;
  if (DATE_ONLY_REGEX.test(trimmed)) {
    return isValidIsoDate(trimmed) ? trimmed : null;
  }
  const utcMs = Date.parse(trimmed);
  if (!Number.isFinite(utcMs)) return null;
  const local = new Date(utcMs - clampTzOffsetMinutes(tzOffsetMinutes) * 60_000);
  const y = local.getUTCFullYear();
  const m = String(local.getUTCMonth() + 1).padStart(2, "0");
  const d = String(local.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 10_000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(dateMs - Date.now(), 10_000));
  }
  return null;
}

// ---------------------------------------------------------------------------
// Notion REST API Client (Token-Redacted)
// ---------------------------------------------------------------------------

class NotionApiClient {
  private readonly token: string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;

  constructor(token: string, opts: NotionImporterOptions = {}) {
    this.token = token.trim();
    this.baseUrl = (
      opts.baseUrl ??
      process.env.NOTION_API_BASE_URL ??
      DEFAULT_NOTION_API_BASE_URL
    ).replace(/\/+$/, "");
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 300;
  }

  private redact(text: string): string {
    return redactToken(text, this.token);
  }

  private mapHttpError(
    status: number,
    apiPath: string,
    rawBody: string,
  ): ActionableError {
    let parsedMessage = "";
    let parsedCode = "";
    try {
      const json = JSON.parse(rawBody) as { message?: string; code?: string };
      parsedMessage = json.message ?? "";
      parsedCode = json.code ?? "";
    } catch {
      parsedMessage = rawBody.slice(0, 300);
    }

    const details = this.redact(
      `HTTP ${status} on ${apiPath}${parsedCode ? ` (${parsedCode})` : ""}${parsedMessage ? `: ${parsedMessage}` : ""}`,
    );

    if (status === 401) {
      return {
        code: "INVALID_TOKEN",
        title: "Notion integration token was rejected",
        message:
          "Notion returned 401 Unauthorized. Check that your integration secret is valid and has not been revoked.",
        steps: [
          "Open https://www.notion.so/my-integrations and copy your Internal Integration Secret.",
          "Make sure it starts with ntn_ or secret_ with no extra spaces.",
        ],
        httpStatusHint: 401,
        details,
      };
    }

    if (status === 404 && apiPath.startsWith("/databases/")) {
      return {
        code: "DATABASE_NOT_FOUND",
        title: "Notion database was not found",
        message:
          "Notion returned 404 for the requested Tasks or Projects database ID.",
        steps: [
          'Verify your integration is connected to "Ultimate Tasks 3.0" (or directly to "Tasks [UT]") via "..." → Connections.',
          "Clear any manual Database ID overrides to use auto-discovery.",
        ],
        httpStatusHint: 404,
        details,
      };
    }

    if (status === 403 || status === 404) {
      return {
        code: "DOCUMENT_NOT_SHARED",
        title: "Notion page or database is not shared",
        message:
          "Your integration does not have access to the requested Notion page or database.",
        steps: [
          'Open "Ultimate Tasks 3.0" in Notion → "..." → Connections → select your integration.',
          'Ensure "Tasks [UT]" and "Projects [UT]" inherit access or share them directly.',
        ],
        httpStatusHint: status,
        details,
      };
    }

    if (status === 429) {
      return {
        code: "RATE_LIMITED",
        title: "Notion API rate limit exceeded",
        message:
          "Notion temporarily rate-limited requests after multiple retries.",
        steps: ["Wait a few seconds and try again."],
        httpStatusHint: 429,
        details,
      };
    }

    return {
      code: "NOTION_API_ERROR",
      title: "Notion API request failed",
      message: `Notion returned an unexpected HTTP ${status} response.`,
      steps: ["Retry in a moment or verify your Notion integration settings."],
      httpStatusHint: status >= 400 ? status : 502,
      details,
    };
  }

  private async request<T>(
    method: "GET" | "POST",
    apiPath: string,
    body?: unknown,
  ): Promise<T> {
    const url = `${this.baseUrl}${apiPath}`;
    let lastError: unknown;

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchImpl(url, {
          method,
          headers: {
            Authorization: `Bearer ${this.token}`,
            "Notion-Version": NOTION_API_VERSION,
            ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (res.ok) {
          return (await res.json()) as T;
        }

        const rawBody = await res.text().catch(() => "");
        if (
          (res.status === 429 ||
            res.status === 502 ||
            res.status === 503 ||
            res.status === 504) &&
          attempt < this.maxRetries
        ) {
          const retryAfter =
            res.status === 429
              ? parseRetryAfterMs(res.headers.get("retry-after"))
              : null;
          await sleep(
            retryAfter ??
              Math.min(this.retryBaseDelayMs * Math.pow(2, attempt), 10_000),
          );
          continue;
        }

        throw new HttpDomainError(this.mapHttpError(res.status, apiPath, rawBody));
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof HttpDomainError) throw err;
        lastError = err;
        if (attempt < this.maxRetries) {
          await sleep(
            Math.min(this.retryBaseDelayMs * Math.pow(2, attempt), 10_000),
          );
          continue;
        }
        const detail = err instanceof Error ? err.message : String(err);
        throw new HttpDomainError({
          code: "NETWORK_ERROR",
          title: "Unable to reach the Notion API",
          message: "A network error occurred while connecting to Notion.",
          steps: ["Check your internet connection and try again."],
          httpStatusHint: 503,
          details: this.redact(`${apiPath}: ${detail}`),
        });
      }
    }

    throw new HttpDomainError({
      code: "NETWORK_ERROR",
      title: "Unable to reach the Notion API",
      message: "The request to Notion failed after multiple retries.",
      steps: ["Check your internet connection and try again."],
      httpStatusHint: 503,
      details: this.redact(
        lastError instanceof Error ? lastError.message : String(lastError),
      ),
    });
  }

  getMe(): Promise<NotionUser> {
    return this.request<NotionUser>("GET", "/users/me");
  }

  getPage(pageId: string): Promise<NotionPage> {
    return this.request<NotionPage>("GET", `/pages/${encodeURIComponent(pageId)}`);
  }

  getDatabase(databaseId: string): Promise<NotionDatabase> {
    return this.request<NotionDatabase>(
      "GET",
      `/databases/${encodeURIComponent(databaseId)}`,
    );
  }

  async searchAll<T>(
    params: { query?: string; filter?: { property: "object"; value: "page" | "database" } },
    maxPages = 20,
  ): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const res = await this.request<NotionListResponse<T>>("POST", "/search", {
        ...params,
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      });
      out.push(...res.results);
      if (!res.has_more || !res.next_cursor) break;
      cursor = res.next_cursor;
    }
    return out;
  }

  async getAllBlockChildren(
    blockId: string,
    options: { maxRequests?: number; requestCounter?: { count: number } } = {},
  ): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = [];
    let cursor: string | undefined;
    const maxRequests = options.maxRequests ?? MAX_BLOCK_REQUESTS;
    while (true) {
      if (options.requestCounter && options.requestCounter.count >= maxRequests) {
        break;
      }
      if (options.requestCounter) options.requestCounter.count += 1;
      const qs = new URLSearchParams({ page_size: "100" });
      if (cursor) qs.set("start_cursor", cursor);
      const res = await this.request<NotionListResponse<NotionBlock>>(
        "GET",
        `/blocks/${encodeURIComponent(blockId)}/children?${qs.toString()}`,
      );
      blocks.push(...res.results);
      if (!res.has_more || !res.next_cursor) break;
      cursor = res.next_cursor;
    }
    return blocks;
  }

  async queryAllDatabasePages(databaseId: string, maxPages = 50): Promise<NotionPage[]> {
    const pages: NotionPage[] = [];
    let cursor: string | undefined;
    for (let i = 0; i < maxPages; i++) {
      const res = await this.request<NotionListResponse<NotionPage>>(
        "POST",
        `/databases/${encodeURIComponent(databaseId)}/query`,
        {
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
        },
      );
      pages.push(...res.results);
      if (!res.has_more || !res.next_cursor) break;
      cursor = res.next_cursor;
    }
    return pages;
  }
}

// ---------------------------------------------------------------------------
// Database Discovery (ported from Notion Testing)
// ---------------------------------------------------------------------------

interface DiscoveryResult {
  botName: string | null;
  workspaceName: string | null;
  rootPageTitle: string;
  tasksDatabase: NotionDatabase;
  tasksDatabaseTitle: string;
  projectsDatabase: NotionDatabase | null;
  projectsDatabaseTitle: string | null;
}

function getProjectRelationDatabaseId(tasksDb: NotionDatabase): string | null {
  const props = tasksDb.properties ?? {};
  const direct = props.Project;
  if (direct?.type === "relation" && direct.relation?.database_id) {
    return direct.relation.database_id;
  }
  for (const [key, prop] of Object.entries(props)) {
    if (
      key.trim().toLowerCase() === "project" &&
      prop?.type === "relation" &&
      prop.relation?.database_id
    ) {
      return prop.relation.database_id;
    }
  }
  return null;
}

async function discoverDatabasesUnderRootPage(
  client: NotionApiClient,
  rootPageId: string,
): Promise<Array<{ id: string; title: string }>> {
  const discovered: Array<{ id: string; title: string }> = [];
  const seenDbIds = new Set<string>();
  const visitedBlockIds = new Set<string>([rootPageId]);
  const requestCounter = { count: 0 };
  const queue: Array<{ id: string; depth: number }> = [
    { id: rootPageId, depth: 0 },
  ];

  while (queue.length > 0 && requestCounter.count < MAX_BLOCK_REQUESTS) {
    const current = queue.shift()!;
    const children = await client.getAllBlockChildren(current.id, {
      maxRequests: MAX_BLOCK_REQUESTS,
      requestCounter,
    });

    for (const block of children) {
      if (!isNotArchivedOrTrashed(block)) continue;
      if (block.type === "child_database") {
        if (!seenDbIds.has(block.id)) {
          seenDbIds.add(block.id);
          discovered.push({
            id: block.id,
            title: block.child_database?.title?.trim() ?? "",
          });
        }
        continue;
      }
      if (block.type === "link_to_page") {
        if (
          block.link_to_page?.type === "database_id" &&
          block.link_to_page.database_id &&
          !seenDbIds.has(block.link_to_page.database_id)
        ) {
          seenDbIds.add(block.link_to_page.database_id);
          discovered.push({ id: block.link_to_page.database_id, title: "" });
        } else if (
          block.link_to_page?.type === "page_id" &&
          block.link_to_page.page_id &&
          current.depth < MAX_BFS_DEPTH &&
          !visitedBlockIds.has(block.link_to_page.page_id)
        ) {
          visitedBlockIds.add(block.link_to_page.page_id);
          queue.push({ id: block.link_to_page.page_id, depth: current.depth + 1 });
        }
        continue;
      }
      if (
        (block.type === "child_page" ||
          (CONTAINER_BLOCK_TYPES.has(block.type) &&
            block.has_children !== false)) &&
        current.depth < MAX_BFS_DEPTH &&
        !visitedBlockIds.has(block.id)
      ) {
        visitedBlockIds.add(block.id);
        queue.push({ id: block.id, depth: current.depth + 1 });
      }
    }
  }

  return discovered;
}

async function resolveProjectsDatabase(
  client: NotionApiClient,
  tasksDatabase: NotionDatabase,
  configuredProjectsDbId: string | null,
  discoveredUnderRoot: Array<{ id: string; title: string }>,
): Promise<NotionDatabase | null> {
  if (configuredProjectsDbId) {
    try {
      return await client.getDatabase(configuredProjectsDbId);
    } catch {
      return null;
    }
  }
  const relationDbId = getProjectRelationDatabaseId(tasksDatabase);
  if (relationDbId) {
    try {
      return await client.getDatabase(relationDbId);
    } catch {
      // Optional if not shared
    }
  }
  const underRootMatch = findBestTitleMatch(
    discoveredUnderRoot,
    (d) => d.title,
    ULTIMATE_TASKS_TITLES.PROJECTS_DB,
  );
  if (underRootMatch) {
    try {
      return await client.getDatabase(underRootMatch.id);
    } catch {
      // Fall through
    }
  }
  try {
    const searchDbs = await client.searchAll<NotionDatabase>({
      query: ULTIMATE_TASKS_TITLES.PROJECTS_DB,
      filter: { property: "object", value: "database" },
    });
    const match = findBestTitleMatch(
      searchDbs.filter(isNotArchivedOrTrashed),
      extractDatabaseTitle,
      ULTIMATE_TASKS_TITLES.PROJECTS_DB,
    );
    if (match) return await client.getDatabase(match.id);
  } catch {
    // Projects DB is optional
  }
  return null;
}

async function discoverUltimateTasks(
  client: NotionApiClient,
  req: NotionTaskImportRequest,
): Promise<DiscoveryResult> {
  const configuredRootPageId = normalizeNotionId(req.rootPageId);
  const configuredTasksDbId = normalizeNotionId(req.tasksDatabaseId);
  const configuredProjectsDbId = normalizeNotionId(req.projectsDatabaseId);

  const me = await client.getMe();
  const botName = me.name ?? null;
  const workspaceName = me.bot?.workspace_name ?? null;

  if (configuredTasksDbId) {
    const tasksDatabase = await client.getDatabase(configuredTasksDbId);
    let rootPageTitle: string = ULTIMATE_TASKS_TITLES.ROOT_PAGE;
    if (configuredRootPageId) {
      try {
        const root = await client.getPage(configuredRootPageId);
        rootPageTitle =
          extractTitle(root.properties, ULTIMATE_TASKS_TITLES.ROOT_PAGE);
      } catch {
        // Optional metadata
      }
    }
    const projectsDatabase = await resolveProjectsDatabase(
      client,
      tasksDatabase,
      configuredProjectsDbId,
      [],
    );
    return {
      botName,
      workspaceName,
      rootPageTitle,
      tasksDatabase,
      tasksDatabaseTitle: extractDatabaseTitle(tasksDatabase),
      projectsDatabase,
      projectsDatabaseTitle: projectsDatabase
        ? extractDatabaseTitle(projectsDatabase)
        : null,
    };
  }

  let rootPageId: string | null = configuredRootPageId;
  let rootPageTitle: string = ULTIMATE_TASKS_TITLES.ROOT_PAGE;

  if (rootPageId) {
    const rootPage = await client.getPage(rootPageId);
    rootPageTitle = extractTitle(
      rootPage.properties,
      ULTIMATE_TASKS_TITLES.ROOT_PAGE,
    );
  } else {
    const pages = await client.searchAll<NotionPage>({
      query: ULTIMATE_TASKS_TITLES.ROOT_PAGE,
      filter: { property: "object", value: "page" },
    });
    const matched = findBestTitleMatch(
      pages.filter(isNotArchivedOrTrashed),
      (p) => extractTitle(p.properties, ""),
      ULTIMATE_TASKS_TITLES.ROOT_PAGE,
    );
    if (matched) {
      rootPageId = matched.id;
      rootPageTitle = extractTitle(
        matched.properties,
        ULTIMATE_TASKS_TITLES.ROOT_PAGE,
      );
    }
  }

  let discoveredUnderRoot: Array<{ id: string; title: string }> = [];
  let tasksDbSummary: { id: string; title: string } | null = null;

  if (rootPageId) {
    discoveredUnderRoot = await discoverDatabasesUnderRootPage(
      client,
      rootPageId,
    );
    for (const entry of discoveredUnderRoot) {
      if (!entry.title) {
        try {
          entry.title = extractDatabaseTitle(await client.getDatabase(entry.id));
        } catch {
          // Ignore inaccessible linked DB
        }
      }
    }
    tasksDbSummary = findBestTitleMatch(
      discoveredUnderRoot,
      (d) => d.title,
      ULTIMATE_TASKS_TITLES.TASKS_DB,
    );
  }

  let tasksDatabase: NotionDatabase | null = null;
  if (tasksDbSummary) {
    tasksDatabase = await client.getDatabase(tasksDbSummary.id);
  } else {
    const dbs = await client.searchAll<NotionDatabase>({
      query: ULTIMATE_TASKS_TITLES.TASKS_DB,
      filter: { property: "object", value: "database" },
    });
    const matchedDb = findBestTitleMatch(
      dbs.filter(isNotArchivedOrTrashed),
      extractDatabaseTitle,
      ULTIMATE_TASKS_TITLES.TASKS_DB,
    );
    if (matchedDb) tasksDatabase = await client.getDatabase(matchedDb.id);
  }

  if (!tasksDatabase) {
    throw new HttpDomainError({
      code: "DOCUMENT_NOT_SHARED",
      title: 'Could not find "Ultimate Tasks 3.0" or "Tasks [UT]"',
      message:
        'Your Notion integration connected successfully, but neither "Ultimate Tasks 3.0" nor "Tasks [UT]" is accessible.',
      steps: [
        'Open "Ultimate Tasks 3.0" in Notion → "..." → Connections → select your integration.',
        'Ensure "Tasks [UT]" and "Projects [UT]" are inside it or shared directly.',
      ],
      httpStatusHint: 404,
    });
  }

  const projectsDatabase = await resolveProjectsDatabase(
    client,
    tasksDatabase,
    configuredProjectsDbId,
    discoveredUnderRoot,
  );

  return {
    botName,
    workspaceName,
    rootPageTitle,
    tasksDatabase,
    tasksDatabaseTitle: extractDatabaseTitle(tasksDatabase),
    projectsDatabase,
    projectsDatabaseTitle: projectsDatabase
      ? extractDatabaseTitle(projectsDatabase)
      : null,
  };
}

// ---------------------------------------------------------------------------
// Parsing, Active/Open Filtering & Schema Mapping
// ---------------------------------------------------------------------------

interface ParsedProject {
  notionId: string;
  name: string;
  status: TaskProjectStatus;
  emoji: string;
}

interface ParsedTask {
  notionId: string;
  title: string;
  status: TaskStatus;
  priority: TaskPriority;
  resolvedProjectNotionId: string | null;
  resolvedProjectName: string;
  resolvedParentNotionId: string | null;
  doDate: string | null;
  dueDate: string | null;
  description: string;
  recurInterval: number | null;
  recurUnit: TaskRecurUnit | null;
  recurDaysJson: string;
}

interface AnalyzedWorkspace {
  discovery: DiscoveryResult;
  activeProjects: ParsedProject[];
  openTopLevelTasks: ParsedTask[];
  openSubtasks: ParsedTask[];
  skippedDoneTasks: number;
  skippedInactiveProjects: number;
  skippedOrphanSubtasks: number;
}

function checkTaskAccomplished(page: NotionPage): boolean {
  const statusProp = findProperty(page.properties, "Status");
  if (statusProp) {
    if (statusProp.type === "status" && statusProp.status?.name?.trim()) {
      const name = statusProp.status.name.trim().toLowerCase();
      const group = statusProp.status.group?.trim().toLowerCase();
      return group === "complete" || COMPLETE_STATUS_NAMES.has(name);
    }
    if (statusProp.type === "select" && statusProp.select?.name?.trim()) {
      return COMPLETE_STATUS_NAMES.has(statusProp.select.name.trim().toLowerCase());
    }
  }
  const doneCheckbox = findProperty(page.properties, "Done", "Completed");
  if (doneCheckbox?.type === "checkbox") {
    return doneCheckbox.checkbox === true;
  }
  return false;
}

function isProjectInactive(page: NotionPage): boolean {
  if (!isNotArchivedOrTrashed(page)) return true;
  const archivedProp = findProperty(page.properties, "Archived");
  if (archivedProp?.type === "checkbox" && archivedProp.checkbox === true) {
    return true;
  }
  const statusProp = findProperty(page.properties, "Status");
  if (statusProp?.type === "status" && statusProp.status?.name?.trim()) {
    const group = statusProp.status.group?.trim().toLowerCase();
    const name = statusProp.status.name.trim().toLowerCase();
    if (group === "complete" || INACTIVE_PROJECT_STATUSES.has(name)) return true;
  }
  if (statusProp?.type === "select" && statusProp.select?.name?.trim()) {
    const name = statusProp.select.name.trim().toLowerCase();
    if (INACTIVE_PROJECT_STATUSES.has(name)) return true;
  }
  return false;
}

function mapProjectStatus(page: NotionPage): TaskProjectStatus {
  const statusProp = findProperty(page.properties, "Status");
  const raw =
    statusProp?.type === "status"
      ? statusProp.status?.name
      : statusProp?.type === "select"
        ? statusProp.select?.name
        : "";
  const lower = (raw ?? "").trim().toLowerCase();
  if (
    lower.includes("plan") ||
    lower.includes("not started") ||
    lower === "to do" ||
    lower === "todo"
  ) {
    return "planned";
  }
  if (lower.includes("ongoing")) return "ongoing";
  if (lower.includes("hold") || lower.includes("pause") || lower.includes("wait")) {
    return "on_hold";
  }
  return "doing";
}

function mapTaskStatus(page: NotionPage): TaskStatus {
  const statusProp = findProperty(page.properties, "Status");
  const raw =
    statusProp?.type === "status"
      ? statusProp.status?.name
      : statusProp?.type === "select"
        ? statusProp.select?.name
        : "";
  const lower = (raw ?? "").trim().toLowerCase();
  if (lower.includes("doing") || lower.includes("in progress")) return "doing";
  if (lower.includes("wait") || lower.includes("block") || lower.includes("hold")) {
    return "waiting";
  }
  return "todo";
}

function mapTaskPriority(page: NotionPage): TaskPriority {
  const prop = findProperty(page.properties, "Priority");
  const raw =
    prop?.type === "status"
      ? prop.status?.name
      : prop?.type === "select"
        ? prop.select?.name
        : "";
  const lower = (raw ?? "").trim().toLowerCase();
  if (!lower) return "none";
  if (lower.includes("urgent") || lower.includes("critical") || lower === "p1") {
    return "urgent";
  }
  if (lower.includes("high") || lower === "p2") return "high";
  if (lower.includes("medium") || lower === "med" || lower === "p3") return "medium";
  if (lower.includes("low") || lower === "p4") return "low";
  return "none";
}

function mapRecurUnit(raw: string | null | undefined): TaskRecurUnit | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith("day") || lower === "daily") return "day";
  if (lower.startsWith("week") || lower === "weekly") return "week";
  if (lower.startsWith("month") || lower === "monthly") return "month";
  if (lower.startsWith("year") || lower === "yearly" || lower === "annual") {
    return "year";
  }
  return null;
}

function getRawParentNotionId(page: NotionPage): string | null {
  const prop = findProperty(page.properties, "Parent Task");
  if (prop?.type === "relation" && prop.relation?.length && prop.relation[0]?.id) {
    return normalizeNotionId(prop.relation[0].id) ?? prop.relation[0].id;
  }
  return null;
}

function extractProjectNotionIdFromPage(
  page: NotionPage,
  activeProjectById: Map<string, ParsedProject>,
  activeProjectIdByNameLower: Map<string, string>,
): string | null {
  // 1. Direct Project relation
  const projProp = findProperty(page.properties, "Project");
  if (projProp?.type === "relation" && projProp.relation?.length) {
    for (const rel of projProp.relation) {
      const nid = normalizeNotionId(rel.id) ?? rel.id;
      if (activeProjectById.has(nid)) return nid;
    }
  }
  // 2. Parent Project rollup
  const rollupProp = findProperty(page.properties, "Parent Project");
  if (rollupProp?.type === "rollup" && Array.isArray(rollupProp.rollup?.array)) {
    for (const item of rollupProp.rollup.array) {
      if (!item) continue;
      if (item.type === "relation" && item.relation?.length) {
        for (const rel of item.relation) {
          const nid = normalizeNotionId(rel.id) ?? rel.id;
          if (activeProjectById.has(nid)) return nid;
        }
      }
      if (item.type === "title") {
        const match = activeProjectIdByNameLower.get(
          extractPlainText(item.title).toLowerCase(),
        );
        if (match) return match;
      }
      if (item.type === "rich_text") {
        const match = activeProjectIdByNameLower.get(
          extractPlainText(item.rich_text).toLowerCase(),
        );
        if (match) return match;
      }
      if (item.type === "select" && item.select?.name?.trim()) {
        const match = activeProjectIdByNameLower.get(
          item.select.name.trim().toLowerCase(),
        );
        if (match) return match;
      }
    }
  }
  return null;
}

async function analyzeNotionWorkspace(
  req: NotionTaskImportRequest,
  opts: NotionImporterOptions = {},
): Promise<AnalyzedWorkspace> {
  const token = (req.token ?? "").trim();
  if (!token) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Notion token required",
        "Paste your Notion integration token before previewing or importing.",
      ),
    );
  }

  const client = new NotionApiClient(token, opts);
  const discovery = await discoverUltimateTasks(client, req);

  const [projectPages, taskPages] = await Promise.all([
    discovery.projectsDatabase
      ? client.queryAllDatabasePages(discovery.projectsDatabase.id)
      : Promise.resolve([]),
    client.queryAllDatabasePages(discovery.tasksDatabase.id),
  ]);

  // 1. Classify Projects (active only)
  const activeProjects: ParsedProject[] = [];
  const activeProjectById = new Map<string, ParsedProject>();
  const activeProjectIdByNameLower = new Map<string, string>();
  let skippedInactiveProjects = 0;

  for (const page of projectPages) {
    if (isProjectInactive(page)) {
      skippedInactiveProjects += 1;
      continue;
    }
    const notionId = normalizeNotionId(page.id) ?? page.id;
    if (activeProjectById.has(notionId)) continue;
    const name = extractTitle(page.properties, "Untitled Project");
    const emoji =
      page.icon?.type === "emoji" && typeof page.icon.emoji === "string"
        ? page.icon.emoji.trim()
        : "";
    const parsed: ParsedProject = {
      notionId,
      name,
      status: mapProjectStatus(page),
      emoji,
    };
    activeProjects.push(parsed);
    activeProjectById.set(notionId, parsed);
    if (name) activeProjectIdByNameLower.set(name.toLowerCase(), notionId);
  }

  // 2. Filter Tasks (open only, strictly honoring Status precedence)
  const openPageById = new Map<string, NotionPage>();
  let skippedDoneTasks = 0;

  for (const page of taskPages) {
    if (!isNotArchivedOrTrashed(page)) continue;
    if (checkTaskAccomplished(page)) {
      skippedDoneTasks += 1;
      continue;
    }
    const notionId = normalizeNotionId(page.id) ?? page.id;
    openPageById.set(notionId, page);
  }

  // 3. Resolve parent task hierarchy (skip orphans of Done/archived parents, flatten 2+ levels)
  const topLevelAncestorCache = new Map<string, string | null | "ORPHAN">();

  const resolveTopOpenAncestor = (notionId: string): string | null | "ORPHAN" => {
    const cached = topLevelAncestorCache.get(notionId);
    if (cached !== undefined) return cached;

    const visited = new Set<string>([notionId]);
    let currentId = notionId;
    let parentId = getRawParentNotionId(openPageById.get(currentId)!);

    if (!parentId) {
      topLevelAncestorCache.set(notionId, null);
      return null;
    }

    while (parentId) {
      if (!openPageById.has(parentId)) {
        // Parent is Done, archived, trashed, or missing -> orphan subtask
        topLevelAncestorCache.set(notionId, "ORPHAN");
        return "ORPHAN";
      }
      if (visited.has(parentId)) {
        // Cycle safety: treat as top-level
        topLevelAncestorCache.set(notionId, null);
        return null;
      }
      visited.add(parentId);
      currentId = parentId;
      parentId = getRawParentNotionId(openPageById.get(currentId)!);
    }

    topLevelAncestorCache.set(notionId, currentId);
    return currentId;
  };

  // 4. Resolve active project (3-tier: direct -> rollup -> parent inheritance)
  const projectCache = new Map<string, string | null>();
  const resolveProjectNotionId = (
    notionId: string,
    visited: Set<string>,
  ): string | null => {
    if (projectCache.has(notionId)) return projectCache.get(notionId)!;
    const page = openPageById.get(notionId);
    if (!page) return null;

    const directOrRollup = extractProjectNotionIdFromPage(
      page,
      activeProjectById,
      activeProjectIdByNameLower,
    );
    if (directOrRollup) {
      projectCache.set(notionId, directOrRollup);
      return directOrRollup;
    }

    const parentId = getRawParentNotionId(page);
    if (parentId && !visited.has(parentId) && openPageById.has(parentId)) {
      visited.add(parentId);
      const inherited = resolveProjectNotionId(parentId, visited);
      projectCache.set(notionId, inherited);
      return inherited;
    }

    projectCache.set(notionId, null);
    return null;
  };

  // 5. Parse open tasks & subtasks
  const openTopLevelTasks: ParsedTask[] = [];
  const openSubtasks: ParsedTask[] = [];
  let skippedOrphanSubtasks = 0;
  const tzOffset = clampTzOffsetMinutes(req.tzOffsetMinutes);

  for (const [notionId, page] of openPageById.entries()) {
    const ancestor = resolveTopOpenAncestor(notionId);
    if (ancestor === "ORPHAN") {
      skippedOrphanSubtasks += 1;
      continue;
    }

    const title = extractTitle(page.properties, "(Untitled task)");
    const resolvedProjectNotionId = resolveProjectNotionId(
      notionId,
      new Set([notionId]),
    );
    const resolvedProjectName = resolvedProjectNotionId
      ? activeProjectById.get(resolvedProjectNotionId)?.name ?? "No Project"
      : "No Project";

    // Date mapping: Do Date / Do -> doDate, Due / Due Date -> dueDate;
    // copy Due into doDate when no separate Do Date exists.
    const doProp = findProperty(page.properties, "Do Date", "Do");
    const dueProp = findProperty(page.properties, "Due", "Due Date");
    let doDate =
      doProp?.type === "date" ? toCalendarDate(doProp.date?.start, tzOffset) : null;
    const dueDate =
      dueProp?.type === "date"
        ? toCalendarDate(dueProp.date?.start, tzOffset)
        : null;
    if (dueDate && !doDate) {
      doDate = dueDate;
    }

    // Recurrence
    const recurIntervalProp = findProperty(page.properties, "Recur Interval");
    const rawInterval =
      recurIntervalProp?.type === "number" &&
      typeof recurIntervalProp.number === "number" &&
      Number.isFinite(recurIntervalProp.number) &&
      recurIntervalProp.number > 0
        ? Math.trunc(recurIntervalProp.number)
        : null;
    const recurUnitProp = findProperty(page.properties, "Recur Unit");
    let recurUnit =
      recurUnitProp?.type === "select"
        ? mapRecurUnit(recurUnitProp.select?.name)
        : null;
    const daysProp = findProperty(page.properties, "Days");
    const rawDays =
      daysProp?.type === "multi_select" && Array.isArray(daysProp.multi_select)
        ? daysProp.multi_select.map((d) => d.name ?? "").filter(Boolean)
        : [];
    const normalizedDays = normalizeRecurDays(rawDays);
    let recurInterval = rawInterval;
    if (normalizedDays.length > 0 && !recurUnit) {
      recurUnit = "week";
      if (!recurInterval) recurInterval = 1;
    } else if (recurUnit && !recurInterval) {
      recurInterval = 1;
    }

    const descProp = findProperty(page.properties, "Description", "Notes");
    const description =
      descProp?.type === "rich_text" ? extractPlainText(descProp.rich_text) : "";

    const parsed: ParsedTask = {
      notionId,
      title,
      status: mapTaskStatus(page),
      priority: mapTaskPriority(page),
      resolvedProjectNotionId,
      resolvedProjectName,
      resolvedParentNotionId: ancestor,
      doDate,
      dueDate,
      description,
      recurInterval: recurUnit ? recurInterval : null,
      recurUnit,
      recurDaysJson: JSON.stringify(normalizedDays),
    };

    if (ancestor) {
      openSubtasks.push(parsed);
    } else {
      openTopLevelTasks.push(parsed);
    }
  }

  return {
    discovery,
    activeProjects,
    openTopLevelTasks,
    openSubtasks,
    skippedDoneTasks,
    skippedInactiveProjects,
    skippedOrphanSubtasks,
  };
}

function loadExistingNotionMaps(db: SqlDb): {
  existingProjects: Map<string, number>;
  existingTasks: Map<string, number>;
} {
  const existingProjects = new Map<string, number>();
  const projRows = db
    .prepare(
      "SELECT id, notion_page_id FROM task_projects WHERE notion_page_id IS NOT NULL",
    )
    .all() as Array<{ id: number; notion_page_id: string }>;
  for (const r of projRows) {
    existingProjects.set(r.notion_page_id, Number(r.id));
  }

  const existingTasks = new Map<string, number>();
  const taskRows = db
    .prepare(
      "SELECT id, notion_page_id FROM tasks WHERE notion_page_id IS NOT NULL",
    )
    .all() as Array<{ id: number; notion_page_id: string }>;
  for (const r of taskRows) {
    existingTasks.set(r.notion_page_id, Number(r.id));
  }

  return { existingProjects, existingTasks };
}

function mapBatchRow(row: {
  id: string;
  source: string;
  label: string;
  raw_input_summary: string;
  created_task_ids_json: string;
  created_project_ids_json: string;
  status: string;
  created_at: string;
  undone_at: string | null;
}): TaskImportBatchRecord {
  const parseIds = (s: string): number[] => {
    try {
      const a = JSON.parse(s) as unknown;
      return Array.isArray(a)
        ? a.map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0)
        : [];
    } catch {
      return [];
    }
  };
  const createdTaskIds = parseIds(row.created_task_ids_json);
  const createdProjectIds = parseIds(row.created_project_ids_json);
  return {
    id: row.id,
    source: row.source === "notion" ? "notion" : "ai_relay",
    label: row.label,
    rawInputSummary: row.raw_input_summary,
    createdTaskIds,
    createdProjectIds,
    createdTaskCount: createdTaskIds.length,
    status: row.status === "undone" ? "undone" : "applied",
    createdAt: row.created_at,
    undoneAt: row.undone_at,
  };
}

// ---------------------------------------------------------------------------
// Public API: Preview & Apply
// ---------------------------------------------------------------------------

export async function previewNotionUltimateTasksImport(
  db: SqlDb,
  req: NotionTaskImportRequest,
  opts: NotionImporterOptions = {},
): Promise<NotionTaskImportPreview> {
  const analyzed = await analyzeNotionWorkspace(req, opts);
  const { existingProjects, existingTasks } = loadExistingNotionMaps(db);

  let activeProjectsNew = 0;
  let activeProjectsExisting = 0;
  const sampleProjects: NotionTaskImportSampleProject[] = [];

  for (const p of analyzed.activeProjects) {
    const exists = existingProjects.has(p.notionId);
    if (exists) activeProjectsExisting += 1;
    else activeProjectsNew += 1;
    if (sampleProjects.length < 8) {
      sampleProjects.push({
        name: p.name,
        emoji: p.emoji,
        status: p.status,
        alreadyImported: exists,
      });
    }
  }

  let openTasksNew = 0;
  let openTasksExisting = 0;
  const sampleTasks: NotionTaskImportSampleTask[] = [];

  for (const t of analyzed.openTopLevelTasks) {
    const exists = existingTasks.has(t.notionId);
    if (exists) openTasksExisting += 1;
    else openTasksNew += 1;
    if (sampleTasks.length < 8) {
      sampleTasks.push({
        title: t.title,
        projectName: t.resolvedProjectName,
        doDate: t.doDate,
        dueDate: t.dueDate,
        isSubtask: false,
        alreadyImported: exists,
      });
    }
  }

  let openSubtasksNew = 0;
  let openSubtasksExisting = 0;

  for (const s of analyzed.openSubtasks) {
    const exists = existingTasks.has(s.notionId);
    if (exists) openSubtasksExisting += 1;
    else openSubtasksNew += 1;
    if (sampleTasks.length < 10) {
      sampleTasks.push({
        title: s.title,
        projectName: s.resolvedProjectName,
        doDate: s.doDate,
        dueDate: s.dueDate,
        isSubtask: true,
        alreadyImported: exists,
      });
    }
  }

  return {
    workspaceName: analyzed.discovery.workspaceName,
    botName: analyzed.discovery.botName,
    rootPageTitle: analyzed.discovery.rootPageTitle,
    tasksDatabaseTitle: analyzed.discovery.tasksDatabaseTitle,
    projectsDatabaseTitle: analyzed.discovery.projectsDatabaseTitle,
    activeProjectsFound: analyzed.activeProjects.length,
    activeProjectsNew,
    activeProjectsExisting,
    openTasksFound: analyzed.openTopLevelTasks.length,
    openTasksNew,
    openTasksExisting,
    openSubtasksFound: analyzed.openSubtasks.length,
    openSubtasksNew,
    openSubtasksExisting,
    skippedDoneTasks: analyzed.skippedDoneTasks,
    skippedInactiveProjects: analyzed.skippedInactiveProjects,
    skippedOrphanSubtasks: analyzed.skippedOrphanSubtasks,
    sampleProjects,
    sampleTasks,
  };
}

export async function applyNotionUltimateTasksImport(
  db: SqlDb,
  req: NotionTaskImportRequest,
  opts: NotionImporterOptions = {},
): Promise<NotionTaskImportResult> {
  const analyzed = await analyzeNotionWorkspace(req, opts);
  const nowFn = opts.now ?? (() => new Date());

  return withTransaction(db, () => {
    const { existingProjects, existingTasks } = loadExistingNotionMaps(db);
    const projectIdMap = new Map<string, number>(existingProjects);
    const taskIdMap = new Map<string, number>(existingTasks);

    const newProjects = analyzed.activeProjects.filter(
      (p) => !existingProjects.has(p.notionId),
    );
    const newTopLevel = analyzed.openTopLevelTasks.filter(
      (t) => !existingTasks.has(t.notionId),
    );
    const newSubtasks = analyzed.openSubtasks.filter(
      (s) => !existingTasks.has(s.notionId),
    );

    const skippedExistingProjects =
      analyzed.activeProjects.length - newProjects.length;
    const skippedExistingTasks =
      analyzed.openTopLevelTasks.length -
      newTopLevel.length +
      (analyzed.openSubtasks.length - newSubtasks.length);

    if (
      newProjects.length === 0 &&
      newTopLevel.length === 0 &&
      newSubtasks.length === 0
    ) {
      return {
        batch: null,
        workspaceName: analyzed.discovery.workspaceName,
        projectsImported: 0,
        tasksImported: 0,
        subtasksImported: 0,
        skippedExistingProjects,
        skippedExistingTasks,
        skippedDoneTasks: analyzed.skippedDoneTasks,
        skippedInactiveProjects: analyzed.skippedInactiveProjects,
        skippedOrphanSubtasks: analyzed.skippedOrphanSubtasks,
      };
    }

    const batchId = randomUuid();
    const ts = nowFn().toISOString();
    const label = analyzed.discovery.workspaceName
      ? `Notion: ${analyzed.discovery.workspaceName}`
      : "Notion: Ultimate Tasks 3.0";

    // Insert batch row FIRST so tasks.import_batch_id FK always holds
    db.prepare(
      `
      INSERT INTO task_import_batches (
        id, source, label, raw_input_summary,
        created_task_ids_json, created_project_ids_json,
        status, created_at, undone_at
      ) VALUES (?, 'notion', ?, ?, '[]', '[]', 'applied', ?, NULL)
      `,
    ).run(
      batchId,
      label,
      `${newProjects.length} projects, ${newTopLevel.length} tasks, ${newSubtasks.length} subtasks`,
      ts,
    );

    const createdProjectIds: number[] = [];
    const insertProjStmt = db.prepare(
      `
      INSERT INTO task_projects (
        name, kind, term_id, status, code, color_hex, emoji,
        default_priority, notes, notion_page_id, sort_order, created_at, updated_at
      ) VALUES (?, 'project', NULL, ?, '', ?, ?, 'none', '', ?, ?, ?, ?)
      `,
    );

    newProjects.forEach((p, idx) => {
      const color = SWATCH_COLORS[idx % SWATCH_COLORS.length]!;
      const res = insertProjStmt.run(
        p.name,
        p.status,
        color,
        p.emoji,
        p.notionId,
        idx,
        ts,
        ts,
      );
      const id = Number(res.lastInsertRowid);
      createdProjectIds.push(id);
      projectIdMap.set(p.notionId, id);
    });

    const createdTaskIds: number[] = [];
    const insertTaskStmt = db.prepare(
      `
      INSERT INTO tasks (
        title, status, priority, project_id, parent_task_id,
        do_date, due_date, task_type, effort_minutes, description,
        recur_interval, recur_unit, recur_days_json,
        completed_at, import_batch_id, notion_page_id,
        sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'general', NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)
      `,
    );

    // Pass 1: Top-level open tasks
    newTopLevel.forEach((t, idx) => {
      const projectId = t.resolvedProjectNotionId
        ? projectIdMap.get(t.resolvedProjectNotionId) ?? null
        : null;
      const res = insertTaskStmt.run(
        t.title,
        t.status,
        t.priority,
        projectId,
        null,
        t.doDate,
        t.dueDate,
        t.description,
        t.recurInterval,
        t.recurUnit,
        t.recurDaysJson,
        batchId,
        t.notionId,
        idx,
        ts,
        ts,
      );
      const id = Number(res.lastInsertRowid);
      createdTaskIds.push(id);
      taskIdMap.set(t.notionId, id);
    });

    // Pass 2: Open subtasks linked to open ancestors
    let subtasksImported = 0;
    newSubtasks.forEach((s, idx) => {
      const parentId = s.resolvedParentNotionId
        ? taskIdMap.get(s.resolvedParentNotionId) ?? null
        : null;
      if (!parentId) return;
      const projectId = s.resolvedProjectNotionId
        ? projectIdMap.get(s.resolvedProjectNotionId) ?? null
        : null;
      const res = insertTaskStmt.run(
        s.title,
        s.status,
        s.priority,
        projectId,
        parentId,
        s.doDate,
        s.dueDate,
        s.description,
        s.recurInterval,
        s.recurUnit,
        s.recurDaysJson,
        batchId,
        s.notionId,
        idx,
        ts,
        ts,
      );
      const id = Number(res.lastInsertRowid);
      createdTaskIds.push(id);
      taskIdMap.set(s.notionId, id);
      subtasksImported += 1;
    });

    db.prepare(
      "UPDATE task_import_batches SET created_task_ids_json = ?, created_project_ids_json = ? WHERE id = ?",
    ).run(
      JSON.stringify(createdTaskIds),
      JSON.stringify(createdProjectIds),
      batchId,
    );

    const batchRow = db
      .prepare("SELECT * FROM task_import_batches WHERE id = ?")
      .get(batchId) as unknown as {
      id: string;
      source: string;
      label: string;
      raw_input_summary: string;
      created_task_ids_json: string;
      created_project_ids_json: string;
      status: string;
      created_at: string;
      undone_at: string | null;
    };

    return {
      batch: mapBatchRow(batchRow),
      workspaceName: analyzed.discovery.workspaceName,
      projectsImported: createdProjectIds.length,
      tasksImported: newTopLevel.length,
      subtasksImported,
      skippedExistingProjects,
      skippedExistingTasks,
      skippedDoneTasks: analyzed.skippedDoneTasks,
      skippedInactiveProjects: analyzed.skippedInactiveProjects,
      skippedOrphanSubtasks: analyzed.skippedOrphanSubtasks,
    };
  });
}
