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
} from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import {
  createHeuristicNerAdapter,
  runNerExtraction,
} from "../../server/src/entities/nerExtractor.js";
import {
  SCHEMA_VERSION_PHASE1,
  SCHEMA_VERSION_PHASE1_WORD_COUNT,
  SCHEMA_VERSION_PHASE2,
  SCHEMA_VERSION_PHASE2_NER_SCANNED,
} from "../../shared/constants.js";
import type {
  ApiResult,
  BackgroundJobRecord,
  CleanupBatchRecord,
  CleanupBatchUndoResponse,
  CleanupRelayApplyResponse,
  CleanupRelayBatchResponse,
  CleanupRelayPreviewResponse,
  DailyEventsStreamResponse,
  DashboardResponse,
  DayDetailResponse,
  EntityDetailResponse,
  EntityDirectoryResponse,
  LifeEventDetailResponse,
} from "../../shared/types.js";

const SAMPLE_PHASE2_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-01,21:00,meh,reading,Energy: 4/7 points | Productivity: 4/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>Reviewed notes with Elena.</li></ol><b>Significant events today:</b><ul><li>Coffee at Cedar Street Roasters with Jordan.</li></ul></div>"',
  '2026-12-01,22:00,successful,reading,,,40% meaningful',
  '2026-12-05,21:00,bad,work stress,Energy: 3/7 points | Productivity: 3/7 points,Main,"<div><b>Significant events today:</b><ul><li>Late call about CNB budget.</li></ul></div>"',
  '2026-12-08,21:00,rad,exercise | socializing,Energy: 7/7 points | Productivity: 6/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>Trained at Northside Athletics with Elena R.</li></ol><b>Significant events today:</b><ul><li>Attended Robotics Meetup with Jordan and Priya.</li></ul></div>"',
  '2026-12-08,22:00,successful,socializing,,,90% meaningful',
  '2026-12-09,21:00,good,exercise,Energy: 6/7 points | Productivity: 6/7 points,Main,"<div><b>Significant events today:</b><ul><li>Walked through Harbor Park with Elena.</li></ul></div>"',
  '2026-12-09,22:00,successful,exercise,,,80% meaningful',
  '2026-12-12,21:00,good,reading,Energy: 5/7 points | Productivity: 5/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>Called Marcus in Portland.</li></ol></div>"',
  '2026-12-12,22:00,successful,reading,,,65% meaningful',
].join("\n");

const FOLLOWUP_SYNC_CSV = [
  SAMPLE_PHASE2_CSV,
  '2026-12-15,21:00,good,socializing,Energy: 6/7 points,Main,"<div><b>Significant events today:</b><ul><li>Met Nadia at Harbor Park for lunch.</li></ul></div>"',
].join("\n");

describe("Phase 2 integration: migrations, NER jobs, curation, Cleanup Relay, and Life Events", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  async function apiJson<T>(
    urlPath: string,
    init?: RequestInit,
  ): Promise<{ status: number; body: ApiResult<T> }> {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      ...init,
      headers: {
        ...(init?.body ? { "Content-Type": "application/json" } : {}),
        ...init?.headers,
      },
    });
    const body = (await res.json()) as ApiResult<T>;
    return { status: res.status, body };
  }

  async function pollJobUntilDone(jobId: string): Promise<BackgroundJobRecord> {
    for (let i = 0; i < 60; i += 1) {
      const { body } = await apiJson<BackgroundJobRecord>(
        `/api/deuxcer/jobs/${jobId}`,
      );
      if (body.ok && !["queued", "running"].includes(body.data.status)) {
        return body.data;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error(`Timed out waiting for job ${jobId}`);
  }

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-p2-int-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "phase2.db"),
      configPath: path.join(tmpDir, "config.json"),
      nerAdapter: createHeuristicNerAdapter(),
    });
    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    // Ingest sample dataset
    const up = await apiJson("/api/deuxcer/imports/upload", {
      method: "POST",
      body: JSON.stringify({
        filename: "daylio_export_2026_12_12.csv",
        csvText: SAMPLE_PHASE2_CSV,
      }),
    });
    expect(up.status).toBe(200);
    expect(up.body.ok).toBe(true);
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("applies 003_entities_events additively on a Phase 1.1 DB without touching existing data", () => {
    const db = openDatabase(":memory:");
    try {
      db.exec(MIGRATION_001_PHASE1_CORE);
      db.exec(MIGRATION_002_PHASE1_WORD_COUNT);
      const ins = db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      );
      ins.run(SCHEMA_VERSION_PHASE1, "2026-12-20T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE1_WORD_COUNT, "2026-12-21T00:00:00Z");

      const newlyApplied = applyMigrations(db);
      expect(newlyApplied).toEqual([
        SCHEMA_VERSION_PHASE2,
        SCHEMA_VERSION_PHASE2_NER_SCANNED,
        "003c_mention_occurrence_count",
        "004_personal_wiki",
        "004b_life_event_aliases",
        "005_rag_generator",
        "006_remove_semantic_and_ollama",
        "007_tasks_module",
        "007b_task_project_emoji",
        "007c_task_project_default_priority",
      ]);
      expect(applyMigrations(db)).toEqual([]);

      // Verify all 10 Phase 2 tables exist
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as Array<{ name: string }>;
      const names = new Set(tables.map((t) => t.name));
      for (const expected of [
        "entities",
        "entity_aliases",
        "entity_blocklist",
        "bullet_entity_mentions",
        "entity_cleanup_batches",
        "life_events",
        "life_event_bullets",
        "life_event_entities",
        "background_jobs",
        "ner_scanned_bullets",
      ]) {
        expect(names.has(expected)).toBe(true);
      }
    } finally {
      db.close();
    }
  });

  it("upgrades an existing 003_entities_events DB missing ner_scanned_bullets via 003b_ner_scanned_bullets", async () => {
    const db = openDatabase(":memory:");
    try {
      // Simulate a live DB that already ran 001, 002, and early 003 (9 tables, no ner_scanned_bullets)
      db.exec(MIGRATION_001_PHASE1_CORE);
      db.exec(MIGRATION_002_PHASE1_WORD_COUNT);
      db.exec(MIGRATION_003_ENTITIES_EVENTS);
      const ins = db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      );
      ins.run(SCHEMA_VERSION_PHASE1, "2026-12-20T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE1_WORD_COUNT, "2026-12-21T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE2, "2026-12-22T04:49:47Z");
      seedBuiltinDefaults(db);

      // Seed an existing entry + entity-less bullet to verify data preservation & incremental NER
      const moodRow = db
        .prepare("SELECT id FROM moods WHERE name = 'good'")
        .get() as { id: number };
      const entryInfo = db
        .prepare(
          `INSERT INTO journal_entries
             (fingerprint, entry_date, entry_time, timestamp_iso, weekday, mood_id,
              is_main_journal, note_title, raw_note_html, plain_note_text,
              raw_activities_str, raw_scales_str, word_count, created_at, updated_at)
           VALUES ('pre-003b-fp', '2026-12-22', '21:00', '2026-12-22T21:00:00', 'Tuesday', ?, 1,
                   'Main', '', 'quiet evening walk', '', '', 3, '2026-12-22T21:00:00Z', '2026-12-22T21:00:00Z')`,
        )
        .run(moodRow.id);
      const bulletInfo = db
        .prepare(
          `INSERT INTO bullet_points (journal_id, bullet_type, section_label, bullet_index, text, fingerprint)
           VALUES (?, 'main', 'Thoughts:', 0, 'quiet evening walk with no named entities', 'pre-003b-bp-1')`,
        )
        .run(Number(entryInfo.lastInsertRowid));
      const bulletId = Number(bulletInfo.lastInsertRowid);

      const beforeTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ner_scanned_bullets'",
        )
        .get();
      expect(beforeTable).toBeUndefined();

      // Apply additive upgrade migration
      const newlyApplied = applyMigrations(db);
      expect(newlyApplied).toEqual([
        SCHEMA_VERSION_PHASE2_NER_SCANNED,
        "003c_mention_occurrence_count",
        "004_personal_wiki",
        "004b_life_event_aliases",
        "005_rag_generator",
        "006_remove_semantic_and_ollama",
        "007_tasks_module",
        "007b_task_project_emoji",
        "007c_task_project_default_priority",
      ]);
      expect(applyMigrations(db)).toEqual([]);

      const afterTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ner_scanned_bullets'",
        )
        .get() as { name: string } | undefined;
      expect(afterTable?.name).toBe("ner_scanned_bullets");

      // Existing journal entry preserved
      const countRow = db
        .prepare("SELECT COUNT(*) AS cnt FROM journal_entries")
        .get() as { cnt: number };
      expect(countRow.cnt).toBe(1);

      // Running incremental NER records the entity-less bullet and skips it on repeat run
      const firstRun = await runNerExtraction(db, {
        scope: "new_only",
        adapter: createHeuristicNerAdapter(),
      });
      expect(firstRun.bulletsScanned).toBe(1);

      const scannedRow = db
        .prepare("SELECT bullet_id FROM ner_scanned_bullets WHERE bullet_id = ?")
        .get(bulletId) as { bullet_id: number } | undefined;
      expect(scannedRow?.bullet_id).toBe(bulletId);

      const secondRun = await runNerExtraction(db, {
        scope: "new_only",
        adapter: createHeuristicNerAdapter(),
      });
      expect(secondRun.bulletsScanned).toBe(0);

      // Also verify 003b_ner_scanned_bullets is non-destructive when ner_scanned_bullets already exists with rows
      db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(
        SCHEMA_VERSION_PHASE2_NER_SCANNED,
      );
      const reApplied = applyMigrations(db);
      expect(reApplied).toEqual([SCHEMA_VERSION_PHASE2_NER_SCANNED]);
      const preservedRow = db
        .prepare("SELECT bullet_id FROM ner_scanned_bullets WHERE bullet_id = ?")
        .get(bulletId) as { bullet_id: number } | undefined;
      expect(preservedRow?.bullet_id).toBe(bulletId);
    } finally {
      db.close();
    }
  });

  it("runs async NER + alias dictionary extraction, supports manual bullet tagging, and preserves curations across re-imports", async () => {
    const start = await apiJson<BackgroundJobRecord>("/api/deuxcer/jobs/ner", {
      method: "POST",
      body: JSON.stringify({ scope: "all", engine: "auto" }),
    });
    expect(start.status).toBe(202);
    expect(start.body.ok).toBe(true);
    if (!start.body.ok) return;

    const done = await pollJobUntilDone(start.body.data.id);
    expect(done.status).toBe("completed");
    expect(done.progress).toBe(100);

    // Check extracted directory
    const dir = await apiJson<EntityDirectoryResponse>("/api/deuxcer/entities");
    expect(dir.status).toBe(200);
    expect(dir.body.ok).toBe(true);
    if (!dir.body.ok) return;

    const names = dir.body.data.items.map((e) => e.canonicalName);
    expect(names).toContain("Elena");
    expect(names).toContain("Jordan");
    expect(names).toContain("Cedar Street Roasters");
    expect(names).toContain("Northside Athletics");
    expect(names).toContain("Harbor Park");
    expect(names).toContain("CNB");
    expect(dir.body.data.unreviewedCount).toBeGreaterThan(0);

    // Inspect Day Detail and attach a manual tag to a bullet
    const dayRes = await apiJson<DayDetailResponse>("/api/deuxcer/days/2026-12-01");
    expect(dayRes.body.ok).toBe(true);
    if (!dayRes.body.ok) return;
    const firstBullet = dayRes.body.data.entries[0]!.bulletGroups[0]!.bullets[0]!;

    const tagRes = await apiJson("/api/deuxcer/bullets/" + firstBullet.id + "/entities", {
      method: "POST",
      body: JSON.stringify({
        canonicalName: "Project DeuxCer",
        entityType: "PRODUCT",
      }),
    });
    expect(tagRes.status).toBe(201);
    expect(tagRes.body.ok).toBe(true);

    // Re-run NER (scope: "all") AND re-import CSV — manual tag must survive!
    const rerun = await apiJson<BackgroundJobRecord>("/api/deuxcer/jobs/ner", {
      method: "POST",
      body: JSON.stringify({ scope: "all", engine: "auto" }),
    });
    expect(rerun.body.ok).toBe(true);
    if (rerun.body.ok) {
      const done2 = await pollJobUntilDone(rerun.body.data.id);
      expect(done2.status).toBe("completed");
    }

    const reimport = await apiJson("/api/deuxcer/imports/upload", {
      method: "POST",
      body: JSON.stringify({
        filename: "daylio_export_2026_12_12.csv",
        csvText: SAMPLE_PHASE2_CSV,
      }),
    });
    expect(reimport.body.ok).toBe(true);

    const dayAfter = await apiJson<DayDetailResponse>("/api/deuxcer/days/2026-12-01");
    expect(dayAfter.body.ok).toBe(true);
    if (!dayAfter.body.ok) return;
    const bulletAfter = dayAfter.body.data.entries[0]!.bulletGroups[0]!.bullets[0]!;
    expect(
      bulletAfter.entities?.some(
        (e) => e.canonicalName === "Project DeuxCer" && e.source === "manual",
      ),
    ).toBe(true);
  });

  it("supports Entity Cleanup Prompt Relay: privacy slider, clustering, confidence-tiered diff, transactional apply, incremental sync, and full batch undo", async () => {
    // Create an unreviewed duplicate "Elena R" so look-alike clustering & merge can be exercised cleanly
    const dirBefore = await apiJson<EntityDirectoryResponse>("/api/deuxcer/entities");
    expect(dirBefore.body.ok).toBe(true);
    if (!dirBefore.body.ok) return;

    const elena = dirBefore.body.data.items.find((e) => e.canonicalName === "Elena")!;
    const cnb = dirBefore.body.data.items.find((e) => e.canonicalName === "CNB")!;
    const harbor = dirBefore.body.data.items.find(
      (e) => e.canonicalName === "Harbor Park",
    )!;
    expect(elena).toBeDefined();
    expect(cnb).toBeDefined();

    // Mark Elena as reviewed so she appears in existingReviewedCanonicals
    await apiJson(`/api/deuxcer/entities/${elena.id}`, {
      method: "PUT",
      body: JSON.stringify({ reviewStatus: "reviewed" }),
    });

    // Create an unreviewed variant "Elena R" directly via DB or check if already extracted
    let elenaVariant = dirBefore.body.data.items.find(
      (e) => e.canonicalName.startsWith("Elena ") && e.id !== elena.id,
    );
    if (!elenaVariant) {
      const created = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
        method: "POST",
        body: JSON.stringify({ canonicalName: "Elena R", entityType: "PERSON" }),
      });
      expect(created.body.ok).toBe(true);
      if (created.body.ok) {
        await apiJson(`/api/deuxcer/entities/${created.body.data.entity.id}`, {
          method: "PUT",
          body: JSON.stringify({ reviewStatus: "unreviewed" }),
        });
        elenaVariant = created.body.data.entity;
      }
    }
    expect(elenaVariant).toBeDefined();

    // 1. Privacy slider: names_only must include zero journal bullet snippets
    const batchNamesOnly = await apiJson<CleanupRelayBatchResponse>(
      "/api/deuxcer/entities/cleanup-relay/batch?priorityTier=all_unreviewed&privacyMode=names_only",
    );
    expect(batchNamesOnly.body.ok).toBe(true);
    if (!batchNamesOnly.body.ok) return;
    expect(batchNamesOnly.body.data.promptText).not.toContain('"snippet"');
    // Look-alike cluster should match Elena R with reviewed canonical Elena
    expect(
      batchNamesOnly.body.data.clusters.some(
        (c) =>
          c.candidates.some((cand) => cand.entityId === elenaVariant!.id) &&
          c.existingCanonicalMatches.some((m) => m.entityId === elena.id),
      ),
    ).toBe(true);

    // 2. Privacy slider: ambiguous_snippets attaches short snippet for ambiguous term like CNB
    const batchSnippets = await apiJson<CleanupRelayBatchResponse>(
      "/api/deuxcer/entities/cleanup-relay/batch?priorityTier=all_unreviewed&privacyMode=ambiguous_snippets",
    );
    expect(batchSnippets.body.ok).toBe(true);
    if (!batchSnippets.body.ok) return;
    expect(batchSnippets.body.data.promptText).toContain('"snippet"');

    // 3. Preview validates markdown-fenced JSON & separates high vs medium/low confidence
    const aiPlanJson = [
      "```json",
      JSON.stringify({
        actions: [
          {
            action: "merge",
            entityId: elenaVariant!.id,
            targetEntityId: elena.id,
            confidence: "high",
            reason: "Initial variant of Elena",
          },
          {
            action: "retype",
            entityId: harbor.id,
            newType: "LOC",
            confidence: "high",
            reason: "Outdoor public park",
          },
          {
            action: "blocklist",
            entityId: cnb.id,
            confidence: "low",
            reason: "Ambiguous acronym — verify manually",
          },
        ],
      }),
      "```",
    ].join("\n");

    const prevRes = await apiJson<CleanupRelayPreviewResponse>(
      "/api/deuxcer/entities/cleanup-relay/preview",
      {
        method: "POST",
        body: JSON.stringify({ rawJson: aiPlanJson }),
      },
    );
    expect(prevRes.body.ok).toBe(true);
    if (!prevRes.body.ok) return;
    expect(prevRes.body.data.valid).toBe(true);
    expect(prevRes.body.data.highConfidence).toHaveLength(2);
    expect(prevRes.body.data.mediumLowConfidence).toHaveLength(1);
    expect(prevRes.body.data.highConfidence.every((i) => i.defaultApproved)).toBe(
      true,
    );
    expect(prevRes.body.data.mediumLowConfidence[0]!.defaultApproved).toBe(false);

    // Reject circular merges cleanly
    const circularRes = await apiJson<CleanupRelayPreviewResponse>(
      "/api/deuxcer/entities/cleanup-relay/preview",
      {
        method: "POST",
        body: JSON.stringify({
          rawJson: JSON.stringify({
            actions: [
              { action: "merge", entityId: elena.id, targetEntityId: harbor.id, confidence: "high", reason: "cycle" },
              { action: "merge", entityId: harbor.id, targetEntityId: elena.id, confidence: "high", reason: "cycle" },
            ],
          }),
        }),
      },
    );
    expect(circularRes.body.ok).toBe(true);
    if (circularRes.body.ok) {
      expect(circularRes.body.data.valid).toBe(false);
      expect(circularRes.body.data.errors.some((e) => /Circular merge/i.test(e))).toBe(true);
    }

    // 4. Transactional apply all 3 actions
    const approvedActions = [
      ...prevRes.body.data.highConfidence,
      ...prevRes.body.data.mediumLowConfidence,
    ].map((i) => ({
      action: i.action,
      entityId: i.entityId,
      targetEntityId: i.targetEntityId,
      targetName: i.targetName,
      newType: i.newType,
      confidence: i.confidence,
      reason: i.reason,
    }));

    const applyRes = await apiJson<CleanupRelayApplyResponse>(
      "/api/deuxcer/entities/cleanup-relay/apply",
      {
        method: "POST",
        body: JSON.stringify({
          rawJson: aiPlanJson,
          approvedActions,
          priorityTier: "all_unreviewed",
          privacyMode: "names_only",
        }),
      },
    );
    expect(applyRes.body.ok).toBe(true);
    if (!applyRes.body.ok) return;
    expect(applyRes.body.data.appliedCounts).toEqual({
      merges: 1,
      retypes: 1,
      blocklists: 1,
      keeps: 0,
    });
    const batchId = applyRes.body.data.batch.id;

    // Verify Elena gained alias & CNB is blocklisted/deleted
    const elenaAfter = await apiJson<EntityDetailResponse>(
      `/api/deuxcer/entities/${elena.id}`,
    );
    expect(elenaAfter.body.ok).toBe(true);
    if (elenaAfter.body.ok) {
      expect(
        elenaAfter.body.data.entity.aliases.some(
          (a) => a.aliasText.toLowerCase() === elenaVariant!.canonicalName.toLowerCase(),
        ),
      ).toBe(true);
    }
    const cnbCheck = await apiJson(`/api/deuxcer/entities/${cnb.id}`);
    expect(cnbCheck.status).toBe(404);

    // 5. Incremental sync: import a new Daylio row with "Nadia" & run NER (new_only)
    await apiJson("/api/deuxcer/imports/upload", {
      method: "POST",
      body: JSON.stringify({
        filename: "daylio_export_2026_12_15.csv",
        csvText: FOLLOWUP_SYNC_CSV,
      }),
    });
    const incJob = await apiJson<BackgroundJobRecord>("/api/deuxcer/jobs/ner", {
      method: "POST",
      body: JSON.stringify({ scope: "new_only", engine: "auto" }),
    });
    expect(incJob.body.ok).toBe(true);
    if (incJob.body.ok) {
      await pollJobUntilDone(incJob.body.data.id);
    }

    const nextBatch = await apiJson<CleanupRelayBatchResponse>(
      "/api/deuxcer/entities/cleanup-relay/batch?priorityTier=all_unreviewed",
    );
    expect(nextBatch.body.ok).toBe(true);
    if (nextBatch.body.ok) {
      const allBatchNames = [
        ...nextBatch.body.data.standaloneCandidates.map((c) => c.canonicalName),
        ...nextBatch.body.data.clusters.flatMap((cl) =>
          cl.candidates.map((c) => c.canonicalName),
        ),
      ];
      expect(allBatchNames).toContain("Nadia");
      // Already reviewed Harbor Park & Elena must NOT resurface as unreviewed
      expect(allBatchNames).not.toContain("Harbor Park");
      expect(allBatchNames).not.toContain("Elena");
    }

    // 6. Full transactional batch undo restores CNB & Elena R and removes batch blocklist entry
    const undoRes = await apiJson<CleanupBatchUndoResponse>(
      `/api/deuxcer/entities/cleanup-relay/batches/${batchId}/undo`,
      { method: "POST" },
    );
    expect(undoRes.body.ok).toBe(true);
    if (!undoRes.body.ok) return;
    expect(undoRes.body.data.batch.status).toBe("undone");
    expect(undoRes.body.data.removedBlocklistTerms).toBe(1);

    const cnbRestored = await apiJson<EntityDetailResponse>(
      `/api/deuxcer/entities/${cnb.id}`,
    );
    expect(cnbRestored.status).toBe(200);
    expect(cnbRestored.body.ok).toBe(true);

    const historyRes = await apiJson<{ batches: CleanupBatchRecord[] }>(
      "/api/deuxcer/entities/cleanup-relay/batches",
    );
    expect(historyRes.body.ok).toBe(true);
    if (historyRes.body.ok) {
      expect(historyRes.body.data.batches[0]!.status).toBe("undone");
    }
  });

  it("supports Dual Event Model, promotion, Before/During/After mood impact, Dashboard timeline markers, and Demo mode isolation", async () => {
    // 1. Daily Event Stream (`Significant events today:`)
    const dailyRes = await apiJson<DailyEventsStreamResponse>(
      "/api/deuxcer/events/daily?unpromotedOnly=true",
    );
    expect(dailyRes.body.ok).toBe(true);
    if (!dailyRes.body.ok) return;
    expect(dailyRes.body.data.total).toBeGreaterThanOrEqual(4);

    const meetupBullet = dailyRes.body.data.items.find((i) =>
      i.text.includes("Robotics Meetup"),
    )!;
    expect(meetupBullet).toBeDefined();

    // 2. Promote bullet into curated multi-day Life Event (2026-12-08 -> 2026-12-09)
    const createRes = await apiJson<LifeEventDetailResponse>(
      "/api/deuxcer/events/life",
      {
        method: "POST",
        body: JSON.stringify({
          title: "Robotics & Harbor Park Peak",
          startDate: "2026-12-08",
          endDate: "2026-12-09",
          category: "social",
          summary: "High energy meetup & walk",
          bulletIds: [meetupBullet.bulletId],
        }),
      },
    );
    expect(createRes.status).toBe(201);
    expect(createRes.body.ok).toBe(true);
    if (!createRes.body.ok) return;

    const eventId = createRes.body.data.event.id;
    expect(createRes.body.data.linkedBullets).toHaveLength(1);
    // Auto-carried mentioned entities from the promoted bullet
    expect(createRes.body.data.event.linkedEntities.length).toBeGreaterThan(0);

    // 3. Before / During / After mood impact (`FR-EVT-03`)
    const detailRes = await apiJson<LifeEventDetailResponse>(
      `/api/deuxcer/events/life/${eventId}?windowDays=7&moodMode=raw`,
    );
    expect(detailRes.body.ok).toBe(true);
    if (!detailRes.body.ok) return;
    const impact = detailRes.body.data.impact;
    // Before window (2026-12-01..2026-12-07) has meh(3), successful(4), bad(2) => avg 3.00
    expect(impact.before.avgMood).toBeCloseTo(3.0, 2);
    // During window (2026-12-08..2026-12-09) has rad(5), successful(4), good(4), successful(4) => avg 4.25
    expect(impact.during.avgMood).toBeCloseTo(4.25, 2);
    expect(impact.deltas.duringVsBeforeMood).toBeCloseTo(1.25, 2);
    // Meaningfulness delta: During (90,80 -> 85%) vs Before (40%) => +45%
    expect(impact.deltas.duringVsBeforeMeaningfulness).toBeCloseTo(45.0, 1);
    // Scales delta present (Energy during 6.5 vs before 3.5 => +3.0)
    const energyDelta = impact.deltas.scales.find(
      (s) => s.scaleName === "Energy",
    );
    expect(energyDelta?.duringVsBefore).toBeCloseTo(3.0, 2);

    // 4. Dashboard returns Life Event timeline markers (`FR-EVT-04`)
    const dashRes = await apiJson<DashboardResponse>(
      "/api/deuxcer/dashboard?range=all",
    );
    expect(dashRes.body.ok).toBe(true);
    if (dashRes.body.ok) {
      expect(
        dashRes.body.data.lifeEventMarkers.some((m) => m.id === eventId),
      ).toBe(true);
    }

    // 5. Demo mode surfaces pre-seeded entities & life events while blocking mutations
    const demoEnts = await apiJson<EntityDirectoryResponse>(
      "/api/deuxcer/entities?mode=demo",
    );
    expect(demoEnts.body.ok).toBe(true);
    if (demoEnts.body.ok) {
      expect(demoEnts.body.data.items.length).toBeGreaterThanOrEqual(8);
    }
    const demoMut = await apiJson("/api/deuxcer/entities?mode=demo", {
      method: "POST",
      body: JSON.stringify({ canonicalName: "Blocked", entityType: "PERSON" }),
    });
    expect(demoMut.status).toBe(400);
    expect(demoMut.body.ok).toBe(false);
  });

  it("handles incremental new_only skipping, alias resolution on manual tag, merge deduplication, undo conflict/life-event fidelity, and job cancellation", async () => {
    // 1. Incremental `scope: "new_only"` skips already-scanned entity-less bullets (0 scanned on repeat run)
    const repeatJob = await apiJson<BackgroundJobRecord>("/api/deuxcer/jobs/ner", {
      method: "POST",
      body: JSON.stringify({ scope: "new_only", engine: "auto" }),
    });
    expect(repeatJob.status).toBe(202);
    if (repeatJob.body.ok) {
      const done = await pollJobUntilDone(repeatJob.body.data.id);
      expect(done.status).toBe("completed");
      expect(done.meta.bulletsScanned).toBe(0);
    }

    // 2. Manual bullet tag by alias resolves to canonical entity instead of creating a duplicate
    const dirNow = await apiJson<EntityDirectoryResponse>("/api/deuxcer/entities");
    expect(dirNow.body.ok).toBe(true);
    if (!dirNow.body.ok) return;
    const elena = dirNow.body.data.items.find((e) => e.canonicalName === "Elena")!;
    expect(elena).toBeDefined();

    await apiJson(`/api/deuxcer/entities/${elena.id}/aliases`, {
      method: "POST",
      body: JSON.stringify({ aliasText: "Ellie" }),
    });

    const day12 = await apiJson<DayDetailResponse>("/api/deuxcer/days/2026-12-12");
    expect(day12.body.ok).toBe(true);
    if (!day12.body.ok) return;
    const marcusBullet = day12.body.data.entries[0]!.bulletGroups[0]!.bullets[0]!;

    const aliasTag = await apiJson<{ bulletId: number; mentions: Array<{ entityId: number; canonicalName: string }> }>(
      `/api/deuxcer/bullets/${marcusBullet.id}/entities`,
      {
        method: "POST",
        body: JSON.stringify({ canonicalName: "Ellie", entityType: "PERSON" }),
      },
    );
    expect(aliasTag.status).toBe(201);
    expect(aliasTag.body.ok).toBe(true);
    if (aliasTag.body.ok) {
      expect(aliasTag.body.data.mentions.some((m) => m.entityId === elena.id)).toBe(true);
    }
    const dirAfterAlias = await apiJson<EntityDirectoryResponse>("/api/deuxcer/entities?q=Ellie");
    if (dirAfterAlias.body.ok) {
      expect(dirAfterAlias.body.data.items.some((e) => e.canonicalName === "Ellie")).toBe(false);
    }

    // 3. Merging two entities that co-occur on the same bullet deduplicates bullet_entity_mentions
    const createdDup = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({ canonicalName: "Elena CoOccur", entityType: "PERSON" }),
    });
    expect(createdDup.body.ok).toBe(true);
    if (!createdDup.body.ok) return;
    const dupId = createdDup.body.data.entity.id;

    // Attach dupId to the SAME marcusBullet where elena is already tagged
    await apiJson(`/api/deuxcer/bullets/${marcusBullet.id}/entities`, {
      method: "POST",
      body: JSON.stringify({ entityId: dupId }),
    });

    const merged = await apiJson<EntityDetailResponse>("/api/deuxcer/entities/merge", {
      method: "POST",
      body: JSON.stringify({ sourceIds: [dupId], targetId: elena.id }),
    });
    expect(merged.body.ok).toBe(true);
    if (merged.body.ok) {
      const hitsOnBullet = merged.body.data.mentions.filter(
        (m) => m.bulletId === marcusBullet.id,
      );
      expect(hitsOnBullet).toHaveLength(1);
    }

    // 4. Undo removes merge-added life_event_entities & returns clean 409 on post-batch name collision
    const tempA = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({ canonicalName: "TempUndoA", entityType: "ORG" }),
    });
    const tempB = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({ canonicalName: "TempUndoB", entityType: "ORG" }),
    });
    expect(tempA.body.ok && tempB.body.ok).toBe(true);
    if (!tempA.body.ok || !tempB.body.ok) return;
    const idA = tempA.body.data.entity.id;
    const idB = tempB.body.data.entity.id;

    // Link ONLY TempUndoA to a Life Event
    const evRes = await apiJson<LifeEventDetailResponse>("/api/deuxcer/events/life", {
      method: "POST",
      body: JSON.stringify({
        title: "Undo Fidelity Event",
        startDate: "2026-12-08",
        category: "project",
        entityIds: [idA],
      }),
    });
    expect(evRes.body.ok).toBe(true);
    if (!evRes.body.ok) return;
    const fidelityEventId = evRes.body.data.event.id;

    // Apply cleanup batch merging TempUndoA -> TempUndoB
    const batchApply = await apiJson<CleanupRelayApplyResponse>(
      "/api/deuxcer/entities/cleanup-relay/apply",
      {
        method: "POST",
        body: JSON.stringify({
          rawJson: "{}",
          approvedActions: [
            {
              action: "merge",
              entityId: idA,
              targetEntityId: idB,
              confidence: "high",
              reason: "Test merge undo fidelity",
            },
          ],
          priorityTier: "all_unreviewed",
          privacyMode: "names_only",
        }),
      },
    );
    expect(batchApply.body.ok).toBe(true);
    if (!batchApply.body.ok) return;
    const undoTestBatchId = batchApply.body.data.batch.id;

    // Recreate a colliding entity with the exact name "TempUndoA" -> Undo MUST return 409 Conflict (not 500)
    const collider = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({ canonicalName: "TempUndoA", entityType: "ORG" }),
    });
    expect(collider.body.ok).toBe(true);
    if (!collider.body.ok) return;

    const blockedUndo = await apiJson<CleanupBatchUndoResponse>(
      `/api/deuxcer/entities/cleanup-relay/batches/${undoTestBatchId}/undo`,
      { method: "POST" },
    );
    expect(blockedUndo.status).toBe(409);
    expect(blockedUndo.body.ok).toBe(false);

    // Delete collider, retry undo -> succeeds and removes TempUndoB from the Life Event!
    await apiJson(`/api/deuxcer/entities/${collider.body.data.entity.id}`, {
      method: "DELETE",
    });
    const cleanUndo = await apiJson<CleanupBatchUndoResponse>(
      `/api/deuxcer/entities/cleanup-relay/batches/${undoTestBatchId}/undo`,
      { method: "POST" },
    );
    expect(cleanUndo.status).toBe(200);
    expect(cleanUndo.body.ok).toBe(true);

    const evAfterUndo = await apiJson<LifeEventDetailResponse>(
      `/api/deuxcer/events/life/${fidelityEventId}`,
    );
    expect(evAfterUndo.body.ok).toBe(true);
    if (evAfterUndo.body.ok) {
      const linkedIds = evAfterUndo.body.data.event.linkedEntities.map((e) => e.entityId);
      expect(linkedIds).toContain(idA);
      expect(linkedIds).not.toContain(idB);
    }

    // 5. Mid-flight NER cancellation & double-enqueue rejection using an isolated slow adapter
    const slowTmp = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-cancel-"));
    const slowApp = createApp({
      dbPath: path.join(slowTmp, "cancel.db"),
      configPath: path.join(slowTmp, "config.json"),
      nerAdapter: {
        engineName: "slow-test",
        async extract() {
          await new Promise((r) => setTimeout(r, 25));
          return [];
        },
      },
    });
    let slowServer: http.Server | undefined;
    try {
      await new Promise<void>((resolve) => {
        slowServer = slowApp.app.listen(0, "127.0.0.1", () => resolve());
      });
      const slowBase = `http://127.0.0.1:${(slowServer!.address() as { port: number }).port}`;
      await fetch(`${slowBase}/api/deuxcer/imports/upload`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: "slow.csv", csvText: SAMPLE_PHASE2_CSV }),
      });

      const j1 = (await (
        await fetch(`${slowBase}/api/deuxcer/jobs/ner`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scope: "all", engine: "auto" }),
        })
      ).json()) as ApiResult<BackgroundJobRecord>;
      expect(j1.ok).toBe(true);
      if (!j1.ok) return;

      // Second concurrent enqueue must be rejected with 400
      const j2Res = await fetch(`${slowBase}/api/deuxcer/jobs/ner`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "all", engine: "auto" }),
      });
      expect(j2Res.status).toBe(400);

      // Cancel mid-flight and confirm job remains cancelled (never flips to completed)
      const cancelRes = await fetch(`${slowBase}/api/deuxcer/jobs/${j1.data.id}/cancel`, {
        method: "POST",
      });
      expect(cancelRes.status).toBe(200);
      await new Promise((r) => setTimeout(r, 120));
      const finalJob = (await (
        await fetch(`${slowBase}/api/deuxcer/jobs/${j1.data.id}`)
      ).json()) as ApiResult<BackgroundJobRecord>;
      expect(finalJob.ok).toBe(true);
      if (finalJob.ok) {
        expect(finalJob.data.status).toBe("cancelled");
      }
    } finally {
      if (slowServer) {
        await new Promise<void>((resolve, reject) => {
          slowServer!.close((err) => (err ? reject(err) : resolve()));
        });
      }
      slowApp.close();
      fs.rmSync(slowTmp, { recursive: true, force: true });
    }
  });

  it("supports per-entity non-NER Scan Journals (aliases, smart-case, occurrence_count, daily timeline) and bulk delete low-mention entities", async () => {
    // 1. Create a fresh entity with a short 2-char alias and verify smart-case scan
    const created = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({
        canonicalName: "Claire",
        entityType: "PERSON",
        aliases: ["CC"],
      }),
    });
    expect(created.status).toBe(201);
    expect(created.body.ok).toBe(true);
    if (!created.body.ok) return;
    const claireId = created.body.data.entity.id;

    // Seed a bullet with multiple smart-case matches (2x Claire/claire + 1x CC, ignoring lowercase cc)
    const dayRes = await apiJson<DayDetailResponse>("/api/deuxcer/days/2026-12-01");
    expect(dayRes.body.ok).toBe(true);
    if (!dayRes.body.ok) return;
    const jid = dayRes.body.data.entries[0]!.id;
    appInstance.db
      .prepare(
        `INSERT INTO bullet_points (journal_id, bullet_type, section_label, bullet_index, text, fingerprint)
         VALUES (?, 'extra', '', 99, 'Met claire and Claire with CC; ignored cc and access.', 'scan-fp-1')`,
      )
      .run(jid);

    const scanRes = await apiJson<{
      bulletsMatched: number;
      entriesMatched: number;
      totalOccurrences: number;
      added: number;
    }>(`/api/deuxcer/entities/${claireId}/scan`, {
      method: "POST",
      body: JSON.stringify({}),
    });
    expect(scanRes.status).toBe(200);
    expect(scanRes.body.ok).toBe(true);
    if (!scanRes.body.ok) return;
    expect(scanRes.body.data.bulletsMatched).toBe(1);
    expect(scanRes.body.data.totalOccurrences).toBe(3);
    expect(scanRes.body.data.added).toBe(1);

    // Detail should reflect totalOccurrences = 3 and a daily YYYY-MM-DD timeline bucket
    const detailAfter = await apiJson<EntityDetailResponse>(
      `/api/deuxcer/entities/${claireId}`,
    );
    expect(detailAfter.body.ok).toBe(true);
    if (!detailAfter.body.ok) return;
    expect(detailAfter.body.data.entity.mentionCount).toBe(3);
    expect(detailAfter.body.data.mentions[0]!.occurrenceCount).toBe(3);
    expect(detailAfter.body.data.timeline[0]!.bucketKey).toBe("2026-12-01");
    expect(detailAfter.body.data.timeline[0]!.mentionCount).toBe(3);

    // 2. Bulk delete entities with < 2 mentions (blocklist default = true)
    const zeroEnt = await apiJson<EntityDetailResponse>("/api/deuxcer/entities", {
      method: "POST",
      body: JSON.stringify({
        canonicalName: "TinyOneOffTerm",
        entityType: "PRODUCT",
      }),
    });
    expect(zeroEnt.body.ok).toBe(true);
    if (!zeroEnt.body.ok) return;
    const tinyId = zeroEnt.body.data.entity.id;

    const bulkRes = await apiJson<{
      deletedCount: number;
      blocklistedCount: number;
      deletedIds: number[];
    }>("/api/deuxcer/entities/bulk-delete", {
      method: "POST",
      body: JSON.stringify({
        maxMentionsExclusive: 2,
        entityType: "PRODUCT",
      }),
    });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.ok).toBe(true);
    if (!bulkRes.body.ok) return;
    expect(bulkRes.body.data.deletedIds).toContain(tinyId);
    expect(bulkRes.body.data.blocklistedCount).toBeGreaterThanOrEqual(1);

    // Claire (PERSON, 3 mentions) must still exist
    const claireCheck = await apiJson<EntityDetailResponse>(
      `/api/deuxcer/entities/${claireId}`,
    );
    expect(claireCheck.status).toBe(200);
  });
});
