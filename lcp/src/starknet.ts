/**
 * Starknet: the pairing `x402/exact/starknet`. The payer signs a SNIP-12 `OutsideExecution` (SNIP-9 v2) authorizing one
 * token `transfer`; its `Nonce` is the ATR hash's low 250 bits, or on an agreement the agreement value's.
 *
 * The read is of that nonce on the payer's account, as state, and of the asset's `Transfer` events, receipts and
 * traces, through a bounded reader. The chain holds 250 of the hash's bits, so a holder of the ATR confirms the hash
 * from it but nothing recovers the hash.
 *
 * @module
 */
import { fromLegalContext, hash, hashEquals, type AtrHash, type Json } from "./core.js";
import type { Hex } from "./evm.js";
import { deepFreeze, isObject, jsonBytes, normalHash } from "./fields.js";
import type { StarknetPayment } from "./internal/starknet.js";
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
  withoutAgreement,
} from "./internal/x402.js";
import { heldToLedger } from "./internal/issue-hash.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import { checkOf } from "./internal/search-position.js";
import { bytesOfHexDigits, decimalBelow } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  LEGAL_CONTEXT,
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { STARKNET } from "./internal/data/starknet.js";
import type { Entry } from "./internal/registry.js";
import { x402Payee } from "./internal/payee.js";
import { agreementValue } from "./internal/core.js";
import {
  decide,
  fromReference,
  type Act,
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
export type { StarknetPayment } from "./internal/starknet.js";
export type { X402Payment, X402Read } from "./internal/x402.js";

export type StarknetNetwork = "starknet:SN_MAIN" | "starknet:SN_SEPOLIA";
/** Lowercase `0x` hex with no leading zero digit, below FELT_P. */
export type Felt = `0x${string}`;
export const FELT_P = 2n ** 251n + 17n * 2n ** 192n + 1n;
export const MASK_250 = 2n ** 250n - 1n;
/** The SNIP-9 any-caller sentinel, the short string `ANY_CALLER`. */
export const ANY_CALLER = "0x414e595f43414c4c4552";
/** sn_keccak("transfer") */
export const SELECTOR_TRANSFER = "0x83afd3f4caedc6eebf44246fe54e38c95e3179a5ec9ea81740eca5b482d12e";
/** sn_keccak("execute_from_outside_v2") */
export const SELECTOR_EXECUTE_FROM_OUTSIDE_V2 = "0x34cc13b274446654ca3233ed2c1620d4c5d1d32fd20b47146a3371064bdc57d";
/** sn_keccak("Transfer"): the first key of a SNIP-2 token's `Transfer` event. */
export const EVENT_TRANSFER = "0x99cd8bde557814842a3121e8ddfd433a539b8c9f14bf31ebf108d12e6196e9";

/**
 * The most felts of a signature lcp takes, x402's Starknet scheme's suggested bound: an account's signature is one
 * or a few felts, a multisig's one pair per signer.
 */
export const STARKNET_MAX_SIGNATURE_FELTS = 32;
/** The largest presented typed data lcp reads, in bytes of its JSON; one call's typed data is under 2 KiB. */
export const STARKNET_MAX_TYPED_DATA_BYTES = 16_384;
/**
 * The deepest trace lcp walks, in levels, the root being 1: Starknet's own bound on nested calls, `max_recursion_depth`,
 * 50 in every versioned constants file Starknet has published from 0.13.0 to 0.14.1 (starkware-libs/sequencer at
 * v0.16.0-rc.1, `crates/blockifier/resources/blockifier_versioned_constants_*.json`), which counts the transaction's
 * own entry point as the first call (`RecursionDepthGuard` in `crates/blockifier/src/execution/entry_point.rs`). A
 * deeper trace is no execution of those versions, and is beyond the read's bound.
 */
export const STARKNET_MAX_TRACE_DEPTH = 50;
/**
 * The most events of one page of `starknet_getEvents` lcp reads in one `status` call, the page's size being the
 * reader's choice: where a page gives more, the search returns its position at the first event left unread, and the
 * next call reads the same page again and resumes at that event.
 */
export const STARKNET_MAX_EVENTS = 1024;
/**
 * The most pages of `starknet_getEvents` one `status` call reads. A range's size is the chain's; a search cut short
 * returns its position, from which the next call resumes.
 */
export const STARKNET_MAX_EVENT_PAGES = 8;
/**
 * The most candidate transactions, each a receipt and a trace, one `status` call reads. A search cut short returns
 * its position, from which the next call resumes. It is also the most other acts a caller gives by their transaction,
 * each read the same way; a query that gives more is `unreadable`, `too-large`, with nothing read.
 */
export const STARKNET_MAX_CANDIDATES = 16;
/** The longest continuation token, in characters, lcp carries in a search position. */
export const STARKNET_MAX_CONTINUATION = 1024;
/**
 * The JSON-RPC error codes with which `starknet_call` answers a nonce read on an account that runs no outside
 * execution at that block: `CONTRACT_NOT_FOUND` (20), an account not deployed, and `ENTRYPOINT_NOT_FOUND` (21), an
 * account with no SNIP-9 entry point (Starknet JSON-RPC's `starknet_call` errors, as `@starknet-io/types-js` 0.10.3
 * types them). Its nonce reads unconsumed there.
 */
const NO_OUTSIDE_EXECUTION: readonly unknown[] = [20, 21];
/** `CONTRACT_NOT_FOUND`: the account is not deployed at that block, and runs no class there. */
const NOT_DEPLOYED = 20;
/**
 * `ENTRYPOINT_NOT_FOUND`: the account's class at that block has no SNIP-9 entry point, so the read did not read the
 * nonce there; an account that ran the payment and then replaced its class reads so, and such a read proves no absence.
 */
const NO_ENTRY_POINT = 21;

export interface Field {
  name: string;
  type: string;
}

/** SNIP-12 revision 1, SNIP-9 v2, as x402's Starknet scheme prints it. */
export interface OutsideExecutionTypedData {
  types: { StarknetDomain: Field[]; OutsideExecution: Field[]; Call: Field[] };
  primaryType: "OutsideExecution";
  domain: { name: "Account.execute_from_outside"; version: 2; chainId: Felt; revision: 1 };
  message: {
    Caller: Felt;
    Nonce: Felt;
    "Execute After": "1";
    "Execute Before": string;
    Calls: [{ To: Felt; Selector: typeof SELECTOR_TRANSFER; Calldata: [Felt, Felt, Felt] }];
  };
}

/** One event of a receipt: the emitting contract, its keys and its data. */
export interface StarknetEvent {
  fromAddress: Felt;
  keys: readonly Felt[];
  data: readonly Felt[];
}

/** One event of `starknet_getEvents`: the event, the transaction that emitted it and that transaction's block. */
export interface StarknetEmittedEvent extends StarknetEvent {
  transaction: Felt;
  blockNumber: bigint | null;
}

/** One page of `starknet_getEvents`: its events in the chain's order, and the token of the next page, null at the end. */
export interface StarknetEventPage {
  events: readonly StarknetEmittedEvent[];
  continuation: string | null;
}

/** What one page of `starknet_getEvents` asks: the emitting contract, the keys, the blocks (both included) and the page. */
export interface StarknetEventQuery {
  address: Felt;
  keys: readonly (readonly Felt[])[];
  from: bigint;
  to: bigint;
  continuation?: string;
}

export interface StarknetReceipt {
  finality: "PRE_CONFIRMED" | "ACCEPTED_ON_L2" | "ACCEPTED_ON_L1";
  execution: "SUCCEEDED" | "REVERTED";
  blockNumber: bigint | null;
  /** The receipt's `events`. A call that failed, and every call under it, leaves none here. */
  events: readonly StarknetEvent[];
}

export interface StarknetInvocation {
  contract: Felt;
  selector: Felt;
  calldata: readonly Felt[];
  reverted: boolean;
  calls: readonly StarknetInvocation[];
}

/** The read's marks, lowest first: `ACCEPTED_ON_L2`, the newest block (`latest`), and `ACCEPTED_ON_L1`, the final one. */
export type StarknetMark = "ACCEPTED_ON_L2" | "ACCEPTED_ON_L1";

/** The newest block at a mark: its number, and its own timestamp in Unix seconds. */
export interface StarknetHead {
  number: bigint;
  timestamp: bigint;
}

/**
 * Bounded, read-only calls against one network's JSON-RPC node. Every failure rejects, for example with `ReaderError`
 * from `@integraledger/lcp/evm`; `starknetStatus` states how it reads a rejection.
 */
export interface StarknetReader {
  readonly network: StarknetNetwork;
  /** `starknet_getTransactionReceipt`, with its events; null: unknown hash. */
  receipt(tx: Felt): Promise<StarknetReceipt | null>;
  /** `starknet_traceTransaction`'s `execute_invocation`; null: none. */
  trace(tx: Felt): Promise<StarknetInvocation | null>;
  /** The newest block at `mark`: `ACCEPTED_ON_L2` the block `latest` names, `ACCEPTED_ON_L1` the newest accepted on L1. */
  head(mark: StarknetMark): Promise<StarknetHead>;
  /**
   * `is_valid_outside_execution_nonce(nonce)` on `account`, by `starknet_call` at the block numbered `block`: true where
   * the nonce is unused there, false where it is used, null where the node does not serve that block's state. Where the
   * node answers the call with a JSON-RPC error, it rejects with an error whose `code` member is that error's code, as
   * starknet.js's `RpcError` does: `CONTRACT_NOT_FOUND` (20) and `ENTRYPOINT_NOT_FOUND` (21) read as an account that
   * runs no outside execution at that block, its nonce unconsumed there.
   */
  nonceValid(account: Felt, nonce: Felt, block: bigint): Promise<boolean | null>;
  /** One page of `starknet_getEvents`; null where the node does not hold the range. */
  events(query: StarknetEventQuery): Promise<StarknetEventPage | null>;
  /**
   * The `block_hash` of the block numbered `block`, by `starknet_getBlockWithTxHashes` with the block id
   * `{block_number}` (starknet-specs v0.9.0, `BLOCK_HEADER`); null where the node answers `BLOCK_NOT_FOUND` (24).
   */
  blockHash(block: bigint): Promise<Felt | null>;
  /**
   * The hash of the class `account` runs at the block numbered `block`, by `starknet_getClassHashAt` with the block id
   * `{block_number}`; null where the node does not serve that block's state. An account not deployed there rejects as
   * `nonceValid` does, with an error whose `code` is 20 (`CONTRACT_NOT_FOUND`).
   */
  classHash(account: Felt, block: bigint): Promise<Felt | null>;
}

/** One call of an outside execution: the contract, the selector and the calldata, each a felt. */
export interface StarknetCall {
  to: Felt;
  selector: Felt;
  calldata: readonly Felt[];
}

/** An outside execution as the payer signed it, its signature apart, every member a felt in its shortest spelling. */
export interface StarknetOutsideExecution {
  caller: Felt;
  nonce: Felt;
  executeAfter: Felt;
  executeBefore: Felt;
  calls: readonly StarknetCall[];
}

/**
 * The read keys `reference` returns: the network, the payer's account (the contract whose outside-execution nonce is
 * `nonce`), the asset, which is the event search's key, the signed nonce (H's low 250 bits on a payment, the agreement
 * value's on an agreement), `settleBy`, which is `Execute Before`, the payee, the `payTo` of the option the payment
 * answers, the outside execution as presented, for `presented`, and the position at issue that option states, where it
 * states one, from which the event search reads.
 */
export interface StarknetRef {
  network: StarknetNetwork;
  from: Felt;
  asset: Felt;
  nonce: Felt;
  payee: string;
  settleBy: number;
  presented: StarknetOutsideExecution;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): the
   * number of a block at `ACCEPTED_ON_L1`, the final mark, and that block's `block_hash`, a felt, to which `status`
   * holds the ledger. `reference` takes it from that option alone, and `status` reads from it and from nowhere else;
   * absent where the option states none, which `status` reads with no position.
   */
  readonly position?: AtIssue<bigint, Felt>;
}

/**
 * The search's position: the blocks it reads (`from` to `to`, both included; `to` absent where the nonce has not been
 * read consumed), the continuation of the page to read, and the events of that page already read; and `undecoded`, the
 * items the search could not decode, by their transactions, which `decide` writes (read-status rule 19): the search
 * reads on past each, and the next call names it again without reading it again. `payment` is the digest of the
 * reference the search is for, its position at issue among what it covers, and `check` the digest of `payment` and of
 * every member here but `check` and `undecoded` (`checkOf`, profile rule 12): a position of another, or one a writer
 * edited in a member the check covers, is `unparseable`. `from` never passes the newest `ACCEPTED_ON_L1` block. `below` is true where `to` was above that block
 * when the listing began, so that a reorganisation can change what its pages hold: such a listing, read to its end with
 * nothing found, begins again at `from`. `held` is true once a call held the position at issue to the ledger by its
 * block's hash, so that no later call reads that block's hash again. `acts` is each transaction a call found to consume
 * the nonce below the final mark, with its block: every later call reads each again before anything decides, until one
 * shows it gone (profile rule 13). `to` too is kept, the nonce having been read consumed there, through a node that has
 * not reached it.
 */
export interface StarknetCursor extends CarriesUndecoded {
  readonly payment: Hex;
  readonly check: Hex;
  readonly from: bigint;
  readonly to?: bigint;
  readonly continuation?: string;
  readonly skip?: number;
  readonly below?: true;
  readonly held?: true;
  readonly acts?: readonly { readonly transaction: Felt; readonly block: bigint }[];
}

/** A search position as the read takes and builds it, its `check` apart, which binds it only in an answer. */
type Unsealed = Omit<StarknetCursor, "check">;

/**
 * The answer of `starknetStatus`, as the profile `read-status` gives it. Its marks are `ACCEPTED_ON_L2` and
 * `ACCEPTED_ON_L1`, in that order, its position the block number, and its search position a `StarknetCursor`. Each
 * transfer it names carries its transaction and its `place`: a `Transfer` its event's index among its receipt's
 * `events`, a number; a transfer call of zero the indexes of the calls that lead to it from the trace's root, joined by
 * `.`, a string.
 */
export type StarknetStatus = StatusAnswer<bigint, StarknetMark, StarknetCursor>;

export interface StarknetUnsigned {
  /** The typed data the account's key signs; SNIP-12 hashes the account in. */
  request: { kind: "starknet-snip12"; typedData: OutsideExecutionTypedData; account: Felt };
  /** Takes the signature as 1 to 32 felts. */
  complete(signature: readonly Felt[]): StarknetPayment | Refusal;
}

const ID = "x402/exact/starknet" as const;
const NETWORKS: readonly string[] = ["starknet:SN_MAIN", "starknet:SN_SEPOLIA"];
const U64_LIMIT = 1n << 64n;
const U128 = 1n << 128n;
const U256_LIMIT = 1n << 256n;
const MAX_DEPTH = STARKNET_MAX_TRACE_DEPTH;
const FELT_TEXT = /^0x[0-9a-fA-F]{1,64}$/;
const DECIMAL = /^[0-9]{1,78}$/;
const TRANSFER_KEY = BigInt(EVENT_TRANSFER);
const TRANSFER = BigInt(SELECTOR_TRANSFER);
const EXECUTE = BigInt(SELECTOR_EXECUTE_FROM_OUTSIDE_V2);
const FINAL = "ACCEPTED_ON_L1" as const;
const MARKS: readonly StarknetMark[] = ["ACCEPTED_ON_L2", "ACCEPTED_ON_L1"];

/** The value of `0x` and 1 to 64 hex digits below FELT_P, or undefined. */
function feltValue(s: unknown): bigint | undefined {
  if (typeof s !== "string" || !FELT_TEXT.test(s)) return undefined;
  const v = BigInt(s);
  return v < FELT_P ? v : undefined;
}

function feltOf(v: bigint): Felt {
  return `0x${v.toString(16)}`;
}

/**
 * The hash's low 250 bits as a felt: the way Starknet fits a 256-bit hash into a felt. A value that is not a 32-byte
 * hash is `x402/payload-malformed`.
 */
export function snNonce(h: AtrHash): Felt | Refusal {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  return feltOf(BigInt(nh) & MASK_250);
}

/**
 * The tokens a run has shown to emit a `Transfer` for a transfer of zero, by network: on Starknet Sepolia, STRK and
 * USDC, each of whose `transfer(to, 0)` emits a `Transfer` of 0 (`starknet_simulateTransactions` at block 18422698,
 * `test/fixtures/starknet-zero-transfer-sepolia.json`).
 */
const ZERO_TRANSFER_SHOWN: Readonly<Record<StarknetNetwork, readonly bigint[]>> = {
  "starknet:SN_MAIN": [],
  "starknet:SN_SEPOLIA": [
    0x4718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938dn,
    0x53b40a647cedfca6ca84f542a0fe36736031905a9639a7f19a3c1e66bfd5080n,
  ],
};

/**
 * The agreement's floor on the token `asset` of `network`, in its base units (the profile `x402-exact-starknet`, rule
 * 24): 0 on a token a run has shown to emit a `Transfer` for a transfer of zero on that network (`ZERO_TRANSFER_SHOWN`),
 * since the search finds a payment by its `Transfer` alone, and 1 on any other, and on any token where no network is
 * given. An `asset` that is not a felt is `starknet/felt-malformed`; a `network` given that is not a Starknet network,
 * `starknet/network-malformed`.
 */
export function starknetFloor(input: { asset: string; network?: StarknetNetwork }): bigint | Refusal {
  if (!isObject(input)) return refusal("starknet/felt-malformed");
  const asset = feltValue(input.asset);
  if (asset === undefined) return refusal("starknet/felt-malformed");
  if (input.network === undefined) return 1n;
  if (!NETWORKS.includes(input.network)) return refusal("starknet/network-malformed");
  return ZERO_TRANSFER_SHOWN[input.network].includes(asset) ? 0n : 1n;
}

/** The network's reference as a short-string felt. Throws TypeError on a network that is not a `StarknetNetwork`. */
export function chainIdFelt(n: StarknetNetwork): Felt {
  if (!NETWORKS.includes(n)) throw new TypeError("not a Starknet network");
  return feltOf(shortString(n.slice("starknet:".length))!);
}

/** A short string of at most 31 ASCII characters as a felt, or undefined. */
function shortString(s: string): bigint | undefined {
  if (s.length === 0 || s.length > 31) return undefined;
  let v = 0n;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0x7f) return undefined;
    v = (v << 8n) | BigInt(c);
  }
  return v;
}

/** A chain id as x402 allows it: hex, decimal or the short string. */
function chainIdValue(v: unknown): bigint | undefined {
  if (typeof v !== "string") return undefined;
  if (FELT_TEXT.test(v)) return feltValue(v);
  if (DECIMAL.test(v)) return BigInt(v);
  return shortString(v);
}

/**
 * A felt of the presented typed data's `message`, in each spelling SNIP-12 and starknet.js take there: `0x` and hex
 * digits, a decimal string (starknet.js's `CallData.compile` writes calldata so), or a non-negative safe integer (as
 * starknet.js writes `Execute After` and `Execute Before` given as numbers); below the STARK prime, or undefined. The
 * account contract hashes the value, not its spelling, so each spelling of a value is one message.
 */
function messageFelt(v: unknown): bigint | undefined {
  if (typeof v === "number") return Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : undefined;
  if (typeof v !== "string") return undefined;
  const n = FELT_TEXT.test(v) ? BigInt(v) : DECIMAL.test(v) ? BigInt(v) : undefined;
  return n !== undefined && n < FELT_P ? n : undefined;
}

/** A `u64` of the typed data, in a spelling `messageFelt` takes, or undefined. */
function u64Value(v: unknown): bigint | undefined {
  const n = messageFelt(v);
  return n !== undefined && n < U64_LIMIT ? n : undefined;
}

/** x402's `OutsideExecution` for one `transfer(payTo, amount)` on `asset`, with the fee payer as `Caller`. */
export function outsideExecution(a: {
  network: StarknetNetwork;
  feePayer: Felt;
  asset: Felt;
  payTo: Felt;
  amount: bigint;
  executeBefore: number;
  nonce: Felt;
}): OutsideExecutionTypedData | Refusal {
  if (!isObject(a) || !NETWORKS.includes(a.network)) return refusal("starknet/network-malformed");
  const feePayer = feltValue(a.feePayer);
  const asset = feltValue(a.asset);
  const payTo = feltValue(a.payTo);
  const nonce = feltValue(a.nonce);
  if (feePayer === undefined || asset === undefined || payTo === undefined || nonce === undefined) {
    return refusal("starknet/felt-malformed");
  }
  if (typeof a.amount !== "bigint" || a.amount < 0n || a.amount >= U256_LIMIT) return refusal("starknet/option-malformed");
  if (!Number.isSafeInteger(a.executeBefore) || a.executeBefore < 2) return refusal("starknet/option-malformed");
  return {
    types: {
      StarknetDomain: [
        { name: "name", type: "shortstring" },
        { name: "version", type: "shortstring" },
        { name: "chainId", type: "shortstring" },
        { name: "revision", type: "shortstring" },
      ],
      OutsideExecution: [
        { name: "Caller", type: "ContractAddress" },
        { name: "Nonce", type: "felt" },
        { name: "Execute After", type: "u128" },
        { name: "Execute Before", type: "u128" },
        { name: "Calls", type: "Call*" },
      ],
      Call: [
        { name: "To", type: "ContractAddress" },
        { name: "Selector", type: "selector" },
        { name: "Calldata", type: "felt*" },
      ],
    },
    primaryType: "OutsideExecution",
    domain: { name: "Account.execute_from_outside", version: 2, chainId: chainIdFelt(a.network), revision: 1 },
    message: {
      Caller: feltOf(feePayer),
      Nonce: feltOf(nonce),
      "Execute After": "1",
      "Execute Before": String(a.executeBefore),
      Calls: [
        {
          To: feltOf(asset),
          Selector: SELECTOR_TRANSFER,
          Calldata: [feltOf(payTo), feltOf(a.amount % U128), feltOf(a.amount / U128)],
        },
      ],
    },
  };
}

/** the core's `hash` over `from`, `to` and `amount` as three 32-byte big-endian words: the identity of one transfer. */
export async function starknetIdDigest(from: Felt, to: Felt, amount: bigint): Promise<Hex | Refusal> {
  const f = feltValue(from);
  const t = feltValue(to);
  if (f === undefined || t === undefined) return refusal("starknet/felt-malformed");
  if (typeof amount !== "bigint" || amount < 0n || amount >= U256_LIMIT) return refusal("starknet/option-malformed");
  const out = new Uint8Array(96);
  [f, t, amount].forEach((v, k) => out.set(word(v), 32 * k));
  return hash(out);
}

function word(v: bigint): Uint8Array {
  return bytesOfHexDigits(v.toString(16).padStart(64, "0"))!;
}

// ── The read.

/** The reference `status` reads with: the read keys, H, which the caller adds, and the transaction a settler named. */
export type StarknetRefRead = StarknetRef & { h: AtrHash; transaction?: Felt };

/** An outside execution as numbers: its `Caller`, `Nonce`, window and calls. */
interface Execution {
  readonly caller: bigint;
  readonly nonce: bigint;
  readonly after: bigint;
  readonly before: bigint;
  readonly calls: readonly { readonly to: bigint; readonly selector: bigint; readonly calldata: readonly bigint[] }[];
}

/** A reference as the read takes it, its felts as numbers, and the two values under H. */
interface Keys {
  readonly network: StarknetNetwork;
  readonly from: bigint;
  readonly asset: bigint;
  readonly payee: bigint;
  readonly nonce: bigint;
  /** H's other value: the agreement value's low bits where the act's nonce is H's, and H's where it is the agreement value's. */
  readonly other: bigint;
  /** `Execute Before`, `settleBy`. */
  readonly before: bigint;
  /** The digest a search position of this reference carries (`StarknetCursor.payment`). */
  readonly payment: Hex;
  readonly presented: Execution;
  readonly transaction?: bigint;
}

/** The ledger: its two marks, and block numbers in their order. */
const LEDGER = ledgerOf<bigint, StarknetMark>(STARKNET[ID].coverage, MARKS, bigintOrder);

/**
 * The read keys of a reference for the act asked about, or undefined where one is malformed: the network, the payer, the
 * asset and the payee, each a felt; the signed nonce, the low 250 bits of the value that act carries (H on a payment,
 * the agreement's value on an agreement), and H; `settleBy`, a safe integer; the outside execution as presented; and
 * the named transaction, where the caller gives one.
 */
async function keysOf(ref: unknown, act: Act): Promise<Keys | undefined> {
  if (!isObject(ref)) return undefined;
  const { network, transaction } = ref;
  if (typeof network !== "string" || !NETWORKS.includes(network)) return undefined;
  const from = feltValue(ref["from"]);
  const asset = feltValue(ref["asset"]);
  const payee = feltValue(ref["payee"]);
  const nonce = feltValue(ref["nonce"]);
  const h = normalHash(ref["h"]);
  if (from === undefined || asset === undefined || payee === undefined || nonce === undefined || h === null) return undefined;
  const own = BigInt(h) & MASK_250;
  const agreed = BigInt(await agreementValue(h)) & MASK_250;
  if (nonce !== (act === "agreement" ? agreed : own)) return undefined;
  const settleBy = ref["settleBy"];
  if (!Number.isSafeInteger(settleBy) || (settleBy as number) < 0) return undefined;
  const presented = presentedKeys(ref["presented"]);
  if (presented === undefined) return undefined;
  const named = transaction === undefined ? undefined : feltValue(transaction);
  if (transaction !== undefined && named === undefined) return undefined;
  return {
    network: network as StarknetNetwork,
    from,
    asset,
    payee,
    nonce,
    other: nonce === own ? agreed : own,
    before: BigInt(settleBy as number),
    payment: await digestOf(network, [from, asset, payee, nonce], h, settleBy as number, ref["position"]),
    presented,
    ...(named === undefined ? {} : { transaction: named }),
  };
}

/**
 * The digest of a reference a search position carries, so that one read for another payment, or under another position
 * at issue, is told from its own (profile rule 12).
 */
function digestOf(network: string, felts: readonly bigint[], h: AtrHash, settleBy: number, position: unknown): Promise<Hex> {
  const at = isAtIssue(position, "starknet") ? [position.number.toString(), position.hash] : [];
  return hash(new TextEncoder().encode(JSON.stringify([network, ...felts.map(feltOf), h, settleBy.toString(), ...at])));
}

/** The outside execution as presented, as numbers, or undefined where a member is not a felt. */
function presentedKeys(p: unknown): Execution | undefined {
  if (!isObject(p) || !Array.isArray(p["calls"])) return undefined;
  const caller = feltValue(p["caller"]);
  const nonce = feltValue(p["nonce"]);
  const after = feltValue(p["executeAfter"]);
  const before = feltValue(p["executeBefore"]);
  if (caller === undefined || nonce === undefined || after === undefined || before === undefined) return undefined;
  const calls: Execution["calls"][number][] = [];
  for (const c of p["calls"] as unknown[]) {
    if (!isObject(c) || !Array.isArray(c["calldata"])) return undefined;
    const to = feltValue(c["to"]);
    const selector = feltValue(c["selector"]);
    const calldata = (c["calldata"] as unknown[]).map(feltValue);
    if (to === undefined || selector === undefined || calldata.some((d) => d === undefined)) return undefined;
    calls.push({ to, selector, calldata: calldata as bigint[] });
  }
  return { caller, nonce, after, before, calls };
}

/**
 * A search position (`StarknetCursor`): its digests, `payment` and `check`; its blocks, and the page and events of it
 * read, where `to` is given; and what it carries, where given: the items, a list of non-empty strings, and the
 * transactions found below the final mark, each a felt and its block.
 */
function isCursor(c: unknown): c is StarknetCursor {
  if (!isObject(c)) return false;
  const { payment, check, from, to, continuation, skip, below, held, undecoded, acts } = c;
  if (typeof payment !== "string" || typeof check !== "string" || (held !== undefined && held !== true)) return false;
  if (undecoded !== undefined && !(Array.isArray(undecoded) && undecoded.every((t) => typeof t === "string" && t !== ""))) return false;
  const isAct = (a: unknown): boolean =>
    isObject(a) && feltValue(a["transaction"]) !== undefined && typeof a["block"] === "bigint" && a["block"] >= 0n;
  if (acts !== undefined && !(Array.isArray(acts) && acts.every(isAct))) return false;
  if (typeof from !== "bigint" || from < 0n) return false;
  if (to === undefined) return continuation === undefined && skip === undefined && below === undefined;
  if (below !== undefined && below !== true) return false;
  if (typeof to !== "bigint" || to < 0n) return false;
  if (continuation !== undefined) {
    if (typeof continuation !== "string" || continuation.length === 0 || continuation.length > STARKNET_MAX_CONTINUATION) return false;
  }
  return skip === undefined || (Number.isSafeInteger(skip) && (skip as number) >= 0);
}

/** A read that cannot go on: the reason, its facts holding nothing. */
class Stop {
  constructor(readonly reason: UnreadableReason) {}
}

/** The reason of a rejected read: a `ReaderError` by its kind, and any other rejection `transport`. */
function rejected(e: unknown): UnreadableReason {
  if (e instanceof Stop) return e.reason;
  const kind = isObject(e) && e["name"] === "ReaderError" ? e["kind"] : undefined;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

/** One `execute_from_outside_v2` the trace walk met, with the transfer calls under it. */
interface Executed {
  readonly account: bigint;
  readonly calldata: readonly unknown[];
  readonly nonce: bigint | undefined;
  /** Each `transfer` call under it: its contract, its calldata's `to` and amount where they are felts, and its path. */
  readonly transfers: { readonly token: bigint; readonly to?: bigint; readonly amount?: bigint; readonly path: readonly number[] }[];
}

/**
 * The `execute_from_outside_v2` invocations of a trace, at any depth, in the trace's order, each with the `transfer`
 * calls under it and not under an execution nested below it. A reverted invocation's whole subtree is skipped: a failed
 * call's descendants keep `is_reverted: false`, and their effects are rolled back with it. A call below a `transfer` is
 * the token's own execution of it (a library call repeats the frame) and is no transfer of its own. An invocation out of
 * the reader's form, anywhere in the trace read, is `unparseable`, the trace being an answer out of that form; one in
 * it whose contract or selector is not a felt is `malformed`, content the read cannot decode; a trace nested deeper
 * than `STARKNET_MAX_TRACE_DEPTH` levels is `beyond`, read no further, so that the walk ends on any answer. Its work is
 * that of the trace as the node gave it.
 */
function executionsOf(root: unknown): Executed[] | "unparseable" | "malformed" | "beyond" {
  const out: Executed[] = [];
  let content: "malformed" | undefined;
  type Frame = { inv: unknown; depth: number; path: readonly number[]; under: Executed | undefined; inTransfer: boolean };
  const stack: Frame[] = [{ inv: root, depth: 1, path: [], under: undefined, inTransfer: false }];
  while (stack.length > 0) {
    const { inv, depth, path, under, inTransfer } = stack.pop()!;
    if (depth > MAX_DEPTH) return "beyond";
    if (!isInvocation(inv)) return "unparseable";
    if (inv.reverted) continue;
    const contract = feltValue(inv.contract);
    const selector = feltValue(inv.selector);
    if (contract === undefined || selector === undefined) {
      // Content the read cannot decode; the rest of the trace is walked for its form alone.
      content = "malformed";
      for (const call of inv.calls) stack.push({ inv: call, depth: depth + 1, path, under: undefined, inTransfer });
      continue;
    }
    let below = under;
    let transferBelow = inTransfer;
    if (selector === EXECUTE) {
      below = { account: contract, calldata: inv.calldata, nonce: feltValue(inv.calldata[1]), transfers: [] };
      out.push(below);
      transferBelow = false;
    } else if (selector === TRANSFER && !inTransfer) {
      if (under !== undefined) {
        const [to, low, high] = inv.calldata.map(feltValue);
        const amount = inv.calldata.length === 3 && low !== undefined && high !== undefined && low < U128 && high < U128 ? low + high * U128 : undefined;
        under.transfers.push({ token: contract, ...(to === undefined ? {} : { to }), ...(amount === undefined ? {} : { amount }), path });
      }
      transferBelow = true;
    }
    for (let i = inv.calls.length - 1; i >= 0; i--) {
      stack.push({ inv: inv.calls[i], depth: depth + 1, path: [...path, i], under: below, inTransfer: transferBelow });
    }
  }
  return content ?? out;
}

/** The outside execution an `execute_from_outside_v2` calldata carries, its signature apart, or undefined where it does not show it whole. */
function executionOf(calldata: readonly unknown[]): Execution | undefined {
  const v = calldata.map(feltValue);
  if (v.length < 6 || v.some((x) => x === undefined)) return undefined;
  const f = v as bigint[];
  const [caller, nonce, after, before, count] = f as [bigint, bigint, bigint, bigint, bigint];
  if (count > BigInt(f.length)) return undefined;
  const calls: Execution["calls"][number][] = [];
  let i = 5;
  for (let c = 0n; c < count; c++) {
    if (i + 3 > f.length || f[i + 2]! > BigInt(f.length)) return undefined;
    const end = i + 3 + Number(f[i + 2]!);
    if (end > f.length) return undefined;
    calls.push({ to: f[i]!, selector: f[i + 1]!, calldata: f.slice(i + 3, end) });
    i = end;
  }
  if (i >= f.length || BigInt(i + 1) + f[i]! !== BigInt(f.length)) return undefined;
  return { caller, nonce, after, before, calls };
}

/** Whether two outside executions are equal, member by member. */
function sameExecution(a: Execution, b: Execution): boolean {
  return (
    a.caller === b.caller &&
    a.nonce === b.nonce &&
    a.after === b.after &&
    a.before === b.before &&
    a.calls.length === b.calls.length &&
    a.calls.every((c, i) => {
      const d = b.calls[i]!;
      return c.to === d.to && c.selector === d.selector && c.calldata.length === d.calldata.length && c.calldata.every((x, j) => x === d.calldata[j]);
    })
  );
}

/** A standard `Transfer` of a receipt or a page: its token, sender, recipient and amount. */
interface Transfer {
  readonly token: bigint;
  readonly from: bigint;
  readonly to: bigint;
  readonly amount: bigint;
}

/**
 * The `Transfer` an event is, where its first key is `EVENT_TRANSFER`: in either standard layout, keyed (keys
 * `[selector, from, to]`, data `[low, high]`) or unkeyed (keys `[selector]`, data `[from, to, low, high]`), each limb
 * below 2^128. `neither` for an event with that key in neither layout, a member that is not a felt among them; undefined
 * for an event whose first key is another.
 */
function transferOf(e: StarknetEvent): Transfer | "neither" | undefined {
  if (feltValue(e.keys[0]) !== TRANSFER_KEY) return undefined;
  const token = feltValue(e.fromAddress);
  const keys = e.keys.map(feltValue);
  const data = e.data.map(feltValue);
  if (token === undefined || keys.includes(undefined) || data.includes(undefined)) return "neither";
  const [from, to, low, high] =
    keys.length === 3 && data.length === 2 ? [keys[1], keys[2], data[0], data[1]] : keys.length === 1 && data.length === 4 ? data : [];
  if (from === undefined || to === undefined || low === undefined || high === undefined || low >= U128 || high >= U128) return "neither";
  return { token, from, to, amount: low + high * U128 };
}

/** A transaction as the read classified it: what it saw there. */
interface Classified {
  readonly seen: Seen<bigint, StarknetMark>[];
}

/**
 * The read of one transaction: its receipt, and where it succeeded at a mark, its trace. Each outside execution under
 * either of H's values is seen: its signer against the reference's `from` and the payee, `same` where it carries the
 * act's own nonce, consumed only where that nonce is executed on the reference's account, what moved (each `Transfer`
 * of the receipt from its signer, by its event's index, and each `transfer` call of zero under it for which its token
 * emitted no `Transfer`, by its call path), the account that names against the payee; and `presented`, the landed
 * outside execution against the one presented, `yes` only where the reference's `from` signed it. A receipt that is
 * `REVERTED` decides nothing: its nonce use is rolled back. What the node answers: `unknown` where it knows no such
 * transaction, `unaccepted` where its receipt is `PRE_CONFIRMED` or names no block, below every mark, `no-trace` where
 * it gives no trace, and `unparseable` where its receipt or trace is out of the reader's form. What the transaction
 * holds, which the read cannot decode: `malformed`
 * where an invocation's contract or selector is not a felt, or where the act that consumed the nonce on a payment names
 * no payee's account beside a `Transfer`-keyed event of neither layout, and `beyond` where its trace is nested deeper
 * than `STARKNET_MAX_TRACE_DEPTH` levels.
 */
async function classify(
  k: Keys,
  query: StatusQuery<unknown, bigint, StarknetMark, Unsealed>,
  reader: StarknetReader,
  tx: bigint,
): Promise<Classified | "unknown" | "unaccepted" | "no-trace" | "unparseable" | "malformed" | "beyond"> {
  const receipt = await reader.receipt(feltOf(tx));
  if (receipt === null) return "unknown";
  if (!isReceipt(receipt)) return "unparseable";
  if (receipt.finality === "PRE_CONFIRMED" || receipt.blockNumber === null) return "unaccepted";
  if (receipt.execution !== "SUCCEEDED") return { seen: [] };
  const trace = await reader.trace(feltOf(tx));
  if (trace === null) return "no-trace";
  const executions = executionsOf(trace);
  if (typeof executions === "string") return executions;
  const transfers = receipt.events.map(transferOf);
  const neither = transfers.includes("neither");
  // Each `Transfer` of the receipt by its sender, with its event's index, so that each execution reads its own once.
  const bySender = new Map<bigint, { t: Transfer; event: number }[]>();
  transfers.forEach((t, event) => {
    if (t === undefined || t === "neither") return;
    const list = bySender.get(t.from);
    if (list === undefined) bySender.set(t.from, [{ t, event }]);
    else list.push({ t, event });
  });
  const seen: Seen<bigint, StarknetMark>[] = [];
  for (const e of executions) {
    if (e.nonce !== k.nonce && e.nonce !== k.other) continue;
    const signer = e.account;
    const fromSigner = bySender.get(signer) ?? [];
    const moved: Moved[] = [
      ...fromSigner.map(({ t, event }) => ({
        asset: feltOf(t.token),
        amount: t.amount.toString(),
        to: feltOf(t.to),
        transaction: feltOf(tx),
        place: event,
      })),
      ...e.transfers
        .filter((z) => z.amount === 0n && z.to !== undefined)
        .filter((z) => !fromSigner.some(({ t }) => t.token === z.token && t.to === z.to && t.amount === 0n))
        .map((z) => ({ asset: feltOf(z.token), amount: "0", to: feltOf(z.to!), transaction: feltOf(tx), place: z.path.join(".") })),
    ];
    const same = e.nonce === k.nonce;
    const consumed = same && signer === k.from;
    const account = moved.some((m) => BigInt(m.to) === k.payee) ? "payee" : moved.length > 0 ? "other" : "none";
    if (consumed && neither && account !== "payee" && query.act === "payment") return "malformed";
    const landed = executionOf(e.calldata);
    const presented = landed === undefined ? "unshown" : signer === k.from && sameExecution(landed, k.presented) ? "yes" : "no";
    const given = (query.others ?? []).some(
      (o) => "ref" in o && isObject(o.ref) && feltValue(o.ref["from"]) === signer && feltValue(o.ref["nonce"]) === e.nonce,
    );
    seen.push({
      transaction: feltOf(tx),
      position: receipt.blockNumber,
      mark: receipt.finality,
      result: "succeeded",
      consumed,
      carries: true,
      party: signer === k.payee ? "payee" : signer === k.from ? "payer" : "other",
      kind: same ? "same" : "other",
      account,
      ...(given ? { given: true } : {}),
      presented,
      moved,
      signer: feltOf(signer),
    });
  }
  return { seen };
}

/**
 * What the read observed, `Facts.ended` among it where a read inside the search ended it at the very position the call
 * started from, so that the next call would read again everything this one read.
 */
interface StarknetRead {
  readonly facts: Facts<bigint, StarknetMark, Unsealed>;
  /**
   * Set where the nonce alone makes the search whole: the read found the transaction that consumed it, which admits no
   * other (profile rule 16), or proved it unconsumed (rule 14). No item the search could not decode then stands, those
   * the search position given carries among them.
   */
  readonly byNonce?: true;
}

/**
 * The read (profile rules 13 to 18): the named transaction first, each other act the caller gave by its transaction,
 * which holds no search, one the read cannot decode being named `given`, and each transaction the search position
 * carries as found below the final mark; then the nonce, as state, at the newest `ACCEPTED_ON_L1` block and at the
 * newest block, an account the node answers `CONTRACT_NOT_FOUND` or `ENTRYPOINT_NOT_FOUND` for running no outside
 * execution at that block, so its nonce valid there. Valid at both, those two reads are the search for H, read whole,
 * lapsed where the final block's own timestamp is at or past `Execute Before`, and, where only the newest block's is,
 * lapsed as read below the final mark; a search position the caller gave comes back past the final block. They prove
 * absence (rules 25 and 26 of the profile `read-status`) only where the payer's account ran the same class at the
 * position at issue and at the final block, and neither was answered `ENTRYPOINT_NOT_FOUND`, which reads no nonce; and
 * while the position carries a transaction found and not shown gone, they state none. Consumed, and its transaction not
 * yet found: the asset's `Transfer` events from the position at issue the reference states, `issued`, or from the
 * search position, to the block at which the nonce was read consumed, a page at a time and at most
 * `STARKNET_MAX_EVENTS` events of a page a call, each `Transfer` from the payer naming a candidate whose receipt and
 * trace are read; an event of neither layout, or a candidate the read cannot decode, named as an item the search could
 * not decode, the search reading on past it. A read inside the search that ends it (a page the node fails, answers out
 * of the reader's form or does not hold, an event out of its form, a page whose continuation is the one asked, or a
 * candidate's receipt or trace the node fails, answers out of the reader's form or does not hold) keeps what was read,
 * holding the search at that read, where the search's position moved before it; where it had not, the read reports the
 * reason. The transaction that consumed the nonce, once found, makes the search whole, and proves absence where the
 * nonce is consumed at the final block and the account's class is the same there as at the position at issue, the nonce
 * admitting no other. The read states the newest `ACCEPTED_ON_L1` block as the head it reached, which no reorganisation
 * undoes, and `start` `none` where the reference states no position, whose listing from block 0, where the node answers
 * that it does not hold its first page, is not read and holds no range left; a position at issue above the newest
 * `ACCEPTED_ON_L1` block reads no nonce and makes no search, `start` `above-head`. Any other is held to the ledger by
 * its block's hash before the nonce is read (`heldToLedger`); where it is not held, the read goes on, since an act it
 * finds stands, and states no absence.
 */
async function readStarknet(
  k: Keys,
  reader: StarknetReader,
  query: StatusQuery<unknown, bigint, StarknetMark, Unsealed>,
  atIssue: AtIssue<bigint, Felt> | undefined,
  seen: Seen<bigint, StarknetMark>[],
  mismatched: () => void,
): Promise<StarknetRead> {
  const issued = atIssue?.number;
  const visited = new Set<bigint>();
  const undecoded: Undecoded[] = [];
  const givenUndecoded: Undecoded[] = [];
  const held = new Set<bigint>();
  let found = false;
  const take = (c: Classified): void => {
    for (const s of c.seen) {
      seen.push(s);
      if (s.consumed) found = true;
    }
  };
  /** The transactions the node gave as ones it has yet to accept in a block. */
  const unaccepted = new Set<bigint>();
  // A transaction read by its name, before any search: one that fails the read ends it, and one the node does not
  // know, or has yet to accept, decides nothing here.
  const readNamed = async (tx: bigint): Promise<void> => {
    visited.add(tx);
    const c = await classify(k, query, reader, tx);
    if (c === "malformed" || c === "unparseable") throw new Stop("unparseable");
    if (c === "beyond") throw new Stop("too-large");
    if (c === "no-trace") throw new Stop("history-gap");
    if (c === "unaccepted") unaccepted.add(tx);
    else if (c !== "unknown") take(c);
  };
  if (k.transaction !== undefined) await readNamed(k.transaction);
  // Each other act given by its transaction is read as a named one is; it holds no search, and one the read cannot
  // decode is named `given` (read-status rule 19). One the node does not know is left to the search, if it meets it.
  for (const tx of givenTransactions(query)) {
    if (visited.has(tx) || held.has(tx)) continue;
    const c = await classify(k, query, reader, tx);
    if (c === "unaccepted") unaccepted.add(tx);
    if (c === "unknown" || c === "unaccepted") continue;
    if (typeof c === "string") {
      held.add(tx);
      givenUndecoded.push({ transaction: feltOf(tx) });
    } else {
      visited.add(tx);
      take(c);
    }
  }
  // Each transaction an earlier call found to consume the nonce below the final mark is read again before anything else
  // decides: a node behind the one that served it, or a reorganisation, leaves it out of every other read of this call
  // (profile rule 13). One this read does not find again stands until it is shown gone, below.
  for (const act of query.search?.acts ?? []) {
    const tx = feltValue(act.transaction)!;
    if (!visited.has(tx) && !held.has(tx)) await readNamed(tx);
  }
  const final = await headAt(reader, FINAL);
  const latest = await headAt(reader, "ACCEPTED_ON_L2");
  // The head the read reached, which a `failed` answer states as `through`, is the newest `ACCEPTED_ON_L1` block: a
  // reorganisation can undo any block above it. The reads of the nonce are the search for H, made at the head of this
  // call, so each call's end is its own head, and no search position carries one (read-status rule 25).
  const through = final.number;
  // A position at issue above the newest `ACCEPTED_ON_L1` block is a range the node has not reached: neither the nonce
  // nor the events are read, the answer keeps the search position given, and the transactions read before stand
  // (read-status rules 18 and 19).
  if (issued !== undefined && final.number < issued) {
    const items = [...givenUndecoded];
    const at = carryingActs(query.search, { payment: k.payment, from: issued }, seen);
    const search = { whole: false, ...(at === undefined ? {} : { at }) };
    return { facts: { seen, search, ...(items.length === 0 ? {} : { undecoded: items }), history: true, through, start: "above-head" } };
  }
  // The position at issue, held to the ledger by its block's hash before anything rests on it, save where the search
  // position given carries it held (read-status rules 4 and 19). With no position at issue the read reports none
  // (read-status rule 18), and nothing it reads proves absence (profile rule 14).
  const hashAt = async (block: bigint): Promise<unknown> => {
    const h: unknown = await reader.blockHash(block);
    const felt = feltValue(h);
    return felt === undefined ? h : feltOf(felt);
  };
  const { held: tied, ...position } = await heldToLedger(atIssue, k.network, query.search?.held === true, hashAt, rejected);
  if (position.start === "mismatch") mismatched();
  const carried = { payment: k.payment, ...(tied === true ? { held: tied } : {}) };
  /** Whether a read of the nonce was answered `ENTRYPOINT_NOT_FOUND`, which reads no nonce and so proves no absence. */
  let unreadNonce = false;
  // An account not deployed, or with no SNIP-9 entry point, at that block runs no outside execution there, so the nonce
  // reads unconsumed; any other error rejects, and the read establishes nothing.
  const validAt = async (block: bigint): Promise<boolean> => {
    const v = await reader.nonceValid(feltOf(k.from), feltOf(k.nonce), block).catch((e: unknown) => {
      if (isObject(e) && NO_OUTSIDE_EXECUTION.includes(e["code"])) {
        if (e["code"] === NO_ENTRY_POINT) unreadNonce = true;
        return true;
      }
      throw e;
    });
    if (v === null) throw new Stop("history-gap");
    if (typeof v !== "boolean") throw new Stop("unparseable");
    return v;
  };
  const validFinal = await validAt(final.number);
  const validLatest = latest.number === final.number ? validFinal : await validAt(latest.number);
  // Valid at both, and the newest block's own timestamp at or past `Execute Before` while the final block's is before
  // it: the validity passed as read below the final mark, which the final mark has not yet shown.
  const lapsedBelow = validFinal && validLatest && final.timestamp < k.before && latest.timestamp >= k.before;
  // Whether the payer's account ran one class at the position at issue, held to the ledger, and at the final block: an
  // account keeps its used nonces where its class puts them, so a nonce read under another class proves nothing, and
  // with no position nothing shows which class to hold it to (profile rule 14). An account not deployed at a block runs
  // none there; a read that fails shows nothing.
  const classAt = async (block: bigint): Promise<bigint | "none" | undefined> => {
    try {
      return feltValue(await reader.classHash(feltOf(k.from), block));
    } catch (e) {
      return isObject(e) && e["code"] === NOT_DEPLOYED ? "none" : undefined;
    }
  };
  const oneClass = async (): Promise<boolean> => {
    if (tied !== true || issued === undefined) return false;
    const before = await classAt(issued);
    return before !== undefined && before === (await classAt(final.number));
  };
  const read = (
    search: { whole: boolean; at?: Unsealed; proven?: boolean; rangeLeft?: false },
    more: { ended?: UnreadableReason; unproven?: boolean; held?: boolean } = {},
  ): StarknetRead => {
    const items = [...givenUndecoded, ...undecoded];
    const value = lapsedBelow
      ? { consumed: false, lapsed: true, mark: "ACCEPTED_ON_L2" as const, head: { consumed: more.held === true } }
      : {
          consumed: !validFinal,
          lapsed: final.timestamp >= k.before,
          mark: FINAL,
          // A transaction found to consume the nonce below the final mark, and not shown gone, consumes it at a head.
          head: { consumed: !validLatest || more.held === true },
          // A nonce whose reads prove nothing is read unconsumed by nothing that shows it so (read-status rule 22).
          ...(more.unproven === true ? { fromSearch: true as const } : {}),
        };
    return {
      facts: { seen, value, search, ...(items.length === 0 ? {} : { undecoded: items }), ...(more.ended === undefined ? {} : { ended: more.ended }), history: true, through, ...position },
    };
  };
  const cursor = query.search;
  const start: Unsealed = { from: cursor?.from ?? issued ?? 0n, ...carried };
  // Valid at both: the two reads of the nonce, H's own carrier, read as state at a block the node holds or refuses, are
  // the search, read whole, and prove absence (read-status rules 25 and 26) where the account's class is one and the
  // same, and neither read was answered `ENTRYPOINT_NOT_FOUND`, which read no nonce (profile rule 14). One that a
  // transaction found to have consumed it belies proves nothing.
  if (validFinal && validLatest) {
    // An earlier call that read the nonce consumed left the block it read it so at, `to`: at a final block it stays
    // consumed whatever this node reads, and above the final block until a final block at or past it shows otherwise.
    const consumed = cursor?.to !== undefined && (cursor.below !== true || cursor.to > final.number);
    const same = !found && !consumed && (await oneClass());
    const proven = same && !unreadNonce;
    // A transaction the position carries that this read did not find again is shown gone only by a nonce proven
    // unconsumed at a final block at or past the one it was found in, and not while the node has yet to accept it.
    const standing = (cursor?.acts ?? []).filter(
      (a) => !(proven && a.block <= final.number && !unaccepted.has(feltValue(a.transaction)!)),
    );
    // A nonce proven unconsumed at the final block leaves no act at or below it, so a search starts after it.
    const past = proven && start.from <= final.number ? { ...start, from: final.number + 1n } : start;
    const next = cursor === undefined ? undefined : { ...(consumed ? { ...cursor, ...carried } : past), acts: standing };
    const at = carryingActs(next, start, seen);
    const answer = read({ whole: true, ...(at === undefined ? {} : { at }), proven }, { unproven: !same, held: consumed || standing.length > 0 });
    return proven ? { ...answer, byNonce: true } : answer;
  }
  // The transaction that consumed the nonce, found and read by its receipt and trace, is the one that did: every act of
  // the payer that carries H runs under the nonce, so the search is whole. It proves that no other landed where the
  // nonce reads consumed at the final block, at or past that transaction's own, and the account's class is the same
  // there as at the position at issue (profile rule 16); the classes are read only where it is not the act.
  const consumer = async (): Promise<StarknetRead> => {
    const given = givenTransactions(query).map(feltOf);
    const isAct = (s: Seen<bigint, StarknetMark>): boolean =>
      (query.act === "agreement" || s.account === "payee") && s.given !== true && !given.includes(s.transaction as Felt);
    const isFinal = (s: Seen<bigint, StarknetMark>): boolean => s.mark === FINAL && s.position !== undefined && s.position <= final.number;
    const consuming = seen.filter((s) => s.consumed);
    const proven = !validFinal && consuming.every((s) => isFinal(s) && !isAct(s)) && (await oneClass());
    const at = carryingActs(undefined, { ...start, ...(cursor?.acts === undefined ? {} : { acts: cursor.acts }) }, seen);
    return { ...read({ whole: true, ...(at === undefined ? {} : { at }), proven }), byNonce: true };
  };
  if (found) return consumer();
  // A listing that ran past the final block, its pages not yet final, is begun again once the nonce reads consumed at
  // the final block (profile rule 15).
  const resumed = cursor?.to !== undefined && !(cursor.below === true && !validFinal) ? cursor : undefined;
  const { from } = start;
  const to = resumed?.to ?? (validFinal ? latest.number : final.number);
  const below = resumed === undefined ? validFinal : resumed.below === true;
  const begun = { continuation: resumed?.continuation, skip: resumed?.skip ?? 0 };
  // The page to read, by its continuation, and the events of it read: the search's position, which moves with each
  // event read and each page.
  let continuation = begun.continuation;
  let skip = begun.skip;
  let candidates = 0;
  const acts = cursor?.acts === undefined ? {} : { acts: cursor.acts };
  /** The position at the page and the events of it read; an event's own names it even at the page's first event. */
  const placeAt = (event?: number): Unsealed => ({
    ...start,
    to,
    ...(continuation === undefined ? {} : { continuation }),
    ...(event !== undefined ? { skip: event } : skip === 0 ? {} : { skip }),
    ...(below ? { below } : {}),
    ...acts,
  });
  // An item the search could not decode: named, and the search reads on past it (read-status rule 19).
  const hold = (tx: bigint): void => {
    held.add(tx);
    undecoded.push({ transaction: feltOf(tx) });
  };
  // A read that ends the search keeps what was read, held at that read; at the position the call started from, nothing
  // was read that the next call would not read again, and the read reports its reason (`Facts.ended`).
  const ended = (reason: UnreadableReason, at: Unsealed): StarknetRead =>
    read({ whole: false, at }, continuation === begun.continuation && skip === begun.skip ? { ended: reason } : {});
  for (let pages = 0; ; pages++) {
    if (pages === STARKNET_MAX_EVENT_PAGES) return read({ whole: false, at: placeAt() });
    let page: unknown;
    try {
      page = await reader.events({ address: feltOf(k.asset), keys: [[EVENT_TRANSFER]], from, to, ...(continuation === undefined ? {} : { continuation }) });
    } catch (e) {
      return ended(rejected(e), placeAt());
    }
    // With no position at issue the listing begins at block 0, and a node that does not hold its first page, as one that
    // keeps no history from block 0 answers, shows no history the listing would read, which with no position is no
    // fault of the search: the listing is not read, the next call on that node reads no more, and what the read reached
    // stands, the nonce read consumed and its transaction not found (read-status rules 18 and 23).
    if (page === null && issued === undefined && continuation === undefined) return read({ whole: false, rangeLeft: false });
    if (page === null) return ended("history-gap", placeAt());
    if (!isPage(page)) return ended("unparseable", placeAt());
    const events = page.events;
    // At most `STARKNET_MAX_EVENTS` events of the page a call: the next call reads the page again from the first left.
    const end = Math.min(events.length, skip + STARKNET_MAX_EVENTS);
    // The consumer, once found, makes the search whole: no candidate after it is read, so no bound cuts it short.
    for (; skip < end && !found; skip++) {
      const e = events[skip]!;
      if (!isEmitted(e)) return ended("unparseable", placeAt(skip));
      const t = transferOf(e);
      if (t === undefined || feltValue(e.fromAddress) !== k.asset || (t !== "neither" && t.from !== k.from)) continue;
      const tx = feltValue(e.transaction)!;
      if (visited.has(tx) || held.has(tx)) continue;
      if (t === "neither") {
        hold(tx);
        continue;
      }
      const at = placeAt(skip);
      if (candidates === STARKNET_MAX_CANDIDATES) return read({ whole: false, at });
      candidates++;
      visited.add(tx);
      let c: Awaited<ReturnType<typeof classify>>;
      try {
        c = await classify(k, query, reader, tx);
      } catch (err) {
        // A candidate whose receipt or trace the node fails ends the search at its event, which the next call reads
        // again, so a node that serves fewer calls a read than the search needs, as a rate limit makes it, still moves
        // the search on.
        return ended(rejected(err), at);
      }
      // A candidate is one the search cannot decode only by what it holds: a read of it that the node answers as one it
      // does not hold, or holds in no accepted block, as one behind the node that listed it, or out of the reader's
      // form, ends the search at its event, which the next call reads again, as a rejection does (read-status rule 19),
      // since an item the search could not decode is never read again.
      if (c === "unknown" || c === "unaccepted" || c === "no-trace") return ended("history-gap", at);
      if (c === "unparseable") return ended("unparseable", at);
      if (typeof c === "string") hold(tx);
      else take(c);
    }
    if (found) {
      undecoded.length = 0;
      return consumer();
    }
    if (skip < events.length) return read({ whole: false, at: placeAt() });
    // Read to its end: a listing past the final block begins again from `from`, since a reorganisation can have moved
    // the transaction to a block it had passed.
    if (page.continuation === null) return read({ whole: true, ...(below ? { at: { ...start, ...acts } } : {}) });
    if (page.continuation === continuation) return ended("unparseable", placeAt());
    continuation = page.continuation;
    skip = 0;
  }
}

/**
 * A search position that carries each transaction found to consume the nonce below the final mark (`StarknetCursor`'s
 * `acts`): those it carries, and those this call found, each at the block this call read it in, and one this call read
 * at the final mark no longer. The position is `at`, or where there is none and this call found one, `start`.
 */
function carryingActs(at: Unsealed | undefined, start: Unsealed, seen: readonly Seen<bigint, StarknetMark>[]): Unsealed | undefined {
  const read = seen.filter((s) => s.consumed);
  const found = read.flatMap((s) => (s.mark === FINAL || s.position === undefined ? [] : [{ transaction: s.transaction as Felt, block: s.position }]));
  if (at === undefined && found.length === 0) return undefined;
  const { acts: carried = [], ...rest } = at ?? start;
  const acts = [...carried.filter((a) => !read.some((s) => s.transaction === feltOf(feltValue(a.transaction)!))), ...found];
  return acts.length === 0 ? rest : { ...rest, acts };
}

/**
 * The read's start: the number of the position at issue a reference states, or undefined where it states none; null
 * where `position` is present and is not one, a block number below 2^64 as a bigint and a `block_hash` felt, `0x` and
 * hex with no leading zero, the spelling the option's `legalContextPosition` holds on Starknet.
 */
function startOf(position: unknown): bigint | undefined | null {
  if (position === undefined) return undefined;
  return isAtIssue(position, "starknet") ? position.number : null;
}

/** The other acts the caller gave by their transaction, as felts, in the order given. */
function givenTransactions(query: StatusQuery<unknown, bigint, StarknetMark, Unsealed>): bigint[] {
  return (query.others ?? []).flatMap((o) => {
    const tx = "transaction" in o ? feltValue(o.transaction) : undefined;
    return tx === undefined ? [] : [tx];
  });
}

/** The newest block at a mark, or a stop where the answer is not one. */
async function headAt(reader: StarknetReader, mark: StarknetMark): Promise<StarknetHead> {
  const h: unknown = await reader.head(mark);
  if (!isObject(h) || typeof h["number"] !== "bigint" || h["number"] < 0n || typeof h["timestamp"] !== "bigint" || h["timestamp"] < 0n) {
    throw new Stop("unparseable");
  }
  return h as unknown as StarknetHead;
}

/**
 * The read of the act the query asks about, as the profile `read-status` answers it through the profile
 * `x402/exact/starknet`'s rules 12 to 22: the named transaction, the nonce as state, and the event search. A query, a
 * reference or a search position that is not one is `unreadable`, `unparseable`, with nothing read, a reader for
 * another network `chain-mismatch`, and a query that gives more than `STARKNET_MAX_CANDIDATES` other acts by their
 * transaction `too-large`. A read before the event search that fails is `unreadable` by its reason: a rejection by its
 * `ReaderError` kind, `too-large` or `unparseable` (`malformed`), and any other `transport`; an answer out of the
 * reader's form `unparseable`; a block whose state the node does not serve, or a named transaction it gives no trace
 * for, `history-gap`; and a named transaction whose trace is nested deeper than `STARKNET_MAX_TRACE_DEPTH` levels
 * `too-large`; unless a transaction it read before, the named one or one the caller gave, settles the act or finds it
 * below the mark asked for. A read inside the event search that fails the same way, a range the node does not hold, or
 * a candidate's receipt or trace the node answers it does not hold (`history-gap`), ends the search: after the search's
 * position moved in the call, `pending`, `search-incomplete`, held at that read, from which the next call reads it
 * again; before, `unreadable` by its reason, unless what the call read settles the act or finds it below the mark asked
 * for. An item the search could not decode, by what it holds, is named, and the search reads on past it, its position
 * carrying it; once the transaction that consumed the nonce is found, none stands. The read starts from the position at
 * issue the reference states (`ref.position`), which `reference` takes from the option the payment answers, as the
 * seller issued it, and from nowhere else: the query gives none, and an `after` a caller writes into it is not read
 * (read-status rule 4); a reference whose position is not a block number below 2^64 as a bigint and a `block_hash` felt
 * is `unparseable`, and so is a search position of another reference, or one whose `check` does not hold over its
 * members but `undecoded`, as one a writer edited (profile rule 12). The position is held to the ledger by its block's
 * hash (`StarknetReader.blockHash`) before the nonce is read, once a search, whose position carries it held: a block
 * the node holds under another hash proves nothing from the position, and the answer is `unreadable`,
 * `position-mismatch`, unless the act is found (read-status rule 19); one it does not hold is `unreadable`,
 * `history-gap`, and a read of it that fails `unreadable` by its reason, unless the act is found. The act found decides
 * first, wherever it lies, at or before the position at issue included; a transaction at or before the position that
 * consumed the nonce and is not the act answers `failed`, `before-position`, only once the search proves absence
 * (read-status rule 16). A position at issue above the newest `ACCEPTED_ON_L1` block is a range the node has not
 * reached: the nonce is not read and no search is made, and the answer is `pending`, `search-incomplete`, with range
 * left, at the search position given where one was, a transaction read before standing. The nonce read proves absence
 * only where the account ran one class at the position's block and at the final one (`StarknetReader.classHash`): where
 * the two differ, or either is not read, an answer that would be `failed` or `instrument-live` is `pending`,
 * `absence-unproven`. Where the reference states no position, which shows no class to hold it to, it proves none; the
 * event search then reads from block 0, and a node that answers that it does not hold the events from block 0 leaves
 * that listing unread, which with no position is no fault: a nonce read consumed whose transaction is not found is then
 * `pending`, `search-incomplete`, with no range left, never `history-gap`. A transaction found to consume the nonce
 * below the final mark is carried by the search position (`StarknetCursor.acts`) and read again by every later call,
 * none of which answers `failed` until it is shown gone. Every `failed` answer states as `through` the newest
 * `ACCEPTED_ON_L1` block read. Felts compare as numbers, and transactions are named in their shortest lowercase
 * spelling. On `settled` the answer states `presented`.
 */
export async function starknetStatus(
  ref: StarknetRefRead,
  reader: StarknetReader,
  query: StatusQuery<StarknetRefRead, bigint, StarknetMark, StarknetCursor>,
): Promise<StarknetStatus> {
  // The read's start is the reference's position at issue, and the query `decide` takes holds it as its `after`, never
  // an `after` the caller wrote into its query (read-status rule 4).
  const issued = startOf(isObject(ref) ? ref["position"] : undefined);
  if (issued === null) return UNPARSEABLE;
  const given = fromReference(query, issued);
  if (!isQuery(given, MARKS) || (given.search !== undefined && !isCursor(given.search))) return UNPARSEABLE;
  const k = await keysOf(ref, given.act);
  // A search position is this payment's, and as an answer of this read gave it: `payment` is the reference's digest, and
  // `check` holds over its members but `undecoded`, so that one edited in any of them, as a `to`, a `held` or an act
  // dropped, is `unparseable`, with nothing read (profile rule 12).
  if (k === undefined || (given.search !== undefined && (given.search.payment !== k.payment || given.search.check !== checkFor(k.payment, given.search)))) {
    return UNPARSEABLE;
  }
  if (!isObject(reader) || reader.network !== k.network) return { state: "unreadable", reason: "chain-mismatch", foreign: [] };
  const others = given.others?.map((o) => {
    const tx = "transaction" in o ? feltValue(o.transaction) : undefined;
    return tx === undefined ? o : { transaction: feltOf(tx) };
  });
  const { search: givenSearch, ...rest } = given;
  const unsealed = givenSearch === undefined ? {} : { search: apart(givenSearch) };
  const q = { ...rest, ...unsealed, ...(others === undefined ? {} : { others }) };
  if (givenTransactions(q).length > STARKNET_MAX_CANDIDATES) return { state: "unreadable", reason: "too-large", foreign: [] };
  const seen: Seen<bigint, StarknetMark>[] = [];
  let read: StarknetRead;
  let mismatch = false;
  try {
    read = await readStarknet(k, reader, q, ref.position, seen, () => (mismatch = true));
  } catch (e) {
    // A read before the search that fails ends the call at the position it began from, which it hands back as given:
    // what was read before it, a transaction looked up, stands where it decides the answer (read-status rule 19).
    const at = carryingActs(q.search, { payment: k.payment, from: issued ?? 0n }, seen);
    const search = { whole: false, ...(at === undefined ? {} : { at }) };
    // A position under another hash than the node's block is a fault no call passes, whatever read fails beside it.
    return sealedFor(k.payment, decide({ seen, search, ended: rejected(e), history: true, ...(mismatch ? { start: "mismatch" as const } : {}) }, q, LEDGER));
  }
  // The nonce alone makes the search whole: the items the search position given carries no longer stand.
  const asked = read.byNonce === true && q.search !== undefined ? { ...q, search: { ...q.search, undecoded: [] } } : q;
  return sealedFor(k.payment, decide(read.facts, asked, LEDGER));
}

/** A search position given, its `check` apart, as the read works on it. */
const apart = ({ check: _check, ...at }: StarknetCursor): Unsealed => at;

/**
 * A position's `check` (profile rule 12): the digest (`checkOf`) of the reference's digest `payment` and of the
 * position's members but `check` and `undecoded`, which no `failed` here rests on.
 */
function checkFor(payment: Hex, at: Unsealed): Hex {
  const { undecoded: _undecoded, ...members } = at;
  return checkOf([payment], members);
}

/** The answer with its search position sealed to the payment it was made for (`checkFor`). */
function sealedFor(payment: Hex, a: StatusAnswer<bigint, StarknetMark, Unsealed>): StarknetStatus {
  return a.state === "pending" && a.search !== undefined ? { ...a, search: { ...a.search, check: checkFor(payment, a.search) } } : (a as StarknetStatus);
}

/**
 * The value a settlement transaction carries in H's place, from the transaction alone (profile rule 23): the nonce of
 * its executed outside execution whose calls reach a `transfer` on the token the option names, `option.asset`, as `0x`
 * and 64 hex digits; H's low 250 bits on a payment, the agreement value's on an agreement, which a holder of the ATR
 * compares with the same bits of its own H, or of `agreementValue` of it. A reader for another network, or an input whose
 * `tx` or option's `asset` is not a felt, is `starknet/wrong-reader`, with nothing read. A failed read, a receipt that is
 * not well formed, or a trace that is missing, holds an invocation that is not well formed, or is nested deeper than
 * `STARKNET_MAX_TRACE_DEPTH` levels, which it reads no further, is `starknet/unreadable`, and no receipt `starknet/not-found`. A receipt at
 * `ACCEPTED_ON_L2` or `ACCEPTED_ON_L1` gives the verdict: a reverted transaction is `starknet/reverted`; a trace that
 * holds no such execution `starknet/no-transfer`; and executions under more than one nonce `starknet/ambiguous`. A
 * `PRE_CONFIRMED` receipt, or one with no block number, gives each of these as `starknet/not-final`. Two calls.
 */
export async function starknetRecover(
  input: RecoverInput<StarknetNetwork, PaymentRequirements | MppChallenge>,
  reader: StarknetReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("starknet/wrong-reader");
  const tx = feltValue(input.tx);
  const asset = feltValue(isObject(input.option) ? input.option["asset"] : undefined);
  if (tx === undefined || asset === undefined) return refusal("starknet/wrong-reader");
  let receipt: StarknetReceipt | null;
  let trace: StarknetInvocation | null;
  try {
    receipt = await reader.receipt(feltOf(tx));
    if (receipt === null) return refusal("starknet/not-found");
    if (!isReceipt(receipt)) return refusal("starknet/unreadable");
    const accepted = receipt.finality !== "PRE_CONFIRMED" && receipt.blockNumber !== null;
    if (receipt.execution === "REVERTED") return accepted ? refusal("starknet/reverted") : refusal("starknet/not-final");
    trace = await reader.trace(feltOf(tx));
  } catch {
    return refusal("starknet/unreadable");
  }
  if (trace === null) return refusal("starknet/unreadable");
  const accepted = receipt.finality !== "PRE_CONFIRMED" && receipt.blockNumber !== null;
  const executions = executionsOf(trace);
  if (executions === "malformed" || executions === "unparseable") return refusal("starknet/unreadable");
  // A trace deeper than lcp walks is a read it did not make whole, and no verdict on the transaction.
  if (executions === "beyond") return refusal("starknet/unreadable");
  const nonces = [...new Set(executions.filter((e) => e.nonce !== undefined && e.transfers.some((t) => t.token === asset)).map((e) => e.nonce!))];
  if (nonces.length === 0) return accepted ? refusal("starknet/no-transfer") : refusal("starknet/not-final");
  if (nonces.length > 1) return accepted ? refusal("starknet/ambiguous") : refusal("starknet/not-final");
  return `0x${nonces[0]!.toString(16).padStart(64, "0")}`;
}

/**
 * The nonce that landed in the named transaction for this transfer, for a party holding the ATR to compare with the
 * hash's low 250 bits: the nonce of the `execute_from_outside_v2` below which, at any depth, a `transfer` call on
 * `ref.asset` has this payment's identity, the digest of its sender, recipient and amount (`starknetIdDigest`). It is
 * found by that identity, not by a recorded nonce. A ref or reader that is not an object, a reader for another network,
 * or a ref whose `transaction` or `asset` is not a felt or whose `idDigest` is not a 32-byte hash, is
 * `starknet/wrong-reader`, with nothing read. A failed read, a receipt that is not well formed, or a trace that is
 * missing or holds an invocation that is not well formed, is `starknet/unreadable`, and no receipt `starknet/not-found`.
 * A receipt at `ACCEPTED_ON_L2` or `ACCEPTED_ON_L1` gives the verdict: a reverted transaction is `starknet/reverted`; a
 * trace that holds no such transfer, or that is nested deeper than `STARKNET_MAX_TRACE_DEPTH` (50) levels, which it
 * reads no further, is `starknet/no-transfer`; and transfers under more than one nonce are `starknet/ambiguous`. A
 * `PRE_CONFIRMED` receipt, or one with no block number, gives each of these as `starknet/not-final`, since a
 * pre-confirmed block can change. Two calls.
 */
export async function starknetLandedNonce(
  ref: { network: StarknetNetwork; transaction: Felt; asset: Felt; idDigest: Hex },
  reader: StarknetReader,
): Promise<Felt | Refusal> {
  if (!isObject(ref) || !isObject(reader) || reader.network !== ref.network) return refusal("starknet/wrong-reader");
  if (feltValue(ref.transaction) === undefined || feltValue(ref.asset) === undefined || normalHash(ref.idDigest) === null) {
    return refusal("starknet/wrong-reader");
  }
  let receipt: StarknetReceipt | null;
  try {
    receipt = await reader.receipt(ref.transaction);
  } catch {
    return refusal("starknet/unreadable");
  }
  if (receipt === null) return refusal("starknet/not-found");
  if (!isReceipt(receipt)) return refusal("starknet/unreadable");
  const accepted = receipt.finality !== "PRE_CONFIRMED" && receipt.blockNumber !== null;
  if (receipt.execution === "REVERTED") return accepted ? refusal("starknet/reverted") : refusal("starknet/not-final");
  const found = await matches(ref, reader);
  if (found === "transport" || found === "unparseable" || found === "history-gap") return refusal("starknet/unreadable");
  if (found === "beyond-bounds" || found.length === 0) {
    return accepted ? refusal("starknet/no-transfer") : refusal("starknet/not-final");
  }
  const nonces = new Set(found.map((n) => feltOf(n)));
  if (nonces.size > 1) return accepted ? refusal("starknet/ambiguous") : refusal("starknet/not-final");
  return [...nonces][0]!;
}

/**
 * The landed nonces of the `transfer` calls on `asset` nested at any depth below an `execute_from_outside_v2`
 * invocation in the trace: for each such call, each distinct nonce of an enclosing invocation for which the call's
 * identity digest, with that invocation's contract as the sender, is the reference's. A call below such a `transfer` is
 * the token's own execution of it and is not read as another transfer. A reverted invocation's whole subtree is
 * skipped. A failed trace read is "transport", no trace "history-gap", and an invocation that is not well formed, or a
 * malformed asset, "unparseable"; a trace nested deeper than `STARKNET_MAX_TRACE_DEPTH` levels is "beyond-bounds", read
 * no further.
 */
async function matches(
  ref: { transaction: Felt; asset: Felt; idDigest: Hex },
  reader: StarknetReader,
): Promise<bigint[] | "transport" | "unparseable" | "history-gap" | "beyond-bounds"> {
  let root: StarknetInvocation | null;
  try {
    root = await reader.trace(ref.transaction);
  } catch {
    return "transport";
  }
  if (root === null) return "history-gap";
  const asset = feltValue(ref.asset);
  if (asset === undefined) return "unparseable";
  const found: bigint[] = [];
  type Execute = { contract: Felt; landed: bigint };
  const stack: { inv: StarknetInvocation; depth: number; above: readonly Execute[] }[] = [{ inv: root, depth: 1, above: [] }];
  while (stack.length > 0) {
    const { inv, depth, above } = stack.pop()!;
    if (depth > MAX_DEPTH) return "beyond-bounds";
    if (!isInvocation(inv)) return "unparseable";
    if (inv.reverted) continue;
    const selector = feltValue(inv.selector);
    if (above.length > 0 && selector === TRANSFER && feltValue(inv.contract) === asset) {
      const [to, low, high] = inv.calldata.map(feltValue);
      if (to !== undefined && low !== undefined && high !== undefined && low < U128 && high < U128) {
        const nonces = new Set<bigint>();
        for (const e of above) {
          const digest = await starknetIdDigest(e.contract, feltOf(to), low + high * U128);
          if (!isRefusal(digest) && hashEquals(digest, ref.idDigest)) nonces.add(e.landed);
        }
        found.push(...nonces);
      }
    }
    let below = above;
    if (selector === TRANSFER && feltValue(inv.contract) === asset) below = [];
    else if (selector === EXECUTE) {
      const landed = feltValue(inv.calldata[1]);
      if (landed !== undefined) below = [...above, { contract: inv.contract, landed }];
    }
    for (const c of inv.calls) stack.push({ inv: c, depth: depth + 1, above: below });
  }
  return found;
}

function isReceipt(r: unknown): r is StarknetReceipt {
  if (!isObject(r)) return false;
  const { finality, execution, blockNumber, events } = r;
  return (
    (finality === "PRE_CONFIRMED" || finality === "ACCEPTED_ON_L2" || finality === "ACCEPTED_ON_L1") &&
    (execution === "SUCCEEDED" || execution === "REVERTED") &&
    (blockNumber === null || typeof blockNumber === "bigint") &&
    Array.isArray(events) &&
    events.every(isEvent)
  );
}

function isEvent(e: unknown): e is StarknetEvent {
  if (!isObject(e)) return false;
  const { fromAddress, keys, data } = e;
  return (
    typeof fromAddress === "string" &&
    Array.isArray(keys) &&
    keys.every((k) => typeof k === "string") &&
    Array.isArray(data) &&
    data.every((d) => typeof d === "string")
  );
}

function isEmitted(e: unknown): e is StarknetEmittedEvent {
  return isEvent(e) && feltValue((e as unknown as Record<string, unknown>)["transaction"]) !== undefined;
}

function isPage(p: unknown): p is StarknetEventPage {
  if (!isObject(p) || !Array.isArray(p["events"])) return false;
  const c = p["continuation"];
  return c === null || (typeof c === "string" && c.length > 0 && c.length <= STARKNET_MAX_CONTINUATION);
}

function isInvocation(v: unknown): v is StarknetInvocation {
  if (!isObject(v)) return false;
  return (
    typeof v["contract"] === "string" &&
    typeof v["selector"] === "string" &&
    Array.isArray(v["calldata"]) &&
    typeof v["reverted"] === "boolean" &&
    Array.isArray(v["calls"])
  );
}

// ── The pairing.

const check: OptionFilter = (o) => {
  if (!isObject(o) || o.scheme !== "exact") return refusal("x402/option-not-this-pairing");
  if (typeof o.network !== "string" || !o.network.startsWith("starknet:")) return refusal("x402/option-not-this-pairing");
  const extra: unknown = o.extra;
  if (!isObject(extra)) return refusal("starknet/option-malformed");
  const method = extra["assetTransferMethod"];
  if (method !== undefined && method !== "default") return refusal("x402/option-not-this-pairing");
  const flow = extra["paymentFlow"];
  if (flow !== undefined && flow !== "authorization") return refusal("x402/option-not-this-pairing");
  if (!NETWORKS.includes(o.network)) return refusal("starknet/network-malformed");
  const feePayer = feltValue(extra["feePayer"]);
  if (feltValue(o.asset) === undefined || feltValue(o.payTo) === undefined || feePayer === undefined) {
    return refusal("starknet/felt-malformed");
  }
  if (feePayer === 0n || feePayer === BigInt(ANY_CALLER)) return refusal("starknet/caller-forbidden");
  const zero = o.amount === "0" && starknetFloor({ asset: o.asset as string, network: o.network as StarknetNetwork }) === 0n;
  if (!zero && (!isAmount(o.amount) || decimalBelow(o.amount, U256_LIMIT) === undefined)) return refusal("starknet/option-malformed");
  if (!isTimeoutSeconds(o.maxTimeoutSeconds)) return refusal("starknet/option-malformed");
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
 * x402's typed data for the chosen option, with `Nonce` the hash's low 250 bits, or for the act `agreement` the low 250
 * bits of the agreement's value (profile rule 4). H is checked first, then the act, then the form of the choice's
 * `from` and `now`, then its document and option, then `from` against the option's fee payer.
 */
async function build(
  c: { required: PaymentRequired; accepted: PaymentRequirements; from: Felt; now: number },
  h: AtrHash,
  act?: Act,
): Promise<StarknetUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (act !== undefined && act !== "payment" && act !== "agreement") return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("starknet/option-malformed");
  const { required, accepted, from, now } = c;
  const account = feltValue(from);
  if (account === undefined) return refusal("starknet/felt-malformed");
  if (!Number.isSafeInteger(now) || now < 0) return refusal("starknet/option-malformed");
  const ok = chosen(required, accepted, check);
  if (ok !== true) return ok;
  const feePayer = accepted.extra!["feePayer"] as Felt;
  if (account === feltValue(feePayer)) return refusal("starknet/caller-forbidden");
  const nonce = snNonce(act === "agreement" ? await agreementValue(nh) : nh);
  if (isRefusal(nonce)) return nonce;
  const typedData = outsideExecution({
    network: accepted.network as StarknetNetwork,
    feePayer,
    asset: accepted.asset as Felt,
    payTo: accepted.payTo as Felt,
    amount: BigInt(accepted.amount),
    executeBefore: now + accepted.maxTimeoutSeconds,
    nonce,
  });
  if (isRefusal(typedData)) return typedData;
  const payer = feltOf(account);
  return {
    request: { kind: "starknet-snip12", typedData, account: payer },
    complete(signature: readonly Felt[]): StarknetPayment | Refusal {
      if (!Array.isArray(signature) || signature.length < 1 || signature.length > STARKNET_MAX_SIGNATURE_FELTS) {
        return refusal("starknet/signature-malformed");
      }
      if (!signature.every((s) => feltValue(s) !== undefined)) return refusal("starknet/signature-malformed");
      return paymentWith(required, accepted, {
        from: payer,
        outsideExecution: { typedData, signature: [...signature] },
      });
    },
  };
}

type Signed = {
  accepted: PaymentRequirements;
  from: Felt;
  nonce: bigint;
  caller: bigint;
  calls: readonly Record<string, unknown>[];
  message: Record<string, unknown>;
  h: AtrHash;
};

/**
 * The signed typed data's checks, H, and who may execute it: the domain, the chain id and the `Nonce`; then H, given
 * with the act, where the `Nonce` is the low 250 bits of the value that act carries, or else from the echoed legal
 * context, where they are its low 250 bits; then the `Caller`, which is the option's `extra.feePayer`; then the calls,
 * each a `transfer`.
 */
async function signed(presented: unknown, given?: { readonly act: Act; readonly h: AtrHash }): Promise<Signed | Refusal> {
  const p = presentedWith(presented, check);
  if (isRefusal(p)) return p;
  const from = p.payload["from"];
  if (feltValue(from) === undefined) return refusal("starknet/felt-malformed");
  const oe = p.payload["outsideExecution"];
  const td = isObject(oe) ? oe["typedData"] : undefined;
  if (!isObject(td) || (jsonBytes(td) ?? Number.POSITIVE_INFINITY) > STARKNET_MAX_TYPED_DATA_BYTES) {
    return refusal("starknet/typed-data-malformed");
  }
  const domain = td["domain"];
  const message = td["message"];
  if (td["primaryType"] !== "OutsideExecution" || !isObject(domain) || !isObject(message)) {
    return refusal("starknet/typed-data-malformed");
  }
  if (domain["name"] !== "Account.execute_from_outside") return refusal("starknet/typed-data-malformed");
  if ((domain["version"] !== 2 && domain["version"] !== "2") || (domain["revision"] !== 1 && domain["revision"] !== "1")) {
    return refusal("starknet/typed-data-malformed");
  }
  const chain = chainIdValue(domain["chainId"]);
  if (chain === undefined || chain !== BigInt(chainIdFelt(p.accepted.network as StarknetNetwork))) {
    return refusal("starknet/typed-data-malformed");
  }
  const nonce = feltValue(message["Nonce"]);
  const caller = feltValue(message["Caller"]);
  const calls = message["Calls"];
  if (nonce === undefined || caller === undefined || !Array.isArray(calls) || calls.length === 0 || !calls.every(isObject)) {
    return refusal("starknet/typed-data-malformed");
  }
  let h: AtrHash;
  if (given !== undefined) {
    const gh = isObject(given) ? normalHash(given.h) : null;
    if (gh === null || (given.act !== "payment" && given.act !== "agreement")) return refusal("x402/payload-malformed");
    const carried = BigInt(given.act === "agreement" ? await agreementValue(gh) : gh) & MASK_250;
    if (carried !== nonce) return refusal("starknet/nonce-not-bound");
    h = gh;
  } else {
    const ext = p.extensions;
    const lc = isObject(ext) ? ext[LEGAL_CONTEXT] : undefined;
    const decoded = fromLegalContext({ legalContext: isObject(lc) ? lc["info"] : undefined });
    if (decoded === null) return refusal("starknet/no-legal-context");
    if ((BigInt(decoded.h) & MASK_250) !== nonce) return refusal("starknet/nonce-not-bound");
    h = decoded.h;
  }
  if (caller !== feltValue(p.accepted.extra!["feePayer"])) return refusal("starknet/caller-not-fee-payer");
  for (const call of calls as Record<string, unknown>[]) {
    // SNIP-12's `selector` type reads a string that is not hex as a function name and hashes its sn_keccak, so a
    // decimal there is another message: the selector is read as hex only.
    const selector = feltValue(call["Selector"]);
    if (selector === undefined) return refusal("starknet/typed-data-malformed");
    if (selector !== TRANSFER) return refusal("starknet/selector-not-transfer");
  }
  return { accepted: p.accepted, from: from as Felt, nonce, caller, calls: calls as Record<string, unknown>[], message, h };
}

/**
 * H as the payment carries it in the low 250 bits of the signed `Nonce`: from the echoed legal context, or, given the
 * act and H, H where the `Nonce` is the low 250 bits of the value that act carries (profile rules 3 to 5). It refuses a
 * `Caller` that is not the option's `extra.feePayer` and a call that is not a `transfer`. The signature is not verified
 * here; the payer's account contract verifies it at execution.
 */
async function bound(presented: unknown, given?: { readonly act: Act; readonly h: AtrHash }): Promise<AtrHash | Refusal> {
  const s = await signed(presented, given);
  return isRefusal(s) ? s : s.h;
}

/**
 * The read keys (profile rule 11): the payer's account, the token, the signed nonce (given the act and H, checked as
 * `bound` checks it), `settleBy`, which is `Execute Before`, the payee, the `payTo` of the option the payment answers,
 * and the outside execution as presented, each member a felt in its shortest spelling. A presented `accepted` that is
 * not that option is `x402/accepted-not-option`. `Execute After` and `Execute Before` are below 2^64, `Execute Before`
 * also a safe integer; they and each call's `To` and `Calldata` are read in each spelling SNIP-12 and starknet.js hash
 * as that value (`messageFelt`: hex, a decimal string or a safe integer), and given back as felts in their shortest
 * spelling. The `Nonce`, `Caller` and `Selector` `bound` reads are hex: SNIP-12 hashes a `Selector` that is not hex as
 * a name. The position at issue is the option's, where it states one, from its `extra.legalContextPosition`
 * (`positionOf`; malformed, `x402/issue-position-malformed`): the block number as a bigint and its `block_hash` as stated,
 * never read from the payment's `accepted`.
 */
async function reference(
  presented: unknown,
  option: PaymentRequirements,
  given?: { readonly act: Act; readonly h: AtrHash },
): Promise<StarknetRef | Refusal> {
  const s = await signed(presented, given);
  if (isRefusal(s)) return s;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(s.accepted, option)) return refusal("x402/accepted-not-option");
  // The position is the seller's, read from the option the payment answers, after the payment's `accepted` is held to
  // it, so that a changed one is refused as any other changed member is (read-status rule 4).
  const stated = positionOf(option);
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated) as AtIssue<bigint, Felt> | undefined;
  const after = u64Value(s.message["Execute After"]);
  const before = u64Value(s.message["Execute Before"]);
  if (after === undefined || before === undefined || before > BigInt(Number.MAX_SAFE_INTEGER)) {
    return refusal("starknet/typed-data-malformed");
  }
  const calls: StarknetCall[] = [];
  for (const call of s.calls) {
    const to = messageFelt(call["To"]);
    const data = call["Calldata"];
    const calldata = Array.isArray(data) ? (data as Json[]).map(messageFelt) : [undefined];
    if (to === undefined || calldata.some((d) => d === undefined)) return refusal("starknet/typed-data-malformed");
    calls.push({ to: feltOf(to), selector: feltOf(TRANSFER), calldata: (calldata as bigint[]).map(feltOf) });
  }
  return {
    network: s.accepted.network as StarknetNetwork,
    from: feltOf(feltValue(s.from)!),
    asset: feltOf(feltValue(s.accepted.asset)!),
    nonce: feltOf(s.nonce),
    payee,
    settleBy: Number(before),
    presented: { caller: feltOf(s.caller), nonce: feltOf(s.nonce), executeAfter: feltOf(after), executeBefore: feltOf(before), calls },
    ...(position === undefined ? {} : { position }),
  };
}

/**
 * The option as the ATR's binding slot holds it: on this pairing the hash rides in the signed nonce, not in the option,
 * and the agreement its payment follows, which the seller writes after H, is left out (`withoutAgreement`). An option
 * that carries a `refused` member is `x402/option-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return withoutAgreement(option);
}

/** The binding record: it names no binding pattern. */
const pattern: LcpPattern = deepFreeze({
  profile: ID,
  onChain: true,
  zeroPartyRecoverable: false,
  forwardIndexable: false,
});

/**
 * `x402/exact/starknet`. The payee broadcasts (`broadcaster` answers `"payee"`): the settler executes the outside
 * execution the payer signed as its named `Caller`; `status` reads the nonce on the payer's account and finds the
 * transaction that consumed it; `recover` reads the nonce back from a transaction.
 */
export const exactStarknet = Object.freeze({
  id: ID,
  data: STARKNET[ID],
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
  status: starknetStatus,
  recover: starknetRecover,
}) satisfies Entry<
  typeof ID,
  StarknetPayment,
  StarknetRef,
  StarknetReader,
  X402Forms & {
    choice: Parameters<typeof build>[0];
    unsigned: StarknetUnsigned;
    landed: { h: AtrHash; transaction?: Felt };
    network: StarknetNetwork;
    query: StatusQuery<StarknetRefRead, bigint, StarknetMark, StarknetCursor>;
    answer: StarknetStatus;
  }
>;
