// The block walk (the profile eip155-block-walk) over blocks recorded from public endpoints (test/fixtures/evm-blocks.json.gz,
// gathered on 2026-12-10, each with its endpoint and time): lcp's encoding reproduces each header's receipts root and
// bloom, the walk finds the two real EIP-3009 uses in their blocks, and each control, a one-field edit of a real answer,
// fails the one rule it edits.
import { describe, expect, it } from "vitest";
import { AUTHORIZATION_USED_TOPIC, ReaderError, type Hex } from "../src/evm.js";
import {
  EMPTY_TRIE_ROOT,
  logsBloom,
  receiptsRoot,
  walkBlocks,
  type EvmBlockReader,
  type EvmBlockReceipt,
  type EvmHeader,
  type WalkFilter,
} from "../src/internal/evm-block-walk.js";
import { RECORDED, bloomOf, recorded, rootOf, type RecordedBlock } from "./evm-blocks.js";

const hex = (b: Uint8Array): string => `0x${Buffer.from(b).toString("hex")}`;
const lastNibble = (h: Hex): Hex => `${h.slice(0, -1)}${h.at(-1) === "0" ? "1" : "0"}` as Hex;

/** A reader that serves one recorded block, its header and receipts as given, or as a control edits them. */
function oneBlock(header: EvmHeader, receipts: readonly EvmBlockReceipt[] | null, next?: EvmHeader): EvmBlockReader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async headers(from, to) {
      asked.push(`headers ${from}-${to}`);
      return [header, ...(next === undefined ? [] : [next])].filter((h) => h.number >= from && h.number <= to);
    },
    async blockReceipts(h) {
      asked.push(`receipts ${h.number}`);
      return receipts;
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
const walkOne = (b: RecordedBlock, reader: EvmBlockReader, filters: readonly WalkFilter[]) =>
  walkBlocks(reader, filters, { start: b.header.number, final: b.header.number, latest: b.header.number });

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
    expect(reader.asked).toEqual([`headers ${b.header.number}-${b.header.number}`, `receipts ${b.header.number}`]);
    expect(w.at()).toEqual({ next: b.header.number + 1n, parent: b.header.hash, settled: { block: b.header.number, hash: b.header.hash } });
  });

  it("control, the nonce's last nibble changed: the bloom rejects the block, whose receipts are not read", async () => {
    const reader = oneBlock(b.header, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u, lastNibble(u.nonce!))]);
    expect(w).toMatchObject({ whole: true, entries: [] });
    expect(reader.asked).toEqual([`headers ${b.header.number}-${b.header.number}`]);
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

  it("control, the bloom cut to 255 bytes: the bloom shows nothing, the receipts are read, the use found", async () => {
    const cut = { ...b.header, logsBloom: b.header.logsBloom.slice(0, -2) as Hex };
    const reader = oneBlock(cut, b.receipts);
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(reader.asked).toContain(`receipts ${b.header.number}`);
    expect(w.entries.map((e) => e.transactionHash)).toEqual([u.tx]);
  });

  it("control, the next header's parentHash edited: the link fails, the walk ends at the next block, read whole no further", async () => {
    const next: EvmHeader = {
      number: b.next.number,
      hash: b.next.hash,
      parentHash: b.next.parentHash,
      logsBloom: `0x${"00".repeat(256)}` as Hex,
      receiptsRoot: EMPTY_TRIE_ROOT,
      gasUsed: 0n,
    };
    expect(b.next.parentHash).toBe(b.header.hash);
    const at = { start: b.header.number, final: b.header.number, latest: b.next.number };
    const linked = await walkBlocks(oneBlock(b.header, b.receipts, next), [filterOf(u)], at);
    expect(linked).toMatchObject({ whole: true });
    const broken = await walkBlocks(oneBlock(b.header, b.receipts, { ...next, parentHash: lastNibble(next.parentHash) }), [filterOf(u)], at);
    expect(broken.whole).toBe(false);
    expect(broken.failed).toBeUndefined();
    expect(broken.at()).toMatchObject({ next: b.next.number, parent: b.header.hash });
  });

  it("control, a header read the reader rejects: the walk ends where it began, transport", async () => {
    const reader: EvmBlockReader = {
      headers: async () => {
        throw new ReaderError("transport", "rate limited");
      },
      blockReceipts: async () => b.receipts,
    };
    const w = await walkOne(b, reader, [filterOf(u)]);
    expect(w).toMatchObject({ whole: false, failed: "transport", entries: [] });
    expect(w.at()).toEqual({ next: b.header.number });
  });
});
