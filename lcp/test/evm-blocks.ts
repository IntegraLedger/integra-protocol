// Blocks for the block walk's tests (the profile eip155-block-walk): the blocks recorded from public endpoints, read as
// a reader gives them to lcp, and a header's hash and a block's transactions root by this file's encoder, by which
// vectors/evm-blocks.json is held to its chains; and, for a constructed ledger, the reader members the walk reads
// (`headers`, `blockReceipts`, and a receipt by hash with its block's hash and its index in it), each block's bloom
// computed from its logs and its receipts root from its receipts, by an encoder of this file's own (the yellow paper's
// bloom and RLP, and go-ethereum's DeriveSha), so that no test holds lcp's encoding to itself. A constructed
// transaction is a real signed transaction, encoded by the same encoder and signed with @noble/curves, holding the body
// the read classifies it by, and is named, as a node names one, by keccak-256 of its signed bytes (`signedTx`). Nothing
// here imports lcp's walk.
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { ReaderError, type EvmLog, type EvmReceipt, type Hex } from "../src/evm.js";

/** A header as the walk takes it. */
export interface Header {
  readonly number: bigint;
  readonly hash: Hex;
  readonly parentHash: Hex;
  readonly logsBloom: Hex;
  readonly receiptsRoot: Hex;
  readonly gasUsed: bigint;
}

/** A receipt as the walk takes it. */
export interface BlockReceipt {
  readonly transactionHash: Hex;
  readonly blockHash: Hex;
  readonly type: number;
  readonly status?: 0 | 1;
  readonly root?: Hex;
  readonly cumulativeGasUsed: bigint;
  readonly logs: readonly EvmLog[];
  readonly depositNonce?: bigint;
  readonly depositReceiptVersion?: bigint;
}

// ── An encoder of this file's own.

const bytes = (h: string): Uint8Array => Uint8Array.from(Buffer.from(h.slice(2), "hex"));
const hex = (b: Uint8Array): Hex => `0x${Buffer.from(b).toString("hex")}`;
const cat = (parts: readonly Uint8Array[]): Uint8Array => Uint8Array.from(Buffer.concat(parts));

function prefixed(len: number, short: number): Uint8Array {
  if (len < 56) return Uint8Array.of(short + len);
  const l: number[] = [];
  for (let x = len; x > 0; x = Math.floor(x / 256)) l.unshift(x & 255);
  return Uint8Array.of(short + 55 + l.length, ...l);
}
type Rlp = Uint8Array | readonly Rlp[];
function rlp(x: Rlp): Uint8Array {
  if (x instanceof Uint8Array) return x.length === 1 && x[0]! < 0x80 ? x : cat([prefixed(x.length, 0x80), x]);
  const body = cat(x.map(rlp));
  return cat([prefixed(body.length, 0xc0), body]);
}
function uint(n: bigint): Uint8Array {
  const out: number[] = [];
  for (let x = n; x > 0n; x >>= 8n) out.unshift(Number(x & 255n));
  return Uint8Array.from(out);
}

/** The bloom of logs: three bits of each emitter and topic, from the first three byte pairs of its keccak-256. */
export function bloomOf(logs: readonly EvmLog[]): Uint8Array {
  const bloom = new Uint8Array(256);
  const add = (item: Uint8Array): void => {
    const h = keccak_256(item);
    for (let i = 0; i < 6; i += 2) {
      const bit = ((h[i]! << 8) | h[i + 1]!) & 2047;
      bloom[255 - Math.floor(bit / 8)]! |= 1 << bit % 8;
    }
  };
  for (const l of logs) {
    add(bytes(l.address));
    for (const t of l.topics) add(bytes(t));
  }
  return bloom;
}

function encoded(r: BlockReceipt): Uint8Array {
  const state = r.root !== undefined ? bytes(r.root) : r.status === 1 ? Uint8Array.of(1) : new Uint8Array(0);
  const fields: Rlp[] = [state, uint(r.cumulativeGasUsed), bloomOf(r.logs), r.logs.map((l) => [bytes(l.address), l.topics.map(bytes), bytes(l.data)])];
  if (r.type === 0x7e && r.depositReceiptVersion !== undefined) fields.push(uint(r.depositNonce ?? 0n), uint(r.depositReceiptVersion));
  const body = rlp(fields);
  return r.type === 0 ? body : cat([Uint8Array.of(r.type), body]);
}

function nibblesOf(b: Uint8Array): number[] {
  return [...b].flatMap((x) => [x >> 4, x & 15]);
}
function hp(nib: readonly number[], leaf: boolean): Uint8Array {
  const flag = (leaf ? 2 : 0) + (nib.length % 2);
  const out = nib.length % 2 === 1 ? [(flag << 4) | nib[0]!] : [flag << 4];
  for (let i = nib.length % 2; i < nib.length; i += 2) out.push((nib[i]! << 4) | nib[i + 1]!);
  return Uint8Array.from(out);
}
function node(entries: readonly [number[], Uint8Array][], depth: number): Rlp {
  if (entries.length === 1) return [hp(entries[0]![0].slice(depth), true), entries[0]![1]];
  let cp = 0;
  while (entries.every((e) => e[0][depth + cp] !== undefined && e[0][depth + cp] === entries[0]![0][depth + cp])) cp++;
  if (cp > 0) return [hp(entries[0]![0].slice(depth, depth + cp), false), ref(node(entries, depth + cp))];
  const branch: Rlp[] = [];
  for (let n = 0; n < 16; n++) {
    const sub = entries.filter((e) => e[0][depth] === n);
    branch.push(sub.length === 0 ? new Uint8Array(0) : ref(node(sub, depth + 1)));
  }
  branch.push(new Uint8Array(0));
  return branch;
}
function ref(n: Rlp): Rlp {
  const enc = rlp(n);
  return enc.length < 32 ? n : keccak_256(enc);
}

/** The root of the ordered trie over `values`, value `i` under `rlp(i)` (go-ethereum's DeriveSha), by this file's encoder. */
export function trieRootOf(values: readonly Uint8Array[]): Hex {
  if (values.length === 0) return hex(keccak_256(rlp(new Uint8Array(0))));
  return hex(keccak_256(rlp(node(values.map((v, i) => [nibblesOf(rlp(uint(BigInt(i)))), v]), 0))));
}

/** The receipts root of receipts, by this file's encoder. */
export function rootOf(receipts: readonly BlockReceipt[]): Hex {
  return trieRootOf(receipts.map(encoded));
}

/** The optional members of a header, from London on, in go-ethereum's `Header` order, each a quantity or a hash. */
const OPTIONAL_HEADER: readonly (readonly [string, "quantity" | "bytes"])[] = [
  ["baseFeePerGas", "quantity"],
  ["withdrawalsRoot", "bytes"],
  ["blobGasUsed", "quantity"],
  ["excessBlobGas", "quantity"],
  ["parentBeaconBlockRoot", "bytes"],
  ["requestsHash", "bytes"],
  ["blockAccessListHash", "bytes"],
  ["slotNumber", "quantity"],
];

/**
 * The hash of a header as `eth_getBlockByNumber(n, false)` or `eth_getHeaderByNumber(n)` answers it, by this file's
 * encoder: keccak-256 of the RLP list of its fields in go-ethereum's `Header` order (`core/types/block.go`), which
 * op-geth, nitro and bor keep, each optional member from `baseFeePerGas` on where the answer gives it; on Tempo, of
 * `TempoHeader`, `[mainBlockGeneralGasLimit, sharedGasLimit, timestampMillisPart, that list, consensusContext]`, the
 * context `[epoch, view, parentView, proposer]` where the answer gives it (tempoxyz/tempo `tempo/v1.19.3`
 * `crates/primitives/src/header.rs:7-59`, `:171-175`).
 */
export function headerHashOf(h: Readonly<Record<string, unknown>>): Hex {
  const b = (k: string): Uint8Array => bytes(h[k] as string);
  const q = (k: string): Uint8Array => uint(BigInt(h[k] as string));
  const fields: Rlp[] = [b("parentHash"), b("sha3Uncles"), b("miner"), b("stateRoot"), b("transactionsRoot"), b("receiptsRoot"), b("logsBloom"), q("difficulty"), q("number"), q("gasLimit"), q("gasUsed"), q("timestamp"), b("extraData"), b("mixHash"), b("nonce")];
  let absent = false;
  for (const [k, kind] of OPTIONAL_HEADER) {
    if (h[k] === undefined) {
      absent = true;
      continue;
    }
    if (absent) throw new Error(`header ${String(h["number"])}: ${k} after a member it lacks`);
    fields.push(kind === "quantity" ? q(k) : b(k));
  }
  if (h["mainBlockGeneralGasLimit"] === undefined) return hex(keccak_256(rlp(fields)));
  const tempo: Rlp[] = [q("mainBlockGeneralGasLimit"), q("sharedGasLimit"), q("timestampMillisPart"), fields];
  const c = h["consensusContext"] as { epoch: number; view: number; parentView: number; proposer: string } | undefined;
  if (c !== undefined) tempo.push([uint(BigInt(c.epoch)), uint(BigInt(c.view)), uint(BigInt(c.parentView)), bytes(c.proposer)]);
  return hex(keccak_256(rlp(tempo)));
}

// ── The recorded blocks.

/**
 * One recorded block: its network, the endpoint and time it was recorded from, its header, receipts and next header,
 * `next` absent where the endpoint held no next block yet (its latest block was the finalized one recorded).
 */
export interface RecordedBlock {
  readonly network: `eip155:${string}`;
  readonly endpoint: string;
  readonly at: string;
  readonly header: Header;
  /** The block's transaction hashes, in order, as `eth_getBlockByNumber(n, false)` gave them. */
  readonly transactions: readonly Hex[];
  readonly receipts: readonly BlockReceipt[];
  readonly next?: { readonly number: bigint; readonly hash: Hex; readonly parentHash: Hex };
  /** The receipts as the endpoint answered them. */
  readonly raw: readonly Record<string, unknown>[];
}

type Json = Record<string, unknown>;
const big = (v: unknown): bigint => BigInt(v as string);

/** A header as a reader gives it to lcp, from `eth_getBlockByNumber(n, false)`. */
export function headerOf(h: Json): Header {
  return {
    number: big(h["number"]),
    hash: h["hash"] as Hex,
    parentHash: h["parentHash"] as Hex,
    logsBloom: h["logsBloom"] as Hex,
    receiptsRoot: h["receiptsRoot"] as Hex,
    gasUsed: big(h["gasUsed"]),
  };
}

/** A receipt as a reader gives it to lcp, from `eth_getBlockReceipts`. */
export function receiptOf(r: Json): BlockReceipt {
  return {
    transactionHash: r["transactionHash"] as Hex,
    blockHash: r["blockHash"] as Hex,
    type: r["type"] === undefined ? 0 : Number(big(r["type"])),
    ...(r["status"] === undefined ? {} : { status: Number(big(r["status"])) as 0 | 1 }),
    ...(r["root"] === undefined ? {} : { root: r["root"] as Hex }),
    cumulativeGasUsed: big(r["cumulativeGasUsed"]),
    logs: (r["logs"] as Json[]).map((l) => ({ address: l["address"] as Hex, topics: l["topics"] as Hex[], data: l["data"] as Hex })),
    ...(r["depositNonce"] === undefined ? {} : { depositNonce: big(r["depositNonce"]) }),
    ...(r["depositReceiptVersion"] === undefined ? {} : { depositReceiptVersion: big(r["depositReceiptVersion"]) }),
  };
}

const FIXTURE = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/evm-blocks.json.gz", import.meta.url))).toString("utf8")) as {
  blocks: Json[];
  transactions: Json[];
};

/** The blocks recorded from public endpoints (test/fixtures/evm-blocks.json.gz), in their file's order. */
export const RECORDED: readonly RecordedBlock[] = FIXTURE.blocks.map((b) => {
  const next = b["next"] as Json | null;
  return {
    network: b["network"] as `eip155:${string}`,
    endpoint: b["endpoint"] as string,
    at: b["at"] as string,
    header: headerOf(b["header"] as Json),
    transactions: (b["header"] as Json)["transactions"] as Hex[],
    receipts: (b["receipts"] as Json[]).map(receiptOf),
    ...(next === null ? {} : { next: { number: big(next["number"]), hash: next["hash"] as Hex, parentHash: next["parentHash"] as Hex } }),
    raw: b["receipts"] as Json[],
  };
});

/**
 * A transaction read by its hash from a public endpoint: its signed bytes (`eth_getRawTransactionByHash`), `null` with
 * the endpoint's error where it refused the method, and, where recorded, its receipt (`eth_getTransactionReceipt`) as a
 * reader gives it to lcp, with its block's hash and its index in it.
 */
export interface RecordedTx {
  readonly endpoint: string;
  readonly at: string;
  readonly hash: Hex;
  readonly raw: Hex | null;
  readonly rawError?: unknown;
  readonly receipt?: EvmReceipt;
}

/** A receipt as a reader gives it to lcp, from `eth_getTransactionReceipt`: with its block's hash and its index in it. */
export function receiptByHashOf(r: Json): EvmReceipt {
  return {
    transactionHash: r["transactionHash"] as Hex,
    status: Number(big(r["status"])) as 0 | 1,
    blockNumber: big(r["blockNumber"]),
    blockHash: r["blockHash"] as Hex,
    transactionIndex: Number(big(r["transactionIndex"])),
    logs: (r["logs"] as Json[]).map((l) => ({ address: l["address"] as Hex, topics: l["topics"] as Hex[], data: l["data"] as Hex })),
  };
}

/** The transactions recorded by hash, in their file's order. */
export const RECORDED_TXS: readonly RecordedTx[] = FIXTURE.transactions.map((t) => {
  const r = t["receipt"] as Json | undefined;
  return {
    endpoint: t["endpoint"] as string,
    at: t["at"] as string,
    hash: t["hash"] as Hex,
    raw: (t["raw"] ?? null) as Hex | null,
    ...(t["rawError"] === undefined ? {} : { rawError: t["rawError"] }),
    ...(r === undefined ? {} : { receipt: receiptByHashOf(r) }),
  };
});

/** The transaction recorded by `hash`. */
export function recordedTx(hash: string): RecordedTx {
  const t = RECORDED_TXS.find((x) => x.hash.toLowerCase() === hash.toLowerCase());
  if (t === undefined) throw new Error(`no recorded transaction ${hash}`);
  return t;
}

/** The recorded block of `network` and `number`. */
export function recorded(network: string, number: bigint): RecordedBlock {
  const b = RECORDED.find((x) => x.network === network && x.header.number === number);
  if (b === undefined) throw new Error(`no recorded block ${network} ${number}`);
  return b;
}

/**
 * A stand-in for the block before a recorded one, the block at the position at issue of a walk that starts at it: it
 * bears the recorded block's parent hash as its own, and no transaction, its receipts root the empty trie's and its gas
 * none, so that the walk reads it for its hash alone.
 */
export function blockBefore(h: Header): Header {
  return {
    number: h.number - 1n,
    hash: h.parentHash,
    parentHash: `0x${"00".repeat(32)}`,
    logsBloom: hex(new Uint8Array(256)),
    receiptsRoot: rootOf([]),
    gasUsed: 0n,
  };
}

// ── A constructed ledger's blocks.

/** A transaction of a constructed ledger, as both test ledgers give one: where it gives its signed bytes, `raw`. */
export interface LedgerTx {
  readonly hash: Hex;
  readonly block: bigint;
  readonly status: 0 | 1;
  readonly logs: readonly EvmLog[];
  readonly raw?: Hex;
}

/** Anvil's published development key #9, which holds nothing: the key every constructed transaction is signed with. */
const SENDER_KEY = bytes("0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6");
/** The account of `SENDER_KEY`, every constructed transaction's sender. */
export const SENDER = "0xa0ee7a142d267c1f36714e4a8f75612f20a79720" as Hex;

/**
 * A constructed transaction's signed bytes and the hash a node names it by, their keccak-256 (`eth_getRawTransactionByHash`
 * answers the bytes, and the walk holds a receipt's hash to them): an EIP-1559 transaction (`0x02`) on Base Sepolia
 * (84532) to `body.to`, a contract creation where it is null, with `body.input` as its call data, its nonce fixed by
 * `tag`, signed by `SENDER_KEY` (EIP-1559's payload, `0x02 ‖ rlp([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas,
 * gas, to, value, data, accessList])`, and its signature `yParity`, `r`, `s` after it).
 */
export function signedTx(tag: string, body: { readonly to: Hex | null; readonly input: Hex }): { readonly raw: Hex; readonly hash: Hex } {
  const nonce = BigInt(hex(keccak_256(new TextEncoder().encode(`constructed ${tag}`)).subarray(0, 6)));
  const fields: Rlp[] = [uint(84532n), uint(nonce), uint(1n), uint(1n), uint(1_000_000n), body.to === null ? new Uint8Array(0) : bytes(body.to), uint(0n), bytes(body.input), []];
  const payload = cat([Uint8Array.of(0x02), rlp(fields)]);
  const sig = secp256k1.sign(keccak_256(payload), SENDER_KEY, { prehash: false, format: "recovered" });
  const raw = hex(cat([Uint8Array.of(0x02), rlp([...fields, uint(BigInt(sig[0]!)), uint(BigInt(hex(sig.subarray(1, 33)))), uint(BigInt(hex(sig.subarray(33))))])]));
  return { raw, hash: hex(keccak_256(bytes(raw))) };
}

/**
 * The members a walk reads, with the calls each answered: `headers` and `blockReceipts`; `placed`, a receipt read by
 * hash given its block's hash and its index in that block, as `eth_getTransactionReceipt` gives them; and `raw`, the
 * signed bytes of a transaction that gives them.
 */
export interface BlockMembers {
  headers(from: bigint, to: bigint): Promise<readonly (Header | null)[]>;
  blockReceipts(header: Header): Promise<readonly BlockReceipt[] | null>;
  placed(r: EvmReceipt | null): EvmReceipt | null;
  raw(tx: Hex): Promise<Hex | null>;
  readonly asked: string[];
}

/** How a constructed ledger's blocks are served, and the faults they are served with. */
export interface Blocks {
  readonly txs: readonly LedgerTx[];
  /** The latest block the endpoint holds; a header above it is `null`. */
  readonly latest: bigint;
  /** The headers one call serves, at most; absent, 4,096. */
  readonly page?: number;
  /** A fork: the hash of every block from `from` on is that of fork `tag`, so that a change of it is a reorganisation. */
  fork?: { from: bigint; tag: number };
  /** A header the endpoint does not hold, answered `null`. */
  readonly missing?: bigint;
  /** A failure the headers read gives where it asks from this block. */
  readonly headersFault?: { readonly from: bigint; readonly error: () => Error };
  /** The receipts answer of a block, in place of its own: `null`, an empty list, or a failure. */
  readonly receiptsFault?: { readonly block: bigint; readonly answer: "null" | "empty" | (() => Error) };
  /**
   * Whether a failed transaction's receipt keeps the logs the ledger gives it, as a Tempo receipt keeps those its
   * transaction wrote before its calls' checkpoint; absent, a failed receipt holds none, as on Ethereum.
   */
  readonly keepsFailedLogs?: true;
}

const ZERO_BLOOM = hex(new Uint8Array(256));

/** The hash of block `n` on the ledger's fork. */
export function blockHash(b: Blocks, n: bigint): Hex {
  const tag = b.fork !== undefined && n >= b.fork.from ? b.fork.tag : 0;
  return `0x${tag.toString(16).padStart(2, "0")}b1${n.toString(16).padStart(60, "0")}` as Hex;
}

/**
 * The position at issue an option states at block `n`, as a reference carries it: the block's number, and its hash on a
 * constructed ledger's first fork (`blockHash`), in the spelling an eip155 option states a block's hash in.
 */
export function atIssue(n: bigint): { readonly number: bigint; readonly hash: Hex } {
  return { number: n, hash: blockHash({ txs: [], latest: n }, n) };
}

/** A position at issue at block `n` under another hash than the block's: the block's on another fork (`blockHash`). */
export function atIssueElsewhere(n: bigint): { readonly number: bigint; readonly hash: Hex } {
  return { number: n, hash: blockHash({ txs: [], latest: n, fork: { from: n, tag: 1 } }, n) };
}

/** `ref` stating the position at issue at block `n` (`atIssue`), as `reference` gives it from an option that states it. */
export function issuedAt<R>(ref: R, n: bigint): R {
  return { ...(ref as object), position: atIssue(n) } as R;
}

/** `headers` and `blockReceipts` over a constructed ledger: each block's transactions as receipts, in the order given. */
export function blockMembers(b: Blocks): BlockMembers {
  const asked: string[] = [];
  const byBlock = new Map<bigint, LedgerTx[]>();
  for (const t of b.txs) byBlock.set(t.block, [...(byBlock.get(t.block) ?? []), t]);
  const receiptsOf = (n: bigint): BlockReceipt[] => {
    let gas = 0n;
    return (byBlock.get(n) ?? []).map((t) => {
      gas += 21_000n;
      return { transactionHash: t.hash, blockHash: blockHash(b, n), type: 2, status: t.status, cumulativeGasUsed: gas, logs: t.status === 1 || b.keepsFailedLogs === true ? t.logs : [] };
    });
  };
  const headerOfBlock = (n: bigint): Header => {
    const rs = receiptsOf(n);
    return {
      number: n,
      hash: blockHash(b, n),
      parentHash: n === 0n ? (`0x${"00".repeat(32)}` as Hex) : blockHash(b, n - 1n),
      logsBloom: rs.length === 0 ? ZERO_BLOOM : hex(bloomOf(rs.flatMap((r) => r.logs))),
      receiptsRoot: rootOf(rs),
      gasUsed: rs.length === 0 ? 0n : rs[rs.length - 1]!.cumulativeGasUsed,
    };
  };
  return {
    asked,
    async headers(from, to) {
      asked.push(`headers ${from}-${to}`);
      if (b.headersFault !== undefined && b.headersFault.from === from) throw b.headersFault.error();
      const out: (Header | null)[] = [];
      for (let n = from; n <= to && out.length < (b.page ?? 4096); n++) out.push(n > b.latest || n === b.missing ? null : headerOfBlock(n));
      return out;
    },
    placed(r) {
      if (r === null) return null;
      const index = (byBlock.get(r.blockNumber) ?? []).findIndex((t) => t.hash.toLowerCase() === r.transactionHash.toLowerCase());
      return { ...r, blockHash: blockHash(b, r.blockNumber), ...(index < 0 ? {} : { transactionIndex: index }) };
    },
    async raw(tx) {
      asked.push(`raw ${tx}`);
      return b.txs.find((t) => t.hash.toLowerCase() === tx.toLowerCase())?.raw ?? null;
    },
    async blockReceipts(header) {
      asked.push(`receipts ${header.number}`);
      const f = b.receiptsFault;
      if (f !== undefined && f.block === header.number) {
        if (f.answer === "null") return null;
        if (f.answer === "empty") return [];
        throw f.answer();
      }
      if (header.hash !== blockHash(b, header.number)) return null;
      return receiptsOf(header.number);
    },
  };
}

/**
 * A constructed ledger's reader with the walk's members over its blocks: `headers` and `blockReceipts`; its receipt by
 * hash, given its block's hash and its index; and its signed bytes, the reader's own `raw` where it has one.
 */
export function walkingReader<R extends { receipt(tx: Hex): Promise<EvmReceipt | null>; raw?(tx: Hex): Promise<Hex | null> }>(
  base: R,
  b: Blocks,
): R & Pick<BlockMembers, "headers" | "blockReceipts"> & { raw(tx: Hex): Promise<Hex | null>; readonly members: BlockMembers } {
  const members = blockMembers(b);
  return {
    ...base,
    members,
    headers: members.headers,
    blockReceipts: members.blockReceipts,
    receipt: async (tx: Hex) => members.placed(await base.receipt(tx)),
    raw: base.raw === undefined ? members.raw : (tx: Hex) => base.raw!(tx),
  };
}

/**
 * The walk's members of a reader whose endpoint serves no header and no block's receipts, each read refused as a node
 * refuses history it does not hold: where a read's listing proves no absence, it then has no walk to prove it either.
 */
export const NO_WALK = {
  headers: (): Promise<never> => Promise.reject(new ReaderError("history", "the endpoint serves no header")),
  blockReceipts: (): Promise<never> => Promise.reject(new ReaderError("history", "the endpoint serves no block's receipts")),
} as const;
