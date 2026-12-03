import os from "node:os";
import { loadEnvConfig } from "@next/env";
import { integrationRefusal } from "./integration-guard";

// Integration tests use the same .env as the app (PostgreSQL, Redis, storage settings).
loadEnvConfig(process.cwd());

// They create and delete accounts, files and volumes: never against a production setup.
const refusal = integrationRefusal({ env: process.env, cwd: process.cwd(), tmpdir: os.tmpdir() });
if (refusal) throw new Error(`Integration tests refused to start: ${refusal}`);
