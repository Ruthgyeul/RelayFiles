import "server-only";
import { FOLDER_COVER, MS, SEARCH, STORAGE } from "@/config/policy";
import type { CreatedFolder, FolderNode, FolderView, NodeItem, NodeProperties, TaggedItem } from "@/contracts/nodes";
import { newLinkId, newNodeId } from "@/domain/ids";
import { nameError, uniqName } from "@/domain/names";
import { parseSearchQuery, rankByName } from "@/domain/search";
import { busyBadge, type Busy } from "@/domain/share";
import { effectiveVisibility, segmentsBelowRoot } from "@/domain/tree";
import type { AccountRow } from "../repositories/account.repo";
import { db } from "../db/client";
import { isUniqueViolation } from "../db/errors";
import { ApiError } from "../http/api-error";
import { countFavorites, favoriteFoldersOf } from "../repositories/favorite.repo";
import { childCounts, countFiles, createFolderNode, findByTags, listChildren, listFolders, listSiblingNames, recentFiles, searchNodes, NO_FILTER, type NodeRow } from "../repositories/node.repo";
import { tagUsage } from "../repositories/node-usage.repo";
import { ancestorChain, ancestorChains, childStats, childFolderCovers, descendantCounts, folderCovers, folderSizes, type AncestorRow, type ChildStats } from "../repositories/node-tree.repo";
import { busyLevels } from "../share/busy";
import { withStorageTransaction } from "../storage/storage-transaction";
import { assertItemRoom } from "./item-limit.service";
import { requireFolder, requireNode } from "./node-access";
import { toNodeItem, VISIBILITY } from "./node-dto";
import { driverForAccount, lockAccountForWrite } from "./volume.service";


/** What a list needs besides the rows: busy levels and which rows are in Favorites. */
interface ListContext {
  busy: ReadonlyMap<string, Busy>;
  favorites: ReadonlyMap<string, string | null>;
  now: number;
}

async function listContext(rows: NodeRow[]): Promise<ListContext> {
  const now = Date.now();
  const [busy, favorites] = await Promise.all([busyLevels(rows, now), favoriteFoldersOf(db(), rows.map((row) => row.id))]);
  return { busy, favorites, now };
}

/** A listed row with its folder stats (bytes, files and items inside), busy badge and favorite mark. */
function listedItem(row: NodeRow, stats: ChildStats | undefined, { busy, favorites, now }: ListContext): NodeItem {
  const item = row.type === "FOLDER" ? toNodeItem(row, { size: stats?.size ?? 0n, fileCount: stats?.files ?? 0, itemCount: stats?.items ?? 0 }) : toNodeItem(row);
  const level = busy.get(row.id);
  return { ...item, ...(level ? { busy: busyBadge(level, now, "app") } : {}), ...(favorites.has(row.id) ? { favorite: true as const } : {}) };
}

/** A listed folder with the photo or video that stands for it in grid view, if it has one. */
function withCover(item: NodeItem, cover: string | undefined): NodeItem {
  return cover ? { ...item, cover } : item;
}

/** Adds folder sizes, child counts and covers to rows from anywhere in the account (search hits, one item). */
async function withFolderStats(rows: NodeRow[]): Promise<NodeItem[]> {
  const folderIds = rows.filter((row) => row.type === "FOLDER").map((row) => row.id);
  const [counts, sizes, covers, context] = await Promise.all([childCounts(db(), folderIds), folderSizes(db(), folderIds), folderCovers(db(), folderIds, FOLDER_COVER.maxDepth), listContext(rows)]);
  return rows.map((row) => {
    const size = sizes.get(row.id);
    return withCover(listedItem(row, { size: size?.size ?? 0n, files: size?.files ?? 0, items: counts.get(row.id) ?? 0 }, context), covers.get(row.id));
  });
}

/**
 * A folder with its path and children. The sizes of the folder and of every child folder come
 * from one walk of the folder's tree grouped by child (`childStats`); the folder's own numbers
 * are the sums over its children.
 */
export async function getFolderView(accountId: string, ref: string): Promise<FolderView> {
  const folder = await requireFolder(accountId, ref);
  const isRoot = folder.parentId === null;
  const [chain, children, stats, covers, favoriteCount, fileCount] = await Promise.all([
    ancestorChain(db(), folder.id),
    listChildren(db(), folder.id),
    childStats(db(), folder.id),
    childFolderCovers(db(), folder.id, FOLDER_COVER.maxDepth),
    isRoot ? countFavorites(db(), accountId) : Promise.resolve(null),
    isRoot ? countFiles(db(), accountId, NO_FILTER) : Promise.resolve(null),
  ]);
  const context = await listContext([folder, ...children]);
  const inside = [...stats.values()];
  const total: ChildStats = { size: inside.reduce((sum, child) => sum + child.size, 0n), files: inside.reduce((sum, child) => sum + child.files, 0), items: children.length };
  return {
    folder: listedItem(folder, total, context),
    isRoot,
    path: chain.map(({ id, name }) => ({ id, name })),
    effectiveVisibility: effectiveVisibility(chain.map((row) => VISIBILITY[row.visibility]).reverse()),
    parentVisibility: effectiveVisibility(chain.slice(0, -1).map((row) => VISIBILITY[row.visibility]).reverse()),
    children: children.map((row) => withCover(listedItem(row, stats.get(row.id), context), covers.get(row.id))),
    ...(favoriteCount !== null ? { favoriteCount } : {}),
    ...(fileCount !== null ? { allFileCount: fileCount } : {}),
  };
}

/** Everything the Properties dialog shows about one item. */
export async function getProperties(accountId: string, nodeId: string): Promise<NodeProperties> {
  const row = await requireNode(accountId, nodeId);
  const folder = row.type === "FOLDER";
  const [chain, [item], contains] = await Promise.all([ancestorChain(db(), row.id), withFolderStats([row]), folder ? descendantCounts(db(), row.id) : Promise.resolve(null)]);
  return {
    item: item!,
    isRoot: row.parentId === null,
    location: chain.slice(0, -1).map((ancestor) => ancestor.name),
    effectiveVisibility: effectiveVisibility(chain.map((ancestor) => VISIBILITY[ancestor.visibility]).reverse()),
    contains,
  };
}

/** The folder chains (root first) of the parents of `rows`, from one walk up the tree. */
export function parentChains(rows: readonly Pick<NodeRow, "parentId">[]): Promise<Map<string, AncestorRow[]>> {
  return ancestorChains(
    db(),
    rows.flatMap((row) => (row.parentId ? [row.parentId] : [])),
  );
}

/**
 * Adds the folder path ("root / Videos / 2024") and its visibility to each hit, keeping the order. Only the folders
 * above the hits are read (`chains`, when the caller already has them from {@link parentChains}).
 */
export async function withPaths(rows: NodeRow[], chains?: Map<string, AncestorRow[]>): Promise<TaggedItem[]> {
  const [parents, items] = await Promise.all([chains ?? parentChains(rows), withFolderStats(rows)]);
  return items.map((item, index) => {
    const parentId = rows[index]!.parentId;
    const chain = (parentId && parents.get(parentId)) || [];
    return {
      ...item,
      parentPath: chain.map((folder) => folder.name).join(" / "),
      parentId: parentId ?? "root",
      parentIsRoot: chain.length === 1,
      parentVisibility: effectiveVisibility(chain.map((folder) => VISIBILITY[folder.visibility]).reverse()),
    };
  });
}

/** Items anywhere in the account that carry every tag, with their folder path. */
export async function searchByTags(accountId: string, tags: string[]): Promise<TaggedItem[]> {
  return withPaths(await findByTags(db(), accountId, tags, SEARCH.tagResultLimit));
}

/**
 * Global search (Ctrl/⌘ K): recent files for an empty query, otherwise items matching every
 * part of it (domain/search.ts), best name matches first.
 */
export async function searchItems(accountId: string, raw: string, now = new Date()): Promise<TaggedItem[]> {
  const query = parseSearchQuery(raw);
  if (query.mode === "recent") return withPaths(await recentFiles(db(), accountId, SEARCH.recentItems));
  const daysAgo = (days: number | null) => (days === null ? null : new Date(now.getTime() - days * MS.day));
  const search = { text: query.text, tags: query.tags, kinds: query.kinds, newerThan: daysAgo(query.newerThanDays), olderThan: daysAgo(query.olderThanDays) };
  const rows = await searchNodes(db(), accountId, search, query.text ? SEARCH.nameCandidates : SEARCH.tagResultLimit);
  const ranked = rankByName(
    rows.map((row) => ({ row, name: row.name, type: row.type === "FOLDER" ? ("folder" as const) : ("file" as const) })),
    query.text,
  ).slice(0, SEARCH.maxResults);
  return withPaths(ranked.map(({ row }) => row));
}

/**
 * Creates a folder in the database and on the volume together. A taken name gets the next
 * free "Name (2)" variant like the design; the caller is told so it can say so.
 */
export async function createFolder(account: Pick<AccountRow, "id" | "volumeId" | "isAdmin">, parentRef: string, requested: string): Promise<CreatedFolder> {
  const wanted = requested.trim() || "New folder";
  const error = nameError(wanted);
  if (error) throw new ApiError("BAD_REQUEST", error, { fields: { name: error } });
  await assertItemRoom(account, 1);

  const parent = await requireFolder(account.id, parentRef);
  const chain = await ancestorChain(db(), parent.id);
  if (chain.length >= STORAGE.maxFolderDepth) throw new ApiError("BAD_REQUEST", `Folders can be nested at most ${STORAGE.maxFolderDepth} levels deep.`);
  const driver = await driverForAccount(account, "write");
  // The account root maps to users/<accountId>/, so its own name is not part of the path.
  const parentSegments = segmentsBelowRoot(chain);

  for (let attempt = 0; ; attempt++) {
    const name = uniqName(await listSiblingNames(db(), parent.id), wanted, false);
    try {
      const row = await withStorageTransaction(db(), async (tx, undo) => {
        await lockAccountForWrite(tx, account.id, driver.volumeId);
        const created = await createFolderNode(tx, { id: newNodeId(), accountId: account.id, parentId: parent.id, name, linkId: newLinkId() });
        const location = { accountId: account.id, segments: [...parentSegments, name] };
        await driver.createFolder(location);
        undo.push("remove new folder", async () => {
          await driver.moveToTrash(location);
        });
        return created;
      });
      return { folder: toNodeItem(row, { size: 0n, itemCount: 0 }), requestedName: wanted, renamed: name !== wanted };
    } catch (caught) {
      // Another request took the name in between: pick the next free one.
      if (isUniqueViolation(caught) && attempt < 2) continue;
      throw caught;
    }
  }
}

/** Tags in use with counts (tag dialog suggestions). */
export function tagSuggestions(accountId: string) {
  return tagUsage(db(), accountId, SEARCH.tagSuggestions);
}

/** Every folder of an account (id, name, parent) for the move/copy picker. */
export async function folderTree(accountId: string): Promise<FolderNode[]> {
  const folders = await listFolders(db(), accountId);
  return folders.map(({ id, name, parentId }) => ({ id, name, parentId }));
}
