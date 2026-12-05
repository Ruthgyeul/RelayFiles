import "server-only";
import { publishAccountChange } from "../events/account-events";
import { access, constants, readFile } from "node:fs/promises";
import sharp from "sharp";
import { MEDIA } from "@/config/policy";
import { LOSSLESS_STRIP_TYPES, stripImageMetadata, type StripMode } from "@/domain/image-metadata";
import { isHeicType } from "@/domain/heic";
import { canStripVideo } from "@/domain/video-metadata";
import { db } from "../db/client";
import { logger } from "../logger";
import { findAccountById } from "../repositories/account.repo";
import { findNodeForJob, updateNode } from "../repositories/node.repo";
import { setFileFacts } from "../repositories/node-backfill.repo";
import { findVolume } from "../repositories/volume.repo";
import { driverForAccount } from "../services/volume.service";
import { locationOf } from "../services/node/location";
import { checkVolume } from "../storage/volume";
import { dateTaken } from "./date-taken";
import { shareStripMode, storedStripMode } from "./strip-mode";
import { writeVideoStrippedCopy } from "./video-strip";
import { isTransientMediaError } from "./failure";
import { heicFrame, heicPublicCopy, heicSupported } from "./heic";
import { imagePreview, imageThumbnail, videoThumbnail, wantsPreview } from "./thumbnail";

/** Image types sharp can rewrite in the same format (metadata is dropped on output). */
const REENCODE: Readonly<Record<string, "gif" | "avif" | "tiff">> = { "image/gif": "gif", "image/avif": "avif", "image/tiff": "tiff" };

/**
 * Files no media step decodes: still waiting for their virus scan, or found infected. A clean
 * scan queues the file again (scan.service.ts).
 */
const awaitsScan = (row: { scanState: string }) => row.scanState === "PENDING" || row.scanState === "FAILED";

/** Whether a photo or video of this type can get a shared copy without its metadata. */
export const canStripType = (mime: string, kind: "IMAGE" | "VIDEO" = "IMAGE") =>
  kind === "VIDEO" ? canStripVideo(mime) : LOSSLESS_STRIP_TYPES.has(mime) || Object.hasOwn(REENCODE, mime) || isHeicType(mime);

/**
 * Copy of an image without location and identifying data, in the original format, and the mode
 * it was made in: lossless segment removal or rewrite for JPEG/PNG/WebP, a same-format rewrite
 * for GIF/AVIF/TIFF (which keeps nothing, so it always counts as "all"). Null when the type
 * cannot be cleaned (the share page then does not serve the image publicly as is).
 */
async function strippedCopy(path: string, mime: string, size: number, mode: StripMode): Promise<{ bytes: Uint8Array; mode: StripMode } | null> {
  if (size > MEDIA.maxStripBytes) return null;
  if (LOSSLESS_STRIP_TYPES.has(mime)) {
    const bytes = stripImageMetadata(await readFile(path), mime, mode);
    return bytes ? { bytes, mode } : null;
  }
  const format = REENCODE[mime];
  if (!format) return null;
  return { bytes: await sharp(path, { animated: format === "gif", limitInputPixels: MEDIA.maxInputPixels }).toFormat(format).toBuffer(), mode: "all" };
}

export interface MediaResult {
  thumb: boolean;
  derived: boolean;
  /** A viewer preview was stored (only when it is smaller than the original). */
  preview: boolean;
}

/**
 * Whether the original can still be read and its volume is the one mounted: then a failed
 * step blames the file. A volume that came off or a vanished original blames the storage.
 */
async function storageReadable(path: string, volumeId: string): Promise<boolean> {
  try {
    await access(path, constants.R_OK);
    const volume = await findVolume(db(), volumeId);
    return volume !== null && (await checkVolume(volume.mountPath, volume.id)).state === "online";
  } catch {
    return false;
  }
}

/**
 * Runs one step. A file that cannot be decoded is logged and skipped (not retried). A storage
 * or system failure (I/O error, full disk, volume offline, a timeout, or a decoder error while
 * the original or its volume is unreadable) is thrown, so BullMQ tries the whole job again
 * with backoff and nothing is recorded for good. So is a step stopped because the worker is
 * shutting down (`signal`): the job runs again after the restart.
 */
async function attempt<T>(step: string, nodeId: string, run: () => Promise<T>, source: { path: string; volumeId: string }, signal?: AbortSignal): Promise<T | null> {
  try {
    return await run();
  } catch (error) {
    if (signal?.aborted) throw error;
    if (isTransientMediaError(error) || !(await storageReadable(source.path, source.volumeId))) {
      logger.warn("media step failed; retrying later", { step, nodeId, error });
      throw error;
    }
    logger.warn("media step failed", { step, nodeId, error });
    return null;
  }
}

/**
 * Builds the thumbnail and the metadata-stripped copy for share links (images and videos, in
 * the SHARE_METADATA_STRIP mode; none with "none") of a file. Idempotent: reruns overwrite the
 * assets. Returns null when there is nothing to do. `signal` (the worker stopping) ends the long
 * step, a video's metadata-stripped copy, at once; the job is then tried again.
 */
export async function processMedia(nodeId: string, signal?: AbortSignal): Promise<MediaResult | null> {
  const row = await findNodeForJob(db(), nodeId);
  if (!row || row.type !== "FILE" || (row.kind !== "IMAGE" && row.kind !== "VIDEO") || awaitsScan(row)) return null;
  const account = await findAccountById(db(), row.accountId);
  if (!account) return null;
  const driver = await driverForAccount(account, "write");
  const path = await driver.localPath(await locationOf(row.accountId, row.id));
  if (!path) throw new Error("Media processing needs a local volume.");
  const mime = row.mime ?? "";
  const asset = { accountId: row.accountId, nodeId: row.id };
  const source = { path, volumeId: account.volumeId };

  // HEIC: browsers and sharp cannot decode it, so ffmpeg does once and every step below reads
  // the decoded picture. On a host whose ffmpeg is too old nothing is made (Server page says why).
  const heic = row.kind === "IMAGE" && isHeicType(mime);
  const frame = heic && (await heicSupported()) ? await attempt("decode heic", row.id, () => heicFrame(path), source) : null;
  const picture = heic ? frame : path;

  const thumb = row.kind === "VIDEO" ? await attempt("thumbnail", row.id, () => videoThumbnail(path), source) : picture ? await attempt("thumbnail", row.id, () => imageThumbnail(picture), source) : null;
  if (thumb) await driver.writeAsset({ ...asset, kind: "thumb" }, thumb);
  const size = Number(row.size);
  const stripMode = shareStripMode();
  let derivedMode: StripMode | null = null;
  if (stripMode !== "none" && heic) {
    // A JPEG keeps nothing of the original's metadata, so it satisfies every mode.
    const copy = frame ? await attempt("strip metadata", row.id, () => heicPublicCopy(frame), source) : null;
    if (copy) {
      await driver.writeAsset({ ...asset, kind: "derived" }, copy);
      derivedMode = "all";
    }
  } else if (stripMode !== "none" && row.kind === "IMAGE") {
    const copy = await attempt("strip metadata", row.id, () => strippedCopy(path, mime, size, stripMode), source);
    if (copy) {
      await driver.writeAsset({ ...asset, kind: "derived" }, copy.bytes);
      derivedMode = copy.mode;
    }
  } else if (stripMode !== "none" && row.kind === "VIDEO") {
    const made = await attempt("strip video metadata", row.id, () => writeVideoStrippedCopy(driver, asset, { path, mime, size, volumeId: account.volumeId }, stripMode, signal), source, signal);
    if (made) derivedMode = stripMode;
  }
  const derived = derivedMode !== null;
  // HEIC always gets one: the viewer cannot show the original at all.
  const preview = frame ? await attempt("preview", row.id, () => imagePreview(frame), source) : row.kind === "IMAGE" && !heic && wantsPreview(mime, size) ? await attempt("preview", row.id, () => imagePreview(path), source) : null;
  // Not smaller than the original (an already small or well-compressed file): show the original.
  const keepPreview = preview !== null && (heic || preview.length < size);
  if (keepPreview) await driver.writeAsset({ ...asset, kind: "preview" }, preview);
  const takenAt = await attempt("date taken", row.id, () => dateTaken(path, row.kind as "IMAGE" | "VIDEO"), source);

  // The file may have been deleted while it was processed; then its assets go too.
  const current = await findNodeForJob(db(), row.id);
  if (!current || current.sha256 !== row.sha256) {
    if (!current) await driver.removeAssets(row.accountId, [row.id]);
    return null;
  }
  const result = { thumb: thumb !== null, derived, preview: keepPreview };
  // A photo or video that should have been cleaned but was not (undecodable, too large, a
  // container that cannot be copied) is not tried again for every visitor: share routes answer
  // 415 for it until the file changes. Storage failures never get here (attempt throws them),
  // so they leave it "not ready" (503). With SHARE_METADATA_STRIP=none nothing is due.
  const stripFailed = stripMode !== "none" && !derived && (row.kind === "VIDEO" || canStripType(mime));
  // A date taken that could not be read this time keeps any value read before.
  await updateNode(db(), row.id, {
    hasThumb: result.thumb,
    hasDerived: derived,
    derivedMode: derivedMode ? storedStripMode(derivedMode) : null,
    stripFailed,
    ...(takenAt ? { takenAt } : {}),
    // No thumbnail came out (a file the decoders reject): the change time stays, so the file
    // leaves the daily sweep's window (requeueLostWork) instead of being tried every day.
    ...(result.thumb ? {} : { updatedAt: current.updatedAt }),
  });
  // Open pages of the owner show the new thumbnail.
  publishAccountChange(row.accountId);
  return result;
}

/**
 * Reads only the date taken of a photo or video (existing files after the release that added it;
 * thumbnails are left alone). Returns whether a date was found.
 */
export async function recordDateTaken(nodeId: string): Promise<boolean> {
  const row = await findNodeForJob(db(), nodeId);
  if (!row || row.type !== "FILE" || (row.kind !== "IMAGE" && row.kind !== "VIDEO") || awaitsScan(row)) return false;
  const account = await findAccountById(db(), row.accountId);
  if (!account) return false;
  const driver = await driverForAccount(account);
  const path = await driver.localPath(await locationOf(row.accountId, row.id));
  if (!path) throw new Error("Media processing needs a local volume.");
  const takenAt = await attempt("date taken", row.id, () => dateTaken(path, row.kind as "IMAGE" | "VIDEO"), { path, volumeId: account.volumeId });
  if (takenAt) {
    await setFileFacts(db(), row.id, { takenAt });
    // Photos places it by the date it was taken now.
    publishAccountChange(row.accountId);
  }
  return takenAt !== null;
}
