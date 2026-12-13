import { afterAll, describe, expect, it } from "vitest";
import { newLinkId, newNodeId } from "@/domain/ids";
import { fileFixtures } from "../../../test/file-fixtures";

const { prisma, member, addFile, cleanup } = fileFixtures();

afterAll(cleanup);

/** A folder written straight to the database (as a bug or a hand edit could). */
const folderRow = (accountId: string, parentId: string | null, name: string) => ({ id: newNodeId(), accountId, parentId, type: "FOLDER" as const, name, linkId: newLinkId() });

describe("database rules", () => {
  it("keeps every item inside a folder of its own account", async () => {
    const [a, b] = [await member(), await member()];
    await expect(prisma.node.create({ data: folderRow(a.id, b.rootId, "Intruder") })).rejects.toThrow(/own account/);
    const file = await addFile(a, a.rootId, [], "a.txt", "a", "text/plain");
    await expect(prisma.node.create({ data: folderRow(a.id, file, "Inside a file") })).rejects.toThrow(/own account/);
    const folder = await prisma.node.create({ data: folderRow(a.id, a.rootId, "Mine") });
    // A move into another account's folder.
    await expect(prisma.node.update({ where: { id: folder.id }, data: { parentId: b.rootId } })).rejects.toThrow(/own account/);
    // A tree of one account inserted in one statement, children first, is fine.
    const parent = folderRow(a.id, a.rootId, "Tree");
    const child = folderRow(a.id, parent.id, "Child");
    await prisma.node.createMany({ data: [child, parent] });
    expect(await prisma.node.count({ where: { parentId: parent.id } })).toBe(1);
  });

  it("allows one root folder per account", async () => {
    const a = await member();
    await expect(prisma.node.create({ data: folderRow(a.id, null, "Second root") })).rejects.toThrow(/Node_one_root_per_account|Unique constraint/);
  });

  it("refuses negative sizes and counts, and folders with content fields", async () => {
    const a = await member();
    const file = await addFile(a, a.rootId, [], "b.txt", "b", "text/plain");
    await expect(prisma.node.update({ where: { id: file }, data: { size: -1n } })).rejects.toThrow(/Node_size_nonnegative/);
    await expect(prisma.node.update({ where: { id: file }, data: { downloads: -1 } })).rejects.toThrow(/Node_downloads_nonnegative/);
    await expect(prisma.node.update({ where: { id: a.rootId }, data: { sha256: "0".repeat(64) } })).rejects.toThrow(/Node_folder_has_no_content/);
    await expect(prisma.trashedBytes.create({ data: { id: newNodeId(), accountId: a.id, bytes: -5n } })).rejects.toThrow(/TrashedBytes_bytes_nonnegative/);
  });

  it("keeps upload links, folder rules and collection items on their own account's items", async () => {
    const [a, b] = [await member(), await member()];
    await expect(prisma.fileRequest.create({ data: { id: newNodeId(), accountId: a.id, folderId: b.rootId, title: "Inbox" } })).rejects.toThrow(/own account/);
    await expect(prisma.folderRule.create({ data: { folderId: b.rootId, accountId: a.id, olderThanDays: 30 } })).rejects.toThrow(/own account/);
    const collection = await prisma.shareCollection.create({ data: { id: newNodeId(), accountId: a.id, linkId: newLinkId(), name: "Mixed" } });
    const theirs = await addFile(b, b.rootId, [], "c.txt", "c", "text/plain");
    await expect(prisma.shareCollectionItem.create({ data: { collectionId: collection.id, nodeId: theirs, position: 0 } })).rejects.toThrow(/collection's account/);
    const mine = await addFile(a, a.rootId, [], "d.txt", "d", "text/plain");
    await prisma.shareCollectionItem.create({ data: { collectionId: collection.id, nodeId: mine, position: 0 } });
  });

  it("allows only the server configuration row 1 and invites within their limit", async () => {
    await expect(prisma.serverConfig.create({ data: { id: 2 } })).rejects.toThrow(/ServerConfig_single_row/);
    await expect(prisma.invite.create({ data: { code: `test-${newNodeId()}`, maxUses: 1, uses: 2 } })).rejects.toThrow(/Invite_uses_within_limit/);
  });
});
