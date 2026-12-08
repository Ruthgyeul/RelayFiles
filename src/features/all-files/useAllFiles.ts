"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { ALL_FILES, SEARCH } from "@/config/policy";
import type { AllFilesPage } from "@/contracts/all-files";
import type { TaggedItem } from "@/contracts/nodes";
import { useApiQuery } from "@/shared/hooks/useApiQuery";
import { allFilesApi, type AllFilesRequest } from "./api";

/** The query the server renders the page with. */
export const DEFAULT_REQUEST: AllFilesRequest = { sort: "date", kind: "all", q: "" };
const keyOf = (request: AllFilesRequest) => JSON.stringify([request.sort, request.kind, request.q.trim()]);
const DEFAULT_KEY = keyOf(DEFAULT_REQUEST);

interface More {
  /** The query these pages answer. */
  key: string;
  /** The first page these pages continue (a new one for the same query reads them again). */
  base: AllFilesPage;
  items: TaggedItem[];
  nextCursor: string | null;
  status: "ready" | "loading" | "error";
  /** After a refresh: how many items to read again after the new first page (null: none). */
  reread: number | null;
}

/**
 * "All Files" for a sort, type and search: the first page (the server's for the default query,
 * fetched again whenever the query changes or the page is refreshed), then one more page per
 * `loadMore`. Filtering happens on the server, so every page is right however few are loaded.
 * After a refresh the pages loaded after the first are read again (as many items, in one
 * request), so a long list keeps its length; until they arrive the old ones show below the new
 * first page.
 */
export function useAllFiles(initial: AllFilesPage, request: AllFilesRequest) {
  // router.refresh() (after a change, or a change made elsewhere) renders a new first page:
  // queries other than the default one are asked again then.
  const [seen, setSeen] = useState(initial);
  const [revision, setRevision] = useState(0);
  if (seen !== initial) {
    setSeen(initial);
    setRevision((value) => value + 1);
  }
  const key = keyOf(request);
  const fetched = useApiQuery(key === DEFAULT_KEY ? null : `${key}#${revision}`, (_, signal) => allFilesApi.page(request, null, signal), {
    debounceMs: request.q.trim() ? SEARCH.debounceMs : 0,
    keepPrevious: true,
  });
  const first = key === DEFAULT_KEY ? initial : fetched.data;
  const [more, setMore] = useState<More | null>(null);
  const extra = more && first && more.base === first ? more : null;
  const nextCursor = extra ? extra.nextCursor : (first?.nextCursor ?? null);

  // A new first page for the same query: read the loaded pages again (old ones show meanwhile).
  if (more && first && more.base !== first && more.key === key && more.items.length > 0) {
    const shown = new Set(first.items.map((item) => item.id));
    const count = Math.min(more.items.length, ALL_FILES.listLimit);
    setMore(first.nextCursor ? { ...more, base: first, items: more.items.filter((item) => !shown.has(item.id)), status: "loading", reread: count } : null);
  }

  const readAgain = useEffectEvent((base: AllFilesPage, cursor: string, count: number, signal: AbortSignal) => {
    allFilesApi
      .page(request, cursor, signal, count)
      .then((page) => setMore((current) => (current?.base === base ? { key, base, items: page.items, nextCursor: page.nextCursor, status: "ready", reread: null } : current)))
      .catch(() => !signal.aborted && setMore((current) => (current?.base === base ? { ...current, status: "error", reread: null } : current)));
  });
  const reread = extra?.reread ?? null;
  useEffect(() => {
    if (!first?.nextCursor || reread === null) return;
    const controller = new AbortController();
    readAgain(first, first.nextCursor, reread, controller.signal);
    return () => controller.abort();
  }, [first, reread]);

  const loadMore = () => {
    if (!first || !nextCursor || extra?.status === "loading") return;
    const base = first;
    setMore({ key, base, items: extra?.items ?? [], nextCursor, status: "loading", reread: null });
    allFilesApi
      .page(request, nextCursor)
      .then((page) => setMore((current) => (current?.base === base ? { key, base, items: [...current.items, ...page.items], nextCursor: page.nextCursor, status: "ready", reread: null } : current)))
      .catch(() => setMore((current) => (current?.base === base ? { ...current, status: "error" } : current)));
  };

  return {
    items: first ? [...first.items, ...(extra?.items ?? [])] : [],
    /** The first page shown (a new one after every refresh, once it has arrived). */
    page: first,
    counts: first?.counts ?? null,
    loading: key !== DEFAULT_KEY && fetched.status === "loading",
    error: key !== DEFAULT_KEY ? fetched.error : null,
    hasMore: nextCursor !== null,
    moreStatus: extra?.status ?? "ready",
    loadMore,
  };
}
