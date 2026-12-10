// The read decoded an item's call only under a list of runtime versions, and a version 5 general transaction only in
// one layout of Polkadot Asset Hub's extension version 1, `VerifyMultiSignature` `Signed` with `AsPgas` and
// `AsDotnsGateway` `None` (lcp 0.8.0). So:
// - Westend Asset Hub's runtime 1026003, unlisted, encodes its transactions as the listed 1026002 does, yet the
//   payer's profile payments under it were each an item the search could not decode wherever their call mattered: a
//   copy that failed, and one that transfers zero, which emits no event (the memo's W1: real payments under 1026003
//   exist, block 20,379,587 index 3; their bytes were not recorded here, so the extrinsic below is constructed, laid
//   out as that runtime's real metadata lays out extension version 0);
// - every general transaction an `AsPgas` claim authorizes, `VerifyMultiSignature` `Disabled`, was an item the search
//   could not decode in every search that met its block, whoever made it, holding every answer of absence (the memo's
//   P2, block 24,181,559 index 2, not recorded here: constructed, laid out as statemint 2007000's real metadata lays out
//   extension version 1, its `AsPgas` `Some(Claim)` of a 64-byte payload).
// Decoded by the metadata of the runtime that executed the block, the first two are read, and the third names no
// signer and is passed.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { ASSET, blockHash, call, compact, ev, hex, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";

const WESTEND = "polkadot:67f9723393ef76214df0118c34bbbd3d" as const;
const CONSUMED = { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) };
const Q = { act: "payment", finality: "finalized", after: 99n } as const;

describe("the payer's profile payment under westmint 1026003", () => {
  const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
  const ref = { ...refOf(presented), network: WESTEND };
  const westend = (raw: Uint8Array, events: Ledger["blocks"] extends Map<bigint, (infer I)[]> ? (I extends { events: infer E } ? E : never) : never, success = true): Ledger => ({
    blocks: new Map([[100n, [{ raw, events, success }]]]),
    finalized: 100n,
    head: 100n,
    nonce: CONSUMED,
    network: WESTEND,
    runtime: "westmint-1026003-v16",
  });

  it("a copy that failed: its signed call names the payee, transaction-failed, which the search answers absence-unproven", async () => {
    const answer = await polkadotStatus(ref, readerOf(westend(presented, [{ pallet: "system", method: "ExtrinsicFailed", data: [] }], false)), Q);
    expect(plain(answer)).toEqual({ state: "pending", reason: "absence-unproven", foreign: [] });
  });

  it("a copy that transfers zero: its transfer of zero to the payee, which emits no event, settles", async () => {
    const raw = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 0), call.remarkWithEvent()]));
    const events = [ev.itemCompleted(), ev.remarked(PAYER), ev.itemCompleted(), ev.batchCompleted(), ev.success()];
    const transaction = `${blockHash(100n)}-0`;
    expect(plain(await polkadotStatus(ref, readerOf(westend(raw, events)), Q))).toEqual({
      state: "settled",
      transaction,
      position: "100",
      finality: "finalized",
      moved: [{ asset: `assets:${ASSET}`, amount: "0", to: hex(PAYEE), transaction, place: "call 0" }],
      signer: hex(PAYER),
      presented: "no",
      foreign: [],
    });
  });
});

/**
 * A general transaction under statemint 2007000's extension version 1, constructed as its real metadata lays it out:
 * `0x45`, version `0x01`; `UnitTransactionExtension`, no byte; `VerifyMultiSignature::Disabled`, `0x00`;
 * `AuthorizeCall`, no byte; `AsPgas` `Some(Claim(payload, 1, 2, People, 3))`, the payload 64 bytes of `0x77`;
 * `AsDotnsGateway` `None`; `RestrictOrigins` `true`; then extension version 0's from `CheckNonZeroSender`: the era
 * (period 4, phase 0), the nonce 0, a zero tip, no fee asset, the metadata-hash mode 0; then a call at pallet 99, call 0.
 */
const u32 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff, n >>> 24];
const AS_PGAS = [0x01, 0x00, ...compact(64), ...new Array(64).fill(0x77), ...u32(1), ...u32(2), 0x00, ...u32(3)];
const GENERAL = (() => {
  const body = [0x45, 0x01, 0x00, ...AS_PGAS, 0x00, 0x01, 0x01, 0x00, ...compact(0), 0x00, 0x00, 0x00, 99, 0, 0x00];
  return Uint8Array.from([...compact(body.length), ...body]);
})();

describe("a general transaction an AsPgas claim authorizes, VerifyMultiSignature Disabled", () => {
  it("names no signer and is passed: the search, read whole past it, is not held by it", async () => {
    const presented = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
    const ledger: Ledger = {
      blocks: new Map([[100n, [{ raw: GENERAL, events: [ev.success()] }]]]),
      finalized: 110n,
      head: 110n,
      nonce: { finalized: BigInt(NONCE), head: BigInt(NONCE) },
      valid: 50n,
    };
    // The era (4, 0) validated at 50 ends at block 51: past it at finalized 110, the nonce unconsumed and the search
    // whole, instrument-unused, which the search, proving no absence, answers absence-unproven; no item undecoded.
    expect(plain(await polkadotStatus(refOf(presented), readerOf(ledger), Q))).toEqual({
      state: "pending",
      reason: "absence-unproven",
      search: { next: "111", validated: "50" },
      foreign: [],
    });
  });
});
