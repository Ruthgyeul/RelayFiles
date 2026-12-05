/** Deployment defaults (Nginx, Redis, k3s) and response headers. Part of the product policy (src/config/policy.ts). */
import { API, DAV } from "./accounts";

/** k3s deployment (deploy/scripts/k3s/deploy.sh). */
export const K3S = {
  /** App replicas on the one storage node; more add memory, not storage throughput. */
  maxAppReplicas: 4,
  /** Media workers on other nodes (deploy/k3s/media.yaml.template): one per Pi is the intent. */
  maxMediaReplicas: 8,
  /** Media jobs one of those workers runs at once (K3S_MEDIA_CONCURRENCY): a Pi converts one video at a time well. */
  mediaConcurrency: 1,
  /**
   * What the scheduler reserves for each pod on the storage node (K3S_*_REQUEST): with requests
   * the app, the worker and a rolling update's second app pod fit on a 4-core N95 together, and
   * PostgreSQL is not the first pod evicted when memory runs short. Limits stay APP_CPUS etc.
   */
  appCpuRequest: 0.5,
  appMemoryRequest: "512M",
  workerCpuRequest: 0.25,
  workerMemoryRequest: "512M",
  /** Above PostgreSQL's use (1GB shared buffers, 256MB maintenance_work_mem, backends): a pod past its request is evicted first. */
  postgresMemoryRequest: "2G",
} as const;

/** Defaults of the container limits (compose and k3s; the *_MEMORY_MAX, *_CPUS and DOCKER_LOG_* keys). */
export const CONTAINERS = {
  appMemory: "2G",
  appCpus: 3,
  workerMemory: "2G",
  workerCpus: 2,
  /** clamd (compose profile clamav): the virus signatures take about 1.5 GB. */
  clamavMemory: "2G",
  davMemory: "512M",
  /** k3s media workers on other nodes: one video conversion on a Pi. */
  mediaMemory: "1G",
  mediaCpus: 2,
  /** json-file log rotation: size per file and files kept. */
  logMaxSize: "10m",
  logMaxFiles: 5,
} as const;

/** What the release and backup scripts keep (defaults of BACKUP_KEEP, IMAGE_KEEP). */
export const RETENTION = {
  /** Database dumps in DATA_DIR/backups. */
  backups: 14,
  /** Release image tags autoclean.sh leaves (how far back rollback.sh can go). */
  images: 3,
} as const;

/**
 * PostgreSQL as the deployment files start it (docker compose, k3s) on the N95 (16 GB, shared with
 * the app, the worker and the page cache of the files): defaults of the POSTGRES_* tuning keys.
 */
export const POSTGRES_SERVER = {
  /** Its own page cache: a quarter of what is left after the app and the worker. */
  sharedBuffers: "1GB",
  /** What the planner may assume the OS caches for it (shared buffers plus part of the page cache). */
  effectiveCacheSize: "4GB",
  /** Per sort or hash step of a query: the tree walks and searches stay in memory. */
  workMem: "16MB",
  /** VACUUM, CREATE INDEX and the restore of a dump. */
  maintenanceWorkMem: "256MB",
  /** /dev/shm for parallel queries (Docker's 64 MB fails them with "could not resize shared memory"). */
  shmSize: "256M",
  /** Seconds to write its shutdown checkpoint before it is killed (and has to recover on the next start). */
  stopGraceSec: 60,
} as const;

/** Redis as the deployment files start it (docker compose, k3s). */
export const REDIS_SERVER = {
  /** Default for REDIS_MAXMEMORY_MB: queues, limits and reservations take a few MB on this server. */
  maxMemoryMb: 256,
} as const;

/** Defaults of the Nginx request limits (deploy env NGINX_*; both Nginx templates use them). */
export const NGINX = {
  /** Largest request body; tus chunks (UPLOAD_CHUNK_SIZE_MB, at most 95) must fit. */
  maxBodyMb: 100,
  /** Upper bound of NGINX_MAX_BODY_MB: a larger request body only means a typo. */
  maxBodyLimitMb: 1_024,
  /**
   * Largest body of every other request (JSON, forms): a long list of ids for a move or a
   * delete stays far below it, a stray upload to the wrong URL does not.
   */
  requestBodyMb: 2,
  /** Open connections per client address: parallel downloads, video ranges and live updates fit. */
  connPerAddress: 100,
  /** Memory the Nginx container may use (compose mem_limit, k3s limit); files go out with sendfile. */
  memoryMax: "256M",
  /** Sign-in and account requests per client address per minute, and the burst allowed above it. */
  authRatePerMin: 20,
  authBurst: 20,
  /** Upload preparations per client address per minute, and the burst allowed above it. */
  uploadRatePerMin: 60,
  uploadBurst: 30,
  /** New tus uploads (one per file) per address: a folder of small files sends many in a row. */
  tusRatePerMin: 600,
  tusBurst: 120,
  /**
   * Personal API token requests (/api/v1/, /metrics) per client address per minute, and the burst:
   * one token's own limit (API.requestsPerMinute), enforced before argon2 checks the token.
   */
  apiRatePerMin: API.requestsPerMinute,
  apiBurst: 60,
  /**
   * WebDAV requests (/dav/) per client address per minute, and the burst: one token's own limit
   * (DAV.requestsPerMinute), enforced before argon2 checks the token like the API zone. File
   * managers list many folders at once when a drive is opened, hence the larger burst.
   */
  davRatePerMin: DAV.requestsPerMinute,
  davBurst: 300,
} as const;

export const HEADERS = {
  /** Default for HSTS_MAX_AGE_SEC: one year, the minimum browsers' preload lists accept. */
  hstsMaxAgeSec: 365 * 24 * 60 * 60,
  /** Largest CSP violation report the app reads; browsers send a few hundred bytes. */
  cspReportMaxBytes: 16 * 1024,
  /** The same violation (directive + blocked resource) is logged at most once per this window. */
  cspReportDedupeSec: 60 * 60,
  /** Violations read from one report body (a page reports a handful; the rest is ignored). */
  cspReportMaxPerBody: 10,
  /** Report bodies taken per address and window (cspReportWindowSec); more are dropped unread. */
  cspReportsPerAddress: 60,
  cspReportWindowSec: 60 * 60,
  /** Violation log lines per window from all reporters together, so reports cannot flood the logs. */
  cspReportLogLinesPerWindow: 200,
} as const;
