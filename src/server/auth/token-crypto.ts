import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Account tokens are stored twice, neither in plain text (docs/security.md "인증"):
 * - `tokenLookup`: HMAC-SHA256 used to find the account at sign-in.
 * - `tokenEnc`: AES-256-GCM ciphertext so the owner can reveal the full token on the profile.
 *
 * Key rotation: values written with the previous key stay readable while `*_PREVIOUS` is set.
 * Ciphertext layout: [4-byte key id][12-byte IV][16-byte auth tag][ciphertext].
 *
 * The account id is the authenticated data (AAD) of each ciphertext, so a value copied to
 * another account's row does not decrypt there. Values written before that (no AAD) stay
 * readable and count as needing re-encryption: the next sign-in or `npm run keys:rotate`
 * rewrites them.
 */

const KEY_ID_BYTES = 4;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Authenticated data of an account's token ciphertext. */
const aadOf = (accountId: string) => Buffer.from(`relayfiles-account-token\0${accountId}`);

export interface TokenKeys {
  encKey: Buffer;
  hmacKey: string;
  previousEncKey?: Buffer;
  previousHmacKey?: string;
}

/** Short fingerprint identifying which key encrypted a value. */
function keyId(key: Buffer): Buffer {
  return createHash("sha256").update(key).digest().subarray(0, KEY_ID_BYTES);
}

/** Lookup hashes for the current key and (during rotation) the previous key. */
export function tokenLookups(token: string, keys: TokenKeys): string[] {
  const hash = (key: string) => createHmac("sha256", key).update(token).digest("hex");
  return keys.previousHmacKey ? [hash(keys.hmacKey), hash(keys.previousHmacKey)] : [hash(keys.hmacKey)];
}

export function encryptToken(token: string, keys: TokenKeys, accountId: string): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keys.encKey, iv);
  cipher.setAAD(aadOf(accountId));
  const body = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return Buffer.concat([keyId(keys.encKey), iv, cipher.getAuthTag(), body]);
}

function open(buffer: Buffer, key: Buffer, aad: Buffer | null): string {
  const iv = buffer.subarray(KEY_ID_BYTES, KEY_ID_BYTES + IV_BYTES);
  const tag = buffer.subarray(KEY_ID_BYTES + IV_BYTES, KEY_ID_BYTES + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  if (aad) decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(buffer.subarray(KEY_ID_BYTES + IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
}

/** The token and whether it was stored in the form without the account id. */
function decrypt(data: Uint8Array, keys: TokenKeys, accountId: string): { token: string; legacy: boolean } {
  const buffer = Buffer.from(data);
  const id = buffer.subarray(0, KEY_ID_BYTES);
  const key = [keys.encKey, keys.previousEncKey].find((candidate) => candidate && timingSafeEqual(keyId(candidate), id));
  if (!key) throw new Error("Token was encrypted with an unknown key.");
  try {
    return { token: open(buffer, key, aadOf(accountId)), legacy: false };
  } catch (error) {
    // Written before the account id was bound in; anything else (another account's value,
    // tampering) fails this as well.
    try {
      return { token: open(buffer, key, null), legacy: true };
    } catch {
      throw error;
    }
  }
}

export function decryptToken(data: Uint8Array, keys: TokenKeys, accountId: string): string {
  return decrypt(data, keys, accountId).token;
}

/** True when the value was encrypted with the previous key, or without the account id, and should be re-encrypted. */
export function needsReencryption(data: Uint8Array, keys: TokenKeys, accountId: string): boolean {
  if (!timingSafeEqual(Buffer.from(data).subarray(0, KEY_ID_BYTES), keyId(keys.encKey))) return true;
  try {
    return decrypt(data, keys, accountId).legacy;
  } catch {
    return true;
  }
}
