import { realpathSync } from "node:fs";
import path from "node:path";

/** What the guard reads: the loaded environment and the directories test data may live under. */
export interface GuardInput {
  env: Record<string, string | undefined>;
  /** The checkout the tests run from (process.cwd()). */
  cwd: string;
  /** The system temporary directory (os.tmpdir()). */
  tmpdir: string;
  /** Resolves symlinks of an existing path (fs.realpathSync); throws when the path is missing. */
  realpath?: (target: string) => string;
}

/** Same defaults as src/config/env/storage.ts and src/config/env/services.ts. */
const DEFAULT_STORAGE_ROOT = "./.data/relayfilesDB";
const DEFAULT_HOST = "localhost";

const LOOPBACK_NAMES = new Set(["localhost", "::1", "[::1]"]);
const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;

function isLoopback(host: string): boolean {
  return LOOPBACK_NAMES.has(host.toLowerCase()) || LOOPBACK_V4.test(host);
}

/** The host a connection string names, or null when it does not parse (or names none, a socket). */
function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** The host the app connects to: the explicit URL when set, otherwise the host setting (as env.ts builds it). */
function effectiveHost(url: string | undefined, host: string | undefined): string | null {
  return url ? hostOf(url) : host || DEFAULT_HOST;
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * `target` with the symlinks of its longest existing ancestor resolved, so a link inside the
 * checkout that points at a mounted disk is judged by where it leads.
 */
function resolveExisting(target: string, realpath: (target: string) => string): string {
  const rest: string[] = [];
  let current = target;
  for (;;) {
    try {
      return path.join(realpath(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/** /tmp as well as os.tmpdir(), which is elsewhere on macOS (some tests register volumes under /tmp). */
const SYSTEM_TMP = "/tmp";

/** Whether test data under `dir` stays inside the checkout or a temporary directory (after symlinks). */
function isTestPlace(dir: string, { cwd, tmpdir, realpath = realpathSync.native }: Omit<GuardInput, "env">): boolean {
  const resolved = resolveExisting(path.resolve(cwd, dir), realpath);
  return [cwd, tmpdir, SYSTEM_TMP].some((allowed) => isInside(resolved, resolveExisting(path.resolve(allowed), realpath)));
}

/**
 * Why integration tests must not run with this environment, or null when they may. The tests
 * create and delete accounts, files, volumes and Redis keys, so they refuse a production `.env`
 * (NODE_ENV=production), a PostgreSQL or Redis on another machine (only loopback addresses), and
 * a storage root outside the checkout or the temporary directory (a real disk such as
 * /mnt/relayfilesDB, also through a symlink).
 */
export function integrationRefusal(input: GuardInput): string | null {
  const { env } = input;
  if (env.NODE_ENV === "production") {
    return "NODE_ENV is production: integration tests delete data, run them against a development .env";
  }
  const databaseHost = effectiveHost(env.DATABASE_URL, env.POSTGRES_HOST);
  if (!databaseHost || !isLoopback(databaseHost)) {
    return `PostgreSQL (${databaseHost ?? "DATABASE_URL"}) is not on this machine: integration tests create and delete rows, point DATABASE_URL or POSTGRES_HOST at a local development database`;
  }
  const redisHost = effectiveHost(env.REDIS_URL, env.REDIS_HOST);
  if (!redisHost || !isLoopback(redisHost)) {
    return `Redis (${redisHost ?? "REDIS_URL"}) is not on this machine: integration tests delete keys such as the worker heartbeat, point REDIS_URL or REDIS_HOST at a local development Redis`;
  }
  const storageRoot = env.STORAGE_ROOT || DEFAULT_STORAGE_ROOT;
  if (!isTestPlace(storageRoot, input)) {
    return `STORAGE_ROOT (${path.resolve(input.cwd, storageRoot)}) is outside the checkout and the temporary directory: integration tests write and delete files there`;
  }
  return null;
}

/**
 * Why integration tests must not run with these registered volumes, or null when they may: new
 * test accounts go to any active volume, so every volume must be a test place like STORAGE_ROOT.
 */
export function volumeRefusal(mountPaths: readonly string[], places: Omit<GuardInput, "env">): string | null {
  const outside = mountPaths.filter((mountPath) => !isTestPlace(mountPath, places));
  if (outside.length === 0) return null;
  return `the database has volumes outside the checkout and the temporary directory (${outside.join(", ")}): integration tests write and delete files on them, use a development database without them`;
}
