import { describe, expect, it } from "vitest";
import { currentActor, setActor, withActor } from "./actor";

describe("activity actor", () => {
  it("is SYSTEM outside a request", () => {
    expect(currentActor()).toBe("SYSTEM");
    setActor("TOKEN");
    expect(currentActor()).toBe("SYSTEM");
  });

  it("keeps the request's actor across awaits, also when a later step names it", async () => {
    const seen = await withActor("OWNER", async () => {
      const before = currentActor();
      await (async () => {
        await Promise.resolve();
        setActor("TOKEN");
      })();
      await new Promise((resolve) => setTimeout(resolve, 1));
      return [before, currentActor()];
    });
    expect(seen).toEqual(["OWNER", "TOKEN"]);
  });

  it("keeps requests apart", async () => {
    const [a, b] = await Promise.all([
      withActor("OWNER", async () => {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return currentActor();
      }),
      withActor("DAV", async () => currentActor()),
    ]);
    expect([a, b]).toEqual(["OWNER", "DAV"]);
  });
});
