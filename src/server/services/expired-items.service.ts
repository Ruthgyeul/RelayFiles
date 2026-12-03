import "server-only";
import { db } from "../db/client";
import type { AccountRow } from "../repositories/account.repo";
import { linkIdsUnder, retireLinkIds } from "../repositories/link-tombstone.repo";
import { deleteItems } from "./node-ops.service";

/**
 * Deletes expired items for good (they are not kept under "Recently deleted": their links
 * ended). Their share links are read first and remembered once the items are gone, so a
 * failed deletion leaves no "expired" answer on links that still work.
 */
export async function deleteExpiredItems(owner: AccountRow, ids: readonly string[], now: Date): Promise<{ deleted: number }> {
  const links = await linkIdsUnder(db(), ids);
  const result = await deleteItems(owner, [...ids], { recoverable: false });
  await retireLinkIds(db(), links, now);
  return result;
}
