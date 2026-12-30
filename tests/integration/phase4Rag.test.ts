import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { applyMigrations } from "../../server/src/db/schema.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import {
  attachEntityToBullet,
  createEntity,
} from "../../server/src/repositories/entitiesRepository.js";
import { createLifeEvent } from "../../server/src/repositories/eventsRepository.js";
import {
  createOrGetWikiPage,
  updateWikiPage,
} from "../../server/src/repositories/wikiRepository.js";
import { SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA } from "../../shared/constants.js";
import type {
  ApiResult,
  RagPlanResponse,
  RagPromptGenerateResponse,
  RagQueryPresetRecord,
  WikiPromptRelayGenerateResponse,
} from "../../shared/types.js";

const SAMPLE_RAG_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-10-14,21:00,bad,work | late_night,Energy: 2/7 points | Productivity: 3/7 points,Main Oct 14,"<div><b>Worries:</b><ul><li>Sleep debt and burnout are building up after back-to-back sprints.</li></ul><b>Probing thoughts/ideas:</b><ul><li>Need strict bedtime boundaries and a calmer rhythm with Elena.</li></ul></div>"',
  "2026-10-14,22:00,successful,journaling,,,30% meaningful",
  '2026-11-12,20:30,good,coding | coffee,Energy: 6/7 points | Productivity: 6/7 points,Main Nov 12,"<div><b>Accomplishments for today:</b><ol><li>Finished the Journal of October 14, 2026.</li><li>Benchmarked SQLite pipeline with Elena.</li></ol><b>Significant events today:</b><ul><li>Architecture sprint review session with Elena went smoothly.</li></ul></div>"',
  "2026-11-12,22:00,successful,journaling,,,75% meaningful",
  '2026-12-18,21:15,good,gym | walk,Energy: 6/7 points | Productivity: 5/7 points,Main Dec 18,"<div><b>Probing thoughts/ideas:</b><ul><li>My recovery routine completely reversed the exhaustion pattern (refer to the Journal of October 14, 2026).</li></ul><b>Significant events today:</b><ul><li>Post-gym walk with Elena celebrating the calmer pace.</li></ul></div>"',
  "2026-12-18,22:00,successful,journaling,,,80% meaningful",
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

describe("Phase 4 — Offline FTS5 RAG Prompt Generator & Migration 006 (integration)", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  let elenaEntityId: number;
  let elenaWikiPageId: number;
  let sprintEventId: number;
  let oct14BulletId: number;
  let dec18WalkBulletId: number;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-rag-int-"));

    appInstance = createApp({
      dbPath: path.join(tmpDir, "rag-int.db"),
      configPath: path.join(tmpDir, "config.json"),
      now: () => new Date("2026-12-25T12:00:00Z"),
    });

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

  it("applies migration 006 cleanly: drops rag_embeddings, removes rag_ollama_config & rag_embed jobs, preserves ner_extract jobs", () => {
    const db = initializeDatabase(":memory:");
    try {
      // Simulate a pre-006 DB that still has rag_embeddings, rag_ollama_config, rag_embed job, and ner_extract job
      db.exec(`
        CREATE TABLE rag_embeddings (id INTEGER PRIMARY KEY, target_type TEXT);
        INSERT INTO app_settings (key, value_json, updated_at)
        VALUES ('rag_ollama_config', '{"enabled":true}', '2026-12-01T00:00:00Z');
        INSERT INTO background_jobs (id, kind, status, progress, message, meta_json, created_at)
        VALUES ('j-rag', 'rag_embed', 'completed', 100, 'Done', '{}', '2026-12-01T00:00:00Z');
        INSERT INTO background_jobs (id, kind, status, progress, message, meta_json, created_at)
        VALUES ('j-ner', 'ner_extract', 'completed', 100, 'Done', '{}', '2026-12-01T00:00:00Z');
        DELETE FROM schema_migrations WHERE version = '${SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA}';
      `);

      const applied = applyMigrations(db);
      expect(applied).toContain(SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA);

      const tables = (
        db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(tables).not.toContain("rag_embeddings");
      expect(tables).toContain("rag_query_presets");

      const ollamaSetting = db
        .prepare("SELECT key FROM app_settings WHERE key = 'rag_ollama_config'")
        .get();
      expect(ollamaSetting).toBeUndefined();

      const remainingJobs = (
        db.prepare("SELECT id, kind FROM background_jobs").all() as Array<{
          id: string;
          kind: string;
        }>
      );
      expect(remainingJobs).toEqual([{ id: "j-ner", kind: "ner_extract" }]);
    } finally {
      db.close();
    }
  });

  it("plans deterministically and retrieves in pure FTS5 + Entities + Dates mode with 1-hop cross-refs", async () => {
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

    expect(planRes.body.data.plan.entityIds).toContain(elenaEntityId);
    expect(planRes.body.data.plan.wikiPageIds).toContain(elenaWikiPageId);
    expect(planRes.body.data.plan.keywords).toContain("burnout");
    expect(planRes.body.data.plan.dateRanges).toEqual([
      { from: "2026-12-01", to: "2026-12-31", label: "December 2026" },
    ]);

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
    expect(data.promptText.indexOf("## Personal Wiki Context")).toBeLessThan(
      data.promptText.indexOf("## Retrieved Journal Evidence"),
    );

    const crossRefs = data.evidenceItems.filter((it) =>
      it.matchReasons.includes("cross_ref"),
    );
    expect(
      crossRefs.some(
        (it) =>
          it.entryDate === "2026-10-14" &&
          it.crossRefNote === "Ref from 2026-12-18",
      ),
    ).toBe(true);
    expect(
      crossRefs.some(
        (it) =>
          it.entryDate === "2026-12-22" &&
          it.crossRefNote === "Ref to 2026-12-18",
      ),
    ).toBe(true);
    expect(
      data.evidenceItems.some((it) =>
        it.excerpt.includes("Finished the Journal of October 14"),
      ),
    ).toBe(false);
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

    const pinnedItem = data.evidenceItems.find((i) => i.entryDate === "2026-12-22");
    expect(pinnedItem).toBeDefined();
    expect(pinnedItem?.isPinnedDate).toBe(true);
    expect(pinnedItem?.isFullDayExpanded).toBe(true);

    expect(data.promptText.indexOf("## Personal Wiki Context")).toBeGreaterThan(
      data.promptText.indexOf("## Retrieved Journal Evidence"),
    );
  });

  it("extends Wiki Prompt Relay with extra keywords, excluded bullets, cross-refs, and evidence preview items", async () => {
    const relayRes = await apiJson<WikiPromptRelayGenerateResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaWikiPageId}/prompt-relay/generate`,
      {
        method: "POST",
        body: JSON.stringify({
          mode: "full",
          letAiDecide: true,
          includeAll: true,
          extraKeywords: ["burnout"],
          includeCrossRefs: true,
          excludedBulletIds: [dec18WalkBulletId],
        }),
      },
    );
    expect(relayRes.status).toBe(200);
    expect(relayRes.body.ok).toBe(true);
    if (!relayRes.body.ok) return;

    const data = relayRes.body.data;
    expect(data.excludedCount).toBe(1);
    expect(data.evidenceItems).toBeDefined();
    expect(
      data.evidenceItems!.some((it) => it.bulletId === oct14BulletId),
    ).toBe(true);
    expect(
      data.evidenceItems!.some((it) => it.bulletId === dec18WalkBulletId),
    ).toBe(false);
  });

  it("supports Saved Query Presets CRUD and Demo mode isolation while removed Ollama/embedding routes return 404", async () => {
    // Removed endpoints must return 404
    const removedOllama = await fetch(`${baseUrl}/api/deuxcer/rag/ollama-config`);
    expect(removedOllama.status).toBe(404);
    const removedEmbed = await fetch(`${baseUrl}/api/deuxcer/rag/embeddings/status`);
    expect(removedEmbed.status).toBe(404);

    // Presets CRUD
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

    // Demo mode works read-only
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
});
