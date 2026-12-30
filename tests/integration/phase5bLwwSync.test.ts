import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ApiResult,
  CloudSyncActionResponse,
  CloudSyncHeadResponse,
  CloudSyncManifest,
  CloudSyncSnapshotPushResponse,
  DashboardResponse,
} from "../../shared/types.js";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import { createCompressedSnapshot } from "../../server/src/sync/dbSnapshot.js";
import type { DriveAppDataClient } from "../../server/src/sync/driveAppDataClient.js";

function makeCsv(noteText: string, date = "2026-12-20"): string {
  return [
    "full_date,time,mood,activities,scales,note_title,note",
    `${date},21:00,good,reading,Energy: 6/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>${noteText}</li></ol></div>"`,
  ].join("\n");
}

function buildSnapshotGzBuffer(csvText: string): Buffer {
  const db = initializeDatabase(":memory:");
  try {
    ingestCsvText(db, {
      csvText,
      sourceType: "upload",
      sourceLabel: "seed.csv",
    });
    return createCompressedSnapshot(db).gzBuffer;
  } finally {
    db.close();
  }
}

describe("Phase 5 Part B — LWW Snapshot Sync & 1-Copy Rolling Safety Net Integration", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function startServerWithMockDrive() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-lww-int-"));
    let currentTime = Date.parse("2026-12-30T10:00:00.000Z");
    const now = () => new Date(currentTime);

    const driveStore: {
      primary: { backupGz: Buffer; manifest: CloudSyncManifest; modifiedTime: string } | null;
      prev: { backupGz: Buffer; modifiedTime: string } | null;
    } = { primary: null, prev: null };

    const mockDrive: DriveAppDataClient = {
      async readManifest() {
        if (!driveStore.primary) return null;
        return {
          fileId: "manifest-1",
          manifest: driveStore.primary.manifest,
          modifiedTime: driveStore.primary.modifiedTime,
        };
      },
      async downloadBackupGz() {
        if (!driveStore.primary) return null;
        return {
          fileId: "backup-1",
          data: Buffer.from(driveStore.primary.backupGz),
          modifiedTime: driveStore.primary.modifiedTime,
        };
      },
      async uploadBackupAndManifest(_userId, backupGz, manifest) {
        const modifiedTime = now().toISOString();
        driveStore.primary = {
          backupGz: Buffer.from(backupGz),
          manifest: { ...manifest },
          modifiedTime,
        };
        return {
          backupFileId: "backup-1",
          manifestFileId: "manifest-1",
          modifiedTime,
        };
      },
      async uploadPrevBackupGz(_userId, backupGz) {
        const modifiedTime = now().toISOString();
        driveStore.prev = {
          backupGz: Buffer.from(backupGz),
          modifiedTime,
        };
        return { fileId: "prev-1", modifiedTime };
      },
      async downloadPrevBackupGz() {
        if (!driveStore.prev) return null;
        return {
          fileId: "prev-1",
          data: Buffer.from(driveStore.prev.backupGz),
          modifiedTime: driveStore.prev.modifiedTime,
        };
      },
      async getPrevBackupMeta() {
        if (!driveStore.prev) return null;
        return {
          id: "prev-1",
          name: "deuxcer-backup-prev.db.gz",
          modifiedTime: driveStore.prev.modifiedTime,
          size: driveStore.prev.backupGz.length,
        };
      },
    };

    const appInstance: AppInstance = createApp({
      authMode: "google",
      dataDir: path.join(tmpDir, "data"),
      driveClient: mockDrive,
      oauthConfig: {
        clientId: "cid",
        clientSecret: "csec",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      now,
      syncDebounceMs: 60_000,
    });

    const server: http.Server = await new Promise((resolve) => {
      const s = appInstance.app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const session = appInstance.createTestSession!({
      googleSub: "lww-user-sub-1",
      email: "lww@example.com",
      name: "LWW Tester",
      accessToken: "acc",
      refreshToken: "ref",
      accessTokenExpiresAt: new Date(currentTime + 3600_000).toISOString(),
    });

    cleanups.push(async () => {
      await new Promise<void>((res) => server.close(() => res()));
      appInstance.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    return {
      baseUrl,
      cookie: session.cookieHeader,
      driveStore,
      advanceMs: (ms: number) => {
        currentTime += ms;
      },
      now,
    };
  }

  it("handles initial push, LWW local-newer override with rolling Drive prev archival, LWW remote-newer rejection, and prev recovery", async () => {
    const { baseUrl, cookie, driveStore, advanceMs, now } =
      await startServerWithMockDrive();

    // 1. Initial head shows empty workspace
    const head0Res = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/head`, {
      headers: { Cookie: cookie },
    });
    expect(head0Res.status).toBe(200);
    const head0 = (await head0Res.json()) as ApiResult<CloudSyncHeadResponse>;
    expect(head0.ok && head0.data.exists).toBe(false);

    // 2. Device A pushes initial snapshot (1 entry: "Device A initial")
    const snapA = buildSnapshotGzBuffer(makeCsv("Device A initial"));
    const push1Res = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/snapshot`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/gzip",
        "X-DeuxCer-Base-Revision": "0",
        "X-DeuxCer-Client-Updated-At": now().toISOString(),
      },
      body: new Uint8Array(snapA),
    });
    expect(push1Res.status).toBe(200);
    const push1 =
      (await push1Res.json()) as ApiResult<CloudSyncSnapshotPushResponse>;
    expect(push1.ok).toBe(true);
    if (!push1.ok) return;
    expect(push1.data.winner).toBe("local");
    expect(push1.data.revision).toBe(1);
    expect(driveStore.primary?.manifest.revision).toBe(1);

    // 3. Device B advances remote to rev 2 at T + 5 min (2 entries: "Device B rev 2")
    advanceMs(5 * 60_000);
    const snapB = buildSnapshotGzBuffer(
      [
        makeCsv("Device A initial", "2026-12-20"),
        '2026-12-21,21:00,rad,gym,,Main,"<div><b>Accomplishments for today:</b><ol><li>Device B rev 2</li></ol></div>"',
      ].join("\n"),
    );
    const push2Res = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/snapshot`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/gzip",
        "X-DeuxCer-Base-Revision": "1",
        "X-DeuxCer-Client-Updated-At": now().toISOString(),
      },
      body: new Uint8Array(snapB),
    });
    const push2 =
      (await push2Res.json()) as ApiResult<CloudSyncSnapshotPushResponse>;
    expect(push2.ok && push2.data.revision).toBe(2);

    // 4. Stale Device A tries to push an OLDER offline edit (based on rev 1, updated at T + 2 min < T + 5 min)
    //    -> Server LWW returns winner="remote" without overwriting rev 2!
    const snapAOlder = buildSnapshotGzBuffer(makeCsv("Stale offline edit"));
    const olderTs = new Date(now().getTime() - 3 * 60_000).toISOString();
    const pushStaleRes = await fetch(
      `${baseUrl}/api/deuxcer/cloud-sync/snapshot`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/gzip",
          "X-DeuxCer-Base-Revision": "1",
          "X-DeuxCer-Client-Updated-At": olderTs,
        },
        body: new Uint8Array(snapAOlder),
      },
    );
    const pushStale =
      (await pushStaleRes.json()) as ApiResult<CloudSyncSnapshotPushResponse>;
    expect(pushStale.ok).toBe(true);
    if (!pushStale.ok) return;
    expect(pushStale.data.winner).toBe("remote");
    expect(pushStale.data.isLwwOverride).toBe(true);
    expect(pushStale.data.revision).toBe(2);
    expect(driveStore.primary?.manifest.entryCount).toBe(2);

    // 5. Offline Device A makes a NEWER edit at T + 10 min (based on rev 1) -> LWW local wins!
    //    Server quietly archives rev 2 (2 entries) into deuxcer-backup-prev.db.gz before overwriting!
    advanceMs(5 * 60_000);
    const snapANewer = buildSnapshotGzBuffer(makeCsv("Newer Android offline edit"));
    const pushNewerRes = await fetch(
      `${baseUrl}/api/deuxcer/cloud-sync/snapshot`,
      {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/gzip",
          "X-DeuxCer-Base-Revision": "1",
          "X-DeuxCer-Client-Updated-At": now().toISOString(),
        },
        body: new Uint8Array(snapANewer),
      },
    );
    const pushNewer =
      (await pushNewerRes.json()) as ApiResult<CloudSyncSnapshotPushResponse>;
    expect(pushNewer.ok).toBe(true);
    if (!pushNewer.ok) return;
    expect(pushNewer.data.winner).toBe("local");
    expect(pushNewer.data.isLwwOverride).toBe(true);
    expect(pushNewer.data.prevSnapshotSaved).toBe(true);
    expect(pushNewer.data.revision).toBe(3);
    expect(pushNewer.data.entryCount).toBe(1);
    expect(driveStore.prev).not.toBeNull();

    // 6. Head reports hasRemotePrev === true, and prev-snapshot download succeeds
    const headAfterRes = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/head`, {
      headers: { Cookie: cookie },
    });
    const headAfter =
      (await headAfterRes.json()) as ApiResult<CloudSyncHeadResponse>;
    expect(headAfter.ok && headAfter.data.hasRemotePrev).toBe(true);

    const prevDlRes = await fetch(
      `${baseUrl}/api/deuxcer/cloud-sync/prev-snapshot`,
      { headers: { Cookie: cookie } },
    );
    expect(prevDlRes.status).toBe(200);
    expect(prevDlRes.headers.get("x-deuxcer-prev-source")).toBe("drive");

    // 7. Recover Previous Snapshot restores the archived rev 2 copy (2 entries)!
    const recRes = await fetch(
      `${baseUrl}/api/deuxcer/cloud-sync/recover-prev`,
      {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": "application/json" },
        body: "{}",
      },
    );
    expect(recRes.status).toBe(200);
    const rec = (await recRes.json()) as ApiResult<CloudSyncActionResponse>;
    expect(rec.ok && rec.data.action).toBe("recover_prev");
    expect(rec.ok && rec.data.importedEntries).toBe(2);

    const dashRes = await fetch(`${baseUrl}/api/deuxcer/dashboard`, {
      headers: { Cookie: cookie },
    });
    const dash = (await dashRes.json()) as ApiResult<DashboardResponse>;
    expect(dash.ok && dash.data.summary.entryCount).toBe(2);
  });

  it("rejects non-SQLite/corrupt payloads on POST /cloud-sync/snapshot with 400", async () => {
    const { baseUrl, cookie } = await startServerWithMockDrive();

    const badRes = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/snapshot`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        "Content-Type": "application/octet-stream",
      },
      body: Buffer.from("not a sqlite file", "utf8"),
    });
    expect(badRes.status).toBe(400);
  });

  it("returns matching X-DeuxCer-Sha256 from GET /cloud-sync/snapshot and GET /cloud-sync/head after Drive pull so clean clients do not loop-pull or false-conflict", async () => {
    const { baseUrl, cookie, driveStore, now } = await startServerWithMockDrive();

    // Seed Drive directly with a snapshot uploaded from another device (Device A)
    const dbA = initializeDatabase(":memory:");
    ingestCsvText(dbA, {
      csvText: makeCsv("Uploaded from Device A"),
      sourceType: "upload",
      sourceLabel: "deviceA.csv",
    });
    const snapA = createCompressedSnapshot(dbA, now);
    dbA.close();

    driveStore.primary = {
      backupGz: snapA.gzBuffer,
      manifest: {
        version: 1,
        revision: 7,
        sha256: snapA.sha256,
        sizeBytes: snapA.sizeBytes,
        entryCount: snapA.entryCount,
        updatedAt: snapA.createdAt,
        schemaVersion: snapA.schemaVersion,
      },
      modifiedTime: snapA.createdAt,
    };

    // Device B calls head (triggers server sync from Drive) and then pulls snapshot
    const headRes = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/head`, {
      headers: { Cookie: cookie },
    });
    expect(headRes.status).toBe(200);
    const head = (await headRes.json()) as ApiResult<CloudSyncHeadResponse>;
    expect(head.ok).toBe(true);
    if (!head.ok) return;
    expect(head.data.revision).toBe(7);
    expect(head.data.sha256).toBe(snapA.sha256);

    const snapRes = await fetch(`${baseUrl}/api/deuxcer/cloud-sync/snapshot`, {
      headers: { Cookie: cookie },
    });
    expect(snapRes.status).toBe(200);
    expect(snapRes.headers.get("x-deuxcer-revision")).toBe("7");
    expect(snapRes.headers.get("x-deuxcer-sha256")).toBe(head.data.sha256);
  });
});
