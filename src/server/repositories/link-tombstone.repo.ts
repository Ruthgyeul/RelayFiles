import "server-only";
import type { DbClient } from "../db/client";

/** The share link ids of `nodeIds` and everything below them (read under their locks, before they are deleted). */
export async function linkIdsUnder(db: DbClient, nodeIds: readonly string[]): Promise<string[]> {
  if (nodeIds.length === 0) return [];
  const rows = await db.$queryRaw<{ linkId: string }[]>`
    WITH RECURSIVE tree AS (
      SELECT id, "linkId" FROM "Node" WHERE id = ANY(${[...nodeIds]}::text[])
      UNION ALL
      SELECT n.id, n."linkId" FROM "Node" n JOIN tree t ON n."parentId" = t.id
    )
    SELECT "linkId" FROM tree`;
  return rows.map((row) => row.linkId);
}

/**
 * Remembers that these links ended because their items expired, so visitors read "expired"
 * instead of "not found" for a while. Called in the transaction that deletes the items: a
 * deletion that fails leaves no tombstone for links that still work.
 */
export async function retireLinkIds(db: DbClient, linkIds: readonly string[], at: Date): Promise<void> {
  if (linkIds.length === 0) return;
  await db.linkTombstone.createMany({ data: linkIds.map((linkId) => ({ linkId, endedAt: at })), skipDuplicates: true });
}

/** Whether a link that no longer exists ended because its items expired. */
export async function isRetiredLink(db: DbClient, linkId: string): Promise<boolean> {
  return (await db.linkTombstone.count({ where: { linkId } })) > 0;
}

/** Forgets links that ended before `before`; returns how many. */
export async function purgeRetiredLinks(db: DbClient, before: Date): Promise<number> {
  return (await db.linkTombstone.deleteMany({ where: { endedAt: { lt: before } } })).count;
}
