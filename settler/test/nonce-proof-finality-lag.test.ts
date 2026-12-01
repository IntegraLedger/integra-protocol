// The nonce proof (`nonceProof`) on a chain that grows, block by block, under a node that keeps the state of its recent
// blocks only, with the finalized block a fixed number of blocks behind the head. A proof is asked at every block from
// the one in which another transaction took the nonce on, as a repeat at every block would ask it, with the search and
// the anchors kept between proofs. The question: is there any block at which the proof is had.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { keccak256, toHex, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { anchorsIn, nonceProof, registerAnchors } from "../src/modules/evm/nonce-proof.js";

const KEY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const hex = (v: bigint | number) => `0x${v.toString(16)}`;
const blockHash = (n: number) => keccak256(toHex(`block ${n}`));
const OTHER = keccak256(toHex("another"));
/** The block in which another transaction of the key took nonce 0. */
const TAKEN_IN = 300;

interface Node {
  /** The node's latest block. */
  head: number;
  /** How many blocks the finalized block is behind the head. */
  finalityLag: number;
  /** The blocks below the head whose state the node keeps. */
  retention: number;
}

function answer(node: Node, method: string, params: unknown[]): { result: unknown } | { error: { code: number; message: string } } {
  const numberOf = (tag: unknown): number | undefined => {
    if (tag === "finalized") return Math.max(0, node.head - node.finalityLag);
    if (tag === "latest") return node.head;
    if (typeof tag === "string" && tag.startsWith("0x")) return Number(BigInt(tag));
    if (typeof tag === "object" && tag !== null && "blockHash" in tag) {
      const want = (tag as { blockHash: string }).blockHash;
      for (let n = node.head; n >= 0; n--) if (blockHash(n) === want) return n;
    }
    return undefined;
  };
  const block = (n: number, whole: boolean) => ({
    number: hex(n),
    hash: blockHash(n),
    parentHash: n === 0 ? `0x${"00".repeat(32)}` : blockHash(n - 1),
    transactions: n === TAKEN_IN ? [whole ? { hash: OTHER, from: KEY, nonce: "0x0" } : OTHER] : [],
  });
  switch (method) {
    case "eth_getBlockByNumber": {
      const n = numberOf(params[0]);
      return { result: n === undefined || n > node.head ? null : block(n, params[1] === true) };
    }
    case "eth_getBlockByHash": {
      const n = numberOf({ blockHash: params[0] });
      return { result: n === undefined ? null : block(n, params[1] === true) };
    }
    case "eth_getTransactionCount": {
      const n = numberOf(params[1]);
      if (n === undefined || n > node.head) return { error: { code: -32000, message: "header not found" } };
      if (n < node.head - node.retention) return { error: { code: -32000, message: "missing trie node" } };
      return { result: n >= TAKEN_IN ? "0x1" : "0x0" };
    }
    default:
      return { error: { code: -32601, message: `method ${method} not served` } };
  }
}

let server: Server;
let rpc: string;
let node: Node;

beforeEach(async () => {
  node = { head: TAKEN_IN, finalityLag: 0, retention: 0 };
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id, ...answer(node, method, params) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  rpc = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const kept = new Map<string, unknown>();
  registerAnchors(
    rpc,
    anchorsIn(
      {
        get: async (k) => kept.get(k),
        set: async (k, v) => void kept.set(k, v),
        swap: async (k, expected, value) => {
          if (JSON.stringify(kept.get(k)) !== JSON.stringify(expected)) return false;
          kept.set(k, value);
          return true;
        },
      },
      "anchors",
    ),
  );
});

afterEach(async () => {
  registerAnchors(rpc, undefined);
  await new Promise<void>((r) => server.close(() => r()));
});

/**
 * One proof at every block from the one that took the nonce to `blocks` above it, the head when ours was signed being
 * the block before: the first block at which the proof answers, and each reason it gave no answer, counted.
 */
async function everyBlock(blocks: number): Promise<{ answeredAt: number | undefined; reasons: Record<string, number> }> {
  const reasons: Record<string, number> = {};
  for (node.head = TAKEN_IN; node.head <= TAKEN_IN + blocks; node.head++) {
    const p = await nonceProof(rpc, KEY, 0n, [keccak256(toHex("ours"))], { deadline: performance.now() + 5_000, from: BigInt(TAKEN_IN - 1) });
    if (p.answer !== "no-answer") {
      expect(p).toEqual({ answer: "taken-by-another", block: blockHash(TAKEN_IN), transaction: OTHER });
      return { answeredAt: node.head, reasons };
    }
    reasons[p.reason] = (reasons[p.reason] ?? 0) + 1;
  }
  return { answeredAt: undefined, reasons };
}

describe("a proof asked at every block, on a node that keeps the state of its last 128 blocks", () => {
  it("control: is had at the first block at which the finalized block reaches the block that took the nonce, where finality is 64 blocks behind", async () => {
    node.finalityLag = 64;
    node.retention = 128;
    expect((await everyBlock(600)).answeredAt).toBe(TAKEN_IN + 64);
  });

  it("is had at some block where finality is 200 blocks behind: the block in which the count passed the nonce is found while the node holds its state, whatever the finalized block then is", async () => {
    node.finalityLag = 200;
    node.retention = 128;
    const got = await everyBlock(600);
    // The proof is never had, though a proof was asked at every block the node held the state of that block.
    expect(got.answeredAt, JSON.stringify(got.reasons)).toBeDefined();
  }, 120_000);

  it("is had after proofs asked at every block before the finalized block reached the block that took the nonce, and again once the node has dropped that block's state, where finality is 100 blocks behind", async () => {
    node.finalityLag = 100;
    node.retention = 128;
    // A proof at each of the 100 blocks before finality: the node holds the state of the block and of its parent at
    // every one of them, and the counts there, read by hash, are what they will always be.
    const before = await everyBlock(99);
    expect(before).toEqual({ answeredAt: undefined, reasons: { "not-finalized": 100 } });
    // No proof for the next 100 blocks; then one at every block.
    const reasons: Record<string, number> = {};
    let answeredAt: number | undefined;
    for (node.head = TAKEN_IN + 200; node.head <= TAKEN_IN + 500 && answeredAt === undefined; node.head++) {
      const p = await nonceProof(rpc, KEY, 0n, [keccak256(toHex("ours"))], { deadline: performance.now() + 5_000, from: BigInt(TAKEN_IN - 1) });
      if (p.answer === "no-answer") reasons[p.reason] = (reasons[p.reason] ?? 0) + 1;
      else answeredAt = node.head;
    }
    expect(answeredAt, JSON.stringify(reasons)).toBeDefined();
  }, 120_000);
});
