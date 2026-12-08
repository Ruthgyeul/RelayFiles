"use client";

import { useEffect } from "react";
import { withParams } from "@/domain/list-query";

/**
 * Keeps `values` in the page's URL as they change (null: the parameter is removed), with
 * `history.replaceState`: no history entry per keystroke and no server round trip. Other
 * parameters stay. The state passed is null: Next.js copies its own into the entry and follows
 * the new URL (given its own state, it would take the call for one of its own and keep the old
 * URL, which a later refresh writes back).
 */
export function useUrlParams(values: Readonly<Record<string, string | null>>): void {
  // A string key: callers pass a new object on every render.
  const key = JSON.stringify(values);
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    const next = withParams(search, JSON.parse(key) as Record<string, string | null>);
    if (next !== search) window.history.replaceState(null, "", `${pathname}${next}${hash}`);
  }, [key]);
}
