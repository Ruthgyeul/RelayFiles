import { FILTER_KEYS, type FilterKey } from "./tree";

/**
 * A file list's search, type filter and sort in its URL (`?q=`, `?type=`, `?sort=`), so a
 * reload, a shared link or the back button finds the list as it was. The view mode (list or
 * grid) is a device setting and stays out of the URL.
 */

/** The URL parameters a list keeps its state in. */
export const LIST_PARAMS = { query: "q", type: "type", sort: "sort" } as const;

export interface ListQuery {
  /** The search box's text ("" when closed). */
  q: string;
  type: FilterKey;
  /** The sort key as written; each list checks it against its own keys (`sortOf`). */
  sort: string | null;
}

type Params = Readonly<Record<string, string | string[] | undefined>>;

const single = (value: string | string[] | undefined): string | undefined => (typeof value === "string" ? value : undefined);

/** The list state in a page's search params; anything unknown falls back to the default (no search, all types, the saved sort). */
export function parseListQuery(params: Params, maxQueryLength: number): ListQuery {
  const q = single(params[LIST_PARAMS.query]) ?? "";
  const type = single(params[LIST_PARAMS.type]);
  return {
    q: q.length <= maxQueryLength ? q : "",
    type: (FILTER_KEYS as readonly string[]).includes(type ?? "") ? (type as FilterKey) : "all",
    sort: single(params[LIST_PARAMS.sort]) ?? null,
  };
}

/** `sort` when it is one of the list's keys, else null (the list's saved sort applies). */
export function sortOf<S extends string>(sort: string | null, keys: readonly S[]): S | null {
  return sort !== null && (keys as readonly string[]).includes(sort) ? (sort as S) : null;
}

/**
 * `search` (a location's "?…" or "") with each of `values` set, or removed when null, other
 * parameters kept in their order. Returns "" when no parameter is left.
 */
export function withParams(search: string, values: Readonly<Record<string, string | null>>): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(values)) {
    if (value === null) params.delete(key);
    else params.set(key, value);
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

