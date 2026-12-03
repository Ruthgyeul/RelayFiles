import { describe, expect, it } from "vitest";
import { pendingMigrationsNow } from "@/server/services/migration-state.service";

describe("pending migrations", () => {
  it("finds no schema migration pending on a migrated database", async () => {
    // The test database was migrated with `prisma migrate deploy`; data steps and volume layouts
    // depend on what other tests ran, so only their shape is checked.
    const pending = await pendingMigrationsNow();
    expect(pending.filter((item) => item.startsWith("schema "))).toEqual([]);
    for (const item of pending) expect(item).toMatch(/^(data|storage) /);
  });
});
