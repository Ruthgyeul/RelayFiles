"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { encodeLocalSetting, parseLocalSetting, readLocalRaw, writeLocalSetting } from "@/shared/lib/local-setting";

/**
 * Per-device settings (shared/lib/local-setting.ts) as an external store: every component using
 * a key re-renders when it changes here or in another tab. The server render and hydration use
 * the fallback; the stored value follows right after, without a mismatch.
 */
const listeners = new Map<string, Set<() => void>>();
/** Values written while storage refused them (private mode): kept for this page's lifetime. */
const unsaved = new Map<string, string>();

const rawOf = (key: string): string | null => unsaved.get(key) ?? readLocalRaw(key);

function notify(key: string): void {
  listeners.get(key)?.forEach((listener) => listener());
}

function subscribeTo(key: string) {
  return (listener: () => void) => {
    const set = listeners.get(key) ?? new Set();
    set.add(listener);
    listeners.set(key, set);
    const onStorage = (event: StorageEvent) => {
      if (event.key !== key) return;
      unsaved.delete(key);
      listener();
    };
    window.addEventListener("storage", onStorage);
    return () => {
      set.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  };
}

/**
 * One per-device setting: its value (the fallback until read, or when missing or invalid) and a
 * setter taking a value or an update of the current one. `isValid` and `fallback` are module
 * constants (or memoized), like `key`.
 */
export function useLocalSetting<T>(key: string, isValid: (value: unknown) => value is T, fallback: T): [T, (next: T | ((current: T) => T)) => void] {
  const subscribe = useMemo(() => subscribeTo(key), [key]);
  const raw = useSyncExternalStore(
    subscribe,
    () => rawOf(key),
    () => null,
  );
  const value = useMemo(() => parseLocalSetting(raw, isValid) ?? fallback, [raw, isValid, fallback]);
  const set = useCallback(
    (next: T | ((current: T) => T)) => {
      const current = parseLocalSetting(rawOf(key), isValid) ?? fallback;
      const value = typeof next === "function" ? (next as (current: T) => T)(current) : next;
      if (writeLocalSetting(key, value)) unsaved.delete(key);
      else unsaved.set(key, encodeLocalSetting(value));
      notify(key);
    },
    [key, isValid, fallback],
  );
  return [value, set];
}
