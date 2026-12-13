/**
 * The folder tree of the move/copy picker: which rows show (collapsed folders, a name filter),
 * which ones can be picked, keyboard moves and the recent destinations list.
 */

export interface PickerFolder {
  id: string;
  name: string;
  parentId: string | null;
}

/** What is being moved or copied. */
export interface PickerRequest {
  /** Items being moved or copied: they and everything inside cannot be the destination. */
  moving: ReadonlySet<string>;
  /** The one folder the items are in when moving (marked "current"), else null. */
  current: string | null;
}

export interface PickerView {
  /** Folders whose children show (ignored while filtering: every match shows with its parents). */
  expanded: ReadonlySet<string>;
  filter: string;
}

export interface PickerRow {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
  /** Being moved, or inside a folder being moved. */
  blocked: boolean;
  current: boolean;
  /** Has child folders that can be shown (a blocked folder's are not). */
  hasChildren: boolean;
  expanded: boolean;
}

const byName = (a: PickerFolder, b: PickerFolder) => a.name.localeCompare(b.name, undefined, { numeric: true });

/** Child folders by parent id (null: the roots), each list in name order. One pass over the tree. */
export function childrenByParent<F extends PickerFolder>(folders: readonly F[]): Map<string | null, F[]> {
  const children = new Map<string | null, F[]>();
  for (const folder of folders) {
    const list = children.get(folder.parentId);
    if (list) list.push(folder);
    else children.set(folder.parentId, [folder]);
  }
  for (const list of children.values()) list.sort(byName);
  return children;
}

/** The folder and its parents up to the root, nearest first (stops on a missing parent or a loop). */
export function ancestorIds(byId: ReadonlyMap<string, PickerFolder>, id: string): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (let at = byId.get(id); at && !seen.has(at.id); at = at.parentId === null ? undefined : byId.get(at.parentId)) {
    seen.add(at.id);
    ids.push(at.id);
  }
  return ids;
}

/** Folders open when the picker opens: the roots and the way down to the items' own folder. */
export function initialExpanded(folders: readonly PickerFolder[], openTo: readonly string[]): Set<string> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const expanded = new Set(folders.filter((folder) => folder.parentId === null).map((folder) => folder.id));
  for (const id of openTo) for (const ancestor of ancestorIds(byId, id)) expanded.add(ancestor);
  return expanded;
}

/** Folders whose name contains the filter (any case), with their parents so the path shows. */
function filterMatches(folders: readonly PickerFolder[], filter: string): Set<string> {
  const needle = filter.toLocaleLowerCase();
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const shown = new Set<string>();
  for (const folder of folders) {
    if (!folder.name.toLocaleLowerCase().includes(needle)) continue;
    for (const id of ancestorIds(byId, folder.id)) {
      if (shown.has(id)) break;
      shown.add(id);
    }
  }
  return shown;
}

/** Rows in display order: parents before children, children in name order. */
export function pickerRows(folders: readonly PickerFolder[], request: PickerRequest, view: PickerView): PickerRow[] {
  const children = childrenByParent(folders);
  const filter = view.filter.trim();
  const shown = filter ? filterMatches(folders, filter) : null;
  const rows: PickerRow[] = [];
  const walk = (folder: PickerFolder, depth: number, insideMoving: boolean) => {
    const blocked = insideMoving || request.moving.has(folder.id);
    const kids = blocked ? [] : (children.get(folder.id) ?? []).filter((child) => !shown || shown.has(child.id));
    const expanded = kids.length > 0 && (shown !== null || view.expanded.has(folder.id));
    rows.push({ id: folder.id, name: folder.name, parentId: folder.parentId, depth, blocked, current: folder.id === request.current, hasChildren: kids.length > 0, expanded });
    if (expanded) for (const child of kids) walk(child, depth + 1, blocked);
  };
  for (const root of children.get(null) ?? []) if (!shown || shown.has(root.id)) walk(root, 0, false);
  return rows;
}

/** A row the picker can choose as the destination. */
export const isPickable = (row: PickerRow): boolean => !row.blocked && !row.current;

export type TreeKey = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" | "Home" | "End";

const TREE_KEYS: readonly string[] = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"] satisfies readonly TreeKey[];

export const isTreeKey = (key: string): key is TreeKey => TREE_KEYS.includes(key);

/** What a key does on the row at `index`: move focus to another row, or open or close this one. */
export type TreeMove = { kind: "focus"; index: number } | { kind: "expand"; id: string } | { kind: "collapse"; id: string } | null;

/**
 * Tree keyboard moves (WAI-ARIA tree view): ↑ ↓ step through the visible rows, Home and End jump
 * to the ends, → opens a closed folder or steps into an open one, ← closes an open folder or
 * steps out to its parent.
 */
export function treeMove(rows: readonly PickerRow[], index: number, key: TreeKey): TreeMove {
  const row = rows[index];
  if (!row) return null;
  const focus = (to: number): TreeMove => (to === index || to < 0 || to >= rows.length ? null : { kind: "focus", index: to });
  switch (key) {
    case "ArrowUp":
      return focus(index - 1);
    case "ArrowDown":
      return focus(index + 1);
    case "Home":
      return focus(0);
    case "End":
      return focus(rows.length - 1);
    case "ArrowRight":
      if (!row.hasChildren) return null;
      return row.expanded ? focus(index + 1) : { kind: "expand", id: row.id };
    case "ArrowLeft":
      if (row.expanded) return { kind: "collapse", id: row.id };
      return row.parentId === null ? null : focus(rows.findIndex((other) => other.id === row.parentId));
  }
}

/** The recent destinations with `id` first, without repeats, at most `max`. */
export function rememberRecent(recent: readonly string[], id: string, max: number): string[] {
  return [id, ...recent.filter((other) => other !== id)].slice(0, max);
}

/** Stored recent ids: a list of strings (anything else reads as none). */
export const isRecentList = (value: unknown): value is string[] => Array.isArray(value) && value.every((id) => typeof id === "string");
