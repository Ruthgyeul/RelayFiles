"use client";

import { useCallback, useState, useSyncExternalStore } from "react";

interface Clock {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
}

/** One ticking clock per interval, shared by every component that reads it. */
const clocks = new Map<number, Clock>();

function clockOf(intervalMs: number): Clock {
  let clock = clocks.get(intervalMs);
  if (!clock) {
    clock = { now: Date.now(), listeners: new Set(), timer: null };
    clocks.set(intervalMs, clock);
  }
  return clock;
}

function tick(clock: Clock) {
  clock.now = Date.now();
  for (const listener of clock.listeners) listener();
}

function subscribeClock(intervalMs: number, listener: () => void): () => void {
  const clock = clockOf(intervalMs);
  clock.listeners.add(listener);
  if (clock.timer === null) {
    // The first reader after a pause: start from the current time, not the one it stopped at.
    clock.timer = setInterval(() => tick(clock), intervalMs);
    // React read the snapshot before subscribing: tell it the time moved since.
    tick(clock);
  }
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0 && clock.timer !== null) {
      clearInterval(clock.timer);
      clock.timer = null;
    }
  };
}

const idle = () => () => undefined;

/**
 * Current time in ms, shared by every reader of the same interval: one timer, and only the
 * components that call this render again on a tick (a list's expiry tags, not the whole list).
 * While `active` is false it is the time the component mounted and nothing re-renders.
 */
export function useClock(intervalMs: number, active = true): number {
  const [mountedAt] = useState(() => Date.now());
  const subscribe = useCallback((listener: () => void) => (active ? subscribeClock(intervalMs, listener) : idle()), [intervalMs, active]);
  const snapshot = () => (active ? clockOf(intervalMs).now : mountedAt);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
