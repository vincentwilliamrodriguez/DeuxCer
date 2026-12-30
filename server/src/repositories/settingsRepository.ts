import { withTransaction, type SqlDb } from "../../../shared/sqlDb.js";
import {
  BULLET_TYPES,
  GDRIVE_FOLDER_URL_SETTING_KEY,
  MOOD_TIER_COLORS,
} from "../../../shared/constants.js";
import { computeAdjustedEntryMood } from "../../../shared/moodMath.js";
import type {
  ActivityOffsetUpdate,
  ActivityWithStatsRecord,
  BulletHeaderRuleRecord,
  BulletType,
  ConfigPublicState,
  ImportStatus,
  MoodRecord,
  MoodScore,
  MoodUpdateInput,
  ParsingRulesResponse,
  ParsingRulesUpdateRequest,
  RegexMetricRuleRecord,
  ScaleRecord,
} from "../../../shared/types.js";
import {
  extractGdriveFolderId,
  HttpDomainError,
  makeBadRequestError,
  redactGdriveUrlHint,
  type PublicConfigStats,
} from "../../../shared/errors.js";

function readEnvGdriveFolderUrl(): string | null {
  const proc = (
    globalThis as { process?: { env?: Record<string, string | undefined> } }
  ).process;
  const raw = proc?.env?.DEUXCER_GDRIVE_FOLDER_URL;
  return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : null;
}

function asMoodScore(score: number): MoodScore {
  if (score <= 1) return 1;
  if (score === 2) return 2;
  if (score === 3) return 3;
  if (score === 4) return 4;
  return 5;
}

function isValidMoodScore(value: unknown): value is MoodScore {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 5
  );
}

function isValidBulletType(value: unknown): value is BulletType {
  return (
    typeof value === "string" &&
    (BULLET_TYPES as readonly string[]).includes(value)
  );
}

function roundTo(val: number, decimals = 3): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

// ---------------------------------------------------------------------------
// Moods
// ---------------------------------------------------------------------------

export function listMoods(db: SqlDb): MoodRecord[] {
  const rows = db
    .prepare(
      `SELECT
         m.id,
         m.name,
         m.score,
         m.is_mapped,
         m.color_hex,
         m.sort_order,
         m.created_at,
         m.updated_at,
         COUNT(je.id) AS entry_count
       FROM moods m
       LEFT JOIN journal_entries je ON je.mood_id = m.id
       GROUP BY m.id
       ORDER BY m.is_mapped ASC, m.score DESC, m.sort_order ASC, m.name ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    score: number;
    is_mapped: number;
    color_hex: string | null;
    sort_order: number;
    created_at: string;
    updated_at: string;
    entry_count: number;
  }>;

  return rows.map((row) => {
    const score = asMoodScore(Number(row.score));
    return {
      id: Number(row.id),
      name: row.name,
      score,
      isMapped: Number(row.is_mapped) === 1,
      colorHex: row.color_hex ?? MOOD_TIER_COLORS[score],
      sortOrder: Number(row.sort_order),
      entryCount: Number(row.entry_count),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function upsertMoods(
  db: SqlDb,
  inputs: readonly MoodUpdateInput[],
  now: () => Date = () => new Date(),
): { moods: MoodRecord[]; reparsedRecommended: boolean } {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new HttpDomainError(
      makeBadRequestError(
        "No mood mappings provided",
        "Submit at least one mood mapping to update.",
      ),
    );
  }

  for (const item of inputs) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    if (!name) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid mood name",
          "Every mood mapping must have a non-empty name.",
        ),
      );
    }
    if (!isValidMoodScore(item.score)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid mood score",
          `Mood "${name}" must have an integer score between 1 and 5.`,
        ),
      );
    }
  }

  const ts = now().toISOString();
  let reparsedRecommended = false;

  withTransaction(db, () => {
    const findById = db.prepare(
      "SELECT id, name, score, is_mapped FROM moods WHERE id = ?",
    );
    const findByName = db.prepare(
      "SELECT id, name, score, is_mapped FROM moods WHERE LOWER(name) = LOWER(?)",
    );
    const updateById = db.prepare(
      `UPDATE moods
       SET name = ?, score = ?, is_mapped = 1, color_hex = ?, sort_order = ?, updated_at = ?
       WHERE id = ?`,
    );
    const insertMood = db.prepare(
      `INSERT INTO moods (name, score, is_mapped, color_hex, sort_order, created_at, updated_at)
       VALUES (?, ?, 1, ?, ?, ?, ?)`,
    );

    inputs.forEach((item, idx) => {
      const normalizedName = item.name.trim().toLowerCase();
      const score = asMoodScore(item.score);
      const colorHex =
        typeof item.colorHex === "string" && item.colorHex.trim().length > 0
          ? item.colorHex.trim()
          : MOOD_TIER_COLORS[score];
      const sortOrder =
        typeof item.sortOrder === "number" && Number.isFinite(item.sortOrder)
          ? Math.round(item.sortOrder)
          : (6 - score) * 10 + idx;

      const existing = (
        item.id !== undefined
          ? findById.get(item.id)
          : findByName.get(normalizedName)
      ) as
        | { id: number; name: string; score: number; is_mapped: number }
        | undefined;

      if (existing) {
        if (
          Number(existing.score) !== item.score ||
          Number(existing.is_mapped) === 0
        ) {
          reparsedRecommended = true;
        }
        updateById.run(
          normalizedName,
          item.score,
          colorHex,
          sortOrder,
          ts,
          Number(existing.id),
        );
      } else {
        insertMood.run(normalizedName, item.score, colorHex, sortOrder, ts, ts);
        reparsedRecommended = true;
      }
    });
  });

  return { moods: listMoods(db), reparsedRecommended };
}

// ---------------------------------------------------------------------------
// Activities & Mood Offsets
// ---------------------------------------------------------------------------

export function listActivitiesWithStats(
  db: SqlDb,
  search?: string,
): ActivityWithStatsRecord[] {
  const trimmedSearch = search?.trim() ?? "";
  const hasSearch = trimmedSearch.length > 0;

  const actRows = (
    hasSearch
      ? db
          .prepare(
            `SELECT id, name, mood_offset, created_at, updated_at
             FROM activities
             WHERE LOWER(name) LIKE '%' || LOWER(?) || '%'
             ORDER BY name ASC`,
          )
          .all(trimmedSearch)
      : db
          .prepare(
            `SELECT id, name, mood_offset, created_at, updated_at
             FROM activities
             ORDER BY name ASC`,
          )
          .all()
  ) as Array<{
    id: number;
    name: string;
    mood_offset: number;
    created_at: string;
    updated_at: string;
  }>;

  if (actRows.length === 0) {
    return [];
  }

  // Load journal entry raw scores and all offsets per journal to compute accurate clamped adjusted averages
  const entryMoodRows = db
    .prepare(
      `SELECT
         je.id AS journal_id,
         m.score AS raw_score,
         COALESCE(SUM(a.mood_offset), 0) AS offset_sum
       FROM journal_entries je
       JOIN moods m ON m.id = je.mood_id
       LEFT JOIN journal_activities ja ON ja.journal_id = je.id
       LEFT JOIN activities a ON a.id = ja.activity_id
       GROUP BY je.id`,
    )
    .all() as Array<{
    journal_id: number;
    raw_score: number;
    offset_sum: number;
  }>;

  const entryScoreMap = new Map<number, { raw: number; adjusted: number }>();
  for (const row of entryMoodRows) {
    const raw = Number(row.raw_score);
    const adjusted = computeAdjustedEntryMood(raw, [Number(row.offset_sum)]);
    entryScoreMap.set(Number(row.journal_id), { raw, adjusted });
  }

  const linkRows = db
    .prepare("SELECT journal_id, activity_id FROM journal_activities")
    .all() as Array<{ journal_id: number; activity_id: number }>;

  const statsMap = new Map<
    number,
    { count: number; rawSum: number; adjSum: number }
  >();

  for (const link of linkRows) {
    const aid = Number(link.activity_id);
    const scores = entryScoreMap.get(Number(link.journal_id));
    if (!scores) continue;
    let bucket = statsMap.get(aid);
    if (!bucket) {
      bucket = { count: 0, rawSum: 0, adjSum: 0 };
      statsMap.set(aid, bucket);
    }
    bucket.count += 1;
    bucket.rawSum += scores.raw;
    bucket.adjSum += scores.adjusted;
  }

  return actRows.map((row) => {
    const id = Number(row.id);
    const stat = statsMap.get(id);
    const entryCount = stat?.count ?? 0;
    return {
      id,
      name: row.name,
      moodOffset: Number(row.mood_offset),
      entryCount,
      avgRawMood: entryCount > 0 && stat ? roundTo(stat.rawSum / entryCount) : null,
      avgAdjustedMood:
        entryCount > 0 && stat ? roundTo(stat.adjSum / entryCount) : null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  });
}

export function updateActivityOffsets(
  db: SqlDb,
  updates: readonly ActivityOffsetUpdate[],
  now: () => Date = () => new Date(),
): ActivityWithStatsRecord[] {
  if (!Array.isArray(updates)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid activity offset updates",
        "Provide an array of { id, moodOffset } updates.",
      ),
    );
  }

  for (const item of updates) {
    if (!Number.isInteger(item?.id) || item.id <= 0) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid activity ID",
          "Each update must specify a valid positive integer activity id.",
        ),
      );
    }
    if (
      typeof item.moodOffset !== "number" ||
      !Number.isFinite(item.moodOffset) ||
      item.moodOffset < -5 ||
      item.moodOffset > 5
    ) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid mood offset",
          "Each moodOffset must be a finite number between -5 and +5.",
        ),
      );
    }
  }

  const ts = now().toISOString();
  withTransaction(db, () => {
    const stmt = db.prepare(
      "UPDATE activities SET mood_offset = ?, updated_at = ? WHERE id = ?",
    );
    for (const item of updates) {
      stmt.run(roundTo(item.moodOffset, 3), ts, item.id);
    }
  });

  return listActivitiesWithStats(db);
}

export function resetAllActivityOffsets(
  db: SqlDb,
  now: () => Date = () => new Date(),
): ActivityWithStatsRecord[] {
  const ts = now().toISOString();
  db.prepare("UPDATE activities SET mood_offset = 0.0, updated_at = ?").run(ts);
  return listActivitiesWithStats(db);
}

// ---------------------------------------------------------------------------
// Parsing Rules (Bullet Headers & Regex Metrics)
// ---------------------------------------------------------------------------

export function listHeaderRules(db: SqlDb): BulletHeaderRuleRecord[] {
  const rows = db
    .prepare(
      `SELECT id, header_text, bullet_type, is_builtin, sort_order, created_at, updated_at
       FROM bullet_header_rules
       ORDER BY sort_order ASC, header_text ASC`,
    )
    .all() as Array<{
    id: number;
    header_text: string;
    bullet_type: string;
    is_builtin: number;
    sort_order: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((row) => ({
    id: Number(row.id),
    headerText: row.header_text,
    bulletType: isValidBulletType(row.bullet_type) ? row.bullet_type : "extra",
    isBuiltin: Number(row.is_builtin) === 1,
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function listMetricRules(db: SqlDb): RegexMetricRuleRecord[] {
  const rows = db
    .prepare(
      `SELECT id, slug, label, pattern, unit, min_value, max_value, is_builtin, enabled, created_at, updated_at
       FROM regex_metric_rules
       ORDER BY is_builtin DESC, label ASC`,
    )
    .all() as Array<{
    id: number;
    slug: string;
    label: string;
    pattern: string;
    unit: string;
    min_value: number | null;
    max_value: number | null;
    is_builtin: number;
    enabled: number;
    created_at: string;
    updated_at: string;
  }>;

  return rows.map((row) => ({
    id: Number(row.id),
    slug: row.slug,
    label: row.label,
    pattern: row.pattern,
    unit: row.unit ?? "",
    minValue:
      row.min_value !== null && row.min_value !== undefined
        ? Number(row.min_value)
        : null,
    maxValue:
      row.max_value !== null && row.max_value !== undefined
        ? Number(row.max_value)
        : null,
    isBuiltin: Number(row.is_builtin) === 1,
    enabled: Number(row.enabled) === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function saveParsingRules(
  db: SqlDb,
  input: ParsingRulesUpdateRequest,
  now: () => Date = () => new Date(),
): ParsingRulesResponse {
  if (input.headerRules !== undefined) {
    if (!Array.isArray(input.headerRules)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid headerRules",
          "headerRules must be an array.",
        ),
      );
    }
    for (const rule of input.headerRules) {
      const headerText =
        typeof rule?.headerText === "string" ? rule.headerText.trim() : "";
      if (!headerText) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid bullet header",
            "Every bullet header rule must have non-empty headerText.",
          ),
        );
      }
      if (!isValidBulletType(rule.bulletType)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid bullet type",
            `Header "${headerText}" must use one of: ${BULLET_TYPES.join(", ")}.`,
          ),
        );
      }
    }
  }

  if (input.metricRules !== undefined) {
    if (!Array.isArray(input.metricRules)) {
      throw new HttpDomainError(
        makeBadRequestError(
          "Invalid metricRules",
          "metricRules must be an array.",
        ),
      );
    }
    for (const rule of input.metricRules) {
      const slug = typeof rule?.slug === "string" ? rule.slug.trim() : "";
      const label = typeof rule?.label === "string" ? rule.label.trim() : "";
      const pattern =
        typeof rule?.pattern === "string" ? rule.pattern.trim() : "";

      if (!slug || !/^[a-z0-9][a-z0-9_-]*$/i.test(slug)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid metric slug",
            `Metric slug "${slug}" must start with a letter/digit and contain only letters, digits, '-' or '_'.`,
          ),
        );
      }
      if (!label) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid metric label",
            `Metric "${slug}" must have a non-empty label.`,
          ),
        );
      }
      if (!pattern) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid metric regex pattern",
            `Metric "${label}" must have a non-empty regular expression pattern.`,
          ),
        );
      }

      try {
        new RegExp(pattern, "i");
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid regular expression",
            `Metric "${label}" has an invalid regex pattern: ${msg}`,
            [
              "Verify parentheses, brackets, and escapes in your regex pattern.",
              "Include one capture group, e.g. ([\\d.]+)% meaningful.",
            ],
          ),
        );
      }

      const minVal =
        rule.minValue !== undefined && rule.minValue !== null
          ? Number(rule.minValue)
          : null;
      const maxVal =
        rule.maxValue !== undefined && rule.maxValue !== null
          ? Number(rule.maxValue)
          : null;
      if (minVal !== null && !Number.isFinite(minVal)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid minValue",
            `Metric "${label}" minValue must be a finite number or null.`,
          ),
        );
      }
      if (maxVal !== null && !Number.isFinite(maxVal)) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid maxValue",
            `Metric "${label}" maxValue must be a finite number or null.`,
          ),
        );
      }
      if (minVal !== null && maxVal !== null && minVal > maxVal) {
        throw new HttpDomainError(
          makeBadRequestError(
            "Invalid metric bounds",
            `Metric "${label}" minValue (${minVal}) cannot exceed maxValue (${maxVal}).`,
          ),
        );
      }
    }
  }

  const ts = now().toISOString();

  withTransaction(db, () => {
    if (input.headerRules !== undefined) {
      const findById = db.prepare(
        "SELECT id FROM bullet_header_rules WHERE id = ?",
      );
      const findByText = db.prepare(
        "SELECT id FROM bullet_header_rules WHERE LOWER(header_text) = LOWER(?)",
      );
      const updateStmt = db.prepare(
        `UPDATE bullet_header_rules
         SET header_text = ?, bullet_type = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`,
      );
      const insertStmt = db.prepare(
        `INSERT INTO bullet_header_rules (header_text, bullet_type, is_builtin, sort_order, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?, ?)`,
      );

      const retainedIds = new Set<number>();

      input.headerRules.forEach((rule, idx) => {
        const headerText = rule.headerText.trim();
        const sortOrder =
          typeof rule.sortOrder === "number" && Number.isFinite(rule.sortOrder)
            ? Math.round(rule.sortOrder)
            : (idx + 1) * 10;

        const existing = (
          rule.id !== undefined
            ? findById.get(rule.id)
            : findByText.get(headerText)
        ) as { id: number } | undefined;

        if (existing) {
          const eid = Number(existing.id);
          updateStmt.run(headerText, rule.bulletType, sortOrder, ts, eid);
          retainedIds.add(eid);
        } else {
          const info = insertStmt.run(
            headerText,
            rule.bulletType,
            sortOrder,
            ts,
            ts,
          );
          retainedIds.add(Number(info.lastInsertRowid));
        }
      });

      const nonBuiltinRows = db
        .prepare("SELECT id FROM bullet_header_rules WHERE is_builtin = 0")
        .all() as Array<{ id: number }>;
      const delStmt = db.prepare(
        "DELETE FROM bullet_header_rules WHERE id = ? AND is_builtin = 0",
      );
      for (const row of nonBuiltinRows) {
        if (!retainedIds.has(Number(row.id))) {
          delStmt.run(Number(row.id));
        }
      }
    }

    if (input.metricRules !== undefined) {
      const findById = db.prepare(
        "SELECT id FROM regex_metric_rules WHERE id = ?",
      );
      const findBySlug = db.prepare(
        "SELECT id FROM regex_metric_rules WHERE LOWER(slug) = LOWER(?)",
      );
      const updateStmt = db.prepare(
        `UPDATE regex_metric_rules
         SET slug = ?, label = ?, pattern = ?, unit = ?, min_value = ?, max_value = ?, enabled = ?, updated_at = ?
         WHERE id = ?`,
      );
      const insertStmt = db.prepare(
        `INSERT INTO regex_metric_rules (slug, label, pattern, unit, min_value, max_value, is_builtin, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      );

      const retainedIds = new Set<number>();

      for (const rule of input.metricRules) {
        const slug = rule.slug.trim().toLowerCase();
        const label = rule.label.trim();
        const pattern = rule.pattern.trim();
        const unit = typeof rule.unit === "string" ? rule.unit.trim() : "";
        const minValue =
          rule.minValue !== undefined && rule.minValue !== null
            ? Number(rule.minValue)
            : null;
        const maxValue =
          rule.maxValue !== undefined && rule.maxValue !== null
            ? Number(rule.maxValue)
            : null;
        const enabled = rule.enabled === false ? 0 : 1;

        const existing = (
          rule.id !== undefined ? findById.get(rule.id) : findBySlug.get(slug)
        ) as { id: number } | undefined;

        if (existing) {
          const eid = Number(existing.id);
          updateStmt.run(
            slug,
            label,
            pattern,
            unit,
            minValue,
            maxValue,
            enabled,
            ts,
            eid,
          );
          retainedIds.add(eid);
        } else {
          const info = insertStmt.run(
            slug,
            label,
            pattern,
            unit,
            minValue,
            maxValue,
            enabled,
            ts,
            ts,
          );
          retainedIds.add(Number(info.lastInsertRowid));
        }
      }

      const nonBuiltinRows = db
        .prepare("SELECT id FROM regex_metric_rules WHERE is_builtin = 0")
        .all() as Array<{ id: number }>;
      const delStmt = db.prepare(
        "DELETE FROM regex_metric_rules WHERE id = ? AND is_builtin = 0",
      );
      for (const row of nonBuiltinRows) {
        if (!retainedIds.has(Number(row.id))) {
          delStmt.run(Number(row.id));
        }
      }
    }
  });

  return {
    headerRules: listHeaderRules(db),
    metricRules: listMetricRules(db),
  };
}

// ---------------------------------------------------------------------------
// Scales & Config Summary Stats
// ---------------------------------------------------------------------------

export function listScales(db: SqlDb): ScaleRecord[] {
  const rows = db
    .prepare(
      `SELECT
         s.id,
         s.name,
         s.default_max,
         s.unit,
         s.created_at,
         s.updated_at,
         COUNT(js.journal_id) AS reading_count
       FROM scales s
       LEFT JOIN journal_scales js ON js.scale_id = s.id
       GROUP BY s.id
       ORDER BY s.name ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    default_max: number;
    unit: string;
    created_at: string;
    updated_at: string;
    reading_count: number;
  }>;

  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    defaultMax: Number(row.default_max),
    unit: row.unit ?? "",
    readingCount: Number(row.reading_count),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

export function countConfigStats(db: SqlDb): PublicConfigStats {
  const entryRow = db
    .prepare(
      "SELECT COUNT(*) AS entry_count, COUNT(DISTINCT entry_date) AS day_count FROM journal_entries",
    )
    .get() as { entry_count: number; day_count: number } | undefined;

  const moodRow = db
    .prepare(
      "SELECT COUNT(*) AS total, SUM(CASE WHEN is_mapped = 0 THEN 1 ELSE 0 END) AS unmapped FROM moods",
    )
    .get() as { total: number; unmapped: number | null } | undefined;

  const activityRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM activities")
    .get() as { cnt: number } | undefined;

  const scaleRow = db
    .prepare("SELECT COUNT(*) AS cnt FROM scales")
    .get() as { cnt: number } | undefined;

  const latestImport = db
    .prepare(
      `SELECT finished_at, started_at, status
       FROM import_runs
       ORDER BY started_at DESC, rowid DESC
       LIMIT 1`,
    )
    .get() as
    | {
        finished_at: string | null;
        started_at: string;
        status: ImportStatus;
      }
    | undefined;

  return {
    entryCount: Number(entryRow?.entry_count ?? 0),
    dayCount: Number(entryRow?.day_count ?? 0),
    moodCount: Number(moodRow?.total ?? 0),
    unmappedMoodCount: Number(moodRow?.unmapped ?? 0),
    activityCount: Number(activityRow?.cnt ?? 0),
    scaleCount: Number(scaleRow?.cnt ?? 0),
    lastImportAt: latestImport?.finished_at ?? latestImport?.started_at ?? null,
    lastImportStatus: latestImport?.status ?? null,
  };
}

// ---------------------------------------------------------------------------
// Per-User Google Drive Journal CSV Folder URL (stored in app_settings)
// ---------------------------------------------------------------------------

export function getStoredGdriveFolderUrl(db: SqlDb): string | null {
  const row = db
    .prepare("SELECT value_json FROM app_settings WHERE key = ?")
    .get(GDRIVE_FOLDER_URL_SETTING_KEY) as { value_json: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value_json);
    if (typeof parsed === "string" && parsed.trim().length > 0) {
      return parsed.trim();
    }
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof (parsed as { url?: unknown }).url === "string" &&
      (parsed as { url: string }).url.trim().length > 0
    ) {
      return (parsed as { url: string }).url.trim();
    }
  } catch {
    const raw = row.value_json.trim();
    if (raw.startsWith("https://drive.google.com/")) {
      return raw;
    }
  }
  return null;
}

export function getEffectiveGdriveFolderUrl(db: SqlDb): {
  url: string | null;
  source: "db" | "env" | "none";
} {
  const stored = getStoredGdriveFolderUrl(db);
  if (stored) {
    return { url: stored, source: "db" };
  }
  const envUrl = readEnvGdriveFolderUrl();
  if (envUrl) {
    return { url: envUrl, source: "env" };
  }
  return { url: null, source: "none" };
}

export function setStoredGdriveFolderUrl(
  db: SqlDb,
  rawUrl: string | null,
  now: () => Date = () => new Date(),
): string | null {
  if (rawUrl === null || rawUrl.trim() === "") {
    db.prepare("DELETE FROM app_settings WHERE key = ?").run(
      GDRIVE_FOLDER_URL_SETTING_KEY,
    );
    return null;
  }

  const trimmed = rawUrl.trim();
  if (!/^https:\/\/drive\.google\.com\//i.test(trimmed)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Invalid Google Drive folder URL",
        "Google Drive folder URL must start with https://drive.google.com/.",
        [
          "Copy the shareable link of your Daylio exports folder from Google Drive.",
          "Ensure the folder is shared with link access ('Anyone with the link can view').",
        ],
      ),
    );
  }
  if (!extractGdriveFolderId(trimmed)) {
    throw new HttpDomainError(
      makeBadRequestError(
        "Missing Google Drive folder ID",
        "Could not extract a folder ID from the provided Google Drive URL.",
        ["Use a URL shaped like https://drive.google.com/drive/folders/<FOLDER_ID>."],
      ),
    );
  }

  const ts = now().toISOString();
  db.prepare(
    `INSERT INTO app_settings (key, value_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value_json = excluded.value_json,
       updated_at = excluded.updated_at`,
  ).run(GDRIVE_FOLDER_URL_SETTING_KEY, JSON.stringify(trimmed), ts);

  return trimmed;
}

export function buildConfigPublicState(
  db: SqlDb,
  options: { isDemo?: boolean } = {},
): ConfigPublicState {
  const stats = countConfigStats(db);
  if (options.isDemo) {
    return {
      gdriveFolderConfigured: false,
      gdriveFolderHint: null,
      gdriveUrlSource: "none",
      configWritable: false,
      entryCount: stats.entryCount ?? 0,
      dayCount: stats.dayCount ?? 0,
      moodCount: stats.moodCount ?? 0,
      unmappedMoodCount: stats.unmappedMoodCount ?? 0,
      activityCount: stats.activityCount ?? 0,
      scaleCount: stats.scaleCount ?? 0,
      lastImportAt: stats.lastImportAt ?? null,
      lastImportStatus: stats.lastImportStatus ?? null,
    };
  }

  const gdrive = getEffectiveGdriveFolderUrl(db);
  return {
    gdriveFolderConfigured: Boolean(gdrive.url),
    gdriveFolderHint: redactGdriveUrlHint(gdrive.url),
    gdriveUrlSource: gdrive.source,
    configWritable: true,
    entryCount: stats.entryCount ?? 0,
    dayCount: stats.dayCount ?? 0,
    moodCount: stats.moodCount ?? 0,
    unmappedMoodCount: stats.unmappedMoodCount ?? 0,
    activityCount: stats.activityCount ?? 0,
    scaleCount: stats.scaleCount ?? 0,
    lastImportAt: stats.lastImportAt ?? null,
    lastImportStatus: stats.lastImportStatus ?? null,
  };
}
