import { afterAll, describe, expect, it } from "vitest";
import { newLinkId, newNodeId } from "@/domain/ids";
import { sharePage } from "../share/share-view";
import type { Unlocks } from "../share/unlock-cookie";
import { fileFixtures } from "../../../test/file-fixtures";
import { setFolderCover } from "./folder-cover.service";
import { getFolderView, searchByTags } from "./node.service";

const { prisma, member, cleanup } = fileFixtures();
const noViewer = { accountIds: [], unlocks: new Map() as Unlocks, visitorId: null };

afterAll(cleanup);

type Member = Awaited<ReturnType<typeof member>>;

async function owner(m: Member) {
  return prisma.account.findUniqueOrThrow({ where: { id: m.id } });
}

async function folder(m: Member, parentId: string, name: string, data: { visibility?: "PUBLIC" | "PRIVATE"; passwordHash?: string; tags?: string[] } = {}) {
  return prisma.node.create({ data: { id: newNodeId(), accountId: m.id, parentId, type: "FOLDER", name, linkId: newLinkId(), ...data } });
}

async function photo(m: Member, parentId: string, name: string, createdAt: Date, kind: "IMAGE" | "OTHER" = "IMAGE") {
  const row = await prisma.node.create({ data: { id: newNodeId(), accountId: m.id, parentId, type: "FILE", name, kind, hasThumb: kind === "IMAGE", linkId: newLinkId(), createdAt } });
  return row.id;
}

const childOf = async (m: Member, parentId: string, id: string) => (await getFolderView(m.id, parentId)).children.find((child) => child.id === id)!;

describe("folder covers", () => {
  it("lists the first upload, then the owner's choice, then the plain icon, and back", async () => {
    const m = await member();
    const trip = await folder(m, m.rootId, "Trip");
    const first = await photo(m, trip.id, "first.jpg", new Date("2026-01-01"));
    const later = await photo(m, trip.id, "later.jpg", new Date("2026-05-01"));
    const account = await owner(m);

    expect(await childOf(m, m.rootId, trip.id)).toMatchObject({ cover: first, coverMode: "auto" });
    expect(await setFolderCover(account, trip.id, { mode: "file", fileId: later })).toMatchObject({ id: trip.id, coverMode: "file" });
    expect(await childOf(m, m.rootId, trip.id)).toMatchObject({ cover: later, coverMode: "file" });
    await setFolderCover(account, trip.id, { mode: "icon" });
    const icon = await childOf(m, m.rootId, trip.id);
    expect(icon.coverMode).toBe("icon");
    expect(icon.cover).toBeUndefined();
    await setFolderCover(account, trip.id, { mode: "auto" });
    expect(await childOf(m, m.rootId, trip.id)).toMatchObject({ cover: first, coverMode: "auto" });
    // Files carry no cover mode.
    expect((await childOf(m, trip.id, first)).coverMode).toBeUndefined();
  });

  it("refuses a file that is not a photo or video, not inside the folder, or another account's", async () => {
    const m = await member();
    const account = await owner(m);
    const trip = await folder(m, m.rootId, "Trip");
    const notes = await photo(m, trip.id, "notes.txt", new Date(), "OTHER");
    const outside = await photo(m, m.rootId, "outside.jpg", new Date());
    await expect(setFolderCover(account, trip.id, { mode: "file", fileId: notes })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(setFolderCover(account, trip.id, { mode: "file", fileId: outside })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const other = await member();
    const theirs = await photo(other, other.rootId, "theirs.jpg", new Date());
    await expect(setFolderCover(account, trip.id, { mode: "file", fileId: theirs })).rejects.toMatchObject({ code: "NOT_FOUND" });
    // Another account's folder, or a file in place of a folder: 404.
    await expect(setFolderCover(await owner(other), trip.id, { mode: "icon" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(setFolderCover(account, outside, { mode: "icon" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await prisma.node.findUniqueOrThrow({ where: { id: trip.id } })).coverMode).toBeNull();
  });

  it("shows covers in tag search hits", async () => {
    const m = await member();
    const trip = await folder(m, m.rootId, "Trip", { tags: ["summer"] });
    const first = await photo(m, trip.id, "first.jpg", new Date("2026-01-01"));
    const [hit] = await searchByTags(m.id, ["summer"]);
    expect(hit).toMatchObject({ id: trip.id, cover: first, coverMode: "auto" });
  });

  it("shows share page visitors a cover from what they may see only", async () => {
    const m = await member();
    const shared = await folder(m, m.rootId, "Shared", { visibility: "PUBLIC" });
    const album = await folder(m, shared.id, "Album");
    const locked = await folder(m, album.id, "Locked", { passwordHash: "not-a-real-hash" });
    const secret = await photo(m, locked.id, "secret.jpg", new Date("2025-01-01"));
    const visible = await photo(m, album.id, "visible.jpg", new Date("2026-01-01"));
    const view = (await sharePage(shared.linkId, null, noViewer, Date.now()))!.page.view!;
    expect(view.items.find((item) => item.id === album.id)?.cover).toBe(visible);
    // The owner sees the earlier photo behind the password.
    expect((await childOf(m, shared.id, album.id)).cover).toBe(secret);
  });
});
