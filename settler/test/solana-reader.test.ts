// The settler's Solana reader as lcp's slot-bounded search drives it. A local JSON-RPC node replays the answers Solana
// devnet gave to lcp's read of a payment-channel opening (lcp/test/fixtures/svm-channel-opens-devnet.json, recorded
// from api.devnet.solana.com), and answers only a request equal to one recorded there, members in any order. lcp's
// `svmChannelStatus` reads that opening through the reader: its search asks `getSignaturesForAddress` with
// `minContextSlot` set to the `confirmed` slot the node gave, which lcp holds as a bigint and Solana's JSON-RPC takes as
// a JSON number (a u64).
import { readFileSync } from "node:fs";
import { svmChannelStatus, type SvmRef } from "@integraledger/lcp/svm";
import { afterEach, describe, expect, it } from "vitest";
import { svmReader } from "../src/modules/solana/reader.js";
import { stub, type Stub } from "./support.js";

interface Call {
  request: { method: string; params: unknown[] };
  answer: unknown;
}
const F = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/svm-channel-opens-devnet.json", import.meta.url), "utf8")) as {
  network: SvmRef["network"];
  payee: string;
  reads: { name: string; transaction: string; h: SvmRef["h"]; after: string; channel: string }[];
  calls: Call[];
};
const MEMO = F.reads.find((r) => r.name === "memo")!;

/** JSON with every object's members in name order, so two requests compare by content. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}
const RECORDED = new Map(F.calls.map((c) => [canonical(c.request), c.answer]));

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** A node answering each recorded request with devnet's answer, and any other with a JSON-RPC error. */
async function devnet(): Promise<Stub> {
  return stub((_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    const key = canonical({ method, params });
    return RECORDED.has(key)
      ? { jsonrpc: "2.0", id, result: RECORDED.get(key) }
      : { jsonrpc: "2.0", id, error: { code: -32602, message: `not recorded: ${key}` } };
  });
}

// The opening's read keys, each as the recorded transaction holds it: its signature, the message's digest, its fee
// payer, the open's payer (the account whose signatures devnet listed) and its recent blockhash.
const REF: SvmRef = {
  network: F.network,
  transaction: MEMO.transaction,
  digest: "0x89fd67211d1c7fe75844d9aa6de6a667ed0ced3d3a47d9a729dfc3e60f04d7fd",
  feePayer: "CighYgbVhMNY1UQ91joUg4yLhoYxcGh8ijxTW6FENnjJ",
  payer: "5sb1z5Wg2ugX7zeYecegSMWVNjVUJmWEpiYpqD82os3Y",
  blockhash: "AaNcQEpBWNZBVukp4USeSYtxttZR83VzoB2kE3zjFsmq",
  h: MEMO.h,
  payee: F.payee,
};
// The position at issue the session's challenge states: the slot the recording's search starts after. No read holds
// its hash to the chain yet; the recording's blockhash stands in for it.
const AT_ISSUE = { ...REF, position: { number: BigInt(MEMO.after), hash: "AaNcQEpBWNZBVukp4USeSYtxttZR83VzoB2kE3zjFsmq" } };

describe("the Solana reader under lcp's slot-bounded search", () => {
  it("sends lcp's minContextSlot as the JSON number devnet was asked with, and the opening reads settled", async () => {
    node = await devnet();
    const reader = svmReader(F.network, node.url, performance.now() + 10_000);
    const status = await svmChannelStatus(AT_ISSUE, reader, { act: "payment", finality: "finalized" });
    expect(status).toMatchObject({ state: "settled", transaction: MEMO.transaction, presented: "yes" });
    const asked = node.calls.map((c) => c.body as { method: string; params: unknown[] }).filter((b) => b.method === "getSignaturesForAddress");
    const recorded = F.calls.filter((c) => c.request.method === "getSignaturesForAddress").map((c) => c.request.params);
    expect(asked.map((b) => b.params)).toEqual(recorded);
  });
});
