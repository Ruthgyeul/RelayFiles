import "server-only";
import { DAV } from "@/config/policy";
import { db } from "../db/client";
import { ApiError } from "../http/api-error";
import { findChildByName, findRootFolder, type NodeRow } from "../repositories/node.repo";

export const XML = "application/xml; charset=utf-8";

/** A short plain-text answer that is never cached. */
export const davText = (status: number, body: string, headers: Record<string, string> = {}) =>
  new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", ...headers } });

/** An empty answer (201, 204). */
export const davEmpty = (status: number, headers: Record<string, string> = {}) => new Response(null, { status, headers });

/** The item at `segments` below the account root (folders on the way only), or null. */
export async function resolveDav(accountId: string, segments: readonly string[]): Promise<NodeRow | null> {
  let row = await findRootFolder(db(), accountId);
  for (const name of segments) {
    if (!row || row.type !== "FOLDER") return null;
    row = await findChildByName(db(), row.id, name);
  }
  return row;
}

/**
 * Reads a request body to the end without keeping it (the connection stays usable). A body past
 * `maxBytes` is left unread and answered 413; the server then closes the connection
 * (src/server/dav/listener.ts) instead of reading the rest.
 */
export async function drainBody(req: Request, maxBytes: number = DAV.discardedBodyMaxBytes): Promise<void> {
  if (!req.body) return;
  const reader = req.body.getReader();
  let seen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    seen += value.byteLength;
    if (seen > maxBytes) {
      reader.releaseLock();
      throw new ApiError("PAYLOAD_TOO_LARGE", "This request body is too large.");
    }
  }
}
