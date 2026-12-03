import "server-only";
import { JOBS, MS } from "@/config/policy";
import { db } from "../db/client";
import { mediaMissingThumbs, scansPendingBefore } from "../repositories/node-backfill.repo";
import { enqueueMedia, enqueueScan } from "./queue";

/**
 * Queues again the work a lost job left behind: a job is never queued while Redis is down
 * (uploads do not wait for it), and media jobs leave no trace once they ran out of attempts.
 * Virus scans still PENDING after JOBS.sweepScanAfterHours go back on the queue, and so do photos
 * and videos changed within JOBS.sweepMediaWithinDays (but JOBS.sweepMediaAfterHours ago) without
 * a thumbnail. The window keeps a file that cannot be decoded from being tried every day. A job
 * still waiting for the same file is reused (job ids), so nothing runs twice.
 */
export async function requeueLostWork(now: Date): Promise<{ scans: number; media: number }> {
  const at = now.getTime();
  const scans = await scansPendingBefore(db(), new Date(at - JOBS.sweepScanAfterHours * MS.hour), JOBS.sweepMax);
  await enqueueScan(scans.map((row) => row.id));
  const media = await mediaMissingThumbs(db(), new Date(at - JOBS.sweepMediaWithinDays * MS.day), new Date(at - JOBS.sweepMediaAfterHours * MS.hour), JOBS.sweepMax);
  await enqueueMedia(media.map((row) => row.id));
  return { scans: scans.length, media: media.length };
}
