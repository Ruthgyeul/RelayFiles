import { describe, expect, it } from "vitest";
import { pendingMigrations, type MigrationState } from "./release";

const done: MigrationState = {
  shipped: ["1_init", "2_tags"],
  applied: ["1_init", "2_tags"],
  dataSteps: ["20261101-backfill"],
  dataFinished: ["20261101-backfill"],
  volumes: [{ id: "main", layoutVersion: 2 }],
  layoutVersion: 2,
};

describe("pendingMigrations", () => {
  it("is empty when the database and the volumes are up to date", () => {
    expect(pendingMigrations(done)).toEqual([]);
  });

  it("ignores applied migrations the code no longer ships", () => {
    expect(pendingMigrations({ ...done, applied: [...done.applied, "0_squashed"] })).toEqual([]);
  });

  it("lists unapplied schema, unfinished data and older volume layouts", () => {
    const state: MigrationState = { ...done, shipped: [...done.shipped, "3_trash"], dataSteps: [...done.dataSteps, "20261201-names"], volumes: [...done.volumes, { id: "ssd2", layoutVersion: 1 }] };
    expect(pendingMigrations(state)).toEqual(["schema 3_trash", "data 20261201-names", "storage ssd2 (layout 1 → 2)"]);
  });
});
