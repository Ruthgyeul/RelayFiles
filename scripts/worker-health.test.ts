import { describe, expect, it } from "vitest";
import { envDefaults, redisUrlOf } from "../src/config/env";
import { HEARTBEAT_KEY as WORKER_HEARTBEAT_KEY } from "../src/server/metrics/history";
import { DEFAULTS, HEARTBEAT_KEY, hasHeartbeat, redisUrl } from "./worker-health.mjs";

/** The health probe runs without the app's code, so it repeats a few defaults and one key name. */
describe("worker-health.mjs", () => {
  const defaults = envDefaults();
  const asText = (value: unknown) => (Array.isArray(value) ? value.join(",") : String(value));

  it("uses the schema's defaults and the worker's heartbeat key", () => {
    for (const [key, value] of Object.entries(DEFAULTS)) expect(`${key}=${value}`).toBe(`${key}=${asText(defaults[key as keyof typeof defaults])}`);
    expect(HEARTBEAT_KEY).toBe(WORKER_HEARTBEAT_KEY);
  });

  it("builds the same Redis URL as the app", () => {
    const env = { REDIS_HOST: "redis", REDIS_PORT: 6380, REDIS_DB: 2, REDIS_PASSWORD: "p@ss/word", REDIS_PUBLISH: "", REDIS_KEY_PREFIX: "rf:v1:" };
    expect(redisUrl({ REDIS_HOST: "redis", REDIS_PORT: "6380", REDIS_DB: "2", REDIS_PASSWORD: "p@ss/word" })).toBe(redisUrlOf(env));
    expect(redisUrl({ REDIS_URL: "redis://elsewhere:6379/1" })).toBe("redis://elsewhere:6379/1");
  });

  it("checks only a worker with the maintenance role", () => {
    expect(hasHeartbeat({})).toBe(true);
    expect(hasHeartbeat({ WORKER_ROLES: "media, maintenance" })).toBe(true);
    expect(hasHeartbeat({ WORKER_ROLES: "media" })).toBe(false);
  });
});
