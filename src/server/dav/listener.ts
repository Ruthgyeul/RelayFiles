import "server-only";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline, Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { DAV } from "@/config/policy";
import { logger } from "../logger";

/** Request methods without a body (the rest are streamed through). */
const NO_BODY = new Set(["GET", "HEAD", "OPTIONS", "PROPFIND"]);

/**
 * Origin the request URL is built on. Only the path is used, so the client's Host header (which
 * may hold anything) never goes into a URL that could fail to parse.
 */
const LOCAL_ORIGIN = "http://dav.invalid";

/**
 * Reads a body nobody needs (PROPFIND: every answer has the same set of properties) up to the
 * discard limit; past it, reading stops and the answer closes the connection. Returns whether
 * the body went past the limit so far.
 */
function discardBody(incoming: IncomingMessage): () => boolean {
  let seen = 0;
  let overflowed = false;
  const onData = (chunk: Buffer) => {
    seen += chunk.length;
    if (seen <= DAV.discardedBodyMaxBytes) return;
    overflowed = true;
    incoming.off("data", onData);
    incoming.pause();
  };
  incoming.on("data", onData);
  return () => overflowed;
}

const NOT_TOO_LARGE = () => false;

/**
 * The Fetch API request for a Node request (throws on a request target that is not a URL), and
 * whether a body the listener reads itself (PROPFIND) went past its limit.
 */
function toRequest(incoming: IncomingMessage): { request: Request; tooLarge: () => boolean } {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (typeof value === "string") headers.set(name, value);
    else if (Array.isArray(value)) headers.set(name, value.join(", "));
  }
  const method = incoming.method ?? "GET";
  const url = new URL(incoming.url ?? "/", LOCAL_ORIGIN);
  const tooLarge = method === "PROPFIND" ? discardBody(incoming) : NOT_TOO_LARGE;
  const request = new Request(new URL(`${url.pathname}${url.search}`, LOCAL_ORIGIN), {
    method,
    headers,
    body: NO_BODY.has(method) ? undefined : (Readable.toWeb(incoming) as ReadableStream),
    duplex: "half",
  } as RequestInit);
  return { request, tooLarge };
}

/** Response headers, closing the connection when the request body was not read to its end. */
function responseHeaders(incoming: IncomingMessage, response: Response): Record<string, string> {
  const headers = Object.fromEntries(response.headers);
  // Node would otherwise read the rest of the body to reuse the connection: an unauthenticated
  // client could keep it busy with an endless one.
  if (!incoming.complete) headers.connection = "close";
  return headers;
}

/**
 * The `node:http` request listener of the WebDAV server (scripts/dav-server.mts): turns each
 * request into a Fetch API one for `handle` and streams the answer back. A request that cannot
 * be turned into one gets 400; nothing a client sends can end the process.
 */
export function davListener(handle: (request: Request) => Promise<Response>) {
  return (incoming: IncomingMessage, outgoing: ServerResponse): void => {
    let request: Request;
    let tooLarge: () => boolean;
    try {
      ({ request, tooLarge } = toRequest(incoming));
    } catch (error) {
      logger.warn("dav request refused", { error });
      outgoing.writeHead(400, { "content-type": "text/plain; charset=utf-8", connection: "close" });
      outgoing.end("Bad request");
      return;
    }
    const method = request.method;
    handle(request)
      .then(async (response) => {
        // The answer was made without the body; one past the limit is refused like drainBody does.
        if (tooLarge()) {
          await response.body?.cancel();
          outgoing.writeHead(413, { "content-type": "text/plain; charset=utf-8", connection: "close" });
          outgoing.end("This request body is too large.");
          return;
        }
        outgoing.writeHead(response.status, responseHeaders(incoming, response));
        if (!response.body || method === "HEAD") outgoing.end();
        // pipeline, not pipe: a client that goes away mid-download closes the file, and a read
        // error ends this response instead of the whole DAV server (no error listener with pipe).
        else
          pipeline(Readable.fromWeb(response.body as NodeReadableStream), outgoing, (error) => {
            if (error && error.code !== "ERR_STREAM_PREMATURE_CLOSE") logger.warn("dav response stopped", { error });
          });
      })
      .catch((error: unknown) => {
        logger.error("dav response failed", { error });
        if (!outgoing.headersSent) outgoing.writeHead(500, { connection: "close" });
        outgoing.end();
      });
  };
}
