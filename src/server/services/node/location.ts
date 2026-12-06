import "server-only";
import { STORAGE } from "@/config/policy";
import { segmentsBelowRoot } from "@/domain/tree";
import { db, type DbClient } from "../../db/client";
import { ApiError } from "../../http/api-error";
import { ancestorChain, CHAIN_CHANGING, lockAncestorChain, lockNodesForChange, type AncestorRow } from "../../repositories/node-tree.repo";
import type { StorageLocation } from "../../storage/driver";

/** 409 message when locks could not be taken because the items kept moving (or two changes crossed). */
export const ITEMS_CHANGING_MESSAGE = "These items are changing. Try again.";

/** Storage location of a node: its folder names below the account root. */
export async function locationOf(accountId: string, nodeId: string): Promise<StorageLocation> {
  return { accountId, segments: segmentsBelowRoot(await ancestorChain(db(), nodeId)) };
}

/**
 * The storage location of a node inside a transaction, with the node and its folders locked
 * (FOR SHARE) until it ends: nothing on the path can be renamed, moved or deleted meanwhile, so
 * the location stays right for a disk operation in the same transaction (an upload linking to
 * an existing file with the same content). Null when the node is gone.
 */
export async function lockedLocationOf(tx: DbClient, accountId: string, nodeId: string): Promise<StorageLocation | null> {
  const chain = await lockedChainOf(tx, nodeId);
  return chain ? { accountId, segments: segmentsBelowRoot(chain) } : null;
}

/**
 * The chain of a node (account root first) locked as {@link lockedLocationOf} locks it, or null
 * when the node is gone. 409 when it kept moving: the node is still there, so a caller must not
 * take it for deleted (an upload would discard what it received).
 */
export async function lockedChainOf(tx: DbClient, nodeId: string): Promise<AncestorRow[] | null> {
  const chain = await lockAncestorChain(tx, nodeId, STORAGE.subtreeLockAttempts);
  if (chain === CHAIN_CHANGING) throw new ApiError("CONFLICT", ITEMS_CHANGING_MESSAGE);
  return chain;
}

/**
 * Storage locations of nodes about to be renamed, moved or deleted (or folders about to get a new
 * item), read inside the transaction with their folders locked FOR SHARE and the nodes FOR UPDATE
 * (nothing on their paths can change until it ends). Nodes gone are missing; 409 when they kept moving.
 */
export async function lockedLocationsForChange(tx: DbClient, accountId: string, nodeIds: readonly string[]): Promise<Map<string, StorageLocation>> {
  const chains = await lockedChainsForChange(tx, nodeIds);
  return new Map([...chains].map(([id, chain]) => [id, { accountId, segments: segmentsBelowRoot(chain) }]));
}

/** The chains (account root first) of nodes locked as {@link lockedLocationsForChange} locks them. */
export async function lockedChainsForChange(tx: DbClient, nodeIds: readonly string[]): Promise<Map<string, AncestorRow[]>> {
  const chains = await lockNodesForChange(tx, nodeIds, STORAGE.subtreeLockAttempts);
  if (!chains) throw new ApiError("CONFLICT", ITEMS_CHANGING_MESSAGE);
  return chains;
}
