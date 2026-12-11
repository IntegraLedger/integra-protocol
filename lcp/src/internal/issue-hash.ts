/**
 * The position at issue held to the ledger by its hash (read-status rules 4 and 19): the check a pairing's read makes,
 * once a search, before it relies on the position its reference states, and what the search's position carries of it
 * between calls. A read that cannot make the check proves nothing from the position.
 */
import { isObject } from "../fields.js";
import { blockHashIn, type AtIssue } from "./position.js";
import type { UnreadableReason } from "./read.js";

/**
 * What the check shows, as the read's facts and its search position take it:
 *
 * - the block the reader serves at the position's number has the hash the position states: `issued`, that position,
 *   which every search position the read then gives carries, so that no later call of the search reads the block again;
 * - it has another: `start` `mismatch` (`Facts.start`);
 * - the check established nothing: `ended`, its reason (`Facts.ended`): `history-gap` where the reader serves no block
 *   at that number, `unparseable` where what it answers is no hash of the ledger's, or the reason of its rejection;
 * - the reference states no position: `start` `none`.
 *
 * Wherever the position is not held, the read still looks for the act, and states no absence.
 */
export interface IssueHeld<H extends string = string> {
  readonly issued?: AtIssue<bigint, H>;
  readonly start?: "none" | "mismatch";
  readonly ended?: UnreadableReason;
}

/**
 * Holds `position`, the one the reference states, to the ledger of `network`, by the hash `blockHash` reads of the
 * block at its number: null where the reader serves none. Where the search position given, `search`, carries it in its
 * `issued`, an earlier call of the search held it, and the block is not read again: a block's hash at a final position
 * never changes, and a node that has since dropped the block from the history it keeps never sends the search back.
 * `rejected` reads the reason of a read of the block that rejects.
 */
export async function heldToLedger<H extends string>(
  position: AtIssue<bigint, H> | undefined,
  network: string,
  search: { readonly issued?: AtIssue<bigint> } | undefined,
  blockHash: (number: bigint) => Promise<unknown>,
  rejected: (e: unknown) => UnreadableReason,
): Promise<IssueHeld<H>> {
  if (position === undefined) return { start: "none" };
  const issued = { issued: { number: position.number, hash: position.hash } };
  if (search?.issued !== undefined) return issued;
  let served: unknown;
  try {
    served = await blockHash(position.number);
  } catch (e) {
    return { ended: rejected(e) };
  }
  if (served === null) return { ended: "history-gap" };
  const hash = blockHashIn(served, network);
  if (hash === undefined) return { ended: "unparseable" };
  return hash === position.hash ? issued : { start: "mismatch" };
}

/**
 * Whether the `issued` of a search position given is of a search from the position at issue the reference `ref` states:
 * absent, or that position itself, its number and its hash. A search position that carries another is of another search,
 * which says nothing of what this one read.
 */
export function issuedIs(search: unknown, ref: unknown): boolean {
  const issued = isObject(search) ? search["issued"] : undefined;
  if (issued === undefined) return true;
  const position = isObject(ref) ? ref["position"] : undefined;
  if (!isObject(issued) || !isObject(position)) return false;
  return issued["number"] === position["number"] && issued["hash"] === position["hash"];
}
