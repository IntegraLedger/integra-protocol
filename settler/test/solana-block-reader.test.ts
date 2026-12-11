// The settler's Solana reader of a block, `SvmReader.block`, which lcp's read uses to walk the chain's blocks. Its answer
// is read whole for as long as the node keeps sending it: a block's answer is as large and as slow as the chain and the
// node make it, and the configured node is the operator's own. A fixed total deadline, or a fixed byte bound, would fail
// a large or slow block at every call, so the reader aborts only where no byte arrives for the idle time. The block is
// block 531,155,852 of Solana devnet as recorded in lcp/test/fixtures/svm-walk-devnet.json, in the RPC's own form.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { getBase58Decoder } from "@solana/kit";
import { afterEach, describe, expect, it } from "vitest";
import { svmReader } from "../src/modules/solana/reader.js";
import { NODE_TIMEOUT_MS, postJsonWhileActive } from "../src/http.js";
import { stub, type Stub } from "./support.js";

const DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;
const SLOT = 531_155_852;
const FILE = JSON.parse(readFileSync(new URL("../../lcp/test/fixtures/svm-walk-devnet.json", import.meta.url), "utf8")) as { sha256: string; answers: string };
const json = brotliDecompressSync(Buffer.from(FILE.answers, "base64"));
if (createHash("sha256").update(json).digest("hex") !== FILE.sha256) throw new Error("svm-walk-devnet.json: the answers do not hash to sha256");
/** The recorded block, its members as `getBlock` answers them. */
const BLOCK = (JSON.parse(json.toString("utf8")) as { slot: number }[]).find((r) => r.slot === SLOT) as {
  slot: number;
  parentSlot: number;
  previousBlockhash: string;
  blockhash: string;
  transactions: { transaction: [string, "base64"]; meta: { err: unknown } | null }[];
};
/** The payment 2pNakib… of lcp/test/fixtures/svm-search-devnet.json, at index 13 of the block. */
const PAYMENT = "2pNakibeJfb3";

let node: Stub | undefined;
let server: Server | undefined;
afterEach(async () => {
  await node?.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server === undefined ? resolve() : server.close(() => resolve())));
  node = server = undefined;
});

/** A node answering `getBlock` with `answer(id)` as the JSON-RPC envelope. */
async function answering(answer: (id: number) => unknown): Promise<string> {
  node = await stub((_path, body) => answer((body as { id: number }).id));
  return node.url;
}

/**
 * A node that sends `text` in `parts` chunks, `gapMs` apart, the first after `gapMs`; with `stall`, it sends the first
 * chunk and then nothing more.
 */
async function sending(text: string, parts: number, gapMs: number, stall = false): Promise<string> {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      const size = Math.ceil(text.length / parts);
      let at = 0;
      const next = () => {
        if (at >= text.length) return void res.end();
        res.write(text.slice(at, at + size));
        at += size;
        if (!stall) setTimeout(next, gapMs);
      };
      setTimeout(next, gapMs);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server!.address() as { port: number }).port}`;
}

describe("the settler's Solana reader of a block", () => {
  it("reads a recorded devnet block as SvmBlock: its slot, its parent's slot and blockhash, its blockhash, and every transaction with its meta", async () => {
    const url = await answering((id) => ({ jsonrpc: "2.0", id, result: BLOCK }));
    const b = await svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT));
    if ("noBlock" in b) throw new Error("no block");
    expect({ slot: b.slot, parent: b.parent, previousBlockhash: b.previousBlockhash, blockhash: b.blockhash }).toEqual({
      slot: BigInt(SLOT),
      parent: BigInt(BLOCK.parentSlot),
      previousBlockhash: BLOCK.previousBlockhash,
      blockhash: BLOCK.blockhash,
    });
    expect(b.transactions).toHaveLength(BLOCK.transactions.length);
    expect(b.transactions.every((t) => t.slot === BigInt(SLOT))).toBe(true);
    expect(Buffer.from(b.transactions[13]!.wire).toString("base64")).toBe(BLOCK.transactions[13]!.transaction[0]);
    expect(b.transactions[13]!.err).toBeNull();
    const asked = node!.calls[0]!.body as { method: string; params: unknown[] };
    expect(asked).toMatchObject({
      method: "getBlock",
      params: [SLOT, { commitment: "finalized", transactionDetails: "full", encoding: "base64", rewards: false, maxSupportedTransactionVersion: 255 }],
    });
    expect(getBase58Decoder().decode(b.transactions[13]!.wire.subarray(1, 65)).startsWith(PAYMENT)).toBe(true);
  });

  // Solana's `getBlock` with `transactionDetails` `none` answers the block's hashes and slots and no `transactions`
  // member (agave `rpc/src/rpc.rs`, `get_block`; `UiConfirmedBlock`, whose `transactions` is skipped when none): lcp asks
  // so for a block whose hash alone it reads, as the agreement's slot.
  it("asks a block with no transactions where lcp asks for details none, and reads the node's answer, which has no transactions member, as the block with none", async () => {
    const { transactions: _none, ...bare } = BLOCK;
    const url = await answering((id) => ({ jsonrpc: "2.0", id, result: bare }));
    const b = await svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT), "none");
    expect(b).toEqual({ slot: BigInt(SLOT), parent: BigInt(BLOCK.parentSlot), previousBlockhash: BLOCK.previousBlockhash, blockhash: BLOCK.blockhash, transactions: [] });
    expect(node!.calls[0]!.body).toMatchObject({
      method: "getBlock",
      params: [SLOT, { commitment: "finalized", transactionDetails: "none", encoding: "base64", rewards: false, maxSupportedTransactionVersion: 255 }],
    });
  });

  it("reads a transaction the node answers with no meta with its result undefined, and a null result as no block", async () => {
    const noMeta = { ...BLOCK, transactions: BLOCK.transactions.map((t, i) => (i === 0 ? { ...t, meta: null } : t)) };
    const url = await answering((id) => ({ jsonrpc: "2.0", id, result: noMeta }));
    const b = await svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT));
    if ("noBlock" in b) throw new Error("no block");
    expect(b.transactions[0]!.err).toBeUndefined();
    await node!.close();
    const nullUrl = await answering((id) => ({ jsonrpc: "2.0", id, result: null }));
    expect(await svmReader(DEVNET, nullUrl, performance.now() + 10_000).block(BigInt(SLOT))).toEqual({ noBlock: true });
  });

  it("answers no block for each error by which a node says it holds no block at the slot, and rejects on any other", async () => {
    for (const code of [-32001, -32004, -32007, -32009, -32014]) {
      const url = await answering((id) => ({ jsonrpc: "2.0", id, error: { code, message: "no block" } }));
      expect(await svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT)), `code ${code}`).toEqual({ noBlock: true });
      await node!.close();
      node = undefined;
    }
    const url = await answering((id) => ({ jsonrpc: "2.0", id, error: { code: -32015, message: "transaction version not supported" } }));
    await expect(svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT))).rejects.toThrow(/getBlock/);
  });

  it("reads whole a block that the node sends slower than the read's deadline, the bytes still arriving", async () => {
    const text = JSON.stringify({ jsonrpc: "2.0", id: 1, result: BLOCK });
    const url = await sending(text, 8, 100);
    const b = await svmReader(DEVNET, url, performance.now() + 200).block(BigInt(SLOT));
    if ("noBlock" in b) throw new Error("no block");
    expect(b.blockhash).toBe(BLOCK.blockhash);
    expect(b.transactions).toHaveLength(BLOCK.transactions.length);
  });

  it("reads whole an answer larger than the 4 MiB the other node calls take", async () => {
    const big = { ...BLOCK, transactions: Array.from({ length: 120 }, () => BLOCK.transactions).flat() };
    const text = JSON.stringify({ jsonrpc: "2.0", id: 1, result: big });
    expect(text.length).toBeGreaterThan(4 * 1024 * 1024);
    const url = await sending(text, 4, 1);
    const b = await svmReader(DEVNET, url, performance.now() + 10_000).block(BigInt(SLOT));
    if ("noBlock" in b) throw new Error("no block");
    expect(b.transactions).toHaveLength(big.transactions.length);
  });

  it("aborts where no byte arrives for the idle time, before the answer and within it, and sends nothing once the deadline has passed", async () => {
    expect(NODE_TIMEOUT_MS).toBe(5_000);
    const text = JSON.stringify({ jsonrpc: "2.0", id: 1, result: BLOCK });
    const body = { jsonrpc: "2.0", id: 1, method: "getBlock", params: [SLOT] };
    const silent = await sending(text, 1, 10_000);
    await expect(postJsonWhileActive(silent, body, { deadline: performance.now() + 60_000, idleMs: 150 })).rejects.toMatchObject({ code: "timeout" });
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    const stalled = await sending(text, 4, 10, true);
    await expect(postJsonWhileActive(stalled, body, { deadline: performance.now() + 60_000, idleMs: 150 })).rejects.toMatchObject({ code: "timeout" });
    await expect(postJsonWhileActive(stalled, body, { deadline: performance.now() - 1, idleMs: 150 })).rejects.toMatchObject({ code: "spent", sent: false });
  });
});
