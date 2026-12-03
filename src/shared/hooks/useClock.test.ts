// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useClock } from "./useClock";

const TICK_MS = 1_000;

describe("useClock", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("moves on each tick while active", () => {
    const { result } = renderHook(() => useClock(TICK_MS));
    expect(result.current).toBe(0);
    act(() => {
      vi.advanceTimersByTime(TICK_MS);
    });
    expect(result.current).toBe(TICK_MS);
  });

  it("shares one timer between readers of the same interval and stops with the last", () => {
    const first = renderHook(() => useClock(TICK_MS));
    const second = renderHook(() => useClock(TICK_MS));
    expect(vi.getTimerCount()).toBe(1);
    first.unmount();
    expect(vi.getTimerCount()).toBe(1);
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays at the mount time while inactive", () => {
    const { result } = renderHook(() => useClock(TICK_MS, false));
    act(() => {
      vi.advanceTimersByTime(3 * TICK_MS);
    });
    expect(result.current).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts from the current time when it becomes active", () => {
    const { result, rerender } = renderHook(({ active }) => useClock(TICK_MS, active), { initialProps: { active: false } });
    vi.setSystemTime(5 * TICK_MS);
    rerender({ active: true });
    expect(result.current).toBe(5 * TICK_MS);
  });
});
