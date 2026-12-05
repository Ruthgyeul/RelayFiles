// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLOCK_TICK_MS } from "@/config/policy";
import type { NodeItem } from "@/contracts/nodes";
import type { ItemProps } from "./item-props";

const renders = vi.hoisted(() => ({ count: 0 }));
// itemMeta runs once per row render: counting its calls counts rendered rows.
vi.mock("./item-props", async (original) => {
  const actual = await original<typeof import("./item-props")>();
  return { ...actual, itemMeta: (...args: Parameters<typeof actual.itemMeta>) => (renders.count++, actual.itemMeta(...args)) };
});
const { FileList } = await import("./FileList");

const file = (id: string): NodeItem =>
  ({
    id,
    type: "file",
    name: `${id}.txt`,
    kind: "other",
    size: "1",
    itemCount: 0,
    fileCount: 1,
    tags: [],
    hasThumb: false,
    linkId: `link-${id}`,
    createdAt: "2026-01-01T00:00:00.000Z",
    modifiedAt: null,
    downloads: 0,
    busy: null,
    favorite: false,
    settings: { visibility: "inherit", expiry: "Never", expAt: null, burn: false, downloadLimit: null, hasPassword: false, access: "both", note: "", dlPaused: false, dailyCapGb: null },
  }) as unknown as NodeItem;

const items = ["a", "b", "c"].map(file);

function list(selected: ReadonlySet<string>, { view = "list", shown = items }: { view?: "list" | "grid"; shown?: NodeItem[] } = {}) {
  const itemProps = (item: NodeItem): ItemProps => ({
    item,
    parentVisibility: "private",
    selected: selected.has(item.id),
    // New closures every render, as the pages make them.
    onToggle: () => undefined,
    onPrimary: () => undefined,
    onPreview: () => undefined,
    onMenu: () => undefined,
    onTag: () => undefined,
    menuOpen: false,
    drag: { draggable: true, onDragStart: () => undefined, onDragEnd: () => undefined },
  });
  return <FileList items={shown} view={view} itemProps={itemProps} emptyTitle="Empty" emptyActions={null} onOpen={() => undefined} onDownload={() => undefined} />;
}

describe("FileList", () => {
  it("renders only the rows whose item or state changed", () => {
    const view = render(list(new Set()));
    expect(renders.count).toBe(3);
    renders.count = 0;
    view.rerender(list(new Set(["b"])));
    expect(renders.count).toBe(1);
    renders.count = 0;
    view.rerender(list(new Set(["b"])));
    expect(renders.count).toBe(0);
  });

  describe("the expiry clock", () => {
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it("renders only the expiry tags again on a tick, not the rows", () => {
      vi.useFakeTimers({ now: 0 });
      const expiring = { ...file("x"), settings: { ...file("x").settings, expiry: "1 hour", expAt: new Date(2 * CLOCK_TICK_MS.expiry + 60 * 60_000).toISOString() } } as NodeItem;
      render(list(new Set(), { shown: [...items, expiring] }));
      const before = screen.getByText(/^Expires in/).textContent;
      renders.count = 0;
      act(() => {
        vi.advanceTimersByTime(3 * CLOCK_TICK_MS.expiry);
      });
      expect(renders.count).toBe(0);
      expect(screen.getByText(/^Expires in/).textContent).not.toBe(before);
    });

    it("starts no timer for a list without expiry times", () => {
      vi.useFakeTimers({ now: 0 });
      render(list(new Set()));
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});
