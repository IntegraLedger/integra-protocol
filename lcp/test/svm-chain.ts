// A constructed chain of Solana blocks for a test's reader, answering as `SvmReader.block` documents: each block names
// the block below it as its parent, by that block's slot and blockhash. The blockhashes are constructed, SHA-256 of the
// slot's decimal digits, where a test gives none; a slot that holds no block answers `{ noBlock: true }`, as a node
// answers a skipped slot. Each block holds the transactions a test places at its slot. Nothing here is recorded.
import { sha256 } from "@noble/hashes/sha2.js";
import { base58 } from "@scure/base";
import type { SvmBlock, SvmLanded, SvmReader } from "../src/internal/svm-read.js";

/** The constructed blockhash of the block at `slot`. */
export function blockhashAt(slot: bigint): string {
  return base58.encode(sha256(new TextEncoder().encode(slot.toString())));
}

/**
 * `getBlock` over a chain of one block at each slot of `slots`, ascending, each naming the one before as its parent,
 * the lowest naming the slot below it; `hashes` gives a block's blockhash where a test needs one, and `at` the
 * transactions of a slot's block, each given the block's slot.
 */
export function chainOf(
  slots: readonly bigint[],
  at: ReadonlyMap<bigint, readonly SvmLanded[]> = new Map(),
  hashes: ReadonlyMap<bigint, string> = new Map(),
): SvmReader["block"] {
  const sorted = [...slots].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = (s: bigint) => hashes.get(s) ?? blockhashAt(s);
  return async (slot) => {
    const i = sorted.indexOf(slot);
    if (i === -1) return { noBlock: true };
    const parent = i === 0 ? slot - 1n : sorted[i - 1]!;
    const block: SvmBlock = {
      slot,
      parent,
      previousBlockhash: hash(parent),
      blockhash: hash(slot),
      transactions: (at.get(slot) ?? []).map((t) => ({ ...t, slot })),
    };
    return block;
  };
}

/**
 * The position at issue a reference carries, as `reference` gives it from the option: the slot, and that slot's block's
 * blockhash, by default the constructed one (`blockhashAt`).
 */
export function issuedAt(slot: bigint, hash: string = blockhashAt(slot)): { readonly number: bigint; readonly hash: string } {
  return { number: slot, hash };
}

/** The slots `from` to `to`, both included. */
export function slotsFrom(from: bigint, to: bigint): bigint[] {
  const out: bigint[] = [];
  for (let s = from; s <= to; s++) out.push(s);
  return out;
}

/** A reader member for a test whose read never walks the chain's blocks, so every block read rejects. */
export const noBlocks: SvmReader["block"] = async () => {
  throw new Error("no block is read in this test");
};

/**
 * Status read again with the search position each answer gives, while the answer is `pending`, `search-incomplete`,
 * with the walk's pass in progress, as a caller does (read-status rule 19): the answers, in order.
 */
export async function untilWalked<A extends { state: string; reason?: string; search?: unknown }>(
  read: (search: unknown) => Promise<A>,
  first?: unknown,
  most = 64,
): Promise<A[]> {
  const answers: A[] = [];
  let search = first;
  for (let i = 0; i < most; i++) {
    const a = await read(search);
    answers.push(a);
    const walk = typeof a.search === "object" && a.search !== null && "walk" in a.search;
    if (!(a.state === "pending" && a.reason === "search-incomplete" && walk)) break;
    search = a.search;
  }
  return answers;
}
