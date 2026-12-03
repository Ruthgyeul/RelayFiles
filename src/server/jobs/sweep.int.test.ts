import { Queue } from "bullmq";
import { afterAll, describe, expect, it } from "vitest";
import { JOBS, MS } from "@/config/policy";
import { fileFixtures } from "../../../test/file-fixtures";
import { processMedia } from "../media/process";
import { MEDIA_QUEUE, queueConnection } from "./queue";
import { requeueLostWork } from "./sweep";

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
  it("queues pending scans and recent photos without thumbnails again, and nothing it must not decode", async () => {
    const m = await member();
    const settled = (JOBS.sweepMediaAfterHours + 1) * MS.hour;
    const lost = await photo(m, "lost.jpg", settled);
    const unscanned = await photo(m, "unscanned.jpg", Math.max(settled, (JOBS.sweepScanAfterHours + 1) * MS.hour), "PENDING");
    const infected = await photo(m, "infected.jpg", settled, "FAILED");
    const old = await photo(m, "old.jpg", (JOBS.sweepMediaWithinDays + 1) * MS.day);
    const fresh = await photo(m, "fresh.jpg", MS.minute);

    const result = await requeueLostWork(new Date());
    expect(result.media).toBeGreaterThanOrEqual(1);
    expect(result.scans).toBeGreaterThanOrEqual(1);
    expect(await queued(lost)).toBe(true);
    expect(await queued(`scan-${unscanned}`)).toBe(true);
    // Not decoded before its scan, never when infected, and not again and again once the window passed.
    for (const id of [unscanned, infected, old, fresh]) expect(await queued(id)).toBe(false);
  });

  it("keeps the change time of a photo no decoder can read, so it leaves the window", async () => {
    const m = await member();
    const changed = new Date(Date.now() - (JOBS.sweepMediaAfterHours + 1) * MS.hour);
    const id = await photo(m, "broken.jpg", 0);
    await prisma.node.update({ where: { id }, data: { updatedAt: changed } });

    expect(await processMedia(id)).toMatchObject({ thumb: false });
    const row = await prisma.node.findUniqueOrThrow({ where: { id }, select: { hasThumb: true, updatedAt: true } });
    expect(row).toEqual({ hasThumb: false, updatedAt: changed });
  });
});
