import { afterAll, describe, expect, it } from "vitest";
import { fileFixtures } from "../../../test/file-fixtures";
import { existingFilePaths, folderCovers } from "./node-tree.repo";

const { prisma, member, cleanup } = fileFixtures();

afterAll(cleanup);

describe("existingFilePaths", () => {
  it("finds the batch's paths that are files already, at any depth, in this account's folder only", async () => {
    const m = await member();
    const folder = async (parentId: string, name: string) => (await prisma.node.create({ data: { id: `f${Math.random().toString(36).slice(2, 13)}`, accountId: m.id, parentId, type: "FOLDER", name, linkId: `l${Math.random().toString(36).slice(2, 13)}` } })).id;
    const a = await folder(m.rootId, "a");
    const b = await folder(a, "b");
    await prisma.$executeRaw`
      INSERT INTO "Node" (id, "accountId", "parentId", type, name, size, "linkId", "updatedAt")
      SELECT md5(random()::text || g::text), ${m.id}, ${b}, 'FILE', CASE WHEN g = 1 THEN 'c.txt' ELSE 'other-' || g || '.txt' END, 1, md5(random()::text || g::text || 'l'), now()
      FROM generate_series(1, 3000) AS g`;
    await prisma.node.create({ data: { id: "rootfile0001", accountId: m.id, parentId: m.rootId, type: "FILE", name: "x.txt", linkId: "rootfilelnk1" } });

    const found = await existingFilePaths(prisma, m.rootId, ["a/b/c.txt", "a/b/d.txt", "a/b", "a", "x.txt", "y/x.txt", "a/b/c.txt"]);
    expect([...found].sort()).toEqual(["a/b/c.txt", "x.txt"]);
    expect(await existingFilePaths(prisma, m.rootId, [])).toEqual(new Set());
    // Another account's folder holds none of them.
    expect(await existingFilePaths(prisma, (await member()).rootId, ["a/b/c.txt"])).toEqual(new Set());

    await prisma.node.deleteMany({ where: { accountId: m.id, NOT: { id: m.rootId } } });
  });
});

describe("folderCovers", () => {
  it("picks the first uploaded photo or video with a thumbnail below each child folder, within the depth limit", async () => {
    const m = await member();
    const rand = () => Math.random().toString(36).slice(2, 13);
    const folder = async (parentId: string, name: string) => (await prisma.node.create({ data: { id: `f${rand()}`, accountId: m.id, parentId, type: "FOLDER", name, linkId: `l${rand()}` } })).id;
    const media = async (parentId: string, name: string, extra: { kind?: "IMAGE" | "VIDEO" | "OTHER"; hasThumb?: boolean; missing?: boolean; scanState?: "PENDING" | "FAILED"; createdAt?: Date } = {}) =>
      (await prisma.node.create({ data: { id: `m${rand()}`, accountId: m.id, parentId, type: "FILE", name, linkId: `l${rand()}`, kind: extra.kind ?? "IMAGE", hasThumb: extra.hasThumb ?? true, missing: extra.missing ?? false, scanState: extra.scanState ?? "NONE", createdAt: extra.createdAt ?? new Date("2026-06-01") } })).id;

    // The first upload wins, wherever it is below the folder.
    const trip = await folder(m.rootId, "trip");
    await media(trip, "later.jpg", { createdAt: new Date("2026-03-01") });
    await media(trip, "clip.mp4", { kind: "VIDEO", createdAt: new Date("2026-02-01") });
    const first = await media(await folder(trip, "deeper"), "first.jpg", { createdAt: new Date("2026-01-01") });
    // Unusable files are skipped, even when uploaded first.
    const nested = await folder(m.rootId, "nested");
    const early = new Date("2025-01-01");
    await media(nested, "no-thumb.jpg", { hasThumb: false, createdAt: early });
    await media(nested, "missing.jpg", { missing: true, createdAt: early });
    await media(nested, "scanning.jpg", { scanState: "PENDING", createdAt: early });
    await media(nested, "notes.txt", { kind: "OTHER", createdAt: early });
    await media(nested, "replaced/a.jpg", { createdAt: early });
    const usable = await media(await folder(nested, "sub"), "ok.jpg");
    // Beyond the depth limit: no cover.
    const deep = await folder(m.rootId, "deep");
    await media(await folder(await folder(deep, "1"), "2"), "far.jpg");
    const empty = await folder(m.rootId, "empty");
    await media(m.rootId, "top.jpg");

    const covers = await folderCovers(prisma, m.rootId, 2);
    expect(covers.get(trip)).toBe(first);
    expect(covers.get(nested)).toBe(usable);
    expect(covers.has(deep)).toBe(false);
    expect(covers.has(empty)).toBe(false);
    expect(covers.size).toBe(2);
    expect((await folderCovers(prisma, m.rootId, 3)).has(deep)).toBe(true);

    await prisma.node.deleteMany({ where: { accountId: m.id, NOT: { id: m.rootId } } });
  });
});
