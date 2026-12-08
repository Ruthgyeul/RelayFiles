import "server-only";
import { setTimeout as sleep } from "node:timers/promises";
import { ApiError } from "../../http/api-error";

/** 409 message when locks could not be taken because the items kept moving (or two changes crossed). */
export const ITEMS_CHANGING_MESSAGE = "These items are changing. Try again.";

/** The 409 a change answers when its items kept moving under it, or PostgreSQL ended it to break a deadlock. */
export function itemsChanging(): ApiError {
  return new ApiError("CONFLICT", ITEMS_CHANGING_MESSAGE);
}

/** True for {@link itemsChanging}: nothing was changed, and the same change may succeed a moment later. */
export function isItemsChanging(error: unknown): boolean {
  return error instanceof ApiError && error.code === "CONFLICT" && error.message === ITEMS_CHANGING_MESSAGE;
}

/**
 * Runs `change` again after each wait in `delaysMs` while it fails with {@link itemsChanging}
 * (the items it locks were moving, or it crossed another change). Other errors, and the last
 * conflict, pass straight through.
 */
export async function retryWhileChanging<T>(change: () => Promise<T>, delaysMs: readonly number[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await change();
    } catch (error) {
      const delay = delaysMs[attempt];
      if (delay === undefined || !isItemsChanging(error)) throw error;
      await sleep(delay);
    }
  }
}
