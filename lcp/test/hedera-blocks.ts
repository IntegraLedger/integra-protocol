// The Mirror Node's block members of a `HederaReader` for the tests of a read whose reference states no position at
// issue: the newest block a test states by its end, the mirror's latest consensus timestamp, and the walk's reads, which
// such a read never makes.
import type { HederaReader, MirrorBlock } from "../src/hedera.js";

/** A block's hash as a test that constructs its blocks gives each of them: `0x` and the hex of 48 bytes. */
export const CONSTRUCTED_HASH = `0x${"ab".repeat(48)}` as const;

/** The newest block, ending at `to`: the shape of `blocks[0]` of `GET /api/v1/blocks?order=desc&limit=1`. */
export function blockEndingAt(to: string, number = 1): MirrorBlock {
  return { number, count: 1, timestamp: { from: to, to }, hash: CONSTRUCTED_HASH };
}

/** The walk's members of a reader a read whose reference states no position never asks: each call rejects. */
export const NO_WALK: Pick<HederaReader, "blockEndingBy" | "blocks" | "transactionsIn"> = {
  blockEndingBy: async () => {
    throw new Error("a read whose reference states no position makes no walk");
  },
  blocks: async () => {
    throw new Error("a read whose reference states no position makes no walk");
  },
  transactionsIn: async () => {
    throw new Error("a read whose reference states no position makes no walk");
  },
};
