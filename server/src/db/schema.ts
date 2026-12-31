import type { SqlDb } from "../../../shared/sqlDb.js";
import {
  SCHEMA_VERSION_PHASE1,
  SCHEMA_VERSION_PHASE1_WORD_COUNT,
  SCHEMA_VERSION_PHASE2,
  SCHEMA_VERSION_PHASE2_NER_SCANNED,
  SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT,
  SCHEMA_VERSION_PHASE3_WIKI,
  SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
  SCHEMA_VERSION_PHASE4_RAG,
  SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA,
  SCHEMA_VERSION_PHASE6_TASKS,
  SCHEMA_VERSION_PHASE6B_PROJECT_EMOJI,
  SCHEMA_VERSION_PHASE6C_PROJECT_DEFAULT_PRIORITY,
} from "../../../shared/constants.js";
import { countWords } from "../../../shared/moodMath.js";

export interface Migration {
  version: string;
  sql: string;
  afterSql?: (db: SqlDb) => void;
}

export const MIGRATION_001_PHASE1_CORE = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS moods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  score INTEGER NOT NULL CHECK(score BETWEEN 1 AND 5),
  is_mapped INTEGER NOT NULL DEFAULT 1 CHECK(is_mapped IN (0, 1)),
  color_hex TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  mood_offset REAL NOT NULL DEFAULT 0.0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS scales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  default_max REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bullet_header_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  header_text TEXT UNIQUE NOT NULL,
  bullet_type TEXT NOT NULL,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS regex_metric_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT UNIQUE NOT NULL,
  label TEXT NOT NULL,
  pattern TEXT NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  min_value REAL,
  max_value REAL,
  is_builtin INTEGER NOT NULL DEFAULT 0 CHECK(is_builtin IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS import_runs (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL CHECK(source_type IN ('upload', 'local_folder', 'gdrive', 'reparse')),
  source_label TEXT NOT NULL DEFAULT '',
  started_at TEXT NOT NULL,
  finished_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'ok', 'partial', 'error')),
  rows_total INTEGER NOT NULL DEFAULT 0,
  rows_added INTEGER NOT NULL DEFAULT 0,
  rows_updated INTEGER NOT NULL DEFAULT 0,
  rows_unchanged INTEGER NOT NULL DEFAULT 0,
  rows_skipped INTEGER NOT NULL DEFAULT 0,
  warnings_json TEXT NOT NULL DEFAULT '[]',
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS journal_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT UNIQUE NOT NULL,
  entry_date TEXT NOT NULL,
  entry_time TEXT NOT NULL,
  timestamp_iso TEXT NOT NULL,
  weekday TEXT NOT NULL,
  mood_id INTEGER NOT NULL REFERENCES moods(id),
  is_main_journal INTEGER NOT NULL DEFAULT 0 CHECK(is_main_journal IN (0, 1)),
  note_title TEXT NOT NULL DEFAULT '',
  raw_note_html TEXT NOT NULL DEFAULT '',
  plain_note_text TEXT NOT NULL DEFAULT '',
  raw_activities_str TEXT NOT NULL DEFAULT '',
  raw_scales_str TEXT NOT NULL DEFAULT '',
  first_import_run_id TEXT REFERENCES import_runs(id) ON DELETE SET NULL,
  last_import_run_id TEXT REFERENCES import_runs(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_activities (
  journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  PRIMARY KEY (journal_id, activity_id)
);

CREATE TABLE IF NOT EXISTS journal_scales (
  journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  scale_id INTEGER NOT NULL REFERENCES scales(id) ON DELETE CASCADE,
  value REAL NOT NULL,
  max_value REAL NOT NULL,
  unit TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (journal_id, scale_id)
);

CREATE TABLE IF NOT EXISTS entry_metrics (
  journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  metric_slug TEXT NOT NULL REFERENCES regex_metric_rules(slug) ON DELETE CASCADE,
  value REAL NOT NULL,
  raw_match TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (journal_id, metric_slug)
);

CREATE TABLE IF NOT EXISTS bullet_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  journal_id INTEGER NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  bullet_type TEXT NOT NULL,
  section_label TEXT NOT NULL DEFAULT '',
  bullet_index INTEGER NOT NULL,
  text TEXT NOT NULL,
  fingerprint TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS bullet_points_fts USING fts5(
  text,
  section_label,
  content='bullet_points',
  content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS bullet_points_ai
AFTER INSERT ON bullet_points
BEGIN
  INSERT INTO bullet_points_fts(rowid, text, section_label)
  VALUES (new.id, new.text, new.section_label);
END;

CREATE TRIGGER IF NOT EXISTS bullet_points_ad
AFTER DELETE ON bullet_points
BEGIN
  INSERT INTO bullet_points_fts(bullet_points_fts, rowid, text, section_label)
  VALUES ('delete', old.id, old.text, old.section_label);
END;

CREATE TRIGGER IF NOT EXISTS bullet_points_au
AFTER UPDATE ON bullet_points
BEGIN
  INSERT INTO bullet_points_fts(bullet_points_fts, rowid, text, section_label)
  VALUES ('delete', old.id, old.text, old.section_label);
  INSERT INTO bullet_points_fts(rowid, text, section_label)
  VALUES (new.id, new.text, new.section_label);
END;

CREATE INDEX IF NOT EXISTS idx_entries_date_ts ON journal_entries(entry_date, timestamp_iso);
CREATE INDEX IF NOT EXISTS idx_entries_mood ON journal_entries(mood_id);
CREATE INDEX IF NOT EXISTS idx_entries_date_main ON journal_entries(entry_date, is_main_journal);
CREATE INDEX IF NOT EXISTS idx_ja_activity ON journal_activities(activity_id);
CREATE INDEX IF NOT EXISTS idx_js_scale ON journal_scales(scale_id);
CREATE INDEX IF NOT EXISTS idx_em_metric ON entry_metrics(metric_slug);
CREATE INDEX IF NOT EXISTS idx_bullets_journal_idx ON bullet_points(journal_id, bullet_index);
CREATE INDEX IF NOT EXISTS idx_bullets_type ON bullet_points(bullet_type);
CREATE INDEX IF NOT EXISTS idx_bullets_fingerprint ON bullet_points(fingerprint);
`;

export const MIGRATION_002_PHASE1_WORD_COUNT = `
ALTER TABLE journal_entries ADD COLUMN word_count INTEGER;

CREATE INDEX IF NOT EXISTS idx_entries_word_count
  ON journal_entries(word_count)
  WHERE word_count IS NOT NULL;
`;

/**
 * Computes and backfills `word_count` for all existing main journal entries
 * using their extracted `bullet_points.text` (excluding section headings).
 */
function backfillMainJournalWordCounts(db: SqlDb): void {
  const rows = db
    .prepare(
      `SELECT bp.journal_id, bp.text
       FROM bullet_points bp
       JOIN journal_entries je ON je.id = bp.journal_id
       WHERE je.is_main_journal = 1`,
    )
    .all() as Array<{ journal_id: number; text: string }>;

  const totals = new Map<number, number>();
  for (const row of rows) {
    const words = countWords(row.text ?? "");
    if (words > 0) {
      const id = Number(row.journal_id);
      totals.set(id, (totals.get(id) ?? 0) + words);
    }
  }

  const updateStmt = db.prepare(
    "UPDATE journal_entries SET word_count = ? WHERE id = ?",
  );
  for (const [journalId, totalWords] of totals.entries()) {
    updateStmt.run(totalWords, journalId);
  }
}

export const MIGRATION_003_ENTITIES_EVENTS = `
CREATE TABLE IF NOT EXISTS entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  canonical_name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('PERSON','ORG','LOC','GPE','FAC','PRODUCT','EVENT','WORK_OF_ART','NORP')),
  review_status TEXT NOT NULL DEFAULT 'unreviewed' CHECK(review_status IN ('unreviewed','reviewed')),
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entity_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  alias_text TEXT NOT NULL,
  normalized_alias TEXT UNIQUE NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('ner','manual','relay')),
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS entity_cleanup_batches (
  id TEXT PRIMARY KEY,
  mode TEXT NOT NULL CHECK(mode IN ('relay','ollama','api')),
  privacy_mode TEXT NOT NULL CHECK(privacy_mode IN ('names_only','ambiguous_snippets')),
  priority_tier TEXT NOT NULL,
  proposal_json TEXT NOT NULL,
  applied_actions_json TEXT NOT NULL,
  undo_snapshot_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('applied','undone')),
  created_at TEXT NOT NULL,
  undone_at TEXT
);

CREATE TABLE IF NOT EXISTS entity_blocklist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  term TEXT NOT NULL,
  normalized_term TEXT UNIQUE NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  batch_id TEXT REFERENCES entity_cleanup_batches(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bullet_entity_mentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bullet_id INTEGER NOT NULL REFERENCES bullet_points(id) ON DELETE CASCADE,
  entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  matched_text TEXT NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('ner','dictionary','manual')),
  confidence REAL,
  start_offset INTEGER,
  end_offset INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS life_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT,
  category TEXT NOT NULL DEFAULT 'milestone' CHECK(category IN ('milestone','travel','health','career','relationship','project','social','other')),
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS life_event_bullets (
  life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
  bullet_id INTEGER NOT NULL REFERENCES bullet_points(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (life_event_id, bullet_id)
);

CREATE TABLE IF NOT EXISTS life_event_entities (
  life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
  entity_id INTEGER NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (life_event_id, entity_id)
);

CREATE TABLE IF NOT EXISTS background_jobs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('ner_extract','rag_embed')),
  status TEXT NOT NULL CHECK(status IN ('queued','running','completed','failed','cancelled')),
  progress REAL NOT NULL DEFAULT 0,
  total_items INTEGER NOT NULL DEFAULT 0,
  processed_items INTEGER NOT NULL DEFAULT 0,
  message TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  error_message TEXT
);

CREATE INDEX IF NOT EXISTS idx_entities_type ON entities(entity_type);
CREATE INDEX IF NOT EXISTS idx_entities_review ON entities(review_status);
CREATE INDEX IF NOT EXISTS idx_entity_aliases_entity ON entity_aliases(entity_id);
CREATE INDEX IF NOT EXISTS idx_mentions_bullet ON bullet_entity_mentions(bullet_id);
CREATE INDEX IF NOT EXISTS idx_mentions_entity ON bullet_entity_mentions(entity_id);
CREATE INDEX IF NOT EXISTS idx_mentions_source ON bullet_entity_mentions(source);
CREATE INDEX IF NOT EXISTS idx_life_events_dates ON life_events(start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_life_event_bullets_bullet ON life_event_bullets(bullet_id);
CREATE INDEX IF NOT EXISTS idx_life_event_entities_entity ON life_event_entities(entity_id);
CREATE INDEX IF NOT EXISTS idx_jobs_kind_created ON background_jobs(kind, created_at DESC);
`;

export const MIGRATION_003B_NER_SCANNED_BULLETS = `
CREATE TABLE IF NOT EXISTS ner_scanned_bullets (
  bullet_id INTEGER PRIMARY KEY REFERENCES bullet_points(id) ON DELETE CASCADE,
  scanned_at TEXT NOT NULL,
  engine TEXT NOT NULL DEFAULT ''
);
`;

export const MIGRATION_003C_MENTION_OCCURRENCE_COUNT = `
-- Handled idempotently in afterSql so pre-existing columns never fail.
`;

function ensureMentionOccurrenceCountColumn(db: SqlDb): void {
  const cols = db
    .prepare("PRAGMA table_info(bullet_entity_mentions)")
    .all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "occurrence_count")) {
    db.exec(
      "ALTER TABLE bullet_entity_mentions ADD COLUMN occurrence_count INTEGER NOT NULL DEFAULT 1;",
    );
  }
}

export const MIGRATION_004_PERSONAL_WIKI = `
CREATE TABLE IF NOT EXISTS wiki_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK(target_type IN ('entity','life_event')),
  target_id INTEGER NOT NULL,
  body_md TEXT NOT NULL DEFAULT '',
  custom_facts_json TEXT NOT NULL DEFAULT '[]',
  last_drafted_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(target_type, target_id)
);

CREATE TABLE IF NOT EXISTS wiki_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  body_md TEXT NOT NULL,
  custom_facts_json TEXT NOT NULL DEFAULT '[]',
  source TEXT NOT NULL CHECK(source IN ('manual','prompt_relay','restore')),
  summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wiki_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_page_id INTEGER NOT NULL REFERENCES wiki_pages(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('entity','life_event')),
  target_id INTEGER NOT NULL,
  raw_label TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wiki_pages_updated ON wiki_pages(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_wiki_revisions_page_created ON wiki_revisions(page_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_wiki_links_source ON wiki_links(source_page_id);
CREATE INDEX IF NOT EXISTS idx_wiki_links_target ON wiki_links(target_type, target_id);
`;

export const MIGRATION_004B_LIFE_EVENT_ALIASES = `
CREATE TABLE IF NOT EXISTS life_event_aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  life_event_id INTEGER NOT NULL REFERENCES life_events(id) ON DELETE CASCADE,
  alias_text TEXT NOT NULL,
  normalized_alias TEXT UNIQUE NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_life_event_aliases_event ON life_event_aliases(life_event_id);
`;

export const MIGRATION_005_RAG_GENERATOR = `
CREATE TABLE IF NOT EXISTS rag_embeddings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type TEXT NOT NULL CHECK(target_type IN ('day','wiki_page')),
  target_key TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  model_name TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector_blob BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(target_type, target_key)
);

CREATE TABLE IF NOT EXISTS rag_query_presets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  question TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rag_embeddings_type_model ON rag_embeddings(target_type, model_name);
CREATE INDEX IF NOT EXISTS idx_rag_presets_updated ON rag_query_presets(updated_at DESC);
`;

export const MIGRATION_006_REMOVE_SEMANTIC_OLLAMA = `
DROP TABLE IF EXISTS rag_embeddings;
DELETE FROM app_settings WHERE key = 'rag_ollama_config';
DELETE FROM background_jobs WHERE kind = 'rag_embed';
`;

export const MIGRATION_007_TASKS_MODULE = `
CREATE TABLE IF NOT EXISTS task_terms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  start_date TEXT,
  end_date TEXT,
  is_archived INTEGER NOT NULL DEFAULT 0 CHECK(is_archived IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'project' CHECK(kind IN ('course', 'project', 'area')),
  term_id INTEGER REFERENCES task_terms(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'doing' CHECK(status IN ('planned', 'doing', 'ongoing', 'on_hold', 'done', 'archived')),
  code TEXT NOT NULL DEFAULT '',
  color_hex TEXT NOT NULL DEFAULT '#10b981',
  notes TEXT NOT NULL DEFAULT '',
  notion_page_id TEXT UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_import_batches (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL CHECK(source IN ('ai_relay', 'notion')),
  label TEXT NOT NULL DEFAULT '',
  raw_input_summary TEXT NOT NULL DEFAULT '',
  created_task_ids_json TEXT NOT NULL DEFAULT '[]',
  created_project_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'applied' CHECK(status IN ('applied', 'undone')),
  created_at TEXT NOT NULL,
  undone_at TEXT
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'todo' CHECK(status IN ('todo', 'doing', 'waiting', 'done')),
  priority TEXT NOT NULL DEFAULT 'none' CHECK(priority IN ('urgent', 'high', 'medium', 'low', 'none')),
  project_id INTEGER REFERENCES task_projects(id) ON DELETE SET NULL,
  parent_task_id INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  do_date TEXT,
  due_date TEXT,
  task_type TEXT NOT NULL DEFAULT 'general' CHECK(task_type IN ('general', 'assessment', 'study', 'chore')),
  effort_minutes INTEGER CHECK(effort_minutes IS NULL OR effort_minutes > 0),
  description TEXT NOT NULL DEFAULT '',
  recur_interval INTEGER CHECK(recur_interval IS NULL OR recur_interval > 0),
  recur_unit TEXT CHECK(recur_unit IS NULL OR recur_unit IN ('day', 'week', 'month', 'year')),
  recur_days_json TEXT NOT NULL DEFAULT '[]',
  completed_at TEXT,
  import_batch_id TEXT REFERENCES task_import_batches(id) ON DELETE SET NULL,
  notion_page_id TEXT UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS task_completions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  task_title_snapshot TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  completed_date TEXT NOT NULL,
  due_date_snapshot TEXT,
  was_overdue INTEGER CHECK(was_overdue IS NULL OR was_overdue IN (0, 1)),
  cycle_time_days REAL,
  snapshot_project_id INTEGER REFERENCES task_projects(id) ON DELETE SET NULL,
  snapshot_project_name TEXT NOT NULL DEFAULT 'No Project',
  snapshot_priority TEXT NOT NULL DEFAULT 'none',
  snapshot_task_type TEXT NOT NULL DEFAULT 'general',
  snapshot_is_recurring INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_is_recurring IN (0, 1)),
  snapshot_is_subtask INTEGER NOT NULL DEFAULT 0 CHECK(snapshot_is_subtask IN (0, 1)),
  prev_status TEXT,
  prev_do_date TEXT,
  prev_due_date TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_task_projects_term_status ON task_projects(term_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_status_do_date ON tasks(status, do_date);
CREATE INDEX IF NOT EXISTS idx_tasks_status_due_date ON tasks(status, due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_project_parent ON tasks(project_id, parent_task_id);
CREATE INDEX IF NOT EXISTS idx_tasks_type_due ON tasks(task_type, due_date) WHERE status != 'done';
CREATE INDEX IF NOT EXISTS idx_task_completions_date ON task_completions(completed_date DESC);
CREATE INDEX IF NOT EXISTS idx_task_completions_task ON task_completions(task_id, completed_at DESC);
`;

function ensureTaskCompletionUndoColumns(db: SqlDb): void {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_completions'",
    )
    .get();
  if (!table) return;
  const cols = db
    .prepare("PRAGMA table_info(task_completions)")
    .all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("prev_status")) {
    db.exec("ALTER TABLE task_completions ADD COLUMN prev_status TEXT;");
  }
  if (!names.has("prev_do_date")) {
    db.exec("ALTER TABLE task_completions ADD COLUMN prev_do_date TEXT;");
  }
  if (!names.has("prev_due_date")) {
    db.exec("ALTER TABLE task_completions ADD COLUMN prev_due_date TEXT;");
  }
}

function ensureTaskProjectEmojiColumn(db: SqlDb): void {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_projects'",
    )
    .get();
  if (!table) return;
  const cols = db
    .prepare("PRAGMA table_info(task_projects)")
    .all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("emoji")) {
    db.exec("ALTER TABLE task_projects ADD COLUMN emoji TEXT NOT NULL DEFAULT '';");
  }
}

function ensureTaskProjectDefaultPriorityColumn(db: SqlDb): void {
  const table = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_projects'",
    )
    .get();
  if (!table) return;
  const cols = db
    .prepare("PRAGMA table_info(task_projects)")
    .all() as Array<{ name: string }>;
  const names = new Set(cols.map((c) => c.name));
  if (!names.has("default_priority")) {
    db.exec(
      "ALTER TABLE task_projects ADD COLUMN default_priority TEXT NOT NULL DEFAULT 'none' CHECK(default_priority IN ('urgent','high','medium','low','none'));",
    );
  }
}

export const MIGRATIONS: readonly Migration[] = [
  {
    version: SCHEMA_VERSION_PHASE1,
    sql: MIGRATION_001_PHASE1_CORE,
  },
  {
    version: SCHEMA_VERSION_PHASE1_WORD_COUNT,
    sql: MIGRATION_002_PHASE1_WORD_COUNT,
    afterSql: backfillMainJournalWordCounts,
  },
  {
    version: SCHEMA_VERSION_PHASE2,
    sql: MIGRATION_003_ENTITIES_EVENTS,
  },
  {
    version: SCHEMA_VERSION_PHASE2_NER_SCANNED,
    sql: MIGRATION_003B_NER_SCANNED_BULLETS,
  },
  {
    version: SCHEMA_VERSION_PHASE2_OCCURRENCE_COUNT,
    sql: MIGRATION_003C_MENTION_OCCURRENCE_COUNT,
    afterSql: ensureMentionOccurrenceCountColumn,
  },
  {
    version: SCHEMA_VERSION_PHASE3_WIKI,
    sql: MIGRATION_004_PERSONAL_WIKI,
  },
  {
    version: SCHEMA_VERSION_PHASE3B_EVENT_ALIASES,
    sql: MIGRATION_004B_LIFE_EVENT_ALIASES,
  },
  {
    version: SCHEMA_VERSION_PHASE4_RAG,
    sql: MIGRATION_005_RAG_GENERATOR,
  },
  {
    version: SCHEMA_VERSION_REMOVE_SEMANTIC_OLLAMA,
    sql: MIGRATION_006_REMOVE_SEMANTIC_OLLAMA,
  },
  {
    version: SCHEMA_VERSION_PHASE6_TASKS,
    sql: MIGRATION_007_TASKS_MODULE,
  },
  {
    version: SCHEMA_VERSION_PHASE6B_PROJECT_EMOJI,
    sql: "-- Handled idempotently in afterSql so pre-existing columns never fail.",
    afterSql: ensureTaskProjectEmojiColumn,
  },
  {
    version: SCHEMA_VERSION_PHASE6C_PROJECT_DEFAULT_PRIORITY,
    sql: "-- Handled idempotently in afterSql so pre-existing columns never fail.",
    afterSql: ensureTaskProjectDefaultPriorityColumn,
  },
];

/**
 * Applies all unapplied versioned migrations idempotently inside transactions.
 */
export function applyMigrations(
  db: SqlDb,
  now: () => Date = () => new Date(),
): string[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedStmt = db.prepare("SELECT version FROM schema_migrations");
  const appliedRows = appliedStmt.all() as Array<{ version: string }>;
  const appliedSet = new Set(appliedRows.map((row) => row.version));

  const recordStmt = db.prepare(
    "INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)",
  );

  const newlyApplied: string[] = [];

  for (const migration of MIGRATIONS) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    db.exec("BEGIN;");
    try {
      db.exec(migration.sql);
      migration.afterSql?.(db);
      recordStmt.run(migration.version, now().toISOString());
      db.exec("COMMIT;");
      newlyApplied.push(migration.version);
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback error if transaction already closed.
      }
      throw err;
    }
  }

  // Idempotently ensure task_completions undo snapshot columns and
  // task_projects.emoji exist on DBs initialized with an earlier build.
  ensureTaskCompletionUndoColumns(db);
  ensureTaskProjectEmojiColumn(db);
  ensureTaskProjectDefaultPriorityColumn(db);

  return newlyApplied;
}
