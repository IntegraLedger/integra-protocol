// The TON read made by the request the reference names (`byRequest`), on two payments of one W5 wallet under one H.
// The recorded reads (fixtures/tvm-two-payments-one-hash.json) replay what one index answered, call by call: the
// requests are the stock @x402/tvm client's, run by @ton/sandbox; the index answers were written from the sandbox's
// record, not by a TON Center node. The constructed ledger (tvm-ledger.ts) arranges the cases that recording holds none of.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTvm, type TonTx, type TvmReader, type TvmRef } from "../src/tvm.js";
import { ledgerReader, TVM_REF, type LedgerSpec } from "./tvm-ledger.js";

interface Call {
  call: string;
  args: unknown[];
  answer: unknown;
}
interface Recorded {
  ref: TvmRef;
  first: string;
  second?: string;
  calls: Call[];
}
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/tvm-two-payments-one-hash.json", import.meta.url), "utf8")) as Record<string, Recorded>;
const Q = { act: "payment", finality: "finalized" } as const;

const bytes = (b: string | null) => (b === null ? null : Uint8Array.from(Buffer.from(b, "base64")));
function txOf(t: Record<string, unknown> | null): TonTx | null {
  if (t === null) return null;
  const outMsgs = (t["outMsgs"] as { hash: string; opcode: number | null; body: string | null }[]).map((m) => ({ ...m, body: bytes(m.body) }));
  return { ...(t as unknown as TonTx), inBody: bytes(t["inBody"] as string | null), outMsgs, mcSeqno: t["mcSeqno"] === null ? null : BigInt(t["mcSeqno"] as string) };
}
/** Answers each call with the recorded answer to the same arguments; a call the recording does not hold rejects. */
function replay(r: Recorded): TvmReader {
  const answer = (call: string, args: unknown[]): unknown => {
    const c = r.calls.find((x) => x.call === call && JSON.stringify(x.args) === JSON.stringify(args));
    if (c === undefined) throw new Error(`not recorded: ${call} ${JSON.stringify(args)}`);
    return c.answer;
  };
  const list = (call: string) => async (...args: unknown[]) => (answer(call, args) as Record<string, unknown>[]).map((t) => txOf(t)!);
  return {
    network: r.ref.network,
    byInBody: list("byInBody") as TvmReader["byInBody"],
    byInMessage: list("byInMessage") as TvmReader["byInMessage"],
    transactions: list("transactions") as TvmReader["transactions"],
    byHash: async (h) => txOf(answer("byHash", [h]) as Record<string, unknown> | null),
    headUtime: async () => answer("headUtime", []) as number,
    indexed: async () => {
      const i = answer("indexed", []) as { first: string; last: string; utime: number } | null;
      return i === null ? null : { first: BigInt(i.first), last: BigInt(i.last), utime: i.utime };
    },
    walletState: async (a) => answer("walletState", [a]) as Awaited<ReturnType<TvmReader["walletState"]>>,
    jettonMaster: async (jw) => answer("jettonMaster", [jw]) as string,
    jettonWallet: async (m, o) => answer("jettonWallet", [m, o]) as string,
  };
}

describe("x402/exact/tvm status read by the request the reference names", () => {
  const landed = FIXTURE["second-payment-landed"]!;
  const unsent = FIXTURE["second-payment-unsent"]!;

  it("settles on the second payment's own run, not the first payment under H, where the second landed", async () => {
    const got = await exactTvm.status({ ...landed.ref, byRequest: true }, replay(landed), Q);
    expect(got).toMatchObject({ state: "settled", transaction: landed.second, presented: "yes" });
    // The first payment is also an act of the payer under H, under another sequence number; the answer settles on the
    // request it is read by and names the other in no answer (read-status rules 7 and 15).
    expect(JSON.stringify(got, (_, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(landed.first);
  });

  it("settles the second payment on the first, presented no, where the second was never sent and the first landed", async () => {
    // The first payment is the payer's act carrying H under another sequence number: the act asked about, whatever
    // single-use value it spends (read-status rule 7), never a second act left beside a pending answer.
    const reads: string[] = [];
    const r = replay(unsent);
    const counted: TvmReader = { ...r, transactions: async (...a) => (reads.push("transactions"), r.transactions(...a)) };
    const got = await exactTvm.status({ ...unsent.ref, byRequest: true }, counted, Q);
    expect(reads).not.toHaveLength(0);
    expect(got).toMatchObject({ state: "settled", transaction: unsent.first, presented: "no" });
  });

  it("without byRequest, settles as with it: on the payment presented where it landed, beside the first act under H (read-status rule 15)", async () => {
    expect(await exactTvm.status(landed.ref, replay(landed), Q)).toMatchObject({ state: "settled", transaction: landed.second, presented: "yes" });
    expect(await exactTvm.status(unsent.ref, replay(unsent), Q)).toMatchObject({ state: "settled", transaction: unsent.first, presented: "no" });
  });

  const VU = TVM_REF.validUntil;
  const at = (txs: LedgerSpec["txs"], seqno = TVM_REF.seqno + 1) =>
    ledgerReader({ head: VU - 100, indexed: { first: 1n, last: 50n, utime: VU - 100 }, wallet: { status: "active", code: "w5", seqno }, txs });
  const named = { ...TVM_REF, byRequest: true as const };

  it("settles on another request at the signed number, which consumed the value the payment presented signs", async () => {
    expect(await exactTvm.status(named, at([{ hash: "w5b", form: "run", seqno: TVM_REF.seqno }]), Q)).toMatchObject({ state: "settled", transaction: "w5b", presented: "no" });
  });

  it("keeps a run at another number for which a foreign reason holds, named as a foreign item", async () => {
    const elsewhere = await exactTvm.status(named, at([{ hash: "r0", form: "run", seqno: TVM_REF.seqno - 1, destination: "elsewhere", delivery: "elsewhere" }], TVM_REF.seqno), Q);
    expect(elsewhere.foreign.map((f) => f.transaction)).toEqual(["r0"]);
  });

  it("keeps, under byRequest, a payee's extension carrying H and a run the caller gave, each named as a foreign item", async () => {
    const ext = await exactTvm.status(named, at([{ hash: "x1", form: "extension", source: TVM_REF.payee, mc: 11n }]), Q);
    expect(ext.foreign.map((f) => [f.transaction, f.reason])).toEqual([["x1", "payee-signed"]]);
    const reader = at([{ hash: "r0", form: "run", seqno: TVM_REF.seqno - 1 }], TVM_REF.seqno);
    const listed = await reader.transactions(TVM_REF.wallet, { hash: "r0", lt: "1000" }, 1);
    const { Cell } = await import("@ton/core");
    const runBody = `0x${Cell.fromBoc(Buffer.from(listed[0]!.inBody!))[0]!.hash().toString("hex")}`;
    const { signedHash: _s, ...noSigned } = TVM_REF;
    // Not given, the run at another number carrying H to the payee is the act asked about (read-status rule 7).
    expect(await exactTvm.status(named, reader, Q)).toMatchObject({ state: "settled", transaction: "r0", presented: "no", foreign: [] });
    const given = await exactTvm.status(named, reader, { ...Q, others: [{ ref: { ...noSigned, requestBodyHash: runBody } as TvmRef }] });
    expect(given.foreign.map((f) => [f.transaction, f.reason])).toEqual([["r0", "given"]]);
  });

  it("settles on a retry under H at another number that landed, past the validity of the request named: never failed, never pending", async () => {
    // The request named was never sent, its number not passed, and its validity has passed; the payer's run at another
    // number carrying H to the payee landed. It is the act asked about (read-status rule 7), presented no.
    const lapsed = ledgerReader({ head: VU + 100, indexed: { first: 1n, last: 50n, utime: VU + 100 }, wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno }, txs: [{ hash: "r0", form: "run", seqno: TVM_REF.seqno - 1 }] });
    let listed = 0;
    const counted: TvmReader = { ...lapsed, transactions: async (...a) => (listed++, lapsed.transactions(...a)) };
    for (const ref of [named, TVM_REF]) {
      expect(await exactTvm.status(ref, counted, Q)).toMatchObject({ state: "settled", transaction: "r0", presented: "no", foreign: [] });
    }
    expect(listed).toBeGreaterThan(0);
  });

  it("is unparseable where byRequest is present and not a boolean, with nothing read", async () => {
    let calls = 0;
    const counting = new Proxy(at([]), { get: (t, k) => (typeof t[k as keyof TvmReader] === "function" ? (...a: never[]) => (calls++, (t[k as keyof TvmReader] as (...x: never[]) => unknown)(...a)) : t[k as keyof TvmReader]) });
    expect(await exactTvm.status({ ...TVM_REF, byRequest: "yes" } as unknown as TvmRef, counting, Q)).toEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(calls).toBe(0);
  });
});
