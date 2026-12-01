// The EVM reader's log search against endpoints that bound a call's range, limit its rate, or answer from a node behind
// the range: each endpoint here is a small model that answers with the status and body a public endpoint was recorded
// answering (test/fixtures/evm-recorded-refusals.json), at the threshold that endpoint showed.
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ReaderError, type EvmReader, type Hex } from "@integraledger/lcp/evm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evmReader, forgetEndpoints, LOG_CALLS_MAX, Refusal, rpcCall } from "../src/modules/evm/node.js";

const RECORDED = JSON.parse(readFileSync(new URL("./fixtures/evm-recorded-refusals.json", import.meta.url), "utf8")) as {
  answers: { method: string; status: number; retryAfter?: string; body: string; want: { kind: string; why?: string; span?: string } }[];
};
const recorded = (text: string, status?: number) => {
  const a = RECORDED.answers.find((x) => x.body.includes(text) && (status === undefined || x.status === status));
  if (a === undefined) throw new Error(`no recorded answer holds ${text}`);
  return a;
};

const ESCROW = `0x${"e5".repeat(20)}` as Hex;
const TOPIC = `0x${"aa".repeat(32)}` as Hex;
const hex = (n: bigint | number) => `0x${n.toString(16)}`;

/** What an endpoint answers a call: a result, or a recorded refusal. */
type Answer = { result: unknown } | { status: number; body: string; retryAfter?: string };
interface Endpoint {
  url: string;
  /** Each `eth_getLogs` call received: its range, and whether it was answered with logs. */
  asked: { from: bigint; to: bigint; ok: boolean }[];
  close(): Promise<void>;
}

/**
 * An endpoint whose chain holds one log of the filter in each block of `logsAt`, with its head at `head` and its
 * finalized block at `finalized`; `refuse` gives the refusal for a log query, where it refuses it.
 */
async function endpoint(o: { head: bigint; finalized: bigint; logsAt: readonly bigint[]; refuse: (from: bigint, to: bigint, nth: number) => Answer | undefined }): Promise<Endpoint> {
  const asked: Endpoint["asked"] = [];
  const answer = (method: string, params: unknown[]): Answer => {
    if (method === "eth_getBlockByNumber") {
      const tag = String(params[0]);
      const n = tag === "finalized" ? o.finalized : tag.startsWith("0x") ? BigInt(tag) : o.head;
      return { result: { number: hex(n), timestamp: hex(1_700_000_000n + n) } };
    }
    if (method !== "eth_getLogs") return { status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32601, message: `no ${method}` } }) };
    const f = params[0] as { fromBlock: string; toBlock: string };
    const [from, to] = [BigInt(f.fromBlock), BigInt(f.toBlock)];
    const refusal = o.refuse(from, to, asked.length);
    asked.push({ from, to, ok: refusal === undefined });
    if (refusal !== undefined) return refusal;
    return {
      result: o.logsAt
        .filter((b) => b >= from && b <= to)
        .map((b) => ({ address: ESCROW, topics: [TOPIC], data: "0x", transactionHash: `0x${b.toString(16).padStart(64, "0")}`, blockNumber: hex(b), logIndex: "0x0" })),
    };
  };
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const call = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { id: number; method: string; params: unknown[] };
      const a = answer(call.method, call.params);
      if ("result" in a) {
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: a.result }));
      } else {
        res.writeHead(a.status, { "content-type": "application/json", ...(a.retryAfter === undefined ? {} : { "retry-after": a.retryAfter }) }).end(a.body);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    asked,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}

let node: Endpoint | undefined;
beforeEach(() => forgetEndpoints());
afterEach(async () => {
  await node?.close();
  node = undefined;
});
const readerOf = (e: Endpoint): EvmReader => evmReader("eip155:8453", e.url, performance.now() + 20_000);
const logsOf = (r: EvmReader, from: bigint, to: bigint) => r.logs!({ address: ESCROW, topics: [TOPIC], fromBlock: from, toBlock: to });
/** An endpoint that takes at most `most` blocks a log query, and refuses a wider one as recorded. */
const bounded = (most: bigint, as: Answer) => (from: bigint, to: bigint) => (to - from + 1n > most ? as : undefined);

describe("the EVM reader, on what endpoints were recorded answering", () => {
  it.each(RECORDED.answers.map((a) => [a.body.replace(/\s+/g, " ").slice(0, 150), a] as const))("takes recorded answer %# as the endpoint meant it: %s", async (_text, a) => {
    node = await endpoint({ head: 100n, finalized: 100n, logsAt: [], refuse: () => ({ status: a.status, body: a.body }) });
    const e = await rpcCall(node.url, "eth_getLogs", [{ topics: [TOPIC], fromBlock: "0x1", toBlock: "0x2" }], performance.now() + 5_000).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReaderError);
    const got = e as Refusal;
    expect({ kind: got.kind, ...(got.why === undefined ? {} : { why: got.why }), ...(got.span === undefined ? {} : { span: got.span.toString() }) }).toEqual(a.want);
  });

  /** The kind of `ReaderError` each recorded answer of `why` is taken as, by its text. */
  const kindsOf = async (why: string) => {
    const kinds: [string, string][] = [];
    for (const a of RECORDED.answers.filter((x) => x.want.why === why)) {
      const e = await endpoint({ head: 100n, finalized: 100n, logsAt: [], refuse: () => ({ status: a.status, body: a.body }) });
      const got = await rpcCall(e.url, "eth_getLogs", [{ topics: [TOPIC], fromBlock: "0x1", toBlock: "0x2" }], performance.now() + 5_000).catch((x: unknown) => x);
      await e.close();
      kinds.push([`${a.status} ${a.body.replace(/\s+/g, " ").slice(0, 110)}`, got instanceof ReaderError ? got.kind : String(got)]);
    }
    return kinds;
  };

  it("takes no recorded rate limit as a range too large, which a caller would answer by asking for less", async () => {
    const kinds = await kindsOf("rate");
    expect(kinds.length).toBeGreaterThanOrEqual(8);
    expect(kinds.filter(([, kind]) => kind !== "transport")).toEqual([]);
  });

  it("takes every recorded refusal of a log query's range or size as too-large, the bound stated in the error's data among them", async () => {
    const kinds = await kindsOf("range");
    expect(kinds.length).toBeGreaterThanOrEqual(12);
    expect(kinds.filter(([, kind]) => kind !== "too-large")).toEqual([]);
  });
});

describe("the EVM reader's log search adapts its range to the endpoint's answer", () => {
  for (const [name, most, text, status] of [
    ["200 blocks a call, refused with HTTP 413", 200n, "eth_getLogs is limited to a 200 range", 413],
    ["1,000 blocks a call, the bound stated in the error's data", 1000n, "Block range too large: maximum 1000 blocks", 200],
    ["100 blocks a call, refused with HTTP 400", 100n, "ranges over 100 blocks", 400],
  ] as const) {
    it(`reads 2,000 blocks from an endpoint that takes ${name}, and asks no wider range of it again`, async () => {
      const a = recorded(text, status);
      node = await endpoint({ head: 50_000n, finalized: 40_000n, logsAt: [10_001n, 10_950n, 11_999n, 12_000n], refuse: bounded(most, a) });
      const got = await logsOf(readerOf(node), 10_001n, 12_000n);
      expect(got.map((l) => l.blockNumber)).toEqual([10_001n, 10_950n, 11_999n, 12_000n]);
      // One call refused, then the range in calls of the bound the endpoint stated.
      expect(node.asked.filter((q) => !q.ok)).toEqual([{ from: 10_001n, to: 12_000n, ok: false }]);
      expect(node.asked.filter((q) => q.ok)).toHaveLength(Number(2000n / most));
      expect(node.asked.every((q) => !q.ok || q.to - q.from + 1n <= most)).toBe(true);
      // Another reader of the endpoint, another range: nothing is refused.
      node.asked.length = 0;
      await logsOf(readerOf(node), 20_001n, 22_000n);
      expect(node.asked.filter((q) => !q.ok)).toEqual([]);
      expect(node.asked).toHaveLength(Number(2000n / most));
    });
  }

  it("halves a range an endpoint refuses without stating its bound, for that call alone", async () => {
    const a = recorded("logs matched by query exceeds limit of 10000");
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [10_001n, 12_000n], refuse: bounded(600n, a) });
    const got = await logsOf(readerOf(node), 10_001n, 12_000n);
    expect(got.map((l) => l.blockNumber)).toEqual([10_001n, 12_000n]);
    expect(node.asked.filter((q) => !q.ok).map((q) => q.to - q.from + 1n)).toEqual([2000n, 1000n]);
    expect(node.asked.filter((q) => q.ok).map((q) => q.to - q.from + 1n)).toEqual([500n, 500n, 500n, 500n]);
    // The size of an answer bounds one filter's query, not the endpoint: the next call starts from the range asked.
    node.asked.length = 0;
    await logsOf(readerOf(node), 30_001n, 30_500n);
    expect(node.asked).toEqual([{ from: 30_001n, to: 30_500n, ok: true }]);
  });

  it(`rejects too-large, asking nothing more, a range that takes more than ${LOG_CALLS_MAX} calls of the endpoint's bound, so that a caller that pages asks for less`, async () => {
    const a = recorded("eth_getLogs is limited to a 200 range", 413);
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [], refuse: bounded(200n, a) });
    const first = await logsOf(readerOf(node), 10_001n, 20_000n).catch((x: unknown) => x);
    expect(first).toMatchObject({ kind: "too-large" });
    expect(node.asked).toHaveLength(1);
    const second = await logsOf(readerOf(node), 10_001n, 20_000n).catch((x: unknown) => x);
    expect(second).toMatchObject({ kind: "too-large" });
    expect(node.asked).toHaveLength(1);
    await logsOf(readerOf(node), 10_001n, 12_500n);
    expect(node.asked.filter((q) => q.ok)).toHaveLength(13);
  });
});

describe("the EVM reader's reading of a refusal's words (constructed wordings, not recorded ones)", () => {
  const refusalOf = async (error: { code: number; message: string }) => {
    const e = await endpoint({ head: 100n, finalized: 100n, logsAt: [], refuse: () => ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, error }) }) });
    const got = await rpcCall(e.url, "eth_getLogs", [{ topics: [TOPIC], fromBlock: "0x1", toBlock: "0x2" }], performance.now() + 5_000).catch((x: unknown) => x);
    await e.close();
    return got as Refusal;
  };

  it("reads thousands written with a k, takes no count of results for a span of blocks, and no revert reason for a limit", async () => {
    expect(await refusalOf({ code: -32602, message: "Log response size exceeded. You can make eth_getLogs requests with up to a 2K block range" })).toMatchObject({ kind: "too-large", why: "range", span: 2000n });
    const results = await refusalOf({ code: -32005, message: "query exceeds maximum 10000 results" });
    expect(results).toMatchObject({ kind: "too-large", why: "range" });
    expect(results.span).toBeUndefined();
    expect(await refusalOf({ code: -32602, message: "block range exceeds request limit of 500" })).toMatchObject({ kind: "too-large", why: "range" });
    expect(await refusalOf({ code: -32005, message: "project ID request rate exceeded" })).toMatchObject({ kind: "transport", why: "rate" });
    const reverted = await refusalOf({ code: 3, message: "execution reverted: rate limit exceeded" });
    expect(reverted).toMatchObject({ kind: "transport" });
    expect(reverted.why).toBeUndefined();
  });

  it(`makes no more than ${LOG_CALLS_MAX} calls for one range, also where the bound is learnt after a call was answered`, async () => {
    const a = recorded("logs matched by query exceeds limit of 10000");
    // The first 1,000 blocks are answered whole; past them the endpoint takes 10 blocks a query, and states no bound.
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [], refuse: (from, to) => (to > 11_000n && to - from + 1n > 10n ? a : undefined) });
    forgetEndpoints();
    const e = await logsOf(readerOf(node), 10_001n, 20_000n).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "too-large" });
    expect(node.asked.filter((q) => q.ok).length).toBeLessThanOrEqual(Number(LOG_CALLS_MAX));
  });
});

describe("the EVM reader's log search tells a rate limit from a range limit", () => {
  for (const [text, status] of [
    ["\"request limit reached\"", 429],
    ["\"request limit reached\"", 200],
    ["\"rate limit exceeded\"", 429],
    ["Rate limit exceeded. To obtain", 429],
    ["Too Many Requests", 429],
  ] as const) {
    it(`pauses and asks the same range again where the endpoint answers HTTP ${status} ${text}, and never a smaller one`, async () => {
      const a = recorded(text, status);
      node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [10_500n], refuse: (_f, _t, nth) => (nth < 2 ? a : undefined) });
      const began = performance.now();
      const got = await logsOf(readerOf(node), 10_001n, 12_000n);
      expect(got.map((l) => l.blockNumber)).toEqual([10_500n]);
      expect(node.asked).toEqual([
        { from: 10_001n, to: 12_000n, ok: false },
        { from: 10_001n, to: 12_000n, ok: false },
        { from: 10_001n, to: 12_000n, ok: true },
      ]);
      // Two pauses: 250 ms, then 500 ms.
      expect(performance.now() - began).toBeGreaterThanOrEqual(700);
    });
  }

  it("waits as long as the endpoint's Retry-After says, and gives the refusal as transport where that is past the read's deadline", async () => {
    const a = recorded("\"request limit reached\"", 429);
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [10_500n], refuse: (_f, _t, nth) => (nth < 1 ? { ...a, retryAfter: "1" } : undefined) });
    const began = performance.now();
    expect(await logsOf(readerOf(node), 10_001n, 12_000n)).toHaveLength(1);
    expect(performance.now() - began).toBeGreaterThanOrEqual(1_000);
    await node.close();
    forgetEndpoints();
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [10_500n], refuse: () => ({ ...a, retryAfter: "600" }) });
    const e = await logsOf(readerOf(node), 10_001n, 12_000n).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "transport", why: "rate" });
    expect(node.asked).toHaveLength(1);
  });

  it("asks the same range again, never a smaller one, where the node that answered is behind the range, and gives transport where every answer is", async () => {
    const a = recorded("block range extends beyond current head block: requested");
    // Every other call is answered by a node behind the range.
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [12_000n], refuse: (_f, _t, nth) => (nth % 2 === 0 ? a : undefined) });
    expect((await logsOf(readerOf(node), 10_001n, 12_000n)).map((l) => l.blockNumber)).toEqual([12_000n]);
    expect(node.asked).toEqual([
      { from: 10_001n, to: 12_000n, ok: false },
      { from: 10_001n, to: 12_000n, ok: true },
    ]);
    await node.close();
    node = await endpoint({ head: 50_000n, finalized: 0n, logsAt: [12_000n], refuse: () => a });
    const e = await logsOf(readerOf(node), 10_001n, 12_000n).catch((x: unknown) => x);
    expect(e).toMatchObject({ kind: "transport", why: "ahead" });
    expect(new Set(node.asked.map((q) => `${q.from}-${q.to}`))).toEqual(new Set(["10001-12000"]));
  });
});

describe("the EVM reader's log search across calls", () => {
  // NOT FIXED, kept as the failing test of it: a search over a range one call cannot finish starts again at its first
  // page on the next call. The reader keeps no page it read, since an endpoint whose nodes are at different heads can
  // answer a range from a node that does not hold it yet, and a page kept from such an answer would never be read
  // again. The progress belongs in the caller's own search position, which the escrow's read does not keep.
  it.fails("goes on, on the next call, from the page a rate limit stopped the last at", async () => {
    const a = recorded("\"request limit reached\"", 429);
    // The endpoint allows six log queries, then refuses every one until the test lets it go on.
    let limited = true;
    node = await endpoint({ head: 50_000n, finalized: 40_000n, logsAt: [10_001n, 21_000n, 29_999n], refuse: (_f, _t, nth) => (limited && nth >= 6 ? { ...a, retryAfter: "600" } : undefined) });
    // A search of 20,000 blocks, 2,000 a call, as the escrow's read asks it.
    const search = async (r: EvmReader) => {
      const found: bigint[] = [];
      for (let lo = 10_001n; lo <= 30_000n; lo += 2_000n) found.push(...(await logsOf(r, lo, lo + 1_999n)).map((l) => l.blockNumber));
      return found;
    };
    await expect(search(readerOf(node))).rejects.toMatchObject({ kind: "transport", why: "rate" });
    expect(node.asked.filter((q) => q.ok)).toHaveLength(6);
    limited = false;
    node.asked.length = 0;
    expect(await search(readerOf(node))).toEqual([10_001n, 21_000n, 29_999n]);
    // The six pages read before are not asked again: the four left are.
    expect(node.asked.map((q) => q.from)).toEqual([22_001n, 24_001n, 26_001n, 28_001n]);
  });
});
