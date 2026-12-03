import { MS } from "@/config/policy";
import { formatLeft } from "./format";

/**
 * Share setting rules from the design: expiry choices, how a saved
 * choice turns into a deletion time, and what a share page shows (state, busy level).
 */

export const EXPIRY_OPTIONS = ["5 min", "1 hour", "1 day", "7 days", "30 days", "Never"] as const;
export type ExpiryOption = (typeof EXPIRY_OPTIONS)[number];

export const EXPIRY_MS: Record<Exclude<ExpiryOption, "Never">, number> = {
  "5 min": 5 * MS.minute,
  "1 hour": MS.hour,
  "1 day": MS.day,
  "7 days": 7 * MS.day,
  "30 days": 30 * MS.day,
};

export function isExpiryOption(value: string): value is ExpiryOption {
  return (EXPIRY_OPTIONS as readonly string[]).includes(value);
}

/**
 * Deletion time after saving: a new choice starts counting now, an unchanged choice keeps
 * its time, "Never" clears it.
 */
export function nextExpiry(previous: { expiry: string; expAt: number | null }, chosen: ExpiryOption, now: number): number | null {
  if (chosen === "Never") return null;
  if (chosen === previous.expiry && previous.expAt) return previous.expAt;
  return now + EXPIRY_MS[chosen];
}

/** Longest share password accepted (argon2 hashes any length; this bounds request size). */
export const MAX_SHARE_PASSWORD_LENGTH = 128;
/**
 * Shortest new password for a share or upload link: the unlock limits slow guessing, a short
 * password still falls to a patient one. Passwords set before this rule keep working.
 */
export const MIN_SHARE_PASSWORD_LENGTH = 8;

/** A password being typed that cannot be saved yet ("" means none, which is allowed). */
export function isShortSharePassword(password: string): boolean {
  return password.length > 0 && password.length < MIN_SHARE_PASSWORD_LENGTH;
}
/** Longest note shown on a share page. */
export const MAX_SHARE_NOTE_LENGTH = 2_000;
/** Most downloads a link can be limited to. */
export const MAX_DOWNLOAD_LIMIT = 1_000_000;

// ---------------------------------------------------------------- share page rules

export type ShareStatus = "expired" | "blocked" | "private" | "locked" | "open";

export interface LinkFacts {
  /** Epoch ms of deletion, if the link expires. */
  expAt: number | null;
  burn: boolean;
  downloads: number;
  downloadLimit: number | null;
  effectiveVisibility: "private" | "public";
  hasPassword: boolean;
  /** This device entered the password. */
  unlocked: boolean;
}

/** True when a download limit is set and used up. */
export function limitHit(downloadLimit: number | null, downloads: number): boolean {
  return downloadLimit !== null && downloadLimit > 0 && downloads >= downloadLimit;
}

/** The link settings of one item on the way from the account root down to a shared item. */
export interface PathGuard {
  expAt: number | null;
  burn: boolean;
  downloads: number;
  hasPassword: boolean;
  /** This device entered that item's password. */
  unlocked: boolean;
}

export interface StrictestGuard {
  /** The earliest expiry on the way (or of the owner's account). */
  expAt: number | null;
  /** A delete-after-download item on the way was downloaded (it is deleted with all below it). */
  burnUsed: boolean;
  hasPassword: boolean;
  /** Every password on the way was entered on this device. */
  unlocked: boolean;
}

/**
 * The strictest settings on the way from the account root down to a shared item: an item is
 * only as open as every folder above it, whichever link it is reached through.
 */
export function strictestGuard(path: readonly PathGuard[], accountDeletesAt: number | null): StrictestGuard {
  const times = [accountDeletesAt, ...path.map((guard) => guard.expAt)].filter((at): at is number => at !== null);
  const locks = path.filter((guard) => guard.hasPassword);
  return {
    expAt: times.length > 0 ? Math.min(...times) : null,
    burnUsed: path.some((guard) => guard.burn && guard.downloads >= 1),
    hasPassword: locks.length > 0,
    unlocked: locks.every((guard) => guard.unlocked),
  };
}

/**
 * What a share link shows, in the design's order: expired (past its time, or a
 * delete-after-download link that was used), download limit reached, private, password, open.
 */
export function shareStatus(link: LinkFacts, now: number): ShareStatus {
  if ((link.expAt !== null && now >= link.expAt) || (link.burn && link.downloads >= 1)) return "expired";
  if (limitHit(link.downloadLimit, link.downloads)) return "blocked";
  if (link.effectiveVisibility !== "public") return "private";
  if (link.hasPassword && !link.unlocked) return "locked";
  return "open";
}

export interface BusyThresholds {
  windowMs: number;
  throttleAt: number;
  pauseAt: number;
}

/** Busy levels of an item's downloads. */
export const BUSY = { normal: 0, throttled: 1, paused: 2 } as const;
export type BusyLevel = (typeof BUSY)[keyof typeof BUSY];

export interface Busy {
  level: BusyLevel;
  /** Downloads in the window. */
  count: number;
  /** When a "Server busy" pause ends (epoch ms). */
  until: number | null;
  /** Paused by an admin rather than by traffic. */
  manual: boolean;
}

/** Busy level from recent download times. */
export function busyOf(downloadTimes: readonly number[], paused: boolean, now: number, limits: BusyThresholds): Busy {
  const recent = downloadTimes.filter((at) => now - at < limits.windowMs).sort((a, b) => b - a);
  const count = recent.length;
  if (paused) return { level: BUSY.paused, count, until: null, manual: true };
  if (count >= limits.pauseAt) return { level: BUSY.paused, count, until: recent[limits.pauseAt - 1]! + limits.windowMs, manual: false };
  if (count >= limits.throttleAt) return { level: BUSY.throttled, count, until: null, manual: false };
  return { level: BUSY.normal, count, until: null, manual: false };
}

export interface BusyBadge {
  level: Exclude<BusyLevel, typeof BUSY.normal>;
  label: string;
  tip: string;
}

/** Badge text for the File Manager (`app`) and the share page (`share`). */
export function busyBadge(busy: Busy, now: number, place: "app" | "share"): BusyBadge | null {
  if (busy.level === BUSY.normal) return null;
  const left = busy.until ? formatLeft(busy.until - now) : "";
  if (busy.level === BUSY.paused) {
    if (busy.manual) return { level: BUSY.paused, label: "Downloads paused", tip: "Downloads paused by the admin" };
    return {
      level: BUSY.paused,
      label: place === "app" ? "Server busy" : `Server busy · retry in ${left}`,
      tip: `${busy.count} downloads in the last 10 min · downloads paused for ${left}`,
    };
  }
  return { level: BUSY.throttled, label: place === "app" ? "Busy" : "Busy · slower downloads", tip: `${busy.count} downloads in the last 10 min · downloads are throttled` };
}

/** Second line of a share page row: "12 MB · Video". */
export const KIND_LABEL = { video: "Video", audio: "Audio", image: "Image", other: "File" } as const;
