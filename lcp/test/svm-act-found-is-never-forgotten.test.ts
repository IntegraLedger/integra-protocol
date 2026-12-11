// An act an earlier call found, or a candidate its listing named, above the final head is read again by every later call,
// and no later call states an absence below the highest slot an earlier one reached (the Solana read's handle, `above`
// and `reached`; read-status rules 5, 19 and 25). An endpoint balances a read's calls over nodes that differ: node A is
// ahead, node B behind it. A call through A found the payer's retry at `confirmed`, `pending`, `below-mark`, and its
// answer carried nothing, so the calls after, through B, which holds no block the retry is in, answered `failed` for a
// sale the read had named as paid.
//
// The chain is constructed, one block at each slot, the position at issue and the presented message's blockhash the
// block at 1,000's, so that its window's 151 blocks end at 1,151; the messages are those of svm-devnet-payment.ts: H′,
// which never landed, and the payer's retry, H′'s message with its first signature and its blockhash changed, at 1,200.
import { readFileSync } from "node:fs";
import { base58 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { svmStatus, type SvmCursor, type SvmReader, type SvmRef, type SvmStatus } from "../src/svm.js";
import { decodeSvmTx, keyString } from "../src/internal/svm.js";
import { chainOf, issuedAt, slotsFrom } from "./svm-chain.js";
import { F } from "./svm-devnet-replay.js";
import { hPrime, index, landing, refOf } from "./svm-devnet-payment.js";

const query = { act: "payment" as const, finality: "finalized" as const };
const decodedOf = (wire: Uint8Array) => {
  const tx = decodeSvmTx(wire);
  if ("code" in tx) throw new Error(tx.code);
  return tx;
};
const retryWire = Uint8Array.from(hPrime);
retryWire[64] = 7;
retryWire[Buffer.from(retryWire).indexOf(Buffer.from(decodedOf(hPrime).blockhash)) + 31] = 7;
const RETRY = keyString(decodedOf(retryWire).signatures[0]!);
const RETRY_SLOT = 1200n;
const landedAs = (wire: Uint8Array, slot: bigint) => ({ ...landing.transactions[index]!, wire, slot });

type Entry = { signature: string; slot: bigint; memo: string | null };
/**
 * A node: its heads, the buyer's signatures its index lists, down from `listsTo` where it lists past its confirmed slot,
 * whether it holds the retry's status, with the error it landed with where it failed, and its blocks.
 */
interface Node {
  confirmed: bigint;
  finalized: bigint;
  list: readonly Entry[];
  listsTo?: bigint;
  holdsRetry: boolean;
  retryError?: unknown;
  block: SvmReader["block"];
}

/** The reference of H′'s message, its blockhash and its position at issue the block at 1,000's. */
async function reference(): Promise<{ ref: SvmRef; hash: string }> {
  const ref = await refOf(hPrime, issuedAt(1000n));
  const hash = ref.blockhash!;
  return { ref: { ...ref, position: issuedAt(1000n, hash) }, hash };
}
const signature = (n: number): string => base58.encode(new Uint8Array(64).fill(n));
/** A transaction of the buyer's with no memo, below the position. */
const OLD: Entry = { signature: signature(8), slot: 900n, memo: null };
const retryEntry = (ref: SvmRef): Entry => ({ signature: RETRY, slot: RETRY_SLOT, memo: `[77] lcp:sha256:${ref.h}` });

/**
 * A reader each of whose calls the node `to` names answers: its listing is what its index holds at or below its
 * confirmed slot, a page asked below a signature it does not hold listed from its start.
 */
const readerOf = (to: () => Node): SvmReader => ({
  network: F.network,
  transaction: async (s, commitment) =>
    s === RETRY && to().holdsRetry && (commitment === "confirmed" || RETRY_SLOT <= to().finalized) ? { ...landedAs(retryWire, RETRY_SLOT), err: to().retryError ?? null } : { notFound: true },
  signatures: async (_a, page) => {
    const list = to().list.filter((e) => e.slot <= (to().listsTo ?? to().confirmed));
    return list.slice(page.before === undefined ? 0 : list.findIndex((e) => e.signature === page.before) + 1);
  },
  slot: async (commitment) => to()[commitment],
  block: async (slot) => to().block(slot),
  firstAvailableBlock: async () => 0n,
  // The nonce account, gone: a durable nonce read spent, at the node's finalized slot.
  account: async () => ({ slot: to().finalized, value: null }),
});

/** The read called again with the position the last pending answer gave, `nodes` naming the node of each call, the last of them every call after. */
async function across(ref: SvmRef, nodes: readonly Node[], most = 14): Promise<SvmStatus[]> {
  const answers: SvmStatus[] = [];
  let search: SvmCursor | undefined;
  for (let i = 0; i < most; i++) {
    const reader = readerOf(() => nodes[Math.min(i, nodes.length - 1)]!);
    const a = await svmStatus(ref, reader, search === undefined ? query : { ...query, search });
    answers.push(a);
    if (a.state === "settled" || a.state === "failed") break;
    if (a.state === "pending") search = a.search;
  }
  return answers;
}

/** Node A, ahead, which lists the retry; node B, behind the retry; and node Z, long past it, whose chain dropped its block. */
async function nodes() {
  const { ref, hash } = await reference();
  const chain = (top: bigint, retried = false) =>
    chainOf(slotsFrom(990n, top), retried ? new Map([[RETRY_SLOT, [landedAs(retryWire, RETRY_SLOT)]]]) : new Map(), new Map([[1000n, hash]]));
  const A: Node = { confirmed: 1210n, finalized: 1178n, list: [retryEntry(ref), OLD], holdsRetry: true, block: chain(1178n) };
  const B: Node = { confirmed: 1180n, finalized: 1180n, list: [OLD], holdsRetry: false, block: chain(1180n) };
  const Z: Node = { confirmed: 1300n, finalized: 1300n, list: [OLD], holdsRetry: false, block: chain(1300n) };
  const ahead: Node = { confirmed: 1300n, finalized: 1300n, list: [OLD], holdsRetry: false, block: chain(1300n, true) };
  const early: Node = { confirmed: 1190n, finalized: 1170n, list: [OLD], holdsRetry: false, block: chain(1170n) };
  return { ref, A, B, Z, ahead, early };
}

const failed = (answers: readonly SvmStatus[]) => answers.filter((a) => a.state === "failed" || a.state === "unreadable");

describe("an act an earlier call found above the final head", () => {
  it("found by the first call, through a node ahead: the calls after, through a node behind it, never answer failed, their position carrying the act and the highest slot reached", async () => {
    const { ref, A, B } = await nodes();
    const answers = await across(ref, [A, B]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY, search: { above: [{ signature: RETRY, slot: "1200" }], reached: "1210" } });
    expect(failed(answers)).toEqual([]);
    // The window is read and shown closed, and the end lies past what the first call reached.
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { end: "1210", above: [{ signature: RETRY, slot: "1200" }] } });
  });

  it("the same, its block finalized by a node past it whose listing leaves it out: settled, met by the walk", async () => {
    const { ref, A, B, ahead } = await nodes();
    const answers = await across(ref, [A, B, B, ahead]);
    expect(answers.at(-1)).toMatchObject({ state: "settled", transaction: RETRY, position: RETRY_SLOT, presented: "no" });
  });

  it("the same, its block dropped from the finalized chain: failed, through the highest slot reached, once the walk has read past it", async () => {
    const { ref, A, B, Z } = await nodes();
    const answers = await across(ref, [A, B, B, Z]);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect((answers.at(-1) as { through: bigint }).through).toBeGreaterThanOrEqual(1210n);
    expect(answers.filter((a) => a.state === "unreadable")).toEqual([]);
  });

  it("found by a call while the walk runs, through a node behind it after, and dropped from the chain: pending, then failed, never unreadable, history-gap, for ever", async () => {
    const { ref, A, B, Z, early } = await nodes();
    const held = await across(ref, [early, A, B]);
    expect(held[1]).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY });
    expect(failed(held)).toEqual([]);
    const answers = await across(ref, [early, A, Z]);
    expect(answers.at(-1)).toMatchObject({ state: "failed", reason: "instrument-unused" });
    expect(answers.filter((a) => a.state === "unreadable")).toEqual([]);
  });

  it("found once the search's end is fixed, below it: the end is raised to its slot, and the calls after never answer failed below it", async () => {
    const { ref, A, B } = await nodes();
    // Through B alone the end is fixed at 1,185, its confirmed slot, not yet final; then A names the retry, above it.
    const lagging: Node = { ...B, confirmed: 1185n };
    const fixed = await across(ref, [lagging], 8);
    const end = fixed.at(-1) as Extract<SvmStatus, { state: "pending" }>;
    expect(end).toMatchObject({ state: "pending", search: { end: "1185" } });
    const met = await svmStatus(ref, readerOf(() => A), { ...query, search: end.search! });
    expect(met).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY, search: { end: "1200" } });
    const after = await svmStatus(ref, readerOf(() => ({ ...B, confirmed: 1190n, finalized: 1190n })), { ...query, search: (met as typeof end).search! });
    expect(after).toMatchObject({ state: "pending", reason: "search-incomplete" });
  });

  it("the payer's failed retry found once the search's end is fixed, above it: no act, so the end stays, and a payer's transactions never move it", async () => {
    const { ref, A, B } = await nodes();
    const fixed = await across(ref, [{ ...B, confirmed: 1185n }], 8);
    const end = fixed.at(-1) as Extract<SvmStatus, { state: "pending" }>;
    const met = await svmStatus(ref, readerOf(() => ({ ...A, retryError: { InstructionError: [2, "Custom"] } })), { ...query, search: end.search! });
    expect(met).toMatchObject({ state: "pending", search: { end: "1185", above: [{ signature: RETRY, slot: "1200" }] } });
  });

  it("found above the head its own call read, as a load-balanced endpoint's nodes answer: the highest slot reached is the act's", async () => {
    const { ref, A, B } = await nodes();
    const answers = await across(ref, [{ ...A, confirmed: 1190n, listsTo: 1210n }, B]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "below-mark", search: { reached: "1200" } });
    expect(answers.at(-1)).toMatchObject({ state: "pending", reason: "search-incomplete", search: { end: "1200" } });
    // The same where the position at issue is above that head, and the act is the transaction the reference names.
    const named: SvmRef = { ...ref, transaction: RETRY, position: issuedAt(1195n) };
    expect(await svmStatus(named, readerOf(() => ({ ...A, confirmed: 1190n })), query)).toMatchObject({ state: "pending", reason: "below-mark", search: { reached: "1200" } });
  });

  it("dropped from the chain, the message's window still open: carried no more once the walk has read past its slot", async () => {
    const { ref, hash } = await reference();
    const { A } = await nodes();
    // The message's blockhash the block at 1,180's, so its window ends at 1,331.
    const open = chainOf(slotsFrom(990n, 1300n), new Map(), new Map([[1180n, hash]]));
    const moved: SvmRef = { ...ref, position: issuedAt(1000n) };
    const Z: Node = { confirmed: 1300n, finalized: 1300n, list: [OLD], holdsRetry: false, block: open };
    const answers = await across(moved, [{ ...A, block: open }, Z], 14);
    expect(answers[1]).toMatchObject({ search: { above: [{ signature: RETRY, slot: "1200" }] } });
    const last = answers.at(-1) as Extract<SvmStatus, { state: "pending" }>;
    expect(last).toMatchObject({ state: "pending", reason: "instrument-live" });
    expect(last.search?.above).toBeUndefined();
  });

  it("under a durable nonce, for which the read makes no walk: carried until the nonce account is read at a finalized slot past it", async () => {
    const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-solana.json", import.meta.url), "utf8")) as { durableNonce: { nonceAccount: string; value: string } };
    const { ref, A, B, Z } = await nodes();
    const { blockhash: _blockhash, ...rest } = ref;
    const nonceRef: SvmRef = { ...rest, position: issuedAt(1000n), nonce: { account: V.durableNonce.nonceAccount, value: V.durableNonce.value } };
    const answers = await across(nonceRef, [A, B, Z], 3);
    const above = { above: [{ signature: RETRY, slot: "1200" }] };
    expect(answers[0]).toMatchObject({ state: "pending", reason: "below-mark", transaction: RETRY, search: above });
    expect(answers[1]).toMatchObject({ state: "pending", reason: "search-incomplete", search: above });
    expect(answers[2]).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
  });

  it("a candidate the node ahead lists and no lookup finds yet: carried all the same, the calls after through the node behind never answer failed", async () => {
    const { ref, A, B } = await nodes();
    const newer: Entry = { signature: signature(9), slot: 1205n, memo: null };
    const answers = await across(ref, [{ ...A, list: [newer, retryEntry(ref), OLD], holdsRetry: false }, B]);
    expect(answers[0]).toMatchObject({ state: "pending", reason: "search-incomplete", search: { above: [{ signature: RETRY, slot: "1200" }] } });
    expect(failed(answers)).toEqual([]);
  });
});
