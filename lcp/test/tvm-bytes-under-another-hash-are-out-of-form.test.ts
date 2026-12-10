// x402/exact/tvm reads the request the reference names by TON Center's lookup of the transactions that took a message
// whose body has the request's representation hash (`byInBody`), and reads each one it gives as that request, the one
// presented. The read holds each to the hash it asked by: a transaction whose inbound body hashes elsewhere is another
// request's, which an index, a proxy or an answer matched to another request can give, and is out of the reader's form.
// The constructed ledger of tvm-ledger.ts answers, under the presented request's body hash, a real run of another
// request of the wallet's key at the signed number.
import { Cell } from "@ton/core";
import { describe, expect, it } from "vitest";
import { exactTvm, type TvmReader, type TvmRef } from "../src/tvm.js";
import { TVM_V, ledgerReader, type LedgerSpec } from "./tvm-ledger.js";

const REF: TvmRef = TVM_V.V4.ref;
const Q = { act: "payment", finality: "finalized" } as const;
const VU = REF.validUntil;
const SPEC: Omit<LedgerSpec, "txs"> = { head: VU - 100, indexed: { first: 1n, last: 50n, utime: VU - 100 }, wallet: { status: "active", code: "w5", seqno: REF.seqno + 1 } };
const hashOf = (boc: Uint8Array | null): string => `0x${Cell.fromBoc(Buffer.from(boc!))[0]!.hash().toString("hex")}`;

describe("x402/exact/tvm: the lookup by the request's body hash answering another request's run", () => {
  it("the presented request's own run, its body of that hash, settles, presented", async () => {
    const reader = ledgerReader({ ...SPEC, txs: [{ hash: "w5", form: "request" }] });
    const found = await reader.byInBody(REF.requestBodyHash);
    expect(found.map((t) => hashOf(t.inBody))).toEqual([REF.requestBodyHash]);
    expect(await exactTvm.status(REF, reader, Q)).toMatchObject({ state: "settled", transaction: "w5", presented: "yes" });
  });

  it("another request's run given under the hash is out of form, unparseable, never the request presented", async () => {
    const ledger = ledgerReader({ ...SPEC, txs: [{ hash: "w5b", form: "run", seqno: REF.seqno }] });
    const [run] = await ledger.transactions(REF.wallet, { hash: "w5b", lt: "1000" }, 1);
    expect(hashOf(run!.inBody)).not.toBe(REF.requestBodyHash);
    // Listed alone, the run at the signed number is the act, which another request than the one presented made.
    expect(await exactTvm.status(REF, ledger, Q)).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
    const swapped: TvmReader = { ...ledger, byInBody: async (b) => (b === REF.requestBodyHash ? [run!] : []) };
    expect(await exactTvm.status(REF, swapped, Q)).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });

  it("a run given under the hash with no inbound body is out of form, unparseable", async () => {
    const ledger = ledgerReader({ ...SPEC, txs: [{ hash: "w5", form: "request" }] });
    const [own] = await ledger.byInBody(REF.requestBodyHash);
    const bodiless: TvmReader = { ...ledger, byInBody: async (b) => (b === REF.requestBodyHash ? [{ ...own!, inBody: null }] : []) };
    expect(await exactTvm.status(REF, bodiless, Q)).toMatchObject({ state: "unreadable", reason: "unparseable" });
  });
});
