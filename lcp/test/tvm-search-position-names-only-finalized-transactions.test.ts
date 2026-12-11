// x402-exact-tvm.md, rule 6, *The search position*: a search position names only finalized transactions. It named the
// wallet's last transaction whatever its finality: a reorganisation that dropped one the index gave as confirmed (TON
// Center's finality 1) left a position the wallet's list never reaches again, so that every later call answered
// `history-gap` and the payment that landed in its place was hidden.
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmRef, type TvmSearch, type TvmStatus } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";

const VU = TVM_REF.validUntil;
const REF: TvmRef = { ...TVM_REF, position: { number: 60n, hash: "ERERERERERERERERERERERERERERERERERERERERERE=" } };
const FIRST: LedgerTx = { hash: "in0", form: "incoming", mc: 70n, lt: "4000" };
const before: LedgerSpec = {
  head: VU - 100,
  indexed: { first: 1n, last: 500n, utime: VU - 100 },
  wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno },
  txs: [],
};
/** The wallet's payment, landed in a block the index has finalized, with no trace of the transaction it dropped. */
const after: LedgerSpec = {
  head: VU + 900,
  indexed: { first: 1n, last: 900n, utime: VU + 900 },
  wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno + 1 },
  txs: [{ hash: "w5b", form: "run", seqno: TVM_REF.seqno, mc: 502n, lt: "5001" }, FIRST],
};
const read = (spec: LedgerSpec, search?: TvmSearch): Promise<TvmStatus> =>
  exactTvm.status(REF, ledgerReader(spec), { act: "payment", finality: "finalized", ...(search === undefined ? {} : { search }) });

describe("a search position names only finalized transactions", () => {
  it("a list read to its end whose last transaction is confirmed and then dropped: the payment in its place settles", async () => {
    const first = await read({ ...before, txs: [{ hash: "gone", form: "incoming", mc: 501n, lt: "5000", finality: 1 }, FIRST] });
    expect(first).toMatchObject({ state: "pending", search: { top: { hash: "in0", lt: "4000" } } });
    expect(await read(after, (first as { search: TvmSearch }).search)).toMatchObject({ state: "settled", transaction: "w5b" });
  });

  it("a payment read at finality 1 and then dropped is in no list of transactions read again", async () => {
    const first = await read({ ...before, txs: [{ hash: "gone", form: "run", seqno: TVM_REF.seqno, mc: 501n, lt: "5000", finality: 1 }, FIRST] });
    expect(first).toMatchObject({ state: "pending", reason: "below-mark", transaction: "gone" });
    expect((first as { search: TvmSearch }).search).toEqual({ top: { hash: "in0", lt: "4000" } });
    expect(await read(after, (first as { search: TvmSearch }).search)).toMatchObject({ state: "settled", transaction: "w5b" });
  });

  it("with no finalized transaction listed there is no position, and none above the one given", async () => {
    const gone: LedgerTx = { hash: "gone", form: "incoming", mc: 501n, lt: "5000", finality: 1 };
    expect("search" in (await read({ ...before, txs: [gone] }))).toBe(false);
    const top = { hash: "in0", lt: "4000" };
    expect(await read({ ...before, txs: [gone, FIRST] }, { top })).toMatchObject({ state: "pending", search: { top } });
  });
});
