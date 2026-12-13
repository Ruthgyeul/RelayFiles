/**
 * Touch gestures as pure rules (thresholds from GESTURE in src/config/policy/ui.ts): whether a
 * held finger moved too far to count as a press, and which way a swipe went.
 */

export interface Point {
  x: number;
  y: number;
}

/** A finger that moved farther than `tolerance` pixels from where it went down is scrolling. */
export function movedBeyond(start: Point, now: Point, tolerance: number): boolean {
  return Math.hypot(now.x - start.x, now.y - start.y) > tolerance;
}

export type Swipe = "left" | "right" | "down" | "up";

export interface SwipeRules {
  minPx: number;
  maxMs: number;
  /** How many times farther along the swipe's direction than across it. */
  axisRatio: number;
}

/** The direction of a quick, straight swipe from `start` to `end` taking `ms`, or null for anything else. */
export function swipeOf(start: Point, end: Point, ms: number, rules: SwipeRules): Swipe | null {
  if (ms > rules.maxMs) return null;
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax >= rules.minPx && ax >= ay * rules.axisRatio) return dx < 0 ? "left" : "right";
  if (ay >= rules.minPx && ay >= ax * rules.axisRatio) return dy > 0 ? "down" : "up";
  return null;
}
