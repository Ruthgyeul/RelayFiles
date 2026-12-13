import "server-only";
import { FILE_ACTIVITY, MS } from "@/config/policy";
import type { FileActivityDto, FileActivityPage } from "@/contracts/nodes";
import { currentActor } from "../activity/actor";
import { db, type DbClient } from "../db/client";
import type { FileActivityAction, FileActivityActor } from "../db/generated/client";
import { addFileActivities, listFileActivityBelow, purgeFileActivity } from "../repositories/file-activity.repo";
import { requireNode, type NodeOwner } from "./node/access";

/** What one item went through, as the service that did it knows it. */
export interface ActivityEntry {
  nodeId: string;
  /** The folder it was in when it happened (null for the account's root). */
  folderId: string | null;
  name: string;
  detail?: string | null;
}

/**
 * Records entries in the caller's transaction, so the history never shows something that was
 * rolled back nor misses something that happened. The actor is the current request's
 * ({@link currentActor}) unless one is given.
 */
export async function recordActivity(tx: DbClient, accountId: string, action: FileActivityAction, entries: readonly ActivityEntry[], actor: FileActivityActor = currentActor()): Promise<void> {
  await addFileActivities(
    tx,
    entries.map((entry) => ({ accountId, action, actor, ...entry })),
  );
}

const ACTION_TO_DTO: Record<FileActivityAction, FileActivityDto["action"]> = {
  UPLOAD: "upload",
  REPLACE: "replace",
  RENAME: "rename",
  MOVE: "move",
  COPY: "copy",
  DELETE: "delete",
  RESTORE: "restore",
  VERSION_RESTORE: "version-restore",
  VISIBILITY: "visibility",
  LINK_RESET: "link-reset",
};

/** One page of an item's history, newest first; another account's item is 404. */
export async function fileActivityPage(owner: NodeOwner, nodeId: string, before?: string): Promise<FileActivityPage> {
  const row = await requireNode(owner.id, nodeId);
  const limit = FILE_ACTIVITY.pageSize;
  const rows = await listFileActivityBelow(db(), owner.id, row.id, { limit, before: before === undefined ? undefined : BigInt(before) });
  const entries: FileActivityDto[] = rows.map((entry) => ({
    id: entry.id.toString(),
    action: ACTION_TO_DTO[entry.action],
    actor: entry.actor.toLowerCase() as FileActivityDto["actor"],
    name: entry.name,
    self: entry.nodeId === row.id,
    detail: entry.detail,
    at: entry.at.toISOString(),
  }));
  return { entries, nextCursor: rows.length === limit ? (entries.at(-1)?.id ?? null) : null };
}

/** Daily cleanup: entries older than FILE_ACTIVITY.retentionDays. */
export function purgeOldFileActivity(now: Date): Promise<number> {
  return purgeFileActivity(db(), new Date(now.getTime() - FILE_ACTIVITY.retentionDays * MS.day));
}
