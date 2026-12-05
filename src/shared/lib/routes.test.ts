import { describe, expect, it } from "vitest";
import { fileInFolderHref, folderHref, shareFolderHref } from "./routes";

describe("routes", () => {
  it("opens the root folder at /files", () => {
    expect(folderHref("root")).toBe("/files");
    expect(folderHref("f1", true)).toBe("/files");
    expect(folderHref("f1")).toBe("/files/f1");
  });

  it("shows a file in its folder", () => {
    expect(fileInFolderHref({ id: "a", parentId: "f1", parentIsRoot: false })).toBe("/files/f1?view=a");
    expect(fileInFolderHref({ id: "a", parentId: "r", parentIsRoot: true })).toBe("/files?view=a");
  });

  it("opens a shared folder's subfolders with ?f=, its top folder as the page itself", () => {
    expect(shareFolderHref("L1", "top", "top")).toBe("/d/L1");
    expect(shareFolderHref("L1", "sub", "top")).toBe("/d/L1?f=sub");
  });
});
