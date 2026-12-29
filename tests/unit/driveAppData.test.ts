import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import type { CloudSyncManifest } from "../../shared/types.js";
import { AuthDb } from "../../server/src/auth/authDb.js";
import {
  createDriveAppDataClient,
  DRIVE_BACKUP_FILENAME,
  DRIVE_MANIFEST_FILENAME,
} from "../../server/src/sync/driveAppDataClient.js";

describe("sync/driveAppDataClient unit tests", () => {
  const encKey = crypto.randomBytes(32);

  function createHarness(
    handler: (
      url: string,
      init: RequestInit,
      callIndex: number,
    ) => Promise<Response> | Response,
  ) {
    let nowMs = Date.parse("2026-12-29T10:00:00.000Z");
    const now = () => new Date(nowMs);
    const authDb = new AuthDb(":memory:", encKey, now);
    const user = authDb.upsertGoogleUser({
      googleSub: "sub-drive-test",
      email: "drive@example.com",
      name: "Drive User",
      accessToken: "initial-access-token",
      refreshToken: "initial-refresh-token",
      accessTokenExpiresAt: new Date(nowMs + 3600_000).toISOString(),
      tokenScopes: "openid email profile https://www.googleapis.com/auth/drive.appdata",
    });

    const calls: Array<{ url: string; method: string; authHeader: string | null }> = [];
    const fetchImpl: typeof fetch = async (input, init = {}) => {
      const url = String(input);
      const headers = new Headers(init.headers);
      calls.push({
        url,
        method: init.method ?? "GET",
        authHeader: headers.get("Authorization"),
      });
      return handler(url, init, calls.length - 1);
    };

    const client = createDriveAppDataClient({
      authDb,
      oauthConfig: {
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        redirectUri: "http://localhost/callback",
        publicBaseUrl: "http://localhost",
        configured: true,
      },
      fetchImpl,
      now,
    });

    return {
      authDb,
      user,
      client,
      calls,
      advanceMs: (delta: number) => {
        nowMs += delta;
      },
    };
  }

  it("uploads backup before manifest in spaces=appDataFolder and reads them back", async () => {
    const store = new Map<string, { id: string; name: string; content: Buffer; modifiedTime: string }>();
    let idSeq = 1;
    const uploadOrder: string[] = [];

    const h = createHarness(async (url, init) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/drive/v3/files" && (init.method ?? "GET") === "GET") {
        expect(parsed.searchParams.get("spaces")).toBe("appDataFolder");
        const q = parsed.searchParams.get("q") ?? "";
        const match = q.match(/name = '([^']+)'/);
        const name = match?.[1] ?? "";
        const found = [...store.values()].filter((f) => f.name === name);
        return new Response(
          JSON.stringify({
            files: found.map((f) => ({
              id: f.id,
              name: f.name,
              modifiedTime: f.modifiedTime,
              size: String(f.content.length),
            })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (parsed.pathname === "/upload/drive/v3/files" && init.method === "POST") {
        const raw = Buffer.from(init.body as Uint8Array);
        const text = raw.toString("utf8");
        const nameMatch = text.match(/"name":"([^"]+)"/);
        const name = nameMatch?.[1] ?? "unknown";
        expect(text).toContain('"parents":["appDataFolder"]');
        uploadOrder.push(name);
        const id = `file-${idSeq++}`;
        // Extract second multipart payload for read-back
        const parts = raw.toString("binary").split("\r\n\r\n");
        const payloadBinary = parts[2].split("\r\n--deuxcer_mp_")[0];
        const content = Buffer.from(payloadBinary, "binary");
        store.set(id, {
          id,
          name,
          content,
          modifiedTime: "2026-12-29T10:00:05.000Z",
        });
        return new Response(
          JSON.stringify({ id, modifiedTime: "2026-12-29T10:00:05.000Z" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }

      if (parsed.pathname.startsWith("/drive/v3/files/") && parsed.searchParams.get("alt") === "media") {
        const id = parsed.pathname.split("/").pop()!;
        const item = store.get(id);
        if (!item) return new Response("Not Found", { status: 404 });
        return new Response(new Uint8Array(item.content), { status: 200 });
      }

      return new Response("Unexpected", { status: 500 });
    });

    try {
      const manifest: CloudSyncManifest = {
        version: 1,
        revision: 1,
        sha256: "a".repeat(64),
        sizeBytes: 12,
        entryCount: 4,
        updatedAt: "2026-12-29T10:00:05.000Z",
        schemaVersion: "005_rag_generator",
      };
      const backupBuf = Buffer.from("gzip-payload");
      await h.client.uploadBackupAndManifest(h.user.id, backupBuf, manifest);

      // Backup MUST upload before manifest so manifest acts as commit marker
      expect(uploadOrder).toEqual([
        DRIVE_BACKUP_FILENAME,
        DRIVE_MANIFEST_FILENAME,
      ]);

      const readMan = await h.client.readManifest(h.user.id);
      expect(readMan?.manifest).toEqual(manifest);

      const downloaded = await h.client.downloadBackupGz(h.user.id);
      expect(downloaded?.data.equals(backupBuf)).toBe(true);
    } finally {
      h.authDb.close();
    }
  });

  it("refreshes expired access tokens automatically and marks reauth_required on invalid_grant", async () => {
    let revokeMode = false;
    const h = createHarness(async (url) => {
      if (url === "https://oauth2.googleapis.com/token") {
        if (revokeMode) {
          return new Response(
            JSON.stringify({
              error: "invalid_grant",
              error_description: "Token has been expired or revoked.",
            }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            access_token: "refreshed-access-token",
            expires_in: 3600,
            scope: "openid email profile https://www.googleapis.com/auth/drive.appdata",
            token_type: "Bearer",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ files: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    try {
      // Advance clock past access token expiry
      h.advanceMs(4000_000);
      const manifest = await h.client.readManifest(h.user.id);
      expect(manifest).toBeNull();
      expect(h.calls[0].url).toBe("https://oauth2.googleapis.com/token");
      expect(h.calls[1].authHeader).toBe("Bearer refreshed-access-token");

      // Advance again and simulate invalid_grant revocation
      revokeMode = true;
      h.advanceMs(4000_000);
      await expect(h.client.readManifest(h.user.id)).rejects.toThrow(
        /revoked|expired/i,
      );

      const syncState = h.authDb.getCloudSyncState(h.user.id, true);
      expect(syncState.status).toBe("reauth_required");
      const tokensAfter = h.authDb.getDecryptedTokens(h.user.id);
      expect(tokensAfter?.refreshToken).toBeNull();
    } finally {
      h.authDb.close();
    }
  });

  it("marks reauth_required on HTTP 403 insufficientPermissions and when drive.appdata scope was not granted", async () => {
    const h = createHarness(async () => {
      return new Response(
        JSON.stringify({
          error: {
            code: 403,
            message: "Request had insufficient authentication scopes.",
            errors: [{ reason: "insufficientPermissions" }],
          },
        }),
        { status: 403, headers: { "Content-Type": "application/json" } },
      );
    });

    try {
      await expect(h.client.readManifest(h.user.id)).rejects.toThrow(
        /drive\.appdata|reconnect/i,
      );
      expect(h.authDb.getCloudSyncState(h.user.id, true).status).toBe(
        "reauth_required",
      );

      // User who unchecked drive.appdata on Google's granular consent screen
      const noScopeUser = h.authDb.upsertGoogleUser({
        googleSub: "sub-no-drive-scope",
        email: "noscope@example.com",
        name: "No Scope",
        accessToken: "access-noscope",
        refreshToken: "refresh-noscope",
        accessTokenExpiresAt: new Date(
          Date.parse("2026-12-29T11:00:00.000Z"),
        ).toISOString(),
        tokenScopes: "openid email profile",
      });
      const initialCalls = h.calls.length;
      expect(h.authDb.getCloudSyncState(noScopeUser.id, true).status).toBe(
        "reauth_required",
      );
      await expect(h.client.readManifest(noScopeUser.id)).rejects.toThrow(
        /drive\.appdata|reconnect/i,
      );
      // Should reject locally without even issuing an outbound Drive HTTP call
      expect(h.calls.length).toBe(initialCalls);
    } finally {
      h.authDb.close();
    }
  });
});
