/** Short notices (the pill at the top center): how long each kind stays on screen. */
export const NOTICE = {
  /** A confirmation ("Link copied"). */
  showMs: 1_800,
  /** A notice with an action (Undo after a delete): long enough to reach the button. */
  actionMs: 6_000,
  /** A failure: long enough to read a sentence; it can also be closed. */
  errorMs: 8_000,
} as const;
