import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CloudSyncManifest } from "../../shared/types.js";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { MIGRATION_001_PHASE1_CORE } from "../../server/src/db/schema.js";
import { createHeuristicNerAdapter } from "../../server/src/entities/nerExtractor.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import type { DriveAppDataClient } from "../../server/src/sync/driveAppDataClient.js";

const ALICE_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-14,21:00,good,running,Energy: 6/7 points,Alice Day 1,"<div><b>Accomplishments for today:</b><ol><li>Alice completed marathon prep with Maya.</li></ol></div>"',
  '2026-12-15,21:00,rad,reading,Energy: 7/7 points,Alice Day 2,"<div><b>Grateful for:</b><ul><li>Sunny afternoon coffee.</li></ul></div>"',
].join("\n");

const BOB_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-20,20:00,meh,coding,Productivity: 5/7 points,Bob Day 1,"<div><b>Accomplishments for today:</b><ol><li>Bob deployed container cluster.</li></ol></div>"',
].join("\n");

interface InMemoryDriveBucket {
  backupGz: Buffer;
  manifest: CloudSyncManifest;
  modifiedTime: string;
}

function createSharedMockDrive(
  buckets: Map<string, InMemoryDriveBucket>,
  getGoogleSubByUserId: (userId: string) => string,
): DriveAppDataClient {
  return {
    async readManifest(userId) {
      const sub = getGoogleSubByUserId(userId);
      const bucket = buckets.get(sub);
      if (!bucket) return null;
      return {
        fileId: `manifest-${sub}`,
        manifest: bucket.manifest,
        modifiedTime: bucket.modifiedTime,
      };
    },
    async downloadBackupGz(userId) {
      const sub = getGoogleSubByUserId(userId);
      const bucket = buckets.get(sub);
      if (!bucket) return null;
      return {
        fileId: `backup-${sub}`,
        data: Buffer.from(bucket.backupGz),
        modifiedTime: bucket.modifiedTime,
      };
    },
    async uploadBackupAndManifest(userId, backupGz, manifest) {
      const sub = getGoogleSubByUserId(userId);
      const modifiedTime = new Date().toISOString();
      buckets.set(sub, {
        backupGz: Buffer.from(backupGz),
        manifest: { ...manifest },
        modifiedTime,
      });
      return {
        backupFileId: `backup-${sub}`,
        manifestFileId: `manifest-${sub}`,
        modifiedTime,
      };
    },
  };
}

function extractSetCookieValue(res: Response, name: string): string | null {
  const header = res.headers.get("set-cookie");
  if (!header) return null;
  const match = header.match(new RegExp(`${name}=([^;]+)`));
  return match ? `${name}=${match[1]}` : null;
}

describe("Multi-user Google OAuth & Drive appDataFolder Cloud Sync integration", () => {
  let tmpDir: string;
  let device1Dir: string;
  let device2Dir: string;
  let legacyDbPath: string;
  let legacyConfigPath: string;
  const sharedCloudBuckets = new Map<string, InMemoryDriveBucket>();

  let app1: AppInstance;
  let server1: http.Server;
  let baseUrl1: string;

  let app2: AppInstance;
  let server2: http.Server;
  let baseUrl2: string;

  const mockOAuthProfiles = new Map<
    string,
    { sub: string; email: string; name: string }
  >([
    [
      "code-alice",
      { sub: "google-sub-alice-001", email: "alice@example.com", name: "Alice" },
    ],
    [
      "code-bob",
      { sub: "google-sub-bob-002", email: "bob@example.com", name: "Bob" },
    ],
  ]);

  const mockOAuthFetch: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    if (url === "https://oauth2.googleapis.com/token") {
      const bodyStr = String(init.body ?? "");
      const params = new URLSearchParams(bodyStr);
      const code = params.get("code") ?? "";
      const profile = mockOAuthProfiles.get(code);
      if (!profile) {
        return new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          access_token: `access-for-${profile.sub}`,
          refresh_token: `refresh-for-${profile.sub}`,
          expires_in: 3600,
          scope:
            "openid email profile https://www.googleapis.com/auth/drive.appdata",
          token_type: "Bearer",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
      const authHeader = new Headers(init.headers).get("Authorization") ?? "";
      const token = authHeader.replace(/^Bearer\s+/i, "");
      for (const profile of mockOAuthProfiles.values()) {
        if (token === `access-for-${profile.sub}`) {
          return new Response(
            JSON.stringify({
              sub: profile.sub,
              email: profile.email,
              name: profile.name,
              picture: "https://example.com/avatar.png",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
      }
      return new Response("Unauthorized", { status: 401 });
    }
    return new Response("Not found", { status: 404 });
  };

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-auth-int-"));
    device1Dir = path.join(tmpDir, "device1");
    device2Dir = path.join(tmpDir, "device2");
    legacyDbPath = path.join(tmpDir, "legacy-deuxcer.db");
    legacyConfigPath = path.join(tmpDir, "legacy.local.json");

    // Seed isolated temp legacy DB + legacy config (never touching real data/deuxcer.db)
    const legDb = initializeDatabase(legacyDbPath);
    ingestCsvText(legDb, {
      csvText: ALICE_CSV,
      sourceType: "local_folder",
      sourceLabel: "legacy_daylio_2026_12_15.csv",
    });
    legDb.close();
    fs.writeFileSync(
      legacyConfigPath,
      JSON.stringify({
        gdriveFolderUrl:
          "https://drive.google.com/drive/folders/1LegacyFolderAbCdEfGhIjKlMn",
      }),
      "utf8",
    );

    let app1Ref: AppInstance | null = null;
    app1 = createApp({
      authMode: "google",
      dataDir: device1Dir,
      legacyDbPath,
      configPath: legacyConfigPath,
      allowLegacyClaim: true,
      clientDistDir: path.join(tmpDir, "no-dist"),
      oauthConfig: {
        clientId: "client-id-1",
        clientSecret: "client-secret-1",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      oauthFetch: mockOAuthFetch,
      driveClient: createSharedMockDrive(
        sharedCloudBuckets,
        (userId) => app1Ref!.authDb!.getUserById(userId)!.googleSub,
      ),
      nerAdapter: createHeuristicNerAdapter(),
      syncDebounceMs: 80,
    });
    app1Ref = app1;

    let app2Ref: AppInstance | null = null;
    app2 = createApp({
      authMode: "google",
      dataDir: device2Dir,
      legacyDbPath: null,
      allowLegacyClaim: false,
      clientDistDir: path.join(tmpDir, "no-dist"),
      oauthConfig: {
        clientId: "client-id-1",
        clientSecret: "client-secret-1",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      oauthFetch: mockOAuthFetch,
      driveClient: createSharedMockDrive(
        sharedCloudBuckets,
        (userId) => app2Ref!.authDb!.getUserById(userId)!.googleSub,
      ),
      syncDebounceMs: 80,
    });
    app2Ref = app2;

    await new Promise<void>((resolve) => {
      server1 = app1.app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl1 = `http://127.0.0.1:${(server1.address() as { port: number }).port}`;

    await new Promise<void>((resolve) => {
      server2 = app2.app.listen(0, "127.0.0.1", () => resolve());
    });
    baseUrl2 = `http://127.0.0.1:${(server2.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server1.close(() => resolve()));
    await new Promise<void>((resolve) => server2.close(() => resolve()));
    app1.close();
    app2.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  async function runOAuthSignIn(baseUrl: string, code: string): Promise<string> {
    const startRes = await fetch(`${baseUrl}/api/auth/google/start`, {
      redirect: "manual",
    });
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get("location") ?? "";
    const authUrl = new URL(location);
    expect(authUrl.origin).toBe("https://accounts.google.com");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("scope")).toContain(
      "https://www.googleapis.com/auth/drive.appdata",
    );
    const state = authUrl.searchParams.get("state")!;
    expect(state).toBeTruthy();

    const cbRes = await fetch(
      `${baseUrl}/api/auth/google/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { redirect: "manual" },
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("/?mode=live");
    const cookie = extractSetCookieValue(cbRes, "deuxcer_session");
    expect(cookie).toBeTruthy();

    // State replay must be rejected
    const replayRes = await fetch(
      `${baseUrl}/api/auth/google/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      { redirect: "manual" },
    );
    expect(replayRes.headers.get("location")).toContain("invalid_or_expired_state");

    return cookie!;
  }

  it("gates Live routes with 401 AUTH_REQUIRED while keeping Demo mode public and read-only", async () => {
    const meRes = await fetch(`${baseUrl1}/api/auth/me`);
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      ok: boolean;
      data: { authenticated: boolean; authRequired: boolean; googleOAuthConfigured: boolean };
    };
    expect(meBody.data.authenticated).toBe(false);
    expect(meBody.data.authRequired).toBe(true);
    expect(meBody.data.googleOAuthConfigured).toBe(true);

    const liveDash = await fetch(`${baseUrl1}/api/deuxcer/dashboard`);
    expect(liveDash.status).toBe(401);
    const liveDashBody = (await liveDash.json()) as { ok: false; error: { code: string } };
    expect(liveDashBody.error.code).toBe("AUTH_REQUIRED");

    const demoDash = await fetch(`${baseUrl1}/api/deuxcer/dashboard?mode=demo`);
    expect(demoDash.status).toBe(200);

    const demoOllama = await fetch(`${baseUrl1}/api/deuxcer/rag/ollama-config?mode=demo`);
    expect(demoOllama.status).toBe(200);

    const demoMut = await fetch(`${baseUrl1}/api/deuxcer/imports/reparse?mode=demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(demoMut.status).toBe(400);
  });

  it("isolates tenants per Google account, encrypts tokens at rest, and auto-syncs across devices", async () => {
    const aliceCookie1 = await runOAuthSignIn(baseUrl1, "code-alice");
    const bobCookie1 = await runOAuthSignIn(baseUrl1, "code-bob");

    // Verify refresh token is encrypted in auth.db (not stored as plaintext)
    const rawUserRow = app1.authDb!.db
      .prepare("SELECT encrypted_refresh_token FROM users WHERE email = ?")
      .get("alice@example.com") as { encrypted_refresh_token: string };
    expect(rawUserRow.encrypted_refresh_token).toMatch(/^v1:/);
    expect(rawUserRow.encrypted_refresh_token).not.toContain("refresh-for-google-sub-alice-001");

    // Alice uploads CSV + saves per-user Google Drive CSV folder URL
    const aliceUpload = await fetch(`${baseUrl1}/api/deuxcer/imports/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie1 },
      body: JSON.stringify({ filename: "alice.csv", csvText: ALICE_CSV }),
    });
    expect(aliceUpload.status).toBe(200);

    const aliceGdriveSave = await fetch(`${baseUrl1}/api/deuxcer/config/sources`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie1 },
      body: JSON.stringify({
        gdriveFolderUrl:
          "https://drive.google.com/drive/folders/1AliceFolderAbCdEfGhIjKl",
      }),
    });
    expect(aliceGdriveSave.status).toBe(200);

    // Bob's tenant is completely isolated (0 entries, no Drive URL)
    const bobDash = (await (
      await fetch(`${baseUrl1}/api/deuxcer/dashboard`, {
        headers: { Cookie: bobCookie1 },
      })
    ).json()) as { data: { summary: { entryCount: number } } };
    expect(bobDash.data.summary.entryCount).toBe(0);

    const bobCfg = (await (
      await fetch(`${baseUrl1}/api/deuxcer/config`, {
        headers: { Cookie: bobCookie1 },
      })
    ).json()) as { data: { gdriveFolderConfigured: boolean } };
    expect(bobCfg.data.gdriveFolderConfigured).toBe(false);

    // Wait for debounced auto-backup (80ms) on device 1 to push Alice's backup to Drive
    await new Promise((r) => setTimeout(r, 220));
    const aliceSyncAfter = (await (
      await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/status`, {
        headers: { Cookie: aliceCookie1 },
      })
    ).json()) as { data: { status: string; remoteRevision: number } };
    expect(aliceSyncAfter.data.status).toBe("synced");
    expect(aliceSyncAfter.data.remoteRevision).toBeGreaterThanOrEqual(1);

    // Sign into Device 2 as Alice -> onSignIn auto-pulls Alice's cloud backup!
    const aliceCookie2 = await runOAuthSignIn(baseUrl2, "code-alice");
    const dev2Dash = (await (
      await fetch(`${baseUrl2}/api/deuxcer/dashboard`, {
        headers: { Cookie: aliceCookie2 },
      })
    ).json()) as { data: { summary: { entryCount: number } } };
    expect(dev2Dash.data.summary.entryCount).toBe(2);

    const dev2Cfg = (await (
      await fetch(`${baseUrl2}/api/deuxcer/config`, {
        headers: { Cookie: aliceCookie2 },
      })
    ).json()) as { data: { gdriveFolderConfigured: boolean; gdriveUrlSource: string } };
    expect(dev2Cfg.data.gdriveFolderConfigured).toBe(true);
    expect(dev2Cfg.data.gdriveUrlSource).toBe("db");

    // Simulate divergence conflict: Device 2 edits & pushes, then Device 1 edits and attempts push
    await fetch(`${baseUrl2}/api/deuxcer/imports/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie2 },
      body: JSON.stringify({ filename: "bob-extra.csv", csvText: BOB_CSV }),
    });
    const dev2Push = await fetch(`${baseUrl2}/api/deuxcer/cloud-sync/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie2 },
      body: "{}",
    });
    expect(dev2Push.status).toBe(200);

    // Device 1 makes a local edit without pulling first -> push detects conflict
    await fetch(`${baseUrl1}/api/deuxcer/settings/moods`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: aliceCookie1 },
      body: JSON.stringify({ moods: [{ name: "blissful", score: 5 }] }),
    });
    const conflictPush = (await (
      await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/push`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie1 },
        body: "{}",
      })
    ).json()) as { data: { syncState: { status: string; conflict: { remoteEntryCount: number } } } };
    expect(conflictPush.data.syncState.status).toBe("conflict");
    expect(conflictPush.data.syncState.conflict.remoteEntryCount).toBe(3);

    // Resolve conflict by choosing cloud backup
    const resolved = (await (
      await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/resolve`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: aliceCookie1 },
        body: JSON.stringify({ resolution: "use_cloud" }),
      })
    ).json()) as { data: { syncState: { status: string }; importedEntries: number } };
    expect(resolved.data.syncState.status).toBe("synced");
    expect(resolved.data.importedEntries).toBe(3);

    // Export .db.gz from Alice and restore into Bob via multipart upload
    const exportRes = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/export`, {
      headers: { Cookie: aliceCookie1 },
    });
    expect(exportRes.status).toBe(200);
    const gzBytes = Buffer.from(await exportRes.arrayBuffer());
    expect(gzBytes[0]).toBe(0x1f);
    expect(gzBytes[1]).toBe(0x8b);

    const badRestoreForm = new FormData();
    badRestoreForm.append("file", new Blob(["not-sqlite"]), "bad.db");
    const badRestore = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/restore`, {
      method: "POST",
      headers: { Cookie: bobCookie1 },
      body: badRestoreForm,
    });
    expect(badRestore.status).toBe(400);

    const goodRestoreForm = new FormData();
    goodRestoreForm.append(
      "file",
      new Blob([gzBytes], { type: "application/gzip" }),
      "backup.db.gz",
    );
    const goodRestore = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/restore`, {
      method: "POST",
      headers: { Cookie: bobCookie1 },
      body: goodRestoreForm,
    });
    expect(goodRestore.status).toBe(200);

    const bobDashAfter = (await (
      await fetch(`${baseUrl1}/api/deuxcer/dashboard`, {
        headers: { Cookie: bobCookie1 },
      })
    ).json()) as { data: { summary: { entryCount: number } } };
    expect(bobDashAfter.data.summary.entryCount).toBe(3);

    // Logout invalidates session
    const logoutRes = await fetch(`${baseUrl1}/api/auth/logout`, {
      method: "POST",
      headers: { Cookie: bobCookie1 },
    });
    expect(logoutRes.status).toBe(200);
    const bobAfterLogout = await fetch(`${baseUrl1}/api/deuxcer/dashboard`, {
      headers: { Cookie: bobCookie1 },
    });
    expect(bobAfterLogout.status).toBe(401);
  });

  it("claims a legacy local DB read-only, preserves historical local_folder import runs, and migrates gdriveFolderUrl", async () => {
    const legacyBefore = fs.readFileSync(legacyDbPath);
    const { cookieHeader } = app1.createTestSession!({
      googleSub: "google-sub-legacy-claimer",
      email: "claimer@example.com",
      name: "Legacy Claimer",
    });

    const meRes = (await (
      await fetch(`${baseUrl1}/api/auth/me`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { data: { legacyLocalDbAvailable: boolean } };
    expect(meRes.data.legacyLocalDbAvailable).toBe(true);

    const claimRes = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/claim-legacy`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
    });
    expect(claimRes.status).toBe(200);
    const claimBody = (await claimRes.json()) as {
      ok: boolean;
      data: { importedEntries: number; migratedGdriveUrl: boolean };
    };
    expect(claimBody.data.importedEntries).toBe(2);
    expect(claimBody.data.migratedGdriveUrl).toBe(true);

    // Verify historical 'local_folder' import run remains readable
    const histBody = (await (
      await fetch(`${baseUrl1}/api/deuxcer/imports/history`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { data: { runs: Array<{ sourceType: string }> } };
    expect(histBody.data.runs[0].sourceType).toBe("local_folder");

    // Verify gdriveFolderUrl was migrated into SQLite app_settings
    const cfgBody = (await (
      await fetch(`${baseUrl1}/api/deuxcer/config`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { data: { gdriveFolderConfigured: boolean; gdriveUrlSource: string } };
    expect(cfgBody.data.gdriveFolderConfigured).toBe(true);
    expect(cfgBody.data.gdriveUrlSource).toBe("db");

    // Verify original legacy DB file was NOT modified byte-for-byte
    const legacyAfter = fs.readFileSync(legacyDbPath);
    expect(legacyAfter.equals(legacyBefore)).toBe(true);
  });

  it("blocks Demo SSRF probes, rejects JSON restore without hanging, sanitizes backslash returnTo, protects dirty pulls, and migrates pre-Phase-4 .db backups", async () => {
    // Bug 2: Unauthenticated Demo mode must reject outbound test endpoints
    const demoOllamaTest = await fetch(
      `${baseUrl1}/api/deuxcer/rag/ollama-config/test?mode=demo`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseUrl: "http://127.0.0.1:9" }),
      },
    );
    expect(demoOllamaTest.status).toBe(400);

    const demoGdriveTest = await fetch(
      `${baseUrl1}/api/deuxcer/config/sources/test?mode=demo`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          source: "gdrive",
          value: "https://drive.google.com/drive/folders/1AbCdEfGhIjKlMnOp",
        }),
      },
    );
    expect(demoGdriveTest.status).toBe(400);

    // Bug 7: Backslash returnTo open-redirect bypass is sanitized to /?mode=live
    const startEvil = await fetch(
      `${baseUrl1}/api/auth/google/start?returnTo=${encodeURIComponent("/\\evil.com")}`,
      { redirect: "manual" },
    );
    expect(startEvil.status).toBe(302);
    const evilState = new URL(startEvil.headers.get("location")!).searchParams.get("state")!;
    const evilCb = await fetch(
      `${baseUrl1}/api/auth/google/callback?code=code-alice&state=${encodeURIComponent(evilState)}`,
      { redirect: "manual" },
    );
    expect(evilCb.headers.get("location")).toBe("/?mode=live");

    const { user, cookieHeader } = app1.createTestSession!({
      googleSub: "google-sub-edge-tester",
      email: "edge@example.com",
      name: "Edge Tester",
      accessToken: "edge-access",
      refreshToken: "edge-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      tokenScopes: "openid email profile https://www.googleapis.com/auth/drive.appdata",
    });

    // Bug 3: JSON body sent to /cloud-sync/restore must return 400 immediately (never hang)
    const jsonRestore = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/restore`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: JSON.stringify({ bad: true }),
      signal: AbortSignal.timeout(3000),
    });
    expect(jsonRestore.status).toBe(400);

    // Pre-Phase-4 (Phase 1 schema 001_phase1_core only) .db restore must auto-migrate forward
    const phase1DbPath = path.join(tmpDir, "phase1-only.db");
    const p1Db = new DatabaseSync(phase1DbPath);
    p1Db.exec(MIGRATION_001_PHASE1_CORE);
    p1Db
      .prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)")
      .run("001_phase1_core", "2025-01-01T00:00:00.000Z");
    p1Db
      .prepare(
        "INSERT INTO moods (name, score, is_mapped, color_hex, sort_order, created_at, updated_at) VALUES ('good', 4, 1, '#84cc16', 1, '2025-01-01T00:00:00Z', '2025-01-01T00:00:00Z')",
      )
      .run();
    const moodRow = p1Db
      .prepare("SELECT id FROM moods WHERE name = 'good'")
      .get() as { id: number };
    p1Db
      .prepare(
        `INSERT INTO journal_entries (
           fingerprint, entry_date, entry_time, timestamp_iso, weekday, mood_id,
           is_main_journal, note_title, raw_note_html, plain_note_text,
           raw_activities_str, raw_scales_str, created_at, updated_at
         ) VALUES (
           'fp-p1-1', '2025-06-10', '21:00', '2025-06-10T21:00:00Z', 'Tuesday', ?,
           1, 'Legacy P1', '<div>Legacy note</div>', 'Legacy note',
           '', '', '2025-06-10T21:00:00Z', '2025-06-10T21:00:00Z'
         )`,
      )
      .run(moodRow.id);
    p1Db.close();

    const p1Form = new FormData();
    p1Form.append(
      "file",
      new Blob([fs.readFileSync(phase1DbPath)], { type: "application/octet-stream" }),
      "phase1-only.db",
    );
    const p1Restore = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/restore`, {
      method: "POST",
      headers: { Cookie: cookieHeader },
      body: p1Form,
    });
    expect(p1Restore.status).toBe(200);

    // Verify restored Phase 1 DB was migrated through Phase 4 (RAG/Wiki/Entities routes work)
    const p1Dash = (await (
      await fetch(`${baseUrl1}/api/deuxcer/dashboard`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { data: { summary: { entryCount: number } } };
    expect(p1Dash.data.summary.entryCount).toBe(1);

    const p1RagStatus = await fetch(
      `${baseUrl1}/api/deuxcer/rag/embeddings/status`,
      { headers: { Cookie: cookieHeader } },
    );
    expect(p1RagStatus.status).toBe(200);

    // Push rev 1 cleanly, then make a local edit (dirty=true, baseRev === remoteRev)
    const pushRes = await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: "{}",
    });
    expect(pushRes.status).toBe(200);

    app1.syncManager!.markDirty(user.id, user.googleSub);

    // Bug 5: pull without force while dirty (even at baseRev === remoteRev) MUST surface conflict
    const dirtyPull = (await (
      await fetch(`${baseUrl1}/api/deuxcer/cloud-sync/pull`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: "{}",
      })
    ).json()) as { data: { syncState: { status: string; conflict: { reason: string } | null } } };
    expect(dirtyPull.data.syncState.status).toBe("conflict");
    expect(dirtyPull.data.syncState.conflict?.reason).toMatch(/unsynced local changes/i);
  });

  it("preserves dirty state and schedules follow-up backup when an edit lands during an in-flight upload", async () => {
    const raceDir = path.join(tmpDir, "race-device");
    const buckets = new Map<string, InMemoryDriveBucket>();
    let releaseFirstUpload!: () => void;
    let firstUploadStarted!: () => void;
    let uploadCount = 0;

    const firstStartedPromise = new Promise<void>((resolve) => {
      firstUploadStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirstUpload = resolve;
    });

    const slowDrive: DriveAppDataClient = {
      async readManifest(userId) {
        const bucket = buckets.get(userId);
        if (!bucket) return null;
        return {
          fileId: "m-1",
          manifest: bucket.manifest,
          modifiedTime: bucket.modifiedTime,
        };
      },
      async downloadBackupGz(userId) {
        const bucket = buckets.get(userId);
        if (!bucket) return null;
        return {
          fileId: "b-1",
          data: Buffer.from(bucket.backupGz),
          modifiedTime: bucket.modifiedTime,
        };
      },
      async uploadBackupAndManifest(userId, backupGz, manifest) {
        uploadCount += 1;
        if (uploadCount === 1) {
          firstUploadStarted();
          await firstGate;
        }
        const modifiedTime = new Date().toISOString();
        buckets.set(userId, {
          backupGz: Buffer.from(backupGz),
          manifest: { ...manifest },
          modifiedTime,
        });
        return { backupFileId: "b-1", manifestFileId: "m-1", modifiedTime };
      },
    };

    const raceApp = createApp({
      authMode: "google",
      dataDir: raceDir,
      legacyDbPath: null,
      allowLegacyClaim: false,
      clientDistDir: path.join(tmpDir, "no-dist"),
      driveClient: slowDrive,
      syncDebounceMs: 60,
    });

    try {
      const { user } = raceApp.createTestSession!({
        googleSub: "google-sub-race-user",
        email: "race@example.com",
        name: "Race User",
        accessToken: "race-access",
        refreshToken: "race-refresh",
        tokenScopes: "openid email profile https://www.googleapis.com/auth/drive.appdata",
      });

      // Start first push (blocks inside slowDrive.uploadBackupAndManifest)
      const pushPromise = raceApp.syncManager!.push(user.id, user.googleSub);
      await firstStartedPromise;

      // Concurrent edit lands while first upload is still in flight!
      raceApp.syncManager!.markDirty(user.id, user.googleSub);

      // Allow first upload to complete
      releaseFirstUpload();
      const firstResult = await pushPromise;

      // Dirty flag MUST stay true so the concurrent edit is NOT lost
      expect(firstResult.syncState.dirty).toBe(true);
      expect(firstResult.syncState.status).toBe("dirty");

      // Debounced follow-up push automatically uploads the newer edit
      await new Promise((r) => setTimeout(r, 200));
      const finalState = raceApp.syncManager!.getStatus(user.id);
      expect(uploadCount).toBe(2);
      expect(finalState.dirty).toBe(false);
      expect(finalState.status).toBe("synced");
    } finally {
      raceApp.close();
    }
  });

  it("supports single-use localhost browser handoff and disables it in production", async () => {
    const { user, cookieHeader } = app1.createTestSession!({
      googleSub: "google-sub-handoff-user",
      email: "handoff@example.com",
      name: "Handoff User",
      accessToken: "handoff-access",
      refreshToken: "handoff-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
      tokenScopes: "openid email profile https://www.googleapis.com/auth/drive.appdata",
    });

    // Unauthenticated POST returns 401
    const unauthPost = await fetch(`${baseUrl1}/api/auth/local-handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(unauthPost.status).toBe(401);

    // Signed-in localhost user sees localDevHandoffAvailable = true
    const meBefore = (await (
      await fetch(`${baseUrl1}/api/auth/me`, {
        headers: { Cookie: cookieHeader },
      })
    ).json()) as { data: { localDevHandoffAvailable?: boolean } };
    expect(meBefore.data.localDevHandoffAvailable).toBe(true);

    // Mint single-use handoff link
    const handoffRes = await fetch(`${baseUrl1}/api/auth/local-handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookieHeader },
      body: "{}",
    });
    expect(handoffRes.status).toBe(200);
    const handoffBody = (await handoffRes.json()) as {
      ok: true;
      data: { url: string; expiresAt: string };
    };
    const token = new URL(handoffBody.data.url).searchParams.get("token")!;
    expect(token.length).toBeGreaterThan(16);

    // First GET redeems token into a fresh session cookie
    const redeem1 = await fetch(
      `${baseUrl1}/api/auth/local-handoff?token=${encodeURIComponent(token)}`,
      { redirect: "manual" },
    );
    expect(redeem1.status).toBe(302);
    expect(redeem1.headers.get("location")).toBe("/?mode=live");
    const transferredCookie = extractSetCookieValue(redeem1, "deuxcer_session");
    expect(transferredCookie).toBeTruthy();

    // Transferred cookie authenticates /api/auth/me as the same user
    const meAfter = (await (
      await fetch(`${baseUrl1}/api/auth/me`, {
        headers: { Cookie: transferredCookie! },
      })
    ).json()) as { data: { authenticated: boolean; user: { id: string } } };
    expect(meAfter.data.authenticated).toBe(true);
    expect(meAfter.data.user.id).toBe(user.id);

    // Replay of the exact same token fails cleanly
    const redeem2 = await fetch(
      `${baseUrl1}/api/auth/local-handoff?token=${encodeURIComponent(token)}`,
      { redirect: "manual" },
    );
    expect(redeem2.status).toBe(302);
    expect(redeem2.headers.get("location")).toBe("/?authError=handoff_expired");

    // Disabled completely in production
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const prodMe = (await (
        await fetch(`${baseUrl1}/api/auth/me`, {
          headers: { Cookie: cookieHeader },
        })
      ).json()) as { data: { localDevHandoffAvailable?: boolean } };
      expect(prodMe.data.localDevHandoffAvailable).toBe(false);

      const prodPost = await fetch(`${baseUrl1}/api/auth/local-handoff`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookieHeader },
        body: "{}",
      });
      expect(prodPost.status).toBe(404);

      const prodGet = await fetch(
        `${baseUrl1}/api/auth/local-handoff?token=fake-token-1234567890`,
        { redirect: "manual" },
      );
      expect(prodGet.status).toBe(404);
    } finally {
      if (prevNodeEnv === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
    }
  });
});
