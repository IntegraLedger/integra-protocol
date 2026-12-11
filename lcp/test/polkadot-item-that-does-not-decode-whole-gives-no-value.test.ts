// An item's call must end exactly where the item ends: only that shows the metadata's layout is the one the item was
// encoded by, against a wrong type in the metadata, an extension the runtime's metadata builder listed under another's
// identifier (polkadot-sdk at polkadot-stable2611, `substrate/primitives/runtime/src/traits/transaction_extension/
// vers_tx_ext/mod.rs:139-147`), and metadata of another runtime. The read took the signer, era and nonce of an item
// whose bytes after its extensions held no call ending where it ends, and so read such an item at the signed nonce as
// the instrument's consumer: a misaligned preamble read a nonce, and the answer was `failed`, `before-position`. Each
// item's call is now skipped by the runtime's call type, and an item that does not decode whole gives no value: it is
// an item the search could not decode.
//
// The ledger is constructed (test/polkadot-ledger.ts): the payer's item at the signed nonce in block 100 is
// `system.remark` of no bytes and 10 bytes more, which no runtime could have executed; the hint a settler named is that
// item, and the caller's position is block 100.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));

describe("an item whose call does not end where it ends", () => {
  it("the payer's item at the signed nonce, a remark and 10 bytes more, named by the hint at the position given: an item the search could not decode, never failed before-position", async () => {
    const stray = signed(PAYER, NONCE, [...call.remark(), ...new Array(10).fill(0)]);
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: stray, events: [ev.success()] }]]]),
      finalized: 101n,
      head: 101n,
      nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
    };
    const T = `${blockHash(100n)}-0`;
    const answer = plain(await polkadotStatus({ ...refOf(PRESENTED, 100n), transaction: T }, readerOf(ledger), { act: "payment", finality: "finalized" }));
    expect(answer).toEqual({ state: "pending", reason: "search-incomplete", search: { next: "102", undecoded: [T] }, rangeLeft: false, undecoded: [T], foreign: [] });
  });

  it("the same item whose call ends where it ends, the remark alone: the instrument's consumer at the position given, absence-unproven", async () => {
    const consumer = signed(PAYER, NONCE, call.remark());
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: consumer, events: [ev.success()] }]]]),
      finalized: 101n,
      head: 101n,
      nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
    };
    const T = `${blockHash(100n)}-0`;
    const answer = plain(await polkadotStatus({ ...refOf(PRESENTED, 100n), transaction: T }, readerOf(ledger), { act: "payment", finality: "finalized" }));
    // Read as the instrument's consumer at the position given, it would answer `failed`, `before-position`, where the
    // search proves absence, which it does not (the profile's rule 8): absence-unproven. An item not read as the
    // consumer would leave the nonce read consumed with no consumer found: search-incomplete (read-status rule 23).
    expect(answer).toEqual({ state: "pending", reason: "absence-unproven", search: { next: "102", instrument: T }, rangeLeft: false, foreign: [] });
  });
});
