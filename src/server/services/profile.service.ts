import "server-only";
import { shareStripMode } from "../media/strip-mode";
import { getEnv } from "@/config/env";
import { ACCOUNT, MS } from "@/config/policy";
import type { DeviceDto, Preferences, ProfileData } from "@/contracts/profile";
import { dailySeries, deletionDate, deviceLocation, maskToken } from "@/domain/account";
import { db, type DbClient } from "../db/client";
import { ApiError } from "../http/api-error";
import { logger } from "../logger";
import { deleteAccountRow, findLinkNotifyOwner, lastLoginOf, updatePreferences, type AccountRow } from "../repositories/account.repo";
import { countAdmins, lockAdminRoles } from "../repositories/admin.repo";
import { linkIdsUnder, retireLinkIds } from "../repositories/link-tombstone.repo";
import { findRootFolder } from "../repositories/node.repo";
import { expiredItemIds } from "../repositories/node-share.repo";
import { accountUsage, contentCounts } from "../repositories/node-usage.repo";
import { listAccountSessions, revokeAccountSession, revokeOtherSessions } from "../repositories/session.repo";
import { trafficSince } from "../repositories/traffic.repo";
import { listApiTokens } from "./api-token.service";
import { revealToken } from "./auth.service";
import { deleteExpiredItems } from "./expired-items.service";
import { driverForAccount, withAccountWrite } from "./volume.service";
import { notifyEnabled } from "../jobs/notify-queue";


export async function listDevices(accountId: string, currentSessionId: string): Promise<DeviceDto[]> {
  const sessions = await listAccountSessions(db(), accountId);
  const devices = sessions.map((session) => ({
    id: session.id,
    os: session.os,
    browser: session.browser,
    location: deviceLocation(session.country, session.city),
    ipMasked: session.ipMasked,
    lastSeenAt: session.lastSeenAt.toISOString(),
    current: session.id === currentSessionId,
  }));
  // This device first, then most recently used (design order).
  return devices.sort((a, b) => Number(b.current) - Number(a.current));
}

/** Everything the My Profile page shows. */
export async function profileOf(account: AccountRow, currentSessionId: string, now: Date = new Date()): Promise<ProfileData> {
  const ttlDays = getEnv("policy").ACCOUNT_TTL_DAYS;
  const from = new Date(now.getTime() - (ACCOUNT.trafficDays - 1) * MS.day);
  const [token, usage, counts, traffic, devices, lastLoginAt, apiTokens, notifyLinkEvents] = await Promise.all([
    revealToken(account.id),
    accountUsage(db(), account.id),
    contentCounts(db(), account.id),
    trafficSince(db(), account.id, new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()))),
    listDevices(account.id, currentSessionId),
    lastLoginOf(db(), account.id),
    listApiTokens(account.id),
    findLinkNotifyOwner(db(), account.id).then((row) => row?.notifyLinkEvents),
  ]);
  const days = dailySeries(traffic, ACCOUNT.trafficDays, now);
  return {
    account: {
      id: account.id,
      name: account.name,
      isAdmin: account.isAdmin,
      neverExpire: account.neverExpire,
      extended: account.expiresAt !== null,
      createdAt: account.createdAt.toISOString(),
      lastLoginAt: (lastLoginAt ?? now).toISOString(),
      deletesAt: deletionDate(account, ttlDays)?.toISOString() ?? null,
      ttlDays,
      quotaBytes: account.quotaBytes?.toString() ?? null,
      stripMetadataOnShare: account.stripMetadataOnShare,
      notifyLinkEvents: notifyLinkEvents ?? false,
    },
    notifyAvailable: notifyEnabled(),
    shareStripMode: shareStripMode(),
    shareDailyCapGb: getEnv("policy").SHARE_DAILY_BYTES_CAP_GB ?? null,
    maskedToken: maskToken(token),
    usage: { usedBytes: usage.usedBytes.toString(), ...counts },
    traffic: { total: days.reduce((sum, bytes) => sum + bytes, 0n).toString(), days: days.map(String) },
    devices,
    apiTokens,
  };
}

/** Signs one other device out; returns which device it was (for the security log). */
export async function signOutDevice(accountId: string, sessionId: string): Promise<{ os: string; browser: string }> {
  const device = await revokeAccountSession(db(), accountId, sessionId, new Date());
  if (!device) throw new ApiError("NOT_FOUND");
  return device;
}

export async function signOutOtherDevices(accountId: string, currentSessionId: string): Promise<{ signedOut: number }> {
  return { signedOut: await revokeOtherSessions(db(), accountId, currentSessionId, new Date()) };
}

export async function savePreferences(accountId: string, preferences: Preferences): Promise<Preferences> {
  await updatePreferences(db(), accountId, preferences);
  return preferences;
}

/** "Purge now": deletes this account's expired items right away (the cleanup job does it daily). */
export async function purgeExpired(owner: AccountRow, now: Date): Promise<{ deleted: number }> {
  const ids = (await expiredItemIds(db(), owner.id, now)).map((row) => row.id);
  if (ids.length === 0) return { deleted: 0 };
  return deleteExpiredItems(owner, ids, now);
}

/**
 * "Delete account" on My Profile. The last admin cannot delete itself: the instance would be
 * left without anyone able to manage accounts, sign-ups or storage.
 */
export async function deleteOwnAccount(owner: AccountRow): Promise<void> {
  await deleteAccount(owner, {
    guard: async (tx) => {
      if (!owner.isAdmin) return;
      // Serialized with demotions and other admins' deletions (lockAdminRoles).
      await lockAdminRoles(tx);
      if ((await countAdmins(tx)) <= 1) throw new ApiError("BAD_REQUEST", "Keep at least one admin");
    },
  });
}

/**
 * Deletes the account with its token, sessions and every file; `guard` runs first in the same
 * transaction and may refuse. The account folder goes to the volume's trash (purged later), so
 * a failed database delete can be undone. `retireLinksAt`: every share link of the account is
 * remembered as ended at that time, in the same transaction (an account that expired).
 */
export async function deleteAccount(owner: AccountRow, { guard, retireLinksAt }: { guard?: (tx: DbClient) => Promise<void>; retireLinksAt?: Date } = {}): Promise<void> {
  const driver = await driverForAccount(owner, "write");
  await withAccountWrite(owner, driver, async (tx, undo) => {
    await guard?.(tx);
    const root = retireLinksAt ? await findRootFolder(tx, owner.id) : null;
    const links = root ? await linkIdsUnder(tx, [root.id]) : [];
    await deleteAccountRow(tx, owner.id);
    if (retireLinksAt) await retireLinkIds(tx, links, retireLinksAt);
    const location = { accountId: owner.id, segments: [] };
    const trashed = await driver.moveToTrash(location);
    undo.push("restore account folder", () => driver.restoreFromTrash(trashed, location));
  });
  await driver.removeAccountAssets(owner.id).catch((error: unknown) => logger.warn("account assets not removed", { error }));
}
