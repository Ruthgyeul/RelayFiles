#!/usr/bin/env node
/**
 * Health check of the background worker (Docker Compose healthcheck, k3s livenessProbe):
 * npm run worker:health. Exits 1 when the worker heartbeat has expired, i.e. no worker with the
 * maintenance role has sampled for METRICS_SAMPLE_INTERVAL_SEC × the allowed misses. A worker
 * without that role (a media-only worker) has no heartbeat to check and always passes.
 *
 * Plain Node with ioredis, no tsx and no app code: it runs every minute next to the worker, so it
 * reads one Redis key instead of compiling the environment schema first. The defaults below repeat
 * src/config/env (scripts/worker-health.test.ts keeps them equal).
 */
import { pathToFileURL } from "node:url";
import nextEnv from "@next/env";
import { Redis } from "ioredis";

/** Defaults of the keys read here, as in src/config/env/services.ts and runtime.ts. */
export const DEFAULTS = {
  REDIS_HOST: "localhost",
  REDIS_PORT: "6379",
  REDIS_DB: "0",
  REDIS_KEY_PREFIX: "rf:v1:",
  WORKER_ROLES: "media,maintenance,notify",
};
/** The key the maintenance worker refreshes (src/server/metrics/history.ts), without the prefix. */
export const HEARTBEAT_KEY = "jobs:heartbeat";
/** The whole check gives up (and fails) after this long; the probes allow 20 s. */
const TIMEOUT_MS = 10_000;

const read = (env, key) => env[key] || DEFAULTS[key];

/** The Redis URL the app builds (redisUrlOf in src/config/env.ts). */
export function redisUrl(env) {
  if (env.REDIS_URL) return env.REDIS_URL;
  return `redis://:${encodeURIComponent(env.REDIS_PASSWORD ?? "")}@${read(env, "REDIS_HOST")}:${read(env, "REDIS_PORT")}/${read(env, "REDIS_DB")}`;
}

/** True when this process runs the maintenance role, the one that writes the heartbeat. */
export function hasHeartbeat(env) {
  return read(env, "WORKER_ROLES")
    .split(",")
    .map((role) => role.trim())
    .includes("maintenance");
}

async function main() {
  nextEnv.loadEnvConfig(process.cwd(), false, { info: () => {}, error: console.error });
  const env = process.env;
  if (!hasHeartbeat(env)) return 0;
  const redis = new Redis(redisUrl(env), { keyPrefix: read(env, "REDIS_KEY_PREFIX"), lazyConnect: true, maxRetriesPerRequest: 1, connectTimeout: TIMEOUT_MS, enableOfflineQueue: false });
  redis.on("error", () => {});
  const timer = setTimeout(() => {
    console.error("Redis did not answer in time.");
    process.exit(1);
  }, TIMEOUT_MS);
  try {
    await redis.connect();
    if ((await redis.exists(HEARTBEAT_KEY)) === 1) return 0;
    console.error("No worker heartbeat (is the worker stuck or unable to reach Redis?).");
    return 1;
  } catch {
    console.error("Could not reach Redis to read the worker heartbeat.");
    return 1;
  } finally {
    clearTimeout(timer);
    redis.disconnect();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
