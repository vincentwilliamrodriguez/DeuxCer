import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import { createDeterministicHashEmbeddingAdapter } from "../../server/src/rag/ragEmbeddings.js";
import {
  attachEntityToBullet,
  createEntity,
} from "../../server/src/repositories/entitiesRepository.js";
import { createLifeEvent } from "../../server/src/repositories/eventsRepository.js";
import {
  createOrGetWikiPage,
  updateWikiPage,
} from "../../server/src/repositories/wikiRepository.js";
import type {
  ApiResult,
  BackgroundJobRecord,
  RagEmbeddingsStatusResponse,
  RagOllamaConfig,
  RagOllamaExpandResponse,
  RagOllamaTestResponse,
  RagPlanResponse,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
} from "../../shared/types.js";

const SAMPLE_RAG_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  // Day 1: 2026-10-14 — foundational journal entry about sleep and burnout
  '2026-10-14,21:00,bad,work | late_night,Energy: 2/7 points | Productivity: 3/7 points,Main Oct 14,"<div><b>Worries:</b><ul><li>Sleep debt and burnout are building up after back-to-back sprints.</li></ul><b>Probing thoughts/ideas:</b><ul><li>Need strict bedtime boundaries and a calmer rhythm with Elena.</li></ul></div>"',
  "2026-10-14,22:00,successful,journaling,,,30% meaningful",
  // Day 2: 2026-11-12 — Autumn Sprint with Elena
  '2026-11-12,20:30,good,coding | coffee,Energy: 6/7 points | Productivity: 6/7 points,Main Nov 12,"<div><b>Accomplishments for today:</b><ol><li>Finished the Journal of October 14, 2026.</li><li>Benchmarked SQLite pipeline with Elena.</li></ol><b>Significant events today:</b><ul><li>Architecture sprint review session with Elena went smoothly.</li></ul></div>"',
  "2026-11-12,22:00,successful,journaling,,,75% meaningful",
  // Day 3: 2026-12-18 — outgoing cross-ref back to Oct 14, plus fresh note
  '2026-12-18,21:15,good,gym | walk,Energy: 6/7 points | Productivity: 5/7 points,Main Dec 18,"<div><b>Probing thoughts/ideas:</b><ul><li>My recovery routine completely reversed the exhaustion pattern (refer to the Journal of October 14, 2026).</li></ul><b>Significant events today:</b><ul><li>Post-gym walk with Elena celebrating the calmer pace.</li></ul></div>"',
  "2026-12-18,22:00,successful,journaling,,,80% meaningful",
  // Day 4: 2026-12-22 — incoming backlink pointing to Dec 18
  '2026-12-22,21:00,rad,gym | reading,Energy: 7/7 points | Productivity: 6/7 points,Main Dec 22,"<div><b>Probing thoughts/ideas:</b><ul><li>Still feeling grounded from the turning point described in the Journal of December 18, 2026.</li></ul></div>"',
  "2026-12-22,22:00,successful,journaling,,,90% meaningful",
].join("\n");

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

describe("Phase 4 — Glass-Box RAG Prompt Generator (integration)", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  let elenaEntityId: number;
  let elenaWikiPageId: number;
  let sprintEventId: number;
  let oct14BulletId: number;
  let dec18WalkBulletId: number;

  const mockOllamaFetch: typeof fetch = (async (input) => {
    const url = String(input);
    if (url.endsWith("/api/tags")) {
      return new Response(
        JSON.stringify({ models: [{ name: "llama3.2:latest" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url.endsWith("/api/generate")) {
      return new Response(
        JSON.stringify({
          response: JSON.stringify({
            keywords: ["exhaustion", "recovery"],
            wikiTitles: ["Elena"],
          }),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-rag-int-"));
    const deterministicAdapter = createDeterministicHashEmbeddingAdapter(128, "test-hash-128");

    appInstance = createApp({
      dbPath: path.join(tmpDir, "rag-int.db"),
      configPath: path.join(tmpDir, "config.json"),
      now: () => new Date("2026-12-25T12:00:00Z"),
      embeddingAdapter: deterministicAdapter,
      ollamaFetch: mockOllamaFetch,
    });

    // Seed journal data, entities, life event, and Wiki page
    ingestCsvText(appInstance.db, {
      csvText: SAMPLE_RAG_CSV,
      sourceType: "upload",
      sourceLabel: "rag-test.csv",
      now: () => new Date("2026-12-23T00:00:00Z"),
    });

    const elenaDetail = createEntity(
      appInstance.db,
      {
        canonicalName: "Elena",
        entityType: "PERSON",
        aliases: ["Ellie"],
        notes: "Architecture collaborator.",
      },
      () => new Date("2026-12-23T00:00:00Z"),
    );
    elenaEntityId = elenaDetail.entity.id;

    const bullets = appInstance.db
      .prepare(
        `SELECT bp.id, je.entry_date, bp.bullet_type, bp.text
         FROM bullet_points bp
         JOIN journal_entries je ON je.id = bp.journal_id
         ORDER BY je.entry_date ASC, bp.id ASC`,
      )
      .all() as Array<{
      id: number;
      entry_date: string;
      bullet_type: string;
      text: string;
    }>;

    oct14BulletId = bullets.find(
      (b) => b.entry_date === "2026-10-14" && b.bullet_type === "worry",
    )!.id;
    const nov12ElenaBullet = bullets.find(
      (b) => b.entry_date === "2026-11-12" && b.bullet_type === "event",
    )!.id;
    dec18WalkBulletId = bullets.find(
      (b) => b.entry_date === "2026-12-18" && b.bullet_type === "event",
    )!.id;

    // Attach older mention BEFORE wiki draft, and newer mention AFTER wiki draft
    attachEntityToBullet(
      appInstance.db,
      nov12ElenaBullet,
      { entityId: elenaEntityId },
      () => new Date("2026-11-13T00:00:00Z"),
    );

    const wiki = createOrGetWikiPage(
      appInstance.db,
      "entity",
      elenaEntityId,
      () => new Date("2026-12-01T00:00:00Z"),
    );
    elenaWikiPageId = wiki.page.id;
    updateWikiPage(
      appInstance.db,
      elenaWikiPageId,
      {
        bodyMd:
          "Elena is a close architecture collaborator who helped benchmark pipelines and maintain calmer work pacing.[2026-11-12]",
        customFacts: [{ label: "Role", value: "Collaborator" }],
        source: "prompt_relay",
        markDrafted: true,
        summary: "Draft before Dec 18",
      },
      () => new Date("2026-12-01T00:00:00Z"),
    );

    // Fresh post-wiki mention on Dec 18
    attachEntityToBullet(
      appInstance.db,
      dec18WalkBulletId,
      { entityId: elenaEntityId },
      () => new Date("2026-12-19T00:00:00Z"),
    );

    const sprint = createLifeEvent(
      appInstance.db,
      {
        title: "November Architecture Sprint",
        startDate: "2026-11-10",
        endDate: "2026-11-14",
        category: "project",
        summary: "Pipeline benchmark sprint.",
        bulletIds: [nov12ElenaBullet],
        entityIds: [elenaEntityId],
      },
      () => new Date("2026-11-15T00:00:00Z"),
    );
    sprintEventId = sprint.event.id;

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

  it("creates only Phase 4 tables (rag_embeddings, rag_query_presets) with zero chat thread tables", () => {
    const tables = (
      appInstance.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    expect(tables).toContain("rag_embeddings");
    expect(tables).toContain("rag_query_presets");
    expect(tables).not.toContain("rag_conversations");
    expect(tables).not.toContain("rag_messages");
  });

  it("plans deterministically and retrieves immediately in FTS5 mode before embeddings exist", async () => {
    const statusRes = await apiJson<RagEmbeddingsStatusResponse>(
      baseUrl,
      "/api/deuxcer/rag/embeddings/status",
    );
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.ok).toBe(true);
    if (statusRes.body.ok) {
      expect(statusRes.body.data.dayVectorsCount).toBe(0);
      expect(statusRes.body.data.totalDays).toBe(4);
      expect(statusRes.body.data.totalWikiPages).toBe(1);
    }

    const planRes = await apiJson<RagPlanResponse>(
      baseUrl,
      "/api/deuxcer/rag/plan",
      {
        method: "POST",
        body: JSON.stringify({
          question: "How did burnout and Ellie connect in December 2026?",
        }),
      },
    );
    expect(planRes.status).toBe(200);
    expect(planRes.body.ok).toBe(true);
    if (!planRes.body.ok) return;

    expect(planRes.body.data.embeddingsAvailable).toBe(false);
    expect(planRes.body.data.plan.entityIds).toContain(elenaEntityId);
    expect(planRes.body.data.plan.wikiPageIds).toContain(elenaWikiPageId);
    expect(planRes.body.data.plan.keywords).toContain("burnout");
    expect(planRes.body.data.plan.dateRanges).toEqual([
      { from: "2026-12-01", to: "2026-12-31", label: "December 2026" },
    ]);

    // Generate in FTS5 mode with 1-hop cross-refs + Stats Snapshot + Wiki-First Compression
    const genRes = await apiJson<RagPromptGenerateResponse>(
      baseUrl,
      "/api/deuxcer/rag/generate",
      {
        method: "POST",
        body: JSON.stringify({
          question: "How did my recovery in December 2026 connect to earlier burnout?",
          plan: {
            keywords: ["recovery"],
            entityIds: [elenaEntityId],
            lifeEventIds: [],
            wikiPageIds: [elenaWikiPageId],
            dateRanges: [{ from: "2026-12-18", to: "2026-12-18" }],
          },
          includeCrossRefs: true,
          includeStatsSnapshot: true,
          wikiFirstCompression: true,
        }),
      },
    );
    expect(genRes.status).toBe(200);
    expect(genRes.body.ok).toBe(true);
    if (!genRes.body.ok) return;

    const data = genRes.body.data;
    expect(data.retrievalMode).toBe("fts");
    expect(data.statsSnapshot).not.toBeNull();
    expect(data.promptText).toContain("## Stats Snapshot");
    expect(data.promptText).toContain("## Personal Wiki Context");
    // Wiki-First Compression puts Wiki context BEFORE Retrieved Journal Evidence
    expect(data.promptText.indexOf("## Personal Wiki Context")).toBeLessThan(
      data.promptText.indexOf("## Retrieved Journal Evidence"),
    );

    // 1-hop outgoing cross-ref from 2026-12-18 -> 2026-10-14 AND incoming backlink from 2026-12-22 -> 2026-12-18
    const crossRefs = data.evidenceItems.filter((it) =>
      it.matchReasons.includes("cross_ref"),
    );
    expect(crossRefs.some((it) => it.entryDate === "2026-10-14" && it.crossRefNote === "Ref from 2026-12-18")).toBe(true);
    expect(crossRefs.some((it) => it.entryDate === "2026-12-22" && it.crossRefNote === "Ref to 2026-12-18")).toBe(true);
    // Accomplishment backlog note ("Finished the Journal of October 14, 2026.") must NOT be treated as a narrative backlink
    expect(
      data.evidenceItems.some((it) =>
        it.excerpt.includes("Finished the Journal of October 14"),
      ),
    ).toBe(false);

    // Post-wiki entity bullet on Dec 18 (authentic occurrence_count = 1) must NOT emit fabricated `3×`
    const dec18Line = data.promptText
      .split("\n")
      .find((line) => line.includes("Post-gym walk with Elena"));
    expect(dec18Line).toBeDefined();
    expect(dec18Line).not.toContain("3×");
  });

  it("honors includeCrossRefs=false, includeStatsSnapshot=false, wikiFirstCompression=false, excludedBulletIds, and pinnedDates", async () => {
    const res = await apiJson<RagPromptGenerateResponse>(
      baseUrl,
      "/api/deuxcer/rag/generate",
      {
        method: "POST",
        body: JSON.stringify({
          question: "Check excluded and pinned behavior",
          plan: {
            keywords: ["burnout", "recovery"],
            entityIds: [],
            lifeEventIds: [sprintEventId],
            wikiPageIds: [elenaWikiPageId],
            dateRanges: [],
          },
          includeCrossRefs: false,
          includeStatsSnapshot: false,
          wikiFirstCompression: false,
          excludedBulletIds: [oct14BulletId],
          pinnedDates: ["2026-12-22"],
          excerptMode: "focused",
          fullDayLimit: 0,
        }),
      },
    );
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    if (!res.body.ok) return;

    const data = res.body.data;
    expect(data.statsSnapshot).toBeNull();
    expect(data.promptText).not.toContain("## Stats Snapshot");
    expect(data.crossRefBulletsCount).toBe(0);
    expect(data.excludedCount).toBeGreaterThanOrEqual(1);
    expect(data.evidenceItems.some((i) => i.bulletId === oct14BulletId)).toBe(false);

    // Pinned date 2026-12-22 must be included and marked pinned + full day expanded
    const pinnedItem = data.evidenceItems.find((i) => i.entryDate === "2026-12-22");
    expect(pinnedItem).toBeDefined();
    expect(pinnedItem?.isPinnedDate).toBe(true);
    expect(pinnedItem?.isFullDayExpanded).toBe(true);

    // With wikiFirstCompression=false, Wiki context renders after journal evidence
    expect(data.promptText.indexOf("## Personal Wiki Context")).toBeGreaterThan(
      data.promptText.indexOf("## Retrieved Journal Evidence"),
    );
  });

  it("indexes day + Wiki embeddings incrementally via background_jobs and upgrades retrieval to hybrid RRF", async () => {
    // 1. Trigger initial rag_embed job
    const startRes = await apiJson<BackgroundJobRecord>(
      baseUrl,
      "/api/deuxcer/rag/embeddings/index",
      {
        method: "POST",
        body: JSON.stringify({ scope: "new_only", engine: "deterministic" }),
      },
    );
    expect(startRes.status).toBe(202);
    expect(startRes.body.ok).toBe(true);
    if (!startRes.body.ok) return;
    const jobId = startRes.body.data.id;

    // Poll until completed
    let finalJob: BackgroundJobRecord | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const poll = await apiJson<BackgroundJobRecord>(
        baseUrl,
        `/api/deuxcer/jobs/${jobId}`,
      );
      if (poll.body.ok && poll.body.data.status !== "queued" && poll.body.data.status !== "running") {
        finalJob = poll.body.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }

    expect(finalJob?.status).toBe("completed");
    expect(finalJob?.meta.daysIndexed).toBe(4);
    expect(finalJob?.meta.wikiPagesIndexed).toBe(1);

    // 2. Second incremental run skips all unchanged documents
    const secondStart = await apiJson<BackgroundJobRecord>(
      baseUrl,
      "/api/deuxcer/rag/embeddings/index",
      {
        method: "POST",
        body: JSON.stringify({ scope: "new_only", engine: "deterministic" }),
      },
    );
    expect(secondStart.status).toBe(202);
    if (!secondStart.body.ok) return;

    let secondJob: BackgroundJobRecord | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const poll = await apiJson<BackgroundJobRecord>(
        baseUrl,
        `/api/deuxcer/jobs/${secondStart.body.data.id}`,
      );
      if (poll.body.ok && poll.body.data.status !== "queued" && poll.body.data.status !== "running") {
        secondJob = poll.body.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    expect(secondJob?.status).toBe("completed");
    expect(secondJob?.meta.daysIndexed).toBe(0);
    expect(secondJob?.meta.daysSkipped).toBe(4);
    expect(secondJob?.meta.wikiPagesSkipped).toBe(1);

    // 3. Embeddings status reflects indexed counts
    const statusRes = await apiJson<RagEmbeddingsStatusResponse>(
      baseUrl,
      "/api/deuxcer/rag/embeddings/status",
    );
    expect(statusRes.body.ok).toBe(true);
    if (statusRes.body.ok) {
      expect(statusRes.body.data.dayVectorsCount).toBe(4);
      expect(statusRes.body.data.wikiVectorsCount).toBe(1);
      expect(statusRes.body.data.lastIndexedAt).not.toBeNull();
    }

    // 4. Unnamed topical question suggests Elena's Wiki page via semantic similarity
    const planRes = await apiJson<RagPlanResponse>(
      baseUrl,
      "/api/deuxcer/rag/plan",
      {
        method: "POST",
        body: JSON.stringify({
          question: "Who helped benchmark architecture pipelines and calmer work pacing?",
        }),
      },
    );
    expect(planRes.body.ok).toBe(true);
    if (planRes.body.ok) {
      expect(planRes.body.data.embeddingsAvailable).toBe(true);
      expect(
        planRes.body.data.suggestedWikiPages.some((w) => w.id === elenaWikiPageId),
      ).toBe(true);
    }

    // 5. Generation upgrades seamlessly to Hybrid RRF with semantic match badges
    const genRes = await apiJson<RagPromptGenerateResponse>(
      baseUrl,
      "/api/deuxcer/rag/generate",
      {
        method: "POST",
        body: JSON.stringify({
          question: "sleep debt burnout exhaustion bedtime",
          plan: {
            keywords: ["burnout"],
            entityIds: [],
            lifeEventIds: [],
            wikiPageIds: [],
            dateRanges: [],
          },
          includeCrossRefs: false,
          includeStatsSnapshot: true,
        }),
      },
    );
    expect(genRes.body.ok).toBe(true);
    if (genRes.body.ok) {
      expect(genRes.body.data.retrievalMode).toBe("hybrid");
      expect(
        genRes.body.data.evidenceItems.some((it) =>
          it.matchReasons.includes("semantic"),
        ),
      ).toBe(true);
    }
  });

  it("supports Saved Query Presets CRUD, Optional Ollama config/expand, and Demo mode isolation", async () => {
    // 1. Presets CRUD
    const createRes = await apiJson<RagQueryPresetRecord>(
      baseUrl,
      "/api/deuxcer/rag/presets",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Burnout Check",
          question: "Why did burnout spike?",
          plan: {
            keywords: ["burnout", "sleep"],
            entityIds: [],
            lifeEventIds: [],
            wikiPageIds: [],
            dateRanges: [],
          },
          options: { includeStatsSnapshot: true, maxBullets: 25 },
        }),
      },
    );
    expect(createRes.status).toBe(201);
    expect(createRes.body.ok).toBe(true);
    if (!createRes.body.ok) return;
    const presetId = createRes.body.data.id;

    const listRes = await apiJson<{ presets: RagQueryPresetRecord[] }>(
      baseUrl,
      "/api/deuxcer/rag/presets",
    );
    expect(listRes.body.ok).toBe(true);
    if (listRes.body.ok) {
      expect(listRes.body.data.presets.some((p) => p.id === presetId)).toBe(true);
    }

    const updateRes = await apiJson<RagQueryPresetRecord>(
      baseUrl,
      `/api/deuxcer/rag/presets/${presetId}`,
      {
        method: "PUT",
        body: JSON.stringify({ name: "Burnout & Sleep Check" }),
      },
    );
    expect(updateRes.body.ok).toBe(true);
    if (updateRes.body.ok) {
      expect(updateRes.body.data.name).toBe("Burnout & Sleep Check");
    }

    const delRes = await apiJson<{ deletedId: number }>(
      baseUrl,
      `/api/deuxcer/rag/presets/${presetId}`,
      { method: "DELETE" },
    );
    expect(delRes.body.ok).toBe(true);

    // 2. Optional Local Ollama config persistence, test, and expand
    const badUrlRes = await apiJson<RagOllamaConfig>(
      baseUrl,
      "/api/deuxcer/rag/ollama-config",
      {
        method: "PUT",
        body: JSON.stringify({ baseUrl: "not-a-url", enabled: true }),
      },
    );
    expect(badUrlRes.status).toBe(400);

    const saveCfg = await apiJson<RagOllamaConfig>(
      baseUrl,
      "/api/deuxcer/rag/ollama-config",
      {
        method: "PUT",
        body: JSON.stringify({
          baseUrl: "http://127.0.0.1:11434",
          model: "llama3.2",
          enabled: true,
        }),
      },
    );
    expect(saveCfg.status).toBe(200);
    expect(saveCfg.body.ok).toBe(true);

    const testCfg = await apiJson<RagOllamaTestResponse>(
      baseUrl,
      "/api/deuxcer/rag/ollama-config/test",
      {
        method: "POST",
        body: JSON.stringify({ baseUrl: "http://127.0.0.1:11434", model: "llama3.2" }),
      },
    );
    expect(testCfg.body.ok).toBe(true);
    if (testCfg.body.ok) {
      expect(testCfg.body.data.ok).toBe(true);
      expect(testCfg.body.data.availableModels).toContain("llama3.2:latest");
    }

    const expandRes = await apiJson<RagOllamaExpandResponse>(
      baseUrl,
      "/api/deuxcer/rag/plan/ollama-expand",
      {
        method: "POST",
        body: JSON.stringify({
          question: "Why did burnout happen?",
          currentPlan: {
            keywords: ["burnout"],
            entityIds: [],
            lifeEventIds: [],
            wikiPageIds: [],
            dateRanges: [],
          },
        }),
      },
    );
    expect(expandRes.status).toBe(200);
    expect(expandRes.body.ok).toBe(true);
    if (expandRes.body.ok) {
      expect(expandRes.body.data.suggestedKeywords).toEqual(["exhaustion", "recovery"]);
      expect(expandRes.body.data.suggestedWikiPageIds).toEqual([elenaWikiPageId]);
    }

    // 3. Demo mode works read-only (seeded presets + plan + generate allowed, mutations blocked)
    const demoPresets = await apiJson<{ presets: RagQueryPresetRecord[] }>(
      baseUrl,
      "/api/deuxcer/rag/presets?mode=demo",
    );
    expect(demoPresets.status).toBe(200);
    expect(demoPresets.body.ok).toBe(true);
    if (demoPresets.body.ok) {
      expect(demoPresets.body.data.presets.length).toBeGreaterThanOrEqual(2);
    }

    const demoMutation = await apiJson<RagQueryPresetRecord>(
      baseUrl,
      "/api/deuxcer/rag/presets?mode=demo",
      {
        method: "POST",
        body: JSON.stringify({
          name: "Should fail",
          question: "Test",
          plan: {
            keywords: [],
            entityIds: [],
            lifeEventIds: [],
            wikiPageIds: [],
            dateRanges: [],
          },
        }),
      },
    );
    expect(demoMutation.status).toBe(400);
  });

  it("auto-enqueues incremental rag_embed on subsequent CSV uploads once embeddings exist and isolates model status counts", async () => {
    // 1. Insert a stale row from a different model_name and confirm status only counts active model vectors
    appInstance.db
      .prepare(
        `INSERT INTO rag_embeddings (target_type, target_key, content_hash, model_name, dimensions, vector_blob, updated_at)
         VALUES ('day', '2020-01-01', 'stale', 'old-model-v0', 128, zeroblob(512), '2025-01-01T00:00:00Z')`,
      )
      .run();

    const statusBefore = await apiJson<RagEmbeddingsStatusResponse>(
      baseUrl,
      "/api/deuxcer/rag/embeddings/status",
    );
    expect(statusBefore.body.ok).toBe(true);
    if (statusBefore.body.ok) {
      expect(statusBefore.body.data.modelName).toBe("test-hash-128");
      expect(statusBefore.body.data.dayVectorsCount).toBe(4);
    }

    // 2. Upload a 5th journal day -> triggers automatic incremental rag_embed in background
    const newDayCsv = [
      "full_date,time,mood,activities,scales,note_title,note",
      '2026-12-24,20:00,good,reading | walk,Energy: 6/7 points,Main Dec 24,"<div><b>Probing thoughts/ideas:</b><ul><li>Calm holiday eve walk planning next year goals.</li></ul></div>"',
    ].join("\n");

    const uploadRes = await apiJson<{ rowsAdded: number }>(
      baseUrl,
      "/api/deuxcer/imports/upload",
      {
        method: "POST",
        body: JSON.stringify({ filename: "dec24.csv", csvText: newDayCsv }),
      },
    );
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.ok).toBe(true);

    // Wait for the background incremental rag_embed job to index the new 5th day (and prune orphan)
    let updatedStatus: RagEmbeddingsStatusResponse | null = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const poll = await apiJson<RagEmbeddingsStatusResponse>(
        baseUrl,
        "/api/deuxcer/rag/embeddings/status",
      );
      if (poll.body.ok && poll.body.data.dayVectorsCount === 5 && !poll.body.data.activeJob) {
        updatedStatus = poll.body.data;
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }

    expect(updatedStatus).not.toBeNull();
    expect(updatedStatus?.dayVectorsCount).toBe(5);
    expect(updatedStatus?.totalDays).toBe(5);
  });
});
