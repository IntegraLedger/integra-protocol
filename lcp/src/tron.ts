/**
 * Tron: the pairing `x402/exact/tron/lcp-trc20-memo`, whose payer-signed TRC-20 transfer carries the ATR hash as its
 * memo, `raw_data.data`, in LCP string form, and the transaction pieces it uses.
 *
 * The pieces are protobuf for the fields the profile uses, base58check addresses and the transaction id. Settlement is
 * read by transaction id through a bounded reader.
 *
 * @module
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { createBase58check } from "@scure/base";
import { fromLcpString, hash, hashEquals, toLcpString, type AtrHash } from "./core.js";
import type { Hex } from "./evm.js";
import { deepFreeze, isObject, normalHash, notFoundPoint } from "./fields.js";
import type { TronPayment } from "./internal/tron.js";
import {
  advertiseFor,
  chosen,
  isAmount,
  isTimeoutSeconds,
  paymentWith,
  positionOf,
  presentedWith,
  readFor,
  sameJson,
  type OptionFilter,
  x402Broadcaster,
  type X402Read,
  type X402Forms,
} from "./internal/x402.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import { bytesOfHexDigits, decimalBelow, hexDigits } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { TRON, TRON_ZERO_SHOWN } from "./internal/data/tron.js";
import type { Entry } from "./internal/registry.js";
import { x402Payee } from "./internal/payee.js";
import {
  decide,
  fromReference,
  type CarriesUndecoded,
  type Facts,
  type Moved,
  type RecoverInput,
  type Seen,
  type StatusAnswer,
  type StatusQuery,
  type Undecoded,
  type UnreadableReason,
} from "./internal/read.js";
import { bigintOrder, isQuery, ledgerOf, UNPARSEABLE } from "./internal/read-ledger.js";
import type { MppChallenge } from "./mpp-challenge.js";
export type { Broadcaster } from "./internal/broadcaster.js";
export type { AtIssue } from "./internal/position.js";
export type { TronPayment } from "./internal/tron.js";
export type { X402Payment, X402Read } from "./internal/x402.js";

/** CAIP-2 with the decimal chain id: tron:728126428 mainnet, tron:3448148188 Nile, tron:2494104990 Shasta. */
export type TronNetwork = `tron:${number}`;
export const LCP_TRC20_MEMO = "lcp-trc20-memo";
export const TRIGGER_SMART_CONTRACT = 31;
export const TRIGGER_URL = "type.googleapis.com/protocol.TriggerSmartContract";
/** transfer(address,uint256) */
export const TRANSFER_SELECTOR = "a9059cbb";
/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = "ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

/**
 * The `Transaction.raw` fields this profile uses. `B` is what its bytes are backed by: `decodeTronTx` gives
 * `TronRaw<ArrayBuffer>`, each byte field in its own fresh `ArrayBuffer`, and `encodeTronRaw` and `tronCarrier` take
 * any backing.
 */
export interface TronRaw<B extends ArrayBufferLike = ArrayBufferLike> {
  refBlockBytes: Uint8Array<B>;
  refBlockHash: Uint8Array<B>;
  expiration: bigint;
  data: Uint8Array<B>;
  owner: Uint8Array<B>;
  contractAddress: Uint8Array<B>;
  callData: Uint8Array<B>;
  timestamp: bigint;
  feeLimit: bigint;
}

/**
 * A transaction in a block as `gettransactioninfobyid` answers it, java-tron's `TransactionInfo` (java-tron at
 * `4e8389f1`, `protocol/src/main/protos/core/Tron.proto:453-490`).
 */
export interface TronInfo {
  /** `blockNumber`: the number of the block that holds the transaction. */
  blockNumber: bigint;
  /**
   * `receipt.result` as the node returns it, where it gives one: "SUCCESS", "REVERT", "OUT_OF_ENERGY", … for a
   * transaction that runs contract code, its one contract a `TriggerSmartContract` or a `CreateSmartContract`. Absent
   * where the node gives none, as java-tron gives none for a transaction that runs no contract code, a TRX
   * `TransferContract` or a TRC-10 `TransferAssetContract` among them: it sets the receipt's result only for a
   * transaction that runs contract code (`chainbase/src/main/java/org/tron/core/db/TransactionTrace.java:117-120`,
   * `:354-359`), and writes no field left at its default
   * (`framework/src/main/java/org/tron/core/services/http/JsonFormat.java:154`). The read takes a transaction that runs
   * contract code to have succeeded only where this is `SUCCESS`, and an answer that gives none for one as out of the
   * reader's documented shape. It reads none for a transaction that runs no contract code: java-tron puts such a
   * transaction in a block only where its contract ran
   * (`framework/src/main/java/org/tron/common/runtime/RuntimeImpl.java:44-59`,
   * `framework/src/main/java/org/tron/core/db/Manager.java:1739-1754`, `:1897`), so in a block it succeeded.
   */
  result?: string;
  /**
   * True where the answer's top-level `result` is `FAILED`, java-tron's mark of a transaction whose run failed
   * (`chainbase/src/main/java/org/tron/core/capsule/utils/TransactionUtil.java:67-72`); absent or false where that
   * `result` is `SUCESS` or absent, java-tron writing none at that default. The read takes a transaction so marked to
   * have failed, whatever its receipt's result.
   */
  failed?: boolean;
  /** `address` is 20-byte hex as the node returns it; `data`, where given, the log's data in hex. */
  logs: readonly { address: string; topics: readonly string[]; data?: string }[];
}

/** The level a read goes through: the full node's `/walletsolidity` API ("solid") or its `/wallet` API ("head"). */
export type TronLevel = "solid" | "head";

/** A node's latest block at a level, as its `getnowblock` names it: its number, its `blockID` and its time in ms. */
export interface TronNow {
  number: bigint;
  blockId: Hex;
  timestamp: bigint;
}

/**
 * A block as `getblockbylimitnext` and `getblockbynum` give it: its `blockID`, the `number` and `parentHash` of its
 * header's `raw_data`, and the `raw_data_hex` of each of its `transactions`, in order (java-tron at `4e8389f1`,
 * `framework/src/main/java/org/tron/core/services/http/Util.java:137-148`, `:295-298`).
 */
export interface TronBlock {
  blockId: Hex;
  number: bigint;
  parentHash: Hex;
  transactions: readonly string[];
}

/**
 * Bounded, read-only calls against one network's FullNode: its `/walletsolidity` API for solidified data and its
 * `/wallet` API at the head. Every failure rejects, for example with `ReaderError` from `@integraledger/lcp/evm`, and
 * reads as unreadable `transport`; a rejection whose `kind` is `too-large`, as `ReaderError` carries it, is an answer over
 * the reader's byte bound, and one whose `kind` is `timeout` a call the node did not answer in the reader's time. A
 * reader's bound on an answer that holds one block, `block`'s and `blocks`' asked for one block, admits
 * `TRON_BOUNDS.blockAnswerBytes`, the largest a block the network takes can answer, so that a valid block is never over
 * it; a range of `blocks` of more blocks that rejects `too-large` or `timeout` is asked again at half its width.
 */
export interface TronReader {
  readonly network: TronNetwork;
  /**
   * `/walletsolidity/gettransactioninfobyid` ("solid") or `/wallet/gettransactioninfobyid` ("head"). Found, a
   * `TronInfo`: its block number, its logs, `result`, its `receipt.result`, only where the node gives one, which java-tron
   * gives for a transaction that runs contract code and not for one that runs none, and `failed`, true where the
   * answer's top-level `result` is `FAILED`. When the node does
   * not know the transaction, `notFound` with `timestamp`: the time in milliseconds of the latest block at that level
   * on the node that answered (`/walletsolidity/getnowblock` or `/wallet/getnowblock`), read from that same node before
   * the lookup, or null when the reader cannot read it from that node. For the presented transaction, a time below the
   * solidified head the read took first shows the node behind that head and ends the read, `history-gap`, and a lookup
   * naming no time reads the id at its level as neither consumed nor unconsumed; a transaction the search finds that a
   * lookup does not return ends the search, `history-gap`, whatever time it names.
   */
  info(txid: Hex, level: TronLevel): Promise<TronInfo | { notFound: true; timestamp: bigint | null }>;
  /** `/walletsolidity/gettransactionbyid`; null: none. */
  transaction(txid: Hex): Promise<{ rawDataHex: string } | null>;
  /** `/walletsolidity/getnowblock` ("solid") or `/wallet/getnowblock` ("head"): the latest block at that level. */
  now(level: TronLevel): Promise<TronNow>;
  /**
   * `getblockbylimitnext` under `/walletsolidity` ("solid") or `/wallet` ("head"): the blocks from `start` up to `end`,
   * not including it, at most 100, in the order the node gives them, none for its `{}`; and `head`, the number of that
   * node's latest block at that level, read from that same node before the call, or null where the reader cannot. A
   * block the answer leaves out ends the search, `history-gap`, where `head` is below it, the node's own statement
   * that it is behind; where `head` is at or past it, or null, which shows nothing of where the node stands, the block
   * is read alone by `block`. java-tron answers the first `end - start` blocks its block store holds whose key is at or
   * above `start`'s, a key being the block's number, eight bytes big-endian, then its hash, so in the order of their
   * numbers: for a `start` below the lowest block a node holds above the genesis block, as a lite full node keeps the
   * genesis block and only its latest blocks, 65,536 by default, the answer begins at that lowest block, above the one
   * asked, and is never empty (java-tron at `4e8389f1`:
   * `framework/src/main/java/org/tron/core/services/http/GetBlockByLimitNextServlet.java:45-46`,
   * `framework/src/main/java/org/tron/core/Wallet.java:1848-1855`,
   * `chainbase/src/main/java/org/tron/core/db/BlockStore.java:41-44`,
   * `chainbase/src/main/java/org/tron/core/db2/core/Chainbase.java:172-205`,
   * `chainbase/src/main/java/org/tron/common/storage/leveldb/LevelDbDataSourceImpl.java:345-363`,
   * `chainbase/src/main/java/org/tron/common/storage/rocksdb/RocksDbDataSourceImpl.java:362-378`,
   * `common/src/main/java/org/tron/common/utils/Sha256Hash.java:252-258`,
   * `plugins/src/main/java/common/org/tron/plugins/DbLite.java:47`, `:460-485`). A block above the one asked at its
   * place so shows the node holds none from that one up to it, and ends the search, `history-gap`.
   */
  blocks(start: bigint, end: bigint, level: TronLevel): Promise<{ head: bigint | null; blocks: readonly TronBlock[] }>;
  /**
   * `getblockbynum` at the level: the block, or null for the node's `{}`, java-tron's answer for a block it does not hold
   * at that level, which the read takes as that, whatever the node's latest block. The read takes by it the block at the
   * position at issue, whose `blockID` holds that position to the chain.
   */
  block(num: bigint, level: TronLevel): Promise<{ block: TronBlock | null }>;
}

/**
 * The read keys `reference` returns, JSON-serialisable but for `position`'s number, a bigint. `raw` is the `raw_data`
 * the owner signed, lowercase hex, which is the payment presented; `txid` its SHA-256, the single-use value; `asset`
 * the contract's 21-byte address; `expiration` decimal milliseconds; `payer` the transaction's owner in base58check,
 * read from the signed bytes; `payee` the `payTo` of the option the payment answers, the key of the two party tests and
 * no search key; and `position` the position at issue that option states, where it states one.
 */
export interface TronRef {
  network: TronNetwork;
  payee: string;
  payer: string;
  txid: Hex;
  raw: string;
  asset: Hex;
  expiration: string;
  /**
   * The position at issue the option the payment answers states in `extra.legalContextPosition`, as the seller issued
   * it (read-status rule 4): a solidified block number and that block's `blockID`, 64 hex digits in lower case as
   * java-tron writes it. `reference` takes it from that option alone; absent where it states none. `tronStatus`
   * searches from the block after it, and reads with no position where it is absent.
   */
  readonly position?: AtIssue<bigint>;
}

/**
 * The search's position: the last block it linked, by its number and `blockID`, at or below the solidified head; and
 * `skip`, the transactions of the block after it already read, in the block's order, where a read ended the search
 * inside that block and the block is at or below the solidified head; `span`, where the node answered ranges of fewer
 * than `TRON_BOUNDS.rangeBlocks` blocks, the blocks of the last range it answered at the width asked, or fewer where it
 * refused a range since, over the reader's byte bound or not in time; and `undecoded`, the items the search could not
 * decode, by their ids, which `decide` writes (the profile `read-status`, rule 19). A `pending` answer returns it, and
 * the next call takes it as `query.search` and reads on from the block after it, passing over the first `skip` of its
 * transactions where it reads that block at the solidified level, its first range asking twice `span` blocks, at most
 * `TRON_BOUNDS.rangeBlocks`, and names each item it carries again. Only `number` and `skip` move the search.
 */
export interface TronCursor extends CarriesUndecoded {
  readonly number: bigint;
  readonly blockId: Hex;
  /** A positive integer; absent where no transaction of the block after `number` was read. */
  readonly skip?: number;
  /** A positive integer; absent where the node answered every range at the width asked, up to `TRON_BOUNDS.rangeBlocks`. */
  readonly span?: number;
}

/**
 * The answer of `tronStatus`, as the profile `read-status` gives it. Its marks are `head` and `solidified`, in that
 * order, its position the block number and its search position a `TronCursor`. A `settled` answer states `presented`:
 * `yes` where the settled transaction's id is the reference's, the id being the SHA-256 of the `raw_data` the owner
 * signed, and `no` otherwise; its `signer` is the transaction's owner in base58check, and its `authority` the
 * contract's `Permission_id`, as `Permission_id 0`, 0 where the transaction names none.
 */
export type TronStatus = StatusAnswer<bigint, TronMark, TronCursor>;

/** The query `tronStatus` takes: the profile `read-status`'s, its search position a `TronCursor`. */
export type TronQuery = StatusQuery<TronRef, bigint, TronMark, TronCursor>;

export type TronMark = "head" | "solidified";
const MARKS: readonly TronMark[] = ["head", "solidified"];

export interface TronChoice {
  required: PaymentRequired;
  accepted: PaymentRequirements;
  /** The payer's base58check address. */
  payer: string;
  /** A recent block from the buyer's FullNode. */
  refBlock: { number: bigint; id: Hex };
  /** Milliseconds since the epoch. */
  now: bigint;
  /** In sun, from 1 to 15,000,000,000. */
  feeLimit: bigint;
}

export interface TronUnsigned {
  /**
   * What the payer signs. `rawBytes` is the transaction's `raw_data`, `Transaction.raw` as `encodeTronRaw` writes it;
   * `txid` is its SHA-256, the 32-byte transaction id. `tronRequest` reads them.
   */
  request: { kind: "tron-txid"; txid: Uint8Array<ArrayBuffer>; rawBytes: Uint8Array<ArrayBuffer> };
  /** Takes the 65-byte secp256k1 signature `r ‖ s ‖ v`, v in {0, 1, 27, 28}. */
  complete(signature: Uint8Array): TronPayment | Refusal;
}

const ID = "x402/exact/tron/lcp-trc20-memo" as const;

/**
 * The pairing's bounds, each the chain's, the profile's or lcp's own resource bound, with its reason.
 * `transactionHex`: lcp's bound on a signed transaction's hex digits, which the profile's transaction fits many times
 * over and which bounds what is decoded. `signatures`: lcp's bound on the signatures decoded, enough for an owner's
 * permission of five keys. `signatureBytes`: a secp256k1 signature `r ‖ s ‖ v`. `callData`: `transfer(address,uint256)`,
 * its selector and two 32-byte words. `feeLimit`: the network's largest `fee_limit` in sun. `maxTimeoutSeconds`: the
 * profile's, which keeps a signed `expiration` within the node's 24-hour cap. `rangeBlocks`: the node's own bound on a
 * range of `getblockbylimitnext` (java-tron at `4e8389f1`, `GetBlockByLimitNextServlet.java:18`). `searchBlocks`: lcp's
 * resource bound, the blocks one call of `tronStatus` reads of its search, two full ranges, so that each call's reads
 * are bounded; the next call takes the search's position. `blockAnswerBytes`: the bytes of the largest answer of one
 * block the network can give, which a reader's bound on an answer of one block admits (`TronReader`), since no HTTP
 * call of java-tron lists a block's transactions in parts, so that a block is read whole or not at all; derived from
 * java-tron at `GreatVoyage-v4.8.2.4` (`4e8389f1`). A block takes at most 2,001,000 bytes, the most a node takes from
 * a peer: `BLOCK_SIZE`, 2,000,000, and 1,000 (`common/src/main/java/org/tron/core/config/Parameter.java:76`,
 * `framework/src/main/java/org/tron/core/net/messagehandler/BlockMsgHandler.java:54`, `:65`). Its answer
 * (`framework/src/main/java/org/tron/core/services/http/Util.java:137-149`, `:252-303`) writes each field set, by
 * `JsonFormat` (`framework/src/main/java/org/tron/core/services/http/JsonFormat.java:152-190`, `:322-445`; unknown
 * fields are not written), as its name and its value: over every message a block reaches in
 * `protocol/src/main/protos/core/Tron.proto` and the contracts of `protocol/src/main/protos/core/contract/`, at most 19
 * characters for each byte the field takes, the most being `"consume_user_resource_percent":"127",` for two bytes, an
 * int64 written as a string; each byte of `raw_data` again as two hex digits in `raw_data_hex`; and, for each
 * transaction, at most 300 characters more (`txID`, the name of `raw_data_hex`, `contract_address`, and its one contract
 * written with its `type` even where that is the default; `framework/src/main/java/org/tron/core/db/Manager.java:1518`).
 * A transaction takes at least 67 bytes, a signature of at least 65 bytes with its tag and length
 * (`chainbase/src/main/java/org/tron/core/capsule/TransactionCapsule.java:244`, `:654`), or a shielded spend in its
 * place (`actuator/src/main/java/org/tron/core/actuator/ShieldedTransferActuator.java:370-373`), so those take under 4.5
 * characters a byte. Under 25.5 characters for each byte of a block, with the answer's own members (`blockID`, the
 * `block` of `getblockbylimitnext`): 26 for each of 2,001,000 bytes.
 */
export const TRON_BOUNDS = Object.freeze({
  transactionHex: 8192,
  signatures: 5,
  signatureBytes: 65,
  callData: 68,
  feeLimit: 15_000_000_000,
  maxTimeoutSeconds: 86_340,
  rangeBlocks: 100,
  searchBlocks: 200,
  blockAnswerBytes: 52_026_000,
} as const);
const MAX_TX_HEX = TRON_BOUNDS.transactionHex;
const MAX_SIGNATURES = TRON_BOUNDS.signatures;
const SIGNATURE_BYTES = TRON_BOUNDS.signatureBytes;
const CALL_DATA_BYTES = TRON_BOUNDS.callData;
const MAX_TIMEOUT_SECONDS = TRON_BOUNDS.maxTimeoutSeconds;
const MAX_FEE_LIMIT = BigInt(TRON_BOUNDS.feeLimit);
const INT64_LIMIT = 1n << 63n;
const UINT256_LIMIT = 1n << 256n;
const EXPIRY_SLOTS_MS = 6000n;
const NETWORK = /^tron:(0|[1-9][0-9]{0,15})$/;
const LOWER_HEX = /^(?:[0-9a-f]{2})*$/;
const BLOCK_ID = /^0x[0-9a-fA-F]{64}$/;
const BASE58_ADDRESS_CHARS = 34;
/** H's LCP string: `lcp:sha256:0x` and 64 hex digits. */
const MEMO_BYTES = 77;

const utf8 = new TextEncoder();
/** The memo's text: strict UTF-8, a leading byte-order mark kept, so a memo that begins with one holds no hash. */
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ── Protobuf: varints and length-delimited fields, for the fields named in TronRaw only.

type Field = { no: number; wire: 0; value: bigint } | { no: number; wire: 2; value: Uint8Array };

function pushVarint(out: number[], n: bigint): void {
  let v = n;
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80);
    v >>= 7n;
  }
  out.push(Number(v));
}

function pushBytes(out: number[], no: number, b: Uint8Array): void {
  if (b.length === 0) return;
  pushVarint(out, BigInt((no << 3) | 2));
  pushVarint(out, BigInt(b.length));
  for (let i = 0; i < b.length; i++) out.push(b[i]!);
}

function pushInt(out: number[], no: number, v: bigint): void {
  if (v === 0n) return;
  pushVarint(out, BigInt(no << 3));
  pushVarint(out, v);
}

function message(build: (out: number[]) => void): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  build(out);
  return Uint8Array.from(out);
}

/** The fields of one protobuf message, in the order written; null when the bytes are not well-formed. */
function fieldsOf(b: Uint8Array): Field[] | null {
  const fields: Field[] = [];
  let i = 0;
  const varint = (): bigint | null => {
    let v = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const c = b[i++];
      if (c === undefined) return null;
      v |= BigInt(c & 0x7f) << shift;
      if ((c & 0x80) === 0) return v < 1n << 64n ? v : null;
    }
    return null;
  };
  while (i < b.length) {
    const key = varint();
    if (key === null || key > 0xffffffffn) return null;
    const no = Number(key >> 3n);
    const wire = Number(key & 7n);
    if (no === 0) return null;
    if (wire === 0) {
      const v = varint();
      if (v === null) return null;
      fields.push({ no, wire: 0, value: v });
    } else if (wire === 2) {
      const len = varint();
      if (len === null || len > BigInt(b.length - i)) return null;
      fields.push({ no, wire: 2, value: b.subarray(i, i + Number(len)) });
      i += Number(len);
    } else {
      return null;
    }
  }
  return fields;
}

/**
 * `Transaction.raw` as java-tron serialises it: fields in ascending order, default values omitted. Throws TypeError
 * when `r` is not an object, a bytes field is not a `Uint8Array`, or `expiration`, `timestamp` or `feeLimit` is not a
 * bigint from 0 below 2^63, the values `decodeTronTx` reads back.
 */
export function encodeTronRaw(r: TronRaw): Uint8Array<ArrayBuffer> {
  if (!isTronRaw(r)) throw new TypeError("not a TronRaw");
  const trigger = message((o) => {
    pushBytes(o, 1, r.owner);
    pushBytes(o, 2, r.contractAddress);
    pushBytes(o, 4, r.callData);
  });
  const any = message((o) => {
    pushBytes(o, 1, utf8.encode(TRIGGER_URL));
    pushBytes(o, 2, trigger);
  });
  const contract = message((o) => {
    pushInt(o, 1, BigInt(TRIGGER_SMART_CONTRACT));
    pushBytes(o, 2, any);
  });
  return message((o) => {
    pushBytes(o, 1, r.refBlockBytes);
    pushBytes(o, 4, r.refBlockHash);
    pushInt(o, 8, r.expiration);
    pushBytes(o, 10, r.data);
    pushBytes(o, 11, contract);
    pushInt(o, 14, r.timestamp);
    pushInt(o, 18, r.feeLimit);
  });
}

const RAW_BYTES = ["refBlockBytes", "refBlockHash", "data", "owner", "contractAddress", "callData"] as const;
const RAW_INTS = ["expiration", "timestamp", "feeLimit"] as const;

function isTronRaw(r: unknown): r is TronRaw {
  if (!isObject(r)) return false;
  const int64 = (v: unknown) => typeof v === "bigint" && v >= 0n && v < INT64_LIMIT;
  return RAW_BYTES.every((k) => r[k] instanceof Uint8Array) && RAW_INTS.every((k) => int64(r[k]));
}

function encodeTransaction(rawBytes: Uint8Array, signatures: readonly Uint8Array[]): Uint8Array {
  return message((o) => {
    pushBytes(o, 1, rawBytes);
    for (const s of signatures) pushBytes(o, 2, s);
  });
}

/**
 * Decodes a signed `Transaction` from lowercase hex: `raw_data` with exactly one `TriggerSmartContract` and only the
 * fields TronRaw names, and 1 to 5 signatures of 65 bytes. The raw bytes must be exactly what `encodeTronRaw` writes
 * for the fields read.
 */
export function decodeTronTx(
  hex: string,
): { raw: TronRaw<ArrayBuffer>; rawBytes: Uint8Array<ArrayBuffer>; signatures: Uint8Array<ArrayBuffer>[] } | Refusal {
  if (typeof hex !== "string") return refusal("tron/tx-malformed");
  if (hex.length > MAX_TX_HEX) return refusal("tron/tx-too-large");
  if (hex.length === 0 || !LOWER_HEX.test(hex)) return refusal("tron/tx-malformed");
  const outer = fieldsOf(bytesOfHexDigits(hex)!);
  if (outer === null) return refusal("tron/tx-malformed");
  let rawBytes: Uint8Array | undefined;
  const signatures: Uint8Array[] = [];
  for (const f of outer) {
    if (f.no === 1 && f.wire === 2 && rawBytes === undefined) rawBytes = f.value;
    else if (f.no === 2 && f.wire === 2) signatures.push(f.value);
    else return refusal("tron/tx-malformed");
  }
  if (rawBytes === undefined) return refusal("tron/tx-malformed");
  if (signatures.length < 1 || signatures.length > MAX_SIGNATURES) return refusal("tron/signature-malformed");
  if (signatures.some((s) => s.length !== SIGNATURE_BYTES)) return refusal("tron/signature-malformed");
  const raw = decodeRaw(rawBytes);
  if (isRefusal(raw)) return raw;
  return { raw, rawBytes: Uint8Array.from(rawBytes), signatures: signatures.map((s) => Uint8Array.from(s)) };
}

function decodeRaw(rawBytes: Uint8Array): TronRaw<ArrayBuffer> | Refusal {
  const fields = fieldsOf(rawBytes);
  if (fields === null) return refusal("tron/tx-malformed");
  const raw: TronRaw<ArrayBuffer> = {
    refBlockBytes: new Uint8Array(0),
    refBlockHash: new Uint8Array(0),
    expiration: 0n,
    data: new Uint8Array(0),
    owner: new Uint8Array(0),
    contractAddress: new Uint8Array(0),
    callData: new Uint8Array(0),
    timestamp: 0n,
    feeLimit: 0n,
  };
  const contracts: Uint8Array[] = [];
  for (const f of fields) {
    if (f.wire === 2 && f.no === 1) raw.refBlockBytes = Uint8Array.from(f.value);
    else if (f.wire === 2 && f.no === 4) raw.refBlockHash = Uint8Array.from(f.value);
    else if (f.wire === 2 && f.no === 10) raw.data = Uint8Array.from(f.value);
    else if (f.wire === 2 && f.no === 11) contracts.push(f.value);
    else if (f.wire === 0 && (f.no === 8 || f.no === 14 || f.no === 18)) {
      if (f.value >= INT64_LIMIT) return refusal("tron/tx-malformed");
      if (f.no === 8) raw.expiration = f.value;
      else if (f.no === 14) raw.timestamp = f.value;
      else raw.feeLimit = f.value;
    } else return refusal("tron/tx-malformed");
  }
  if (contracts.length !== 1) return refusal("tron/contracts");

  const contract = fieldsOf(contracts[0]!);
  if (contract === null) return refusal("tron/tx-malformed");
  let type = 0n;
  let any: Uint8Array | undefined;
  for (const f of contract) {
    if (f.no === 1 && f.wire === 0) type = f.value;
    else if (f.no === 2 && f.wire === 2) any = f.value;
    else return refusal("tron/tx-malformed");
  }
  if (type !== BigInt(TRIGGER_SMART_CONTRACT) || any === undefined) return refusal("tron/not-trigger");
  const anyFields = fieldsOf(any);
  if (anyFields === null) return refusal("tron/tx-malformed");
  let url: Uint8Array | undefined;
  let value: Uint8Array | undefined;
  for (const f of anyFields) {
    if (f.no === 1 && f.wire === 2) url = f.value;
    else if (f.no === 2 && f.wire === 2) value = f.value;
    else return refusal("tron/tx-malformed");
  }
  if (url === undefined || !sameBytes(url, utf8.encode(TRIGGER_URL))) return refusal("tron/not-trigger");
  const trigger = fieldsOf(value ?? new Uint8Array(0));
  if (trigger === null) return refusal("tron/tx-malformed");
  for (const f of trigger) {
    if (f.no === 1 && f.wire === 2) raw.owner = Uint8Array.from(f.value);
    else if (f.no === 2 && f.wire === 2) raw.contractAddress = Uint8Array.from(f.value);
    else if (f.no === 4 && f.wire === 2) raw.callData = Uint8Array.from(f.value);
    else return refusal("tron/tx-malformed");
  }
  if (!sameBytes(encodeTronRaw(raw), rawBytes)) return refusal("tron/raw-not-canonical");
  return raw;
}

// ── Addresses.

/** Decodes a base58check address to its 21 bytes, which begin 0x41. The checksum is SHA-256 twice. */
export async function tronAddress(address: string): Promise<Uint8Array<ArrayBuffer> | Refusal> {
  return addressBytes(address) ?? refusal("tron/address-malformed");
}

const BASE58CHECK = createBase58check(sha256);

/**
 * The 21 bytes of a base58check string of 34 characters whose first byte is 0x41 and whose last four bytes are the
 * first four of SHA-256 twice over the 21, or null.
 */
function addressBytes(address: unknown): Uint8Array<ArrayBuffer> | null {
  if (typeof address !== "string" || address.length !== BASE58_ADDRESS_CHARS) return null;
  let b: Uint8Array;
  try {
    b = BASE58CHECK.decode(address);
  } catch {
    return null;
  }
  return b.length === 21 && b[0] === 0x41 ? Uint8Array.from(b) : null;
}

// ── The carrier.

/**
 * The hash in the memo of a transaction whose one contract calls `transfer`, and the transaction id. A `tx` that is not
 * `decodeTronTx`'s `{ raw, rawBytes }` is `tron/tx-malformed`.
 */
export async function tronCarrier(tx: { raw: TronRaw; rawBytes: Uint8Array }): Promise<{ h: AtrHash; txid: Hex } | Refusal> {
  if (!isObject(tx) || !isTronRaw(tx.raw) || !(tx.rawBytes instanceof Uint8Array)) return refusal("tron/tx-malformed");
  const call = tx.raw.callData;
  if (call.length !== CALL_DATA_BYTES || hexDigits(call.subarray(0, 4)) !== TRANSFER_SELECTOR) {
    return refusal("tron/not-transfer");
  }
  const h = memoHash(tx.raw.data);
  if (h === null) return refusal("tron/memo-not-lcp");
  return { h, txid: await hash(tx.rawBytes) };
}

/**
 * Reads the `raw_data` a `tron-txid` request carries, as `decodeTronTx` reads a signed transaction's and `tronCarrier`
 * reads its call and memo, with their codes, and gives `txid`, its SHA-256, which is the request's `txid` when the bytes
 * are its `rawBytes`. `raw` is every field the bytes hold, which are all the fields `decodeTronTx` admits: the reference
 * block's bytes and hash, `expiration` and `timestamp` in milliseconds, the memo `data`, `fee_limit` in sun, and the one
 * contract, a `TriggerSmartContract` with no call value from `owner` to `contractAddress` whose call data is
 * `transfer(address,uint256)`. Read from them: `payer`, the owner, and `asset`, the contract, in base58check; `payTo`,
 * the transfer's recipient, its address word's last 20 bytes under 0x41, in base58check; `amount`, the transfer's
 * value, in decimal; and `h`, the hash the memo carries. Bytes longer than the longest transaction `decodeTronTx` reads,
 * 4,096 bytes, are `tron/tx-too-large`, and a value that is not a `Uint8Array` `tron/tx-malformed`.
 */
export async function tronRequest(rawBytes: Uint8Array): Promise<{
  txid: Uint8Array<ArrayBuffer>;
  raw: TronRaw<ArrayBuffer>;
  payer: string;
  asset: string;
  payTo: string;
  amount: string;
  h: AtrHash;
} | Refusal> {
  if (!(rawBytes instanceof Uint8Array)) return refusal("tron/tx-malformed");
  if (rawBytes.length > MAX_TX_HEX / 2) return refusal("tron/tx-too-large");
  const raw = decodeRaw(rawBytes);
  if (isRefusal(raw)) return raw;
  const c = await tronCarrier({ raw, rawBytes });
  if (isRefusal(c)) return c;
  const call = raw.callData;
  return {
    txid: bytesOfHexDigits(c.txid.slice(2))!,
    raw,
    payer: BASE58CHECK.encode(raw.owner),
    asset: BASE58CHECK.encode(raw.contractAddress),
    payTo: BASE58CHECK.encode(Uint8Array.of(0x41, ...call.subarray(16, 36))),
    amount: BigInt(`0x${hexDigits(call.subarray(36))}`).toString(),
    h: c.h,
  };
}

/** Whether `data` is an LCP string of `h`, as `memoHash` reads one: `lcp:sha256:0x` and its hex digits in either case. */
function carries(data: Uint8Array, h: AtrHash): boolean {
  const m = memoHash(data);
  return m !== null && hashEquals(m, h);
}

function memoHash(data: Uint8Array): AtrHash | null {
  let text: string;
  try {
    text = strictUtf8.decode(data);
  } catch {
    return null;
  }
  return fromLcpString(text);
}

// ── Settlement.

/** A read that established nothing. */
class Stop {
  constructor(readonly reason: UnreadableReason) {}
}

async function call<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw new Stop(isObject(e) && e["kind"] === "too-large" ? "too-large" : "transport");
  }
}

const LEDGER = ledgerOf<bigint, TronMark>(TRON[ID].coverage, MARKS, bigintOrder);
const markOf = (level: TronLevel): TronMark => (level === "solid" ? "solidified" : "head");

/**
 * Answers the read of the act the query asks about as the profile `read-status` gives it, by the pairing's profile,
 * rule 8. The single-use value is the transaction id, the SHA-256 of the `raw_data` the owner signed, which the
 * reference holds whole as the payment presented. The read takes the latest solidified block first, then the
 * transaction by id at the solidified level and at the head, each lookup naming its own node's latest block time.
 * Found, the transaction consumed the id: it is the payer's act where its owner is the reference's payer and not the
 * option's payee, it succeeded where its receipt's result is `SUCCESS` and the answer does not mark it `FAILED`
 * (`TronInfo`), and what it moved is each `Transfer` log of its receipt whose sender is the owner, named by the id and
 * the log's place among the receipt's logs, or, where the receipt holds no `Transfer` log and its signed call is a
 * transfer of zero, that call's transfer of zero to its `to`; on the act `payment` it is the payment only where one of
 * those names `payTo`. Its owner is the answer's signer, and its `Permission_id` the answer's authority. Absent from
 * both lookups, each lookup's node at or past the solidified head's time, the id is counted unconsumed, by those
 * lookups and the search for H alone: a lookup by id is no read of the id's state, a node that does not hold the
 * transaction answering it as one that never landed, and the search proves no absence, so the read never answers
 * `instrument-live`: before the lapse, two slots past `expiration`, it answers `pending`, `absence-unproven` where the
 * search was read whole, and `search-incomplete` where it was not. At every call that searches, the read takes the
 * block at the position at issue the reference states, at the solidified level: one whose `blockID` is not the one the
 * reference states proves nothing from the position, the read still looks for the act, by the lookups and the search,
 * and unless it finds it answers `unreadable`, `position-mismatch`, whatever failed beside it. A
 * lookup that finds nothing and names its node's latest block below the solidified head's time is a node shown behind,
 * and `{}` for the block at the position at issue is a block the node does not hold, whatever its latest block: either
 * ends the read where the call begins, `history-gap`, keeping what the lookups found. A lookup that names no time shows
 * nothing of where its node stands and reads no value at its level: at the solidified level the id is unread, so the
 * read answers no `failed`, the search runs, and read whole with nothing found the answer is `pending`, `not-found`; at
 * the head alone, the id is unread there. The search for H runs wherever an act of the payer under another id could
 * change the answer (the profile `read-status`, rules 7, 15 and 16): wherever neither lookup finds the id, before the
 * lapse as after it, and wherever the transaction found under it is not the act asked about at the finality asked for,
 * the presented payment, which the one order settles on before any act under another id, a transaction at or before the
 * position at issue among them. A position at issue above the solidified head read first, the node's final head, is a
 * range the node has not reached: the read makes no search from it and needs no history there, and answers `pending`,
 * `search-incomplete`, with range left and the search position given as it was given, a transaction the lookups found
 * standing. Where the reference states no position, the read has no start for a search: it makes none, the lookups by
 * id being its read, read whole, but the one a search position given resumes, and where it would state an absence,
 * `not-found` among them, it answers `pending`, `absence-unproven` (read-status rule 18). The search fixes no end: at
 * every call it reads on to the heads the node then serves. The head the read reaches is the solidified
 * head read first, or the full node's head where the search read to it, which a `failed` answer states as `through`. It
 * reads every block after the position at issue, or after the search position an earlier answer returned, up to the
 * solidified head read first through `/walletsolidity`, then on to the full node's head under `/wallet`, at most
 * `TRON_BOUNDS.rangeBlocks` a call and `TRON_BOUNDS.searchBlocks` a read, each block linked to the one before it by its
 * `parentHash`, so that each call reads only the blocks after the position the last one reached; a range of more than
 * one block the node answers over the reader's byte bound, or not in time, is asked again at half its width, the
 * narrower width kept for the read's later ranges and carried by the search position as `span`, from which the next
 * call's first range asks twice it. A block a range leaves out is read alone by `getblockbynum`, unless the head the
 * node names for that range is below it: a node that names none is no node shown behind. A range whose answer gives, at
 * a block's place, a block above it, as java-tron answers for a range that starts below the lowest block a pruned node
 * holds, shows the node holds no block from that one up to it (`TronReader`), `history-gap`. A search that rests on a
 * solidified head the read could not read ends where the call began, by that read's reason. Each transaction whose
 * `data`, field 10 of its `raw_data`, is H's LCP string, its hex digits in either case as `bound` reads it, is read by
 * its id: one of the form whose owner is the payer and that meets the act's tests is the act asked about; any other is
 * named as a foreign item where a reason holds, its success read as java-tron defines it (`TronInfo`): one that runs
 * contract code where its receipt's result is `SUCCESS`, and one that runs none, a TRX or TRC-10 transfer among them,
 * for which java-tron gives no receipt result, by being in a block, either only where the answer does not mark it
 * `FAILED`. A transaction that is no protobuf message is named as an item the search could not decode, and the search
 * reads on past it, its position carrying it. Until a run shows that a block's answer lists every transaction of its
 * block, a search read whole proves no absence, so where the read would answer any `failed`, `before-position` among
 * them, it answers `pending`, `absence-unproven`. A link that fails above the solidified head, a fork, holds the search
 * at the last block linked at or below it; one at or below it ends the search, `history-gap`. A ref, a reader or a
 * query that is not one, a ref whose position is not a block number and its `blockID` as `reference` writes them, a ref
 * whose `raw` does not hash to its `txid`, is not the form's or is not owned by its `payer`, or a search position that
 * is not a `TronCursor`, is unreadable `unparseable`, with nothing read; a reader for another network `chain-mismatch`;
 * a read that rejects `transport`, one block over the reader's byte bound `too-large`, an answer out of the reader's
 * documented shape `unparseable`, and absence where the node does not hold the history, or is shown behind it,
 * `history-gap`. In the search, such a read, and an answer that shows the node does not hold what the read asked,
 * `history-gap`: `{}` for a block, a block a range leaves out from a node that names its head below it, a range that
 * gives a block above the one asked at its place, a part whose head the node names below the last block linked, and a
 * lookup that does not return a transaction a block lists, keeps what was read and holds the search at the last block
 * linked before it, from which the next call reads it again, and, where that read is of a transaction of a block at or
 * below the solidified head, at the transactions of that block read before it, which the next call passes over; it is
 * unreadable by its reason only where that is the position the search started from and what was read does not answer
 * the act found, `settled` or `below-mark` (the profile `x402/exact/tron/lcp-trc20-memo`).
 */
export async function tronStatus(ref: TronRef, reader: TronReader, query: TronQuery): Promise<TronStatus> {
  if (!isQuery(query, MARKS)) return UNPARSEABLE;
  const facts = await readTron(ref, reader, query).catch((e: unknown) => {
    if (e instanceof Stop) return e;
    throw e;
  });
  if (facts instanceof Stop) return { state: "unreadable", reason: facts.reason, foreign: [] };
  return decide(facts, fromReference(query, ref.position?.number), LEDGER);
}

/** The presented transaction the reference holds, decoded: its form, its id and the hash its LCP string carries. */
interface Presented {
  raw: TronRaw;
  txid: Hex;
  h: AtrHash;
}

/** The reference's presented transaction, or null where the ref is not one `reference` writes. */
async function presentedOf(ref: TronRef): Promise<Presented | null> {
  const txid = normalHash(ref.txid);
  const asset: unknown = ref.asset;
  if (typeof ref.network !== "string" || txid === null || typeof asset !== "string" || !/^41[0-9a-f]{40}$/.test(bare(asset))) return null;
  if (typeof ref.raw !== "string" || ref.raw.length === 0 || ref.raw.length > MAX_TX_HEX || !LOWER_HEX.test(ref.raw)) return null;
  if (typeof ref.expiration !== "string" || !/^[0-9]{1,19}$/.test(ref.expiration)) return null;
  const payer = addressBytes(ref.payer);
  if (payer === null || addressBytes(ref.payee) === null) return null;
  if (ref.position !== undefined && !isAtIssue(ref.position, ref.network)) return null;
  const bytes = bytesOfHexDigits(ref.raw)!;
  const raw = decodeRaw(bytes);
  if (isRefusal(raw) || !sameBytes(raw.owner, payer)) return null;
  const carrier = await tronCarrier({ raw, rawBytes: bytes });
  if (isRefusal(carrier) || carrier.txid !== txid) return null;
  return { raw, txid, h: carrier.h };
}

/** Whether a search position's `undecoded`, where it gives one, is a list of transaction ids, as `decide` writes it. */
function carriesUndecoded(c: Record<string, unknown>): boolean {
  const u = c["undecoded"];
  return u === undefined || (Array.isArray(u) && u.every((t) => typeof t === "string" && t !== ""));
}

/** The search's position, or null where it is not a `TronCursor`. */
function cursorOf(c: unknown): TronCursor | null {
  if (!isObject(c) || typeof c["number"] !== "bigint" || c["number"] < 0n || typeof c["blockId"] !== "string") return null;
  if (!carriesUndecoded(c)) return null;
  const id = normalHash(c["blockId"]);
  const skip = c["skip"];
  if (skip !== undefined && (!Number.isSafeInteger(skip) || (skip as number) < 0)) return null;
  const span = c["span"];
  if (span !== undefined && (!Number.isSafeInteger(span) || (span as number) < 1)) return null;
  if (id === null) return null;
  return {
    number: c["number"],
    blockId: id,
    ...(skip === undefined || skip === 0 ? {} : { skip: skip as number }),
    ...(span === undefined ? {} : { span: span as number }),
  };
}

/**
 * What the read observed: the profile `read-status`'s facts, from the lookups by id and, wherever the transaction found
 * under the id does not decide the answer, the search, with `ended`, the reason of a read that ended the search at the
 * position the call began from, where one did.
 */
async function readTron(ref: TronRef, reader: TronReader, query: TronQuery): Promise<Facts<bigint, TronMark, TronCursor>> {
  if (!isObject(ref) || !isObject(reader) || typeof reader.network !== "string") throw new Stop("unparseable");
  const p = await presentedOf(ref);
  const resume = query.search === undefined ? undefined : cursorOf(query.search);
  if (p === null || resume === null) throw new Stop("unparseable");
  if (reader.network !== ref.network) throw new Stop("chain-mismatch");
  // The position at issue the reference states, the one its option states as issued (the profile `read-status`, rule
  // 4): the search's start and the cut of rule 16, and nothing the caller writes into its query.
  const after = ref.position?.number;
  const payTo = addressBytes(ref.payee)!;
  // The lapse is the signed `expiration`, read from the presented raw data, not from a member beside it.
  const expiration = p.raw.expiration;
  // The solidified head is read first; a transaction the lookups find is answered whether or not that read succeeded.
  const solidRead = await nowOf(reader, "solid").catch((e: unknown) => {
    if (e instanceof Stop) return e;
    throw e;
  });
  const others = otherIds(query);

  const looked = await lookUp(reader, p.txid).catch((e: unknown) => {
    if (e instanceof Stop) return e;
    throw e;
  });
  // A lookup that fails found nothing; with the solidified head unread too, nothing of the range is known.
  if (looked instanceof Stop && solidRead instanceof Stop) throw looked;
  const found = looked instanceof Stop ? undefined : looked.found;
  if (solidRead instanceof Stop && (found === undefined || found.level === "solid")) {
    // Absence, and a failed result's search, rest on the solidified head read first.
    const s = found === undefined ? undefined : seenOf(p.txid, formOf(p.raw), found.info, "solidified", ref, payTo, others, true);
    const settles = s !== undefined && s.result === "succeeded" && s.party === "payer" && (query.act === "agreement" || s.account === "payee");
    if (!settles) throw solidRead;
  }
  const solid = solidRead instanceof Stop ? { number: -1n, blockId: p.txid, timestamp: 0n } : solidRead;
  // The position at issue (the profile `read-status`, rules 4 and 18). One above the solidified head read first, the
  // node's final head, is a range the node has not reached: no search is made from it, and the answer is `pending`,
  // `search-incomplete`, with range left, a transaction the lookups found standing. Where the reference states none,
  // the read has no start for a search, whether or not the caller gives a search position: it makes the search that
  // position resumes, or with none makes no search, the lookups by id being its read, read whole; and the absence of
  // an act it would otherwise state is unproven.
  let start: Facts<bigint, TronMark, TronCursor>["start"] =
    after === undefined ? "none" : !(solidRead instanceof Stop) && after > solid.number ? "above-head" : undefined;

  const seen: Seen<bigint, TronMark>[] = [];
  let value: Facts<bigint, TronMark, TronCursor>["value"];
  // The search runs wherever an act of the payer carrying H could have landed under another id and changed the answer
  // (the profile `read-status`, rules 7 and 15): wherever the id is not found, its validity passed or not, and wherever
  // the transaction found under it decides nothing on its own.
  let needsSearch = true;
  /** The reason of a read that ended the search at the position the call began from, where one did. */
  let ended: UnreadableReason | undefined;
  if (found !== undefined) {
    const s = seenOf(p.txid, formOf(p.raw), found.info, markOf(found.level), ref, payTo, others, true);
    seen.push(s);
    value = { consumed: found.level === "solid", lapsed: false, mark: "solidified", head: { consumed: true } };
    const settles = s.result === "succeeded" && s.party === "payer" && s.given !== true && (query.act === "agreement" || s.account === "payee");
    // The transaction found under the id decides the answer whatever the search would find only where it is the act asked
    // about at the finality asked for, whose id is the presented one's, `presented` `yes`, which rule 15's one order
    // settles on before any act under another id, each `presented` `no`. Found at the head and asked at `solidified`, it
    // is below the mark, and an act under another id solidified would settle the read: the search runs. So does one that
    // is not the act, at or before the position at issue among them: an act under another id the search finds decides
    // first (rule 16).
    needsSearch = !(settles && (found.level === "solid" || query.finality === "head"));
  } else if (looked instanceof Stop) {
    // A lookup that fails ends the read where the call begins, by its reason (the profile `read-status`, rule 19).
    ended = looked.reason;
  } else if (Object.values(looked.readTo).some((t) => t !== null && t < solid.timestamp)) {
    // A lookup whose node names its latest block at its level below the solidified head read first: the node's own
    // answer places it behind the head the lookup was asked to cover, so it does not hold what the read asked. That
    // ends the read where the call begins, `history-gap` (the profile `read-status`, rule 19); nothing was found.
    ended = "history-gap";
  } else if (looked.readTo.solid !== null) {
    // Neither lookup found the id: unconsumed at the final mark, read by a lookup naming a time at or past the
    // solidified head; at the head too only where that lookup names one: a lookup naming no time reads no value at its
    // level, and never `instrument-live`. The lookup by id is no read of the id's state: a node that does not hold the
    // transaction answers it as one that never landed, so the id is counted unconsumed only by that lookup and the
    // search for H, which proves no absence (`fromSearch`), and `decide` never answers `instrument-live` on it:
    // `absence-unproven` where the search was read whole, `search-incomplete` where it was not (the profile
    // `read-status`, rules 22 and 25).
    value = {
      consumed: false,
      lapsed: solid.timestamp >= expiration + EXPIRY_SLOTS_MS,
      mark: "solidified",
      ...(looked.readTo.head === null ? {} : { head: { consumed: false } }),
      fromSearch: true,
    };
  }
  // Otherwise the lookup at the solidified level names no time: it shows nothing of where its node stands, so it is no
  // node shown behind, and reads no value (the profile `read-status`, rules 19 and 25). With the value unread at the
  // final mark, no `failed` is answered (rule 23); the search still runs, and an act it finds settles the read.

  const searches = needsSearch && start !== "above-head" && (after !== undefined || resume !== undefined);
  // With no position and no search position, the lookups by id are the read, read whole; above the solidified head, the
  // range is left whole, and a search position given is given back as it is.
  let search: Facts<bigint, TronMark, TronCursor>["search"] = {
    whole: start === "none" && !searches,
    ...(start === "above-head" && query.search !== undefined ? { at: query.search } : {}),
  };
  let undecoded: Undecoded[] = [];
  // The head the read reached: the solidified head read first, or the full node's head where the search read to it.
  let through: bigint | undefined = solidRead instanceof Stop ? undefined : solid.number;
  // The search rests on the solidified head read first: where that read failed, the search ends where the call began, by
  // its reason, and `decide` answers `unreadable` unless the transaction found decides (the profile `read-status`, rule
  // 19). Only a transaction found at the head alone reaches this with that read failed.
  if (searches && solidRead instanceof Stop) ended = solidRead.reason;
  else if (searches) {
    let from = resume;
    if (after !== undefined) {
      // The block at the position at issue, read at every call that searches, one resumed from a search position among
      // them, and after a lookup that failed: it shows the history the search reads, and its `blockID` holds the
      // position to the chain (the profile `read-status`, rules 4 and 18). A read of it that fails, and the node's `{}`,
      // a block it does not hold, whatever its latest block, end the search where the call began, keeping what the
      // lookups found (rule 19). One of another `blockID` than the position states proves nothing from it, and the read
      // still looks for the act: the search runs, from the block the node holds there.
      const at = await blockAt(reader, after, "solid").catch((e: unknown) => {
        if (e instanceof Stop) return e;
        throw e;
      });
      if (at instanceof Stop) ended ??= at.reason;
      else if (at === "gap") ended ??= "history-gap";
      else {
        if (bare(at.blockId) !== ref.position!.hash) start = "mismatch";
        from ??= { number: after, blockId: at.blockId };
      }
    }
    if (ended === undefined && from !== undefined) {
      const r = await searchH(reader, p, ref, payTo, others, solid, from, found !== undefined);
      seen.push(...r.seen);
      if (r.found !== undefined) {
        // The transaction asked about, which the lookups did not return: answered as found.
        seen.unshift(r.found.seen);
        value = { consumed: r.found.level === "solid", lapsed: false, mark: "solidified", head: { consumed: true } };
      }
      undecoded = r.undecoded;
      // Read to its end, the search is whole; it proves no absence (the profile `read-status`, rule 25), its
      // completeness resting on a fact the profile states as not yet shown, that a block's answer lists every
      // transaction of its block, so it never sets `proven`, and where it would answer any `failed`,
      // `before-position` among them, the answer is `pending`, `absence-unproven`.
      search = { whole: r.complete, ...(r.at === undefined ? {} : { at: r.at }) };
      ended = r.ended;
      if (r.through !== undefined) through = r.through;
    }
  }
  return {
    seen,
    ...(value === undefined ? {} : { value }),
    search,
    // The search from a position at issue reads that block before it, or ends there: the history it reads is shown.
    history: after !== undefined,
    ...(through === undefined ? {} : { through }),
    ...(start === undefined ? {} : { start }),
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(ended === undefined ? {} : { ended }),
  };
}

/** What the lookups by the presented id found: its transaction, at the first level that holds it, and the time each that found nothing names. */
interface LookedUp {
  found?: { info: TronInfo; level: TronLevel };
  /** The time each lookup that found nothing names, its node's latest block at its level, or null where it names none. */
  readTo: Partial<Record<TronLevel, bigint | null>>;
}

/** The lookups by the presented id, at the solidified level and then at the head. */
async function lookUp(reader: TronReader, txid: Hex): Promise<LookedUp> {
  const readTo: LookedUp["readTo"] = {};
  for (const level of ["solid", "head"] as const) {
    const info: unknown = await call(() => reader.info(txid, level));
    const named = notFoundPoint(info, "timestamp");
    if (named !== undefined) {
      readTo[level] = named;
      continue;
    }
    // The presented transaction is the form's, whose one contract, a `TriggerSmartContract`, runs contract code.
    if (!isInfo(info, true)) throw new Stop("unparseable");
    return { found: { info, level }, readTo };
  }
  return { readTo };
}

/** The ids of the other acts the caller gave under the same H, by their reference or their transaction, normalised. */
function otherIds(query: TronQuery): Set<string> {
  const ids = new Set<string>();
  for (const o of query.others ?? []) {
    const id = "ref" in o && isObject(o.ref) ? normalHash(o.ref.txid) : "transaction" in o ? normalHash(o.transaction) : null;
    if (id !== null) ids.add(id);
  }
  return ids;
}

/** A node's latest block at a level; `unparseable` where its answer is not one. */
async function nowOf(reader: TronReader, level: TronLevel): Promise<TronNow> {
  const now: unknown = await call(() => reader.now(level));
  if (!isObject(now) || typeof now["number"] !== "bigint" || typeof now["timestamp"] !== "bigint") throw new Stop("unparseable");
  const blockId = normalHash(now["blockId"]);
  if (blockId === null) throw new Stop("unparseable");
  return { number: now["number"], blockId, timestamp: now["timestamp"] };
}

/** A block of a node's answer, or null where it is not one. */
function blockOf(b: unknown): TronBlock | null {
  if (!isObject(b) || typeof b["number"] !== "bigint" || !Array.isArray(b["transactions"])) return null;
  const blockId = normalHash(b["blockId"]);
  const parentHash = normalHash(b["parentHash"]);
  if (blockId === null || parentHash === null) return null;
  const transactions = b["transactions"] as unknown[];
  if (!transactions.every((t) => typeof t === "string")) return null;
  return { blockId, number: b["number"], parentHash, transactions: transactions as string[] };
}

/**
 * The block at `num` by `getblockbynum`: the block, or `gap` where the node answered `{}`, java-tron's answer for a block
 * it does not hold at the level it reads, whether its latest block is below `num` or at or past it (java-tron at
 * `4e8389f1`, `framework/src/main/java/org/tron/core/services/http/GetBlockByNumServlet.java:47-55`,
 * `framework/src/main/java/org/tron/core/Wallet.java:713-720`).
 */
async function blockAt(reader: TronReader, num: bigint, level: TronLevel): Promise<TronBlock | "gap"> {
  const a: unknown = await call(() => reader.block(num, level));
  if (!isObject(a) || !("block" in a)) throw new Stop("unparseable");
  if (a["block"] === null) return "gap";
  const b = blockOf(a["block"]);
  if (b === null || b.number !== num) throw new Stop("unparseable");
  return b;
}

/**
 * The blocks from `start` up to `end`, not including it: read by one `getblockbylimitnext`, and a block missing from
 * its answer read alone by `getblockbynum`, unless the head the node names is below it. Gives the blocks read, in
 * order, up to the first that could not be read, and why it could not: `refused` where the node answered a range of
 * more than one block over the reader's byte bound, or not in time (`refusedAs`), which the search asks again at half
 * its width; `lags` (the head the node names is below it, the node's own statement that it is behind), `gap` (read
 * alone, the node answered `{}`, java-tron's answer for a block it does not hold at that level, whatever head it named
 * or where it named none; or the range answered, at the block's place, a block above it, java-tron's answer where its
 * store holds no block from that one up to the one it gives), `unparsed` (an answer or a block of no documented shape,
 * a block below the one asked at its place and a head that is neither a number nor null among them), or the node's
 * rejection, a range refused at one block among them, as the `Stop` it reads as.
 * `answered` where the node answered the range in its documented shape, at the width asked.
 */
async function rangeOf(
  reader: TronReader,
  start: bigint,
  end: bigint,
  level: TronLevel,
): Promise<{ blocks: TronBlock[]; stop?: "refused" | "lags" | "gap" | "unparsed" | Stop; answered?: true }> {
  let a: unknown;
  try {
    a = await reader.blocks(start, end, level);
  } catch (e) {
    if (end - start > 1n && refusedAs(e)) return { blocks: [], stop: "refused" };
    return { blocks: [], stop: new Stop(rejectedAs(e)) };
  }
  if (!isObject(a) || !Array.isArray(a["blocks"])) return { blocks: [], stop: "unparsed" };
  const listed = a["blocks"] as unknown[];
  const head = a["head"];
  const out: TronBlock[] = [];
  for (let n = start, i = 0; n < end; n++, i++) {
    const raw = listed[i];
    if (raw === undefined) {
      // A block missing from the range's answer. A head the node names below it shows the node behind it; one at or
      // past it, and none, show nothing of whether the node holds it, so it is read alone, and the node's answer to
      // that read decides (the profile `read-status`, rule 19).
      if (typeof head === "bigint") {
        if (head < n) return { blocks: out, stop: "lags", answered: true };
      } else if (head !== null) return { blocks: out, stop: "unparsed" };
      const one = await blockAt(reader, n, level).catch((e: unknown) => {
        if (e instanceof Stop) return e.reason === "unparseable" ? ("unparsed" as const) : e;
        throw e;
      });
      if (one instanceof Stop || typeof one === "string") return { blocks: out, stop: one, answered: true };
      out.push(one);
      continue;
    }
    const b = blockOf(raw);
    if (b === null) return { blocks: out, stop: "unparsed" };
    // A block above the one asked at its place: java-tron answers the first blocks its block store holds at or above
    // `start`, in the order of their keys, which begin with the block's number, so the node holds no block from `n` up
    // to it, as a node pruned below the range does (`blocks`, `TronReader`). It does not hold what the read asked:
    // `history-gap`, never a block of another number taken as the one asked. A block below the one asked is out of the
    // documented shape.
    if (b.number > n) return { blocks: out, stop: "gap", answered: true };
    if (b.number < n) return { blocks: out, stop: "unparsed" };
    out.push(b);
  }
  return { blocks: out, answered: true };
}

/**
 * What the search found: the acts and foreign items it read, the items it could not decode, and where it stands; and,
 * where a read ended it at the position it started from, the reason that read gives.
 */
interface Searched {
  seen: Seen<bigint, TronMark>[];
  found?: { seen: Seen<bigint, TronMark>; level: TronLevel };
  undecoded: Undecoded[];
  complete: boolean;
  at?: TronCursor;
  ended?: UnreadableReason;
  /** The latest head of the levels the search read to: the full node's head once it was read, else the solidified head. */
  through?: bigint;
}

/** Why a read ended the search: a rejection by its kind, as `call` reads it. */
function rejectedAs(e: unknown): UnreadableReason {
  return isObject(e) && e["kind"] === "too-large" ? "too-large" : "transport";
}

/**
 * Whether a rejected range is one the node will not answer at its width: of kind `too-large`, over the reader's byte
 * bound, or `timeout`, not answered in the reader's time, since `getblockbylimitnext` answers each block whole, every
 * transaction in it, and a node reads and writes a wide range more slowly than a narrow one.
 */
function refusedAs(e: unknown): boolean {
  return isObject(e) && (e["kind"] === "too-large" || e["kind"] === "timeout");
}

/**
 * The search for H (the profile's rule 8): every block after `from`, the first linked to its `blockID`, up to the
 * solidified head read first under `/walletsolidity`, then on to the full node's head under `/wallet`, at most
 * `TRON_BOUNDS.searchBlocks` blocks; where `from` gives `skip`, the first `skip` transactions of the block after it are
 * passed over where that block is read at the solidified level, and read where it is not. Its first range asks twice
 * the span `from` carries, at most `TRON_BOUNDS.rangeBlocks`; a range of more than one block the node refuses, over the
 * reader's byte bound or not in time, is asked again at half its width, the narrower width kept for its later ranges; a
 * block a range leaves out is read alone by `getblockbynum`, unless the head the node names for that range is below it,
 * a node that names none being no node shown behind; and each position it gives carries the span the node has shown it
 * answers, where that is below `TRON_BOUNDS.rangeBlocks`, a span moving the search nowhere. Complete where every block
 * was read, each block's number is the one asked and its `parentHash` the `blockID` of the one before it, and the last
 * block of each part is that part's head. A link that fails above the solidified head, a fork the node has not yet
 * resolved, holds the search at the last block linked at or below the solidified head; one at or below it, which
 * java-tron never leaves for another fork, ends the search as a failed read does, `history-gap`; a range that gives, at
 * a block's place, a block above it, a node that holds no block from that one up to it, `history-gap`; and a block
 * below the one asked, or a block read alone of another number, `unparseable`. The end of the call's blocks holds the
 * search at the last block linked, at or below the solidified head. A read that ends the search, one the node rejects,
 * one it answers out of its documented shape, a block over the reader's byte bound, or one that shows the node does not
 * hold what it asked, `history-gap` (`{}` for a block, one read alone where a range left it out among them, a block
 * left out of a range by a node that names its head below it, a range that gives a block above the one asked at its
 * place, a part whose head the node names below the last block linked, a search position given above the node's own
 * solidified head among them, or a lookup that does not return a found transaction), keeps what was read and
 * holds the search at the last block linked before it, from which the next call reads it again (the profile
 * `read-status`), and where that read is of a transaction of a block at or below the solidified head, at the
 * transactions of that block read before it, which the next call passes over, so that a block holding more transactions
 * to look up than a node serves in one call is still read across calls. Where that position is the one the search
 * started from, the next call would read only what this one read, and the search gives the read's reason as `ended`.
 */
async function searchH(
  reader: TronReader,
  p: Presented,
  ref: TronRef,
  payTo: Uint8Array,
  others: Set<string>,
  solid: TronNow,
  from: TronCursor,
  lookedUp: boolean,
): Promise<Searched> {
  const out: Searched = { seen: [], undecoded: [], complete: false };
  let last: TronCursor = { number: from.number, blockId: from.blockId };
  // The transactions of the block after `last` already read: the position's, until that block is read.
  let skip = from.skip ?? 0;
  // The blocks a range asks: twice the span the position carries, at most `rangeBlocks`, halved where the node refuses
  // a range of more than one block; and the span the node has shown it answers, that of the last range it answered at
  // the width asked, else the span the position carried, or less where it refused a range since.
  const max = BigInt(TRON_BOUNDS.rangeBlocks);
  const carried = from.span === undefined ? undefined : BigInt(from.span);
  let span = carried === undefined || carried * 2n >= max ? max : carried * 2n;
  let shown = carried !== undefined && carried < span ? carried : span;
  // The position from which the next call reads on: `last`, and the transactions of the block after it read, `read`,
  // where that block is at or below the solidified head, the only blocks a position names; above it, the solidified
  // head; with the span shown, where it is below `rangeBlocks`, from which the next call's first range asks twice it.
  const held = (read: number = skip): TronCursor => {
    const spanned = shown < max ? { span: Number(shown) } : {};
    if (last.number > solid.number) return { number: solid.number, blockId: solid.blockId, ...spanned };
    return { ...last, ...(read > 0 && last.number < solid.number ? { skip: read } : {}), ...spanned };
  };
  // The blocks and transactions read stand, so that a node that serves fewer calls a read than the search needs, as a
  // rate limit makes it, still moves the search on: a read that ends it holds it at `at`, before that read, from which
  // the next call reads it again. Where `at` is not past the position the search started from, which above the
  // solidified head it never is, the next call would read only what this one read, so the read's reason is given, and a
  // fault no call can pass surfaces as one.
  const past = (at: TronCursor): boolean =>
    at.number > from.number || (at.number === from.number && (at.skip ?? 0) > (from.skip ?? 0));
  const ended = (reason: UnreadableReason, at: TronCursor): Searched =>
    past(at) ? { ...out, at } : { ...out, at, ended: reason };
  // A link that does not hold. Above the solidified head it is a fork the node has not yet resolved: java-tron switches
  // its head to a heavier fork until the blocks are solidified, so the search is held at the last block linked at or
  // below the solidified head, with no reason, and the next call reads the head again. At or below the solidified head,
  // which java-tron never leaves for another fork, it is a fault: the node does not show the chain from the position
  // given to its solidified head, `history-gap`, which ends the search as any failed read does (the profile
  // `read-status`, rule 19), so a fault no call passes is unreadable at the call that begins at it.
  const unlinked = (level: TronLevel): Searched => (level === "head" ? { ...out, at: held() } : ended("history-gap", held()));
  let budget = BigInt(TRON_BOUNDS.searchBlocks);
  for (const level of ["solid", "head"] as const) {
    const top = level === "solid" ? solid : await nowOf(reader, "head").catch((e: unknown) => {
      if (e instanceof Stop) return e;
      throw e;
    });
    if (top instanceof Stop) return ended(top.reason, held());
    while (last.number < top.number) {
      if (budget <= 0n) return { ...out, at: held() };
      const start = last.number + 1n;
      let count = top.number + 1n - start;
      if (count > span) count = span;
      if (count > budget) count = budget;
      const range = await rangeOf(reader, start, start + count, level);
      if (range.stop === "refused") {
        // A range the node will not answer at its width is asked again at half of it, the narrower span kept for the
        // call's later ranges; one block it refuses ends the search.
        span = count / 2n;
        if (span < shown) shown = span;
        continue;
      }
      if (range.answered === true && count === span) shown = span;
      for (const b of range.blocks) {
        // A block of another number than the one asked is an answer out of the node's documented shape.
        if (b.number !== last.number + 1n) return ended("unparseable", held());
        if (b.parentHash !== last.blockId) return unlinked(level);
        // The block at the solidified level is the one the position was read in; a position past its transactions is
        // none it gives, and the block is read whole.
        const first = level === "solid" && skip <= b.transactions.length ? skip : 0;
        const stop = await scan(reader, b, first, level, p, ref, payTo, others, lookedUp, out);
        if (stop !== undefined) return ended(stop.reason, held(stop.read));
        last = { number: b.number, blockId: b.blockId };
        skip = 0;
        budget -= 1n;
      }
      if (range.stop === undefined) continue;
      // A node that names its head below the block asked is shown behind it: it does not hold the block, which ends the
      // search there, `history-gap`.
      if (range.stop === "lags") return ended("history-gap", held());
      return ended(range.stop === "gap" ? "history-gap" : range.stop === "unparsed" ? "unparseable" : range.stop.reason, held());
    }
    // A part whose head the node names below the last block linked, a search position given above the node's own
    // solidified head among them, is a node behind, which does not hold what the read asks: `history-gap`, the search held where
    // it stood. The last block read that is not the head the node named is a link that fails.
    if (last.number > top.number) return ended("history-gap", level === "solid" ? from : held());
    if (last.blockId !== top.blockId) return unlinked(level);
    // The part read whole to its head: the head the search has read to.
    out.through = top.number;
  }
  return { ...out, complete: true, at: held() };
}

/**
 * Reads one block's transactions for H from its transaction `first`: each whose `data` is H's LCP string is read by its
 * id at the block's level and added to what the search found. A transaction whose bytes are not a protobuf message is
 * an item the search could not decode, named by its id, and the search reads on past it. Where the search stops inside
 * this block, the transactions read before the one that stops it, `read`, and why. A transaction found whose receipt
 * the lookup by its id does not return, `history-gap`: the node does not hold what the read asked, whether it lists the
 * transaction and holds no receipt or is behind the block. And the reason of a read that ends it, a lookup the node rejects, by its rejection, or answers out of
 * its documented shape, and a transaction that is not hex, `unparseable`.
 */
async function scan(
  reader: TronReader,
  b: TronBlock,
  first: number,
  level: TronLevel,
  p: Presented,
  ref: TronRef,
  payTo: Uint8Array,
  others: Set<string>,
  lookedUp: boolean,
  out: Searched,
): Promise<{ reason: UnreadableReason; read: number } | undefined> {
  for (let i = first; i < b.transactions.length; i++) {
    const bytes = bytesOfHexDigits(b.transactions[i]!.toLowerCase());
    if (bytes === null) return { reason: "unparseable", read: i };
    const fields = fieldsOf(bytes);
    const id = await hash(bytes);
    if (fields === null) {
      out.undecoded.push({ transaction: id });
      continue;
    }
    // H's LCP string as `bound` reads it: its hex digits in either case.
    if (!fields.some((f) => f.no === 10 && f.wire === 2 && f.value.length === MEMO_BYTES && carries(f.value, p.h))) continue;
    if (id === p.txid && lookedUp) continue;
    let info: unknown;
    try {
      info = await reader.info(id as Hex, level);
    } catch (e) {
      return { reason: rejectedAs(e), read: i };
    }
    const latest = notFoundPoint(info, "timestamp");
    // Not found: a node at or past the block that lists it does not hold its receipt, and one behind it, or naming no
    // time, has not shown it holds it; either way the node does not hold what the read asked.
    if (latest !== undefined) return { reason: "history-gap", read: i };
    const raw = decodeRaw(bytes);
    const form = !isRefusal(raw) && !isRefusal(await tronCarrier({ raw, rawBytes: bytes })) ? raw : null;
    const signed = form === null ? ownerOnly(fields) : formOf(form);
    // Its receipt, read as java-tron writes it for a transaction that runs contract code or for one that runs none.
    if (!isInfo(info, signed.runsCode)) return { reason: "unparseable", read: i };
    const s = seenOf(id as Hex, signed, info, markOf(level), ref, payTo, others, id === p.txid);
    if (id === p.txid) out.found = { seen: s, level };
    else out.seen.push({ ...s, position: b.number, ...(form === null ? { kind: "other" as const } : {}) });
  }
  return undefined;
}

/**
 * What the read takes from a transaction's signed bytes: its owner, its call's data and the contract it calls (empty
 * for a transaction that is not the form's), its `Permission_id`, and whether it runs contract code, its one contract a
 * `TriggerSmartContract` or a `CreateSmartContract`, which java-tron runs in its VM and gives a receipt result for
 * (java-tron at `4e8389f1`, `chainbase/src/main/java/org/tron/core/db/TransactionTrace.java:89-98`, `:117-120`).
 */
interface Signed {
  owner: Uint8Array;
  callData: Uint8Array;
  contractAddress: Uint8Array;
  permission?: bigint;
  runsCode: boolean;
}

/** The form's signed bytes as the read takes them: its one contract, a `TriggerSmartContract`, runs contract code. */
function formOf(raw: TronRaw): Signed {
  return { ...raw, runsCode: true };
}

/** `ContractType.CreateSmartContract` (java-tron at `4e8389f1`, `protocol/src/main/protos/core/Tron.proto:358`). */
const CREATE_SMART_CONTRACT = 30n;

/**
 * The contract types whose `owner_address` is their parameter's field 2, after a name or an id in field 1:
 * `TransferAssetContract` (2), a TRC-10 transfer, `AccountUpdateContract` (10) and `SetAccountIdContract` (19) (java-tron
 * at `4e8389f1`, `protocol/src/main/protos/core/contract/asset_issue_contract.proto:36-41`,
 * `protocol/src/main/protos/core/contract/account_contract.proto:33-42`). Every other contract of `Tron.proto` names its
 * `owner_address` in field 1, and `ShieldedTransferContract` its `transparent_from_address` there.
 */
const OWNER_IN_FIELD_2: ReadonlySet<bigint> = new Set([2n, 10n, 19n]);

/**
 * The owner of a transaction that is not the form's, read as java-tron reads it, from its one contract's parameter's
 * `owner_address` (`chainbase/src/main/java/org/tron/core/capsule/TransactionCapsule.java:326-358`): field 2 for the
 * types `OWNER_IN_FIELD_2` names, field 1 for every other; empty where it has not exactly one contract or names none.
 * With it, the contract's `Permission_id`, its field 5 (java-tron at `4e8389f1`,
 * `protocol/src/main/protos/core/Tron.proto:384`), 0 where absent; and whether it runs contract code, by its `type`,
 * field 1, a `TriggerSmartContract` or a `CreateSmartContract`.
 */
function ownerOnly(fields: readonly Field[]): Signed {
  const none = { owner: new Uint8Array(0), callData: new Uint8Array(0), contractAddress: new Uint8Array(0), permission: 0n, runsCode: false };
  const contracts = fields.filter((f) => f.no === 11 && f.wire === 2);
  if (contracts.length !== 1) return none;
  const contract = fieldsOf(contracts[0]!.value as Uint8Array);
  const type = contract?.find((f) => f.no === 1 && f.wire === 0)?.value;
  const permission = contract?.find((f) => f.no === 5 && f.wire === 0)?.value;
  const any = contract?.find((f) => f.no === 2 && f.wire === 2);
  const value = any === undefined ? undefined : fieldsOf(any.value as Uint8Array)?.find((f) => f.no === 2 && f.wire === 2);
  const ownerNo = typeof type === "bigint" && OWNER_IN_FIELD_2.has(type) ? 2 : 1;
  const owner = value === undefined ? undefined : fieldsOf(value.value as Uint8Array)?.find((f) => f.no === ownerNo && f.wire === 2);
  const held = {
    ...none,
    permission: typeof permission === "bigint" ? permission : 0n,
    runsCode: type === BigInt(TRIGGER_SMART_CONTRACT) || type === CREATE_SMART_CONTRACT,
  };
  return owner === undefined ? held : { ...held, owner: Uint8Array.from(owner.value as Uint8Array) };
}

/**
 * A Transfer log's sender and recipient, each `0x41` and its topic's last 20 bytes (TRC-20's `Transfer(address indexed
 * _from, address indexed _to, uint256 _value)`, tronprotocol/tips at `c29d7363`, `tip-20.md:159`), and its amount in
 * decimal; null for another log.
 */
function transferOf(log: unknown): { emitter: string; from: string; to: string; amount: string } | null {
  if (!isObject(log) || typeof log["address"] !== "string" || !Array.isArray(log["topics"])) return null;
  const topics = log["topics"] as unknown[];
  if (typeof topics[0] !== "string" || bare(topics[0]) !== TRANSFER_TOPIC) return null;
  if (typeof topics[1] !== "string" || typeof topics[2] !== "string") return null;
  const from = bare(topics[1]);
  const to = bare(topics[2]);
  if (!/^[0-9a-f]{64}$/.test(from) || !/^[0-9a-f]{64}$/.test(to)) return null;
  const emitter = bare(log["address"]);
  const data = typeof log["data"] === "string" ? bare(log["data"]) : "";
  return {
    emitter: `0x${emitter.length === 42 ? emitter : `41${emitter}`}`,
    from: `0x41${from.slice(24)}`,
    to: `0x41${to.slice(24)}`,
    amount: /^[0-9a-f]{1,64}$/.test(data) ? BigInt(`0x${data}`).toString() : "",
  };
}

/**
 * A transaction carrying H as the read classifies it, from its landed bytes and its receipt: whether it succeeded, as
 * java-tron defines it, a transaction that runs contract code where its receipt's result is `SUCCESS` and one that runs
 * none, which java-tron puts in a block only where its contract ran and gives no receipt result for, by being in a
 * block, either only where the answer does not mark it `FAILED`; its owner against the reference's payer and the
 * option's payee; what it moved, each `Transfer` log of its receipt whose sender is the
 * owner, named by the id and the log's place among the receipt's logs, or, where the receipt holds no `Transfer` log
 * and its signed call is the form's transfer of zero, that transfer to the call's `to`, named by the call; the account
 * it names against `payTo`; its owner as the signer and its `Permission_id` as the authority; and whether it is the
 * payment presented, by its id.
 */
function seenOf(
  id: Hex,
  raw: Signed,
  info: TronInfo,
  mark: TronMark,
  ref: TronRef,
  payTo: Uint8Array,
  others: Set<string>,
  consumed: boolean,
): Seen<bigint, TronMark> {
  const payee = `0x${hexDigits(payTo)}`;
  const succeeded = info.failed !== true && (!raw.runsCode || info.result === "SUCCESS");
  const sender = `0x${hexDigits(raw.owner)}`;
  const transfers = info.logs.map((log, place) => ({ t: transferOf(log), place }));
  const moved: Moved[] = succeeded
    ? transfers.flatMap(({ t, place }) =>
        t === null || t.from !== sender ? [] : [{ asset: t.emitter, amount: t.amount, to: t.to, transaction: id, place }],
      )
    : [];
  const call = raw.callData;
  const signedTo = call.length === CALL_DATA_BYTES && hexDigits(call.subarray(0, 4)) === TRANSFER_SELECTOR ? `0x41${hexDigits(call.subarray(16, 36))}` : null;
  const logsNone = transfers.every(({ t }) => t === null);
  if (succeeded && logsNone && signedTo !== null && call.subarray(36).every((x) => x === 0)) {
    moved.push({ asset: `0x${hexDigits(raw.contractAddress)}`, amount: "0", to: signedTo, transaction: id, place: "call" });
  }
  // A failed receipt's transfers are reverted with it: the account it names is the one its signed call names.
  const account = !succeeded
    ? signedTo === null ? "none" : signedTo === payee ? "payee" : "other"
    : moved.length === 0 ? "none" : moved.some((m) => m.to === payee) ? "payee" : "other";
  const payer = addressBytes(ref.payer)!;
  const owner = raw.owner.length === 21 && raw.owner[0] === 0x41 ? BASE58CHECK.encode(raw.owner) : `0x${hexDigits(raw.owner)}`;
  return {
    transaction: id,
    position: info.blockNumber,
    mark,
    result: succeeded ? "succeeded" : "failed",
    consumed,
    carries: true,
    party: sameBytes(raw.owner, payTo) ? "payee" : sameBytes(raw.owner, payer) ? "payer" : "other",
    kind: "same",
    account,
    ...(others.has(id) ? { given: true } : {}),
    moved,
    signer: owner,
    authority: `Permission_id ${raw.permission ?? 0n}`,
    presented: id === normalHash(ref.txid) ? "yes" : "no",
  };
}

/**
 * Recovers the hash from the transaction id alone: the memo of the transaction whose raw bytes hash to the id. A ref
 * whose `txid` is not a 32-byte hash is `tron/wrong-reader`, with nothing read. Raw data longer than the size bound
 * `decodeTronTx` reads is `tron/tx-too-large`, the code that function gives such a transaction. Raw data whose SHA-256
 * is not the id is not the transaction it names, and is `tron/unreadable`, as a failed read is. The input's `tx` is the
 * id, and its `option` the option the payment answers, an object, of which the read needs no member; an input whose
 * `tx` is not a 32-byte hash, or whose option is not an object, is `tron/wrong-reader`, with nothing read. One call.
 */
export async function tronRecover(
  input: RecoverInput<TronNetwork, PaymentRequirements | MppChallenge>,
  reader: TronReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("tron/wrong-reader");
  if (normalHash(input.tx) === null || !isObject(input.option)) return refusal("tron/wrong-reader");
  const txid = input.tx as Hex;
  let tx: { rawDataHex: string } | null;
  try {
    tx = await reader.transaction(txid);
  } catch {
    return refusal("tron/unreadable");
  }
  if (tx === null) return refusal("tron/not-found");
  if (!isObject(tx) || typeof tx.rawDataHex !== "string") return refusal("tron/unreadable");
  if (tx.rawDataHex.length > MAX_TX_HEX) return refusal("tron/tx-too-large");
  const rawBytes = bytesOfHexDigits(tx.rawDataHex);
  if (rawBytes === null) return refusal("tron/unreadable");
  if (!hashEquals(await hash(rawBytes), txid)) return refusal("tron/unreadable");
  const raw = decodeRaw(rawBytes);
  if (isRefusal(raw)) return raw;
  return memoHash(raw.data) ?? refusal("tron/memo-not-lcp");
}

/**
 * Whether a lookup's answer is a `TronInfo` for a transaction that runs contract code (`runsCode`) or for one that runs
 * none: its block number, its logs, and `failed` absent or a boolean; and its receipt's `result` a string where the
 * transaction runs contract code, java-tron giving one for each such transaction in a block, and absent or a string,
 * which the read does not read, where it runs none, java-tron giving none.
 */
function isInfo(v: unknown, runsCode: boolean): v is TronInfo {
  if (!isObject(v) || typeof v["blockNumber"] !== "bigint" || !Array.isArray(v["logs"])) return false;
  const failed = v["failed"];
  if (failed !== undefined && typeof failed !== "boolean") return false;
  const result = v["result"];
  return runsCode ? typeof result === "string" : result === undefined || typeof result === "string";
}

/** Lowercase hex without a `0x` prefix. */
function bare(s: string): string {
  const t = s.toLowerCase();
  return t.startsWith("0x") ? t.slice(2) : t;
}

// ── The pairing.

/** The pairing's filter, with the refusal that names what does not pass. */
const check: OptionFilter = (o) => {
  if (!isObject(o) || o.scheme !== "exact") return refusal("x402/option-not-this-pairing");
  if (typeof o.network !== "string" || !o.network.startsWith("tron:")) return refusal("x402/option-not-this-pairing");
  const extra: unknown = o.extra;
  if (!isObject(extra) || extra["assetTransferMethod"] !== LCP_TRC20_MEMO) return refusal("x402/option-not-this-pairing");
  const flow = extra["paymentFlow"];
  if (flow !== undefined && flow !== "authorization" && flow !== "upfront") return refusal("x402/option-not-this-pairing");
  const m = NETWORK.exec(o.network);
  if (m === null || !Number.isSafeInteger(Number(m[1]))) return refusal("tron/network-malformed");
  if (addressBytes(o.asset) === null || addressBytes(o.payTo) === null) return refusal("tron/address-malformed");
  const zero = o.amount === "0" && TRON_ZERO_SHOWN.some((c) => c.network === o.network && c.contract === o.asset);
  if (!zero && (!isAmount(o.amount) || decimalBelow(o.amount, UINT256_LIMIT) === undefined)) return refusal("tron/option-malformed");
  const t = o.maxTimeoutSeconds;
  if (!isTimeoutSeconds(t) || t > MAX_TIMEOUT_SECONDS) return refusal("tron/option-malformed");
  return true;
};

function advertise(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  return advertiseFor(check)(doc, h, link, offer, agreementUrl);
}

function read(doc: PaymentRequired): X402Read | Refusal {
  return readFor(check)(doc);
}

/**
 * The unsigned transaction for the chosen option, with the hash's LCP string as its memo. H is checked first, then the
 * form of the choice's payer, fee limit, reference block and `now`, then its document and option, then the expiration
 * `now` and the option's timeout give.
 */
async function build(c: TronChoice, h: AtrHash): Promise<TronUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("x402/option-malformed");
  const { required, accepted, payer, refBlock, now, feeLimit } = c;
  const owner = await tronAddress(payer);
  if (isRefusal(owner)) return owner;
  if (typeof feeLimit !== "bigint" || feeLimit < 1n || feeLimit > MAX_FEE_LIMIT) return refusal("tron/fee-limit");
  if (!isObject(refBlock) || typeof refBlock.number !== "bigint" || refBlock.number < 0n || refBlock.number >= INT64_LIMIT) {
    return refusal("tron/tx-malformed");
  }
  if (typeof refBlock.id !== "string" || !BLOCK_ID.test(refBlock.id)) return refusal("tron/tx-malformed");
  if (typeof now !== "bigint" || now < 1n) return refusal("tron/tx-malformed");
  const ok = chosen(required, accepted, check);
  if (ok !== true) return ok;
  const asset = await tronAddress(accepted.asset);
  if (isRefusal(asset)) return asset;
  const payTo = await tronAddress(accepted.payTo);
  if (isRefusal(payTo)) return payTo;
  const expiration = now + BigInt(accepted.maxTimeoutSeconds) * 1000n;
  if (expiration >= INT64_LIMIT) return refusal("tron/tx-malformed");

  const number = new Uint8Array(8);
  let n = refBlock.number;
  for (let i = 7; i >= 0; i--) {
    number[i] = Number(n & 0xffn);
    n >>= 8n;
  }
  const callData = new Uint8Array(CALL_DATA_BYTES);
  callData.set(bytesOfHexDigits(TRANSFER_SELECTOR)!, 0);
  callData.set(payTo.subarray(1), 16);
  let amount = BigInt(accepted.amount);
  for (let i = CALL_DATA_BYTES - 1; i >= 36; i--) {
    callData[i] = Number(amount & 0xffn);
    amount >>= 8n;
  }
  const raw: TronRaw = {
    refBlockBytes: number.subarray(6, 8),
    refBlockHash: bytesOfHexDigits(refBlock.id.slice(2))!.subarray(8, 16),
    expiration,
    data: utf8.encode(toLcpString(nh)),
    owner,
    contractAddress: asset,
    callData,
    timestamp: now,
    feeLimit,
  };
  const rawBytes = encodeTronRaw(raw);
  const txid = bytesOfHexDigits((await hash(rawBytes)).slice(2))!;
  return {
    request: { kind: "tron-txid", txid, rawBytes: Uint8Array.from(rawBytes) },
    complete(signature: Uint8Array): TronPayment | Refusal {
      if (!(signature instanceof Uint8Array) || signature.length !== SIGNATURE_BYTES) {
        return refusal("tron/signature-malformed");
      }
      const v = signature[64]!;
      if (v !== 0 && v !== 1 && v !== 27 && v !== 28) return refusal("tron/signature-malformed");
      const transaction = hexDigits(encodeTransaction(rawBytes, [new Uint8Array(signature)]));
      return paymentWith(required, accepted, { transaction });
    },
  };
}

/** The decoded, canonical transaction of a payment this pairing accepts, and its carrier. */
async function carried(
  presented: unknown,
): Promise<{ accepted: PaymentRequirements; raw: TronRaw; rawBytes: Uint8Array; h: AtrHash; txid: Hex } | Refusal> {
  const p = presentedWith(presented, check);
  if (isRefusal(p)) return p;
  const transaction = p.payload["transaction"];
  if (typeof transaction !== "string") return refusal("x402/payload-malformed");
  const tx = decodeTronTx(transaction);
  if (isRefusal(tx)) return tx;
  const c = await tronCarrier(tx);
  if (isRefusal(c)) return c;
  return { accepted: p.accepted, raw: tx.raw, rawBytes: tx.rawBytes, h: c.h, txid: c.txid };
}

/**
 * The hash in the memo of the transaction the payer signed. The signature is not verified here; the facilitator
 * verifies it under the profile, and the node verifies it before execution.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const c = await carried(presented);
  return isRefusal(c) ? c : c.h;
}

/**
 * The read keys, computed from the signed bytes: the `raw_data` the owner signed, which is the payment presented, its
 * id, its owner, the token contract and the expiration; the payee, the `payTo` of the option the payment answers; and
 * the position at issue that option states in `extra.legalContextPosition` (`positionOf`), read from `option` and never
 * from the presented `accepted`, absent where it states none. A presented `accepted` that is not `option`, its position
 * at issue among its members, is `x402/accepted-not-option`, and an option whose position at issue is malformed
 * `x402/issue-position-malformed`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<TronRef | Refusal> {
  const c = await carried(presented);
  if (isRefusal(c)) return c;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(c.accepted, option)) return refusal("x402/accepted-not-option");
  const stated = positionOf(option);
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated);
  return {
    network: c.accepted.network as TronNetwork,
    payee,
    payer: BASE58CHECK.encode(c.raw.owner),
    txid: c.txid,
    raw: hexDigits(c.rawBytes),
    asset: `0x${hexDigits(c.raw.contractAddress)}`,
    expiration: c.raw.expiration.toString(),
    ...(position === undefined ? {} : { position }),
  };
}

/**
 * The option unchanged: on this pairing the hash rides in the transaction, not in the option. An option that carries a
 * `refused` member is `x402/option-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return option;
}

const pattern: LcpPattern = deepFreeze({
  pattern: "native-field",
  profile: ID,
  onChain: true,
  zeroPartyRecoverable: true,
  forwardIndexable: false,
});

/**
 * `x402/exact/tron/lcp-trc20-memo`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator
 * broadcasts the TRC-20 transfer the payer signed; `status` reads it by transaction id.
 */
export const exactTronMemo = Object.freeze({
  id: ID,
  data: TRON[ID],
  pattern,
  claims: true as boolean,
  unplaced,
  tie,
  advertise,
  read,
  build,
  bound,
  broadcaster: x402Broadcaster("payee"),
  reference,
  status: tronStatus,
  recover: tronRecover,
}) satisfies Entry<
  typeof ID,
  TronPayment,
  TronRef,
  TronReader,
  X402Forms & {
    choice: TronChoice;
    unsigned: TronUnsigned;
    landed: unknown;
    network: TronNetwork;
    query: TronQuery;
    answer: TronStatus;
  }
>;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

