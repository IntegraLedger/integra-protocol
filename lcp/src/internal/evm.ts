/**
 * EIP-3009 on eip155 chains: the typed data a payer signs, the identity digest of a transfer, the settlement read from
 * the token's `AuthorizationUsed` event and the transfer it produced, and the read of a signed pull authorization's use
 * before any transaction is named. Nothing here knows x402. `../evm.ts` re-exports the public names but two:
 * `RECEIVE_POLICY_GUARD`, which `../tempo.ts` re-exports, and `ReceiveTypedData`, which `../mpp-session.ts` re-exports.
 * The Permit2 status read serves the Permit2 pairings' `status`, and the guard-transfer check serves `evmStatus` and
 * MPP's `transferPresent`: a `Transfer` to `RECEIVE_POLICY_GUARD` is one a Tempo receive policy blocked.
 */
import { hash, hashEquals, type AtrHash, type Json } from "../core.js";
import {
  addressOfWord,
  addressWord,
  bytes32Word,
  bytesOf,
  concat,
  hexOf,
  keccak,
  keccakHex,
  sameBytes,
  uintOf,
  uintWord,
  wordAt,
  type Hex,
} from "../evm-abi.js";
import { chainIdOf, checksumRefusal, eip55, isAddress, isHexAddress, isObject, isUint256, normalHash, uint256Of } from "../fields.js";
import { isRefusal, refusal, type Refusal } from "../refusal.js";
import type { PaymentRequirements } from "../x402.js";
import { EIP155_X402 } from "./data/eip155-x402.js";
import {
  decide,
  fromReference,
  type Act,
  type CarriesUndecoded,
  type DecideQuery,
  type Facts,
  type Ledger,
  type RecoverInput,
  type Seen,
  type StatusAnswer,
  type StatusQuery,
  type UnreadableReason,
} from "./read.js";
import type { Coverage } from "./registry.js";
import { bigintAtIssue, isAtIssue, type AtIssue, type IssuePosition } from "./position.js";
import type { EvmBlockReceipt, EvmHeader, EvmProof } from "./evm-block-walk.js";

export type { Hex } from "../evm-abi.js";
/** CAIP-2 for EVM chains; the reference is the decimal chain id. */
export type Eip155 = `eip155:${string}`;

/** keccak256("TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)") */
export const TRANSFER_WITH_AUTHORIZATION_TYPEHASH =
  "0x7c7c6cdb67a18743f49ec6fa9b35f50d52ed05cbed4cc592e13b44501c1a2267" as const;
/** keccak256("AuthorizationUsed(address,bytes32)") */
export const AUTHORIZATION_USED_TOPIC = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5" as const;

export interface Field {
  name: string;
  type: string;
}

export interface Eip3009TypedData {
  domain: { name: string; version: string; chainId: number; verifyingContract: Hex };
  types: { EIP712Domain: Field[]; TransferWithAuthorization: Field[] };
  primaryType: "TransferWithAuthorization";
  message: { from: Hex; to: Hex; value: bigint; validAfter: bigint; validBefore: bigint; nonce: AtrHash };
}

/**
 * An address in a spelling every EIP-712 signer and verifier takes: as given when it is all lower case, else its
 * EIP-55 checksummed form, the form the stock x402 client writes (`getAddress`). viem refuses an address that is
 * neither lower case nor correctly checksummed, an all-capitals one among them, so an option naming its `payTo` or
 * asset in capitals would otherwise give typed data and an authorization viem cannot sign or hash. EIP-712 signs the
 * 20 bytes, so the spelling changes no signature. The caller has checked it is an address (`isAddress`): in one case,
 * or already checksummed.
 */
export function signableAddress(a: Hex): Hex {
  return a === a.toLowerCase() ? a : (`0x${eip55(a.slice(2).toLowerCase())}` as Hex);
}

/**
 * The EIP-712 typed data for `TransferWithAuthorization`, with the field lists in EIP-3009's order. The domain's
 * `verifyingContract` is the token. The token, `from` and `to` are written as `signableAddress` gives them.
 */
export function eip3009TypedData(a: {
  network: Eip155;
  asset: Hex;
  name: string;
  version: string;
  from: Hex;
  to: Hex;
  value: string;
  validAfter: bigint;
  validBefore: bigint;
  nonce: AtrHash;
}): Eip3009TypedData | Refusal {
  if (!isObject(a)) return refusal("evm/network-malformed");
  const chainId = chainIdOf(a.network);
  if (chainId === undefined) return refusal("evm/network-malformed");
  const value = uint256Of(a.value);
  if (value === undefined) return refusal("evm/amount-malformed");
  if (!isAddress(a.asset) || !isAddress(a.from) || !isAddress(a.to)) return checksumRefusal(a.asset, a.from, a.to) ?? refusal("evm/field-malformed");
  if (!isUint256(a.validAfter) || !isUint256(a.validBefore)) return refusal("evm/field-malformed");
  const nonce = normalHash(a.nonce);
  if (nonce === null) return refusal("evm/field-malformed");
  return {
    domain: { name: a.name, version: a.version, chainId, verifyingContract: signableAddress(a.asset) },
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from: signableAddress(a.from), to: signableAddress(a.to), value, validAfter: a.validAfter, validBefore: a.validBefore, nonce },
  };
}

/** EIP-3009's `ReceiveWithAuthorization`: the same fields as `TransferWithAuthorization`, for a payee contract. */
export type ReceiveTypedData = Omit<Eip3009TypedData, "primaryType" | "types"> & {
  primaryType: "ReceiveWithAuthorization";
  types: { EIP712Domain: Field[]; ReceiveWithAuthorization: Field[] };
};

/** The EIP-712 typed data for `ReceiveWithAuthorization`, built as `eip3009TypedData` builds its transfer form. */
export function receiveTypedData(a: Parameters<typeof eip3009TypedData>[0]): ReceiveTypedData | Refusal {
  const t = eip3009TypedData(a);
  if (isRefusal(t)) return t;
  return {
    domain: t.domain,
    types: { EIP712Domain: t.types.EIP712Domain, ReceiveWithAuthorization: t.types.TransferWithAuthorization },
    primaryType: "ReceiveWithAuthorization",
    message: t.message,
  };
}

/**
 * SHA-256 over the 72 bytes of `abi.encodePacked(address from, address to, uint256 value)`: the identity of one
 * transfer, which a `Transfer(from, to, value)` log in the settlement transaction reproduces.
 */
export async function authorizationIdDigest(from: Hex, to: Hex, value: string | bigint): Promise<Hex | Refusal> {
  if (!isAddress(from) || !isAddress(to)) return checksumRefusal(from, to) ?? refusal("evm/field-malformed");
  const v = typeof value === "bigint" ? value : uint256Of(value);
  if (v === undefined || !isUint256(v)) return refusal("evm/amount-malformed");
  const packed = new Uint8Array(72);
  packed.set(addressBytes(from), 0);
  packed.set(addressBytes(to), 20);
  let rest = v;
  for (let i = 71; i >= 40; i--) {
    packed[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return hash(packed);
}

/** One receipt log: the emitter, its topics and its data. */
export interface EvmLog {
  address: Hex;
  topics: readonly Hex[];
  data: Hex;
}

/**
 * A receipt as `eth_getTransactionReceipt` gives it: `transactionHash`, the hash it names its transaction by, which is
 * the transaction asked; `status`, 1 where the transaction succeeded and 0 where it reverted; the block that holds it;
 * its logs; and, where the reader gives them, the hash of that block (`blockHash`) and the transaction's index in it
 * (`transactionIndex`). A receipt that names another transaction than the one asked is out of the reader's form. The
 * block walk of the profile `eip155-block-walk` reads `blockHash` and `transactionIndex`, and a receipt it reads by hash
 * without them is out of the form it needs.
 */
export interface EvmReceipt {
  transactionHash: Hex;
  status: 0 | 1;
  blockNumber: bigint;
  logs: readonly EvmLog[];
  blockHash?: Hex;
  transactionIndex?: number;
}

/** A receipt's index in its block; undefined where it states none, or one out of the reader's form. */
export function receiptIndex(receipt: EvmReceipt): number | undefined {
  const index: unknown = receipt.transactionIndex;
  return typeof index === "number" && Number.isSafeInteger(index) && index >= 0 ? index : undefined;
}

/** Hedera's CAIP-2 networks, read through their JSON-RPC relay with the same reader shape. */
export type HederaNetwork = "hedera:mainnet" | "hedera:testnet" | "hedera:previewnet" | "hedera:devnet";

/**
 * Bounded, read-only calls against one network's endpoint. Every failure rejects, for example with `ReaderError`; a
 * rejected `receipt`, `transaction` or `call` reads as unreadable. A rejected `blockNumber` counts as a mark not
 * reached where a read places a receipt it has read against the marks; where a read takes the marks before anything
 * else, as the x402 reads on eip155 do with a reader that has no `block`, a rejected `finalized` mark is unreadable and
 * a rejected `safe` mark reads as the final one.
 */
export interface EvmReader {
  readonly network: Eip155 | HederaNetwork;
  /**
   * `eth_getTransactionReceipt`: the receipt of `tx`, which names `tx` as its `transactionHash`; null when the node
   * holds none. An answer that names another transaction is out of the reader's form, and every read takes it as one.
   */
  receipt(tx: Hex): Promise<EvmReceipt | null>;
  /** `eth_getBlockByNumber(tag, false).number`. */
  blockNumber(tag: "safe" | "finalized"): Promise<bigint>;
  /**
   * `eth_getTransactionByHash`: the transaction `tx`, which it names as its `hash`, with its sender, its recipient
   * (null for a contract creation) and its calldata; null when none. An answer that names another transaction is out of
   * the reader's form, and every read takes it as one.
   */
  transaction(tx: Hex): Promise<EvmTransaction | null>;
  /** `eth_call` of `data` to the contract `to`, in the state after block `block`: the return data. */
  call(to: Hex, data: Hex, block: bigint): Promise<Hex>;
  /**
   * `eth_getLogs` over `fromBlock` to `toBlock`: `address` absent, every contract's; a topic `null`, any value there.
   * Rejects with a `ReaderError` of kind `too-large` for a range the endpoint refuses, and of kind `history` where the
   * endpoint does not hold the history of the range. Absent where the reader makes no log query: a read that needs a
   * search then holds its search open and answers no `failed` that rests on one. The x402 reads on eip155 then make no
   * search other than the block walk a search position given carries, so no call through the reader moves one on, and
   * their `pending` answers state no range left (`rangeLeft` false), but at a position at issue above the final head.
   */
  logs?(filter: {
    address?: Hex;
    topics: readonly (Hex | null)[];
    fromBlock: bigint;
    toBlock: bigint;
  }): Promise<readonly EvmLogEntry[]>;
  /**
   * `eth_getBlockByNumber(at, false)`: its `number`, its `timestamp` and its `hash`, by which a read holds the position
   * at issue to the chain (`positionHeld`), and a read of a payment at coverage `none` a stated agreement's position.
   * Rejects with a `ReaderError` of kind `history` where the endpoint does not hold that block. Absent where the reader
   * reads no block; a read that needs a block's time then reads no lapse, and the x402 reads on eip155, which read no
   * latest head through it, make no search, as through a reader with no log query.
   */
  block?(at: "latest" | "safe" | "finalized" | bigint): Promise<{ number: bigint; timestamp: bigint; hash: Hex }>;
  /**
   * The headers of blocks `from` to `to`, in order from `from`: as many as the reader serves in one call and at least
   * one, `null` in place of a block the endpoint does not hold (`eth_getHeaderByNumber`, or `eth_getBlockByNumber(n,
   * false)`). With `blockReceipts` and `raw`, it lets a read make the block walk of the profile `eip155-block-walk` on a
   * network that profile lists, whose search proves absence. Absent where the reader reads no headers: the read makes no
   * walk, and its log search proves no absence.
   */
  headers?(from: bigint, to: bigint): Promise<readonly (EvmHeader | null)[]>;
  /**
   * `eth_getBlockReceipts(header.hash)`: the receipts of the block `header` names, in order; `null` where the endpoint
   * holds none. The walk holds the answer whole to the header's `receiptsRoot`, so lcp sets no bound on it and derives
   * none: a bound derived from the header's `gasUsed` would not admit what a chain adds outside its gas, as Polygon's
   * state-sync receipt (`0x7f`) holds logs and uses none (block 98,792,256: 18 logs, `gasUsed` 0). A reader that bounds
   * the answer, or the time it takes, ends the walk at a block whose answer is over its bound, `too-large` or `timeout`,
   * at every later call. Absent where the reader reads no block's receipts: the read makes no walk.
   */
  blockReceipts?(header: EvmHeader): Promise<readonly EvmBlockReceipt[] | null>;
  /**
   * `eth_getRawTransactionByHash`: the signed transaction's bytes, whose keccak-256 is its hash; `null`, or `0x`, where
   * the endpoint holds none. The block walk reads it for each receipt it keeps, to hold the hash the endpoint names the
   * receipt by to the transaction's own bytes. Absent where the reader reads no signed bytes: the read makes no walk.
   */
  raw?(tx: Hex): Promise<Hex | null>;
}

/** A log as `eth_getLogs` gives it: the log, the transaction that emitted it, its block and its index in the block. */
export type EvmLogEntry = EvmLog & { transactionHash: Hex; blockNumber: bigint; logIndex: number };

/**
 * A transaction as `eth_getTransactionByHash` gives it: `hash`, the hash it names it by, which is the transaction
 * asked; `from`, the address that signed it; `to`; and `input`. A transaction that names another than the one asked is
 * out of the reader's form.
 */
export interface EvmTransaction {
  hash: Hex;
  from: Hex;
  to: Hex | null;
  input: Hex;
}

/**
 * Why a reader's call gave no answer: it timed out, its answer exceeded the reader's bound or the endpoint refused the
 * range asked, it did not complete, its answer was malformed, or the endpoint does not hold the history or state asked
 * for (`history`), which a read answers `unreadable`, `history-gap`.
 */
export class ReaderError extends Error {
  readonly kind: "timeout" | "too-large" | "transport" | "malformed" | "history";
  constructor(kind: "timeout" | "too-large" | "transport" | "malformed" | "history", message?: string) {
    super(message ?? kind);
    this.name = "ReaderError";
    this.kind = kind;
  }
}

/** The reference an EIP-3009 `status` reads: the network, the token, the transaction and the option's payee. */
export interface EvmTxRef {
  network: Eip155;
  asset: Hex;
  transaction: Hex;
  payee: string;
}

/** The marks of an EVM read, from the lowest: the block at the head, at or below `safe`, at or below `finalized`. */
export type EvmMark = "latest" | "safe" | "finalized";
const EVM_MARKS: readonly EvmMark[] = ["latest", "safe", "finalized"];

/**
 * The search's position, which a `pending` answer returns and the next call takes: `block`, the block the search
 * resumes from; `found`, the hash of the transaction an earlier call met that consumed the single-use value, which the
 * next call reads again by its hash, since the range it resumes from no longer lists it, so that a search resumed
 * across calls answers as one read whole in one call; `span`, the blocks of the last page the endpoint answered, from
 * which the next call's first page asks twice as many, at most `SEARCH_PAGE_BLOCKS`; and `below`, where the read has
 * begun to look below the position at issue its reference states for the transaction that consumed the value, the
 * lowest block it has read down to, every block from it to that position read, the next page ending one block below it,
 * or the block after that position where it has read nothing there yet; and `undecoded`, the hashes of the transactions
 * the search met in the calls before and could not decode, in the order it met them, which `decide` writes (read-status
 * rule 19): the search reads on past each, and the next call names each again without reading it again; and `walk`, on
 * a Tempo read whose value reads consumed and whose search met no transaction that consumed it, how far the walk down
 * from the head to the block that consumed it, and through that block's transactions, has read (`EvmWalk`), so that the
 * next call resumes it there; and `proof`, where the read has begun the block walk of the profile `eip155-block-walk`,
 * which then is the search a `failed` answer rests on, from the block after the position at issue to the head it is
 * fixed to read to (`EvmProof.end`), how far it has read and the search it walks (`EvmProof`), the pages from `block`
 * to the latest head read beside it; and `acts`, on a read whose search can prove absence, each act the search found
 * above the final head, by its transaction and the block it was seen in, which the next call reads by its hash before
 * anything else (`carriedActs`). `found`
 * is absent where no call met such a transaction, and on a read that carries none; `span` where the endpoint answered
 * every page at `SEARCH_PAGE_BLOCKS`; `below` where the read has not begun to read below the position at issue;
 * `undecoded` where the search met no transaction it could not decode; `walk` where no walk has begun, or where one
 * found the transaction that consumed the value and read it; `proof` where no block walk has begun; `acts` where no
 * act the search found lies above the final head.
 * Only `block`, `below`, `walk` and `proof` move the search: a position is past another where its `block` is later, or,
 * at the same block, its `below` lower, or, at the same block and `below`, its `walk` further on, or, at the same
 * block, `below` and `walk`, its `proof` further on (`movedOn`).
 */
export interface EvmCursor extends CarriesUndecoded {
  readonly block: bigint;
  readonly found?: Hex;
  readonly span?: bigint;
  readonly below?: bigint;
  readonly walk?: EvmWalk;
  readonly proof?: EvmProof;
  readonly acts?: readonly { readonly transaction: Hex; readonly block: bigint }[];
}

/**
 * The acts a search position carries on (`EvmCursor.acts`), from what the call read, and whether one the position
 * given carries is lost: an act once named is never forgotten. Each act asked about (`act`) among `seen` above the
 * final head `final` is carried, at its block. Each act carried into the call (`carried`) that is not among `seen`,
 * its lookup by hash having found nothing or what it found having been set aside, is lost, and is carried on until the
 * final head has passed the block it was seen in, and the block its lookup placed it in (`placed`, by its hash in
 * lowercase), which alone shows that another block replaced that one; so is one whose lookup did not complete
 * (`unread`). While one is lost the read proves no absence.
 */
export function carriedActs(
  seen: readonly Seen<bigint, EvmMark>[],
  act: Act,
  final: bigint,
  carried: NonNullable<EvmCursor["acts"]> = [],
  placed: ReadonlyMap<string, EvmReceipt> = new Map(),
  unread: (key: string) => boolean = () => false,
): { readonly acts: NonNullable<EvmCursor["acts"]>; readonly lost: boolean } {
  const acts = new Map<string, NonNullable<EvmCursor["acts"]>[number]>();
  const shown = new Set<string>();
  for (const s of seen) {
    const key = s.transaction.toLowerCase();
    shown.add(key);
    const asked = s.result === "succeeded" && s.carries && s.party === "payer" && s.kind === "same" && s.given !== true && (act === "agreement" || s.account === "payee");
    if (asked && s.position! > final) acts.set(key, { transaction: s.transaction as Hex, block: s.position! });
  }
  let lost = false;
  for (const a of carried) {
    const key = a.transaction.toLowerCase();
    if (shown.has(key)) continue;
    const at = placed.get(key)?.blockNumber ?? a.block;
    const block = at > a.block ? at : a.block;
    if (block <= final && !unread(key)) continue;
    lost = true;
    acts.set(key, { transaction: a.transaction, block });
  }
  return { acts: [...acts.values()], lost };
}

/**
 * How far a Tempo read's walk to the transaction that consumed its value has read (read-status rule 19): `of`, the value
 * walked, a nonce (`nonce`), an access key's slot (`slot`) or its witness's burn mark (`burn`); `consumed`, the lowest
 * block at which the value has read consumed; `unconsumed`, the highest block below it at which it has read unconsumed,
 * absent while the walk reads down from `consumed` at a doubling distance, `step`, the distance below `consumed` of its
 * next read (1 where absent); and, once the two are adjacent, or `consumed` is block 0, so that `consumed` is the first
 * block at which the value reads consumed, `tx`, the index of the next transaction of that block the walk reads (0
 * where absent), the block's transactions being read in their order. A value read consumed stays consumed at every later
 * block, so the bracket holds while the head moves on.
 */
export interface EvmWalk {
  readonly of: "nonce" | "slot" | "burn";
  readonly consumed: bigint;
  readonly unconsumed?: bigint;
  readonly step?: bigint;
  readonly tx?: number;
}

/** A walk of the form `EvmWalk` states: its bracket in order, its step and transaction index where they belong. */
export function isEvmWalk(w: unknown): w is EvmWalk {
  if (!isObject(w) || (w["of"] !== "nonce" && w["of"] !== "slot" && w["of"] !== "burn")) return false;
  const consumed = w["consumed"];
  const unconsumed = w["unconsumed"];
  if (typeof consumed !== "bigint" || consumed < 0n) return false;
  if (unconsumed !== undefined && (typeof unconsumed !== "bigint" || unconsumed < 0n || unconsumed >= consumed)) return false;
  const step = w["step"];
  if (step !== undefined && (typeof step !== "bigint" || step < 1n || unconsumed !== undefined)) return false;
  const tx = w["tx"];
  const closed = unconsumed === undefined ? consumed === 0n : consumed - unconsumed === 1n;
  return tx === undefined || (typeof tx === "number" && Number.isSafeInteger(tx) && tx >= 0 && closed);
}

/**
 * Whether a walk is further on than another: it has begun where the other had not; it walks another value; it has
 * finished where the other had not (absent where the other is present: it found the transaction that consumed the value
 * and read it); its `consumed` is lower, or, at the same `consumed`, its `unconsumed` higher, or, at the same bracket, its
 * `tx` later.
 */
export function walkMovedOn(answered: EvmWalk | undefined, began: EvmWalk | undefined): boolean {
  if (answered === undefined || began === undefined) return answered !== began;
  if (answered.of !== began.of) return true;
  if (answered.consumed !== began.consumed) return answered.consumed < began.consumed;
  const u = (w: EvmWalk): bigint => w.unconsumed ?? -1n;
  if (u(answered) !== u(began)) return u(answered) > u(began);
  return (answered.tx ?? 0) > (began.tx ?? 0);
}

/**
 * Whether a walk position is past another (read-status rule 19): it has begun where the other had not; its `settled`
 * is later; or, at the same `settled`, its `next` is later. A restart after a reorganisation keeps `settled` and moves
 * `next` back, and moves the walk on only once it passes the `next` it began from.
 */
export function proofMovedOn(answered: EvmProof | undefined, began: EvmProof | undefined): boolean {
  if (answered === undefined) return false;
  if (began === undefined) return true;
  const a = answered.settled?.block ?? -1n;
  const b = began.settled?.block ?? -1n;
  if (a !== b) return a > b;
  return answered.next > began.next;
}

/**
 * A walk position of the form `EvmProof` states: its `from` a block at or below `next`, its `end` at or above the block
 * before `next`, its `filters` 32 bytes, a `parent` where it has read a block (`next` past `from`) and only there, and
 * its `settled` block one it read, from `from` to `next − 1`.
 */
export function isEvmProof(p: unknown): p is EvmProof {
  if (!isObject(p) || typeof p["next"] !== "bigint" || typeof p["from"] !== "bigint" || p["from"] < 0n || p["next"] < p["from"]) return false;
  if (typeof p["end"] !== "bigint" || p["end"] < p["next"] - 1n) return false;
  if (!isTxHash(p["filters"])) return false;
  if (p["next"] === p["from"] ? p["parent"] !== undefined : !isTxHash(p["parent"])) return false;
  const s = p["settled"];
  if (s === undefined) return true;
  return isObject(s) && typeof s["block"] === "bigint" && s["block"] >= p["from"] && s["block"] < p["next"] && isTxHash(s["hash"]);
}

/**
 * What an EVM `status` answers: its positions are block numbers, its search position an `EvmCursor`, its marks
 * `EvmMark`.
 */
export type EvmStatus = StatusAnswer<bigint, EvmMark, EvmCursor>;
/** What the EVM breadth pairings' `status` answers, in the same terms as `EvmStatus`. */
export type EvmBreadthStatus = StatusAnswer<bigint, EvmMark, EvmCursor>;
/** What an EVM `status` takes beside the reference and the reader. */
export type EvmQuery<Ref> = StatusQuery<Ref, bigint, EvmMark, EvmCursor>;
/**
 * What an EVM read gives `decide`: its query, with the block of the position at issue its reference states (`startOf`).
 */
export type EvmDecideQuery = DecideQuery<unknown, bigint, EvmMark, EvmCursor>;

/**
 * A search position of the form `EvmCursor` states: a block; where it names one, a transaction's hash; where it gives
 * them, a span of at least one block, a block below the position at issue, a list of transactions' hashes the search
 * could not decode, a Tempo walk of the form `EvmWalk` states, a block walk of the form `EvmProof` states, and a list
 * of acts, each a transaction's hash and a block.
 */
export function isEvmCursor(c: unknown): c is EvmCursor {
  if (!isObject(c) || typeof c["block"] !== "bigint" || c["block"] < 0n) return false;
  if (c["span"] !== undefined && (typeof c["span"] !== "bigint" || c["span"] < 1n)) return false;
  if (c["below"] !== undefined && (typeof c["below"] !== "bigint" || c["below"] < 0n)) return false;
  const u = c["undecoded"];
  if (u !== undefined && !(Array.isArray(u) && u.every(isTxHash))) return false;
  if (c["walk"] !== undefined && !isEvmWalk(c["walk"])) return false;
  if (c["proof"] !== undefined && !isEvmProof(c["proof"])) return false;
  const acts = c["acts"];
  if (acts !== undefined && !(Array.isArray(acts) && acts.every((a) => isObject(a) && isTxHash(a["transaction"]) && typeof a["block"] === "bigint"))) return false;
  return c["found"] === undefined || isTxHash(c["found"]);
}

/**
 * Whether a call moved the search on (read-status rule 19): whether the position it answers is past the one it began
 * from, its `block` later, or, at the same block, its `below` lower than the one it began from, or set where that one
 * read nothing below the position at issue (`began.below` absent), or, at the same block and `below`, its `walk`
 * further on (`walkMovedOn`), or, at the same block, `below` and `walk`, its `proof` further on (`proofMovedOn`). A
 * position that answers no `below` read nothing below the position at issue, and its `below` is the one it began from:
 * a read gives `began.below` the block after the position at issue where it gives no `below`. `span`, `found`,
 * `undecoded` and `acts` move the search nowhere. No position answered is past none.
 */
export function movedOn(
  answered: EvmCursor | undefined,
  began: { readonly block: bigint; readonly below?: bigint; readonly walk?: EvmWalk; readonly proof?: EvmProof },
): boolean {
  if (answered === undefined) return false;
  if (answered.block !== began.block) return answered.block > began.block;
  if (answered.below !== undefined && answered.below !== began.below) return began.below === undefined || answered.below < began.below;
  if (walkMovedOn(answered.walk, began.walk) || walkMovedOn(began.walk, answered.walk)) return walkMovedOn(answered.walk, began.walk);
  return proofMovedOn(answered.proof, began.proof);
}

/** A transaction's hash: 32 bytes in hex. */
function isTxHash(h: unknown): h is Hex {
  return typeof h === "string" && /^0x[0-9a-fA-F]{64}$/.test(h);
}

/** The reasons an EVM read gives for a transaction it did not read as the act. */
export type EvmWhy =
  | "not-found"
  | "reverted"
  | "authorization-not-used"
  | "transfer-not-found"
  | "binding-log-not-found"
  | "receive-policy-blocked"
  | "nonce-not-used";

/**
 * What an EVM read observed of the named transaction: settled at a mark, a reason read below the `finalized` mark
 * (pending) or at it (failed), or unreadable with its reason.
 */
export type EvmRead<Why extends string = EvmWhy> =
  | { state: "settled"; finality: EvmMark; blockNumber: bigint }
  | { state: "pending" | "failed"; why: Why }
  | { state: "unreadable"; reason: UnreadableReason };

/**
 * A reference with the option's payee, as a pairing's `reference` gives it: a refused `ref` first, then a refused
 * `payee`.
 */
export function withPayee<R extends object>(ref: R | Refusal, payee: string | Refusal): (R & { payee: string }) | Refusal {
  if (isRefusal(ref)) return ref;
  return isRefusal(payee) ? payee : { ...ref, payee };
}

/** The unreadable answer for a query that is not one `status` takes, with nothing read. */
const QUERY_UNPARSEABLE: EvmStatus = Object.freeze({ state: "unreadable", reason: "unparseable", foreign: [] });

/** The reason of a read the reader rejected: a `ReaderError` by its kind, any other rejection `transport`. */
export function rejected(e: unknown): UnreadableReason {
  if (!(e instanceof ReaderError)) return "transport";
  if (e.kind === "too-large") return "too-large";
  if (e.kind === "history") return "history-gap";
  return e.kind === "malformed" ? "unparseable" : "transport";
}

/** An EVM read that established nothing, for `reason`. */
export function unreadable(reason: UnreadableReason): { state: "unreadable"; reason: UnreadableReason } {
  return { state: "unreadable", reason };
}

/**
 * The reason a reader cannot read `ref`: one that is not an object (`transport`), or one for another network than the
 * ref's (`chain-mismatch`); undefined for a reader of the ref's network.
 */
export function readerFault(ref: { network?: unknown }, reader: unknown): UnreadableReason | undefined {
  if (!isObject(reader)) return "transport";
  return reader["network"] !== ref.network ? "chain-mismatch" : undefined;
}

/**
 * True for a query an EVM `status` takes: an act, a mark, and, where given, a search position of the form `EvmCursor`
 * and other acts. Any other member is not read: the position a read starts from is its reference's (`startOf`).
 */
export function isEvmQuery(q: unknown): q is EvmQuery<unknown> {
  if (!isObject(q)) return false;
  const { act, finality, search, others } = q;
  return (
    (act === "payment" || act === "agreement") &&
    EVM_MARKS.includes(finality as EvmMark) &&
    (search === undefined || isEvmCursor(search)) &&
    (others === undefined || (Array.isArray(others) && others.every(isObject)))
  );
}

/**
 * The member an EVM or Tempo reference takes for the position at issue its option states (read-status rule 4), from
 * what its protocol's `positionOf` read of that option, the seller's: `{ position }`, the block's number as a bigint
 * and its hash as the option states it, `0x` and 64 hex digits in lower case, where it states one; nothing where it
 * states none; and the refusal `positionOf` gave a malformed one.
 */
export function evmPosition(stated: IssuePosition | undefined | Refusal): { position?: AtIssue<bigint, Hex> } | Refusal {
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated) as AtIssue<bigint, Hex> | undefined;
  return position === undefined ? {} : { position };
}

/**
 * The block an EVM or Tempo read of `ref` starts after: the number of the position at issue the reference states
 * (`position`), which the pairing's `reference` takes from the option the payment answers, as the seller issued it
 * (read-status rule 4), and from nothing the caller of `status` gives. Undefined where the reference states none: the
 * read then has no position (read-status rule 18). Null where `position` is present and is not an object of `number`, a
 * bigint from 0 and below 2^64, and `hash`, 32 bytes as `0x` and 64 hex digits in lower case, the spelling the option
 * states it in (`isAtIssue`), which the read answers `unparseable`, with nothing read.
 */
export function startOf(ref: unknown): bigint | undefined | null {
  const p = isObject(ref) ? ref["position"] : undefined;
  if (p === undefined) return undefined;
  return isAtIssue(p, "eip155") ? p.number : null;
}

/**
 * The block the reader serves at the number of the position at issue, held to the position by its hash (read-status
 * rule 4): the block, where its hash is the one the position states; `mismatch` where the block has another, from which
 * a read proves nothing (`Facts.start` `mismatch`); and otherwise the reason the read of it did not complete: the
 * reason of one the reader rejects (`rejected`), `history-gap` where the endpoint does not hold the block among them,
 * and `unparseable` for an answer that names another block, or holds no timestamp or no hash of 32 bytes.
 */
export async function positionHeld(
  reader: { block(at: bigint): Promise<{ number: bigint; timestamp: bigint; hash: Hex }> },
  position: AtIssue<bigint, Hex>,
): Promise<{ readonly number: bigint; readonly timestamp: bigint } | "mismatch" | { readonly unreadable: UnreadableReason }> {
  let b: unknown;
  try {
    b = await reader.block(position.number);
  } catch (e) {
    return { unreadable: rejected(e) };
  }
  if (!isObject(b) || b["number"] !== position.number || typeof b["timestamp"] !== "bigint" || !isTxHash(b["hash"])) return { unreadable: "unparseable" };
  return b["hash"].toLowerCase() === position.hash.toLowerCase() ? { number: b["number"], timestamp: b["timestamp"] } : "mismatch";
}

/** The ledger of an EVM pairing at `coverage`: its marks in `EvmMark`'s order, `finalized` the final one; blocks by number. */
export function evmLedger(coverage: Coverage): Ledger<bigint, EvmMark> {
  return {
    coverage,
    final: "finalized",
    markOrder: (a, b) => EVM_MARKS.indexOf(a) - EVM_MARKS.indexOf(b),
    positionOrder: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  };
}

/**
 * The facts of an EVM read of the transaction `ref` names, `after` the block of the position at issue its reference
 * states (`startOf`), where it states one. Settled at a mark: that transaction, at its block and mark, succeeded,
 * carrying H, signed by the payer, of the pairing's kind and naming the payee, which consumed the single-use value.
 * Reverted: that transaction included with a failed result, which consumes no single-use value, at `finalized` where
 * the read reached that mark and at `latest` below it. Not found: nothing seen, the lookup read whole at coverage
 * `none`. Any other reason: the transaction is not an act that carries H, and nothing is seen. No read here reads the
 * single-use value or a search, and none shows the history. At coverage `full` the search for H is not made: its range
 * is unread (`search.whole` false), so no answer is `failed`. No call makes a search, so no call moves the read on: on
 * either coverage the facts give no range left (`search.rangeLeft` false; read-status rules 13 and 19). No read here
 * reads the latest head, so the facts give no `through`: at coverage `none`, where `decide` would answer `failed`,
 * `before-position`, for the transaction it names at or before that position, it answers `pending`,
 * `absence-unproven` (read-status rule 25). Where the reference states no position the read has none (`start`
 * `none`), and a lookup that does not find the transaction states no absence (read-status rule 18). The read reads the
 * logs the reference names and no member of the message the payer signed, so `presented` is `unshown`.
 */
export function evmFacts(
  read: EvmRead<string>,
  ref: { transaction: Hex },
  coverage: Coverage,
  after: bigint | undefined,
): Facts<bigint, EvmMark, EvmCursor> {
  const start = after === undefined ? { start: "none" as const } : {};
  // The read makes no search, and no call makes one: no range left (read-status rules 13 and 19).
  const search = (whole: boolean) => ({ whole, rangeLeft: false });
  if (read.state === "unreadable") return { unreadable: read.reason, seen: [], search: search(false), history: false };
  const row = { transaction: ref.transaction, carries: true, party: "payer", kind: "same", account: "payee", presented: "unshown" } as const;
  if (read.state === "settled") {
    const seen = { ...row, position: read.blockNumber, mark: read.finality, result: "succeeded", consumed: true } as const;
    return { seen: [seen], search: search(false), history: false, ...start };
  }
  if (read.why === "reverted") {
    const mark: EvmMark = read.state === "failed" ? "finalized" : "latest";
    return { seen: [{ ...row, mark, result: "failed", consumed: false }], search: search(false), history: false, ...start };
  }
  return { seen: [], search: search(read.why === "not-found" && coverage === "none"), history: false, ...start };
}

/**
 * The answer the profile `read-status` gives for an EVM read at `coverage` (`evmFacts`), from the position at issue
 * `ref` states (`startOf`), or the query's own fault: a query that is not an object naming the act is `unreadable`,
 * `unparseable`, as `decide` answers it, and so is a reference whose `position` is out of form.
 */
export function evmAnswer(
  read: EvmRead<string>,
  ref: { transaction: Hex; position?: AtIssue<bigint, Hex> },
  query: EvmQuery<unknown>,
  coverage: Coverage,
): EvmStatus {
  const start = startOf(ref);
  if (start === null) return QUERY_UNPARSEABLE;
  return decide(evmFacts(read, ref, coverage, start), fromReference(query, start), evmLedger(coverage));
}

/**
 * A status read through `read` at `coverage`: a query that is not one `status` takes, or a reference whose `position`
 * is out of form (`startOf`), is unreadable `unparseable`, with nothing read; otherwise the profile's answer for what
 * `read` observed (`evmAnswer`, from `evmFacts`).
 */
export function evmStatusOf<Ref extends { transaction: Hex; position?: AtIssue<bigint, Hex> }>(
  read: (ref: Ref, reader: EvmReader) => Promise<EvmRead<string>>,
  coverage: Coverage,
): (ref: Ref, reader: EvmReader, query: EvmQuery<Ref>) => Promise<EvmStatus> {
  return async (ref, reader, query) => {
    if (!isEvmQuery(query) || startOf(ref) === null) return QUERY_UNPARSEABLE;
    return evmAnswer(await read(ref, reader), ref, query, coverage);
  };
}

/**
 * Recovers the hash from a settlement transaction alone: the one distinct nonce among the `AuthorizationUsed` logs that
 * the option's `asset` emitted in it; none is `evm/no-authorization-use`, and more than one `evm/ambiguous`. A failed
 * read, a reader answer that is neither `null` nor a receipt, a receipt that names another transaction than `tx`, or a
 * receipt holding a log that is not an object with a string `address`, an array of string `topics` and a string `data`,
 * is `evm/unreadable`; no receipt (`null`) is `evm/not-found`. A reverted transaction is `evm/reverted`. A revert,
 * `evm/no-authorization-use` and `evm/ambiguous` are given only where the receipt's block is at or below the reader's
 * `finalized` mark; above it, or where that mark cannot be read, each is `evm/not-final`, a read to repeat: a block
 * above the mark can be replaced by one in which the transaction succeeds or holds other logs, and a refusal names no
 * mark. The mark is read only for those. An input or reader that is not an object, a reader for another network, a `tx`
 * that is not a 32-byte hash, or an option whose `asset` is not an address, is `evm/wrong-reader`, and an `asset` whose
 * letters mix cases and are not its EIP-55 checksum `eip155/address-checksum`, each with nothing read. At most two
 * calls.
 */
export async function eip3009Recover(
  input: RecoverInput<Eip155, PaymentRequirements>,
  reader: EvmReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("evm/wrong-reader");
  if (normalHash(input.tx) === null) return refusal("evm/wrong-reader");
  const asset: unknown = isObject(input.option) ? input.option.asset : undefined;
  if (!isAddress(asset)) return checksumRefusal(asset) ?? refusal("evm/wrong-reader");
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(input.tx as Hex);
  } catch {
    return refusal("evm/unreadable");
  }
  if (receipt === null) return refusal("evm/not-found");
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, input.tx) || !receipt.logs.every(isLog)) return refusal("evm/unreadable");
  if (receipt.status === 0) {
    const read = await failedAt(receipt.blockNumber, "reverted", reader);
    return read.state === "failed" ? refusal("evm/reverted") : refusal("evm/not-final");
  }

  const found = new Set<AtrHash>();
  for (const log of receipt.logs) {
    const nonce = authorizationUse(log, asset);
    if (nonce === undefined) continue;
    const h = normalHash(nonce);
    if (h === null) return refusal("evm/unreadable");
    found.add(h);
  }
  if (found.size !== 1 && !(await finalAt(receipt.blockNumber, reader))) return refusal("evm/not-final");
  if (found.size === 0) return refusal("evm/no-authorization-use");
  if (found.size > 1) return refusal("evm/ambiguous");
  return [...found][0]!;
}

/**
 * The authorizers (topic 1, lowercase) of the logs that carry `binding` with exactly three topics: for an
 * `AuthorizationUsed` binding, the accounts whose authorization with that nonce the transaction used.
 */
function authorizersOf(logs: readonly EvmLog[], binding: NonNullable<EvmRef["bindingLog"]>): Hex[] {
  const out: Hex[] = [];
  for (const log of logs) {
    if (typeof log !== "object" || log === null || !Array.isArray(log.topics) || log.topics.length !== 3) continue;
    if (!carriesBinding(log, binding)) continue;
    const a = topicAddress(log.topics[1]);
    if (a !== undefined) out.push(a);
  }
  return out;
}

/**
 * The transfers that the uses of `binding`, `AuthorizationUsed` logs with exactly three topics, produced, paired as
 * `eip3009Status` states: for each use, the first log from its authorizer that `t` names by emitter and topic after it
 * and before the next `AuthorizationUsed` from the binding's emitter, or, only when there is none, the last such log
 * after the previous one and before the use. Only the paired transfers whose named fields hash to `t`'s digest count.
 */
async function pairedTransfers(
  logs: readonly EvmLog[],
  binding: NonNullable<EvmRef["bindingLog"]>,
  t: TransferLog,
): Promise<{ from: Hex; to: Hex; value: bigint }[]> {
  const isUse = (i: number) => authorizationUse(logs[i]!, binding.address) !== undefined;
  const transferFrom = (i: number, authorizer: Hex) => {
    const log = logs[i];
    if (typeof log !== "object" || log === null || !Array.isArray(log.topics)) return undefined;
    const p = transferParts(log, t.address, t.topic0);
    return p !== undefined && p.from === authorizer ? p : undefined;
  };
  const out: { from: Hex; to: Hex; value: bigint }[] = [];
  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    if (typeof log !== "object" || log === null || !Array.isArray(log.topics) || log.topics.length !== 3) continue;
    if (!carriesBinding(log, binding)) continue;
    const authorizer = topicAddress(log.topics[1]);
    if (authorizer === undefined) continue;
    let paired: { from: Hex; to: Hex; value: bigint } | undefined;
    for (let j = i + 1; paired === undefined && j < logs.length && !isUse(j); j++) paired = transferFrom(j, authorizer);
    for (let j = i - 1; paired === undefined && j >= 0 && !isUse(j); j--) paired = transferFrom(j, authorizer);
    if (paired !== undefined && (await identifies(paired, t))) out.push(paired);
  }
  return out;
}

/** The nonce topic of an `AuthorizationUsed` log emitted by `asset`, or undefined for any other log. */
function authorizationUse(log: { address: Hex; topics: readonly Hex[] }, asset: Hex): Hex | undefined {
  if (typeof log !== "object" || log === null) return undefined;
  if (typeof log.address !== "string" || typeof asset !== "string") return undefined;
  if (log.address.toLowerCase() !== asset.toLowerCase()) return undefined;
  if (!Array.isArray(log.topics) || log.topics.length !== 3) return undefined;
  if (!hashEquals(log.topics[0]!, AUTHORIZATION_USED_TOPIC)) return undefined;
  return log.topics[2];
}

/**
 * True for a receipt with a transaction hash of 32 bytes in hex, a 0 or 1 status, a bigint block number and a list of
 * logs.
 */
export function isReceipt(r: unknown): r is EvmReceipt {
  if (typeof r !== "object" || r === null) return false;
  const { transactionHash, status, blockNumber, logs } = r as Record<string, unknown>;
  return isTxHash(transactionHash) && (status === 0 || status === 1) && typeof blockNumber === "bigint" && Array.isArray(logs);
}

/**
 * Whether an answer read by a transaction's hash names the transaction asked: `named`, the hash the answer names its
 * transaction by (a receipt's `transactionHash`, a transaction's `hash`), and `asked` are each 32 bytes in hex, and
 * equal but for case. An answer that names another transaction, as a node, a proxy or a batched answer matched to
 * another request can give it, is out of the reader's form: each read takes it as it takes any answer out of form, and
 * never classifies another transaction as the one asked.
 */
export function namesAsked(named: unknown, asked: unknown): boolean {
  return isTxHash(named) && isTxHash(asked) && named.toLowerCase() === asked.toLowerCase();
}

async function mark(reader: EvmReader, tag: "safe" | "finalized"): Promise<bigint | null> {
  try {
    const n = await reader.blockNumber(tag);
    return typeof n === "bigint" ? n : null;
  } catch {
    return null;
  }
}

function addressBytes(a: Hex): Uint8Array {
  const out = new Uint8Array(20);
  for (let i = 0; i < 20; i++) out[i] = Number.parseInt(a.slice(2 + 2 * i, 4 + 2 * i), 16);
  return out;
}

// ── EVM breadth: Permit2, the commerce-payments escrow, MetaMask's DelegationManager, and the generic settlement read.

/** keccak256("Transfer(address,address,uint256)") */
export const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef" as const;
export const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
export const EXACT_PERMIT2_PROXY = "0x402085c248EeA27D92E8b30b2C58ed07f9E20001" as const;
export const UPTO_PERMIT2_PROXY = "0x4020A4f3b7b90ccA423B9fabCc0CE57C6C240002" as const;
/** The commerce-payments escrow's two deployments: the escrow, its two token collectors, and `PaymentCharged`'s topic. */
export const ESCROW: {
  readonly [d in "v1.1" | "v1.0"]: { escrow: Hex; eip3009Collector: Hex; permit2Collector: Hex; chargedTopic: Hex };
} = Object.freeze({
  "v1.1": Object.freeze({
    escrow: "0xf96815976523E00e65Be8f34cA5e64b4f41EB19c",
    eip3009Collector: "0x8612dfdc421f80336cd14E8EF9cb1E765dB5ab88",
    permit2Collector: "0xD69831Aed5bfe262067ec4c751f4F830EcdD446e",
    chargedTopic: "0x137b0e73e4453f43c2e1ad2552980a0e0c7e988764619974ca26d37a7159940c",
  }),
  "v1.0": Object.freeze({
    escrow: "0xBdEA0D1bcC5966192B070Fdf62aB4EF5b4420cff",
    eip3009Collector: "0x0E3dF9510de65469C4518D7843919c0b8C7A7757",
    permit2Collector: "0x992476B9Ee81d52a5BdA0622C333938D0Af0aB26",
    chargedTopic: "0x943ae4341dd799d7aeedc501f616cd26b134639e0bc2ec059581ba3ebbf1e7d0",
  }),
});
export const PAYMENT_AUTHORIZED_TOPIC = "0x1c81fb2e3bab27f6bb09bee9a0dddf61600b7cbaf2c12683e4864e0cbdb9d284" as const;
export const PAYMENT_INFO_TYPEHASH = "0xae68ac7ce30c86ece8196b61a7c486d8f0061f575037fbd34e7fe4e2820c6591" as const;
export const SALT_BINDING_TYPEHASH = "0x8a2a7e41a0bda000ded071ff38b79401d2603e1826516ff2635b11fe9e30877f" as const;
/** MetaMask's reference DelegationManager, v1.3.0, at one CREATE2 address. */
export const DELEGATION_MANAGER = "0xdb9B1e94B5b69Df7e401DDbedE43491141047dB3" as const;
/**
 * The chain ids on which an `erc7710` payment through `DELEGATION_MANAGER` is read at the salt level,
 * `x402/exact/eip155/erc7710-salt`; on any other chain that pairing refuses it with `x402/manager-not-reference`.
 */
export const DELEGATION_MANAGER_CHAINS: readonly number[] = Object.freeze([
  1, 10, 56, 97, 100, 130, 137, 143, 146, 1155, 1301, 1328, 1329, 2020, 2021, 4114, 4217, 4663, 5000, 5003, 5042, 5115,
  6342, 6343, 8453, 10143, 10200, 13579, 14601, 42161, 42170, 42220, 42431, 46630, 50312, 57073, 59141, 59144, 80002,
  80069, 80094, 84532, 421614, 560048, 737373, 747474, 763373, 5042002, 11142220, 11155111, 11155420,
]);
export const REDEEMED_DELEGATION_TOPIC = "0x40dadaa36c6c2e3d7317e24757451ffb2d603d875f0ad5e92c5dd156573b1873" as const;
/** Where a Tempo receive policy sends a blocked transfer. */
export const RECEIVE_POLICY_GUARD = "0xb10c000000000000000000000000000000000000" as const;
/** The DelegationManager's wildcard delegate. */
const ANY_DELEGATE = "0x0000000000000000000000000000000000000a11";

const MAX_CONTEXT_BYTES = 32_768;
const MAX_DELEGATIONS = 8;
const MAX_CAVEATS = 16;
const MAX_ABI_BYTES = 8192;

export interface Delegation {
  delegate: Hex;
  delegator: Hex;
  authority: Hex;
  caveats: { enforcer: Hex; terms: Hex; args: Hex }[];
  salt: Hex;
  signature: Hex;
}

/**
 * Decodes `abi.encode(Delegation[])` of at most 32 KiB, strictly: the input is a non-empty multiple of 32 bytes, every
 * offset and length word lies inside it at a 32-byte-aligned position, every offset is a multiple of 32, address words
 * carry 12 zero bytes, and there are at most 8 delegations, 16 caveats each, and 8 KiB per `bytes`; the padding after a
 * `bytes` value is not read. The array is returned in the input's order, leaf first. An empty array decodes to `[]`.
 */
export function decodePermissionContext(ctx: Hex): Delegation[] | Refusal {
  const b = bytesOf(ctx, MAX_CONTEXT_BYTES);
  if (b === undefined || b.length === 0 || b.length % 32 !== 0) return refusal("evm/field-malformed");
  const out = readDelegations(b);
  return out ?? refusal("evm/field-malformed");
}

function readDelegations(b: Uint8Array): Delegation[] | undefined {
  const word = (pos: number): Uint8Array | undefined =>
    pos % 32 === 0 && pos >= 0 && pos + 32 <= b.length ? b.subarray(pos, pos + 32) : undefined;
  const num = (pos: number): number | undefined => {
    const w = word(pos);
    if (w === undefined) return undefined;
    const v = uintOf(w);
    return v < BigInt(b.length) ? Number(v) : undefined;
  };
  const offset = (base: number, pos: number): number | undefined => {
    const o = num(pos);
    if (o === undefined || o % 32 !== 0) return undefined;
    const at = base + o;
    return at < b.length ? at : undefined;
  };
  const address = (pos: number): Hex | undefined => {
    const w = word(pos);
    return w === undefined ? undefined : addressOfWord(w);
  };
  const bytesAt = (at: number | undefined): Hex | undefined => {
    if (at === undefined) return undefined;
    const len = num(at);
    if (len === undefined || len > MAX_ABI_BYTES) return undefined;
    const end = at + 32 + len;
    if (end > b.length) return undefined;
    return hexOf(b.subarray(at + 32, end));
  };

  const arr = offset(0, 0);
  if (arr === undefined) return undefined;
  const count = num(arr);
  if (count === undefined || count > MAX_DELEGATIONS) return undefined;
  const heads = arr + 32;
  const out: Delegation[] = [];
  for (let i = 0; i < count; i++) {
    const t = offset(heads, heads + 32 * i);
    if (t === undefined) return undefined;
    const delegate = address(t);
    const delegator = address(t + 32);
    const authority = word(t + 64);
    const caveatsAt = offset(t, t + 96);
    const salt = word(t + 128);
    const signature = bytesAt(offset(t, t + 160));
    if (delegate === undefined || delegator === undefined || authority === undefined) return undefined;
    if (caveatsAt === undefined || salt === undefined || signature === undefined) return undefined;
    const n = num(caveatsAt);
    if (n === undefined || n > MAX_CAVEATS) return undefined;
    const caveats: Delegation["caveats"] = [];
    for (let j = 0; j < n; j++) {
      const c = offset(caveatsAt + 32, caveatsAt + 32 + 32 * j);
      if (c === undefined) return undefined;
      const enforcer = address(c);
      const terms = bytesAt(offset(c, c + 32));
      const args = bytesAt(offset(c, c + 64));
      if (enforcer === undefined || terms === undefined || args === undefined) return undefined;
      caveats.push({ enforcer, terms, args });
    }
    out.push({ delegate, delegator, authority: hexOf(authority), caveats, salt: hexOf(salt), signature });
  }
  return out;
}

/**
 * the core's `hash` over the fields present, in the order `from`, `to`, `value`: 20, 20 and 32 bytes, the value as a
 * big-endian uint256. `authorizationIdDigest(from, to, value)` equals `transferDigest({from, to, value})`.
 */
export async function transferDigest(v: { from?: Hex; to?: Hex; value?: bigint }): Promise<Hex | Refusal> {
  if (!isObject(v)) return refusal("evm/field-malformed");
  const parts: Uint8Array[] = [];
  if (v.from !== undefined) {
    if (!isAddress(v.from)) return checksumRefusal(v.from) ?? refusal("evm/field-malformed");
    parts.push(bytesOf(v.from)!);
  }
  if (v.to !== undefined) {
    if (!isAddress(v.to)) return checksumRefusal(v.to) ?? refusal("evm/field-malformed");
    parts.push(bytesOf(v.to)!);
  }
  if (v.value !== undefined) {
    if (!isUint256(v.value)) return refusal("evm/amount-malformed");
    parts.push(uintWord(v.value));
  }
  return hash(concat(parts));
}

export type TransferIdentity = "from,to,value" | "from,to" | "from" | "to,value" | "to";

/** A token transfer, identified by the core's `hash` over the fields `identity` names (see `transferDigest`). */
export interface TransferLog {
  address: Hex;
  topic0: Hex;
  identity: TransferIdentity;
  digest: Hex;
}

/**
 * The signed pull authorization of a payment that has not landed, as the chain records its use: what a settlement
 * reader needs to decide, with `authorizationUsed` and the payment's authorizer, whether it executed or can still
 * execute.
 * - `eip3009`: the token `at` answers `authorizationState(authorizer, nonce)`, true once the authorization is used. It
 *   executes only in a block whose timestamp is below `deadline` (EIP-3009's `validBefore`).
 * - `permit2`: the Permit2 deployment `at` answers `nonceBitmap(authorizer, nonce >> 8)`, whose bit `nonce & 0xff` is
 *   set once the nonce is used. The permit executes only in a block whose timestamp is at most `deadline`.
 */
export interface PullAuthorization {
  scheme: "eip3009" | "permit2";
  /** The contract that records the nonce's use: the token for `eip3009`, the Permit2 deployment for `permit2`. */
  at: Hex;
  /** The nonce the payer signed, as that contract records it: `0x` and 64 lowercase hex digits. */
  nonce: Hex;
  /** The signed time bound, in decimal Unix seconds. */
  deadline: string;
  /** The token the authorization moves. */
  asset: Hex;
}

/** The read keys for a later settlement read of an EVM payment, and nothing else. */
export interface EvmRef {
  network: Eip155 | HederaNetwork;
  /** Decimal Unix seconds after which the payment can no longer execute. */
  settleBy?: string;
  /** The log carrying H or its commitment: in topic `index`, or in 32-byte data word `dataWord`. */
  bindingLog?: { address: Hex; topic0: Hex; value: Hex } & ({ index: 1 | 2 | 3 } | { dataWord: number });
  /** The token transfer this payment made, identified by the digest of the named fields. */
  transferLog?: TransferLog;
  /** The log filter that finds the transaction when none is named; absent, only a named transaction is read. */
  search?: { address: Hex; topics: readonly (Hex | null)[] };
  /** The signed pull authorization and where the chain records its use, where the pairing's reference records one. */
  authorization?: PullAuthorization;
  /** The option's payee, which `reference` takes from the option the payment answers. */
  payee: string;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a block
   * number and that block's hash. The pairing's `reference` takes it from that option alone, and `status` starts its
   * read from it (`startOf`); absent where the option states none.
   */
  position?: AtIssue<bigint, Hex>;
}

/**
 * Reads the named transaction, and answers as the profile `read-status` does for what it observed, at coverage `full`:
 * the ref names the log that carries H. The read is settled when the receipt succeeded and each log the ref names is
 * present, emitted by the named contract: the binding log with `value` in its topic or data word, and the transfer log
 * whose named fields hash to the digest. Where the binding log is EIP-3009's `AuthorizationUsed` and the transfer log
 * names `from`, the two are one authorization's, paired as `eip3009Status` pairs them: the transfer is the one paired
 * with a use of the binding's value, from its authorizer (topic 1). Where the binding log and the transfer log name one
 * event of one contract, as Tempo's `TransferWithMemo` carries the memo and the transfer together, they are one log:
 * the transfer counts only from a log that carries the binding. Where the binding log is the DelegationManager's
 * `RedeemedDelegation`, only a leaf's log carries it: one whose delegate (data word 1) is the redeemer (topic 2) or the
 * wildcard delegate, as `redeemedLeafRecover` reads it. The transfer's `from` is then that leaf's root delegator
 * (topic 1); two leaves of one root delegator redeemed in one transaction are read alike, so one transfer from it counts
 * for either. Settled carries the highest finality mark reached and the receipt's block as the position: the act at that
 * mark, `settled` at or above the finality asked for and `below-mark` under it. A receipt the reader does not hold, a
 * reverted one, a missing log, and a transfer a Tempo receive policy sent to `RECEIVE_POLICY_GUARD` are no act, and
 * with no search for H yet answer `pending` `search-incomplete`, with no range left (`rangeLeft` false), since no call
 * makes that search: no answer is `failed`, with a position at issue (`position`, `startOf`) or with none, and every
 * `pending` answer states no range left, `below-mark` included. A reader that rejects is unreadable by its error
 * (`rejected`), a reader for another network `chain-mismatch`, and a ref whose `transaction` is not a 32-byte hash, or
 * whose `bindingLog` or `transferLog` is present and not of the form a reference writes, a malformed reader answer, a
 * receipt that names another transaction than the ref's among them, a ref whose `position` is out of form (`startOf`),
 * or a query that is not one `status` takes, `unparseable`, with nothing read for a ref's position or a query. At most
 * three calls.
 */
export async function evmStatus(
  ref: EvmRef & { transaction: Hex },
  reader: EvmReader,
  query: EvmQuery<EvmRef & { transaction: Hex }>,
): Promise<EvmBreadthStatus> {
  return evmAnswerFull(ref, reader, query);
}

const evmAnswerFull = evmStatusOf(readEvm, "full");

/**
 * What `evmStatus` reads of the named transaction: settled at the highest mark reached where the logs the ref names are
 * there, and otherwise the reason, failed where the receipt's block is at or below the reader's `finalized` mark and
 * pending above it or where that mark cannot be read. A failed read is no `failed` answer: `evmStatus` answers it
 * `pending`, `search-incomplete`, as it answers every read that finds no act.
 */
export async function readEvm(ref: EvmRef & { transaction: Hex }, reader: EvmReader): Promise<EvmRead> {
  const read = await matchedTransfers(ref, reader);
  if (!("receipt" in read)) return read;
  return settledAt(read.receipt.blockNumber, reader);
}

/**
 * The `status` of a Permit2 pairing at `coverage`: it reads the named transaction as a Permit2 payment and answers as
 * the profile `read-status` does for what it observed. The read makes `evmStatus`'s checks, then reads the permit in
 * the transaction and Permit2's record of its nonce. The ref's `authorization` must be a `permit2` one and its
 * `transferLog` must name `from`, else unreadable `unparseable`. The transaction (`eth_getTransactionByHash`) must carry
 * the permit's nonce, `authorization.nonce`, as 32 bytes at any byte offset of its input: a direct call to the proxy, a
 * batched call and an ERC-4337 bundle place it at different offsets. Then, where `from` is the matched transfer's,
 * `nonceBitmap(from, nonce >> 8)` on `authorization.at` must have bit `nonce & 0xff` set at the receipt's block and
 * unset at the block before it, so that the nonce is spent in that block. A transaction the node does not hold, one
 * without the nonce, and a nonce unused at the receipt's block or used before it are no act, and with no search for H
 * yet answer `pending` `search-incomplete`, as `evmStatus`'s reasons do. A reader that rejects is unreadable by its
 * error (`rejected`), and a transaction that names another than the ref's, an input that is not hex bytes or a
 * `nonceBitmap` answer that is not one word `unparseable`.
 * A payer who writes the nonce into a transaction of its own that makes the reference's transfer, and uses the nonce in
 * the same block, by spending the permit or by invalidating the nonce, is read as paying. At most six calls.
 */
export function permit2Status(
  coverage: Coverage,
): (ref: EvmRef & { transaction: Hex }, reader: EvmReader, query: EvmQuery<EvmRef & { transaction: Hex }>) => Promise<EvmBreadthStatus> {
  return evmStatusOf(readPermit2, coverage);
}

async function readPermit2(ref: EvmRef & { transaction: Hex }, reader: EvmReader): Promise<EvmRead> {
  if (!isObject(ref)) return unreadable("unparseable");
  const auth = ref.authorization;
  if (!isPullAuthorization(auth) || auth.scheme !== "permit2" || !isTransferLog(ref.transferLog)) {
    return unreadable("unparseable");
  }
  if (!ref.transferLog.identity.split(",").includes("from")) return unreadable("unparseable");
  const read = await matchedTransfers(ref, reader);
  if (!("receipt" in read)) return read;
  const block = read.receipt.blockNumber;
  const carried = await inputCarries(ref.transaction, auth.nonce, reader);
  if (carried !== true) return carried === false ? failedAt(block, "nonce-not-used", reader) : carried;
  const owners = [...new Set(read.transfers.map((t) => t.from))];
  let used = false;
  for (const owner of owners) {
    const after = await usedAt(ref, owner, block, reader);
    if (typeof after !== "boolean") return unreadable(isRefusal(after) ? "unparseable" : after.unreadable);
    if (!after) continue;
    const before = block === 0n ? false : await usedAt(ref, owner, block - 1n, reader);
    if (typeof before !== "boolean") return unreadable(isRefusal(before) ? "unparseable" : before.unreadable);
    if (!before) {
      used = true;
      break;
    }
  }
  if (!used) return failedAt(block, "nonce-not-used", reader);
  return settledAt(block, reader);
}

/**
 * Whether the named transaction's input holds `word` (32 bytes) at any byte offset, by `eth_getTransactionByHash`; a
 * transaction the node does not hold is pending `not-found`, a rejected read unreadable by its error, and a malformed
 * answer, one that names another transaction among them, unreadable `unparseable`.
 */
async function inputCarries(
  transaction: Hex,
  word: Hex,
  reader: EvmReader,
): Promise<boolean | { state: "pending"; why: "not-found" } | { state: "unreadable"; reason: UnreadableReason }> {
  let tx: EvmTransaction | null;
  try {
    tx = await reader.transaction(transaction);
  } catch (e) {
    return unreadable(rejected(e));
  }
  if (tx === null) return { state: "pending", why: "not-found" };
  const input = isObject(tx) && namesAsked(tx.hash, transaction) ? bytesOf(tx.input) : undefined;
  const w = bytesOf(word);
  if (input === undefined || w === undefined || w.length !== 32) return unreadable("unparseable");
  next: for (let i = 0; i + 32 <= input.length; i++) {
    for (let j = 0; j < 32; j++) if (input[i + j] !== w[j]) continue next;
    return true;
  }
  return false;
}

/**
 * The receipt of the named transaction and the transfers in it that the ref's `transferLog` identifies, once the
 * checks `evmStatus` makes before its finality marks hold; otherwise the status those checks give, a failed one through
 * `failedAt`.
 */
async function matchedTransfers(
  ref: EvmRef & { transaction: Hex },
  reader: EvmReader,
): Promise<{ receipt: EvmReceipt; transfers: { from: Hex; to: Hex; value: bigint }[] } | EvmRead> {
  if (!isObject(ref)) return unreadable("unparseable");
  const fault = readerFault(ref, reader);
  if (fault !== undefined) return unreadable(fault);
  if (normalHash(ref.transaction) === null) return unreadable("unparseable");
  if (ref.bindingLog !== undefined && !isBindingLog(ref.bindingLog)) return unreadable("unparseable");
  if (ref.transferLog !== undefined && !isTransferLog(ref.transferLog)) return unreadable("unparseable");
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(ref.transaction);
  } catch (e) {
    return unreadable(rejected(e));
  }
  if (receipt === null) return { state: "pending", why: "not-found" };
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, ref.transaction) || !receipt.logs.every(isLog)) return unreadable("unparseable");
  if (receipt.status === 0) return failedAt(receipt.blockNumber, "reverted", reader);

  let missing: "binding-log-not-found" | "transfer-not-found" | undefined;
  let transfers: { from: Hex; to: Hex; value: bigint }[] = [];
  const binding = ref.bindingLog;
  const redemption = binding !== undefined && sameBytes(binding.topic0, REDEEMED_DELEGATION_TOPIC);
  const carriers =
    binding === undefined ? [] : receipt.logs.filter((l) => carriesBinding(l, binding) && (!redemption || isLeaf(l)));
  if (binding !== undefined && carriers.length === 0) {
    missing = "binding-log-not-found";
  } else if (ref.transferLog !== undefined) {
    const t = ref.transferLog;
    const oneLog = binding !== undefined && sameAddress(binding.address, t.address) && sameBytes(binding.topic0, t.topic0);
    transfers =
      binding !== undefined && pairsAuthorization(binding, t)
        ? await pairedTransfers(receipt.logs, binding, t)
        : await transfersOf(oneLog ? carriers : receipt.logs, t);
    if (redemption) {
      const roots = new Set(carriers.map((l) => topicAddress(l.topics[1])));
      transfers = transfers.filter((t) => roots.has(t.from));
    }
    if (transfers.length === 0) missing = "transfer-not-found";
  }
  if (missing !== undefined) {
    const token = ref.transferLog?.address ?? ref.bindingLog?.address;
    if (token !== undefined && receipt.logs.some((l) => isGuardTransfer(l, token))) {
      return failedAt(receipt.blockNumber, "receive-policy-blocked", reader);
    }
    return failedAt(receipt.blockNumber, missing, reader);
  }
  return { receipt, transfers };
}

/** True where the binding log is `AuthorizationUsed` with its nonce in topic 2 and the transfer log names `from`. */
function pairsAuthorization(b: NonNullable<EvmRef["bindingLog"]>, t: TransferLog): boolean {
  return sameBytes(b.topic0, AUTHORIZATION_USED_TOPIC) && "index" in b && b.index === 2 &&
    t.identity.split(",").includes("from");
}

/** keccak256("authorizationState(address,bytes32)")[0..4] */
export const AUTHORIZATION_STATE_SELECTOR = "0xe94a0102" as const;
/** keccak256("nonceBitmap(address,uint256)")[0..4] */
export const NONCE_BITMAP_SELECTOR = "0x4fe02b44" as const;

/**
 * Whether `authorizer` had used the payment's pull authorization, `ref.authorization`, in the state after block
 * `block`: one `eth_call` to `authorization.at`, of `authorizationState(authorizer, nonce)` for `eip3009`, or of
 * `nonceBitmap(authorizer, nonce >> 8)` for `permit2`, whose bit `nonce & 0xff` is then read. A reader for another
 * network than `ref.network` is `evm/wrong-reader`. A failed call, or an answer that is not one 32-byte word (for
 * `eip3009`, one holding 0 or 1), is `evm/unreadable`. A ref with no well-formed `authorization`, an authorizer that
 * is not an address, or a block that is not a non-negative bigint is `evm/field-malformed`, and an authorizer, or an
 * address of the authorization, whose letters mix cases and are not its EIP-55 checksum `eip155/address-checksum`.
 */
export async function authorizationUsed(
  ref: Pick<EvmRef, "network" | "authorization">,
  authorizer: Hex,
  block: bigint,
  reader: EvmReader,
): Promise<boolean | Refusal> {
  const used = await usedAt(ref, authorizer, block, reader);
  return typeof used === "object" && "unreadable" in used ? refusal("evm/unreadable") : used;
}

/**
 * `authorizationUsed`'s read, with the reason of a call that did not give an answer: a rejected call by its error
 * (`rejected`), an answer out of form `unparseable`.
 */
async function usedAt(
  ref: Pick<EvmRef, "network" | "authorization">,
  authorizer: Hex,
  block: bigint,
  reader: EvmReader,
): Promise<boolean | Refusal | { unreadable: UnreadableReason }> {
  if (typeof ref !== "object" || ref === null) return refusal("evm/field-malformed");
  const auth: unknown = ref.authorization;
  if (!isPullAuthorization(auth)) {
    return (isPullScheme(auth) ? checksumRefusal(auth.at, auth.asset) : undefined) ?? refusal("evm/field-malformed");
  }
  if (!isAddress(authorizer) || typeof block !== "bigint" || block < 0n) return checksumRefusal(authorizer) ?? refusal("evm/field-malformed");
  if (typeof reader !== "object" || reader === null || reader.network !== ref.network) return refusal("evm/wrong-reader");
  const nonce = BigInt(auth.nonce);
  const data =
    auth.scheme === "eip3009"
      ? hexOf(concat([bytesOf(AUTHORIZATION_STATE_SELECTOR)!, addressWord(authorizer), uintWord(nonce)]))
      : hexOf(concat([bytesOf(NONCE_BITMAP_SELECTOR)!, addressWord(authorizer), uintWord(nonce >> 8n)]));
  let answer: unknown;
  try {
    answer = await reader.call(auth.at, data, block);
  } catch (e) {
    return { unreadable: rejected(e) };
  }
  const word = bytesOf(answer, 32);
  if (word === undefined || word.length !== 32) return { unreadable: "unparseable" };
  const v = uintOf(word);
  if (auth.scheme === "eip3009") return v <= 1n ? v === 1n : { unreadable: "unparseable" };
  return ((v >> (nonce & 0xffn)) & 1n) === 1n;
}

/** True for an object whose `scheme` is one a `PullAuthorization` names. */
function isPullScheme(a: unknown): a is Record<string, unknown> {
  return isObject(a) && (a["scheme"] === "eip3009" || a["scheme"] === "permit2");
}

/** True for a `PullAuthorization` whose members are well formed. */
function isPullAuthorization(a: unknown): a is PullAuthorization {
  if (!isPullScheme(a)) return false;
  const { at, nonce, deadline, asset } = a;
  return (
    isAddress(at) &&
    isAddress(asset) &&
    typeof nonce === "string" &&
    /^0x[0-9a-f]{64}$/.test(nonce) &&
    uint256Of(deadline) !== undefined
  );
}

/** True for a binding log with an address, a 32-byte `topic0` and `value`, and a topic index 1–3 or a data word. */
function isBindingLog(b: unknown): b is NonNullable<EvmRef["bindingLog"]> {
  if (typeof b !== "object" || b === null) return false;
  const r = b as Record<string, unknown>;
  const word = r["dataWord"];
  const at = "index" in r ? [1, 2, 3].includes(r["index"] as number) : Number.isSafeInteger(word) && (word as number) >= 0;
  return isAddress(r["address"]) && bytesOf(r["topic0"])?.length === 32 && bytesOf(r["value"])?.length === 32 && at;
}

/** True for a `TransferLog` whose members are well formed. */
function isTransferLog(t: unknown): t is TransferLog {
  if (typeof t !== "object" || t === null) return false;
  const { address, topic0, identity, digest } = t as Record<string, unknown>;
  return (
    isAddress(address) &&
    bytesOf(topic0)?.length === 32 &&
    ["from,to,value", "from,to", "from", "to,value", "to"].includes(identity as string) &&
    bytesOf(digest)?.length === 32
  );
}

/**
 * A failure read from a receipt in block `at`: failed `why` where `at` is at or below the reader's `finalized` mark,
 * else pending `why`. A block above that mark can be replaced, and a failed answer names no mark, so it is given only
 * at the highest the reader names; a failed mark read counts as not reached. One call.
 */
export async function failedAt<W extends string>(
  at: bigint,
  why: W,
  reader: EvmReader,
): Promise<{ state: "failed"; why: W } | { state: "pending"; why: W }> {
  return (await finalAt(at, reader)) ? { state: "failed", why } : { state: "pending", why };
}

/**
 * Whether block `at` is at or below the reader's `finalized` mark, where a verdict read from a receipt in that block,
 * which names no mark, is given; a failed mark read counts as not reached. One call.
 */
export async function finalAt(at: bigint, reader: EvmReader): Promise<boolean> {
  const finalized = await mark(reader, "finalized");
  return finalized !== null && finalized >= at;
}

/**
 * A failure read from the receipt `settled` read: failed `why` where `settled` reached the `finalized` mark, as
 * `failedAt` requires, else pending `why`. No call.
 */
export function failedIfFinal<W extends string>(
  settled: EvmRead<string> & { state: "settled" },
  why: W,
): { state: "failed"; why: W } | { state: "pending"; why: W } {
  return settled.finality === "finalized" ? { state: "failed", why } : { state: "pending", why };
}

/** Settled at the highest finality mark whose block is at or above `at`; a failed mark read counts as not reached. */
export async function settledAt(at: bigint, reader: EvmReader): Promise<EvmRead<never> & { state: "settled" }> {
  const finalized = await mark(reader, "finalized");
  if (finalized !== null && finalized >= at) return { state: "settled", finality: "finalized", blockNumber: at };
  const safe = await mark(reader, "safe");
  if (safe !== null && safe >= at) return { state: "settled", finality: "safe", blockNumber: at };
  return { state: "settled", finality: "latest", blockNumber: at };
}

/** A log from `address` whose topic `index`, or data word `dataWord`, equals `value` by bytes, under `topic0`. */
export function carriesBinding(log: EvmLog, b: NonNullable<EvmRef["bindingLog"]>): boolean {
  if (!sameAddress(log.address, b.address) || !sameBytes(log.topics[0], b.topic0)) return false;
  if ("index" in b) return sameBytes(log.topics[b.index], b.value);
  const data = bytesOf(log.data);
  const w = data === undefined ? undefined : wordAt(data, b.dataWord);
  return w !== undefined && sameBytes(hexOf(w), b.value);
}

/** The transfers among `logs` that `t` identifies: from its emitter, under its topic, whose named fields hash to its digest. */
async function transfersOf(logs: readonly EvmLog[], t: TransferLog): Promise<{ from: Hex; to: Hex; value: bigint }[]> {
  const out: { from: Hex; to: Hex; value: bigint }[] = [];
  for (const log of logs) {
    const parts = transferParts(log, t.address, t.topic0);
    if (parts !== undefined && (await identifies(parts, t))) out.push(parts);
  }
  return out;
}

/** True when the fields of a transfer that `t.identity` names hash to `t.digest`. */
async function identifies(parts: { from: Hex; to: Hex; value: bigint }, t: TransferLog): Promise<boolean> {
  const fields = t.identity.split(",");
  const digest = await transferDigest({
    ...(fields.includes("from") ? { from: parts.from } : {}),
    ...(fields.includes("to") ? { to: parts.to } : {}),
    ...(fields.includes("value") ? { value: parts.value } : {}),
  });
  return typeof digest === "string" && sameBytes(digest, t.digest);
}

/**
 * `from` and `to` from topics 1 and 2 (their low 20 bytes) and `value` from data word 0, for a log from `address`
 * under `topic0`. An ERC-20 `Transfer` has exactly three topics; an event that also indexes a memo has four.
 */
export function transferParts(log: EvmLog, address: Hex, topic0: Hex): { from: Hex; to: Hex; value: bigint } | undefined {
  if (!sameAddress(log.address, address) || !sameBytes(log.topics[0], topic0)) return undefined;
  const expected = sameBytes(topic0, TRANSFER_TOPIC) ? 3 : 4;
  if (log.topics.length !== expected) return undefined;
  const from = topicAddress(log.topics[1]);
  const to = topicAddress(log.topics[2]);
  const data = bytesOf(log.data);
  const w = data === undefined ? undefined : wordAt(data, 0);
  if (from === undefined || to === undefined || w === undefined) return undefined;
  return { from, to, value: uintOf(w) };
}

/** A `Transfer` log from `token` whose recipient is `RECEIVE_POLICY_GUARD`: a transfer a Tempo receive policy blocked. */
export function isGuardTransfer(log: EvmLog, token: Hex): boolean {
  const p = transferParts(log, token, TRANSFER_TOPIC);
  return p !== undefined && sameAddress(p.to, RECEIVE_POLICY_GUARD);
}

function topicAddress(t: unknown): Hex | undefined {
  const b = bytesOf(t);
  return b === undefined || b.length !== 32 ? undefined : hexOf(b.subarray(12));
}

function sameAddress(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string" && isHexAddress(a) && a.toLowerCase() === b.toLowerCase();
}

/** True for a log with a string address, string topics and string data. */
export function isLog(l: unknown): l is EvmLog {
  if (typeof l !== "object" || l === null) return false;
  const { address, topics, data } = l as Record<string, unknown>;
  return typeof address === "string" && Array.isArray(topics) && topics.every((t) => typeof t === "string") &&
    typeof data === "string";
}

/**
 * Recovers H from a settlement transaction through MetaMask's DelegationManager: among its `RedeemedDelegation` logs,
 * the leaves are those whose data word 1 (the delegate) is the redeemer in topic 2 or the wildcard delegate; exactly
 * one distinct leaf salt (data word 5) is H; none is `evm/no-leaf`, and more than one `evm/ambiguous`. A reverted
 * transaction is `evm/reverted`. A revert, `evm/no-leaf` and `evm/ambiguous` are given only at or below the reader's
 * `finalized` mark, and above it, or where that mark cannot be read, each is `evm/not-final`, as `eip3009Recover`
 * answers; the mark is read only for those. The option is not read. An input or reader that is not an object, a reader
 * for another network, or a `tx` that is not a 32-byte hash is `evm/wrong-reader`, with nothing read. At most two
 * calls.
 */
export async function redeemedLeafRecover(
  input: RecoverInput<Eip155, PaymentRequirements>,
  reader: EvmReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("evm/wrong-reader");
  if (normalHash(input.tx) === null) return refusal("evm/wrong-reader");
  let receipt: EvmReceipt | null;
  try {
    receipt = await reader.receipt(input.tx as Hex);
  } catch {
    return refusal("evm/unreadable");
  }
  if (receipt === null) return refusal("evm/not-found");
  if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, input.tx) || !receipt.logs.every(isLog)) return refusal("evm/unreadable");
  if (receipt.status === 0) {
    const read = await failedAt(receipt.blockNumber, "reverted", reader);
    return read.state === "failed" ? refusal("evm/reverted") : refusal("evm/not-final");
  }
  const salts = new Set<AtrHash>();
  for (const log of receipt.logs) {
    if (!sameAddress(log.address, DELEGATION_MANAGER) || !sameBytes(log.topics[0], REDEEMED_DELEGATION_TOPIC)) continue;
    if (!isLeaf(log)) continue;
    const data = bytesOf(log.data);
    const saltWord = data === undefined ? undefined : wordAt(data, 5);
    if (saltWord === undefined) continue;
    salts.add(hexOf(saltWord));
  }
  if (salts.size !== 1 && !(await finalAt(receipt.blockNumber, reader))) return refusal("evm/not-final");
  if (salts.size === 0) return refusal("evm/no-leaf");
  if (salts.size > 1) return refusal("evm/ambiguous");
  return [...salts][0]!;
}

/**
 * True for a `RedeemedDelegation` log of a leaf delegation: its delegate (data word 1) is the redeemer (topic 2) or the
 * DelegationManager's wildcard delegate, the delegation the manager requires the redeemer to hold.
 */
function isLeaf(log: EvmLog): boolean {
  const redeemer = topicAddress(log.topics[2]);
  const data = bytesOf(log.data);
  const delegateWord = data === undefined ? undefined : wordAt(data, 1);
  const delegate = delegateWord === undefined ? undefined : addressOfWord(delegateWord);
  if (redeemer === undefined || delegate === undefined) return false;
  return delegate === redeemer || delegate === ANY_DELEGATE;
}

// ── Permit2 typed data.

export interface Permit2TypedData {
  domain: { name: "Permit2"; chainId: number; verifyingContract: Hex };
  types: { EIP712Domain: Field[]; TokenPermissions: Field[]; [witness: string]: Field[] };
  primaryType: "PermitTransferFrom" | "PermitWitnessTransferFrom" | "PermitBatchWitnessTransferFrom";
  message: {
    permitted: { token: Hex; amount: bigint } | { token: Hex; amount: bigint }[];
    spender: Hex;
    nonce: bigint;
    deadline: bigint;
    witness?: { [k: string]: Json };
  };
}

const WITNESS_TYPE_NAME = /^[A-Z][A-Za-z0-9]{0,63}$/;

/**
 * A witness read once, member by member: its `type` when that is a string, a copy of its `fields` when they are an
 * array of objects with a string `name` and `type` (every index read, a hole included), and its `value` when that is
 * an object; undefined for any other witness.
 */
function witnessOf(w: unknown): { type: string; fields: Field[]; value: { [k: string]: Json } } | undefined {
  if (!isObject(w)) return undefined;
  const { type, fields, value } = w;
  if (typeof type !== "string" || !isObject(value) || !Array.isArray(fields)) return undefined;
  const read: Field[] = [];
  for (let i = 0; i < fields.length; i++) {
    const f: unknown = fields[i];
    if (!isObject(f)) return undefined;
    const { name, type: fieldType } = f;
    if (typeof name !== "string" || typeof fieldType !== "string") return undefined;
    read.push({ name, type: fieldType });
  }
  return { type, fields: read, value: value as { [k: string]: Json } };
}

/**
 * A copy of a witness's value with each member whose field type is `address` as `signableAddress` gives it; refused
 * where such a member is not an address (`isAddress`).
 */
function signableWitness(fields: readonly Field[], value: { [k: string]: Json }): { [k: string]: Json } | Refusal {
  const out = { ...value };
  for (const f of fields) {
    if (f.type !== "address") continue;
    const v = out[f.name];
    if (!isAddress(v)) return checksumRefusal(v) ?? refusal("evm/field-malformed");
    out[f.name] = signableAddress(v);
  }
  return out;
}

/**
 * Permit2's typed data under its domain (`name` "Permit2", no version). No witness gives `PermitTransferFrom`; a
 * witness gives `PermitWitnessTransferFrom`, or `PermitBatchWitnessTransferFrom` when `permitted` is an array. An empty
 * `permitted` array, one of more than 32 entries, and an array with no witness are refused `evm/field-malformed`. So is
 * a witness that is not an object; whose `type` is not an upper-case letter followed by up to 63 letters and digits, or
 * is `TokenPermissions` or starts with `Permit`; whose `fields` is not an array of objects with a string `name` and
 * `type`; whose `value` is not an object; or whose `value` holds, for a field of type `address`, a member that is not an
 * address. An address whose letters mix cases and are not its EIP-55 checksum is refused `eip155/address-checksum`.
 * Every address it writes, the domain's `verifyingContract`, each token, the `spender` and each witness member whose
 * field type is `address`, is written as `signableAddress` gives it.
 */
export function permit2TypedData(a: {
  chainId: number;
  permitted: { token: Hex; amount: bigint } | readonly { token: Hex; amount: bigint }[];
  spender: Hex;
  nonce: bigint;
  deadline: bigint;
  verifyingContract?: Hex;
  witness?: { type: string; fields: readonly Field[]; value: { [k: string]: Json } };
}): Permit2TypedData | Refusal {
  if (!isObject(a) || !Number.isSafeInteger(a.chainId) || a.chainId <= 0) return refusal("evm/network-malformed");
  const verifyingContract = a.verifyingContract ?? PERMIT2;
  if (!isAddress(verifyingContract) || !isAddress(a.spender)) return checksumRefusal(verifyingContract, a.spender) ?? refusal("evm/field-malformed");
  if (!isUint256(a.nonce) || !isUint256(a.deadline)) return refusal("evm/field-malformed");
  const list = Array.isArray(a.permitted) ? (a.permitted as readonly { token: Hex; amount: bigint }[]) : undefined;
  const entries = list ?? [a.permitted as { token: Hex; amount: bigint }];
  if (entries.length === 0 || entries.length > 32) return refusal("evm/field-malformed");
  for (const p of entries) {
    if (!isObject(p) || !isAddress(p.token)) return checksumRefusal(p?.token) ?? refusal("evm/field-malformed");
    if (!isUint256(p.amount)) return refusal("evm/amount-malformed");
  }
  const tokenPermissions: Field[] = [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ];
  const domain = { name: "Permit2" as const, chainId: a.chainId, verifyingContract: signableAddress(verifyingContract) };
  const spender = signableAddress(a.spender);
  const EIP712Domain: Field[] = [
    { name: "name", type: "string" },
    { name: "chainId", type: "uint256" },
    { name: "verifyingContract", type: "address" },
  ];
  const permitted = list
    ? entries.map((p) => ({ token: signableAddress(p.token), amount: p.amount }))
    : { token: signableAddress(entries[0]!.token), amount: entries[0]!.amount };
  if (a.witness === undefined) {
    if (list) return refusal("evm/field-malformed");
    return {
      domain,
      types: {
        EIP712Domain,
        TokenPermissions: tokenPermissions,
        PermitTransferFrom: [
          { name: "permitted", type: "TokenPermissions" },
          { name: "spender", type: "address" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint256" },
        ],
      },
      primaryType: "PermitTransferFrom",
      message: { permitted, spender, nonce: a.nonce, deadline: a.deadline },
    };
  }
  const w = witnessOf(a.witness);
  if (w === undefined) return refusal("evm/field-malformed");
  if (!WITNESS_TYPE_NAME.test(w.type) || w.type === "TokenPermissions" || w.type.startsWith("Permit")) {
    return refusal("evm/field-malformed");
  }
  const witness = signableWitness(w.fields, w.value);
  if (isRefusal(witness)) return witness;
  const primaryType = list ? "PermitBatchWitnessTransferFrom" : "PermitWitnessTransferFrom";
  return {
    domain,
    types: {
      EIP712Domain,
      TokenPermissions: tokenPermissions,
      [primaryType]: [
        { name: "permitted", type: list ? "TokenPermissions[]" : "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: w.type },
      ],
      [w.type]: w.fields,
    },
    primaryType,
    message: { permitted, spender, nonce: a.nonce, deadline: a.deadline, witness },
  };
}

// ── The commerce-payments escrow.

export interface PaymentInfo {
  operator: Hex;
  payer: Hex;
  receiver: Hex;
  token: Hex;
  maxAmount: bigint;
  preApprovalExpiry: bigint;
  authorizationExpiry: bigint;
  refundExpiry: bigint;
  minFeeBps: number;
  maxFeeBps: number;
  feeReceiver: Hex;
  salt: Hex;
}

/** keccak256(abi.encode(SALT_BINDING_TYPEHASH, receiverAuthorizer, policy, h)). */
export function bindSalt(receiverAuthorizer: Hex, policy: Hex, h: AtrHash): Hex | Refusal {
  const salt = normalHash(h);
  if (!isAddress(receiverAuthorizer) || !isAddress(policy) || salt === null) {
    return checksumRefusal(receiverAuthorizer, policy) ?? refusal("evm/field-malformed");
  }
  return keccakHex(
    concat([bytes32Word(SALT_BINDING_TYPEHASH), addressWord(receiverAuthorizer), addressWord(policy), bytes32Word(salt)]),
  );
}

/**
 * The escrow's `getHash`: keccak256(abi.encode(chainId, escrow, keccak256(abi.encode(PAYMENT_INFO_TYPEHASH, p)))).
 * With `payer` zero it is x402's `signatureNonce`.
 */
export function paymentHash(chainId: number, escrow: Hex, p: PaymentInfo): Hex | Refusal {
  if (!Number.isSafeInteger(chainId) || chainId <= 0) return refusal("evm/field-malformed");
  if (!isAddress(escrow) || !isObject(p)) return checksumRefusal(escrow) ?? refusal("evm/field-malformed");
  for (const a of [p.operator, p.payer, p.receiver, p.token, p.feeReceiver]) {
    if (!isAddress(a)) return checksumRefusal(a) ?? refusal("evm/field-malformed");
  }
  const within = (v: unknown, bits: bigint) => typeof v === "bigint" && v >= 0n && v < 1n << bits;
  if (!within(p.maxAmount, 120n)) return refusal("evm/amount-malformed");
  for (const t of [p.preApprovalExpiry, p.authorizationExpiry, p.refundExpiry]) {
    if (!within(t, 48n)) return refusal("evm/field-malformed");
  }
  for (const f of [p.minFeeBps, p.maxFeeBps]) {
    if (!Number.isSafeInteger(f) || f < 0 || f >= 65536) return refusal("evm/field-malformed");
  }
  const salt = normalHash(p.salt);
  if (salt === null) return refusal("evm/field-malformed");
  const info = keccak(
    concat([
      bytes32Word(PAYMENT_INFO_TYPEHASH),
      addressWord(p.operator),
      addressWord(p.payer),
      addressWord(p.receiver),
      addressWord(p.token),
      uintWord(p.maxAmount),
      uintWord(p.preApprovalExpiry),
      uintWord(p.authorizationExpiry),
      uintWord(p.refundExpiry),
      uintWord(BigInt(p.minFeeBps)),
      uintWord(BigInt(p.maxFeeBps)),
      addressWord(p.feeReceiver),
      bytes32Word(salt),
    ]),
  );
  return keccakHex(concat([uintWord(BigInt(chainId)), addressWord(escrow), info]));
}
