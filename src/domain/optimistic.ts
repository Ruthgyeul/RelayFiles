/**
 * Changes shown on a file list before the server's next copy of it arrives (rename, delete,
 * move, favorite): the list looks done at once, and goes back if the request fails.
 */

export type ListChange =
  | { type: "remove"; ids: readonly string[] }
  | { type: "move"; ids: readonly string[] }
  | { type: "rename"; id: string; name: string }
  | { type: "favorite"; ids: readonly string[]; favorite: boolean };

interface ListedItem {
  id: string;
  name: string;
  favorite?: true;
}

export interface ApplyOptions {
  /** Moved items leave this list (a folder); a list of every file keeps them (All Files). */
  moveRemoves: boolean;
}

function applyOne<T extends ListedItem>(items: readonly T[], change: ListChange, options: ApplyOptions): readonly T[] {
  switch (change.type) {
    case "remove":
    case "move": {
      if (change.type === "move" && !options.moveRemoves) return items;
      const gone = new Set(change.ids);
      return items.filter((item) => !gone.has(item.id));
    }
    case "rename":
      return items.map((item) => (item.id === change.id ? { ...item, name: change.name } : item));
    case "favorite": {
      const ids = new Set(change.ids);
      return items.map((item) => {
        if (!ids.has(item.id)) return item;
        const { favorite: _favorite, ...rest } = item;
        return (change.favorite ? { ...rest, favorite: true } : rest) as T;
      });
    }
  }
}

/** `items` with `changes` applied in order; the same array when there are none. */
export function applyChanges<T extends ListedItem>(items: readonly T[], changes: readonly ListChange[], options: ApplyOptions): readonly T[] {
  return changes.reduce<readonly T[]>((list, change) => applyOne(list, change, options), items);
}
