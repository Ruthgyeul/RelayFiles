import { createCipheriv, createHash, createHmac, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decodeSessionCookie, encodeSessionCookie } from "./session-cookie";
import { encodeSigned } from "./signed-cookie";
import { decryptToken, encryptToken, needsReencryption, tokenLookups } from "./token-crypto";

const keys = { encKey: randomBytes(32), hmacKey: "h".repeat(32) };
const TOKEN = "AbCdEfGhJkLmNpQrStUvWxYz23456789abcdefgh";
const ACCOUNT = "acct0000000000000000000001";

/** A ciphertext as written before the account id was its authenticated data. */
function legacyCiphertext(token: string, key: Buffer): Buffer {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([createHash("sha256").update(key).digest().subarray(0, 4), iv, cipher.getAuthTag(), body]);
}

describe("token crypto", () => {
  it("round-trips tokens and never stores them in plain text", () => {
    const enc = encryptToken(TOKEN, keys, ACCOUNT);
    expect(enc.toString("utf8")).not.toContain(TOKEN);
    expect(decryptToken(enc, keys, ACCOUNT)).toBe(TOKEN);
  });

  it("uses a fresh IV each time", () => {
    expect(encryptToken(TOKEN, keys, ACCOUNT).equals(encryptToken(TOKEN, keys, ACCOUNT))).toBe(false);
  });

  it("detects tampering", () => {
    const enc = encryptToken(TOKEN, keys, ACCOUNT);
    enc[enc.length - 1]! ^= 1;
    expect(() => decryptToken(enc, keys, ACCOUNT)).toThrow();
  });

  it("keeps values readable during key rotation", () => {
    const old = encryptToken(TOKEN, keys, ACCOUNT);
    const rotated = { encKey: randomBytes(32), hmacKey: "n".repeat(32), previousEncKey: keys.encKey, previousHmacKey: keys.hmacKey };
    expect(decryptToken(old, rotated, ACCOUNT)).toBe(TOKEN);
    expect(needsReencryption(old, rotated, ACCOUNT)).toBe(true);
    expect(needsReencryption(encryptToken(TOKEN, rotated, ACCOUNT), rotated, ACCOUNT)).toBe(false);
    expect(tokenLookups(TOKEN, rotated)).toEqual([tokenLookups(TOKEN, { ...rotated, previousHmacKey: undefined })[0], tokenLookups(TOKEN, keys)[0]]);
    expect(() => decryptToken(old, { encKey: randomBytes(32), hmacKey: "x".repeat(32) }, ACCOUNT)).toThrow(/unknown key/);
  });

  it("binds the value to its account", () => {
    const enc = encryptToken(TOKEN, keys, ACCOUNT);
    expect(() => decryptToken(enc, keys, "acct0000000000000000000002")).toThrow();
    expect(needsReencryption(enc, keys, ACCOUNT)).toBe(false);
  });

  it("reads values stored before the account was bound in, and asks to rewrite them", () => {
    const old = legacyCiphertext(TOKEN, keys.encKey);
    expect(decryptToken(old, keys, ACCOUNT)).toBe(TOKEN);
    expect(needsReencryption(old, keys, ACCOUNT)).toBe(true);
  });

  it("produces deterministic lookups", () => {
    expect(tokenLookups(TOKEN, keys)).toEqual(tokenLookups(TOKEN, keys));
    expect(tokenLookups(TOKEN, keys)[0]).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("session cookie", () => {
  const secret = "c".repeat(32);
  const ids = ["s".repeat(32), "t".repeat(32)];

  it("round-trips session ids and the active session", () => {
    const raw = encodeSessionCookie({ sessionIds: ids, activeSessionId: ids[0]! }, secret);
    expect(decodeSessionCookie(raw, [secret])).toEqual({ sessionIds: ids, activeSessionId: ids[0] });
  });

  it("defaults the active session to the newest one", () => {
    const raw = encodeSessionCookie({ sessionIds: ids, activeSessionId: "not-in-list" }, secret);
    expect(decodeSessionCookie(raw, [secret]).activeSessionId).toBe(ids[1]);
  });

  it("rejects tampered, foreign or malformed cookies", () => {
    const raw = encodeSessionCookie({ sessionIds: ids, activeSessionId: null }, secret);
    const [payload, sig] = raw.split(".");
    const forged = Buffer.from(JSON.stringify({ v: 1, s: ["x".repeat(32)], a: null })).toString("base64url");
    const empty = { sessionIds: [], activeSessionId: null };
    expect(decodeSessionCookie(`${forged}.${sig}`, [secret])).toEqual(empty);
    expect(decodeSessionCookie(raw, ["d".repeat(32)])).toEqual(empty);
    expect(decodeSessionCookie(`${payload}`, [secret])).toEqual(empty);
    expect(decodeSessionCookie(undefined, [secret])).toEqual(empty);
  });

  it("accepts cookies signed with the previous secret during rotation", () => {
    const raw = encodeSessionCookie({ sessionIds: ids, activeSessionId: null }, secret);
    expect(decodeSessionCookie(raw, ["n".repeat(32), secret]).sessionIds).toEqual(ids);
  });

  it("does not take a value signed for another cookie", () => {
    const share = encodeSigned({ v: 1, s: ids, a: null }, secret, "share:");
    expect(decodeSessionCookie(share, [secret]).sessionIds).toEqual([]);
  });

  it("still accepts cookies signed before purposes were separated", () => {
    const payload = Buffer.from(JSON.stringify({ v: 1, s: ids, a: null })).toString("base64url");
    const legacy = `${payload}.${createHmac("sha256", secret).update(payload).digest("base64url")}`;
    expect(decodeSessionCookie(legacy, [secret]).sessionIds).toEqual(ids);
    // Newly written cookies use the separated form.
    expect(encodeSessionCookie({ sessionIds: ids, activeSessionId: null }, secret)).not.toBe(legacy);
  });

  it("keeps at most 10 sessions, dropping the oldest", () => {
    const many = Array.from({ length: 12 }, (_, i) => `${i}`.padStart(32, "s"));
    const decoded = decodeSessionCookie(encodeSessionCookie({ sessionIds: many, activeSessionId: null }, secret), [secret]);
    expect(decoded.sessionIds).toEqual(many.slice(2));
  });
});
