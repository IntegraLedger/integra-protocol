// The TON read did not hold the position at issue to the ledger: the hash the option states was carried and never read,
// so a position that names no block of the ledger started the search all the same. The read now asks the index for the
// root hash of the masterchain block at the position's number, once a search (read-status rules 4 and 19; the profile
// x402-exact-tvm, rule 6, The expiry read): under another root hash the position proves nothing, position-mismatch,
// and an act found stands. A position above the index's final head also dropped the search position the caller gave,
// so that the call after it began the search again (read-status rule 19).
//
// The ledger is constructed (tvm-ledger.ts): an index that states blocks 1 to 500 and serves each masterchain block
// under ROOT_HASH, and the payer's W5 wallet.
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmRef, type TvmSearch } from "../src/tvm.js";
import { counting } from "./fixtures/counting-reader.js";
import { ledgerReader, OTHER_ROOT_HASH, ROOT_HASH, TVM_REF, type LedgerSpec, type LedgerTx } from "./tvm-ledger.js";

const VU = TVM_REF.validUntil;
const Q = { act: "payment", finality: "finalized" } as const;
const REF: TvmRef = { ...TVM_REF, position: { number: 60n, hash: ROOT_HASH } };
/** A run of the wallet's at the signed number, paying the payee under H: the act, not the request presented. */
const ACT: LedgerTx = { hash: "w5b", form: "run", seqno: TVM_REF.seqno, mc: 90n, lt: "5000" };
/** A transfer to the wallet, which runs nothing. */
const IN: LedgerTx = { hash: "in1", form: "incoming", mc: 90n, lt: "5000" };
/** The index past the request's expiry, the wallet's number unmoved and its list as given. */
const lapsed = (txs: LedgerTx[], spec: Partial<LedgerSpec> = {}) =>
  counting(
    ledgerReader({ head: VU + 100, indexed: { first: 1n, last: 500n, utime: VU + 100 }, wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno }, ...spec, txs }),
  );
const unreadable = (reason: string) => ({ state: "unreadable", reason, foreign: [] });

describe("the position at issue of a TON payment", () => {
  it("held: the read asks the block's root hash, and the search position it gives carries the position", async () => {
    const { reader, calls } = lapsed([IN]);
    expect(await exactTvm.status(REF, reader, Q)).toEqual({
      state: "pending",
      reason: "absence-unproven",
      search: { top: { hash: "in1", lt: "5000" }, issued: REF.position },
      rangeLeft: false,
      foreign: [],
    });
    expect(calls.filter((c) => c === "masterchainRootHash")).toHaveLength(1);
  });

  it("under another root hash than the index serves the block under: position-mismatch, and the act found stands", async () => {
    expect(await exactTvm.status(REF, lapsed([IN], { rootHash: OTHER_ROOT_HASH }).reader, Q)).toEqual(unreadable("position-mismatch"));
    expect(await exactTvm.status(REF, lapsed([ACT], { rootHash: OTHER_ROOT_HASH }).reader, Q)).toMatchObject({ state: "settled", transaction: "w5b" });
  });

  it("of a block the index does not hold, or whose read fails: history-gap or transport, and the act found stands", async () => {
    for (const [rootHash, reason] of [[null, "history-gap"], ["reject", "transport"], ["no hash", "unparseable"]] as const) {
      expect([rootHash, await exactTvm.status(REF, lapsed([IN], { rootHash }).reader, Q)]).toEqual([rootHash, unreadable(reason)]);
      expect(await exactTvm.status(REF, lapsed([ACT], { rootHash }).reader, Q)).toMatchObject({ state: "settled", transaction: "w5b" });
    }
  });

  it("carried held by the search position: the block is not read again, and one that carries another position is unparseable", async () => {
    const search: TvmSearch = { top: { hash: "in1", lt: "5000" }, issued: REF.position! };
    const held = lapsed([IN], { rootHash: null });
    expect(await exactTvm.status(REF, held.reader, { ...Q, search })).toEqual({ state: "pending", reason: "absence-unproven", search, rangeLeft: false, foreign: [] });
    expect(held.calls).not.toContain("masterchainRootHash");
    const other = lapsed([IN]);
    const carrying: TvmSearch = { ...search, issued: { number: 60n, hash: OTHER_ROOT_HASH } };
    expect(await exactTvm.status(REF, other.reader, { ...Q, search: carrying })).toEqual(unreadable("unparseable"));
    expect(other.calls).toEqual([]);
  });

  it("above the index's final head: the search position given comes back, and the block is not asked for", async () => {
    const search: TvmSearch = { top: { hash: "in1", lt: "5000" }, again: [{ hash: "in0", lt: "4000" }], issued: REF.position! };
    const behind = lapsed([IN], { indexed: { first: 1n, last: 59n, utime: VU + 100 } });
    expect(await exactTvm.status(REF, behind.reader, { ...Q, search })).toEqual({ state: "pending", reason: "search-incomplete", search, rangeLeft: true, foreign: [] });
    expect(behind.calls).not.toContain("masterchainRootHash");
    expect(behind.calls).not.toContain("transactions");
  });
});
