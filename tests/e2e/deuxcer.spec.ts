import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createApp, type AppInstance } from "../../server/src/app.js";
import { initializeDatabase } from "../../server/src/db/connection.js";
import { createHeuristicNerAdapter } from "../../server/src/entities/nerExtractor.js";
import { ingestCsvText } from "../../server/src/ingestion/ingestService.js";
import { createDeterministicHashEmbeddingAdapter } from "../../server/src/rag/ragEmbeddings.js";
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
      embeddingAdapter: createDeterministicHashEmbeddingAdapter(128, "e2e-hash-128"),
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

    await page.goto(baseUrl);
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

    await page.goto(baseUrl);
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

    await page.goto(baseUrl);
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

    await page.goto(baseUrl);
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

    await page.goto(`${baseUrl}?mode=demo`);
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

    await page.goto(baseUrl);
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
    await page.goto(baseUrl);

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
    await page.goto(baseUrl);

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
    await page.goto(baseUrl);

    // 1. Fixed bottom-right floating Ask button is visible across tabs (Overview & Explorer)
    const askFab = page.getByTestId("floating-ask-btn");
    await expect(askFab).toBeVisible();
    await page.getByTestId("tab-explorer").click();
    await expect(askFab).toBeVisible();
    await askFab.click();

    const modal = page.getByTestId("ask-rag-modal");
    await expect(modal).toBeVisible();
    await expect(page.getByTestId("rag-embed-status")).toContainText("Keyword Search");

    // 2. Deterministic planning extracts entity (Elena), auto-attaches Elena Wiki page, keywords & date
    await page
      .getByTestId("rag-question-input")
      .fill("What happened with Elena and testing in December 2026?");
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
    await expect(modal).toContainText("Pinned Full Days:");
    await firstItem.getByRole("button", { name: /Exclude bullet/i }).click();
    await expect(page.getByTestId("rag-restore-excluded-btn")).toContainText(
      "Restore 1 excluded",
    );
    await page.getByTestId("rag-restore-excluded-btn").click();
    await expect(page.getByTestId("rag-restore-excluded-btn")).toBeHidden();

    // 6. Build local embeddings index in-browser -> upgrades seamlessly to Hybrid RRF
    await page.getByTestId("rag-embed-index-btn").click();
    await expect(page.getByTestId("rag-embed-status")).toContainText("Hybrid", {
      timeout: 8000,
    });
    await expect(page.getByTestId("rag-token-meter")).toContainText("Hybrid RRF", {
      timeout: 8000,
    });

    // 7. Save Query Preset -> update it -> close & reopen modal -> reload preset
    await page.getByTestId("rag-save-preset-btn").click();
    await page.getByTestId("rag-preset-name-input").fill("Elena Dec Check-In");
    await page.getByTestId("rag-preset-confirm-save").click();
    await expect(page.getByTestId("rag-preset-select")).toContainText("Elena Dec Check-In");
    await expect(page.getByTestId("rag-update-preset-btn")).toBeVisible();
    await page.getByTestId("rag-update-preset-btn").click();
    await expect(page.getByTestId("rag-notice-alert")).toContainText("Updated preset");

    // 8. Click "Local Ollama (off)" inside Ask modal -> enable Ollama in Settings -> close Settings -> Ask modal refreshes immediately
    await page.getByTestId("rag-configure-ollama-btn").click();
    await expect(page.getByTestId("settings-ollama-url")).toBeVisible();
    await page.getByTestId("settings-ollama-enabled").check();
    await page.getByTestId("settings-ollama-save-btn").click();
    await page.getByRole("button", { name: "Close settings modal" }).click();
    await expect(page.getByTestId("rag-ollama-expand-btn")).toBeVisible();

    // Disable Ollama back so test leaves clean state, then close Ask modal
    await page.getByTestId("rag-close-btn").click();
    await expect(modal).toBeHidden();
    await page.getByTestId("settings-btn").click();
    await page
      .getByRole("tablist", { name: "Settings sections" })
      .getByRole("tab", { name: "RAG & AI" })
      .click();
    await page.getByTestId("settings-ollama-enabled").uncheck();
    await page.getByTestId("settings-ollama-save-btn").click();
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

    await page.goto(baseUrl);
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

    await page.goto(baseUrl);
    await expect(page.getByTestId("mode-live")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByTestId("account-menu-btn")).toBeVisible();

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
