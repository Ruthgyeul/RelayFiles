"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { isPickable, isTreeKey, treeMove, type PickerRow } from "@/domain/folder-picker";
import { cn } from "@/shared/lib/cn";
import { Icon } from "@/shared/ui/icon/Icon";

/** Indentation of a row: 12px + 18px per level. */
const ROW_PADDING = { base: 12, step: 18 } as const;

interface Props {
  rows: PickerRow[];
  target: string | null;
  onPick: (id: string) => void;
  onOpen: (id: string, open: boolean) => void;
  /** Shown when no folder matches the filter. */
  empty: string;
}

/**
 * The picker's folder tree (WAI-ARIA tree view): one row in the tab order, arrow keys move
 * between rows and open or close folders, Enter or Space chooses. The caret opens a folder by
 * pointer; a click on the row chooses it.
 */
export function FolderTree({ rows, target, onPick, onOpen, empty }: Props) {
  const list = useRef<HTMLDivElement>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusIndex = Math.max(
    0,
    rows.findIndex((row) => row.id === (focusId ?? target)),
  );

  const focusRow = (index: number) => {
    const row = rows[index];
    if (!row) return;
    setFocusId(row.id);
    list.current?.querySelector<HTMLElement>(`[data-folder="${CSS.escape(row.id)}"]`)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent, index: number, row: PickerRow) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (isPickable(row)) onPick(row.id);
      return;
    }
    if (!isTreeKey(event.key)) return;
    event.preventDefault();
    const move = treeMove(rows, index, event.key);
    if (move?.kind === "focus") focusRow(move.index);
    else if (move) onOpen(move.id, move.kind === "expand");
  };

  if (rows.length === 0) return <p className="m-0 px-3 py-6 text-center text-[13px] text-t4">{empty}</p>;
  return (
    <div ref={list} role="tree" aria-label="Destination folder">
      {rows.map((row, index) => {
        const root = row.parentId === null;
        const on = target === row.id;
        const disabled = !isPickable(row);
        return (
          <div
            key={row.id}
            data-folder={row.id}
            role="treeitem"
            aria-selected={on}
            aria-disabled={disabled}
            aria-level={row.depth + 1}
            aria-expanded={row.hasChildren ? row.expanded : undefined}
            tabIndex={index === focusIndex ? 0 : -1}
            onFocus={() => setFocusId(row.id)}
            onClick={() => !disabled && onPick(row.id)}
            onKeyDown={(event) => onKeyDown(event, index, row)}
            style={{ paddingLeft: ROW_PADDING.base + row.depth * ROW_PADDING.step }}
            className={cn(
              "box-border flex min-h-11 items-center gap-1.5 rounded-[10px] border pr-3",
              on ? "border-accent-hi bg-accent-soft" : "border-transparent bg-transparent",
              row.blocked ? "opacity-40" : "opacity-100",
              disabled ? "cursor-default" : "cursor-pointer",
            )}
          >
            {row.hasChildren ? (
              <span
                aria-hidden
                onClick={(event) => (event.stopPropagation(), onOpen(row.id, !row.expanded))}
                className="flex size-5 shrink-0 cursor-pointer items-center justify-center text-t4"
              >
                <Icon name={row.expanded ? "caret-down" : "caret-right"} size={14} />
              </span>
            ) : (
              <span aria-hidden className="size-5 shrink-0" />
            )}
            {root ? <Icon name="hard-drives" size={20} className="text-accent-icon" /> : <Icon name="folder-simple" weight="fill" size={20} className="text-kind-folder" />}
            <span className="ml-1 min-w-0 flex-1 truncate text-[14px] font-semibold">{row.name}</span>
            {disabled && <span className="text-[11px] font-bold text-t4">{row.blocked ? "moving" : "current"}</span>}
          </div>
        );
      })}
    </div>
  );
}
