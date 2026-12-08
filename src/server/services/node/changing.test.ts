import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../../http/api-error";
import { isItemsChanging, itemsChanging, retryWhileChanging } from "./changing";

const NO_WAIT = [0, 0, 0];

describe("items changing", () => {
  it("recognises only its own conflict", () => {
    expect(isItemsChanging(itemsChanging())).toBe(true);
    expect(isItemsChanging(new ApiError("CONFLICT", "That name is already taken."))).toBe(false);
    expect(isItemsChanging(new ApiError("NOT_FOUND"))).toBe(false);
    expect(isItemsChanging(new Error("These items are changing. Try again."))).toBe(false);
  });

  it("runs the change again while its items are changing", async () => {
    const change = vi.fn<() => Promise<string>>().mockRejectedValueOnce(itemsChanging()).mockRejectedValueOnce(itemsChanging()).mockResolvedValue("placed");
    await expect(retryWhileChanging(change, NO_WAIT)).resolves.toBe("placed");
    expect(change).toHaveBeenCalledTimes(3);
  });

  it("gives up after the last wait with the conflict", async () => {
    const change = vi.fn<() => Promise<string>>().mockRejectedValue(itemsChanging());
    await expect(retryWhileChanging(change, NO_WAIT)).rejects.toSatisfy(isItemsChanging);
    expect(change).toHaveBeenCalledTimes(NO_WAIT.length + 1);
  });

  it("passes any other error straight through", async () => {
    const gone = new ApiError("NOT_FOUND");
    const change = vi.fn<() => Promise<string>>().mockRejectedValue(gone);
    await expect(retryWhileChanging(change, NO_WAIT)).rejects.toBe(gone);
    expect(change).toHaveBeenCalledTimes(1);
  });
});
