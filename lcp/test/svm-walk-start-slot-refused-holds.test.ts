// A descent's first slot, a root `getSlot` names at `finalized`, answered with no block in the call that named it, holds
// the call (the Solana read's walk; read-status rule 19). Over Solana devnet's recorded blocks
// (fixtures/svm-walk-devnet.json), with the payment 2pNakib… of fixtures/svm-search-devnet.json carrying H′, one hex digit
// of H changed, constructed, so that its message never landed. A node serves `getBlock` at `finalized` only up to the
// slot its transaction-status service has written, which it raises behind its root, so the root it names can be refused
// once, a race the next call passes. The read answered `unreadable`, `history-gap`, at that call.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const HEAD = 531_155_986n;

function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}
const landing = recorded(531_155_852n);
const wire = landing.transactions.find((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
})!.wire;
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;

/** The reference of the message under H′, stating the position at issue, the recorded block at 531,155,834. */
async function hRef(): Promise<SvmRef> {
  const tx = decodeSvmTx(hPrime);
  if ("code" in tx) throw new Error(tx.code);
  return { ...(await unnamed(tx, PAYMENT.payee)), position: recordedAt(531_155_834n) };
}
/** The recorded node at the head, refusing the head's block `refusals` times, as a node whose status writer is behind. */
function node(refusals: number): SvmReader {
  let left = refusals;
  return {
    ...at(readerFor([]), HEAD),
    block: async (slot) => {
      if (slot === HEAD && left > 0) {
        left--;
        return { noBlock: true };
      }
      return recordedBlock(slot);
    },
  };
}
const query = { act: "payment" as const, finality: "finalized" as const };

describe("a root getSlot named, answered with no block in the call that named it, holds the call", () => {
  it("refused once: the call holds, pending, search-incomplete, its position naming the slot, and the next call reads it and the walk goes on to failed, instrument-unused", async () => {
    const ref = await hRef();
    const reader = node(1);
    const first = await svmStatus(ref, reader, query);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { walk: { next: { slot: HEAD.toString() }, read: 0 } } });
    expect((first as { search?: SvmCursor }).search?.walk?.next?.blockhash).toBeUndefined();
    const rest = await untilWalked<SvmStatus>((search) => svmStatus(ref, reader, { ...query, search: search as never }), (first as { search?: unknown }).search);
    expect(rest.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: HEAD, foreign: [] });
  });

  it("refused again at the position the next call begins from: history-gap, at that call", async () => {
    const ref = await hRef();
    const reader = node(2);
    const first = await svmStatus(ref, reader, query);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(await svmStatus(ref, reader, { ...query, search: (first as { search?: SvmCursor }).search! })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
  });
});
