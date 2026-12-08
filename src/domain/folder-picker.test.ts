import { describe, expect, it } from "vitest";
import { ancestorIds, childrenByParent, initialExpanded, isPickable, isRecentList, isTreeKey, pickerRows, rememberRecent, treeMove, type PickerFolder, type PickerRequest } from "./folder-picker";

const tree: PickerFolder[] = [
  { id: "r", name: "root", parentId: null },
  { id: "b", name: "Beta", parentId: "r" },
  { id: "a10", name: "Alpha 10", parentId: "r" },
  { id: "a2", name: "Alpha 2", parentId: "r" },
  { id: "bx", name: "Photos", parentId: "b" },
  { id: "bxy", name: "Trips", parentId: "bx" },
];
const nothing: PickerRequest = { moving: new Set(), current: null };
const all = new Set(["r", "b", "a10", "a2", "bx", "bxy"]);
const names = (rows: { name: string; depth: number }[]) => rows.map((row) => `${"-".repeat(row.depth)}${row.name}`);

describe("childrenByParent", () => {
  it("groups by parent in natural name order", () => {
    expect(childrenByParent(tree).get("r")?.map((folder) => folder.name)).toEqual(["Alpha 2", "Alpha 10", "Beta"]);
    expect(childrenByParent(tree).get(null)?.map((folder) => folder.id)).toEqual(["r"]);
  });
});

describe("ancestorIds", () => {
  const byId = new Map(tree.map((folder) => [folder.id, folder]));
  it("walks up to the root, nearest first", () => expect(ancestorIds(byId, "bxy")).toEqual(["bxy", "bx", "b", "r"]));
  it("is empty for an unknown id", () => expect(ancestorIds(byId, "zz")).toEqual([]));
  it("stops on a loop", () => {
    const loop = new Map([
      ["x", { id: "x", name: "x", parentId: "y" }],
      ["y", { id: "y", name: "y", parentId: "x" }],
    ]);
    expect(ancestorIds(loop, "x")).toEqual(["x", "y"]);
  });
});

describe("initialExpanded", () => {
  it("opens the roots and the way to the items' folder", () => {
    expect([...initialExpanded(tree, ["bx"])].sort()).toEqual(["b", "bx", "r"]);
    expect([...initialExpanded(tree, [])]).toEqual(["r"]);
  });
});

describe("pickerRows", () => {
  it("shows children of open folders only", () => {
    expect(names(pickerRows(tree, nothing, { expanded: new Set(["r"]), filter: "" }))).toEqual(["root", "-Alpha 2", "-Alpha 10", "-Beta"]);
    const rows = pickerRows(tree, nothing, { expanded: all, filter: "" });
    expect(names(rows)).toEqual(["root", "-Alpha 2", "-Alpha 10", "-Beta", "--Photos", "---Trips"]);
    expect(rows.find((row) => row.id === "b")).toMatchObject({ hasChildren: true, expanded: true });
    expect(rows.find((row) => row.id === "a2")).toMatchObject({ hasChildren: false, expanded: false });
  });

  it("blocks the items being moved and hides what is inside them", () => {
    const rows = pickerRows(tree, { moving: new Set(["b"]), current: "r" }, { expanded: all, filter: "" });
    expect(names(rows)).toEqual(["root", "-Alpha 2", "-Alpha 10", "-Beta"]);
    expect(rows.find((row) => row.id === "b")).toMatchObject({ blocked: true, hasChildren: false });
    expect(rows.find((row) => row.id === "r")).toMatchObject({ current: true, blocked: false });
    expect(rows.filter(isPickable).map((row) => row.id)).toEqual(["a2", "a10"]);
  });

  it("filters by name in any case and keeps the parents, open", () => {
    expect(names(pickerRows(tree, nothing, { expanded: new Set(), filter: " trips " }))).toEqual(["root", "-Beta", "--Photos", "---Trips"]);
    expect(names(pickerRows(tree, nothing, { expanded: new Set(), filter: "alpha" }))).toEqual(["root", "-Alpha 2", "-Alpha 10"]);
    expect(pickerRows(tree, nothing, { expanded: new Set(), filter: "nothing" })).toEqual([]);
  });

  it("does not show matches inside a folder being moved", () => {
    expect(names(pickerRows(tree, { moving: new Set(["b"]), current: null }, { expanded: all, filter: "trips" }))).toEqual(["root", "-Beta"]);
  });
});

describe("treeMove", () => {
  const rows = pickerRows(tree, nothing, { expanded: new Set(["r", "b"]), filter: "" });
  // root, Alpha 2, Alpha 10, Beta, Photos (closed)
  it("steps and jumps through visible rows", () => {
    expect(treeMove(rows, 1, "ArrowDown")).toEqual({ kind: "focus", index: 2 });
    expect(treeMove(rows, 0, "ArrowUp")).toBeNull();
    expect(treeMove(rows, 4, "ArrowDown")).toBeNull();
    expect(treeMove(rows, 2, "Home")).toEqual({ kind: "focus", index: 0 });
    expect(treeMove(rows, 2, "End")).toEqual({ kind: "focus", index: 4 });
  });

  it("opens, enters, closes and leaves folders", () => {
    expect(treeMove(rows, 4, "ArrowRight")).toEqual({ kind: "expand", id: "bx" });
    expect(treeMove(rows, 3, "ArrowRight")).toEqual({ kind: "focus", index: 4 });
    expect(treeMove(rows, 1, "ArrowRight")).toBeNull();
    expect(treeMove(rows, 3, "ArrowLeft")).toEqual({ kind: "collapse", id: "b" });
    expect(treeMove(rows, 4, "ArrowLeft")).toEqual({ kind: "focus", index: 3 });
    expect(treeMove(rows, 0, "ArrowLeft")).toEqual({ kind: "collapse", id: "r" });
    expect(treeMove([], 0, "ArrowDown")).toBeNull();
  });

  it("knows its keys", () => {
    expect(isTreeKey("ArrowLeft")).toBe(true);
    expect(isTreeKey("Enter")).toBe(false);
  });
});

describe("recent destinations", () => {
  it("puts the latest first without repeats, up to the limit", () => {
    expect(rememberRecent(["a", "b", "c"], "b", 3)).toEqual(["b", "a", "c"]);
    expect(rememberRecent(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
    expect(rememberRecent([], "a", 5)).toEqual(["a"]);
  });

  it("reads only a list of ids from storage", () => {
    expect(isRecentList(["a"])).toBe(true);
    expect(isRecentList([1])).toBe(false);
    expect(isRecentList("a")).toBe(false);
  });
});
