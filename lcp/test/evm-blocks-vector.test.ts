// vectors/evm-blocks.json, the EVM blocks and transactions public endpoints answered: every recorded answer held to its
// chain, by this test's own encoder (evm-blocks.ts) and by lcp's. Each block's header to its hash; its receipts to its
// receipts root and bloom, each naming the block and the header's transaction at its index; its signed transactions to
// the hashes its header lists and to its transactions root; the next block and the block before each real use to it by
// their parent hash. Each transaction read by hash to its block. Each run walked by lcp's walk, which finds the use the
// run expects. Each reader conformance row's expect is what the row's member gives for its answer, read as the row's
// about states, and its request names the answer's block or transaction. An edit of a recorded value fails one of these.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { describe, expect, it } from "vitest";
import { AUTHORIZATION_USED_TOPIC, type EvmReceipt, type Hex } from "../src/evm.js";
import { logsBloom, orderedTrieRoot, receiptsRoot, walkBlocks, type EvmBlockReader, type EvmHeader, type WalkFilter } from "../src/internal/evm-block-walk.js";
import { searchDigest } from "../src/internal/search-position.js";
import { headerHashOf, headerOf, receiptByHashOf, receiptOf, rootOf, trieRootOf } from "./evm-blocks.js";
import { rowsOf } from "./rows.js";

type Json = Record<string, unknown>;
interface Packed {
  readonly bytes: number;
  readonly sha256: string;
  readonly brotli: string;
}
interface Block {
  readonly name: string;
  readonly network: `eip155:${string}`;
  readonly endpoint: string;
  readonly read: string;
  readonly header: Json & { number: string; hash: Hex; parentHash: Hex; transactionsRoot: Hex; receiptsRoot: Hex; logsBloom: Hex; transactions?: Hex[] };
  readonly next?: { number: string; hash: Hex; parentHash: Hex } | null;
  readonly receipts?: Packed;
  readonly signed?: Packed & { endpoint: string; read: string };
}
interface Tx {
  readonly endpoint: string;
  readonly read: string;
  readonly hash: Hex;
  readonly raw: Hex | null;
  readonly rawError?: { code: number; message: string };
  readonly receipt?: Json;
}
interface Run {
  readonly name: string;
  readonly block: string;
  readonly before: string;
  readonly filters: { topics: Hex[] }[];
  readonly expect: { whole: boolean; entries: Json[] };
}
interface Row {
  readonly case: string;
  readonly member: "headers" | "block" | "blockReceipts" | "receipt" | "raw";
  readonly request: { endpoint: string; method: string; params: unknown[] };
  readonly read: string;
  readonly answer: string | null;
  readonly expect: unknown;
}

const V = JSON.parse(readFileSync(new URL("../vectors/evm-blocks.json", import.meta.url), "utf8")) as {
  about: string;
  blocks: Block[];
  transactions: Tx[];
  runs: Run[];
  readerConformance: { about: string; rows: Row[] };
};
const BLOCKS = rowsOf(V.blocks, "evm-blocks.json blocks", { exact: 11 });
const TXS = rowsOf(V.transactions, "evm-blocks.json transactions", { exact: 7 });
const RUNS = rowsOf(V.runs, "evm-blocks.json runs", { exact: 2 });
const ROWS = rowsOf(V.readerConformance.rows, "evm-blocks.json readerConformance.rows", { exact: 32 });

const hex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString("hex")}`;
const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
const keccak = (h: string): Hex => hex(keccak_256(bytes(h)));
const q = (n: bigint | string): string => `0x${BigInt(n).toString(16)}`;

/** A packed answer's JSON value, once its text has the length and SHA-256 the file states. */
function unpacked<T>(p: Packed): T {
  const text = brotliDecompressSync(Buffer.from(p.brotli, "base64"));
  expect(text.length).toBe(p.bytes);
  expect(createHash("sha256").update(text).digest("hex")).toBe(p.sha256);
  return JSON.parse(text.toString("utf8")) as T;
}
const receiptsOf = (b: Block): Json[] => unpacked<Json[]>(b.receipts!);
const signedOf = (b: Block): Hex[] => (b.signed === undefined ? [] : unpacked<Hex[]>(b.signed));

/** The value a JSON Pointer (RFC 6901) names in the file. */
function at(pointer: string): unknown {
  let v: unknown = V;
  for (const key of pointer.split("/").slice(1)) v = (v as Record<string, unknown>)[key.replaceAll("~1", "/").replaceAll("~0", "~")];
  return v;
}
const blockAt = (pointer: string): Block => {
  const b = at(pointer) as Block;
  expect(BLOCKS).toContain(b);
  return b;
};

/** Integers as decimal strings, for comparing with a row's expect. */
const asJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

describe("evm-blocks.json: each block held to its chain", () => {
  it.each(BLOCKS.map((b) => [b.name, b] as const))("%s", (_, b) => {
    const h = b.header;
    // The header's fields hash to its hash.
    expect(headerHashOf(h)).toBe(h.hash);
    // Its signed transactions hash to the transactions it lists and reproduce its transactions root, by lcp's trie and
    // by this test's. An answer of eth_getHeaderByNumber lists none, and its root is held by the hash alone.
    if (h.transactions !== undefined) {
      const signed = signedOf(b);
      expect(signed.map(keccak)).toEqual(h.transactions.map((t) => t.toLowerCase()));
      expect(orderedTrieRoot(signed.map(bytes))).toBe(h.transactionsRoot);
      expect(trieRootOf(signed.map(bytes))).toBe(h.transactionsRoot);
    } else expect(b.signed).toBeUndefined();
    // Its receipts reproduce its receipts root and bloom, and each names the block and the transaction at its index.
    if (b.receipts !== undefined) {
      const raw = receiptsOf(b);
      expect(raw.length).toBe(h.transactions!.length);
      raw.forEach((r, i) => {
        expect(r["blockHash"]).toBe(h.hash);
        expect(BigInt(r["blockNumber"] as string)).toBe(BigInt(h.number));
        expect(Number(BigInt(r["transactionIndex"] as string))).toBe(i);
        expect(r["transactionHash"]).toBe(h.transactions![i]);
      });
      const receipts = raw.map(receiptOf);
      expect(receiptsRoot(receipts)).toBe(h.receiptsRoot);
      expect(rootOf(receipts)).toBe(h.receiptsRoot);
      expect(hex(logsBloom(receipts.flatMap((r) => r.logs)))).toBe(h.logsBloom);
    }
    // The next block names it as its parent; null only where the endpoint held none, Tempo's latest block then.
    if (b.next !== undefined) {
      if (b.next === null) expect(b.name).toBe("tempo-53144406");
      else expect([BigInt(b.next.number), b.next.parentHash]).toEqual([BigInt(h.number) + 1n, h.hash]);
    }
  });

  it("holds the receipts, the next block and the signed transactions of the eight blocks read whole, the header alone of the other three", () => {
    const has = (k: "receipts" | "next" | "signed") => BLOCKS.filter((b) => b[k] !== undefined).map((b) => b.name);
    const whole = ["base-68499023", "ethereum-26598490", "base-sepolia-69871048", "op-mainnet-105300000", "polygon-98792256", "tempo-moderato-48276466", "arbitrum-one-531984348", "tempo-53144406"];
    expect([has("receipts"), has("next")]).toEqual([whole, whole]);
    // Tempo's block 53,144,406 holds no transaction, and lists none for a signed transaction to hash to.
    expect(has("signed")).toEqual(whole.filter((n) => n !== "tempo-53144406"));
    expect(BLOCKS.filter((b) => b.header.transactions === undefined).map((b) => b.name)).toEqual(["base-68499022", "ethereum-26598489"]);
    expect(BLOCKS.filter((b) => b.header.transactions?.length === 0).map((b) => b.name)).toEqual(["tempo-53144406", "base-0"]);
  });

  it("the block before each real use is that block's parent", () => {
    for (const r of RUNS) expect(blockAt(r.before).header.hash).toBe(blockAt(r.block).header.parentHash);
  });
});

describe("evm-blocks.json: each transaction read by its hash held to its block", () => {
  it.each(TXS.map((t) => [t.hash, t] as const))("%s", (_, t) => {
    const b = BLOCKS.find((x) => x.header.transactions?.includes(t.hash))!;
    const i = b.header.transactions!.indexOf(t.hash);
    expect(i).toBeGreaterThanOrEqual(0);
    if (t.raw === null) {
      // The one endpoint that refused the method: Arbitrum One's, which serves no eth_getRawTransactionByHash.
      expect([t.endpoint, t.rawError?.code]).toEqual(["https://arb1.arbitrum.io/rpc", -32601]);
    } else {
      expect(keccak(t.raw)).toBe(t.hash.toLowerCase());
      expect(t.raw).toBe(signedOf(b)[i]);
    }
    // A receipt read by hash is the block's receipt at its index, member for member.
    if (t.receipt !== undefined) expect(t.receipt).toEqual(receiptsOf(b)[i]);
  });
});

/** A reader over one recorded block and the block before it, and the transactions read by hash, as recorded. */
function readerOf(before: EvmHeader, header: EvmHeader, receipts: ReturnType<typeof receiptOf>[]): EvmBlockReader {
  const byHash = new Map(TXS.map((t) => [t.hash.toLowerCase(), t]));
  return {
    headers: async (from, to) => [before, header].filter((h) => h.number >= from && h.number <= to),
    blockReceipts: async (h) => (h.hash === header.hash ? receipts : null),
    receipt: async (tx): Promise<EvmReceipt | null> => {
      const r = byHash.get(tx.toLowerCase())?.receipt;
      return r === undefined ? null : receiptByHashOf(r);
    },
    raw: async (tx) => byHash.get(tx.toLowerCase())?.raw ?? null,
  };
}

describe("evm-blocks.json runs: lcp's walk of each real use's block finds the use", () => {
  it.each(RUNS.map((r) => [r.name, r] as const))("%s", async (_, run) => {
    const b = blockAt(run.block);
    const header = headerOf(b.header);
    const before = headerOf(blockAt(run.before).header);
    const filters: WalkFilter[] = run.filters.map((f) => ({ topics: f.topics }));
    expect(filters.every((f) => f.topics[0] === AUTHORIZATION_USED_TOPIC)).toBe(true);
    const w = await walkBlocks(readerOf(before, header, receiptsOf(b).map(receiptOf)), filters, {
      start: header.number,
      issued: before.hash,
      digest: searchDigest(b.network, filters, [before.hash]),
      final: header.number,
      latest: header.number,
    });
    expect(w.whole).toBe(run.expect.whole);
    expect(asJson(w.entries.map((e) => ({ transactionHash: e.transactionHash, blockNumber: e.blockNumber, logIndex: e.logIndex, address: e.address, topics: e.topics, data: e.data })))).toEqual(
      run.expect.entries,
    );
  });
});

/** What each member gives for a row's answer, read as the readerConformance about states. */
function member(row: Row): unknown {
  const answer = row.answer === null ? null : at(row.answer);
  switch (row.member) {
    case "headers":
      return answer === null ? null : headerOf(answer as Json);
    case "block": {
      const h = answer as Json;
      return { number: BigInt(h["number"] as string), timestamp: BigInt(h["timestamp"] as string), hash: h["hash"] };
    }
    case "blockReceipts": {
      const block = blockAt(row.answer!.replace(/\/receipts$/, ""));
      const receipts = unpacked<Json[]>(answer as Packed).map(receiptOf);
      // Each receipt names the block, and the header's transaction at its index.
      expect(receipts.every((r) => r.blockHash === block.header.hash)).toBe(true);
      expect(receipts.map((r) => r.transactionHash)).toEqual(block.header.transactions);
      return { count: receipts.length, blockHash: block.header.hash, receiptsRoot: receiptsRoot(receipts) };
    }
    case "receipt":
      return receiptByHashOf(answer as Json);
    case "raw":
      return typeof answer === "string" ? answer : { rejects: true };
  }
}

describe("evm-blocks.json readerConformance: each row's expect is what its member gives for its answer", () => {
  it("holds rows for every member the walk and the position at issue read", () => {
    const count = (m: Row["member"]) => ROWS.filter((r) => r.member === m).length;
    expect([count("headers"), count("block"), count("blockReceipts"), count("receipt"), count("raw")]).toEqual([12, 3, 8, 2, 7]);
  });

  it.each(ROWS.map((r) => [r.case, r] as const))("%s", (_, row) => {
    expect(asJson(member(row))).toEqual(row.expect);
    // The request names the answer's block or transaction, at the endpoint and time it was recorded.
    if (row.answer === null) {
      const latest = BLOCKS.find((b) => b.next === null)!;
      expect([row.request.endpoint, row.request.params[0], row.read]).toEqual([latest.endpoint, q(BigInt(latest.header.number) + 1n), latest.read]);
      return;
    }
    const [, kind, index] = row.answer.split("/");
    if (kind === "blocks") {
      const b = BLOCKS[Number(index)]!;
      expect([row.request.endpoint, row.read]).toEqual([b.endpoint, b.read]);
      expect(row.request.params[0]).toBe(row.member === "blockReceipts" ? b.header.hash : q(b.header.number));
    } else {
      const t = TXS[Number(index)]!;
      expect([row.request.endpoint, row.read, row.request.params]).toEqual([t.endpoint, t.read, [t.hash]]);
    }
  });
});
