import { describe, expect, it } from "vitest";
import { movedBeyond, swipeOf } from "./gesture";

const rules = { minPx: 60, maxMs: 600, axisRatio: 1.5 };
const at = (x: number, y: number) => ({ x, y });

describe("movedBeyond", () => {
  it("tells a held finger from a scroll", () => {
    expect(movedBeyond(at(0, 0), at(6, 8), 10)).toBe(false);
    expect(movedBeyond(at(0, 0), at(6, 9), 10)).toBe(true);
  });
});

describe("swipeOf", () => {
  it("reads quick straight swipes", () => {
    expect(swipeOf(at(200, 300), at(100, 310), 200, rules)).toBe("left");
    expect(swipeOf(at(100, 300), at(200, 290), 200, rules)).toBe("right");
    expect(swipeOf(at(200, 100), at(210, 220), 300, rules)).toBe("down");
    expect(swipeOf(at(200, 300), at(205, 200), 300, rules)).toBe("up");
  });

  it("ignores short, slow and diagonal moves", () => {
    expect(swipeOf(at(200, 300), at(150, 300), 200, rules)).toBeNull();
    expect(swipeOf(at(200, 300), at(100, 300), 700, rules)).toBeNull();
    expect(swipeOf(at(200, 300), at(100, 220), 200, rules)).toBeNull();
  });
});
