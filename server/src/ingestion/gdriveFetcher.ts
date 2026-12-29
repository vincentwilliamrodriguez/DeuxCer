import { parse as parseHtml } from "node-html-parser";
import type { ConfigSourceTestResponse } from "../../../shared/types.js";
import { extractGdriveFolderId, HttpDomainError } from "../config.js";
import {
  extractDateFromFilename,
  selectNewestCsvCandidate,
} from "./localFolder.js";

export interface GdriveCandidate {
  fileId: string;
  filename: string;
  detectedDate: string | null;
}

export interface GdriveCsvResult {
  fileId: string;
  filename: string;
  detectedDate: string | null;
  csvText: string;
}

const REQUEST_TIMEOUT_MS = 20_000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

const FALLBACK_STEPS = [
  "Verify the Google Drive folder is shared as 'Anyone with the link can view'.",
  "Alternatively, point Settings -> Sync & Import to your Google Drive for Desktop local folder.",
  "Or upload your Daylio CSV directly through the Import modal.",
];

function decodeJsonEscapes(raw: string): string {
  return raw
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\x([0-9a-fA-F]{2})/g, (_, hex: string) =>
      String.fromCharCode(Number.parseInt(hex, 16)),
    )
    .replace(/\\"/g, "\"")
    .replace(/&quot;/gi, "\"")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">");
}

function isLikelyHtmlDocument(text: string): boolean {
  const sample = text.trimStart().slice(0, 512).toLowerCase();
  return (
    sample.startsWith("<!doctype html") ||
    sample.startsWith("<html") ||
    sample.includes("<head") ||
    sample.includes("<title>google drive")
  );
}

function isSignInPage(responseUrl: string, html: string): boolean {
  try {
    const parsed = new URL(responseUrl);
    if (parsed.hostname.toLowerCase() === "accounts.google.com") {
      return true;
    }
  } catch {
    // Ignore malformed URLs and fall back to title inspection.
  }
  return /<title[^>]*>[^<]*Sign in\s*[-–]\s*Google Accounts[^<]*<\/title>/i.test(
    html,
  );
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-fA-F]+);/g, (full, hex: string) => {
      const cp = Number.parseInt(hex, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&#(\d+);/g, (full, dec: string) => {
      const cp = Number.parseInt(dec, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    })
    .replace(/&amp;/gi, "&");
}

/**
 * Extracts CSV file candidates (`fileId`, `filename`, `detectedDate`) from a
 * link-shared Google Drive folder listing HTML page (supporting both
 * `embeddedfolderview` and main Drive folder markup).
 */
export function extractGdriveCsvCandidates(html: string): GdriveCandidate[] {
  const byId = new Map<string, GdriveCandidate>();
  const register = (fileId: string, filename: string): void => {
    const cleanId = fileId.trim();
    const cleanName = decodeHtmlEntities(filename).trim();
    if (!/^[a-zA-Z0-9_-]{20,}$/.test(cleanId)) {
      return;
    }
    if (!/\.csv$/i.test(cleanName)) {
      return;
    }
    if (byId.has(cleanId)) {
      return;
    }
    byId.set(cleanId, {
      fileId: cleanId,
      filename: cleanName,
      detectedDate: extractDateFromFilename(cleanName),
    });
  };

  let match: RegExpExecArray | null;

  // Strategy 0: Google Drive embeddedfolderview (`id="entry-<fileId>"` + `.flip-entry-title`).
  // Parse per-entry DOM nodes so missing links/titles cannot cross-match across siblings.
  // Skip Google Docs/Sheets/Slides entries (converted docs cannot be downloaded as raw CSV via `uc?export=download`).
  const gdocFallback: Array<{ fileId: string; filename: string }> = [];
  if (html.includes("entry-") && html.includes("flip-entry-title")) {
    const root = parseHtml(html);
    for (const node of root.querySelectorAll('[id^="entry-"]')) {
      const rawId = node.getAttribute("id") ?? "";
      const fileId = rawId.startsWith("entry-") ? rawId.slice(6) : "";
      if (!/^[a-zA-Z0-9_-]{20,}$/.test(fileId)) {
        continue;
      }
      const link = node.querySelector("a[href]");
      const titleEl = node.querySelector(".flip-entry-title");
      const href = link?.getAttribute("href") ?? "";
      const title = titleEl?.rawText ?? "";
      if (!href || !title) {
        continue;
      }
      if (/docs\.google\.com\/(document|spreadsheets|presentation)\//i.test(href)) {
        gdocFallback.push({ fileId, filename: title });
        continue;
      }
      register(fileId, title);
    }
    if (byId.size > 0) {
      return Array.from(byId.values());
    }
  }

  // Strategy 1: DOM elements with data-id="<fileId>" containing a CSV filename nearby.
  const dataIdRegex = /data-id=["']([a-zA-Z0-9_-]{20,})["'][\s\S]{0,600}?([\w .()-]+\.csv)/gi;
  while ((match = dataIdRegex.exec(html)) !== null) {
    register(match[1], match[2]);
  }

  // Strategy 2: Embedded Google Drive JSON/JS tuples after unescaping `\u0022`/`\"` etc.
  const decoded = decodeJsonEscapes(html);
  const tupleRegex = /"([a-zA-Z0-9_-]{25,})"\s*,\s*\[[^\]]*\]\s*,\s*"([^"]+?\.csv)"/gi;
  while ((match = tupleRegex.exec(decoded)) !== null) {
    register(match[1], match[2]);
  }

  // Strategy 3: Loose quoted ID adjacent to quoted CSV filename (Google Drive occasionally alters array arity).
  const looseRegex = /"([a-zA-Z0-9_-]{25,})"[^"]{0,120}"([^"\\]{1,160}\.csv)"/gi;
  while ((match = looseRegex.exec(decoded)) !== null) {
    if (!match[2].includes("/") && !match[2].includes("<")) {
      register(match[1], match[2]);
    }
  }

  if (byId.size === 0 && gdocFallback.length > 0) {
    for (const item of gdocFallback) {
      register(item.fileId, item.filename);
    }
  }

  return Array.from(byId.values());
}

function buildDownloadConfirmUrl(
  html: string,
  fileId: string,
): string | null {
  const formMatch = html.match(/<form[^>]+action=["']([^"']+)["'][^>]*>([\s\S]*?)<\/form>/i);
  if (formMatch) {
    const actionUrl = decodeJsonEscapes(formMatch[1]);
    const formBody = formMatch[2];
    const params = new URLSearchParams();
    const inputRegex = /<input[^>]+name=["']([^"']+)["'][^>]*value=["']([^"']*)["'][^>]*>/gi;
    let inputMatch: RegExpExecArray | null;
    while ((inputMatch = inputRegex.exec(formBody)) !== null) {
      params.set(inputMatch[1], decodeJsonEscapes(inputMatch[2]));
    }
    if (!params.has("id")) {
      params.set("id", fileId);
    }
    if (!params.has("export")) {
      params.set("export", "download");
    }
    if (params.has("confirm")) {
      const separator = actionUrl.includes("?") ? "&" : "?";
      return `${actionUrl}${separator}${params.toString()}`;
    }
  }

  const confirmLinkMatch = html.match(/href=["']([^"']*confirm=[^"']+)["']/i);
  if (confirmLinkMatch) {
    const rawHref = decodeJsonEscapes(confirmLinkMatch[1]);
    if (rawHref.startsWith("http")) {
      return rawHref;
    }
    if (rawHref.startsWith("/")) {
      return `https://drive.google.com${rawHref}`;
    }
  }

  const tokenMatch = html.match(/[?&]confirm=([a-zA-Z0-9_-]+)/i);
  if (tokenMatch) {
    return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}&confirm=${encodeURIComponent(tokenMatch[1])}`;
  }

  return null;
}

function parseValidatedFolderId(folderUrl: string): string {
  if (typeof folderUrl !== "string" || folderUrl.trim().length === 0) {
    throw new HttpDomainError({
      code: "BAD_REQUEST",
      title: "Google Drive folder URL not configured",
      message: "No Google Drive folder URL is configured.",
      steps: [
        "Open Settings -> Sync & Import and paste your link-shared Google Drive folder URL.",
        "Or configure a Local Folder Sync path / upload a CSV directly.",
      ],
      httpStatusHint: 400,
    });
  }

  const folderId = extractGdriveFolderId(folderUrl);
  if (!folderId) {
    throw new HttpDomainError({
      code: "BAD_REQUEST",
      title: "Invalid Google Drive folder URL",
      message: "Could not extract a valid folder ID from the configured Google Drive URL.",
      steps: [
        "Use a URL shaped like https://drive.google.com/drive/folders/<FOLDER_ID>.",
        "Copy the link directly from Google Drive's Share dialog.",
      ],
      httpStatusHint: 400,
    });
  }
  return folderId;
}

async function fetchFolderHtml(
  url: string,
  fetchImpl: typeof fetch,
): Promise<{ ok: boolean; status: number; url: string; html: string }> {
  const response = await fetchImpl(url, {
    method: "GET",
    redirect: "follow",
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "text/html,application/xhtml+xml",
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const html = response.ok ? await response.text() : "";
  return {
    ok: response.ok,
    status: response.status,
    url: response.url || url,
    html,
  };
}

async function listLatestGdriveCandidate(
  folderUrl: string,
  fetchImpl: typeof fetch,
): Promise<GdriveCandidate> {
  const folderId = parseValidatedFolderId(folderUrl);
  // Primary: `embeddedfolderview` returns all items without the 50-item truncation of the main Drive page.
  const embedUrl = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#list`;
  const listingUrl = `https://drive.google.com/drive/folders/${encodeURIComponent(folderId)}`;

  let lastStatus: number | null = null;
  let lastErrorDetail: string | undefined;

  for (const targetUrl of [embedUrl, listingUrl]) {
    let page: { ok: boolean; status: number; url: string; html: string };
    try {
      page = await fetchFolderHtml(targetUrl, fetchImpl);
    } catch (err) {
      lastErrorDetail = err instanceof Error ? err.message : String(err);
      continue;
    }

    if (page.status === 401 || page.status === 403) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google Drive folder requires sign-in",
        message: "This Google Drive folder is private or restricted.",
        steps: FALLBACK_STEPS,
        httpStatusHint: 403,
      });
    }

    if (!page.ok) {
      lastStatus = page.status;
      continue;
    }

    if (isSignInPage(page.url, page.html)) {
      throw new HttpDomainError({
        code: "SOURCE_UNREACHABLE",
        title: "Google Drive folder requires sign-in",
        message: "This Google Drive folder is private and redirected to a Google sign-in page.",
        steps: FALLBACK_STEPS,
        httpStatusHint: 403,
      });
    }

    const candidates = extractGdriveCsvCandidates(page.html);
    const newest = selectNewestCsvCandidate(candidates);
    if (newest) {
      return newest;
    }
  }

  if (lastErrorDetail && lastStatus === null) {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Unable to reach Google Drive",
      message: "Network request to Google Drive failed or timed out.",
      steps: FALLBACK_STEPS,
      httpStatusHint: 502,
      details: lastErrorDetail,
    });
  }

  if (lastStatus !== null && lastStatus >= 400) {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Google Drive folder inaccessible",
      message: `Google Drive returned HTTP ${lastStatus} while listing the folder.`,
      steps: FALLBACK_STEPS,
      httpStatusHint: 502,
    });
  }

  throw new HttpDomainError({
    code: "SOURCE_UNREACHABLE",
    title: "No CSV files discovered in Google Drive folder",
    message: "Connected to Google Drive, but no link-accessible *.csv exports were found.",
    steps: [
      "Confirm the folder contains Daylio *.csv exports (e.g., daylio_export_2026_12_21.csv).",
      ...FALLBACK_STEPS,
    ],
    httpStatusHint: 404,
  });
}

/**
 * Discovers and downloads the newest dated `*.csv` file from a link-shared
 * Google Drive folder natively via `fetch()` without Python or `gdown`.
 */
export async function fetchGdriveLatestCsv(
  folderUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GdriveCsvResult> {
  const newest = await listLatestGdriveCandidate(folderUrl, fetchImpl);
  const initialDownloadUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(newest.fileId)}`;

  let downloadRes: Response;
  try {
    downloadRes = await fetchImpl(initialDownloadUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/csv,text/plain,*/*",
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Failed to download CSV from Google Drive",
      message: `Discovered "${newest.filename}", but downloading it failed or timed out.`,
      steps: FALLBACK_STEPS,
      httpStatusHint: 502,
      details: detail,
    });
  }

  if (!downloadRes.ok) {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Google Drive download failed",
      message: `Google Drive returned HTTP ${downloadRes.status} while downloading "${newest.filename}".`,
      steps: FALLBACK_STEPS,
      httpStatusHint: 502,
    });
  }

  let bodyText = await downloadRes.text();
  if (isLikelyHtmlDocument(bodyText)) {
    const confirmUrl = buildDownloadConfirmUrl(bodyText, newest.fileId);
    if (confirmUrl) {
      const cookie = downloadRes.headers.get("set-cookie");
      const headers: Record<string, string> = {
        "User-Agent": USER_AGENT,
        Accept: "text/csv,text/plain,*/*",
      };
      if (cookie) {
        headers.Cookie = cookie.split(";")[0];
      }

      const retryRes = await fetchImpl(confirmUrl, {
        method: "GET",
        redirect: "follow",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!retryRes.ok) {
        throw new HttpDomainError({
          code: "SOURCE_UNREACHABLE",
          title: "Google Drive confirmation download failed",
          message: `Confirmation download returned HTTP ${retryRes.status} for "${newest.filename}".`,
          steps: FALLBACK_STEPS,
          httpStatusHint: 502,
        });
      }
      bodyText = await retryRes.text();
    }
  }

  if (isLikelyHtmlDocument(bodyText)) {
    throw new HttpDomainError({
      code: "SOURCE_UNREACHABLE",
      title: "Google Drive returned HTML instead of CSV",
      message: `Google Drive served an HTML interstitial or permission page for "${newest.filename}".`,
      steps: FALLBACK_STEPS,
      httpStatusHint: 502,
    });
  }

  return {
    fileId: newest.fileId,
    filename: newest.filename,
    detectedDate: newest.detectedDate,
    csvText: bodyText,
  };
}

/**
 * Tests reachability of a link-shared Google Drive folder and reports the newest CSV found.
 */
export async function testGdriveFolder(
  folderUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<ConfigSourceTestResponse> {
  try {
    const newest = await listLatestGdriveCandidate(folderUrl, fetchImpl);
    const dateSuffix = newest.detectedDate ? ` (${newest.detectedDate})` : "";
    return {
      reachable: true,
      latestFilename: newest.filename,
      detectedDate: newest.detectedDate,
      message: `Google Drive folder reachable. Latest CSV: ${newest.filename}${dateSuffix}.`,
    };
  } catch (err) {
    if (err instanceof HttpDomainError) {
      return {
        reachable: false,
        latestFilename: null,
        detectedDate: null,
        message: err.actionable.message,
      };
    }
    return {
      reachable: false,
      latestFilename: null,
      detectedDate: null,
      message: "Unable to reach the configured Google Drive folder.",
    };
  }
}
