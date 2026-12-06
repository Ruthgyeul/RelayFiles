import os from "node:os";
import { loadEnvConfig } from "@next/env";
import { beforeAll } from "vitest";
import { integrationRefusal, volumeRefusal } from "./integration-guard";

// Integration tests use the same .env as the app (PostgreSQL, Redis, storage settings).
loadEnvConfig(process.cwd());

// They create and delete accounts, files and volumes: never against a production setup.
const places = { cwd: process.cwd(), tmpdir: os.tmpdir() };
const refusal = integrationRefusal({ env: process.env, ...places });
if (refusal) throw new Error(`Integration tests refused to start: ${refusal}`);

// Imported after the check: the database client reads the environment it just allowed.
beforeAll(async () => {
  const [{ db }, { listVolumesWithAccounts }] = await Promise.all([import("@/server/db/client"), import("@/server/repositories/volume.repo")]);
  const volumes = await listVolumesWithAccounts(db());
  const refusedVolumes = volumeRefusal(
    volumes.map((volume) => volume.mountPath),
    places,
  );
  if (refusedVolumes) throw new Error(`Integration tests refused to start: ${refusedVolumes}`);
});
