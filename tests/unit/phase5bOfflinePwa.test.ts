import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { randomUuid, sha256HexSync } from "../../shared/cryptoUtils.js";
import { decideLwwSyncAction } from "../../shared/lwwSync.js";
import type { SqlDb, SqlInputValue, SqlStatement } from "../../shared/sqlDb.js";
import { buildDashboardResponse } from "../../server/src/analytics/aggregator.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { applyMigrations } from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import {
  createEntity,
  scanEntityMentions,
} from "../../server/src/repositories/entitiesRepository.js";
import {
  getDayDetail,
  queryExplorer,
} from "../../server/src/repositories/entriesRepository.js";
import {
  generateRagPrompt,
  planRagQuery,
} from "../../server/src/repositories/ragRepository.js";
import {
  createOrGetWikiPage,
  updateWikiPage,
} from "../../server/src/repositories/wikiRepository.js";

const SAMPLE_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-14,21:00,good,gym | reading,Energy: 6/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>Built universal SqlDb adapter with Elena.</li></ol></div>"',
  '2026-12-15,21:00,meh,reading,Energy: 4/7 points,Main,"<div><b>Probing thoughts/ideas:</b><ul><li>Offline OPFS sync feels instant.</li></ul></div>"',
].join("\n");

/**
 * Wraps a DatabaseSync behind the minimal `SqlDb` contract (simulating a
 * foreign runtime like browser SQLite-WASM that only implements `exec` & `prepare`).
 */
function createStrictSqlDbProxy(inner: SqlDb): SqlDb {
  return {
    exec(sql: string) {
      inner.exec(sql);
    },
    prepare(sql: string): SqlStatement {
      const st = inner.prepare(sql);
      return {
        get: (...params: SqlInputValue[]) => st.get(...params),
        all: (...params: SqlInputValue[]) => st.all(...params),
        run: (...params: SqlInputValue[]) => st.run(...params),
      };
    },
  };
}

describe("Phase 5 Part B — Universal Crypto, SqlDb Parity & LWW Arbitration", () => {
  it("matches node:crypto SHA-256 bit-for-bit across empty, ASCII, UTF-8 multibyte, multi-block, and binary inputs", () => {
    const cases: Array<string | Uint8Array> = [
      "",
      "abc",
      "DeuxCer offline-first SQLite-WASM!",
      "日本語と絵文字 🌿🚀✨ café naïve",
      "a".repeat(1024),
      "x".repeat(55), // boundary at 55 bytes (1 block)
      "x".repeat(56), // boundary at 56 bytes (2 blocks)
      "x".repeat(64), // exact block size
      new Uint8Array([0, 1, 2, 127, 128, 254, 255]),
    ];

    for (const input of cases) {
      const expected = crypto.createHash("sha256").update(input).digest("hex");
      expect(sha256HexSync(input)).toBe(expected);
    }

    const u1 = randomUuid();
    const u2 = randomUuid();
    expect(u1).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    );
    expect(u1).not.toBe(u2);
  });

  it("runs migrations, ingestion, analytics, FTS5 explorer, entities, wiki, and RAG identically through strict SqlDb interface", async () => {
    const rawDb = initializeDatabase(":memory:");
    const proxyDb = createStrictSqlDbProxy(rawDb);

    try {
      // Idempotent migration + seed via SqlDb
      expect(applyMigrations(proxyDb)).toEqual([]);
      seedBuiltinDefaults(proxyDb);

      const run = ingestCsvText(proxyDb, {
        csvText: SAMPLE_CSV,
        sourceType: "upload",
        sourceLabel: "parity.csv",
      });
      expect(run.rowsAdded).toBe(2);

      const dash = buildDashboardResponse(proxyDb, { range: "all" });
      expect(dash.summary.entryCount).toBe(2);
      expect(dash.summary.dayCount).toBe(2);

      const fts = queryExplorer(proxyDb, { q: "OPFS" });
      expect(fts.total).toBe(1);
      expect(fts.items[0]?.entryDate).toBe("2026-12-15");

      const day = getDayDetail(proxyDb, "2026-12-14");
      expect(day.entries).toHaveLength(1);

      const elena = createEntity(proxyDb, {
        canonicalName: "Elena",
        entityType: "PERSON",
      });
      const scan = scanEntityMentions(proxyDb, elena.entity.id);
      expect(scan.added).toBe(1);

      const wiki = createOrGetWikiPage(proxyDb, "entity", elena.entity.id);
      const updatedWiki = updateWikiPage(proxyDb, wiki.page.id, {
        bodyMd: "Collaborated on the universal SqlDb adapter on [2026-12-14].",
        summary: "Initial offline wiki note",
      });
      expect(updatedWiki.page.bodyMd).toContain("SqlDb");

      const plan = await planRagQuery(
        proxyDb,
        "What did Elena build in December 2026?",
      );
      expect(plan.resolvedEntities.some((e) => e.canonicalName === "Elena")).toBe(
        true,
      );
      const prompt = await generateRagPrompt(proxyDb, {
        question: "What did Elena build in December 2026?",
        plan: plan.plan,
      });
      expect(prompt.promptText).toContain("universal SqlDb adapter");
      expect(prompt.includedWikiPagesCount).toBe(1);
    } finally {
      rawDb.close();
    }
  });

  it("arbitrates clean fast-forward, initial sync, and up-to-date states", () => {
    // Both empty
    expect(
      decideLwwSyncAction({
        hasLocalDb: false,
        localDirty: false,
        localUpdatedAt: null,
        baseRemoteRevision: 0,
        localSyncedSha256: null,
        remoteExists: false,
        remoteRevision: 0,
        remoteUpdatedAt: null,
        remoteSha256: null,
      }),
    ).toMatchObject({ action: "noop", reason: "both_empty" });

    // Local has initial data, remote empty -> initial push
    expect(
      decideLwwSyncAction({
        hasLocalDb: true,
        localDirty: true,
        localEntryCount: 5,
        localUpdatedAt: "2026-12-30T10:00:00.000Z",
        baseRemoteRevision: 0,
        localSyncedSha256: null,
        remoteExists: false,
        remoteRevision: 0,
        remoteUpdatedAt: null,
        remoteSha256: null,
      }),
    ).toMatchObject({
      action: "push",
      isLwwOverride: false,
      saveLocalPrev: false,
      saveRemotePrev: false,
      reason: "initial_push",
    });

    // Fresh device with remote backup -> initial pull
    expect(
      decideLwwSyncAction({
        hasLocalDb: false,
        localDirty: false,
        localUpdatedAt: null,
        baseRemoteRevision: 0,
        localSyncedSha256: null,
        remoteExists: true,
        remoteRevision: 4,
        remoteUpdatedAt: "2026-12-30T10:00:00.000Z",
        remoteSha256: "a".repeat(64),
      }),
    ).toMatchObject({
      action: "pull",
      isLwwOverride: false,
      saveLocalPrev: false,
      reason: "initial_pull",
    });

    // Clean & identical -> noop
    expect(
      decideLwwSyncAction({
        hasLocalDb: true,
        localDirty: false,
        localUpdatedAt: "2026-12-30T10:00:00.000Z",
        baseRemoteRevision: 4,
        localSyncedSha256: "a".repeat(64),
        remoteExists: true,
        remoteRevision: 4,
        remoteUpdatedAt: "2026-12-30T10:00:00.000Z",
        remoteSha256: "a".repeat(64),
      }),
    ).toMatchObject({ action: "noop", reason: "up_to_date" });

    // Clean local behind remote -> fast-forward pull
    expect(
      decideLwwSyncAction({
        hasLocalDb: true,
        localDirty: false,
        localUpdatedAt: "2026-12-30T09:00:00.000Z",
        baseRemoteRevision: 4,
        localSyncedSha256: "a".repeat(64),
        remoteExists: true,
        remoteRevision: 5,
        remoteUpdatedAt: "2026-12-30T10:00:00.000Z",
        remoteSha256: "b".repeat(64),
      }),
    ).toMatchObject({
      action: "pull",
      isLwwOverride: false,
      saveLocalPrev: false,
      reason: "remote_fast_forward",
    });

    // Dirty local, remote unchanged -> fast-forward push
    expect(
      decideLwwSyncAction({
        hasLocalDb: true,
        localDirty: true,
        localUpdatedAt: "2026-12-30T10:05:00.000Z",
        baseRemoteRevision: 4,
        localSyncedSha256: "a".repeat(64),
        remoteExists: true,
        remoteRevision: 4,
        remoteUpdatedAt: "2026-12-30T10:00:00.000Z",
        remoteSha256: "a".repeat(64),
      }),
    ).toMatchObject({
      action: "push",
      isLwwOverride: false,
      saveRemotePrev: false,
      reason: "local_fast_forward",
    });
  });

  it("resolves diverged edits with Last-Write-Wins, 1-copy rolling prev snapshot flags, and clock-skew normalization", () => {
    // Diverged: local edited AFTER remote -> push_lww + save remote prev
    const localWins = decideLwwSyncAction({
      hasLocalDb: true,
      localDirty: true,
      localUpdatedAt: "2026-12-30T11:00:00.000Z",
      baseRemoteRevision: 4,
      localSyncedSha256: "a".repeat(64),
      remoteExists: true,
      remoteRevision: 5,
      remoteUpdatedAt: "2026-12-30T10:30:00.000Z",
      remoteSha256: "b".repeat(64),
    });
    expect(localWins).toMatchObject({
      action: "push_lww",
      winner: "local",
      isLwwOverride: true,
      saveLocalPrev: false,
      saveRemotePrev: true,
      reason: "lww_local_newer",
      toastMessage: "Synced — newer copy applied",
    });

    // Diverged: remote edited AFTER local -> pull_lww + save local prev
    const remoteWins = decideLwwSyncAction({
      hasLocalDb: true,
      localDirty: true,
      localUpdatedAt: "2026-12-30T10:15:00.000Z",
      baseRemoteRevision: 4,
      localSyncedSha256: "a".repeat(64),
      remoteExists: true,
      remoteRevision: 5,
      remoteUpdatedAt: "2026-12-30T10:30:00.000Z",
      remoteSha256: "b".repeat(64),
    });
    expect(remoteWins).toMatchObject({
      action: "pull_lww",
      winner: "remote",
      isLwwOverride: true,
      saveLocalPrev: true,
      saveRemotePrev: false,
      reason: "lww_remote_newer",
      toastMessage: "Synced — newer copy applied",
    });

    // Clock-skew protection: local phone clock is +5 min ahead of server (`clockSkewMs = -300_000`),
    // so local "10:32:00" is really "10:27:00" server time — remote "10:30:00" MUST win!
    const skewAdjusted = decideLwwSyncAction({
      hasLocalDb: true,
      localDirty: true,
      localUpdatedAt: "2026-12-30T10:32:00.000Z",
      baseRemoteRevision: 4,
      localSyncedSha256: "a".repeat(64),
      remoteExists: true,
      remoteRevision: 5,
      remoteUpdatedAt: "2026-12-30T10:30:00.000Z",
      remoteSha256: "b".repeat(64),
      clockSkewMs: -5 * 60 * 1000,
    });
    expect(skewAdjusted).toMatchObject({
      action: "pull_lww",
      winner: "remote",
      saveLocalPrev: true,
      reason: "lww_remote_newer",
    });
  });
});
