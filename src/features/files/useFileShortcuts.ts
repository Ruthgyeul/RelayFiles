"use client";

import { useEffect, useRef } from "react";
import { isTypingTarget } from "@/features/shortcuts/shortcuts";

interface ShortcutHandlers {
  /** Absent where nothing can be uploaded (Favorites). */
  upload?: () => void;
  selectAll: () => void;
  search: () => void;
  toggleView: () => void;
  parent: () => void;
  /** Absent where items cannot be deleted here (Favorites). */
  remove?: () => void;
  /** Renames the one selected item; absent where items cannot be renamed here. */
  rename?: () => void;
  clearSelection: () => void;
}

/**
 * File Manager keys from the design: U upload, / search, G grid or list, Ctrl/Cmd+A select all,
 * Delete the selected items, Backspace parent folder; F2 renames the selected item and Esc clears
 * the selection. Ignored while typing or while a dialog is open.
 */
export function useFileShortcuts(handlers: ShortcutHandlers): void {
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target) || document.querySelector('[role="dialog"]')) return;
      const key = event.key.toLowerCase();
      const { upload, selectAll, search, toggleView, parent, remove, rename, clearSelection } = latest.current;
      if ((event.metaKey || event.ctrlKey) && key === "a") {
        event.preventDefault();
        selectAll();
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (key === "/") {
        event.preventDefault();
        search();
      } else if (key === "u") upload?.();
      else if (key === "g") toggleView();
      else if (key === "backspace") parent();
      else if (key === "delete") remove?.();
      else if (key === "f2") {
        event.preventDefault();
        rename?.();
      } else if (key === "escape") clearSelection();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
