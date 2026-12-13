import { describe, expect, it } from "vitest";
import { applyChanges } from "./optimistic";

const items = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta", favorite: true as const },
  { id: "c", name: "Gamma" },
];
const folder = { moveRemoves: true };

describe("applyChanges", () => {
  it("returns the list itself without changes", () => {
    expect(applyChanges(items, [], folder)).toBe(items);
  });

  it("removes deleted items, and moved ones only from a folder's list", () => {
    expect(applyChanges(items, [{ type: "remove", ids: ["a", "c"] }], folder).map((item) => item.id)).toEqual(["b"]);
    expect(applyChanges(items, [{ type: "move", ids: ["a"] }], folder).map((item) => item.id)).toEqual(["b", "c"]);
    expect(applyChanges(items, [{ type: "move", ids: ["a"] }], { moveRemoves: false })).toBe(items);
  });

  it("renames and sets favorites in order", () => {
    const changed = applyChanges(
      items,
      [
        { type: "rename", id: "a", name: "Aleph" },
        { type: "favorite", ids: ["a", "b"], favorite: true },
        { type: "favorite", ids: ["b"], favorite: false },
      ],
      folder,
    );
    expect(changed).toEqual([
      { id: "a", name: "Aleph", favorite: true },
      { id: "b", name: "Beta" },
      { id: "c", name: "Gamma" },
    ]);
    expect(items[0]).toEqual({ id: "a", name: "Alpha" });
  });
});
