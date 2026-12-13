import { describe, expect, it } from "vitest";
import { FILE_ACTIVITY_ACTIONS } from "@/contracts/nodes";
import { HISTORY_LOOK, historyContext, historyText } from "./history-look";

describe("file history lines", () => {
  it("describes every action, with its detail when there is one", () => {
    for (const action of FILE_ACTIVITY_ACTIONS) {
      expect(historyText({ action, detail: null }).length).toBeGreaterThan(0);
      expect(HISTORY_LOOK[action]).toBeDefined();
    }
    expect(historyText({ action: "rename", detail: "Draft.txt" })).toBe("Renamed from Draft.txt");
    expect(historyText({ action: "move", detail: "Photos" })).toBe("Moved to Photos");
    expect(historyText({ action: "visibility", detail: "Public" })).toBe("Visibility set to Public");
  });

  it("names the item only in a folder's history, and the actor unless it is the owner", () => {
    expect(historyContext({ name: "a.txt", self: true, actor: "owner" })).toBe("");
    expect(historyContext({ name: "a.txt", self: false, actor: "owner" })).toBe("a.txt");
    expect(historyContext({ name: "a.txt", self: false, actor: "dav" })).toBe("a.txt · WebDAV");
    expect(historyContext({ name: "a.txt", self: true, actor: "system" })).toBe("Automatic");
  });
});
