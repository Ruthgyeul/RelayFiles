import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { databaseUrlOf, getEnv } from "@/config/env";
import { DB_CONNECTION, MS, STORAGE } from "@/config/policy";
import { PrismaClient, type Prisma } from "./generated/client";

/**
 * Who opens the connections: the app and the WebDAV server answer requests and get a statement
 * timeout; the worker and the npm scripts ("script") run long statements on purpose.
 */
export type DatabaseRole = "app" | "script";

let role: DatabaseRole = "app";

/** Called by scripts/lib/bootstrap.mts before a script or the worker opens the database. */
export function setDatabaseRole(next: DatabaseRole): void {
  if (globalForPrisma.relayPrisma) throw new Error("The database role must be set before the first query.");
  role = next;
}

function createPrisma(connectionString: string): PrismaClient {
  const adapter = new PrismaPg({
    connectionString,
    max: getEnv("database").POSTGRES_POOL_MAX,
    // Prisma keeps DateTime as UTC in timestamp columns; raw SQL that writes now() must agree.
    options: "-c TimeZone=UTC",
    idle_in_transaction_session_timeout: DB_CONNECTION.idleInTransactionSec * MS.second,
    ...(role === "app" ? { statement_timeout: DB_CONNECTION.appStatementTimeoutSec * MS.second } : {}),
  });
  return new PrismaClient({ adapter, errorFormat: "minimal", transactionOptions: { timeout: STORAGE.transactionTimeoutSec * MS.second } });
}

/**
 * A separate connection to another database with this schema (backup verification reads a
 * scratch copy restored from a dump). The caller disconnects it.
 */
export function openDatabase(connectionString: string): PrismaClient {
  return createPrisma(connectionString);
}

const globalForPrisma = globalThis as unknown as { relayPrisma?: PrismaClient };

/** Shared Prisma client. Reused across hot reloads in development. */
export function db(): PrismaClient {
  globalForPrisma.relayPrisma ??= createPrisma(databaseUrlOf(getEnv("database")));
  return globalForPrisma.relayPrisma;
}

export { Prisma } from "./generated/client";
export type { PrismaClient } from "./generated/client";

/** Either the shared client or an interactive transaction; repositories accept both. */
export type DbClient = PrismaClient | Prisma.TransactionClient;
