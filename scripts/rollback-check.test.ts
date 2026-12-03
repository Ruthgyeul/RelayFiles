import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * rollback_check in deploy/scripts/lib.sh, against a throwaway git checkout: one commit is the
 * release to roll back to, the files added after it are the newer release's.
 */
const LIB = join(dirname(fileURLToPath(import.meta.url)), "../deploy/scripts/lib.sh");
let root = "";

function write(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function git(...args: string[]) {
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", ...args], { cwd: root, stdio: "pipe" });
}

/** Runs SCRIPT in bash after sourcing the copied lib.sh; db_query answers from APPLIED and LAYOUT. */
function bash(script: string, env: Record<string, string> = {}) {
  const prelude = `source deploy/scripts/lib.sh
db_query() { case "$1" in *_prisma_migrations*) printf '%s\\n' "$APPLIED" ;; *) echo "$LAYOUT" ;; esac; }
`;
  const result = spawnSync("bash", ["-c", prelude + script], { cwd: root, encoding: "utf8", env: { ...process.env, ENV_FILE: join(root, ".env"), APPLIED: "", LAYOUT: "1", ROLLBACK_FORCE: "0", ...env } });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "rollback-check-"));
  mkdirSync(join(root, "deploy/scripts"), { recursive: true });
  copyFileSync(LIB, join(root, "deploy/scripts/lib.sh"));
  write(".env", "");
  write("prisma/migrations/20260101000000_init/migration.sql", 'CREATE TABLE "Node" ("id" TEXT);\n');
  write("src/config/policy/storage.ts", "export const STORAGE = {\n  layoutVersion: 1,\n};\n");
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "release");
  // The newer release in the working tree: one expand and one contract migration.
  write("prisma/migrations/20260201000000_add_column/migration.sql", 'ALTER TABLE "Node" ADD COLUMN "tag" TEXT;\n');
  write("prisma/migrations/20260301000000_drop_column/migration.sql", '-- relayfiles: contract the old name column is unused since v1.5\nALTER TABLE "Node" DROP COLUMN "name";\n');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("rollback_blockers", () => {
  it("has nothing against migrations the release knows or newer expand steps", () => {
    const applied = "20260101000000_init\n20260201000000_add_column";
    expect(bash(`rollback_blockers HEAD "$APPLIED" 1`, { APPLIED: applied }).stdout).toBe("");
  });

  it("names a newer contract migration", () => {
    const applied = "20260101000000_init\n20260301000000_drop_column";
    expect(bash(`rollback_blockers HEAD "$APPLIED" 1`, { APPLIED: applied }).stdout).toMatch(/^migration 20260301000000_drop_column is a contract step/);
  });

  it("names an applied migration this checkout does not have", () => {
    const applied = "20260101000000_init\n20261201000000_from_the_future";
    expect(bash(`rollback_blockers HEAD "$APPLIED" 1`, { APPLIED: applied }).stdout).toMatch(/20261201000000_from_the_future is applied but not in this checkout/);
  });

  it("names a storage layout newer than the release knows", () => {
    expect(bash(`rollback_blockers HEAD "20260101000000_init" 2`).stdout).toMatch(/layout 2, the release at \w+ knows layout 1/);
  });
});

describe("rollback_check", () => {
  const tag = () => execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

  it("passes a release the database still fits", () => {
    expect(bash(`rollback_check ${tag()} db_query`, { APPLIED: "20260101000000_init" }).status).toBe(0);
  });

  it("refuses a release behind a contract migration, unless forced", () => {
    const env = { APPLIED: "20260101000000_init\n20260301000000_drop_column" };
    const refused = bash(`rollback_check ${tag()} db_query`, env);
    expect(refused.status).toBe(1);
    expect(refused.stderr).toMatch(/cannot safely run on this database/);
    expect(bash(`rollback_check sha-${tag()} db_query`, { ...env, ROLLBACK_FORCE: "1" }).status).toBe(0);
  });

  it("refuses a tag this checkout has no commit for", () => {
    expect(bash(`rollback_check v9.9.9 db_query`).stderr).toMatch(/no commit for v9\.9\.9/);
  });
});
