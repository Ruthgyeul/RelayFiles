#!/usr/bin/env node
/**
 * Runs npm scripts at the same time and prints each one's output in one piece when it ends, so
 * the logs of parallel steps do not interleave. Exits 1 if any script failed, after all of them
 * have finished. Usage: node scripts/run-parallel.mjs <script> [<script> …] (npm run check:fast)
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";

const MS_PER_SECOND = 1000;

/** Runs one npm script with its output captured, resolving to its exit code and output. */
function runScript(name) {
  const started = performance.now();
  return new Promise((resolve) => {
    // FORCE_COLOR keeps the tools' colours although their output goes to a pipe.
    const child = spawn("npm", ["run", "-s", name], { env: { ...process.env, FORCE_COLOR: process.stdout.isTTY ? "1" : "0" } });
    const chunks = [];
    child.stdout.on("data", (chunk) => chunks.push(chunk));
    child.stderr.on("data", (chunk) => chunks.push(chunk));
    child.on("error", (error) => chunks.push(Buffer.from(`${error.message}\n`)));
    child.on("close", (code) => resolve({ name, ok: code === 0, output: Buffer.concat(chunks).toString(), seconds: (performance.now() - started) / MS_PER_SECOND }));
  });
}

/** Prints a finished script's output under a header naming the script, its result and its time. */
function report({ name, ok, output, seconds }) {
  const status = ok ? "passed" : "FAILED";
  process.stdout.write(`\n=== ${name} ${status} (${seconds.toFixed(1)}s) ===\n`);
  if (output.trim() !== "") process.stdout.write(output.endsWith("\n") ? output : `${output}\n`);
}

const names = process.argv.slice(2);
if (names.length === 0) {
  console.error("usage: node scripts/run-parallel.mjs <npm script> [<npm script> …]");
  process.exit(2);
}
// npm run -s hides npm's own "Missing script" error, so unknown names are refused here.
const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
const unknown = names.filter((name) => !(name in scripts));
if (unknown.length > 0) {
  console.error(`not in package.json: ${unknown.join(", ")}`);
  process.exit(2);
}

const results = await Promise.all(names.map((name) => runScript(name).then((result) => (report(result), result))));
const failed = results.filter((result) => !result.ok).map((result) => result.name);
if (failed.length > 0) {
  console.error(`\nfailed: ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`\nall passed: ${names.join(", ")}`);
