// The TON expiry read took a run whose Jetton transfer no transaction of the index had taken as a state that clears: it
// read past the run, carried it in the search position's `again`, and answered `pending`, `search-incomplete`, on every
// call for as long as the index gave the transfer as not taken. TON delivers every internal message to its destination
// (TON docs, messages-and-transactions, "cannot be lost in transit"; The TON Blockchain, section 1.3.3), so an index that
// answers that no transaction took a message a run sent does not show that it holds the history the act's result would
// be in: `history-gap` (read-status rule 12). A run met in flight in the call's own list ends the search after the list:
// where the call moved the search on, the answer stays `pending`, `search-incomplete`, carrying the run. Every later
// call reads it again apart from the list, by its link (`again`), or, for the request found by its body hash, by that
// lookup, and it ends that call at the position it began from, however far the list moved on (read-status rule 19):
// `unreadable`, `history-gap`, until the index records the delivery.
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmReader, type TvmSearch, type TvmStatus } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;
const W5: LedgerSpec["wallet"] = { status: "active", code: "w5", seqno: REF.seqno + 1 };
const link = (hash: string, lt: string) => ({ hash, lt });
const searchOf = (a: TvmStatus): TvmSearch => (a as { search: TvmSearch }).search;

/** The reader over the ledger, each page of the list and each lookup by an inbound message recorded. */
function reading(txs: LedgerTx[], wallet: LedgerSpec["wallet"] = W5): { reader: TvmReader; pages: string[]; lookups: string[] } {
  const inner = ledgerReader({ head: VU - 100, indexed: { first: 1n, last: 500n, utime: VU - 100 }, wallet, txs });
  const pages: string[] = [];
  const lookups: string[] = [];
  return {
    reader: {
      ...inner,
      transactions: async (account, from, limit) => (pages.push(from.hash), inner.transactions(account, from, limit)),
      byInMessage: async (msg) => (lookups.push(msg), inner.byInMessage(msg)),
    },
    pages,
    lookups,
  };
}

describe("a run whose Jetton transfer the index never records as taken", () => {
  // The run at the signed number, its transfer to the payee's Jetton wallet not taken by any transaction the index gives.
  const run: LedgerTx = { hash: "r", form: "run", seqno: REF.seqno, delivery: "untaken", mc: 95n, lt: "5000" };
  const landed: LedgerTx = { hash: "in1", form: "incoming", mc: 96n, lt: "5001" };

  it("is search-incomplete where the call moved the search on, history-gap at the call that begins at it, and settles once recorded", async () => {
    // The first call lists the run and moves on past it: the run is carried in `again`. The list is read to its end, so
    // no range is left: only the index recording the delivery moves the search on (read-status rule 19).
    const first = reading([run]);
    const met = await exactTvm.status(REF, first.reader, Q);
    expect(first.lookups).toEqual(["r:t0"]);
    expect(met).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { top: link("r", "5000"), again: [link("r", "5000")] }, foreign: [] });

    // Nothing landed above the top: the call lists nothing past the position given and reads the run again by its link,
    // whose transfer the index still gives as not taken. It ends the search where the call began: unreadable, history-gap.
    const second = reading([run]);
    expect(await exactTvm.status(REF, second.reader, { ...Q, search: searchOf(met) })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(second.pages).toEqual(["r"]);
    expect(second.lookups).toEqual(["r:t0"]);

    // A transaction landed above the top: the list moves on past it, but the run, read again first by its link and still
    // not taken, ends the call where it began, as every call that makes that read does: unreadable, history-gap.
    const third = reading([landed, run]);
    expect(await exactTvm.status(REF, third.reader, { ...Q, search: searchOf(met) })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(third.pages).toEqual(["r", "in1"]);
    expect(third.lookups).toEqual(["r:t0"]);

    // The index records the delivery: the run is the act, read again by its link.
    const fourth = reading([{ ...run, delivery: "payee" }]);
    expect(await exactTvm.status(REF, fourth.reader, { ...Q, search: searchOf(met) })).toMatchObject({ state: "settled", transaction: "r", presented: "no" });
    expect(fourth.pages).toEqual(["r"]);
    // The internal transfer's hash names the Jetton wallet it goes to, as a TON message's hash commits to its destination.
    expect(fourth.lookups).toEqual(["r:t0", expect.stringMatching(/^r:i0@/)]);
  });

  it("the request found by its body hash: history-gap at the call that begins at it, the lookup being no part of the search", async () => {
    const request: LedgerTx = { hash: "w5", form: "request", delivery: "untaken", mc: 95n, lt: "5000" };
    const first = reading([request]);
    const met = await exactTvm.status(REF, first.reader, Q);
    // Found again by its body hash, the request holds no place in `again`; the list read to its end, no range is left.
    expect(met).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { top: link("w5", "5000") }, foreign: [] });
    const second = reading([request]);
    expect(await exactTvm.status(REF, second.reader, { ...Q, search: searchOf(met) })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(second.pages).toEqual([]);
    expect(second.lookups).toEqual(["w5:t0"]);
  });

  it("on a wallet that is not W5, which makes no list and never moves on: history-gap on every call until recorded", async () => {
    const other = { ...W5, code: "other" as const };
    const request: LedgerTx = { hash: "w5", form: "request", delivery: "untaken", mc: 95n, lt: "5000" };
    for (let call = 0; call < 2; call++) {
      const r = reading([request], other);
      expect(await exactTvm.status(REF, r.reader, Q)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
      expect(r.pages).toEqual([]);
      expect(r.lookups).toEqual(["w5:t0"]);
    }
    expect(await exactTvm.status(REF, reading([{ ...request, delivery: "payee" }], other).reader, Q)).toMatchObject({
      state: "settled",
      transaction: "w5",
      presented: "yes",
    });
  });
});
