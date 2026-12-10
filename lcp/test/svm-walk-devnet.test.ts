// The walk of the chain's blocks over Solana devnet's recorded blocks (fixtures/svm-walk-devnet.json): the payment
// 2pNakib… of fixtures/svm-search-devnet.json, a version-0 message whose blockhash is block 531,155,835's, landed in block
// 531,155,852; the 151 blocks after 531,155,835 end at 531,155,986; the slots 531,155,988 to 531,155,991 are skipped, block
// 531,155,992 naming 531,155,987 as its parent. Each control below is one edit of that real data, named as constructed:
// the payment's memo with one hex digit of H changed (H′), so that the message presented, under H′, never landed; a block
// answered with no block, or with a parent's blockhash changed by one character; a transaction answered with no meta;
// the message's blockhash replaced by bytes no block has; a reader that rejects calls or whose finalized slot lags. The
// reader is the recorded node read at an earlier head (`at`), its listing holding only what is at or below that head.
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const BASE = 531_155_835n;
const POSITION = 531_155_834n;
const LANDING = 531_155_852n;

/** The block at `slot`, as recorded. */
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

/** The wire with `from` replaced by `to` where it occurs once. */
function edited(w: Uint8Array, from: Uint8Array, to: Uint8Array): Uint8Array {
  const at = Buffer.from(w).indexOf(Buffer.from(from));
  if (at === -1 || Buffer.from(w).indexOf(Buffer.from(from), at + 1) !== -1) throw new Error("the bytes do not occur once");
  const out = Uint8Array.from(w);
  out.set(to, at);
  return out;
}
/** Constructed: the payment's memo with H's first hex digit changed (H′), so its digest differs. */
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;

/** The reference of a wire, stating the position at issue `at` (POSITION, by default), the recorded block at that slot. */
async function refOf(w: Uint8Array, at: bigint = POSITION): Promise<SvmRef> {
  const tx = decodeSvmTx(w);
  if ("code" in tx) throw new Error(tx.code);
  return { ...(await unnamed(tx, PAYMENT.payee)), position: recordedAt(at) };
}

/** The recorded node at `head`, its blocks as `blocks` gives them, keeping each `getBlock` slot asked in `asked`. */
function node(head: bigint, asked: bigint[], blocks: (slot: bigint) => Promise<SvmBlock | { noBlock: true }> = recordedBlock): SvmReader {
  return { ...at(readerFor([]), head), block: async (slot) => (asked.push(slot), blocks(slot)) };
}

type Query = Parameters<typeof svmStatus>[2];
const query: Query = { act: "payment", finality: "finalized" };
const walked = (ref: SvmRef, reader: SvmReader, q: Query = query, most = 64) =>
  untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? q : { ...q, search: search as never }), undefined, most);
const last = <T>(a: T[]): T => a[a.length - 1]!;
const between = (from: bigint, to: bigint) => [...RECORDED.keys()].filter((s) => s >= from && s <= to && !("error" in RECORDED.get(s)!));

describe("the walk over devnet's recorded blocks", () => {
  it("the recording: block 531,155,835 holds the payment's blockhash, the 151st block after it is 531,155,986, and the payment landed in 531,155,852", async () => {
    const tx = decodeSvmTx(wire);
    if ("code" in tx) throw new Error(tx.code);
    expect(keyString(tx.blockhash)).toBe(recorded(BASE).blockhash);
    expect(between(BASE + 1n, 531_155_986n)).toHaveLength(151);
    expect(landing.transactions[index]!.err).toBeNull();
  });

  it("C1 (constructed, H′): no act carries H′ and the message is in none of the 151 blocks: failed, instrument-unused, every block from the head down to the first above the position read once", async () => {
    const asked: bigint[] = [];
    const answers = await walked(await refOf(hPrime), node(531_155_986n, asked));
    expect(answers.slice(0, -1).every((a) => a.state === "pending" && a.reason === "search-incomplete")).toBe(true);
    // The walk read whole to the head, 531,155,986, its top, to which the answer's absence is proven (read-status rule 25).
    expect(last(answers)).toEqual({ state: "failed", reason: "instrument-unused", finality: "finalized", through: 531_155_986n, foreign: [] });
    expect(asked).toEqual(between(BASE, 531_155_986n).reverse());
  });

  it("C2 (constructed, H′): at a head of 531,155,985, 150 blocks after the blockhash's, the window is open: instrument-live once a pass that began in its call reads the head, never failed one block early", async () => {
    const ref = await refOf(hPrime);
    const reader = node(531_155_985n, []);
    const answers = await walked(ref, reader);
    // The first pass spans calls, so its last call did not read the head: search-incomplete.
    expect(last(answers)).toMatchObject({ state: "pending", reason: "search-incomplete" });
    const carried = last(answers);
    if (carried.state !== "pending" || carried.search === undefined) throw new Error("the first pass gives no position");
    const next = await svmStatus(ref, reader, { ...query, search: carried.search });
    expect(next).toMatchObject({ state: "pending", reason: "instrument-live", search: { base: { slot: "531155835", above: 150 } } });
    expect([...answers, next].some((a) => a.state === "failed")).toBe(false);
  });

  it("C3 (constructed): the payment the listing leaves out is found in its block, and moved to 531,155,986, the window's last block, it still lands: settled, never lapsed", async () => {
    const ref = await refOf(wire);
    const leaving = (inner: SvmReader): SvmReader => ({
      ...inner,
      signatures: async (a, p) => (await inner.signatures(a, p)).filter((e) => e.signature !== PAYMENT.transaction),
    });
    const inPlace = last(await walked(ref, leaving(node(531_155_986n, []))));
    expect(inPlace).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: LANDING, presented: "yes" });
    const moved = async (slot: bigint) => {
      const b = recorded(slot);
      if (slot === LANDING) return { ...b, transactions: b.transactions.filter((_, i) => i !== index) };
      if (slot === 531_155_986n) return { ...b, transactions: [...b.transactions, { ...landing.transactions[index]!, slot }] };
      return b;
    };
    const late = last(await walked(ref, leaving(node(531_155_986n, [], moved))));
    expect(late).toMatchObject({ state: "settled", transaction: PAYMENT.transaction, position: 531_155_986n, presented: "yes" });
  });

  it("C4 (constructed): a node that answers no block at 531,155,987, which block 531,155,992 names: history-gap, never a skip; the skipped slots 988 to 991, which no block names, are never asked", async () => {
    const asked: bigint[] = [];
    const answers = await walked(await refOf(hPrime), node(531_155_992n, asked, async (s) => (s === 531_155_987n ? { noBlock: true } : recordedBlock(s))));
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(last(answers)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(asked.filter((s) => s >= 531_155_988n && s <= 531_155_991n)).toEqual([]);
  });

  it("C5 (constructed): block 531,155,992's previousBlockhash changed by one character, so block 531,155,987 is not the block it names: unparseable", async () => {
    const b = recorded(531_155_992n);
    const c = b.previousBlockhash[5] === "a" ? "b" : "a";
    const changed = { ...b, previousBlockhash: b.previousBlockhash.slice(0, 5) + c + b.previousBlockhash.slice(6) };
    const answers = await walked(await refOf(hPrime), node(531_155_992n, [], async (s) => (s === 531_155_992n ? changed : recordedBlock(s))));
    expect(last(answers)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("C6 (constructed): a transaction the buyer did not sign answered with no meta is not read; the payment answered so is named, and holds absence", async () => {
    const ref = await refOf(hPrime);
    const without = (i: number) => async (s: bigint) => {
      const b = recorded(s);
      return s === LANDING ? { ...b, transactions: b.transactions.map((t, j) => (j === i ? { ...t, err: undefined } : t)) } : b;
    };
    const other = index === 0 ? 1 : 0;
    expect(last(await walked(ref, node(531_155_986n, [], without(other))))).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(last(await walked(ref, node(531_155_986n, [], without(index))))).toMatchObject({
      state: "pending",
      reason: "search-incomplete",
      undecoded: [PAYMENT.transaction],
    });
  });

  it("C7 (constructed, H′): the position 531,155,840, above the blockhash's block: the walk reads on below the first block above it, to the block that names the blockhash, and no further: failed, instrument-unused", async () => {
    const asked: bigint[] = [];
    const answers = await walked(await refOf(hPrime, 531_155_840n), node(531_155_986n, asked));
    expect(last(answers)).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(asked).toContain(531_155_836n);
    expect(asked).not.toContain(BASE);
  });

  it("C8 (constructed, H′): the message's blockhash replaced by bytes no block has: the window is never placed, its 150 ancestors below the first block above the position read: not-found, never failed", async () => {
    const tx = decodeSvmTx(hPrime);
    if ("code" in tx) throw new Error(tx.code);
    const asked: bigint[] = [];
    const answers = await walked(await refOf(edited(hPrime, tx.blockhash, new Uint8Array(32).fill(0x5a)), 531_155_985n), node(531_155_992n, asked));
    expect(last(answers)).toMatchObject({ state: "pending", reason: "not-found" });
    expect(answers.some((a) => a.state === "failed")).toBe(false);
    expect(asked).toContain(531_155_836n);
    expect(asked).not.toContain(BASE);
  });

  it("C10 (constructed): a reader that rejects every second block read still finishes, each call moving the walk on; one that always rejects block 531,155,900: transport, at the call that begins there", async () => {
    const ref = await refOf(hPrime);
    let n = 0;
    const flaky = node(531_155_986n, [], async (s) => {
      if (n++ % 2 === 1) throw new Error("rate limited");
      return recordedBlock(s);
    });
    expect(last(await walked(ref, flaky, query, 400))).toMatchObject({ state: "failed", reason: "instrument-unused" });
    const stuck = node(531_155_986n, [], async (s) => {
      if (s === 531_155_900n) throw new Error("rate limited");
      return recordedBlock(s);
    });
    expect(last(await walked(ref, stuck))).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
  });

  it("C11 (constructed, H′): a node whose finalized slot stays below the confirmed slot the pass began at holds the pass, never failed; once it reaches it, the walk goes on to failed", async () => {
    const ref = await refOf(hPrime);
    let finalized = 531_155_970n;
    const lagging: SvmReader = {
      ...node(531_155_986n, []),
      slot: async (commitment) => (commitment === "finalized" ? finalized : 531_155_986n),
    };
    const held = await walked(ref, lagging);
    expect(held.some((a) => a.state === "failed")).toBe(false);
    expect(last(held)).toMatchObject({ state: "pending", reason: "search-incomplete", search: { walk: { until: "531155986" }, top: { slot: "531155970" } } });
    finalized = 531_155_986n;
    const h = last(held);
    if (h.state !== "pending" || h.search === undefined) throw new Error("the held pass gives no position");
    const on = await walked(ref, lagging, { ...query, search: h.search });
    expect(last(on)).toMatchObject({ state: "failed", reason: "instrument-unused" });
  });
});
