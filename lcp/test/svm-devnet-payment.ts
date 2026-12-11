// The payment 2pNakib… of fixtures/svm-search-devnet.json, which landed in block 531,155,852 of the blocks
// fixtures/svm-walk-devnet.json recorded, for the tests of the Solana read's walk over those blocks: its wire as the
// block holds it; H′, the same wire with one hex digit of its memo's H changed, constructed, so that its message never
// landed; the references of both; and the recorded node at heads a test moves. The payment's blockhash is block
// 531,155,835's, so its window's 151 blocks end at 531,155,986; the slots 531,155,988 to 531,155,991 are skipped.
import type { SvmBlock, SvmCursor, SvmReader, SvmRef, SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";

export const PAYMENT = F.reads[0]!;
/** The block whose blockhash is the payment's. */
export const BASE = 531_155_835n;
/** The position at issue: the block below it, which the recording names as its parent. */
export const POSITION = 531_155_834n;
/** The block the payment landed in. */
export const LANDING = 531_155_852n;
/** The window's last block. */
export const WINDOW_END = 531_155_986n;

/** The block at `slot`, as recorded. */
export function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}

export const landing = recorded(LANDING);
/** The payment's place among its block's transactions. */
export const index = landing.transactions.findIndex((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
});
export const wire = landing.transactions[index]!.wire;
/** Constructed: the payment's memo with H's first hex digit changed (H′), so that its message never landed. */
export const hPrime = (() => {
  const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
  const w = Uint8Array.from(wire);
  w[memoAt] = w[memoAt] === 0x37 ? 0x38 : 0x37;
  return w;
})();

/** The reference of a wire, stating `position` as its position at issue: by default the recorded block at POSITION. */
export async function refOf(w: Uint8Array, position: SvmRef["position"] = recordedAt(POSITION)): Promise<SvmRef> {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  return { ...(await unnamed(tx, PAYMENT.payee)), ...(position === undefined ? {} : { position }) };
}

/** The slots `getSlot` names at each commitment, which a test moves as a chain's head moves. */
export interface Heads {
  confirmed: bigint;
  finalized: bigint;
}

/**
 * The recorded node at `heads`, its blocks as `blocks` gives them: each `getBlock` slot asked is kept in `asked`, and the
 * listing holds what is at or below the confirmed head, less each signature `omitted`.
 */
export function nodeAt(
  heads: Heads,
  asked: bigint[] = [],
  blocks: SvmReader["block"] = recordedBlock,
  omitted: readonly string[] = [],
): SvmReader {
  const inner = at(readerFor([]), RECORDED_HEAD);
  return {
    ...inner,
    slot: async (commitment) => heads[commitment],
    signatures: async (address, page) =>
      (await inner.signatures(address, page)).filter((e) => e.slot <= heads.confirmed && !omitted.includes(e.signature)),
    block: async (slot) => {
      asked.push(slot);
      return blocks(slot);
    },
  };
}
/** The last block recorded. */
const RECORDED_HEAD = 531_155_992n;

/** A `pending` answer's search position. */
export function positionIn(a: SvmStatus | undefined): SvmCursor {
  if (a?.state !== "pending" || a.search === undefined) throw new Error(`no position: ${a?.state}`);
  return a.search;
}
