import "server-only";
import type { DbClient } from "../db/client";

// The integrity scrub (services/scrub.service.ts): which files are due, what it found, its runs.
// Its writes use SQL of their own: a check is not a change of the file, so updatedAt stays.

/** A file the scrub compares. */
export interface ScrubFile {
  id: string;
  accountId: string;
  name: string;
  size: bigint;
  sha256: string | null;
  corruptAt: Date | null;
}

const SCRUB_FILE = { id: true, accountId: true, name: true, size: true, sha256: true, corruptAt: true } as const;

/**
 * Files on disk with a recorded hash not compared since `before` (and damaged ones, to see a
 * restored copy), never compared first, then the least recently compared (then by id).
 * `exclude*` leave out files this run could not read, and accounts whose volume it could not read.
 */
export function filesDueForScrub(
  db: DbClient,
  { before, runStartedAt, accountId, excludeIds, excludeAccounts, take }: { before: Date; runStartedAt: Date; accountId?: string; excludeIds: readonly string[]; excludeAccounts: readonly string[]; take: number },
): Promise<ScrubFile[]> {
  return db.node.findMany({
    where: {
      type: "FILE",
      missing: false,
      sha256: { not: null },
      // A damaged file is due again in every run (once: this run marks it with a later time).
      OR: [{ verifiedAt: null }, { verifiedAt: { lt: before } }, { corruptAt: { not: null }, verifiedAt: { lt: runStartedAt } }],
      ...(accountId ? { accountId } : excludeAccounts.length > 0 ? { accountId: { notIn: [...excludeAccounts] } } : {}),
      ...(excludeIds.length > 0 ? { id: { notIn: [...excludeIds] } } : {}),
    },
    select: SCRUB_FILE,
    orderBy: [{ verifiedAt: { sort: "asc", nulls: "first" } }, { id: "asc" }],
    take,
  });
}

/** The file as it is now (null when it was deleted meanwhile). */
export function scrubFileById(db: DbClient, id: string): Promise<ScrubFile | null> {
  return db.node.findFirst({ where: { id, type: "FILE" }, select: SCRUB_FILE });
}

/** Records that these files matched their hash at `at` (and clears an earlier damage mark). */
export async function markVerified(db: DbClient, ids: readonly string[], at: Date): Promise<void> {
  if (ids.length === 0) return;
  // Prisma keeps DateTime as UTC in a timestamp without time zone.
  await db.$executeRaw`
    UPDATE "Node" SET "verifiedAt" = ${at.toISOString()}::timestamptz AT TIME ZONE 'UTC', "corruptAt" = NULL
    WHERE id = ANY(${[...ids]}::text[])`;
}

/** Records that these files no longer match their hash (the first time it was found stays). */
export async function markCorrupt(db: DbClient, ids: readonly string[], at: Date): Promise<void> {
  if (ids.length === 0) return;
  await db.$executeRaw`
    UPDATE "Node" SET "verifiedAt" = ${at.toISOString()}::timestamptz AT TIME ZONE 'UTC',
      "corruptAt" = COALESCE("corruptAt", ${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')
    WHERE id = ANY(${[...ids]}::text[])`;
}

/** Files currently marked as damaged, on every account. */
export function countCorruptFiles(db: DbClient): Promise<number> {
  return db.node.count({ where: { type: "FILE", corruptAt: { not: null } } });
}

export function startScrubRun(db: DbClient, at: Date) {
  return db.scrubRun.create({ data: { startedAt: at }, select: { id: true } });
}

export async function finishScrubRun(db: DbClient, id: bigint, result: { finishedAt: Date; files: number; bytes: number; corrupt: number; unreadable: number; complete: boolean }): Promise<void> {
  await db.scrubRun.update({ where: { id }, data: { ...result, bytes: BigInt(result.bytes) } });
}

/** The newest finished run (the Server page and /metrics). */
export function latestScrubRun(db: DbClient) {
  return db.scrubRun.findFirst({ where: { finishedAt: { not: null } }, orderBy: { startedAt: "desc" } });
}

/** Keeps the newest `keep` runs. */
export async function pruneScrubRuns(db: DbClient, keep: number): Promise<void> {
  const kept = await db.scrubRun.findMany({ orderBy: { startedAt: "desc" }, take: keep, select: { id: true } });
  await db.scrubRun.deleteMany({ where: { id: { notIn: kept.map((row) => row.id) } } });
}
