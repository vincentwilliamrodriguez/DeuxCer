import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { createHeuristicNerAdapter } from "../../server/src/entities/nerExtractor.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import { createCompressedSnapshot } from "../../server/src/sync/dbSnapshot.js";
import type { DriveAppDataClient } from "../../server/src/sync/driveAppDataClient.js";
import type { CloudSyncManifest } from "../../shared/types.js";

const E2E_CSV = [
  "full_date,time,mood,activities,scales,note_title,note",
  '2026-12-14,21:00,meh,gym | reading,Energy: 4/7 points | Productivity: 5/7 points,Main Day 1,"<div><b>Accomplishments for today:</b><ol><li>Shipped alpha test harness cleanly.</li></ol><b>Significant events today:</b><ul><li>Morning coffee walk with Elena.</li></ul></div>"',
  '2026-12-14,22:00,successful,reading,,,55% meaningful',
  '2026-12-15,21:00,good,gym,Energy: 6/7 points | Productivity: 6/7 points,Main Day 2,"<div><b>Accomplishments for today:</b><ol><li>Verified database migration integrity.</li></ol></div>"',
  '2026-12-16,21:00,meh,reading,Energy: 5/7 points | Productivity: 4/7 points,Main Day 3,"<div><b>Probing thoughts/ideas:</b><ul><li>Consistent testing catches regressions early.</li></ul></div>"',
].join("\n");

test.describe("DeuxCer Phase 1 + 1.1 E2E", () => {
  let tmpDir: string;
  let csvPath: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-"));
    csvPath = path.join(tmpDir, "daylio_export_2026_12_16.csv");
    fs.writeFileSync(csvPath, E2E_CSV, "utf8");

    appInstance = createApp({
      dbPath: path.join(tmpDir, "e2e.db"),
      configPath: path.join(tmpDir, "config.json"),
      clientDistDir: path.resolve("dist/client"),
      nerAdapter: createHeuristicNerAdapter(),
    });

    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("1. Demo mode dashboard, KPI cards, trend & heatmap toggles, and Raw/Adjusted switch", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByText("No Daylio entries imported yet")).toBeVisible();

    await page.getByTestId("mode-demo").click();
    await expect(page.getByTestId("summary-cards")).toBeVisible();
    await expect(page.getByTestId("summary-cards").locator(".dc-kpi-card")).toHaveCount(6);
    await expect(page.getByText("Avg Word Count")).toBeVisible();

    // Toggle TrendChart Words pill off and back on
    const wordsToggle = page.getByTestId("trend-words-toggle");
    await expect(wordsToggle).toHaveAttribute("aria-pressed", "true");
    await wordsToggle.click();
    await expect(wordsToggle).toHaveAttribute("aria-pressed", "false");
    await wordsToggle.click();
    await expect(wordsToggle).toHaveAttribute("aria-pressed", "true");

    // Toggle Calendar Heatmap to Words mode
    await page.getByTestId("heatmap-metric-words").click();
    await expect(page.getByText("Main journal word count")).toBeVisible();

    // Switch Adjusted -> Raw -> Adjusted
    await page.getByTestId("mood-mode-raw").click();
    await expect(page.getByTestId("kpi-mood")).toContainText("Raw");
    await page.getByTestId("mood-mode-adjusted").click();
    await expect(page.getByTestId("kpi-mood")).toContainText("Adj");

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("2. Live CSV upload via Import modal and Day Reader Drawer inspection", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await page.getByTestId("open-import-btn").click();
    await expect(page.getByRole("dialog", { name: /Import & Sync/i })).toBeVisible();

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles(csvPath);
    await expect(page.getByText("+4 added")).toBeVisible();

    await page.getByRole("button", { name: "Close import modal" }).click();
    await expect(page.getByTestId("kpi-entries")).toContainText("4 / 3");

    // Open Day Reader Drawer via Calendar Heatmap cell
    await page.getByTestId("heatmap-cell-2026-12-14").click();
    await expect(page.getByRole("dialog", { name: /Dec 14, 2026/i })).toBeVisible();
    await expect(page.getByTestId("drawer-word-count")).toContainText("words");
    await expect(page.getByText("Shipped alpha test harness cleanly.")).toBeVisible();

    await page.getByRole("button", { name: "Close day reader" }).click();

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("3. Explorer FTS5 + bulletType search, single-date Open Day, and Analyze in Overview carry-over", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await page.getByTestId("tab-explorer").click();

    await page.getByRole("group", { name: "Filter by bullet type" }).getByRole("button", { name: "Accomplishment" }).click();
    const searchInput = page.getByRole("searchbox", { name: "Search journal notes and bullets" });
    await searchInput.fill("alpha");

    await expect(page.locator("mark.dc-highlight").first()).toContainText(/alpha/i);

    // Single-date lookup + Open Day shortcut
    const singleDateInput = page.getByTestId("explorer-single-date");
    await singleDateInput.fill("2026-12-14");
    await page.getByTestId("explorer-open-day-btn").click();
    await expect(page.getByRole("dialog", { name: /Dec 14, 2026/i })).toBeVisible();
    await page.getByRole("button", { name: "Close day reader" }).click();

    // Clear single date, keep search + bullet filter, and carry over to Overview
    await page.getByRole("button", { name: "Clear single date" }).click();
    await page.getByTestId("analyze-in-overview-btn").click();

    await expect(page.getByTestId("tab-overview")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".dc-carried-bar")).toBeVisible();
    await expect(page.locator(".dc-carried-bar")).toContainText("alpha");
    await expect(page.getByTestId("kpi-entries")).toContainText("2 / 1");

    await page.locator(".dc-carried-bar").getByRole("button", { name: /Clear all/i }).click();
    await expect(page.locator(".dc-carried-bar")).toHaveCount(0);
    await expect(page.getByTestId("kpi-entries")).toContainText("4 / 3");

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("4. Settings Activity Offsets update Adjusted Mood and persist across reload", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("kpi-mood")).toContainText("3.50");

    await page.getByTestId("settings-btn").click();
    await page.getByRole("tab", { name: "Activity Offsets" }).click();

    const incGym = page.getByRole("button", { name: "Increase offset for gym" });
    await incGym.click();
    await incGym.click();
    await incGym.click();
    await incGym.click(); // +0.4 offset on gym (2 entries => +0.8 / 4 = +0.20 avg mood)

    await page.getByRole("button", { name: "Save Offsets" }).click();
    await expect(page.getByText(/Updated 1 activity mood offset/i)).toBeVisible();
    await page.getByRole("button", { name: "Close settings modal" }).click();

    await expect(page.getByTestId("kpi-mood")).toContainText("3.70");

    // Verify persistence across full reload
    await page.reload();
    await expect(page.getByTestId("kpi-mood")).toContainText("3.70");

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("5. Phase 2 Demo Mode: Entities directory, mentioning bullets drill-down, Life Events mood impact, and TrendChart markers", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal&mode=demo`);
    await expect(page.getByTestId("trend-events-toggle")).toBeVisible();

    // Switch to Entities tab
    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("entities-view")).toBeVisible();
    await expect(page.getByTestId("entities-directory")).toContainText("Elena");
    await expect(page.getByTestId("entity-mentions-list")).toBeVisible();

    // Verify DropdownSelect toolbar controls have chevrons and work interactively
    const sortTrigger = page.getByTestId("entities-sort-select");
    await expect(sortTrigger.locator(".dc-dropdown-chevron")).toBeVisible();
    await expect(
      page.getByTestId("entities-ner-scope-select").locator(".dc-dropdown-chevron"),
    ).toBeVisible();
    await sortTrigger.click();
    await page.getByTestId("entities-sort-select-menu").getByRole("option", { name: "Sort: Name" }).click();
    await expect(sortTrigger).toContainText("Sort: Name");

    // Verify ISO dates in First -> Last Seen never wrap mid-date across lines
    const dateTokenLineCounts = await page
      .getByTestId("entity-date-range")
      .locator(".dc-date-token")
      .evaluateAll((els) => els.map((el) => el.getClientRects().length));
    expect(dateTokenLineCounts.length).toBe(2);
    expect(dateTokenLineCounts.every((lines) => lines === 1)).toBe(true);

    // Open Cleanup Relay modal in Demo mode & verify privacy slider toggles snippets
    await page.getByTestId("open-cleanup-relay-btn").click();
    await expect(page.getByTestId("entity-cleanup-modal")).toBeVisible();
    const promptBox = page.getByTestId("cleanup-prompt-text");
    await expect(promptBox).not.toHaveValue(/"snippet"/);
    await page.getByTestId("cleanup-privacy-snippets").click();
    await expect(promptBox).toHaveValue(/"snippet"/);
    await page.getByRole("button", { name: "Close cleanup relay modal" }).click();

    // Switch to Events tab & verify Before/During/After Mood Impact + Daily Event Stream
    await page.getByTestId("tab-events").click();
    await expect(page.getByTestId("events-view")).toBeVisible();
    await expect(page.getByTestId("event-impact-section")).toBeVisible();
    await expect(page.getByTestId("impact-card-before")).toBeVisible();
    await expect(page.getByTestId("impact-card-during")).toBeVisible();
    await expect(page.getByTestId("impact-card-after")).toBeVisible();

    // Verify impact heading and subtitle stack vertically with gap (never side-by-side)
    const impactStackLayout = await page
      .locator(".dc-impact-title-stack")
      .evaluate((el) => {
        const title = el.querySelector(".dc-field-label")?.getBoundingClientRect();
        const sub = el.querySelector(".dc-muted-sm")?.getBoundingClientRect();
        if (!title || !sub) return null;
        return { gapY: sub.top - title.bottom, titleBottom: title.bottom, subTop: sub.top };
      });
    expect(impactStackLayout).not.toBeNull();
    expect(impactStackLayout!.gapY).toBeGreaterThanOrEqual(2);

    await page.getByTestId("impact-window-7").click();
    await expect(page.getByTestId("event-impact-section")).toContainText("7d before");

    await page.getByTestId("events-tab-daily").click();
    await expect(page.getByTestId("daily-events-stream")).toBeVisible();

    // Verify intermediate 1024px desktop/landscape layout keeps KPI deltas & impact rows intact
    await page.setViewportSize({ width: 1024, height: 800 });
    await page.getByTestId("events-tab-curated").click();
    await expect(page.getByTestId("event-impact-section")).toBeVisible();
    const impactRowGaps = await page
      .locator('[data-testid="impact-card-during"] .dc-impact-metric-row')
      .evaluateAll((rows) =>
        rows.map((row) => {
          const children = row.children;
          if (children.length < 2) return 0;
          const labelRect = children[0]!.getBoundingClientRect();
          const valRect = children[1]!.getBoundingClientRect();
          return valRect.left - labelRect.right;
        }),
      );
    expect(impactRowGaps.length).toBeGreaterThanOrEqual(2);
    expect(impactRowGaps.every((g) => g >= 6)).toBe(true);

    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("entity-detail-pane")).toBeVisible();
    await expect(page.getByTestId("entity-daily-timeline")).toBeVisible();
    await expect(page.getByTestId("entity-mentions-list").locator("mark.dc-highlight").first()).toBeVisible();
    // QoL: clicking a mentioning entry opens Day Reader with canonical/alias highlights + dismissible badge
    await page
      .getByTestId("entity-mentions-list")
      .locator("button.dc-date-link")
      .first()
      .click();
    const entityDayDrawer = page.locator(".dc-drawer");
    await expect(entityDayDrawer).toBeVisible();
    await expect(page.getByTestId("drawer-highlight-badge")).toBeVisible();
    await expect(entityDayDrawer.locator("mark.dc-highlight").first()).toBeVisible();
    await entityDayDrawer.getByRole("button", { name: "Close day reader" }).click();
    const deltaLinesAt1024 = await page
      .locator('[data-testid="entity-detail-pane"] .dc-p2-delta')
      .evaluateAll((els) =>
        els.map(
          (el) =>
            new Set(
              Array.from(el.getClientRects()).map((r) => Math.round(r.top)),
            ).size,
        ),
      );
    expect(deltaLinesAt1024.length).toBeGreaterThanOrEqual(1);
    expect(deltaLinesAt1024.every((lines) => lines === 1)).toBe(true);
    const dateTokenLinesAt1024 = await page
      .getByTestId("entity-date-range")
      .locator(".dc-date-token")
      .evaluateAll((els) => els.map((el) => el.getClientRects().length));
    expect(dateTokenLinesAt1024.every((lines) => lines === 1)).toBe(true);

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("6. Phase 2 Live Mode: Run NER, manual bullet tagging, Cleanup Relay apply & batch undo, and Life Event promotion onto Dashboard", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("entities-view")).toBeVisible();

    // 1. Run async NER job & wait for completion
    await page.getByTestId("run-ner-btn").click();
    await expect(page.getByTestId("ner-job-status")).toContainText("COMPLETED", {
      timeout: 10000,
    });
    await expect(page.getByTestId("entities-directory")).toContainText("Elena");

    // 2. Create a manual canonical entity & add alias via DropdownSelect
    await page.getByTestId("new-entity-btn").click();
    await page.getByTestId("create-entity-name").fill("Alpha Harness");
    await page.getByTestId("create-entity-type").click();
    await page.getByRole("option", { name: "Product" }).click();
    await page.getByTestId("create-entity-submit").click();
    await expect(page.getByTestId("entity-detail-pane")).toContainText("Alpha Harness");
    await expect(page.getByTestId("entity-detail-pane")).toContainText("Product");

    // Verify per-entity Scan Journals button works on Alpha Harness (0 matches)
    await page.getByTestId("entity-scan-journals-btn").click();
    await expect(page.getByTestId("entities-view")).toContainText(/Scanned journals for "Alpha Harness"/i);

    // 2b. Verify Mass Delete Low-Mention modal opens with blocklist checked by default
    await page.getByTestId("mass-delete-entities-btn").click();
    await expect(page.getByTestId("mass-delete-modal")).toBeVisible();
    await expect(page.getByTestId("mass-delete-blocklist-checkbox")).toBeChecked();
    await page.getByRole("button", { name: "Close mass delete modal" }).click();

    // 3. Open Cleanup Relay modal, verify single-word type labels in prompt, paste JSON plan, apply & undo
    await page.getByTestId("open-cleanup-relay-btn").click();
    await expect(page.getByTestId("entity-cleanup-modal")).toBeVisible();

    const promptVal = await page.getByTestId("cleanup-prompt-text").inputValue();
    expect(promptVal).toContain("GPE (Geopolitical)");
    expect(promptVal).toContain("FAC (Venue)");
    const elenaIdMatch = /"id":\s*(\d+),\s*"name":\s*"Elena"/.exec(promptVal);
    expect(elenaIdMatch).not.toBeNull();
    const elenaId = Number(elenaIdMatch![1]);

    const planJson = JSON.stringify({
      actions: [
        {
          action: "retype",
          entityId: elenaId,
          newType: "PERSON",
          confidence: "high",
          reason: "Confirmed person entity",
        },
      ],
    });
    await page.getByTestId("cleanup-json-input").fill(planJson);
    await page.getByTestId("cleanup-preview-btn").click();
    await expect(page.getByTestId("cleanup-high-tier")).toContainText("1/1 selected");

    await page.getByTestId("cleanup-apply-btn").click();
    await expect(page.getByTestId("entity-cleanup-modal")).toContainText("Applied cleanup batch");

    // Undo batch in History tab
    await page.getByTestId("cleanup-tab-history").click();
    await expect(page.getByTestId("cleanup-batch-history")).toContainText("applied");
    await page.getByRole("button", { name: /Undo Batch/i }).first().click();
    await expect(page.getByTestId("entity-cleanup-modal")).toContainText("Batch undone");
    await page.getByRole("button", { name: "Close cleanup relay modal" }).click();

    // 4. Promote daily event bullet into a Curated Life Event and verify marker on Overview TrendChart
    await page.getByTestId("tab-events").click();
    await page.getByTestId("events-tab-daily").click();
    await expect(page.getByTestId("daily-events-stream")).toContainText(
      "Morning coffee walk with Elena.",
    );
    await page.getByRole("button", { name: /Promote to Life Event/i }).first().click();
    await expect(page.getByTestId("create-life-event-form")).toBeVisible();
    await page.getByTestId("life-event-title-input").fill("Elena Coffee Milestone");
    await page.getByTestId("life-event-submit-btn").click();
    await expect(page.getByTestId("life-event-detail")).toContainText("Elena Coffee Milestone");

    // Verify marker appears on Overview TrendChart
    await page.getByTestId("tab-overview").click();
    await expect(page.getByTestId("trend-events-toggle")).toContainText("Life Events (1)");

    // 5. Open Day Reader Drawer and manually tag an entity on a bullet
    await page.getByTestId("heatmap-cell-2026-12-14").click();
    await expect(page.getByRole("dialog", { name: /Dec 14, 2026/i })).toBeVisible();
    await page.getByRole("button", { name: "+ Tag" }).first().click();
    await page.locator('input[placeholder="Entity name..."]').fill("Vitest");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("dialog", { name: /Dec 14, 2026/i })).toContainText("Vitest");

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("7. Phase 2 Responsive tablet layout (768px) & Entity-to-Event promotion with linked bullets", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto(`${baseUrl}?workspace=journal`);

    // Entities view at tablet width — no horizontal overflow
    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("entities-view")).toBeVisible();
    const overflowEntities = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowEntities).toBe(false);

    // Promote Elena entity to a Life Event and verify mentioning bullets are carried over
    await page.getByTestId("entities-directory").getByText("Elena").first().click();
    await expect(page.getByTestId("entity-detail-pane")).toContainText("Elena");
    await page.getByTestId("entity-promote-event-btn").click();
    await expect(page.getByTestId("create-life-event-form")).toBeVisible();
    await expect(page.getByTestId("create-life-event-form")).toContainText(
      /auto-link 1 bullet/i,
    );
    await page.getByTestId("life-event-title-input").fill("Elena Entity Milestone");
    await page.getByTestId("life-event-submit-btn").click();
    await expect(page.getByTestId("life-event-detail")).toContainText(
      "Elena Entity Milestone",
    );
    await expect(page.getByTestId("life-event-detail")).toContainText(
      "Linked Evidence Bullets (1)",
    );

    // Events view at tablet width — no horizontal overflow
    const overflowEvents = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowEvents).toBe(false);

    // Cleanup modal at tablet width — tabs render cleanly
    await page.getByTestId("tab-entities").click();
    await page.getByTestId("open-cleanup-relay-btn").click();
    await expect(page.getByTestId("entity-cleanup-modal")).toBeVisible();
    await page.getByRole("button", { name: "Close cleanup relay modal" }).click();

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("8. Phase 3 Personal Wiki: opt-in create, Prompt Relay + diff preview, TipTap + [[ autocomplete, custom facts, links/red-links, backlinks, revisions & 768px check", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}?workspace=journal`);

    // 1. Wiki tab starts with zero pages by default (FR-WIKI-01)
    await page.getByTestId("tab-wiki").click();
    await expect(page.getByTestId("wiki-hub-empty")).toBeVisible();

    // 2. Open Elena in Entities tab -> Create Wiki Page
    await page.getByTestId("tab-entities").click();
    await page.getByTestId("entities-directory").getByText("Elena").first().click();
    await expect(page.getByTestId("entity-wiki-btn")).toContainText("Create Wiki Page");
    await page.getByTestId("entity-wiki-btn").click();

    // 3. Split-anatomy page mounts Live Infobox + empty-body onboarding
    await expect(page.getByTestId("wiki-page-view")).toBeVisible();
    await expect(page.getByTestId("wiki-page-title")).toContainText("Elena");
    await expect(page.getByTestId("wiki-infobox")).toBeVisible();
    await expect(page.getByTestId("wiki-empty-onboarding")).toBeVisible();

    // 4. Open Prompt Relay -> Select from Template -> custom heading -> global instructions -> paste fenced MD -> Preview Diff -> Apply
    await page.getByTestId("wiki-onboarding-relay-btn").click();
    await expect(page.getByTestId("wiki-prompt-relay-modal")).toBeVisible();
    await page.getByTestId("wiki-relay-template-sections").click();
    await expect(page.getByTestId("wiki-template-picker")).toBeVisible();
    await page.getByTestId("wiki-custom-heading-input").fill("Shared Rituals");
    await page.getByTestId("wiki-custom-heading-add").click();
    await expect(page.getByTestId("wiki-token-meter")).toContainText(/est\. tokens/i);

    await page.getByTestId("wiki-toggle-instructions-btn").click();
    await page
      .getByTestId("wiki-custom-instructions-input")
      .fill("Keep prose crisp and grounded in dates.");
    await page.getByTestId("wiki-save-instructions-btn").click();
    await expect(page.getByTestId("wiki-relay-prompt-text")).toHaveValue(
      /Keep prose crisp and grounded in dates\./,
    );
    await expect(page.getByTestId("wiki-relay-prompt-text")).toHaveValue(
      /Shared Rituals/,
    );

    const fencedDraft = [
      "```json",
      JSON.stringify([{ label: "Focus", value: "Walking & Architecture" }], null, 2),
      "```",
      "",
      "Elena is a close walking and coffee collaborator documented on [2026-12-14].",
      "",
      "## Key Moments & Timeline",
      "",
      "- Morning coffee walk during [[Elena Coffee Milestone]] and alongside `[[Alpha Harness]]`.",
      "",
      "### Shared Rituals",
      "",
      "> [!NOTE]",
      "> High-energy conversations consistently lift daily mood.",
    ].join("\n");

    // Verify inline Step 2 error banner on invalid paste
    await page.getByTestId("wiki-relay-paste-input").fill("Not a valid relay response");
    await page.getByTestId("wiki-preview-diff-btn").click();
    await expect(page.getByTestId("wiki-paste-error")).toBeVisible();

    await page.getByTestId("wiki-relay-paste-input").fill(fencedDraft);
    await expect(page.getByTestId("wiki-paste-error")).toBeHidden();
    await page.getByTestId("wiki-preview-diff-btn").click();
    await expect(page.getByTestId("wiki-diff-preview")).toBeVisible();
    await expect(page.getByTestId("wiki-info-diff-preview")).toContainText("Walking & Architecture");
    await expect(page.getByTestId("wiki-diff-preview")).toContainText("[[Alpha Harness]]");

    await page.getByTestId("wiki-apply-draft-btn").click();
    await expect(page.getByTestId("wiki-prompt-relay-modal")).toBeHidden();

    // 5. Verify Title -> Lead -> TOC anatomy, Info facts from JSON, superscript [1] Day Reader citation, and unwrapped red link
    await expect(page.getByTestId("wiki-article-h1")).toContainText("Elena");
    await expect(page.getByTestId("wiki-custom-facts")).toContainText("Walking & Architecture");
    await expect(page.getByTestId("wiki-toc")).toBeVisible();
    await expect(page.getByTestId("wiki-toc")).toContainText("Key Moments & Timeline");
    await expect(page.getByTestId("wiki-toc")).toContainText("Shared Rituals");

    // Verify superscript citation text is [1] and opens Day Reader
    await expect(page.getByTestId("wiki-cite-2026-12-14")).toContainText("[1]");
    await page.getByTestId("wiki-cite-2026-12-14").click();
    await expect(page.getByRole("dialog", { name: /Dec 14, 2026/i })).toBeVisible();
    await page.getByRole("button", { name: "Close day reader" }).click();

    // Verify Alpha Harness renders as an uncreated red link and navigates to Entities
    const alphaRedLink = page.locator(".dc-wiki-link.is-redlink", {
      hasText: "Alpha Harness",
    });
    await expect(alphaRedLink).toBeVisible();
    await alphaRedLink.click();
    await expect(page.getByTestId("entities-view")).toBeVisible();
    await expect(page.getByTestId("entity-detail-pane")).toContainText("Alpha Harness");

    // 6. Return to Elena Wiki page via Open Wiki Page button & pin a Custom Fact
    await page.getByTestId("entities-directory").getByText("Elena").first().click();
    await expect(page.getByTestId("entity-wiki-btn")).toContainText("Open Wiki Page");
    await page.getByTestId("entity-wiki-btn").click();

    await page.getByTestId("wiki-add-fact-btn").click();
    await page.getByTestId("wiki-fact-label-input").fill("Role");
    await page.getByTestId("wiki-fact-value-input").fill("Walking Partner");
    await page.getByTestId("wiki-fact-save-btn").click();
    await expect(page.getByTestId("wiki-custom-facts")).toContainText("Walking Partner");

    // 7. Edit via TipTap WYSIWYG (reactive toolbar + [[ autocomplete in contenteditable) + Raw Markdown toggle
    await page.getByTestId("wiki-edit-btn").click();
    const tiptap = page.getByTestId("wiki-tiptap-editor");
    await expect(tiptap).toBeVisible();
    await tiptap.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.press("Enter");
    // Verify TipTap v3 toolbar reacts immediately on empty-caret toggle
    await page.getByTestId("wiki-toolbar-bold").click();
    await expect(page.getByTestId("wiki-toolbar-bold")).toHaveClass(/is-active/);
    await page.getByTestId("wiki-toolbar-bold").click();
    await expect(page.getByTestId("wiki-toolbar-bold")).not.toHaveClass(/is-active/);

    await page.keyboard.type("WYSIWYG link test: [[Vit");
    await expect(page.getByTestId("wiki-link-autocomplete")).toBeVisible();
    await expect(page.getByTestId("wiki-link-autocomplete")).toContainText("Vitest");
    await page.keyboard.press("Enter");
    await expect(tiptap).toContainText("[[Vitest]]");

    // Toggle to Raw Markdown and verify canonical Markdown sync
    await page.getByTestId("wiki-raw-toggle").click();
    await expect(page.getByTestId("wiki-raw-textarea")).toHaveValue(/\[\[Vitest\]\]/);
    await page.getByTestId("wiki-edit-summary-input").fill("Manual TipTap edit");
    await page.getByTestId("wiki-editor-save-btn").click();
    await expect(page.getByTestId("wiki-article-body")).toContainText("Vitest");

    // 8. Create a second Wiki page on Life Event "Elena Coffee Milestone" linking [[Elena]] -> verify Backlinks & active link
    await page.getByTestId("tab-events").click();
    await page.getByText("Elena Coffee Milestone").first().click();
    await expect(page.getByTestId("life-event-wiki-btn")).toContainText("Create Wiki Page");
    await page.getByTestId("life-event-wiki-btn").click();
    await expect(page.getByTestId("wiki-page-title")).toContainText("Elena Coffee Milestone");
    await page.getByTestId("wiki-onboarding-write-btn").click();
    await page.getByTestId("wiki-raw-toggle").click();
    await page
      .getByTestId("wiki-raw-textarea")
      .fill("Memorable walk with [[Elena]] on [2026-12-14].");
    await page.getByTestId("wiki-editor-save-btn").click();

    // Active [[Elena]] link navigates directly to Elena's Wiki page, which now lists Backlinks (1)
    const activeElenaLink = page.locator(".dc-wiki-link.is-active", {
      hasText: "Elena",
    });
    await expect(activeElenaLink).toBeVisible();
    await activeElenaLink.click();
    await expect(page.getByTestId("wiki-page-title")).toContainText("Elena");
    await expect(page.getByTestId("wiki-backlinks")).toContainText("Backlinks (1)");
    await expect(page.getByTestId("wiki-backlinks")).toContainText("Elena Coffee Milestone");

    // 9. Open Revisions (hides body & backlinks) & 1-click Restore the Prompt Relay draft revision
    await page.getByTestId("wiki-revisions-btn").click();
    await expect(page.getByTestId("wiki-revisions-panel")).toBeVisible();
    await expect(page.getByTestId("wiki-article-body")).toBeHidden();
    await expect(page.getByTestId("wiki-backlinks")).toBeHidden();
    await page
      .getByTestId("wiki-revisions-panel")
      .getByText("Full Prompt Relay draft")
      .click();
    await page.getByRole("button", { name: /Restore Revision/i }).click();
    await page.getByTestId("wiki-revisions-back-btn").click();
    await expect(page.getByTestId("wiki-article-body")).not.toContainText("WYSIWYG link test");

    // 10. Settings modal -> Wiki tab displays saved global custom instructions AND Wiki Typography controls
    await page.getByTestId("settings-btn").click();
    await page
      .getByRole("tablist", { name: "Settings sections" })
      .getByRole("tab", { name: "Wiki" })
      .click();
    await expect(page.getByTestId("settings-wiki-instructions-input")).toHaveValue(
      "Keep prose crisp and grounded in dates.",
    );
    await expect(page.getByTestId("settings-wiki-typo-preview")).toBeVisible();
    await page.getByTestId("settings-wiki-align-left").click();
    await page.getByTestId("settings-wiki-save-btn").click();
    await expect(page.getByRole("button", { name: "Close settings modal" })).toBeVisible();
    await page.getByRole("button", { name: "Close settings modal" }).click();

    // 10b. Verify +N new mentions staleness & Incremental Update in-browser
    // Tag Elena onto an unmentioned bullet via Day Reader Drawer on 2026-12-14
    await page.getByTestId("wiki-cite-2026-12-14").click();
    const dayDialog = page.getByRole("dialog", { name: /Dec 14, 2026/i });
    await expect(dayDialog).toBeVisible();
    const addTagBtns = dayDialog.getByRole("button", { name: "+ Tag" });
    await addTagBtns.last().click();
    await dayDialog.getByPlaceholder("Entity name...").fill("Elena");
    await dayDialog.getByRole("button", { name: "Add", exact: true }).click();
    await dayDialog.getByRole("button", { name: "Close day reader" }).click();

    // Navigate to Wiki Hub -> filter by "Has new mentions" -> open Elena -> click +N staleness pill -> Incremental Update
    await page.getByTestId("wiki-back-to-hub-btn").click();
    await expect(page.getByTestId("wiki-hub-stale-filter")).toContainText("(1)");
    await page.getByTestId("wiki-hub-stale-filter").click();
    await expect(page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card")).toHaveCount(1);
    await page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card").first().click();
    await expect(page.getByTestId("wiki-stale-badge")).toBeVisible();
    await page.getByTestId("wiki-stale-badge").click();
    await expect(page.getByTestId("wiki-prompt-relay-modal")).toBeVisible();
    await expect(page.getByTestId("wiki-relay-mode-incremental")).toHaveClass(/is-active/);
    await expect(page.getByTestId("wiki-relay-prompt-text")).toHaveValue(/Existing Wiki Article/);
    await page.getByRole("button", { name: "Close wiki prompt relay modal" }).click();

    // 11. Wiki Hub shows 2 created pages, Life Event category chips work, & tablet 768px layout has zero horizontal overflow
    await page.setViewportSize({ width: 768, height: 900 });
    const overflowPage = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowPage).toBe(false);

    await page.getByTestId("wiki-back-to-hub-btn").click();
    await page.getByTestId("wiki-hub-stale-filter").click(); // clear stale filter
    await expect(page.getByTestId("wiki-hub-grid")).toBeVisible();
    await expect(page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card")).toHaveCount(2);

    // Filter by Life Events -> verify category chips render
    await page.getByRole("group", { name: "Filter wiki target type" }).getByRole("button", { name: "Life Events" }).click();
    await expect(page.getByTestId("wiki-hub-cat-social")).toBeVisible();
    await expect(page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card")).toHaveCount(1);
    await page.getByRole("group", { name: "Filter wiki target type" }).getByRole("button", { name: "All" }).click();
    await expect(page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card")).toHaveCount(2);

    const overflowHub = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowHub).toBe(false);

    // 12. Deleting a Wiki page deletes only the wiki article while preserving the underlying Life Event
    await page
      .getByTestId("wiki-hub-grid")
      .locator(".dc-wiki-hub-card-title", { hasText: "Elena Coffee Milestone" })
      .click();
    await page.getByTestId("wiki-delete-btn").click();
    await page.getByTestId("wiki-confirm-delete-btn").click();
    await expect(page.getByTestId("wiki-hub-grid").locator(".dc-wiki-hub-card")).toHaveCount(1);
    await page.getByTestId("tab-events").click();
    await expect(page.getByText("Elena Coffee Milestone").first()).toBeVisible();

    // Allow only the single intentional HTTP 400 from the invalid-paste inline error test
    const unexpectedErrors = consoleErrors.filter(
      (msg) => !msg.includes("status of 400 (Bad Request)"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("9. Phase 4 Glass-Box RAG Prompt Generator: floating Ask button, editable Retrieval Plan, Evidence Preview, Day Reader layering, Exclude/Pin, Hybrid index, Presets, Demo & 768px", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}?workspace=journal`);

    // 1. Fixed bottom-right floating Ask button is visible across tabs (Overview & Explorer)
    const askFab = page.getByTestId("floating-ask-btn");
    await expect(askFab).toBeVisible();
    await page.getByTestId("tab-explorer").click();
    await expect(askFab).toBeVisible();
    await askFab.click();

    const modal = page.getByTestId("ask-rag-modal");
    await expect(modal).toBeVisible();
    await expect(page.getByTestId("rag-embed-status")).toHaveCount(0);

    // 2. Multi-line question textarea supports Shift+Enter newlines, and deterministic planning extracts entity/wiki/keywords/date
    const questionInput = page.getByTestId("rag-question-input");
    const questionTag = await questionInput.evaluate((el) => el.tagName.toLowerCase());
    expect(questionTag).toBe("textarea");
    await questionInput.click();
    await questionInput.fill("What happened with Elena and testing");
    await questionInput.press("Shift+Enter");
    await page.keyboard.type("in December 2026?");
    await expect(questionInput).toHaveValue("What happened with Elena and testing\nin December 2026?");
    await page.getByTestId("rag-plan-btn").click();

    await expect(page.getByTestId("rag-entities-chips")).toContainText("Elena");
    await expect(page.getByTestId("rag-wiki-chips")).toContainText("Elena");
    await expect(page.getByTestId("rag-keywords-chips")).toContainText("testing");
    await expect(page.getByTestId("rag-dates-chips")).toContainText("2026-12-01 → 2026-12-31");
    await expect(page.getByTestId("rag-token-meter")).toContainText(/est\. tokens/i);
    await expect(page.getByTestId("rag-prompt-output")).toHaveValue(/## Stats Snapshot/);
    await expect(page.getByTestId("rag-prompt-output")).toHaveValue(/## Personal Wiki Context/);

    // 3. Manual chip editing (add keyword) & toggle Stats Snapshot off/on
    await page.getByTestId("rag-add-keyword-input").fill("migration");
    await page.getByTestId("rag-add-keyword-btn").click();
    await expect(page.getByTestId("rag-keywords-chips")).toContainText("migration");

    await page.getByTestId("rag-toggle-stats").uncheck();
    await expect(page.getByTestId("rag-prompt-output")).not.toHaveValue(/## Stats Snapshot/);
    await page.getByTestId("rag-toggle-stats").check();
    await expect(page.getByTestId("rag-prompt-output")).toHaveValue(/## Stats Snapshot/);

    // 4. Collapsible Retrieved Evidence Preview -> clickable date opens Day Reader Drawer ON TOP
    await page.getByTestId("rag-evidence-toggle").click();
    const evidenceList = page.getByTestId("rag-evidence-list");
    await expect(evidenceList).toBeVisible();
    const initialCount = await evidenceList.locator(".dc-rag-evidence-item").count();
    expect(initialCount).toBeGreaterThanOrEqual(2);

    await page.getByTestId("rag-evidence-date-2026-12-14").first().click();
    const dayDialog = page.getByRole("dialog", { name: /Dec 14, 2026/i });
    await expect(dayDialog).toBeVisible();
    await dayDialog.getByRole("button", { name: "Close day reader" }).click();
    // Ask modal remains open beneath Day Reader
    await expect(modal).toBeVisible();

    // 5. 1-click Full Day pin & 1-click Exclude (×) update evidence & restore cleanly
    const firstItem = evidenceList.locator(".dc-rag-evidence-item").first();
    await firstItem.getByRole("button", { name: "Full Day" }).click();
    await expect(page.getByTestId("rag-packing-bar")).toContainText("2026-12-14");
    await firstItem.getByRole("button", { name: /Exclude bullet/i }).click();
    await expect(page.getByTestId("rag-restore-excluded-btn")).toContainText(
      "Restore 1 excluded",
    );
    await page.getByTestId("rag-restore-excluded-btn").click();
    await expect(page.getByTestId("rag-restore-excluded-btn")).toBeHidden();

    // 6. Save Query Preset -> update it -> close & reopen modal -> reload preset
    await page.getByTestId("rag-save-preset-btn").click();
    await page.getByTestId("rag-preset-name-input").fill("Elena Dec Check-In");
    await page.getByTestId("rag-preset-confirm-save").click();
    await expect(page.getByTestId("rag-preset-select")).toContainText("Elena Dec Check-In");
    await expect(page.getByTestId("rag-update-preset-btn")).toBeVisible();
    await page.getByTestId("rag-update-preset-btn").click();
    await expect(page.getByTestId("rag-notice-alert")).toContainText("Updated preset");

    // 7. Confirm Settings modal has no "RAG & AI" tab (Ollama & semantic search removed)
    await page.getByTestId("rag-close-btn").click();
    await expect(modal).toBeHidden();
    await page.getByTestId("settings-btn").click();
    await expect(
      page
        .getByRole("tablist", { name: "Settings sections" })
        .getByRole("tab", { name: "RAG & AI" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close settings modal" }).click();

    // 9. Reopen Ask modal at 768px tablet width -> reload saved preset -> zero horizontal overflow
    await page.setViewportSize({ width: 768, height: 900 });
    await askFab.click();
    await expect(modal).toBeVisible();
    await page.getByTestId("rag-preset-select").click();
    await page.getByRole("option", { name: "Elena Dec Check-In" }).click();
    await expect(page.getByTestId("rag-question-input")).toHaveValue(/Elena and testing/);

    const overflowAsk = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowAsk).toBe(false);
    await page.getByTestId("rag-close-btn").click();

    // 10. Demo mode showcases seeded presets & generates prompts read-only
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByTestId("mode-demo").click();
    await askFab.click();
    await expect(page.getByTestId("rag-preset-select")).toContainText(
      "Saved Presets (2)",
    );
    await page.getByTestId("rag-preset-select").click();
    await page.getByRole("option", { name: "Elena & Sprint Collaboration" }).click();
    await expect(page.getByTestId("rag-prompt-output")).toHaveValue(
      /Personal Wiki Context/,
    );
    await page.getByTestId("rag-close-btn").click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("Phase 5 Auth, Cloud Sync & Local Folder Removal E2E", () => {
  let tmpDir: string;
  let legacyDbPath: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  let remoteBucket: {
    backupGz: Buffer;
    manifest: CloudSyncManifest;
    modifiedTime: string;
  } | null = null;

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-auth-"));
    legacyDbPath = path.join(tmpDir, "legacy.db");

    const legDb = initializeDatabase(legacyDbPath);
    ingestCsvText(legDb, {
      csvText: E2E_CSV,
      sourceType: "upload",
      sourceLabel: "legacy_seed.csv",
    });
    legDb.close();

    const mockDrive: DriveAppDataClient = {
      async readManifest() {
        if (!remoteBucket) return null;
        return {
          fileId: "manifest-e2e",
          manifest: remoteBucket.manifest,
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async downloadBackupGz() {
        if (!remoteBucket) return null;
        return {
          fileId: "backup-e2e",
          data: Buffer.from(remoteBucket.backupGz),
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async uploadBackupAndManifest(_userId, backupGz, manifest) {
        const modifiedTime = new Date().toISOString();
        remoteBucket = {
          backupGz: Buffer.from(backupGz),
          manifest: { ...manifest },
          modifiedTime,
        };
        return {
          backupFileId: "backup-e2e",
          manifestFileId: "manifest-e2e",
          modifiedTime,
        };
      },
    };

    appInstance = createApp({
      authMode: "google",
      dataDir: path.join(tmpDir, "data"),
      legacyDbPath,
      allowLegacyClaim: true,
      clientDistDir: path.resolve("dist/client"),
      oauthConfig: {
        clientId: "e2e-client-id",
        clientSecret: "e2e-client-secret",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      driveClient: mockDrive,
      syncDebounceMs: 60_000,
    });

    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("Signed-out visitors auto-load Demo mode and clicking Live opens SignInModal with zero console errors", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("mode-demo")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("summary-cards")).toBeVisible();
    await expect(page.getByTestId("header-sign-in-btn")).toBeVisible();

    // Clicking Live opens SignInModal instead of hitting 401
    await page.getByTestId("mode-live").click();
    await expect(page.getByTestId("sign-in-modal")).toBeVisible();
    await expect(page.getByTestId("signin-google-link")).toHaveAttribute(
      "href",
      /\/api\/auth\/google\/start/,
    );
    await page.getByTestId("signin-continue-demo-btn").click();
    await expect(page.getByTestId("sign-in-modal")).toBeHidden();

    // Settings modal opens cleanly in Demo mode without Local Folder UI
    await page.getByTestId("settings-btn").click();
    await expect(page.getByTestId("settings-cloud-backup-card")).toBeVisible();
    await expect(page.getByTestId("settings-daylio-csv-card")).toBeVisible();
    await expect(page.locator("#dc-local-folder-input")).toHaveCount(0);
    await page.getByRole("button", { name: "Close settings modal" }).click();

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("Signed-in user claims legacy local DB, backs up to Drive, resolves conflict, sees zero Local Folder UI, and signs out", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const { user, sessionToken } = appInstance.createTestSession!({
      googleSub: "google-e2e-user-1",
      email: "e2e.user@example.com",
      name: "E2E User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    await page.context().addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();
    await expect(page.getByTestId("mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Empty live DB displays one-click legacy local DB import CTA
    await expect(page.getByTestId("empty-claim-legacy-btn")).toBeVisible();
    await page.getByTestId("empty-claim-legacy-btn").click();
    await expect(page.getByTestId("kpi-entries")).toContainText("4 / 3");

    // Import modal has NO Local Folder card
    await page.getByTestId("open-import-btn").click();
    await expect(page.getByText("Sync Local Folder")).toHaveCount(0);
    await expect(
      page.getByText("Google Drive (Daylio CSV Folder)"),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close import modal" }).click();

    // Back up via Account popover -> status becomes Cloud Synced
    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-menu-popover")).toBeVisible();
    await page.getByTestId("account-backup-now-btn").click();
    await expect(page.getByTestId("account-menu-btn")).toContainText(
      "Cloud Synced",
    );

    // Simulate another device advancing Drive revision + local edit -> conflict banner appears
    remoteBucket = {
      ...remoteBucket!,
      manifest: { ...remoteBucket!.manifest, revision: 99, entryCount: 4 },
    };
    appInstance.syncManager!.markDirty(user.id, user.googleSub);
    await page.getByTestId("account-menu-btn").click();
    await page.getByTestId("account-backup-now-btn").click();
    await expect(page.getByTestId("sync-conflict-banner")).toBeVisible();

    // Resolve conflict by choosing Use Cloud Backup
    await page.getByTestId("conflict-use-cloud-btn").click();
    await expect(page.getByTestId("sync-conflict-banner")).toBeHidden();
    await expect(page.getByTestId("account-menu-btn")).toContainText(
      "Cloud Synced",
    );

    // Sign out returns to Demo mode and shows Sign in with Google button
    await page.getByTestId("account-menu-btn").click();
    await page.getByTestId("account-sign-out-btn").click();
    await expect(page.getByTestId("header-sign-in-btn")).toBeVisible();
    await expect(page.getByTestId("mode-demo")).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("Phase 5 Part B — Android Offline-First PWA, LWW Sync & Mobile Viewport E2E", () => {
  let tmpDir: string;
  let csvPath: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  let remoteBucket: {
    backupGz: Buffer;
    manifest: CloudSyncManifest;
    modifiedTime: string;
  } | null = null;
  let remotePrevBucket: {
    backupGz: Buffer;
    modifiedTime: string;
  } | null = null;

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-pwa-"));
    csvPath = path.join(tmpDir, "daylio_offline_2026_12_16.csv");
    fs.writeFileSync(csvPath, E2E_CSV, "utf8");

    const mockDrive: DriveAppDataClient = {
      async readManifest() {
        if (!remoteBucket) return null;
        return {
          fileId: "manifest-pwa",
          manifest: remoteBucket.manifest,
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async downloadBackupGz() {
        if (!remoteBucket) return null;
        return {
          fileId: "backup-pwa",
          data: Buffer.from(remoteBucket.backupGz),
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async uploadBackupAndManifest(_userId, backupGz, manifest) {
        const modifiedTime = new Date().toISOString();
        remoteBucket = {
          backupGz: Buffer.from(backupGz),
          manifest: { ...manifest },
          modifiedTime,
        };
        return {
          backupFileId: "backup-pwa",
          manifestFileId: "manifest-pwa",
          modifiedTime,
        };
      },
      async uploadPrevBackupGz(_userId, backupGz) {
        const modifiedTime = new Date().toISOString();
        remotePrevBucket = {
          backupGz: Buffer.from(backupGz),
          modifiedTime,
        };
        return { fileId: "prev-pwa", modifiedTime };
      },
      async downloadPrevBackupGz() {
        if (!remotePrevBucket) return null;
        return {
          fileId: "prev-pwa",
          data: Buffer.from(remotePrevBucket.backupGz),
          modifiedTime: remotePrevBucket.modifiedTime,
        };
      },
      async getPrevBackupMeta() {
        if (!remotePrevBucket) return null;
        return {
          id: "prev-pwa",
          name: "deuxcer-backup-prev.db.gz",
          modifiedTime: remotePrevBucket.modifiedTime,
          size: remotePrevBucket.backupGz.length,
        };
      },
    };

    appInstance = createApp({
      authMode: "google",
      dataDir: path.join(tmpDir, "data"),
      clientDistDir: path.resolve("dist/client"),
      oauthConfig: {
        clientId: "pwa-client-id",
        clientSecret: "pwa-client-secret",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      driveClient: mockDrive,
      syncDebounceMs: 60_000,
    });

    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("12. Smartphone viewport (390x844): PWA manifest/SW, mobile bottom nav & FAB clearance, offline CSV import/FTS5/entity scan, offline cold reload into Live mode, and reconnect auto-sync", async ({
    page,
    context,
  }) => {
    remoteBucket = null;
    remotePrevBucket = null;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });

    // Verify PWA webmanifest is served and installable
    const manifestRes = await page.request.get(`${baseUrl}/manifest.webmanifest`);
    expect(manifestRes.status()).toBe(200);
    const manifestJson = (await manifestRes.json()) as {
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ purpose?: string; sizes?: string }>;
    };
    expect(manifestJson.display).toBe("standalone");
    expect(manifestJson.theme_color).toBe("#0b120e");
    expect(manifestJson.background_color).toBe("#0b120e");
    expect(manifestJson.icons.some((i) => i.purpose === "maskable")).toBe(true);

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-pwa-mobile-1",
      email: "mobile.pwa@example.com",
      name: "Mobile PWA User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();
    await expect(
      page.getByText(/No Daylio entries imported yet/i),
    ).toBeVisible();
    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");

    // Wait for Service Worker precaching to activate so offline cold reload works with 0 network
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    // Reload once online so the active SW controls the document client
    await page.reload();
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();

    // Verify mobile bottom navigation bar renders and floating Ask FAB clears it cleanly
    const bottomNav = page.getByTestId("mobile-bottom-nav");
    // QoL: ultra-compact 1-row mobile top bar (<= 68px online) & zero bottom gap inside TrendChart on 390x844
    const mobileTopbarHeight = await page
      .getByTestId("header-bar")
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(mobileTopbarHeight).toBeLessThanOrEqual(68);
    await expect(page.getByTestId("open-import-btn")).toBeHidden();
    await expect(page.getByTestId("sync-btn")).toBeHidden();
    await page.getByTestId("account-menu-btn").click();
    await page.getByTestId("account-mode-demo").click();
    const trendChartGap = await page
      .locator('[data-testid="trend-chart-card"] .dc-chart-wrap')
      .evaluate((wrap) => {
        const svg = wrap.querySelector("svg");
        if (!svg) return 0;
        return Math.max(
          0,
          wrap.getBoundingClientRect().height -
            svg.getBoundingClientRect().height,
        );
      });
    expect(trendChartGap).toBeLessThanOrEqual(16);
    await page.getByTestId("account-menu-btn").click();
    await page.getByTestId("account-mode-live").click();
    const askFab = page.getByTestId("floating-ask-btn");
    await expect(bottomNav).toBeVisible();
    await expect(askFab).toBeVisible();

    const navBox = await bottomNav.boundingBox();
    const fabBox = await askFab.boundingBox();
    expect(navBox).not.toBeNull();
    expect(fabBox).not.toBeNull();
    expect(fabBox!.y + fabBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    // Verify zero horizontal overflow at 390px smartphone width
    const overflowOnline = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowOnline).toBe(false);

    // --- ENTER AIRPLANE MODE (OFFLINE) ---
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await expect(page.getByTestId("offline-sync-pill-mobile")).toContainText("Offline");

    // 1. Offline manual Daylio CSV import works 100% locally via Settings -> Sync & Account quick actions
    await page.getByTestId("settings-btn").click();
    await expect(page.getByTestId("settings-sync-csv-btn")).toBeDisabled();
    await page.getByTestId("settings-import-csv-btn").click();
    await expect(
      page.getByRole("dialog", { name: /Import & Sync/i }),
    ).toBeVisible();
    await page.locator('input[type="file"]').setInputFiles(csvPath);
    await expect(page.getByText("+4 added")).toBeVisible();
    await page.getByRole("button", { name: "Close import modal" }).click();

    await expect(page.getByTestId("kpi-entries")).toContainText("4 / 3");
    await expect(page.getByTestId("offline-sync-pill-mobile")).toContainText(
      /Offline · 1 unsynced edit/i,
    );

    // 2. Offline Explorer FTS5 search & Day Reader Drawer work at 0ms locally
    await page.getByTestId("tab-explorer").click();
    const searchInput = page.getByRole("searchbox", {
      name: "Search journal notes and bullets",
    });
    await searchInput.fill("alpha");
    await expect(page.locator("mark.dc-highlight").first()).toContainText(
      /alpha/i,
    );

    // 3. Offline Entities CRUD + Scan Journals work; online-only Run NER is disabled
    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("run-ner-btn")).toBeDisabled();
    await page.getByTestId("new-entity-btn").click();
    await page.getByTestId("create-entity-name").fill("Elena");
    await page.getByTestId("create-entity-submit").click();
    await expect(page.getByTestId("entity-detail-pane")).toContainText("Elena");
    await page.getByTestId("entity-scan-journals-btn").click();
    await expect(page.getByTestId("entities-view")).toContainText(
      /Scanned journals for "Elena"/i,
    );
    await expect(page.getByTestId("offline-sync-pill-mobile")).toContainText(
      /Offline · \d+ unsynced edits/i,
    );

    // 4. Offline Glass-Box RAG modal works 100% offline with zero embedding controls
    await askFab.click();
    await expect(page.getByTestId("ask-rag-modal")).toBeVisible();
    await expect(page.getByTestId("rag-embed-index-btn")).toHaveCount(0);
    await page.getByTestId("rag-question-input").fill("What did Elena do?");
    await page.getByTestId("rag-plan-btn").click();
    await expect(page.getByTestId("rag-entities-chips")).toContainText("Elena");
    await expect(page.getByTestId("rag-prompt-output")).toHaveValue(
      /Morning coffee walk with Elena/,
    );
    await page.getByTestId("rag-close-btn").click();

    // Check zero horizontal overflow across mobile tabs while offline
    for (const tabId of ["overview", "explorer", "entities", "events", "wiki"]) {
      await page.getByTestId(`tab-${tabId}`).click();
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(hasOverflow).toBe(false);
    }

    // 5. COLD RELOAD WHILE STILL COMPLETELY OFFLINE!
    await page.reload();
    // Boots straight into Live Mode (NOT Demo Mode) from cached auth profile + OPFS!
    await expect(page.getByTestId("kpi-entries")).toContainText("4 / 3");
    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("offline-sync-pill-mobile")).toContainText(
      /Offline · \d+ unsynced edits/i,
    );

    // Verify FTS5 still works immediately after offline cold reload
    await page.getByTestId("tab-explorer").click();
    await page
      .getByRole("searchbox", { name: "Search journal notes and bullets" })
      .fill("migration");
    await expect(page.locator("mark.dc-highlight").first()).toContainText(
      /migration/i,
    );

    // --- RECONNECT (EXIT AIRPLANE MODE) ---
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    // Wait for automatic LWW reconnect sync to push offline edits to mock Google Drive
    await expect
      .poll(() => remoteBucket?.manifest.entryCount ?? 0, { timeout: 10000 })
      .toBe(4);
    await expect(page.getByTestId("offline-sync-pill-mobile")).toHaveCount(0);

    // Allow only expected network-offline errors from fetchAuthMe during offline cold reload
    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !msg.includes("ERR_INTERNET_DISCONNECTED") &&
        !msg.includes("Failed to fetch") &&
        !msg.includes("net::ERR_FAILED"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("13. Tablet viewport (768x1024): Diverged LWW reconnect applies newer copy without blocking modal and recovers OPFS prev.db snapshot in Settings", async ({
    page,
    context,
  }) => {
    remoteBucket = null;
    remotePrevBucket = null;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 768, height: 1024 });

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-pwa-lww-2",
      email: "lww.tablet@example.com",
      name: "Tablet LWW User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("mobile-bottom-nav")).toBeVisible();

    // Upload initial CSV online via Settings -> Sync & Account quick actions & sync it to Drive (rev 1)
    await page.getByTestId("settings-btn").click();
    await page.getByTestId("settings-import-csv-btn").click();
    await page.locator('input[type="file"]').setInputFiles(csvPath);
    await expect(page.getByText("+4 added")).toBeVisible();
    await page.getByRole("button", { name: "Close import modal" }).click();

    await page.getByTestId("account-menu-btn").click();
    await page.getByTestId("account-backup-now-btn").click();
    await expect
      .poll(() => remoteBucket?.manifest.revision ?? 0, { timeout: 8000 })
      .toBeGreaterThanOrEqual(1);

    // Go offline and create an offline entity ("Offline Draft Entity")
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await page.getByTestId("tab-entities").click();
    await page.getByTestId("new-entity-btn").click();
    await page.getByTestId("create-entity-name").fill("Offline Draft Entity");
    await page.getByTestId("create-entity-submit").click();
    await expect(page.getByTestId("entity-detail-pane")).toContainText(
      "Offline Draft Entity",
    );

    // Meanwhile, simulate PC pushing a NEWER revision (+10 min in the future) to Google Drive!
    const pcDb = initializeDatabase(":memory:");
    ingestCsvText(pcDb, {
      csvText: [
        "full_date,time,mood,activities,scales,note_title,note",
        '2026-12-22,21:00,rad,gym,Energy: 7/7 points,PC Sync Day,"<div><b>Accomplishments for today:</b><ol><li>PC Newer Cloud Entry landed first.</li></ol></div>"',
      ].join("\n"),
      sourceType: "upload",
      sourceLabel: "pc_newer.csv",
    });
    const pcSnap = createCompressedSnapshot(pcDb);
    pcDb.close();

    const futureIso = new Date(Date.now() + 10 * 60_000).toISOString();
    remoteBucket = {
      backupGz: pcSnap.gzBuffer,
      manifest: {
        version: 1,
        revision: 50,
        sha256: pcSnap.sha256,
        sizeBytes: pcSnap.sizeBytes,
        entryCount: pcSnap.entryCount,
        updatedAt: futureIso,
        schemaVersion: pcSnap.schemaVersion,
      },
      modifiedTime: futureIso,
    };

    // Reconnect -> LWW automatically applies the newer PC copy with NO blocking conflict modal!
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));

    await expect(page.getByTestId("sync-toast")).toContainText(
      "Synced — newer copy applied",
      { timeout: 10000 },
    );
    await expect(page.getByTestId("sync-conflict-banner")).toHaveCount(0);

    // Verify PC's newer entry is now active in Explorer
    await page.getByTestId("tab-explorer").click();
    await page
      .getByRole("searchbox", { name: "Search journal notes and bullets" })
      .fill("PC Newer Cloud Entry");
    await expect(page.locator("mark.dc-highlight").first()).toBeVisible();
    await expect(page.getByText(/PC Newer Cloud Entry landed first/i)).toBeVisible();

    // Open Settings -> Sync & Account -> Recover Previous Snapshot from OPFS prev.db!
    await page.getByTestId("settings-btn").click();
    await expect(page.getByTestId("settings-recover-prev-btn")).toBeVisible();
    await page.getByTestId("settings-recover-prev-btn").click();
    await expect(page.getByTestId("settings-recover-prev-confirm")).toBeVisible();
    await page.getByTestId("settings-confirm-recover-prev-btn").click();
    await expect(
      page.getByText(/Previous snapshot recovered/i).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close settings modal" }).click();

    // Verify our offline draft entity is back!
    await page.getByTestId("tab-entities").click();
    await expect(page.getByTestId("entities-directory")).toContainText(
      "Offline Draft Entity",
    );

    const overflowTablet = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowTablet).toBe(false);

    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !msg.includes("ERR_INTERNET_DISCONNECTED") &&
        !msg.includes("Failed to fetch") &&
        !msg.includes("net::ERR_FAILED"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("14. Edge cases: offline WAL-mode .db restore + corrupt file rollback, and expired-session online reload preserving OPFS edits until re-login", async ({
    page,
    context,
  }) => {
    remoteBucket = null;
    remotePrevBucket = null;

    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });

    // Create a real WAL-mode .db file (bytes 18 & 19 = 0x02) and a corrupt .db file
    const walDbPath = path.join(tmpDir, "wal-mode-backup.db");
    const walDb = initializeDatabase(walDbPath);
    ingestCsvText(walDb, {
      csvText: [
        "full_date,time,mood,activities,scales,note_title,note",
        '2026-12-25,20:00,rad,reading,Energy: 7/7 points,WAL Restore Day,"<div><b>Accomplishments for today:</b><ol><li>WAL backup restored cleanly offline.</li></ol></div>"',
      ].join("\n"),
      sourceType: "upload",
      sourceLabel: "wal.csv",
    });
    // Flush WAL frames into the main DB file while KEEPING journal_mode = WAL (header bytes 18 & 19 = 2)
    walDb.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    walDb.close();
    const walHeader = fs.readFileSync(walDbPath).subarray(0, 24);
    expect(walHeader[18]).toBe(2);
    expect(walHeader[19]).toBe(2);

    const corruptDbPath = path.join(tmpDir, "corrupt-backup.db");
    const corruptBuf = Buffer.alloc(4096, 0xab);
    Buffer.from("SQLite format 3\0", "ascii").copy(corruptBuf, 0);
    fs.writeFileSync(corruptDbPath, corruptBuf);

    const { user, sessionToken } = appInstance.createTestSession!({
      googleSub: "google-pwa-edge-3",
      email: "edge.pwa@example.com",
      name: "Edge PWA User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.goto(`${baseUrl}?workspace=journal`);
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();
    await expect(
      page.getByText(/No Daylio entries imported yet/i),
    ).toBeVisible();
    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");

    // Go offline and verify Header Sign Out is disabled while offline
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-sign-out-btn")).toBeDisabled();
    await page.keyboard.press("Escape");

    // Verify WAL-mode raw .db restore succeeds cleanly offline!
    await page.getByTestId("settings-btn").click();
    const backupFileInput = page.locator('input[type="file"][accept*=".db"]');
    await backupFileInput.setInputFiles(walDbPath);
    await page.getByTestId("settings-confirm-restore-file-btn").click();
    await expect(page.getByText(/Restored backup from "wal-mode-backup\.db"/i)).toBeVisible({
      timeout: 8000,
    });

    // Attempting to restore a corrupt SQLite file offline must fail gracefully and keep WAL entries intact
    await backupFileInput.setInputFiles(corruptDbPath);
    await page.getByTestId("settings-confirm-restore-file-btn").click();
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Close settings modal" }).click();

    await page.getByTestId("tab-explorer").click();
    await page
      .getByRole("searchbox", { name: "Search journal notes and bullets" })
      .fill("WAL backup restored");
    await expect(page.locator("mark.dc-highlight").first()).toBeVisible();

    // Verify the restored WAL-mode database is also 100% WRITABLE offline in opfs-sahpool!
    await page.getByTestId("tab-entities").click();
    await page.getByTestId("new-entity-btn").click();
    await page.getByTestId("create-entity-name").fill("Post-WAL Entity");
    await page.getByTestId("create-entity-submit").click();
    await expect(page.getByTestId("entity-detail-pane")).toContainText(
      "Post-WAL Entity",
    );

    // Now expire the user's server session while offline (delete all sessions from auth.db)
    appInstance.authDb!.db.exec("DELETE FROM sessions;");

    // Come back online and reload the page (simulating reopening app after session expired)
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await page.reload();

    // Must preserve unsynced OPFS edits and surface a clear "Sign in to sync" indicator
    await expect(page.getByTestId("header-sign-in-btn")).toBeVisible();
    await expect(page.getByTestId("offline-sync-pill")).toContainText(
      /Sign in to sync/i,
    );

    // Simulate signing back in as the SAME Google user -> preserved OPFS edits sync automatically to Drive!
    const renewed = appInstance.createTestSession!({
      googleSub: user.googleSub,
      email: user.email,
      name: user.name,
      accessToken: "mock-access-2",
      refreshToken: "mock-refresh-2",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await context.addCookies([
      {
        name: "deuxcer_session",
        value: renewed.sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
    await page.reload();
    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect
      .poll(() => remoteBucket?.manifest.entryCount ?? 0, { timeout: 10000 })
      .toBe(1);

    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !msg.includes("ERR_INTERNET_DISCONNECTED") &&
        !msg.includes("Failed to fetch") &&
        !msg.includes("net::ERR_FAILED"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("Phase 6 — DeuxCer Tasks MVP E2E (Desktop, Tablet, Mobile & Offline Airplane Mode)", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-p6-"));
    appInstance = createApp({
      dbPath: path.join(tmpDir, "p6.db"),
      configPath: path.join(tmpDir, "config.json"),
      clientDistDir: path.resolve("dist/client"),
      nerAdapter: createHeuristicNerAdapter(),
    });
    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("15. Default launch lands on Tasks -> Today, Demo Mode Student dataset & strict Tasks | Journal workspace isolation (1280x900)", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);

    // Default landing is Tasks -> Today with circular + Quick Capture FAB and zero Journal chrome
    await expect(page.getByTestId("workspace-tasks")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("tab-today")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();
    await expect(page.getByTestId("tasks-quick-capture-fab")).toBeVisible();
    await expect(page.getByTestId("floating-ask-btn")).toHaveCount(0);

    // Switch to Demo Mode to inspect synthetic Student Demo dataset across all 4 tabs
    await page.getByTestId("mode-demo").click();
    await expect(page.getByTestId("overdue-banner")).toBeVisible();
    await expect(page.getByTestId("assessments-countdown-strip")).toBeVisible();

    // Topbar subtitle clutter removed & single-row consistent height in Tasks mode
    const headerBar = page.getByTestId("header-bar");
    await expect(headerBar).not.toContainText("Offline-First Tasks");
    await expect(headerBar).not.toContainText("Student Demo Tasks");
    await expect(headerBar).not.toContainText("entries /");
    const tasksTopbarH1280 = await headerBar.evaluate(
      (el) => el.getBoundingClientRect().height,
    );
    expect(tasksTopbarH1280).toBeLessThanOrEqual(64);

    // Done subtasks must NOT appear in active task list; kept in Completed today & TaskDetailDrawer
    await expect(page.getByTestId("today-active-list")).not.toContainText(
      "Summarize BFS pseudocode and queue invariants",
    );
    await expect(page.getByTestId("today-done-list")).toContainText(
      "Summarize BFS pseudocode and queue invariants",
    );
    await page
      .getByRole("button", {
        name: "Review graph traversal lecture notes",
        exact: true,
      })
      .click();
    await expect(page.getByTestId("task-detail-drawer")).toContainText(
      "Summarize BFS pseudocode and queue invariants",
    );
    await page.getByTestId("task-drawer-close").click();

    // Unified Today shows Completed today directly below Active with selectable date picker
    await expect(page.getByTestId("today-done-list")).toBeVisible();
    await page.getByTestId("completed-date-trigger").click();
    await expect(page.getByTestId("task-date-popover")).toBeVisible();
    await expect(page.getByTestId("date-popover-yesterday")).toBeVisible();
    await expect(page.getByTestId("date-popover-last-week")).toBeVisible();
    await expect(page.getByTestId("date-popover-tomorrow")).toHaveCount(0);
    await expect(page.getByTestId("date-popover-clear")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Clicking a main task's project indicator inside "Scheduled for today" opens ProjectDetailDrawer without switching tabs
    await page
      .getByTestId("today-active-list")
      .locator('[data-testid^="task-project-btn-"]')
      .first()
      .click();
    await expect(page.getByTestId("project-detail-drawer")).toBeVisible();
    await expect(page.getByTestId("tab-today")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("project-drawer-close").click();
    await expect(page.getByTestId("project-detail-drawer")).toBeHidden();

    // Subtasks are expanded by default on Today
    await expect(page.locator('[data-testid^="task-subtasks-list-"]').first()).toBeVisible();
    // Toggle subtasks closed then open again
    const firstSubToggle = page.locator('[data-testid^="task-subtasks-toggle-"]').first();
    await firstSubToggle.click();
    await expect(page.locator('[data-testid^="task-subtasks-list-"]')).toHaveCount(0);
    await firstSubToggle.click();
    await expect(page.locator('[data-testid^="task-subtasks-list-"]').first()).toBeVisible();

    // Check Tomorrow tab
    await page.getByTestId("tab-tomorrow").click();
    await expect(page.getByTestId("tasks-tomorrow-view")).toBeVisible();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("STAT210");

    // Check Upcoming tab (dated + collapsible Unscheduled + filters) — zero Today/past date groups
    await page.getByTestId("tab-upcoming").click();
    await expect(page.getByTestId("tasks-upcoming-view")).toBeVisible();
    await expect(page.getByTestId("upcoming-unscheduled-section")).toBeVisible();
    const upcomingHeadings = await page.locator(".dc-tasks-group-head").allTextContents();
    expect(upcomingHeadings.some((h) => h.startsWith("Today"))).toBe(false);
    expect(upcomingHeadings.some((h) => h.includes("Dec 30"))).toBe(false);
    await page.getByTestId("upcoming-type-filter").click();
    await page.getByRole("option", { name: "Assessment" }).click();
    await expect(page.getByTestId("tasks-upcoming-view")).toContainText("Regression Lab Quiz");
    await page.getByTestId("upcoming-reset-filters").click();

    // Check Projects tab (Terms, Courses, Projects/Areas, No Project, Show Archived)
    await page.getByTestId("tab-projects").click();
    await expect(page.getByTestId("tasks-projects-view")).toBeVisible();
    await expect(page.getByTestId("projects-sidebar")).toContainText("Data Structures & Algorithms");
    await expect(page.getByTestId("project-bucket-none")).toBeVisible();
    await page.getByTestId("toggle-archived-projects").click();
    await expect(page.getByTestId("projects-sidebar")).toContainText("App Development");

    // Deep-link ?tab=projects&mode=demo renders clean directory grid; clicking a card opens ProjectDetailDrawer
    await page.goto(`${baseUrl}?tab=projects&mode=demo`);
    await expect(page.getByTestId("project-detail-drawer")).toHaveCount(0);
    await page.locator('[data-testid^="project-card-"]').first().click();
    await expect(page.getByTestId("project-detail-drawer")).toBeVisible();
    await expect(page.getByTestId("project-detail-drawer")).toContainText(
      /Data Structures|Applied Statistics|DeuxCer|Health/i,
    );
    await page.getByTestId("project-drawer-close").click();

    // Switch to Journal -> verify ZERO task controls or Quick Capture FAB & consistent single-row desktop topbar
    await page.getByTestId("workspace-journal").click();
    await expect(page.getByTestId("summary-cards")).toBeVisible();
    await expect(page.getByTestId("floating-ask-btn")).toBeVisible();
    await expect(page.getByTestId("tasks-quick-capture-fab")).toHaveCount(0);
    await expect(page.getByTestId("tasks-workspace")).toHaveCount(0);
    await expect(headerBar).not.toContainText("entries /");
    await expect(headerBar).not.toContainText("In-memory sample");
    const journalTopbarH1280 = await headerBar.evaluate(
      (el) => el.getBoundingClientRect().height,
    );
    expect(journalTopbarH1280).toBeLessThanOrEqual(64);
    expect(Math.abs(journalTopbarH1280 - tasksTopbarH1280)).toBeLessThanOrEqual(2);

    // Medium desktop (1024x768) stays strictly single-row with zero horizontal overflow in both modes
    await page.setViewportSize({ width: 1024, height: 768 });
    expect(
      await headerBar.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeLessThanOrEqual(64);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      ),
    ).toBe(false);
    await page.getByTestId("workspace-tasks").click();
    expect(
      await headerBar.evaluate((el) => el.getBoundingClientRect().height),
    ).toBeLessThanOrEqual(64);

    await page.setViewportSize({ width: 1280, height: 900 });
    const overflowDesktop = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflowDesktop).toBe(false);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("16. Live Tasks CRUD: Terms & Courses, Quick Capture FAB + preview pills, fixed recurrence + Undo, overdue reschedule, subtask inheritance & 1-click Archive Semester", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // 1. Create an Academic Term and Courses under it (including spaced code CIT 2201)
    await page.getByTestId("tab-projects").click();
    await page.getByTestId("new-term-btn").click();
    await page.getByTestId("term-name-input").fill("Spring 2027");
    await page.getByTestId("term-submit-btn").click();
    await expect(page.getByTestId("projects-sidebar")).toContainText("Spring 2027");

    await page.getByTestId("new-project-btn").click();
    await expect(page.getByTestId("project-detail-drawer")).toBeVisible();
    await page.getByTestId("project-name-input").fill("Networking 1");
    await page.getByTestId("project-code-input").fill("CIT 2201");
    await page.getByTestId("project-term-select").click();
    await page.getByRole("option", { name: "Spring 2027" }).click();
    await page.getByTestId("project-submit-btn").click();
    await expect(page.getByTestId("project-detail-drawer")).toContainText("Networking 1");

    // 1a-i. Edit project in-place replaces drawer with Back arrow & sets default priority to High
    await page.getByTestId("edit-project-btn").click();
    await expect(page.getByTestId("project-drawer-back-btn")).toBeVisible();
    await expect(page.getByTestId("project-drawer-close")).toHaveCount(0);
    await page.getByTestId("project-default-priority-select").click();
    await page.getByRole("option", { name: /High/i }).click();
    await expect(page.getByTestId("project-autosave-status")).toContainText("Saved");
    await page.getByTestId("project-drawer-back-btn").click();
    await expect(page.getByTestId("project-detail-default-priority")).toContainText("***");

    // 1a-ii. Spaced project code inserts quoted @"CIT 2201" + default !high via + Add Task, manual @CIT 2201 keeps title clean & allows override
    await page.getByTestId("project-add-task-btn").click();
    await expect(page.getByTestId("quick-capture-input")).toHaveValue(' @"CIT 2201" !high');
    await page.getByTestId("quick-capture-input").fill("Testing @CIT 2201");
    await expect(page.getByTestId("qc-chip-project")).toContainText("CIT 2201");
    await page.getByTestId("quick-capture-submit").click();
    await expect(page.getByTestId("project-task-list")).toContainText("Testing");
    await expect(page.getByTestId("project-task-list")).toContainText("***");
    await expect(page.getByTestId("project-task-list")).not.toContainText("Testing 2201");
    await page.getByTestId("project-drawer-close").click();

    await page.getByTestId("new-project-btn").click();
    await page.getByTestId("project-name-input").fill("Operating Systems");
    await page.getByTestId("project-code-input").fill("CS301");
    await page.getByTestId("project-emoji-trigger").click();
    await expect(page.getByTestId("emoji-picker-popover")).toBeVisible();
    await page.getByTestId("emoji-picker-popover").getByRole("button", { name: /Laptop/i }).click();
    await expect(page.getByTestId("emoji-picker-popover")).toBeHidden();
    await page.getByTestId("project-term-select").click();
    await page.getByRole("option", { name: "Spring 2027" }).click();
    await page.getByTestId("project-submit-btn").click();
    await expect(page.getByTestId("project-detail-drawer")).toContainText("Operating Systems");
    await expect(page.getByTestId("project-detail-drawer")).toContainText("💻");

    // 1b. Contextual "+ Add Task" inside Project opens Quick Capture pre-filled with @CS301 and cursor before @
    await page.getByTestId("project-add-task-btn").click();
    const projQcInput = page.getByTestId("quick-capture-input");
    await expect(projQcInput).toHaveValue(" @CS301");
    const caretPos = await projQcInput.evaluate((el) => (el as HTMLInputElement).selectionStart);
    expect(caretPos).toBe(0);
    await page.keyboard.press("Escape");
    await page.getByTestId("project-drawer-close").click();

    // 2. Return to Today and capture a recurring Assessment via circular + Quick Capture FAB
    await page.getByTestId("tab-today").click();
    await page.getByTestId("tasks-quick-capture-fab").click();
    const qcInput = page.getByTestId("quick-capture-input");
    await expect(qcInput).toBeVisible();
    await expect(qcInput).toBeFocused();
    await expect(page.getByTestId("qc-chip-date")).toContainText("Today");
    await expect(page.getByTestId("qc-chip-type")).toContainText("General");

    const futureDue = (() => {
      const dt = new Date();
      dt.setDate(dt.getDate() + 4);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    })();

    await qcInput.fill(
      `Kernel lab checkpoint @CS301 !high #assessment ~1h due:${futureDue} every day`,
    );
    await expect(page.getByTestId("qc-chip-project")).toContainText("CS301");
    await expect(page.getByTestId("qc-chip-priority")).toContainText("***");
    await expect(page.getByTestId("qc-chip-type")).toContainText("Assessment");
    await expect(page.getByTestId("qc-chip-effort")).toContainText("~1h");
    await expect(page.getByTestId("qc-pill-recurrence")).toContainText("Daily");
    await page.getByTestId("quick-capture-submit").click();

    await expect(page.getByTestId("quick-capture-popover")).toBeHidden();
    await expect(page.getByTestId("today-active-list")).toContainText("Kernel lab checkpoint");
    await expect(page.getByTestId("assessments-countdown-strip")).toContainText(
      "Kernel lab checkpoint",
    );
    await expect(page.getByTestId("assessments-countdown-strip")).toContainText("4d");
    await expect(page.getByTestId("assessments-countdown-strip")).not.toContainText("4d left");

    // 3. Quick Capture: `every 2w`, `do:tom`, numeric `due:1/8`, unified Date chip Unscheduled, and upward autocomplete
    await page.getByTestId("tasks-quick-capture-fab").click();
    await page.getByTestId("quick-capture-input").fill("Read do:tom 3 chapters every 2w");
    await expect(page.getByTestId("qc-chip-date")).toContainText("Tomorrow");
    await expect(page.getByTestId("qc-pill-recurrence")).toContainText("Every 2 weeks");
    await page.getByTestId("qc-chip-date").click();
    await page.getByTestId("qc-date-calendar-open").click();
    await expect(page.getByTestId("task-date-popover")).toBeVisible();
    await page.getByTestId("date-popover-tomorrow").click();
    await expect(page.getByTestId("task-date-popover")).toBeHidden();
    await expect(page.getByTestId("qc-chip-date")).toContainText("Tomorrow");
    await page.getByTestId("qc-chip-date").click();
    await page.getByTestId("qc-date-clear").click();
    await expect(page.getByTestId("qc-chip-date")).toContainText("Unscheduled");
    await page.getByTestId("quick-capture-input").fill("Organize study desk cables do:none");
    await page.getByTestId("quick-capture-submit").click();

    await page.getByTestId("tab-upcoming").click();
    await expect(page.getByTestId("upcoming-unscheduled-list")).toContainText(
      "Organize study desk cables",
    );

    // 3b. Tomorrow contextual + Add Task, upward @ / ! / # / ~ autocomplete
    await page.getByTestId("tab-tomorrow").click();
    await page.getByTestId("tomorrow-add-task-btn").click();
    await expect(page.getByTestId("quick-capture-input")).toHaveValue(" do:tom");
    await page.getByTestId("quick-capture-input").fill("Draft lab notes do:tom @CS");
    await expect(page.getByTestId("quick-capture-autocomplete")).toBeVisible();
    await page.getByTestId("quick-capture-input").press("Tab");
    await expect(page.getByTestId("qc-chip-project")).toContainText("CS301");
    await page.getByTestId("quick-capture-input").type("!");
    await expect(page.getByTestId("quick-capture-autocomplete")).toHaveAttribute("data-kind", "priority");
    await page.getByTestId("quick-capture-input").type("u");
    await page.getByTestId("quick-capture-input").press("Enter");
    await page.getByTestId("quick-capture-input").type("#s");
    await expect(page.getByTestId("quick-capture-autocomplete")).toHaveAttribute("data-kind", "type");
    await page.getByTestId("quick-capture-input").press("Enter");
    await page.getByTestId("quick-capture-input").type("~3");
    await expect(page.getByTestId("quick-capture-autocomplete")).toHaveAttribute("data-kind", "effort");
    await page.getByTestId("quick-capture-input").press("Enter");
    await page.getByTestId("quick-capture-submit").click();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("Draft lab notes");
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("****");

    // 4. Check off recurring task on Today -> reload -> click green checkbox in Completed today restores prior Today date!
    await page.getByTestId("tab-today").click();
    await page
      .getByRole("button", { name: 'Complete "Kernel lab checkpoint"' })
      .click();
    await expect(page.getByTestId("task-undo-toast")).toBeVisible();
    await expect(page.getByTestId("today-active-list")).not.toContainText(
      "Kernel lab checkpoint",
    );

    await page.reload();
    await expect(page.getByTestId("today-done-list")).toContainText("Kernel lab checkpoint");
    await expect(page.getByTestId("today-done-list")).toContainText("Recurring");
    await page.locator('[data-testid^="undo-completion-"]').first().click();
    await expect(page.getByTestId("today-active-list")).toContainText("Kernel lab checkpoint");

    // 5. Task Detail Drawer auto-save (no Save Changes button), unified effort chips (no numeric input), Parent field & subtask via Quick Capture sub:
    await page
      .getByRole("button", { name: "Kernel lab checkpoint", exact: true })
      .click();
    await expect(page.getByTestId("task-detail-drawer")).toBeVisible();
    await expect(page.getByTestId("drawer-save-task-btn")).toHaveCount(0);
    await expect(page.getByTestId("drawer-task-effort")).toHaveCount(0);
    await page.getByTestId("drawer-effort-45").click();
    await expect(page.getByTestId("drawer-autosave-status")).toContainText("Saved");
    await expect(page.getByTestId("drawer-task-parent")).toBeVisible();
    await page.getByTestId("drawer-add-subtask-trigger").click();
    await expect(page.getByTestId("quick-capture-input")).toHaveValue(
      ' sub:"Kernel lab checkpoint" !high',
    );
    await page.getByTestId("quick-capture-input").press("Home");
    await page.keyboard.type("Write page table unit test");
    await page.getByTestId("quick-capture-submit").click();
    await expect(page.getByTestId("task-detail-drawer")).toContainText(
      "Write page table unit test",
    );
    // Parent field is disabled once a task has subtasks
    await expect(page.getByTestId("drawer-task-parent")).toBeDisabled();

    // Move Do Date to yesterday via unified Do | Due TaskDatePopover so Overdue banner triggers
    const yesterday = (() => {
      const dt = new Date();
      dt.setDate(dt.getDate() - 1);
      const y = dt.getFullYear();
      const m = String(dt.getMonth() + 1).padStart(2, "0");
      const d = String(dt.getDate()).padStart(2, "0");
      return `${y}-${m}-${d}`;
    })();
    await page.getByTestId("drawer-task-do-date").click();
    await expect(page.getByTestId("date-popover-field-tabs")).toBeVisible();
    await expect(page.getByTestId("date-popover-tab-do")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const targetDayBtn = page.getByTestId(`date-popover-day-${yesterday}`);
    if ((await targetDayBtn.count()) === 0) {
      await page
        .getByTestId("task-date-popover")
        .getByRole("button", { name: "Previous month" })
        .click();
    }
    await targetDayBtn.click();
    await expect(page.getByTestId("drawer-autosave-status")).toContainText("Saved");
    await page.getByTestId("task-drawer-close").click();

    await expect(page.getByTestId("overdue-banner")).toBeVisible();
    await page.getByTestId("reschedule-overdue-btn").click();
    await expect(page.getByTestId("overdue-banner")).toHaveCount(0);
    await expect(page.getByTestId("today-active-list")).toContainText("Kernel lab checkpoint");

    // Subtask is already expanded by default & inherited parent project
    await page
      .getByRole("button", { name: "Write page table unit test", exact: true })
      .click();
    await expect(page.getByTestId("drawer-task-project")).toContainText("Operating Systems");
    await page.getByTestId("task-drawer-close").click();

    // 6. Complete Tomorrow task via TaskDetailDrawer Status = Done auto-save -> logs in Completed today!
    await page.getByTestId("tab-tomorrow").click();
    await page
      .getByRole("button", { name: "Draft lab notes", exact: true })
      .click();
    await page.getByTestId("drawer-task-status").click();
    await page.getByRole("option", { name: "Done" }).click();
    await expect(page.getByTestId("drawer-autosave-status")).toContainText("Saved");
    await page.getByTestId("task-drawer-close").click();
    await page.getByTestId("tab-today").click();
    await expect(page.getByTestId("today-done-list")).toContainText("Draft lab notes");

    // 6b. Switch Completed date picker to Yesterday -> shows empty note, switch back to Today
    await page.getByTestId("completed-date-trigger").click();
    await page.getByTestId("date-popover-yesterday").click();
    await expect(page.getByTestId("completed-empty-note")).toContainText(/yesterday/i);
    await page.getByTestId("completed-date-trigger").click();
    await page.getByTestId("date-popover-today").click();
    await expect(page.getByTestId("today-done-list")).toContainText("Draft lab notes");

    // 7. Inline calendar popover on Today task date
    await page.locator('[data-testid^="task-do-date-"]').first().click();
    await expect(page.getByTestId("task-date-popover")).toBeVisible();
    await page.getByTestId("date-popover-tomorrow").click();
    await expect(page.getByTestId("task-date-popover")).toHaveCount(0);

    // 8. Delete Unscheduled task via Task Detail Drawer inline confirmation banner
    await page.getByTestId("tab-upcoming").click();
    await page
      .getByRole("button", { name: "Organize study desk cables", exact: true })
      .click();
    await page.getByTestId("drawer-delete-task-btn").click();
    await expect(page.getByTestId("drawer-delete-confirm-banner")).toBeVisible();
    await page.getByTestId("drawer-confirm-delete-btn").click();
    await expect(page.getByTestId("upcoming-unscheduled-section")).not.toContainText(
      "Organize study desk cables",
    );

    // 9. 1-click Archive Semester on Projects tab with inline confirmation
    await page.getByTestId("tab-projects").click();
    await page.locator('[data-testid^="archive-term-btn-"]').first().click();
    await page.locator('[data-testid^="confirm-archive-term-btn-"]').first().click();
    await expect(page.getByTestId("projects-sidebar")).not.toContainText("Operating Systems");

    await page.getByTestId("toggle-archived-projects").click();
    await expect(page.getByTestId("projects-sidebar")).toContainText("Operating Systems");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("Phase 6 — Mobile/Tablet Responsive & Offline Airplane Mode PWA E2E", () => {
  let tmpDir: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;
  let remoteBucket: {
    backupGz: Buffer;
    manifest: CloudSyncManifest;
    modifiedTime: string;
  } | null = null;

  test.beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-p6-pwa-"));
    const mockDrive: DriveAppDataClient = {
      async readManifest() {
        if (!remoteBucket) return null;
        return {
          fileId: "manifest-p6",
          manifest: remoteBucket.manifest,
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async downloadBackupGz() {
        if (!remoteBucket) return null;
        return {
          fileId: "backup-p6",
          data: Buffer.from(remoteBucket.backupGz),
          modifiedTime: remoteBucket.modifiedTime,
        };
      },
      async uploadBackupAndManifest(_userId, backupGz, manifest) {
        const modifiedTime = new Date().toISOString();
        remoteBucket = {
          backupGz: Buffer.from(backupGz),
          manifest: { ...manifest },
          modifiedTime,
        };
        return {
          backupFileId: "backup-p6",
          manifestFileId: "manifest-p6",
          modifiedTime,
        };
      },
    };

    appInstance = createApp({
      authMode: "google",
      dataDir: path.join(tmpDir, "data"),
      clientDistDir: path.resolve("dist/client"),
      oauthConfig: {
        clientId: "p6-pwa-client",
        clientSecret: "p6-pwa-secret",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      driveClient: mockDrive,
      syncDebounceMs: 60_000,
    });

    await new Promise<void>((resolve) => {
      server = appInstance.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("17. Smartphone (390x844) & Tablet (768x1024): Mobile top bar, 4↔5 bottom nav swap, Quick Capture FAB clearance, Airplane Mode offline task capture + recurring check-off + offline reload + LWW sync", async ({
    page,
    context,
  }) => {
    remoteBucket = null;
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-p6-mobile-1",
      email: "tasks.mobile@example.com",
      name: "Tasks Mobile User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });

    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // Activate Service Worker so offline reload works
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // 1. Mobile top bar: 1 compact row (<= 68px), Tasks|Journal in top bar, Demo|Live moved to Account menu & Settings
    const topbarHeight = await page
      .getByTestId("header-bar")
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(topbarHeight).toBeLessThanOrEqual(68);
    await expect(page.getByTestId("workspace-switcher")).toBeVisible();
    await expect(page.getByTestId("mode-demo")).toHaveCount(0);
    await expect(page.getByTestId("mode-live")).toHaveCount(0);

    await page.getByTestId("account-menu-btn").click();
    await expect(page.getByTestId("account-mode-demo")).toBeVisible();
    await expect(page.getByTestId("account-mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.keyboard.press("Escape");

    // 2. Mobile bottom nav has 4 Tasks tabs and swaps cleanly to 5 Journal tabs
    const bottomNav = page.getByTestId("mobile-bottom-nav");
    await expect(bottomNav.locator('[role="tab"]')).toHaveCount(4);
    await page.getByTestId("workspace-journal").click();
    await expect(bottomNav.locator('[role="tab"]')).toHaveCount(5);
    await expect(page.getByTestId("tasks-quick-capture-fab")).toHaveCount(0);
    await page.getByTestId("workspace-tasks").click();
    await expect(bottomNav.locator('[role="tab"]')).toHaveCount(4);

    // 3. Circular + Quick Capture FAB clears mobile bottom tab bar cleanly
    const fab = page.getByTestId("tasks-quick-capture-fab");
    await expect(fab).toBeVisible();
    const navBox = await bottomNav.boundingBox();
    const fabBox = await fab.boundingBox();
    expect(navBox).not.toBeNull();
    expect(fabBox).not.toBeNull();
    expect(fabBox!.y + fabBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    // Zero horizontal overflow across all 4 Tasks tabs at 390x844
    for (const tabId of ["today", "tomorrow", "upcoming", "projects"]) {
      await page.getByTestId(`tab-${tabId}`).click();
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(hasOverflow).toBe(false);
    }

    // Zero horizontal overflow at 768x1024 tablet viewport
    await page.setViewportSize({ width: 768, height: 1024 });
    for (const tabId of ["today", "tomorrow", "upcoming", "projects"]) {
      await page.getByTestId(`tab-${tabId}`).click();
      const hasOverflow = await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 2,
      );
      expect(hasOverflow).toBe(false);
    }

    // Switch back to 390x844 smartphone and enter AIRPLANE MODE
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("tab-today").click();
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await expect(page.getByTestId("offline-sync-pill-mobile")).toContainText(
      "Offline",
    );

    // 4. Quick Capture recurring task 100% offline using unified upward listbox chips
    await fab.click();
    await expect(page.getByTestId("quick-capture-input")).toBeFocused();
    await page.getByTestId("qc-chip-priority").click();
    await page
      .getByTestId("qc-picker-priority")
      .getByRole("option", { name: /High/i })
      .click();
    await page.getByTestId("qc-chip-effort").click();
    await page
      .getByTestId("qc-picker-effort")
      .getByRole("option", { name: /30m/i })
      .click();
    await page
      .getByTestId("quick-capture-input")
      .fill("Offline flashcards review !high ~30m every day");
    await page.getByTestId("quick-capture-submit").click();

    await expect(page.getByTestId("today-active-list")).toContainText(
      "Offline flashcards review",
    );

    // 4b. Verify Phase 7 Calendar View works 100% offline with zero overflow
    await page.getByTestId("tab-upcoming").click();
    await page.getByTestId("upcoming-view-calendar").click();
    await expect(page.getByTestId("tasks-calendar-view")).toBeVisible();
    await expect(page.getByTestId("calendar-day-detail")).toContainText(
      "Offline flashcards review",
    );
    const calOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(calOverflow).toBe(false);
    await page.getByTestId("upcoming-view-list").click();
    await page.getByTestId("tab-today").click();

    // 5. Check off recurring task offline -> rolls forward to Tomorrow & logs in Completed today
    await page
      .getByRole("button", { name: 'Complete "Offline flashcards review"' })
      .click();
    await expect(page.getByTestId("today-active-list")).not.toContainText(
      "Offline flashcards review",
    );

    // 6. FULL OFFLINE COLD RELOAD -> verify persistence in OPFS + unified Completed today section!
    await page.reload();
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();
    await expect(page.getByTestId("today-done-list")).toContainText(
      "Offline flashcards review",
    );

    await page.getByTestId("tab-tomorrow").click();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText(
      "Offline flashcards review",
    );

    // 7. Reconnect (exit Airplane Mode) -> LWW sync pushes snapshot to Drive
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect
      .poll(() => remoteBucket?.manifest.revision ?? 0, { timeout: 10000 })
      .toBeGreaterThanOrEqual(1);

    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !msg.includes("ERR_INTERNET_DISCONNECTED") &&
        !msg.includes("Failed to fetch") &&
        !msg.includes("net::ERR_FAILED"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("18. Signed-out mobile visitor (390x844): auto-lands in Demo Mode on Tasks -> Today with amber status dot, compact 1-row top bar, and Sign in modal", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();
    await expect(page.getByTestId("overdue-banner")).toBeVisible();
    await expect(page.getByTestId("header-sign-in-btn")).toBeVisible();
    await expect(page.getByTestId("workspace-switcher")).toBeVisible();
    await expect(page.getByTestId("mode-demo")).toHaveCount(0);

    const headerHeight = await page
      .getByTestId("header-bar")
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(headerHeight).toBeLessThanOrEqual(68);

    await page.getByTestId("header-sign-in-btn").click();
    await expect(page.getByTestId("sign-in-modal")).toBeVisible();
    await page.getByTestId("signin-continue-demo-btn").click();
    await expect(page.getByTestId("sign-in-modal")).toBeHidden();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(overflow).toBe(false);
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("19. Phase 7 Calendar View: icon-only List|Calendar toggle, desktop chips, filters, day drill-down, reschedule/complete & mobile dots", async ({
    page,
    context,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${baseUrl}/?mode=demo`);

    await page.getByTestId("tab-upcoming").click();
    await expect(page.getByTestId("tasks-upcoming-view")).toBeVisible();

    // Icon-only List | Calendar segmented toggle
    const listBtn = page.getByTestId("upcoming-view-list");
    const calBtn = page.getByTestId("upcoming-view-calendar");
    await expect(listBtn).toHaveAttribute("aria-pressed", "true");
    await expect(calBtn).toHaveAttribute("aria-pressed", "false");
    expect((await listBtn.innerText()).trim()).toBe("");
    expect((await calBtn.innerText()).trim()).toBe("");

    await calBtn.click();
    await expect(calBtn).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("tasks-calendar-view")).toBeVisible();
    await expect(page.getByTestId("calendar-month-grid")).toBeVisible();

    // Desktop chips are visible and show demo assessment/task titles
    await expect(page.getByTestId("calendar-month-grid")).toContainText(
      "STAT210",
    );

    // Distinct muted purple for Assessments vs yellow for Due dates
    const assessChip = page
      .locator(".dc-cal-chip.is-assessment")
      .first();
    await expect(assessChip).toBeVisible();
    const assessLegendColor = await page
      .locator(".dc-cal-legend-item.is-assessment")
      .evaluate((el) => getComputedStyle(el).color);
    const dueLegendColor = await page
      .locator(".dc-cal-legend-item.is-due")
      .evaluate((el) => getComputedStyle(el).color);
    expect(assessLegendColor).not.toBe(dueLegendColor);

    // Filter parity: filtering by Assessment keeps only assessments on the calendar
    await page.getByTestId("upcoming-type-filter").click();
    await page.getByRole("option", { name: "Assessment" }).click();
    await expect(page.getByTestId("calendar-month-grid")).toContainText(
      "CS201 Midterm",
    );
    await expect(page.getByTestId("calendar-month-grid")).not.toContainText(
      "Weekly laundry",
    );
    await page.getByTestId("upcoming-reset-filters").click();

    // Month navigation + jump back to today
    const initialMonth = await page
      .getByTestId("calendar-month-label")
      .innerText();
    await page.getByTestId("calendar-next-month").click();
    await expect(page.getByTestId("calendar-month-label")).not.toHaveText(
      initialMonth,
    );
    await page.getByTestId("calendar-jump-today").click();
    await expect(page.getByTestId("calendar-month-label")).toHaveText(
      initialMonth,
    );

    // Clicking a day with tasks reveals them in the selected day detail panel
    await page.getByTestId("calendar-day-2027-01-02").click();
    await expect(page.getByTestId("calendar-day-detail")).toContainText(
      "Jan 2",
    );

    // Mobile viewport (390x844): compact dots shown, chips hidden, zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(mobileOverflow).toBe(false);
    const chipsDisplay = await page
      .locator(".dc-cal-chips")
      .first()
      .evaluate((el) => getComputedStyle(el).display);
    const dotsDisplay = await page
      .locator(".dc-cal-dots")
      .first()
      .evaluate((el) => getComputedStyle(el).display);
    expect(chipsDisplay).toBe("none");
    expect(dotsDisplay).toBe("flex");
    const maxDotsInCell = await page.locator(".dc-cal-cell").evaluateAll((cells) =>
      cells.reduce(
        (max, cell) => Math.max(max, cell.querySelectorAll(".dc-cal-dot").length),
        0,
      ),
    );
    expect(maxDotsInCell).toBeLessThanOrEqual(3);

    // Live mode check: sign in, add a task, view on Calendar, reschedule via TaskDatePopover, then complete it
    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-p7-cal-1",
      email: "tasks.calendar@example.com",
      name: "Tasks Calendar User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();
    await page.getByTestId("tasks-quick-capture-fab").click();
    await page
      .getByTestId("quick-capture-input")
      .fill("Calendar E2E Task #study");
    await page.getByTestId("quick-capture-submit").click();
    await expect(page.getByTestId("today-active-list")).toContainText(
      "Calendar E2E Task",
    );

    await page.getByTestId("tab-upcoming").click();
    await page.getByTestId("upcoming-view-calendar").click();
    await expect(page.getByTestId("calendar-day-detail")).toContainText(
      "Calendar E2E Task",
    );

    // Open unified Do | Due TaskDatePopover from the Do pill -> add a Due date without opening Task Details
    await page
      .getByTestId("calendar-day-detail")
      .locator('[data-testid^="task-do-date-"]')
      .first()
      .click();
    await expect(page.getByTestId("date-popover-field-tabs")).toBeVisible();
    await page.getByTestId("date-popover-tab-due").click();
    await expect(page.getByTestId("date-popover-tab-due")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.getByTestId("date-popover-next-week").click();
    await expect(page.getByTestId("calendar-day-detail")).toContainText("Due");

    // Reschedule Do Date to Tomorrow via TaskDatePopover
    await page
      .getByTestId("calendar-day-detail")
      .locator('[data-testid^="task-do-date-"]')
      .first()
      .click();
    await page.getByTestId("date-popover-tomorrow").click();
    await expect(page.getByTestId("calendar-day-detail")).not.toContainText(
      "Calendar E2E Task",
    );

    // Find it on Tomorrow's cell and complete it
    const tomorrowIso = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    const tomorrowCell = page.getByTestId(`calendar-day-${tomorrowIso}`);
    await tomorrowCell.click();
    await expect(page.getByTestId("calendar-day-detail")).toContainText(
      "Calendar E2E Task",
    );
    await page
      .getByTestId("calendar-day-detail")
      .getByRole("button", { name: 'Complete "Calendar E2E Task"' })
      .click();
    await expect(page.getByTestId("calendar-day-detail")).not.toContainText(
      "Calendar E2E Task",
    );

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("20. Phase 7 Bulk Task Editing & Subtle TaskRow Dimming: Select mode, parent auto-selects subtasks, chaining, Duplicate, Delete, Done & mobile clearance", async ({
    page,
    context,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-p7-batch-1",
      email: "tasks.batch@example.com",
      name: "Tasks Batch User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // Create a parent task + 1 subtask via Quick Capture
    await page.getByTestId("tasks-quick-capture-fab").click();
    await page
      .getByTestId("quick-capture-input")
      .fill("Batch Parent #study !medium ~30m");
    await page.getByTestId("quick-capture-submit").click();
    await expect(page.getByTestId("today-active-list")).toContainText(
      "Batch Parent",
    );

    await page
      .getByRole("button", { name: "Batch Parent", exact: true })
      .click();
    await page.getByTestId("drawer-add-subtask-trigger").click();
    await page.getByTestId("quick-capture-input").press("Home");
    await page.keyboard.type("Batch Child ");
    await page.getByTestId("quick-capture-submit").click();
    await page.getByTestId("task-drawer-close").click();
    await expect(page.getByTestId("today-active-list")).toContainText(
      "Batch Child",
    );

    // Verify subtle TaskRow dimming at rest vs full opacity on hover
    const parentRow = page
      .locator('[data-testid^="task-row-"]', { hasText: "Batch Parent" })
      .first();
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(10, 10);
    await expect
      .poll(
        () =>
          parentRow
            .locator(".dc-task-meta-inline")
            .first()
            .evaluate((el) => Number(getComputedStyle(el).opacity)),
        { timeout: 2000 },
      )
      .toBeLessThan(0.55);
    await parentRow.hover();
    await expect
      .poll(
        () =>
          parentRow
            .locator(".dc-task-meta-inline")
            .first()
            .evaluate((el) => Number(getComputedStyle(el).opacity)),
        { timeout: 2000 },
      )
      .toBeGreaterThan(0.95);

    // Enter icon-only Select mode
    const selectToggle = page.getByTestId("tasks-select-toggle");
    expect((await selectToggle.innerText()).trim()).toBe("");
    await selectToggle.click();
    await expect(page.getByTestId("task-batch-bar")).toBeVisible();
    await expect(page.getByTestId("tasks-quick-capture-fab")).toHaveCount(0);

    // Checking parent auto-selects its open child subtask (count = 2)
    await parentRow.locator('[data-testid^="select-task-"]').first().click();
    await expect(page.getByTestId("batch-selected-count")).toHaveText("2");

    // Chaining property edit: Priority -> Urgent keeps Select mode active
    await page.getByTestId("batch-action-priority").click();
    await page.getByTestId("batch-priority-urgent").click();
    await expect(page.getByTestId("task-batch-bar")).toBeVisible();
    await expect(page.getByTestId("batch-selected-count")).toHaveText("2");
    await expect(parentRow).toContainText("****");

    // Duplicate clones parent + child once each (total 2 parents) and EXITS Select mode
    await page.getByTestId("batch-action-duplicate").click();
    await expect(page.getByTestId("task-batch-bar")).toHaveCount(0);
    await expect(
      page.getByTestId("today-active-list").locator('[data-testid^="task-row-"]', {
        hasText: "Batch Parent",
      }),
    ).toHaveCount(2);

    // Works identically for selecting ONLY 1 task -> Delete w/ inline confirm
    await page.getByTestId("tasks-select-toggle").click();
    const secondChildCheckbox = page
      .locator('[data-testid^="subtask-row-"]', { hasText: "Batch Child" })
      .last()
      .locator('[data-testid^="select-task-"]');
    await secondChildCheckbox.click();
    await expect(page.getByTestId("batch-selected-count")).toHaveText("1");
    await page.getByTestId("batch-action-delete").click();
    await expect(page.getByTestId("batch-delete-confirm-banner")).toBeVisible();
    const confirmBg = await page
      .getByTestId("batch-delete-confirm-banner")
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(confirmBg).not.toBe("rgba(0, 0, 0, 0)");
    expect(confirmBg).toContain("rgb(");
    await page.getByTestId("batch-delete-confirm-btn").click();
    await expect(page.getByTestId("task-batch-bar")).toHaveCount(0);

    // Reschedule one task to Tomorrow so Tomorrow tab has a parent task with a subtask due Today
    await page.getByTestId("tasks-quick-capture-fab").click();
    await page
      .getByTestId("quick-capture-input")
      .fill("Cross-Tab Parent do:tom");
    await page.getByTestId("quick-capture-submit").click();
    await page.getByTestId("tab-tomorrow").click();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText(
      "Cross-Tab Parent",
    );
    await page
      .getByRole("button", { name: "Cross-Tab Parent", exact: true })
      .click();
    await page.getByTestId("drawer-add-subtask-trigger").click();
    await page.getByTestId("quick-capture-input").press("Home");
    await page.keyboard.type("Sub On Today do:today ");
    await page.getByTestId("quick-capture-submit").click();
    await page.getByTestId("task-drawer-close").click();

    // Open subtask quick-capture from Tomorrow tab -> must pre-fill do:tom!
    const crossTabRow = page
      .locator('[data-testid^="task-row-"]', { hasText: "Cross-Tab Parent" })
      .first();
    await crossTabRow.locator('[data-testid^="subtask-add-trigger-"]').click();
    await expect(page.getByTestId("quick-capture-input")).toHaveValue(
      /do:tom/,
    );
    await page.getByTestId("quick-capture-input").press("Home");
    await page.keyboard.type("Sub On Tom ");
    await page.getByTestId("quick-capture-submit").click();

    // Task Details on Today tab must show ALL subtasks (both Today & Tomorrow subtasks!)
    await page.getByTestId("tab-today").click();
    await page
      .getByRole("button", { name: "Cross-Tab Parent", exact: true })
      .click();
    await expect(page.getByTestId("task-detail-drawer")).toContainText(
      "Subtasks (0/2)",
    );
    const drawerSubtasksList = page.getByTestId("drawer-subtasks-list");
    await expect(drawerSubtasksList).toBeVisible();
    await expect(
      drawerSubtasksList.locator('[data-testid^="task-row-"]'),
    ).toHaveCount(2);
    await expect(drawerSubtasksList).toContainText("Sub On Today");
    await expect(drawerSubtasksList).toContainText("Sub On Tom");
    await expect(
      drawerSubtasksList
        .locator('[data-testid^="task-row-"]', { hasText: "Sub On Tom" })
        .locator('[data-testid^="task-do-date-"]'),
    ).toContainText("Do Tomorrow");

    // Icon-only Select button inside TaskDetailDrawer enables batch editing for subtasks via TaskBatchBar
    const drawerSelectToggle = page.getByTestId("drawer-subtasks-select-toggle");
    await expect(drawerSelectToggle).toBeVisible();
    expect((await drawerSelectToggle.innerText()).trim()).toBe("");
    await drawerSelectToggle.click();
    await expect(page.getByTestId("task-batch-bar")).toBeVisible();
    await expect(page.getByTestId("drawer-add-subtask-trigger")).toHaveCount(0);
    await drawerSubtasksList
      .locator('[data-testid^="task-row-"]', { hasText: "Sub On Tom" })
      .locator('[data-testid^="select-task-"]')
      .click();
    await expect(page.getByTestId("batch-selected-count")).toHaveText("1");
    await page.getByTestId("batch-action-priority").click();
    await page.getByTestId("batch-priority-urgent").click();
    await expect(
      drawerSubtasksList.locator('[data-testid^="task-row-"]', {
        hasText: "Sub On Tom",
      }),
    ).toContainText("****");
    await page.getByTestId("task-drawer-close").click();
    await expect(page.getByTestId("task-batch-bar")).toHaveCount(0);

    // Back to Today parent for mobile check
    await page.getByTestId("tab-today").click();

    // Mobile viewport check: TaskBatchBar clears bottom nav with zero horizontal overflow
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByTestId("tasks-select-toggle").click();
    await page.getByTestId("batch-select-all-btn").click();
    await expect(page.getByTestId("task-batch-bar")).toBeVisible();
    const barBox = await page.getByTestId("task-batch-bar").boundingBox();
    const navBox = await page
      .getByTestId("mobile-bottom-nav")
      .boundingBox();
    expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(navBox!.y + 2);
    const mobileOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 2,
    );
    expect(mobileOverflow).toBe(false);

    // Done marks selected open tasks completed and exits Select mode
    await page.getByTestId("batch-action-complete").click();
    await expect(page.getByTestId("task-batch-bar")).toHaveCount(0);
    await expect(page.getByTestId("today-done-list")).toContainText("Batch Parent");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("21. Phase 7 AI Batch Import & Pacing Prompt Relay: icon-only triggers, Tomorrow default, Project pre-select, offline prompt/preview/shift/apply/reload/undo", async ({
    page,
    context,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-p7-relay-1",
      email: "tasks.relay@example.com",
      name: "Tasks Relay User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await context.addCookies([
      {
        name: "deuxcer_session",
        value: sessionToken,
        domain: "127.0.0.1",
        path: "/",
      },
    ]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // Wait for SW precaching so offline reload works
    await page.evaluate(async () => {
      if ("serviceWorker" in navigator) {
        await navigator.serviceWorker.ready;
      }
    });
    await page.reload();
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // Verify icon-only Batch Import Relay button on all 4 tabs
    for (const tabId of ["today", "tomorrow", "upcoming", "projects"]) {
      await page.getByTestId(`tab-${tabId}`).click();
      const btn = page.getByTestId("tasks-batch-relay-btn");
      await expect(btn).toBeVisible();
      expect((await btn.innerText()).trim()).toBe("");
    }

    // Create a project so we can verify ProjectDetailDrawer pre-selection
    await page.getByTestId("new-project-btn").click();
    await page.getByTestId("project-name-input").fill("Relay Course");
    await page.getByTestId("project-submit-btn").click();
    await expect(page.getByTestId("project-detail-drawer")).toContainText("Relay Course");
    const projRelayBtn = page.getByTestId("project-batch-relay-btn");
    await expect(projRelayBtn).toBeVisible();
    expect((await projRelayBtn.innerText()).trim()).toBe("");
    await projRelayBtn.click();
    await expect(page.getByTestId("task-batch-relay-modal")).toBeVisible();
    await expect(page.getByTestId("relay-target-project")).toContainText("Relay Course");
    await page.getByTestId("relay-close-btn").click();
    await page.getByTestId("project-drawer-close").click();

    // Verify Tomorrow tab defaults Start Date to Tomorrow
    await page.getByTestId("tab-tomorrow").click();
    await page.getByTestId("tasks-batch-relay-btn").click();
    await expect(page.getByTestId("relay-start-date-btn")).toContainText("Tomorrow");
    await page.getByTestId("relay-close-btn").click();

    // --- ENTER AIRPLANE MODE (100% OFFLINE) ---
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));

    await page.getByTestId("tab-today").click();
    await page.getByTestId("tasks-batch-relay-btn").click();
    await expect(page.getByTestId("task-batch-relay-modal")).toBeVisible();

    // Step 1: Generate Prompt
    await page
      .getByTestId("relay-raw-input")
      .fill("Ep 1: Intro (30m)\nEp 2: Graphs (60m)\nEp 3: DP (45m)");
    await page.getByTestId("relay-pacing-input").fill("1h daily");
    await page.getByTestId("relay-generate-btn").click();
    await expect(page.getByTestId("relay-prompt-meta")).toContainText("60d calendar");
    await expect(page.getByTestId("relay-prompt-output")).toHaveValue(/Ep 1: Intro/);
    await expect(page.getByTestId("relay-prompt-output")).toHaveValue(/15, 30, 45, 60, 120, 180/);

    // Step 2: Paste fenced JSON -> Validate & Preview -> Shift +1d -> Uncheck 1 -> Import
    const todayIso = await page.evaluate(() => {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });
    const tomorrowIso = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    });

    const fencedJson = [
      "```json",
      JSON.stringify({
        tasks: [
          {
            title: "Relay Video 1",
            doDate: todayIso,
            effortMinutes: 30,
            priority: "high",
            taskType: "study",
          },
          {
            title: "Relay Video 2",
            doDate: todayIso,
            effortMinutes: 60,
            priority: "medium",
            taskType: "study",
          },
          {
            title: "Relay Video 3 (Skip)",
            doDate: tomorrowIso,
            effortMinutes: 45,
            priority: "low",
            taskType: "study",
          },
        ],
      }),
      "```",
    ].join("\n");

    await page.getByTestId("relay-json-input").fill(fencedJson);
    await page.getByTestId("relay-preview-btn").click();
    await expect(page.getByTestId("relay-schedule-preview")).toBeVisible();
    await expect(page.getByTestId(`relay-day-card-${todayIso}`)).toContainText("90m");

    // Shift +1d moves Today's tasks to Tomorrow!
    await page.getByTestId("relay-shift-plus").click();
    await expect(page.getByTestId("relay-shift-reset")).toHaveText("+1d");
    await expect(page.getByTestId(`relay-day-card-${tomorrowIso}`)).toContainText("Relay Video 1");

    // Uncheck 3rd item
    await page.getByTestId("relay-item-check-2").click();
    await expect(page.getByTestId("relay-apply-btn")).toContainText("Import 2 Tasks");

    // Apply offline
    await page.getByTestId("relay-apply-btn").click();
    await expect(page.getByTestId("relay-feedback")).toContainText("Imported 2 tasks");
    await expect(page.getByTestId("relay-undo-last-btn")).toBeVisible();
    await page.getByTestId("relay-close-btn").click();

    // Verify imported tasks on Tomorrow tab & persist across offline reload
    await page.getByTestId("tab-tomorrow").click();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("Relay Video 1");
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("Relay Video 2");
    await expect(page.getByTestId("tomorrow-task-list")).not.toContainText("Relay Video 3 (Skip)");

    await page.reload();
    await page.getByTestId("tab-tomorrow").click();
    await expect(page.getByTestId("tomorrow-task-list")).toContainText("Relay Video 1");

    // Open History & Undo Batch offline -> removes both tasks
    await page.getByTestId("tasks-batch-relay-btn").click();
    await page.getByTestId("relay-tab-history").click();
    await expect(page.getByTestId("relay-history-list")).toContainText("2 tasks");
    await page.getByTestId("relay-history-list").getByRole("button", { name: /Undo Batch/i }).first().click();
    await expect(page.getByTestId("relay-feedback")).toContainText("removed 2 tasks");
    await page.getByTestId("relay-close-btn").click();
    await expect(page.getByTestId("tasks-tomorrow-view")).not.toContainText("Relay Video 1");

    await context.setOffline(false);

    const unexpectedErrors = consoleErrors.filter(
      (msg) =>
        !msg.includes("ERR_INTERNET_DISCONNECTED") &&
        !msg.includes("Failed to fetch") &&
        !msg.includes("net::ERR_FAILED"),
    );
    expect(unexpectedErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe("Phase 7 — One-Time Notion API Import E2E", () => {
  let tmpDir: string;
  let mockNotionServer: http.Server;
  let notionBaseUrl: string;
  let appInstance: AppInstance;
  let server: http.Server;
  let baseUrl: string;

  const MOCK_TOKEN = "ntn_e2e_notion_secret_456";
  const ROOT_ID = "11111111-1111-4111-8111-222222222222";
  const TASKS_DB_ID = "44444444-4444-4444-8444-222222222222";
  const PROJS_DB_ID = "55555555-5555-4555-8555-222222222222";
  const PROJ_ACTIVE_ID = "66666666-6666-4666-8666-222222222201";
  const PROJ_DONE_ID = "66666666-6666-4666-8666-222222222202";
  const TASK_OPEN_ID = "77777777-7777-4777-8777-222222222201";
  const TASK_SUB_ID = "77777777-7777-4777-8777-222222222202";
  const TASK_DONE_ID = "77777777-7777-4777-8777-222222222203";
  const TASK_ORPHAN_ID = "77777777-7777-4777-8777-222222222204";

  test.beforeAll(async () => {
    mockNotionServer = http.createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${MOCK_TOKEN}`) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ code: "unauthorized", message: "Bad token" }));
        return;
      }
      const p = (req.url ?? "/").split("?")[0]!;
      const ok = (body: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (p === "/v1/users/me") {
        ok({ id: "bot-e2e", name: "E2E Bot", bot: { workspace_name: "E2E Notion" } });
        return;
      }
      if (p === "/v1/search") {
        let raw = "";
        for await (const ch of req) raw += String(ch);
        const body = raw ? (JSON.parse(raw) as { filter?: { value?: string } }) : {};
        if (body.filter?.value === "page") {
          ok({
            results: [
              {
                object: "page",
                id: ROOT_ID,
                properties: {
                  title: { type: "title", title: [{ plain_text: "Ultimate Tasks 3.0" }] },
                },
              },
            ],
            next_cursor: null,
            has_more: false,
          });
          return;
        }
        ok({ results: [], next_cursor: null, has_more: false });
        return;
      }
      if (p === `/v1/blocks/${ROOT_ID}/children`) {
        ok({
          results: [
            { object: "block", id: TASKS_DB_ID, type: "child_database", child_database: { title: "Tasks [UT]" } },
            { object: "block", id: PROJS_DB_ID, type: "child_database", child_database: { title: "Projects [UT]" } },
          ],
          next_cursor: null,
          has_more: false,
        });
        return;
      }
      if (p === `/v1/databases/${TASKS_DB_ID}`) {
        ok({
          object: "database",
          id: TASKS_DB_ID,
          title: [{ plain_text: "Tasks [UT]" }],
          properties: {
            Name: { type: "title" },
            Project: { type: "relation", relation: { database_id: PROJS_DB_ID } },
          },
        });
        return;
      }
      if (p === `/v1/databases/${PROJS_DB_ID}`) {
        ok({
          object: "database",
          id: PROJS_DB_ID,
          title: [{ plain_text: "Projects [UT]" }],
          properties: { Name: { type: "title" } },
        });
        return;
      }
      if (p === `/v1/databases/${PROJS_DB_ID}/query`) {
        ok({
          results: [
            {
              object: "page",
              id: PROJ_ACTIVE_ID,
              icon: { type: "emoji", emoji: "📚" },
              properties: {
                Name: { type: "title", title: [{ plain_text: "Notion Study" }] },
                Status: { type: "status", status: { name: "Doing" } },
              },
            },
            {
              object: "page",
              id: PROJ_DONE_ID,
              properties: {
                Name: { type: "title", title: [{ plain_text: "Archived Proj" }] },
                Status: { type: "status", status: { name: "Done", group: "complete" } },
              },
            },
          ],
          next_cursor: null,
          has_more: false,
        });
        return;
      }
      if (p === `/v1/databases/${TASKS_DB_ID}/query`) {
        const d = new Date();
        const todayIso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        ok({
          results: [
            {
              object: "page",
              id: TASK_OPEN_ID,
              properties: {
                Name: { type: "title", title: [{ plain_text: "Migrated Notion Task" }] },
                Status: { type: "status", status: { name: "To Do" } },
                Priority: { type: "select", select: { name: "High" } },
                Project: { type: "relation", relation: [{ id: PROJ_ACTIVE_ID }] },
                Due: { type: "date", date: { start: todayIso } },
              },
            },
            {
              object: "page",
              id: TASK_SUB_ID,
              properties: {
                Name: { type: "title", title: [{ plain_text: "Migrated Notion Subtask" }] },
                Status: { type: "status", status: { name: "To Do" } },
                "Parent Task": { type: "relation", relation: [{ id: TASK_OPEN_ID }] },
              },
            },
            {
              object: "page",
              id: TASK_DONE_ID,
              properties: {
                Name: { type: "title", title: [{ plain_text: "Skipped Done Notion Task" }] },
                Status: { type: "status", status: { name: "Done", group: "complete" } },
              },
            },
            {
              object: "page",
              id: TASK_ORPHAN_ID,
              properties: {
                Name: { type: "title", title: [{ plain_text: "Skipped Orphan Subtask" }] },
                Status: { type: "status", status: { name: "To Do" } },
                "Parent Task": { type: "relation", relation: [{ id: TASK_DONE_ID }] },
              },
            },
          ],
          next_cursor: null,
          has_more: false,
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) =>
      mockNotionServer.listen(0, "127.0.0.1", () => resolve()),
    );
    const nAddr = mockNotionServer.address() as { port: number };
    notionBaseUrl = `http://127.0.0.1:${nAddr.port}/v1`;

    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "deuxcer-e2e-p7-notion-"));
    appInstance = createApp({
      authMode: "google",
      dataDir: path.join(tmpDir, "data"),
      clientDistDir: path.resolve("dist/client"),
      oauthConfig: {
        clientId: "p7n-client",
        clientSecret: "p7n-secret",
        redirectUri: "http://127.0.0.1/api/auth/google/callback",
        publicBaseUrl: "http://127.0.0.1",
      },
      driveClient: null,
      notionApiBaseUrl: notionBaseUrl,
      syncDebounceMs: 60_000,
    });
    await new Promise<void>((resolve) =>
      (server = appInstance.app.listen(0, "127.0.0.1", () => resolve())),
    );
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  test.afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
    await new Promise<void>((resolve, reject) =>
      mockNotionServer.close((err) => (err ? reject(err) : resolve())),
    );
    appInstance.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("22. Phase 7 One-Time Notion API Import: offline gating, preview counts, emoji & Due->do_date import, token cleared, and 1-click Undo", async ({
    page,
    context,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const { sessionToken } = appInstance.createTestSession!({
      googleSub: "google-p7-notion-1",
      email: "tasks.notion@example.com",
      name: "Tasks Notion User",
      accessToken: "mock-access",
      refreshToken: "mock-refresh",
      accessTokenExpiresAt: new Date(Date.now() + 3600_000).toISOString(),
    });
    await context.addCookies([
      { name: "deuxcer_session", value: sessionToken, domain: "127.0.0.1", path: "/" },
    ]);

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(baseUrl);
    await expect(page.getByTestId("tasks-today-view")).toBeVisible();

    // Open Settings -> Tasks & verify offline gating
    await page.getByTestId("settings-btn").click();
    await page.getByTestId("settings-tab-tasks").click();
    await expect(page.getByTestId("notion-import-card")).toBeVisible();

    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await expect(page.getByTestId("notion-offline-badge")).toBeVisible();
    await expect(page.getByTestId("notion-token-input")).toBeDisabled();
    await expect(page.getByTestId("notion-preview-btn")).toBeDisabled();

    // Reconnect -> Preview -> Import -> Token cleared -> Verify Tasks -> Undo
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByTestId("notion-offline-badge")).toHaveCount(0);

    await page.getByTestId("notion-token-input").fill(MOCK_TOKEN);
    await page.getByTestId("notion-preview-btn").click();
    await expect(page.getByTestId("notion-preview-summary")).toBeVisible();
    await expect(page.getByTestId("notion-preview-summary")).toContainText("E2E Notion");
    await expect(page.getByTestId("notion-preview-summary")).toContainText("1 done skipped");
    await expect(page.getByTestId("notion-preview-summary")).toContainText("1 inactive projects");
    await expect(page.getByTestId("notion-preview-summary")).toContainText("1 orphan subtasks");
    await expect(page.getByTestId("notion-apply-btn")).toContainText("Import 3 Items");

    await page.getByTestId("notion-apply-btn").click();
    await expect(page.getByTestId("notion-import-result")).toContainText(
      "1 projects · 1 tasks · 1 subtasks imported",
    );
    await expect(page.getByTestId("notion-token-input")).toHaveValue("");

    await page.getByRole("button", { name: "Close settings modal" }).click();
    await expect(page.getByTestId("today-active-list")).toContainText("Migrated Notion Task");
    await expect(page.getByTestId("today-active-list")).toContainText("Migrated Notion Subtask");
    await expect(page.getByTestId("today-active-list")).toContainText("📚");
    await expect(page.getByTestId("tasks-today-view")).not.toContainText("Skipped Done Notion Task");
    await expect(page.getByTestId("tasks-today-view")).not.toContainText("Skipped Orphan Subtask");

    // Undo via Batch History in TaskBatchImportModal -> cleans up both tasks & empty project!
    await page.getByTestId("tasks-batch-relay-btn").click();
    await page.getByTestId("relay-tab-history").click();
    await expect(page.getByTestId("relay-history-list")).toContainText("Notion");
    await page.getByTestId("relay-history-list").getByRole("button", { name: /Undo Batch/i }).first().click();
    await expect(page.getByTestId("relay-feedback")).toContainText("removed 2 tasks");
    await page.getByTestId("relay-close-btn").click();

    await expect(page.getByTestId("tasks-today-view")).not.toContainText("Migrated Notion Task");
    await page.getByTestId("tab-projects").click();
    await expect(page.getByTestId("tasks-projects-view")).not.toContainText("Notion Study");

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
