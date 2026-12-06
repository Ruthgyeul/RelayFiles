"use client";

import { useEffect, useRef } from "react";

/**
 * Runs `run` now and every `ms` while the page is visible. A hidden tab stops the timer; showing
 * it again runs `run` at once and restarts it, so a background tab sends no requests.
 */
export function useVisibleInterval(run: () => void, ms: number): void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | undefined;
    const stop = () => {
      clearInterval(timer);
      timer = undefined;
    };
    const start = () => {
      if (timer !== undefined) return;
      latest.current();
      timer = setInterval(() => latest.current(), ms);
    };
    const onVisibility = () => (document.visibilityState === "hidden" ? stop() : start());
    // Started from a task, not during the effect: `run` may set state.
    const first = setTimeout(onVisibility, 0);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(first);
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [ms]);
}
