import "server-only";
import { Queue, type ConnectionOptions } from "bullmq";
import { getEnv, redisUrlOf } from "@/config/env";
import { MEDIA } from "@/config/policy";
import { logger } from "../logger";
import { isProcessedKind } from "@/domain/media";

export const MEDIA_QUEUE = "media";

export interface MediaJob {
  nodeId: string;
  /**
   * "process" (default): thumbnails, previews, stripped copies and the date taken;
   * "transcode": store an MP4 conversion; "taken": read only the date taken; "scan": the
   * virus scan of a file received through an upload-only link (before any other job).
   */
  task?: "process" | "transcode" | "taken" | "scan";
}

/**
 * BullMQ connection settings. BullMQ manages its own key prefix (ioredis `keyPrefix` is not
 * supported), so queues live under REDIS_KEY_PREFIX + "q" (e.g. `rf:v1:q:media:*`).
 */
export function queueConnection(role: "producer" | "worker"): { connection: ConnectionOptions; prefix: string } {
  const env = getEnv("redis");
  // Workers block on Redis and must wait it out; the web app adds jobs and must fail fast.
  const connection: ConnectionOptions =
    role === "worker" ? { url: redisUrlOf(env), maxRetriesPerRequest: null } : { url: redisUrlOf(env), maxRetriesPerRequest: 1, enableOfflineQueue: false };
  return { connection, prefix: `${env.REDIS_KEY_PREFIX}q` };
}

const globalForQueue = globalThis as unknown as { relayMediaQueue?: Queue<MediaJob> };

function mediaQueue(): Queue<MediaJob> {
  globalForQueue.relayMediaQueue ??= new Queue<MediaJob>(MEDIA_QUEUE, {
    ...queueConnection("producer"),
    defaultJobOptions: {
      attempts: MEDIA.jobAttempts,
      backoff: { type: "exponential", delay: MEDIA.jobBackoffMs },
      removeOnComplete: true,
      removeOnFail: true,
    },
  });
  return globalForQueue.relayMediaQueue;
}

/**
 * Asks the worker to (re)build thumbnails and metadata-stripped copies. A pending job for the
 * same node is reused. Never fails the caller: without Redis the files have no thumbnail until
 * the daily sweep (jobs/sweep.ts) queues them again. Returns whether the jobs were queued.
 */
export async function enqueueMedia(nodeIds: readonly string[]): Promise<boolean> {
  if (nodeIds.length === 0) return true;
  try {
    await mediaQueue().addBulk(nodeIds.map((nodeId) => ({ name: "process", data: { nodeId }, opts: { jobId: nodeId } })));
    return true;
  } catch (error) {
    logger.warn("media jobs not queued", { error, count: nodeIds.length });
    return false;
  }
}

/** Rows `queueMediaFor` picks from: files on disk, scanned clean (or never scanned), of a processed kind. */
export interface MediaCandidate {
  id: string;
  type: string;
  kind?: string | null;
  missing?: boolean;
  scanState?: string;
}

/**
 * Queues generated files for the rows that need them. A file still waiting for its virus scan
 * gets them once the scan found it clean (scan.service.ts).
 */
export function queueMediaFor(rows: readonly MediaCandidate[]): Promise<boolean> {
  return enqueueMedia(rows.filter((row) => row.type === "FILE" && !row.missing && row.scanState !== "PENDING" && isProcessedKind(row.kind)).map((row) => row.id));
}

/**
 * Asks the worker to read the date taken of existing photos and videos (one pending job per
 * file). Unlike {@link enqueueMedia} it fails when Redis is unreachable, so the release data
 * migration that calls it stops and runs again next time instead of skipping files.
 */
export async function enqueueDateTaken(nodeIds: readonly string[]): Promise<void> {
  if (nodeIds.length === 0) return;
  await mediaQueue().addBulk(nodeIds.map((nodeId) => ({ name: "taken", data: { nodeId, task: "taken" as const }, opts: { jobId: `taken-${nodeId}` } })));
}

/** Asks the worker to store an MP4 conversion of an often played video (one pending job per video). */
export async function enqueueTranscode(nodeId: string): Promise<void> {
  try {
    await mediaQueue().add("transcode", { nodeId, task: "transcode" }, { jobId: `transcode-${nodeId}` });
  } catch (error) {
    logger.warn("transcode job not queued", { error });
  }
}

/**
 * Queues virus scans (one pending job per file). A file stays PENDING (not shared) until its scan
 * ran. Never fails the caller; returns whether the jobs were queued.
 */
export async function enqueueScan(nodeIds: readonly string[]): Promise<boolean> {
  if (nodeIds.length === 0) return true;
  try {
    await mediaQueue().addBulk(nodeIds.map((nodeId) => ({ name: "scan", data: { nodeId, task: "scan" as const }, opts: { jobId: `scan-${nodeId}` } })));
    return true;
  } catch (error) {
    logger.warn("scan jobs not queued", { error, count: nodeIds.length });
    return false;
  }
}

/** Closes the producer connection (scripts and tests that exit). */
export async function closeQueues(): Promise<void> {
  await globalForQueue.relayMediaQueue?.close();
  globalForQueue.relayMediaQueue = undefined;
}

/** Media jobs waiting, running and scheduled for a retry, for /metrics. */
export async function mediaQueueCounts(): Promise<Record<"waiting" | "active" | "delayed", number>> {
  const counts = await mediaQueue().getJobCounts("waiting", "active", "delayed");
  return { waiting: counts.waiting ?? 0, active: counts.active ?? 0, delayed: counts.delayed ?? 0 };
}
