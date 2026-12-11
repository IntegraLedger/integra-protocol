// The Solana search's listing of the buyer's signatures ends where the node lists no more, and where it ended short of the
// position at issue the next call lists it again (the Solana read's search; read-status rule 19). Two things made an act
// it would find unfound for good:
// - a listing that ended short, at a node whose ledger begins above the position, carried its newest signature, below
//   which no later call listed again, whichever node answered it: a node just restarted from a snapshot, behind a
//   load balancer, hid a paid sale from every later call;
// - a page shorter than the 1,000 asked ended the listing, through an endpoint whose pages hold fewer.
// The chain is constructed, one block at each slot; the payment is the recorded 2pNakib… of svm-devnet-payment.ts,
// placed at slot 1,850, its position at issue 1,000.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { chainOf, issuedAt, slotsFrom } from "./svm-chain.js";
import { F } from "./svm-devnet-replay.js";
import { PAYMENT, index, landing, refOf, wire } from "./svm-devnet-payment.js";

const query = { act: "payment" as const, finality: "finalized" as const };
const PAID = 1850n;
const landed = { ...landing.transactions[index]!, slot: PAID };
type Entry = { signature: string; slot: bigint; memo: string | null };
const signature = (n: number): string => {
  const b = new Uint8Array(64).fill(7);
  new DataView(b.buffer).setUint32(0, n + 1);
  return base58.encode(b);
};
const reference = () => refOf(wire, issuedAt(1000n));
const paid = (ref: SvmRef): Entry => ({ signature: PAYMENT.transaction, slot: PAID, memo: `[77] lcp:sha256:${ref.h}` });

/** A reader at a head of 10,032, final at 10,000, whose listing is `list` and whose blocks are `block`. */
const readerOf = (list: () => readonly Entry[], block: SvmReader["block"], page = 1000): SvmReader => ({
  network: F.network,
  transaction: async (s) => (s === PAYMENT.transaction ? landed : { notFound: true }),
  signatures: async (_a, p) => {
    const from = p.before === undefined ? 0 : list().findIndex((e) => e.signature === p.before) + 1;
    if (p.before !== undefined && from === 0) throw new Error("the node does not hold the signature asked below");
    return list().slice(from, from + Math.min(page, p.limit));
  },
  slot: async (commitment) => (commitment === "confirmed" ? 10_032n : 10_000n),
  block,
  firstAvailableBlock: async () => 0n,
  account: async () => {
    throw new Error("no nonce account in this ledger");
  },
});

async function across(ref: SvmRef, reader: (call: number) => SvmReader, most: number): Promise<SvmStatus[]> {
  const answers: SvmStatus[] = [];
  let search: SvmCursor | undefined;
  for (let i = 1; i <= most; i++) {
    const a = await svmStatus(ref, reader(i), search === undefined ? query : { ...query, search });
    answers.push(a);
    if (a.state === "settled" || a.state === "failed") break;
    if (a.state === "pending") search = a.search;
  }
  return answers;
}

describe("a listing that ended short of the position is listed again", () => {
  // The first call reaches a node restarted from a snapshot, its ledger beginning at slot 9,900; the calls after, a node
  // that holds the whole.
  it.each([
    ["the nodes hold the chain's blocks", (s: bigint) => s >= 900n],
    ["the nodes hold no block below 9,000", (s: bigint) => s >= 9000n],
  ] as const)("a node restarted from a snapshot answers the first call, and a whole one the next: settled at the second, %s", async (_name, held) => {
    const ref = await reference();
    const all = [{ signature: signature(0), slot: 9950n, memo: null }, paid(ref), { signature: signature(1), slot: 900n, memo: null }];
    const chain = chainOf(slotsFrom(900n, 10_100n), new Map([[PAID, [landed]]]));
    let blocks = 0;
    const block: SvmReader["block"] = async (s) => {
      blocks++;
      return held(s) ? chain(s) : { noBlock: true };
    };
    const answers = await across(ref, (call) => readerOf(() => (call === 1 ? all.filter((e) => e.slot >= 9900n) : all), block), 6);
    expect(answers.map((a) => a.state)).toEqual(["pending", "settled"]);
    expect(answers.at(-1)).toMatchObject({ transaction: PAYMENT.transaction, position: PAID });
    // The second call's listing finds it, with no walk: only the first call read blocks.
    expect(blocks).toBeLessThan(32);
  });

  it("an account of more signatures than one pass lists, none below the position: the listing is read to its end across calls, and each call that ends it walks on", async () => {
    const ref = await reference();
    // 10,500 signatures with no memo, all above the position, the payment never landed.
    const many = Array.from({ length: 10_500 }, (_, i): Entry => ({ signature: signature(i), slot: 9_999n - BigInt(Math.floor(i / 3)), memo: null }));
    const chain = chainOf(slotsFrom(900n, 10_100n));
    const answers = await across(ref, () => readerOf(() => many, chain), 6);
    const slots = answers.map((a) => (a as { search?: SvmCursor }).search?.walk?.next?.slot);
    // The first call's ten pages do not reach the listing's end; the second's do, and it walks; and so on.
    expect(slots.map((s) => s !== undefined)).toEqual([false, true, true, true, true, true]);
    const walked = [slots[1], slots[3], slots[5]].map((s) => BigInt(s!));
    expect(walked[0]! > walked[1]! && walked[1]! > walked[2]!).toBe(true);
  });
});

describe("a page shorter than the 1,000 asked ends no listing", () => {
  // An endpoint whose pages hold 100 signatures, and the payment the 151st.
  const listed = (ref: SvmRef): Entry[] => {
    const list = Array.from({ length: 400 }, (_, i): Entry => ({ signature: signature(i), slot: 2000n - BigInt(i), memo: null }));
    list[150] = paid(ref);
    return list;
  };
  it("a blockhash message: settled by the listing, with no walk", async () => {
    const ref = await reference();
    const none: SvmReader["block"] = async () => {
      throw new Error("no block is read");
    };
    expect((await across(ref, () => readerOf(() => listed(ref), none, 100), 4)).at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT.transaction });
  });

  it("a durable-nonce message, which has no walk: settled by the listing", async () => {
    const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-solana.json", import.meta.url), "utf8")) as { durableNonce: { nonceAccount: string; value: string } };
    const { blockhash: _blockhash, ...rest } = await reference();
    const ref: SvmRef = { ...rest, nonce: { account: V.durableNonce.nonceAccount, value: V.durableNonce.value } };
    const none: SvmReader["block"] = async () => {
      throw new Error("no block is read");
    };
    // The nonce account, gone: the nonce read spent.
    const reader: SvmReader = { ...readerOf(() => listed(ref), none, 100), account: async () => ({ slot: 10_000n, value: null }) };
    expect((await across(ref, () => reader, 4)).at(-1)).toMatchObject({ state: "settled", transaction: PAYMENT.transaction });
  });
});
