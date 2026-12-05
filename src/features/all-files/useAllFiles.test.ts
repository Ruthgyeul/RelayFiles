// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AllFilesPage } from "@/contracts/all-files";
import type { TaggedItem } from "@/contracts/nodes";

const api = vi.hoisted(() => ({ page: vi.fn() }));
vi.mock("./api", () => ({ allFilesApi: api }));
const { DEFAULT_REQUEST, useAllFiles } = await import("./useAllFiles");

const file = (id: string) => ({ id }) as TaggedItem;
const page = (ids: string[], nextCursor: string | null): AllFilesPage => ({ items: ids.map(file), nextCursor, counts: null });
const ids = (items: TaggedItem[]) => items.map((item) => item.id);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("useAllFiles", () => {
  it("reads the loaded pages again after a refresh, keeping the list as long", async () => {
    api.page.mockResolvedValueOnce(page(["c", "d"], "c2"));
    const view = renderHook(({ initial }) => useAllFiles(initial, DEFAULT_REQUEST), { initialProps: { initial: page(["a", "b"], "c1") } });
    await act(async () => view.result.current.loadMore());
    expect(ids(view.result.current.items)).toEqual(["a", "b", "c", "d"]);

    let answer: (value: AllFilesPage) => void = () => undefined;
    api.page.mockReturnValueOnce(new Promise<AllFilesPage>((resolve) => (answer = resolve)));
    // A new file on top pushes "b" to the next page.
    view.rerender({ initial: page(["n", "a"], "c1'") });
    expect(api.page).toHaveBeenLastCalledWith(DEFAULT_REQUEST, "c1'", expect.any(AbortSignal), 2);
    // Meanwhile: the new first page, then the old pages without what it already shows.
    expect(ids(view.result.current.items)).toEqual(["n", "a", "c", "d"]);
    expect(view.result.current.moreStatus).toBe("loading");

    await act(async () => answer(page(["b", "c"], "c3")));
    expect(ids(view.result.current.items)).toEqual(["n", "a", "b", "c"]);
    expect(view.result.current.moreStatus).toBe("ready");
    expect(view.result.current.hasMore).toBe(true);
  });

  it("drops the loaded pages when the new first page is the whole list", async () => {
    api.page.mockResolvedValueOnce(page(["c"], null));
    const view = renderHook(({ initial }) => useAllFiles(initial, DEFAULT_REQUEST), { initialProps: { initial: page(["a", "b"], "c1") } });
    await act(async () => view.result.current.loadMore());
    view.rerender({ initial: page(["a"], null) });
    expect(ids(view.result.current.items)).toEqual(["a"]);
    expect(api.page).toHaveBeenCalledTimes(1);
  });
});
