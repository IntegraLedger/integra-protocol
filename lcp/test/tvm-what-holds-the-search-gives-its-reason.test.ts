// The TON expiry read held its search, with no reason, wherever it met a transaction it could not finish reading: a
// run whose Jetton transfer was still in flight, a transaction at TON Center's finality 0, a transaction the index gave
// without a member the read takes, and a list link that did not hold. Held at the position the call began from, each
// answered `pending` at that same position on every call. None holds the list now (read-status rule 19):
// - a run in flight (its transfer taken by no transaction the index gives, or only by a pending one): the search reads
//   past it, the position carries it in `again`, and each call reads it again; met in the call's list, it ends the
//   search after the list, `history-gap` (tvm-a-delivery-the-index-never-records-is-history-gap.test.ts);
// - a fault no call passes (the index's answer out of the reader's form, or one that shows the index does not hold what
//   it named): it ends the search there.
// Either is `pending`, `search-incomplete` where the call moved the search on, and `unreadable` by its reason at the call
// that begins there; a read of `again` that fails, or finds its run still in flight, ends the call where it began,
// however far the list moved on (tvm-a-carried-read-that-fails-ends-where-the-call-began.test.ts).
import { describe, expect, it } from "vitest";
import { ReaderError } from "../src/evm.js";
import { exactTvm, type TonTx, type TvmReader, type TvmSearch } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;
const W5: LedgerSpec["wallet"] = { status: "active", code: "w5", seqno: REF.seqno + 1 };
const stated: LedgerSpec["indexed"] = { first: 1n, last: 500n, utime: VU - 100 };
const ledger = (txs: LedgerTx[], spec: Partial<LedgerSpec> = {}): TvmReader => ledgerReader({ head: VU - 100, indexed: stated, wallet: W5, ...spec, txs });
const link = (hash: string, lt: string) => ({ hash, lt });

/** The reader, each page the list asks recorded by the transaction it asks from. */
function asking(reader: TvmReader): { reader: TvmReader; asked: string[] } {
  const asked: string[] = [];
  return { reader: { ...reader, transactions: async (account, from, limit) => (asked.push(from.hash), reader.transactions(account, from, limit)) }, asked };
}

/** The listed transactions of a reader, each changed by `edit`. */
const edited = (reader: TvmReader, edit: (t: TonTx) => TonTx): TvmReader => ({
  ...reader,
  transactions: async (account, from, limit) => (await reader.transactions(account, from, limit)).map(edit),
});

describe("a run whose Jetton transfer is in flight", () => {
  // TON delivers every internal message to its destination, exactly once (The TON Blockchain, section 1.3.3, and
  // chapter 2): the run's transfer is taken in a later block, which the index records.
  const txs = (delivery: NonNullable<LedgerTx["delivery"]>): LedgerTx[] => [
    { hash: "r9", form: "run", seqno: 9, delivery, mc: 95n, lt: "5000" },
    { hash: "in1", form: "incoming", mc: 94n, lt: "4999" },
    { hash: "in2", form: "incoming", mc: 93n, lt: "4998" },
    { hash: "w5b", form: "run", seqno: REF.seqno, mc: 90n, lt: "4997" },
  ];
  /** An index that serves one page of two transactions a call, and fails every other page of the call. */
  const onePage = (delivery: NonNullable<LedgerTx["delivery"]> = "untaken"): { reader: TvmReader; asked: string[] } => {
    const inner = ledger(txs(delivery));
    let served = false;
    const reader: TvmReader = {
      ...inner,
      transactions: async (account, from) => {
        if (served) throw new ReaderError("transport", "rate limited");
        served = true;
        return inner.transactions(account, from, 2);
      },
    };
    return asking(reader);
  };

  it("does not hold the search: it reads on past the run, which the position carries and the next call reads again", async () => {
    // The run held the search at the first place the call read, so a page the index failed after it ended the search
    // where the call began: unreadable, on every call, and the act below it never read.
    const first = onePage();
    const got = await exactTvm.status(REF, first.reader, Q);
    expect(first.asked).toEqual(["r9", "in2"]);
    expect(got).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: true,
      search: { top: link("r9", "5000"), next: link("in2", "4998"), again: [link("r9", "5000")] },
      foreign: [],
    });
    // The next call reads the run again first, by its link: still in flight, it ends that call where it began, however
    // far the list could move on (read-status rule 19), and the one page the index serves went to it.
    const second = onePage();
    const search = (got as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, second.reader, { ...Q, search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(second.asked).toEqual(["r9", "in2"]);
    // The index records the delivery, to another account: the call reads the run, which the next call need not read
    // again, and so moves the search on though the list's page is refused; the call after it reads on from where the
    // first ended, and reaches the act below.
    const third = onePage("elsewhere");
    const dropped = await exactTvm.status(REF, third.reader, { ...Q, search });
    expect(third.asked).toEqual(["r9", "in2"]);
    expect(dropped).toMatchObject({ state: "pending", reason: "search-incomplete", search: { top: link("r9", "5000"), next: link("in2", "4998") } });
    expect((dropped as { search: TvmSearch }).search.again).toBeUndefined();
    const fourth = onePage("elsewhere");
    expect(await exactTvm.status(REF, fourth.reader, { ...Q, search: (dropped as { search: TvmSearch }).search })).toMatchObject({
      state: "settled",
      transaction: "w5b",
      presented: "no",
    });
    expect(fourth.asked).toEqual(["in2"]);
  });

  it("answers pending, search-incomplete, where the call moved on past the run in flight, and settles once it is taken", async () => {
    const run: LedgerTx[] = [{ hash: "w5b", form: "run", seqno: REF.seqno, delivery: "untaken", mc: 90n, lt: "4997" }];
    const got = await exactTvm.status(REF, ledger(run), Q);
    // The run consumed the number and its result is not yet on the ledger: no transaction found that the read can name
    // as the act or the consumer (read-status rules 12 and 23). The list is read to its end: no range left.
    expect(got).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: false, search: { top: link("w5b", "4997"), again: [link("w5b", "4997")] }, foreign: [] });
    const { reader, asked } = asking(ledger([{ ...run[0]!, delivery: "payee" }]));
    const search = (got as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, reader, { ...Q, search })).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
    // The list had nothing above its top; the run was read again by its link.
    expect(asked).toEqual(["w5b"]);
  });
});

describe("a transaction at TON Center's finality 0, pending", () => {
  // TON Center v3 serves `transactions` and `transactionsByMessage` from the transactions it indexed from blocks, each
  // `finalized` (ton-indexer `ton-index-go/index/crud/crud_transactions.go`, `2 as finality`); `pending` is the state of
  // a transaction its emulator predicts for a message not yet in a block, served by `pendingTransactions` and
  // `pendingTraces` (`index/models/types.go`, `FinalityStatePending`; `index/crud/pending.go`). No such transaction is
  // on the ledger.
  it("is not on the ledger: the request found by its body hash at finality 0 has not run, and the number is not passed", async () => {
    // The read took the pending request as run, consuming the number, and held the search: search-incomplete for as
    // long as the index gave it so. The number is read unconsumed only on the index's word, which proves no absence, so
    // the list read to its end answers absence-unproven, never instrument-live (profile x402-exact-tvm, rule 6;
    // read-status rules 22 and 25).
    const reader = ledger([{ hash: "w5", form: "request", finality: 0, unlisted: true }], { wallet: { ...W5, seqno: REF.seqno } });
    expect(await exactTvm.status(REF, reader, Q)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, foreign: [] });
  });

  it("taken by a pending transaction, the run's transfer is still in flight: the position carries the run", async () => {
    const reader = ledger([{ hash: "w5b", form: "run", seqno: 9, finality: 0, mc: 90n, lt: "4997" }]);
    const pending = edited(reader, (t) => ({ ...t, finality: 2 }));
    expect(await exactTvm.status(REF, pending, Q)).toEqual({
      state: "pending",
      reason: "search-incomplete",
      rangeLeft: false,
      search: { top: link("w5b", "4997"), again: [link("w5b", "4997")] },
      foreign: [],
    });
  });

  it("in the wallet's list, which holds none, is out of the reader's form: unparseable at the call that begins there", async () => {
    const reader = ledger([{ hash: "w5b", form: "run", seqno: 9, finality: 0, mc: 90n, lt: "4997" }]);
    expect(await exactTvm.status(REF, reader, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});

describe("a transaction the index gives without a member the read takes", () => {
  it("without the account's state before or after it: the index does not hold it, history-gap where the call begins", async () => {
    // TON Center fills `account_state_before` and `account_state_after` from the states it holds, and gives only their
    // hash where it holds none (ton-indexer `index/crud/crud_transactions.go`): every call answers alike.
    const txs: LedgerTx[] = [
      { hash: "in0", form: "incoming", mc: 95n, lt: "5000" },
      { hash: "u1", form: "incoming", mc: 94n, lt: "4999", unlinked: true },
    ];
    const first = await exactTvm.status(REF, ledger(txs), Q);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { top: link("in0", "5000"), next: link("u1", "4999") }, foreign: [] });
    const { reader, asked } = asking(ledger(txs));
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, reader, { ...Q, search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
    expect(asked).toEqual(["u1"]);
  });

  it("without its masterchain block or its predecessor: out of the reader's form, unparseable", async () => {
    const reader = ledger([{ hash: "in0", form: "incoming", mc: 95n, lt: "5000" }]);
    const { mcSeqno: _m, ...noBlock } = (await reader.transactions(REF.wallet, link("in0", "5000"), 1))[0]!;
    expect(await exactTvm.status(REF, edited(reader, () => noBlock as TonTx), Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    const { prev: _p, ...noPrev } = (await reader.transactions(REF.wallet, link("in0", "5000"), 1))[0]!;
    expect(await exactTvm.status(REF, edited(reader, () => noPrev as TonTx), Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("an extension's action without its inbound message's source: out of the reader's form, unparseable", async () => {
    const reader = ledger([{ hash: "x1", form: "extension", mc: 95n, lt: "5000" }]);
    const noSource = edited(reader, ({ inSource: _s, ...t }) => t as TonTx);
    expect(await exactTvm.status(REF, noSource, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });

  it("the request found by its body hash, run with nothing sent, without its states: history-gap", async () => {
    // The read must tell a run that sent nothing, which consumed the number, from a request the wallet refused for its
    // signature, which did not: only the account's data hash before and after it tells them apart.
    const reader = ledger([{ hash: "w5", form: "request", sends: "nothing", unlisted: true }]);
    const noStates: TvmReader = { ...reader, byInBody: async (b) => (await reader.byInBody(b)).map(({ before: _b, after: _a, ...t }) => t as TonTx) };
    expect(await exactTvm.status(REF, noStates, Q)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("an active wallet whose state the index gives without its number holds nothing: the list read to its end is whole", async () => {
    // The read held the search for as long as the index gave the state so, past the validity: search-incomplete.
    const expired = { head: VU + 100, indexed: { ...stated, utime: VU + 100 }, wallet: { ...W5, seqno: null } };
    const reader = ledger([{ hash: "in0", form: "incoming", mc: 95n, lt: "5000" }], expired);
    expect(await exactTvm.status(REF, reader, Q)).toEqual({ state: "pending", reason: "absence-unproven", rangeLeft: false, search: { top: link("in0", "5000") }, foreign: [] });
  });
});

describe("a link of the wallet's list that does not hold", () => {
  it("a page that answers another transaction than the one the index named: history-gap where the call begins", async () => {
    // The index named the wallet's last transaction and answered its page from the one below it: it does not hold the
    // transaction it named, on every call alike.
    const txs: LedgerTx[] = [
      { hash: "t0", form: "incoming", mc: 95n, lt: "5000" },
      { hash: "t1", form: "incoming", mc: 94n, lt: "4999" },
    ];
    const reader = ledger(txs);
    const below: TvmReader = { ...reader, transactions: async (account, _from, limit) => reader.transactions(account, link("t1", "4999"), limit) };
    expect(await exactTvm.status(REF, below, Q)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("a page that leaves out a predecessor: the search ends there, and the call that begins there is unreadable", async () => {
    const txs: LedgerTx[] = [
      { hash: "t0", form: "incoming", mc: 95n, lt: "5000" },
      { hash: "t1", form: "incoming", mc: 94n, lt: "4999" },
      { hash: "t2", form: "incoming", mc: 93n, lt: "4998" },
    ];
    const reader = ledger(txs);
    const leavesOut: TvmReader = { ...reader, transactions: async (account, from, limit) => (await reader.transactions(account, from, limit)).filter((t) => t.hash !== "t1") };
    const first = await exactTvm.status(REF, leavesOut, Q);
    expect(first).toEqual({ state: "pending", reason: "search-incomplete", rangeLeft: true, search: { top: link("t0", "5000"), next: link("t1", "4999") }, foreign: [] });
    const search = (first as { search: TvmSearch }).search;
    expect(await exactTvm.status(REF, leavesOut, { ...Q, search })).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });

  it("a page of another account's transactions: out of the reader's form, unparseable", async () => {
    const reader = ledger([{ hash: "t0", form: "incoming", mc: 95n, lt: "5000" }]);
    const elsewhere = edited(reader, (t) => ({ ...t, account: `0:${"77".repeat(32)}` }));
    expect(await exactTvm.status(REF, elsewhere, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
  });
});
