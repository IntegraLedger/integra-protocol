// The read takes every search position it writes, however many transactions met it carries (the Solana read's search;
// read-status rules 5 and 19). Over Solana devnet's recorded blocks (fixtures/svm-walk-devnet.json): the payment 2pNakib…
// of fixtures/svm-search-devnet.json with one hex digit of H changed (H′, constructed), so that its message never
// landed, and 51 failed retries by the payer, constructed, each that message with its first signature and its recent
// blockhash changed, so each is its own transaction and message, one in each of the blocks 531,155,900 to 531,155,950.
// The read wrote a position carrying all 51 in `met`, then refused it, `unreadable`, `unparseable`, at every later call:
// it capped `met` at 50.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const POSITION = 531_155_834n;

function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}
const landing = recorded(531_155_852n);
const index = landing.transactions.findIndex((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
});
const wire = landing.transactions[index]!.wire;
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;

/** A copy of `w` whose first signature and recent blockhash end in byte `n`, so its id and its digest differ. */
function variant(w: Uint8Array, n: number): Uint8Array {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  const out = Uint8Array.from(w);
  out[64] = n;
  const bh = Buffer.from(out).indexOf(Buffer.from(tx.blockhash));
  out[bh + 31] = n;
  return out;
}

describe("the read takes every position it writes, however many transactions met it carries", () => {
  it("51 failed retries by the payer carrying H′ in the walked blocks: each call's position is taken, and the walk ends failed, instrument-unused", async () => {
    const tx = decodeSvmTx(hPrime);
    if ("code" in tx) throw new Error(tx.code);
    const ref: SvmRef = { ...(await unnamed(tx, PAYMENT.payee)), position: recordedAt(POSITION) };
    const failure = { InstructionError: [2, "Custom"] };
    const retries = new Map<bigint, Uint8Array>();
    for (let i = 0; i < 51; i++) retries.set(531_155_900n + BigInt(i), variant(hPrime, i + 1));
    const bySignature = new Map<string, { slot: bigint; wire: Uint8Array }>();
    for (const [slot, w] of retries) {
      const t = decodeSvmTx(w);
      if ("code" in t) throw new Error(t.code);
      bySignature.set(keyString(t.signatures[0]!), { slot, wire: w });
    }
    const inner: SvmReader = { ...at(readerFor([]), 531_155_986n), block: recordedBlock };
    const reader: SvmReader = {
      ...inner,
      block: async (slot) => {
        const b = recorded(slot);
        const w = retries.get(slot);
        return w === undefined ? b : { ...b, transactions: [...b.transactions, { ...landing.transactions[index]!, wire: w, err: failure, slot }] };
      },
      transaction: async (signature, commitment) => {
        const r = bySignature.get(signature);
        return r === undefined ? inner.transaction(signature, commitment) : { ...landing.transactions[index]!, wire: r.wire, err: failure, slot: r.slot };
      },
    };
    const query = { act: "payment" as const, finality: "finalized" as const };
    const answers = await untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }));
    const carried = answers.map((a) => ((a as { search?: SvmCursor }).search?.met ?? []).length);
    expect(Math.max(...carried)).toBe(51);
    expect(answers.filter((a) => a.state === "unreadable")).toEqual([]);
    expect(answers.at(-1)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 531_155_986n, foreign: [] });
  });
});
