import "server-only";
import { FileStore } from "@tus/file-store";
import { UPLOAD_METADATA } from "@/contracts/uploads";
import { layoutOf } from "../storage/layout";

/**
 * Where the tus servers keep received chunks: one store per volume mount path, shared by that
 * volume's tus server (upload/tus.ts) and the readers below. Kept apart from the server so that
 * services can look at stored uploads without importing it (it imports them).
 */
const stores = new Map<string, FileStore>();

/** The upload area of the volume mounted at `mountPath`. */
export function uploadStoreAt(mountPath: string): FileStore {
  let store = stores.get(mountPath);
  if (!store) {
    store = new FileStore({ directory: layoutOf(mountPath).uploads });
    stores.set(mountPath, store);
  }
  return store;
}

/** An upload still in a volume's upload area: bytes received, declared length and file name; or null. */
export async function storedUpload(volume: { mountPath: string }, uploadId: string): Promise<{ offset: number; size: number; fileName: string | null } | null> {
  try {
    const upload = await uploadStoreAt(volume.mountPath).getUpload(uploadId);
    if (upload.size === undefined) return null;
    return { offset: upload.offset, size: upload.size, fileName: upload.metadata?.[UPLOAD_METADATA.filename] ?? null };
  } catch {
    // Unknown, removed by the maintenance job, or its data file is gone.
    return null;
  }
}
