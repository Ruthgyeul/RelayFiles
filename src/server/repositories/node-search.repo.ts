import "server-only";
import type { SearchKind } from "@/domain/search";
import type { DbClient, Prisma } from "../db/client";
import { NODE_SELECT } from "./node.repo";

/** Searches and filtered file lists over an account's nodes (global search, All files, Photos). */

/** Nodes carrying every tag, anywhere in the account (the root never has tags). */
export function findByTags(db: DbClient, accountId: string, tags: string[], limit: number) {
  return db.node.findMany({ where: { accountId, parentId: { not: null }, tags: { hasEvery: tags } }, select: NODE_SELECT, take: limit });
}

/** What a global search asks for (domain/search.ts), with its ages as dates. */
export interface NodeSearch {
  text: string;
  tags: string[];
  /** "folder" or file kinds; empty: any. */
  kinds: SearchKind[];
  /** Date modified (date added without one) on or after this. */
  newerThan: Date | null;
  /** Date modified (date added without one) before this. */
  olderThan: Date | null;
}

const KIND_TO_DB = { video: "VIDEO", audio: "AUDIO", image: "IMAGE", other: "OTHER" } as const;

/** The date-modified rule of a search: modifiedAt, or createdAt where a row has none (folders). */
function modifiedWhere(op: "gte" | "lt", at: Date) {
  return { OR: [{ modifiedAt: { [op]: at } }, { modifiedAt: null, createdAt: { [op]: at } }] };
}

/** Items (not the root) matching every part of a search; the name part uses the trigram index. */
export function searchNodes(db: DbClient, accountId: string, search: NodeSearch, limit: number) {
  const fileKinds = search.kinds.flatMap((kind) => (kind === "folder" ? [] : [KIND_TO_DB[kind]]));
  const and = [
    ...(search.kinds.length ? [{ OR: [...(search.kinds.includes("folder") ? [{ type: "FOLDER" as const }] : []), ...(fileKinds.length ? [{ type: "FILE" as const, kind: { in: fileKinds } }] : [])] }] : []),
    ...(search.newerThan ? [modifiedWhere("gte", search.newerThan)] : []),
    ...(search.olderThan ? [modifiedWhere("lt", search.olderThan)] : []),
  ];
  return db.node.findMany({
    where: {
      accountId,
      parentId: { not: null },
      ...(search.text ? { name: { contains: search.text, mode: "insensitive" as const } } : {}),
      ...(search.tags.length ? { tags: { hasEvery: search.tags } } : {}),
      ...(and.length ? { AND: and } : {}),
    },
    select: NODE_SELECT,
    take: limit,
  });
}

/** What "All Files" lists: files only, by name text, every tag, file kinds (empty: any) and date modified. */
export type FilesFilter = Omit<NodeSearch, "kinds"> & { kinds: Exclude<SearchKind, "folder">[] };

function filesWhere(accountId: string, filter: FilesFilter): Prisma.NodeWhereInput {
  return {
    accountId,
    type: "FILE",
    missing: false,
    // A replaced file's earlier version steps aside under a name with "/" until it is kept as a version.
    NOT: { name: { contains: "/" } },
    ...(filter.text ? { name: { contains: filter.text, mode: "insensitive" as const } } : {}),
    ...(filter.tags.length ? { tags: { hasEvery: filter.tags } } : {}),
    ...(filter.kinds.length ? { kind: { in: filter.kinds.map((kind) => KIND_TO_DB[kind]) } } : {}),
    AND: [...(filter.newerThan ? [modifiedWhere("gte", filter.newerThan)] : []), ...(filter.olderThan ? [modifiedWhere("lt", filter.olderThan)] : [])],
  };
}

/**
 * One page of an account's files ("All Files"), ordered by `column` then id, starting after
 * `after` (keyset paging: a page costs the same however far down it is).
 */
export function filesPage(
  db: DbClient,
  accountId: string,
  filter: FilesFilter,
  order: { column: "createdAt" | "name" | "size"; desc: boolean },
  after: { value: Date | string | bigint; id: string } | null,
  limit: number,
) {
  const { column, desc } = order;
  const beyond = desc ? "lt" : "gt";
  const keyset: Prisma.NodeWhereInput | null = after ? { OR: [{ [column]: { [beyond]: after.value } }, { [column]: after.value, id: { [beyond]: after.id } }] } : null;
  const where = filesWhere(accountId, filter);
  const dir = desc ? ("desc" as const) : ("asc" as const);
  return db.node.findMany({
    where: keyset ? { ...where, AND: [...(where.AND as Prisma.NodeWhereInput[]), keyset] } : where,
    orderBy: [{ [column]: dir }, { id: dir }],
    select: NODE_SELECT,
    take: limit,
  });
}

/** Files {@link filesPage} would list, per kind (the type filter's counts). */
export async function countFilesByKind(db: DbClient, accountId: string, filter: FilesFilter): Promise<Record<Exclude<SearchKind, "folder">, number>> {
  const rows = await db.node.groupBy({ by: ["kind"], where: filesWhere(accountId, filter), _count: { _all: true } });
  const count = (kind: keyof typeof KIND_TO_DB) => rows.find((row) => row.kind === KIND_TO_DB[kind])?._count._all ?? 0;
  return { video: count("video"), audio: count("audio"), image: count("image"), other: count("other") };
}

/** No filter: every file. */
export const NO_FILTER: FilesFilter = { text: "", tags: [], kinds: [], newerThan: null, olderThan: null };

/** Files {@link filesPage} would list in all. */
export function countFiles(db: DbClient, accountId: string, filter: FilesFilter): Promise<number> {
  return db.node.count({ where: filesWhere(accountId, filter) });
}

/** The newest files of an account. */
export function recentFiles(db: DbClient, accountId: string, limit: number) {
  return db.node.findMany({ where: { accountId, type: "FILE" }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: NODE_SELECT, take: limit });
}
