// The position a TON read starts from is the position at issue its reference states, which `reference` takes from the
// option the payment answers as the seller issued it (read-status rule 4). `tvmStatus` took it from the query its
// caller passed, `query.after`, so a caller could place the start above the index's final head, where no search is
// made, or below it where the option states none. A caller that still writes `after` into its query changes nothing
// now: the read follows the reference.
//
// The ledger is constructed (test/tvm-ledger.ts): the index states blocks 1 to 50, and the payer's W5 wallet holds one
// run, at the signed sequence number at masterchain block 30, that paid the payee under H.
import { describe, expect, it } from "vitest";
import { exactTvm, type AtIssue, type TvmRef } from "../src/tvm.js";
import { ledgerReader, TVM_REF } from "./tvm-ledger.js";

const VU = TVM_REF.validUntil;
/** A query as a caller that still writes `after` into it passes it at run time. */
const withAfter = (after: bigint) => ({ act: "payment", finality: "finalized", after }) as never;
/** The hash a position at issue states: a masterchain block's `root_hash` as TON Center v3 writes it, constructed. */
const ROOT_HASH = "ERERERERERERERERERERERERERERERERERERERERERE=";

/** The ledger, with each list page the read asks recorded by the transaction it starts from. */
function ledger(): { reader: ReturnType<typeof ledgerReader>; listed: string[] } {
  const reader = ledgerReader({
    head: VU - 100,
    indexed: { first: 1n, last: 50n, utime: VU - 100 },
    wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno + 1 },
    txs: [{ hash: "w5b", form: "run", seqno: TVM_REF.seqno, mc: 30n }],
  });
  const listed: string[] = [];
  return { reader: { ...reader, transactions: async (a, from, limit) => (listed.push(from.hash), reader.transactions(a, from, limit)) }, listed };
}

describe("a TON read whose caller writes after into its query", () => {
  it("starts from the position the reference states, above the index's final head: no list read, search-incomplete", async () => {
    const position: AtIssue<bigint> = { number: 60n, hash: ROOT_HASH };
    const ref: TvmRef = { ...TVM_REF, position };
    const { reader, listed } = ledger();
    const got = await exactTvm.status(ref, reader, withAfter(1n));
    // The exercise: the wallet's list was not read, the range above the index's final head being one it has not reached.
    expect(listed).toEqual([]);
    expect(got).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, foreign: [] });
  });

  it("with no position in the reference, lists the wallet to its first transaction and settles on the run, whatever after the query carries", async () => {
    const { reader, listed } = ledger();
    const got = await exactTvm.status(TVM_REF, reader, withAfter(60n));
    // The exercise: the wallet's list was read from its last transaction.
    expect(listed).toEqual(["w5b"]);
    expect(got).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });
});
