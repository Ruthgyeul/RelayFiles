import { SHARE_TARGET } from "@/config/policy";
import { sharedLinkFile } from "@/domain/share-target";

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** A link shared from a browser, as a .url file to upload with the files (none when no web address came). */
function linkFileOf(link: unknown): File | null {
  if (typeof link !== "object" || link === null) return null;
  const fields = link as Record<string, unknown>;
  const shortcut = sharedLinkFile({ title: text(fields.title), text: text(fields.text), url: text(fields.url) }, SHARE_TARGET.linkNameChars);
  return shortcut ? new File([shortcut.content], shortcut.name, { type: "application/internet-shortcut" }) : null;
}

/**
 * Asks the service worker (public/sw.js) for the files it took from a share sheet post, with a
 * shared link as a .url file. They are handed out once; null when the worker no longer has them (it restarted, they were already
 * taken, or it does not answer within SHARE_TARGET.claimTimeoutMs).
 */
export async function claimSharedFiles(id: string): Promise<File[] | null> {
  if (!("serviceWorker" in navigator)) return null;
  const registration = await Promise.race([navigator.serviceWorker.ready, new Promise<null>((resolve) => setTimeout(() => resolve(null), SHARE_TARGET.claimTimeoutMs))]);
  const worker = navigator.serviceWorker.controller ?? registration?.active;
  if (!worker) return null;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), SHARE_TARGET.claimTimeoutMs);
    channel.port1.onmessage = (event: MessageEvent<{ files: unknown; link?: unknown }>) => {
      clearTimeout(timer);
      const files = event.data?.files;
      if (!Array.isArray(files)) return resolve(null);
      const shortcut = linkFileOf(event.data.link);
      resolve([...files.filter((file): file is File => file instanceof File), ...(shortcut ? [shortcut] : [])]);
    };
    worker.postMessage({ type: "share-files", id }, [channel.port2]);
  });
}

/**
 * Registers the service worker that receives shared files. Only in a secure context (https or
 * localhost): browsers have no service workers on plain-http LAN addresses, where sharing to the
 * app is not offered. `updateViaCache: "none"` picks up a new worker on the next visit.
 */
export function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return;
  navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
}
