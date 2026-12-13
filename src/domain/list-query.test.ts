import { describe, expect, it } from "vitest";
import { parseListQuery, sortOf, withParams } from "./list-query";

describe("parseListQuery", () => {
  it("reads the search, type and sort", () => {
    expect(parseListQuery({ q: "#trip", type: "image", sort: "size" }, 200)).toEqual({ q: "#trip", type: "image", sort: "size" });
  });

  it("falls back to the defaults for missing, repeated or unknown values", () => {
    expect(parseListQuery({}, 200)).toEqual({ q: "", type: "all", sort: null });
    expect(parseListQuery({ q: ["a", "b"], type: "spreadsheet", sort: ["name"] }, 200)).toEqual({ q: "", type: "all", sort: null });
    expect(parseListQuery({ q: "x".repeat(201) }, 200).q).toBe("");
  });
});

describe("sortOf", () => {
  it("keeps a sort the list knows", () => {
    expect(sortOf("size", ["name", "size"] as const)).toBe("size");
    expect(sortOf("downloads", ["name", "size"] as const)).toBeNull();
    expect(sortOf(null, ["name"] as const)).toBeNull();
  });
});

describe("withParams", () => {
  it("sets and removes parameters, keeping the others", () => {
    expect(withParams("?view=abc&q=old", { q: "new words", type: "video" })).toBe("?view=abc&q=new+words&type=video");
    expect(withParams("?view=abc&q=old", { view: null, q: null })).toBe("");
    expect(withParams("", { sort: null })).toBe("");
  });
});
