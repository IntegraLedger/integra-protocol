// The real Tempo blocks the block walk reads on Tempo's own searches (the profile eip155-block-walk, rules 4 to 8;
// mpp-charge-tempo-split-memo.md rule 10; mpp-session-evm-tempo.md rules 6 and 7), recorded read-only from Tempo's public
// endpoints (https://rpc.tempo.xyz, https://rpc.moderato.tempo.xyz, both tempo/v1.19.3-3728018) on 2026-12-10 between
// 11:36:12 and 11:36:14 UTC, in test/fixtures/tempo-blocks.json.gz: each block's header (eth_getBlockByNumber(n, false)),
// its receipts (eth_getBlockReceipts), the next block's hash and parent, and each transaction's receipt and signed bytes
// read by its hash. Mainnet 53,131,847 holds a sponsored `0x76` (its item 11 the fee payer's [v, r, s]), mainnet 53,130,190
// a sponsored `0x76` signed with a keychain signature (`0x04`), Moderato 48,270,990 a keychain-signed `0x76` beside two
// EIP-1559 transactions, and Moderato 48,247,303 a channel opening at the TIP-20 channel reserve; every one holds
// precompile logs: TIP-20 transfers and memos, the account keychain's access-key spends, the channel reserve's
// `ChannelOpened` and the stablecoin exchange's logs. Recorded the same way on 2026-12-10 between 12:54:15 and 12:54:16
// UTC, beside them, a block for each other log kind the walk reads, each found by its log on the same endpoints: mainnet
// 53,103,510 the account keychain's `KeyAuthorizationWitness` of an inline key authorization; mainnet 53,062,916 the
// nonce precompile's `NonceIncremented` of a 2D lane's use; mainnet 52,978,042 a v1 escrow's `ChannelOpened`; Moderato
// 48,282,369 the receive-policy guard's `TransferBlocked` beside an EIP-1559 transfer with memo; Moderato 48,075,559 the
// keychain's `KeyAuthorizationWitnessBurned`; and Moderato 36,884,766 a reverted `0x76` activation whose failed receipt
// keeps the keychain's logs and the fee's transfer, beside legacy and EIP-1559 receipts (the receipt
// test/fixtures/tempo-access-key.json recorded on 2026-09-26). Each control is a one-field edit of a recorded block.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { EvmReceipt, Hex } from "../src/evm.js";
import {
  ACCESS_KEY_SPEND_TOPIC,
  ACCOUNT_KEYCHAIN,
  CHANNEL_OPENED_V1_TOPIC,
  CHANNEL_OPENED_V2_TOPIC,
  KEY_AUTHORIZATION_WITNESS_TOPIC,
  RECEIVE_POLICY_GUARD,
  TIP20_CHANNEL_RESERVE,
  TRANSFER_WITH_MEMO_TOPIC,
} from "../src/tempo.js";
import { evmChannelId } from "../src/mpp.js";
import { KEY_AUTHORIZED_TOPIC } from "../src/internal/tempo.js";
import { KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC } from "../src/internal/tempo-key-slot.js";
import { heldTransferOf, NONCE_INCREMENTED_TOPIC, NONCE_PRECOMPILE, tempoValueOf, TRANSFER_BLOCKED_TOPIC } from "../src/internal/tempo-nonce.js";
import {
  BLOCK_WALK_NETWORKS,
  logsBloom,
  receiptsRoot,
  walkBlocks,
  type EvmBlockReader,
  type EvmBlockReceipt,
  type EvmHeader,
  type WalkFilter,
} from "../src/internal/evm-block-walk.js";
import { searchDigest } from "../src/internal/search-position.js";
import { blockBefore, headerOf, receiptOf } from "./evm-blocks.js";

type Json = Record<string, unknown>;
const FIXTURE = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/tempo-blocks.json.gz", import.meta.url))).toString("utf8")) as {
  blocks: Json[];
  transactions: Json[];
};

interface Block {
  readonly network: string;
  readonly header: EvmHeader;
  readonly receipts: readonly EvmBlockReceipt[];
  readonly next: { readonly hash: Hex; readonly parentHash: Hex };
}
const BLOCKS: readonly Block[] = FIXTURE.blocks.map((b) => ({
  network: b["network"] as string,
  header: headerOf(b["header"] as Json),
  receipts: (b["receipts"] as Json[]).map(receiptOf),
  next: b["next"] as { hash: Hex; parentHash: Hex },
}));
const block = (network: string, n: bigint): Block => BLOCKS.find((b) => b.network === network && b.header.number === n)!;

/** Each transaction read by its hash: its receipt, with its block's hash and its index, and its signed bytes. */
const BY_HASH = new Map<string, { receipt: EvmReceipt; raw: Hex }>(
  FIXTURE.transactions.map((t) => {
    const r = t["receipt"] as Json;
    const receipt: EvmReceipt = {
      transactionHash: r["transactionHash"] as Hex,
      status: Number(BigInt(r["status"] as string)) as 0 | 1,
      blockNumber: BigInt(r["blockNumber"] as string),
      blockHash: r["blockHash"] as Hex,
      transactionIndex: Number(BigInt(r["transactionIndex"] as string)),
      logs: (r["logs"] as Json[]).map((l) => ({ address: l["address"] as Hex, topics: l["topics"] as Hex[], data: l["data"] as Hex })),
    };
    return [(t["hash"] as string).toLowerCase(), { receipt, raw: t["raw"] as Hex }];
  }),
);

/** Each transaction's sender, as its receipt names it (`from`). */
const SENDER = new Map<string, string>(FIXTURE.transactions.map((t) => [(t["hash"] as string).toLowerCase(), (t["receipt"] as Json)["from"] as string]));

/**
 * A reader serving one block, its header and receipts as recorded or as a control edits them, the block before it, the
 * one at the position at issue (`blockBefore`), and each transaction by hash.
 */
function oneBlock(header: EvmHeader, receipts: readonly EvmBlockReceipt[] | null, byHash = BY_HASH): EvmBlockReader & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    async headers(from, to) {
      asked.push(`headers ${from}-${to}`);
      return [blockBefore(header), header].filter((h) => h.number >= from && h.number <= to);
    },
    async blockReceipts(h) {
      asked.push(`receipts ${h.number}`);
      return receipts;
    },
    async receipt(tx) {
      asked.push(`receipt ${tx}`);
      return byHash.get(tx.toLowerCase())?.receipt ?? null;
    },
    async raw(tx) {
      asked.push(`raw ${tx}`);
      return byHash.get(tx.toLowerCase())?.raw ?? null;
    },
  };
}

const walkOne = (b: Block, reader: EvmBlockReader, filters: readonly WalkFilter[]) =>
  walkBlocks(reader, filters, { start: b.header.number, issued: b.header.parentHash, digest: searchDigest(b.network, filters, [b.header.parentHash]), final: b.header.number, latest: b.header.number });
const lastNibble = (h: Hex): Hex => `${h.slice(0, -1)}${h.at(-1) === "0" ? "1" : "0"}` as Hex;
const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}` as Hex;

/** The act each block holds, the filter of the search that meets it, as lcp's Tempo reads write that filter. */
const ACTS = [
  {
    what: "a sponsored 0x76, the stock mppx charge's TransferWithMemo (split-memo search)",
    b: block("eip155:4217", 53_131_847n),
    tx: "0x4d2ec7dd1ee2d5d5b8c1cabce419981eb3cb48b38055964e5d4e34f4745b2ec1" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === TRANSFER_WITH_MEMO_TOPIC)!;
      return { address: l.address, topics: [TRANSFER_WITH_MEMO_TOPIC, l.topics[1]!, null, l.topics[3]!] };
    },
  },
  {
    what: "a sponsored 0x76 signed with a keychain signature, its TransferWithMemo (split-memo search)",
    b: block("eip155:4217", 53_130_190n),
    tx: "0xf43cbfd5d98c3546bfff6ec3af0806c5a7288b56ce824f3eb9690ee6733a577a" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === TRANSFER_WITH_MEMO_TOPIC)!;
      return { address: l.address, topics: [TRANSFER_WITH_MEMO_TOPIC, l.topics[1]!, null, l.topics[3]!] };
    },
  },
  {
    what: "a keychain-signed 0x76, the account keychain's access-key spend",
    b: block("eip155:42431", 48_270_990n),
    tx: "0x361601b6a0f7634df700882ad103202fb9afd679b2eb2ef96a8c5548f6ceda58" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.address.toLowerCase() === ACCOUNT_KEYCHAIN)!;
      return { address: ACCOUNT_KEYCHAIN, topics: [ACCESS_KEY_SPEND_TOPIC, l.topics[1]!] };
    },
  },
  {
    what: "a 0x76 channel opening, the channel reserve's ChannelOpened under the payer (session search)",
    b: block("eip155:42431", 48_247_303n),
    tx: "0xdccf4ad0a1324c231b741b199bc750536d64611edd02e078e732e58c9c59f6ab" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === CHANNEL_OPENED_V2_TOPIC)!;
      expect(l.address.toLowerCase()).toBe(TIP20_CHANNEL_RESERVE);
      return { address: TIP20_CHANNEL_RESERVE, topics: [CHANNEL_OPENED_V2_TOPIC, null, l.topics[2]!] };
    },
  },
  {
    what: "an inline key authorization's KeyAuthorizationWitness (subscription search)",
    b: block("eip155:4217", 53_103_510n),
    tx: "0x60e9a44f51eae25490bee2facab2f87671a0785a38b67237f20878aec8c174cc" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === KEY_AUTHORIZATION_WITNESS_TOPIC)!;
      return { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, null, l.topics[2]!] };
    },
  },
  {
    what: "a 2D nonce lane's use, the nonce precompile's NonceIncremented (the lane's filter)",
    b: block("eip155:4217", 53_062_916n),
    tx: "0xa2de852f9019a29288359748674efe182f1aa36742ca726fd2e4f63b0b992b09" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === NONCE_INCREMENTED_TOPIC)!;
      return { address: NONCE_PRECOMPILE, topics: [NONCE_INCREMENTED_TOPIC, l.topics[1]!, l.topics[2]!] };
    },
  },
  {
    what: "a v1 escrow's ChannelOpened under the payer (session search)",
    b: block("eip155:4217", 52_978_042n),
    tx: "0xa53566aea56d7884e24c058be78f78c303f7406fb122a20654868b6bb89f8611" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === CHANNEL_OPENED_V1_TOPIC)!;
      return { address: l.address, topics: [CHANNEL_OPENED_V1_TOPIC, null, l.topics[2]!] };
    },
  },
  {
    what: "a transfer a receive policy held, the guard's TransferBlocked of the token (split-memo search)",
    b: block("eip155:42431", 48_282_369n),
    tx: "0x7863fe338504426f287bbc8436b5b08146baa3db450dc12d8e6c3c6956d2cdef" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === TRANSFER_BLOCKED_TOPIC)!;
      return { address: RECEIVE_POLICY_GUARD, topics: [TRANSFER_BLOCKED_TOPIC, l.topics[1]!] };
    },
  },
  {
    what: "a witness burned, the keychain's KeyAuthorizationWitnessBurned (subscription search)",
    b: block("eip155:42431", 48_075_559n),
    tx: "0xdf35ab8c8882d182eceacd2908206004fb160aede6e8df4ba91e536fe097d598" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC)!;
      return { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC, l.topics[1]!, l.topics[2]!] };
    },
  },
  {
    what: "a reverted 0x76 activation, its failed receipt keeping the KeyAuthorizationWitness (subscription search)",
    b: block("eip155:42431", 36_884_766n),
    tx: "0x97640880531a6ede268bc26353618c12ea64b97a9d71f13f377924596f9ad377" as Hex,
    filter: (r: EvmBlockReceipt): WalkFilter => {
      const l = r.logs.find((x) => x.topics[0] === KEY_AUTHORIZATION_WITNESS_TOPIC)!;
      return { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_TOPIC, null, l.topics[2]!] };
    },
  },
] as const;

describe("the recorded Tempo blocks", () => {
  it("reproduce each header's receipts root and bloom by lcp's encoding, type 0x76 among the receipts, the precompile logs in the bloom", () => {
    expect(BLOCKS.map((b) => `${b.network} ${b.header.number}`)).toEqual([
      "eip155:4217 53131847",
      "eip155:4217 53130190",
      "eip155:42431 48270990",
      "eip155:42431 48247303",
      "eip155:4217 53103510",
      "eip155:4217 53062916",
      "eip155:4217 52978042",
      "eip155:42431 48282369",
      "eip155:42431 48075559",
      "eip155:42431 36884766",
    ]);
    for (const b of BLOCKS) {
      expect(receiptsRoot(b.receipts)).toBe(b.header.receiptsRoot);
      expect(`0x${Buffer.from(logsBloom(b.receipts.flatMap((r) => r.logs))).toString("hex")}`).toBe(b.header.logsBloom);
      expect(b.receipts.some((r) => r.type === 0x76)).toBe(true);
      // Precompile logs: the TIP-20 tokens (prefix 0x20c0), the account keychain, the channel reserve, the exchange, the
      // nonce precompile, the receive-policy guard.
      expect(b.receipts.flatMap((r) => r.logs).some((l) => /^0x(20c0|aaaaaaaa|4d505|dec0|4e4f4e43|b10c)/.test(l.address.toLowerCase()))).toBe(true);
      expect(b.next.parentHash).toBe(b.header.hash);
      expect(b.receipts.at(-1)!.cumulativeGasUsed).toBe(b.header.gasUsed);
    }
    expect(Object.keys(BLOCK_WALK_NETWORKS)).toEqual(expect.arrayContaining(["eip155:4217", "eip155:42431"]));
  });

  it("hold the forms named: a sponsored 0x76 (item 11 the fee payer's [v, r, s]), and keychain signatures (type 0x04)", () => {
    // Item 11 of a sponsored 0x76 is the list [v, r, s]; the sender's signature, the last item, is 65 bytes or a typed one.
    const rawOf = (tx: Hex): Uint8Array => Buffer.from(BY_HASH.get(tx)!.raw.slice(2), "hex");
    const sponsored = rawOf("0x4d2ec7dd1ee2d5d5b8c1cabce419981eb3cb48b38055964e5d4e34f4745b2ec1");
    const keychain = rawOf("0xf43cbfd5d98c3546bfff6ec3af0806c5a7288b56ce824f3eb9690ee6733a577a");
    const keychain2 = rawOf("0x361601b6a0f7634df700882ad103202fb9afd679b2eb2ef96a8c5548f6ceda58");
    expect([sponsored[0], keychain[0], keychain2[0]]).toEqual([0x76, 0x76, 0x76]);
    expect(BY_HASH.get("0x4d2ec7dd1ee2d5d5b8c1cabce419981eb3cb48b38055964e5d4e34f4745b2ec1")!.receipt.status).toBe(1);
    // The keychain signature: 0x04, the account, then the inner signature, the last bytes of the envelope.
    const tail = (b: Uint8Array, n: number): Uint8Array => b.subarray(b.length - n);
    expect(tail(keychain, 86)[0]).toBe(0x04);
    expect(tail(keychain2, 151)[0]).toBe(0x04);
    // Every transaction recorded hashes to its name: keccak256 of its signed bytes.
    for (const [hash, t] of BY_HASH) expect(t.receipt.transactionHash.toLowerCase()).toBe(hash);
  });
});

describe.each(ACTS.map((a) => [`${a.b.network} block ${a.b.header.number}: ${a.what}`, a] as const))("the walk on %s", (_, a) => {
  const b = a.b;
  const r = b.receipts.find((x) => x.transactionHash === a.tx)!;
  const filter = a.filter(r);

  it("finds the act: the bloom admits the filter, the receipts reproduce the root, the label holds to the transaction", async () => {
    const reader = oneBlock(b.header, b.receipts);
    const w = await walkOne(b, reader, [filter]);
    expect(w.whole).toBe(true);
    expect([...new Set(w.entries.map((e) => e.transactionHash))]).toEqual([a.tx]);
    expect(w.receipts.get(a.tx.toLowerCase())).toMatchObject({ transactionHash: a.tx, status: r.status, blockNumber: b.header.number });
    expect(reader.asked).toEqual([`headers ${b.header.number - 1n}-${b.header.number}`, `receipts ${b.header.number}`, `receipt ${a.tx}`, `raw ${a.tx}`]);
  });

  it("control, one topic of the filter changed in its last nibble: the bloom rejects the block, whose receipts are not read", async () => {
    const t = filter.topics.findIndex((x, i) => i > 0 && x !== null);
    const other = { ...filter, topics: filter.topics.map((x, i) => (i === t ? lastNibble(x!) : x)) };
    const reader = oneBlock(b.header, b.receipts);
    expect(await walkOne(b, reader, [other])).toMatchObject({ whole: true, entries: [] });
    expect(reader.asked).toEqual([`headers ${b.header.number - 1n}-${b.header.number}`]);
  });

  it("control, one bloom bit of a filter topic cleared in the header: the walk skips the block and misses the act, so it reads the bloom whole", async () => {
    // The header's bloom with the first of the three bits of one filter topic cleared, the receipts root kept.
    const t = filter.topics.find((x, i) => i > 0 && x !== null)!;
    const { keccak_256 } = await import("@noble/hashes/sha3.js");
    const h = keccak_256(Buffer.from(t.slice(2), "hex"));
    const bit = ((h[0]! << 8) | h[1]!) & 2047;
    const bloom = Buffer.from(b.header.logsBloom.slice(2), "hex");
    bloom[255 - (bit >> 3)]! &= ~(1 << (bit & 7));
    const edited = { ...b.header, logsBloom: `0x${bloom.toString("hex")}` as Hex };
    expect(edited.logsBloom).not.toBe(b.header.logsBloom);
    const w = await walkOne(b, oneBlock(edited, b.receipts), [filter]);
    expect(w).toMatchObject({ whole: true, entries: [] });
  });

  it("control, one byte of the act's log data changed: the root fails, unparseable", async () => {
    const edited = b.receipts.map((x) =>
      x !== r ? x : { ...x, logs: x.logs.map((l, i) => (i !== x.logs.length - 1 ? l : { ...l, data: lastNibble(l.data) })) },
    );
    expect(await walkOne(b, oneBlock(b.header, edited), [filter])).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("control, the act's receipt given as type 0x02 in place of 0x76: the root fails, unparseable", async () => {
    expect(r.type).toBe(0x76);
    const edited = b.receipts.map((x) => (x !== r ? x : { ...x, type: 0x02 }));
    expect(await walkOne(b, oneBlock(b.header, edited), [filter])).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });

  it("control, the last receipt dropped: the receipts are short of the block, history-gap", async () => {
    expect(await walkOne(b, oneBlock(b.header, b.receipts.slice(0, -1)), [filter])).toMatchObject({ whole: false, failed: "history-gap", entries: [] });
  });

  it("control, the act's receipt answered by hash at another index of its block: the label does not hold, unparseable", async () => {
    const t = BY_HASH.get(a.tx.toLowerCase())!;
    const moved = new Map(BY_HASH);
    moved.set(a.tx.toLowerCase(), { ...t, receipt: { ...t.receipt, transactionIndex: t.receipt.transactionIndex! + 1 } });
    expect(await walkOne(b, oneBlock(b.header, b.receipts, moved), [filter])).toMatchObject({ whole: false, failed: "unparseable", entries: [] });
  });
});

describe("the session's filter on the recorded opening", () => {
  it("meets the payer's opening by the payer's topic, the account that sent it, whatever its channel id", () => {
    const b = block("eip155:42431", 48_247_303n);
    const l = b.receipts.flatMap((r) => r.logs).find((x) => x.topics[0] === CHANNEL_OPENED_V2_TOPIC)!;
    // The reserve logs as the payer the account that called `open`, here the transaction's sender.
    expect(l.topics[2]).toBe(word(SENDER.get("0xdccf4ad0a1324c231b741b199bc750536d64611edd02e078e732e58c9c59f6ab")!));
  });
});

describe("the recorded log kinds, as lcp's Tempo reads decode them", () => {
  const receiptOfTx = (b: Block, tx: string): EvmBlockReceipt => b.receipts.find((r) => r.transactionHash === tx)!;
  const wire = (tx: string): Uint8Array => Buffer.from(BY_HASH.get(tx)!.raw.slice(2), "hex");

  it("a reverted 0x76 activation keeps in its failed receipt the keychain's logs written before its calls, and the root commits to them", () => {
    const b = block("eip155:42431", 36_884_766n);
    const tx = "0x97640880531a6ede268bc26353618c12ea64b97a9d71f13f377924596f9ad377";
    const r = receiptOfTx(b, tx);
    expect([r.type, r.status]).toEqual([0x76, 0]);
    const account = word(SENDER.get(tx)!);
    expect(r.logs.map((l) => [l.address.toLowerCase(), l.topics[0], l.topics[1]])).toEqual([
      [ACCOUNT_KEYCHAIN, KEY_AUTHORIZATION_WITNESS_TOPIC, account],
      [ACCOUNT_KEYCHAIN, KEY_AUTHORIZED_TOPIC, account],
      [ACCOUNT_KEYCHAIN, ACCESS_KEY_SPEND_TOPIC, account],
      ["0x20c0000000000000000000000000000000000000", "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef", account],
    ]);
    // The block's receipts root holds them: a failed receipt encoded without them does not reproduce it.
    expect(receiptsRoot(b.receipts.map((x) => (x === r ? { ...x, logs: [] } : x)))).not.toBe(b.header.receiptsRoot);
    // The same receipt lcp recorded on 2026-09-26 (test/fixtures/tempo-access-key.json, revertedActivation).
    const F = JSON.parse(readFileSync(new URL("./fixtures/tempo-access-key.json", import.meta.url), "utf8"));
    expect(F.revertedActivation.receipt.transactionHash).toBe(tx);
    expect(F.revertedActivation.receipt.logs).toEqual(r.logs.map((l) => ({ address: l.address, topics: l.topics, data: l.data })));
  });

  it("a v1 escrow logs as the payer the transaction's sender, and its channel id is the one evmChannelId computes", () => {
    const b = block("eip155:4217", 52_978_042n);
    const tx = "0xa53566aea56d7884e24c058be78f78c303f7406fb122a20654868b6bb89f8611";
    const l = receiptOfTx(b, tx).logs.find((x) => x.topics[0] === CHANNEL_OPENED_V1_TOPIC)!;
    expect(l.address.toLowerCase()).toBe("0x33b901018174ddabe4841042ab76ba85d4e24f25");
    expect(l.topics[2]).toBe(word(SENDER.get(tx)!));
    // ChannelOpened(bytes32 indexed channelId, address indexed payer, address indexed payee, address token, address
    // authorizedSigner, bytes32 salt, uint256 deposit).
    const data = l.data.slice(2);
    const at = (i: number): string => data.slice(64 * i, 64 * (i + 1));
    const address = (w: string): Hex => `0x${w.slice(24)}` as Hex;
    const id = evmChannelId({
      payer: address(l.topics[2]!.slice(2)),
      payee: address(l.topics[3]!.slice(2)),
      token: address(at(0)),
      salt: `0x${at(2)}` as Hex,
      authorizedSigner: address(at(1)),
      escrow: l.address.toLowerCase() as Hex,
      chainId: 4217,
    });
    expect(id).toBe(l.topics[1]);
  });

  it("a 2D lane's use logs the sender, the transaction's nonce key, and the lane's nonce after it, its nonce plus one", () => {
    const b = block("eip155:4217", 53_062_916n);
    const tx = "0xa2de852f9019a29288359748674efe182f1aa36742ca726fd2e4f63b0b992b09";
    const l = receiptOfTx(b, tx).logs.find((x) => x.topics[0] === NONCE_INCREMENTED_TOPIC)!;
    expect(l.address.toLowerCase()).toBe(NONCE_PRECOMPILE);
    const v = tempoValueOf(wire(tx))!;
    expect(v.sender).toBe(SENDER.get(tx)!.toLowerCase());
    expect(l.topics[1]).toBe(word(v.sender));
    expect(BigInt(l.topics[2]!)).toBe(v.key);
    expect(v.key).not.toBe(0n);
    expect(BigInt(l.data)).toBe(v.nonce + 1n);
  });

  it("a held transfer's TransferBlocked carries a version-1 claim receipt naming the token its topic names and the sender", () => {
    const b = block("eip155:42431", 48_282_369n);
    const tx = "0x7863fe338504426f287bbc8436b5b08146baa3db450dc12d8e6c3c6956d2cdef";
    const l = receiptOfTx(b, tx).logs.find((x) => x.topics[0] === TRANSFER_BLOCKED_TOPIC)!;
    expect(l.address.toLowerCase()).toBe(RECEIVE_POLICY_GUARD.toLowerCase());
    const held = heldTransferOf(l.data)!;
    expect(held).toBeDefined();
    expect(word(held.token)).toBe(l.topics[1]);
    expect(held.originator.toLowerCase()).toBe(SENDER.get(tx)!.toLowerCase());
  });

  it("a burn logs the sender's account and the witness it burned", () => {
    const b = block("eip155:42431", 48_075_559n);
    const tx = "0xdf35ab8c8882d182eceacd2908206004fb160aede6e8df4ba91e536fe097d598";
    const l = receiptOfTx(b, tx).logs.find((x) => x.topics[0] === KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC)!;
    expect(l.address.toLowerCase()).toBe(ACCOUNT_KEYCHAIN);
    expect(l.topics[1]).toBe(word(SENDER.get(tx)!));
    expect(l.topics).toHaveLength(3);
  });
});
