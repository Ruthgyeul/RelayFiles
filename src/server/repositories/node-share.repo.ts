import "server-only";
import type { DbClient } from "../db/client";
import { NODE_SELECT } from "./node.repo";

/** Nodes open from outside: what Shared by me lists, making them private, and expired ones. */

/**
 * Items that may be open from outside: public, or with a password, download limit, expiry,
 * first-download delete or paused downloads of their own ("Shared by me" decides which count).
 * Newest first; a replaced file's row stepping aside (a name with "/") is left out.
 */
export function sharedCandidates(db: DbClient, accountId: string, limit: number) {
  return db.node.findMany({
    where: {
      accountId,
      NOT: { name: { contains: "/" } },
      OR: [{ visibility: "PUBLIC" }, { passwordHash: { not: null } }, { downloadLimit: { not: null } }, { expAt: { not: null } }, { burn: true }, { dlPaused: true }],
    },
    select: NODE_SELECT,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: limit,
  });
}

/** Makes items of one account private; returns how many it changed (fewer: some are not the account's). */
export async function makeNodesPrivate(db: DbClient, accountId: string, ids: readonly string[]): Promise<number> {
  const { count } = await db.node.updateMany({ where: { accountId, id: { in: [...ids] } }, data: { visibility: "PRIVATE" } });
  return count;
}

/** Items past their own expiry, or delete-after-download items that were downloaded. */
export function expiredItemIds(db: DbClient, accountId: string | null, now: Date) {
  return db.node.findMany({
    where: { ...(accountId ? { accountId } : {}), parentId: { not: null }, OR: [{ expAt: { lte: now } }, { burn: true, downloads: { gte: 1 } }] },
    select: { id: true, accountId: true },
  });
}
