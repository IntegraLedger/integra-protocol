// A load-balanced Solana endpoint can send lcp's `getSlot` and the `getSignaturesForAddress` that follows it to two
// backends, the second a slot or two behind the first. Asked with `minContextSlot` set to the slot the first gave, the
// second answers JSON-RPC error -32016, "Minimum context slot has not been reached", with the slot it is at in
// `data.contextSlot`. REFUSAL is that answer as Solana mainnet's Alchemy endpoint gave it, recorded verbatim (read-only,
// 30 Nov 2026), one slot behind. The rest of the read is lcp's read of a devnet payment-channel opening replayed from
// lcp/test/fixtures/svm-channel-opens-devnet.json, as in solana-reader.test.ts; here the node answers the search's first
// `getSignaturesForAddress` with the refusal, its `contextSlot` one below the slot asked for, a given number of times.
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
const REFUSAL = { code: -32016, message: "Minimum context slot has not been reached", data: { contextSlot: 475977522 } };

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

/** Devnet's recorded answers, but `getSignaturesForAddress` refused `refusals` times first, one slot behind. */
async function behind(refusals: number, error: typeof REFUSAL | { code: number; message: string } = REFUSAL): Promise<Stub> {
  let refused = 0;
  return stub((_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    if (method === "getSignaturesForAddress" && refused < refusals) {
      refused++;
      const asked = (params[1] as { minContextSlot: number }).minContextSlot;
      return { jsonrpc: "2.0", id, error: "data" in error ? { ...error, data: { contextSlot: asked - 1 } } : error };
    }
    const key = canonical({ method, params });
    return RECORDED.has(key)
      ? { jsonrpc: "2.0", id, result: RECORDED.get(key) }
      : { jsonrpc: "2.0", id, error: { code: -32602, message: `not recorded: ${key}` } };
  });
}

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
const read = (url: string, ms = 10_000) =>
  svmChannelStatus(AT_ISSUE, svmReader(F.network, url, performance.now() + ms), { act: "payment", finality: "finalized" });
const listings = (s: Stub) => s.calls.filter((c) => (c.body as { method: string }).method === "getSignaturesForAddress").length;

describe("a node behind the slot lcp's search asks it to have reached", () => {
  it("asks again where the node answers -32016, and the opening reads as the node answers once it has", async () => {
    node = await behind(2);
    expect(await read(node.url)).toMatchObject({ state: "settled", transaction: MEMO.transaction, presented: "yes" });
    expect(listings(node)).toBe(3);
  });

  // A node behind on every try never lets the search move past where the call began, so the answer is what was read
  // before the search: the lookup of the opening the reference names, which finds it, an act found, settled (read-status
  // rule 19), and never an answer the search's refused pages would have to give.
  it("a node behind on every try never moves the search, and the opening its lookup read settles, within the deadline", async () => {
    node = await behind(Number.MAX_SAFE_INTEGER);
    const t0 = performance.now();
    expect(await read(node.url, 10_000)).toMatchObject({ state: "settled", transaction: MEMO.transaction, presented: "yes" });
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(listings(node)).toBeGreaterThan(1);
    expect(listings(node)).toBeLessThanOrEqual(5);
  });

  it("a node behind ends the asking at the read's deadline", async () => {
    node = await behind(Number.MAX_SAFE_INTEGER);
    const t0 = performance.now();
    expect(await read(node.url, 600)).toMatchObject({ state: "settled", transaction: MEMO.transaction });
    expect(performance.now() - t0).toBeLessThan(1_500);
  });

  it("any other error the node answers is not asked again", async () => {
    node = await behind(1, { code: -32602, message: "Invalid params" });
    expect(await read(node.url)).toMatchObject({ state: "settled", transaction: MEMO.transaction });
    expect(listings(node)).toBe(1);
  });
});
