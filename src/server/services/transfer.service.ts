import "server-only";
import { randomUUID } from "node:crypto";
import { STORAGE } from "@/config/policy";
import type { TransferResult } from "@/contracts/nodes";
import { newLinkId, newNodeId } from "@/domain/ids";
import { uniqName } from "@/domain/names";
import { subtreePaths, type TreeRow } from "@/domain/subtree";
import { segmentsBelowRoot } from "@/domain/tree";
import { db, Prisma } from "../db/client";
import type { CoverMode } from "../db/generated/enums";
import { isUniqueViolation } from "../db/errors";
import { ApiError } from "../http/api-error";
import { enqueueScan, queueMediaFor, type MediaCandidate } from "../jobs/queue";
import { logger } from "../logger";
import { insertNodes, listSiblingNames, moveIntoFolder } from "../repositories/node.repo";
import { ancestorChain, subtreeHeight, subtreeRowsOf } from "../repositories/node-tree.repo";
import { StorageEntryMissingError, type CopyEntry, type StorageLocation } from "../storage/driver";
import { assertItemRoom } from "./item-limit.service";
import { lockedChainOf, lockedLocationOf, lockedLocationsForChange } from "./node/location";
import { topLevel, topLocation } from "./node-ops.service";
import { requireFolder, type NodeOwner } from "./node/access";
import { recordActivity } from "./file-activity.service";
import { releaseSpace, reserveSpace } from "./space.service";
import { driverForAccount, requireVolume, withAccountWrite } from "./volume.service";

const NAME_TAKEN_MESSAGE = "Something with the same name was just added there. Try again.";
const CHANGED_MESSAGE = "Some items changed while they were being copied. Try again.";
const MOVE_CHANGED_MESSAGE = "Some items changed while they were being moved. Try again.";

/** True when a location read under locks is still the one an earlier step used. */
function sameLocation(current: StorageLocation | undefined, earlier: StorageLocation): boolean {
  return current !== undefined && current.segments.length === earlier.segments.length && current.segments.every((segment, index) => segment === earlier.segments[index]);
}

/** True when `nodeId` is the folder or inside it. */
function isInside(chainIds: string[], nodeId: string): boolean {
  return chainIds.includes(nodeId);
}

/** Options of a move or copy: the name an item should get in the target (WebDAV MOVE/COPY to a new name). */
export interface TransferOptions {
  names?: ReadonlyMap<string, string>;
}

/**
 * Refuses a move or copy that would put something deeper than folders may be nested: the storage
 * layer refuses such paths, so every item below the limit would answer 500 until moved back up.
 */
async function assertDepthFits(targetChain: readonly { name: string }[], topIds: readonly string[]): Promise<void> {
  // The target's own segments, one for the item itself, then everything below it.
  const deepest = segmentsBelowRoot(targetChain).length + 1 + (await subtreeHeight(db(), topIds));
  if (deepest > STORAGE.maxFolderDepth) throw new ApiError("BAD_REQUEST", `Folders can be nested at most ${STORAGE.maxFolderDepth} levels deep.`);
}

/**
 * Moves items into a folder: items already there, the target itself and
 * anything that would land inside itself are skipped; clashing names get "Name (2)".
 */
export async function moveNodes(owner: NodeOwner, ids: string[], targetRef: string, { names }: TransferOptions = {}): Promise<TransferResult> {
  const target = await requireFolder(owner.id, targetRef);
  const targetChain = await ancestorChain(db(), target.id);
  const targetIds = targetChain.map((row) => row.id);
  const items = (await topLevel(owner.id, ids)).filter(({ row }) => row.id !== target.id && row.parentId !== target.id && !isInside(targetIds, row.id));
  if (items.length === 0) throw new ApiError("BAD_REQUEST", "Can't move there");
  await assertDepthFits(
    targetChain,
    items.map(({ row }) => row.id),
  );

  const driver = await driverForAccount(owner, "write");
  const taken = await listSiblingNames(db(), target.id);
  const plan = items.map((item) => {
    const name = uniqName(taken, names?.get(item.row.id) ?? item.row.name, item.row.type === "FILE");
    taken.push(name);
    return { id: item.row.id, name };
  });
  const renamed = plan.filter((move, index) => move.name !== (names?.get(items[index]!.row.id) ?? items[index]!.row.name)).length;
  try {
    await withAccountWrite(owner, driver, async (tx, undo) => {
      // Where the target and the items are now, read under their folders' locks: a rename or move
      // above them since they were read must not send the disk renames to old paths.
      const intoChain = await lockedChainOf(tx, target.id);
      if (!intoChain) throw new ApiError("NOT_FOUND");
      // The target moved below one of the items since it was checked (folders moved into each
      // other at once): moving them now would make a loop.
      if (intoChain.some((row) => plan.some((move) => move.id === row.id))) throw new ApiError("CONFLICT", MOVE_CHANGED_MESSAGE);
      const into = { accountId: owner.id, segments: segmentsBelowRoot(intoChain) };
      const sources = await lockedLocationsForChange(tx, owner.id, plan.map((move) => move.id));
      if (sources.size !== plan.length) throw new ApiError("CONFLICT", MOVE_CHANGED_MESSAGE);
      // Every row in one statement; an item deleted meanwhile leaves the count short.
      const moved = await moveIntoFolder(tx, owner.id, target.id, plan);
      if (moved !== plan.length) throw new ApiError("CONFLICT", MOVE_CHANGED_MESSAGE);
      // Each item's folder before the move: the history of the folder it left shows it too.
      await recordActivity(
        tx,
        owner.id,
        "MOVE",
        plan.map(({ id, name }, index) => ({ nodeId: id, folderId: items[index]!.row.parentId, name, detail: target.name })),
      );
      for (const { id, name } of plan) {
        const from = sources.get(id)!;
        const to = { accountId: owner.id, segments: [...into.segments, name] };
        // Never over something that is on the disk only (DB and disk out of step): 409, nothing lost.
        await driver.renameNoReplace(from, to);
        undo.push("undo move", () => driver.renameNoReplace(to, from));
      }
    });
  } catch (caught) {
    // Something got one of the names in the target after they were read: nothing was moved.
    if (isUniqueViolation(caught)) throw new ApiError("CONFLICT", NAME_TAKEN_MESSAGE);
    throw caught;
  }
  return { done: items.length, renamed, targetName: target.name };
}

/**
 * A copied folder's cover choice: a chosen file becomes its copy (one outside the copied tree is
 * dropped). Folders without a choice send no cover columns, so a large copy stays one INSERT
 * under PostgreSQL's bind parameter limit.
 */
function copiedCover(coverMode: CoverMode | null, coverId: string | null, newIds: ReadonlyMap<string, string>): Pick<Prisma.NodeCreateManyInput, "coverMode" | "coverId"> {
  if (coverMode === null) return {};
  if (coverMode === "ICON") return { coverMode };
  const copied = coverId === null ? undefined : newIds.get(coverId);
  return copied ? { coverMode, coverId: copied } : {};
}

/**
 * What a copied tree holds on disk, by folder names below its top (parents before children).
 * Files flagged missing have nothing to copy; their copies keep the flag.
 */
function copyEntries(tree: readonly (TreeRow & { type: "FILE" | "FOLDER"; missing: boolean })[], topId: string): CopyEntry[] {
  return subtreePaths(tree, topId)
    .filter(({ row }) => !(row.type === "FILE" && row.missing))
    .map(({ row, segments }) => ({ segments, type: row.type === "FILE" ? "file" : "folder" }));
}

/**
 * Copies items with everything inside: new ids and links, zero
 * downloads, settings and tags kept. Bytes are copied on the volume (reflink when possible).
 *
 * The space is reserved like an upload's (account quota, the volume's reserve, the anonymous
 * total and uploads in progress), so copies started together cannot overrun them. Bytes are
 * copied into the volume's temp area first, outside any database transaction: a large copy
 * must not hold a database connection (or run past the transaction timeout and roll back
 * after the work). Only the renames into place and the new rows share one short transaction.
 * Staging copies the files of the rows read at the start, one by one (not the folder as it is on
 * disk later), so the new rows and the staged files always match; a file renamed or deleted
 * meanwhile stops the copy with 409 and nothing is left behind.
 */
export async function copyNodes(owner: NodeOwner, ids: string[], targetRef: string, { names }: TransferOptions = {}): Promise<TransferResult> {
  const target = await requireFolder(owner.id, targetRef);
  const targetChain = await ancestorChain(db(), target.id);
  const items = (await topLevel(owner.id, ids)).filter(({ row }) => !isInside(targetChain.map((ancestor) => ancestor.id), row.id));
  if (items.length === 0) throw new ApiError("BAD_REQUEST", "Can't copy there");
  await assertDepthFits(
    targetChain,
    items.map(({ row }) => row.id),
  );

  // Every selected tree in one walk.
  const byTop = await subtreeRowsOf(
    db(),
    items.map(({ row }) => row.id),
  );
  const trees = items.map(({ row }) => byTop.get(row.id) ?? []);
  await assertItemRoom(owner, trees.reduce((sum, tree) => sum + tree.length, 0));
  const bytes = trees.flat().reduce((sum, row) => sum + (row.type === "FILE" ? row.size : 0n), 0n);
  const driver = await driverForAccount(owner, "write");
  const volume = await requireVolume(owner.volumeId);
  const reservation = `copy-${randomUUID()}`;
  await reserveSpace(owner, reservation, Number(bytes), { id: volume.id, reservePct: volume.reservePct, driver });

  const staged: string[] = [];
  try {
    const copies = items.map((item) => ({ row: item.row, from: topLocation(owner.id, item) }));
    // Exactly the rows read above, not whatever the folder holds on disk now.
    for (const [index, { row, from }] of copies.entries()) staged.push(await driver.stageCopy(from, copyEntries(trees[index]!, row.id)));

    const taken = await listSiblingNames(db(), target.id);
    let renamed = 0;
    const now = new Date();
    const media: MediaCandidate[] = [];
    // A copy of a file still waiting for its virus scan gets a new id: the scan job of the
    // original never covers it, so it is queued again (and its thumbnails wait for the result).
    const unscanned: string[] = [];
    // Staging can take long: the account may have started moving to another volume meanwhile.
    await withAccountWrite(owner, driver, async (tx, undo) => {
      // The target's path, read under its folders' locks, and the sources still where they were
      // staged from: a rename above them during staging (and a new folder of the old name) would
      // otherwise have staged other files than the rows below describe.
      const into = await lockedLocationOf(tx, owner.id, target.id);
      if (!into) throw new ApiError("NOT_FOUND");
      const sources = await lockedLocationsForChange(tx, owner.id, copies.map(({ row }) => row.id));
      if (copies.some(({ row, from }) => !sameLocation(sources.get(row.id), from))) throw new ApiError("CONFLICT", CHANGED_MESSAGE);
      const placed = copies.map(({ row }, index) => {
        const wanted = names?.get(row.id) ?? row.name;
        const name = uniqName(taken, wanted, row.type === "FILE");
        taken.push(name);
        if (name !== wanted) renamed++;
        const tree = trees[index]!;
        const newIds = new Map(tree.map((source) => [source.id, newNodeId()]));
        // Not carried over: the copy's media are made again (thumbFailedAt), it has not been checked
        // yet (verifiedAt, corruptAt), and a column sent for every row counts against the bind
        // parameters of one INSERT (1,000 rows a statement).
        const rows = tree.map(({ coverMode, coverId, thumbFailedAt: _thumbFailedAt, verifiedAt: _verifiedAt, corruptAt: _corruptAt, ...source }) => {
          const id = newIds.get(source.id)!;
          const isTop = source.id === row.id;
          return {
            ...source,
            ...copiedCover(coverMode, coverId, newIds),
            id,
            parentId: isTop ? target.id : newIds.get(source.parentId!)!,
            name: isTop ? name : source.name,
            linkId: newLinkId(),
            downloads: 0,
            hasThumb: false,
            hasDerived: false,
            stripFailed: false,
            createdAt: now,
            updatedAt: now,
          } satisfies Prisma.NodeCreateManyInput;
        });
        return { rows, topId: newIds.get(row.id)!, name, source: row.name, to: { accountId: owner.id, segments: [...into.segments, name] } };
      });
      // The rows of every copy in one statement, then each copy into place on disk.
      await insertNodes(
        tx,
        placed.flatMap(({ rows }) => rows),
      );
      await recordActivity(
        tx,
        owner.id,
        "COPY",
        placed.map(({ topId, name, source }) => ({ nodeId: topId, folderId: target.id, name, detail: source })),
      );
      for (const [index, { rows, to }] of placed.entries()) {
        await driver.moveIntoPlace(staged[index]!, to);
        undo.push("remove copy", async () => {
          await driver.moveToTrash(to);
        });
        media.push(...rows);
        unscanned.push(...rows.filter((copy) => copy.type === "FILE" && copy.scanState === "PENDING").map((copy) => copy.id));
      }
    });
    // Assets are keyed by node id, so copies get their own (rebuilt by the worker).
    void queueMediaFor(media);
    void enqueueScan(unscanned);
    return { done: items.length, renamed, targetName: target.name };
  } catch (caught) {
    if (caught instanceof StorageEntryMissingError) throw new ApiError("CONFLICT", CHANGED_MESSAGE);
    if (isUniqueViolation(caught)) throw new ApiError("CONFLICT", NAME_TAKEN_MESSAGE);
    throw caught;
  } finally {
    // Copies that did not get into place (an error part-way) leave nothing in the temp area.
    for (const path of staged) await driver.discardStaged(path).catch((error: unknown) => logger.warn("staged copy not removed", { error }));
    await releaseSpace(reservation, owner.id, volume.id).catch((error: unknown) => logger.warn("copy reservation not released", { error }));
  }
}
