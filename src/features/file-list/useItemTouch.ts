"use client";

import { useEffect, useRef, type MouseEvent, type PointerEvent } from "react";
import { GESTURE } from "@/config/policy";
import { movedBeyond, type Point } from "@/domain/gesture";

/** Taps on these keep their own action while selecting (the item's menu button). */
const OWN_TAP = "[aria-haspopup]";

/**
 * Touch selection on a row or card, as in phone file apps: holding an item selects it (or takes
 * it out of the selection), and while something is selected a tap selects too instead of
 * opening. Mouse and pen keep the usual clicks. The browser's own long-press menu is kept away
 * from items.
 */
export function useItemTouch(selecting: boolean, toggle: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<Point | null>(null);
  /** The last press was a touch (a tap's click carries no pointer type). */
  const touch = useRef(false);
  /** A hold just selected: the click that follows it is not a tap. */
  const held = useRef(false);
  const cancel = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => cancel, []);

  return {
    onPointerDown: (event: PointerEvent) => {
      touch.current = event.pointerType === "touch";
      held.current = false;
      cancel();
      if (!touch.current) return;
      start.current = { x: event.clientX, y: event.clientY };
      timer.current = window.setTimeout(() => {
        timer.current = null;
        held.current = true;
        toggle();
      }, GESTURE.longPressMs);
    },
    onPointerMove: (event: PointerEvent) => {
      if (timer.current !== null && start.current && movedBeyond(start.current, { x: event.clientX, y: event.clientY }, GESTURE.pressMovePx)) cancel();
    },
    onPointerUp: cancel,
    // The browser took the touch for a scroll.
    onPointerCancel: cancel,
    onClickCapture: (event: MouseEvent) => {
      if (held.current) {
        held.current = false;
        event.preventDefault();
        event.stopPropagation();
      } else if (touch.current && selecting && !(event.target instanceof Element && event.target.closest(OWN_TAP))) {
        event.preventDefault();
        event.stopPropagation();
        toggle();
      }
    },
    onContextMenu: (event: MouseEvent) => {
      if (touch.current) event.preventDefault();
    },
  };
}
