"use client";

import type { MouseEvent } from "react";

/** Where a right-click menu opens, in viewport pixels. */
export interface MenuPoint {
  x: number;
  y: number;
}

/** Touch screens: a long press selects (and the browser's own menu stays), no item menu. */
const TOUCH = "(pointer: coarse)";
/** Elements whose own browser menu is kept (copy a link, paste into a field). */
const NATIVE_MENU = "a[href], input, textarea, [contenteditable='true']";

/**
 * Opens an item's menu where the user right-clicked it instead of the browser's menu. Shift
 * keeps the browser's menu, as do links and text fields; a menu opened from the keyboard
 * (the context menu key, Shift+F10) opens at the item.
 */
export function openAtPointer(event: MouseEvent<HTMLElement>, open: (point: MenuPoint) => void): void {
  if (event.shiftKey || window.matchMedia(TOUCH).matches) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(NATIVE_MENU)) return;
  event.preventDefault();
  if (event.clientX === 0 && event.clientY === 0) {
    const rect = (target ?? event.currentTarget).getBoundingClientRect();
    open({ x: rect.left, y: rect.bottom });
  } else open({ x: event.clientX, y: event.clientY });
}
