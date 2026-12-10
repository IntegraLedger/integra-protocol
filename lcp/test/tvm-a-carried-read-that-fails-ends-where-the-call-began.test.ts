// The TON expiry read made the reads of its search position's `again` after the list and let them only add a stop: the
// call counted as having moved the search on wherever the list read past its top, so on a wallet that keeps receiving
// messages a carried read that fails every call, or a carried run whose delivery the index never records, answered
// `pending`, `search-incomplete`, on every call, never `unreadable`. The request found by its body hash, which every call
// finds again by that lookup, did the same once a later call's list no longer read it. Read-status rule 19: a read of
// a carried item that fails, where the position given holds the item, ends the search at the position the call began
// from, however far the search moved on elsewhere, since the next call would make that read again and end where this
// one did; and a fault no call can pass is answered `unreadable` at the call that begins at it, never `pending` for ever.
// Each case gives a position whose top is below a transaction that landed since, so that the list moves on.
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { exactTvm, type TvmReader, type TvmSearch } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;
const W5: LedgerSpec["wallet"] = { status: "active", code: "w5", seqno: REF.seqno + 1 };
const link = (hash: string, lt: string) => ({ hash, lt });
/** A transfer to the wallet that landed above the position's top: the list reads past the top. */
const LANDED: LedgerTx = { hash: "in1", form: "incoming", mc: 97n, lt: "5002" };

/** The reader over the ledger, each page of the list and each lookup by an inbound message recorded. */
function reading(txs: LedgerTx[], refuse?: string): { reader: TvmReader; pages: string[]; lookups: string[] } {
  const inner = ledgerReader({ head: VU - 100, indexed: { first: 1n, last: 500n, utime: VU - 100 }, wallet: W5, txs });
  const pages: string[] = [];
  const lookups: string[] = [];
  return {
    reader: {
      ...inner,
      transactions: async (account, from, limit) => {
        pages.push(from.hash);
        if (from.hash === refuse) throw new ReaderError("transport", "refused");
        return inner.transactions(account, from, limit);
      },
      byInMessage: async (msg) => (lookups.push(msg), inner.byInMessage(msg)),
    },
    pages,
    lookups,
  };
}

describe("a read the search position carries apart from the list, while the list moves on", () => {
  // The run at the signed number, whose transfer went to another account: it consumed the value, and the position
  // carries it for the rest of the search (profile x402-exact-tvm, rule 6, *The search position*).
  const consumer: LedgerTx = { hash: "c", form: "run", seqno: REF.seqno, delivery: "elsewhere", mc: 95n, lt: "5000" };
  const top: LedgerTx = { hash: "in0", form: "incoming", mc: 96n, lt: "5001" };
  const position: TvmSearch = { top: link("in0", "5001"), again: [link("c", "5000")] };

  it("a read of a transaction of `again` that the index rejects: unreadable, transport, at the call that begins there", async () => {
    const r = reading([LANDED, top, consumer], "c");
    expect(await exactTvm.status(REF, r.reader, { ...Q, search: position })).toEqual({ state: "unreadable", reason: "transport", foreign: [] });
    // The carried read was made, and the list read past the top.
    expect(r.pages).toEqual(["c", "in1"]);
  });

  it("a read of a transaction of `again` the index does not hold: unreadable, history-gap", async () => {
    // The index answers no transaction for the link it gave an earlier call.
    const r = reading([LANDED, top]);
    expect(await exactTvm.status(REF, r.reader, { ...Q, search: position })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(r.pages).toEqual(["c", "in1"]);
  });

  it("a carried run whose delivery the index does not record: unreadable, history-gap", async () => {
    const run: LedgerTx = { hash: "r", form: "run", seqno: REF.seqno, delivery: "untaken", mc: 95n, lt: "5000" };
    const r = reading([LANDED, top, run]);
    expect(await exactTvm.status(REF, r.reader, { ...Q, search: { top: link("in0", "5001"), again: [link("r", "5000")] } })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
    // The run was read again by its link and its transfer looked up, then the list read past the top.
    expect(r.pages).toEqual(["r", "in1"]);
    expect(r.lookups).toEqual(["r:t0"]);
  });

  it("the request found by its body hash, its delivery not recorded, where the call's list no longer reads it: unreadable, history-gap", async () => {
    const request: LedgerTx = { hash: "w5", form: "request", delivery: "untaken", mc: 95n, lt: "5000" };
    const r = reading([LANDED, request]);
    expect(await exactTvm.status(REF, r.reader, { ...Q, search: { top: link("w5", "5000") } })).toEqual({
      state: "unreadable",
      reason: "history-gap",
      foreign: [],
    });
    // Found by its body hash and its transfer looked up; the list read only what landed above the top.
    expect(r.lookups).toEqual(["w5:t0"]);
    expect(r.pages).toEqual(["in1"]);
  });
});
