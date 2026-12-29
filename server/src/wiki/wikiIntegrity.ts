import type { DatabaseSync } from "node:sqlite";
import type { WikiTargetType } from "../../../shared/types.js";

export function hasWikiTables(db: DatabaseSync): boolean {
  const row = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wiki_pages'",
    )
    .get() as { name: string } | undefined;
  return Boolean(row);
}

export function getWikiPageIdForTarget(
  db: DatabaseSync,
  targetType: WikiTargetType,
  targetId: number,
): number | null {
  if (!hasWikiTables(db)) return null;
  const row = db
    .prepare(
      "SELECT id FROM wiki_pages WHERE target_type = ? AND target_id = ?",
    )
    .get(targetType, targetId) as { id: number } | undefined;
  return row ? Number(row.id) : null;
}

/**
 * Deletes a target's wiki page (cascading revisions & outgoing links) and
 * cleans up any incoming `wiki_links` referencing `(targetType, targetId)`.
 */
export function cleanupWikiOnTargetDelete(
  db: DatabaseSync,
  targetType: WikiTargetType,
  targetId: number,
): void {
  if (!hasWikiTables(db)) return;
  db.prepare(
    "DELETE FROM wiki_pages WHERE target_type = ? AND target_id = ?",
  ).run(targetType, targetId);
  db.prepare(
    "DELETE FROM wiki_links WHERE target_type = ? AND target_id = ?",
  ).run(targetType, targetId);
}

/**
 * Reconciles wiki pages and incoming links when merging `sourceEntityId` into `targetEntityId`:
 * - Re-points incoming `wiki_links` to `targetEntityId`, deduplicates redundant edges, and removes self-links.
 * - If target lacks a wiki page and source has one, transfers `wiki_pages.target_id` to target.
 * - If both have wiki pages, preserves target's page and archives source's content as a
 *   timestamped pre-merge snapshot in `wiki_revisions` on target so no writing is lost.
 */
export function reconcileWikiOnEntityMerge(
  db: DatabaseSync,
  sourceEntityId: number,
  sourceEntityName: string,
  targetEntityId: number,
  nowIso: string,
): { archivedRevisionId: number | null } {
  if (!hasWikiTables(db) || sourceEntityId === targetEntityId) {
    return { archivedRevisionId: null };
  }

  db.prepare(
    `UPDATE wiki_links
     SET target_id = ?
     WHERE target_type = 'entity' AND target_id = ?`,
  ).run(targetEntityId, sourceEntityId);

  // Deduplicate incoming edges when a page linked to both source and target
  db.prepare(
    `DELETE FROM wiki_links
     WHERE target_type = 'entity'
       AND target_id = ?
       AND rowid NOT IN (
         SELECT MIN(rowid)
         FROM wiki_links
         WHERE target_type = 'entity' AND target_id = ?
         GROUP BY source_page_id
       )`,
  ).run(targetEntityId, targetEntityId);

  const sourcePage = db
    .prepare(
      `SELECT id, body_md, custom_facts_json
       FROM wiki_pages
       WHERE target_type = 'entity' AND target_id = ?`,
    )
    .get(sourceEntityId) as
    | {
        id: number;
        body_md: string;
        custom_facts_json: string;
      }
    | undefined;

  const targetPage = db
    .prepare(
      `SELECT id
       FROM wiki_pages
       WHERE target_type = 'entity' AND target_id = ?`,
    )
    .get(targetEntityId) as { id: number } | undefined;

  let archivedRevisionId: number | null = null;
  let survivingTargetPageId: number | null = targetPage
    ? Number(targetPage.id)
    : null;

  if (sourcePage) {
    if (!targetPage) {
      db.prepare(
        `UPDATE wiki_pages
         SET target_id = ?, updated_at = ?
         WHERE id = ?`,
      ).run(targetEntityId, nowIso, Number(sourcePage.id));
      survivingTargetPageId = Number(sourcePage.id);
    } else {
      let hasCustomFacts = false;
      try {
        const parsed = JSON.parse(sourcePage.custom_facts_json || "[]");
        hasCustomFacts = Array.isArray(parsed) && parsed.length > 0;
      } catch {
        hasCustomFacts = false;
      }

      if (sourcePage.body_md.trim().length > 0 || hasCustomFacts) {
        const ins = db
          .prepare(
            `INSERT INTO wiki_revisions (page_id, body_md, custom_facts_json, source, summary, created_at)
             VALUES (?, ?, ?, 'manual', ?, ?)`,
          )
          .run(
            Number(targetPage.id),
            sourcePage.body_md,
            sourcePage.custom_facts_json,
            `Archived pre-merge wiki page from "${sourceEntityName}"`,
            nowIso,
          );
        archivedRevisionId = Number(ins.lastInsertRowid);
      }

      db.prepare("DELETE FROM wiki_pages WHERE id = ?").run(
        Number(sourcePage.id),
      );
    }
  }

  // Remove any self-link created when target's (or transferred source's) page linked to the other
  if (survivingTargetPageId !== null) {
    db.prepare(
      `DELETE FROM wiki_links
       WHERE source_page_id = ? AND target_type = 'entity' AND target_id = ?`,
    ).run(survivingTargetPageId, targetEntityId);
  }

  return { archivedRevisionId };
}
