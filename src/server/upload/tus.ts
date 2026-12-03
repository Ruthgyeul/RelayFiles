import "server-only";
import { BYTES_PER_GB } from "@/domain/quota";
import { clientModifiedAt } from "@/domain/upload";
import { FileStore } from "@tus/file-store";
import { EVENTS, Server, type Upload } from "@tus/server";
import { getEnv } from "@/config/env";
import { API } from "@/config/policy";
import { ERRORS } from "@/contracts/errors";
import { UPLOAD_METADATA } from "@/contracts/uploads";
import { deviceOfRequest } from "../auth/current";
import { ApiError, DISK_IN_THE_WAY_MESSAGE } from "../http/api-error";
import { StorageTargetExistsError } from "../storage/driver";
import { logger } from "../logger";
import { layoutOf } from "../storage/layout";
import { requireApiCaller } from "../services/api-token.service";
import { releaseSpace } from "../services/space.service";
import { checkUploadStart, finalizeUpload } from "../services/upload.service";
import { beginPlacing, claimSlot, forgetUpload, loadBatch, reboundSlot, releaseSlot, setUploadOwner, settleSlot, setUploadRequest, setUploadToken, uploadOwner, uploadRequest, uploadToken, type UploadBatch, type UploadSlot } from "./batches";
import { releaseRequestRoom, requestFor, reserveRequestRoom } from "./request-uploads";
import { noteRequestArrival } from "../jobs/notify-queue";
import { publishAccountChange } from "../events/account-events";
import { markActive } from "../metrics/activity";
import { RedisLocker } from "./redis-locker";

/** Error object the tus server turns into a response. */
function tusError(code: keyof typeof ERRORS, message: string = ERRORS[code].message) {
  return { status_code: ERRORS[code].status, body: message };
}

function rethrow(error: unknown): never {
  if (error instanceof ApiError) throw tusError(error.code, error.message);
  if (error instanceof StorageTargetExistsError) throw tusError("CONFLICT", DISK_IN_THE_WAY_MESSAGE);
  throw error;
}

/** The signed-in account on this device that owns `accountId`'s uploads, or a 404. */
async function ownerOn(req: Request, accountId: string | null) {
  const device = await deviceOfRequest(req);
  const owner = device.accounts.find((entry) => entry.account.id === accountId)?.account;
  if (!owner) throw tusError("NOT_FOUND");
  return owner;
}

/**
 * The account of the personal API token a batch was prepared with (API v1), when this request
 * carries that same token (Bearer, files:write); otherwise a 404.
 */
async function tokenOwner(req: Request, apiTokenId: string, accountId: string | null) {
  const caller = await requireApiCaller(req.headers, "files:write", new Date(), { key: "upload", perMinute: API.uploadRequestsPerMinute }).catch(rethrow);
  if (caller.tokenId !== apiTokenId || caller.account.id !== accountId) throw tusError("NOT_FOUND");
  return caller.account;
}

/**
 * Who sends a batch's files: the signed-in owner on this device, the API token that prepared
 * it, or for a batch of an upload-only link, any visitor the link still accepts (the files go
 * to the link's owner).
 */
async function senderOf(req: Request, batch: UploadBatch | null, starting: boolean) {
  if (batch?.apiTokenId) return { owner: await tokenOwner(req, batch.apiTokenId, batch.accountId), request: null };
  if (!batch?.requestId) return { owner: await ownerOn(req, batch?.accountId ?? null), request: null };
  const request = await requestFor(req, batch.requestId, starting).catch(rethrow);
  if (request.accountId !== batch.accountId) throw tusError("NOT_FOUND");
  return { owner: request.account, request };
}

/** The batch slot from the upload's tus metadata (where it was created). */
function createdSlotOf(upload: Upload): UploadSlot {
  const batchId = upload.metadata?.[UPLOAD_METADATA.batch] ?? "";
  const slot = Number(upload.metadata?.[UPLOAD_METADATA.index]);
  if (!batchId || !Number.isInteger(slot) || slot < 0) throw tusError("BAD_REQUEST");
  return { batchId, slot };
}

/** Where a finished upload goes: the batch it was handed to after a reload, else the one it was created for. */
async function slotOf(upload: Upload): Promise<UploadSlot> {
  return (await reboundSlot(upload.id)) ?? createdSlotOf(upload);
}

/** Upload locks shared by every app process (one locker for all volumes' servers). */
const locker = new RedisLocker();

/**
 * Ends an unfinished upload whose slot a newer upload took (its create answer never reached
 * the client, which then started again): its reservations and received chunks go.
 */
async function discardUpload(datastore: FileStore, uploadId: string, volumeId: string): Promise<void> {
  const [accountId, requestId] = await Promise.all([uploadOwner(uploadId), uploadRequest(uploadId)]);
  if (accountId) await releaseSpace(uploadId, accountId, volumeId);
  if (requestId) await releaseRequestRoom(requestId, uploadId);
  await forgetUpload(uploadId);
  await datastore.remove(uploadId).catch(() => undefined);
}

function createServer(volumeId: string, mountPath: string): Server {
  const maxGb = getEnv("uploads").UPLOAD_MAX_FILE_SIZE_GB;
  const datastore = new FileStore({ directory: layoutOf(mountPath).uploads });
  return new Server({
    path: `/api/uploads/tus/${volumeId}`,
    datastore,
    locker,
    maxSize: maxGb ? Math.round(maxGb * BYTES_PER_GB) : undefined,
    relativeLocation: true,
    respectForwardedHeaders: true,
    // Uploads come from this site's own pages; other origins get no CORS headers (default: any).
    allowedOrigins: [new URL(getEnv("app").PUBLIC_URL).origin],
    async onUploadCreate(req, upload) {
      const { batchId, slot } = createdSlotOf(upload);
      const batch = await loadBatch(batchId);
      const { owner, request } = await senderOf(req, batch, true);
      // Checked again with the reservation below; here so a malformed create cannot take the slot.
      if (batch?.files[slot]?.size !== upload.size) throw tusError("BAD_REQUEST", "The file changed since the upload started.");
      // One file per slot of the batch (batches.ts). 400, not 409: tus clients retry 409.
      const claim = await claimSlot({ batchId, slot }, upload.id, { takeOver: true });
      if (!claim.ok) throw tusError("BAD_REQUEST", "This file was already uploaded.");
      if (claim.previous) await discardUpload(datastore, claim.previous, volumeId);
      try {
        if (request) await reserveRequestRoom(request, upload.id, upload.size ?? 0).catch(rethrow);
        try {
          await checkUploadStart(owner, batchId, slot, upload.size, volumeId, upload.id).catch(rethrow);
        } catch (error) {
          if (request) await releaseRequestRoom(request.id, upload.id);
          throw error;
        }
      } catch (error) {
        await releaseSlot(upload.id);
        throw error;
      }
      await setUploadOwner(upload.id, owner.id);
      if (request) await setUploadRequest(upload.id, request.id);
      if (batch?.apiTokenId) await setUploadToken(upload.id, batch.apiTokenId);
      return {};
    },
    async onIncomingRequest(req, uploadId) {
      // Only the uploader may continue, query or cancel an upload.
      if (req.method === "POST" || req.method === "OPTIONS") return;
      const [requestId, apiTokenId] = await Promise.all([uploadRequest(uploadId), uploadToken(uploadId)]);
      if (requestId) await requestFor(req, requestId, false).catch(rethrow);
      else if (apiTokenId) await tokenOwner(req, apiTokenId, await uploadOwner(uploadId));
      else await ownerOn(req, await uploadOwner(uploadId));
      if (req.method === "PATCH") void markActive("upload", uploadId);
    },
    async onUploadFinish(req, upload) {
      // Recorded when the upload was created: what it holds is released even when its batch, link
      // or token is gone by now (the checks below refuse it before anything is placed).
      const [ownerId, requestId] = await Promise.all([uploadOwner(upload.id), uploadRequest(upload.id)]);
      let placed = false;
      try {
        let sender: Awaited<ReturnType<typeof senderOf>>;
        let target: { batch: UploadBatch; slot: number };
        try {
          const { batchId, slot } = await slotOf(upload);
          const batch = await loadBatch(batchId);
          if (!batch) throw tusError("NOT_FOUND", "This upload has expired. Start it again.");
          sender = await senderOf(req, batch, false);
          target = { batch, slot };
        } catch (error) {
          // Complete but refused for good (a retry cannot finish it again): its bytes go now, not
          // after UPLOAD_TMP_TTL_HOURS.
          await datastore.remove(upload.id).catch(() => undefined);
          throw error;
        }
        const { owner, request } = sender;
        const { batch, slot } = target;
        // A newer upload of the same file took the slot: this one places nothing.
        if (!(await beginPlacing(upload.id))) {
          await datastore.remove(upload.id).catch(() => undefined);
          throw tusError("NOT_FOUND", "This upload has expired. Start it again.");
        }
        const modifiedAt = clientModifiedAt(upload.metadata?.[UPLOAD_METADATA.lastModified] ?? undefined, new Date());
        const file = await finalizeUpload(owner, batch, slot, upload.id, modifiedAt).catch(rethrow);
        // placeUpload counted the file against its upload link; the reservation goes below.
        if (requestId) {
          const size = batch.files[slot]?.size ?? 0;
          // The owner hears about it from the worker (grouped, never with the visitor's address).
          await noteRequestArrival({ requestId, owner: owner.name, request: request?.title ?? "", file: { name: file.name, size } });
        }
        placed = true;
        // The owner's open pages show the new file (also when a visitor sent it through a link).
        publishAccountChange(owner.id);
        await forgetUpload(upload.id);
        // A visitor learns only that the file arrived, not where it went.
        const data = requestId ? { name: file.name } : { nodeId: file.nodeId, name: file.name, folderId: file.folderId };
        return { status_code: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ success: true, data }) };
      } finally {
        // A placed file keeps its slot (the batch cannot place it twice); a refused one frees it for a retry.
        await (placed ? settleSlot(upload.id) : releaseSlot(upload.id)).catch((error: unknown) => logger.warn("upload slot not released", { error }));
        // Placed (its bytes now count as used) or refused (its chunks are removed): either way no longer pending.
        if (ownerId) await releaseSpace(upload.id, ownerId, volumeId).catch((error: unknown) => logger.warn("upload reservation not released", { error }));
        if (requestId) await releaseRequestRoom(requestId, upload.id).catch((error: unknown) => logger.warn("upload reservation not released", { error }));
      }
    },
    onResponseError(_req, error) {
      if ("status_code" in error) return error;
      logger.error("upload failed", { error });
      return { status_code: ERRORS.INTERNAL.status, body: ERRORS.INTERNAL.message };
    },
  });
}

/** A cancelled upload (tus DELETE) gives its reserved space back. */
function releaseOnTerminate(server: Server, volumeId: string): Server {
  server.on(EVENTS.POST_TERMINATE, (_req, _res, uploadId: string) => {
    void (async () => {
      const [accountId, requestId] = await Promise.all([uploadOwner(uploadId), uploadRequest(uploadId)]);
      if (accountId) await releaseSpace(uploadId, accountId, volumeId);
      if (requestId) await releaseRequestRoom(requestId, uploadId);
      await releaseSlot(uploadId);
      await forgetUpload(uploadId);
    })().catch((error: unknown) => logger.warn("upload reservation not released", { error }));
  });
  return server;
}

const servers = new Map<string, { mountPath: string; server: Server }>();

/**
 * One tus server per storage volume; chunks land in that volume's upload area. Like the
 * storage driver, a volume registered again at another path gets a new server for it.
 */
export function tusServerFor(volume: { id: string; mountPath: string }): Server {
  const existing = servers.get(volume.id);
  if (existing?.mountPath === volume.mountPath) return existing.server;
  const server = releaseOnTerminate(createServer(volume.id, volume.mountPath), volume.id);
  servers.set(volume.id, { mountPath: volume.mountPath, server });
  return server;
}

/** An upload still in a volume's upload area: bytes received, declared length and file name; or null. */
export async function storedUpload(volume: { id: string; mountPath: string }, uploadId: string): Promise<{ offset: number; size: number; fileName: string | null } | null> {
  try {
    const upload = await tusServerFor(volume).datastore.getUpload(uploadId);
    if (upload.size === undefined) return null;
    return { offset: upload.offset, size: upload.size, fileName: upload.metadata?.[UPLOAD_METADATA.filename] ?? null };
  } catch {
    // Unknown, removed by the maintenance job, or its data file is gone.
    return null;
  }
}
