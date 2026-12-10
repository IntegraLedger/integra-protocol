// The position a Polkadot read starts from is the position at issue its reference states, which `reference` takes from
// the option the payment answers as the seller issued it (read-status rule 4). `polkadotStatus` took it from the query
// its caller passed, `query.after`, so a caller could move the start past the act, or give one where the option states
// none. A caller that still writes `after` into its query changes nothing now: the read follows the reference.
//
// The ledger is constructed (test/polkadot-ledger.ts): block 100 holds the presented extrinsic, landed and paid, the
// finalized height and the head 101, and the account nonce past the signed one.
import { describe, expect, it } from "vitest";
import { polkadotStatus, type AtIssue, type PolkadotQuery } from "../src/polkadot.js";
import { blockHash, call, ev, NONCE, PAYEE, PAYER, plain, readerOf, refOf, signed, type Asked, type Ledger } from "./polkadot-ledger.js";

const PRESENTED = signed(PAYER, NONCE, call.batchAll([call.transferKeepAlive(PAYEE, 99_999), call.remarkWithEvent()]));
const LEDGER: Ledger = {
  blocks: new Map([[100n, [{ raw: PRESENTED, events: [ev.transferred(PAYER, PAYEE, 99_999), ev.remarked(PAYER), ev.success()] }]]]),
  finalized: 101n,
  head: 101n,
  nonce: { finalized: BigInt(NONCE + 1), head: BigInt(NONCE + 1) },
};
/** A query as a caller that still writes `after` into it passes it at run time. */
const withAfter = (after: bigint): PolkadotQuery => ({ act: "payment", finality: "finalized", after }) as PolkadotQuery;

describe("a Polkadot read whose caller writes after into its query", () => {
  it("starts from the position the reference states, 99, not from the query's 100: the act at block 100 settles", async () => {
    const ref = refOf(PRESENTED, 99n);
    const stated: AtIssue<bigint, `0x${string}`> | undefined = ref.position;
    expect(stated).toEqual({ number: 99n, hash: blockHash(99n) });
    const asked: Asked = [];
    const answer = plain(await polkadotStatus(ref, readerOf(LEDGER, asked), withAfter(100n)));
    // The exercise: the search read block 100, the block after the reference's position.
    expect(asked).toContain("raw 100");
    expect(answer).toMatchObject({ state: "settled", transaction: `${blockHash(100n)}-0`, position: "100", presented: "yes" });
  });

  it("with no position in the reference, makes no search, whatever after the query carries", async () => {
    const asked: Asked = [];
    const answer = plain(await polkadotStatus(refOf(PRESENTED), readerOf(LEDGER, asked), withAfter(99n)));
    // The exercise: no block's extrinsics were read, so no search was made (read-status rule 18).
    expect(asked.filter((a) => a.startsWith("raw "))).toEqual([]);
    // The nonce read consumed, its consumer unfound, with no search to find it and none to come: no range left.
    expect(answer).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
  });
});
