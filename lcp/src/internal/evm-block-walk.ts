/**
 * The block walk, the profile `eip155-block-walk`: a search for logs that proves absence (read-status rule 25). It
 * reads every header of its range, in the pages the reader serves, from the block after the position at issue, whose
 * block's hash it holds to the one the position states, to a head fixed where the walk begins, each linked to the one
 * read before it by `parentHash`; it skips a block only where the header's `logsBloom`, which the network's consensus
 * computes over every log of the block, shows that no filter of the search can match; and it reads every other block's
 * receipts, held whole to the header's `receiptsRoot`, so that an answer short of the block, or another block's, shows
 * itself. The logs of those receipts that a filter matches are the search's entries. Its position carries across calls
 * (`EvmProof`), so that a reader that serves few reads a call still moves it on, and a reorganisation above the final
 * mark shows itself as a broken link. A receipt that holds an entry is kept only once the transaction hash the endpoint
 * names it by, which the receipts root does not commit to, is held to its transaction, and with it the transaction's
 * signed bytes, from which a read takes the body it classifies the transaction by. Nothing here knows a pairing: a read
 * gives its filters, and the reader's members, `headers`, `blockReceipts`, `receipt` and `raw`, which `EvmReader` and
 * every reader that extends it take.
 */
import { bytesOf, hexOf, keccak, uintWord, type Hex } from "../evm-abi.js";
import { isObject } from "../fields.js";
import { rlpBytes, rlpList, rlpUintBytes } from "../rlp.js";
import { isLog, isReceipt, namesAsked, rejected, type EvmLog, type EvmLogEntry, type EvmReceipt } from "./evm.js";
import type { UnreadableReason } from "./read.js";

/**
 * A block header as the walk reads it, from `eth_getHeaderByNumber` or `eth_getBlockByNumber(n, false)`: its number,
 * its hash, its parent's hash, its `logsBloom` as the endpoint gives it, its `receiptsRoot` and its `gasUsed`.
 */
export interface EvmHeader {
  readonly number: bigint;
  readonly hash: Hex;
  readonly parentHash: Hex;
  /** The bloom as the endpoint gives it, in hex; the walk tests a block against it only where it is 256 bytes. */
  readonly logsBloom: Hex;
  readonly receiptsRoot: Hex;
  readonly gasUsed: bigint;
}

/**
 * A receipt as `eth_getBlockReceipts` gives it: the members of its consensus encoding, and the transaction and block it
 * names. `type` is the EIP-2718 type, 0 for a legacy receipt and where the answer names none. `status` is 1 or 0; a
 * receipt from before Byzantium gives `root`, the state root after its transaction, in its place. `depositNonce` and
 * `depositReceiptVersion` are an OP Stack deposit receipt's (type `0x7e`), where the answer gives them.
 */
export interface EvmBlockReceipt {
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

/**
 * The block walk's position, carried in `EvmCursor.proof`: `from`, the block it began at, the block after the position
 * at issue the read's reference states; `end`, the block it reads to, fixed when it began at the latest head of that
 * call, the first that read, at the final mark, that the instrument presented can land no more, so that a chain that
 * makes blocks faster than a reader serves them never keeps the walk from its end; `filters`, the digest of the
 * network, the search's filters, the values the read binds the search to, the hash the position at issue states and
 * the instrument presented with its bound among them (`searchDigest`), and `end` (`proofDigest`); `next`, the next
 * block it reads; `parent`, the hash of block `next − 1` as it read it, absent where it has read nothing; and
 * `settled`, the highest block it read at or below the final head of the call that read it, with its hash, absent
 * where it has read none. Every block from `from` to `next − 1` has been read, the first linked to the block at the
 * position at issue by the hash the position states, each other to the one before it, and every log a filter matches
 * in it was found. A read refuses a position whose `from` or `filters` is not its own (`unparseable`, `isOfSearch`),
 * so that a position carried from another payment's search, or made under another stated position, its number or its
 * hash, or one whose `end` was edited, is never read as this search's.
 */
export interface EvmProof {
  readonly from: bigint;
  readonly end: bigint;
  readonly filters: Hex;
  readonly next: bigint;
  readonly parent?: Hex;
  readonly settled?: { readonly block: bigint; readonly hash: Hex };
}

/**
 * The reader members the walk reads through. `headers(from, to)` answers the headers from `from` towards `to`, in order,
 * as many as the reader serves in one call and at least one, `null` in place of a block the endpoint does not hold.
 * `blockReceipts(header)` answers `eth_getBlockReceipts(header.hash)`: the block's receipts in order, `null` where the
 * endpoint holds none. `receipt(tx)` answers `eth_getTransactionReceipt(tx)`, with the hash of its block and its index in
 * it, and `raw(tx)` `eth_getRawTransactionByHash(tx)`, each `null` where the endpoint holds none: the walk reads both for
 * each receipt it keeps (`walkBlocks`). Each rejects as every reader member does (`ReaderError`).
 */
export interface EvmBlockReader {
  headers(from: bigint, to: bigint): Promise<readonly (EvmHeader | null)[]>;
  blockReceipts(header: EvmHeader): Promise<readonly EvmBlockReceipt[] | null>;
  receipt(tx: Hex): Promise<EvmReceipt | null>;
  raw(tx: Hex): Promise<Hex | null>;
}

/**
 * The most reader calls the walk makes in one `status` call: header pages and receipts reads together. It only paces
 * the walk: every call that reads moves it on by at least one block, and its position carries it to the next call. The
 * two reads that hold a kept receipt's transaction hash (`walkBlocks`) are made for every receipt a block read keeps,
 * outside this count, so that no block whose receipts were read is left half held.
 */
export const MAX_WALK_CALLS = 64;

/**
 * The networks the walk proves absence on, each with the first block from which its source shows that the header's
 * `logsBloom` is computed over every log of the block's receipts and every receipt is in an encoding the walk reads, as
 * the profile `eip155-block-walk` states for each: Ethereum from Byzantium, before which a receipt commits to a state
 * root endpoints no longer give; OP Mainnet from Bedrock; Arbitrum One from its Nitro genesis; and Polygon PoS and Amoy
 * from Madhugiri, whose state-sync logs before it are in no receipt and outside the bloom. A search on any other
 * network, or one that starts below its network's block, makes no walk and proves no absence.
 */
export const BLOCK_WALK_NETWORKS: Readonly<Record<string, bigint>> = Object.freeze({
  "eip155:1": 4_370_000n,
  "eip155:11155111": 0n,
  "eip155:560048": 0n,
  "eip155:8453": 0n,
  "eip155:84532": 0n,
  "eip155:10": 105_235_063n,
  "eip155:11155420": 0n,
  "eip155:130": 0n,
  "eip155:1301": 0n,
  "eip155:57073": 0n,
  "eip155:763373": 0n,
  "eip155:42161": 22_207_817n,
  "eip155:421614": 0n,
  "eip155:42170": 0n,
  "eip155:137": 80_084_800n,
  "eip155:80002": 28_899_616n,
  "eip155:4217": 0n,
  "eip155:42431": 0n,
});

/** The first block of `network` the walk reads from, or undefined where the walk does not run there. */
export function walkFloor(network: unknown): bigint | undefined {
  return typeof network === "string" && Object.hasOwn(BLOCK_WALK_NETWORKS, network) ? BLOCK_WALK_NETWORKS[network] : undefined;
}

/** The root of an empty trie, `keccak256(rlp(""))`: the receipts root of a block with no transaction. */
export const EMPTY_TRIE_ROOT = "0x56e81f171bcc55a6ff8345e692c0f86e5b48e01b996cadc001622fb5e363b421" as const;

/** A log filter: the emitter where it names one, and each topic by position, `null` matching any. */
export interface WalkFilter {
  readonly address?: Hex;
  readonly topics: readonly (Hex | null)[];
}

/**
 * The digest of the search a walk reads: keccak-256 of the RLP list of the network's CAIP-2 id and, for each filter in
 * order, the list of its emitter (empty where it names none) and its topics (each empty where any matches), bytes
 * compared whatever their case; and, where the search is bound to values its filters need not name (`binds`: H, the
 * hash the position at issue states, the single-use value of the instrument presented and its signed bound,
 * `bindWord`), the list of those values, the list absent where it binds none.
 */
export function searchDigest(network: string, filters: readonly WalkFilter[], binds: readonly Hex[] = []): Hex {
  const empty = new Uint8Array(0);
  const items = filters.map((f) =>
    rlpList([rlpBytes(f.address === undefined ? empty : bytesOf(f.address)!), rlpList(f.topics.map((t) => rlpBytes(t === null ? empty : bytesOf(t)!)))]),
  );
  const bound = binds.length === 0 ? [] : [rlpList(binds.map((b) => rlpBytes(bytesOf(b)!)))];
  return hexOf(keccak(rlpList([rlpBytes(new TextEncoder().encode(network)), rlpList(items), ...bound])));
}

/** A number a search is bound to, as `searchDigest` takes it: its 32-byte word, and no bytes for one there is none of. */
export function bindWord(n: bigint | null | undefined): Hex {
  return n === undefined || n === null ? "0x" : hexOf(uintWord(n));
}

/** The digest a walk's position carries (`EvmProof.filters`): of its search's digest (`searchDigest`) and of its end. */
export function proofDigest(search: Hex, end: bigint): Hex {
  return hexOf(keccak(rlpList([rlpBytes(bytesOf(search)!), rlpBytes(uintWord(end))])));
}

/** Whether a walk position is one of the search that begins at `start` under the digest `search`, its end unedited. */
export function isOfSearch(proof: EvmProof, start: bigint, search: Hex): boolean {
  return proof.from === start && sameHex(proof.filters, proofDigest(search, proof.end));
}

/** The three bloom bits of an item: from each of the first three byte pairs of its keccak-256, mod 2,048. */
function bloomBits(item: Uint8Array): number[] {
  const h = keccak(item);
  return [0, 2, 4].map((i) => ((h[i]! << 8) | h[i + 1]!) & 2047);
}

function bloomHas(bloom: Uint8Array, item: Uint8Array): boolean {
  return bloomBits(item).every((bit) => (bloom[255 - (bit >> 3)]! & (1 << (bit & 7))) !== 0);
}

function bloomAdd(bloom: Uint8Array, item: Uint8Array): void {
  for (const bit of bloomBits(item)) bloom[255 - (bit >> 3)]! |= 1 << (bit & 7);
}

/**
 * The 256-byte bloom of a list of logs: each log's emitter and each of its topics set three bits. A receipt's bloom is
 * that of its logs, and a header's the OR of its receipts' (go-ethereum `core/types/bloom9.go`).
 */
export function logsBloom(logs: readonly EvmLog[]): Uint8Array {
  const bloom = new Uint8Array(256);
  for (const l of logs) {
    bloomAdd(bloom, bytesOf(l.address)!);
    for (const t of l.topics) bloomAdd(bloom, bytesOf(t)!);
  }
  return bloom;
}

/**
 * Whether a 256-byte bloom may hold a log the filter matches: it holds the filter's emitter, where it names one, and
 * every topic it names. A bloom over every log of a block has no false negative, so a block whose bloom admits no
 * filter holds no log any filter matches.
 */
export function bloomAdmits(bloom: Uint8Array, filter: WalkFilter): boolean {
  if (filter.address !== undefined && !bloomHas(bloom, bytesOf(filter.address)!)) return false;
  return filter.topics.every((t) => t === null || bloomHas(bloom, bytesOf(t)!));
}

/** Whether a log is one the filter matches: its emitter, where the filter names one, and each topic the filter names. */
export function filterMatches(filter: WalkFilter, log: EvmLog): boolean {
  if (filter.address !== undefined && filter.address.toLowerCase() !== log.address.toLowerCase()) return false;
  if (filter.topics.length > log.topics.length) return false;
  return filter.topics.every((t, i) => t === null || t.toLowerCase() === log.topics[i]!.toLowerCase());
}

/**
 * A receipt's consensus encoding, as a block's receipts root commits to it (go-ethereum `Receipts.EncodeIndex`): the RLP
 * list of its status (`0x01`, or empty for 0) or, before Byzantium, its state root, its cumulative gas, the bloom of its
 * logs, which the walk computes and never takes from the answer, and its logs; bare for a legacy receipt and after its
 * type byte for a typed one. An OP Stack deposit receipt (`0x7e`) also holds its deposit nonce and its receipt version,
 * where it gives the version, which it does from Canyon on (op-geth `core/types/receipt.go`); before Canyon its
 * encoding is a plain typed receipt's.
 */
export function receiptEncoding(r: EvmBlockReceipt): Uint8Array {
  const state = r.root !== undefined ? bytesOf(r.root)! : r.status === 1 ? Uint8Array.of(1) : new Uint8Array(0);
  const logs = r.logs.map((l) =>
    rlpList([rlpBytes(bytesOf(l.address)!), rlpList(l.topics.map((t) => rlpBytes(bytesOf(t)!))), rlpBytes(bytesOf(l.data)!)]),
  );
  const fields = [rlpBytes(state), rlpUintBytes(r.cumulativeGasUsed), rlpBytes(logsBloom(r.logs)), rlpList(logs)];
  if (r.type === 0x7e && r.depositReceiptVersion !== undefined) {
    fields.push(rlpUintBytes(r.depositNonce ?? 0n), rlpUintBytes(r.depositReceiptVersion));
  }
  const body = rlpList(fields);
  if (r.type === 0) return body;
  const out = new Uint8Array(body.length + 1);
  out[0] = r.type;
  out.set(body, 1);
  return out;
}

/** The nibbles of bytes, high first. */
function nibbles(b: Uint8Array): number[] {
  const out: number[] = [];
  for (const x of b) out.push(x >> 4, x & 15);
  return out;
}

/** The hex-prefix encoding of a path of nibbles, flagged as a leaf's or an extension's. */
function hexPrefix(path: readonly number[], leaf: boolean): Uint8Array {
  const odd = path.length % 2;
  const flag = (leaf ? 2 : 0) + odd;
  const out = new Uint8Array(1 + (path.length >> 1));
  out[0] = (flag << 4) | (odd === 1 ? path[0]! : 0);
  for (let i = odd, j = 1; i < path.length; i += 2, j++) out[j] = (path[i]! << 4) | path[i + 1]!;
  return out;
}

/** A child node as its parent holds it: the node itself where its encoding is shorter than 32 bytes, else its hash. */
function childRef(encoded: Uint8Array): Uint8Array {
  return encoded.length < 32 ? encoded : rlpBytes(keccak(encoded));
}

/** The encoded node of a trie over entries that share their first `depth` nibbles. */
function trieNode(entries: readonly (readonly [readonly number[], Uint8Array])[], depth: number): Uint8Array {
  if (entries.length === 1) {
    const [key, value] = entries[0]!;
    return rlpList([rlpBytes(hexPrefix(key.slice(depth), true)), rlpBytes(value)]);
  }
  let shared = 0;
  for (;;) {
    const n = entries[0]![0][depth + shared];
    if (n === undefined || !entries.every(([k]) => k[depth + shared] === n)) break;
    shared++;
  }
  if (shared > 0) {
    const child = trieNode(entries, depth + shared);
    return rlpList([rlpBytes(hexPrefix(entries[0]![0].slice(depth, depth + shared), false)), childRef(child)]);
  }
  const slots: Uint8Array[] = [];
  for (let n = 0; n < 16; n++) {
    const sub = entries.filter(([k]) => k[depth] === n);
    slots.push(sub.length === 0 ? rlpBytes(new Uint8Array(0)) : childRef(trieNode(sub, depth + 1)));
  }
  const ending = entries.find(([k]) => k.length === depth);
  slots.push(rlpBytes(ending === undefined ? new Uint8Array(0) : ending[1]));
  return rlpList(slots);
}

/**
 * The root of the ordered Merkle-Patricia trie over `items`, item `i` under the key `rlp(i)`: go-ethereum's `DeriveSha`,
 * by which a header commits to its block's transactions and receipts.
 */
export function orderedTrieRoot(items: readonly Uint8Array[]): Hex {
  if (items.length === 0) return EMPTY_TRIE_ROOT;
  const entries = items.map((v, i) => [nibbles(rlpUintBytes(BigInt(i))), v] as const);
  return hexOf(keccak(trieNode(entries, 0)));
}

/** The receipts root of a block's receipts, in their order. */
export function receiptsRoot(receipts: readonly EvmBlockReceipt[]): Hex {
  return orderedTrieRoot(receipts.map(receiptEncoding));
}

const isWord = (h: unknown): h is Hex => typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h);
const sameHex = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** A header of the form `EvmHeader` states, for block `n`: its hashes and root 32 bytes, its bloom hex. */
function isHeader(h: unknown, n: bigint): h is EvmHeader {
  if (!isObject(h) || h["number"] !== n) return false;
  const gas = h["gasUsed"];
  return isWord(h["hash"]) && isWord(h["parentHash"]) && isWord(h["receiptsRoot"]) && bytesOf(h["logsBloom"]) !== undefined &&
    typeof gas === "bigint" && gas >= 0n;
}

/** A log whose emitter is 20 bytes, each topic 32 and its data hex. */
function isWalkLog(l: unknown): l is EvmLog {
  if (!isObject(l)) return false;
  const { address, topics, data } = l;
  return bytesOf(address)?.length === 20 && Array.isArray(topics) && topics.every(isWord) && bytesOf(data) !== undefined;
}

/** A receipt of the form `EvmBlockReceipt` states: a status or, alone, a state root; a type of EIP-2718's range. */
function isBlockReceipt(r: unknown): r is EvmBlockReceipt {
  if (!isObject(r) || !isWord(r["transactionHash"]) || !isWord(r["blockHash"])) return false;
  const { type, status, root, cumulativeGasUsed, logs, depositNonce, depositReceiptVersion } = r;
  if (typeof type !== "number" || !Number.isInteger(type) || type < 0 || type > 0x7f) return false;
  if ((status === undefined) === (root === undefined)) return false;
  if (status !== undefined && status !== 0 && status !== 1) return false;
  if (root !== undefined && !isWord(root)) return false;
  const uint = (v: unknown): boolean => typeof v === "bigint" && v >= 0n;
  if (!uint(cumulativeGasUsed) || !Array.isArray(logs) || !logs.every(isWalkLog)) return false;
  return (depositNonce === undefined || uint(depositNonce)) && (depositReceiptVersion === undefined || uint(depositReceiptVersion));
}

/**
 * Whether a header shows that its block holds no log a filter matches, so that the walk skips its receipts: its receipts
 * root is the empty trie's and it used no gas; or its bloom is 256 bytes, admits no filter, and is not all zero over a
 * receipts root that is not the empty trie's. A bloom of another length shows nothing, and an all-zero bloom over
 * receipts is read as one that shows nothing, so that a chain that empties its blooms (EIP-7668) never makes the walk
 * skip a block. An empty receipts root over gas used shows nothing either, since a block that used gas holds receipts:
 * the header contradicts itself, and the receipts are read and held to it.
 */
function skips(h: EvmHeader, filters: readonly WalkFilter[]): boolean {
  if (sameHex(h.receiptsRoot, EMPTY_TRIE_ROOT)) return h.gasUsed === 0n;
  const bloom = bytesOf(h.logsBloom)!;
  if (bloom.length !== 256 || bloom.every((b) => b === 0)) return false;
  return !filters.some((f) => bloomAdmits(bloom, f));
}

/**
 * Holds a receipts answer to its header: each receipt names the block asked, and the root of their encodings is the
 * header's receipts root. Short of the block, the endpoint does not hold its receipts (`history-gap`): `null`, an empty
 * list where the root is not the empty trie's or the header used gas, or a list whose last cumulative gas is below the
 * header's `gasUsed`.
 * Any other answer that does not reproduce the root, or that names another block, is out of the reader's form
 * (`unparseable`), a receipt type lcp encodes otherwise than the chain among them.
 */
function heldWhole(h: EvmHeader, rs: unknown): readonly EvmBlockReceipt[] | UnreadableReason {
  if (rs === null) return "history-gap";
  if (!Array.isArray(rs) || !rs.every(isBlockReceipt)) return "unparseable";
  if (rs.some((r) => !sameHex(r.blockHash, h.hash))) return "unparseable";
  // No receipts for a block that used gas are short of it, whatever root its header names.
  if (rs.length === 0 && h.gasUsed > 0n) return "history-gap";
  if (sameHex(receiptsRoot(rs), h.receiptsRoot)) return rs;
  if (rs.length === 0 || rs[rs.length - 1]!.cumulativeGasUsed < h.gasUsed) return "history-gap";
  return "unparseable";
}

/** Whether two lists of logs are the same logs in the same order: each emitter, topic and data equal but for case. */
function sameLogs(a: readonly EvmLog[], b: readonly EvmLog[]): boolean {
  return (
    a.length === b.length &&
    a.every((l, i) => {
      const m = b[i]!;
      return (
        sameHex(l.address, m.address) &&
        sameHex(l.data, m.data) &&
        l.topics.length === m.topics.length &&
        l.topics.every((t, j) => sameHex(t, m.topics[j]!))
      );
    })
  );
}

/**
 * Holds the transaction hash an endpoint names a kept receipt by (`transactionHash`), which the receipts root does not
 * commit to, before anything reads it: the receipt read again by that hash names the same block, by its number and
 * hash, the same index in it (`transactionIndex`, the receipt's place in the block's receipts), and holds every member
 * of the kept receipt the root commits to that it carries, the same `status` (a kept receipt before Byzantium, which
 * holds a log, succeeded) and the same logs, in order; and the transaction's signed bytes read by that hash hash to it
 * (keccak-256). The signed bytes where both hold, the transaction's own, from which a read classifies it (`Walked.signed`).
 * A read the reader rejects is unread by its reason; a receipt or signed bytes the endpoint does not hold by that hash
 * (`null`, or `0x`) is `history-gap`; any other answer, one that names another block, index, status, logs or
 * transaction, or bytes that hash to another, is `unparseable`.
 */
async function labelHeld(reader: EvmBlockReader, h: EvmHeader, index: number, r: EvmBlockReceipt): Promise<Uint8Array | UnreadableReason> {
  let byHash: unknown;
  try {
    byHash = await reader.receipt(r.transactionHash);
  } catch (e) {
    return rejected(e);
  }
  if (byHash === null) return "history-gap";
  if (
    !isReceipt(byHash) ||
    !namesAsked(byHash.transactionHash, r.transactionHash) ||
    byHash.status !== (r.status ?? 1) ||
    byHash.blockNumber !== h.number ||
    typeof byHash.blockHash !== "string" ||
    !sameHex(byHash.blockHash, h.hash) ||
    byHash.transactionIndex !== index ||
    !byHash.logs.every(isLog) ||
    !sameLogs(byHash.logs, r.logs)
  ) {
    return "unparseable";
  }
  let raw: unknown;
  try {
    raw = await reader.raw(r.transactionHash);
  } catch (e) {
    return rejected(e);
  }
  if (raw === null || raw === "0x") return "history-gap";
  const signed = bytesOf(raw);
  if (signed === undefined || !sameHex(hexOf(keccak(signed)), r.transactionHash)) return "unparseable";
  return signed;
}

/** Where a walk starts in a call, and what it reads. */
export interface WalkAt {
  /** The search's start: the block after the position at issue the read's reference states. */
  readonly start: bigint;
  /** The hash that position states, the hash of block `start − 1`, which the walk holds to the chain before it reads on. */
  readonly issued: Hex;
  /**
   * The digest of the network, the filters and the values the read binds the search to (`searchDigest`), which the
   * position carries with its end's (`proofDigest`).
   */
  readonly digest: Hex;
  /** The walk the search position given carries; absent where the walk begins in this call, at `start`. */
  readonly proof?: EvmProof;
  /** The final head the call read: a block read at or below it is `settled`. */
  readonly final: bigint;
  /**
   * The latest head the call read, the highest block it reads: the end a walk begun in this call is fixed to read to
   * (`EvmProof.end`), one the search position given carries keeping its own.
   */
  readonly latest: bigint;
  /** Whether a log a filter matches is one the search keeps; absent, every one. */
  readonly entry?: (e: EvmLogEntry) => boolean;
  /** The reader calls the walk may make; absent, `MAX_WALK_CALLS`. */
  readonly calls?: number;
  /**
   * The read's classification of the transactions the walk met in a block, given the block's entries and what the walk
   * met of each (`walkMet`), made once the block's receipts and labels hold and before the walk reads the next block: the
   * classification reads are part of the block's read (the profile `eip155-block-walk`, rules 12 and 14), so that a
   * reader that finishes the block in hand past a deadline of its own finishes them too. It never rejects: a read it
   * makes that fails is the read's to answer, as one made after the walk is.
   */
  readonly finish?: (entries: readonly EvmLogEntry[], met: (hash: string) => WalkMet | undefined) => Promise<void>;
}

/** What a walk read in one call. */
export interface Walked {
  /** Every log a filter matches in the blocks read, in block order, each with its transaction, block and index. */
  readonly entries: readonly EvmLogEntry[];
  /** The receipt of each entry's transaction, held whole to its header, by the transaction's hash in lowercase. */
  readonly receipts: ReadonlyMap<string, EvmReceipt>;
  /**
   * The signed bytes of each entry's transaction, read by its hash and held to it by keccak-256 (`labelHeld`), by the
   * transaction's hash in lowercase: the bytes a read takes the transaction's body from, never an answer by its hash.
   */
  readonly signed: ReadonlyMap<string, Uint8Array>;
  /**
   * The blocks the walk read in this call, from `from` to `next − 1`, each linked to the one before it, every log a
   * filter matches in them among `entries`: from the walk position given, or the search's start, or, after a
   * reorganisation, from where the walk read on. Empty where `next` is `from`.
   */
  readonly from: bigint;
  /** The block after the last the walk read in this call (`from`). */
  readonly next: bigint;
  /**
   * The hash the walk read for each block it read in this call, by the block's number, every one linked to the one read
   * before it or to the hash the position carries: the chain the walk read, against which a read holds a receipt it read
   * by a transaction's hash that names one of these blocks.
   */
  readonly hashes: ReadonlyMap<bigint, Hex>;
  /** The block the walk reads to (`EvmProof.end`), the head its absence is proven to where it is read whole. */
  readonly end: bigint;
  /** True where the walk read every block to its end, each linked to the one before it. */
  readonly whole: boolean;
  /**
   * True where the block at the position at issue, read before the search's first block, has another hash than the
   * position states: the walk read nothing from it, and the read proves nothing from that position (`Facts.start`
   * `mismatch`).
   */
  readonly mismatch: boolean;
  /**
   * True where the block before the walk position given no longer had the hash the walk read for it, a reorganisation
   * having replaced it, so that the walk read on from the block after `settled`, or from its start.
   */
  readonly restarted: boolean;
  /** The reason of the read that ended the walk, where a read the reader rejected, or answered short or out of form, did. */
  readonly failed?: UnreadableReason;
  /** The header pages and receipts reads the walk made. */
  readonly calls: number;
  /**
   * The position the walk answers: where it stopped, or `hold` where that is earlier, a block it read whose
   * transactions the next call must meet again; `parent` and `settled` as read below it.
   */
  readonly at: (hold?: bigint) => EvmProof;
  /**
   * Whether the walk keeps a receipt that holds these logs in a block whose receipts it reads: one of them a log a filter
   * matches that the read keeps (`WalkAt.entry`), whatever the receipt's status. A receipt that holds one, in a block the
   * walk read in the call from `from` to below `next`, is one the walk met there.
   */
  readonly keeps: (receipt: { readonly transactionHash: string; readonly blockNumber: bigint; readonly logs: readonly unknown[] }) => boolean;
}

/**
 * What the walk met of a transaction: the receipt it read in its block, held whole to the header's receipts root, and
 * the transaction's signed bytes, read by its hash and held to that hash (`labelHeld`).
 */
export interface WalkMet {
  readonly receipt: EvmReceipt;
  readonly signed: Uint8Array;
}

/**
 * What the walk `walked` met of the transaction `hash`, in any case; undefined where it did not meet it, or where no walk
 * was read. A read classifies a transaction the walk met by this alone, on every pairing the walk serves (the profile
 * `eip155-block-walk`, rule 8): the receipt stands for its receipt read by its hash, and the body the signed bytes hold
 * for its body read by its hash, so that no answer by its hash classifies it.
 */
export function walkMet(walked: Walked | undefined, hash: string): WalkMet | undefined {
  const key = hash.toLowerCase();
  const receipt = walked?.receipts.get(key);
  const signed = walked?.signed.get(key);
  return receipt === undefined || signed === undefined ? undefined : { receipt, signed };
}

/**
 * Whether the walk `walked` is the search for a transaction a log listing met at block `at` (the profile
 * `eip155-block-walk`, rule 8): the walk met it, wherever the listing placed it, or the listing placed it in a block the
 * walk read in the call, from `walked.from` to below `walked.next`. What the listing's read gave of such a transaction is
 * set aside: it is classified again by what the walk met of it (`walkMet`), and, where the walk did not meet it, its row
 * is dropped, as one a stale backend's listing names and no block holds. One the listing placed above the blocks the walk
 * read keeps its row.
 */
export function walkCovers(walked: Walked, hash: string, at: bigint): boolean {
  return walked.receipts.has(hash.toLowerCase()) || (at >= walked.from && at < walked.next);
}

/**
 * Records in `placed`, by the transaction's hash in lowercase, the receipt a read classed the transaction `hash` by where
 * it read that receipt by the hash (`eth_getTransactionReceipt`), for `notMet`; a transaction classed by what the walk
 * met of it (`met`, `walkMet`) is taken out of it, its receipt by hash, where a read before the search placed it, set
 * aside.
 */
export function placeByHash(placed: Map<string, EvmReceipt>, hash: string, receipt: EvmReceipt, met: WalkMet | undefined): void {
  if (met !== undefined) placed.delete(hash.toLowerCase());
  else placed.set(hash.toLowerCase(), receipt);
}

/**
 * The single-use value as a read read it, to which `notMet` holds a receipt read by hash: whether it reads consumed in
 * the state after the block it was read at, at the final mark and, where the read read it there, at the latest head.
 */
export interface ValueAt {
  readonly final: { readonly block: bigint; readonly consumed: boolean };
  readonly latest?: { readonly block: bigint; readonly consumed: boolean };
}

/**
 * A transaction a read classed by a receipt it read by its hash that does not stand (`notMet`), the block that receipt
 * places it in, and why: `walk`, a receipt out of the reader's form at a block the walk read in the call, which also
 * holds the walk at that block by `why`; `earlier`, one that does not hold to a block an earlier call's walk read,
 * which also ends the search where the call began by `why`; `absent`, one whose transaction that block, its receipts
 * held whole to its root, does not hold at the index the receipt names; `value`, one that contradicts the value's read;
 * `outside`, one below the position at issue or above the latest head that the value's read does not hold. Each is set
 * aside and decides nothing. `held`: one that a block an earlier call's walk read holds at its index, held whole to the
 * block's root, which the read classes again by what that read gives (`met`), as it classes a transaction the walk met
 * (`walkMet`).
 */
export type NotMet = { readonly transaction: string; readonly block: bigint } & (
  | { readonly by: "walk" | "earlier"; readonly why: UnreadableReason }
  | { readonly by: "value" | "outside" | "absent" }
  | { readonly by: "held"; readonly met: WalkMet }
);

/**
 * Block `n` read again as the walk reads a block, for a receipt read by hash that names it (`notMet`): its header by its
 * number, and its receipts held whole to the header's receipts root (`heldWhole`); the reason where a read fails, or the
 * endpoint does not hold the block or answers out of form.
 */
async function blockRead(reader: EvmBlockReader, n: bigint): Promise<{ readonly header: EvmHeader; readonly receipts: readonly EvmBlockReceipt[] } | UnreadableReason> {
  let h: unknown;
  try {
    const page: unknown = await reader.headers(n, n);
    h = Array.isArray(page) ? page[0] : undefined;
  } catch (e) {
    return rejected(e);
  }
  if (h === null) return "history-gap";
  if (!isHeader(h, n)) return "unparseable";
  let rs: unknown;
  try {
    rs = await reader.blockReceipts(h);
  } catch (e) {
    return rejected(e);
  }
  const held = heldWhole(h, rs);
  return typeof held === "string" ? held : { header: h, receipts: held };
}

/**
 * The one rule, on every pairing the walk serves (the profile `eip155-block-walk`, rule 8), for a transaction a read
 * classed by its receipt read by its hash, the walk not having met it (`placed`, `placeByHash`): the transaction the
 * reference names, the one the search position carries, and one a listing or a read of state found. Such a receipt comes
 * from an index that can keep the receipt of a block a reorganisation replaced, or answer an edited one, so it is held to
 * what the call read of the chain, and each transaction of `seen` whose receipt does not hold is answered here, the lowest
 * block first; the read sets its rows aside, and they decide nothing, neither an answer nor the walk's beginning:
 * - **In a block the walk read in the call** (`walked.hashes`): the walk read that block linked to the chain, and, from
 *   `walked.from` to below `walked.next`, its receipts whole by the header's root. A receipt that names it under another
 *   hash than the walk read, or under none, is not of that chain, and one that holds a log the walk keeps
 *   (`Walked.keeps`), in a block whose receipts the walk read, is one the walk would have met there: either is out of the
 *   reader's form, `walk`, `unparseable`. A receipt that holds no such log, as a reverted transaction's that keeps none,
 *   is one the walk does not meet, and stands where its block hash is the walk's.
 * - **In a block an earlier call's walk read**, from the start of the walk position given (`carried.from`) to below the
 *   block it carries next, and not in the call: the position keeps no list of the hashes, receipts or transactions it
 *   read, so that block is read again, once in the call, as the walk reads a block: its header by its number
 *   (`reader.headers(n, n)`), and its receipts held whole to the header's receipts root (`heldWhole`). A receipt that
 *   names the block under another hash, or under none, is `earlier`, `unparseable`; a header or receipts the endpoint
 *   does not hold `history-gap`, a read that fails by its reason, an answer out of form `unparseable`. Where the block's
 *   receipts hold no receipt at the index the receipt names (`transactionIndex`), or one the endpoint names by another
 *   transaction's hash, the block does not hold it: `absent`. Where they hold it there, the receipt by hash is held to it
 *   as the walk holds a receipt it keeps (`labelHeld`): the same status and the same logs, else `earlier`,
 *   `unparseable`; and the transaction's signed bytes, read by its hash, hash to it. Held so, it is `held`, with the
 *   root-verified receipt and those bytes, and the read classes it by them alone, never by its answer by hash.
 * - **Against the value's read** (`value`), with or without the walk: a transaction `seen` classes as taking the value
 *   (`consumed`) at a block at or below one the value was read at, while the value reads unconsumed there, is shown not to
 *   have taken it, the value keeping every take on every pairing the walk serves (an EIP-3009 nonce's and a Permit2 bit's
 *   state, a Tempo nonce's mark and count, a key slot and a burn mark are never cleared): `value`. The read of state
 *   stands, and the receipt that contradicts it is the one set aside.
 * - **Outside the walk's range**, below `start`, the block after the position at issue, or above `latest`, the latest
 *   head the call read: no block the call reads holds it, so it stands only where the value's read holds it, the
 *   transaction classed as taking the value at a block at or below one the value was read at, and the value read
 *   consumed there; otherwise `outside`.
 *
 * Every other such receipt stands, in a block of the range the walk has not read, or in a call that makes no walk, as a
 * listing's reads by hash do.
 */
export async function notMet(
  placed: ReadonlyMap<string, EvmReceipt>,
  seen: readonly { readonly transaction: string; readonly consumed: boolean }[],
  at: {
    readonly start: bigint;
    readonly latest?: bigint;
    readonly value?: ValueAt;
    readonly walked?: Walked;
    readonly carried?: EvmProof;
    readonly reader?: EvmBlockReader;
  },
): Promise<NotMet[]> {
  const out: NotMet[] = [];
  const blocks = new Map<bigint, { readonly header: EvmHeader; readonly receipts: readonly EvmBlockReceipt[] } | UnreadableReason>();
  const { walked, carried, reader, value } = at;
  // Whether the value reads at or above block `n`, and reads consumed there or not.
  const reads = (m: { readonly block: bigint; readonly consumed: boolean } | undefined, n: bigint, consumed: boolean): boolean =>
    m !== undefined && m.block >= n && m.consumed === consumed;
  for (const key of new Set(seen.map((s) => s.transaction.toLowerCase()))) {
    const r = placed.get(key);
    if (r === undefined) continue;
    const n = r.blockNumber;
    const named = isWord(r.blockHash) ? r.blockHash : undefined;
    const read = walked?.hashes.get(n);
    if (read !== undefined) {
      if (named === undefined || !sameHex(named, read) || (n >= walked!.from && n < walked!.next && walked!.keeps(r))) {
        out.push({ transaction: key, block: n, by: "walk", why: "unparseable" });
        continue;
      }
    } else if (walked !== undefined && carried !== undefined && reader !== undefined && n >= carried.from && n < carried.next) {
      let got = blocks.get(n);
      if (got === undefined) {
        got = await blockRead(reader, n);
        blocks.set(n, got);
      }
      if (typeof got === "string") {
        out.push({ transaction: key, block: n, by: "earlier", why: got });
        continue;
      }
      if (named === undefined || !sameHex(named, got.header.hash)) {
        out.push({ transaction: key, block: n, by: "earlier", why: "unparseable" });
        continue;
      }
      const index = r.transactionIndex;
      const there = typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? got.receipts[index] : undefined;
      if (there === undefined || !sameHex(there.transactionHash, key)) {
        out.push({ transaction: key, block: n, by: "absent" });
        continue;
      }
      if (r.status !== (there.status ?? 1) || !r.logs.every(isWalkLog) || !sameLogs(r.logs, there.logs)) {
        out.push({ transaction: key, block: n, by: "earlier", why: "unparseable" });
        continue;
      }
      let raw: unknown;
      try {
        raw = await reader.raw(r.transactionHash);
      } catch (e) {
        out.push({ transaction: key, block: n, by: "earlier", why: rejected(e) });
        continue;
      }
      const signed = raw === null || raw === "0x" ? undefined : bytesOf(raw);
      if (signed === undefined || !sameHex(hexOf(keccak(signed)), key)) {
        out.push({ transaction: key, block: n, by: "earlier", why: raw === null || raw === "0x" ? "history-gap" : "unparseable" });
        continue;
      }
      const receipt: EvmReceipt = { transactionHash: r.transactionHash, status: there.status ?? 1, blockNumber: n, logs: there.logs, blockHash: got.header.hash, transactionIndex: index! };
      out.push({ transaction: key, block: n, by: "held", met: { receipt, signed } });
      continue;
    }
    const takes = seen.some((s) => s.consumed && s.transaction.toLowerCase() === key);
    if (takes && (reads(value?.final, n, false) || reads(value?.latest, n, false))) {
      out.push({ transaction: key, block: n, by: "value" });
      continue;
    }
    const outside = n < at.start || (at.latest !== undefined && n > at.latest);
    if (outside && !(takes && (reads(value?.final, n, true) || reads(value?.latest, n, true)))) out.push({ transaction: key, block: n, by: "outside" });
  }
  return out.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
}

/**
 * Moves each row of `seen` whose transaction `notMet` set aside (`off`, but `held`) into `aside`, so that it decides
 * nothing. A read that begins the walk after its listing puts the rows back once the walk has read
 * (`seen.push(...aside.splice(0))`) and holds them again, now to the walk's blocks as well, so that one receipt is
 * answered alike whether the walk began in the call or was carried into it.
 */
export function setAside<S extends { readonly transaction: string }>(seen: S[], off: readonly NotMet[], aside: S[]): void {
  const keys = new Set(off.flatMap((o) => (o.by === "held" ? [] : [o.transaction])));
  for (let i = seen.length - 1; i >= 0; i--) if (keys.has(seen[i]!.transaction.toLowerCase())) aside.push(...seen.splice(i, 1));
}

/**
 * `reader`, each of its `call` reads made once in its lifetime: a call to the same contract with the same input at the
 * same block answers what the first answered, its failure included. A read classifies the transactions the walk met in
 * a block as part of that block's read (`WalkAt.finish`) through it, and again after the walk, which then reads nothing
 * again: a reader that finishes the block in hand past its deadline has answered them, and refuses a read started after
 * (the profile `eip155-block-walk`, rule 14). Every other member is the reader's own.
 */
export function memoCalls<R extends { call(to: Hex, input: Hex, at: bigint): Promise<Hex> }>(reader: R): R {
  const answers = new Map<string, Promise<Hex>>();
  const call = (to: Hex, input: Hex, at: bigint): Promise<Hex> => {
    const key = `${to.toLowerCase()} ${input.toLowerCase()} ${at}`;
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = reader.call(to, input, at);
      answers.set(key, answer);
    }
    return answer;
  };
  return new Proxy(reader, {
    get(target, member) {
      if (member === "call") return call;
      const v: unknown = Reflect.get(target, member, target);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

/**
 * The walk of one call, from the position `at.proof` carries, or from `at.start`, towards its end (`EvmProof.end`),
 * fixed at the latest head of the call that began it, within the calls it may make (`MAX_WALK_CALLS`) and never above
 * the latest head of this one; an endpoint whose latest head is below the end, the walk having read every block to that
 * head, does not hold what the walk asks, `history-gap`. It first reads the block before the position again, where the
 * position names its hash, and where that hash no longer stands, a reorganisation having replaced the block, it reads
 * on from the block after `settled`, its hash checked the same way, or from the start. A walk at its start, begun,
 * carried there or returned there, first reads the block at the position at issue, block `start − 1`, and holds its
 * hash to the one the position states (`at.issued`): under another hash it reads nothing more (`Walked.mismatch`), so
 * that no walk proves anything from a position the chain does not hold, one whose range is empty among them. A header
 * whose `parentHash` is not the hash read for the block before it ends the walk there, read whole no further: the next
 * call checks it again; where that header is the one at the position the call began from, or at the start, the block
 * before it read in the call with the hash carried or stated, the answer is one no chain gives, and the walk ends there
 * `unparseable`. A block the header does not skip has its receipts read and held whole to the header; the logs a filter
 * matches in them are the entries, and each receipt that holds one is kept only once the hash the endpoint names it by
 * is held to its transaction (`labelHeld`), since the receipts root does not commit to that hash, the transaction's
 * signed bytes so held kept with it (`Walked.signed`). A read the reader rejects, a header or receipts answer out of
 * form, a header the endpoint does not hold, receipts it answers short, or a kept receipt whose hash does not hold, ends
 * the walk at that block, by its reason, the blocks before it read.
 */
export async function walkBlocks(reader: EvmBlockReader, filters: readonly WalkFilter[], at: WalkAt): Promise<Walked> {
  const most = at.calls ?? MAX_WALK_CALLS;
  const end = at.proof?.end ?? at.latest;
  // The highest block the call reads.
  const top = end < at.latest ? end : at.latest;
  let next = at.proof?.next ?? at.start;
  let parent = at.proof?.parent ?? at.issued;
  let settled = at.proof?.settled;
  // The block before `next`, read to show that the hash the position carries for it, or, at the start, the hash the
  // position at issue states, is the chain's.
  let check: { block: bigint; hash: Hex } | undefined = { block: next - 1n, hash: parent };
  const hashes = new Map<bigint, Hex>();
  const entries: EvmLogEntry[] = [];
  const receipts = new Map<string, EvmReceipt>();
  const signed = new Map<string, Uint8Array>();
  // The first block of the blocks read in this call: where the walk began in it, or read on from after a reorganisation.
  let readFrom = next;
  let calls = 0;
  let restarted = false;
  let whole = false;
  let mismatch = false;
  let failed: UnreadableReason | undefined;
  const restart = (): void => {
    restarted = true;
    if (settled !== undefined && check !== undefined && check.block !== settled.block) {
      next = settled.block + 1n;
      parent = settled.hash;
    } else {
      next = at.start;
      parent = at.issued;
      settled = undefined;
    }
    check = { block: next - 1n, hash: parent };
    hashes.clear();
    readFrom = next;
  };
  // Every block up to the highest the call reads, read: the walk whole where that is its end, and otherwise an endpoint
  // whose latest head is below its end.
  const atTop = (): void => {
    if (next > end) whole = true;
    else failed = "history-gap";
  };

  walk: for (;;) {
    const from = check?.block ?? next;
    if (from > top) {
      // An endpoint whose latest head is below the walk's position does not hold what the walk has read.
      if (check !== undefined) failed = "history-gap";
      else atTop();
      break;
    }
    if (calls >= most) break;
    calls++;
    let page: unknown;
    try {
      page = await reader.headers(from, top);
    } catch (e) {
      failed = rejected(e);
      break;
    }
    if (!Array.isArray(page) || page.length === 0 || BigInt(page.length) > top - from + 1n) {
      failed = "unparseable";
      break;
    }
    for (let i = 0; i < page.length; i++) {
      const b = from + BigInt(i);
      const h: unknown = page[i];
      if (h === null) {
        failed = "history-gap";
        break walk;
      }
      if (!isHeader(h, b)) {
        failed = "unparseable";
        break walk;
      }
      if (check !== undefined && b === check.block) {
        if (!sameHex(h.hash, check.hash)) {
          if (b < at.start) {
            mismatch = true;
            break walk;
          }
          restart();
          continue walk;
        }
        // The block at the position at issue is none of the search's.
        if (b >= at.start) hashes.set(b, h.hash);
        check = undefined;
        continue;
      }
      if (!sameHex(h.parentHash, parent)) {
        // A broken link at the start, or at the walk's position as the call began, the block before it read in this call
        // with the hash the position at issue states, or the one the walk's position carries: no chain answers both,
        // since the block at the position is final, and a reorganisation above it shows at that read and restarts the
        // walk. It is a fault no call passes, out of the reader's form. A break further on is a chain that changed below
        // the block since the walk read the one before it: the walk ends there, and the next call's read decides.
        if (b === at.start || (!restarted && b === at.proof?.next && hashes.has(b - 1n))) failed = "unparseable";
        break walk;
      }
      if (!skips(h, filters)) {
        if (calls >= most) break walk;
        calls++;
        let answer: unknown;
        try {
          answer = await reader.blockReceipts(h);
        } catch (e) {
          failed = rejected(e);
          break walk;
        }
        const rs = heldWhole(h, answer);
        if (typeof rs === "string") {
          failed = rs;
          break walk;
        }
        // The receipts that hold a log a filter matches, each with its entries; every one held to its transaction's hash
        // before any entry of the block is kept, so that the block's entries are kept whole or not at all.
        const kept: { readonly r: EvmBlockReceipt; readonly index: number; readonly entries: readonly EvmLogEntry[] }[] = [];
        let logIndex = 0;
        rs.forEach((r, index) => {
          const own: EvmLogEntry[] = [];
          for (const l of r.logs) {
            const e: EvmLogEntry = { address: l.address, topics: l.topics, data: l.data, transactionHash: r.transactionHash, blockNumber: b, logIndex };
            logIndex++;
            if (!filters.some((f) => filterMatches(f, l)) || !(at.entry?.(e) ?? true)) continue;
            own.push(e);
          }
          if (own.length > 0) kept.push({ r, index, entries: own });
        });
        const bytes: Uint8Array[] = [];
        for (const k of kept) {
          const held = await labelHeld(reader, h, k.index, k.r);
          if (typeof held === "string") {
            failed = held;
            break walk;
          }
          bytes.push(held);
        }
        kept.forEach(({ r, entries: own }, i) => {
          entries.push(...own);
          const key = r.transactionHash.toLowerCase();
          // A receipt holds a log only where its transaction succeeded, before Byzantium as after.
          receipts.set(key, { transactionHash: r.transactionHash, status: r.status ?? 1, blockNumber: b, logs: r.logs });
          signed.set(key, bytes[i]!);
        });
        // The block's transactions are classified as part of its read, before the next block's (lcp's read order).
        if (at.finish !== undefined && kept.length > 0) {
          await at.finish(
            kept.flatMap((k) => k.entries),
            (hash) => {
              const key = hash.toLowerCase();
              const receipt = receipts.get(key);
              const bytes = signed.get(key);
              return receipt === undefined || bytes === undefined ? undefined : { receipt, signed: bytes };
            },
          );
        }
      }
      hashes.set(b, h.hash);
      parent = h.hash;
      next = b + 1n;
      if (b <= at.final) settled = { block: b, hash: h.hash };
    }
    if (next > top) {
      atTop();
      break;
    }
  }

  const keeps = (r: { readonly transactionHash: string; readonly blockNumber: bigint; readonly logs: readonly unknown[] }): boolean =>
    r.logs.some(
      (l, logIndex) =>
        isWalkLog(l) &&
        filters.some((f) => filterMatches(f, l)) &&
        (at.entry?.({ address: l.address, topics: l.topics, data: l.data, transactionHash: r.transactionHash as Hex, blockNumber: r.blockNumber, logIndex }) ?? true),
    );
  // The walk's position at block `n`, the hash of the block before it where it has read one of the search's.
  const proofAt = (n: bigint, before: Hex, s: EvmProof["settled"]): EvmProof => ({
    from: at.start,
    end,
    filters: proofDigest(at.digest, end),
    next: n,
    ...(n === at.start ? {} : { parent: before }),
    ...(s === undefined ? {} : { settled: s }),
  });
  const position = (hold?: bigint): EvmProof => {
    if (hold === undefined || hold >= next) return proofAt(next, parent, settled);
    let s = settled !== undefined && settled.block < hold ? settled : undefined;
    for (const [b, hash] of hashes) if (b < hold && b <= at.final && (s === undefined || b > s.block)) s = { block: b, hash };
    const before = hashes.get(hold - 1n);
    if (before !== undefined || hold === at.start) return proofAt(hold, before ?? at.issued, s);
    // The walk did not read the block before the one it is held at in this call: the next call reads on from the block
    // after the highest it read at or below the final head, or from the start, so that every block stays linked.
    return s === undefined ? proofAt(at.start, at.issued, undefined) : proofAt(s.block + 1n, s.hash, s);
  };
  return {
    entries,
    receipts,
    signed,
    from: readFrom,
    next,
    hashes,
    end,
    whole: whole && failed === undefined,
    mismatch,
    restarted,
    ...(failed === undefined ? {} : { failed }),
    calls,
    at: position,
    keeps,
  };
}
