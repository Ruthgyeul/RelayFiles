import "server-only";
import { FOLDER_COVER } from "@/config/policy";
import type { CoverSetting, NodeItem } from "@/contracts/nodes";
import { db } from "../db/client";
import { ApiError } from "../http/api-error";
import { updateNode } from "../repositories/node.repo";
import { ancestorChain } from "../repositories/node-tree.repo";
import { requireFolder, requireNode, type NodeOwner } from "./node-access";
import { COVER_MODE_TO_DB, toNodeItem } from "./node-dto";

/** Levels `fileId` is below `folderId` (1 = directly inside), or null when it is not inside. */
async function depthBelow(folderId: string, fileId: string): Promise<number | null> {
  const chain = await ancestorChain(db(), fileId);
  const at = chain.findIndex((row) => row.id === folderId);
  return at < 0 ? null : chain.length - 1 - at;
}

/**
 * Sets how a folder's grid card picks its picture: automatically, the plain folder icon, or a
 * photo or video the owner chose. A chosen file must be inside the folder, at most
 * FOLDER_COVER.maxDepth levels down (the depth covers are looked for at).
 */
export async function setFolderCover(owner: NodeOwner, folderRef: string, setting: CoverSetting): Promise<NodeItem> {
  const folder = await requireFolder(owner.id, folderRef);
  if (setting.mode === "file") {
    const file = await requireNode(owner.id, setting.fileId);
    if (file.type !== "FILE" || (file.kind !== "IMAGE" && file.kind !== "VIDEO")) throw new ApiError("BAD_REQUEST", "Only a photo or video can be a folder cover.");
    const depth = await depthBelow(folder.id, file.id);
    if (depth === null || depth > FOLDER_COVER.maxDepth) throw new ApiError("BAD_REQUEST", "The cover must be a file inside the folder.");
  }
  const updated = await updateNode(db(), folder.id, { coverMode: COVER_MODE_TO_DB[setting.mode], coverId: setting.mode === "file" ? setting.fileId : null });
  return toNodeItem(updated);
}
