// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVisibleInterval } from "./useVisibleInterval";

const EVERY_MS = 1_000;

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
}

describe("useVisibleInterval", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setVisibility("visible");
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("runs at once, then on every interval", () => {
    const run = vi.fn();
    renderHook(() => useVisibleInterval(run, EVERY_MS));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(run).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(EVERY_MS * 2);
    });
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("stops while the page is hidden and runs again when it is shown", () => {
    const run = vi.fn();
    renderHook(() => useVisibleInterval(run, EVERY_MS));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    act(() => {
      setVisibility("hidden");
    });
    act(() => {
      vi.advanceTimersByTime(EVERY_MS * 5);
    });
    expect(run).toHaveBeenCalledTimes(1);
    act(() => {
      setVisibility("visible");
    });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("stops when unmounted", () => {
    const run = vi.fn();
    const { unmount } = renderHook(() => useVisibleInterval(run, EVERY_MS));
    act(() => {
      vi.advanceTimersByTime(0);
    });
    unmount();
    act(() => {
      vi.advanceTimersByTime(EVERY_MS * 3);
    });
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
