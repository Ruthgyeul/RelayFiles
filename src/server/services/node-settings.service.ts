import "server-only";
import { hash } from "@node-rs/argon2";
import { FILES, SHARE } from "@/config/policy";
import type { LinkEventDto, NodeItem, SettingsInput } from "@/contracts/nodes";
import { newLinkId } from "@/domain/ids";
import { activityCsv, activityCsvName } from "@/domain/link-activity";
import { isExpiryOption, nextExpiry } from "@/domain/share";
import { normalizeTag } from "@/domain/tags";
import { gbToBytes } from "@/domain/traffic";
import { db, type Prisma } from "../db/client";
import { ApiError } from "../http/api-error";
import { addLinkEvent, listLinkEventsBelow } from "../repositories/link-event.repo";
import { findNodes, setTagsEach, updateNode } from "../repositories/node.repo";
import { inheritVisibilityBelow } from "../repositories/node-tree.repo";
import { requireNode, type NodeOwner } from "./node/access";
import { recordActivity } from "./file-activity.service";
import { toNodeItem, VISIBILITY_TO_DB } from "./node/dto";

/** Adds and removes tags on one or many items (the tags dialog edits common tags in bulk). */
export async function updateTags(owner: NodeOwner, ids: string[], add: string[], remove: string[]): Promise<{ updated: number }> {
  const adding = [...new Set(add.map(normalizeTag).filter(Boolean))];
  const removing = new Set(remove.map(normalizeTag));
  const rows = await findNodes(db(), owner.id, [...new Set(ids)]);
  if (rows.length === 0) throw new ApiError("NOT_FOUND");
  const updates = rows.map((row) => ({ id: row.id, tags: [...new Set([...row.tags.filter((tag) => !removing.has(tag)), ...adding])] }));
  // Checked for every item first: nothing changes when one would end up with too many.
  if (updates.some((update) => update.tags.length > FILES.maxTagsPerItem)) throw new ApiError("BAD_REQUEST", `An item can have at most ${FILES.maxTagsPerItem} tags.`);
  await setTagsEach(db(), owner.id, updates);
  return { updated: rows.length };
}


/** How the history names a visibility. */
const VISIBILITY_LABEL = { PUBLIC: "Public", PRIVATE: "Private", INHERIT: "Inherited" } as const;

/**
 * Saves share settings. Only admins change expiry and
 * delete-after-download; members' items are deleted with their account.
 */
export async function updateSettings(owner: NodeOwner, nodeId: string, input: SettingsInput): Promise<NodeItem> {
  const row = await requireNode(owner.id, nodeId);
  const isRoot = row.parentId === null;
  const data: Prisma.NodeUpdateInput = {
    visibility: VISIBILITY_TO_DB[isRoot && input.visibility === "inherit" ? "private" : input.visibility],
    downloadLimit: input.downloadLimit,
    ...(input.dailyCapGb !== undefined ? { dailyBytesCap: input.dailyCapGb === null ? null : gbToBytes(input.dailyCapGb) } : {}),
    access: input.access === "stream" ? "STREAM" : "BOTH",
    note: input.note.trim(),
  };
  if (owner.isAdmin) {
    if (!isExpiryOption(input.expiry)) throw new ApiError("BAD_REQUEST", "Unknown expiry.", { fields: { expiry: "Unknown expiry." } });
    const expAt = nextExpiry({ expiry: row.expiryLabel, expAt: row.expAt?.getTime() ?? null }, input.expiry, Date.now());
    data.expiryLabel = input.expiry;
    data.expAt = expAt === null ? null : new Date(expAt);
    data.burn = input.burn;
  }
  if (input.password !== undefined) data.passwordHash = input.password === "" ? null : await hash(input.password);

  const updated = await db().$transaction(async (tx) => {
    const result = await updateNode(tx, row.id, data);
    if (result.visibility !== row.visibility || (input.applyDown && row.type === "FOLDER")) {
      await recordActivity(tx, owner.id, "VISIBILITY", [{ nodeId: row.id, folderId: row.parentId, name: row.name, detail: VISIBILITY_LABEL[result.visibility] }]);
    }
    if (input.applyDown && row.type === "FOLDER") await inheritVisibilityBelow(tx, row.id);
    return result;
  });
  return toNodeItem(updated);
}

/** Replaces the share link; the old one stops working at once. */
export async function regenerateLink(owner: NodeOwner, nodeId: string): Promise<NodeItem> {
  const row = await requireNode(owner.id, nodeId);
  const updated = await db().$transaction(async (tx) => {
    const result = await updateNode(tx, row.id, { linkId: newLinkId() });
    await addLinkEvent(tx, { nodeId: row.id, kind: "RESET", fileName: row.name });
    await recordActivity(tx, owner.id, "LINK_RESET", [{ nodeId: row.id, folderId: row.parentId, name: row.name }]);
    return result;
  });
  return toNodeItem(updated);
}

/** Link activity of an item; a folder's log also lists activity on everything inside it. */
export async function linkActivity(owner: NodeOwner, nodeId: string): Promise<LinkEventDto[]> {
  return (await activityOf(owner, nodeId, SHARE.activityListLimit)).events;
}

/** The kept link activity of an item as a CSV file (newest first), named after the item. */
export async function linkActivityCsv(owner: NodeOwner, nodeId: string): Promise<{ name: string; csv: string }> {
  const { name, events } = await activityOf(owner, nodeId, SHARE.activityExportLimit);
  return { name: activityCsvName(name), csv: activityCsv(events) };
}

async function activityOf(owner: NodeOwner, nodeId: string, limit: number): Promise<{ name: string; events: LinkEventDto[] }> {
  const row = await requireNode(owner.id, nodeId);
  const events = await listLinkEventsBelow(db(), row.id, limit);
  return { name: row.name, events: events.map((event) => ({ ...event, kind: event.kind.toLowerCase() as LinkEventDto["kind"], at: event.at.toISOString() })) };
}

/** Admin switch that stops downloads of an item ("Downloads paused"). */
export async function setDownloadsPaused(owner: NodeOwner, nodeId: string, paused: boolean): Promise<NodeItem> {
  if (!owner.isAdmin) throw new ApiError("FORBIDDEN");
  const row = await requireNode(owner.id, nodeId);
  return toNodeItem(await updateNode(db(), row.id, { dlPaused: paused }));
}
