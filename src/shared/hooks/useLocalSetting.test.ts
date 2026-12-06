// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeLocalSetting } from "@/shared/lib/local-setting";
import { useLocalSetting } from "./useLocalSetting";

const isNumber = (value: unknown): value is number => typeof value === "number";
const KEY = "test.setting";

describe("useLocalSetting", () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it("reads the stored value and falls back when missing or invalid", () => {
    expect(renderHook(() => useLocalSetting(KEY, isNumber, 1)).result.current[0]).toBe(1);
    window.localStorage.setItem(KEY, encodeLocalSetting("not a number"));
    expect(renderHook(() => useLocalSetting(KEY, isNumber, 1)).result.current[0]).toBe(1);
    window.localStorage.setItem(KEY, encodeLocalSetting(5));
    expect(renderHook(() => useLocalSetting(KEY, isNumber, 1)).result.current[0]).toBe(5);
  });

  it("stores changes and updates every reader of the key", () => {
    const first = renderHook(() => useLocalSetting(KEY, isNumber, 1));
    const second = renderHook(() => useLocalSetting(KEY, isNumber, 1));
    act(() => {
      first.result.current[1]((current) => current + 1);
    });
    expect(first.result.current[0]).toBe(2);
    expect(second.result.current[0]).toBe(2);
    expect(window.localStorage.getItem(KEY)).toBe(encodeLocalSetting(2));
  });

  it("keeps a change for the page when storage refuses it", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const { result } = renderHook(() => useLocalSetting(KEY, isNumber, 1));
    act(() => {
      result.current[1](7);
    });
    expect(result.current[0]).toBe(7);
  });

  it("follows a change made in another tab", () => {
    const { result } = renderHook(() => useLocalSetting(KEY, isNumber, 1));
    act(() => {
      window.localStorage.setItem(KEY, encodeLocalSetting(9));
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });
    expect(result.current[0]).toBe(9);
  });
});
