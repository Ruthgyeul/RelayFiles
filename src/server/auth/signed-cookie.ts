import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import { COOKIES } from "@/config/policy";

/**
 * Signed cookie values: base64url JSON, a dot, and an HMAC-SHA256 of the payload. The signed
 * input names this format and the cookie's `purpose`, each ended by a NUL byte, so a value
 * signed for one cookie is never accepted by another and no purpose can be the prefix of a
 * payload.
 *
 * Cookies signed before purposes were separated (`<purpose><payload>`, the session cookie with
 * an empty purpose) stay valid while COOKIES.acceptLegacySignatures is on, so no device is
 * signed out; every cookie written now uses the separated form.
 */
const DOMAIN = "relayfiles-cookie-v2";
const sign = (payload: string, secret: string, purpose: string) => createHmac("sha256", secret).update(`${DOMAIN}\0${purpose}\0${payload}`).digest("base64url");
const signLegacy = (payload: string, secret: string, purpose: string) => createHmac("sha256", secret).update(`${purpose}${payload}`).digest("base64url");

const matches = (expected: string, given: Buffer) => {
  const buffer = Buffer.from(expected);
  return buffer.length === given.length && timingSafeEqual(buffer, given);
};

export function encodeSigned(value: unknown, secret: string, purpose: string): string {
  const payload = Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${payload}.${sign(payload, secret, purpose)}`;
}

/** The parsed value, or null when it is missing, signed with none of `secrets`, or malformed. */
export function decodeSigned<T>(raw: string | undefined, schema: z.ZodType<T>, secrets: readonly string[], purpose: string): T | null {
  if (!raw) return null;
  const [payload, signature, extra] = raw.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const given = Buffer.from(signature);
  const valid = secrets.some((secret) => matches(sign(payload, secret, purpose), given) || (COOKIES.acceptLegacySignatures && matches(signLegacy(payload, secret, purpose), given)));
  if (!valid) return null;
  try {
    const parsed = schema.safeParse(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
