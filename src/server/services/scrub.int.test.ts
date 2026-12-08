import { link, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fileFixtures } from "../../../test/file-fixtures";
import { runScrub } from "./scrub.service";

const { prisma, member, addFile, cleanup } = fileFixtures();

afterAll(cleanup);

const marks = (id: string) => prisma.node.findUniqueOrThrow({ where: { id }, select: { verifiedAt: true, corruptAt: true, sha256: true, updatedAt: true } });

describe("integrity scrub", () => {
  it("marks files that match, and marks a file whose bytes changed on disk without touching its hash", async () => {
    const m = await member();
    const good = await addFile(m, m.rootId, [], "good.txt", "stays the same", "text/plain");
    const bad = await addFile(m, m.rootId, [], "bad.txt", "original bytes", "text/plain");
    const before = await marks(bad);

    const first = await runScrub({ accountId: m.id });
    expect(first).toMatchObject({ files: 2, corrupt: [], unreadable: 0, complete: true });
    expect((await marks(good)).verifiedAt).not.toBeNull();

    // Bit rot: same size, other bytes.
    await writeFile(join(m.dir, "bad.txt"), "original bytez");
    // Checked again at once (not after SCRUB.recheckAfterDays).
    const second = await runScrub({ accountId: m.id, recheckAfterMs: 0 });
    expect(second.corrupt.map((file) => file.id)).toEqual([bad]);
    const after = await marks(bad);
    expect(after.corruptAt).not.toBeNull();
    // The recorded hash is the truth to restore to; a check is not a change of the file.
    expect(after.sha256).toBe(before.sha256);
    expect(after.updatedAt).toEqual(before.updatedAt);
    expect((await marks(good)).corruptAt).toBeNull();
    const run = await prisma.scrubRun.findFirstOrThrow({ orderBy: { startedAt: "desc" } });
    expect(run).toMatchObject({ files: 2, corrupt: 1, complete: true });

    // Restored from a backup: the next run compares the damaged file again (whatever its last check) and clears the mark.
    await writeFile(join(m.dir, "bad.txt"), "original bytes");
    const third = await runScrub({ accountId: m.id });
    expect(third).toMatchObject({ files: 1, corrupt: [] });
    expect((await marks(bad)).corruptAt).toBeNull();
    // Nothing is due again before SCRUB.recheckAfterDays.
    expect(await runScrub({ accountId: m.id })).toMatchObject({ files: 0, complete: true });
  });

  it("reads hard-linked copies of the same bytes once", async () => {
    const m = await member();
    const content = "deduplicated content";
    const a = await addFile(m, m.rootId, [], "a.txt", content, "text/plain");
    const b = await addFile(m, m.rootId, [], "b.txt", content, "text/plain");
    // b.txt becomes a hard link to a.txt, as a deduplicated upload is stored.
    await rm(join(m.dir, "b.txt"));
    await link(join(m.dir, "a.txt"), join(m.dir, "b.txt"));

    const report = await runScrub({ accountId: m.id });
    expect(report.files).toBe(2);
    expect(report.bytes).toBe(Buffer.byteLength(content));
    for (const id of [a, b]) expect((await marks(id)).verifiedAt).not.toBeNull();
  });

  it("stops at its byte budget and goes on from there the next run", async () => {
    const m = await member();
    const ids = [];
    for (const name of ["1.txt", "2.txt", "3.txt"]) ids.push(await addFile(m, m.rootId, [], name, `content of ${name}`, "text/plain"));

    const first = await runScrub({ accountId: m.id, bytesPerRun: 1 });
    expect(first).toMatchObject({ files: 1, complete: false });
    const second = await runScrub({ accountId: m.id });
    expect(second).toMatchObject({ files: 2, complete: true });
    for (const id of ids) expect((await marks(id)).verifiedAt).not.toBeNull();
  });

  it("counts a file it cannot read without marking it", async () => {
    const m = await member();
    const gone = await addFile(m, m.rootId, [], "gone.txt", "soon gone", "text/plain");
    await rm(join(m.dir, "gone.txt"));

    const report = await runScrub({ accountId: m.id });
    expect(report).toMatchObject({ files: 0, unreadable: 1, corrupt: [] });
    expect(await marks(gone)).toMatchObject({ verifiedAt: null, corruptAt: null });
  });
});
