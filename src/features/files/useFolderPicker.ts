"use client";

import { useCallback, useMemo, useState } from "react";
import { MOVE_PICKER } from "@/config/policy";
import type { FolderNode } from "@/contracts/nodes";
import { ancestorIds, initialExpanded, isRecentList, pickerRows, rememberRecent, type PickerRequest } from "@/domain/folder-picker";
import { useLocalSetting } from "@/shared/hooks/useLocalSetting";

const RECENT_KEY = "relay.moveRecent";
const NO_RECENT: string[] = [];

export interface PickerItems {
  ids: string[];
  mode: "move" | "copy";
  parentIds: string[];
}

/**
 * State of the move/copy folder picker: open folders (the way to the items' folder at first),
 * the name filter, the chosen destination and the destinations used last on this device.
 */
export function useFolderPicker(folders: FolderNode[] | null, items: PickerItems | null) {
  const [opened, setOpened] = useState<Set<string> | null>(null);
  const [filter, setFilter] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [recentIds, setRecentIds] = useLocalSetting(RECENT_KEY, isRecentList, NO_RECENT);

  const request = useMemo<PickerRequest | null>(() => {
    if (!items) return null;
    const parents = new Set(items.parentIds);
    const current = items.mode === "move" && parents.size === 1 ? (items.parentIds[0] ?? null) : null;
    return { moving: new Set(items.ids), current };
  }, [items]);
  const expanded = useMemo(() => opened ?? (folders && items ? initialExpanded(folders, items.parentIds) : new Set<string>()), [opened, folders, items]);
  const rows = useMemo(() => (folders && request ? pickerRows(folders, request, { expanded, filter }) : []), [folders, request, expanded, filter]);
  const byId = useMemo(() => new Map((folders ?? []).map((folder) => [folder.id, folder])), [folders]);

  /** Recent destinations still in the tree that can take these items. */
  const recent = useMemo(() => {
    if (!request) return [];
    const blocked = (id: string) => id === request.current || ancestorIds(byId, id).some((at) => request.moving.has(at));
    return recentIds.flatMap((id) => {
      const folder = byId.get(id);
      return folder && !blocked(id) ? [folder] : [];
    });
  }, [recentIds, byId, request]);

  const setOpen = useCallback(
    (id: string, open: boolean) =>
      setOpened(() => {
        const next = new Set(expanded);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      }),
    [expanded],
  );

  /** Chooses a folder and opens the way to it, so its row is on screen. */
  const reveal = useCallback(
    (id: string) => {
      setOpened(() => {
        const next = new Set(expanded);
        for (const at of ancestorIds(byId, id).slice(1)) next.add(at);
        return next;
      });
      setFilter("");
      setTarget(id);
    },
    [expanded, byId],
  );

  const remember = useCallback((id: string) => setRecentIds((current) => rememberRecent(current, id, MOVE_PICKER.recentFolders)), [setRecentIds]);

  const reset = useCallback(() => {
    setOpened(null);
    setFilter("");
    setTarget(null);
  }, []);

  return { rows, recent, filter, setFilter, target, setTarget, setOpen, reveal, remember, reset, byId };
}
