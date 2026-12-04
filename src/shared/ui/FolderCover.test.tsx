// @vitest-environment jsdom
import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FolderCover } from "./FolderCover";

describe("FolderCover", () => {
  it("shows the cover thumbnail with the folder badge", () => {
    const view = render(<FolderCover src="/thumb/a.webp" fallback={<span>icon</span>} />);
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe("/thumb/a.webp");
    expect(view.queryByText("icon")).toBeNull();
  });

  it("falls back to the folder icon when the thumbnail cannot be loaded", () => {
    const view = render(<FolderCover src="/thumb/a.webp" fallback={<span>icon</span>} />);
    fireEvent.error(view.container.querySelector("img")!);
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.getByText("icon")).toBeTruthy();
  });
});
