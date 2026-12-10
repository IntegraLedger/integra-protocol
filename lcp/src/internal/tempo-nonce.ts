/**
 * The read of a Tempo transaction's single-use value, its nonce, by its nonce key (TIP-1009 at tempoxyz/tempo@c8b89f9b, `tips/tip-1009.md:33-39`, `:191-196`), and the receive-policy guard's
 * `TransferBlocked` receipt (TIP-1028, `tips/tip-1028.md:238-258`, `:394-401`). Key 2^256 - 1 is the expiring nonce,
 * whose value is the hash over the transaction's sender-signed fields and its sender (`expiringNonceHash`), its `nonce`
 * among them, an opaque discriminator, zero or any other `uint64`, from T12 (TIP-1106, `tempo/v1.19.3`
 * `tips/tip-1106.md:43-55`, `:63-65`): the nonce precompile marks it seen with its `validBefore` as the transaction
 * executes, and keeps the mark until its replay ring evicts it, which it does only once `validBefore` has passed
 * (`tempo/v1.19.3` `crates/precompiles/src/nonce/mod.rs:21-36`, `:123-171`); key 0 is the protocol nonce, read by
 * `eth_getTransactionCount`; any other key is a 2D nonce lane, read by the precompile's `getNonce(account, nonceKey)`
 * (`crates/contracts/src/precompiles/nonce.rs:12-16`).
 */
import { addressWord, bytesOf, concat, hexOf, keccakHex, sameBytes, uintOf, uintWord, type Hex } from "../evm-abi.js";
import { isRefusal } from "../refusal.js";
import { isObject } from "../fields.js";
import { rlpDecode, rlpUint } from "../rlp.js";
import { decodeTempoTx, expiringNonceHash } from "../tempo.js";
import { namesAsked, ReaderError, rejected, type EvmWalk } from "./evm.js";
import type { EvmSearchReader } from "./evm-search.js";
import type { UnreadableReason } from "./read.js";
import { decodeEnvelope, tempoSender } from "./tempo-envelope.js";

/** The nonce precompile, which keeps 2D nonce lanes and the expiring nonces seen. */
export const NONCE_PRECOMPILE = "0x4e4f4e4345000000000000000000000000000000" as const;
/** The nonce key of the expiring nonce. */
export const EXPIRING_NONCE_KEY = (1n << 256n) - 1n;
/** `getNonce(address,uint256)`. */
export const GET_NONCE_SELECTOR = "0x89535803" as const;
/**
 * keccak256("NonceIncremented(address,uint256,uint64)"): the nonce precompile's log of a 2D nonce lane's use, the
 * account and the key indexed and the lane's nonce after the use in its data. The chain takes a 2D lane's nonce through
 * `increment_nonce`, which emits it (tempoxyz/tempo@c8b89f9b `crates/precompiles/src/nonce/mod.rs`,
 * `crates/contracts/src/precompiles/nonce.rs`); it refuses key 0, the protocol nonce, which logs nothing, and the
 * expiring nonce is marked seen with no log (`check_and_mark_expiring_nonce`).
 */
export const NONCE_INCREMENTED_TOPIC = keccakHex("NonceIncremented(address,uint256,uint64)");
/** `TransferBlocked(address,address,uint64,uint256,uint8,bytes)`, which the receive-policy guard emits for a held transfer. */
export const TRANSFER_BLOCKED_TOPIC = "0x361d86e46fd139dc3eac4148f16b53597f0f8ddd9aba772aae0034bda5531b1c" as const;

/** Envelope positions of the nonce key and the nonce. */
const NONCE_KEY_ITEM = 6;
const NONCE_ITEM = 7;

/**
 * A reader of a Tempo network: an `EvmSearchReader` that also reads a storage slot, an account's protocol nonce and the
 * transactions of a block, each in the state after the block named. Every failure rejects.
 */
export interface TempoSearchReader extends EvmSearchReader {
  /** `eth_getStorageAt(address, slot, block)`: the 32-byte word. */
  storageAt(address: Hex, slot: Hex, block: bigint): Promise<Hex>;
  /** `eth_getTransactionCount(account, block)`. */
  nonceAt(account: Hex, block: bigint): Promise<bigint>;
  /** `eth_getBlockByNumber(block, false)`'s `transactions`: the hashes of the block's transactions, in its order. */
  blockTransactions(block: bigint): Promise<readonly Hex[]>;
}

/** A Tempo transaction's single-use value: its sender, nonce key and nonce, the hash over what it signed, and its window. */
export interface TempoValue {
  readonly sender: Hex;
  readonly key: bigint;
  readonly nonce: bigint;
  readonly signed: Hex;
  readonly validBefore: bigint | null;
}

/** The single-use value of a signed `0x76` or `0x78` transaction, or undefined where it does not decode. */
export function tempoValueOf(wire: Uint8Array): TempoValue | undefined {
  const items = decodeEnvelope(wire);
  const sender = tempoSender(wire);
  const tx = decodeTempoTx(wire);
  if (isRefusal(items) || isRefusal(sender) || isRefusal(tx)) return undefined;
  const signed = expiringNonceHash(wire, sender);
  const key = rlpUint(items[NONCE_KEY_ITEM]);
  const nonce = rlpUint(items[NONCE_ITEM]);
  if (isRefusal(signed) || key === undefined || nonce === undefined) return undefined;
  return { sender: sender.toLowerCase() as Hex, key, nonce, signed, validBefore: tx.validBefore };
}

/**
 * The nonce of a signed legacy, EIP-2930, EIP-1559 or EIP-7702 transaction, the envelopes Tempo takes beside its own
 * under the protocol nonce (tempoxyz/tempo@c8b89f9b `crates/primitives/src/transaction/envelope.rs:48-67`): a legacy
 * list's first item, a typed list's second. Undefined for any other bytes.
 */
export function protocolNonceOf(wire: Uint8Array): bigint | undefined {
  if (wire.length === 0) return undefined;
  const typed = wire[0] === 0x01 || wire[0] === 0x02 || wire[0] === 0x04;
  if (!typed && wire[0]! < 0xc0) return undefined;
  const top = rlpDecode(typed ? wire.subarray(1) : wire, 8);
  if (top === undefined || top.kind !== "list") return undefined;
  return rlpUint(top.items[typed ? 1 : 0]);
}

/** Whether two signed transactions take one value: one expiring nonce hash, or one sender, key and nonce. */
export function sameValue(a: TempoValue, b: TempoValue): boolean {
  if (a.key === EXPIRING_NONCE_KEY || b.key === EXPIRING_NONCE_KEY) return a.key === b.key && sameBytes(a.signed, b.signed);
  return sameBytes(a.sender, b.sender) && a.key === b.key && a.nonce === b.nonce;
}

/**
 * Whether `v` is consumed in the state after `block`: the expiring nonce's slot `keccak256(hash ‖ uint256(1))` of the
 * nonce precompile non-zero; the protocol nonce's count, or the 2D lane's `getNonce`, above the signed nonce. An answer
 * that is not a 32-byte word, or a count that is not an integer, rejects `malformed`.
 */
export async function consumedAt(v: TempoValue, reader: TempoSearchReader, block: bigint): Promise<boolean> {
  if (v.key === EXPIRING_NONCE_KEY) {
    const slot = keccakHex(concat([bytesOf(v.signed)!, uintWord(1n)]));
    const word = bytesOf(await reader.storageAt(NONCE_PRECOMPILE, slot, block));
    if (word === undefined || word.length !== 32) throw new ReaderError("malformed", "ill-formed storage word");
    return word.some((x) => x !== 0);
  }
  if (v.key === 0n) {
    const n = await reader.nonceAt(v.sender, block);
    if (typeof n !== "bigint") throw new ReaderError("malformed", "ill-formed nonce");
    return n > v.nonce;
  }
  const data = hexOf(concat([bytesOf(GET_NONCE_SELECTOR)!, addressWord(v.sender), uintWord(v.key)]));
  const word = bytesOf(await reader.call(NONCE_PRECOMPILE, data, block));
  if (word === undefined || word.length !== 32) throw new ReaderError("malformed", "ill-formed getNonce answer");
  return uintOf(word) > v.nonce;
}

/**
 * The last block at or below `hi` whose timestamp is below `validBefore`, at or above `lo`; `lo` where none is. No block
 * at or past `validBefore` includes the transaction, and no block below it can evict its mark, the replay ring evicting
 * only an entry whose `validBefore` has passed, so a read of an expiring nonce there is sound; a read at a later block
 * shows the mark only until the ring evicts it, and nothing after.
 */
export async function lastBelow(reader: TempoSearchReader, validBefore: bigint, lo: bigint, hi: bigint): Promise<bigint> {
  if ((await reader.block(hi)).timestamp < validBefore) return hi;
  let a = lo;
  let b = hi;
  if ((await reader.block(a)).timestamp >= validBefore) return lo;
  // Invariant: block a is below validBefore, block b is not.
  while (b - a > 1n) {
    const m = (a + b) / 2n;
    if ((await reader.block(m)).timestamp < validBefore) a = m;
    else b = m;
  }
  return a;
}

/** A head as the read reads it: its number and its timestamp. */
export interface Head {
  readonly number: bigint;
  readonly timestamp: bigint;
}

/** The value as read at the final mark and at the latest head (`Facts.value`), and the block it was first read consumed at. */
export interface ValueRead {
  readonly value: {
    readonly consumed: boolean;
    readonly lapsed: boolean;
    readonly mark: "finalized" | "latest";
    readonly head: { readonly consumed: boolean };
  };
  /** The block read consumed at, the final head's read first; absent where neither read shows it consumed. */
  readonly consumedAt?: bigint;
}

/**
 * The value read at `final` and at `latest`, each at the last block below the signed `validBefore` where the head's
 * timestamp is at or past it. Its validity has passed where the final head's timestamp is at or past `validBefore`
 * (read at `finalized`), or the latest head's only (read at `latest`, a state below the final mark); a value with no
 * `validBefore` never lapses. `lo` is the lowest block a search reads.
 */
export async function readValue(v: TempoValue, reader: TempoSearchReader, final: Head, latest: Head, lo: bigint): Promise<ValueRead> {
  const at = async (h: Head): Promise<bigint> =>
    v.validBefore !== null && h.timestamp >= v.validBefore ? lastBelow(reader, v.validBefore, lo < h.number ? lo : h.number, h.number) : h.number;
  const finalAt = await at(final);
  const latestAt = latest.number === final.number ? finalAt : await at(latest);
  const consumedFinal = await consumedAt(v, reader, finalAt);
  const consumedHead = latestAt === finalAt ? consumedFinal : await consumedAt(v, reader, latestAt);
  const lapsedFinal = v.validBefore !== null && final.timestamp >= v.validBefore;
  const lapsedLatest = v.validBefore !== null && latest.timestamp >= v.validBefore;
  const value = {
    consumed: consumedFinal,
    lapsed: lapsedFinal || lapsedLatest,
    mark: lapsedFinal || !lapsedLatest ? ("finalized" as const) : ("latest" as const),
    head: { consumed: consumedHead },
  };
  const first = consumedFinal ? finalAt : consumedHead ? latestAt : undefined;
  return first === undefined ? { value } : { value, consumedAt: first };
}

/** Whether a value is consumed in the state after a block, or the reason a read of it did not complete. */
export type ConsumedAt = (block: bigint) => Promise<boolean | { readonly unreadable: UnreadableReason }>;

/**
 * The walk to the first block at which `consumed` holds, resumed from `from` (`EvmWalk`), `consumed` holding at every
 * block above one at which it holds: below `from.consumed`, read at a distance that doubles with each block read
 * consumed (`step`), down to block 0, until one at which it does not hold, then by halving the bracket between that
 * block and the lowest read at which it holds. It reads only the state of the blocks from about the one it finds to
 * where the walk began, never the state at a position a caller gave, so an endpoint that keeps recent state only finds a
 * recent block. It answers the walk's position after its reads: `found` where `consumed` is the first block at which the
 * value reads consumed, and otherwise `why`, the reason of the read that ended it there, which the next call makes
 * again from that position (read-status rule 19). A walk that `from` already closes is answered as given.
 */
export async function walkDown(consumed: ConsumedAt, from: EvmWalk): Promise<{ readonly walk: EvmWalk; readonly found: boolean; readonly why?: UnreadableReason }> {
  let b = from.consumed;
  let a = from.unconsumed;
  let step = from.step ?? 1n;
  const closed = (): boolean => (a === undefined ? b === 0n : b - a === 1n);
  if (closed()) return { walk: from, found: true };
  const at = (): EvmWalk => ({ of: from.of, consumed: b, ...(a !== undefined ? { unconsumed: a } : step === 1n ? {} : { step }) });
  while (!closed()) {
    const m = a === undefined ? (b - step < 0n ? 0n : b - step) : a + (b - a) / 2n;
    const r = await consumed(m);
    if (typeof r !== "boolean") return { walk: at(), found: false, why: r.unreadable };
    if (r) {
      b = m;
      if (a === undefined) step *= 2n;
    } else a = m;
  }
  return { walk: at(), found: true };
}

/**
 * What one call read of a walk (`EvmWalk`): the walk's position after it; the transaction found to have taken the value,
 * where one was, at the walk's `tx`; and the reason of the read that ended the walk at its position, where one did. With
 * neither, the walk read the block it found whole and no transaction there took the value: `tx` is past the block's
 * last transaction.
 */
export interface Walked {
  readonly walk: EvmWalk;
  readonly transaction?: Hex;
  readonly why?: UnreadableReason;
}

/**
 * The transactions of the block a closed walk found, read in their order from `from`: the first `takes` answers true for
 * is the transaction that took the value, answered at its index. A transaction `takes` answers unread for (the node does
 * not return what its own block lists, `history-gap`, or answers it out of the reader's form, `unparseable`) is no
 * transaction that did not take the value: the block is read on past it, so that the one that took the value is still
 * found, and where none is, the walk stops at the first such transaction, with its reason. A read that fails ends the
 * walk at the first transaction not read, from which the next call reads on. `undecoded`, the transactions met that
 * `takes` cannot decode.
 */
export async function scanBlock(
  hashes: readonly Hex[],
  from: number,
  takes: (hash: Hex) => Promise<boolean | "undecodable" | { readonly unreadable: UnreadableReason }>,
): Promise<{ readonly index: number; readonly found?: Hex; readonly why?: UnreadableReason; readonly undecoded: readonly Hex[] }> {
  const undecoded: Hex[] = [];
  let unread: { index: number; why: UnreadableReason } | undefined;
  for (let i = from; i < hashes.length; i++) {
    const hash = hashes[i]!;
    let r: boolean | "undecodable" | { readonly unreadable: UnreadableReason };
    try {
      r = await takes(hash);
    } catch (e) {
      return { index: unread?.index ?? i, why: unread?.why ?? rejected(e), undecoded };
    }
    if (r === true) return { index: i, found: hash.toLowerCase() as Hex, undecoded };
    if (r === "undecodable") undecoded.push(hash.toLowerCase() as Hex);
    else if (typeof r === "object") unread ??= { index: i, why: r.unreadable };
  }
  return unread === undefined ? { index: hashes.length, undecoded } : { index: unread.index, why: unread.why, undecoded };
}

/**
 * The transaction that consumed `v`, read consumed at `hi` (`read-status` rule 23), the walk resumed from `from`, else
 * begun at `hi`: the first block at or below `hi` at which the value reads consumed, found by reading down (`walkDown`),
 * whatever position the caller gave, so that the answer can be `before-position` and an endpoint that keeps recent state
 * only finds a recent use; then that block's transactions, from the walk's `tx` on (`scanBlock`), the one whose signed
 * bytes take the value (`sameValue`), or, on the protocol nonce, a transaction of another type that takes it
 * (`takesProtocolNonce`), being the one found. A transaction of the block whose signed bytes the node does not return,
 * `null` or empty, or whose body it does not return where the read needs its sender, is unread, `history-gap`, the node
 * not holding what its own block lists, and one it answers out of the reader's form, signed bytes whose keccak256 is
 * not its hash among them, `unparseable`: never a transaction that does not take the value (read-status rule 19). A read of the value that fails is unreadable by the reason the
 * reader names (`rejected`), and `history-gap` where it names none, since the endpoint then does not hold that block's
 * state; a read of the block's transactions by the reason the reader names. A read keeps it for a value no transaction it
 * met took: the protocol nonce, which logs nothing, a use of a 2D lane whose log the search did not meet, and an expiring
 * nonce taken by a transaction the search did not meet.
 */
export async function consumerOf(v: TempoValue, reader: TempoSearchReader, hi: bigint, from?: EvmWalk): Promise<Walked> {
  const at: ConsumedAt = async (block) => {
    try {
      return await consumedAt(v, reader, block);
    } catch (e) {
      return { unreadable: e instanceof ReaderError ? rejected(e) : "history-gap" };
    }
  };
  const w = await walkDown(at, from ?? { of: "nonce", consumed: hi });
  if (!w.found) return { walk: w.walk, why: w.why! };
  let hashes: readonly Hex[];
  try {
    hashes = await reader.blockTransactions(w.walk.consumed);
  } catch (e) {
    return { walk: w.walk, why: rejected(e) };
  }
  const scan = await scanBlock(hashes, w.walk.tx ?? 0, async (hash) => {
    const raw = await reader.raw(hash);
    const wire = typeof raw === "string" ? bytesOf(raw) : undefined;
    if (raw !== null && wire === undefined) return { unreadable: "unparseable" };
    if (wire === undefined || wire.length === 0) return { unreadable: "history-gap" };
    // Signed bytes whose keccak256 is not the hash asked are another transaction's, out of the reader's form.
    if (!sameBytes(keccakHex(wire), hash)) return { unreadable: "unparseable" };
    const other = tempoValueOf(wire);
    if (other !== undefined) return sameValue(v, other);
    return takesProtocolNonce(v, wire, hash, reader);
  });
  const walk: EvmWalk = { ...w.walk, ...(scan.index === 0 ? {} : { tx: scan.index }) };
  return { walk, ...(scan.found === undefined ? {} : { transaction: scan.found }), ...(scan.why === undefined ? {} : { why: scan.why }) };
}

/**
 * The log filter of a 2D nonce lane's uses (`NONCE_INCREMENTED_TOPIC`), by the value's sender and key; undefined for the
 * protocol nonce and the expiring nonce, whose use logs nothing.
 */
export function laneFilter(v: TempoValue): { address: Hex; topics: readonly (Hex | null)[] } | undefined {
  if (v.key === 0n || v.key === EXPIRING_NONCE_KEY) return undefined;
  return { address: NONCE_PRECOMPILE, topics: [NONCE_INCREMENTED_TOPIC, hexOf(addressWord(v.sender)), hexOf(uintWord(v.key))] };
}

/** Whether a log of `laneFilter(v)` is the use that took `v`: the lane's nonce after it is `v`'s plus one. */
export function takesLane(v: TempoValue, log: { readonly topics: readonly unknown[]; readonly data: unknown }): boolean {
  const f = laneFilter(v);
  const d = bytesOf(log.data);
  return (
    f !== undefined &&
    log.topics.length === 3 &&
    f.topics.every((t, i) => typeof log.topics[i] === "string" && sameBytes(t!, log.topics[i] as string)) &&
    d !== undefined &&
    d.length === 32 &&
    uintOf(d) === v.nonce + 1n
  );
}

/**
 * Whether a transaction of another type than Tempo's takes `v` on the protocol nonce: its signed bytes hash to its name
 * and carry the nonce (`protocolNonceOf`), and its sender, as the node reads it, is the value's. Where the node does not
 * return the transaction, or returns it without a sender or naming another transaction, its sender is unread:
 * `unreadable`, `history-gap` or `unparseable`.
 */
export async function takesProtocolNonce(
  v: TempoValue,
  wire: Uint8Array,
  hash: Hex,
  reader: Pick<EvmSearchReader, "transaction">,
): Promise<boolean | { readonly unreadable: UnreadableReason }> {
  if (v.key !== 0n || protocolNonceOf(wire) !== v.nonce || !sameBytes(keccakHex(wire), hash)) return false;
  const t = await reader.transaction(hash);
  if (t === null) return { unreadable: "history-gap" };
  if (!isObject(t) || !namesAsked(t.hash, hash) || typeof t.from !== "string") return { unreadable: "unparseable" };
  return sameBytes(t.from, v.sender);
}

/** A transfer the receive-policy guard held, as its `TransferBlocked` receipt names it (`ClaimReceiptV1`). */
export interface HeldTransfer {
  readonly token: Hex;
  readonly originator: Hex;
  readonly recipient: Hex;
  readonly memo: Hex;
}

/**
 * The receipt a `TransferBlocked` log's data carries, `(uint256 amount, uint8 receiptVersion, bytes receipt)`, the
 * receipt being `abi.encode(ClaimReceiptV1)`: ten words, version 1. Undefined for any other form or version.
 */
export function heldTransferOf(data: Hex | string): HeldTransfer | undefined {
  const d = bytesOf(data);
  if (d === undefined || d.length < 96) return undefined;
  const word = (b: Uint8Array, i: number): Uint8Array => b.subarray(32 * i, 32 * (i + 1));
  if (uintOf(word(d, 1)) !== 1n || uintOf(word(d, 2)) !== 96n) return undefined;
  const len = uintOf(word(d, 3));
  const r = d.subarray(128);
  if (len !== 320n || r.length !== 320 || uintOf(word(r, 0)) !== 1n) return undefined;
  const address = (i: number): Hex | undefined => {
    const w = word(r, i);
    return w.subarray(0, 12).some((x) => x !== 0) ? undefined : hexOf(w.subarray(12));
  };
  const [token, , originator, recipient] = [address(1), address(2), address(3), address(4)];
  if (token === undefined || address(2) === undefined || originator === undefined || recipient === undefined) return undefined;
  return { token, originator, recipient, memo: hexOf(word(r, 9)) };
}
