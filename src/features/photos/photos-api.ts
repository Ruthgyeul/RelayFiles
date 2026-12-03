import type { TimelinePage } from "@/contracts/timeline";
import { apiFetch } from "@/shared/lib/api-client";

/** Pages of "Photos" (the first page comes with the page itself). */
export const photosApi = {
  /** The page after `cursor`. */
  page: (cursor: string) => apiFetch<TimelinePage>(`/api/timeline?cursor=${encodeURIComponent(cursor)}`),
  /** The first `limit` items again (after a refresh, as many as were loaded). */
  first: (limit: number, signal?: AbortSignal) => apiFetch<TimelinePage>(`/api/timeline?limit=${limit}`, { signal }),
};
