import type { DatabaseSync } from "node:sqlite";
import {
  DEFAULT_MIN_SAMPLE,
  PRE_SEEDED_BULLET_HEADERS,
  PRE_SEEDED_METRIC_RULES,
  PRE_SEEDED_MOODS,
} from "../../../shared/constants.js";

export interface SeedResult {
  moodsInserted: number;
  headersInserted: number;
  metricsInserted: number;
  settingsInserted: number;
}

/**
 * Idempotently seeds built-in Daylio moods (19), bullet header rules (7,
 * including legacy `Thoughts:` -> `main`), regex metric rules (`meaningfulness`),
 * and default app settings. Never overwrites existing user customizations.
 */
export function seedBuiltinDefaults(
  db: DatabaseSync,
  now: () => Date = () => new Date(),
): SeedResult {
  const ts = now().toISOString();

  const insertMood = db.prepare(`
    INSERT OR IGNORE INTO moods (name, score, is_mapped, color_hex, sort_order, created_at, updated_at)
    VALUES (?, ?, 1, ?, ?, ?, ?)
  `);

  const insertHeader = db.prepare(`
    INSERT OR IGNORE INTO bullet_header_rules (header_text, bullet_type, is_builtin, sort_order, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const insertMetric = db.prepare(`
    INSERT OR IGNORE INTO regex_metric_rules (slug, label, pattern, unit, min_value, max_value, is_builtin, enabled, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertSetting = db.prepare(`
    INSERT OR IGNORE INTO app_settings (key, value_json, updated_at)
    VALUES (?, ?, ?)
  `);

  let moodsInserted = 0;
  let headersInserted = 0;
  let metricsInserted = 0;
  let settingsInserted = 0;

  db.exec("BEGIN;");
  try {
    for (const mood of PRE_SEEDED_MOODS) {
      const res = insertMood.run(
        mood.name,
        mood.score,
        mood.colorHex,
        mood.sortOrder,
        ts,
        ts,
      );
      moodsInserted += Number(res.changes);
    }

    for (const header of PRE_SEEDED_BULLET_HEADERS) {
      const res = insertHeader.run(
        header.headerText,
        header.bulletType,
        header.isBuiltin ? 1 : 0,
        header.sortOrder,
        ts,
        ts,
      );
      headersInserted += Number(res.changes);
    }

    for (const metric of PRE_SEEDED_METRIC_RULES) {
      const res = insertMetric.run(
        metric.slug,
        metric.label,
        metric.pattern,
        metric.unit,
        metric.minValue,
        metric.maxValue,
        metric.isBuiltin ? 1 : 0,
        metric.enabled ? 1 : 0,
        ts,
        ts,
      );
      metricsInserted += Number(res.changes);
    }

    const resMinSample = insertSetting.run(
      "minSample",
      JSON.stringify(DEFAULT_MIN_SAMPLE),
      ts,
    );
    settingsInserted += Number(resMinSample.changes);

    db.exec("COMMIT;");
  } catch (err) {
    try {
      db.exec("ROLLBACK;");
    } catch {
      // Ignore rollback errors if transaction already closed.
    }
    throw err;
  }

  return { moodsInserted, headersInserted, metricsInserted, settingsInserted };
}
