// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TimelineItem, TimelinePage } from "@/contracts/timeline";

const api = vi.hoisted(() => ({ page: vi.fn(), first: vi.fn() }));
vi.mock("./photos-api", () => ({ photosApi: api }));
const { usePhotoTimeline } = await import("./usePhotoTimeline");

const photo = (id: string) => ({ id }) as TimelineItem;
const page = (ids: string[], nextCursor: string | null): TimelinePage => ({ items: ids.map(photo), nextCursor });
const ids = (items: TimelineItem[]) => items.map((item) => item.id);

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("usePhotoTimeline", () => {
  it("takes a new first page as it is when no more pages were loaded", () => {
    const view = renderHook(({ initial }) => usePhotoTimeline(initial), { initialProps: { initial: page(["a", "b"], "c1") } });
    view.rerender({ initial: page(["n", "a"], "c1") });
    expect(ids(view.result.current.items)).toEqual(["n", "a"]);
    expect(api.first).not.toHaveBeenCalled();
  });

  it("reads as many items again after a refresh, showing the old ones meanwhile", async () => {
    api.page.mockResolvedValue(page(["c", "d"], "c2"));
    const view = renderHook(({ initial }) => usePhotoTimeline(initial), { initialProps: { initial: page(["a", "b"], "c1") } });
    await act(async () => view.result.current.loadMore());
    expect(ids(view.result.current.items)).toEqual(["a", "b", "c", "d"]);

    let answer: (value: TimelinePage) => void = () => undefined;
    api.first.mockReturnValue(new Promise<TimelinePage>((resolve) => (answer = resolve)));
    view.rerender({ initial: page(["n", "a"], "c1") });
    expect(api.first).toHaveBeenCalledWith(4, expect.any(AbortSignal));
    expect(ids(view.result.current.items)).toEqual(["a", "b", "c", "d"]);
    expect(view.result.current.status).toBe("loading");

    await act(async () => answer(page(["n", "a", "b", "c"], "c3")));
    expect(ids(view.result.current.items)).toEqual(["n", "a", "b", "c"]);
    expect(view.result.current.status).toBe("ready");
    expect(view.result.current.hasMore).toBe(true);
  });

  it("falls back to the new first page when reading again fails", async () => {
    api.page.mockResolvedValue(page(["c"], null));
    api.first.mockRejectedValue(new Error("offline"));
    const view = renderHook(({ initial }) => usePhotoTimeline(initial), { initialProps: { initial: page(["a"], "c1") } });
    await act(async () => view.result.current.loadMore());
    view.rerender({ initial: page(["n"], "c1") });
    await waitFor(() => expect(ids(view.result.current.items)).toEqual(["n"]));
    expect(view.result.current.status).toBe("ready");
  });
});
