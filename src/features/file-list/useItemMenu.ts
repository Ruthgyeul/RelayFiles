"use client";

import { useState } from "react";
import { pointRect } from "@/domain/menu";
import { anchorOf, type AnchorRect } from "@/shared/ui/ActionMenu";
import type { MenuPoint } from "./context-menu";

interface OpenMenu {
  id: string;
  anchor: AnchorRect;
  /** Opened by a right-click on one of several selected items: the selection's actions. */
  bulk: boolean;
}

/**
 * The action menu of a file list: which item it is open for, and where. `itemById` finds an item
 * the menu may be open for (a listed item, or the File Manager's current folder).
 */
export function useItemMenu<T>(itemById: (id: string) => T | undefined) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  return {
    menu,
    /** The item the menu is open for, while it is still listed. */
    menuItem: menu ? itemById(menu.id) : undefined,
    /** Whether the item's own menu is open (its menu button shows as pressed). */
    isOpenFor: (id: string) => menu?.id === id && !menu.bulk,
    /** Opens the menu at `anchor`, or closes it when it is already open for this item. */
    toggle: (id: string, anchor: HTMLElement) => {
      const rect = anchorOf(anchor);
      setMenu((current) => (current?.id === id && !current.bulk ? null : { id, anchor: rect, bulk: false }));
    },
    /**
     * Opens the menu where the item was right-clicked; `bulk` for the selection's actions. With no
     * button to follow, it closes when the page scrolls.
     */
    openAt: (id: string, point: MenuPoint, bulk = false) => setMenu({ id, anchor: pointRect(point.x, point.y, window.innerWidth), bulk }),
    close: () => setMenu(null),
    /** Runs `run` with the item when it is still listed. */
    withItem: (id: string, run: (item: T) => void) => {
      const item = itemById(id);
      if (item) run(item);
    },
  };
}
