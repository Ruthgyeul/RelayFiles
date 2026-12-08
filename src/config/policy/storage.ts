/** Storage volumes, database writes, migrations and backups. Part of the product policy (src/config/policy.ts). */

/** Writes that pick a random id or token, or create a row a parallel request may create too. */
export const DB_WRITE = {
  /** Tries in all when a unique index refuses the write (an id collision or a lost race). */
  uniqueRetryAttempts: 3,
} as const;

/** PostgreSQL connections of the app, the WebDAV server, the worker and the npm scripts. */
export const DB_CONNECTION = {
  /** Default for POSTGRES_POOL_MAX: connections each process keeps open at most. */
  poolMax: 10,
  /**
   * Longest one statement of the app or the WebDAV server may run. A request never needs more;
   * a runaway query (or a tree walk over corrupted parent links) ends with an error instead of
   * holding a connection. The worker and the npm scripts have no limit: a backfill, a volume
   * move waiting for running writes or `storage:fsck` may run long statements on purpose.
   */
  appStatementTimeoutSec: 30,
  /**
   * A transaction left open without a statement this long is ended by PostgreSQL (a process
   * stuck between two statements keeps no locks for good). Above STORAGE.transactionTimeoutSec,
   * which Prisma enforces first in a process that still runs.
   */
  idleInTransactionSec: 120,
} as const;

/** Quota banners and the sidebar meter (design: percent of the account's storage limit). */
export const QUOTA = {
  /** "Storage almost full" banner. */
  warnPercent: 80,
  /** "Storage is full" banner. */
  fullPercent: 95,
  /** Meter turns red, then amber, from these. */
  meterDangerPercent: 90,
  meterWarnPercent: 70,
  /** Width of the meter for unlimited accounts, and the smallest visible width. */
  unlimitedMeterPercent: 2,
  minMeterPercent: 1,
} as const;

export const STORAGE = {
  /** Directory layout version written to the volume marker (docs/runbook.md "스토리지 레이아웃"). */
  layoutVersion: 1,
  /** Free space kept on each volume; uploads are refused below it. */
  reservePercent: 5,
  /** Upper bound of STORAGE_RESERVE_PERCENT. */
  reserveMaxPercent: 50,
  /** Default owner (STORAGE_UID / STORAGE_GID) of files on the volume: the image's app user; deploy/docker-compose.yml repeats it. */
  defaultUid: 10_001,
  /** How often the volume marker file is checked, in seconds. */
  volumeWatchIntervalSec: 30,
  /**
   * Deleted items stay in the volume's trash this long before they are removed for good (the
   * daily cleanup's first run after it); until then they can be restored from "Recently deleted".
   * The default of TRASH_RETENTION_HOURS; read it through trashRetentionHours().
   */
  trashRetentionHours: 24,
  /** Longest TRASH_RETENTION_HOURS (30 days): deleted bytes keep counting toward the quota meanwhile. */
  trashRetentionMaxHours: 720,
  /**
   * Days an earlier version of a replaced file is kept (the default of FILE_VERSIONS_DAYS, read it
   * through fileVersionsDays()); 0 keeps none. Kept versions count toward the account's storage.
   */
  fileVersionsDays: 7,
  /** Expired versions removed per round of the daily cleanup. */
  fileVersionsPurgeBatch: 500,
  /** Longest FILE_VERSIONS_DAYS. */
  fileVersionsMaxDays: 365,
  /** Most items "Recently deleted" lists (newest first). */
  recentlyDeletedListMax: 1_000,
  /** Filesystem limits (ext4; the name limit is domain/names MAX_NAME_BYTES). */
  maxPathBytes: 4096,
  maxFolderDepth: 32,
  /**
   * Longest a DB transaction may stay open, in seconds. Storage transactions rename and create
   * folders on the volume, which can stall for seconds while a busy USB disk flushes writes;
   * Prisma's 5-second default then aborts the commit.
   */
  transactionTimeoutSec: 60,
  /**
   * Longest a volume move, a layout migration or `storage:fsck --fix` waits for the storage
   * transactions already running on an account or volume (they hold its write lock) before it
   * gives up, in seconds. Covers a long renumbering run (RENUMBER.transactionMsPerFile).
   */
  writeDrainTimeoutSec: 600,
  /**
   * Longest a change waits for its account's and volume's shared write locks, in seconds. They
   * are only held exclusively while a volume move or a maintenance run starts, and a waiting
   * exclusive request queues every later shared one: without this a request would hang for
   * as long as the move waits (writeDrainTimeoutSec). Past it the change fails with STORAGE_BUSY.
   */
  writeHoldWaitSec: 5,
  /**
   * Tries to lock a folder tree (a delete) or a file's folder chain (an upload linking to an
   * existing copy) that keeps changing meanwhile, before giving up.
   */
  subtreeLockAttempts: 5,
} as const;

/** Data migrations and key rotation (docs/runbook.md "마이그레이션"). */
export const MIGRATION = {
  /** Rows processed per batch; progress is saved after each batch so a run can resume. */
  batchSize: 1_000,
  /**
   * Longest one `npm run data:migrate` run holds the lock that keeps a second run (a k3s job and
   * a manual run) from processing the same batches, in hours. A longer run fails at the end and
   * the next run resumes from its cursor.
   */
  runLockHours: 24,
} as const;

/** Backup verification (deploy/scripts/verify-backup.sh, npm run backup:verify). */
export const BACKUP = {
  /** The newest dump must be at most this old: the daily backup plus some slack. */
  verifyMaxDumpAgeHours: 26,
  /**
   * Accounts, items and public links in the restored dump may be this many percent below
   * production (it is up to a day old); a bigger gap means the dump is missing data.
   */
  verifyMaxDriftPct: 20,
  /** Verification results kept for the history (one a week: a year). */
  checksKept: 52,
} as const;

/** Defaults of the offsite restic backup (deploy/scripts/offsite-backup.sh; OFFSITE_* in .env). */
export const OFFSITE = {
  /** Snapshots `restic forget` keeps: the newest per day, week and month. */
  keepDaily: 7,
  keepWeekly: 4,
  keepMonthly: 6,
  /** Share of the repository's data the weekly check downloads and verifies. */
  checkPercent: 5,
  /** Shortest repository password accepted (it encrypts every offsite copy). */
  passwordMinLength: 16,
} as const;

/** "Storage" page (where the account's space goes). */
/**
 * The integrity scrub (services/scrub.service.ts): reads stored files again and compares them
 * with their recorded SHA-256, the least recently checked first, each at most once every
 * recheckAfterDays (damaged files every run). One run stops after bytesPerRun or maxRunMinutes
 * (whichever comes first) and the next run goes on from there; batch files are
 * read from the database at a time. A run that finds more than maxUnreadable files it cannot
 * read (a volume went away) stops. keepRuns results are kept for the Server page.
 */
export const SCRUB = {
  recheckAfterDays: 30,
  bytesPerRun: 200 * 1024 ** 3,
  maxRunMinutes: 120,
  batch: 200,
  maxUnreadable: 100,
  keepRuns: 60,
  /** Damaged files named in the owner notification; the rest are counted. */
  notifyNames: 5,
  cron: "0 2 * * *",
} as const;

export const STORAGE_VIEW = {
  /** Bars for the items at the top of the root; the rest are added up as "Other". */
  maxBars: 8,
  /** Largest files listed. */
  largestFiles: 50,
  /** Files older than this with no share-link activity since are listed as "Not opened lately". */
  staleAfterDays: 180,
  staleFiles: 200,
} as const;
