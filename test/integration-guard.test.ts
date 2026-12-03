import { describe, expect, it } from "vitest";
import { integrationRefusal } from "./integration-guard";

const base = { cwd: "/home/dev/RelayFiles", tmpdir: "/tmp" };

describe("integrationRefusal", () => {
  it("allows the development defaults", () => {
    expect(integrationRefusal({ ...base, env: { NODE_ENV: "development" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: {} })).toBeNull();
  });

  it("allows a storage root inside the checkout or the temporary directory", () => {
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/home/dev/RelayFiles/.data/relayfilesDB" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/tmp/rf-test" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: { NODE_ENV: "test", STORAGE_ROOT: "./.data/x" } })).toBeNull();
  });

  it("refuses a production environment", () => {
    expect(integrationRefusal({ ...base, env: { NODE_ENV: "production" } })).toMatch(/NODE_ENV is production/);
  });

  it("refuses a storage root on a real disk", () => {
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/mnt/relayfilesDB" } })).toMatch(/STORAGE_ROOT/);
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "../relayfilesDB" } })).toMatch(/STORAGE_ROOT/);
  });

  it("does not mistake a sibling directory with the same prefix for the checkout", () => {
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/home/dev/RelayFiles-data" } })).toMatch(/STORAGE_ROOT/);
  });
});
