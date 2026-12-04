/**
 * Lists what this release still has to migrate (npm run migrate:pending): SQL migrations, data
 * migrations, storage layouts. Exits 0 when nothing is pending, 3 when something is, 1 when the
 * database cannot tell. deploy/scripts/release.sh skips the maintenance page only on 0.
 */
import { runScript } from "./lib/bootstrap.mjs";

const { pendingMigrationsNow } = await import("../src/server/services/migration-state.service");

/** Exit code for "something is pending" (1 stays "could not check"). */
const PENDING_EXIT = 3;

await runScript(async () => {
  const pending = await pendingMigrationsNow();
  for (const item of pending) console.log(item);
  if (pending.length === 0) console.log("Nothing to migrate.");
  return pending.length === 0 ? 0 : PENDING_EXIT;
});
