import "server-only";
import { createReadStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { fileTypeFromFile } from "file-type";
import { STORAGE, UPLOAD } from "@/config/policy";
import type { PrepareUploadInput, PrepareUploadResult, UploadedFile } from "@/contracts/uploads";
import { randomString, ID_ALPHABET, newLinkId, newNodeId } from "@/domain/ids";
import { nameError, uniqName } from "@/domain/names";
import { folderCount, homeUploadPlan, mimeFromName, uploadFallbackName } from "@/domain/upload";
import { db } from "../db/client";
import { recordActivity } from "./file-activity.service";
import { retryOnUniqueViolation } from "../db/errors";
import { ApiError } from "../http/api-error";
import { addReceived } from "../repositories/file-request.repo";
import { carriedSettingsOf, createFileNode, createFolderNode, findChildByName, findFileWithContent, findNode, findRootFolder, listSiblingNames, type NodeRow } from "../repositories/node.repo";
import { ancestorChain, existingFilePaths } from "../repositories/node-tree.repo";
import { findVolume } from "../repositories/volume.repo";
import { sha256Of } from "../storage/hash";
import { driverFor, stagingDriverFor } from "../storage/registry";
import type { StorageDriver } from "../storage/driver";
import { loadBatch, saveBatch, type UploadBatch } from "../upload/batches";
import { handOver, setAside } from "./file-version.service";
import { assertItemRoom } from "./item-limit.service";
import { createFolder } from "./node.service";
import { assertSpace, reserveSpace, spaceOf, type SpaceOwner } from "./space.service";
import { resumableUploads } from "../upload/resume";
import { assertAccountWritable, driverForAccount, requireVolume, withAccountWrite } from "./volume.service";
import { enqueueMedia, enqueueScan } from "../jobs/queue";
import { countOne } from "../metrics/counters";
import { lockedLocationOf, lockedLocationsForChange } from "./node/location";
import { retryWhileChanging } from "./node/changing";
import { logger } from "../logger";
import { scanningEnabled } from "../scan/clamd";
import { isProcessedKind } from "@/domain/media";
import { dbKindOfMime } from "./node/dto";

type Owner = SpaceOwner;

/** Folder depth of the folder a Home upload creates: the account root, then the upload folder. */
const HOME_UPLOAD_DEPTH = 2;
/** The upload's folder (or one above it) was deleted while the file was on its way. */
const FOLDER_GONE_MESSAGE = "The folder this upload goes to was deleted.";

/** Files plus the folders their paths create, at most (existing folders are reused). */
const newItemCount = (rels: readonly string[]) => rels.length + folderCount(rels);


/** Rejects a path with an invalid segment, naming the first problem (design wording). */
export function checkRelPath(rel: string): void {
  for (const segment of rel.split("/")) {
    const error = nameError(segment);
    if (error) throw new ApiError("BAD_REQUEST", error, { fields: { files: error } });
  }
}

/** The volume a tus request (`/api/uploads/tus/<volumeId>/…`) writes to; null when it is unknown or offline. */
export async function tusVolume(volumeId: string | undefined) {
  const volume = volumeId ? await findVolume(db(), volumeId) : null;
  return volume && volume.status !== "OFFLINE" ? volume : null;
}

/** Space for a batch, not counting twice the unfinished uploads it may resume (`resumableUploads`). */
async function assertBatchSpace(owner: Owner, files: readonly { rel: string; size: number }[], space: Parameters<typeof assertSpace>[2], volume: Parameters<typeof resumableUploads>[1]): Promise<void> {
  const covering = await resumableUploads(owner, volume, files);
  await assertSpace(owner, files.reduce((sum, file) => sum + file.size, 0), space, { covering });
}

/**
 * Plans an upload: validates names, reports duplicates for the
 * dialog, checks quota and disk space, creates the Home upload folder, and stores the batch
 * the tus server will accept files for.
 */
export async function prepareUpload(owner: Owner, input: PrepareUploadInput, { apiTokenId }: { apiTokenId?: string } = {}): Promise<PrepareUploadResult> {
  input.files.forEach((file) => checkRelPath(file.rel));
  await assertAccountWritable(owner.id);
  const volume = await requireVolume(owner.volumeId);
  const driver = driverFor(volume);
  const space = { id: volume.id, reservePct: volume.reservePct, driver };

  let files = input.files.map((file, index) => ({ ...file, index }));
  let folder: Pick<NodeRow, "id" | "name">;
  const fromHome = input.target === "home";

  if (fromHome) {
    const plan = homeUploadPlan(
      files.map((file) => file.rel),
      input.fallbackName && !nameError(input.fallbackName) ? input.fallbackName : uploadFallbackName(new Date()),
    );
    files = files.map((file, position) => ({ ...file, rel: plan.rels[position]! }));
    // The root, the new upload folder, then each file's folders.
    if (files.some((file) => HOME_UPLOAD_DEPTH + file.rel.split("/").length > STORAGE.maxFolderDepth)) throw new ApiError("BAD_REQUEST", "Folders are nested too deeply.");
    await assertItemRoom(owner, newItemCount(files.map((file) => file.rel)) + 1);
    await assertBatchSpace(owner, files, space, volume);
    folder = (await createFolder(owner, "root", plan.name)).folder;
  } else {
    const target = input.target === "root" ? await findRootFolder(db(), owner.id) : await findNode(db(), owner.id, input.target);
    if (!target || target.type !== "FOLDER") throw new ApiError("NOT_FOUND");
    const depth = (await ancestorChain(db(), target.id)).length;
    if (files.some((file) => depth + file.rel.split("/").length > STORAGE.maxFolderDepth)) throw new ApiError("BAD_REQUEST", "Folders are nested too deeply.");
    const existing = await existingFilePaths(db(), target.id, files.map((file) => file.rel));
    const isDuplicate = (rel: string) => existing.has(rel);
    const duplicates = files.filter((file) => isDuplicate(file.rel));
    if (duplicates.length > 0 && !input.dup) return { kind: "duplicates", names: duplicates.map((file) => file.rel) };
    if (input.dup === "skip") files = files.filter((file) => !isDuplicate(file.rel));
    if (files.length === 0) return { kind: "nothing" };
    await assertItemRoom(owner, newItemCount(files.map((file) => file.rel)));
    await assertBatchSpace(owner, files, space, volume);
    folder = target;
  }

  const batchId = randomString(UPLOAD.batchIdLength, ID_ALPHABET);
  const batch: UploadBatch = { accountId: owner.id, volumeId: volume.id, folderId: folder.id, fromHome, dup: input.dup ?? "keep", files: files.map(({ rel, size }) => ({ rel, size })), ...(apiTokenId ? { apiTokenId } : {}) };
  await saveBatch(batchId, batch);
  return {
    kind: "ready",
    batchId,
    endpoint: `/api/uploads/tus/${volume.id}`,
    folder: { id: folder.id, name: folder.name },
    files: files.map((file) => ({ index: file.index, rel: file.rel, size: file.size })),
  };
}

/** Validates a new tus upload against its batch and reserves its space; returns the batch entry. */
export async function checkUploadStart(owner: Owner, batchId: string, slot: number, size: number | undefined, volumeId: string, uploadId: string): Promise<{ batch: UploadBatch; rel: string }> {
  const batch = await loadBatch(batchId);
  const entry = batch?.files[slot];
  if (!batch || !entry || batch.accountId !== owner.id || batch.volumeId !== volumeId) throw new ApiError("NOT_FOUND", "This upload has expired. Start it again.");
  // The size must be known now (no tus Upload-Defer-Length): quota and free space are checked
  // against it, and tus then refuses any byte past it.
  if (size !== entry.size) throw new ApiError("BAD_REQUEST", "The file changed since the upload started.");
  await assertAccountWritable(owner.id);
  const volume = await requireVolume(batch.volumeId);
  await reserveSpace(owner, uploadId, entry.size, spaceOf(volume));
  return { batch, rel: entry.rel };
}

/** Finds or creates the folder chain below the upload folder (folder uploads keep their structure); returns the last folder's id. */
async function ensureFolders(owner: Owner, driver: StorageDriver, baseId: string, dirs: string[]): Promise<string> {
  let parentId = baseId;
  for (const dir of dirs) {
    // A parallel upload may create the same folder first: the next try finds and uses it.
    parentId = await retryOnUniqueViolation(async () => {
      const existing = await findChildByName(db(), parentId, dir);
      if (existing?.type === "FOLDER") return existing.id;
      // A file already has this name: put the folder next to it as "Name (2)".
      const name = existing ? uniqName(await listSiblingNames(db(), parentId), dir, false) : dir;
      // Waits for and blocks a move of the account to another volume (docs/architecture.md "쓰기 잠금").
      const created = await withAccountWrite(owner, driver, async (tx, undo) => {
        // The parent's path is read under its folders' locks: a rename meanwhile cannot put the new
        // folder on the disk under the old name.
        const parent = await lockedLocationOf(tx, owner.id, parentId);
        if (!parent) throw new ApiError("NOT_FOUND", FOLDER_GONE_MESSAGE);
        const row = await createFolderNode(tx, { id: newNodeId(), accountId: owner.id, parentId, name, linkId: newLinkId() });
        const location = { accountId: owner.id, segments: [...parent.segments, name] };
        await driver.createFolder(location);
        undo.push("remove upload folder", async () => {
          await driver.moveToTrash(location);
        });
        return row;
      });
      return created.id;
    });
  }
  return parentId;
}

/**
 * Moves a finished upload into place and records it: content-detected type, SHA-256, the
 * file's own modification time (the upload time when the sender gave none) and the batch's
 * duplicate policy (replace, keep both as "name (2)", or skip).
 */
export async function finalizeUpload(owner: Owner, batch: UploadBatch, slot: number, uploadId: string, modifiedAt: Date | null = null): Promise<UploadedFile> {
  const entry = batch.files[slot];
  if (!entry) throw new ApiError("NOT_FOUND");
  // Without its volume the received bytes cannot be reached (nor removed) from here.
  const volume = await requireVolume(batch.volumeId);
  // Not driverFor: an OFFLINE volume refuses the upload below, and its received bytes still go.
  const staging = stagingDriverFor(volume);
  try {
    const driver = await driverForAccount(owner, "write");
    // The recorded size counts toward the quota, so it must be the size of the bytes received.
    if ((await staging.stagedUploadSize(uploadId)) !== entry.size) throw new ApiError("BAD_REQUEST", "The file changed since the upload started.");
    return await placeUpload(owner, driver, batch, entry, staging.stagedUploadPath(uploadId), modifiedAt ?? new Date());
  } catch (error) {
    // Any refusal (volume busy or offline, its folder deleted meanwhile, a name clash, locks still
    // changing after UPLOAD.placeRetryDelaysMs) removes the received bytes. Left in place they would sit in the temp area where no quota sees
    // them, and a retry would find the upload complete (offset = length) and stop without
    // this step ever running again; removed, the retry gets 404 and starts a new upload.
    await staging.discardUpload(uploadId);
    throw error;
  }
}

/** Puts a received upload into its folder and records it (the second half of {@link finalizeUpload}). */
async function placeUpload(owner: Owner, driver: StorageDriver, batch: UploadBatch, entry: UploadBatch["files"][number], tempPath: string, modifiedAt: Date): Promise<UploadedFile> {
  const parts = entry.rel.split("/");
  const fileName = parts.at(-1)!;
  // The account's own folder never moves, so it may be (re)created; folders below it must exist.
  await driver.ensureUserRoot(owner.id);
  // A move or rename of a folder on the way can hold its locks a moment: the received bytes stay
  // where they are and the step runs again (UPLOAD.placeRetryDelaysMs), instead of making the
  // client send the whole file again.
  const folderId = await retryWhileChanging(() => ensureFolders(owner, driver, batch.folderId, parts.slice(0, -1)), UPLOAD.placeRetryDelaysMs);

  const detected = await fileTypeFromFile(tempPath).catch(() => undefined);
  const mime = detected?.mime ?? mimeFromName(fileName);
  const sha256 = await sha256Of(createReadStream(tempPath));
  // A visitor's file is scanned before anyone else can get it (CLAMAV_HOST); the owner's own uploads are not.
  const scanned = Boolean(batch.requestId) && scanningEnabled();
  let linked = false;

  const { row, replace } = await retryWhileChanging(() => withAccountWrite(owner, driver, async (tx, undo) => {
    linked = false;
    // The name is chosen under the folder's lock: two uploads of one name finishing together take
    // turns, and the second one sees the first and becomes "name (2)" instead of failing on the
    // unique (parentId, name) index and losing what it received.
    // Its path is read under the same lock (and its parents' FOR SHARE), so a rename of the folder
    // or one above it while the file was hashed cannot put the file on the disk under the old name.
    const folder = (await lockedLocationsForChange(tx, owner.id, [folderId])).get(folderId);
    if (!folder) throw new ApiError("NOT_FOUND", FOLDER_GONE_MESSAGE);
    const existing = await findChildByName(tx, folderId, fileName);
    const replace = batch.dup === "replace" && existing?.type === "FILE" ? existing : null;
    // Checked when the batch was prepared too; again here, as files of other batches may have
    // arrived since (a replacement adds no item).
    if (!replace) await assertItemRoom(owner, 1, tx);
    const name = existing && !replace ? uniqName(await listSiblingNames(tx, folderId), fileName, true) : fileName;
    const location = { accountId: owner.id, segments: [...folder.segments, name] };
    // The same bytes already in the account: link to them instead of keeping a second copy.
    const twin = await findFileWithContent(tx, owner.id, sha256, BigInt(entry.size), replace?.id ?? null);
    // The replaced bytes become an earlier version (FILE_VERSIONS_DAYS) or go to the trash, and
    // the old row steps aside (its name and link are taken by the replacement below).
    const aside = replace ? await setAside(tx, driver, undo, owner.id, replace, location) : null;
    // New content gets a new id (cached bytes are keyed by it, docs/architecture.md), but a
    // replaced file hands over its share link, the link's settings, tags and history, so
    // links already sent keep working.
    const placed = await createFileNode(tx, {
      id: newNodeId(),
      accountId: owner.id,
      parentId: folderId,
      name,
      kind: dbKindOfMime(mime),
      mime,
      size: BigInt(entry.size),
      sha256,
      modifiedAt,
      // Files a visitor sent through an upload-only link stay private until the owner shares
      // them: in a public folder they would otherwise be published at once, from the owner's site.
      ...(replace ? carriedSettingsOf(replace) : { linkId: newLinkId(), ...(batch.requestId ? { visibility: "PRIVATE" as const } : {}) }),
      ...(scanned ? { scanState: "PENDING" as const } : {}),
    });
    if (replace && aside) {
      await aside.recordFor(tx, placed.id);
      await handOver(tx, replace, placed.id);
    }
    await recordActivity(tx, owner.id, replace ? "REPLACE" : "UPLOAD", [{ nodeId: placed.id, folderId, name }], batch.requestId ? "LINK" : undefined);
    // A file sent through an upload-only link counts against the link with the file itself: a
    // count recorded after the commit could fail, and the visitor's retry would then place the
    // file a second time as "name (2)".
    if (batch.requestId) await addReceived(tx, batch.requestId, BigInt(entry.size));
    // The twin's path is read with it and its folders locked, so a rename or move meanwhile
    // cannot leave the link pointing at another file of the same size.
    const twinLocation = twin ? await lockedLocationOf(tx, owner.id, twin.id) : null;
    linked = twinLocation !== null && (await driver.linkExisting(twinLocation, location, entry.size));
    if (linked) {
      undo.push("remove linked file", async () => {
        await driver.moveToTrash(location);
      });
    } else {
      await driver.moveIntoPlace(tempPath, location);
      // Back to the temp area, not the trash: the next try (or the discard after the last) finds it there.
      undo.push("return placed file", async () => {
        await driver.returnToStaging(location, tempPath);
      });
    }
    return { row: placed, replace };
  }), UPLOAD.placeRetryDelaysMs);
  // tus keeps upload state next to the data file; the data moved (or was linked), so drop the state too.
  await unlink(`${tempPath}.json`).catch(() => undefined);
  if (linked) {
    await driver.discardStaged(tempPath);
    void countOne("deduplicated_files");
  }
  if (replace) await driver.removeAssets(owner.id, [replace.id]).catch((error: unknown) => logger.warn("old media assets not removed", { error }));
  // Thumbnails and copies are made only once the scan found the file clean (scan.service.ts).
  if (scanned) void enqueueScan([row.id]);
  else if (isProcessedKind(row.kind)) void enqueueMedia([row.id]);
  return { nodeId: row.id, name: row.name, folderId };
}
