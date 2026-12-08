import "server-only";
import { JOBS, MS } from "@/config/policy";
import { db } from "../db/client";
import { logger } from "../logger";
import { redis } from "../redis";
import { mediaMissingThumbs, scansPendingBefore } from "../repositories/node-backfill.repo";
import { enqueueMedia, enqueueScan } from "./queue";

/**
 * Queues again the work a lost job left behind: a job is never queued while Redis is down
 * (uploads do not wait for it), and media jobs leave no trace once they ran out of attempts.
 * Virus scans still PENDING after JOBS.sweepScanAfterHours go back on the queue, and so does every
 * photo and video changed JOBS.sweepMediaAfterHours ago or earlier that has no thumbnail, however
 * long ago (in pages of JOBS.sweepBatch, at most JOBS.sweepMax a run, each run going on after the
 * last file the previous one queued, from the start again once it reached the end, so files that
 * keep failing early in the order never hold back the ones after them). A file the decoders reject
 * is marked (thumbFailedAt) and left alone. A job still waiting for the same file is reused (job
 * ids), so nothing runs twice. The counts are the files actually queued: none while Redis is down.
 */
export async function requeueLostWork(now: Date): Promise<{ scans: number; media: number }> {
  const at = now.getTime();
  const scans = await scansPendingBefore(db(), new Date(at - JOBS.sweepScanAfterHours * MS.hour), JOBS.sweepMax);
  const scansQueued = (await enqueueScan(scans.map((row) => row.id))) ? scans.length : 0;
  return { scans: scansQueued, media: await requeueMissingThumbs(new Date(at - JOBS.sweepMediaAfterHours * MS.hour)) };
}

/** Where the next media sweep goes on (the id of the last file queued; REDIS_KEY_PREFIX is added by the client). */
export const MEDIA_SWEEP_CURSOR = "sweep:media:after";

async function readCursor(): Promise<string | null> {
  return redis()
    .get(MEDIA_SWEEP_CURSOR)
    .catch((error: unknown) => {
      logger.warn("media sweep cursor not read", { error });
      return null;
    });
}

async function saveCursor(afterId: string | null): Promise<void> {
  await (afterId === null ? redis().del(MEDIA_SWEEP_CURSOR) : redis().set(MEDIA_SWEEP_CURSOR, afterId)).catch((error: unknown) => logger.warn("media sweep cursor not saved", { error }));
}

/** Queues the photos and videos changed before `before` still without a thumbnail; returns how many were queued. */
async function requeueMissingThumbs(before: Date): Promise<number> {
  const start = await readCursor();
  let queued = 0;
  let afterId = start;
  let wrapped = start === null;
  while (queued < JOBS.sweepMax) {
    // Once around from the start, only up to where this run began: every file is offered once.
    const page = await mediaMissingThumbs(db(), before, Math.min(JOBS.sweepBatch, JOBS.sweepMax - queued), afterId, wrapped ? start : null);
    if (page.length === 0) {
      // The end: once around from the start, up to where this run began.
      if (wrapped) {
        afterId = null;
        break;
      }
      wrapped = true;
      afterId = null;
      continue;
    }
    // Redis is down: the next run tries again from the same place.
    if (!(await enqueueMedia(page.map((row) => row.id)))) return queued;
    queued += page.length;
    afterId = page.at(-1)!.id;
  }
  await saveCursor(afterId);
  return queued;
}
