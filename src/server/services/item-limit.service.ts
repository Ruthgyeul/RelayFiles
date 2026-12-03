import "server-only";
import { FILES } from "@/config/policy";
import type { AccountRow } from "../repositories/account.repo";
import { db, type DbClient } from "../db/client";
import { ApiError } from "../http/api-error";
import { countItems } from "../repositories/node-usage.repo";

/**
 * Refuses `adding` new files and folders that would take a member account past
 * FILES.maxItemsPerAccount. Inside a transaction, pass it (`client`) so the count runs there.
 */
export async function assertItemRoom(owner: Pick<AccountRow, "id" | "isAdmin">, adding: number, client: DbClient = db()): Promise<void> {
  if (owner.isAdmin || adding <= 0) return;
  // The root folder is not one of the account's items.
  const items = (await countItems(client, owner.id)) - 1;
  if (items + adding > FILES.maxItemsPerAccount) throw new ApiError("BAD_REQUEST", `An account can hold at most ${FILES.maxItemsPerAccount} files and folders.`);
}
