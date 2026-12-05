#!/usr/bin/env node
/**
 * The CI "CLI" job, locally: the CLI's API types (cli/src/openapi.ts) are generated from
 * docs/openapi.json and must be committed with any API change, then the CLI typechecks, its
 * tests pass and it builds. Installs the CLI's own dependencies (npm --prefix cli ci) the first
 * time, so a fresh clone passes too. Usage: npm run check:cli
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

const run = (command, args) => execFileSync(command, args, { cwd: "cli", stdio: "inherit" });
try {
  if (!existsSync("cli/node_modules")) run("npm", ["ci", "--no-audit", "--no-fund"]);
  run("npm", ["run", "-s", "generate"]);
  // The types written just now must be the committed ones.
  run("git", ["diff", "--exit-code", "--", "src/openapi.ts"]);
  run("npm", ["run", "-s", "typecheck"]);
  run("npm", ["test"]);
  run("npm", ["run", "-s", "build"]);
} catch {
  console.error("check:cli failed (if src/openapi.ts changed above: commit the regenerated cli/src/openapi.ts)");
  process.exit(1);
}
console.log("check:cli passed");
