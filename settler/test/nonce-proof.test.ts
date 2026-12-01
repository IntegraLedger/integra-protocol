// The nonce proof (`nonceProof`) against a JSON-RPC node stub over HTTP: a chain of blocks, each named by its hash,
// holding one key's transactions, which answers `eth_getBlockByNumber`, `eth_getBlockByHash` and
// `eth_getTransactionCount` by number, by tag and by block hash (EIP-1898) as a node does. Each test then takes one
// answer away or changes it, as a node that does not hold a block or its state, or answers from another block, does.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { keccak256, toHex, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ANCESTRY_WALK, CALLS_AT_ONCE, HISTORY_CONTRACT, anchorsIn, finalizedReceipt, nonceProof, passedAtFinalized, registerAnchors } from "../src/modules/evm/nonce-proof.js";

const KEY = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const OTHER = "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc";

interface Tx {
  readonly hash: Hex;
  readonly from: string;
  readonly nonce: bigint;
}

interface Block {
  readonly number: bigint;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly transactions: Tx[];
}

const hex = (v: bigint) => `0x${v.toString(16)}`;
const txHash = (label: string) => keccak256(toHex(label));

/** A store's swap over a map: writes where the value held equals `expected` as JSON, none held being undefined. */
function swapIn(kept: Map<string, unknown>): (k: string, expected: unknown, value: unknown) => Promise<boolean> {
  return async (k, expected, value) => {
    if (JSON.stringify(kept.get(k)) !== JSON.stringify(expected)) return false;
    kept.set(k, value);
    return true;
  };
}

/** A chain of `length` blocks; `place` puts transactions in block numbers. Block hashes are a hash of the number. */
function chainOf(length: number, place: Record<number, Tx[]>, chain = ""): Block[] {
  const blocks: Block[] = [];
  for (let i = 0; i < length; i++) {
    const hash = keccak256(toHex(`${chain}block ${i}`));
    blocks.push({ number: BigInt(i), hash, parentHash: i === 0 ? (`0x${"00".repeat(32)}` as Hex) : blocks[i - 1]!.hash, transactions: place[i] ?? [] });
  }
  return blocks;
}

interface Node {
  blocks: Block[];
  finalized: number;
  /** Whether the node has EIP-2935's history contract. */
  history?: boolean;
  /**
   * The blocks below its latest one whose state the node keeps, as a node that keeps recent state only: a call or a
   * count at an older block fails ("missing trie node"). Every block's state where undefined.
   */
  retention?: number;
  /**
   * The block from which the history contract's code is in the chain's state, on a chain that activated it mid-life:
   * read at a block below it, the call finds no code and answers empty; from it on, each block writes its parent's hash,
   * so a block below the one before activation is answered as the all-zero word. From genesis where undefined.
   */
  activation?: number;
  /** How long the node takes to answer each `eth_call`, in ms, as a remote endpoint does; at once where undefined. */
  callDelay?: number;
  /** How long the node takes to answer each `eth_getTransactionCount`, in ms; at once where undefined. */
  countDelay?: number;
  /** Every method asked, in order. */
  methods: string[];
  /** Every call asked, in order, with its parameters and the time it arrived. */
  asked: { method: string; params: unknown[]; at: number }[];
  /**
   * A node that runs a call at a block over the state the next block starts from: asked at block n for the block 8191
   * below it, the history contract answers block n's own hash, which the next block's first act wrote in that slot.
   */
  ownHashAtEdge?: boolean;
  /** How long the node takes to answer every call, in ms; at once where undefined. */
  delay?: number;
  /** The most calls the node had under way at once. */
  most: number;
  /** An answer that is no JSON-RPC answer: an HTTP status and body, as an endpoint's gate answers. */
  http?: ((method: string, params: unknown[]) => { status: number; body: string } | undefined) | undefined;
  /** Replaces the node's answer to a call: `undefined` keeps it, `{ error }` answers a JSON-RPC error, `{ result }` that. */
  override?: ((method: string, params: unknown[]) => { result: unknown } | { error: { code: number; message: string } } | undefined) | undefined;
}

function countAt(node: Node, upTo: number): bigint {
  let n = 0n;
  for (const b of node.blocks.slice(0, upTo + 1)) for (const t of b.transactions) if (t.from.toLowerCase() === KEY.toLowerCase()) n += 1n;
  return n;
}

function blockJson(b: Block, whole: boolean) {
  return {
    number: hex(b.number),
    hash: b.hash,
    parentHash: b.parentHash,
    transactions: b.transactions.map((t) => (whole ? { hash: t.hash, from: t.from, nonce: hex(t.nonce) } : t.hash)),
  };
}

function answer(node: Node, method: string, params: unknown[]): { result: unknown } | { error: { code: number; message: string } } {
  const o = node.override?.(method, params);
  if (o !== undefined) return o;
  const index = indexOf(node.blocks);
  const numberOf = (tag: unknown): number | undefined => {
    if (tag === "finalized") return node.finalized;
    if (tag === "latest") return node.blocks.length - 1;
    if (typeof tag === "string" && tag.startsWith("0x")) return Number(BigInt(tag));
    if (typeof tag === "object" && tag !== null && "blockHash" in tag) return index.get((tag as { blockHash: string }).blockHash);
    return undefined;
  };
  const pruned = (i: number) => node.retention !== undefined && i < node.blocks.length - 1 - node.retention;
  switch (method) {
    case "eth_getBlockByNumber": {
      const i = numberOf(params[0]);
      const b = i === undefined ? undefined : node.blocks[i];
      return { result: b === undefined ? null : blockJson(b, params[1] === true) };
    }
    case "eth_getBlockByHash": {
      const i = index.get(String(params[0]));
      return { result: i === undefined ? null : blockJson(node.blocks[i]!, params[1] === true) };
    }
    case "eth_getTransactionCount": {
      const i = numberOf(params[1]);
      if (i === undefined || i >= node.blocks.length) return { error: { code: -32000, message: "header not found" } };
      if (pruned(i)) return { error: { code: -32000, message: "missing trie node" } };
      return { result: hex(countAt(node, i)) };
    }
    case "eth_getTransactionByHash": {
      for (const b of node.blocks) {
        const t = b.transactions.find((x) => x.hash === params[0]);
        if (t !== undefined) return { result: { hash: t.hash, from: t.from, nonce: hex(t.nonce), blockHash: b.hash, blockNumber: hex(b.number) } };
      }
      return { result: null };
    }
    case "eth_getTransactionReceipt": {
      for (const b of node.blocks) {
        if (b.transactions.some((t) => t.hash === params[0])) return { result: { transactionHash: params[0], status: "0x1", blockHash: b.hash, blockNumber: hex(b.number) } };
      }
      return { result: null };
    }
    case "eth_call": {
      // EIP-2935's history contract, where the node has one: the hash of a block up to 8191 below the block read at.
      const c = params[0] as { to: string; data: string };
      if (!node.history || c.to.toLowerCase() !== HISTORY_CONTRACT.toLowerCase()) return { error: { code: -32000, message: "execution reverted" } };
      const at = numberOf(params[1]);
      if (at === undefined) return { error: { code: -32000, message: "header not found" } };
      if (pruned(at)) return { error: { code: -32000, message: "missing trie node" } };
      if (node.activation !== undefined && at < node.activation) return { result: "0x" };
      const n = Number(BigInt(c.data));
      if (n >= at || at - n > 8191) return { error: { code: 3, message: "execution reverted" } };
      if (node.ownHashAtEdge && at - n === 8191) return { result: node.blocks[at]!.hash };
      if (node.activation !== undefined && n < node.activation - 1) return { result: `0x${"00".repeat(32)}` };
      return { result: node.blocks[n]!.hash };
    }
    default:
      return { error: { code: -32601, message: `method ${method} not served` } };
  }
}

/** Each chain's block numbers by hash, computed once. */
const indexes = new WeakMap<Block[], Map<string, number>>();
function indexOf(blocks: Block[]): Map<string, number> {
  let m = indexes.get(blocks);
  if (m === undefined) {
    m = new Map(blocks.map((b, i) => [b.hash, i]));
    indexes.set(blocks, m);
  }
  return m;
}

let server: Server;
let rpc: string;
let node: Node;

beforeEach(async () => {
  node = { blocks: [], finalized: 0, methods: [], asked: [], most: 0 };
  let flying = 0;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const { id, method, params } = JSON.parse(body) as { id: number; method: string; params: unknown[] };
      node.methods.push(method);
      node.asked.push({ method, params, at: performance.now() });
      flying += 1;
      node.most = Math.max(node.most, flying);
      const reply = () => {
        flying -= 1;
        const gate = node.http?.(method, params);
        res.setHeader("content-type", "application/json");
        if (gate !== undefined) {
          res.statusCode = gate.status;
          res.end(gate.body);
          return;
        }
        res.end(JSON.stringify({ jsonrpc: "2.0", id, ...answer(node, method, params) }));
      };
      if (node.delay !== undefined) setTimeout(reply, node.delay);
      else if (method === "eth_call" && node.callDelay !== undefined) setTimeout(reply, node.callDelay);
      else if (method === "eth_getTransactionCount" && node.countDelay !== undefined) setTimeout(reply, node.countDelay);
      else reply();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  rpc = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  registerAnchors(rpc, undefined);
  await new Promise<void>((r) => server.close(() => r()));
});

const at = () => ({ deadline: performance.now() + 5_000 });

/** The key's transactions at nonces 0..6, nonce 5 in block 40; finalized at 100 of 130 blocks. */
function setUp(nonce5: Tx = { hash: txHash("another"), from: KEY, nonce: 5n }): Tx {
  const place: Record<number, Tx[]> = {};
  for (let n = 0; n < 5; n++) place[3 + n] = [{ hash: txHash(`earlier ${n}`), from: KEY, nonce: BigInt(n) }];
  place[40] = [{ hash: txHash("someone else"), from: OTHER, nonce: 5n }, nonce5];
  place[90] = [{ hash: txHash("later"), from: KEY, nonce: 6n }];
  node.blocks = chainOf(130, place);
  node.finalized = 100;
  return nonce5;
}

describe("nonceProof", () => {
  it("answers taken-by-another, naming the block by its hash and the other transaction, where the key's transaction at the nonce in the block where its count passed it is none of ours", async () => {
    const other = setUp();
    const proof = await nonceProof(rpc, KEY, 5n, [txHash("ours")], at());
    expect(proof).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
    // A lookup by hash plays no part.
    expect(node.methods).not.toContain("eth_getTransactionByHash");
  });

  it("answers ours where that transaction is one of ours, whichever of them it is", async () => {
    const mine = setUp({ hash: txHash("ours, replaced"), from: KEY, nonce: 5n });
    expect(await nonceProof(rpc, KEY, 5n, [txHash("ours"), mine.hash], at())).toEqual({ answer: "ours", block: node.blocks[40]!.hash, transaction: mine.hash });
  });

  it("finds the same block from the block given, whether the count there has passed the nonce or not", async () => {
    const other = setUp();
    for (const from of [10n, 39n, 40n, 60n]) {
      expect(await nonceProof(rpc, KEY, 5n, [], { ...at(), from })).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
    }
  });

  it("gives no answer where the count passed the nonce only above the finalized block", async () => {
    setUp();
    node.finalized = 30;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "no-answer", reason: "not-finalized" });
  });

  it("gives no answer where the node answers the count from a block and nothing for the block", async () => {
    setUp();
    node.override = (method) => (method === "eth_getBlockByHash" ? { result: null } : undefined);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the node does not hold an earlier block's state, as a node that prunes it", async () => {
    setUp();
    node.override = (method, params) =>
      method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x") && Number(BigInt(params[1])) < 64
        ? { error: { code: -32000, message: "missing trie node" } }
        : undefined;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the node reads no count by block hash", async () => {
    setUp();
    node.override = (method, params) =>
      method === "eth_getTransactionCount" && typeof params[1] === "object" ? { error: { code: -32602, message: "invalid argument 1" } } : undefined;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the block's hash and its parent's do not show the count passing the nonce there, as a count by number from another chain", async () => {
    setUp();
    // Counts by number come from a chain where nonce 5 was taken at block 20; counts by hash from the chain served.
    node.override = (method, params) => {
      if (method !== "eth_getTransactionCount" || typeof params[1] !== "string" || !params[1].startsWith("0x")) return undefined;
      return { result: hex(Number(BigInt(params[1])) >= 20 ? 6n : 5n) };
    };
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the count at the block's parent, read by its hash, has already passed the nonce, whatever the block's transactions say", async () => {
    setUp();
    // Counts by number put the passing at block 41, and the block read by its hash names a transaction of the key at
    // the nonce; the count by hash at its parent, block 40, has passed the nonce already.
    node.override = (method, params) => {
      if (method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x")) {
        return { result: hex(Number(BigInt(params[1])) >= 41 ? 6n : 5n) };
      }
      if (method === "eth_getBlockByHash" && params[0] === node.blocks[41]!.hash) {
        return { result: { ...blockJson(node.blocks[41]!, true), transactions: [{ hash: txHash("claimed"), from: KEY, nonce: "0x5" }] } };
      }
      return undefined;
    };
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the block the count by number names is not an ancestor of the finalized block, as a fork block a lagging backend serves", async () => {
    // Block 40 of the finalized chain holds OUR transaction at nonce 5; a backend answers height 40 with a fork block on
    // block 39 that holds another transaction of the key at nonce 5, its counts by hash consistent with it.
    const mine = setUp({ hash: txHash("ours"), from: KEY, nonce: 5n });
    const fork: Block = { number: 40n, hash: keccak256(toHex("fork 40")), parentHash: node.blocks[39]!.hash, transactions: [{ hash: txHash("forked"), from: KEY, nonce: 5n }] };
    node.override = (method, params) => {
      if (method === "eth_getBlockByNumber" && params[0] === "0x28") return { result: blockJson(fork, params[1] === true) };
      if (method === "eth_getBlockByHash" && params[0] === fork.hash) return { result: blockJson(fork, params[1] === true) };
      if (method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === fork.hash) return { result: "0x6" };
      return undefined;
    };
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    node.history = true;
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    // The finalized chain's own block 40 answers ours.
    node.override = undefined;
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toEqual({ answer: "ours", block: node.blocks[40]!.hash, transaction: mine.hash });
  });

  it("gives no answer where the walk's read of a header by its hash comes back as another block, one whose parent is the fork block the count by number names", async () => {
    // As above: block 40 of the finalized chain holds OUR transaction at nonce 5, and a backend answers height 40 with a
    // fork block that holds another transaction of the key at nonce 5. That backend also answers the read of the chain's
    // block 41, by its hash, with a header whose parent is the fork block: first under the fork's own hash for 41, then
    // under the hash asked for and another number. Neither is the block asked for, so neither shows the fork block's
    // ancestry, and the transaction of ours that landed is never answered taken by another.
    const mine = setUp({ hash: txHash("ours"), from: KEY, nonce: 5n });
    const fork: Block = { number: 40n, hash: keccak256(toHex("fork 40")), parentHash: node.blocks[39]!.hash, transactions: [{ hash: txHash("forked"), from: KEY, nonce: 5n }] };
    const asked = node.blocks[41]!.hash;
    for (const header of [
      { number: "0x29", hash: keccak256(toHex("fork 41")), parentHash: fork.hash, transactions: [] },
      { number: "0x2a", hash: asked, parentHash: fork.hash, transactions: [] },
    ]) {
      let answered = 0;
      node.override = (method, params) => {
        if (method === "eth_getBlockByNumber" && params[0] === "0x28") return { result: blockJson(fork, params[1] === true) };
        if (method === "eth_getBlockByHash" && params[0] === fork.hash) return { result: blockJson(fork, params[1] === true) };
        if (method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === fork.hash) return { result: "0x6" };
        if (method === "eth_getBlockByHash" && params[0] === asked) {
          answered++;
          return { result: header };
        }
        return undefined;
      };
      expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
      // The walk from the finalized block reached block 41 and was given that header.
      expect(answered).toBe(1);
    }
    // The chain's own headers show its own block 40, which holds ours.
    node.override = undefined;
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toEqual({ answer: "ours", block: node.blocks[40]!.hash, transaction: mine.hash });
  });

  it("keeps no block from a read by hash that comes back as another block than the one the node names at that number: only the range searched", async () => {
    // Block 40 of the chain holds OUR transaction at nonce 5. The node names its own block 40 by number; the read of that
    // block by its hash comes back as a fork block at the same number, which holds another transaction of the key at
    // nonce 5 and whose count by its hash agrees with it. It is not the block asked for: no count is read at it, and it
    // is not kept as the block in which the count passed the nonce.
    const mine = setUp({ hash: txHash("ours"), from: KEY, nonce: 5n });
    const fork: Block = { number: 40n, hash: keccak256(toHex("fork 40")), parentHash: node.blocks[39]!.hash, transactions: [{ hash: txHash("forked"), from: KEY, nonce: 5n }] };
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    const atFork: string[] = [];
    node.override = (method, params) => {
      if (method === "eth_getBlockByHash" && params[0] === node.blocks[40]!.hash) return { result: blockJson(fork, params[1] === true) };
      if (method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === fork.hash) {
        atFork.push(method);
        return { result: "0x6" };
      }
      return undefined;
    };
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(atFork).toEqual([]);
    expect(kept.get(`anchors:search:${KEY.toLowerCase()}:5`)).toEqual({ below: "39", above: "40" });
    // The chain's own block 40, read by its hash, answers ours, and is the block kept.
    node.override = undefined;
    expect(await nonceProof(rpc, KEY, 5n, [mine.hash], at())).toEqual({ answer: "ours", block: node.blocks[40]!.hash, transaction: mine.hash });
    expect(kept.get(`anchors:search:${KEY.toLowerCase()}:5`)).toEqual({ passedIn: { number: "40", hash: node.blocks[40]!.hash }, counted: true });
  });

  it("shows the block's ancestry through EIP-2935's history contract where the node has it, reading no header one by one", async () => {
    const other = setUp();
    node.history = true;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
    expect(node.methods.filter((m) => m === "eth_getBlockByHash")).toHaveLength(1);
  });

  it("gives no answer where the finalized block is further above the block than the headers it reads one by one, and the node has no history contract", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(ANCESTRY_WALK + 20, place);
    node.finalized = ANCESTRY_WALK + 10;
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    node.history = true;
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });

  it("shows a block any depth below the finalized one over several proofs, each walking on from where the last stopped, with the node's anchors kept between them", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(3 * ANCESTRY_WALK + 40, place);
    node.finalized = 3 * ANCESTRY_WALK + 30;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    const proofs = [];
    for (let i = 0; i < 5; i++) {
      const p = await nonceProof(rpc, KEY, 0n, [], at());
      proofs.push(p.answer);
      if (p.answer !== "no-answer") break;
    }
    // The block is 3,101 headers below: three walks of 1,024 stop short, the fourth reaches it.
    expect(proofs).toEqual(["no-answer", "no-answer", "no-answer", "taken-by-another"]);
  });

  it("drops an anchor at the block's own number that shows another block there, and the proof goes on from the finalized block", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(400, place);
    node.finalized = 300;
    const kept = new Map<string, unknown>([["anchors", [{ number: "5", hash: keccak256(toHex("a reset chain's block 5")) }]]]);
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    // The node's own block at the anchor's number is another: the anchor goes before it is used.
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
    expect(kept.get("anchors")).toEqual([]);
  });

  it("drops an anchor that is not the node's block at its number, whatever its header read answers, and the proof walks from the finalized block", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(400, place);
    node.finalized = 300;
    const stale = keccak256(toHex("a reset chain's block 200"));
    const kept = new Map<string, unknown>([["anchors", [{ number: "200", hash: stale }]]]);
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    node.override = (method, params) => (method === "eth_getBlockByHash" && params[0] === stale ? { error: { code: -32000, message: "unknown block" } } : undefined);
    // The node's own block at the anchor's number is another: the anchor goes before it is used.
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
    expect(kept.get("anchors")).toEqual([]);
  });

  it("keeps one anchor per span of ANCESTRY_WALK blocks, so that other proofs' anchors never push out a deep walk's progress", async () => {
    const kept = new Map<string, unknown>();
    const anchors = anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors");
    await anchors.add({ number: 5_000n, hash: txHash("deep") });
    for (let i = 0; i < 300; i++) await anchors.add({ number: 9_000n + BigInt(i), hash: txHash(`near ${i}`) });
    const list = await anchors.get();
    // 9,000..9,299 lie in two spans (8,192..9,215 and 9,216..10,239): the last added of each is kept.
    expect(list.map((a) => a.number)).toEqual([5_000n, 9_215n, 9_299n]);
  });

  it("keeps where a walk stopped when a header read fails part of the way, so the next proof walks on from there", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(ANCESTRY_WALK + 40, place);
    node.finalized = ANCESTRY_WALK + 30;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    // The node fails the 500th header read of the walk.
    let reads = 0;
    node.override = (method) => (method === "eth_getBlockByHash" && ++reads === 501 ? { error: { code: -32000, message: "timeout" } } : undefined);
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    const anchors = kept.get("anchors") as { number: string }[];
    expect(anchors).toHaveLength(1);
    expect(BigInt(anchors[0]!.number)).toBeLessThan(BigInt(node.finalized));
    node.override = undefined;
    // From that anchor the block is within one walk.
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });

  it("drops every anchor where the node holds another block at an anchor's number, and the proof walks from the finalized block", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(400, place);
    node.finalized = 300;
    const kept = new Map<string, unknown>([["anchors", [{ number: "200", hash: keccak256(toHex("a reset chain's block 200")) }]]]);
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    // The node's own block at the anchor's number is another: the anchor goes before it is used.
    expect(await nonceProof(rpc, KEY, 0n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
    expect(kept.get("anchors")).toEqual([]);
  });

  it("gives no answer where the block, read by its hash, holds no transaction of the key at the nonce", async () => {
    setUp();
    node.override = (method, params) => {
      if (method !== "eth_getBlockByHash" || params[0] !== node.blocks[40]!.hash) return undefined;
      return { result: { ...blockJson(node.blocks[40]!, true), transactions: [{ hash: txHash("someone else"), from: OTHER, nonce: "0x5" }] } };
    };
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "no-answer", reason: "unshown" });
  });

  it("gives no answer where the block's transactions come back as hashes only", async () => {
    setUp();
    node.override = (method, params) => (method === "eth_getBlockByHash" ? { result: blockJson(node.blocks.find((b) => b.hash === params[0])!, false) } : undefined);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "no-answer", reason: "unshown" });
  });

  it("gives no answer where the node holds no finalized block, or answers it ill-formed, or fails", async () => {
    setUp();
    node.override = (method, params) => (method === "eth_getBlockByNumber" && params[0] === "finalized" ? { result: null } : undefined);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    node.override = (method, params) => (method === "eth_getBlockByNumber" && params[0] === "finalized" ? { result: { number: "0x64" } } : undefined);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    node.override = (method) => (method === "eth_getBlockByNumber" ? { error: { code: -32000, message: "upstream failed" } } : undefined);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("gives no answer where the node cannot be reached", async () => {
    setUp();
    expect(await nonceProof("http://127.0.0.1:1", KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });
});

// A Prague chain whose history contract answers only part of the way down: the node keeps recent state only, or the
// chain activated the contract mid-life. The finalized block is 21,000; each transaction lands `depth` blocks below it.
describe("a block more than 8,191 below the finalized one, where the history contract answers only the first hop", () => {
  const FINALIZED = 21_000;
  const landed = (depth: number) => txHash(`landed ${depth} deep`);

  /** The chain, with the key's transaction at nonce 0 `depth` blocks below the finalized block, and kept anchors. */
  function deep(depth: number, conditions: Pick<Node, "retention" | "activation">): Map<string, unknown> {
    node.blocks = chainOf(FINALIZED + 64, { [FINALIZED - depth]: [{ hash: landed(depth), from: KEY, nonce: 0n }] });
    node.finalized = FINALIZED;
    node.history = true;
    Object.assign(node, conditions);
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    return kept;
  }

  /** The repeat (1-based) on which `attempt` first answers, of at most `max`; undefined where none does. */
  async function repeats<T>(max: number, attempt: () => Promise<T | undefined>): Promise<{ at: number; answer: T } | undefined> {
    for (let i = 1; i <= max; i++) {
      const answer = await attempt();
      if (answer !== undefined) return { at: i, answer };
    }
    return undefined;
  }

  /** Every anchor kept names the chain's own block at its number. */
  function onChain(kept: Map<string, unknown>): void {
    for (const a of (kept.get("anchors") ?? []) as { number: string; hash: string }[]) expect(a.hash).toBe(node.blocks[Number(a.number)]!.hash);
  }

  /** A receipt the endpoint answers from another fork: a block at `depth` below the finalized one, not the chain's. */
  function forkReceipt(depth: number): Hex {
    const forked = txHash(`forked ${depth} deep`);
    const prior = node.override;
    node.override = (method, params) =>
      method === "eth_getTransactionReceipt" && params[0] === forked
        ? { result: { transactionHash: forked, status: "0x1", blockHash: keccak256(toHex(`fork ${FINALIZED - depth}`)), blockNumber: hex(BigInt(FINALIZED - depth)) } }
        : prior?.(method, params);
    return forked;
  }

  // The documented reach: the contract shows the block 8,190 below the finalized one (12,810), from which each proof
  // reads at most 1,024 headers. 8,200 deep is 9 headers below it; 20,000 deep is 11,809 below it, 12 proofs.
  for (const [depth, expected] of [
    [8_200, 1],
    [20_000, 12],
  ] as const) {
    it(`shows a transaction ${depth} blocks below the finalized one on a node that keeps recent state only, on proof ${expected}`, async () => {
      const kept = deep(depth, { retention: 128 });
      const shown = await repeats(20, () => finalizedReceipt(rpc, landed(depth), performance.now() + 30_000));
      expect(shown).toEqual({ at: expected, answer: { status: 1, blockNumber: BigInt(FINALIZED - depth), blockHash: node.blocks[FINALIZED - depth]!.hash } });
      onChain(kept);
    }, 120_000);

    it(`never shows a fork block ${depth} blocks below the finalized one on a node that keeps recent state only, and the chain's own block there is shown after`, async () => {
      const kept = deep(depth, { retention: 128 });
      const forked = forkReceipt(depth);
      expect(await repeats(expected + 4, () => finalizedReceipt(rpc, forked, performance.now() + 30_000))).toBeUndefined();
      onChain(kept);
      expect(await repeats(expected, () => finalizedReceipt(rpc, landed(depth), performance.now() + 30_000))).toBeDefined();
    }, 120_000);
  }

  // Activated at block 10,000: the contract answers down to block 9,999. From 12,809, the hop to 4,618 answers the
  // zero word. Block 6,000 (15,000 deep) is 6,809 headers below 12,809, 7 proofs; block 1,000, 11,809 below, 12.
  for (const [depth, expected] of [
    [15_000, 7],
    [20_000, 12],
  ] as const) {
    it(`shows a transaction ${depth} blocks below the finalized one, from before the contract's activation on a chain that activated it mid-life, on proof ${expected}`, async () => {
      const kept = deep(depth, { activation: 10_000 });
      const shown = await repeats(20, () => finalizedReceipt(rpc, landed(depth), performance.now() + 30_000));
      expect(shown).toEqual({ at: expected, answer: { status: 1, blockNumber: BigInt(FINALIZED - depth), blockHash: node.blocks[FINALIZED - depth]!.hash } });
      onChain(kept);
    }, 120_000);

    it(`never shows a fork block ${depth} blocks below the finalized one, from before activation, and the chain's own block there is shown after`, async () => {
      const kept = deep(depth, { activation: 10_000 });
      const forked = forkReceipt(depth);
      expect(await repeats(expected + 4, () => finalizedReceipt(rpc, forked, performance.now() + 30_000))).toBeUndefined();
      onChain(kept);
      expect(await repeats(expected, () => finalizedReceipt(rpc, landed(depth), performance.now() + 30_000))).toBeDefined();
    }, 120_000);
  }

  it("answers the nonce taken from before activation on a chain that activated the contract mid-life, on proof 12", async () => {
    const kept = deep(20_000, { activation: 10_000 });
    const shown = await repeats(20, async () => {
      const p = await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 30_000 });
      return p.answer === "no-answer" ? undefined : p;
    });
    expect(shown).toEqual({ at: 12, answer: { answer: "taken-by-another", block: node.blocks[FINALIZED - 20_000]!.hash, transaction: landed(20_000) } });
    onChain(kept);
  }, 120_000);

  it("shows a block the contract answers after activation on the first proof, reading no header one by one", async () => {
    deep(8_000, { activation: 10_000 });
    expect(await finalizedReceipt(rpc, landed(8_000), performance.now() + 30_000)).toEqual({ status: 1, blockNumber: BigInt(FINALIZED - 8_000), blockHash: node.blocks[FINALIZED - 8_000]!.hash });
  });

  // An archive node that answers each call 150 ms late, and a deadline of 400 ms per proof: about two hops a proof. The
  // block 30,000 below the finalized one (35,000) is four hops down: 26,809, 18,618, 10,427, then the block itself.
  it("shows a transaction four hops below the finalized one where each proof's deadline fits two, the hops of each proof going on from where the last one's reached", async () => {
    node.blocks = chainOf(35_064, { 5_000: [{ hash: landed(30_000), from: KEY, nonce: 0n }] });
    node.finalized = 35_000;
    node.history = true;
    node.callDelay = 150;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    const shown = await repeats(6, () => finalizedReceipt(rpc, landed(30_000), performance.now() + 400));
    expect(shown?.answer).toEqual({ status: 1, blockNumber: 5_000n, blockHash: node.blocks[5_000]!.hash });
    expect(shown!.at).toBeLessThanOrEqual(3);
    onChain(kept);
    // A fork block at that depth is never shown, the hops reaching its number from the same anchors.
    const forked = forkReceipt(30_000);
    expect(await repeats(6, () => finalizedReceipt(rpc, forked, performance.now() + 400))).toBeUndefined();
    onChain(kept);
  }, 120_000);
});

// A node that keeps the state of recent blocks only: a count at an older block, by number or by hash, fails. The search
// for the block in which the key's count passed the nonce needs that state; the walk of the ancestry reads headers only.
describe("the block in which the key's count passed the nonce, kept from the proof that found it", () => {
  /** The key's nonce 0 taken by another in block 5, 3,101 headers below the finalized block; the anchors' store. */
  function far(): Map<string, unknown> {
    node.blocks = chainOf(3 * ANCESTRY_WALK + 40, { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] });
    node.finalized = 3 * ANCESTRY_WALK + 30;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    return kept;
  }

  /** Up to `max` proofs, the head of the node's state at block 4 when the first was signed: each answer or reason. */
  async function proofs(max: number): Promise<string[]> {
    const out: string[] = [];
    for (let i = 0; i < max; i++) {
      const p = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + (node.countDelay === undefined ? 30_000 : 150), from: 4n });
      out.push(p.answer === "no-answer" ? p.reason : p.answer);
      if (p.answer !== "no-answer") break;
    }
    return out;
  }

  it("answers taken-by-another, walking on from the kept anchors, where the node dropped that block's state after the first proof found it", async () => {
    far();
    expect(await proofs(1)).toEqual(["unreadable"]);
    node.retention = 128;
    expect(await proofs(8)).toEqual(["unreadable", "unreadable", "taken-by-another"]);
    const last = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 30_000, from: 4n });
    expect(last).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });

  it("answers ours the same way, where the transaction at the nonce is one of ours", async () => {
    far();
    expect(await nonceProof(rpc, KEY, 0n, [txHash("another")], { deadline: performance.now() + 30_000, from: 4n })).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    node.retention = 128;
    let p: Awaited<ReturnType<typeof nonceProof>> | undefined;
    for (let i = 0; i < 8 && (p === undefined || p.answer === "no-answer"); i++) p = await nonceProof(rpc, KEY, 0n, [txHash("another")], { deadline: performance.now() + 30_000, from: 4n });
    expect(p).toEqual({ answer: "ours", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });

  it("answers taken-by-another where the node dropped that state before a proof could find the block: the block above the one given, read whole and then by its hash, holds the key's transaction at the nonce", async () => {
    const kept = far();
    node.retention = 128;
    // The first proof finds the block and keeps it; the walk of its 3,101 headers takes three more.
    expect(await proofs(8)).toEqual(["unreadable", "unreadable", "unreadable", "taken-by-another"]);
    expect(kept.get(`anchors:search:${KEY.toLowerCase()}:0`)).toEqual({ passedIn: { number: "5", hash: node.blocks[5]!.hash } });
  });

  it("gives no answer on any proof where the node dropped that state before a proof could find the block and no block was given: it says what the node did not serve", async () => {
    far();
    node.retention = 128;
    for (let i = 0; i < 4; i++) {
      const p = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 30_000 });
      expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
      expect((p as { detail?: string }).detail).toMatch(/the node did not serve: the key's count at block \d+: missing trie node/);
    }
  });

  it("finds the block where an earlier proof's search ran out of time part of the way, going on from the range it narrowed", async () => {
    far();
    // Counts read by number, each proof's.
    let byNumber = 0;
    node.override = (method, params) => {
      if (method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x")) byNumber++;
      return undefined;
    };
    // The first proof's deadline ends inside the search: each count is answered 40 ms late.
    node.countDelay = 40;
    expect(await proofs(1)).toEqual(["unreadable"]);
    const first = byNumber;
    delete node.countDelay;
    // A whole search from block 4 reads the count there and halves 3,098 blocks: 13 reads by number.
    expect(first).toBeLessThan(13);
    byNumber = 0;
    expect(await proofs(1)).toEqual(["unreadable"]);
    // The next goes on from the range the first narrowed: what it reads and what the first read make one search.
    expect(byNumber + first).toBeLessThanOrEqual(13);
    expect(await proofs(8)).toEqual(["unreadable", "unreadable", "taken-by-another"]);
  });

  it("keeps the block one proof found where another proof of the same nonce, started before it, ends its search part of the way", async () => {
    const kept = far();
    const store = { get: async (k: string) => kept.get(k), set: async (k: string, v: unknown) => void kept.set(k, v), swap: swapIn(kept) };
    // The other proof read the store before the first kept the block: it sees no search kept.
    const before = new Map(kept);
    expect(await proofs(1)).toEqual(["unreadable"]);
    // Its first read of the search is the one it made before; every later read is the store's as it is.
    let stale = true;
    registerAnchors(rpc, anchorsIn({ get: async (k) => (k !== "anchors" && stale ? ((stale = false), before.get(k)) : kept.get(k)), set: store.set, swap: store.swap }, "anchors"));
    node.countDelay = 40;
    expect(await proofs(1)).toEqual(["unreadable"]);
    delete node.countDelay;
    registerAnchors(rpc, anchorsIn(store, "anchors"));
    node.retention = 128;
    expect((await proofs(8)).at(-1)).toBe("taken-by-another");
  });

  it("keeps the block another proof of the same nonce keeps between this proof's read of the search and its write of a range", async () => {
    const kept = far();
    expect(await proofs(1)).toEqual(["unreadable"]);
    const found = [...kept].find(([k]) => k !== "anchors")!;
    kept.delete(found[0]);
    // This proof's write of its range comes just after the other proof's write of the block.
    let landed = false;
    const swap = swapIn(kept);
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: async (k, e, v) => {
      if (k === found[0] && !landed) {
        landed = true;
        kept.set(k, found[1]);
      }
      return swap(k, e, v);
    } }, "anchors"));
    node.countDelay = 40;
    expect(await proofs(1)).toEqual(["unreadable"]);
    delete node.countDelay;
    expect(landed).toBe(true);
    expect(kept.get(found[0])).toEqual(found[1]);
    node.retention = 128;
    expect((await proofs(8)).at(-1)).toBe("taken-by-another");
  });

  it("states nothing of a kept block's transactions where its read by hash comes back as another block of the chain: unreadable, never unshown", async () => {
    // The first proof finds block 40, in which another transaction took nonce 5, and keeps it.
    const other = setUp();
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    const taken = { answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash };
    expect(await nonceProof(rpc, KEY, 5n, [txHash("ours")], at())).toEqual(taken);
    expect(kept.get(`anchors:search:${KEY.toLowerCase()}:5`)).toEqual({ passedIn: { number: "40", hash: node.blocks[40]!.hash }, counted: true });
    // The read of the kept block by its hash, with its transactions, comes back as block 39: an ancestor of the
    // finalized block that holds no transaction of the key. It is not the block kept, so what it holds shows nothing.
    let answered = 0;
    node.override = (method, params) => {
      if (method !== "eth_getBlockByHash" || params[0] !== node.blocks[40]!.hash || params[1] !== true) return undefined;
      answered++;
      return { result: blockJson(node.blocks[39]!, true) };
    };
    expect(await nonceProof(rpc, KEY, 5n, [txHash("ours")], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(answered).toBe(1);
    // The kept block stands, and answers once the node gives it by its hash again.
    node.override = undefined;
    expect(await nonceProof(rpc, KEY, 5n, [txHash("ours")], at())).toEqual(taken);
  });

  it("searches again, and never answers from it, where the kept block is not the node's block at its number", async () => {
    const kept = far();
    const bogus = keccak256(toHex("a block of another chain at 5"));
    // The first proof finds and keeps block 5; its kept hash is then replaced by another chain's.
    expect(await proofs(1)).toEqual(["unreadable"]);
    for (const [k, v] of kept) {
      if (k !== "anchors" && typeof v === "object" && v !== null && "passedIn" in v) kept.set(k, { ...v, passedIn: { number: "5", hash: bogus } });
    }
    expect([...kept.values()].some((v) => typeof v === "object" && v !== null && JSON.stringify(v).includes(bogus))).toBe(true);
    const answers = await proofs(8);
    expect(answers.at(-1)).toBe("taken-by-another");
    const last = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 30_000, from: 4n });
    expect(last).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });

  it("drops a kept block that is not the node's block at its number though the node no longer holds the state to find the block again: the range the proof narrows is kept in its place", async () => {
    const kept = far();
    expect(await proofs(1)).toEqual(["unreadable"]);
    const key = [...kept.keys()].find((k) => k !== "anchors")!;
    const bogus = keccak256(toHex("a block of another chain at 5"));
    kept.set(key, { passedIn: { number: "5", hash: bogus } });
    node.retention = 128;
    expect((await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 30_000 })).answer).toBe("no-answer");
    expect(JSON.stringify(kept.get(key) ?? null)).not.toContain(bogus);
    expect(kept.get(key)).toMatchObject({ above: expect.any(String) });
  });

  it("drops no block another proof of the same nonce kept after this proof read a kept block it then drops: the block it kept answers once the node has dropped that block's state", async () => {
    const kept = far();
    // A proof finds block 5 while the node holds its state, and keeps it.
    expect(await proofs(1)).toEqual(["unreadable"]);
    const [key, good] = [...kept].find(([k]) => k !== "anchors")!;
    expect(good).toMatchObject({ passedIn: { number: "5", hash: node.blocks[5]!.hash } });
    // This proof reads a block kept of another chain at 5; between that read and its drop, the other proof keeps block 5.
    kept.set(key, { passedIn: { number: "5", hash: keccak256(toHex("a block of another chain at 5")) } });
    let reads = 0;
    registerAnchors(rpc, anchorsIn({ get: async (k) => {
      if (k === key && ++reads === 2) kept.set(key, good);
      return kept.get(k);
    }, set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    // The node keeps recent state only, and no block was given: nothing but the block kept can find the nonce's block.
    node.retention = 128;
    const one = () => nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 30_000 });
    expect((await one()).answer).toBe("no-answer");
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(kept.get(key)).toMatchObject({ passedIn: { number: "5", hash: node.blocks[5]!.hash } });
    let last = await one();
    for (let i = 0; i < 8 && last.answer === "no-answer"; i++) last = await one();
    expect(last).toEqual({ answer: "taken-by-another", block: node.blocks[5]!.hash, transaction: txHash("another") });
  });
});

// The anchors a module keeps are a memory of proofs made on the chain the node followed then. A network whose history is
// replaced (a reset from genesis), or another chain under the same network name, keeps that memory in the module's
// state; the node then holds other blocks at those numbers.
describe("kept anchors after the chain the node follows is replaced", () => {
  /** Chain A's proofs keep anchors; then the node follows chain B, the same length, every block another. */
  async function reset(history: boolean): Promise<{ kept: Map<string, unknown>; old: Block[] }> {
    node.blocks = chainOf(21_064, { 100: [{ hash: txHash("chain A"), from: KEY, nonce: 0n }] }, "chain A ");
    node.finalized = 21_000;
    node.history = history;
    // A node that keeps recent state only: the second hop of the contract fails, so the walk keeps anchors.
    node.retention = 128;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    for (let i = 0; i < 3; i++) await finalizedReceipt(rpc, txHash("chain A"), performance.now() + 30_000);
    const old = node.blocks;
    expect((kept.get("anchors") as unknown[]).length).toBeGreaterThan(0);
    node.blocks = chainOf(21_064, { 9_000: [{ hash: txHash("chain B"), from: KEY, nonce: 0n }] }, "chain B ");
    return { kept, old };
  }

  /** A receipt answered as a node still on chain A would answer it: in the chain-A block at `n`. */
  function oldReceipt(old: Block[], n: number): Hex {
    const t = txHash(`chain A, block ${n}`);
    const prior = node.override;
    node.override = (method, params) =>
      method === "eth_getTransactionReceipt" && params[0] === t ? { result: { transactionHash: t, status: "0x1", blockHash: old[n]!.hash, blockNumber: hex(BigInt(n)) } } : prior?.(method, params);
    return t;
  }

  for (const history of [false, true]) {
    it(`never shows a receipt in a block of the replaced chain kept as an anchor, and drops every anchor of it (${history ? "a node with EIP-2935's contract" : "no history contract"})`, async () => {
      const { kept, old } = await reset(history);
      const anchored = (kept.get("anchors") as { number: string }[]).map((a) => Number(a.number)).filter((n) => node.finalized - n > 8_191 || !history);
      expect(anchored.length).toBeGreaterThan(0);
      for (const n of anchored) expect(await finalizedReceipt(rpc, oldReceipt(old, n), performance.now() + 30_000)).toBeUndefined();
      // Every anchor still kept is the new chain's block at its number: none of the replaced chain's is left.
      for (const a of (kept.get("anchors") ?? []) as { number: string; hash: string }[]) expect(a.hash).toBe(node.blocks[Number(a.number)]!.hash);
    }, 120_000);

    it(`still shows the new chain's receipts, from the finalized block (${history ? "a node with EIP-2935's contract" : "no history contract"})`, async () => {
      await reset(history);
      const shown = [];
      for (let i = 0; i < 16; i++) {
        const r = await finalizedReceipt(rpc, txHash("chain B"), performance.now() + 30_000);
        shown.push(r !== undefined);
        if (r !== undefined) {
          expect(r).toEqual({ status: 1, blockNumber: 9_000n, blockHash: node.blocks[9_000]!.hash });
          break;
        }
      }
      expect(shown.at(-1)).toBe(true);
    }, 120_000);
  }

  it("reads the node's own block at a kept anchor's number once per proof that uses it, and drops nothing where that read fails", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(3 * ANCESTRY_WALK + 40, place);
    node.finalized = 3 * ANCESTRY_WALK + 30;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    await finalizedReceipt(rpc, txHash("another"), performance.now() + 30_000);
    const before = kept.get("anchors");
    expect(before).toHaveLength(1);
    node.methods = [];
    node.override = (method, params) => (method === "eth_getBlockByNumber" && params[0] !== "finalized" ? { error: { code: -32000, message: "timeout" } } : undefined);
    expect(await finalizedReceipt(rpc, txHash("another"), performance.now() + 30_000)).toBeUndefined();
    expect(kept.get("anchors")).toEqual(before);
    // The proof stops at the failed read: it neither drops the anchor and walks again from the finalized block (which
    // would keep an anchor at the same number again), nor walks at all.
    expect(node.methods).not.toContain("eth_getBlockByHash");
    node.override = undefined;
    node.methods = [];
    await finalizedReceipt(rpc, txHash("another"), performance.now() + 30_000);
    expect(node.methods.filter((m) => m === "eth_getBlockByNumber")).toHaveLength(3); // the finalized block, the anchor's, and the latest
  }, 60_000);
});

describe("kept anchors written by proofs at the same moment", () => {
  /** A store whose reads and writes each wait a turn, so that proofs running at once interleave as over a database. */
  function slowStore(): { kept: Map<string, unknown>; store: Parameters<typeof anchorsIn>[0] } {
    const kept = new Map<string, unknown>();
    const turn = () => new Promise((r) => setTimeout(r, Math.random() * 3));
    const swap = swapIn(kept);
    return {
      kept,
      store: {
        get: async (k) => { await turn(); return structuredClone(kept.get(k)); },
        set: async (k, v) => { await turn(); kept.set(k, v); },
        swap: async (k, e, v) => { await turn(); return swap(k, e, v); },
      },
    };
  }

  it("keeps every anchor eight proofs add at once, each in its own span", async () => {
    for (let trial = 0; trial < 10; trial++) {
      const { store } = slowStore();
      const anchors = anchorsIn(store, "anchors");
      await Promise.all(Array.from({ length: 8 }, (_, i) => anchors.add({ number: BigInt(ANCESTRY_WALK * (i + 1) + 7), hash: txHash(`span ${i}`) })));
      expect((await anchors.get()).length).toBe(8);
    }
  });

  it("never brings back an anchor one proof drops while another adds one", async () => {
    for (let trial = 0; trial < 10; trial++) {
      const { store } = slowStore();
      const anchors = anchorsIn(store, "anchors");
      const stale = { number: 50_000n, hash: txHash("stale") };
      await anchors.add(stale);
      await Promise.all([anchors.remove(stale), anchors.add({ number: 60_007n, hash: txHash("new") })]);
      const list = await anchors.get();
      expect(list.some((a) => a.hash === stale.hash)).toBe(false);
      expect(list.some((a) => a.hash === txHash("new"))).toBe(true);
    }
  });
});

describe("a proof whose deadline runs out at a kept anchor's header", () => {
  it("keeps the anchor, and a later proof walks on from it", async () => {
    const place: Record<number, Tx[]> = { 5: [{ hash: txHash("another"), from: KEY, nonce: 0n }] };
    node.blocks = chainOf(3 * ANCESTRY_WALK + 40, place);
    node.finalized = 3 * ANCESTRY_WALK + 30;
    const kept = new Map<string, unknown>();
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
    expect(await finalizedReceipt(rpc, txHash("another"), performance.now() + 30_000)).toBeUndefined();
    const before = kept.get("anchors") as { number: string }[];
    expect(before).toHaveLength(1);
    // The contract read takes longer than the proof's deadline: the deadline runs out before the anchor's header is read.
    node.callDelay = 300;
    expect(await finalizedReceipt(rpc, txHash("another"), performance.now() + 200)).toBeUndefined();
    expect(kept.get("anchors")).toEqual(before);
    delete node.callDelay;
    // Two more walks from it reach block 5 (3,101 headers below the finalized block: 1,024 were walked already).
    const later = [];
    for (let i = 0; i < 3; i++) {
      const r = await finalizedReceipt(rpc, txHash("another"), performance.now() + 30_000);
      later.push(r !== undefined);
      if (r !== undefined) break;
    }
    expect(later).toEqual([false, false, true]);
  }, 60_000);
});

describe("the node's answer at a kept anchor's number", () => {
  function chain(kept: Map<string, unknown>): void {
    node.blocks = chainOf(400, { 120: [{ hash: txHash("in 120"), from: KEY, nonce: 0n }] });
    node.finalized = 300;
    registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
  }
  /** A receipt the endpoint answers in a block named `hash` at `n`. */
  function receiptIn(n: number, hash: Hex): Hex {
    const t = txHash(`receipt in ${hash}`);
    node.override = (method, params) => (method === "eth_getTransactionReceipt" && params[0] === t ? { result: { transactionHash: t, status: "0x1", blockHash: hash, blockNumber: hex(BigInt(n)) } } : undefined);
    return t;
  }

  it("drops an anchor where the node holds no block at its number, and never shows the anchor's block", async () => {
    const stale = keccak256(toHex("a replaced chain's block 200"));
    const kept = new Map<string, unknown>([["anchors", [{ number: "200", hash: stale }]]]);
    chain(kept);
    const t = receiptIn(200, stale);
    const prior = node.override!;
    node.override = (method, params) => (method === "eth_getBlockByNumber" && params[0] === hex(200n) ? { result: null } : prior(method, params));
    expect(await finalizedReceipt(rpc, t, performance.now() + 5_000)).toBeUndefined();
    expect(kept.get("anchors")).toEqual([]);
  });

  it("drops every kept anchor, not only the one it read, where the node holds another block at that one's number", async () => {
    const kept = new Map<string, unknown>([["anchors", [{ number: "150", hash: keccak256(toHex("replaced 150")) }, { number: "250", hash: keccak256(toHex("replaced 250")) }]]]);
    chain(kept);
    // The proof reads the anchor at 150 only (the lowest at or above block 120); the one at 250 goes with it.
    expect(await finalizedReceipt(rpc, txHash("in 120"), performance.now() + 5_000)).toEqual({ status: 1, blockNumber: 120n, blockHash: node.blocks[120]!.hash });
    expect(kept.get("anchors")).toEqual([]);
  });

  it("keeps an anchor that is the node's block at its number where the block asked about at that number is another", async () => {
    const kept = new Map<string, unknown>();
    chain(kept);
    kept.set("anchors", [{ number: "200", hash: node.blocks[200]!.hash }]);
    expect(await finalizedReceipt(rpc, receiptIn(200, keccak256(toHex("a fork's block 200"))), performance.now() + 5_000)).toBeUndefined();
    expect(kept.get("anchors")).toEqual([{ number: "200", hash: node.blocks[200]!.hash }]);
  });
});

/** The module's durable state as a map, registered as the endpoint's anchors and searches. */
function memory(): Map<string, unknown> {
  const kept = new Map<string, unknown>();
  registerAnchors(rpc, anchorsIn({ get: async (k) => kept.get(k), set: async (k, v) => void kept.set(k, v), swap: swapIn(kept) }, "anchors"));
  return kept;
}

const searchKey = (nonce: bigint) => `anchors:search:${KEY.toLowerCase()}:${nonce.toString(10)}`;

describe("a node that keeps the state of its last 128 blocks, its finalized block further below its head than that", () => {
  // go-ethereum 1.17 at its defaults answers a count, a call or a balance at a block more than 128 below its head so,
  // by number and by hash, and answers every block, transaction and receipt by hash at any depth.
  const DROPPED = { code: -32000, message: "historical state 1f3dfcc5469c99a5eff41f479aa76909ccff1028a24b99e85b8fdfe6d055a7c9 is not available" };
  const TAKEN_IN = 302;
  const other = { hash: txHash("another"), from: KEY, nonce: 0n };

  /** The chain as that node holds it with its head at `head`, the block it names finalized 200 below. */
  function at200(head: number, taker: Tx = other): void {
    node.blocks = chainOf(head + 1, { [TAKEN_IN]: [{ hash: txHash("someone else"), from: OTHER, nonce: 0n }, taker] });
    node.finalized = head - 200;
    node.retention = 128;
    node.history = true;
    node.override = (method, params) => {
      if (method !== "eth_getTransactionCount" && method !== "eth_call") return undefined;
      const tag = params[1];
      const i = typeof tag === "object" && tag !== null ? node.blocks.findIndex((b) => b.hash === (tag as { blockHash: string }).blockHash) : typeof tag === "string" && tag.startsWith("0x") ? Number(BigInt(tag)) : node.blocks.length - 1;
      return i >= 0 && i < node.blocks.length - 1 - 128 ? { error: DROPPED } : undefined;
    };
  }
  const proof = (ours: Hex[] = [txHash("ours")]) => nonceProof(rpc, KEY, 0n, ours, { deadline: performance.now() + 5_000, from: BigInt(TAKEN_IN - 1) });

  it("says the nonce is not yet taken at the finalized block, 60 and 120 blocks after the block that took it, from the count at the latest block and the finalized block's place below it; and keeps that block", async () => {
    const kept = memory();
    for (const head of [362, 422]) {
      at200(head);
      expect(await proof()).toMatchObject({ answer: "no-answer", reason: "not-finalized" });
      expect(kept.get(searchKey(0n))).toEqual({ passedIn: { number: String(TAKEN_IN), hash: node.blocks[TAKEN_IN]!.hash }, counted: true });
    }
  });

  it("answers taken-by-another 230 and 400 blocks after it, from the block kept while the node held its state: by its headers from the finalized block, then by the history contract at the latest block", async () => {
    memory();
    at200(362);
    expect(await proof()).toMatchObject({ answer: "no-answer", reason: "not-finalized" });
    for (const head of [532, 702]) {
      at200(head);
      node.methods = [];
      expect(await proof()).toEqual({ answer: "taken-by-another", block: node.blocks[TAKEN_IN]!.hash, transaction: other.hash });
      // 30 headers below the finalized block at the first; at the second, 200 below it, no header is read one by one.
      expect(node.methods.filter((m) => m === "eth_getBlockByHash").length).toBe(head === 532 ? 31 : 1);
    }
  });

  it("answers taken-by-another on a first proof 230 and 400 blocks after it, the node holding no state by which a count finds the block: the block above the one given, read whole and then by its hash, holds the key's transaction at the nonce", async () => {
    for (const head of [532, 702]) {
      const kept = memory();
      at200(head);
      expect(await proof()).toEqual({ answer: "taken-by-another", block: node.blocks[TAKEN_IN]!.hash, transaction: other.hash });
      expect(kept.get(searchKey(0n))).toEqual({ passedIn: { number: String(TAKEN_IN), hash: node.blocks[TAKEN_IN]!.hash } });
    }
  });

  it("answers ours on a first proof 230 blocks after it where the block given is lost, from the transaction of ours the node shows mined: its block, read by its hash, holds it at the key's nonce", async () => {
    const mine = { hash: txHash("ours, the one replaced"), from: KEY, nonce: 0n };
    at200(532, mine);
    const p = await nonceProof(rpc, KEY, 0n, [txHash("ours"), mine.hash], { deadline: performance.now() + 5_000 });
    expect(p).toEqual({ answer: "ours", block: node.blocks[TAKEN_IN]!.hash, transaction: mine.hash });
  });

  it("never takes a transaction of ours the node shows mined as the key's at the nonce where its block, read by its hash, holds it as another key's", async () => {
    at200(532);
    // Ours, by mistake of the list, is the other account's transaction in that block; no block is given.
    const p = await nonceProof(rpc, KEY, 0n, [txHash("someone else")], { deadline: performance.now() + 5_000 });
    expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("never shows a fork block through a latest block that does not state the finalized block's hash at its number, whatever it states at the fork block's", async () => {
    at200(702);
    const stray = chainOf(703, {}, "another chain ");
    const forked = txHash("on the fork");
    const prior = node.override!;
    // The receipt, the latest block and the history contract's words at it come from a backend on another chain.
    node.override = (method, params) => {
      if (method === "eth_getTransactionReceipt" && params[0] === forked) return { result: { transactionHash: forked, status: "0x1", blockHash: stray[TAKEN_IN]!.hash, blockNumber: hex(BigInt(TAKEN_IN)) } };
      if (method === "eth_getBlockByNumber" && params[0] === "latest") return { result: blockJson(stray[702]!, false) };
      if (method === "eth_call" && (params[1] as { blockHash: string }).blockHash === stray[702]!.hash) return { result: stray[Number(BigInt((params[0] as { data: string }).data))]!.hash };
      return prior(method, params);
    };
    expect(await finalizedReceipt(rpc, forked, performance.now() + 5_000)).toBeUndefined();
    expect(node.asked.some((c) => c.method === "eth_call" && (c.params[1] as { blockHash: string }).blockHash === stray[702]!.hash)).toBe(true);
    // The chain's own receipt in the block at that number is shown, through the chain's own latest block.
    node.override = prior;
    expect(await finalizedReceipt(rpc, txHash("another"), performance.now() + 5_000)).toEqual({ status: 1, blockNumber: BigInt(TAKEN_IN), blockHash: node.blocks[TAKEN_IN]!.hash });
  });

  it("gives no answer, and says what the node did not serve, where no block was given and no transaction of ours is shown; a later proof at a node that holds the state answers", async () => {
    const kept = memory();
    at200(532);
    for (let i = 0; i < 3; i++) {
      const p = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000 });
      expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
      expect((p as { detail?: string }).detail).toContain("the key's count at the finalized block: historical state 1f3dfcc5469c99a5eff41f479aa76909ccff1028a24b99e85b8fdfe6d055a7c9 is not available");
    }
    // What those proofs kept names no block, and is no obstacle: an archive node answers on the next.
    expect((kept.get(searchKey(0n)) as { passedIn?: unknown }).passedIn).toBeUndefined();
    node.override = undefined;
    delete node.retention;
    expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000 })).toEqual({ answer: "taken-by-another", block: node.blocks[TAKEN_IN]!.hash, transaction: other.hash });
  });

  it("never says the nonce is not yet taken from a latest block that is not shown to descend from the finalized one, as a backend on another chain answers it", async () => {
    at200(532);
    // The latest block, and the key's count at it, come from a backend on a chain where the nonce was never taken.
    const stray = chainOf(533, {}, "another chain ");
    const prior = node.override!;
    node.override = (method, params) => {
      if (method === "eth_getBlockByNumber" && params[0] === "latest") return { result: blockJson(stray[532]!, false) };
      if (method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === stray[532]!.hash) return { result: "0x0" };
      if (method === "eth_call" && (params[1] as { blockHash: string }).blockHash === stray[532]!.hash) return { result: stray[Number(BigInt((params[0] as { data: string }).data))]!.hash };
      if (method === "eth_getBlockByHash") {
        const b = stray.find((x) => x.hash === params[0]);
        if (b !== undefined) return { result: blockJson(b, params[1] === true) };
      }
      return prior(method, params);
    };
    const p = await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000 });
    expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
  });

  it("says nothing where the count at the latest block is asked of a backend one block behind, which does not know that block's hash; the next proof, answered by the node that holds it, keeps the block that took the nonce", async () => {
    const kept = memory();
    at200(362);
    const prior = node.override!;
    const latest = node.blocks[362]!.hash;
    node.override = (method, params) =>
      method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === latest ? { error: { code: -32000, message: "header not found" } } : prior(method, params);
    const p = await proof();
    expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect((p as { detail?: string }).detail).toContain("the key's count at the latest block: header not found");
    expect(kept.get(searchKey(0n))).toBeUndefined();
    node.override = prior;
    expect(await proof()).toMatchObject({ answer: "no-answer", reason: "not-finalized" });
    expect(kept.get(searchKey(0n))).toEqual({ passedIn: { number: String(TAKEN_IN), hash: node.blocks[TAKEN_IN]!.hash }, counted: true });
  });

  it("goes on from the blocks one proof read whole where the next block is not yet held by the backend that answers, one block behind: nothing is kept of the block not read, and the next proof reads it", async () => {
    const kept = memory();
    at200(532);
    const prior = node.override!;
    // The block above the one given is asked of a backend whose head is the block given.
    node.override = (method, params) => (method === "eth_getBlockByNumber" && params[0] === hex(BigInt(TAKEN_IN)) ? { result: null } : prior(method, params));
    expect(await proof()).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect((kept.get(searchKey(0n)) as { scanned?: unknown; passedIn?: unknown }).scanned).toBeUndefined();
    node.override = prior;
    expect(await proof()).toEqual({ answer: "taken-by-another", block: node.blocks[TAKEN_IN]!.hash, transaction: other.hash });
  });

  it("reads at most 8 blocks whole on one proof, goes on from them on the next, and reads none more than 256 above the block given", async () => {
    const kept = memory();
    at200(900);
    const from = 280n; // 22 blocks below the block that took the nonce
    const whole = () => node.asked.filter((c) => c.method === "eth_getBlockByNumber" && c.params[1] === true).length;
    const ask = () => nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000, from });
    expect(await ask()).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(whole()).toBe(8);
    expect((kept.get(searchKey(0n)) as { scanned: unknown }).scanned).toEqual({ from: "280", to: "288" });
    expect(await ask()).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(whole()).toBe(16);
    expect(await ask()).toEqual({ answer: "taken-by-another", block: node.blocks[TAKEN_IN]!.hash, transaction: other.hash });
    expect(whole()).toBe(22);
    // A block given 300 below the one that took the nonce: 256 blocks are read over 32 proofs, and no more.
    memory();
    node.asked = [];
    for (let i = 0; i < 34; i++) expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000, from: 2n })).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(whole()).toBe(256);
  }, 60_000);
});

describe("an endpoint that refuses state by block number long before it refuses it by block hash", () => {
  // A public endpoint's gate: a count by number more than 128 below its head is HTTP 403 with this body, while the
  // same count by the block's hash is answered.
  const GATE = { status: 403, body: JSON.stringify({ jsonrpc: "2.0", error: { code: -32602, message: "Archive requests require a personal token." }, id: 1 }) };

  it("answers taken-by-another for a transaction 300 blocks below the finalized block: the block above the one given holds it, and the counts by that block's hash and its parent's agree", async () => {
    const other = { hash: txHash("another"), from: KEY, nonce: 0n };
    node.blocks = chainOf(1_000, { 600: [other] });
    node.finalized = 900;
    node.history = true;
    node.http = (method, params) => (method === "eth_getTransactionCount" && typeof params[1] === "string" && Number(BigInt(params[1])) < 999 - 128 ? GATE : undefined);
    const p = await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 5_000, from: 599n });
    expect(p).toEqual({ answer: "taken-by-another", block: node.blocks[600]!.hash, transaction: other.hash });
    const byHash = node.asked.filter((c) => c.method === "eth_getTransactionCount" && typeof c.params[1] === "object").map((c) => (c.params[1] as { blockHash: string }).blockHash);
    expect(byHash).toEqual([node.blocks[900]!.hash, node.blocks[600]!.hash, node.blocks[599]!.hash]);
  });

  it("gives no answer, and drops the block, where a count the node serves by the hash of that block's parent has passed the nonce already, whatever the block's transactions say", async () => {
    const other = { hash: txHash("another"), from: KEY, nonce: 0n };
    node.blocks = chainOf(1_000, { 600: [other] });
    node.finalized = 900;
    node.history = true;
    const kept = memory();
    node.http = (method, params) => (method === "eth_getTransactionCount" && typeof params[1] === "string" && Number(BigInt(params[1])) < 999 - 128 ? GATE : undefined);
    node.override = (method, params) =>
      method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === node.blocks[599]!.hash ? { result: "0x1" } : undefined;
    expect(await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 5_000, from: 599n })).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(kept.get(searchKey(0n)) ?? undefined).toBeUndefined();
  });
});

describe("an endpoint that serves no state at its finalized block, nor at any other", () => {
  // As two public endpoints of a rollup answer every count and call that names a block: HTTP 400 with this body.
  const NONE = { status: 400, body: JSON.stringify({ id: 1, jsonrpc: "2.0", error: { message: "Unknown state. First available state is 1", code: 27 } }) };

  it("answers from blocks alone: the block that holds the key's transaction at the nonce, read by its hash, an ancestor of the finalized block by its headers", async () => {
    const other = { hash: txHash("another"), from: KEY, nonce: 0n };
    node.blocks = chainOf(400, { 250: [other] });
    node.finalized = 300;
    node.http = (method) => (method === "eth_getTransactionCount" || method === "eth_call" ? NONE : undefined);
    expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000, from: 249n })).toEqual({ answer: "taken-by-another", block: node.blocks[250]!.hash, transaction: other.hash });
    expect(await nonceProof(rpc, KEY, 0n, [other.hash], { deadline: performance.now() + 5_000 })).toEqual({ answer: "ours", block: node.blocks[250]!.hash, transaction: other.hash });
  });

  it("says the nonce is not yet taken at the finalized block where the block that holds the transaction is above it and descends from it: nothing final is shown", async () => {
    const other = { hash: txHash("another"), from: KEY, nonce: 0n };
    node.blocks = chainOf(400, { 350: [other] });
    node.finalized = 300;
    node.http = (method) => (method === "eth_getTransactionCount" || method === "eth_call" ? NONE : undefined);
    const p = await nonceProof(rpc, KEY, 0n, [other.hash], { deadline: performance.now() + 5_000 });
    expect(p).toMatchObject({ answer: "no-answer", reason: "not-finalized" });
    expect((p as { detail?: string }).detail).toContain("the key's count at the finalized block");
  });
});

describe("a node whose call at block n answers n's own hash for the block 8191 below it", () => {
  // As recorded of two public endpoints: read at block 26,488,627 by its hash, the history contract answered that
  // block's own hash for block 26,480,436, and reverted for the block 8,191 below that one asked at the same hash.
  const FINALIZED = 21_000;

  it("asks the history contract for the block 8190 below, never 8191, and shows a block 20,000 below the finalized one on the first proof", async () => {
    const landed = { hash: txHash("landed 20000 deep"), from: KEY, nonce: 0n };
    node.blocks = chainOf(FINALIZED + 64, { [FINALIZED - 20_000]: [landed] });
    node.finalized = FINALIZED;
    node.history = true;
    node.ownHashAtEdge = true;
    memory();
    expect(await finalizedReceipt(rpc, landed.hash, performance.now() + 30_000)).toEqual({ status: 1, blockNumber: BigInt(FINALIZED - 20_000), blockHash: node.blocks[FINALIZED - 20_000]!.hash });
    const hops = node.asked.filter((c) => c.method === "eth_call").map((c) => Number(BigInt((c.params[0] as { data: string }).data)));
    expect(hops).toEqual([FINALIZED - 8_190, FINALIZED - 16_380, FINALIZED - 20_000]);
    expect(await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 30_000 })).toEqual({ answer: "taken-by-another", block: node.blocks[FINALIZED - 20_000]!.hash, transaction: landed.hash });
  }, 120_000);

  it("shows a block exactly 8191 below the finalized one in two reads, 8190 below and then 1, never in the one read such a node answers with the finalized block's own hash", async () => {
    const landed = { hash: txHash("landed 8191 deep"), from: KEY, nonce: 0n };
    node.blocks = chainOf(FINALIZED + 64, { [FINALIZED - 8_191]: [landed] });
    node.finalized = FINALIZED;
    node.history = true;
    node.ownHashAtEdge = true;
    expect(await finalizedReceipt(rpc, landed.hash, performance.now() + 30_000)).toEqual({ status: 1, blockNumber: BigInt(FINALIZED - 8_191), blockHash: node.blocks[FINALIZED - 8_191]!.hash });
    expect(node.asked.filter((c) => c.method === "eth_call").map((c) => Number(BigInt((c.params[0] as { data: string }).data)))).toEqual([FINALIZED - 8_190, FINALIZED - 8_191]);
  }, 120_000);
});

describe("the block a proof is given, where it is no block below which the nonce was open", () => {
  it("finds the block that took the nonce where the block given is that block's own number, read from a backend on a fork, and the node holds no state at half of it", async () => {
    // The taker landed in block 2,080 of the chain; the head noted at signing, 2,080, was a fork's. The node keeps the
    // state of its last 600 blocks: half of 2,080 is far below them.
    const other = { hash: txHash("the taker"), from: KEY, nonce: 0n };
    node.blocks = chainOf(2_200, { 2080: [other] });
    node.finalized = 2_150;
    node.retention = 600;
    const kept = memory();
    expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000, from: 2_080n })).toEqual({ answer: "taken-by-another", block: node.blocks[2080]!.hash, transaction: other.hash });
    expect(kept.get(searchKey(0n))).toEqual({ passedIn: { number: "2080", hash: node.blocks[2080]!.hash }, counted: true });
  });

  it("finds it with no block given, as where the head could not be read at signing, on a node that keeps the state of its last 128 blocks", async () => {
    const other = { hash: txHash("the taker"), from: KEY, nonce: 0n };
    node.blocks = chainOf(2_200, { 2100: [other] });
    node.finalized = 2_136;
    node.retention = 128;
    expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000 })).toEqual({ answer: "taken-by-another", block: node.blocks[2100]!.hash, transaction: other.hash });
  });

  it("finds it where the block given is far above it, the count there having passed the nonce, and the node holds no state at the blocks between it and the chain's first", async () => {
    const other = { hash: txHash("the taker"), from: KEY, nonce: 0n };
    node.blocks = chainOf(2_200, { 2100: [other] });
    node.finalized = 2_136;
    node.retention = 128;
    expect(await nonceProof(rpc, KEY, 0n, [txHash("ours")], { deadline: performance.now() + 5_000, from: 2_130n })).toEqual({ answer: "taken-by-another", block: node.blocks[2100]!.hash, transaction: other.hash });
  });
});

describe("an endpoint that answers it is asked too fast", () => {
  /** The key's nonce 0 taken in block 4,000 of 9,000; no block given, so a proof makes some 30 calls. */
  function long(): Tx {
    const other = { hash: txHash("another"), from: KEY, nonce: 0n };
    node.blocks = chainOf(9_000, { 4000: [other] });
    node.finalized = 8_900;
    node.history = true;
    return other;
  }

  for (const [name, limit] of [
    ["HTTP 429 with a JSON-RPC error body", { status: 429, body: JSON.stringify({ code: -32007, message: "25/second request limit reached" }) }],
    ["HTTP 200 with a JSON-RPC error", { status: 200, body: JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32011, message: "request limit reached" } }) }],
    ["HTTP 429 with error -32005", { status: 429, body: JSON.stringify({ id: 1, jsonrpc: "2.0", error: { code: -32005, message: "rate limit exceeded" } }) }],
    [
      "HTTP 429 with error 429 in the words of a compute-unit limit",
      {
        status: 429,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: 429, message: "Your app has exceeded its compute units per second capacity. If you have retries enabled, you can safely ignore this message." },
        }),
      },
    ],
    [
      "HTTP 200 with error 429 in the words of a compute-unit limit",
      {
        status: 200,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          error: { code: 429, message: "Your app has exceeded its compute units per second capacity. If you have retries enabled, you can safely ignore this message." },
        }),
      },
    ],
    // Rate limits as public endpoints answered them: status, code and words as answered; ids, and fields naming the
    // caller, the moment or the advice, left out.
    ["HTTP 429, a plain-text body", { status: 429, body: "Too Many Requests" }],
    ["HTTP 429 with error 15", { status: 429, body: '{"id":1,"jsonrpc":"2.0","error":{"message":"You reached Public endpoint rate limit, please upgrade to paid plan","code":15}}' }],
    ["HTTP 429 with error -32016", { status: 429, body: '{"jsonrpc":"2.0","error":{"code":-32016,"message":"over rate limit"},"id":1}' }],
    ["HTTP 429 with error -32011", { status: 429, body: '{"jsonrpc":"2.0","id":1,"error":{"code":-32011,"message":"request limit reached"}}' }],
    [
      "HTTP 429 with error -32005 and data",
      {
        status: 429,
        body: '{"jsonrpc":"2.0","id":1,"error":{"data":{"code":"ErrAuthRateLimitRuleExceeded","message":"auth-level rate limit rule exceeded"},"code":-32005,"message":"rate-limit exceeded"}}',
      },
    ],
    [
      "HTTP 429 with a proxy's own JSON, no JSON-RPC error",
      {
        status: 429,
        body: '{"type":"https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1015/","title":"Error 1015: You are being rate limited","status":429,"detail":"You are being rate-limited by the website owner\'s configuration.","error_code":1015,"error_name":"rate_limited","error_category":"rate_limit","retryable":true,"retry_after":30}',
      },
    ],
  ] as const) {
    it(`asks the refused call again after a pause, slows every later call, and gives the proof in one go (${name})`, async () => {
      const other = long();
      // The tenth call of each second's first ten is refused once: as an endpoint that allows so many a second.
      let seen = 0;
      node.http = () => (++seen === 10 ? limit : undefined);
      const proof = await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 5_000 });
      expect(proof).toEqual({ answer: "taken-by-another", block: node.blocks[4000]!.hash, transaction: other.hash });
      // The refused call is the one asked again, and every call after the refusal starts at least the pause after the last.
      const refused = node.asked[9]!;
      expect(node.asked[10]).toMatchObject({ method: refused.method, params: refused.params });
      const gaps = node.asked.slice(10).map((c, i) => c.at - node.asked[9 + i]!.at);
      expect(gaps.length).toBeGreaterThan(3);
      expect(Math.min(...gaps)).toBeGreaterThanOrEqual(60);
    }, 30_000);
  }

  it("ends the proof where the endpoint goes on refusing, keeping what it found, and a later proof goes on from it", async () => {
    const other = long();
    const kept = memory();
    let seen = 0;
    node.http = () => (++seen > 8 ? { status: 429, body: "Too Many Requests" } : undefined);
    const p = await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 5_000 });
    expect(p).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect((p as { detail?: string }).detail).toContain("asked too fast");
    const range = kept.get(searchKey(0n)) as { below?: string; above: string };
    expect(BigInt(range.above)).toBeLessThan(8_900n);
    node.http = undefined;
    node.asked = [];
    // The endpoint stays slowed: the next proof, given the time, asks at that pace, and no count outside the range kept.
    expect(await nonceProof(rpc, KEY, 0n, [], { deadline: performance.now() + 25_000 })).toEqual({ answer: "taken-by-another", block: node.blocks[4000]!.hash, transaction: other.hash });
    for (const c of node.asked) {
      if (c.method === "eth_getTransactionCount" && typeof c.params[1] === "string") expect(BigInt(c.params[1])).toBeLessThan(BigInt(range.above));
    }
    expect(Math.min(...node.asked.slice(1).map((c, i) => c.at - node.asked[i]!.at))).toBeGreaterThanOrEqual(300);
  }, 60_000);

  it("counts calls refused at one moment once: after four proofs' calls are refused together, the pause is the first one, not eight times it", async () => {
    const other = setUp();
    node.delay = 20;
    let seen = 0;
    node.http = () => (++seen <= 4 ? { status: 429, body: "Too Many Requests" } : undefined);
    const proofs = await Promise.all(Array.from({ length: 4 }, () => nonceProof(rpc, KEY, 5n, [], { deadline: performance.now() + 20_000 })));
    for (const p of proofs) expect(p).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
    const gaps = node.asked.slice(5).map((c, i) => c.at - node.asked[4 + i]!.at);
    expect(Math.max(...gaps)).toBeLessThan(350);
  }, 30_000);
});

describe("proofs asked at the same moment", () => {
  it(`have at most ${CALLS_AT_ONCE} calls under way at the endpoint at once, and each gives its answer`, async () => {
    const other = setUp();
    node.delay = 5;
    const proofs = await Promise.all(Array.from({ length: 12 }, () => nonceProof(rpc, KEY, 5n, [], at())));
    for (const p of proofs) expect(p).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
    expect(node.most).toBeLessThanOrEqual(CALLS_AT_ONCE);
    expect(node.most).toBeGreaterThan(1);
  });
});

describe("the key's transaction at the nonce, among several of the key in one block", () => {
  it("names the one at the nonce asked, not the first of the key in the block", async () => {
    const five = { hash: txHash("at nonce 5"), from: KEY, nonce: 5n };
    const six = { hash: txHash("at nonce 6"), from: KEY, nonce: 6n };
    const place: Record<number, Tx[]> = {};
    for (let n = 0; n < 5; n++) place[3 + n] = [{ hash: txHash(`earlier ${n}`), from: KEY, nonce: BigInt(n) }];
    place[40] = [five, six];
    node.blocks = chainOf(130, place);
    node.finalized = 100;
    expect(await nonceProof(rpc, KEY, 6n, [six.hash], at())).toEqual({ answer: "ours", block: node.blocks[40]!.hash, transaction: six.hash });
    expect(await nonceProof(rpc, KEY, 6n, [five.hash], at())).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: six.hash });
    expect(await nonceProof(rpc, KEY, 5n, [six.hash], at())).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: five.hash });
  });
});

describe("passedAtFinalized", () => {
  it("answers from the key's count at the finalized block, by its hash: false where the count passed the nonce only above it, whatever the latest block's count", async () => {
    setUp();
    node.finalized = 30;
    expect(await passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).toBe(false);
    expect(node.asked.at(-1)).toMatchObject({ method: "eth_getTransactionCount", params: [KEY, { blockHash: node.blocks[30]!.hash, requireCanonical: true }] });
    node.finalized = 40;
    expect(await passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).toBe(true);
  });

  it("rejects where the node does not serve that count and nothing else shows it: the count at the latest block has passed the nonce, which says nothing of the finalized one", async () => {
    setUp();
    node.retention = 10;
    await expect(passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).rejects.toThrow("missing trie node");
  });

  it("answers false where the node does not serve that count, the count at the latest block is at or below the nonce, and the finalized block is an ancestor of that block", async () => {
    setUp();
    node.retention = 10;
    expect(await passedAtFinalized(rpc, KEY, 7n, performance.now() + 5_000)).toBe(false);
    // Not from a latest block of another chain than the finalized one.
    const stray = chainOf(130, {}, "another chain ");
    node.override = (method, params) => {
      if (method === "eth_getBlockByNumber" && params[0] === "latest") return { result: blockJson(stray[129]!, false) };
      if (method === "eth_getTransactionCount" && typeof params[1] === "object" && (params[1] as { blockHash: string }).blockHash === stray[129]!.hash) return { result: "0x0" };
      if (method === "eth_getBlockByHash") {
        const b = stray.find((x) => x.hash === params[0]);
        if (b !== undefined) return { result: blockJson(b, params[1] === true) };
      }
      return undefined;
    };
    await expect(passedAtFinalized(rpc, KEY, 7n, performance.now() + 5_000)).rejects.toThrow("missing trie node");
  });

  it("answers true where the node does not serve that count and the block a proof kept for the nonce, read by its hash, holds the key's transaction at it below the finalized block; rejects where the kept block is above it", async () => {
    setUp();
    node.retention = 10;
    const kept = memory();
    kept.set(searchKey(5n), { passedIn: { number: "40", hash: node.blocks[40]!.hash } });
    expect(await passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).toBe(true);
    node.finalized = 30;
    await expect(passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).rejects.toThrow("missing trie node");
    // Nor from a kept block that holds no transaction of the key at that nonce.
    node.finalized = 100;
    kept.set(searchKey(5n), { passedIn: { number: "90", hash: node.blocks[90]!.hash } });
    await expect(passedAtFinalized(rpc, KEY, 5n, performance.now() + 5_000)).rejects.toThrow("missing trie node");
  });
});

describe("a block kept at or below the finalized block, where the finalized block's count, served, has not passed the nonce", () => {
  it("is never answered from: it is dropped, and the proof says the nonce is not yet taken on the next", async () => {
    setUp();
    const kept = memory();
    // Kept for nonce 7, which no transaction took: block 90 holds the key's nonce 6. A node that states a
    // transaction of the key at nonce 7 there is contradicted by the count at the finalized block.
    kept.set(searchKey(7n), { passedIn: { number: "90", hash: node.blocks[90]!.hash } });
    // The counts by that block's hash and its parent's are not served; the finalized block's is.
    node.override = (method, params) => {
      if (method === "eth_getBlockByHash" && params[0] === node.blocks[90]!.hash && params[1] === true) {
        return { result: { ...blockJson(node.blocks[90]!, true), transactions: [{ hash: txHash("stated"), from: KEY, nonce: "0x7" }] } };
      }
      const at = method === "eth_getTransactionCount" && typeof params[1] === "object" ? (params[1] as { blockHash: string }).blockHash : undefined;
      return at === node.blocks[90]!.hash || at === node.blocks[89]!.hash ? { error: { code: -32000, message: "missing trie node" } } : undefined;
    };
    expect(await nonceProof(rpc, KEY, 7n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(kept.get(searchKey(7n)) ?? undefined).toBeUndefined();
    expect(await nonceProof(rpc, KEY, 7n, [], at())).toMatchObject({ answer: "no-answer", reason: "not-finalized" });
  });
});

describe("a block kept above the finalized block", () => {
  it("is never answered from: not-finalized while the finalized block is below it, the answer once it reaches it", async () => {
    const other = setUp();
    const kept = memory();
    kept.set(searchKey(5n), { passedIn: { number: "40", hash: node.blocks[40]!.hash } });
    node.finalized = 30;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "no-answer", reason: "not-finalized" });
    expect(kept.get(searchKey(5n))).toEqual({ passedIn: { number: "40", hash: node.blocks[40]!.hash } });
    node.finalized = 40;
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
  });

  it("is dropped, and searched for again, where the finalized block's count has passed the nonce below it: a block of another chain", async () => {
    const other = setUp();
    const kept = memory();
    // Kept from a fork on which the key's transaction landed in block 110; the node's own chain has no such block yet.
    const fork = chainOf(111, { 110: [{ hash: txHash("on the fork"), from: KEY, nonce: 5n }] }, "fork ");
    kept.set(searchKey(5n), { passedIn: { number: "110", hash: fork[110]!.hash } });
    node.blocks = node.blocks.slice(0, 105);
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toMatchObject({ answer: "no-answer", reason: "unreadable" });
    expect(kept.get(searchKey(5n)) ?? undefined).toBeUndefined();
    expect(await nonceProof(rpc, KEY, 5n, [], at())).toEqual({ answer: "taken-by-another", block: node.blocks[40]!.hash, transaction: other.hash });
  });
});

describe("finalizedReceipt, for a receipt in a block above the finalized block", () => {
  it("shows nothing, and asks the node nothing more", async () => {
    setUp();
    node.blocks[110]!.transactions.push({ hash: txHash("unfinalized"), from: OTHER, nonce: 0n });
    expect(await finalizedReceipt(rpc, txHash("unfinalized"), performance.now() + 5_000)).toBeUndefined();
    expect(node.asked.map((c) => [c.method, c.params[0]])).toEqual([
      ["eth_getTransactionReceipt", txHash("unfinalized")],
      ["eth_getBlockByNumber", "finalized"],
    ]);
  });
});
