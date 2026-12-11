// What a Polkadot read rests on the position at issue (the profile x402-exact-polkadot-lcp-assets-remark, rule 8, The
// search; read-status rules 4, 18 and 25). Its search proves no absence, so it answers no `failed`, and nothing it states
// rests on the block at that position: it asks no hash of it. It asked one at every call, so an endpoint that no longer
// answered it failed a resumed search, `history-gap`, that had no more need of it, and a payment landed since was never
// found. With it, a read whose reference states no position, resumed from a search position, as a settler's that starts
// where it read the chain at the claim is: it states no absence but as unproven, whatever the search reads.
//
// The ledger is constructed (test/polkadot-ledger.ts).
import { describe, expect, it } from "vitest";
import { polkadotStatus, type PolkadotLanded, type PolkadotReader } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Ledger } from "./polkadot-ledger.js";

const REMARKED = call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]);
const PRESENTED = signed(PAYER, NONCE, REMARKED);
const RETRY = signed(PAYER, NONCE + 1, REMARKED);
const PAID = [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()];
const Q = { act: "payment", finality: "finalized" } as const;
const ledger = (top: bigint, blocks: Ledger["blocks"], nonce = NONCE + 2): Ledger => ({ blocks, finalized: top, head: top, nonce: { finalized: BigInt(nonce), head: BigInt(nonce) } });

describe("a search resumed at an endpoint that no longer answers the hash of the block at the position at issue", () => {
  it("reads on, and the payer's retry settles", async () => {
    const ref = refOf(PRESENTED, 95n);
    const first = await polkadotStatus(ref, readerOf(ledger(101n, new Map())), Q);
    expect(plain(first)).toMatchObject({ state: "pending", search: { next: "102" } });
    const full = readerOf(ledger(120n, new Map([[110n, [{ raw: RETRY, events: PAID }]]])));
    const pruned: PolkadotReader = { ...full, blockHash: async (n) => (n < 100n ? null : full.blockHash(n)) };
    const search = (first as { search: { next: bigint } }).search;
    expect(plain(await polkadotStatus(ref, pruned, { ...Q, search }))).toMatchObject({ state: "settled", transaction: `${blockHash(110n)}-0`, presented: "no" });
  });
});

describe("a read whose reference states no position, resumed from a search position, the search read whole", () => {
  const { position: _position, ...NO_POSITION }: PolkadotLanded = refOf(PRESENTED, 95n);
  const search = { next: 96n, validated: 50n };
  it("the nonce consumed by an extrinsic that is not the act: absence-unproven, never instrument-consumed", async () => {
    const other = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 1)]));
    const blocks: Ledger["blocks"] = new Map([[100n, [{ raw: other, events: [ev.transferred(PAYER, PAYEE, 1), ev.success()] }]]]);
    const a = await polkadotStatus(NO_POSITION, readerOf(ledger(101n, blocks)), { ...Q, search });
    expect(plain(a)).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
    // The exercise: the search read the block that holds it, whole.
    expect(plain(a)).toMatchObject({ search: { next: "102", instrument: `${blockHash(100n)}-0` } });
  });
  it("the act's own extrinsic included with a failed result: absence-unproven, never transaction-failed", async () => {
    const a = await polkadotStatus(NO_POSITION, readerOf(ledger(101n, new Map([[100n, [{ raw: PRESENTED, events: [], success: false }]]]))), { ...Q, search });
    expect(plain(a)).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
  });
});
