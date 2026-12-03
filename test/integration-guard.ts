import path from "node:path";

/** What the guard reads: the loaded environment and the directories test data may live under. */
export interface GuardInput {
  env: Record<string, string | undefined>;
  /** The checkout the tests run from (process.cwd()). */
  cwd: string;
  /** The system temporary directory (os.tmpdir()). */
  tmpdir: string;
}

/** Same default as `STORAGE_ROOT` in src/config/env/storage.ts. */
const DEFAULT_STORAGE_ROOT = "./.data/relayfilesDB";

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Why integration tests must not run with this environment, or null when they may. The tests
 * create and delete accounts, files and volumes, so they refuse a production `.env`
 * (NODE_ENV=production) and a storage root outside the checkout or the temporary directory
 * (a real disk such as /mnt/relayfilesDB).
 */
export function integrationRefusal({ env, cwd, tmpdir }: GuardInput): string | null {
  if (env.NODE_ENV === "production") {
    return "NODE_ENV is production: integration tests delete data, run them against a development .env";
  }
  const storageRoot = path.resolve(cwd, env.STORAGE_ROOT || DEFAULT_STORAGE_ROOT);
  if (!isInside(storageRoot, cwd) && !isInside(storageRoot, tmpdir)) {
    return `STORAGE_ROOT (${storageRoot}) is outside the checkout and the temporary directory: integration tests write and delete files there`;
  }
  return null;
}
