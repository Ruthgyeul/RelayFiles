import "server-only";
import { linkEnded } from "@/domain/share-limits";
import type { AccountRow } from "../repositories/account.repo";
import { deleteItems } from "./node-ops.service";

/**
 * Deletes expired items for good (they are not kept under "Recently deleted": their links
 * ended). Each item's expiry is checked again once it is locked, so one whose expiry was
 * extended since it was chosen stays. Their share links are remembered as ended in the same
 * transaction (`retireLinksAt`).
 */
export async function deleteExpiredItems(owner: AccountRow, ids: readonly string[], now: Date): Promise<{ deleted: number }> {
  const { deleted } = await deleteItems(owner, [...ids], { recoverable: false, onlyIf: (row) => linkEnded(row, now), retireLinksAt: now });
  return { deleted };
}
