import type { AllFilesKind, AllFilesPage } from "@/contracts/all-files";
import type { AllFilesSort } from "@/domain/all-files";
import { apiFetch } from "@/shared/lib/api-client";

export interface AllFilesRequest {
  sort: AllFilesSort;
  kind: AllFilesKind;
  q: string;
}

/**
 * One page of "All Files" (the first comes with the page itself; `cursor` asks for the next,
 * `limit` for another size than a page, as when the pages loaded before a refresh are read again).
 */
export const allFilesApi = {
  page: ({ sort, kind, q }: AllFilesRequest, cursor: string | null, signal?: AbortSignal, limit?: number) => {
    const params = new URLSearchParams({ sort, kind, q });
    if (cursor) params.set("cursor", cursor);
    if (limit !== undefined) params.set("limit", String(limit));
    return apiFetch<AllFilesPage>(`/api/files/all?${params.toString()}`, { signal });
  },
};
