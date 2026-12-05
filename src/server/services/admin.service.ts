import "server-only";
import { getEnv } from "@/config/env";
import { AUTH, FILE_REQUEST, INVITE, MS, SHARE } from "@/config/policy";
import type { AdminAccounts, CleanupResult, ManageInput } from "@/contracts/admin";
import { isExpired } from "@/domain/account";
import { applyManage } from "@/domain/admin";
import { deleteFinishedInvites } from "../repositories/server-config.repo";
import { BYTES_PER_GB } from "@/domain/quota";
import { db, type DbClient } from "../db/client";
import { ApiError } from "../http/api-error";
import { findAccountById, type AccountRow } from "../repositories/account.repo";
import { deleteExpiredApiTokens } from "../repositories/api-token.repo";
import { deleteExpiredFileRequests } from "../repositories/file-request.repo";
import { countAdmins, fileTotalsByAccount, listAccountsForAdmin, lockAdminRoles, updateAccountByAdmin } from "../repositories/admin.repo";
import { linkIdsUnder, purgeRetiredLinks, retireLinkIds } from "../repositories/link-tombstone.repo";
import { findRootFolder } from "../repositories/node.repo";
import { expiredItemIds } from "../repositories/node-share.repo";
import { purgeDeadSessions } from "../repositories/session.repo";
import { StepLog } from "../jobs/step-log";
import { deleteExpiredItems } from "./expired-items.service";
import { deleteAccount } from "./profile.service";

/** The Accounts page: every account with usage; `here` = signed in on the requesting device. */
export async function listAccounts(deviceAccountIds: readonly string[], activeAccountId: string): Promise<AdminAccounts> {
  const [accounts, totals] = await Promise.all([listAccountsForAdmin(db()), fileTotalsByAccount(db())]);
  return {
    ttlDays: getEnv("policy").ACCOUNT_TTL_DAYS,
    accounts: accounts.map((account) => {
      const total = totals.get(account.id);
      return {
        id: account.id,
        name: account.name,
        isAdmin: account.isAdmin,
        neverExpire: account.neverExpire,
        createdAt: account.createdAt.toISOString(),
        lastLoginAt: account.lastLoginAt.toISOString(),
        expiresAt: account.expiresAt?.toISOString() ?? null,
        quotaBytes: account.quotaBytes?.toString() ?? null,
        usedBytes: (total?.bytes ?? 0n).toString(),
        files: total?.files ?? 0,
        here: deviceAccountIds.includes(account.id),
        you: account.id === activeAccountId,
      };
    }),
  };
}

/** Saves the Manage dialog: role, deletion date and storage limit. There is always one admin. */
export async function manageAccount(targetId: string, input: ManageInput, now: Date): Promise<void> {
  await db().$transaction(async (tx) => {
    await lockAdminRoles(tx);
    const target = await findAccountById(tx, targetId);
    if (!target) throw new ApiError("NOT_FOUND");
    if (target.isAdmin && !input.isAdmin && (await countAdmins(tx)) <= 1) throw new ApiError("BAD_REQUEST", "Keep at least one admin");
    await saveManage(tx, target, input, now);
  });
}

async function saveManage(tx: DbClient, target: AccountRow, input: ManageInput, now: Date): Promise<void> {
  const next = applyManage(
    { createdAt: target.createdAt.getTime(), expiresAt: target.expiresAt?.getTime() ?? null, isAdmin: target.isAdmin, neverExpire: target.neverExpire },
    { isAdmin: input.isAdmin, days: input.days, reset: input.reset },
    getEnv("policy").ACCOUNT_TTL_DAYS,
    now.getTime(),
  );
  await updateAccountByAdmin(tx, target.id, {
    isAdmin: input.isAdmin,
    neverExpire: next.neverExpire,
    expiresAt: next.expiresAt === null ? null : new Date(next.expiresAt),
    quotaBytes: input.quotaGb === null ? null : BigInt(Math.round(input.quotaGb * BYTES_PER_GB)),
  });
}

/** Deletes a member account and its files (admins must be demoted first). */
export async function deleteAccountAsAdmin(targetId: string): Promise<{ name: string }> {
  const target = await findAccountById(db(), targetId);
  if (!target) throw new ApiError("NOT_FOUND");
  if (target.isAdmin) throw new ApiError("FORBIDDEN", "Admin accounts can't be deleted. Make it a member first.");
  await deleteAccount(target);
  return { name: target.name };
}

/**
 * The cleanup job (daily, and "Run cleanup now"): deletes accounts past their deletion date
 * with all their files, then items past their own expiry and used delete-after-download items,
 * then rows that only grow their tables. Each step runs on its own (`steps` collects the ones
 * that failed), so one failure never skips the rest.
 */
export async function runCleanup(now: Date, steps: StepLog = new StepLog()): Promise<CleanupResult> {
  const ttlDays = getEnv("policy").ACCOUNT_TTL_DAYS;
  const result = { accounts: 0, items: 0 };
  for (const account of (await steps.run("expired accounts", () => listAccountsForAdmin(db()))) ?? []) {
    if (!isExpired(account, ttlDays, now)) continue;
    try {
      const full = await findAccountById(db(), account.id);
      if (!full) continue;
      const root = await findRootFolder(db(), account.id);
      const links = root ? await linkIdsUnder(db(), [root.id]) : [];
      await deleteAccount(full);
      await retireLinkIds(db(), links, now);
      result.accounts++;
    } catch (error) {
      steps.fail("expired accounts", error, { accountId: account.id });
    }
  }
  const byAccount = new Map<string, string[]>();
  for (const row of (await steps.run("expired items", () => expiredItemIds(db(), null, now))) ?? []) byAccount.set(row.accountId, [...(byAccount.get(row.accountId) ?? []), row.id]);
  for (const [accountId, ids] of byAccount) {
    try {
      const owner = await findAccountById(db(), accountId);
      if (!owner) continue;
      result.items += (await deleteExpiredItems(owner, ids, now)).deleted;
    } catch (error) {
      steps.fail("expired items", error, { accountId });
    }
  }
  await steps.run("ended share links", () => purgeRetiredLinks(db(), new Date(now.getTime() - SHARE.tombstoneDays * MS.day)));
  // Signed out or past the longest session lifetime: those rows only grow the table.
  await steps.run("dead sessions", () => purgeDeadSessions(db(), new Date(now.getTime() - Math.max(AUTH.adminSessionDays, AUTH.memberSessionDays) * MS.day)));
  // Expired API tokens are refused already; the rows only clutter the profile list.
  await steps.run("expired API tokens", () => deleteExpiredApiTokens(db(), now));
  // Expired upload links answer "expired" for a while, then go (their files stay).
  await steps.run("expired upload links", () => deleteExpiredFileRequests(db(), new Date(now.getTime() - FILE_REQUEST.expiredKeptDays * MS.day)));
  // Expired and used-up invite codes stay listed for a while, then go.
  await steps.run("finished invites", () => deleteFinishedInvites(db(), new Date(now.getTime() - INVITE.keepFinishedDays * MS.day)));
  return { ...result, failed: steps.failed };
}
