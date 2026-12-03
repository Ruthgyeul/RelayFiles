"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { TIMELINE } from "@/config/policy";
import type { TimelineItem, TimelinePage } from "@/contracts/timeline";
import { photosApi } from "./photos-api";

interface TimelineState {
  /** The server-rendered first page these items start from. */
  base: TimelinePage;
  status: "ready" | "loading" | "error";
  items: TimelineItem[];
  nextCursor: string | null;
  /** After a refresh: how many items to read again from the start (null: none). */
  reread: number | null;
}

const fromPage = (base: TimelinePage, page: TimelinePage = base): TimelineState => ({ base, status: "ready", items: page.items, nextCursor: page.nextCursor, reread: null });

/**
 * The timeline from the server-rendered first page, one more page per `loadMore`. A refresh
 * (router.refresh() after a change) renders a new first page: with more pages loaded, the same
 * number of items is read again from the start, so the list stays as long as it was and the
 * old items show until they arrive.
 */
export function usePhotoTimeline(initial: TimelinePage) {
  const [state, setState] = useState<TimelineState>(() => fromPage(initial));
  if (state.base !== initial) {
    const count = Math.min(state.items.length, TIMELINE.listLimit);
    setState(count <= initial.items.length ? fromPage(initial) : { ...state, base: initial, status: "loading", reread: count });
  }

  const readAgain = useEffectEvent((base: TimelinePage, count: number, signal: AbortSignal) => {
    photosApi
      .first(count, signal)
      .then((page) => setState((previous) => (previous.base === base ? fromPage(base, page) : previous)))
      // The first page is still right: start from it again.
      .catch(() => !signal.aborted && setState((previous) => (previous.base === base ? fromPage(base) : previous)));
  });
  const { base, reread } = state;
  useEffect(() => {
    if (reread === null) return;
    const controller = new AbortController();
    readAgain(base, reread, controller.signal);
    return () => controller.abort();
  }, [base, reread]);

  const loadMore = () => {
    const cursor = state.nextCursor;
    if (!cursor || state.status === "loading") return;
    setState({ ...state, status: "loading" });
    photosApi
      .page(cursor)
      .then((page) =>
        // A page that answers a cursor no longer at the end (loaded twice, or a refresh) is dropped.
        setState((previous) => (previous.nextCursor !== cursor ? previous : { ...previous, status: "ready", items: [...previous.items, ...page.items], nextCursor: page.nextCursor })),
      )
      .catch(() => setState((previous) => (previous.nextCursor !== cursor ? previous : { ...previous, status: "error" })));
  };

  return { items: state.items, status: state.status, hasMore: state.nextCursor !== null, loadMore };
}
