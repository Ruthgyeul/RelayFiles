"use client";

/**
 * The media viewer's history entry: opening the viewer pushes one (same URL, the file id in the
 * entry's state), so the back button closes the viewer instead of leaving the page. Only our key
 * is passed: Next.js adds its own state to the entry (`pushState` is integrated with the router).
 */

/** The key of the viewed file id in a history entry's state. */
const VIEWER_KEY = "relayViewer";

/** The file id a history entry opened the viewer for, or null. */
export function viewerEntryOf(state: unknown): string | null {
  const value = state !== null && typeof state === "object" ? (state as Record<string, unknown>)[VIEWER_KEY] : undefined;
  return typeof value === "string" ? value : null;
}

/** Pushes the viewer's entry for `id` on top of the current one. */
export function openViewerEntry(id: string): void {
  window.history.pushState({ [VIEWER_KEY]: id }, "", window.location.href);
}

/** The viewer moved to another file: its entry opens that one when the user comes forward again. */
export function updateViewerEntry(id: string): void {
  if (viewerEntryOf(window.history.state) !== null) window.history.replaceState({ [VIEWER_KEY]: id }, "", window.location.href);
}
