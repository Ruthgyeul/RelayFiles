import "server-only";
import { API } from "@/config/policy";
import { countInWindow, redis } from "../redis";

/**
 * Budgets of API token secret checks (argon2) in Redis: one per client network and one per
 * token id. Counted before the check, so parallel guesses cannot all pass before the limit;
 * counters live in Redis with TTLs, so a flush only resets them.
 */
const networkKey = (network: string) => `api:check:net:${network}`;
const tokenKey = (tokenId: string) => `api:check:token:${tokenId}`;

/** Counts a secret check of `tokenId` from `network`; false when either budget is spent (do not check). */
export async function beginSecretCheck(tokenId: string, network: string): Promise<boolean> {
  const fromNetwork = await countInWindow(networkKey(network), API.secretCheckWindowSec);
  if (fromNetwork > API.secretChecksPerNetwork) return false;
  return (await countInWindow(tokenKey(tokenId), API.secretCheckWindowSec)) <= API.secretChecksPerToken;
}

/** Gives back the check of a correct secret, so a token in use never spends its budgets. */
export async function refundSecretCheck(tokenId: string, network: string): Promise<void> {
  await redis().multi().decr(networkKey(network)).decr(tokenKey(tokenId)).exec();
}
