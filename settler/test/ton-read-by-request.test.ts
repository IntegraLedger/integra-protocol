// The TON module's read of a payment the payer made twice under one H: lcp's recorded reads
// (lcp/test/fixtures/tvm-two-payments-one-hash.json, the stock @x402/tvm client's requests run by @ton/sandbox, the
// index answers written from the sandbox's record, not a TON Center node) replayed call by call through the module's
// `record.read`, the read `/settle` makes where the class's answer is lost and a repeat makes before anything is sent.
// lcp settles among the payer's acts under H by read-status rule 15's one order: the payment presented, found by its
// body hash, first; the first that landed where it is not read.
import { readFileSync } from "node:fs";
import type { TonTx, TvmReader, TvmNetwork } from "@integraledger/lcp/tvm";
import type { FacilitatorTvmSigner } from "@x402/tvm";
import { describe, expect, it } from "vitest";
import { tonModule } from "../src/modules/ton/index.js";

interface Recorded {
  first: string;
  second?: string;
  payment: { payload: unknown; requirements: unknown };
  calls: { call: string; args: unknown[]; answer: unknown }[];
}
const FIXTURE = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/tvm-two-payments-one-hash.json", import.meta.url), "utf8")) as Record<string, Recorded>;
const NETWORK = "tvm:-239" as TvmNetwork;

const bytes = (b: string | null) => (b === null ? null : Uint8Array.from(Buffer.from(b, "base64")));
const txOf = (t: Record<string, unknown>): TonTx => ({
  ...(t as unknown as TonTx),
  inBody: bytes(t["inBody"] as string | null),
  outMsgs: (t["outMsgs"] as { hash: string; opcode: number | null; body: string | null }[]).map((m) => ({ ...m, body: bytes(m.body) })),
  mcSeqno: t["mcSeqno"] === null ? null : BigInt(t["mcSeqno"] as string),
});
/** Answers each call with the recorded answer to the same arguments; a call the recording does not hold rejects. */
function replay(r: Recorded): TvmReader {
  const answer = (call: string, args: unknown[]): unknown => {
    const c = r.calls.find((x) => x.call === call && JSON.stringify(x.args) === JSON.stringify(args));
    if (c === undefined) throw new Error(`not recorded: ${call} ${JSON.stringify(args)}`);
    return c.answer;
  };
  const list = (call: string) => async (...args: unknown[]) => (answer(call, args) as Record<string, unknown>[]).map(txOf);
  return {
    network: NETWORK,
    byInBody: list("byInBody") as TvmReader["byInBody"],
    byInMessage: list("byInMessage") as TvmReader["byInMessage"],
    transactions: list("transactions") as TvmReader["transactions"],
    byHash: async () => null,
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
}
/** The class's signer is never reached by a read. */
const signer = { getAddresses: () => [], getAddressesForNetwork: () => [] } as unknown as FacilitatorTvmSigner;
const readOf = (r: Recorded) =>
  tonModule({ network: NETWORK, signer, reader: replay(r) }).record.read(r.payment as never, { deadline: performance.now() + 60_000 });

describe("the TON module's read of a payment the payer made twice under one H", () => {
  it("is final on the payment's own run, presented, where it landed after another payment under H", async () => {
    const r = FIXTURE["second-payment-landed"]!;
    const got = await readOf(r);
    expect(got).toMatchObject({ outcome: "final", answer: { state: "settled", transaction: r.second, presented: "yes" } });
  });

  it("is final on the other payment, presented no, where the payment presented was never sent", async () => {
    // The other payment is the payer's act carrying H under another sequence number: the act asked about (lcp's
    // read-status rule 7), so the settler sends nothing more under H.
    const r = FIXTURE["second-payment-unsent"]!;
    const got = await readOf(r);
    expect(got).toMatchObject({ outcome: "final", answer: { state: "settled", transaction: r.first, presented: "no" } });
  });
});
