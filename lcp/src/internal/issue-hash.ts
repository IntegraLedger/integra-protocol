/**
 * The position at issue held to the ledger by its hash (read-status rules 4 and 19): the check a pairing's read makes,
 * once a search, before an answer rests on the position its reference states. A read that cannot make the check proves
 * nothing from the position.
 */
import { blockHashIn, type AtIssue } from "./position.js";
import type { UnreadableReason } from "./read.js";

/**
 * What the check shows, as the read's facts take it:
 *
 * - the block the reader serves at the position's number has the hash the position states: `held`, which a search
 *   position the read then gives carries, so that no later call of the search reads the block again;
 * - it has another: `start` `mismatch` (`Facts.start`);
 * - the check established nothing: `ended`, its reason (`Facts.ended`): `history-gap` where the reader serves no block
 *   at that number, `unparseable` where what it answers is no hash of the ledger's, or the reason of its rejection;
 * - the reference states no position: `start` `none`.
 *
 * Wherever the position is not held, the read still looks for the act, and states no absence.
 */
export interface IssueHeld {
  readonly held?: true;
  readonly start?: "none" | "mismatch";
  readonly ended?: UnreadableReason;
}

/**
 * Holds `position`, the one the reference states, to the ledger of `network`, by the hash `blockHash` reads of the
 * block at its number: null where the reader serves none. Where `held`, an earlier call of the search held it, as the
 * search position given states, and the block is not read again: a block's hash at a final position never changes, and
 * a node that has since dropped the block from the history it keeps never sends the search back. `rejected` reads the
 * reason of a read of the block that rejects.
 */
export async function heldToLedger(
  position: AtIssue<bigint> | undefined,
  network: string,
  held: boolean,
  blockHash: (number: bigint) => Promise<unknown>,
  rejected: (e: unknown) => UnreadableReason,
): Promise<IssueHeld> {
  if (position === undefined) return { start: "none" };
  if (held) return { held };
  let served: unknown;
  try {
    served = await blockHash(position.number);
  } catch (e) {
    return { ended: rejected(e) };
  }
  if (served === null) return { ended: "history-gap" };
  const hash = blockHashIn(served, network);
  if (hash === undefined) return { ended: "unparseable" };
  return hash === position.hash ? { held: true } : { start: "mismatch" };
}
