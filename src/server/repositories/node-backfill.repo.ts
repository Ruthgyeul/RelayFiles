import "server-only";
import { MEDIA } from "@/config/policy";
import type { DbClient } from "../db/client";

// Batches the media and data backfills walk: files in id order, after a keyset cursor (`afterId`).

/**
 * Files the media steps may decode: not waiting for their virus scan and not found infected
 * (like queueMediaFor). Their scan queues them once it found them clean.
 */
const decodable = () => ({ scanState: { notIn: ["PENDING" as const, "FAILED" as const] } });

/** Images and videos still without a thumbnail, in id order (a keyset cursor), for the backfill script. */
export function mediaWithoutThumbs(db: DbClient, take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", kind: { in: [...MEDIA.processedKinds] }, hasThumb: false, missing: false, ...decodable(), ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
}

/** Images large enough for a viewer preview, in id order (a keyset cursor), for `media:backfill -- --previews`. */
export function imagesForPreview(db: DbClient, take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", kind: "IMAGE", missing: false, size: { gte: MEDIA.previewMinBytes }, mime: { in: [...MEDIA.previewTypes] }, ...decodable(), ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
}

/**
 * Photos and videos whose shared copy does not match `mode` (SHARE_METADATA_STRIP): none made
 * yet, one made in another mode, or one from before modes. "npm run media:backfill -- --derived".
 */
export function mediaWithStaleCopies(db: DbClient, mode: "SENSITIVE" | "ALL", take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", kind: { in: [...MEDIA.processedKinds] }, missing: false, stripFailed: false, ...decodable(), OR: [{ derivedMode: null }, { derivedMode: { not: mode } }], ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
}

/**
 * Photos and videos changed before `before` that still have no thumbnail and were never found
 * undecodable (`thumbFailedAt`), in id order after `afterId` and up to `throughId` (the daily
 * sweep walks them all, a slice a run).
 */
export function mediaMissingThumbs(db: DbClient, before: Date, take: number, afterId: string | null, throughId: string | null = null) {
  const id = { ...(afterId ? { gt: afterId } : {}), ...(throughId ? { lte: throughId } : {}) };
  return db.node.findMany({
    where: { type: "FILE", kind: { in: [...MEDIA.processedKinds] }, hasThumb: false, thumbFailedAt: null, missing: false, ...decodable(), updatedAt: { lt: before }, ...(afterId || throughId ? { id } : {}) },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
}

/** Files whose virus scan was asked for before `before` and has not run yet, oldest first (the daily sweep). */
export function scansPendingBefore(db: DbClient, before: Date, take: number) {
  return db.node.findMany({ where: { type: "FILE", scanState: "PENDING", missing: false, updatedAt: { lt: before } }, select: { id: true }, orderBy: { updatedAt: "asc" }, take });
}

/** Files without a modification time, by id, for the backfill data migration. */
export function filesWithoutModifiedAt(db: DbClient, take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", modifiedAt: null, ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true, accountId: true, createdAt: true, missing: true, account: { select: { volumeId: true } } },
    orderBy: { id: "asc" },
    take,
  });
}

/** Files without a content hash, by id, for the backfill data migration. */
export function filesWithoutSha256(db: DbClient, take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", sha256: null, ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true, accountId: true, size: true, missing: true, account: { select: { volumeId: true } } },
    orderBy: { id: "asc" },
    take,
  });
}

/** Photos and videos whose date taken was never read, by id (the release data migration queues them). */
export function mediaWithoutDateTaken(db: DbClient, take: number, afterId: string | null) {
  return db.node.findMany({
    where: { type: "FILE", kind: { in: [...MEDIA.processedKinds] }, takenAt: null, missing: false, ...decodable(), ...(afterId ? { id: { gt: afterId } } : {}) },
    select: { id: true },
    orderBy: { id: "asc" },
    take,
  });
}

/** Records a value a backfill computed. */
export async function setFileFacts(db: DbClient, nodeId: string, data: { modifiedAt?: Date; sha256?: string; takenAt?: Date }): Promise<void> {
  await db.node.update({ where: { id: nodeId }, data });
}

/** Records the modification time of many files in one statement (a backfill batch). */
export async function setModifiedTimes(db: DbClient, times: readonly { id: string; modifiedAt: Date }[]): Promise<void> {
  if (times.length === 0) return;
  const ids = times.map((time) => time.id);
  // Prisma keeps DateTime as UTC in a timestamp without time zone.
  const ats = times.map((time) => time.modifiedAt.toISOString());
  await db.$executeRaw`
    UPDATE "Node" AS n SET "modifiedAt" = v.at::timestamptz AT TIME ZONE 'UTC'
    FROM unnest(${ids}::text[], ${ats}::text[]) AS v(id, at)
    WHERE n.id = v.id`;
}
