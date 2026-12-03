import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { DELETE as deleteAccount, PATCH as manage } from "@/app/api/admin/accounts/[id]/route";
import { GET as listAccounts } from "@/app/api/admin/accounts/route";
import { POST as cleanup } from "@/app/api/admin/cleanup/route";
import { GET as audit } from "@/app/api/admin/audit/route";
import { POST as reauth } from "@/app/api/auth/reauth/route";
import { DELETE as deleteMe } from "@/app/api/me/route";
import { GET as session } from "@/app/api/auth/session/route";
import { POST as tokenSignIn } from "@/app/api/auth/token/route";
import { GET as revealToken } from "@/app/api/me/token/route";
import { AUTH, MS } from "@/config/policy";
import type { SessionState } from "@/contracts/auth";
import type { AdminAccounts, AuditPage, CleanupResult } from "@/contracts/admin";
import { runMaintenance } from "@/server/jobs/maintenance";
import { createAdminAccount } from "@/server/services/auth.service";
import { layoutOf } from "@/server/storage/layout";
import { configuredVolumeRoot } from "@/server/storage/registry";
import { initVolume } from "@/server/storage/volume";
import { callRoute } from "../../../../test/route-call";
import { fileFixtures, randomTestIp } from "../../../../test/file-fixtures";

const { prisma, member, addFile, cleanup: done } = fileFixtures();
const admins: string[] = [];
const DAY = 86_400_000;

afterAll(async () => {
  await prisma.account.deleteMany({ where: { id: { in: admins } } });
  await done();
});

async function signedInAdmin() {
  const { account, token } = await createAdminAccount();
  admins.push(account.id);
  const res = await callRoute<SessionState>(tokenSignIn, { method: "POST", body: { token }, ip: randomTestIp() });
  return { id: account.id, cookie: res.cookie!, token };
}

/** Moves an account's sessions' sign-in time back, as if the device had been signed in that long. */
async function signedInAgo(accountId: string, ms: number) {
  await prisma.session.updateMany({ where: { accountId }, data: { createdAt: new Date(Date.now() - ms) } });
}

const exists = (path: string) => stat(path).then(() => true, () => false);

describe("admin accounts", () => {
  it("is for admins only", async () => {
    const m = await member();
    expect((await callRoute(listAccounts, { cookie: m.cookie })).status).toBe(403);
    expect((await callRoute(cleanup, { method: "POST", cookie: m.cookie })).status).toBe(403);
  });

  it("lists accounts with usage and marks this device", async () => {
    const admin = await signedInAdmin();
    const m = await member();
    await addFile(m, m.rootId, [], "a.txt", "hello", "text/plain");
    const { accounts, ttlDays } = (await callRoute<AdminAccounts>(listAccounts, { cookie: admin.cookie })).json.data;
    expect(ttlDays).toBe(14);
    expect(accounts.find((row) => row.id === m.id)).toMatchObject({ files: 1, usedBytes: "5", here: false, you: false, isAdmin: false });
    expect(accounts.find((row) => row.id === admin.id)).toMatchObject({ here: true, you: true, isAdmin: true });
  });

  it("extends, exempts and limits accounts, and keeps one admin", async () => {
    const admin = await signedInAdmin();
    const m = await member();
    const created = (await prisma.account.findUniqueOrThrow({ where: { id: m.id } })).createdAt.getTime();
    const save = (id: string, body: object) => callRoute(manage, { method: "PATCH", cookie: admin.cookie, params: { id }, body });

    expect((await save(m.id, { isAdmin: false, days: 7, reset: false, quotaGb: 10 })).status).toBe(200);
    let row = await prisma.account.findUniqueOrThrow({ where: { id: m.id } });
    expect(row.expiresAt!.getTime()).toBe(created + 21 * DAY);
    expect(row.quotaBytes).toBe(10_000_000_000n);

    await save(m.id, { isAdmin: false, days: "never", reset: false, quotaGb: null });
    row = await prisma.account.findUniqueOrThrow({ where: { id: m.id } });
    expect([row.neverExpire, row.quotaBytes]).toEqual([true, null]);
    await save(m.id, { isAdmin: false, days: "default", reset: false, quotaGb: 5 });
    expect((await prisma.account.findUniqueOrThrow({ where: { id: m.id } })).expiresAt).toBeNull();

    // Demoting every admin is refused while only one is left.
    const others = await prisma.account.findMany({ where: { isAdmin: true, id: { not: admin.id } }, select: { id: true } });
    await prisma.account.updateMany({ where: { id: { in: others.map((other) => other.id) } }, data: { isAdmin: false } });
    try {
      const last = await save(admin.id, { isAdmin: false, days: 0, reset: false, quotaGb: null });
      expect([last.status, last.json.error]).toEqual([400, "Keep at least one admin"]);
    } finally {
      await prisma.account.updateMany({ where: { id: { in: others.map((other) => other.id) } }, data: { isAdmin: true } });
    }
  });

  it("never lets two admins demoting each other at once leave no admin", async () => {
    const first = await signedInAdmin();
    const second = await signedInAdmin();
    const others = await prisma.account.findMany({ where: { isAdmin: true, id: { notIn: [first.id, second.id] } }, select: { id: true } });
    await prisma.account.updateMany({ where: { id: { in: others.map((other) => other.id) } }, data: { isAdmin: false } });
    try {
      const demote = (by: { cookie: string }, id: string) => callRoute(manage, { method: "PATCH", cookie: by.cookie, params: { id }, body: { isAdmin: false, days: 0, reset: false, quotaGb: null } });
      const results = await Promise.all([demote(first, second.id), demote(second, first.id)]);
      // The loser gets 400 (last admin) or, if the winner already committed, 403 (no longer an admin).
      expect(results.filter((res) => res.status === 200)).toHaveLength(1);
      expect(await prisma.account.count({ where: { isAdmin: true } })).toBe(1);
    } finally {
      await prisma.account.updateMany({ where: { id: { in: [...others.map((other) => other.id), first.id, second.id] } }, data: { isAdmin: true } });
    }
  });

  it("deletes members but not admins", async () => {
    const admin = await signedInAdmin();
    const m = await member();
    expect((await callRoute(deleteAccount, { method: "DELETE", cookie: admin.cookie, params: { id: admin.id } })).status).toBe(403);
    expect((await callRoute(deleteAccount, { method: "DELETE", cookie: admin.cookie, params: { id: m.id } })).status).toBe(200);
    expect(await prisma.account.findUnique({ where: { id: m.id } })).toBeNull();
  });
});

describe("cleanup", () => {
  it("deletes expired accounts and items now", async () => {
    const admin = await signedInAdmin();
    const old = await member();
    await prisma.account.update({ where: { id: old.id }, data: { createdAt: new Date(Date.now() - 20 * DAY) } });
    const m = await member();
    const gone = await addFile(m, m.rootId, [], "gone.txt", "x", "text/plain");
    await prisma.node.update({ where: { id: gone }, data: { expAt: new Date(Date.now() - DAY) } });

    const res = await callRoute<CleanupResult>(cleanup, { method: "POST", cookie: admin.cookie });
    expect(res.json.data.accounts).toBeGreaterThanOrEqual(1);
    expect(res.json.data.items).toBeGreaterThanOrEqual(1);
    expect(await prisma.account.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.node.findUnique({ where: { id: gone } })).toBeNull();
    expect(await prisma.account.findUnique({ where: { id: m.id } })).not.toBeNull();
  });

  it("empties old trash and abandoned uploads in the daily job", async () => {
    const layout = layoutOf(configuredVolumeRoot());
    await mkdir(layout.trash, { recursive: true });
    await mkdir(layout.uploads, { recursive: true });
    const oldTrash = join(layout.trash, "2020-01-01T00-00-00-000Z-acct-old.txt");
    const newTrash = join(layout.trash, `${new Date().toISOString().replace(/[:.]/g, "-")}-acct-new.txt`);
    const oldUpload = join(layout.uploads, `stale-${Date.now()}`);
    await Promise.all([writeFile(oldTrash, "x"), writeFile(newTrash, "y"), writeFile(oldUpload, "z")]);
    const longAgo = new Date(Date.now() - 30 * DAY);
    await utimes(oldUpload, longAgo, longAgo);

    const result = await runMaintenance(new Date());
    expect(result.trash).toBeGreaterThanOrEqual(1);
    expect(result.uploads).toBeGreaterThanOrEqual(1);
    expect([await exists(oldTrash), await exists(newTrash), await exists(oldUpload)]).toEqual([false, true, false]);
  });

  it("also empties the trash of a volume being drained (the moved accounts' originals)", async () => {
    const root = await mkdtemp(join(tmpdir(), "relay-volume-"));
    const id = randomUUID();
    try {
      await initVolume(root, id);
      await prisma.storageVolume.create({ data: { id, mountPath: root, status: "DRAINING" } });
      const oldTrash = join(layoutOf(root).trash, "2020-01-01T00-00-00-000Z-acct-moved");
      await mkdir(oldTrash);
      await runMaintenance(new Date());
      expect(await exists(oldTrash)).toBe(false);
    } finally {
      await prisma.storageVolume.deleteMany({ where: { id } });
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("admin sessions", () => {
  it("asks for the token again before account actions on an older session, and logs them", async () => {
    const admin = await signedInAdmin();
    const m = await member();
    await signedInAgo(admin.id, (AUTH.reauthWindowMin + 1) * MS.minute);
    const remove = () => callRoute(deleteAccount, { method: "DELETE", cookie: admin.cookie, params: { id: m.id } });
    const asked = await remove();
    expect([asked.status, asked.json.code]).toEqual([403, "REAUTH_REQUIRED"]);
    expect((await callRoute(revealToken, { cookie: admin.cookie })).json.code).toBe("REAUTH_REQUIRED");

    const ip = randomTestIp();
    expect((await callRoute(reauth, { method: "POST", cookie: admin.cookie, body: { token: "x".repeat(40) }, ip })).status).toBe(401);
    // Another account's token does not confirm this one.
    const other = await createAdminAccount();
    admins.push(other.account.id);
    expect((await callRoute(reauth, { method: "POST", cookie: admin.cookie, body: { token: other.token }, ip })).status).toBe(401);
    expect((await callRoute(reauth, { method: "POST", cookie: admin.cookie, body: { token: admin.token }, ip })).status).toBe(200);

    expect((await remove()).status).toBe(200);
    expect((await callRoute(revealToken, { cookie: admin.cookie })).status).toBe(200);
    const events = (await callRoute<AuditPage>(audit, { cookie: admin.cookie, query: `?account=${admin.id}` })).json.data.events.filter((event) => event.actorId === admin.id);
    expect(events.map((event) => [event.action, event.targetId])).toEqual([
      ["token.reveal", admin.id],
      ["account.delete", m.id],
    ]);
    expect(events[0]!.ipMasked).toMatch(/•••/);
  });

  it("pages the audit log and filters it by group and account", async () => {
    const admin = await signedInAdmin();
    const at = Date.now() - MS.minute;
    const rows = ["announcement.publish", "signup.mode", "announcement.publish", "invite.create", "announcement.publish"].map((action, index) => ({
      id: randomUUID(),
      actorId: admin.id,
      actorName: "admin",
      action,
      targetId: null,
      detail: String(index),
      ipMasked: "10.0.•••.•••",
      at: new Date(at + index),
    }));
    await prisma.auditEvent.createMany({ data: rows });
    const page = (query: string) => callRoute<AuditPage>(audit, { cookie: admin.cookie, query });

    const first = (await page(`?account=${admin.id}&limit=2`)).json.data;
    expect(first.events.map((event) => event.detail)).toEqual(["4", "3"]);
    const second = (await page(`?account=${admin.id}&limit=2&cursor=${first.nextCursor}`)).json.data;
    expect(second.events.map((event) => event.detail)).toEqual(["2", "1"]);
    const last = (await page(`?account=${admin.id}&limit=2&cursor=${second.nextCursor}`)).json.data;
    expect([last.events.map((event) => event.detail), last.nextCursor]).toEqual([["0"], null]);

    const signup = (await page(`?account=${admin.id}&group=signup`)).json.data;
    expect(signup.events.map((event) => event.action)).toEqual(["invite.create", "signup.mode"]);
    expect((await page("?group=nope")).status).toBe(400);
    expect((await page(`?cursor=${randomUUID()}`)).status).toBe(400);
    const m = await member();
    expect((await callRoute(audit, { cookie: m.cookie })).status).toBe(403);
    await prisma.auditEvent.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } });
  });

  it("ends admin sessions after AUTH.adminSessionDays, member sessions later", async () => {
    const admin = await signedInAdmin();
    const m = await member();
    await signedInAgo(admin.id, AUTH.adminSessionDays * DAY + MS.minute);
    await signedInAgo(m.id, AUTH.adminSessionDays * DAY + MS.minute);
    expect((await callRoute<SessionState>(session, { cookie: admin.cookie })).json.data.activeAccountId).toBeNull();
    expect((await callRoute<SessionState>(session, { cookie: m.cookie })).json.data.activeAccountId).toBe(m.id);
  });

  it("lets an admin delete its own account only after re-entering the token, never the last admin", async () => {
    const admin = await signedInAdmin();
    await signedInAgo(admin.id, (AUTH.reauthWindowMin + 1) * MS.minute);
    const asked = await callRoute(deleteMe, { method: "DELETE", cookie: admin.cookie });
    expect([asked.status, asked.json.code]).toEqual([403, "REAUTH_REQUIRED"]);
    expect((await callRoute(reauth, { method: "POST", cookie: admin.cookie, body: { token: admin.token }, ip: randomTestIp() })).status).toBe(200);

    const others = await prisma.account.findMany({ where: { isAdmin: true, id: { not: admin.id } }, select: { id: true } });
    await prisma.account.updateMany({ where: { id: { in: others.map((other) => other.id) } }, data: { isAdmin: false } });
    try {
      const last = await callRoute(deleteMe, { method: "DELETE", cookie: admin.cookie });
      expect([last.status, last.json.error]).toEqual([400, "Keep at least one admin"]);
    } finally {
      await prisma.account.updateMany({ where: { id: { in: others.map((other) => other.id) } }, data: { isAdmin: true } });
    }

    // Another admin exists from here on (signedInAdmin creates one per test).
    admins.push((await createAdminAccount()).account.id);
    expect((await callRoute(deleteMe, { method: "DELETE", cookie: admin.cookie })).status).toBe(200);
    expect(await prisma.account.findUnique({ where: { id: admin.id } })).toBeNull();
    const events = await prisma.auditEvent.findMany({ where: { actorId: admin.id } });
    expect(events.map((event) => [event.action, event.targetId])).toEqual([["account.delete", admin.id]]);
  });

  it("asks members for their token again on an older session, but not right after sign-up", async () => {
    const m = await member();
    expect((await callRoute(revealToken, { cookie: m.cookie })).status).toBe(200);
    const token = (await callRoute<{ token: string }>(revealToken, { cookie: m.cookie })).json.data.token;
    await signedInAgo(m.id, (AUTH.reauthWindowMin + 1) * MS.minute);
    expect((await callRoute(revealToken, { cookie: m.cookie })).json.code).toBe("REAUTH_REQUIRED");
    expect((await callRoute(reauth, { method: "POST", cookie: m.cookie, body: { token }, ip: randomTestIp() })).status).toBe(200);
    expect((await callRoute(revealToken, { cookie: m.cookie })).status).toBe(200);
  });
});
