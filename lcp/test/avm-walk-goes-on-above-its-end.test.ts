// x402/exact/algorand: a walk read whole to its end that still cannot answer `failed` goes on looking above it
// (read-status rules 13, 19 and 25; the profile x402-exact-algorand-note.md, rule 15). Its position carried the end, and
// every later call from it read no block: a payment that landed after the end was never found by a caller that kept the
// search position, though the answer stated no range left, so that a later head gives more to read. Two ways to it are
// below: an entry the walk cannot read, which holds every `failed`, and an Indexer that answers the id as consumed where
// the walk never meets it. With them, a search position made for another payment, which hid an act of this one's.
//
// The blocks are constructed, as algod writes them (test/avm-blocks.ts): the presented id never lands in its validity,
// rounds 1001 to 1003, and the payer's retry, its note H's carrier, lands under another id after the end.
import { sha512_256 } from "@noble/hashes/sha2.js";
import { base32 } from "@scure/base";
import { decodeAddress, encodeAddress } from "algosdk";
import { expect, it } from "vitest";
import { avmStatus, type AvmIndexed, type AvmReader, type AvmRef, type AvmWalk } from "../src/avm.js";
import { toLcpString } from "../src/core.js";
import { PAYMENT, TESTNET, idOf, testnetBlock, txidOf, type Msgpack } from "./avm-blocks.js";

const keyOf = (label: string) => sha512_256(new TextEncoder().encode(label));
const account = (label: string) => encodeAddress(keyOf(label));
const [PAYER, PAYEE, STRANGER] = [account("payer"), account("payee"), account("stranger")];
const CARRIER = new TextEncoder().encode(toLcpString(PAYMENT.h));
type Entry = { readonly [key: string]: Msgpack | undefined };
/** An asset transfer from `from` to `to`, signed by a key. */
const transfer = (from: string, to: string, note: Msgpack): Entry => ({
  sig: new Uint8Array(64).fill(7),
  txn: { type: "axfer", snd: decodeAddress(from).publicKey, arcv: decodeAddress(to).publicKey, xaid: 77n, aamt: 5n, note, fv: 990n, lv: 1200n, fee: 1000n },
});
const RETRY = transfer(PAYER, PAYEE, CARRIER);
const RETRY_ID = txidOf(RETRY["txn"] as Entry);
/** An entry whose note is text, where a transaction's is bytes: one the walk cannot read. */
const UNREADABLE = transfer(STRANGER, STRANGER, "a note that is text");
const POSITION = keyOf("the block at round 1000");
const REF: AvmRef = {
  network: TESTNET,
  txid: idOf("an id that never landed"),
  firstValid: "1001",
  lastValid: "1003",
  h: PAYMENT.h,
  sender: PAYER,
  signer: PAYER,
  payee: PAYEE,
  position: { number: 1000n, hash: base32.encode(POSITION).replace(/=+$/, "") },
};
/** algod at `head`, its blocks from round 1001 holding `blocks`' entries, and the Indexer's lookup answering `found`. */
const node = (head: bigint, blocks: Record<string, Entry[]>, found: AvmIndexed | null = null): AvmReader => ({
  network: TESTNET,
  transaction: async () => ({ currentRound: head, found }),
  accountPage: async () => {
    throw new Error("the walk reads no account page");
  },
  head: async () => head,
  block: async (round) => (round > head ? null : testnetBlock(round, blocks[round.toString()] ?? [], round === 1001n ? POSITION : keyOf(`the block at round ${round - 1n}`))),
});
const asked = (search?: AvmWalk) => ({ act: "payment", finality: "final", ...(search === undefined ? {} : { search }) }) as const;
const walkOf = (a: unknown): AvmWalk => (a as { search: AvmWalk }).search;

it("an entry the walk cannot read holds the failed at the end; the payer's retry lands after it: settled, from the position carried", async () => {
  const first = await avmStatus(REF, node(1005n, { "1002": [UNREADABLE] }), asked());
  expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, undecoded: [txidOf(UNREADABLE["txn"] as Entry)], search: { walked: 1005n } });
  const blocks = { "1002": [UNREADABLE], "1010": [RETRY] };
  // One head on, with nothing in it, the search moves on to it.
  const second = await avmStatus(REF, node(1006n, blocks), asked(walkOf(first)));
  expect(second).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { walked: 1006n } });
  expect(await avmStatus(REF, node(1020n, blocks), asked(walkOf(second)))).toMatchObject({ state: "settled", transaction: RETRY_ID, presented: "no" });
});

it("the item the walk cannot read given as another act after the end was reached: failed, through the head then read to", async () => {
  const blocks = { "1002": [UNREADABLE] };
  const first = await avmStatus(REF, node(1005n, blocks), asked());
  const others = [{ transaction: txidOf(UNREADABLE["txn"] as Entry) }];
  expect(await avmStatus(REF, node(1008n, blocks), { ...asked(walkOf(first)), others })).toMatchObject({ state: "failed", reason: "instrument-unused", through: 1008n });
});

it("an Indexer that answers the id consumed, where the walk never meets it; the payer's retry lands after the end: settled, from the position carried", async () => {
  const found: AvmIndexed = { id: REF.txid, confirmedRound: 1002n, type: "pay", sender: PAYER, authAddr: null, signature: "sig", note: new Uint8Array(0), transfer: null, inner: [] };
  const first = await avmStatus(REF, node(1005n, {}, found), asked());
  expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { walked: 1005n } });
  expect(await avmStatus(REF, node(1020n, { "1010": [RETRY] }, found), asked(walkOf(first)))).toMatchObject({ state: "settled", transaction: RETRY_ID });
});

it("the id confirmed at or below the head, by the lookup: the first call's head is the end, before the walk meets it", async () => {
  // Valid to round 1400, so that neither the head nor the first call's 64 blocks shows the id's last round passed.
  const late = { ...REF, lastValid: "1400" };
  const found: AvmIndexed = { id: REF.txid, confirmedRound: 1090n, type: "pay", sender: PAYER, authAddr: null, signature: "sig", note: new Uint8Array(0), transfer: null, inner: [] };
  expect(walkOf(await avmStatus(late, node(1100n, {}, found), asked()))).toMatchObject({ walked: 1064n, end: 1100n });
  expect(walkOf(await avmStatus(late, node(1089n, {}, found), asked()))).not.toHaveProperty("end");
});

it("a position made for another payment under the same position at issue: unparseable, never a failed that hides this one's act", async () => {
  // Another sale's, whose H and id are others, read past the block that holds this one's act: taken, it answered this
  // payment failed, instrument-unused.
  const sale: AvmRef = { ...REF, txid: idOf("another id that never landed"), h: "0xaa7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", lastValid: "1100" };
  const blocks = { "1003": [RETRY] };
  const other = await avmStatus(sale, node(1005n, blocks), asked());
  expect(walkOf(other)).toMatchObject({ walked: 1005n });
  expect(await avmStatus(REF, node(1010n, blocks), asked(walkOf(other)))).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  expect(await avmStatus(REF, node(1010n, blocks), asked())).toMatchObject({ state: "settled", transaction: RETRY_ID });
});
