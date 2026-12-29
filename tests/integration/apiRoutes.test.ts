import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp, type AppInstance } from "../../server/src/app.js";

const SAMPLE_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-14,21:00,meh,gym | reading,Energy: 4/7 points,Main Day 1,"<div><b>Accomplishments for today:</b><ol><li>Shipped alpha build and wrote notes.</li></ol><b>Significant events today:</b><ul><li>Visited the park with friends.</li></ul></div>"',
  '2026-12-14,22:00,successful,reading,,,50% meaningful',
  '2026-12-15,21:00,good,gym,Energy: 6/7 points,Main Day 2,"<div><b>Accomplishments for today:</b><ol><li>Completed code review thoroughly.</li></ol></div>"',
].join("\n");

const MOCK_GDRIVE_EMBED_HTML = `
  <div id="entry-1AbCdEfGhIjKlMnOpQrStUvWxYz01">
    <a href="https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz01/view">
      <div class="flip-entry-title">daylio_export_2026_12_15.csv</div>
    </a>
  </div>
`;

describe("REST API routes integration", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-api-test-"));

    const mockGdriveFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("embeddedfolderview")) {
        return new Response(MOCK_GDRIVE_EMBED_HTML, {
          status: 200,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (url.includes("export=download")) {
        return new Response(SAMPLE_CSV, {
          status: 200,
          headers: { "Content-Type": "text/csv" },
        });
      }
      return new Response("Not Found", { status: 404 });
    };

    appInstance = createApp({
      dbPath: path.join(tmpDir, "test.db"),
      configPath: path.join(tmpDir, "config.json"),
      clientDistDir: path.join(tmpDir, "nonexistent-dist"),
      gdriveFetch: mockGdriveFetch,
    });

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

  it("serves health check and starts with empty live DB", async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      status: string;
      dbReady: boolean;
      entryCount: number;
      authMode: string;
      googleOAuthConfigured: boolean;
    };
    expect(body).toEqual({
      ok: true,
      status: "ok",
      dbReady: true,
      entryCount: 0,
      authMode: "none",
      googleOAuthConfigured: false,
    });
  });

  it("uploads CSV via JSON and multipart, records history, and reparses", async () => {
    const uploadRes = await fetch(`${baseUrl}/api/deuxcer/imports/upload`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: "sample.csv", csvText: SAMPLE_CSV }),
    });
    expect(uploadRes.status).toBe(200);
    const uploadBody = (await uploadRes.json()) as { ok: boolean; data: { rowsAdded: number } };
    expect(uploadBody.ok).toBe(true);
    expect(uploadBody.data.rowsAdded).toBe(3);

    // Multipart re-upload (idempotent => 0 added, 3 unchanged)
    const form = new FormData();
    form.append("file", new Blob([SAMPLE_CSV], { type: "text/csv" }), "multipart.csv");
    const mpRes = await fetch(`${baseUrl}/api/deuxcer/imports/upload`, {
      method: "POST",
      body: form,
    });
    expect(mpRes.status).toBe(200);
    const mpBody = (await mpRes.json()) as { ok: boolean; data: { rowsUnchanged: number } };
    expect(mpBody.data.rowsUnchanged).toBe(3);

    const histRes = await fetch(`${baseUrl}/api/deuxcer/imports/history?limit=10`);
    expect(histRes.status).toBe(200);
    const histBody = (await histRes.json()) as { ok: boolean; data: { runs: unknown[] } };
    expect(histBody.data.runs.length).toBe(2);

    const reparseRes = await fetch(`${baseUrl}/api/deuxcer/imports/reparse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(reparseRes.status).toBe(200);
    const reparseBody = (await reparseRes.json()) as { ok: boolean; data: { sourceType: string } };
    expect(reparseBody.data.sourceType).toBe("reparse");
  });

  it("returns dashboard analytics, weekly totalWordCount, carried-over day filters, and demo isolation", async () => {
    const weekRes = await fetch(`${baseUrl}/api/deuxcer/dashboard?granularity=week&moodMode=raw`);
    expect(weekRes.status).toBe(200);
    const weekBody = (await weekRes.json()) as {
      ok: boolean;
      data: {
        summary: { entryCount: number; dayCount: number; totalWordCount: number };
        trends: Array<{ avgWordCount: number; totalWordCount: number }>;
      };
    };
    expect(weekBody.data.summary.entryCount).toBe(3);
    expect(weekBody.data.summary.dayCount).toBe(2);
    expect(weekBody.data.trends).toHaveLength(1);
    expect(weekBody.data.trends[0].totalWordCount).toBe(weekBody.data.summary.totalWordCount);

    // Carried-over filter q=alpha&bulletTypes=accomplishment retains ALL entries on 2026-12-14 (2 entries)
    const carriedRes = await fetch(
      `${baseUrl}/api/deuxcer/dashboard?q=alpha&bulletTypes=accomplishment`,
    );
    const carriedBody = (await carriedRes.json()) as {
      ok: boolean;
      data: { summary: { entryCount: number; dayCount: number; avgMeaningfulness: number } };
    };
    expect(carriedBody.data.summary.dayCount).toBe(1);
    expect(carriedBody.data.summary.entryCount).toBe(2);
    expect(carriedBody.data.summary.avgMeaningfulness).toBe(50);

    // Demo mode is isolated from live DB
    const demoRes = await fetch(`${baseUrl}/api/deuxcer/dashboard?mode=demo`);
    expect(demoRes.status).toBe(200);
    const demoBody = (await demoRes.json()) as { ok: boolean; data: { meta: { mode: string; totalEntriesInDb: number } } };
    expect(demoBody.data.meta.mode).toBe("demo");
    expect(demoBody.data.meta.totalEntriesInDb).toBeGreaterThan(10);

    const healthAfter = (await (await fetch(`${baseUrl}/api/health`)).json()) as { entryCount: number };
    expect(healthAfter.entryCount).toBe(3);

    // Demo mutation rejected with 400
    const demoMutRes = await fetch(`${baseUrl}/api/deuxcer/imports/reparse?mode=demo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(demoMutRes.status).toBe(400);
  });

  it("serves explorer FTS5 + bulletTypes + singleDate and day detail (plus 400 on invalid date)", async () => {
    const expRes = await fetch(
      `${baseUrl}/api/deuxcer/explorer?q=alpha&bulletTypes=accomplishment`,
    );
    expect(expRes.status).toBe(200);
    const expBody = (await expRes.json()) as {
      ok: boolean;
      data: {
        total: number;
        items: Array<{ snippetSegments: Array<{ text: string; matched: boolean }> }>;
      };
    };
    expect(expBody.data.total).toBe(1);
    expect(expBody.data.items[0].snippetSegments.some((s) => s.matched && s.text.toLowerCase() === "alpha")).toBe(true);

    const sdRes = await fetch(`${baseUrl}/api/deuxcer/explorer?singleDate=2026-12-15`);
    const sdBody = (await sdRes.json()) as { ok: boolean; data: { total: number } };
    expect(sdBody.data.total).toBe(1);

    const dayRes = await fetch(`${baseUrl}/api/deuxcer/days/2026-12-14`);
    expect(dayRes.status).toBe(200);
    const dayBody = (await dayRes.json()) as {
      ok: boolean;
      data: { mainWordCount: number | null; entryCount: number };
    };
    expect(dayBody.data.entryCount).toBe(2);
    expect(dayBody.data.mainWordCount).toBeGreaterThan(0);

    const badDayRes = await fetch(`${baseUrl}/api/deuxcer/days/bad-date`);
    expect(badDayRes.status).toBe(400);
    const badDayBody = (await badDayRes.json()) as { ok: boolean; error: { code: string } };
    expect(badDayBody.ok).toBe(false);
    expect(badDayBody.error.code).toBe("BAD_REQUEST");
  });

  it("supports settings CRUD (moods, activity offsets, parsing validation) and config source testing", async () => {
    // Moods
    const moodsRes = await fetch(`${baseUrl}/api/deuxcer/settings/moods`);
    expect(moodsRes.status).toBe(200);
    const moodsBody = (await moodsRes.json()) as { ok: boolean; data: { moods: Array<{ name: string; score: number }> } };
    expect(moodsBody.data.moods.length).toBeGreaterThanOrEqual(19);

    const putMoodsRes = await fetch(`${baseUrl}/api/deuxcer/settings/moods`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ moods: [{ name: "ecstatic", score: 5 }] }),
    });
    expect(putMoodsRes.status).toBe(200);

    // Activities offset update + resetAll
    const actList = (await (await fetch(`${baseUrl}/api/deuxcer/settings/activities`)).json()) as {
      ok: boolean;
      data: { activities: Array<{ id: number; name: string; moodOffset: number }> };
    };
    const gym = actList.data.activities.find((a) => a.name === "gym")!;
    const updRes = await fetch(`${baseUrl}/api/deuxcer/settings/activities`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ updates: [{ id: gym.id, moodOffset: 0.5 }] }),
    });
    expect(updRes.status).toBe(200);

    const adjDash = (await (await fetch(`${baseUrl}/api/deuxcer/dashboard?moodMode=adjusted`)).json()) as {
      data: { summary: { avgMoodAdjusted: number; avgMoodRaw: number } };
    };
    expect(adjDash.data.summary.avgMoodAdjusted).toBeGreaterThan(adjDash.data.summary.avgMoodRaw);

    const resetRes = await fetch(`${baseUrl}/api/deuxcer/settings/activities`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resetAll: true }),
    });
    expect(resetRes.status).toBe(200);

    // Parsing rules: invalid regex rejected with 400
    const badRegexRes = await fetch(`${baseUrl}/api/deuxcer/settings/parsing`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        metricRules: [{ slug: "bad", label: "Bad", pattern: "([unclosed" }],
      }),
    });
    expect(badRegexRes.status).toBe(400);

    // Local folder sync is removed (rejected with 400)
    const badLocalSave = await fetch(`${baseUrl}/api/deuxcer/config/sources`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ localFolderPath: "/tmp/removed" }),
    });
    expect(badLocalSave.status).toBe(400);

    const badLocalTest = await fetch(`${baseUrl}/api/deuxcer/config/sources/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "local_folder" }),
    });
    expect(badLocalTest.status).toBe(400);

    // Config sources + per-user SQLite Google Drive folder URL test
    const gdriveUrl =
      "https://drive.google.com/drive/folders/1FolderIdAbCdEfGhIjKlMnOp";
    const cfgSave = await fetch(`${baseUrl}/api/deuxcer/config/sources`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ gdriveFolderUrl: gdriveUrl }),
    });
    expect(cfgSave.status).toBe(200);
    const cfgSaveBody = (await cfgSave.json()) as {
      ok: boolean;
      data: { gdriveFolderConfigured: boolean; gdriveUrlSource: string };
    };
    expect(cfgSaveBody.data.gdriveFolderConfigured).toBe(true);
    expect(cfgSaveBody.data.gdriveUrlSource).toBe("db");

    const cfgTest = await fetch(`${baseUrl}/api/deuxcer/config/sources/test`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "gdrive" }),
    });
    expect(cfgTest.status).toBe(200);
    const cfgTestBody = (await cfgTest.json()) as {
      ok: boolean;
      data: { reachable: boolean; latestFilename: string | null; detectedDate: string | null };
    };
    expect(cfgTestBody.data.reachable).toBe(true);
    expect(cfgTestBody.data.latestFilename).toBe("daylio_export_2026_12_15.csv");
    expect(cfgTestBody.data.detectedDate).toBe("2026-12-15");

    // Demo mode /config must NOT leak live configured Drive hints (FR-ING-05)
    const demoCfgRes = await fetch(`${baseUrl}/api/deuxcer/config?mode=demo`);
    expect(demoCfgRes.status).toBe(200);
    const demoCfgBody = (await demoCfgRes.json()) as {
      ok: boolean;
      data: {
        gdriveFolderConfigured: boolean;
        gdriveFolderHint: string | null;
        configWritable: boolean;
      };
    };
    expect(demoCfgBody.data.gdriveFolderConfigured).toBe(false);
    expect(demoCfgBody.data.gdriveFolderHint).toBeNull();
    expect(demoCfgBody.data.configWritable).toBe(false);
  });
});
