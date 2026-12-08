/**
 * Reads stored files again and compares them with the SHA-256 recorded at upload (the worker does
 * a slice of this every day, SCRUB_CRON). Damaged files are marked and listed, never changed.
 *   npm run storage:scrub                      one run within SCRUB.bytesPerRun / maxRunMinutes
 *   npm run storage:scrub -- --account <id>    one account
 *   npm run storage:scrub -- --all             every file due, without the per-run limits
 * Exits 1 when a damaged file was found.
 */
import { runScript } from "./lib/bootstrap.mjs";

const { runScrub } = await import("../src/server/services/scrub.service");
const { formatSize } = await import("../src/domain/format");

const args = process.argv.slice(2);
const accountAt = args.indexOf("--account");
const accountId = accountAt >= 0 ? args[accountAt + 1] : undefined;
if (accountAt >= 0 && !accountId) {
  console.error("usage: npm run storage:scrub -- [--account <id>] [--all]");
  process.exit(2);
}
const all = args.includes("--all");

await runScript(async () => {
  const report = await runScrub({ accountId, ...(all ? { bytesPerRun: Number.POSITIVE_INFINITY, maxRunMs: Number.POSITIVE_INFINITY } : {}) });
  for (const file of report.corrupt) console.log(`  damaged  ${file.name}  (node ${file.id}, account ${file.accountId})`);
  console.log(
    `storage:scrub: compared ${report.files} files (${formatSize(report.bytes)}), ${report.corrupt.length} damaged, ${report.unreadable} unreadable${report.complete ? "" : " (stopped at the per-run limit; run again or pass --all)"}.`,
  );
  return report.corrupt.length === 0 ? 0 : 1;
});
