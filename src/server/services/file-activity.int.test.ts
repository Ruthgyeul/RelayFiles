import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FILE_ACTIVITY, MS } from "@/config/policy";
import { newLinkId, newNodeId } from "@/domain/ids";
import { closeQueues } from "@/server/jobs/queue";
import { findAccountById } from "@/server/repositories/account.repo";
import { fileFixtures, type FixtureMember } from "../../../test/file-fixtures";

const { prisma, member, addFile, cleanup } = fileFixtures();
const { withActor } = await import("../activity/actor");
const { fileActivityPage, purgeOldFileActivity } = await import("./file-activity.service");
const { deleteItems, renameNode } = await import("./node-ops.service");
const { moveNodes } = await import("./transfer.service");
const { restoreDeletedItem } = await import("./trash.service");
const { updateSettings } = await import("./node-settings.service");

afterAll(async () => {
  await closeQueues();
  await cleanup();
});

async function folder(m: FixtureMember, name: string): Promise<string> {
  const id = newNodeId();
  await mkdir(join(m.dir, name), { recursive: true });
  await prisma.node.create({ data: { id, linkId: newLinkId(), accountId: m.id, parentId: m.rootId, type: "FOLDER", name } });
  return id;
}

const ownerOf = async (m: FixtureMember) => (await findAccountById(prisma, m.id))!;

describe("file history", () => {
  it("records what happens to an item, in order, with who did it", async () => {
    const m = await member();
    const owner = await ownerOf(m);
    const a = await folder(m, "A");
    const b = await folder(m, "B");
    const file = await addFile(m, a, ["A"], "draft.txt", "hello", "text/plain");

    await withActor("OWNER", async () => {
      await renameNode(owner, file, "final.txt");
      await moveNodes(owner, [file], b);
      await updateSettings(owner, file, { visibility: "public", downloadLimit: null, access: "both", note: "", applyDown: false, expiry: "never", burn: false });
    });
    // Outside a request (the daily cleanup): the system did it.
    const { trashIds } = await deleteItems(owner, [file]);
    await withActor("TOKEN", () => restoreDeletedItem(owner, trashIds[0]!));

    const own = await fileActivityPage(owner, file);
    expect(own.entries.map((entry) => [entry.action, entry.actor, entry.detail, entry.self])).toEqual([
      ["restore", "token", null, true],
      ["delete", "system", null, true],
      ["visibility", "owner", "Public", true],
      ["move", "owner", "B", true],
      ["rename", "owner", "draft.txt", true],
    ]);
    expect(own.nextCursor).toBeNull();

    // The folder it left still shows what happened to it there, under the name it had.
    const left = await fileActivityPage(owner, a);
    expect(left.entries.map((entry) => [entry.action, entry.name, entry.self])).toEqual([
      ["move", "final.txt", false],
      ["rename", "final.txt", false],
    ]);
    // Where it is now shows all of it.
    expect((await fileActivityPage(owner, b)).entries).toHaveLength(5);
  });

  it("answers 404 for another account's item and leaves its history out", async () => {
    const [m, other] = await Promise.all([member(), member()]);
    const a = await folder(m, "Mine");
    await expect(fileActivityPage(await ownerOf(other), a)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("pages from the newest and drops entries past the retention", async () => {
    const m = await member();
    const owner = await ownerOf(m);
    const a = await folder(m, "Paged");
    const now = new Date();
    const old = new Date(now.getTime() - (FILE_ACTIVITY.retentionDays + 1) * MS.day);
    await prisma.fileActivity.createMany({
      data: Array.from({ length: FILE_ACTIVITY.pageSize + 1 }, (_, index) => ({ accountId: m.id, nodeId: a, folderId: m.rootId, name: `n${index}`, action: "RENAME" as const, actor: "OWNER" as const, at: index === 0 ? old : now })),
    });
    const first = await fileActivityPage(owner, a);
    expect(first.entries).toHaveLength(FILE_ACTIVITY.pageSize);
    expect(first.entries[0]!.name).toBe(`n${FILE_ACTIVITY.pageSize}`);
    const second = await fileActivityPage(owner, a, first.nextCursor!);
    expect(second.entries.map((entry) => entry.name)).toEqual(["n0"]);
    expect(second.nextCursor).toBeNull();

    expect(await purgeOldFileActivity(now)).toBeGreaterThanOrEqual(1);
    expect(await prisma.fileActivity.count({ where: { nodeId: a } })).toBe(FILE_ACTIVITY.pageSize);
  });
});
