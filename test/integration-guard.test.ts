import { describe, expect, it } from "vitest";
import { integrationRefusal, volumeRefusal } from "./integration-guard";

/** A file system without symlinks where every path exists. */
const plain = (target: string) => target;
const base = { cwd: "/home/dev/RelayFiles", tmpdir: "/var/tmp-dev", realpath: plain };

describe("integrationRefusal", () => {
  it("allows the development defaults", () => {
    expect(integrationRefusal({ ...base, env: { NODE_ENV: "development" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: {} })).toBeNull();
  });

  it("allows a storage root inside the checkout or a temporary directory", () => {
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/home/dev/RelayFiles/.data/relayfilesDB" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: { STORAGE_ROOT: "/var/tmp-dev/rf-test" } })).toBeNull();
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

  it("judges a storage root by where its symlinks lead", () => {
    // .data in the checkout links to the mounted disk; the storage folder below it does not exist yet.
    const linked = (target: string) => {
      if (target === "/home/dev/RelayFiles/.data") return "/mnt/relayfilesDB";
      if (target.startsWith("/home/dev/RelayFiles/.data/")) throw new Error("ENOENT");
      return target;
    };
    expect(integrationRefusal({ ...base, realpath: linked, env: { STORAGE_ROOT: "./.data/relayfilesDB" } })).toMatch(/STORAGE_ROOT/);
  });

  it("allows a checkout reached through a symlink", () => {
    const home = (target: string) => target.replace(/^\/home\//, "/data/home/");
    expect(integrationRefusal({ ...base, realpath: home, env: { STORAGE_ROOT: "./.data/relayfilesDB" } })).toBeNull();
  });

  it("refuses a database on another machine, by URL or by host", () => {
    expect(integrationRefusal({ ...base, env: { DATABASE_URL: "postgresql://u:p@db.example.com:5432/relayfiles" } })).toMatch(/PostgreSQL \(db\.example\.com\)/);
    expect(integrationRefusal({ ...base, env: { POSTGRES_HOST: "192.168.0.100" } })).toMatch(/PostgreSQL/);
    // The URL wins over the parts, as in src/config/env.ts.
    expect(integrationRefusal({ ...base, env: { POSTGRES_HOST: "localhost", DATABASE_URL: "postgresql://u:p@10.0.0.5/relayfiles" } })).toMatch(/PostgreSQL/);
    expect(integrationRefusal({ ...base, env: { DATABASE_URL: "not a url" } })).toMatch(/PostgreSQL \(DATABASE_URL\)/);
  });

  it("allows loopback databases and Redis", () => {
    expect(integrationRefusal({ ...base, env: { DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/relayfiles", REDIS_URL: "redis://:p@[::1]:6379/0" } })).toBeNull();
    expect(integrationRefusal({ ...base, env: { POSTGRES_HOST: "localhost", REDIS_HOST: "127.0.0.2" } })).toBeNull();
  });

  it("refuses a Redis on another machine", () => {
    expect(integrationRefusal({ ...base, env: { REDIS_URL: "redis://:p@cache.example.com:6379/0" } })).toMatch(/Redis \(cache\.example\.com\)/);
    expect(integrationRefusal({ ...base, env: { REDIS_HOST: "redis" } })).toMatch(/Redis/);
  });
});

describe("volumeRefusal", () => {
  it("allows volumes in the checkout and temporary directories", () => {
    expect(volumeRefusal(["/home/dev/RelayFiles/.data/relayfilesDB", "/var/tmp-dev/rf-vol", "/tmp/test-volume"], base)).toBeNull();
    expect(volumeRefusal([], base)).toBeNull();
  });

  it("names the volumes on a real disk", () => {
    expect(volumeRefusal(["/tmp/a", "/mnt/disk2", "/srv/x"], base)).toMatch(/\/mnt\/disk2, \/srv\/x/);
  });
});
