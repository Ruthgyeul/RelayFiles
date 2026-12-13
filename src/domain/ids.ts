/**
 * Identifier formats from the design.
 * Generation uses Web Crypto (available in browsers and Node) with rejection sampling,
 * so every character is uniformly distributed (the prototype's modulo had a small bias).
 */

/** Lowercase base32 without look-alike characters (no i, l, o, 0, 1). */
export const ID_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
/** Mixed-case token alphabet without look-alikes. */
const TOKEN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
/** Upper-case invite code alphabet. */
const INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const ID_LENGTH = { account: 12, node: 12, link: 16, legacyLink: 10, token: 40, session: 32, anonSuffix: 6, inviteGroup: 4, apiToken: 43, apiTokenId: 12, fileRequest: 16, legacyFileRequest: 12, deletedItem: 12, fileVersion: 16, savedSearch: 12, collection: 12 } as const;

/**
 * Personal API tokens are `rfp_<token id>_<43 random characters>`: the prefix tells them apart
 * from account tokens (and lets secret scanners find them), the id finds the row to check.
 */
const API_TOKEN_PREFIX = "rfp_";

type RandomSource = (bytes: Uint8Array) => Uint8Array;
const webRandom: RandomSource = (bytes) => crypto.getRandomValues(bytes);

/** Random string of `length` characters drawn uniformly from `alphabet`. */
export function randomString(length: number, alphabet: string, random: RandomSource = webRandom): string {
  if (alphabet.length < 2 || alphabet.length > 256) throw new RangeError("alphabet must have 2–256 characters");
  const limit = 256 - (256 % alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const byte of random(new Uint8Array(length * 2))) {
      if (byte < limit) out += alphabet[byte % alphabet.length];
      if (out.length === length) break;
    }
  }
  return out;
}

const pattern = (length: number, alphabet: string) => new RegExp(`^[${alphabet}]{${length}}$`);

export const ID_PATTERN = {
  account: pattern(ID_LENGTH.account, ID_ALPHABET),
  node: pattern(ID_LENGTH.node, ID_ALPHABET),
  /**
   * Share links: 16 characters (about 79 bits) since links of every item could be guessed at
   * scale with 10 (about 50 bits). Links made before keep their 10 characters and keep
   * working: a link id never changes (docs/architecture.md).
   */
  link: new RegExp(`^(?:[${ID_ALPHABET}]{${ID_LENGTH.link}}|[${ID_ALPHABET}]{${ID_LENGTH.legacyLink}})$`),
  token: pattern(ID_LENGTH.token, TOKEN_ALPHABET),
  session: pattern(ID_LENGTH.session, ID_ALPHABET),
  apiToken: new RegExp(`^${API_TOKEN_PREFIX}([${ID_ALPHABET}]{${ID_LENGTH.apiTokenId}})_[${TOKEN_ALPHABET}]{${ID_LENGTH.apiToken}}$`),
  apiTokenId: pattern(ID_LENGTH.apiTokenId, ID_ALPHABET),
  /**
   * Upload links (`/r/<id>`): 16 characters like share links, since anyone who guesses one can
   * upload into the owner's folder. Links made before keep their 12 characters and keep working.
   */
  fileRequest: new RegExp(`^(?:[${ID_ALPHABET}]{${ID_LENGTH.fileRequest}}|[${ID_ALPHABET}]{${ID_LENGTH.legacyFileRequest}})$`),
  deletedItem: pattern(ID_LENGTH.deletedItem, ID_ALPHABET),
  fileVersion: pattern(ID_LENGTH.fileVersion, ID_ALPHABET),
  savedSearch: pattern(ID_LENGTH.savedSearch, ID_ALPHABET),
  /** Same shape as node ids: a collection is the top "folder" of its share page (`?f=`, zip `?folder=`). */
  collection: pattern(ID_LENGTH.collection, ID_ALPHABET),
  anonName: new RegExp(`^anon-[${ID_ALPHABET}]{${ID_LENGTH.anonSuffix}}$`),
  invite: new RegExp(`^[${INVITE_ALPHABET}]{4}-[${INVITE_ALPHABET}]{4}$`),
  /** Request ids (x-request-id) are UUIDs; anything else a client sends is replaced. */
  requestId: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
} as const;

/** The incoming request id when it is a UUID (logs and error pages must not echo arbitrary text), else null. */
export const validRequestId = (value: string | null): string | null => (value !== null && ID_PATTERN.requestId.test(value) ? value : null);

export const newAccountId = () => randomString(ID_LENGTH.account, ID_ALPHABET);
export const newNodeId = () => randomString(ID_LENGTH.node, ID_ALPHABET);
export const newLinkId = () => randomString(ID_LENGTH.link, ID_ALPHABET);
export const newAccountToken = () => randomString(ID_LENGTH.token, TOKEN_ALPHABET);
export const newSessionId = () => randomString(ID_LENGTH.session, ID_ALPHABET);
export const newAnonName = () => `anon-${randomString(ID_LENGTH.anonSuffix, ID_ALPHABET)}`;
export const newApiToken = (id: string) => `${API_TOKEN_PREFIX}${id}_${randomString(ID_LENGTH.apiToken, TOKEN_ALPHABET)}`;
export const newApiTokenId = () => randomString(ID_LENGTH.apiTokenId, ID_ALPHABET);
export const newFileRequestId = () => randomString(ID_LENGTH.fileRequest, ID_ALPHABET);
export const newDeletedItemId = () => randomString(ID_LENGTH.deletedItem, ID_ALPHABET);
/** 16 characters: never equal to a 12-character node id in the shared `system/<dir>/<accountId>/` folders. */
export const newFileVersionId = () => randomString(ID_LENGTH.fileVersion, ID_ALPHABET);
export const newSavedSearchId = () => randomString(ID_LENGTH.savedSearch, ID_ALPHABET);
export const newCollectionId = () => randomString(ID_LENGTH.collection, ID_ALPHABET);
export const newInviteCode = () => `${randomString(ID_LENGTH.inviteGroup, INVITE_ALPHABET)}-${randomString(ID_LENGTH.inviteGroup, INVITE_ALPHABET)}`;

export const isAccountId = (value: string) => ID_PATTERN.account.test(value);
