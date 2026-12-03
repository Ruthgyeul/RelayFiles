// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useSelection } from "./useSelection";

const list = (...ids: string[]) => ids.map((id) => ({ id }));

describe("useSelection", () => {
  it("toggles items and selects a range in the order shown", () => {
    const { result } = renderHook(() => useSelection(list("a", "b", "c", "d")));
    act(() => result.current.toggle("a"));
    act(() => result.current.toggle("c", true));
    expect([...result.current.ids]).toEqual(["a", "b", "c"]);
    act(() => result.current.toggle("b"));
    expect(result.current.items.map((item) => item.id)).toEqual(["a", "c"]);
  });

  it("leaves checked items a search hides out of the selection's ids and items", () => {
    const { result, rerender } = renderHook(({ items }) => useSelection(items), { initialProps: { items: list("a", "b", "c") } });
    act(() => result.current.selectAll());
    // A search now shows only "b": a drag of the selection must move "b" alone.
    rerender({ items: list("b") });
    expect([...result.current.ids]).toEqual(["b"]);
    expect(result.current.items.map((item) => item.id)).toEqual(["b"]);
    expect(result.current.allSelected).toBe(true);
    // Back to the full list: the hidden ones were still checked.
    rerender({ items: list("a", "b", "c") });
    expect([...result.current.ids]).toEqual(["a", "b", "c"]);
  });

  it("clears and toggles all", () => {
    const { result } = renderHook(() => useSelection(list("a", "b")));
    act(() => result.current.toggleAll());
    expect(result.current.allSelected).toBe(true);
    act(() => result.current.toggleAll());
    expect(result.current.ids.size).toBe(0);
    act(() => result.current.toggle("a"));
    act(() => result.current.clear());
    expect(result.current.has("a")).toBe(false);
  });
});
