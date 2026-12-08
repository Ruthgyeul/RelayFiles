/** Short notices (the pill at the top center): how long each kind stays on screen. */
export const NOTICE = {
  /** A confirmation ("Link copied"). */
  showMs: 1_800,
  /** A notice with an action (Undo after a delete): long enough to reach the button. */
  actionMs: 6_000,
  /** A failure: long enough to read a sentence; it can also be closed. */
  errorMs: 8_000,
  /** The "Switched to <account>" toast, from the design. */
  accountMs: 3_200,
} as const;

/** Lists of the admin pages (accounts, usage report): rows shown at first and per "Show more". */
export const ADMIN_LISTS = { pageSize: 50 } as const;

/** QR codes of share and upload links, in CSS pixels. */
export const QR = { sizePx: 176 } as const;

/** The move/copy folder picker: destinations remembered on this device, newest first. */
export const MOVE_PICKER = { recentFolders: 5 } as const;
