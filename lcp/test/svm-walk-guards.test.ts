// Controls for three guards of the walk that no test failed without (the Solana read's walk). Each is read over Solana
// devnet's recorded blocks (fixtures/svm-walk-devnet.json) with the payment 2pNakib… of fixtures/svm-search-devnet.json,
// whose blockhash is block 531,155,835's, carrying H′, one hex digit of H changed, constructed, so that its message never
// landed; each edit below is constructed and named.
// - The link of a later descent: a pass after the first ends at the block that names the walk's `top` as its parent,
//   by its slot and blockhash; block 531,155,941's `previousBlockhash` changed by one character joins no chain the top is
//   on, and is `unparseable`, never a chain the walk never linked to.
// - The count across descents: passes ending at 531,155,980 (145 blocks above the blockhash's own) and then at
//   531,155,985 (150) leave the window open, `instrument-live`, never lapsed one block early.
// - Every transaction that writes the nonce account is examined: the durable-nonce message of
//   vectors/x402-exact-solana.json (`durableNonce`), which its authority signed, advanced the nonce account from the
//   value a reference holds, placed in block 531,155,852 (the memo's C9). The buyer did not sign it, so only the walk's
//   examination of the nonce account's writers meets it.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmBlock, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { RECORDED, blockOf, recordedAt, recordedBlock } from "./svm-devnet-blocks.js";
import { F, at, readerFor, unnamed } from "./svm-devnet-replay.js";
import { untilWalked } from "./svm-chain.js";

const PAYMENT = F.reads[0]!;
const POSITION = 531_155_834n;
const LANDING = 531_155_852n;

function recorded(slot: bigint): SvmBlock {
  const b = blockOf(RECORDED.get(slot)!);
  if ("noBlock" in b) throw new Error(`no block at ${slot}`);
  return b;
}
const landing = recorded(LANDING);
const wire = landing.transactions.find((t) => {
  const tx = decodeSvmTx(t.wire);
  return !("code" in tx) && keyString(tx.signatures[0]!) === PAYMENT.transaction;
})!.wire;
const memoAt = Buffer.from(wire).indexOf(Buffer.from("lcp:sha256:0x")) + 13;
const hPrime = Uint8Array.from(wire);
hPrime[memoAt] = hPrime[memoAt] === 0x37 ? 0x38 : 0x37;

/** The reference of the message under H′, stating the position at issue, the recorded block at the position. */
async function hRef(): Promise<SvmRef> {
  const tx = decodeSvmTx(hPrime);
  if ("code" in tx) throw new Error(tx.code);
  return { ...(await unnamed(tx, PAYMENT.payee)), position: recordedAt(POSITION) };
}
/** The recorded node at `head`, its blocks as `blocks` gives them. */
const node = (head: bigint, blocks: SvmReader["block"] = recordedBlock): SvmReader => ({ ...at(readerFor([]), head), block: blocks });
const query = { act: "payment" as const, finality: "finalized" as const };
const walked = (ref: SvmRef, reader: SvmReader, first?: unknown) =>
  untilWalked<SvmStatus>((search) => svmStatus(ref, reader, search === undefined ? query : { ...query, search: search as never }), first);
const positionOf = (a: SvmStatus | undefined): SvmCursor => {
  if (a?.state !== "pending" || a.search === undefined) throw new Error(`no position: ${JSON.stringify(a)}`);
  return a.search as SvmCursor;
};

describe("the walk's guards, each with a control that fails without it", () => {
  it("a later descent whose last block names the walk's top by its slot but not its blockhash: unparseable, never failed", async () => {
    const ref = await hRef();
    const first = positionOf((await walked(ref, node(531_155_940n))).at(-1));
    expect(first.top?.slot).toBe("531155940");
    const b = recorded(531_155_941n);
    const c = b.previousBlockhash[5] === "a" ? "b" : "a";
    const forked = { ...b, previousBlockhash: b.previousBlockhash.slice(0, 5) + c + b.previousBlockhash.slice(6) };
    const answers = await walked(ref, node(531_155_986n, async (s) => (s === 531_155_941n ? forked : recordedBlock(s))), first);
    expect(answers.at(-1)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(answers.some((a) => a.state === "failed")).toBe(false);
  });

  it("passes ending 145 and then 150 blocks above the blockhash's own block: the window open, instrument-live, never lapsed", async () => {
    const ref = await hRef();
    const first = positionOf((await walked(ref, node(531_155_980n))).at(-1));
    expect(first.base).toEqual({ slot: "531155835", above: 145 });
    const next = await svmStatus(ref, node(531_155_985n), { ...query, search: first });
    expect(next).toMatchObject({ state: "pending", reason: "instrument-live", search: { base: { slot: "531155835", above: 150 } } });
  });

  it("C9: a transaction the buyer did not sign that advanced the nonce from the value the reference holds, met only by the walk: its consumer, carried, pending, absence-unproven", async () => {
    const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-solana.json", import.meta.url), "utf8")) as {
      durableNonce: { nonceAccount: string; value: string; movedValue: string; reference: { wireBase64: string }[] };
    };
    const d = V.durableNonce;
    const nonceWire = new Uint8Array(Buffer.from(d.reference[0]!.wireBase64, "base64"));
    const nonceTx = decodeSvmTx(nonceWire);
    if ("code" in nonceTx) throw new Error(nonceTx.code);
    const consumer = keyString(nonceTx.signatures[0]!);
    expect(keyString(nonceTx.blockhash)).toBe(d.value);
    // Constructed: the reference holds the durable nonce of that account at that value, the message under H′.
    const { blockhash: _blockhash, ...rest } = await hRef();
    const ref: SvmRef = { ...rest, nonce: { account: d.nonceAccount, value: d.value } };
    expect(nonceTx.keys.map(keyString)).not.toContain(ref.payer);
    const placed = { wire: nonceWire, err: null, slot: LANDING, loaded: { writable: [], readonly: [] }, inner: [] };
    const inner = node(531_155_986n, async (s) => {
      if (s !== LANDING) return recordedBlock(s);
      return { ...landing, transactions: [...landing.transactions, placed] };
    });
    // The nonce account read advanced, at the head's slot; the consumer looked up again by its signature.
    const moved = new Uint8Array(80);
    moved.set([1, 0, 0, 0, 1, 0, 0, 0]);
    moved.set(base58.decode(d.movedValue), 40);
    const reader: SvmReader = {
      ...inner,
      account: async () => ({ slot: 531_155_986n, value: { owner: "11111111111111111111111111111111", data: moved } }),
      transaction: async (s, c) => (s === consumer ? placed : inner.transaction(s, c)),
    };
    const answers = await walked(ref, reader);
    const last = answers.at(-1)!;
    expect(last).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(positionOf(last).met).toContain(consumer);
  });
});
