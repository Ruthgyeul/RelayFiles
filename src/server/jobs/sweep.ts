import "server-only";
import { JOBS, MS } from "@/config/policy";
import { db } from "../db/client";
import { mediaMissingThumbs, scansPendingBefore } from "../repositories/node-backfill.repo";
import { enqueueMedia, enqueueScan } from "./queue";

/**
 * Queues again the work a lost job left behind: a job is never queued while Redis is down
 * (uploads do not wait for it), and media jobs leave no trace once they ran out of attempts.
 * Virus scans still PENDING after JOBS.sweepScanAfterHours go back on the queue, and so does every
 * photo and video changed JOBS.sweepMediaAfterHours ago or earlier that has no thumbnail, however
 * long ago (in pages of JOBS.sweepBatch, at most JOBS.sweepMax a run). A file the decoders reject
 * is marked (thumbFailedAt) and left alone. A job still waiting for the same file is reused (job
 * ids), so nothing runs twice. The counts are the files actually queued: none while Redis is down.
 */
export async function requeueLostWork(now: Date): Promise<{ scans: number; media: number }> {
  const at = now.getTime();
  const scans = await scansPendingBefore(db(), new Date(at - JOBS.sweepScanAfterHours * MS.hour), JOBS.sweepMax);
  const scansQueued = (await enqueueScan(scans.map((row) => row.id))) ? scans.length : 0;
  return { scans: scansQueued, media: await requeueMissingThumbs(new Date(at - JOBS.sweepMediaAfterHours * MS.hour)) };
}

/** Queues the photos and videos changed before `before` still without a thumbnail; returns how many were queued. */
async function requeueMissingThumbs(before: Date): Promise<number> {
  let queued = 0;
  let afterId: string | null = null;
  while (queued < JOBS.sweepMax) {
    const page = await mediaMissingThumbs(db(), before, Math.min(JOBS.sweepBatch, JOBS.sweepMax - queued), afterId);
    if (page.length === 0) break;
    // Redis is down: the next run tries again.
    if (!(await enqueueMedia(page.map((row) => row.id)))) break;
    queued += page.length;
    afterId = page.at(-1)!.id;
  }
  return queued;
}
