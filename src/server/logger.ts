import "server-only";
import { mkdirSync } from "node:fs";
import winston from "winston";
import { getAppEnv, getEnv, logLevelOf } from "@/config/env";
import { LOGS } from "@/config/policy";

/** Keys whose values must never reach the logs (CLAUDE.md: no tokens, passwords or real IPs). */
const SENSITIVE_KEY = /token|password|secret|authorization|cookie|^ip$|ipaddress|x-forwarded-for|x-real-ip|cf-connecting-ip|true-client-ip/i;
const REDACTED = "[redacted]";
/** Nesting the redaction walks; anything deeper is dropped rather than logged unchecked. */
const REDACT_MAX_DEPTH = 6;
const TRUNCATED = "[truncated]";

/** Returns a copy of `value` with sensitive fields replaced. Exported for tests. */
export function redact(value: unknown, depth = 0): unknown {
  if (value === null || typeof value !== "object") return value;
  if (depth > REDACT_MAX_DEPTH) return TRUNCATED;
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value instanceof Error) {
    // A driver's or the system's error code ("ECONNREFUSED", "P2002") and the error it wraps say
    // what failed; both go through the same redaction as any other field.
    const { code } = value as { code?: unknown };
    return {
      name: value.name,
      message: value.message,
      stack: value.stack,
      ...(code === undefined ? {} : { code: redact(code, depth + 1) }),
      ...(value.cause === undefined ? {} : { cause: redact(value.cause, depth + 1) }),
    };
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, SENSITIVE_KEY.test(key) ? REDACTED : redact(item, depth + 1)]),
  );
}

const redactFormat = winston.format((info) => {
  for (const key of Object.keys(info)) {
    if (key === "level" || key === "message") continue;
    info[key] = SENSITIVE_KEY.test(key) ? REDACTED : redact(info[key]);
  }
  return info;
});

function createLogger(): winston.Logger {
  const app = getAppEnv();
  const observability = getEnv("observability");
  const production = app.NODE_ENV === "production";
  const transports: winston.transport[] = [new winston.transports.Console()];

  if (production) {
    try {
      mkdirSync(observability.LOG_DIR, { recursive: true });
      // Size-rotated; `tailable` keeps the newest lines in the plain file name (app-error.log,
      // app-error1.log, ...). Each process has its own files: two processes rotating one file by
      // size would rename it under each other.
      const rotation = { maxsize: LOGS.maxFileBytes, maxFiles: LOGS.maxFiles, tailable: true };
      const prefix = `${observability.LOG_DIR}/${observability.LOG_SERVICE}`;
      transports.push(
        new winston.transports.File({ filename: `${prefix}-error.log`, level: "error", ...rotation }),
        new winston.transports.File({ filename: `${prefix}-combined.log`, ...rotation }),
      );
    } catch {
      // The log directory is not writable (e.g. read-only container): keep console output only.
    }
  }

  return winston.createLogger({
    level: logLevelOf(app.NODE_ENV, observability),
    format: winston.format.combine(redactFormat(), winston.format.timestamp(), winston.format.errors({ stack: !production }), winston.format.json()),
    defaultMeta: { service: "relayfiles", process: observability.LOG_SERVICE },
    transports,
  });
}

const globalForLogger = globalThis as unknown as { relayLogger?: winston.Logger };

/** Process-wide structured logger: `{ level, message, timestamp, ...meta }`. */
export const logger: winston.Logger = globalForLogger.relayLogger ?? createLogger();
if (getAppEnv().NODE_ENV !== "production") globalForLogger.relayLogger = logger;
