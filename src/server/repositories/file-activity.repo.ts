import "server-only";
import type { DbClient } from "../db/client";
import type { FileActivityAction, FileActivityActor } from "../db/generated/client";

export interface NewFileActivity {
  accountId: string;
  nodeId: string;
  folderId: string | null;
  name: string;
  action: FileActivityAction;
  actor: FileActivityActor;
  detail?: string | null;
}

export interface FileActivityRow {
  id: bigint;
  nodeId: string;
  name: string;
  action: FileActivityAction;
  actor: FileActivityActor;
  detail: string | null;
  at: Date;
}

export async function addFileActivities(db: DbClient, entries: readonly NewFileActivity[]): Promise<void> {
  if (entries.length === 0) return;
  await db.fileActivity.createMany({ data: entries.map((entry) => ({ ...entry, detail: entry.detail ?? null })) });
}

/**
 * The history of an item, newest first: entries about it and, for a folder, about everything
 * now inside it or that was in it when it happened (deleted or moved away since).
 * `before`: an entry id, for the next page.
 */
export function listFileActivityBelow(db: DbClient, accountId: string, nodeId: string, { limit, before }: { limit: number; before?: bigint }): Promise<FileActivityRow[]> {
  const cursor = before ?? null;
  return db.$queryRaw<FileActivityRow[]>`
    WITH RECURSIVE sub AS (
      SELECT id FROM "Node" WHERE id = ${nodeId} AND "accountId" = ${accountId}
      UNION ALL
      SELECT n.id FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT a.id, a."nodeId", a.name, a.action, a.actor, a.detail, a.at
    FROM "FileActivity" a
    WHERE a."accountId" = ${accountId}
      AND (a."nodeId" IN (SELECT id FROM sub) OR a."folderId" IN (SELECT id FROM sub))
      AND (${cursor}::bigint IS NULL OR a.id < ${cursor}::bigint)
    ORDER BY a.id DESC
    LIMIT ${limit}`;
}

/** Hands an item's history to the row that replaced it (an upload with "Replace", a restored version). */
export async function moveFileActivity(db: DbClient, fromNodeId: string, toNodeId: string): Promise<void> {
  await db.fileActivity.updateMany({ where: { nodeId: fromNodeId }, data: { nodeId: toNodeId } });
}

/** Drops entries older than `before`, of every account. */
export async function purgeFileActivity(db: DbClient, before: Date): Promise<number> {
  const { count } = await db.fileActivity.deleteMany({ where: { at: { lt: before } } });
  return count;
}
