import { Queue } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import { JOBS, MS } from "@/config/policy";
import { fileFixtures } from "../../../test/file-fixtures";
import { processMedia } from "../media/process";
import { redis } from "../redis";
import { MEDIA_QUEUE, queueConnection } from "./queue";
import { MEDIA_SWEEP_CURSOR, requeueLostWork } from "./sweep";

const { prisma, member, addFile, cleanup } = fileFixtures();
const queue = new Queue(MEDIA_QUEUE, queueConnection("worker"));
const jobIds: string[] = [];

afterAll(async () => {
  for (const id of jobIds) await queue.remove(id).catch(() => undefined);
  await queue.close();
  await cleanup();
});

/** A photo last changed `agoMs` ago, with the given scan state and no thumbnail. */
async function photo(m: Awaited<ReturnType<typeof member>>, name: string, agoMs: number, scanState: "NONE" | "PENDING" | "FAILED" = "NONE") {
  const id = await addFile(m, m.rootId, [], name, "not really a jpeg", "image/jpeg", "IMAGE");
  await prisma.node.update({ where: { id }, data: { scanState, updatedAt: new Date(Date.now() - agoMs) } });
  return id;
}

const queued = async (jobId: string) => {
  jobIds.push(jobId);
  return (await queue.getJob(jobId)) !== undefined;
};

describe("lost work sweep", () => {
  it("queues pending scans and photos without thumbnails again, however old, and nothing it must not decode", async () => {
    const m = await member();
    const settled = (JOBS.sweepMediaAfterHours + 1) * MS.hour;
    const lost = await photo(m, "lost.jpg", settled);
    const unscanned = await photo(m, "unscanned.jpg", Math.max(settled, (JOBS.sweepScanAfterHours + 1) * MS.hour), "PENDING");
    const infected = await photo(m, "infected.jpg", settled, "FAILED");
    // Left behind while Redis or the worker was down for days.
    const old = await photo(m, "old.jpg", 30 * MS.day);
    const undecodable = await photo(m, "undecodable.jpg", settled);
    await prisma.node.update({ where: { id: undecodable }, data: { thumbFailedAt: new Date() } });
    const fresh = await photo(m, "fresh.jpg", MS.minute);

    const result = await requeueLostWork(new Date());
    expect(result.media).toBeGreaterThanOrEqual(2);
    expect(result.scans).toBeGreaterThanOrEqual(1);
    expect(await queued(lost)).toBe(true);
    expect(await queued(old)).toBe(true);
    expect(await queued(`scan-${unscanned}`)).toBe(true);
    // Not decoded before its scan, never when infected, not every day once no decoder could read it, and not while it may still be on its way.
    for (const id of [unscanned, infected, undecodable, fresh]) expect(await queued(id)).toBe(false);
  });

  it("goes on where the last run stopped and comes around to the files before it", async () => {
    const m = await member();
    const settled = (JOBS.sweepMediaAfterHours + 1) * MS.hour;
    const ids = [await photo(m, "one.jpg", settled), await photo(m, "two.jpg", settled)];
    // A run that stopped at its limit at one of them (the files before it come after the wrap).
    await redis().set(MEDIA_SWEEP_CURSOR, ids[0]!);

    await requeueLostWork(new Date());
    for (const id of ids) expect(await queued(id)).toBe(true);
    // All offered: the next run starts from the beginning.
    expect(await redis().get(MEDIA_SWEEP_CURSOR)).toBeNull();
  });

  it("marks a photo no decoder can read, so the sweep leaves it alone", async () => {
    const m = await member();
    const id = await photo(m, "broken.jpg", (JOBS.sweepMediaAfterHours + 1) * MS.hour);

    expect(await processMedia(id)).toMatchObject({ thumb: false });
    const row = await prisma.node.findUniqueOrThrow({ where: { id }, select: { hasThumb: true, thumbFailedAt: true } });
    expect(row.hasThumb).toBe(false);
    expect(row.thumbFailedAt).not.toBeNull();
    await requeueLostWork(new Date());
    expect(await queued(id)).toBe(false);
  });
});
