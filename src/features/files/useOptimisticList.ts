"use client";

import { useRef, useState } from "react";
import { applyChanges, type ApplyOptions, type ListChange } from "@/domain/optimistic";

/** One change shown before the server's list has it. */
export interface PendingChange {
  /** The request went through: the change stays until the server's next list (which has it). */
  done: () => void;
  /** The request failed: the list shows the server's again. */
  undo: () => void;
}

/** Shows a change on the list now; the caller settles it with `done` or `undo`. */
export type ApplyChange = (change: ListChange) => PendingChange;

interface Pending {
  key: number;
  change: ListChange;
  settled: boolean;
}

/**
 * A file list with changes shown before the server confirms them (rename, delete, move,
 * favorite). A change waiting for its request always shows; once done it shows until `source`
 * (the server's copy of the list, which then has it) changes, so nothing flickers back while
 * the page refreshes. `source` defaults to `items`; pass the server's props when `items` is
 * built on every render.
 */
export function useOptimisticList<T extends { id: string; name: string; favorite?: true }>(items: T[], options: ApplyOptions, source: unknown = items): { items: T[]; apply: ApplyChange } {
  const [pending, setPending] = useState<Pending[]>([]);
  const [seen, setSeen] = useState(source);
  if (seen !== source) {
    setSeen(source);
    if (pending.some((entry) => entry.settled)) setPending((list) => list.filter((entry) => !entry.settled));
  }
  const nextKey = useRef(0);
  const apply: ApplyChange = (change) => {
    const key = nextKey.current++;
    setPending((list) => [...list, { key, change, settled: false }]);
    return {
      done: () => setPending((list) => list.map((entry) => (entry.key === key ? { ...entry, settled: true } : entry))),
      undo: () => setPending((list) => list.filter((entry) => entry.key !== key)),
    };
  };
  const shown = pending.length === 0 ? items : [...applyChanges(items, pending.map((entry) => entry.change), options)];
  return { items: shown, apply };
}
