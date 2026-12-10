// The TON expiry read gave no search position where it read the wallet's list to its end, so the next call read the
// list again from the wallet's last transaction. A wallet with more transactions since the position given than one call
// lists answered `search-incomplete` and `absence-unproven` by turns, reading the whole list over again each time. A
// search read to its end now gives the position it reached (read-status rule 19): the next call reads only what landed
// above it, and reads again, by its link, each transaction the answer rests on that the list read before, here the run at
// the signed number that consumed it, so that nothing the list met is lost and the answer does not turn.
import { describe, expect, it } from "vitest";
import { exactTvm, MAX_TVM_LISTED, type TvmReader, type TvmSearch, type TvmStatus } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerTx } from "./tvm-ledger.js";

const REF = TVM_REF;
const VU = REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;
const link = (hash: string, lt: string) => ({ hash, lt });

/** The wallet's list: `incoming` transfers that run nothing, newest first, above the run at the signed number. */
const list = (above: LedgerTx[], incoming: number): LedgerTx[] => [
  ...above,
  ...Array.from({ length: incoming }, (_, i): LedgerTx => ({ hash: `in${i}`, form: "incoming", mc: BigInt(400 - i), lt: String(5000 - i) })),
  // The run at the signed number, its transfer delivered to another account: it consumed the number, not the act.
  { hash: "c", form: "run", seqno: REF.seqno, delivery: "elsewhere", mc: 90n, lt: "4000" },
];

/** A reader over the list, each page the list asks recorded by the transaction it asks from. */
function reading(txs: LedgerTx[]): { reader: TvmReader; asked: string[] } {
  const inner = ledgerReader({ head: VU - 100, indexed: { first: 1n, last: 900n, utime: VU - 100 }, wallet: { status: "active", code: "w5", seqno: REF.seqno + 1 }, txs });
  const asked: string[] = [];
  return { reader: { ...inner, transactions: async (account, from, limit) => (asked.push(from.hash), inner.transactions(account, from, limit)) }, asked };
}
const searchOf = (a: TvmStatus): TvmSearch => (a as { search: TvmSearch }).search;

describe("a TON search read to its end", () => {
  it("gives the position it reached, and keeps the run it rests on: the answer does not turn across calls", async () => {
    const first = await exactTvm.status(REF, reading(list([], 300)).reader, Q);
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete", search: { top: link("in0", "5000"), next: link(`in${MAX_TVM_LISTED}`, String(5000 - MAX_TVM_LISTED)) } });

    // Read on to the list's end: the run consumed the number and delivered elsewhere; the list proves no absence.
    const second = await exactTvm.status(REF, reading(list([], 300)).reader, { ...Q, search: searchOf(first) });
    const reached = { top: link("in0", "5000"), again: [link("c", "4000")] };
    expect(second).toMatchObject({ state: "pending", reason: "absence-unproven", search: reached });
    expect(Object.keys(searchOf(second)).sort()).toEqual(["again", "top"]);
    // The run is not the act and carries H: a foreign item on an answer that is not its own (read-status rule 21).
    expect(second.foreign.map((f) => [f.transaction, f.reason])).toEqual([["c", "other-account"]]);

    // Nothing landed: the list has nothing above its top, and the run is read again by its link alone.
    const third = reading(list([], 300));
    expect(await exactTvm.status(REF, third.reader, { ...Q, search: searchOf(second) })).toEqual(second);
    expect(third.asked).toEqual(["c"]);

    // A retry under H landed above the top: it is the act, read with one page above the top, after the run by its link.
    const retry: LedgerTx = { hash: "a1", form: "run", seqno: REF.seqno + 1, mc: 500n, lt: "6000" };
    const fourth = reading(list([retry], 300));
    expect(await exactTvm.status(REF, fourth.reader, { ...Q, search: searchOf(second) })).toMatchObject({ state: "settled", transaction: "a1", presented: "no" });
    expect(fourth.asked).toEqual(["c", "a1"]);
  });

  it("moves on where more transactions land above its top than one call lists, the run still kept", async () => {
    const reached = { top: link("in0", "5000"), again: [link("c", "4000")] };
    const landed = Array.from({ length: 300 }, (_, i): LedgerTx => ({ hash: `new${i}`, form: "incoming", mc: BigInt(800 - i), lt: String(7000 - i) }));
    const first = await exactTvm.status(REF, reading(list(landed, 10)).reader, { ...Q, search: reached });
    // One call lists the newest MAX_TVM_LISTED above the top; the part below them, down to the old top, is read next.
    expect(first).toMatchObject({ state: "pending", reason: "search-incomplete" });
    expect(searchOf(first)).toEqual({
      top: link("new0", "7000"),
      next: link(`new${MAX_TVM_LISTED}`, String(7000 - MAX_TVM_LISTED)),
      until: link("in0", "5000"),
      again: [link("c", "4000")],
    });
    const second = reading(list(landed, 10));
    const got = await exactTvm.status(REF, second.reader, { ...Q, search: searchOf(first) });
    expect(got).toMatchObject({ state: "pending", reason: "absence-unproven" });
    expect(searchOf(got)).toEqual({ top: link("new0", "7000"), again: [link("c", "4000")] });
    // The run by its link, then the part below the newest: none of the transactions read before is read again.
    expect(second.asked).toEqual(["c", `new${MAX_TVM_LISTED}`]);
  });
});
