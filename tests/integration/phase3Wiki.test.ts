import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  SCHEMA_VERSION_PHASE1,
  SCHEMA_VERSION_PHASE1_WORD_COUNT,
  SCHEMA_VERSION_PHASE2,
  SCHEMA_VERSION_PHASE2_NER_SCANNED,
  SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT,
  SCHEMA_VERSION_PHASE3_WIKI,
  SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
} from "../../shared/constants.js";
import type {
  ApiResult,
  EntityDetailResponse,
  LifeEventAliasRecord,
  LifeEventDetailResponse,
  WikiHubResponse,
  WikiLinkSuggestionsResponse,
  WikiPageDetailResponse,
  WikiPromptRelayGenerateResponse,
  WikiPromptRelayPreviewResponse,
  WikiRevisionsResponse,
  WikiSettingsResponse,
} from "../../shared/types.js";
import { createApp } from "../../server/src/app.js";
import { initializeDatabase, openDatabase } from "../../server/src/db/connection.js";
import {
  applyMigrations,
  MIGRATION_001_PHASE1_CORE,
  MIGRATION_002_PHASE1_WORD_COUNT,
  MIGRATION_003_ENTITIES_EVENTS,
  MIGRATION_003B_NER_SCANNED_BULLETS,
} from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import {
  applyCleanupPlan,
  undoCleanupBatch,
} from "../../server/src/entities/cleanupRelay.js";
import {
  attachEntityToBullet,
  createEntity,
  deleteEntity,
  mergeEntities,
  scanEntityMentions,
} from "../../server/src/repositories/entitiesRepository.js";
import {
  createLifeEvent,
  deleteLifeEvent,
} from "../../server/src/repositories/eventsRepository.js";
import {
  createOrGetWikiPage,
  getWikiPageDetail,
  listWikiRevisions,
  updateWikiPage,
} from "../../server/src/repositories/wikiRepository.js";

const SAMPLE_CSV = [
  "full_date,date,weekday,time,mood,activities,scales,note_title,note",
  `2026-12-10,Dec 10,Thursday,8:30 PM,good,coffee | coding,Productivity: 6/7 points,Awaw Template,"<b>Accomplishments for today:</b><ol><li>Paired with Elena on migration scripts.</li></ol><b>Significant events today:</b><ol><li>Morning coffee walk with Elena and Jordan.</li></ol>"`,
  `2026-12-11,Dec 11,Friday,9:00 PM,rad,exercise | social,Energy: 6/7 points,Awaw Template,"<b>Significant events today:</b><ol><li>Visited Northside Athletics with Ellie.</li></ol><b>Probing thoughts/ideas:</b><ol><li>Longer reflection on how steady training with Elena keeps energy balanced.</li></ol>"`,
  `2026-12-12,Dec 12,Saturday,10:00 PM,meh,reading,Energy: 4/7 points,Awaw Template,"<b>Probing thoughts/ideas:</b><ol><li>Quiet reading day during the weekend sprint.</li></ol>"`,
].join("\r\n");

async function apiJson<T>(
  baseUrl: string,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: ApiResult<T> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  const body = (await res.json()) as ApiResult<T>;
  return { status: res.status, body };
}

describe("Phase 3 Integration — Personal Wiki migrations, REST API, staleness, revisions & integrity", () => {
  let db: ReturnType<typeof initializeDatabase>;
  let server: Server;
  let baseUrl: string;
  let currentTimeMs: number;

  beforeEach(async () => {
    currentTimeMs = Date.parse("2026-12-15T12:00:00.000Z");
    const inst = createApp({
      dbPath: ":memory:",
      now: () => new Date(currentTimeMs),
    });
    db = inst.db;
    ingestCsvText(db, {
      csvText: SAMPLE_CSV,
      sourceType: "upload",
      sourceLabel: "wiki-test.csv",
      now: () => new Date(currentTimeMs),
    });

    await new Promise<void>((resolve) => {
      server = inst.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  });

  it("applies 004_personal_wiki additively on a Phase 2 DB with zero pre-populated wiki pages", () => {
    const legacyDb = openDatabase(":memory:");
    try {
      legacyDb.exec(MIGRATION_001_PHASE1_CORE);
      legacyDb.exec(MIGRATION_002_PHASE1_WORD_COUNT);
      legacyDb.exec(MIGRATION_003_ENTITIES_EVENTS);
      legacyDb.exec(MIGRATION_003B_NER_SCANNED_BULLETS);
      legacyDb.exec(
        "ALTER TABLE bullet_entity_mentions ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1;",
      );
      const ins = legacyDb.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      );
      ins.run(SCHEMA_VERSION_PHASE1, "2026-12-20T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE1_WORD_COUNT, "2026-12-20T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE2, "2026-12-21T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE2_NER_SCANNED, "2026-12-21T00:00:00Z");
      ins.run(SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT, "2026-12-22T00:00:00Z");
      seedBuiltinDefaults(legacyDb);

      const applied = applyMigrations(legacyDb);
      expect(applied).toEqual([
        SCHEMA_VERSION_PHASE3_WIKI,
        SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
        "005_rag_generator",
        "006_remove_semantic_and_ollama",
        "007_tasks_module",
        "007b_task_project_emoji",
        "007c_task_project_default_priority",
      ]);
      expect(applyMigrations(legacyDb)).toEqual([]);

      const countRow = legacyDb
        .prepare("SELECT COUNT(*) AS cnt FROM wiki_pages")
        .get() as { cnt: number };
      expect(countRow.cnt).toBe(0);
    } finally {
      legacyDb.close();
    }
  });

  it("supports opt-in creation, links/red-links, backlinks, revisions/restore, settings, and non-destructive delete", async () => {
    const elena = createEntity(db, {
      canonicalName: "Elena",
      entityType: "PERSON",
      aliases: ["Ellie"],
      notes: "Collaborator",
    });
    const jordan = createEntity(db, {
      canonicalName: "Jordan",
      entityType: "PERSON",
    });
    scanEntityMentions(db, elena.entity.id, () => new Date(currentTimeMs));
    scanEntityMentions(db, jordan.entity.id, () => new Date(currentTimeMs));

    const evt = createLifeEvent(db, {
      title: "Winter Sprint",
      startDate: "2026-12-10",
      endDate: "2026-12-12",
      category: "project",
      summary: "Three-day focus sprint",
    });

    // Zero wiki pages exist initially
    const hubEmpty = await apiJson<WikiHubResponse>(baseUrl, "/api/deuxcer/wiki");
    expect(hubEmpty.status).toBe(200);
    expect(hubEmpty.body.ok && hubEmpty.body.data.total).toBe(0);

    // Entity and Life Event detail expose wikiPageId = null initially
    const entBefore = await apiJson<EntityDetailResponse>(
      baseUrl,
      `/api/deuxcer/entities/${elena.entity.id}`,
    );
    expect(entBefore.body.ok && entBefore.body.data.wikiPageId).toBeNull();
    const evtBefore = await apiJson<LifeEventDetailResponse>(
      baseUrl,
      `/api/deuxcer/events/life/${evt.event.id}`,
    );
    expect(evtBefore.body.ok && evtBefore.body.data.wikiPageId).toBeNull();

    // Create Elena wiki page (idempotent)
    const createdElena = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      "/api/deuxcer/wiki",
      {
        method: "POST",
        body: JSON.stringify({ targetType: "entity", targetId: elena.entity.id }),
      },
    );
    expect(createdElena.status).toBe(201);
    if (!createdElena.body.ok) throw new Error("Expected ok");
    const elenaPageId = createdElena.body.data.page.id;
    expect(createdElena.body.data.page.bodyMd).toBe("");
    expect(createdElena.body.data.liveInfobox.kind).toBe("entity");

    const idempotentElena = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      "/api/deuxcer/wiki",
      {
        method: "POST",
        body: JSON.stringify({ targetType: "entity", targetId: elena.entity.id }),
      },
    );
    expect(idempotentElena.body.ok && idempotentElena.body.data.page.id).toBe(
      elenaPageId,
    );

    // Entity detail now exposes wikiPageId
    const entAfter = await apiJson<EntityDetailResponse>(
      baseUrl,
      `/api/deuxcer/entities/${elena.entity.id}`,
    );
    expect(entAfter.body.ok && entAfter.body.data.wikiPageId).toBe(elenaPageId);

    // Create Life Event wiki page
    const createdEvt = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      "/api/deuxcer/wiki",
      {
        method: "POST",
        body: JSON.stringify({ targetType: "life_event", targetId: evt.event.id }),
      },
    );
    if (!createdEvt.body.ok) throw new Error("Expected ok");
    const evtPageId = createdEvt.body.data.page.id;

    // Save Elena page referencing active [[Winter Sprint]], uncreated red link [[Jordan]], and [2026-12-10]
    currentTimeMs += 60_000;
    const savedV1 = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}`,
      {
        method: "PUT",
        body: JSON.stringify({
          bodyMd:
            "Elena is a close teammate from [[Winter Sprint]] on [2026-12-10].\n\n## Connections\n- Often hangs out with [[Jordan]].",
          customFacts: [{ label: "Role", value: "Teammate" }],
          summary: "Initial manual notes",
          source: "manual",
        }),
      },
    );
    expect(savedV1.status).toBe(200);
    if (!savedV1.body.ok) throw new Error("Expected ok");
    expect(savedV1.body.data.customFacts).toEqual([
      { label: "Role", value: "Teammate" },
    ]);
    const sprintLink = savedV1.body.data.resolvedLinks.find(
      (l) => l.rawLabel === "Winter Sprint",
    );
    expect(sprintLink?.hasWikiPage).toBe(true);
    expect(sprintLink?.wikiPageId).toBe(evtPageId);

    const jordanLink = savedV1.body.data.resolvedLinks.find(
      (l) => l.rawLabel === "Jordan",
    );
    expect(jordanLink?.hasWikiPage).toBe(false);
    expect(jordanLink?.targetType).toBe("entity");
    expect(jordanLink?.targetId).toBe(jordan.entity.id);

    // Winter Sprint page now shows Elena as a live Backlink
    const evtDetail = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${evtPageId}`,
    );
    if (!evtDetail.body.ok) throw new Error("Expected ok");
    expect(evtDetail.body.data.backlinks).toHaveLength(1);
    expect(evtDetail.body.data.backlinks[0]?.sourcePageId).toBe(elenaPageId);

    // Save alias link on Winter Sprint (`[[Ellie]]` -> resolves to Elena)
    currentTimeMs += 60_000;
    await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${evtPageId}`,
      {
        method: "PUT",
        body: JSON.stringify({
          bodyMd: "Led with [[Ellie]] across [2026-12-10] and [2026-12-12].",
          source: "manual",
        }),
      },
    );
    const elenaWithBacklink = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}`,
    );
    if (!elenaWithBacklink.body.ok) throw new Error("Expected ok");
    expect(elenaWithBacklink.body.data.backlinks[0]?.sourcePageId).toBe(evtPageId);

    // Link suggestions search canonical names, aliases, and Life Events
    const suggAlias = await apiJson<WikiLinkSuggestionsResponse>(
      baseUrl,
      "/api/deuxcer/wiki/link-suggestions?q=ellie",
    );
    if (!suggAlias.body.ok) throw new Error("Expected ok");
    expect(suggAlias.body.data.items[0]?.canonicalName).toBe("Elena");
    expect(suggAlias.body.data.items[0]?.matchedAlias).toBe("Ellie");
    expect(suggAlias.body.data.items[0]?.hasWikiPage).toBe(true);

    // Save v2 on Elena, then list revisions and 1-click restore v1
    currentTimeMs += 60_000;
    await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}`,
      {
        method: "PUT",
        body: JSON.stringify({
          bodyMd: "Temporary v2 text without links.",
          customFacts: [],
          summary: "v2 rewrite",
        }),
      },
    );

    const revs = await apiJson<WikiRevisionsResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}/revisions`,
    );
    if (!revs.body.ok) throw new Error("Expected ok");
    expect(revs.body.data.revisions).toHaveLength(2);
    const v1RevId = revs.body.data.revisions[1]!.id;

    currentTimeMs += 60_000;
    const restored = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}/revisions/${v1RevId}/restore`,
      { method: "POST" },
    );
    if (!restored.body.ok) throw new Error("Expected ok");
    expect(restored.body.data.page.bodyMd).toContain("[[Winter Sprint]]");
    expect(restored.body.data.customFacts).toEqual([
      { label: "Role", value: "Teammate" },
    ]);
    expect(restored.body.data.revisionCount).toBe(3);

    // Global Wiki Custom Prompt Instructions & Typography persist independently in app_settings
    const putSettings = await apiJson<WikiSettingsResponse>(
      baseUrl,
      "/api/deuxcer/wiki/settings",
      {
        method: "PUT",
        body: JSON.stringify({
          customInstructions: "Use crisp third-person encyclopedic tone.",
          typography: { fontSizePx: 15, textAlign: "left", listSpacing: "relaxed" },
        }),
      },
    );
    expect(putSettings.body.ok && putSettings.body.data.customInstructions).toBe(
      "Use crisp third-person encyclopedic tone.",
    );
    expect(putSettings.body.ok && putSettings.body.data.typography.fontSizePx).toBe(15);
    expect(putSettings.body.ok && putSettings.body.data.typography.textAlign).toBe("left");
    expect(putSettings.body.ok && putSettings.body.data.typography.listSpacing).toBe("relaxed");
    // Partial update of instructions preserves typography
    const partialSettings = await apiJson<WikiSettingsResponse>(
      baseUrl,
      "/api/deuxcer/wiki/settings",
      {
        method: "PUT",
        body: JSON.stringify({
          customInstructions: "Use crisp third-person encyclopedic tone.",
        }),
      },
    );
    expect(partialSettings.body.ok && partialSettings.body.data.typography.fontSizePx).toBe(15);

    // Prompt Relay on Life Event packs deduplicated union of linked + [start_date..end_date] bullets
    const evtPrompt = await apiJson<WikiPromptRelayGenerateResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${evtPageId}/prompt-relay/generate`,
      {
        method: "POST",
        body: JSON.stringify({ mode: "full", letAiDecide: false }),
      },
    );
    if (!evtPrompt.body.ok) throw new Error("Expected ok");
    expect(evtPrompt.body.data.totalAvailableBullets).toBe(5);
    expect(evtPrompt.body.data.promptText).toContain(
      "Use crisp third-person encyclopedic tone.",
    );
    expect(evtPrompt.body.data.promptText).toContain("Quiet reading day");
    expect(evtPrompt.body.data.promptText).not.toMatch(/\|\s*\d+×\]/);

    // Deleting a Wiki page deletes only wiki rows and preserves underlying Entity
    const delWiki = await apiJson<{ deletedPageId: number }>(
      baseUrl,
      `/api/deuxcer/wiki/${elenaPageId}`,
      { method: "DELETE" },
    );
    expect(delWiki.status).toBe(200);
    const entStillThere = await apiJson<EntityDetailResponse>(
      baseUrl,
      `/api/deuxcer/entities/${elena.entity.id}`,
    );
    expect(entStillThere.status).toBe(200);
    expect(entStillThere.body.ok && entStillThere.body.data.wikiPageId).toBeNull();
  });

  it("tracks +N new mentions staleness after Prompt Relay draft, supports Incremental Update & fence-stripping Preview", async () => {
    const elena = createEntity(db, {
      canonicalName: "Elena",
      entityType: "PERSON",
      aliases: ["Ellie"],
    });
    scanEntityMentions(db, elena.entity.id, () => new Date(currentTimeMs));

    const page = createOrGetWikiPage(
      db,
      "entity",
      elena.entity.id,
      () => new Date(currentTimeMs),
    );

    // Preview hybrid two-part format (and verify plain Markdown is rejected with 400)
    const badPreview = await apiJson<WikiPromptRelayPreviewResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${page.page.id}/prompt-relay/preview`,
      {
        method: "POST",
        body: JSON.stringify({
          rawJson: "Elena leads architecture reviews [2026-12-10].",
        }),
      },
    );
    expect(badPreview.status).toBe(400);

    const previewRes = await apiJson<WikiPromptRelayPreviewResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${page.page.id}/prompt-relay/preview`,
      {
        method: "POST",
        body: JSON.stringify({
          rawJson:
            '```json\n[{"label":"Role","value":"Architect"}]\n```\n\nElena leads architecture reviews.`[2026-12-10]`',
        }),
      },
    );
    if (!previewRes.body.ok) throw new Error("Expected ok");
    expect(previewRes.body.data.cleanedMarkdown).toBe(
      "Elena leads architecture reviews.[2026-12-10]",
    );
    expect(previewRes.body.data.proposedInfo).toEqual([
      { label: "Role", value: "Architect" },
    ]);
    expect(previewRes.body.data.infoDiff[0]?.kind).toBe("added");
    expect(previewRes.body.data.dateCitations).toEqual(["2026-12-10"]);
    expect(previewRes.body.data.stats.added).toBe(1);

    // Apply Prompt Relay draft -> sets last_drafted_at and saves Info
    currentTimeMs += 60_000;
    await apiJson<WikiPageDetailResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${page.page.id}`,
      {
        method: "PUT",
        body: JSON.stringify({
          bodyMd: previewRes.body.data.cleanedMarkdown,
          customFacts: previewRes.body.data.proposedInfo,
          source: "prompt_relay",
          markDrafted: true,
        }),
      },
    );

    // Life Event aliases API + self-link priority even when same-named EVENT entity exists
    const collidingEnt = createEntity(db, {
      canonicalName: "CodeChum National Programming Challenge",
      entityType: "EVENT",
    });
    const evt = createLifeEvent(db, {
      title: "CodeChum National Programming Challenge",
      startDate: "2026-12-10",
      category: "milestone",
    });
    const aliasRes = await apiJson<LifeEventAliasRecord>(
      baseUrl,
      `/api/deuxcer/events/life/${evt.event.id}/aliases`,
      {
        method: "POST",
        body: JSON.stringify({ aliasText: "NPC 2026" }),
      },
    );
    expect(aliasRes.status).toBe(201);
    if (!aliasRes.body.ok) throw new Error("Expected alias created");
    const evtPage = createOrGetWikiPage(db, "life_event", evt.event.id);
    const evtWithSelfLink = updateWikiPage(db, evtPage.page.id, {
      bodyMd:
        "[[CodeChum National Programming Challenge]] (also [[NPC 2026]]) happened on [2026-12-10].",
    });
    expect(evtWithSelfLink.backlinks).toHaveLength(0);
    // Title self-link resolves to life_event, NOT the same-named EVENT entity
    const titleSelf = evtWithSelfLink.resolvedLinks.find(
      (l) => l.rawLabel === "CodeChum National Programming Challenge",
    );
    expect(titleSelf?.targetType).toBe("life_event");
    expect(titleSelf?.targetId).toBe(evt.event.id);
    expect(titleSelf?.targetId).not.toBe(collidingEnt.entity.id);
    expect(
      evtWithSelfLink.resolvedLinks.find((l) => l.rawLabel === "NPC 2026")
        ?.targetId,
    ).toBe(evt.event.id);
    // Cross-page link from Elena prefers the Life Event (which has a Wiki page) over the uncreated EVENT entity
    const elenaCross = updateWikiPage(db, page.page.id, {
      bodyMd: "Followed [[CodeChum National Programming Challenge]].[2026-12-10]",
    });
    const crossLink = elenaCross.resolvedLinks.find(
      (l) => l.rawLabel === "CodeChum National Programming Challenge",
    );
    expect(crossLink?.targetType).toBe("life_event");
    expect(crossLink?.targetId).toBe(evt.event.id);
    expect(crossLink?.hasWikiPage).toBe(true);
    const delAlias = await apiJson<{ deletedAliasId: number }>(
      baseUrl,
      `/api/deuxcer/events/life/${evt.event.id}/aliases/${aliasRes.body.data.id}`,
      { method: "DELETE" },
    );
    expect(delAlias.status).toBe(200);

    // Immediately after draft: 0 new mentions
    const fresh = getWikiPageDetail(db, page.page.id);
    expect(fresh.newMentionsCount).toBe(0);

    // Add a new mention later in time -> triggers staleness (+1 new mention)
    currentTimeMs += 120_000;
    const extraBullet = db
      .prepare("SELECT id FROM bullet_points ORDER BY id DESC LIMIT 1")
      .get() as { id: number };
    attachEntityToBullet(
      db,
      Number(extraBullet.id),
      { entityId: elena.entity.id },
      () => new Date(currentTimeMs),
    );

    const staleHub = await apiJson<WikiHubResponse>(
      baseUrl,
      "/api/deuxcer/wiki?staleOnly=true",
    );
    if (!staleHub.body.ok) throw new Error("Expected ok");
    expect(staleHub.body.data.staleCount).toBe(1);
    expect(staleHub.body.data.items).toHaveLength(1);
    expect(staleHub.body.data.items[0]?.newMentionsCount).toBe(1);

    // Incremental Update packs ONLY the 1 new mention + existing bodyMd
    const incPrompt = await apiJson<WikiPromptRelayGenerateResponse>(
      baseUrl,
      `/api/deuxcer/wiki/${page.page.id}/prompt-relay/generate`,
      {
        method: "POST",
        body: JSON.stringify({ mode: "incremental", letAiDecide: true }),
      },
    );
    if (!incPrompt.body.ok) throw new Error("Expected ok");
    expect(incPrompt.body.data.mode).toBe("incremental");
    expect(incPrompt.body.data.totalAvailableBullets).toBe(1);
    expect(incPrompt.body.data.promptText).toContain("Existing Wiki Article");
    expect(incPrompt.body.data.promptText).toContain("Quiet reading day");
  });

  it("enforces polymorphic referential integrity on Entity merge (transfer & archive) and Entity/Event delete, and blocks Demo mutations", async () => {
    const eSource = createEntity(db, {
      canonicalName: "Ellie Nick",
      entityType: "PERSON",
    });
    const eTarget = createEntity(db, {
      canonicalName: "Elena Canonical",
      entityType: "PERSON",
    });
    const eLinker = createEntity(db, {
      canonicalName: "Jordan",
      entityType: "PERSON",
    });

    // Case A: source has wiki page, target does NOT -> merge transfers page + re-points incoming links
    const srcPage = createOrGetWikiPage(db, "entity", eSource.entity.id);
    updateWikiPage(db, srcPage.page.id, { bodyMd: "Notes originally on Ellie Nick." });
    const linkerPage = createOrGetWikiPage(db, "entity", eLinker.entity.id);
    updateWikiPage(db, linkerPage.page.id, { bodyMd: "Linking to [[Ellie Nick]]." });

    mergeEntities(db, [eSource.entity.id], eTarget.entity.id);

    const transferred = getWikiPageDetail(db, srcPage.page.id);
    expect(transferred.page.targetId).toBe(eTarget.entity.id);
    expect(transferred.page.title).toBe("Elena Canonical");
    expect(transferred.backlinks[0]?.sourcePageId).toBe(linkerPage.page.id);

    // Case B: both source and target have wiki pages -> preserves target page, archives source body as revision
    const eSource2 = createEntity(db, {
      canonicalName: "Elena Alt",
      entityType: "PERSON",
    });
    const srcPage2 = createOrGetWikiPage(db, "entity", eSource2.entity.id);
    updateWikiPage(db, srcPage2.page.id, {
      bodyMd: "Important alt writing that must not be lost.",
    });

    mergeEntities(db, [eSource2.entity.id], eTarget.entity.id);

    const targetAfter = getWikiPageDetail(db, srcPage.page.id);
    expect(targetAfter.page.bodyMd).toBe("Notes originally on Ellie Nick.");
    const revs = listWikiRevisions(db, srcPage.page.id);
    expect(
      revs.some(
        (r) =>
          r.summary.includes("Elena Alt") &&
          r.bodyMd.includes("Important alt writing"),
      ),
    ).toBe(true);

    // Case C: deleting target entity removes its wiki page and cleans incoming wiki_links
    deleteEntity(db, eTarget.entity.id);
    const remainingPages = db
      .prepare("SELECT id FROM wiki_pages WHERE id = ?")
      .get(srcPage.page.id);
    expect(remainingPages).toBeUndefined();
    const danglingLinks = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM wiki_links WHERE target_type = 'entity' AND target_id = ?",
      )
      .get(eTarget.entity.id) as { cnt: number };
    expect(danglingLinks.cnt).toBe(0);

    // Case D: deleting Life Event removes its wiki page
    const le = createLifeEvent(db, {
      title: "Temp Event",
      startDate: "2026-12-10",
    });
    const lePage = createOrGetWikiPage(db, "life_event", le.event.id);
    deleteLifeEvent(db, le.event.id);
    expect(
      db.prepare("SELECT id FROM wiki_pages WHERE id = ?").get(lePage.page.id),
    ).toBeUndefined();

    // Demo mode rejects wiki mutations with 400
    const demoCreate = await apiJson<WikiPageDetailResponse>(
      baseUrl,
      "/api/deuxcer/wiki?mode=demo",
      {
        method: "POST",
        body: JSON.stringify({ targetType: "entity", targetId: 1 }),
      },
    );
    expect(demoCreate.status).toBe(400);
    expect(demoCreate.body.ok).toBe(false);
  });

  it("deduplicates wiki_links & prunes self-links on entity merge and restores wiki pages/revisions/links on Cleanup Relay Batch Undo", () => {
    // 1. Duplicate + self-link merge deduplication
    const eEllie = createEntity(db, { canonicalName: "Ellie Dup", entityType: "PERSON" });
    const eElena = createEntity(db, { canonicalName: "Elena Dup", entityType: "PERSON" });
    const eLinker = createEntity(db, { canonicalName: "Linker Dup", entityType: "PERSON" });

    const elenaPage = createOrGetWikiPage(db, "entity", eElena.entity.id);
    updateWikiPage(db, elenaPage.page.id, { bodyMd: "Mentions [[Ellie Dup]]." });
    const linkerPage = createOrGetWikiPage(db, "entity", eLinker.entity.id);
    updateWikiPage(db, linkerPage.page.id, {
      bodyMd: "Links to both [[Ellie Dup]] and [[Elena Dup]].",
    });

    mergeEntities(db, [eEllie.entity.id], eElena.entity.id);

    const incomingRows = db
      .prepare(
        "SELECT source_page_id FROM wiki_links WHERE target_type = 'entity' AND target_id = ?",
      )
      .all(eElena.entity.id) as Array<{ source_page_id: number }>;
    // Only ONE row from linkerPage; zero self-link from elenaPage
    expect(incomingRows.map((r) => Number(r.source_page_id))).toEqual([
      linkerPage.page.id,
    ]);

    // 2. Cleanup Relay Batch Undo restores blocklisted, archive-merged, and transfer-merged wiki pages + revisions + links
    const entA = createEntity(db, { canonicalName: "ArchiveSrc", entityType: "PERSON" });
    const entB = createEntity(db, { canonicalName: "ArchiveTgt", entityType: "PERSON" });
    const entD = createEntity(db, { canonicalName: "BlocklistedEnt", entityType: "ORG" });
    const entE = createEntity(db, { canonicalName: "TransferSrc", entityType: "FAC" });
    const entF = createEntity(db, { canonicalName: "TransferTgt", entityType: "FAC" });
    const entC = createEntity(db, { canonicalName: "ObserverEnt", entityType: "PERSON" });

    const pageA = createOrGetWikiPage(db, "entity", entA.entity.id);
    updateWikiPage(db, pageA.page.id, { bodyMd: "Body A original.", summary: "A v1" });
    const pageB = createOrGetWikiPage(db, "entity", entB.entity.id);
    updateWikiPage(db, pageB.page.id, { bodyMd: "Body B original.", summary: "B v1" });
    const pageD = createOrGetWikiPage(db, "entity", entD.entity.id);
    updateWikiPage(db, pageD.page.id, { bodyMd: "Body D original.", summary: "D v1" });
    const pageE = createOrGetWikiPage(db, "entity", entE.entity.id);
    updateWikiPage(db, pageE.page.id, { bodyMd: "Body E original.", summary: "E v1" });
    const pageC = createOrGetWikiPage(db, "entity", entC.entity.id);
    updateWikiPage(db, pageC.page.id, {
      bodyMd: "Observing [[ArchiveSrc]], [[BlocklistedEnt]], and [[TransferSrc]].",
    });

    const applied = applyCleanupPlan(
      db,
      {
        rawJson: "{}",
        priorityTier: "all_unreviewed",
        privacyMode: "names_only",
        approvedActions: [
          {
            action: "merge",
            entityId: entA.entity.id,
            targetEntityId: entB.entity.id,
            confidence: "high",
            reason: "Merge A into B",
          },
          {
            action: "blocklist",
            entityId: entD.entity.id,
            confidence: "high",
            reason: "Noise test",
          },
          {
            action: "merge",
            entityId: entE.entity.id,
            targetEntityId: entF.entity.id,
            confidence: "high",
            reason: "Merge E into F",
          },
        ],
      },
      () => new Date(currentTimeMs),
    );

    // Post-apply checks: A archived on B, D deleted, E transferred to F
    expect(
      listWikiRevisions(db, pageB.page.id).some((r) =>
        r.bodyMd.includes("Body A original."),
      ),
    ).toBe(true);
    expect(
      db.prepare("SELECT id FROM wiki_pages WHERE id = ?").get(pageD.page.id),
    ).toBeUndefined();
    expect(getWikiPageDetail(db, pageE.page.id).page.targetId).toBe(entF.entity.id);

    // Undo Cleanup Batch -> ALL wiki pages, revisions, and incoming links restored!
    currentTimeMs += 60_000;
    undoCleanupBatch(db, applied.batch.id, () => new Date(currentTimeMs));

    const restoredA = getWikiPageDetail(db, pageA.page.id);
    expect(restoredA.page.targetId).toBe(entA.entity.id);
    expect(restoredA.page.bodyMd).toBe("Body A original.");
    expect(restoredA.backlinks.map((b) => b.sourcePageId)).toContain(pageC.page.id);

    const restoredD = getWikiPageDetail(db, pageD.page.id);
    expect(restoredD.page.targetId).toBe(entD.entity.id);
    expect(restoredD.page.bodyMd).toBe("Body D original.");
    expect(restoredD.backlinks.map((b) => b.sourcePageId)).toContain(pageC.page.id);

    const restoredE = getWikiPageDetail(db, pageE.page.id);
    expect(restoredE.page.targetId).toBe(entE.entity.id);
    expect(restoredE.page.bodyMd).toBe("Body E original.");
    expect(restoredE.backlinks.map((b) => b.sourcePageId)).toContain(pageC.page.id);

    // Pre-merge archive revision on B was cleanly removed on undo
    const revsB = listWikiRevisions(db, pageB.page.id);
    expect(revsB).toHaveLength(1);
    expect(revsB[0]?.bodyMd).toBe("Body B original.");
  });
});
