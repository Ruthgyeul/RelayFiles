/** Types of worker-health.mjs (plain JavaScript: the worker probes run it without tsx). */
export declare const DEFAULTS: Readonly<Record<"REDIS_HOST" | "REDIS_PORT" | "REDIS_DB" | "REDIS_KEY_PREFIX" | "WORKER_ROLES", string>>;
export declare const HEARTBEAT_KEY: string;
export declare function redisUrl(env: Record<string, string | undefined>): string;
export declare function hasHeartbeat(env: Record<string, string | undefined>): boolean;
