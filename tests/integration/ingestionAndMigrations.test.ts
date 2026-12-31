import { describe, expect, it } from "vitest";
import { initializeDatabase, openDatabase } from "../../server/src/db/connection.js";
import {
  applyMigrations,
  MIGRATION_001_PHASE1_CORE,
} from "../../server/src/db/schema.js";
import { seedBuiltinDefaults } from "../../server/src/db/seed.js";
import {
  ingestCsvText,
  reparseAllEntries,
} from "../../server/src/ingestion/ingestService.js";
import {
  queryExplorer,
  resolveCarriedFilterDates,
} from "../../server/src/repositories/entriesRepository.js";
import { SCHEMA_VERSION_PHASE1 } from "../../shared/constants.js";

describe("ingestion and migrations", () => {
  it("applies 002_phase1_word_count additively, backfills existing main journals, and is idempotent", () => {
    const db = openDatabase(":memory:");
    try {
      // Simulate a pre-002 live DB with only 001_phase1_core applied
      db.exec(MIGRATION_001_PHASE1_CORE);
      db.prepare(
        "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
      ).run(SCHEMA_VERSION_PHASE1, "2026-12-20T00:00:00Z");
      seedBuiltinDefaults(db);

      const moodRow = db.prepare("SELECT id FROM moods WHERE name = 'good'").get() as { id: number };
      const info = db
        .prepare(
          `INSERT INTO journal_entries
             (fingerprint, entry_date, entry_time, timestamp_iso, weekday, mood_id,
              is_main_journal, note_title, raw_note_html, plain_note_text,
              raw_activities_str, raw_scales_str, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 1, 'Main', '', 'plain', '', '', '2026-12-20T21:00:00Z', '2026-12-20T21:00:00Z')`,
        )
        .run("legacy-fp-1", "2026-12-20", "21:00", "2026-12-20T21:00:00", "Sunday", moodRow.id);
      const journalId = Number(info.lastInsertRowid);

      const insBullet = db.prepare(
        `INSERT INTO bullet_points (journal_id, bullet_type, section_label, bullet_index, text, fingerprint)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      insBullet.run(journalId, "accomplishment", "Accomplishments for today:", 0, "Built migration tests today.", "bp-1");
      insBullet.run(journalId, "plan_old", "Plans for tomorrow:", 1, "Ship release.", "bp-2");

      const appliedFirst = applyMigrations(db);
      expect(appliedFirst).toEqual([
        "002_phase1_word_count",
        "003_entities_events",
        "003b_ner_scanned_bullets",
        "003c_mention_occurrence_count",
        "004_personal_wiki",
        "004b_life_event_aliases",
        "005_rag_generator",
        "006_remove_semantic_and_ollama",
        "007_tasks_module",
        "007b_task_project_emoji",
        "007c_task_project_default_priority",
      ]);

      const row = db
        .prepare("SELECT word_count FROM journal_entries WHERE id = ?")
        .get(journalId) as { word_count: number | null };
      // 4 words + 2 words = 6 words (headings excluded)
      expect(row.word_count).toBe(6);

      // Re-running migrations is a no-op
      const appliedSecond = applyMigrations(db);
      expect(appliedSecond).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("handles same-minute duplicate rows idempotently and reconciles edits in place while preserving curations", () => {
    const db = initializeDatabase(":memory:");
    try {
      const initialCsv = [
        "full_date,time,mood,activities,scales,note_title,note",
        '2026-12-20,21:00,meh,gym | reading,Energy: 4/7 points,Main,"<div><b>Accomplishments for today:</b><ol><li>First draft done.</li></ol></div>"',
        '2026-12-20,21:00,successful,,,,45% meaningful',
        '2026-12-20,21:00,successful,,,,45% meaningful',
      ].join("\n");

      const run1 = ingestCsvText(db, {
        csvText: initialCsv,
        sourceType: "upload",
        sourceLabel: "r1.csv",
      });
      expect(run1.rowsAdded).toBe(3);
      expect(run1.rowsUpdated).toBe(0);

      // Re-import identical CSV => 0 added, 0 updated, 3 unchanged
      const run2 = ingestCsvText(db, {
        csvText: initialCsv,
        sourceType: "upload",
        sourceLabel: "r2.csv",
      });
      expect(run2.rowsAdded).toBe(0);
      expect(run2.rowsUpdated).toBe(0);
      expect(run2.rowsUnchanged).toBe(3);

      // Apply user curations: mood_offset + custom header rule
      const mainBefore = db
        .prepare("SELECT id FROM journal_entries WHERE is_main_journal = 1")
        .get() as { id: number };
      db.prepare("UPDATE activities SET mood_offset = 0.6 WHERE name = 'gym'").run();
      db.prepare(
        `INSERT INTO bullet_header_rules (header_text, bullet_type, is_builtin, sort_order, created_at, updated_at)
         VALUES ('Custom Wins:', 'accomplishment', 0, 99, '2026-12-20T00:00:00Z', '2026-12-20T00:00:00Z')`,
      ).run();

      // Edit main entry note at the same (date, time, is_main_journal)
      const editedCsv = [
        "full_date,time,mood,activities,scales,note_title,note",
        '2026-12-20,21:00,meh,gym | reading,Energy: 4/7 points,Main,"<div><b>Custom Wins:</b><ol><li>Revised draft finished with lighthouse polish.</li></ol></div>"',
        '2026-12-20,21:00,successful,,,,45% meaningful',
        '2026-12-20,21:00,successful,,,,45% meaningful',
      ].join("\n");

      const run3 = ingestCsvText(db, {
        csvText: editedCsv,
        sourceType: "upload",
        sourceLabel: "r3.csv",
      });
      expect(run3.rowsUpdated).toBe(1);
      expect(run3.rowsAdded).toBe(0);
      expect(run3.rowsUnchanged).toBe(2);

      const mainAfter = db
        .prepare("SELECT id FROM journal_entries WHERE is_main_journal = 1")
        .get() as { id: number };
      expect(mainAfter.id).toBe(mainBefore.id);

      const gymAct = db
        .prepare("SELECT mood_offset FROM activities WHERE name = 'gym'")
        .get() as { mood_offset: number };
      expect(gymAct.mood_offset).toBe(0.6);

      const customRule = db
        .prepare("SELECT bullet_type FROM bullet_header_rules WHERE header_text = 'Custom Wins:'")
        .get() as { bullet_type: string } | undefined;
      expect(customRule?.bullet_type).toBe("accomplishment");

      // Trigger re-parse and verify FTS5 + materialized CTE queries stay synced
      reparseAllEntries(db);

      const exp = queryExplorer(db, {
        q: "lighthouse",
        bulletTypes: ["accomplishment"],
      });
      expect(exp.total).toBe(1);
      expect(exp.items[0].text).toContain("lighthouse");

      const oldExp = queryExplorer(db, { q: "First draft" });
      expect(oldExp.total).toBe(0);

      const carriedDates = resolveCarriedFilterDates(db, {
        q: "lighthouse",
        bulletTypes: ["accomplishment"],
      });
      expect(carriedDates).toEqual(["2026-12-20"]);
    } finally {
      db.close();
    }
  });

  it("auto-registers unmapped moods with neutral score 3 and records warnings without throwing", () => {
    const db = initializeDatabase(":memory:");
    try {
      const csv = [
        "full_date,time,mood,note",
        "2026-12-20,10:00,zenful,Feeling peaceful today",
      ].join("\n");

      const run = ingestCsvText(db, {
        csvText: csv,
        sourceType: "upload",
        sourceLabel: "unmapped.csv",
      });
      expect(run.status).toBe("partial");
      expect(run.rowsAdded).toBe(1);
      expect(run.warnings.some((w) => w.message.toLowerCase().includes("zenful"))).toBe(true);

      const mood = db
        .prepare("SELECT score, is_mapped FROM moods WHERE name = 'zenful'")
        .get() as { score: number; is_mapped: number };
      expect(mood.score).toBe(3);
      expect(mood.is_mapped).toBe(0);
    } finally {
      db.close();
    }
  });
});
