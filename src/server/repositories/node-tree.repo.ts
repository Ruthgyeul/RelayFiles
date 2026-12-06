import "server-only";
import { Prisma, type DbClient } from "../db/client";
import type { Node } from "../db/generated/client";

// Recursive queries over a folder tree (WITH RECURSIVE on Node.parentId).

export interface AncestorRow {
  id: string;
  name: string;
  visibility: "INHERIT" | "PRIVATE" | "PUBLIC";
}

/** The chain from the account root down to `nodeId` (inclusive). */
export async function ancestorChain(db: DbClient, nodeId: string): Promise<AncestorRow[]> {
  const rows = await db.$queryRaw<(AncestorRow & { depth: number })[]>`
    WITH RECURSIVE chain AS (
      SELECT id, "parentId", name, visibility, 0 AS depth FROM "Node" WHERE id = ${nodeId}
      UNION ALL
      SELECT n.id, n."parentId", n.name, n.visibility, c.depth + 1 FROM "Node" n JOIN chain c ON n.id = c."parentId"
    )
    SELECT id, name, visibility::text AS visibility, depth FROM chain ORDER BY depth DESC`;
  return rows.map(({ id, name, visibility }) => ({ id, name, visibility }));
}

/**
 * The chain of each node from the account root down to it (inclusive), as {@link ancestorChain}
 * gives one: a single walk for a whole selection. Nodes that do not exist are missing from the map.
 */
export async function ancestorChains(db: DbClient, nodeIds: readonly string[]): Promise<Map<string, AncestorRow[]>> {
  if (nodeIds.length === 0) return new Map();
  const rows = await db.$queryRaw<(AncestorRow & { start: string })[]>`
    WITH RECURSIVE chain AS (
      SELECT id AS start, id, "parentId", name, visibility, 0 AS depth FROM "Node" WHERE id = ANY(${[...new Set(nodeIds)]})
      UNION ALL
      SELECT c.start, n.id, n."parentId", n.name, n.visibility, c.depth + 1 FROM "Node" n JOIN chain c ON n.id = c."parentId"
    )
    SELECT start, id, name, visibility::text AS visibility FROM chain ORDER BY start, depth DESC`;
  const chains = new Map<string, AncestorRow[]>();
  for (const { start, id, name, visibility } of rows) {
    const chain = chains.get(start);
    if (chain) chain.push({ id, name, visibility });
    else chains.set(start, [{ id, name, visibility }]);
  }
  return chains;
}

/** Total file bytes and file count below each folder (recursive). */
export async function folderSizes(db: DbClient, folderIds: string[]): Promise<Map<string, { size: bigint; files: number }>> {
  if (folderIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; size: bigint; files: bigint }[]>`
    WITH RECURSIVE sub AS (
      SELECT id AS top, id FROM "Node" WHERE id = ANY(${folderIds})
      UNION ALL
      SELECT s.top, n.id FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT s.top AS id, COALESCE(SUM(n.size), 0)::bigint AS size, COUNT(n.id)::bigint AS files
    FROM sub s JOIN "Node" n ON n.id = s.id AND n.type = 'FILE'
    GROUP BY s.top`;
  return new Map(rows.map((row) => [row.id, { size: BigInt(row.size), files: Number(row.files) }]));
}

/** What one item directly inside a folder holds (a file: itself). */
export interface ChildStats {
  /** File bytes in it at any depth (a file: its size). */
  size: bigint;
  /** Files in it at any depth (a file: 1). */
  files: number;
  /** Items directly inside it (a file: 0). */
  items: number;
}

/**
 * {@link ChildStats} of every item directly inside a folder, from one walk of the folder's tree
 * grouped by the item each node is under (not one walk per child folder). `open` is a condition
 * on "Node" n that limits the walk: nodes that fail it are neither entered nor counted.
 */
export async function childStats(db: DbClient, folderId: string, open: Prisma.Sql = Prisma.sql`TRUE`): Promise<Map<string, ChildStats>> {
  const rows = await db.$queryRaw<{ id: string; size: bigint; files: bigint; items: bigint }[]>`
    WITH RECURSIVE sub AS (
      SELECT n.id AS top, n.id, n.type, n.size, 0 AS depth FROM "Node" n WHERE n."parentId" = ${folderId} AND ${open}
      UNION ALL
      SELECT s.top, n.id, n.type, n.size, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
      WHERE s.type = 'FOLDER' AND ${open}
    )
    SELECT top AS id, COALESCE(SUM(size) FILTER (WHERE type = 'FILE'), 0)::bigint AS size,
           COUNT(*) FILTER (WHERE type = 'FILE')::bigint AS files, COUNT(*) FILTER (WHERE depth = 1)::bigint AS items
    FROM sub GROUP BY top`;
  return new Map(rows.map((row) => [row.id, { size: BigInt(row.size), files: Number(row.files), items: Number(row.items) }]));
}

/**
 * {@link ChildStats} of the given items themselves (a collection's top level): one walk below
 * all of them. `open` limits the walk below them as in {@link childStats}; the items themselves
 * are always counted.
 */
export async function itemStats(db: DbClient, ids: readonly string[], open: Prisma.Sql = Prisma.sql`TRUE`): Promise<Map<string, ChildStats>> {
  if (ids.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; size: bigint; files: bigint; items: bigint }[]>`
    WITH RECURSIVE sub AS (
      SELECT n.id AS top, n.id, n.type, n.size, 0 AS depth FROM "Node" n WHERE n.id = ANY(${[...new Set(ids)]}::text[])
      UNION ALL
      SELECT s.top, n.id, n.type, n.size, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
      WHERE s.type = 'FOLDER' AND ${open}
    )
    SELECT top AS id, COALESCE(SUM(size) FILTER (WHERE type = 'FILE'), 0)::bigint AS size,
           COUNT(*) FILTER (WHERE type = 'FILE')::bigint AS files, COUNT(*) FILTER (WHERE depth = 1)::bigint AS items
    FROM sub GROUP BY top`;
  return new Map(rows.map((row) => [row.id, { size: BigInt(row.size), files: Number(row.files), items: Number(row.items) }]));
}

/** Usable cover files: as in the timeline, no file missing on the disk, no row a replaced file stepped aside as ("/" in the name), no visitor upload not yet found clean. */
const USABLE_COVER = Prisma.sql`n.type = 'FILE' AND n.kind IN ('IMAGE', 'VIDEO') AND n."hasThumb"
  AND NOT n.missing AND strpos(n.name, '/') = 0 AND n."scanState" NOT IN ('PENDING', 'FAILED')`;

/**
 * The cover of each folder that `start` (a condition on "Node" n) selects: a photo or video with a
 * thumbnail at most `maxDepth` levels below it (1 = directly inside). A folder set to ICON has
 * none; one set to FILE gets its chosen file while the walk still reaches it as usable, else
 * the first one uploaded, as folders without a choice (then the id, stable). `open` limits the walk below
 * the folders as in {@link childStats}. Folders without a cover are missing from the map.
 */
async function coversWhere(db: DbClient, start: Prisma.Sql, maxDepth: number, open: Prisma.Sql): Promise<Map<string, string>> {
  const rows = await db.$queryRaw<{ id: string; cover: string }[]>`
    WITH RECURSIVE sub AS (
      SELECT n.id AS top, n.id, n.type, 0 AS depth FROM "Node" n WHERE ${start} AND n.type = 'FOLDER' AND n."coverMode" IS DISTINCT FROM 'ICON'
      UNION ALL
      SELECT s.top, n.id, n.type, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
      WHERE s.type = 'FOLDER' AND s.depth < ${maxDepth} AND ${open}
    )
    SELECT DISTINCT ON (s.top) s.top AS id, n.id AS cover
    FROM sub s JOIN "Node" n ON n.id = s.id JOIN "Node" f ON f.id = s.top
    WHERE ${USABLE_COVER}
    ORDER BY s.top, (f."coverMode" = 'FILE' AND f."coverId" = n.id) IS TRUE DESC, n."createdAt", n.id`;
  return new Map(rows.map((row) => [row.id, row.cover]));
}

/** {@link coversWhere} for the folders directly inside `folderId` that pass `open` (a folder listing). */
export function childFolderCovers(db: DbClient, folderId: string, maxDepth: number, open: Prisma.Sql = Prisma.sql`TRUE`): Promise<Map<string, string>> {
  return coversWhere(db, Prisma.sql`n."parentId" = ${folderId} AND ${open}`, maxDepth, open);
}

/** {@link coversWhere} for the given folders themselves, from anywhere (search hits, Favorites, a collection's items). */
export async function folderCovers(db: DbClient, folderIds: readonly string[], maxDepth: number, open: Prisma.Sql = Prisma.sql`TRUE`): Promise<Map<string, string>> {
  if (folderIds.length === 0) return new Map();
  return coversWhere(db, Prisma.sql`n.id = ANY(${[...new Set(folderIds)]}::text[])`, maxDepth, open);
}

/** Files and folders anywhere below a folder. */
export async function descendantCounts(db: DbClient, folderId: string): Promise<{ files: number; folders: number }> {
  const [row] = await db.$queryRaw<{ files: bigint; folders: bigint }[]>`
    WITH RECURSIVE sub AS (
      SELECT id, type FROM "Node" WHERE "parentId" = ${folderId}
      UNION ALL
      SELECT n.id, n.type FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT COUNT(*) FILTER (WHERE type = 'FILE') AS files, COUNT(*) FILTER (WHERE type = 'FOLDER') AS folders FROM sub`;
  return { files: Number(row?.files ?? 0), folders: Number(row?.folders ?? 0) };
}

/**
 * Full rows of each item and everything below it, parents before children (for copying and
 * zipping a selection): one walk for all items and one read of their rows, whatever their number.
 */
export async function subtreeRowsOf(db: DbClient, topIds: readonly string[]): Promise<Map<string, Node[]>> {
  if (topIds.length === 0) return new Map();
  const walk = await db.$queryRaw<{ top: string; id: string }[]>`
    WITH RECURSIVE sub AS (
      SELECT id AS top, id, 0 AS depth FROM "Node" WHERE id = ANY(${[...new Set(topIds)]})
      UNION ALL
      SELECT s.top, n.id, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT top, id FROM sub ORDER BY top, depth`;
  const rows = new Map((await db.node.findMany({ where: { id: { in: walk.map((entry) => entry.id) } } })).map((row) => [row.id, row]));
  const trees = new Map<string, Node[]>();
  for (const { top, id } of walk) {
    const row = rows.get(id);
    // Deleted between the walk and the read.
    if (!row) continue;
    const tree = trees.get(top);
    if (tree) tree.push(row);
    else trees.set(top, [row]);
  }
  return trees;
}

/** How many levels lie below the deepest of these items (0: files or empty folders only). */
export async function subtreeHeight(db: DbClient, topIds: readonly string[]): Promise<number> {
  if (topIds.length === 0) return 0;
  const [row] = await db.$queryRaw<{ height: number | null }[]>`
    WITH RECURSIVE sub AS (
      SELECT id, 0 AS depth FROM "Node" WHERE id = ANY(${[...new Set(topIds)]})
      UNION ALL
      SELECT n.id, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT MAX(depth)::int AS height FROM sub`;
  return row?.height ?? 0;
}

/** "Apply to all subfolders and files": everything inside follows the folder again. */
export async function inheritVisibilityBelow(db: DbClient, folderId: string): Promise<void> {
  // One statement for the whole tree; rows that inherit already are left as they are.
  await db.$executeRaw`
    WITH RECURSIVE sub AS (
      SELECT id FROM "Node" WHERE "parentId" = ${folderId}
      UNION ALL
      SELECT n.id FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    UPDATE "Node" SET visibility = 'INHERIT', "updatedAt" = now() AT TIME ZONE 'UTC'
    WHERE id IN (SELECT id FROM sub) AND visibility <> 'INHERIT'`;
}

/** Every node below a folder with its path relative to it ("Photos/a.jpg"). */
export async function relativePaths(db: DbClient, folderId: string): Promise<Map<string, { id: string; type: "FILE" | "FOLDER" }>> {
  const rows = await db.$queryRaw<{ id: string; path: string; type: "FILE" | "FOLDER" }[]>`
    WITH RECURSIVE sub AS (
      SELECT id, name::text AS path, type FROM "Node" WHERE "parentId" = ${folderId}
      UNION ALL
      SELECT n.id, s.path || '/' || n.name, n.type FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT id, path, type::text AS type FROM sub`;
  return new Map(rows.map((row) => [row.path, { id: row.id, type: row.type }]));
}

/**
 * Which of `rels` (paths below `folderId`, "a/b/c.txt") are files already. Walks only those
 * paths, one name per level through the (parentId, name) index, so the cost follows the batch,
 * not the size of the folder's tree.
 */
export async function existingFilePaths(db: DbClient, folderId: string, rels: readonly string[]): Promise<Set<string>> {
  if (rels.length === 0) return new Set();
  const rows = await db.$queryRaw<{ rel: string }[]>`
    WITH RECURSIVE wanted AS (
      SELECT rel, string_to_array(rel, '/') AS names FROM unnest(${[...new Set(rels)]}::text[]) AS rel
    ), walk AS (
      SELECT w.rel, w.names, 1 AS depth, n.id, n.type FROM wanted w JOIN "Node" n ON n."parentId" = ${folderId} AND n.name = w.names[1]
      UNION ALL
      SELECT w.rel, w.names, w.depth + 1, n.id, n.type FROM walk w JOIN "Node" n ON n."parentId" = w.id AND n.name = w.names[w.depth + 1]
      WHERE w.depth < cardinality(w.names)
    )
    SELECT rel FROM walk WHERE depth = cardinality(names) AND type = 'FILE'`;
  return new Set(rows.map((row) => row.rel));
}

/** Every item below a folder with its path, size and "missing" flag (npm run storage:fsck). */
export function treeEntries(db: DbClient, folderId: string) {
  return db.$queryRaw<{ id: string; path: string; type: "FILE" | "FOLDER"; size: bigint; missing: boolean }[]>`
    WITH RECURSIVE sub AS (
      SELECT id, name::text AS path FROM "Node" WHERE "parentId" = ${folderId}
      UNION ALL
      SELECT n.id, s.path || '/' || n.name FROM "Node" n JOIN sub s ON n."parentId" = s.id
    )
    SELECT n.id, sub.path, n.type::text AS type, n.size, n.missing FROM sub JOIN "Node" n ON n.id = sub.id`;
}

/** A folder and every folder below it, with paths relative to it ("" for the folder itself). */
export function folderPathsBelow(db: DbClient, folderId: string) {
  return db.$queryRaw<{ id: string; path: string }[]>`
    WITH RECURSIVE sub AS (
      SELECT id, ''::text AS path FROM "Node" WHERE id = ${folderId} AND type = 'FOLDER'
      UNION ALL
      SELECT n.id, CASE WHEN s.path = '' THEN n.name::text ELSE s.path || '/' || n.name END FROM "Node" n JOIN sub s ON n."parentId" = s.id WHERE n.type = 'FOLDER'
    )
    SELECT id, path FROM sub`;
}

/**
 * Locks items and everything below them FOR UPDATE inside a transaction and returns those rows,
 * so a delete counts exactly the files it removes: nothing can be added below a locked folder
 * (the foreign key check waits), moved out or renamed until the transaction ends. The tree is
 * read again after each lock until no new row appears; null when it kept changing for `attempts`.
 * Rows are locked from the top down, the order {@link lockAncestorChain} uses too.
 */
export async function lockSubtrees(tx: DbClient, topIds: readonly string[], attempts: number): Promise<{ id: string; type: "FILE" | "FOLDER"; size: bigint }[] | null> {
  const locked = new Set<string>();
  for (let attempt = 0; attempt < attempts; attempt++) {
    const rows = await tx.$queryRaw<{ id: string; type: "FILE" | "FOLDER"; size: bigint }[]>`
      WITH RECURSIVE sub AS (
        SELECT id, 0 AS depth FROM "Node" WHERE id = ANY(${[...topIds]})
        UNION ALL
        SELECT n.id, s.depth + 1 FROM "Node" n JOIN sub s ON n."parentId" = s.id
      )
      SELECT n.id, n.type::text AS type, n.size FROM "Node" n JOIN (SELECT id, depth FROM sub) d ON d.id = n.id
      ORDER BY d.depth, n.id
      FOR UPDATE OF n`;
    if (rows.length === locked.size && rows.every((row) => locked.has(row.id))) return rows;
    for (const row of rows) locked.add(row.id);
  }
  return null;
}

/** {@link lockAncestorChain}'s answer for a node whose chain kept changing (not a node that is gone). */
export const CHAIN_CHANGING = "changing";

/**
 * Locks a node and its ancestors FOR SHARE inside a transaction and returns the chain from the
 * account root down (as {@link ancestorChain}), or null when the node is gone. Until the transaction ends nothing on the chain can be renamed, moved
 * or deleted, so a path built from it stays valid (an upload deduplicated against this file links
 * to it inside the transaction). {@link CHAIN_CHANGING} when the node is there but its chain
 * changed under every one of the `attempts` (moves above it kept committing).
 */
export async function lockAncestorChain(tx: DbClient, nodeId: string, attempts: number): Promise<AncestorRow[] | null | typeof CHAIN_CHANGING> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const chain = await ancestorChain(tx, nodeId);
    if (chain.length === 0) return null;
    const ids = chain.map((row) => row.id);
    // From the root down, like lockSubtrees, so a delete and this lock never wait on each other in a cycle.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Node" WHERE id = ANY(${ids}) ORDER BY array_position(${ids}::text[], id) FOR SHARE`;
    if (locked.length !== ids.length) continue;
    // Read again under the locks: a rename or move that committed before them changed the chain.
    const again = await ancestorChain(tx, nodeId);
    if (again.length === chain.length && again.every((row, index) => row.id === chain[index]!.id && row.name === chain[index]!.name)) return again;
  }
  return CHAIN_CHANGING;
}

/**
 * Locks nodes for a change in place (rename, move, delete) inside a transaction: the folders
 * above each one FOR SHARE, then the nodes themselves FOR UPDATE, from the root down like
 * {@link lockAncestorChain} and {@link lockSubtrees}. Returns each node's chain read under those
 * locks (as {@link ancestorChains}), so a path built from it stays right for disk operations in
 * the same transaction; nodes gone are missing from the map. None of the nodes may be inside
 * another one. Null when the nodes kept moving for `attempts`.
 */
export async function lockNodesForChange(tx: DbClient, nodeIds: readonly string[], attempts: number): Promise<Map<string, AncestorRow[]> | null> {
  const ids = [...new Set(nodeIds)];
  if (ids.length === 0) return new Map();
  for (let attempt = 0; attempt < attempts; attempt++) {
    const before = await tx.$queryRaw<{ id: string; parentId: string | null }[]>`SELECT id, "parentId" FROM "Node" WHERE id = ANY(${ids})`;
    const parents = [...new Set(before.flatMap((row) => (row.parentId ? [row.parentId] : [])))];
    const lockedParents = new Set<string>();
    for (const parentId of parents) {
      const chain = await lockAncestorChain(tx, parentId, attempts);
      if (chain === CHAIN_CHANGING) return null;
      if (chain) lockedParents.add(parentId);
    }
    const locked = await tx.$queryRaw<{ id: string; parentId: string | null }[]>`
      SELECT id, "parentId" FROM "Node" WHERE id = ANY(${ids}) ORDER BY id FOR UPDATE`;
    // A node moved before its own lock: its new folders are not locked yet, so start again.
    if (locked.some((row) => row.parentId !== null && !lockedParents.has(row.parentId))) continue;
    return ancestorChains(tx, locked.map((row) => row.id));
  }
  return null;
}
