import "server-only";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { STORAGE } from "@/config/policy";
import { pendingMigrations } from "@/domain/release";
import { db } from "../db/client";
import { DATA_MIGRATIONS } from "../migrations/registry";
import { appliedMigrations } from "../repositories/backup-check.repo";
import { finishedDataMigrationIds } from "../repositories/data-migration.repo";
import { volumeLayouts } from "../repositories/volume.repo";
import { MIGRATED_VOLUME_STATES } from "./storage-migration.service";

/** Where `prisma migrate deploy` reads the migrations this code ships (relative to the app root). */
const MIGRATIONS_DIR = join("prisma", "migrations");

/** SQL migration directories this code ships. */
async function shippedMigrations(): Promise<string[]> {
  const entries = await readdir(join(process.cwd(), MIGRATIONS_DIR), { withFileTypes: true });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/**
 * What this code still has to migrate in the database and on the volumes (npm run migrate:pending).
 * Throws when the database cannot tell (no migrations table yet): treat that as pending.
 */
export async function pendingMigrationsNow(): Promise<string[]> {
  const [shipped, applied, dataFinished, volumes] = await Promise.all([shippedMigrations(), appliedMigrations(db()), finishedDataMigrationIds(db()), volumeLayouts(db(), MIGRATED_VOLUME_STATES)]);
  return pendingMigrations({ shipped, applied, dataSteps: DATA_MIGRATIONS.map((step) => step.id), dataFinished, volumes, layoutVersion: STORAGE.layoutVersion });
}
