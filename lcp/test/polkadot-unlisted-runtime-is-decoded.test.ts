// The read decoded an item's call only under a list of runtime versions, and a version 5 general transaction only in
// one layout of Polkadot Asset Hub's extension version 1, `VerifyMultiSignature` `Signed` with `AsPgas` and
// `AsDotnsGateway` `None` (lcp 0.8.0). So:
// - Westend Asset Hub's runtime 1026003, unlisted, encodes its transactions as the listed 1026002 does, yet the
//   payer's profile payments under it were each an item the search could not decode wherever their call mattered: a
//   copy that failed, and one that transfers zero, which emits no event. W1 is such a payment, real (block 20,379,587,
//   item 3, vectors/polkadot-runtime-metadata.json's rows): the failed copy is W1 itself with a record that failed, and
//   the copy that transfers zero is W1 with its amount edited to zero; both records, their events, and the block's
//   place, height 100 and its index 0, are constructed;
// - every general transaction an `AsPgas` claim authorizes, `VerifyMultiSignature` `Disabled`, was an item the search
//   could not decode in every search that met its block, whoever made it, holding every answer of absence. P2 is such a
//   transaction, real (block 24,181,559, item 2), here in a search for another payer's payment, at the same constructed
//   place.
// Decoded by the metadata of the runtime that executed the block, the first two are read, and the third names no
// signer and is passed.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { blockHash, call, ev, hex, issuedAt, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";
import { bytesOf, rowOf, W1, WESTEND } from "./polkadot-rows.js";

const Q = { act: "payment", finality: "finalized" } as const;
/** W1's reference, with the position at issue its option states: block 99. */
const W1_REF = { ...W1.ref, position: issuedAt(99n) };
type Events = Ledger extends { blocks: Map<bigint, (infer I)[]> } ? (I extends { events: infer E } ? E : never) : never;

describe("W1, the payer's real profile payment under westmint 1026003", () => {
  /** W1's signer's account nonce is past W1's at finalized and at the head: the instrument is consumed. */
  const westend = (raw: Uint8Array, events: Events, success = true): Ledger => ({
    blocks: new Map([[100n, [{ raw, events, success }]]]),
    finalized: 100n,
    head: 100n,
    nonce: { finalized: BigInt(W1.row.expect.nonce) + 1n, head: BigInt(W1.row.expect.nonce) + 1n },
    network: WESTEND,
    runtime: "westmint-1026003-v16",
  });

  it("W1 that failed: its signed call names the payee, transaction-failed, which the search answers absence-unproven", async () => {
    const answer = await polkadotStatus(W1_REF, readerOf(westend(W1.xt, [{ pallet: "system", method: "ExtrinsicFailed", data: [] }], false)), Q);
    expect(plain(answer)).toEqual({ state: "pending", reason: "absence-unproven", search: { next: "101", instrument: `${blockHash(100n)}-0` }, rangeLeft: false, foreign: [] });
  });

  it("W1 that transfers zero: its transfer of zero to the payee, which emits no event, settles", async () => {
    const events = [ev.itemCompleted(), W1.remarked, ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const transaction = `${blockHash(100n)}-0`;
    const asset = `assets:${W1.row.expect.profileCall!.assetId}`;
    expect(plain(await polkadotStatus(W1_REF, readerOf(westend(W1.zero, events)), Q))).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset, amount: "0", to: hex(W1.payee), transaction, place: "call 0" }],
      signer: hex(W1.signer),
      presented: "no",
      foreign: [],
    });
  });
});

describe("P2, a real general transaction an AsPgas claim authorizes, VerifyMultiSignature Disabled", () => {
  it("names no signer and is passed: the search, read whole past it, is not held by it", async () => {
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: bytesOf(rowOf("P2")), events: [ev.success()] }]]]),
      finalized: 110n,
      head: 110n,
      nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) },
      valid: 50n,
    };
    // The era (4, 0) validated at 50 ends at block 51: past it at finalized 110, the nonce unconsumed and the search
    // whole, instrument-unused, which the search, proving no absence, answers absence-unproven; no item undecoded.
    expect(plain(await polkadotStatus(refOf(presented, 99n), readerOf(ledger), Q))).toEqual({
      state: "pending",
      reason: "absence-unproven",
      rangeLeft: false,
      search: { next: "111", validated: "50" },
      foreign: [],
    });
  });
});
