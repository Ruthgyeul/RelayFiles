import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, describe, expect, it, vi } from "vitest";
import { GET as shareDownload } from "@/app/api/share/[linkId]/files/[id]/download/route";
import { GET as shareHls } from "@/app/api/share/[linkId]/files/[id]/hls/[segment]/route";
import { GET as shareStream } from "@/app/api/share/[linkId]/files/[id]/stream/route";
import { GET as sharePreview } from "@/app/api/share/[linkId]/files/[id]/preview/route";
import { GET as shareThumb } from "@/app/api/share/[linkId]/files/[id]/thumb/route";
import { POST as unlock } from "@/app/api/share/[linkId]/unlock/route";
import { GET as shareZip, HEAD as shareZipCheck } from "@/app/api/share/[linkId]/zip/route";
import { getEnv } from "@/config/env";
import { DOCUMENT_PREVIEW, IMMUTABLE_CACHE, MEDIA, SHARE } from "@/config/policy";
import { PREFETCH_HEADER } from "@/contracts/api";
import { newLinkId, newNodeId } from "@/domain/ids";
import { exifDateTaken } from "@/domain/media-date";
import { hash } from "@node-rs/argon2";
import { SESSION_COOKIE } from "@/server/auth/session-cookie";
import { closeQueues } from "@/server/jobs/queue";
import { processMedia } from "@/server/media/process";
import { endHlsSessions } from "@/server/media/hls-session";
import { runningTranscodes } from "@/server/media/transcode";
import { getFolderView } from "@/server/services/node.service";
import { zipItems } from "@/server/services/zip.service";
import { retiredSharePage, sharePage } from "@/server/share/share-view";
import { purgeExpired } from "@/server/services/profile.service";
import { deleteExpiredItems } from "@/server/services/expired-items.service";
import { LocalVolumeDriver } from "@/server/storage/local-volume";
import { findAccountById } from "@/server/repositories/account.repo";
import { purgeRetiredLinks } from "@/server/repositories/link-tombstone.repo";
import { cookieSecrets } from "@/server/auth/keys";
import { decodeUnlocks, UNLOCK_COOKIE, type Unlocks } from "@/server/share/unlock-cookie";
import { VISITOR_COOKIE } from "@/server/share/visitor-cookie";
import { redis } from "@/server/redis";
import { layoutOf } from "@/server/storage/layout";
import { configuredVolumeRoot } from "@/server/storage/registry";
import { fileFixtures, randomTestIp, type FixtureMember } from "../../../../test/file-fixtures";

const { prisma, member, addFile, cleanup } = fileFixtures();
const noViewer = { accountIds: [], unlocks: new Map() as Unlocks, visitorId: null };

afterAll(async () => {
  await endHlsSessions();
  await closeQueues();
  await cleanup();
});

const visitorIp = randomTestIp;

/** A request from a visitor (no account) or, with `owner`, from the owner's device. */
async function visit<P>(handler: (req: NextRequest, ctx: { params: Promise<P> }) => Promise<Response>, path: string, params: P, options: { owner?: FixtureMember; cookies?: string[]; headers?: Record<string, string>; method?: string; body?: unknown; ip?: string } = {}) {
  const cookies = [...(options.cookies ?? []), ...(options.owner ? [`${SESSION_COOKIE}=${options.owner.cookie}`] : [])];
  const headers = new Headers({ "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1", "x-real-ip": options.ip ?? visitorIp(), ...options.headers });
  if (cookies.length) headers.set("cookie", cookies.join("; "));
  if (options.body !== undefined) headers.set("content-type", "application/json");
  const req = new NextRequest(`http://localhost${path}`, { method: options.method ?? "GET", headers, body: options.body === undefined ? undefined : JSON.stringify(options.body) });
  return handler(req, { params: Promise.resolve(params) });
}

async function folder(m: FixtureMember, parentId: string, name: string, data: Record<string, unknown> = {}) {
  const id = newNodeId();
  const linkId = newLinkId();
  await prisma.node.create({ data: { id, accountId: m.id, parentId, type: "FOLDER", name, linkId, ...data } });
  return { id, linkId };
}

/** A photo with the owner's name ("RelayCam", removed in every mode) and when it was taken (kept in the default mode). */
const cameraJpeg = () =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: "#f5b400" } })
    .jpeg()
    .withExif({ IFD0: { Make: "Pocket", Model: "Pocket 9", Artist: "RelayCam" }, IFD2: { DateTimeOriginal: "2024:05:01 13:22:10" } })
    .toBuffer();

/** SHARE_METADATA_STRIP for this test process (the parsed env is cached). */
function stripMode(mode: "sensitive" | "all" | "none") {
  (getEnv("jobs") as { SHARE_METADATA_STRIP: string }).SHARE_METADATA_STRIP = mode;
}

/** Trip (public, with a note) → a.txt, photo.jpg, Day1/b.txt, Hidden (private)/secret.txt. */
async function sharedTrip(data: Record<string, unknown> = {}) {
  const m = await member();
  const trip = await folder(m, m.rootId, "Trip", { visibility: "PUBLIC", note: "Pictures from the weekend", ...data });
  const a = await addFile(m, trip.id, ["Trip"], "a.txt", "alpha", "text/plain");
  const photo = await addFile(m, trip.id, ["Trip"], "photo.jpg", await cameraJpeg(), "image/jpeg", "IMAGE");
  const day = await folder(m, trip.id, "Day1");
  const b = await addFile(m, day.id, ["Trip", "Day1"], "b.txt", "bravo", "text/plain");
  const hidden = await folder(m, trip.id, "Hidden", { visibility: "PRIVATE" });
  const secret = await addFile(m, hidden.id, ["Trip", "Hidden"], "secret.txt", "classified", "text/plain");
  return { m, trip, a, photo, day, b, hidden, secret };
}

const fileParams = (linkId: string, id: string) => ({ linkId, id });
/** The unlocks in an `rf_sh=<value>` pair, as the share page would read them. */
const decodeUnlocksForTest = (pair: string) => decodeUnlocks(pair.slice(pair.indexOf("=") + 1), cookieSecrets(), Date.now());
/** The `rf_dv=<id>` pair a response set (the browser that a counted download start belongs to). */
const visitorCookie = (res: Response) => res.headers.getSetCookie().find((line) => line.startsWith(`${VISITOR_COOKIE}=`))!.split(";")[0]!;
const path = (linkId: string, id: string, mode: string) => `/api/share/${linkId}/files/${id}/${mode}`;

describe("share page", () => {
  it("lists only what visitors may see, with sizes, tags and the note", async () => {
    const { trip, hidden, day } = await sharedTrip({ downloadLimit: 5 });
    const result = (await sharePage(trip.linkId, null, noViewer, Date.now()))!;
    expect(result.page.status).toBe("open");
    expect(result.page.owner).toBeNull();
    const view = result.page.view!;
    expect(view.items.map((item) => item.name)).toEqual(["Day1", "a.txt", "photo.jpg"]);
    expect(view.items[0]).toMatchObject({ type: "folder", itemCount: 1, size: "5" });
    expect(view.note).toBe("Pictures from the weekend");
    expect(view.tags.map((tag) => tag.label)).toEqual(["0 / 5 downloads"]);
    expect(view.crumbs.map((crumb) => crumb.name)).toEqual(["Trip"]);

    const sub = (await sharePage(trip.linkId, day.id, noViewer, Date.now()))!.page.view!;
    expect([sub.folder.name, sub.note, sub.crumbs.map((crumb) => crumb.name)]).toEqual(["Day1", null, ["Trip", "Day1"]]);
    expect(await sharePage(trip.linkId, hidden.id, noViewer, Date.now())).toBeNull();
    expect(await sharePage(newLinkId(), null, noViewer, Date.now())).toBeNull();
  });

  it("shows expired, blocked, private and password states in the design's order", async () => {
    const now = Date.now();
    const statusOf = async (data: Record<string, unknown>) => {
      const { trip } = await sharedTrip(data);
      return (await sharePage(trip.linkId, null, noViewer, now))!.page.status;
    };
    expect(await statusOf({ expAt: new Date(now - 1_000) })).toBe("expired");
    expect(await statusOf({ burn: true, downloads: 1 })).toBe("expired");
    expect(await statusOf({ downloadLimit: 2, downloads: 2 })).toBe("blocked");
    expect(await statusOf({ visibility: "INHERIT" })).toBe("private");
    expect(await statusOf({ passwordHash: await hash("open sesame") })).toBe("locked");
  });

  it("hides a private link from everyone but its owner, whatever else is true of it", async () => {
    const now = Date.now();
    for (const data of [{ expAt: new Date(now - 1_000) }, { burn: true, downloads: 1 }, { downloadLimit: 1, downloads: 1 }]) {
      const { m, trip, a } = await sharedTrip({ ...data, visibility: "PRIVATE" });
      // To a visitor it looks like a link that does not exist (no "expired" card, no 410 or 403).
      expect((await sharePage(trip.linkId, null, noViewer, now))!.page.status).toBe("private");
      const download = await visit(shareDownload, `/api/share/${trip.linkId}/files/${a}/download`, { linkId: trip.linkId, id: a });
      expect(download.status, JSON.stringify(data)).toBe(404);
      const unlocked = await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: "guess" } });
      expect(unlocked.status).toBe(404);
      // The owner still sees why the link is closed.
      const owner = { ...noViewer, accountIds: [m.id] };
      expect((await sharePage(trip.linkId, null, owner, now))!.page.status).not.toBe("private");
    }
  });

  it("still says a link expired after its items were deleted", async () => {
    const { m, trip, a } = await sharedTrip({ expAt: new Date(Date.now() - 1_000) });
    const linkOf = async (id: string) => (await prisma.node.findUniqueOrThrow({ where: { id } })).linkId;
    const fileLink = await linkOf(a);
    const owner = (await findAccountById(prisma, m.id))!;
    expect((await purgeExpired(owner, new Date())).deleted).toBeGreaterThan(0);
    expect(await prisma.node.count({ where: { id: { in: [trip.id, a] } } })).toBe(0);

    // The link and the links of everything that was inside it.
    expect(await sharePage(trip.linkId, null, noViewer, Date.now())).toBeNull();
    expect(await retiredSharePage(trip.linkId)).toMatchObject({ status: "expired", view: null, owner: null });
    expect(await retiredSharePage(fileLink)).toMatchObject({ status: "expired" });
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(410);

    // Links that never existed stay "not found", and old records are forgotten.
    expect(await retiredSharePage(newLinkId())).toBeNull();
    await purgeRetiredLinks(prisma, new Date(Date.now() + 1_000));
    expect(await retiredSharePage(trip.linkId)).toBeNull();
  });

  it("keeps an item whose expiry was extended after the cleanup chose it", async () => {
    const { m, trip, a } = await sharedTrip({ expAt: new Date(Date.now() - 1_000) });
    const owner = (await findAccountById(prisma, m.id))!;
    // The owner extends the link between the cleanup's listing and its delete.
    await prisma.node.update({ where: { id: trip.id }, data: { expAt: new Date(Date.now() + 60_000) } });
    expect((await deleteExpiredItems(owner, [trip.id], new Date())).deleted).toBe(0);
    expect(await prisma.node.count({ where: { id: { in: [trip.id, a] } } })).toBe(2);
    expect(await retiredSharePage(trip.linkId)).toBeNull();
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(200);
  });

  it("marks no link as expired when deleting its expired items fails", async () => {
    const { m, trip, a } = await sharedTrip({ expAt: new Date(Date.now() - 1_000) });
    const owner = (await findAccountById(prisma, m.id))!;
    vi.spyOn(LocalVolumeDriver.prototype, "moveToTrash").mockRejectedValueOnce(new Error("disk went away"));
    try {
      await expect(deleteExpiredItems(owner, [trip.id], new Date())).rejects.toThrow("disk went away");
    } finally {
      vi.restoreAllMocks();
    }
    expect(await prisma.node.count({ where: { id: { in: [trip.id, a] } } })).toBe(2);
    expect(await prisma.linkTombstone.count({ where: { linkId: trip.linkId } })).toBe(0);
    // The next run deletes them and marks their links.
    expect((await deleteExpiredItems(owner, [trip.id], new Date())).deleted).toBe(1);
    expect(await retiredSharePage(trip.linkId)).toMatchObject({ status: "expired" });
  });

  it("unlocks with the right password and limits wrong guesses", async () => {
    const { trip, a } = await sharedTrip({ passwordHash: await hash("open sesame") });
    const ip = visitorIp();
    const locked = await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { ip });
    expect(locked.status).toBe(401);

    const wrong = await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: "nope" }, ip });
    expect([wrong.status, ((await wrong.json()) as { error: string }).error]).toEqual([403, "Wrong password"]);
    const right = await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: "open sesame" }, ip });
    expect(right.status).toBe(200);
    const cookie = right.headers.getSetCookie().find((line) => line.startsWith(`${UNLOCK_COOKIE}=`))!.split(";")[0]!;
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { cookies: [cookie] })).status).toBe(200);

    const guesser = visitorIp();
    for (let attempt = 0; attempt < SHARE.unlockMaxAttempts; attempt++) {
      await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: `guess ${attempt}` }, ip: guesser });
    }
    const blocked = await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: "open sesame" }, ip: guesser });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("password guess budgets", () => {
  const guess = (linkId: string, ip: string) => visit(unlock, `/api/share/${linkId}/unlock`, { linkId }, { method: "POST", body: { password: "wrong" }, ip });

  it("shares one budget across the addresses of a network", async () => {
    const { trip } = await sharedTrip({ passwordHash: await hash("open sesame") });
    // A fresh /24 per run; each address stays under its own limit.
    const net = `203.${Math.floor(Math.random() * 256)}.${Math.floor(Math.random() * 256)}`;
    for (let attempt = 0; attempt < SHARE.unlockNetworkMaxAttempts; attempt++) {
      expect((await guess(trip.linkId, `${net}.${attempt % 250}`)).status).toBe(403);
    }
    expect((await guess(trip.linkId, `${net}.251`)).status).toBe(429);
    // Another network still has its own.
    expect((await guess(trip.linkId, visitorIp())).status).toBe(403);
  });

  it("stops all guesses at a password once its budget across every network is spent", async () => {
    const { trip } = await sharedTrip({ passwordHash: await hash("open sesame") });
    await redis().set(`unlock:all:${trip.id}`, String(SHARE.unlockSubjectMaxAttempts), "EX", SHARE.unlockSubjectWindowSec);
    const blocked = await guess(trip.linkId, visitorIp());
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("Download all checks", () => {
  it("limits the checks one address makes", async () => {
    const { trip } = await sharedTrip();
    const ip = visitorIp();
    const check = () => visit(shareZipCheck, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId }, { method: "HEAD", ip });
    for (let i = 0; i < SHARE.zipChecksPerAddress; i++) expect((await check()).status).toBe(200);
    expect((await check()).status).toBe(429);
  });
});

describe("settings on the way to a file", () => {
  const linkOf = async (id: string) => (await prisma.node.findUniqueOrThrow({ where: { id } })).linkId;
  const unlockCookie = (res: Response) => res.headers.getSetCookie().find((line) => line.startsWith(`${UNLOCK_COOKIE}=`))!.split(";")[0]!;

  it("keeps items with their own password or a past expiry out of the folder's link", async () => {
    const { trip, a, day, b } = await sharedTrip();
    await prisma.node.update({ where: { id: day.id }, data: { passwordHash: await hash("day pass") } });
    await prisma.node.update({ where: { id: a }, data: { expAt: new Date(Date.now() - 1_000) } });
    const names = (await sharePage(trip.linkId, null, noViewer, Date.now()))!.page.view!.items.map((item) => item.name);
    expect(names).not.toContain("Day1");
    expect(names).not.toContain("a.txt");
    expect((await visit(shareDownload, path(trip.linkId, b, "download"), fileParams(trip.linkId, b))).status).toBe(404);
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(404);
    // Through its own link the folder asks for its password.
    const dayLink = await linkOf(day.id);
    expect((await visit(shareDownload, path(dayLink, b, "download"), fileParams(dayLink, b))).status).toBe(401);
  });

  it("makes a file's own link follow the password and expiry of the folders above it", async () => {
    const { trip, a } = await sharedTrip({ passwordHash: await hash("trip pass") });
    const fileLink = await linkOf(a);
    await prisma.node.update({ where: { id: a }, data: { visibility: "PUBLIC" } });
    expect((await sharePage(fileLink, null, noViewer, Date.now()))!.page.status).toBe("locked");
    expect((await visit(shareDownload, path(fileLink, a, "download"), fileParams(fileLink, a))).status).toBe(401);
    // The folder's password unlocks the file's own link (and the folder's).
    const right = await visit(unlock, `/api/share/${fileLink}/unlock`, { linkId: fileLink }, { method: "POST", body: { password: "trip pass" } });
    expect(right.status).toBe(200);
    const cookie = unlockCookie(right);
    expect((await visit(shareDownload, path(fileLink, a, "download"), fileParams(fileLink, a), { cookies: [cookie] })).status).toBe(200);
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { cookies: [cookie] })).status).toBe(200);

    await prisma.node.update({ where: { id: trip.id }, data: { passwordHash: null, expAt: new Date(Date.now() - 1_000) } });
    expect((await sharePage(fileLink, null, noViewer, Date.now()))!.page.status).toBe("expired");
  });

  it("asks for every password on the way, one at a time", async () => {
    const { a } = await sharedTrip({ passwordHash: await hash("trip pass") });
    await prisma.node.update({ where: { id: a }, data: { visibility: "PUBLIC", passwordHash: await hash("file pass") } });
    const fileLink = await linkOf(a);
    const first = await visit(unlock, `/api/share/${fileLink}/unlock`, { linkId: fileLink }, { method: "POST", body: { password: "file pass" } });
    const unlocks = (cookie: string) => decodeUnlocksForTest(cookie);
    expect((await sharePage(fileLink, null, { ...noViewer, unlocks: unlocks(unlockCookie(first)) }, Date.now()))!.page.status).toBe("locked");
    const second = await visit(unlock, `/api/share/${fileLink}/unlock`, { linkId: fileLink }, { method: "POST", body: { password: "trip pass" }, cookies: [unlockCookie(first)] });
    expect((await sharePage(fileLink, null, { ...noViewer, unlocks: unlocks(unlockCookie(second)) }, Date.now()))!.page.status).toBe("open");
  });

  it("downloads a delete-after-download file in a folder link only once", async () => {
    const { trip, a } = await sharedTrip();
    await prisma.node.update({ where: { id: a }, data: { burn: true } });
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(200);
    const again = await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a));
    expect([again.status, ((await again.json()) as { error: string }).error]).toEqual([403, "Download limit reached"]);
    const item = (await sharePage(trip.linkId, null, noViewer, Date.now()))!.page.view!.items.find((entry) => entry.name === "a.txt")!;
    expect(item.canDownload).toBe(false);
  });

  it("counts playback of a limited file once per browser", async () => {
    const { trip, a } = await sharedTrip();
    await prisma.node.update({ where: { id: a }, data: { downloadLimit: 1 } });
    const stream = (cookies: string[] = []) => visit(shareStream, path(trip.linkId, a, "stream"), fileParams(trip.linkId, a), { cookies });
    const first = await stream();
    expect(first.status).toBe(200);
    const visitor = visitorCookie(first);
    expect((await stream([visitor])).status).toBe(200);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: a } })).downloads).toBe(1);
    // Another browser would be the second "download" of a file limited to one.
    expect((await stream()).status).toBe(403);
  });

  it("counts password guesses per locked item, across links and without resets by another password", async () => {
    const { a, day, b } = await sharedTrip({ passwordHash: await hash("trip pass") });
    await prisma.node.update({ where: { id: day.id }, data: { visibility: "PUBLIC", passwordHash: await hash("day pass") } });
    await prisma.node.update({ where: { id: a }, data: { visibility: "PUBLIC" } });
    await prisma.node.update({ where: { id: b }, data: { visibility: "PUBLIC" } });
    const [dayLink, aLink, bLink] = [await linkOf(day.id), await linkOf(a), await linkOf(b)];
    const guess = (linkId: string, password: string, ip: string) => visit(unlock, `/api/share/${linkId}/unlock`, { linkId }, { method: "POST", body: { password }, ip });

    // Knowing the folder's password does not reset the guesses at the subfolder's.
    const ip = visitorIp();
    for (let attempt = 1; attempt < SHARE.unlockMaxAttempts; attempt++) expect((await guess(dayLink, `day ${attempt}`, ip)).status).toBe(403);
    expect((await guess(dayLink, "trip pass", ip)).status).toBe(200);
    expect((await guess(dayLink, "day again", ip)).status).toBe(429);

    // Two links to files of the same locked folder share its budget.
    const other = visitorIp();
    for (let attempt = 0; attempt < SHARE.unlockMaxAttempts; attempt++) expect((await guess(aLink, `trip ${attempt}`, other)).status).toBe(403);
    expect((await guess(bLink, "trip next", other)).status).toBe(429);
  });

  it("applies Stream only and paused downloads of a folder to links above it", async () => {
    const { trip, day, b } = await sharedTrip();
    const download = () => visit(shareDownload, path(trip.linkId, b, "download"), fileParams(trip.linkId, b));
    expect((await download()).status).toBe(200);
    await prisma.node.update({ where: { id: day.id }, data: { access: "STREAM" } });
    const streamOnly = await download();
    expect([streamOnly.status, ((await streamOnly.json()) as { error: string }).error]).toEqual([403, "Downloads are disabled for this link."]);
    expect((await visit(shareStream, path(trip.linkId, b, "stream"), fileParams(trip.linkId, b))).status).toBe(200);
    expect((await sharePage(trip.linkId, day.id, noViewer, Date.now()))!.page.view!.items.find((item) => item.name === "b.txt")!.canDownload).toBe(false);
    expect((await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${day.id}`, { linkId: trip.linkId }, { headers: {} })).status).toBe(403);

    await prisma.node.update({ where: { id: day.id }, data: { access: "BOTH", dlPaused: true } });
    const paused = await download();
    expect([paused.status, ((await paused.json()) as { error: string }).error]).toEqual([429, "Server busy · downloads for this file are paused"]);
  });

  it("locks a link to the account's root folder with the root's own password", async () => {
    const m = await member();
    await prisma.node.update({ where: { id: m.rootId }, data: { visibility: "PUBLIC", passwordHash: await hash("root pass") } });
    const a = await addFile(m, m.rootId, [], "a.txt", "alpha", "text/plain");
    const rootLink = await linkOf(m.rootId);
    expect((await sharePage(rootLink, null, noViewer, Date.now()))!.page.status).toBe("locked");
    expect((await visit(shareDownload, path(rootLink, a, "download"), fileParams(rootLink, a))).status).toBe(401);
    const wrong = await visit(unlock, `/api/share/${rootLink}/unlock`, { linkId: rootLink }, { method: "POST", body: { password: "nope" } });
    expect(wrong.status).toBe(403);
    const right = await visit(unlock, `/api/share/${rootLink}/unlock`, { linkId: rootLink }, { method: "POST", body: { password: "root pass" } });
    expect(right.status).toBe(200);
    expect((await visit(shareDownload, path(rootLink, a, "download"), fileParams(rootLink, a), { cookies: [unlockCookie(right)] })).status).toBe(200);
  });

  it("counts converted playback of a limited video like playback", async () => {
    const { m, trip } = await sharedTrip();
    const dir = await mkdtemp(join(tmpdir(), "relay-share-"));
    try {
      const clip = join(dir, "clip.mp4");
      await promisify(execFile)(getEnv("jobs").FFMPEG_PATH, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x36:rate=5", "-c:v", "mpeg4", clip]);
      const id = await addFile(m, trip.id, ["Trip"], "clip.mp4", await readFile(clip), "video/mp4", "VIDEO");
      await prisma.node.update({ where: { id }, data: { downloadLimit: 1 } });
      const converted = (headers: Record<string, string> = {}) => visit(shareStream, `${path(trip.linkId, id, "stream")}?transcode=1`, fileParams(trip.linkId, id), { headers });
      const first = await converted();
      expect(first.status).toBe(200);
      await first.body?.cancel();
      expect((await prisma.node.findUniqueOrThrow({ where: { id } })).downloads).toBe(1);
      // Other browsers: the conversion ignores Range, so no header gets it uncounted.
      expect((await converted()).status).toBe(403);
      expect((await converted({ range: "bytes=5-2" })).status).toBe(403);
      await expect.poll(runningTranscodes).toBe(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("counts converted playback toward the link's and the account's daily traffic", async () => {
    const { m, trip } = await sharedTrip({ dailyBytesCap: 10_000_000n });
    const dir = await mkdtemp(join(tmpdir(), "relay-share-"));
    try {
      const clip = join(dir, "clip.mp4");
      await promisify(execFile)(getEnv("jobs").FFMPEG_PATH, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x36:rate=5", "-c:v", "mpeg4", clip]);
      const id = await addFile(m, trip.id, ["Trip"], "clip.mp4", await readFile(clip), "video/mp4", "VIDEO");
      const before = (await prisma.trafficDaily.aggregate({ where: { accountId: m.id }, _sum: { bytes: true } }))._sum.bytes ?? 0n;
      const played = await visit(shareStream, `${path(trip.linkId, id, "stream")}?transcode=1`, fileParams(trip.linkId, id));
      expect(played.status).toBe(200);
      const sent = (await played.arrayBuffer()).byteLength;
      expect(sent).toBeGreaterThan(0);
      await expect.poll(runningTranscodes).toBe(0);
      // Counted when the stream ends: the link's counter for the day and the account's traffic.
      const day = new Date().toISOString().slice(0, 10);
      await expect.poll(async () => Number(await redis().get(`traffic:link:${trip.id}:${day}`))).toBe(sent);
      await expect.poll(async () => ((await prisma.trafficDaily.aggregate({ where: { accountId: m.id }, _sum: { bytes: true } }))._sum.bytes ?? 0n) - before).toBe(BigInt(sent));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("plays a video over HLS: counted once at the playlist, segments only for that browser", async () => {
    const { m, trip, hidden } = await sharedTrip({ dailyBytesCap: 10_000_000n });
    const dir = await mkdtemp(join(tmpdir(), "relay-share-"));
    try {
      const clip = join(dir, "clip.avi");
      await promisify(execFile)(getEnv("jobs").FFMPEG_PATH, ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=64x36:rate=5", "-c:v", "mpeg4", clip]);
      const bytes = await readFile(clip);
      const id = await addFile(m, trip.id, ["Trip"], "clip.avi", bytes, "video/vnd.avi", "VIDEO");
      await prisma.node.update({ where: { id }, data: { downloadLimit: 1 } });
      const hlsOf = (linkId: string, node: string, segment: string, options: { cookies?: string[]; owner?: FixtureMember } = {}) =>
        visit(shareHls, `${path(linkId, node, "hls")}/${segment}`, { linkId, id: node, segment }, options);

      const playlist = await hlsOf(trip.linkId, id, "index.m3u8");
      expect(playlist.status).toBe(200);
      expect(await playlist.text()).toContain("0.ts?v=");
      expect((await prisma.node.findUniqueOrThrow({ where: { id } })).downloads).toBe(1);
      const browser = visitorCookie(playlist);

      const segment = await hlsOf(trip.linkId, id, "0.ts", { cookies: [browser] });
      expect(segment.status).toBe(200);
      const sent = (await segment.arrayBuffer()).byteLength;
      // Another browser has no grant: neither the playlist (the limit is used up) nor a segment.
      expect((await hlsOf(trip.linkId, id, "index.m3u8")).status).toBe(403);
      expect((await hlsOf(trip.linkId, id, "1.ts")).status).toBe(403);
      // The segments count toward the link's daily traffic.
      const day = new Date().toISOString().slice(0, 10);
      await expect.poll(async () => Number(await redis().get(`traffic:link:${trip.id}:${day}`))).toBe(sent);

      // Not through a private folder, and not through another account's link.
      const secretClip = await addFile(m, hidden.id, ["Trip", "Hidden"], "secret.avi", bytes, "video/vnd.avi", "VIDEO");
      expect((await hlsOf(trip.linkId, secretClip, "index.m3u8")).status).toBe(404);
      const other = await sharedTrip();
      expect((await hlsOf(other.trip.linkId, id, "index.m3u8")).status).toBe(404);
      // The owner plays it without counting.
      expect((await hlsOf(trip.linkId, id, "index.m3u8", { owner: m })).status).toBe(200);
      expect((await prisma.node.findUniqueOrThrow({ where: { id } })).downloads).toBe(1);
    } finally {
      await endHlsSessions();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("serves a limited picture through counted playback, not the uncounted preview", async () => {
    const { m, trip } = await sharedTrip();
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } }).jpeg({ quality: 95 }).toBuffer();
    const id = await addFile(m, trip.id, ["Trip"], "big.jpg", big, "image/jpeg", "IMAGE");
    expect((await processMedia(id))?.preview).toBe(true);
    await prisma.node.update({ where: { id }, data: { downloadLimit: 1 } });
    const shown = await visit(sharePreview, path(trip.linkId, id, "preview"), fileParams(trip.linkId, id));
    expect(shown.status).toBe(200);
    expect((await prisma.node.findUniqueOrThrow({ where: { id } })).downloads).toBe(1);
    expect((await visit(sharePreview, path(trip.linkId, id, "preview"), fileParams(trip.linkId, id))).status).toBe(403);
  });

  it("closes the links of an account that reached its deletion date", async () => {
    const { m, trip } = await sharedTrip();
    await prisma.account.update({ where: { id: m.id }, data: { expiresAt: new Date(Date.now() - 1_000) } });
    expect((await sharePage(trip.linkId, null, noViewer, Date.now()))!.page.status).toBe("expired");
  });

  it("names the item only on links a visitor may open or unlock", async () => {
    const now = Date.now();
    const nameOf = async (data: Record<string, unknown>) => {
      const { trip } = await sharedTrip(data);
      return (await sharePage(trip.linkId, null, noViewer, now))!.page.name;
    };
    expect(await nameOf({})).toBe("Trip");
    expect(await nameOf({ passwordHash: await hash("x") })).toBe("Trip");
    expect(await nameOf({ visibility: "INHERIT" })).toBe("");
    expect(await nameOf({ expAt: new Date(now - 1_000) })).toBe("");
    expect(await nameOf({ downloadLimit: 1, downloads: 1 })).toBe("");
  });
});

describe("share previews", () => {
  it("locks out devices that unlocked with a password that has since changed", async () => {
    const { trip, a } = await sharedTrip({ passwordHash: await hash("first") });
    const ip = visitorIp();
    const right = await visit(unlock, `/api/share/${trip.linkId}/unlock`, { linkId: trip.linkId }, { method: "POST", body: { password: "first" }, ip });
    const cookie = right.headers.getSetCookie().find((line) => line.startsWith(`${UNLOCK_COOKIE}=`))!.split(";")[0]!;
    const download = () => visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { cookies: [cookie], ip });
    expect((await download()).status).toBe(200);

    await prisma.node.update({ where: { id: trip.id }, data: { passwordHash: await hash("second") } });
    expect((await download()).status).toBe(401);
  });

  it("lists which files have a preview and serves it without counting or logging", async () => {
    const { trip, a, photo } = await sharedTrip({ access: "STREAM" });
    await processMedia(photo);
    const items = (await sharePage(trip.linkId, null, noViewer, Date.now()))!.page.view!.items;
    expect(items.map((item) => [item.name, item.hasThumb])).toEqual([
      ["Day1", false],
      ["a.txt", false],
      ["photo.jpg", true],
    ]);

    // Stream-only links still show previews; thumbnails carry no camera data.
    const res = await visit(shareThumb, path(trip.linkId, photo, "thumb"), fileParams(trip.linkId, photo));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    const preview = Buffer.from(await res.arrayBuffer());
    expect(preview.includes(Buffer.from("RelayCam"))).toBe(false);
    expect((await visit(shareThumb, path(trip.linkId, photo, "thumb"), fileParams(trip.linkId, photo), { headers: { "if-none-match": res.headers.get("etag")! } })).status).toBe(304);
    expect(await prisma.node.findMany({ where: { id: { in: [photo, trip.id] } }, select: { downloads: true } })).toEqual([{ downloads: 0 }, { downloads: 0 }]);
    expect(await prisma.linkEvent.count({ where: { nodeId: photo } })).toBe(0);

    // Files without a preview, and files of other accounts, are not found.
    expect((await visit(shareThumb, path(trip.linkId, a, "thumb"), fileParams(trip.linkId, a))).status).toBe(404);
    const other = await member();
    const elsewhere = await addFile(other, other.rootId, [], "x.jpg", await cameraJpeg(), "image/jpeg", "IMAGE");
    await processMedia(elsewhere);
    expect((await visit(shareThumb, path(trip.linkId, elsewhere, "thumb"), fileParams(trip.linkId, elsewhere))).status).toBe(404);
  });

  it("follows the link's state: private items, passwords and expiry", async () => {
    const locked = await sharedTrip({ passwordHash: await hash("open sesame") });
    await processMedia(locked.photo);
    expect((await visit(shareThumb, path(locked.trip.linkId, locked.photo, "thumb"), fileParams(locked.trip.linkId, locked.photo))).status).toBe(401);

    const expired = await sharedTrip({ expAt: new Date(Date.now() - 1_000) });
    await processMedia(expired.photo);
    expect((await visit(shareThumb, path(expired.trip.linkId, expired.photo, "thumb"), fileParams(expired.trip.linkId, expired.photo))).status).toBe(410);

    const hiddenPhoto = await sharedTrip();
    await prisma.node.update({ where: { id: hiddenPhoto.photo }, data: { visibility: "PRIVATE" } });
    await processMedia(hiddenPhoto.photo);
    expect((await visit(shareThumb, path(hiddenPhoto.trip.linkId, hiddenPhoto.photo, "thumb"), fileParams(hiddenPhoto.trip.linkId, hiddenPhoto.photo))).status).toBe(404);
  });
});

describe("share downloads", () => {
  it("counts visitor downloads on the file and the link and logs them", async () => {
    const { m, trip, a, secret } = await sharedTrip();
    const res = await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain('attachment; filename="a.txt"');
    expect(await res.text()).toBe("alpha");
    const counts = await prisma.node.findMany({ where: { id: { in: [a, trip.id] } }, select: { id: true, downloads: true } });
    expect(counts.map((row) => row.downloads)).toEqual([1, 1]);
    // The event is written after the response (it must not delay the download), so wait for it.
    await expect.poll(() => prisma.linkEvent.findMany({ where: { nodeId: a } })).toMatchObject([{ kind: "DOWNLOAD", fileName: "a.txt", device: "iPhone · Safari" }]);

    // The owner previewing the page is not counted; private items are not reachable.
    await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { owner: m });
    expect((await prisma.node.findUniqueOrThrow({ where: { id: a } })).downloads).toBe(1);
    expect((await visit(shareDownload, path(trip.linkId, secret, "download"), fileParams(trip.linkId, secret))).status).toBe(404);
  });

  it("refuses files below a private folder, even in a public folder inside it", async () => {
    const { m, trip, hidden, b } = await sharedTrip();
    const inner = await folder(m, hidden.id, "Inner", { visibility: "PUBLIC" });
    const deep = await addFile(m, inner.id, ["Trip", "Hidden", "Inner"], "deep.txt", "deep", "text/plain");
    expect((await visit(shareDownload, path(trip.linkId, deep, "download"), fileParams(trip.linkId, deep))).status).toBe(404);
    expect((await visit(shareStream, path(trip.linkId, deep, "stream"), fileParams(trip.linkId, deep))).status).toBe(404);
    // A file two folders down a public path is found and read from the right place.
    const res = await visit(shareDownload, path(trip.linkId, b, "download"), fileParams(trip.linkId, b));
    expect([res.status, await res.text()]).toEqual([200, "bravo"]);
  });

  it("allows streaming but not downloading on stream-only links", async () => {
    const { trip, a } = await sharedTrip({ access: "STREAM" });
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(403);
    expect((await visit(shareStream, path(trip.linkId, a, "stream"), fileParams(trip.linkId, a))).status).toBe(200);
    expect((await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId })).status).toBe(403);
  });

  it("sends images without camera data unless the owner turned that off", async () => {
    const { m, trip, photo } = await sharedTrip();
    // Nothing is decoded in the request: until the worker made the clean copy, visitors wait.
    const early = await visit(shareDownload, path(trip.linkId, photo, "download"), fileParams(trip.linkId, photo));
    expect([early.status, early.headers.get("retry-after")]).toEqual([503, String(MEDIA.stripPendingRetrySec)]);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: photo } })).downloads).toBe(0);
    await processMedia(photo);
    const cleaned = Buffer.from(await (await visit(shareDownload, path(trip.linkId, photo, "download"), fileParams(trip.linkId, photo))).arrayBuffer());
    expect(cleaned.includes(Buffer.from("RelayCam"))).toBe(false);
    expect((await sharp(cleaned).metadata()).width).toBe(8);

    await prisma.account.update({ where: { id: m.id }, data: { stripMetadataOnShare: false } });
    const original = Buffer.from(await (await visit(shareStream, path(trip.linkId, photo, "stream"), fileParams(trip.linkId, photo))).arrayBuffer());
    expect(original.includes(Buffer.from("RelayCam"))).toBe(true);
  });

  it("follows SHARE_METADATA_STRIP: keeps the date taken by default, never sends a copy that kept more than wanted", async () => {
    const { trip, photo } = await sharedTrip();
    const download = async () => visit(shareDownload, path(trip.linkId, photo, "download"), fileParams(trip.linkId, photo));
    await processMedia(photo);
    const dated = Buffer.from(await (await download()).arrayBuffer());
    expect(dated.includes(Buffer.from("RelayCam"))).toBe(false);
    expect(exifDateTaken((await sharp(dated).metadata()).exif!)).toEqual({ local: "2024-05-01T13:22:10", offset: null });

    stripMode("all");
    try {
      // The copy kept the date, which is no longer wanted: visitors wait for a new one.
      const waiting = await download();
      expect([waiting.status, waiting.headers.get("retry-after")]).toEqual([503, String(MEDIA.stripPendingRetrySec)]);
      await processMedia(photo);
      const bare = Buffer.from(await (await download()).arrayBuffer());
      expect((await sharp(bare).metadata()).exif?.includes(Buffer.from("2024:05:01"))).not.toBe(true);
      // A copy that removed everything is fine for the default mode too.
      stripMode("sensitive");
      expect((await download()).status).toBe(200);
      stripMode("none");
      expect(Buffer.from(await (await download()).arrayBuffer()).includes(Buffer.from("RelayCam"))).toBe(true);
    } finally {
      stripMode("sensitive");
    }
  });

  it("sends videos as their copy without location tags", async () => {
    const { m, trip } = await sharedTrip();
    const dir = await mkdtemp(join(tmpdir(), "relay-share-"));
    try {
      const clip = join(dir, "clip.mp4");
      await promisify(execFile)(getEnv("jobs").FFMPEG_PATH, [
        ...["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=1:size=64x36:rate=5", "-c:v", "mpeg4"],
        ...["-metadata", "location=+37.5665+126.9780/", "-metadata", "creation_time=2024-05-01T04:22:10Z", clip],
      ]);
      const video = await addFile(m, trip.id, ["Trip"], "clip.mp4", await readFile(clip), "video/mp4", "VIDEO");
      const early = await visit(shareStream, path(trip.linkId, video, "stream"), fileParams(trip.linkId, video), { headers: { range: "bytes=0-" } });
      expect(early.status).toBe(503);
      await processMedia(video);
      const played = Buffer.from(await (await visit(shareStream, path(trip.linkId, video, "stream"), fileParams(trip.linkId, video), { headers: { range: "bytes=0-" } })).arrayBuffer());
      expect(played.includes(Buffer.from("37.5665"))).toBe(false);
      expect(played.length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("answers 415 for a photo the worker could not clean, without trying again per request", async () => {
    const { m, trip } = await sharedTrip();
    const broken = await addFile(m, trip.id, ["Trip"], "broken.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0x00, 0x10, 1, 2]), "image/jpeg", "IMAGE");
    await processMedia(broken);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: broken } })).stripFailed).toBe(true);
    expect((await visit(shareStream, path(trip.linkId, broken, "stream"), fileParams(trip.linkId, broken))).status).toBe(415);
  });

  it("streams the worker's stripped copy from disk, range by range", async () => {
    const { m, trip, photo } = await sharedTrip();
    await processMedia(photo);
    const copy = await readFile(join(layoutOf(configuredVolumeRoot()).derived, m.id, photo));
    expect(copy.includes(Buffer.from("RelayCam"))).toBe(false);

    const whole = await visit(shareStream, path(trip.linkId, photo, "stream"), fileParams(trip.linkId, photo));
    expect(whole.headers.get("content-length")).toBe(String(copy.length));
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(copy);

    const part = await visit(shareStream, path(trip.linkId, photo, "stream"), fileParams(trip.linkId, photo), { headers: { range: "bytes=2-9" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 2-9/${copy.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(copy.subarray(2, 10));
  });

  it("shows visitors the screen-sized preview, counts views but not look-aheads, and lets the browser keep playback", async () => {
    const { m, trip } = await sharedTrip();
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#808080", noise: { type: "gaussian", mean: 128, sigma: 40 } } })
      .jpeg({ quality: 95 })
      .withExif({ IFD0: { Make: "RelayCam", Model: "Pocket 9" } })
      .toBuffer();
    const id = await addFile(m, trip.id, ["Trip"], "big.jpg", big, "image/jpeg", "IMAGE");
    expect((await processMedia(id))?.preview).toBe(true);
    const views = () => prisma.linkEvent.count({ where: { nodeId: id, kind: "VIEW" } });

    const ahead = await visit(sharePreview, path(trip.linkId, id, "preview"), fileParams(trip.linkId, id), { headers: { [PREFETCH_HEADER]: "1" } });
    expect(ahead.headers.get("content-type")).toBe("image/webp");
    expect(ahead.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
    const shown = Buffer.from(await ahead.arrayBuffer());
    expect(shown.includes(Buffer.from("RelayCam"))).toBe(false);
    expect((await sharp(shown).metadata()).width).toBe(MEDIA.previewSizePx);
    expect(await views()).toBe(0);

    // Opened in the viewer: that is the view.
    expect((await visit(sharePreview, path(trip.linkId, id, "preview"), fileParams(trip.linkId, id))).status).toBe(200);
    await expect.poll(views).toBe(1);

    // Playback is kept by the browser for good; downloads are checked (and counted) every time.
    const played = await visit(shareStream, path(trip.linkId, id, "stream"), fileParams(trip.linkId, id), { headers: { range: "bytes=0-99" } });
    expect(played.headers.get("cache-control")).toBe(IMMUTABLE_CACHE);
    const downloaded = await visit(shareDownload, path(trip.linkId, id, "download"), fileParams(trip.linkId, id));
    expect(downloaded.headers.get("cache-control")).toBe("private, no-cache");
  });

  it("does not log the player's subtitle read as a view of the subtitle file", async () => {
    const { m, trip } = await sharedTrip();
    const vtt = await addFile(m, trip.id, ["Trip"], "clip.vtt", "WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n", "text/vtt");
    const views = () => prisma.linkEvent.count({ where: { nodeId: vtt, kind: "VIEW" } });
    const read = await visit(shareStream, `${path(trip.linkId, vtt, "stream")}?subtitle=1`, fileParams(trip.linkId, vtt), { headers: { range: "bytes=0-1023" } });
    expect(read.status).toBe(206);
    // Opening the file itself in the viewer is a view.
    expect((await visit(shareStream, path(trip.linkId, vtt, "stream"), fileParams(trip.linkId, vtt), { headers: { range: "bytes=0-1023" } })).status).toBe(206);
    await expect.poll(views).toBe(1);
  });

  it("pauses downloads after 10 in 10 minutes and says when to retry", async () => {
    const { trip, a } = await sharedTrip();
    for (let index = 0; index < SHARE.busyPauseAt; index++) {
      expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))).status).toBe(200);
    }
    const busy = await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a));
    expect(busy.status).toBe(429);
    expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
    const item = (await sharePage(trip.linkId, null, noViewer, Date.now()))!.page.view!.items.find((entry) => entry.name === "a.txt")!;
    expect(item.busy?.label).toMatch(/^Server busy · retry in \d+m$/);
    expect(item.canDownload).toBe(false);
  });

  it("shows the owner how busy a shared item is in the file manager", async () => {
    const { m, trip, a } = await sharedTrip();
    const busyOf = async () => (await getFolderView(m.id, trip.id)).children.find((entry) => entry.name === "a.txt")!.busy;
    expect(await busyOf()).toBeNull();
    for (let index = 0; index < SHARE.busyThrottleAt; index++) await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a));
    expect(await busyOf()).toMatchObject({ level: 1, label: "Busy" });
    for (let index = SHARE.busyThrottleAt; index < SHARE.busyPauseAt; index++) await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a));
    expect(await busyOf()).toMatchObject({ level: 2, label: "Server busy" });
    // The folder that holds the link counts too.
    expect((await getFolderView(m.id, m.rootId)).children.find((entry) => entry.name === "Trip")!.busy).toMatchObject({ level: 2 });
  });

  it("zips the visible contents for Download all", async () => {
    const { trip, a } = await sharedTrip();
    // The page's HEAD check before a download counts nothing.
    expect((await visit(shareZipCheck, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId }, { method: "HEAD" })).status).toBe(200);
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { method: "HEAD" })).status).toBe(200);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: trip.id } })).downloads).toBe(0);
    const res = await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain('filename="Trip.zip"');
    const body = Buffer.from(await res.arrayBuffer());
    for (const text of ["Trip/a.txt", "Trip/Day1/b.txt", "Trip/photo.jpg", "alpha", "bravo"]) expect(body.includes(Buffer.from(text)), text).toBe(true);
    for (const text of ["Hidden", "classified", "RelayCam"]) expect(body.includes(Buffer.from(text)), text).toBe(false);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: trip.id } })).downloads).toBe(1);
  });

  it("refuses a zip of more items than SHARE.zipMaxItems, for owners too, before counting anything", async () => {
    const { m, trip, day } = await sharedTrip();
    const zipUrl = (folderId: string) => `/api/share/${trip.linkId}/zip?folder=${folderId}`;
    // Trip holds 4 visible items (a.txt, photo.jpg, Day1, Day1/b.txt; Hidden is left out).
    const limits = SHARE as { zipMaxItems: number };
    const limit = limits.zipMaxItems;
    limits.zipMaxItems = 3;
    try {
      const check = await visit(shareZipCheck, zipUrl(trip.id), { linkId: trip.linkId }, { method: "HEAD" });
      expect(check.status).toBe(413);
      const refused = await visit(shareZip, zipUrl(trip.id), { linkId: trip.linkId });
      expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([413, "This folder holds more than 3 items. Download the folders inside it one by one."]);
      expect((await visit(shareZip, zipUrl(trip.id), { linkId: trip.linkId }, { owner: m })).status).toBe(413);
      expect((await prisma.node.findUniqueOrThrow({ where: { id: trip.id } })).downloads).toBe(0);
      // A folder inside it is small enough.
      expect((await visit(shareZip, zipUrl(day.id), { linkId: trip.linkId })).status).toBe(200);
      limits.zipMaxItems = 4;
      expect((await visit(shareZipCheck, zipUrl(trip.id), { linkId: trip.linkId }, { method: "HEAD" })).status).toBe(200);
      expect((await visit(shareZip, zipUrl(trip.id), { linkId: trip.linkId })).status).toBe(200);
    } finally {
      limits.zipMaxItems = limit;
    }
  });

  it("counts suffix ranges and serves later ranges only to the browser whose start was counted", async () => {
    const { trip, a } = await sharedTrip({ downloadLimit: 3 });
    const ip = visitorIp();
    const get = (range: string, cookies: string[] = []) => visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { headers: { range }, ip, cookies });
    const downloads = async () => (await prisma.node.findUniqueOrThrow({ where: { id: a } })).downloads;

    // A suffix range that covers the whole file is a download like any other.
    const whole = await get("bytes=-99999999999");
    expect([whole.status, await whole.text()]).toEqual([206, "alpha"]);
    expect(await downloads()).toBe(1);
    const visitor = visitorCookie(whole);
    expect(visitor).toMatch(new RegExp(`^${VISITOR_COOKIE}=[0-9a-f]{32}$`));

    // Resuming is served to the browser that started; another one behind the same address
    // (a shared NAT) has to start, and be counted.
    const resumed = await get("bytes=1-", [visitor]);
    expect([resumed.status, await resumed.text()]).toEqual([206, "lpha"]);
    expect((await get("bytes=1-")).status).toBe(403);
    expect(await downloads()).toBe(1);
  });

  it("judges a made-up If-Range as a request for the whole file", async () => {
    const { m, trip, a } = await sharedTrip({ downloadLimit: 5 });
    const log = await addFile(m, trip.id, ["Trip"], "big.log", Buffer.alloc(DOCUMENT_PREVIEW.textMaxBytes + 10, "x"), "text/plain");
    const sha = (await prisma.node.findUniqueOrThrow({ where: { id: a } })).sha256!;
    const downloads = async () => (await prisma.node.findUniqueOrThrow({ where: { id: a } })).downloads;
    const download = (headers: Record<string, string>, cookies: string[] = []) => visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { headers, cookies });

    // Nginx ignores Range for a non-matching If-Range and sends everything: no way past the
    // preview limit of the stream route...
    const peek = await visit(shareStream, path(trip.linkId, log, "stream"), fileParams(trip.linkId, log), { headers: { range: "bytes=0-10", "if-range": '"x"' } });
    expect(peek.status).toBe(403);
    // ...and no uncounted full download with a later range.
    const first = await download({});
    const visitor = visitorCookie(first);
    expect(await downloads()).toBe(1);
    expect((await download({ range: "bytes=1-1", "if-range": '"x"' }, [visitor])).status).toBe(200);
    expect(await downloads()).toBe(2);
    // A real resume sends the file's own ETag and keeps its range, uncounted.
    const resumed = await download({ range: "bytes=1-", "if-range": `"${sha}"` }, [visitor]);
    expect([resumed.status, await resumed.text()]).toEqual([206, "lpha"]);
    expect(await downloads()).toBe(2);
  });

  it("expires a delete-after-download link after one download, whatever the range", async () => {
    const { trip, a } = await sharedTrip({ burn: true });
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { headers: { range: "bytes=-5" } })).status).toBe(206);
    expect((await visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a), { headers: { range: "bytes=-5" } })).status).toBe(410);
  });

  it("lets only one of many simultaneous downloads take the last one", async () => {
    const { trip, a } = await sharedTrip();
    await prisma.node.update({ where: { id: a }, data: { downloadLimit: 1 } });
    const results = await Promise.all(Array.from({ length: 6 }, () => visit(shareDownload, path(trip.linkId, a, "download"), fileParams(trip.linkId, a))));
    expect(results.filter((res) => res.status === 200)).toHaveLength(1);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: a } })).downloads).toBe(1);
  });

  it("plays what the viewer reads, not whole files of any type", async () => {
    const { m, trip } = await sharedTrip({ access: "STREAM" });
    const archive = await addFile(m, trip.id, ["Trip"], "backup.zip", "PK archive bytes", "application/zip");
    const log = await addFile(m, trip.id, ["Trip"], "big.log", Buffer.alloc(DOCUMENT_PREVIEW.textMaxBytes + 10, "x"), "text/plain");
    const stream = (id: string, headers: Record<string, string> = {}) => visit(shareStream, path(trip.linkId, id, "stream"), fileParams(trip.linkId, id), { headers });

    expect((await stream(archive)).status).toBe(404);
    expect((await stream(log)).status).toBe(403);
    expect((await stream(log, { range: `bytes=${DOCUMENT_PREVIEW.textMaxBytes}-` })).status).toBe(403);
    const head = await stream(log, { range: `bytes=0-${DOCUMENT_PREVIEW.textMaxBytes - 1}` });
    expect([head.status, head.headers.get("content-length")]).toEqual([206, String(DOCUMENT_PREVIEW.textMaxBytes)]);
    // The owner's own preview is not limited.
    expect((await visit(shareStream, path(trip.linkId, archive, "stream"), fileParams(trip.linkId, archive), { owner: m })).status).toBe(200);
  });

  it("leaves files out of Download all like single downloads, and counts the ones included", async () => {
    const { m, trip, a, b } = await sharedTrip();
    const once = await addFile(m, trip.id, ["Trip"], "once.txt", "only once", "text/plain");
    const watch = await addFile(m, trip.id, ["Trip"], "watch.txt", "stream me", "text/plain");
    const paused = await addFile(m, trip.id, ["Trip"], "paused.txt", "on hold", "text/plain");
    await prisma.node.update({ where: { id: once }, data: { downloadLimit: 1, downloads: 1 } });
    await prisma.node.update({ where: { id: watch }, data: { access: "STREAM" } });
    await prisma.node.update({ where: { id: paused }, data: { dlPaused: true } });

    const res = await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId });
    expect(res.status).toBe(200);
    const body = Buffer.from(await res.arrayBuffer());
    for (const text of ["alpha", "bravo", "Not included.txt", "Trip/once.txt  (Download limit reached)", "Trip/watch.txt  (Stream only)", "Trip/paused.txt  (Downloads paused)"]) expect(body.includes(Buffer.from(text)), text).toBe(true);
    for (const text of ["only once", "stream me", "on hold"]) expect(body.includes(Buffer.from(text)), text).toBe(false);
    const counts = await prisma.node.findMany({ where: { id: { in: [a, b, once] } }, select: { id: true, downloads: true } });
    expect(Object.fromEntries(counts.map((row) => [row.id, row.downloads]))).toEqual({ [a]: 1, [b]: 1, [once]: 1 });
  });

  it("leaves files missing on the disk out of zips and lists them, for visitors and the owner", async () => {
    const { m, trip, a } = await sharedTrip();
    // storage:fsck --fix marked it missing: the bytes are gone from the disk.
    await prisma.node.update({ where: { id: a }, data: { missing: true } });
    await rm(join(layoutOf(configuredVolumeRoot()).root, "users", m.id, "Trip", "a.txt"));
    const res = await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId });
    expect(res.status).toBe(200);
    const body = Buffer.from(await res.arrayBuffer());
    for (const text of ["bravo", "Not included.txt", "Trip/a.txt  (Missing on the server's disk)"]) expect(body.includes(Buffer.from(text)), text).toBe(true);
    // A complete zip: its end-of-central-directory record is there.
    expect(body.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);

    const owner = (await findAccountById(prisma, m.id))!;
    const own = Buffer.from(await (await zipItems(owner, [trip.id])).arrayBuffer());
    for (const text of ["bravo", "Not included.txt", "Trip/a.txt  (Missing on the server's disk)"]) expect(own.includes(Buffer.from(text)), text).toBe(true);
    expect(own.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(true);
  });

  it("applies the download limit of a folder inside the zipped one, like single downloads", async () => {
    const { trip, day, b } = await sharedTrip();
    await prisma.node.update({ where: { id: day.id }, data: { downloadLimit: 1 } });
    const zip = async () => Buffer.from(await (await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId })).arrayBuffer());

    const first = await zip();
    expect(first.includes(Buffer.from("bravo"))).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: day.id } })).downloads).toBe(1);

    // Day1 has no downloads left: its file stays out of later zips and is not counted again.
    const second = await zip();
    expect(second.includes(Buffer.from("bravo"))).toBe(false);
    expect(second.includes(Buffer.from("Trip/Day1/b.txt  (Download limit reached)"))).toBe(true);
    expect(second.includes(Buffer.from("alpha"))).toBe(true);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: b } })).downloads).toBe(1);
    expect((await prisma.node.findUniqueOrThrow({ where: { id: day.id } })).downloads).toBe(1);
  });

  it("downloads a delete-after-download folder inside a zipped one only once", async () => {
    const { trip, day } = await sharedTrip();
    await prisma.node.update({ where: { id: day.id }, data: { burn: true } });
    const zip = async () => Buffer.from(await (await visit(shareZip, `/api/share/${trip.linkId}/zip?folder=${trip.id}`, { linkId: trip.linkId })).arrayBuffer());
    expect((await zip()).includes(Buffer.from("bravo"))).toBe(true);
    expect((await zip()).includes(Buffer.from("bravo"))).toBe(false);
  });
});

