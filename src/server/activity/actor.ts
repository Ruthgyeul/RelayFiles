import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import type { FileActivityActor } from "../db/generated/client";

/**
 * Who is acting in the current request, for the file history: the account through the app
 * (OWNER), a personal API token (TOKEN), the WebDAV server (DAV), a visitor through an upload
 * link (LINK). Work outside a request (the daily cleanup, the worker, scripts) is SYSTEM.
 *
 * The holder is an object so that a step deep inside the request (the API token check) can
 * name the actor for everything the request does afterwards.
 */
const storage = new AsyncLocalStorage<{ actor: FileActivityActor }>();

/** Runs `work` as one request whose actor starts as `actor`. */
export function withActor<T>(actor: FileActivityActor, work: () => T): T {
  return storage.run({ actor }, work);
}

/** Names the actor of the current request (no effect outside one). */
export function setActor(actor: FileActivityActor): void {
  const holder = storage.getStore();
  if (holder) holder.actor = actor;
}

export function currentActor(): FileActivityActor {
  return storage.getStore()?.actor ?? "SYSTEM";
}
