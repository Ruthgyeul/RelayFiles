import "server-only";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { MS, SCRUB } from "@/config/policy";
import { db } from "../db/client";
import { queueNotification } from "../jobs/notify-queue";
import { logger } from "../logger";
import { findAccountById } from "../repositories/account.repo";
import { filesDueForScrub, finishScrubRun, markCorrupt, markVerified, pruneScrubRuns, scrubFileById, startScrubRun, type ScrubFile } from "../repositories/scrub.repo";
import type { StorageDriver } from "../storage/driver";
import { sha256Of } from "../storage/hash";
import { locationOf } from "./node/location";
import { driverForAccount } from "./volume.service";

/**
 * The integrity scrub (docs/runbook.md "손상된 파일"): reads stored files again and compares
 * their bytes with the SHA-256 recorded at upload, so bit rot or a failing disk is found while a
 * backup still has the good copy. The least recently compared files go first; a run stops after
 * `bytesPerRun` or `maxRunMs` and the next one goes on. Hard links to the same bytes (deduplicated
 * uploads) are read once. The recorded hash is never changed: a mismatch only marks the file
 * (corruptAt), shows it to its owner and notifies the server's owner.
 */

export interface ScrubOptions {
  /** One account only (npm run storage:scrub -- --account). */
  accountId?: string;
  /** Files compared within this time are not due yet (SCRUB.recheckAfterDays; 0: every file). */
  recheckAfterMs?: number;
  bytesPerRun?: number;
  maxRunMs?: number;
}

export interface ScrubReport {
  files: number;
  bytes: number;
  corrupt: { id: string; accountId: string; name: string }[];
  unreadable: number;
  /** Every file due was compared. */
  complete: boolean;
}

type Outcome = { state: "ok"; bytesRead: number } | { state: "corrupt"; bytesRead: number } | { state: "unreadable" } | { state: "gone" };

/** An account's name and storage driver for this run (null: its volume cannot be read now). */
type Reader = { owner: string; driver: StorageDriver } | null;

class ScrubRunState {
  private readonly readers = new Map<string, Reader>();
  /** SHA-256 of the bytes behind each inode read in this run (`dev:ino`). */
  private readonly digests = new Map<string, string>();

  async reader(accountId: string): Promise<Reader> {
    if (!this.readers.has(accountId)) {
      const account = await findAccountById(db(), accountId);
      const reader = account ? await driverForAccount(account).then((driver) => ({ owner: account.name, driver }), () => null) : null;
      this.readers.set(accountId, reader);
    }
    return this.readers.get(accountId) ?? null;
  }

  /** The bytes' hash at the file's current path, and how many bytes were read for it (0: read before). */
  async digestOf(file: ScrubFile, driver: StorageDriver): Promise<{ digest: string; bytesRead: number } | null> {
    const path = await driver.localPath(await locationOf(file.accountId, file.id));
    if (!path) return null;
    const info = await stat(path);
    const inode = `${info.dev}:${info.ino}`;
    const known = this.digests.get(inode);
    if (known) return { digest: known, bytesRead: 0 };
    const digest = await sha256Of(createReadStream(path));
    this.digests.set(inode, digest);
    return { digest, bytesRead: info.size };
  }

  /** Compares one file; a mismatch is read again from its current path before it counts. */
  async check(file: ScrubFile): Promise<Outcome> {
    const reader = await this.reader(file.accountId);
    if (!reader) return { state: "unreadable" };
    try {
      const first = await this.digestOf(file, reader.driver);
      if (!first) return { state: "unreadable" };
      if (first.digest === file.sha256) return { state: "ok", bytesRead: first.bytesRead };
      // Moved, renamed or replaced while it was read: compare what is there now.
      const current = await scrubFileById(db(), file.id);
      if (!current || current.sha256 !== file.sha256) return { state: "gone" };
      this.digests.clear();
      const again = await this.digestOf(current, reader.driver);
      if (!again) return { state: "unreadable" };
      const bytesRead = first.bytesRead + again.bytesRead;
      return again.digest === file.sha256 ? { state: "ok", bytesRead } : { state: "corrupt", bytesRead };
    } catch (error) {
      logger.warn("scrub could not read a file", { nodeId: file.id, error });
      return { state: "unreadable" };
    }
  }

  ownerOf(accountId: string): string {
    return this.readers.get(accountId)?.owner ?? accountId;
  }

  isUnavailable(accountId: string): boolean {
    return this.readers.has(accountId) && this.readers.get(accountId) === null;
  }
}

/** Runs the scrub once and records the run (ScrubRun); notifies about files newly found damaged. */
export async function runScrub(options: ScrubOptions = {}): Promise<ScrubReport> {
  const started = new Date();
  const bytesPerRun = options.bytesPerRun ?? SCRUB.bytesPerRun;
  const deadline = started.getTime() + (options.maxRunMs ?? SCRUB.maxRunMinutes * MS.minute);
  const dueBefore = new Date(started.getTime() - (options.recheckAfterMs ?? SCRUB.recheckAfterDays * MS.day));
  const run = await startScrubRun(db(), started);
  const state = new ScrubRunState();
  const report: ScrubReport = { files: 0, bytes: 0, corrupt: [], unreadable: 0, complete: false };
  const newlyCorrupt: ScrubFile[] = [];
  const skipped = new Set<string>();
  const unavailable = new Set<string>();
  let stop = false;
  while (!stop) {
    const batch = await filesDueForScrub(db(), { before: dueBefore, runStartedAt: started, accountId: options.accountId, excludeIds: [...skipped], excludeAccounts: [...unavailable], take: SCRUB.batch });
    if (batch.length === 0) {
      report.complete = true;
      break;
    }
    const verified: string[] = [];
    const corrupt: string[] = [];
    for (const file of batch) {
      if (report.bytes >= bytesPerRun || Date.now() >= deadline || report.unreadable > SCRUB.maxUnreadable) {
        stop = true;
        break;
      }
      const outcome = await state.check(file);
      if (outcome.state === "unreadable" || outcome.state === "gone") {
        skipped.add(file.id);
        if (state.isUnavailable(file.accountId)) unavailable.add(file.accountId);
        if (outcome.state === "unreadable") report.unreadable++;
        continue;
      }
      report.files++;
      report.bytes += outcome.bytesRead;
      if (outcome.state === "ok") verified.push(file.id);
      else {
        corrupt.push(file.id);
        report.corrupt.push({ id: file.id, accountId: file.accountId, name: file.name });
        if (!file.corruptAt) newlyCorrupt.push(file);
      }
    }
    const at = new Date();
    await markVerified(db(), verified, at);
    await markCorrupt(db(), corrupt, at);
  }
  await finishScrubRun(db(), run.id, { finishedAt: new Date(), files: report.files, bytes: report.bytes, corrupt: report.corrupt.length, unreadable: report.unreadable, complete: report.complete });
  await pruneScrubRuns(db(), SCRUB.keepRuns).catch((error: unknown) => logger.warn("old scrub runs not removed", { error }));
  if (newlyCorrupt.length > 0) {
    logger.error("scrub found damaged files", { count: newlyCorrupt.length, nodeIds: newlyCorrupt.map((file) => file.id) });
    const files = newlyCorrupt.slice(0, SCRUB.notifyNames).map((file) => ({ owner: state.ownerOf(file.accountId), item: file.name }));
    await queueNotification({ kind: "file-corrupt", files, count: newlyCorrupt.length }, `file-corrupt-${run.id}`);
  }
  return report;
}
