import type { DragEvent } from "react";
import type { NodeItem } from "@/contracts/nodes";
import { formatSize } from "@/domain/format";
import { itemCount } from "@/domain/tree";
import type { MenuPoint } from "@/features/file-list/context-menu";
import type { DropTargetProps } from "@/features/file-list/useDragMove";

/** What a row or card of the File Manager list gets for one item. */
export interface ItemProps {
  item: NodeItem;
  /** Folder path shown before the meta in tag search results. */
  parentPath?: string;
  parentVisibility: "private" | "public";
  selected: boolean;
  /** Something in the list is selected: a tap on a touch screen selects instead of opening. */
  selecting?: boolean;
  /** Checks or unchecks the item; `range` (Shift held) checks everything from the last one toggled. */
  onToggle: (range?: boolean) => void;
  onPrimary: () => void;
  /** Opens a file in the viewer (thumbnails, "Open viewer"). */
  onPreview: () => void;
  onMenu: (anchor: HTMLElement) => void;
  /** Right-click on the item: its menu (or the selection's) at the pointer. */
  onMenuAt?: (point: MenuPoint) => void;
  onTag: (tag: string) => void;
  menuOpen: boolean;
  /** Drag source props (desktop drag-to-move). */
  drag?: { draggable: true; onDragStart: (event: DragEvent) => void; onDragEnd: () => void };
  /** Drop target props for folders. */
  drop?: DropTargetProps;
  /** A dragged item is over this folder. */
  dropOver?: boolean;
  /** Long lists: skip rendering while off screen (content-visibility). */
  lazy?: boolean;
}

/**
 * What a grid card shows: no settings tags, so not the inherited visibility or the tag handler.
 * Leaving them out keeps memoized cards from rendering again when only those change.
 */
export type CardProps = Omit<ItemProps, "parentVisibility" | "onTag">;

export function cardProps(props: ItemProps): CardProps {
  const { item, parentPath, selected, selecting, onToggle, onPrimary, onPreview, onMenu, onMenuAt, menuOpen, drag, drop, dropOver, lazy } = props;
  return { item, parentPath, selected, selecting, onToggle, onPrimary, onPreview, onMenu, onMenuAt, menuOpen, drag, drop, dropOver, lazy };
}

/** "3 items" for folders, the size for files, prefixed with the folder path in tag search. */
export function itemMeta(item: NodeItem, parentPath?: string): string {
  const own = item.type === "folder" ? itemCount(item.itemCount) : formatSize(Number(item.size));
  return parentPath ? `${parentPath} · ${own}` : own;
}

/** An item's name as a button (the list's keyboard stop), looking like the plain name it replaces. */
export const NAME_BUTTON = "min-w-0 truncate border-0 bg-transparent p-0 text-left font-[inherit] text-[inherit] text-t1";
