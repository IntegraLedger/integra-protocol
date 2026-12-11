// The TON read where the payer's W5 wallet ran more than one act under one H: read-status rule 15's one order, which
// `decide` applies and the read does not choose for. Of the acts at the finality asked for, the answer settles on one
// whose `presented` is `yes`, the request found by its body hash, then on the first that landed. The reference once took
// `byRequest`, which put that request first among the acts; since rule 15's order it changed no answer, and the read no
// longer takes it. The recorded reads (fixtures/tvm-two-payments-one-hash.json) replay what one index answered, call by
// call: the requests are the stock @x402/tvm client's, run by @ton/sandbox; the index answers were written from the
// sandbox's record, not by a TON Center node. The constructed ledger (tvm-ledger.ts) arranges the case that recording
// holds none of.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exactTvm, type TonTx, type TvmReader, type TvmRef } from "../src/tvm.js";
import { ledgerReader, TVM_REF } from "./tvm-ledger.js";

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
/** Answers each call with the recorded answer to the same arguments, each call recorded; one the recording lacks rejects. */
function replay(r: Recorded): { reader: TvmReader; made: string[] } {
  const made: string[] = [];
  const answer = (call: string, args: unknown[]): unknown => {
    made.push(call);
    const c = r.calls.find((x) => x.call === call && JSON.stringify(x.args) === JSON.stringify(args));
    if (c === undefined) throw new Error(`not recorded: ${call} ${JSON.stringify(args)}`);
    return c.answer;
  };
  const list = (call: string) => async (...args: unknown[]) => (answer(call, args) as Record<string, unknown>[]).map((t) => txOf(t)!);
  const reader: TvmReader = {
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
    masterchainRootHash: async (n) => answer("masterchainRootHash", [n.toString()]) as string | null,
    jettonMaster: async (jw) => answer("jettonMaster", [jw]) as string,
    jettonWallet: async (m, o) => answer("jettonWallet", [m, o]) as string,
  };
  return { reader, made };
}

describe("x402/exact/tvm status where the payer ran several acts under one H", () => {
  const landed = FIXTURE["second-payment-landed"]!;
  const unsent = FIXTURE["second-payment-unsent"]!;

  it("settles on the payment presented, its own run, where it landed after another payment under H", async () => {
    const got = await exactTvm.status(landed.ref, replay(landed).reader, Q);
    expect(got).toMatchObject({ state: "settled", transaction: landed.second, presented: "yes" });
    // The first payment is also an act of the payer under H, under another sequence number; the answer settles on the
    // one presented and names the other in no answer (read-status rules 7 and 15).
    expect(JSON.stringify(got, (_, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain(landed.first);
  });

  it("settles on the other payment, presented no, where the payment presented was never sent", async () => {
    // The first payment is the payer's act carrying H under another sequence number: the act asked about, whatever
    // single-use value it spends (read-status rule 7), never a second act left beside a pending answer.
    const { reader, made } = replay(unsent);
    expect(await exactTvm.status(unsent.ref, reader, Q)).toMatchObject({ state: "settled", transaction: unsent.first, presented: "no" });
    expect(made).toContain("transactions");
  });

  it("reads a reference that carries byRequest, of any value, as one without it", async () => {
    // The read once refused a byRequest that is not a boolean, unparseable, with nothing read.
    const bare = await exactTvm.status(landed.ref, replay(landed).reader, Q);
    for (const byRequest of [true, false, "yes"]) {
      const { reader, made } = replay(landed);
      expect(await exactTvm.status({ ...landed.ref, byRequest } as TvmRef, reader, Q)).toEqual(bare);
      expect(made).toContain("byInBody");
    }
  });

  it("settles on a retry under H at another number that landed, past the validity of the request presented: never failed, never pending", async () => {
    // The request presented was never sent, its number not passed, and its validity has passed; the payer's run at another
    // number carrying H to the payee landed. It is the act asked about (read-status rule 7), presented no.
    const VU = TVM_REF.validUntil;
    const lapsed = ledgerReader({
      head: VU + 100,
      indexed: { first: 1n, last: 50n, utime: VU + 100 },
      wallet: { status: "active", code: "w5", seqno: TVM_REF.seqno },
      txs: [{ hash: "r0", form: "run", seqno: TVM_REF.seqno - 1 }],
    });
    let listed = 0;
    const counted: TvmReader = { ...lapsed, transactions: async (...a) => (listed++, lapsed.transactions(...a)) };
    expect(await exactTvm.status(TVM_REF, counted, Q)).toMatchObject({ state: "settled", transaction: "r0", presented: "no", foreign: [] });
    expect(listed).toBeGreaterThan(0);
  });
});
