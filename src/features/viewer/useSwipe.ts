"use client";

import { useRef, type TouchEvent } from "react";
import { GESTURE } from "@/config/policy";
import { swipeOf, type Point, type Swipe } from "@/domain/gesture";

const RULES = { minPx: GESTURE.swipeMinPx, maxMs: GESTURE.swipeMaxMs, axisRatio: GESTURE.swipeAxisRatio };

/**
 * One-finger swipes on the full-screen viewer (phones): `on` gets the direction of a quick,
 * straight swipe. Two fingers (pinch zoom) never count. `enabled` false: touches are left alone
 * (a video's seek bar, a document that scrolls sideways).
 */
export function useSwipe(enabled: boolean, on: (swipe: Swipe) => void) {
  const start = useRef<(Point & { at: number }) | null>(null);
  return {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches.length === 1 ? event.touches[0] : undefined;
      start.current = enabled && touch ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null;
    },
    onTouchMove: (event: TouchEvent) => {
      if (event.touches.length > 1) start.current = null;
    },
    onTouchEnd: (event: TouchEvent) => {
      const from = start.current;
      start.current = null;
      const touch = event.changedTouches.length === 1 ? event.changedTouches[0] : undefined;
      if (!from || !touch) return;
      const swipe = swipeOf(from, { x: touch.clientX, y: touch.clientY }, event.timeStamp - from.at, RULES);
      if (swipe) on(swipe);
    },
    onTouchCancel: () => {
      start.current = null;
    },
  };
}
