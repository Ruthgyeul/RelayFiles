/**
 * WebDAV server (separate from the web app, which cannot answer PROPFIND): npm run dav
 * Serves the account of a personal API token under DAV.prefix (/dav): reads with files:read,
 * changes with files:write.
 * Nginx forwards /dav/ here (DAV_HOST:DAV_PORT); it is never exposed on its own.
 * Stops on SIGINT/SIGTERM after the requests in progress.
 */
process.env.LOG_SERVICE ||= "dav";
await import("./lib/bootstrap.mjs");

const { createServer } = await import("node:http");
const { DAV } = await import("../src/config/policy");
const { getAppEnv } = await import("../src/config/env");
const { davHandler } = await import("../src/server/dav/handler");
const { davListener } = await import("../src/server/dav/listener");
const { logger } = await import("../src/server/logger");
const { db } = await import("../src/server/db/client");
const { closeQueues } = await import("../src/server/jobs/queue");
const { closeRedis } = await import("../src/server/redis");

// No limit on a whole request (Node's default of 5 minutes would cut off a large PUT); a
// connection that stays silent is closed instead.
const server = createServer({ requestTimeout: 0, headersTimeout: DAV.headersTimeoutMs }, davListener(davHandler));
server.setTimeout(DAV.idleTimeoutMs);

const { DAV_HOST, DAV_PORT } = getAppEnv();
server.listen(DAV_PORT, DAV_HOST, () => logger.info("dav started", { host: DAV_HOST, port: DAV_PORT }));

function stop(signal: string) {
  logger.info("dav stopping", { signal });
  server.close(() => {
    void Promise.allSettled([db().$disconnect(), closeQueues()]).finally(() => {
      closeRedis();
      process.exit(0);
    });
  });
}
process.on("SIGINT", () => stop("SIGINT"));
process.on("SIGTERM", () => stop("SIGTERM"));
