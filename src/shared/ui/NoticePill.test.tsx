// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTICE } from "@/config/policy";
import { ERROR_NOTICE, useNotice } from "@/shared/hooks/useNotice";
import { NoticeRegion } from "./NoticePill";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Harness() {
  const [notice, notify] = useNotice();
  return (
    <>
      <button onClick={() => notify("Link copied")}>ok</button>
      <button onClick={() => notify("Not enough space", ERROR_NOTICE)}>fail</button>
      <NoticeRegion notice={notice} />
    </>
  );
}

describe("notices", () => {
  it("keeps both live regions mounted and puts each message in the matching one", () => {
    render(<Harness />);
    const status = screen.getByRole("status");
    const alert = screen.getByRole("alert");
    expect([status.textContent, alert.textContent]).toEqual(["", ""]);

    fireEvent.click(screen.getByText("ok"));
    expect(status.textContent).toBe("Link copied");
    expect(alert.textContent).toBe("");

    fireEvent.click(screen.getByText("fail"));
    expect(status.textContent).toBe("");
    expect(alert.textContent).toContain("Not enough space");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(alert.textContent).toBe("");
  });

  it("shows failures longer than confirmations, and actions long enough to reach", () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useNotice());
    const shownFor = (show: () => void) => {
      act(show);
      let elapsed = 0;
      while (result.current[0] !== null) {
        act(() => {
          vi.advanceTimersByTime(100);
        });
        elapsed += 100;
      }
      return elapsed;
    };
    expect(shownFor(() => result.current[1]("Copied"))).toBe(NOTICE.showMs);
    expect(shownFor(() => result.current[1]("Deleted", { action: { label: "Undo", run: () => undefined } }))).toBe(NOTICE.actionMs);
    expect(shownFor(() => result.current[1]("Upload failed", ERROR_NOTICE))).toBe(NOTICE.errorMs);
  });

  it("closes the notice when its action runs", () => {
    const run = vi.fn();
    const { result } = renderHook(() => useNotice());
    act(() => result.current[1]("Deleted", { action: { label: "Undo", run } }));
    act(() => result.current[0]?.action?.run());
    expect(run).toHaveBeenCalledOnce();
    expect(result.current[0]).toBeNull();
  });
});
