/** Environment group schemas: account policy, background jobs and logs. Assembled in src/config/env.ts. */
import { z } from "zod";
import { ACCOUNT, AUTH, DUPLICATES, JOBS, LOGIN, MEDIA, RENUMBER, SCAN, SCRUB, TRANSCODE, VIDEO_HWACCEL_MODES, WORKER_ROLES } from "../policy";
import { port, positiveInt, secondsList, wordList } from "./fields";

export const policyEnv = z.object({
  ACCOUNT_TTL_DAYS: positiveInt.default(ACCOUNT.ttlDays),
  DEFAULT_QUOTA_GB: z.coerce.number().positive().default(ACCOUNT.defaultQuotaGb),
  /** Total storage all anonymous accounts may use together, in GB (unset = no total limit). */
  ANON_TOTAL_QUOTA_GB: z.coerce.number().positive().optional(),
  /** Bytes, in GB, the share links of one account may send per UTC day together (unset = no limit). */
  SHARE_DAILY_BYTES_CAP_GB: z.coerce.number().positive().optional(),
  LOGIN_MAX_ATTEMPTS: positiveInt.default(LOGIN.maxAttempts),
  LOGIN_LOCK_SECONDS: secondsList.default([...LOGIN.lockSeconds]),
  SIGNUPS_PER_HOUR: positiveInt.default(AUTH.signupsPerHour),
  SIGNUPS_PER_NETWORK_HOUR: positiveInt.default(AUTH.signupsPerNetworkHour),
  /** "Renumber files": most files one run renames. */
  RENUMBER_MAX_FILES: positiveInt.default(RENUMBER.maxFiles),
  /** "Find duplicates": most files one scan compares. */
  DUPLICATES_MAX_SCAN: positiveInt.default(DUPLICATES.maxScan),
});

export const jobsEnv = z.object({
  CLEANUP_CRON: z.string().default(JOBS.cleanupCron),
  /** Integrity scrub schedule (cron, JOBS_TIMEZONE): reads stored files again and compares their SHA-256. "off" turns it off. */
  SCRUB_CRON: z.string().default(SCRUB.cron),
  JOBS_TIMEZONE: z.string().default(JOBS.timezone),
  METRICS_SAMPLE_INTERVAL_SEC: positiveInt.default(JOBS.metricsSampleIntervalSec),
  HEALTH_PROBE_INTERVAL_SEC: positiveInt.default(JOBS.healthProbeIntervalSec),
  /** Where the worker reaches the app for Status page probes; defaults to this host's APP_PORT. */
  HEALTH_PROBE_URL: z.url().optional(),
  MEDIA_WORKER_CONCURRENCY: positiveInt.max(MEDIA.maxConcurrency).default(MEDIA.workerConcurrency),
  /**
   * What this worker process runs (comma-separated, WORKER_ROLES in the policy): media,
   * maintenance, notify. Every role must run somewhere; maintenance in exactly one process.
   */
  WORKER_ROLES: wordList(WORKER_ROLES).default([...WORKER_ROLES]),
  FFMPEG_PATH: z.string().min(1).default("ffmpeg"),
  /**
   * GPU video encoding for conversions: auto = VAAPI when the device encodes (tried once per
   * process), else the CPU; vaapi = the same, but a device that does not encode is logged as a
   * warning; off = always the CPU (libx264).
   */
  VIDEO_HWACCEL: z.enum(VIDEO_HWACCEL_MODES).default("auto"),
  /** The VAAPI render device (Intel and AMD GPUs; docs/deploy-ubuntu.md "하드웨어 인코딩"). */
  VAAPI_DEVICE: z.string().startsWith("/").default("/dev/dri/renderD128"),
  /** Video conversions for unplayable containers running at once in the app (0 = off). */
  VIDEO_TRANSCODE_MAX: z.coerce.number().int().min(0).max(MEDIA.maxConcurrency).default(TRANSCODE.maxConcurrent),
  /**
   * Metadata removed from photos and videos sent through share links (originals are never
   * changed): sensitive = location, serial numbers, names and comments (capture time and camera
   * stay), all = everything but orientation and colour, none = shared as uploaded.
   */
  SHARE_METADATA_STRIP: z.enum(["sensitive", "all", "none"]).default("sensitive"),
  /** clamd (ClamAV) host: files received through upload-only links are scanned before anyone else gets them. Unset: no scans. */
  CLAMAV_HOST: z.string().min(1).optional(),
  CLAMAV_PORT: port.default(3310),
  /** Time a scan may take before it counts as failed and is tried again (more for large files, SCAN.msPerGb). */
  CLAMAV_TIMEOUT_MS: positiveInt.default(SCAN.timeoutMs),
});

export const observabilityEnv = z.object({
  LOG_LEVEL: z.enum(["error", "warn", "info", "debug"]).optional(),
  LOG_DIR: z.string().default("/var/log/relayfiles"),
  /**
   * Which process writes the logs: its files in LOG_DIR are <name>-error.log and
   * <name>-combined.log, so the app, the worker and admin scripts never rotate each other's
   * files. The worker and scripts set it themselves (scripts/worker.mts, scripts/lib/bootstrap.mts).
   */
  LOG_SERVICE: z.enum(["app", "worker", "tools", "dav"]).default("app"),
  TLS_CERT_PATH: z.string().optional(),
});
