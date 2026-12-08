import { createHash } from "node:crypto";
import { readdir, readFile, rename as renameOnDisk, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { afterAll, describe, expect, it, vi } from "vitest";
import { POST as anonymous } from "@/app/api/auth/anonymous/route";
import { GET as getFolder } from "@/app/api/folders/[id]/route";
import { POST as createFolder } from "@/app/api/folders/route";
import { GET as duplicates } from "@/app/api/nodes/[id]/duplicates/route";
import { POST as remove } from "@/app/api/nodes/delete/route";
import { POST as prepare } from "@/app/api/uploads/route";
import * as tus from "@/app/api/uploads/tus/[...path]/route";
import type { CreatedAccount } from "@/contracts/auth";
import { getEnv } from "@/config/env";
import { STORAGE } from "@/config/policy";
import type { CreatedFolder, DuplicatesResult, FolderView } from "@/contracts/nodes";
import type { PrepareUploadResult, UploadedFile } from "@/contracts/uploads";
import { db } from "@/server/db/client";
import { redis } from "@/server/redis";
import { SESSION_COOKIE } from "@/server/auth/session-cookie";
import { layoutOf } from "@/server/storage/layout";
import { LocalVolumeDriver } from "@/server/storage/local-volume";
import { UndoStack } from "@/server/storage/storage-transaction";
import { itemsChanging } from "@/server/services/node/changing";
import { configuredVolumeRoot } from "@/server/storage/registry";
import { userRootOf } from "@/server/storage/safe-path";
import { finalizeUpload } from "@/server/services/upload.service";
import { loadBatch } from "@/server/upload/batches";
import { reservedBytes } from "@/server/upload/reservations";
import { randomTestIp } from "../../../../test/file-fixtures";
import { callRoute } from "../../../../test/route-call";

const prisma = db();
const accounts: string[] = [];

async function member() {
  // Each from its own address: anonymous sign-ups are limited per address and hour.
  const res = await callRoute<CreatedAccount>(anonymous, { method: "POST", body: {}, ip: randomTestIp() });
  accounts.push(res.json.data.account.id);
  return { id: res.json.data.account.id, cookie: res.cookie!, root: userRootOf(configuredVolumeRoot(), res.json.data.account.id) };
}

type Session = Awaited<ReturnType<typeof member>>;
const b64 = (value: string) => Buffer.from(value).toString("base64");

async function tusCall(method: "POST" | "PATCH" | "HEAD" | "DELETE", url: string, cookie: string, headers: Record<string, string>, body?: Buffer) {
  const req = new NextRequest(`http://localhost${url}`, {
    method,
    headers: { "tus-resumable": "1.0.0", cookie: `${SESSION_COOKIE}=${cookie}`, ...headers },
    body: body ? new Uint8Array(body) : undefined,
  });
  const path = url.replace("/api/uploads/tus/", "").split("/");
  return tus[method](req, { params: Promise.resolve({ path }) });
}

/** Sends one file through tus: create, then a single PATCH with the whole body. */
async function sendFile(s: Session, endpoint: string, batchId: string, slot: number, name: string, content: string, lastModified?: number) {
  const created = await tusCall("POST", endpoint, s.cookie, {
    "upload-length": String(Buffer.byteLength(content)),
    "upload-metadata": `batch ${b64(batchId)},index ${b64(String(slot))},filename ${b64(name)}${lastModified === undefined ? "" : `,lastModified ${b64(String(lastModified))}`}`,
  });
  expect(created.status, await created.clone().text()).toBe(201);
  const location = created.headers.get("location")!;
  const id = location.split("/").pop()!;
  const patched = await tusCall("PATCH", `${endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from(content));
  return { status: patched.status, file: patched.status === 200 ? ((await patched.json()) as { data: UploadedFile }).data : null, id };
}

async function upload(s: Session, target: string, files: { rel: string; content: string; lastModified?: number }[], dup?: "replace" | "keep" | "skip") {
  const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target, dup, files: files.map((f) => ({ rel: f.rel, size: Buffer.byteLength(f.content) })), fallbackName: "Upload Oct 6, 9:00 AM" } });
  const plan = res.json.data;
  if (res.status !== 200 || plan.kind !== "ready") return { status: res.status, plan, sent: [] };
  const sent = [];
  for (const [slot, file] of plan.files.entries()) sent.push(await sendFile(s, plan.endpoint, plan.batchId, slot, file.rel.split("/").pop()!, files[file.index]!.content, files[file.index]!.lastModified));
  return { status: res.status, plan, sent };
}

/** Waits until some connection waits for a row lock held by an open transaction. */
async function waitForALock(): Promise<void> {
  for (let tries = 0; tries < 100; tries++) {
    const [row] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if ((row?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("nothing waited for a lock");
}

const list = async (s: Session, id = "root") => (await callRoute<FolderView, { id: string }>(getFolder, { cookie: s.cookie, params: { id } })).json.data;

afterAll(async () => {
  for (const id of accounts) await rm(userRootOf(configuredVolumeRoot(), id), { recursive: true, force: true });
  await prisma.account.deleteMany({ where: { id: { in: accounts } } });
  await prisma.$disconnect();
  redis().disconnect();
});

describe("uploads", () => {
  it("records the file's own modification time, or the upload time without one", async () => {
    const s = await member();
    const before = Date.now();
    const { sent } = await upload(s, "root", [
      { rel: "old.txt", content: "a", lastModified: Date.UTC(2020, 0, 2) },
      { rel: "none.txt", content: "b" },
      { rel: "future.txt", content: "c", lastModified: Date.now() + 86_400_000 },
    ]);
    expect(sent.map((r) => r.status)).toEqual([200, 200, 200]);
    const rows = await prisma.node.findMany({ where: { accountId: s.id, type: "FILE" }, select: { name: true, modifiedAt: true } });
    const at = (name: string) => rows.find((row) => row.name === name)!.modifiedAt!.getTime();
    expect(at("old.txt")).toBe(Date.UTC(2020, 0, 2));
    for (const name of ["none.txt", "future.txt"]) expect(at(name)).toBeGreaterThanOrEqual(before);
    expect((await list(s)).children.find((child) => child.name === "old.txt")?.modifiedAt).toBe("2020-01-02T00:00:00.000Z");
  });

  it("finds files with the same content in a folder and its subfolders", async () => {
    const s = await member();
    const { sent } = await upload(s, "root", [
      { rel: "a.jpg", content: "same" },
      { rel: "b.jpg", content: "same" },
      { rel: "Trip/c.jpg", content: "same" },
      { rel: "Trip/d.jpg", content: "other" },
      { rel: "e.jpg", content: "diff" },
    ]);
    expect(sent.every((r) => r.status === 200)).toBe(true);
    const root = (await list(s)).folder.id;
    const shallow = await callRoute<DuplicatesResult, { id: string }>(duplicates, { cookie: s.cookie, params: { id: "root" }, query: "?recursive=0" });
    expect(shallow.status).toBe(200);
    expect(shallow.json.data).toMatchObject({ scanned: 3, unchecked: 0, truncated: false });
    expect(shallow.json.data.groups.map((group) => group.files.map((file) => file.name))).toEqual([["a.jpg", "b.jpg"]]);

    const deep = (await callRoute<DuplicatesResult, { id: string }>(duplicates, { cookie: s.cookie, params: { id: root }, query: "?recursive=1" })).json.data;
    expect(deep.scanned).toBe(5);
    const group = deep.groups[0]!;
    expect(group.files.map((file) => [file.name, file.folderPath, file.parentIsRoot])).toEqual([
      ["a.jpg", "", true],
      ["b.jpg", "", true],
      ["c.jpg", "Trip", false],
    ]);
    expect(group.wasted).toBe(String(2 * "same".length));

    const other = await member();
    expect((await callRoute(duplicates, { cookie: other.cookie, params: { id: root }, query: "?recursive=1" })).status).toBe(404);

    // DUPLICATES_MAX_SCAN limits how many files one scan compares; the rest is reported as truncated.
    const policy = getEnv("policy") as { DUPLICATES_MAX_SCAN: number };
    const saved = policy.DUPLICATES_MAX_SCAN;
    policy.DUPLICATES_MAX_SCAN = 2;
    try {
      const partial = (await callRoute<DuplicatesResult, { id: string }>(duplicates, { cookie: s.cookie, params: { id: root }, query: "?recursive=1" })).json.data;
      expect(partial).toMatchObject({ scanned: 2, truncated: true });
    } finally {
      policy.DUPLICATES_MAX_SCAN = saved;
    }
  });

  it("stores files byte for byte with folders, type and checksum", async () => {
    const s = await member();
    const { plan, sent } = await upload(s, "root", [
      { rel: "notes.txt", content: "hello world" },
      { rel: "Docs/deep/readme.md", content: "# hi" },
    ]);
    expect(plan.kind).toBe("ready");
    expect(sent.map((r) => r.status)).toEqual([200, 200]);
    expect(await readFile(join(s.root, "notes.txt"), "utf8")).toBe("hello world");
    expect(await readFile(join(s.root, "Docs", "deep", "readme.md"), "utf8")).toBe("# hi");

    const row = await prisma.node.findFirstOrThrow({ where: { accountId: s.id, name: "notes.txt" } });
    expect(row).toMatchObject({ kind: "OTHER", mime: "text/plain", size: 11n, sha256: createHash("sha256").update("hello world").digest("hex") });
    const root = await list(s);
    expect(root.children.map((c) => c.name).sort()).toEqual(["Docs", "notes.txt"]);
  });

  it("places the files of a batch sent at the same time, in any order, under shared new folders", async () => {
    const s = await member();
    const files = [
      { rel: "Trip/a.txt", content: "a" },
      { rel: "Trip/b.txt", content: "bb" },
      { rel: "Trip/day 2/c.txt", content: "ccc" },
      { rel: "d.txt", content: "dddd" },
    ];
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: files.map((f) => ({ rel: f.rel, size: Buffer.byteLength(f.content) })), fallbackName: "Upload Oct 6, 9:00 AM" } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error(`expected a ready plan, got ${plan.kind}`);
    // Last slot first, all at once: the browser sends several files together and they finish in any order.
    const slots = [...plan.files.entries()].reverse();
    const sent = await Promise.all(slots.map(([slot, file]) => sendFile(s, plan.endpoint, plan.batchId, slot, file.rel.split("/").pop()!, files[file.index]!.content)));
    expect(sent.map((r) => r.status)).toEqual([200, 200, 200, 200]);

    for (const file of files) expect(await readFile(join(s.root, ...file.rel.split("/")), "utf8")).toBe(file.content);
    expect(await prisma.node.count({ where: { accountId: s.id, type: "FOLDER", name: "Trip" } })).toBe(1);
    expect(await prisma.node.count({ where: { accountId: s.id, type: "FOLDER", name: "day 2" } })).toBe(1);
    expect((await list(s)).children.map((c) => c.name).sort()).toEqual(["Trip", "d.txt"]);
  });

  it("stores a re-upload of the same content as a hard link, which outlives the first file", async () => {
    const s = await member();
    const first = await upload(s, "root", [{ rel: "photo.jpg", content: "same bytes" }]);
    const again = await upload(s, "root", [{ rel: "copy of photo.jpg", content: "same bytes" }, { rel: "other.jpg", content: "other bytes" }]);
    expect([...first.sent, ...again.sent].map((r) => r.status)).toEqual([200, 200, 200]);
    const [a, b, c] = await Promise.all(["photo.jpg", "copy of photo.jpg", "other.jpg"].map((name) => stat(join(s.root, name))));
    expect(b!.ino).toBe(a!.ino);
    expect(c!.ino).not.toBe(a!.ino);
    // The storage limit still counts both.
    expect((await list(s)).folder.size).toBe(String(2 * "same bytes".length + "other bytes".length));
    // No staged bytes are left behind for the linked one.
    expect((await readdir(layoutOf(configuredVolumeRoot()).uploads)).filter((name) => name === again.sent[0]!.id)).toEqual([]);

    expect((await callRoute(remove, { method: "POST", cookie: s.cookie, body: { ids: [first.sent[0]!.file!.nodeId] } })).status).toBe(200);
    expect(await readFile(join(s.root, "copy of photo.jpg"), "utf8")).toBe("same bytes");
  });

  it("names Home upload folders like the design", async () => {
    const s = await member();
    const trip = await upload(s, "home", [{ rel: "Trip/day1/a.txt", content: "a" }]);
    expect(trip.plan.kind === "ready" && trip.plan.folder.name).toBe("Trip");
    const loose = await upload(s, "home", [
      { rel: "a.txt", content: "a" },
      { rel: "b.txt", content: "b" },
    ]);
    expect(loose.plan.kind === "ready" && loose.plan.folder.name).toBe("Upload Oct 6, 9:00 AM");
    expect(await readFile(join(s.root, "Trip", "day1", "a.txt"), "utf8")).toBe("a");
  });

  it("limits the depth of Home uploads like uploads into a folder", async () => {
    const s = await member();
    const deep = Array.from({ length: STORAGE.maxFolderDepth }, (_, index) => `d${index}`).join("/");
    const res = await callRoute(prepare, { method: "POST", cookie: s.cookie, body: { target: "home", files: [{ rel: `${deep}/a.txt`, size: 1 }, { rel: "b.txt", size: 1 }] } });
    expect([res.status, res.json.error]).toEqual([400, "Folders are nested too deeply."]);
  });

  it("removes the received bytes when an upload cannot be placed", async () => {
    const s = await member();
    const target = (await callRoute<CreatedFolder>(createFolder, { method: "POST", cookie: s.cookie, body: { parentId: "root", name: "Inbox" } })).json.data.folder;
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: target.id, files: [{ rel: "a.txt", size: 5 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    const id = created.headers.get("location")!.split("/").pop()!;
    // The folder goes away while the upload is still running.
    await callRoute(remove, { method: "POST", cookie: s.cookie, body: { ids: [target.id] } });
    const finished = await tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("hello"));
    expect(finished.status).toBeGreaterThanOrEqual(400);
    const uploads = await readdir(layoutOf(configuredVolumeRoot()).uploads);
    expect(uploads.filter((name) => name.startsWith(id))).toEqual([]);
    expect(await prisma.node.count({ where: { accountId: s.id, name: "a.txt" } })).toBe(0);
  });

  it("places the file under its folder's new name when the folder is renamed as the upload finishes", async () => {
    const s = await member();
    const target = (await callRoute<CreatedFolder>(createFolder, { method: "POST", cookie: s.cookie, body: { parentId: "root", name: "Inbox" } })).json.data.folder;
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: target.id, files: [{ rel: "Sub/a.txt", size: 5 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("a.txt")}` });
    const id = created.headers.get("location")!.split("/").pop()!;
    // A rename of the folder holds its row (and has renamed the disk) while the upload finishes.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let renamed!: () => void;
    const onDisk = new Promise<void>((resolve) => (renamed = resolve));
    const renaming = prisma.$transaction(async (tx) => {
      await tx.node.update({ where: { id: target.id }, data: { name: "Outbox" } });
      await renameOnDisk(join(s.root, "Inbox"), join(s.root, "Outbox"));
      renamed();
      await released;
    });
    await onDisk;
    const finishing = tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("hello"));
    await waitForALock();
    release();
    await renaming;
    expect((await finishing).status).toBe(200);
    expect(await readFile(join(s.root, "Outbox", "Sub", "a.txt"), "utf8")).toBe("hello");
    expect(await readdir(s.root)).toEqual(["Outbox"]);
  });

  it("places the file again from the received bytes when its placing transaction meets a conflict", async () => {
    const s = await member();
    const trash = layoutOf(configuredVolumeRoot()).trash;
    const trashedBefore = await readdir(trash).catch(() => []);
    const placing = vi.spyOn(LocalVolumeDriver.prototype, "moveIntoPlace");
    const push = UndoStack.prototype.push;
    // The first try is rolled back after the file reached its folder, as a deadlock with a
    // concurrent move would: the bytes go back to the upload area and the next try places them.
    let conflicts = 1;
    vi.spyOn(UndoStack.prototype, "push").mockImplementation(function (this: UndoStack, label, run) {
      push.call(this, label, run);
      if (label === "return placed file" && conflicts-- > 0) throw itemsChanging();
    });
    let uploadId: string;
    try {
      const { sent } = await upload(s, "root", [{ rel: "Sub/retried.txt", content: "placed once" }]);
      expect(sent[0]!.status).toBe(200);
      expect(placing).toHaveBeenCalledTimes(2);
      uploadId = sent[0]!.id;
    } finally {
      vi.restoreAllMocks();
    }
    expect(await readFile(join(s.root, "Sub", "retried.txt"), "utf8")).toBe("placed once");
    expect(await prisma.node.count({ where: { accountId: s.id, name: "retried.txt" } })).toBe(1);
    const uploads = await readdir(layoutOf(configuredVolumeRoot()).uploads);
    expect(uploads.filter((name) => name.startsWith(uploadId))).toEqual([]);
    expect(await readdir(trash).catch(() => [])).toEqual(trashedBefore);
  });

  it("asks about duplicates and applies replace, keep both or skip", async () => {
    const s = await member();
    await upload(s, "root", [{ rel: "a.txt", content: "one" }]);
    const asked = await upload(s, "root", [{ rel: "a.txt", content: "two" }]);
    expect(asked.plan).toEqual({ kind: "duplicates", names: ["a.txt"] });

    await upload(s, "root", [{ rel: "a.txt", content: "two" }], "keep");
    expect(await readFile(join(s.root, "a (2).txt"), "utf8")).toBe("two");
    await upload(s, "root", [{ rel: "a.txt", content: "three" }], "replace");
    expect(await readFile(join(s.root, "a.txt"), "utf8")).toBe("three");
    expect(await prisma.node.count({ where: { accountId: s.id, name: "a.txt" } })).toBe(1);
    expect((await upload(s, "root", [{ rel: "a.txt", content: "x" }], "skip")).plan).toEqual({ kind: "nothing" });
  });

  it("replaces a file's content, keeping its share link, settings, tags and link history", async () => {
    const s = await member();
    await upload(s, "root", [{ rel: "doc.txt", content: "first" }]);
    const before = await prisma.node.findFirstOrThrow({ where: { accountId: s.id, name: "doc.txt" } });
    await prisma.node.update({ where: { id: before.id }, data: { tags: ["work"], visibility: "PUBLIC", note: "keep me", downloadLimit: 5, downloads: 2, hasThumb: true } });
    await prisma.linkEvent.create({ data: { nodeId: before.id, kind: "DOWNLOAD", fileName: "doc.txt" } });
    await prisma.favorite.create({ data: { id: before.id, accountId: s.id, nodeId: before.id } });
    const { sent } = await upload(s, "root", [{ rel: "doc.txt", content: "second version" }], "replace");
    // New content, new id: cached bytes are keyed by the id.
    const nodeId = sent[0]!.file!.nodeId;
    expect(nodeId).not.toBe(before.id);
    const after = await prisma.node.findUniqueOrThrow({ where: { id: nodeId } });
    expect({ linkId: after.linkId, tags: after.tags, visibility: after.visibility, note: after.note, downloadLimit: after.downloadLimit, downloads: after.downloads }).toEqual({
      linkId: before.linkId,
      tags: ["work"],
      visibility: "PUBLIC",
      note: "keep me",
      downloadLimit: 5,
      downloads: 2,
    });
    expect(after.size).toBe(BigInt(Buffer.byteLength("second version")));
    expect(after.sha256).toBe(createHash("sha256").update("second version").digest("hex"));
    expect(after.hasThumb).toBe(false);
    expect(await prisma.linkEvent.count({ where: { nodeId } })).toBe(1);
    // Still in Favorites: the favorite follows the new row.
    expect(await prisma.favorite.count({ where: { nodeId } })).toBe(1);
    expect(await prisma.node.count({ where: { id: before.id } })).toBe(0);
    expect(await readFile(join(s.root, "doc.txt"), "utf8")).toBe("second version");
    expect(await prisma.node.count({ where: { accountId: s.id, name: "doc.txt" } })).toBe(1);
  });

  it("removes the received bytes when the upload cannot be placed, so a retry starts over", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "late.txt", size: 4 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "4", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("late.txt")}` });
    const id = created.headers.get("location")!.split("/").pop()!;
    // The account starts moving to another volume while the bytes are on their way.
    await prisma.account.update({ where: { id: s.id }, data: { migrating: true } });
    try {
      const patched = await tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("data"));
      expect(patched.status).toBeGreaterThanOrEqual(400);
    } finally {
      await prisma.account.update({ where: { id: s.id }, data: { migrating: false } });
    }
    const uploads = await readdir(layoutOf(configuredVolumeRoot()).uploads);
    expect(uploads.filter((name) => name.startsWith(id))).toEqual([]);
    expect((await tusCall("HEAD", `${plan.endpoint}/${id}`, s.cookie, {})).status).toBe(404);
    expect(await prisma.node.count({ where: { accountId: s.id, name: "late.txt" } })).toBe(0);
  });

  it("removes the received bytes when the volume goes offline as the upload finishes", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "offline.txt", size: 4 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "4", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("offline.txt")}` });
    const id = created.headers.get("location")!.split("/").pop()!;
    await tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("da"));
    const owner = await prisma.account.findUniqueOrThrow({ where: { id: s.id } });
    const { status } = await prisma.storageVolume.findUniqueOrThrow({ where: { id: owner.volumeId }, select: { status: true } });
    // An admin takes the (still mounted) volume offline after the request got past the route.
    await prisma.storageVolume.update({ where: { id: owner.volumeId }, data: { status: "OFFLINE" } });
    try {
      const batch = await loadBatch(plan.batchId);
      if (!batch) throw new Error("expected the batch");
      await expect(finalizeUpload(owner, batch, 0, id)).rejects.toThrow();
    } finally {
      await prisma.storageVolume.update({ where: { id: owner.volumeId }, data: { status } });
    }
    const uploads = await readdir(layoutOf(configuredVolumeRoot()).uploads);
    expect(uploads.filter((name) => name.startsWith(id))).toEqual([]);
    expect(await prisma.node.count({ where: { accountId: s.id, name: "offline.txt" } })).toBe(0);
  });

  it("enforces names, quota and upload ownership", async () => {
    const s = await member();
    expect((await upload(s, "root", [{ rel: "bad/../x.txt", content: "x" }])).status).toBe(400);
    await prisma.account.update({ where: { id: s.id }, data: { quotaBytes: 5n } });
    const full = await callRoute(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "big.txt", size: 6 }] } });
    expect(full.status).toBe(507);
    expect(full.json.error).toBe("Not enough space: 5 B left of 5 B");
    await prisma.account.update({ where: { id: s.id }, data: { quotaBytes: null } });

    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "mine.txt", size: 4 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "4", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    const id = created.headers.get("location")!.split("/").pop()!;

    const intruder = await member();
    const stolen = await tusCall("PATCH", `${plan.endpoint}/${id}`, intruder.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("evil"));
    expect(stolen.status).toBe(404);
    const foreignBatch = await tusCall("POST", plan.endpoint, intruder.cookie, { "upload-length": "4", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    expect(foreignBatch.status).toBe(404);
    const wrongSize = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "9", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    expect(wrongSize.status).toBe(400);
  });

  it("refuses uploads whose size is sent later than the planned one (quota bypass)", async () => {
    const s = await member();
    await prisma.account.update({ where: { id: s.id }, data: { quotaBytes: 5n } });
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "small.txt", size: 1 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");

    const content = "far more than the five bytes this account may store";
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-defer-length": "1", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    if (created.status === 201) {
      const id = created.headers.get("location")!.split("/").pop()!;
      await tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "upload-length": String(content.length), "content-type": "application/offset+octet-stream" }, Buffer.from(content));
    }

    expect(created.status).toBe(400);
    expect((await list(s)).children).toHaveLength(0);
  });

  it("reserves the space of started uploads so parallel ones cannot overrun the quota", async () => {
    const s = await member();
    await prisma.account.update({ where: { id: s.id }, data: { quotaBytes: 10n } });
    // Two batches planned at once both fit on their own.
    type ReadyPlan = Extract<PrepareUploadResult, { kind: "ready" }>;
    const plans: ReadyPlan[] = [];
    for (const rel of ["one.txt", "two.txt"]) {
      const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel, size: 6 }] } });
      if (res.json.data.kind !== "ready") throw new Error("expected a ready plan");
      plans.push(res.json.data);
    }
    const start = (plan: ReadyPlan) => tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "6", "upload-metadata": `batch ${b64(plan.batchId)},index ${b64("0")}` });
    const [first, second] = plans as [ReadyPlan, ReadyPlan];

    const started = await start(first);
    expect(started.status).toBe(201);
    const refused = await start(second);
    expect([refused.status, await refused.text()]).toEqual([507, "Not enough space: 4 B left of 10 B"]);
    // Planning another upload also counts the one in progress.
    const planned = await callRoute(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "three.txt", size: 6 }] } });
    expect(planned.status).toBe(507);

    // Cancelling gives the space back.
    const id = started.headers.get("location")!.split("/").pop()!;
    expect((await tusCall("DELETE", `${first.endpoint}/${id}`, s.cookie, {})).status).toBe(204);
    await expect.poll(async () => (await start(second)).status).toBe(201);
  });

  it("releases the reservation when an upload finishes", async () => {
    const s = await member();
    await prisma.account.update({ where: { id: s.id }, data: { quotaBytes: 10n } });
    expect((await upload(s, "root", [{ rel: "a.txt", content: "123456" }])).sent[0]!.status).toBe(200);
    // 6 bytes used, nothing pending: 4 bytes fit, 5 do not.
    expect((await upload(s, "root", [{ rel: "b.txt", content: "1234" }])).sent[0]!.status).toBe(200);
    expect((await upload(s, "root", [{ rel: "c.txt", content: "1" }])).status).toBe(507);
  });

  it("gives everything back at once when an upload's batch is gone before it finishes", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "late.txt", size: 5 }], fallbackName: "Upload" } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const meta = `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("late.txt")}`;
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": meta });
    const id = created.headers.get("location")!.split("/").pop()!;
    expect(await reservedBytes({ kind: "account", id: s.id })).toBe(5n);
    // The batch expired (or its link was deleted) while the file was on its way.
    await redis().del(`upload:batch:${plan.batchId}`);
    const done = await tusCall("PATCH", `${plan.endpoint}/${id}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("hello"));
    expect(done.status).toBe(404);
    // Its reservation and received bytes go now, not after UPLOAD_TMP_TTL_HOURS.
    expect(await reservedBytes({ kind: "account", id: s.id })).toBe(0n);
    expect((await readdir(layoutOf(configuredVolumeRoot()).uploads)).filter((name) => name.startsWith(id))).toEqual([]);
  });

  it("places one file per batch slot: once it is placed, later uploads for the slot are refused", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "empty.txt", size: 0 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const meta = `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("empty.txt")}`;
    // A zero-length upload finishes with its POST.
    const first = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "0", "upload-metadata": meta });
    expect(first.status).toBe(200);
    for (let i = 0; i < 3; i += 1) {
      const again = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "0", "upload-metadata": meta });
      expect([again.status, await again.text()]).toEqual([400, "This file was already uploaded."]);
    }
    expect(await prisma.node.count({ where: { accountId: s.id, name: { startsWith: "empty" } } })).toBe(1);
  });

  it("frees a slot when its upload is cancelled or refused, so the file can be sent again", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "again.txt", size: 5 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const meta = `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("again.txt")}`;
    const created = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": meta });
    const id = created.headers.get("location")!.split("/").pop()!;
    expect((await tusCall("DELETE", `${plan.endpoint}/${id}`, s.cookie, {})).status).toBe(204);
    await expect.poll(async () => (await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": meta })).status).toBe(201);
    // A size the batch did not plan is refused before it can take the slot.
    const other = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "sized.txt", size: 3 }] } });
    if (other.json.data.kind !== "ready") throw new Error("expected a ready plan");
    const sized = `batch ${b64(other.json.data.batchId)},index ${b64("0")},filename ${b64("sized.txt")}`;
    expect((await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "9", "upload-metadata": sized })).status).toBe(400);
    expect((await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "3", "upload-metadata": sized })).status).toBe(201);
  });

  it("lets a retried create take over the slot and discards the earlier upload", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "retry.txt", size: 5 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const meta = `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("retry.txt")}`;
    // The first create's answer is lost (connection dropped); the client creates again.
    const lost = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": meta });
    const lostId = lost.headers.get("location")!.split("/").pop()!;
    const retried = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "5", "upload-metadata": meta });
    expect(retried.status).toBe(201);
    const retriedId = retried.headers.get("location")!.split("/").pop()!;
    // Only the newer upload's space stays reserved, and the earlier one is gone.
    expect(await reservedBytes({ kind: "account", id: s.id })).toBe(5n);
    expect((await tusCall("PATCH", `${plan.endpoint}/${lostId}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("first"))).status).toBe(404);
    const done = await tusCall("PATCH", `${plan.endpoint}/${retriedId}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("hello"));
    expect(done.status).toBe(200);
    expect(await prisma.node.count({ where: { accountId: s.id, name: { startsWith: "retry" } } })).toBe(1);
  });

  it("places nothing for an upload whose slot was taken over meanwhile", async () => {
    const s = await member();
    const res = await callRoute<PrepareUploadResult>(prepare, { method: "POST", cookie: s.cookie, body: { target: "root", files: [{ rel: "race.txt", size: 4 }] } });
    const plan = res.json.data;
    if (plan.kind !== "ready") throw new Error("expected a ready plan");
    const meta = `batch ${b64(plan.batchId)},index ${b64("0")},filename ${b64("race.txt")}`;
    const first = await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "4", "upload-metadata": meta });
    const firstId = first.headers.get("location")!.split("/").pop()!;
    // Half of the bytes arrive, then a second upload of the file takes the slot.
    expect((await tusCall("PATCH", `${plan.endpoint}/${firstId}`, s.cookie, { "upload-offset": "0", "content-type": "application/offset+octet-stream" }, Buffer.from("ra"))).status).toBe(204);
    expect((await tusCall("POST", plan.endpoint, s.cookie, { "upload-length": "4", "upload-metadata": meta })).status).toBe(201);
    expect((await tusCall("PATCH", `${plan.endpoint}/${firstId}`, s.cookie, { "upload-offset": "2", "content-type": "application/offset+octet-stream" }, Buffer.from("ce"))).status).toBe(404);
    expect(await prisma.node.count({ where: { accountId: s.id, name: { startsWith: "race" } } })).toBe(0);
  });
});

