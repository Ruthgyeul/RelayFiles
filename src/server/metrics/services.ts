import "server-only";
import { getAppEnv, getEnv } from "@/config/env";
import { MS } from "@/config/policy";
import type { ServiceRow } from "@/contracts/server-metrics";
import { formatAgo, formatClock, formatSize, plural } from "@/domain/format";
import { cronLabel } from "@/domain/server";
import { db } from "../db/client";
import { latestBackupCheck } from "../repositories/backup-check.repo";
import { countCorruptFiles, latestScrubRun } from "../repositories/scrub.repo";
import { listActiveVolumes } from "../repositories/volume.repo";
import { checkVolume } from "../storage/volume";
import { lastCleanup, workerAlive } from "./history";
import { ffmpegVersion } from "../media/ffmpeg-version";
import { ffmpegStatusText } from "@/domain/heic";
import { encoderLabel } from "@/domain/video-encoder";
import { videoEncoder } from "../media/hwaccel";

/** The last backup verification (deploy/scripts/verify-backup.sh), or a hint to set it up. */
export async function backupRow(now: Date): Promise<ServiceRow> {
  const check = await latestBackupCheck(db());
  if (!check) return { name: "Backup check", detail: "never run (deploy/scripts/verify-backup.sh, weekly cron)", status: "unknown" };
  const when = `checked ${formatAgo(check.checkedAt.getTime(), now.getTime())}`;
  if (!check.ok) return { name: "Backup check", detail: [when, ...check.problems].join(" · "), status: "failing" };
  const parts = [when];
  if (check.dumpAt) parts.push(`dump from ${formatAgo(check.dumpAt.getTime(), now.getTime())}`);
  if (check.restoreMs !== null) parts.push(`restored in ${formatClock(check.restoreMs / MS.second)}`);
  parts.push("storage matches the database");
  return { name: "Backup check", detail: parts.join(" · "), status: "healthy" };
}

/** The latest integrity scrub (SCRUB_CRON) and the files marked damaged on every account. */
export async function scrubRow(now: Date): Promise<ServiceRow> {
  const name = "Integrity check";
  const cron = getEnv("jobs").SCRUB_CRON;
  const [run, corrupt] = await Promise.all([latestScrubRun(db()), countCorruptFiles(db())]);
  const damaged = corrupt > 0 ? [`${plural(corrupt, "damaged file")} (docs/runbook.md "손상된 파일")`] : [];
  if (!run) return { name, detail: [cron === "off" ? "off (SCRUB_CRON)" : `${cronLabel(cron)} · not run yet`, ...damaged].join(" · "), status: corrupt > 0 ? "failing" : "unknown" };
  const parts = [
    cron === "off" ? "off (SCRUB_CRON)" : cronLabel(cron),
    `last run ${formatAgo(run.startedAt.getTime(), now.getTime())}`,
    `compared ${plural(run.files, "file")} (${formatSize(Number(run.bytes))})${run.complete ? ", all due" : ""}`,
    ...(run.unreadable > 0 ? [`${run.unreadable} unreadable`] : []),
    ...damaged,
  ];
  return { name, detail: parts.join(" · "), status: corrupt > 0 ? "failing" : "healthy" };
}

/** The Services card, measured, never assumed. */
export async function serviceRows(now: Date): Promise<ServiceRow[]> {
  const volumes = await listActiveVolumes(db());
  const states = await Promise.all(volumes.map((volume) => checkVolume(volume.mountPath, volume.id)));
  const offline = states.filter((state) => state.state !== "online").length;
  const [alive, cleanup, backup, scrub, ffmpeg] = await Promise.all([workerAlive(), lastCleanup(), backupRow(now), scrubRow(now), ffmpegVersion().catch(() => null)]);
  const media = ffmpegStatusText(ffmpeg);
  // Asked only with ffmpeg present: the check runs it.
  const encoder = ffmpeg ? await videoEncoder() : null;
  const jobs = getEnv("jobs");

  const cleanupDetail = [cronLabel(jobs.CLEANUP_CRON)];
  if (cleanup) cleanupDetail.push(`last run ${formatAgo(Date.parse(cleanup.at), now.getTime())}`, `removed ${cleanup.accounts} accounts, ${cleanup.items} files`);
  else cleanupDetail.push("not run yet");
  // Named steps only: the errors themselves are in the worker log.
  const cleanupFailed = cleanup?.failed ?? [];
  if (cleanupFailed.length > 0) cleanupDetail.push(`failed: ${cleanupFailed.join(", ")} (see the worker log)`);
  if (!alive) cleanupDetail.push("worker not running (npm run worker)");

  return [
    { name: "Web server", detail: `Node.js ${process.version} · ${getAppEnv().PUBLIC_URL.replace(/^https?:\/\//, "")}`, status: "running" },
    {
      name: "Media streaming",
      detail: offline === 0 ? `HTTP range requests · ${jobs.VIDEO_TRANSCODE_MAX > 0 ? "live conversion for unplayable formats" : "no transcoding"}` : `${offline} storage volume${offline === 1 ? "" : "s"} offline`,
      status: volumes.length > 0 && offline === 0 ? "running" : "offline",
    },
    { name: "Cleanup job", detail: cleanupDetail.join(" · "), status: !alive ? "stopped" : cleanupFailed.length > 0 ? "failing" : "scheduled" },
    // The app's ffmpeg; the worker runs the same binary (FFMPEG_PATH) on the same host or image.
    { name: "Media tools", detail: encoder ? `${media.detail} · ${encoderLabel(encoder)}` : media.detail, status: !ffmpeg ? "failing" : media.heic ? "healthy" : "unknown" },
    backup,
    scrub,
  ];
}
