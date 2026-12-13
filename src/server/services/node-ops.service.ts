import "server-only";
import { STORAGE } from "@/config/policy";
import type { NodeItem } from "@/contracts/nodes";
import { newDeletedItemId } from "@/domain/ids";
import { nameError, uniqName } from "@/domain/names";
import { groupByTop } from "@/domain/trash";
import { segmentsBelowRoot } from "@/domain/tree";
import { db, type DbClient } from "../db/client";
import { isUniqueViolation } from "../db/errors";
import type { Node } from "../db/generated/client";
import { ApiError } from "../http/api-error";
import { logger } from "../logger";
import { createDeletedItems, nodeRowsByIds, toSnapshot } from "../repositories/deleted-item.repo";
import { favoriteFoldersOf } from "../repositories/favorite.repo";
import { linkIdsUnder, retireLinkIds } from "../repositories/link-tombstone.repo";
import { collectionPlacesOf, type CollectionPlace } from "../repositories/collection.repo";
import { deleteNodes, findNodes, listSiblingNames, updateNode, type NodeRow } from "../repositories/node.repo";
import { ancestorChains, lockSubtrees, type AncestorRow } from "../repositories/node-tree.repo";
import { addTrashedBytesEach, recordTrashed } from "../repositories/trash.repo";
import type { StorageLocation } from "../storage/driver";
import { lockedChainsForChange, lockedLocationsForChange } from "./node/location";
import { itemsChanging } from "./node/changing";
import { requireNode, type NodeOwner } from "./node/access";
import { toNodeItem } from "./node/dto";
import { driverForAccount, withAccountWrite } from "./volume.service";
import { recordActivity } from "./file-activity.service";


/** Renames in the database and on disk; a taken name is refused with a suggestion (design wording). */
export async function renameNode(owner: NodeOwner, nodeId: string, requested: string): Promise<NodeItem> {
  const name = requested.trim();
  const error = nameError(name);
  if (error) throw new ApiError("BAD_REQUEST", error, { fields: { name: error } });
  const row = await requireNode(owner.id, nodeId);
  if (row.name === name) return toNodeItem(row);

  const conflict = async () => {
    const siblings = row.parentId ? (await listSiblingNames(db(), row.parentId)).filter((sibling) => sibling !== row.name) : [];
    const message = `Server rejected: "${name}" already exists here. Suggested: ${uniqName(siblings, name, row.type === "FILE")}`;
    return new ApiError("CONFLICT", message, { fields: { name: message } });
  };
  if (row.parentId && (await listSiblingNames(db(), row.parentId)).includes(name)) throw await conflict();

  // The root's folder on disk is named after the account id, so only its display name changes.
  if (!row.parentId) {
    const renamed = await db().$transaction(async (tx) => {
      const result = await updateNode(tx, row.id, { name });
      await recordActivity(tx, owner.id, "RENAME", [{ nodeId: row.id, folderId: null, name, detail: row.name }]);
      return result;
    });
    return toNodeItem(renamed);
  }
  const driver = await driverForAccount(owner, "write");
  try {
    const updated = await withAccountWrite(owner, driver, async (tx, undo) => {
      // Where it is now, read under its folders' locks: a rename or move above it since it was
      // read must not send the disk rename to the old path.
      const from = (await lockedLocationsForChange(tx, owner.id, [row.id])).get(row.id);
      if (!from) throw new ApiError("NOT_FOUND");
      const to = { ...from, segments: [...from.segments.slice(0, -1), name] };
      const result = await updateNode(tx, row.id, { name });
      await recordActivity(tx, owner.id, "RENAME", [{ nodeId: row.id, folderId: result.parentId, name, detail: from.segments.at(-1) ?? row.name }]);
      // Never over something that is on the disk only (DB and disk out of step): 409, nothing lost.
      await driver.renameNoReplace(from, to);
      undo.push("undo rename", () => driver.renameNoReplace(to, from));
      return result;
    });
    return toNodeItem(updated);
  } catch (caught) {
    if (isUniqueViolation(caught)) throw await conflict();
    throw caught;
  }
}

/** A selected item that is not inside another selected one, with its chain from the account root. */
export interface TopItem {
  row: NodeRow;
  /** Account root first, the item last (its storage location is `segmentsBelowRoot(chain)`). */
  chain: AncestorRow[];
}

/**
 * Top-level items only: drops items whose ancestor is also in the list (and the root unless
 * allowed). Two queries for any number of ids: the rows, then every chain in one walk.
 */
export async function topLevel(accountId: string, ids: string[], allowRoot = false): Promise<TopItem[]> {
  const rows = (await findNodes(db(), accountId, [...new Set(ids)])).filter((row) => allowRoot || row.parentId !== null);
  const chosen = new Set(rows.map((row) => row.id));
  const chains = await ancestorChains(db(), [...chosen]);
  const result: TopItem[] = [];
  for (const row of rows) {
    const chain = chains.get(row.id);
    // Deleted since it was read: nothing to act on.
    if (!chain) continue;
    if (!chain.slice(0, -1).some((ancestor) => chosen.has(ancestor.id))) result.push({ row, chain });
  }
  return result;
}

/** Where a top-level item is on its account's volume. */
export const topLocation = (accountId: string, item: TopItem): StorageLocation => ({ accountId, segments: segmentsBelowRoot(item.chain) });

/**
 * Deletes items with everything inside; files go to the volume's trash for the purge job.
 * Each top-level item stays under "Recently deleted" (a DeletedItem with its rows) until then,
 * unless `recoverable` is false: items the cleanup deletes because their link expired or was
 * downloaded once are gone for good (a restore would bring back the ended link).
 * `onlyIf`: checked on each item's row once it is locked; items that no longer pass (a file
 * moved or changed since it was chosen) are left alone, and none passing deletes nothing.
 * `retireLinksAt`: the share links of the deleted items and everything below them are
 * remembered as ended at that time (visitors read "expired", not "not found"), in the same
 * transaction: a deletion that fails leaves no such answer on links that still work, and one
 * that succeeds always leaves it.
 */
export async function deleteItems(
  owner: NodeOwner,
  ids: string[],
  { recoverable = true, malware, onlyIf, retireLinksAt }: { recoverable?: boolean; malware?: string; onlyIf?: (row: Node) => boolean; retireLinksAt?: Date } = {},
): Promise<{ deleted: number; trashIds: string[] }> {
  const chosen = await topLevel(owner.id, ids);
  if (chosen.length === 0) throw new ApiError("NOT_FOUND");
  const driver = await driverForAccount(owner, "write");
  const { files, trashIds, deleted: count } = await withAccountWrite(owner, driver, async (tx, undo) => {
    // Their paths, read under their folders' locks: a rename or move above them since they were
    // chosen must not send them to the trash from the old path, nor record the old place for a restore.
    const chains = await lockedChainsForChange(tx, chosen.map(({ row }) => row.id));
    const paths = new Map([...chains].map(([id, chain]) => [id, { accountId: owner.id, segments: segmentsBelowRoot(chain) }]));
    // Counted from the rows this transaction deletes: nothing can be added below them meanwhile.
    let rows = await lockSubtrees(tx, chosen.map(({ row }) => row.id), STORAGE.subtreeLockAttempts);
    if (!rows) throw itemsChanging();
    let items = chosen.filter(({ row }) => paths.has(row.id));
    if (items.length === 0) return { files: [], trashIds: [], deleted: 0 };
    if (onlyIf) {
      const current = new Map((await nodeRowsByIds(tx, items.map(({ row }) => row.id))).map((row) => [row.id, row]));
      items = items.filter(({ row }) => {
        const now = current.get(row.id);
        return now !== undefined && now.parentId === row.parentId && onlyIf(now);
      });
      if (items.length === 0) return { files: [], trashIds: [], deleted: 0 };
      // The subtrees of the items kept (already locked above).
      if (items.length < chosen.length) rows = (await lockSubtrees(tx, items.map(({ row }) => row.id), STORAGE.subtreeLockAttempts))!;
    }
    const locations = items.map(({ row }) => paths.get(row.id)!);
    const itemIds = items.map(({ row }) => row.id);
    // Every column of the locked rows, read before they go, so a restore can put them back.
    const full = recoverable ? await nodeRowsByIds(tx, rows.map((row) => row.id)) : [];
    // Favorites go with the rows (FK cascade); the snapshot remembers them for a restore.
    const favorites = recoverable ? await favoriteFoldersOf(tx, rows.map((row) => row.id)) : new Map<string, string | null>();
    // Collection items too.
    const collections = recoverable ? await collectionPlacesOf(tx, rows.map((row) => row.id)) : new Map<string, CollectionPlace[]>();
    const links = retireLinksAt ? await linkIdsUnder(tx, itemIds) : [];
    await deleteNodes(tx, itemIds);
    // Where each item was and what it was called when it went (read under the locks above).
    await recordActivity(
      tx,
      owner.id,
      "DELETE",
      items.map(({ row }) => {
        const chain = chains.get(row.id);
        return { nodeId: row.id, folderId: chain?.at(-2)?.id ?? row.parentId, name: chain?.at(-1)?.name ?? row.name };
      }),
    );
    if (retireLinksAt) await retireLinkIds(tx, links, retireLinksAt);
    const trashed: string[] = [];
    for (const location of locations) {
      const entry = await driver.moveToTrash(location);
      undo.push("restore deleted item", () => driver.restoreFromTrash(entry, location));
      trashed.push(entry);
    }
    const deleted = rows.filter((row) => row.type === "FILE");
    // The bytes stay on disk until the daily job empties the trash, and count until then.
    if (recoverable) {
      const trashIds = await recordDeletedItems(tx, owner.id, driver.volumeId, { items, chains, trashed, rows, full, favorites, collections, malware });
      return { files: deleted, trashIds, deleted: items.length };
    }
    await recordTrashed(
      tx,
      owner.id,
      deleted.reduce((sum, row) => sum + row.size, 0n),
    );
    return { files: deleted, trashIds: [], deleted: items.length };
  });
  // Thumbnails and stripped copies are rebuilt on demand, so they are removed right away.
  await driver.removeAssets(owner.id, files.map((row) => row.id)).catch((error: unknown) => logger.warn("assets not removed", { error }));
  // `trashIds`: the "Recently deleted" entries, for an Undo right after (empty when not recoverable).
  return { deleted: count, trashIds };
}

interface DeletedTrees {
  items: TopItem[];
  /** Each item's chain read under the locks (where it is now, also when it moved since it was chosen). */
  chains: ReadonlyMap<string, readonly AncestorRow[]>;
  /** Where each item went in the trash. */
  trashed: string[];
  /** The locked rows in lock order (parents before children). */
  rows: readonly { id: string }[];
  /** Every column of those rows. */
  full: Node[];
  /** Where each row was listed in Favorites. */
  favorites: ReadonlyMap<string, string | null>;
  /** The collections each row was in. */
  collections: ReadonlyMap<string, readonly CollectionPlace[]>;
  /** Removed by the virus scan: listed (with the signature) but never restored. */
  malware?: string;
}

/**
 * Keeps each deleted item under "Recently deleted": its rows, where it waits in the trash and
 * its file bytes as a TrashedBytes row of its own. The rows add up to what one row for all of
 * them would hold, so the quota counts exactly as before; a restore takes back only its own.
 */
async function recordDeletedItems(tx: DbClient, accountId: string, volumeId: string, trees: DeletedTrees): Promise<string[]> {
  const byId = new Map(trees.full.map((row) => [row.id, row]));
  const groups = groupByTop(
    trees.rows.map((row) => byId.get(row.id)!),
    trees.items.map(({ row }) => row.id),
  );
  const at = new Date();
  const deleted = trees.items.map(({ row }) => {
    const tree = groups.get(row.id)!;
    return { tree, bytes: tree.reduce((sum, node) => sum + (node.type === "FILE" ? node.size : 0n), 0n) };
  });
  // One statement each for all items, however many were selected.
  const trashedBytesIds = await addTrashedBytesEach(
    tx,
    deleted.map(({ bytes }) => ({ accountId, volumeId, bytes, at })),
  );
  const ids = trees.items.map(() => newDeletedItemId());
  await createDeletedItems(
    tx,
    trees.items.map(({ row: chosen }, index) => {
      // Its row and chain as locked: the place a restore puts it back, not where it was chosen.
      const row = byId.get(chosen.id)!;
      const chain = trees.chains.get(chosen.id)!;
      return {
        id: ids[index]!,
        accountId,
        volumeId,
        trashPath: trees.trashed[index]!,
        trashedBytesId: trashedBytesIds[index]!,
        name: row.name,
        type: row.type,
        kind: row.kind,
        size: deleted[index]!.bytes,
        itemCount: deleted[index]!.tree.length,
        originalParentId: row.parentId,
        originalPath: chain.slice(0, -1).map((ancestor) => ancestor.name),
        deletedAt: at,
        ...(trees.malware ? { reason: "INFECTED" as const, malware: trees.malware } : {}),
        nodes: toSnapshot(deleted[index]!.tree, trees.favorites, trees.collections),
      };
    }),
  );
  return ids;
}
