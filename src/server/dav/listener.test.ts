import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { DAV } from "@/config/policy";
import { davListener } from "./listener";
import { drainBody } from "./respond";

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

/** Starts a server with the listener around `handle`; returns its port. */
async function serve(handle: (request: Request) => Promise<Response>): Promise<number> {
  server = createServer(davListener(handle));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

/** Sends raw bytes and returns everything the server answered until it closed or went quiet. */
function raw(port: number, request: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1");
    let answer = "";
    socket.setTimeout(1_000, () => socket.end());
    socket.on("data", (chunk) => (answer += chunk.toString("latin1")));
    socket.on("end", () => resolve(answer));
    socket.on("close", () => resolve(answer));
    socket.on("error", reject);
    socket.write(request);
  });
}

describe("davListener", () => {
  it("builds the request from the path only, whatever the Host header holds", async () => {
    let seen = "";
    const port = await serve(async (request) => {
      seen = request.url;
      return new Response("ok");
    });
    const answer = await raw(port, "GET /dav/a%20b?x=1 HTTP/1.1\r\nHost: not a [host]\r\nConnection: close\r\n\r\n");
    expect(answer).toMatch(/^HTTP\/1\.1 200/);
    expect(seen).toBe("http://dav.invalid/dav/a%20b?x=1");
  });

  it("answers 400 to a request target that is not a URL and keeps serving", async () => {
    const port = await serve(async () => new Response("ok"));
    // Answered by the listener (its body), not refused earlier by the HTTP parser.
    expect(await raw(port, "GET http://[broken/dav/ HTTP/1.1\r\nHost: x\r\n\r\n")).toMatch(/^HTTP\/1\.1 400[\s\S]*Bad request/);
    expect(await raw(port, "GET /dav/ HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")).toMatch(/^HTTP\/1\.1 200/);
  });

  it("closes the connection instead of reading a body the answer did not need", async () => {
    const port = await serve(async () => new Response("Unauthorized", { status: 401 }));
    const answer = await raw(port, "PUT /dav/big.bin HTTP/1.1\r\nHost: x\r\nContent-Length: 1000000000\r\n\r\npartial");
    expect(answer).toMatch(/^HTTP\/1\.1 401/);
    expect(answer.toLowerCase()).toContain("connection: close");
  });

  it("keeps the connection open after a body that was read", async () => {
    const port = await serve(async (request) => {
      await request.text();
      return new Response("done", { status: 201 });
    });
    const answer = await raw(port, "PUT /dav/a.txt HTTP/1.1\r\nHost: x\r\nContent-Length: 5\r\n\r\nhello");
    expect(answer).toMatch(/^HTTP\/1\.1 201/);
    expect(answer.toLowerCase()).toContain("connection: keep-alive");
  });

  it("answers 413 to a PROPFIND whose body went past the limit", async () => {
    // The handler answers after the oversized body arrived, as a slow lookup would.
    const port = await serve(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return new Response("<multistatus/>", { status: 207 });
    });
    const body = "x".repeat(DAV.discardedBodyMaxBytes + 1);
    const answer = await raw(port, `PROPFIND /dav/ HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length + 10}\r\n\r\n${body}`);
    expect(answer).toMatch(/^HTTP\/1\.1 413/);
    expect(answer.toLowerCase()).toContain("connection: close");
  });

  it("answers a PROPFIND with a small body", async () => {
    const port = await serve(async () => new Response("<multistatus/>", { status: 207 }));
    const answer = await raw(port, "PROPFIND /dav/ HTTP/1.1\r\nHost: x\r\nContent-Length: 4\r\nConnection: close\r\n\r\n<a/>");
    expect(answer).toMatch(/^HTTP\/1\.1 207/);
  });

  it("answers 500 when the handler fails", async () => {
    const port = await serve(async () => {
      throw new Error("boom");
    });
    expect(await raw(port, "GET /dav/ HTTP/1.1\r\nHost: x\r\n\r\n")).toMatch(/^HTTP\/1\.1 500/);
  });
});

describe("drainBody", () => {
  const bodyOf = (bytes: number) => new Request("http://dav.invalid/dav/x", { method: "PROPPATCH", body: new Uint8Array(bytes) });

  it("reads a body up to the limit", async () => {
    await expect(drainBody(bodyOf(10), 10)).resolves.toBeUndefined();
    await expect(drainBody(new Request("http://dav.invalid/dav/x"))).resolves.toBeUndefined();
  });

  it("refuses a body past the limit with 413", async () => {
    await expect(drainBody(bodyOf(11), 10)).rejects.toMatchObject({ status: 413 });
    expect(DAV.discardedBodyMaxBytes).toBeGreaterThan(0);
  });
});
