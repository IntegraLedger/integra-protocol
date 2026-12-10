// With no position given, a read has no start for a search to prove absence from (read-status rule 18). The Polkadot
// read made no search there and answered as a search with range left: `pending`, `search-incomplete`, `rangeLeft` true,
// where the hint named the signer's extrinsic at the signed nonce, which consumed the nonce and holds no remark, and
// `instrument-live` with range left where the nonce reads unconsumed, though no call would ever read on. It now reports
// the position as none: it makes no search, its reads, the nonce, the validation and the hint, are read whole, and an
// absence it would state is `pending`, `absence-unproven`, with no range left; what the nonce, a read of state, shows
// stands.
//
// The ledgers are constructed (test/polkadot-ledger.ts): block 100 holds the signer's `system.remark` of no bytes at the
// signed nonce, which the hint names, the finalized height and the head 101.
import { describe, expect, it } from "vitest";
import { polkadotStatus } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const T = `${blockHash(100n)}-0`;
const Q = { act: "payment", finality: "finalized" } as const;

const ledger = (consumed: boolean): Ledger => ({
  blocks: new Map([[100n, consumed ? [{ raw: signed(PAYER, NONCE, call.remark()), events: [ev.success()] }] : []]]),
  finalized: 101n,
  head: 101n,
  nonce: consumed ? { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) } : { finalized: BigInt(NONCE), head: BigInt(NONCE) },
});

describe("a Polkadot read with no position given", () => {
  it("makes no search, and answers the consumer the hint names, which holds no remark, absence-unproven with no range left", async () => {
    const asked: Asked = [];
    const answer = plain(await polkadotStatus({ ...refOf(PRESENTED), transaction: T }, readerOf(ledger(true), asked), Q));
    // The exercise: the hint's block read, and no other block's extrinsics, so no search was made.
    expect(asked).toContain("extrinsic 100 0");
    expect(asked.filter((a) => a.startsWith("raw "))).toEqual(["raw 100"]);
    // instrument-consumed, which no read of state proves: absence-unproven (read-status rules 18 and 25).
    expect(answer).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });

  it("answers the nonce read unconsumed at finalized and at the head instrument-live, with no range left", async () => {
    const asked: Asked = [];
    const answer = plain(await polkadotStatus(refOf(PRESENTED), readerOf(ledger(false), asked), Q));
    expect(asked.filter((a) => a.startsWith("raw "))).toEqual([]);
    expect(answer).toEqual({ state: "pending", reason: "instrument-live", rangeLeft: false, foreign: [] });
  });
});
