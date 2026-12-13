import "server-only";
import { Queue, Worker, type Job, type JobSchedulerTemplateOptions } from "bullmq";
import { getEnv } from "@/config/env";
import { JOBS, MS, TRANSCODE } from "@/config/policy";
import { db } from "../db/client";
import { logger } from "../logger";
import { forgetDeletedBefore } from "../repositories/deleted-item.repo";
import { forgetTrashedBefore } from "../repositories/trash.repo";
import { listPurgeableVolumes } from "../repositories/volume.repo";
import { recordCleanup, recordSample } from "../metrics/history";
import { runHealthProbe } from "./health-probe";
import { diskRates } from "../metrics/disks";
import { networkRates } from "../metrics/system";
import { runCleanup } from "../services/admin.service";
import { runAutoClean } from "../services/auto-clean.service";
import { runScrub } from "../services/scrub.service";
import { purgeOldAuditEvents } from "../services/audit.service";
import { purgeOldFileActivity } from "../services/file-activity.service";
import { purgeExpiredVersions } from "../services/file-version.service";
import { purgeOldAccountEvents } from "../services/security-log.service";
import { driverFor } from "../storage/registry";
import { queueConnection } from "./queue";
import { StepLog } from "./step-log";
import { requeueLostWork } from "./sweep";
import { watchVolumes } from "./volume-watch";
import { trashRetentionHours } from "../storage/trash-retention";

/**
 * The daily cleanup and the integrity scrub, one at a time on their queue: however long they run,
 * the probes keep their schedule, and the scrub never reads the disk while the cleanup empties it.
 */
export const MAINTENANCE_QUEUE = "maintenance";
/** The periodic probes: bandwidth and disk sample, Status page probe, volume watch. */
export const PROBES_QUEUE = "probes";
const DAILY_CLEANUP = "daily-cleanup";
const INTEGRITY_SCRUB = "integrity-scrub";
/** SCRUB_CRON value that turns the scrub off. */
const SCRUB_OFF = "off";
const METRICS_SAMPLE = "metrics-sample";
const HEALTH_PROBE = "health-probe";
const VOLUME_WATCH = "volume-watch";
/** Schedulers that were on the maintenance queue before the probes got their own; removed at start. */
const MOVED_SCHEDULERS = [METRICS_SAMPLE, HEALTH_PROBE, VOLUME_WATCH] as const;

/** Every finish trims its queue to the newest JOBS.keepCompleted / keepFailed jobs. */
export const KEEP_HISTORY = {
  removeOnComplete: { count: JOBS.keepCompleted },
  removeOnFail: { count: JOBS.keepFailed },
} as const satisfies JobSchedulerTemplateOptions;

export interface RunningQueue {
  worker: Worker;
  queue: Queue;
}

/**
 * The daily job: expired accounts and items, lost scans and media jobs queued again
 * (jobs/sweep.ts), then trash entries older than the retention and unfinished uploads older than
 * UPLOAD_TMP_TTL_HOURS on every ACTIVE or DRAINING volume, admin audit entries older than
 * AUTH.auditRetentionDays and security log entries older than SECURITY_LOG.retentionDays, and
 * earlier file versions older than FILE_VERSIONS_DAYS. Folder auto-clean rules run before the
 * trash is emptied, so the files they move wait the full retention. Every step runs on its own;
 * the ones that failed are stored with the result (Server page, Services card).
 */
export async function runMaintenance(now: Date) {
  const steps = new StepLog();
  const cleanup = await runCleanup(now, steps);
  const autoClean = (await steps.run("auto clean", () => runAutoClean(now))) ?? { rules: 0, files: 0 };
  const swept = (await steps.run("lost jobs", () => requeueLostWork(now))) ?? { scans: 0, media: 0 };
  const trashBefore = new Date(now.getTime() - trashRetentionHours() * MS.hour);
  const uploadsBefore = new Date(now.getTime() - getEnv("uploads").UPLOAD_TMP_TTL_HOURS * MS.hour);
  const transcodedBefore = new Date(now.getTime() - TRANSCODE.cacheKeepDays * MS.day);
  let trash = 0;
  let uploads = 0;
  const emptied: string[] = [];
  for (const volume of (await steps.run("volumes", () => listPurgeableVolumes(db()))) ?? []) {
    try {
      const purged = await driverFor(volume).purgeSystem(trashBefore, uploadsBefore, transcodedBefore);
      trash += purged.trash;
      uploads += purged.uploads;
      emptied.push(volume.id);
    } catch (error) {
      // A failing disk keeps its trash records (it is not in `emptied`); the other volumes and the
      // database clean-ups below still run today.
      steps.fail("volume purge", error, { volumeId: volume.id });
    }
  }
  // The same cut-off as the trash itself: those bytes no longer count toward anyone's storage.
  // Only on the volumes emptied above; a READONLY or OFFLINE volume still holds its trash.
  await steps.run("trash records", () => forgetTrashedBefore(db(), trashBefore, emptied));
  // Their files went with the trash: they leave "Recently deleted" by the same rule.
  await steps.run("deleted items", () => forgetDeletedBefore(db(), trashBefore, emptied));
  await steps.run("audit log", () => purgeOldAuditEvents(now));
  await steps.run("security log", () => purgeOldAccountEvents(now));
  await steps.run("file history", () => purgeOldFileActivity(now));
  await steps.run("file versions", () => purgeExpiredVersions(now));
  await recordCleanup({ at: now.toISOString(), accounts: cleanup.accounts, items: cleanup.items, failed: steps.failed }).catch((error: unknown) => logger.warn("cleanup result not stored", { error }));
  return { ...cleanup, failed: steps.failed, autoCleaned: autoClean.files, rescanned: swept.scans, requeuedMedia: swept.media, trash, uploads };
}

/** A job on the probes queue: its scheduler id, job name, interval and what it does. */
interface Probe {
  scheduler: string;
  name: string;
  everyMs: () => number;
  run: () => Promise<unknown>;
}

/** Every probe, scheduled from this list and run by its job name. */
const PROBES: readonly Probe[] = [
  {
    scheduler: METRICS_SAMPLE,
    name: "metrics",
    everyMs: () => getEnv("jobs").METRICS_SAMPLE_INTERVAL_SEC * MS.second,
    // Average outbound and disk rates since the previous sample (one per interval).
    run: async () => {
      const [network, disks] = await Promise.all([networkRates(), diskRates()]);
      await recordSample({ outPerSec: network.outPerSec, disks }, new Date());
      return null;
    },
  },
  {
    scheduler: HEALTH_PROBE,
    name: "health",
    everyMs: () => getEnv("jobs").HEALTH_PROBE_INTERVAL_SEC * MS.second,
    run: async () => (await runHealthProbe(new Date())).probe,
  },
  { scheduler: VOLUME_WATCH, name: "volumes", everyMs: () => getEnv("storage").VOLUME_WATCH_INTERVAL_SEC * MS.second, run: watchVolumes },
];

/** Runs one probe by its job name. */
async function runProbe(name: string): Promise<unknown> {
  const probe = PROBES.find((entry) => entry.name === name);
  if (probe) return probe.run();
  logger.warn("unknown probe job skipped", { job: name });
  return null;
}

/**
 * Removes finished jobs older than `olderThanMs`, JOBS.trimBatch per Redis call: releases
 * before KEEP_HISTORY kept every job (thousands a day), and the first count-based trim would
 * otherwise remove all of them in one blocking script. Returns how many went.
 */
export async function trimFinishedJobs(queue: Queue, olderThanMs: number = JOBS.trimFinishedAfterSec * MS.second): Promise<number> {
  let removed = 0;
  for (const state of ["completed", "failed"] as const) {
    for (;;) {
      const batch = await queue.clean(olderThanMs, JOBS.trimBatch, state);
      removed += batch.length;
      if (batch.length < JOBS.trimBatch) break;
    }
  }
  return removed;
}

function watch(worker: Worker): Worker {
  worker.on("failed", (job?: Job, error?: Error) => logger.error("maintenance job failed", { queue: worker.name, job: job?.name, error }));
  worker.on("error", (error) => logger.error("maintenance worker error", { queue: worker.name, error }));
  return worker;
}

/**
 * Registers the daily cleanup (CLEANUP_CRON in JOBS_TIMEZONE) on the maintenance queue, and on
 * the probes queue the bandwidth and disk sampler (every METRICS_SAMPLE_INTERVAL_SEC, which also
 * keeps the worker heartbeat alive), the Status page probe (every HEALTH_PROBE_INTERVAL_SEC) and
 * the volume watch (every VOLUME_WATCH_INTERVAL_SEC: a volume whose SSD came off goes OFFLINE).
 * Separate queues and workers, so a long cleanup never delays noticing a detached SSD.
 */
export async function startMaintenanceWorkers(): Promise<{ cleanup: RunningQueue; probes: RunningQueue }> {
  const cleanupQueue = new Queue(MAINTENANCE_QUEUE, queueConnection("worker"));
  const probesQueue = new Queue(PROBES_QUEUE, queueConnection("worker"));
  await scheduleMaintenance(cleanupQueue, probesQueue);
  const trimmed = (await trimFinishedJobs(cleanupQueue)) + (await trimFinishedJobs(probesQueue));
  if (trimmed > 0) logger.info("old finished jobs removed", { count: trimmed });
  // The first sample only starts the rate measurement.
  await Promise.all([networkRates().catch(() => undefined), diskRates()]);

  const cleanupWorker = new Worker(
    MAINTENANCE_QUEUE,
    async (job) => {
      if (job.name === "scrub") {
        const report = await runScrub();
        logger.info("scrub finished", { files: report.files, bytes: report.bytes, corrupt: report.corrupt.length, unreadable: report.unreadable, complete: report.complete });
        return { files: report.files, corrupt: report.corrupt.length, complete: report.complete };
      }
      // A probe job queued here by an older release is dropped, never run as a cleanup.
      if (job.name !== "cleanup") return null;
      const result = await runMaintenance(new Date());
      logger.info("cleanup finished", result);
      return result;
    },
    { ...queueConnection("worker"), concurrency: 1 },
  );
  const probesWorker = new Worker(PROBES_QUEUE, async (job) => runProbe(job.name), { ...queueConnection("worker"), concurrency: JOBS.probeConcurrency });
  return {
    cleanup: { worker: watch(cleanupWorker), queue: cleanupQueue },
    probes: { worker: watch(probesWorker), queue: probesQueue },
  };
}

/**
 * Puts the daily cleanup and the integrity scrub (SCRUB_CRON, unless "off") on the maintenance
 * queue and the probes on theirs, all with a bounded history (KEEP_HISTORY). Schedulers an older
 * release put on the maintenance queue are removed. Safe to run on every start (upserts).
 */
export async function scheduleMaintenance(cleanupQueue: Queue, probesQueue: Queue): Promise<void> {
  const jobs = getEnv("jobs");
  for (const id of MOVED_SCHEDULERS) await cleanupQueue.removeJobScheduler(id);
  await cleanupQueue.upsertJobScheduler(DAILY_CLEANUP, { pattern: jobs.CLEANUP_CRON, tz: jobs.JOBS_TIMEZONE }, { name: "cleanup", opts: KEEP_HISTORY });
  if (jobs.SCRUB_CRON === SCRUB_OFF) await cleanupQueue.removeJobScheduler(INTEGRITY_SCRUB);
  else await cleanupQueue.upsertJobScheduler(INTEGRITY_SCRUB, { pattern: jobs.SCRUB_CRON, tz: jobs.JOBS_TIMEZONE }, { name: "scrub", opts: KEEP_HISTORY });
  for (const probe of PROBES) await probesQueue.upsertJobScheduler(probe.scheduler, { every: probe.everyMs() }, { name: probe.name, opts: KEEP_HISTORY });
}
