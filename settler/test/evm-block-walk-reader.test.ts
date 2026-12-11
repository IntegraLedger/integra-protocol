// The EVM reader's `block`, whose hash lcp holds the position at issue to, and its members for lcp's block walk (the
// profile eip155-block-walk): `headers`, one JSON-RPC batch of `eth_getBlockByNumber` a call; `blockReceipts`, `eth_getBlockReceipts`; `raw`, `eth_getRawTransactionByHash`; and the
// receipt by hash, whose logs the walk's label check reads; and the transaction by hash, whose call data a read
// classifies a transaction by. A block's receipts, a receipt and a transaction's call data are as large as the chain
// makes them, so these reads take no bound on an answer's size or on its whole time: each fails only where the node
// sends nothing for the reader's idle timeout, and none starts once the reader's deadline has passed. Each endpoint here
// is a small constructed model of a JSON-RPC node; nothing reaches a network.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { ReaderError, type EvmHeader, type Hex } from "@integraledger/lcp/evm";
import { afterEach, describe, expect, it } from "vitest";
import { evmReader, HEADER_PAGE } from "../src/modules/evm/node.js";
import { NODE_MAX_BYTES } from "../src/http.js";

const hex = (n: bigint | number) => `0x${n.toString(16)}`;
const word = (tag: number, n: bigint): Hex => `0x${tag.toString(16).padStart(2, "0")}${n.toString(16).padStart(62, "0")}` as Hex;
const BLOOM = `0x${"00".repeat(256)}` as Hex;

/** The header the model answers for block `n`. */
const block = (n: bigint) => ({
  number: hex(n),
  hash: word(0xb1, n),
  parentHash: word(0xb1, n - 1n),
  logsBloom: BLOOM,
  receiptsRoot: word(0x5e, n),
  gasUsed: hex(21_000n * n),
  timestamp: hex(1_700_000_000n + n),
  transactions: [],
});

interface Call {
  readonly id: number;
  readonly method: string;
  readonly params: readonly unknown[];
}

/** What the model does with one request body: a JSON value to send at once, or its own writing of the response. */
type Handler = (body: Call | Call[], res: ServerResponse) => unknown;

interface Node {
  readonly url: string;
  readonly bodies: (Call | Call[])[];
  close(): Promise<void>;
}

async function node(handle: Handler): Promise<Node> {
  const bodies: (Call | Call[])[] = [];
  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Call | Call[];
      bodies.push(body);
      const out = handle(body, res);
      if (out !== undefined) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(out));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    bodies,
    close: () => new Promise<void>((resolve) => (server.closeAllConnections(), server.close(() => resolve()))),
  };
}

/** A node that holds blocks 0 to `head` and answers each call of a batch, or a single call, from them. */
const chain = (head: bigint, answered?: number): Handler => (body) => {
  const one = (c: Call) => {
    if (c.method !== "eth_getBlockByNumber") return { jsonrpc: "2.0", id: c.id, error: { code: -32601, message: `the method ${c.method} does not exist/is not available` } };
    const n = BigInt(c.params[0] as string);
    return { jsonrpc: "2.0", id: c.id, result: n > head ? null : block(n) };
  };
  // A node may answer a batch's calls in any order: the reader matches each by its id.
  return Array.isArray(body) ? body.slice(0, answered ?? body.length).map(one).reverse() : one(body);
};

let open: Node | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

/** A reader whose deadline is a minute away, and one whose deadline has passed, which starts no read. */
const ahead = (n: Node, idleMs = 300) => evmReader("eip155:8453", n.url, performance.now() + 60_000, idleMs);
const lapsed = (n: Node, idleMs = 300) => evmReader("eip155:8453", n.url, performance.now() - 1, idleMs);

describe("headers", () => {
  it("asks one JSON-RPC batch of at most HEADER_PAGE blocks from the block asked, and gives each header in order", async () => {
    open = await node(chain(1_000n));
    const got = await ahead(open).headers!(1n, 500n);
    expect(got).toHaveLength(HEADER_PAGE);
    expect(got[0]).toEqual({ number: 1n, hash: word(0xb1, 1n), parentHash: word(0xb1, 0n), logsBloom: BLOOM, receiptsRoot: word(0x5e, 1n), gasUsed: 21_000n });
    expect(got.map((h) => h?.number)).toEqual(Array.from({ length: HEADER_PAGE }, (_, i) => BigInt(i + 1)));
    expect(open.bodies).toHaveLength(1);
    expect((open.bodies[0] as Call[]).map((c) => [c.method, c.params[0], c.params[1]])).toEqual(
      Array.from({ length: HEADER_PAGE }, (_, i) => ["eth_getBlockByNumber", hex(i + 1), false]),
    );
  });

  it("gives null for a block the node does not hold, and no more than the range asked", async () => {
    open = await node(chain(12n));
    const got = await ahead(open).headers!(10n, 14n);
    expect(got.map((h) => (h === null ? null : h.number))).toEqual([10n, 11n, 12n, null, null]);
  });

  it("gives the headers as far as the node answered the batch, from the first", async () => {
    open = await node(chain(1_000n, 30));
    const got = await ahead(open).headers!(1n, 500n);
    expect(got.map((h) => h?.number)).toEqual(Array.from({ length: 30 }, (_, i) => BigInt(i + 1)));
  });

  it("rejects a header answered for another block than the one asked, malformed", async () => {
    open = await node((body) => (body as Call[]).map((c) => ({ jsonrpc: "2.0", id: c.id, result: block(BigInt(c.params[0] as string) + 1n) })));
    const e = await ahead(open).headers!(1n, 1n).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReaderError);
    expect((e as ReaderError).kind).toBe("malformed");
  });
});

describe("block", () => {
  it("gives the block's number, its timestamp and its hash, the hash lcp holds a position at issue to", async () => {
    open = await node(chain(1_000n));
    expect(await ahead(open).block!(7n)).toEqual({ number: 7n, timestamp: 1_700_000_007n, hash: word(0xb1, 7n) });
    expect((open.bodies[0] as Call).params).toEqual(["0x7", false]);
  });

  it("rejects a block answered with no hash, malformed, and one the node does not hold, history", async () => {
    const { hash: _, ...unhashed } = block(7n);
    open = await node((body) => ({ jsonrpc: "2.0", id: (body as Call).id, result: unhashed }));
    const bare = await ahead(open).block!(7n).catch((x: unknown) => x);
    expect([bare instanceof ReaderError, (bare as ReaderError).kind]).toEqual([true, "malformed"]);
    await open.close();
    open = await node(chain(6n));
    const missing = await ahead(open).block!(7n).catch((x: unknown) => x);
    expect([missing instanceof ReaderError, (missing as ReaderError).kind]).toEqual([true, "history"]);
  });
});

describe("blockReceipts", () => {
  const header: EvmHeader = { number: 7n, hash: word(0xb1, 7n), parentHash: word(0xb1, 6n), logsBloom: BLOOM, receiptsRoot: word(0x5e, 7n), gasUsed: 1n };
  /** Ten receipts, each with a log of 512 KiB of data: an answer above 10 MiB, more than twice `NODE_MAX_BYTES`. */
  const receipts = Array.from({ length: 10 }, (_, i) => ({
    transactionHash: word(0x7a, BigInt(i)),
    blockHash: header.hash,
    blockNumber: hex(7n),
    transactionIndex: hex(i),
    type: i === 0 ? "0x7e" : "0x2",
    status: "0x1",
    cumulativeGasUsed: hex(21_000 * (i + 1)),
    logs: [{ address: `0x${"0b".repeat(20)}`, topics: [word(0xaa, BigInt(i))], data: `0x${"ab".repeat(512 * 1024)}` }],
    ...(i === 0 ? { depositNonce: "0x5", depositReceiptVersion: "0x1" } : {}),
  }));

  it("reads an answer larger than any fixed bound, sent in parts over longer than the idle timeout and past the deadline of the reader that began it, whole", async () => {
    open = await node((body, res) => {
      const text = JSON.stringify({ jsonrpc: "2.0", id: (body as Call).id, result: receipts });
      expect(text.length).toBeGreaterThan(2 * NODE_MAX_BYTES);
      res.writeHead(200, { "content-type": "application/json" });
      // Twelve parts, 100 ms apart: 1.1 s in all, against an idle timeout of 300 ms that no gap reaches.
      const size = Math.ceil(text.length / 12);
      let at = 0;
      const next = (): void => {
        res.write(text.slice(at, at + size));
        at += size;
        if (at >= text.length) res.end();
        else setTimeout(next, 100);
      };
      next();
      return undefined;
    });
    const started = performance.now();
    const got = await evmReader("eip155:8453", open.url, performance.now() + 100, 300).blockReceipts!(header);
    expect(performance.now() - started).toBeGreaterThan(1_000);
    expect(open.bodies).toEqual([{ jsonrpc: "2.0", id: 1, method: "eth_getBlockReceipts", params: [header.hash] }]);
    expect(got).toHaveLength(10);
    expect(got![0]).toMatchObject({ transactionHash: word(0x7a, 0n), blockHash: header.hash, type: 0x7e, status: 1, cumulativeGasUsed: 21_000n, depositNonce: 5n, depositReceiptVersion: 1n });
    expect(got![9]!.logs[0]!.data.length).toBe(2 + 2 * 512 * 1024);
  });

  it("fails, timeout, where the node stops sending for longer than the idle timeout", async () => {
    open = await node((_body, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"jsonrpc":"2.0","id":1,"result":[');
      return undefined;
    });
    const e = await ahead(open).blockReceipts!(header).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReaderError);
    expect((e as ReaderError).kind).toBe("timeout");
  });

  it("gives null where the node holds no receipts, and a receipt before Byzantium its state root", async () => {
    open = await node((body) => ({ jsonrpc: "2.0", id: (body as Call).id, result: null }));
    expect(await ahead(open).blockReceipts!(header)).toBeNull();
    await open.close();
    const root = word(0x50, 1n);
    open = await node((body) => ({
      jsonrpc: "2.0",
      id: (body as Call).id,
      result: [{ transactionHash: word(0x7a, 1n), blockHash: header.hash, root, cumulativeGasUsed: "0x5208", logs: [] }],
    }));
    expect(await ahead(open).blockReceipts!(header)).toEqual([{ transactionHash: word(0x7a, 1n), blockHash: header.hash, type: 0, root, cumulativeGasUsed: 21_000n, logs: [] }]);
  });
});

describe("raw, and the receipt by hash", () => {
  const TX = word(0x7a, 3n);

  it("raw gives the signed bytes; null and 0x as the node answers them", async () => {
    let answer: unknown = "0x02F8";
    open = await node((body) => ({ jsonrpc: "2.0", id: (body as Call).id, result: answer }));
    const reader = ahead(open);
    expect(await reader.raw!(TX)).toBe("0x02f8");
    answer = null;
    expect(await reader.raw!(TX)).toBeNull();
    answer = "0x";
    expect(await reader.raw!(TX)).toBe("0x");
    expect(open.bodies.map((b) => (b as Call).method)).toEqual(Array(3).fill("eth_getRawTransactionByHash"));
  });

  it("a node that does not serve eth_getRawTransactionByHash refuses it, transport, never history it lacks", async () => {
    open = await node((body) => ({
      jsonrpc: "2.0",
      id: (body as Call).id,
      error: { code: -32601, message: "the method eth_getRawTransactionByHash does not exist/is not available" },
    }));
    const e = await ahead(open).raw!(TX).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReaderError);
    expect((e as ReaderError).kind).toBe("transport");
  });

  it("the receipt by hash names its block's hash and its index in the block, and is not asked once the deadline has passed", async () => {
    open = await node((body) => ({
      jsonrpc: "2.0",
      id: (body as Call).id,
      result: { transactionHash: TX, status: "0x1", blockNumber: "0x7", blockHash: word(0xb1, 7n), transactionIndex: "0x3", logs: [] },
    }));
    const reader = evmReader("eip155:8453", open.url, performance.now() + 5_000);
    expect(await reader.receipt(TX)).toEqual({ transactionHash: TX, status: 1, blockNumber: 7n, blockHash: word(0xb1, 7n), transactionIndex: 3, logs: [] });
    const e = await lapsed(open).receipt(TX).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ReaderError);
  });
});

describe("the block in hand, finished past the deadline", () => {
  // The walk reads a block's receipts, then, for each receipt that holds an entry, the receipt and the signed bytes by
  // its transaction's hash (the label check). Before lcp 0.9.0's fix the label reads were new requests, refused once the
  // deadline had passed: a block whose receipts alone took the call's budget never passed the label check, and every
  // call ended at it. They are now part of that block's read, as Solana's getBlock finishes the block it reads.
  it("reads the label reads of the block whose receipts it read past the deadline, and starts no other read", async () => {
    const header: EvmHeader = { number: 7n, hash: word(0xb1, 7n), parentHash: word(0xb1, 6n), logsBloom: BLOOM, receiptsRoot: word(0x5e, 7n), gasUsed: 21_000n };
    const TX = word(0x7a, 1n);
    const receipt = { transactionHash: TX, blockHash: header.hash, blockNumber: "0x7", transactionIndex: "0x0", type: "0x2", status: "0x1", cumulativeGasUsed: "0x5208", logs: [] };
    open = await node((body, res) => {
      const c = body as Call;
      if (c.method === "eth_getTransactionReceipt") return { jsonrpc: "2.0", id: c.id, result: receipt };
      if (c.method === "eth_getRawTransactionByHash") return { jsonrpc: "2.0", id: c.id, result: "0x02c0" };
      // The block's receipts, sent in six parts 100 ms apart: past the deadline of the reader that asks for them.
      const text = JSON.stringify({ jsonrpc: "2.0", id: c.id, result: [receipt] });
      res.writeHead(200, { "content-type": "application/json" });
      const size = Math.ceil(text.length / 6);
      let at = 0;
      const next = (): void => {
        res.write(text.slice(at, at + size));
        at += size;
        if (at >= text.length) res.end();
        else setTimeout(next, 100);
      };
      next();
      return undefined;
    });
    const reader = evmReader("eip155:8453", open.url, performance.now() + 100, 300);
    expect(await reader.blockReceipts!(header)).toHaveLength(1);
    expect(await reader.receipt(TX)).toMatchObject({ transactionHash: TX, blockNumber: 7n, transactionIndex: 0 });
    expect(await reader.raw!(TX)).toBe("0x02c0");
    // Another transaction's receipt, and the next block, are new reads: none starts once the deadline has passed.
    for (const read of [() => reader.receipt(word(0x7a, 2n)), () => reader.headers!(8n, 9n)]) {
      const e = await read().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ReaderError);
    }
    // Once the next block is begun, the block before is no longer in hand.
    expect(await reader.receipt(TX).catch((x: unknown) => x)).toBeInstanceOf(ReaderError);
    expect(open.bodies.map((b) => (b as Call).method)).toEqual(["eth_getBlockReceipts", "eth_getTransactionReceipt", "eth_getRawTransactionByHash"]);
  });
});

describe("the block in hand, its classification calls finished with it", () => {
  // lcp classifies the transactions the walk met in a block as part of that block's read, before the walk reads the next:
  // Permit2's bitmap at the block and at the block before it, an EIP-3009 token's domain and a payer's ERC-1271 answer
  // at the block. Before lcp 0.9.0's fix those calls were new requests, refused once the deadline had passed: a Permit2
  // transaction in a block whose receipts took the call's budget was never classified, and every call ended at it. They
  // are now part of that block's read.
  it("sends the calls at the block in hand and the block before it past the deadline, and no other call", async () => {
    const header: EvmHeader = { number: 7n, hash: word(0xb1, 7n), parentHash: word(0xb1, 6n), logsBloom: BLOOM, receiptsRoot: word(0x5e, 7n), gasUsed: 21_000n };
    const TX = word(0x7a, 1n);
    const receipt = { transactionHash: TX, blockHash: header.hash, blockNumber: "0x7", transactionIndex: "0x0", type: "0x2", status: "0x1", cumulativeGasUsed: "0x5208", logs: [] };
    const BITMAP = word(0x00, 1n);
    open = await node((body, res) => {
      const c = body as Call;
      if (c.method === "eth_call") return { jsonrpc: "2.0", id: c.id, result: BITMAP };
      // The block's receipts, sent in six parts 100 ms apart: past the deadline of the reader that asks for them.
      const text = JSON.stringify({ jsonrpc: "2.0", id: c.id, result: [receipt] });
      res.writeHead(200, { "content-type": "application/json" });
      const size = Math.ceil(text.length / 6);
      let at = 0;
      const next = (): void => {
        res.write(text.slice(at, at + size));
        at += size;
        if (at >= text.length) res.end();
        else setTimeout(next, 100);
      };
      next();
      return undefined;
    });
    const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3" as const;
    const DATA = "0x4fe02b44" as const;
    const reader = evmReader("eip155:8453", open.url, performance.now() + 100, 300);
    expect(await reader.blockReceipts!(header)).toHaveLength(1);
    expect(await reader.call(PERMIT2, DATA, 7n)).toBe(BITMAP);
    expect(await reader.call(PERMIT2, DATA, 6n)).toBe(BITMAP);
    // A call at another block, and the next block, are new reads: none starts once the deadline has passed.
    for (const read of [() => reader.call(PERMIT2, DATA, 8n), () => reader.call(PERMIT2, DATA, 5n), () => reader.headers!(8n, 9n)]) {
      expect(await read().catch((x: unknown) => x)).toBeInstanceOf(ReaderError);
    }
    // Once the next block is begun, the block before is no longer in hand.
    expect(await reader.call(PERMIT2, DATA, 7n).catch((x: unknown) => x)).toBeInstanceOf(ReaderError);
    expect(open.bodies.map((b) => [(b as Call).method, ((b as Call).params as unknown[])[1] ?? null])).toEqual([
      ["eth_getBlockReceipts", null],
      ["eth_call", "0x7"],
      ["eth_call", "0x6"],
    ]);
  });
});

describe("the deadline, the point after which no read starts", () => {
  it("no walk read, nor the receipt by hash, is sent once the reader's deadline has passed", async () => {
    open = await node(chain(1_000n));
    const header: EvmHeader = { number: 7n, hash: word(0xb1, 7n), parentHash: word(0xb1, 6n), logsBloom: BLOOM, receiptsRoot: word(0x5e, 7n), gasUsed: 1n };
    const reader = lapsed(open);
    const reads = [
      () => reader.headers!(1n, 5n),
      () => reader.blockReceipts!(header),
      () => reader.raw!(word(0x7a, 3n)),
      () => reader.receipt(word(0x7a, 3n)),
      () => reader.transaction(word(0x7a, 3n)),
    ];
    for (const read of reads) {
      const e = await read().catch((x: unknown) => x);
      expect(e).toBeInstanceOf(ReaderError);
      expect((e as ReaderError).kind).toBe("transport");
    }
    expect(open.bodies).toEqual([]);
  });

  it("the receipt by hash reads an answer larger than NODE_MAX_BYTES, sent in parts past the reader's deadline, whole", async () => {
    const TX = word(0x7a, 3n);
    const receipt = { transactionHash: TX, status: "0x1", blockNumber: "0x7", blockHash: word(0xb1, 7n), transactionIndex: "0x3", logs: [{ address: `0x${"0b".repeat(20)}`, topics: [word(0xaa, 1n)], data: `0x${"ab".repeat(NODE_MAX_BYTES)}` }] };
    open = await node((body, res) => {
      const text = JSON.stringify({ jsonrpc: "2.0", id: (body as Call).id, result: receipt });
      res.writeHead(200, { "content-type": "application/json" });
      const size = Math.ceil(text.length / 6);
      let at = 0;
      const next = (): void => {
        res.write(text.slice(at, at + size));
        at += size;
        if (at >= text.length) res.end();
        else setTimeout(next, 100);
      };
      next();
      return undefined;
    });
    const got = await evmReader("eip155:8453", open.url, performance.now() + 100, 300).receipt(TX);
    expect(got).toMatchObject({ transactionHash: TX, status: 1, blockNumber: 7n, transactionIndex: 3 });
    expect(got!.logs[0]!.data.length).toBe(2 + 2 * NODE_MAX_BYTES);
  });

  // Any contract can emit the payer's `Transfer` from a transaction whose call data is larger than half of NODE_MAX_BYTES,
  // which an L2 without a gas cap per transaction includes: the Permit2 read reads its body. Before lcp 0.9.0's fix the
  // read was capped at NODE_MAX_BYTES and at the deadline, and failed too-large at that transaction on every call.
  it("the transaction by hash reads an answer larger than NODE_MAX_BYTES, sent in parts past the reader's deadline, whole", async () => {
    const TX = word(0x7a, 3n);
    const body = { hash: TX, from: `0x${"0f".repeat(20)}`, to: `0x${"0b".repeat(20)}`, input: `0x${"ab".repeat(NODE_MAX_BYTES)}` };
    open = await node((call, res) => {
      const text = JSON.stringify({ jsonrpc: "2.0", id: (call as Call).id, result: body });
      res.writeHead(200, { "content-type": "application/json" });
      const size = Math.ceil(text.length / 6);
      let at = 0;
      const next = (): void => {
        res.write(text.slice(at, at + size));
        at += size;
        if (at >= text.length) res.end();
        else setTimeout(next, 100);
      };
      next();
      return undefined;
    });
    const got = await evmReader("eip155:8453", open.url, performance.now() + 100, 300).transaction(TX);
    expect(got).toMatchObject({ hash: TX, to: `0x${"0b".repeat(20)}` });
    expect(got!.input.length).toBe(2 + 2 * NODE_MAX_BYTES);
    expect(open.bodies.map((b) => (b as Call).method)).toEqual(["eth_getTransactionByHash"]);
  });
});
