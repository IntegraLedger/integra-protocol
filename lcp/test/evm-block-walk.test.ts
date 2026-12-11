// The block walk (the profile eip155-block-walk) over blocks recorded from public endpoints (test/fixtures/evm-blocks.json.gz,
// gathered on 2026-12-10, each with its endpoint and time: a block of every network the walk lists, and transactions
// read by hash): lcp's encoding reproduces each header's receipts root and bloom, the walk finds the two real EIP-3009
// uses in their blocks, and each control, a one-field edit of a real answer, fails the one rule it edits.
import { describe, expect, it } from "vitest";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { AUTHORIZATION_USED_TOPIC, ReaderError, type EvmReceipt, type Hex } from "../src/evm.js";
import {
  BLOCK_WALK_NETWORKS,
  EMPTY_TRIE_ROOT,
  logsBloom,
  receiptsRoot,
  walkBlocks,
  type EvmBlockReader,
  type EvmBlockReceipt,
  type EvmHeader,
  type WalkFilter,
} from "../src/internal/evm-block-walk.js";
import { proofDigest, searchDigest } from "../src/internal/search-position.js";
import { RECORDED, RECORDED_TXS, blockBefore, bloomOf, recorded, recordedTx, rootOf, type RecordedBlock } from "./evm-blocks.js";

const hex = (b: Uint8Array): string => `0x${Buffer.from(b).toString("hex")}`;
const lastNibble = (h: Hex): Hex => `${h.slice(0, -1)}${h.at(-1) === "0" ? "1" : "0"}` as Hex;

/** What a reader answers for a transaction by its hash: its receipt and its signed bytes, each `null` where not held. */
type ByHash = Readonly<Record<string, { readonly receipt: EvmReceipt | null; readonly raw: Hex | null }>>;

/** The transactions recorded by hash, as an endpoint answered them. */
const RECORDED_BY_HASH: ByHash = Object.fromEntries(RECORDED_TXS.map((t) => [t.hash.toLowerCase(), { receipt: t.receipt ?? null, raw: t.raw }]));

/**
 * A reader that serves one recorded block, its header and receipts as given, or as a control edits them; the block
 * before it, the one at the position at issue (`blockBefore`); and each transaction by its hash as recorded, or as a
 * control gives it.
 */
function oneBlock(header: EvmHeader, receipts: readonly EvmBlockReceipt[] | null, next?: EvmHeader, byHash: ByHash = RECORDED_BY_HASH): EvmBlockReader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async headers(from, to) {
      asked.push(`headers ${from}-${to}`);
      return [blockBefore(header), header, ...(next === undefined ? [] : [next])].filter((h) => h.number >= from && h.number <= to);
    },
    async blockReceipts(h) {
      asked.push(`receipts ${h.number}`);
      return receipts;
    },
    async receipt(tx) {
      asked.push(`receipt ${tx}`);
      return byHash[tx.toLowerCase()]?.receipt ?? null;
    },
    async raw(tx) {
      asked.push(`raw ${tx}`);
      return byHash[tx.toLowerCase()]?.raw ?? null;
    },
  };
}

/** A reader that serves two blocks before the use's, then the use's block with its receipts, as `oneBlock` serves one. */
function twoBlocks(first: EvmHeader, header: EvmHeader, receipts: readonly EvmBlockReceipt[]): EvmBlockReader & { asked: string[] } {
  const r = oneBlock(header, receipts);
  return {
    ...r,
    async headers(from, to) {
      r.asked.push(`headers ${from}-${to}`);
      return [blockBefore(first), first, header].filter((h) => h.number >= from && h.number <= to);
    },
    async blockReceipts(h) {
      r.asked.push(`receipts ${h.number}`);
      return h.number === header.number ? receipts : [];
    },
  };
}

/** The real use each vector block holds: the payer and nonce of its `AuthorizationUsed`, and its transaction. */
const USES = [
  {
    block: recorded("eip155:8453", 68_499_023n),
    tx: "0x5c1ab377e92ff8635f42e8c709418c7954edd2d950f45fd1bfb7b7e2a83da9a0" as Hex,
    payer: "0x000000000000000000000000be25df63b4dfb0857c667b789fdd72d377e51d89" as Hex,
    nonce: "0x98f37c99ac35ed24d1c933b773fad4a3092106438cd4e63708d0168f7b4e21a1" as Hex,
  },
  {
    block: recorded("eip155:1", 26_598_490n),
    tx: "0xe275a4eba9218fb10332a193b6b03b9171a40461358adb2a005ce153efdbf9d1" as Hex,
    payer: "0x000000000000000000000000c283d88ff38246f0ef666b1bf2b9e59180a182e8" as Hex,
    nonce: undefined as Hex | undefined,
  },
];
// The Ethereum use's nonce is the topic of its one `AuthorizationUsed` by that payer in that transaction.
USES[1]!.nonce = USES[1]!.block.receipts
  .find((r) => r.transactionHash === USES[1]!.tx)!
  .logs.find((l) => l.topics[0] === AUTHORIZATION_USED_TOPIC && l.topics[1] === USES[1]!.payer)!.topics[2] as Hex;

const filterOf = (u: (typeof USES)[number], nonce = u.nonce!): WalkFilter => ({ topics: [AUTHORIZATION_USED_TOPIC, u.payer, nonce] });
/** The digest of a walk's search whose position at issue is the block before the recorded one, by its recorded hash. */
const digestOf = (b: RecordedBlock, filters: readonly WalkFilter[]): Hex => searchDigest(b.network, filters, [b.header.parentHash]);
/** The walk of one recorded block, the position at issue the block before it. */
const walkOne = (b: RecordedBlock, reader: EvmBlockReader, filters: readonly WalkFilter[]) =>
  walkBlocks(reader, filters, { start: b.header.number, issued: b.header.parentHash, digest: digestOf(b, filters), final: b.header.number, latest: b.header.number });

describe("the receipts root and the bloom, on blocks recorded from public endpoints", () => {
  const conforming = RECORDED.filter((b) => !(b.network === "eip155:1" && b.header.number === 4_000_000n));

  it.each(conforming.map((b) => [`${b.network} ${b.header.number} (${[...new Set(b.raw.map((r) => r["type"]))].join(", ")})`, b] as const))(
    "%s: lcp's encoding of the receipts reproduces the header's receipts root, and their logs its bloom",
    (_, b) => {
      expect(b.receipts.length).toBe(b.transactions.length);
      expect(receiptsRoot(b.receipts)).toBe(b.header.receiptsRoot);
      expect(hex(logsBloom(b.receipts.flatMap((r) => r.logs)))).toBe(b.header.logsBloom);
      // The test's own encoder agrees, so that no test holds lcp's encoding to itself alone.
      expect(rootOf(b.receipts)).toBe(b.header.receiptsRoot);
    },
  );

  it("covers the types the profile names: 0, 2, 3, 4, OP 0x7e before and after Canyon, Arbitrum 0x6a, Bor 0x7f, Tempo 0x76", () => {
    const types = new Set(conforming.flatMap((b) => b.receipts.map((r) => r.type)));
    expect([...types].sort((a, b) => a - b)).toEqual([0, 2, 3, 4, 0x6a, 0x76, 0x7e, 0x7f]);
    const deposits = conforming.flatMap((b) => b.receipts.filter((r) => r.type === 0x7e));
    expect(deposits.some((r) => r.depositNonce !== undefined && r.depositReceiptVersion === undefined)).toBe(true);
    expect(deposits.some((r) => r.depositReceiptVersion !== undefined)).toBe(true);
  });

  it("a deposit receipt before Canyon commits to no deposit nonce: control, the same receipt given a receipt version fails the root", () => {
    const b = recorded("eip155:10", 105_300_000n);
    const i = b.receipts.findIndex((r) => r.type === 0x7e);
    expect(b.receipts[i]!.depositNonce).toBeDefined();
    expect(receiptsRoot(b.receipts)).toBe(b.header.receiptsRoot);
    const edited = b.receipts.map((r, k) => (k === i ? { ...r, depositReceiptVersion: 1n } : r));
    expect(receiptsRoot(edited)).not.toBe(b.header.receiptsRoot);
  });

  it("an endpoint that answers a status for a receipt before Byzantium, where the block commits to a state root, gives no answer the root admits", async () => {
    // Ethereum block 4,000,000 is before Byzantium (block 4,370,000): its receipts commit to a state root, and the endpoint
    // gave each a `status` and no `root`.
    const b = recorded("eip155:1", 4_000_000n);
    expect(b.raw.every((r) => r["status"] !== undefined && r["root"] === undefined)).toBe(true);
    expect(receiptsRoot(b.receipts)).not.toBe(b.header.receiptsRoot);
    const any = { topics: [b.receipts.find((r) => r.logs.length > 0)!.logs[0]!.topics[0]!] };
    const w = await walkOne(b, oneBlock(b.header, b.receipts), [any]);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("holds a recorded block of every network the walk lists", () => {
    expect([...new Set(RECORDED.map((b) => b.network))].sort()).toEqual(Object.keys(BLOCK_WALK_NETWORKS).sort());
  });

  it("the empty trie's root is the receipts root of a block with no receipt", () => {
    expect(receiptsRoot([])).toBe(EMPTY_TRIE_ROOT);
    expect(rootOf([])).toBe(EMPTY_TRIE_ROOT);
    expect(bloomOf([]).every((x) => x === 0)).toBe(true);
  });
});

describe.each(USES.map((u) => [`${u.block.network} block ${u.block.header.number}`, u] as const))("the real use in %s", (_, u) => {
  const b = u.block;

  it("is found: its bloom admits the filter, its receipts reproduce the root, and the log is among them", async () => {
    const reader = oneBlock(b.header, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(w.whole).toBe(true);
    expect(w.entries.map((e) => [e.transactionHash, e.topics[2]])).toEqual([[u.tx, u.nonce]]);
    expect(w.receipts.get(u.tx)).toMatchObject({ transactionHash: u.tx, status: 1, blockNumber: b.header.number });
    expect(reader.asked).toEqual([`headers ${b.header.number - 1n}-${b.header.number}`, `receipts ${b.header.number}`, `receipt ${u.tx}`, `raw ${u.tx}`]);
    expect(w.at()).toEqual({
      from: b.header.number,
      end: b.header.number,
      filters: proofDigest(digestOf(b, [filterOf(u)]), b.header.number),
      next: b.header.number + 1n,
      parent: b.header.hash,
      settled: { block: b.header.number, hash: b.header.hash },
    });
  });

  it("control, the nonce's last nibble changed: the bloom rejects the block, whose receipts are not read", async () => {
    const reader = oneBlock(b.header, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u, lastNibble(u.nonce!))]);
    expect(w).toMatchObject({ whole: true, entries: [] });
    expect(reader.asked).toEqual([`headers ${b.header.number - 1n}-${b.header.number}`]);
  });

  it("control, the use's log removed from its receipt: the root fails, unparseable", async () => {
    const edited = b.receipts.map((r) => (r.transactionHash !== u.tx ? r : { ...r, logs: r.logs.filter((l) => l.topics[2] !== u.nonce) }));
    expect(edited.length).toBe(b.receipts.length);
    const w = await walkOne(b, oneBlock(b.header, edited), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("control, the last receipt dropped: the receipts are short of the block, history-gap", async () => {
    const w = await walkOne(b, oneBlock(b.header, b.receipts.slice(0, -1)), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
  });

  it("control, an empty list for a block with transactions (Nethermind's answer for receipts it lacks): history-gap", async () => {
    const w = await walkOne(b, oneBlock(b.header, []), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
  });

  it("control, no receipts (null): history-gap", async () => {
    const w = await walkOne(b, oneBlock(b.header, null), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
  });

  it("control, one receipt naming another block: unparseable, the root unchanged", async () => {
    const edited = b.receipts.map((r, k) => (k === 0 ? { ...r, blockHash: lastNibble(r.blockHash) } : r));
    expect(receiptsRoot(edited)).toBe(b.header.receiptsRoot);
    const w = await walkOne(b, oneBlock(b.header, edited), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("control, a type-2 receipt given as type 1: the root fails, unparseable", async () => {
    const i = b.receipts.findIndex((r) => r.type === 2);
    const edited = b.receipts.map((r, k) => (k === i ? { ...r, type: 1 } : r));
    const w = await walkOne(b, oneBlock(b.header, edited), [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("control, the bloom zeroed over the same receipts root: the bloom shows nothing, the receipts are read, the use found", async () => {
    const zeroed = { ...b.header, logsBloom: `0x${"00".repeat(256)}` as Hex };
    const reader = oneBlock(zeroed, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u, lastNibble(u.nonce!)), filterOf(u)]);
    expect(reader.asked).toContain(`receipts ${b.header.number}`);
    expect(w.entries.map((e) => e.transactionHash)).toEqual([u.tx]);
  });

  it("control, the bloom cut to 255 bytes, its first byte dropped: the bloom shows nothing, the receipts are read, the use found", async () => {
    // The first byte, which holds bits 2,040 to 2,047: read as a bloom, the 255 bytes left would put every bit one byte
    // off, and the block, read as holding no log of the filter, would be skipped.
    const cut = { ...b.header, logsBloom: `0x${b.header.logsBloom.slice(4)}` as Hex };
    const reader = oneBlock(cut, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(reader.asked).toContain(`receipts ${b.header.number}`);
    expect(w.entries.map((e) => e.transactionHash)).toEqual([u.tx]);
  });

  it("control, the receipts root emptied over the same gasUsed: the header shows nothing, the receipts are read, the root fails, unparseable", async () => {
    // A block that used gas holds receipts, so an empty receipts root over a gasUsed that is not 0 is no block's header.
    expect(b.header.gasUsed).toBeGreaterThan(0n);
    const emptied = { ...b.header, receiptsRoot: EMPTY_TRIE_ROOT };
    const reader = oneBlock(emptied, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(reader.asked).toContain(`receipts ${b.header.number}`);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    // Answered no receipts, which reproduce the empty root, the block is short of the gas its header used: history-gap.
    const none = await walkOne(b, oneBlock(emptied, []), [filterOf(u)]);
    expect(none).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
  });

  // The link controls edit the recorded header of the use's block, its parentHash alone, over the block before it: a
  // stand-in that bears the recorded parent hash, its receipts root the empty trie's and its gas none, which the walk
  // skips, or, read as the block before the walk's position, reads only for its hash.
  const before = (): EvmHeader => ({
    number: b.header.number - 1n,
    hash: b.header.parentHash,
    parentHash: lastNibble(b.header.parentHash),
    logsBloom: `0x${"00".repeat(256)}` as Hex,
    receiptsRoot: EMPTY_TRIE_ROOT,
    gasUsed: 0n,
  });

  it("control, the recorded header's parentHash edited: the link fails, the walk ends at that block, read whole no further", async () => {
    const at = { start: b.header.number - 1n, issued: before().parentHash, digest: digestOf(b, [filterOf(u)]), final: b.header.number, latest: b.header.number };
    const linked = await walkBlocks(twoBlocks(before(), b.header, b.receipts), [filterOf(u)], at);
    expect(linked).toMatchObject({ whole: true });
    expect(linked.entries.map((e) => e.transactionHash)).toEqual([u.tx]);
    const broken = await walkBlocks(twoBlocks(before(), { ...b.header, parentHash: lastNibble(b.header.parentHash) }, b.receipts), [filterOf(u)], at);
    expect(broken.whole).toBe(false);
    expect(broken.failed).toBeUndefined();
    expect(broken.entries).toEqual([]);
    expect(broken.at()).toMatchObject({ next: b.header.number, parent: b.header.parentHash });
  });

  it("control, the recorded header's parentHash edited where the walk's position begins, the block before read again with the hash it carries: unparseable", async () => {
    const filters = [filterOf(u)];
    const digest = digestOf(b, filters);
    const proof = { from: b.header.number - 1n, end: b.header.number, filters: digest, next: b.header.number, parent: b.header.parentHash };
    const at = { start: b.header.number - 1n, issued: before().parentHash, digest, proof, final: b.header.number, latest: b.header.number };
    expect(await walkBlocks(twoBlocks(before(), b.header, b.receipts), filters, at)).toMatchObject({ whole: true, restarted: false });
    const w = await walkBlocks(twoBlocks(before(), { ...b.header, parentHash: lastNibble(b.header.parentHash) }, b.receipts), filters, at);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", restarted: false });
    expect(w.at()).toMatchObject({ next: b.header.number, parent: b.header.parentHash });
  });

  it("control, the hash the position at issue states edited, its recorded hash the header's parentHash: mismatch, the walk reads nothing past it", async () => {
    const reader = oneBlock(b.header, b.receipts);
    const filters = [filterOf(u)];
    const issued = lastNibble(b.header.parentHash);
    const w = await walkBlocks(reader, filters, { start: b.header.number, issued, digest: searchDigest(b.network, filters, [issued]), final: b.header.number, latest: b.header.number });
    expect(w).toMatchObject({ mismatch: true, whole: false, entries: [] });
    expect(reader.asked).toEqual([`headers ${b.header.number - 1n}-${b.header.number}`]);
    expect(await walkOne(b, oneBlock(b.header, b.receipts), filters)).toMatchObject({ mismatch: false, whole: true });
  });

  it("control, a header answered for another block than the one asked: unparseable, though its bloom admits no filter", async () => {
    const reader = { ...oneBlock(b.header, b.receipts), headers: async () => [blockBefore(b.header), { ...b.header, number: b.header.number + 1n }] };
    const w = await walkOne(b, reader, [filterOf(u, lastNibble(u.nonce!))]);
    expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    expect(reader.asked).toEqual([]);
  });

  it("control, a header read the reader rejects: the walk ends where it began, transport", async () => {
    const reader: EvmBlockReader = {
      headers: async () => {
        throw new ReaderError("transport", "rate limited");
      },
      blockReceipts: async () => b.receipts,
      receipt: async () => null,
      raw: async () => null,
    };
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "transport", entries: [] });
    expect(w.at()).toEqual({ from: b.header.number, end: b.header.number, filters: proofDigest(digestOf(b, [filterOf(u)]), b.header.number), next: b.header.number });
  });
});

describe("the transaction hash a receipt is named by, which the receipts root does not commit to", () => {
  it("is the keccak-256 of the transaction's signed bytes, as public endpoints answered them, for types 2, 0x7e before and after Canyon, 0x76 and 0x7f", () => {
    const held = RECORDED_TXS.filter((t) => t.raw !== null);
    expect(held.map((t) => t.raw!.slice(0, 4)).sort()).toEqual(["0x02", "0x02", "0x76", "0x7e", "0x7e", "0x7f"]);
    for (const t of held) expect(hex(keccak_256(Buffer.from(t.raw!.slice(2), "hex"))), t.hash).toBe(t.hash.toLowerCase());
    // Arbitrum One's public endpoint serves no eth_getRawTransactionByHash: a walk through it ends at a block that keeps a receipt.
    expect(RECORDED_TXS.filter((t) => t.raw === null).map((t) => t.endpoint)).toEqual(["https://arb1.arbitrum.io/rpc"]);
  });

  describe.each(USES.map((u) => [`${u.block.network} block ${u.block.header.number}`, u] as const))("in %s", (_, u) => {
    const b = u.block;
    const own = recordedTx(u.tx);
    const index = b.receipts.findIndex((r) => r.transactionHash === u.tx);
    const asRecorded = (edit: { receipt?: EvmReceipt | null; raw?: Hex | null }): ByHash => ({
      ...RECORDED_BY_HASH,
      [u.tx]: { receipt: edit.receipt === undefined ? own.receipt! : edit.receipt, raw: edit.raw === undefined ? own.raw : edit.raw },
    });

    it("the receipt read by its hash names the block, by number and hash, its index in it and its logs, as the endpoint recorded them", () => {
      expect(own.receipt).toMatchObject({ transactionHash: u.tx, blockNumber: b.header.number, blockHash: b.header.hash, transactionIndex: index });
      expect(own.receipt!.logs).toEqual(b.receipts[index]!.logs);
    });

    it("control, the use's receipt labelled with another transaction of the block: that hash's receipt names another index, unparseable, nothing kept", async () => {
      const other = b.receipts[0]!;
      expect(index).not.toBe(0);
      const relabelled = b.receipts.map((r, k) => (k === index ? { ...r, transactionHash: other.transactionHash } : r));
      // The root commits to no hash: the relabelled answer reproduces it.
      expect(receiptsRoot(relabelled)).toBe(b.header.receiptsRoot);
      const otherByHash: EvmReceipt = { transactionHash: other.transactionHash, status: 1, blockNumber: b.header.number, blockHash: b.header.hash, transactionIndex: 0, logs: other.logs };
      const byHash = { ...RECORDED_BY_HASH, [other.transactionHash.toLowerCase()]: { receipt: otherByHash, raw: null } };
      const w = await walkOne(b, oneBlock(b.header, relabelled, undefined, byHash), [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
      expect(w.receipts.size).toBe(0);
      expect(w.at()).toEqual({ from: b.header.number, end: b.header.number, filters: proofDigest(digestOf(b, [filterOf(u)]), b.header.number), next: b.header.number });
    });

    it("control, the receipt read by hash naming another block's hash: unparseable", async () => {
      const w = await walkOne(b, oneBlock(b.header, b.receipts, undefined, asRecorded({ receipt: { ...own.receipt!, blockHash: lastNibble(b.header.hash) } })), [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    });

    it("control, the receipt read by hash naming the next index: unparseable", async () => {
      const w = await walkOne(b, oneBlock(b.header, b.receipts, undefined, asRecorded({ receipt: { ...own.receipt!, transactionIndex: index + 1 } })), [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    });

    it("control, the receipt read by hash with its use's log removed: unparseable", async () => {
      const logs = own.receipt!.logs.filter((l) => l.topics[2] !== u.nonce);
      const w = await walkOne(b, oneBlock(b.header, b.receipts, undefined, asRecorded({ receipt: { ...own.receipt!, logs } })), [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    });

    it("control, the signed bytes' last byte changed: they hash to another transaction, unparseable", async () => {
      const w = await walkOne(b, oneBlock(b.header, b.receipts, undefined, asRecorded({ raw: lastNibble(own.raw!) })), [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
    });

    it("control, no receipt by that hash, and no signed bytes (null, or 0x): history-gap", async () => {
      for (const edit of [{ receipt: null }, { raw: null }, { raw: "0x" as Hex }]) {
        const w = await walkOne(b, oneBlock(b.header, b.receipts, undefined, asRecorded(edit)), [filterOf(u)]);
        expect(w, JSON.stringify(edit)).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
      }
    });

    it("control, a reader that refuses the signed bytes, as Arbitrum One's endpoint refuses the method: the walk ends at the block, transport", async () => {
      const reader = { ...oneBlock(b.header, b.receipts), raw: async () => Promise.reject(new ReaderError("transport", "the method eth_getRawTransactionByHash does not exist/is not available")) };
      const w = await walkOne(b, reader, [filterOf(u)]);
      expect(w).toMatchObject({ whole: false, failed: "transport", entries: [] });
    });
  });
});
