// An item the search cannot decode never holds the walk (read-status rule 19: it "never holds the search's position",
// and "an act found anywhere in the range answers as found"). Over Solana devnet's recorded blocks
// (fixtures/svm-walk-devnet.json): the payment 2pNakib… of fixtures/svm-search-devnet.json, landed in block
// 531,155,852, which the listing leaves out; and in block 531,155,980, constructed, a transaction the payer signed that
// the node answers with no `meta`, which the walk names as an item it could not decode. The walk ran only where no such
// item stood, so once the position carried it the walk never ran again: its position never moved, and the payment
// below it was never found.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const POSITION = 531_155_834n;
const LANDING = 531_155_852n;
const ODD = 531_155_980n;

function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}
const landing = recorded(LANDING);
const index = landing.transactions.findIndex((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
});
const wire = landing.transactions[index]!.wire;
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
/** Constructed: the payment's memo with H's first hex digit changed (H′), so that its message never landed. */
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;
/** Constructed: H′'s message with its first signature and recent blockhash changed, the payer's own transaction. */
const odd = (() => {
  const tx = decodeSvmTx(hPrime);
  if ("code" in tx) throw new Error(tx.code);
  const out = Uint8Array.from(hPrime);
  out[64] = 7;
  out[Buffer.from(out).indexOf(Buffer.from(tx.blockhash)) + 31] = 7;
  return out;
})();
const oddName = (() => {
  const tx = decodeSvmTx(odd);
  if ("code" in tx) throw new Error(tx.code);
  return keyString(tx.signatures[0]!);
})();

/** The reference of a wire, stating the position at issue, the recorded block at the position. */
async function refOf(w: Uint8Array): Promise<SvmRef> {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  return { ...(await unnamed(tx, PAYMENT.payee)), position: recordedAt(POSITION) };
}
/** The recorded node at head 531,155,986, block 980 holding the payer's transaction answered with no `meta`, its listing leaving the payment out. */
const reader: SvmReader = (() => {
  const inner = at(readerFor([]), 531_155_986n);
  return {
    ...inner,
    signatures: async (a, p) => (await inner.signatures(a, p)).filter((e) => e.signature !== PAYMENT.transaction),
    block: async (slot) => {
      if (slot !== ODD) return recordedBlock(slot);
      const b = recorded(slot);
      return { ...b, transactions: [...b.transactions, { ...landing.transactions[index]!, wire: odd, err: undefined, slot }] };
    },
  };
})();
const query = { act: "payment" as const, finality: "finalized" as const };
const walked = (ref: SvmRef) =>
  untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }), undefined, 24);

describe("an item the walk cannot decode never holds the walk", () => {
  it("the walk runs on past the item it named, and finds the payment the listing leaves out: settled", async () => {
    const answers = await walked(await refOf(wire));
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [oddName] });
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: LANDING, presented: "yes" });
  });

  it("with no act to find, the walk is read whole and the item still holds the answer of absence, naming it: never failed", async () => {
    const answers = await walked(await refOf(hPrime));
    const last = answers.at(-1)!;
    expect(last).toMatchObject({ state: "pending", reason: "search-incomplete", undecoded: [oddName] });
    const position = (last as { search?: SvmCursor }).search;
    expect(position?.walk).toBeUndefined();
    expect(position?.top?.slot).toBe("531155986");
    expect(answers.some((a) => a.state === "failed")).toBe(false);
  });
});
