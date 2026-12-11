/**
 * Polkadot Asset Hub: the profile pairing `x402/exact/polkadot/lcp-assets-remark`, in which the payer signs one
 * extrinsic that transfers an asset and remarks the ATR hash's LCP string.
 *
 * Its call is `utility.batch_all([assets.transfer_keep_alive, system.remark_with_event])`, the remark the hash's LCP
 * string; the settlement is read by the signer's account nonce through polkadot-rest-api. An extrinsic is decoded by
 * the metadata of the runtime that executed its block, and the profile's call is built by the metadata of the runtime
 * it is built for (`polkadotRuntime`): lcp holds no pallet or call index and no list of runtimes.
 *
 * @module
 */
import { blake2b } from "@noble/hashes/blake2.js";
import { base58 } from "@scure/base";
import { fromLcpString, hashEquals, toLcpString, type AtrHash, type Json } from "./core.js";
import type { Hex } from "./evm.js";
import { deepFreeze, isObject, normalHash } from "./fields.js";
import type { PolkadotPaymentPayload } from "./internal/polkadot.js";
import {
  CALL_DEPTH,
  compact,
  compactAt as compactOf,
  eraAt,
  layoutOf,
  parseMetadata,
  preambleOf,
  Unparseable,
  type CallKind,
  type Layout,
  type Preamble,
} from "./internal/polkadot-metadata.js";
import { advertiseFor, chosen, isAmount, isTimeoutSeconds, paymentWith, positionOf, presentedWith, readFor, sameJson, x402Broadcaster, type X402Read, type X402Forms } from "./internal/x402.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { POLKADOT } from "./internal/data/polkadot.js";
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
export type { PolkadotPayload, PolkadotPaymentPayload } from "./internal/polkadot.js";
export type { X402Payment, X402Read } from "./internal/x402.js";

export type PolkadotNetwork = "polkadot:68d56f15f85d3136970ec16946040bc1" | "polkadot:67f9723393ef76214df0118c34bbbd3d";
const POLKADOT_NETWORKS: readonly PolkadotNetwork[] = Object.freeze([
  "polkadot:68d56f15f85d3136970ec16946040bc1",
  "polkadot:67f9723393ef76214df0118c34bbbd3d",
]);

/** The profile's `assetTransferMethod`. */
export const LCP_ASSETS_REMARK = "lcp-assets-remark";

/**
 * The profile's call. `B` is what its bytes are backed by: `decodeProfileCall` gives `ProfileCall<ArrayBuffer>`, each
 * byte field in its own fresh `ArrayBuffer`, and `encodeProfileCall` takes any backing.
 */
export interface ProfileCall<B extends ArrayBufferLike = ArrayBufferLike> {
  assetId: number;
  dest: Uint8Array<B>;
  amount: bigint;
  remark: Uint8Array<B>;
}

export interface PolkadotExtrinsic {
  at: { height: bigint; hash: Hex };
  hash: Hex;
  success: boolean;
  events: readonly { pallet: string; method: string; data: readonly Json[] }[];
}

/**
 * The state a runtime is read in: a block, by its hash or its height, names the runtime that executed it, read in the
 * state of the block's parent, the state a block is executed in; `{ after: block }` names the runtime that executes the
 * blocks after it, read in the state of that block itself, which holds a runtime upgrade the block enacted.
 */
export type PolkadotState = Hex | bigint | { readonly after: Hex | bigint };

/**
 * Bounded, read-only calls against one network's `polkadot-rest-api`, and its declared `json-rpc` side endpoint for the
 * validation of a presented extrinsic and for a block's hash and a runtime's version and metadata. Every failure
 * rejects. A block is named by its hash, or by its height: the block the endpoint holds at that height.
 */
export interface PolkadotReader {
  readonly network: PolkadotNetwork;
  /** `GET /blocks/{block}/extrinsics/{index}`; null when the block or extrinsic does not exist. */
  extrinsic(block: Hex | bigint, index: number): Promise<PolkadotExtrinsic | null>;
  /** `GET /blocks/{block}/extrinsics-raw`; null when the block does not exist. */
  rawExtrinsics(block: Hex | bigint): Promise<readonly Hex[] | null>;
  /**
   * The hash of the block the endpoint holds at `height` (`chain_getBlockHash`), `0x` and 64 hex digits; null where it
   * holds none. The read resolves each height it reads once, and reads that block's extrinsics, runtime and records by
   * the hash, so that a reorganisation between two reads cannot pair one block's items with another's runtime; and it
   * holds the position at issue to the chain by the hash at that height.
   */
  blockHash(height: bigint): Promise<Hex | null>;
  /** `GET /blocks/head/header` → number: the most recently finalized height. */
  finalizedHeight(): Promise<bigint>;
  /** `GET /blocks/head/header?finalized=false` → number: the latest head the endpoint serves. */
  headHeight(): Promise<bigint>;
  /** `GET /accounts/{account}/balance-info?at=` → nonce: the account's nonce at the finalized block, or at the head. */
  accountNonce(account: Hex, at: "finalized" | "head"): Promise<bigint>;
  /**
   * `TaggedTransactionQueue_validate_transaction` of the extrinsic at the best block, through the `json-rpc` endpoint:
   * whether it answered valid, and the height of the block the call ran at, `state_call`'s `at`, pinned before the call,
   * never a head read apart from it.
   */
  validate(extrinsic: Hex): Promise<{ valid: boolean; head: bigint }>;
  /**
   * The version of the runtime the state `state` holds (`PolkadotState`): for a block, the runtime that executed it,
   * which decoded its extrinsics, read in the state of the block's parent; for `{ after: block }`, the runtime that
   * executes the blocks after it, read in the state of that block. Its `specName` and `specVersion`
   * (`state_getRuntimeVersion` at that state's block hash; polkadot-rest-api: `GET /runtime/spec?at=` that hash), and
   * `codeHash`, the BLAKE2b-256 of the runtime's code in that state (`state_getStorageHash` of `:code`, the key
   * `0x3a636f6465`, at that hash), `0x` and 64 hex digits. Null where the endpoint holds no such block, or answers that it
   * no longer holds that state.
   */
  runtime(state: PolkadotState): Promise<{ specName: string; specVersion: number; codeHash: Hex } | null>;
  /**
   * The metadata of that runtime, read in the same state: the SCALE `RuntimeMetadataPrefixed` as hex, at version 16
   * where `Metadata_metadata_versions` lists 16 (`state_call` of `Metadata_metadata_at_version` with `0x10000000`), else
   * at 15 where it lists 15, else `state_getMetadata`'s, version 14; never the unstable version `u32::MAX`; the `Option`
   * and the length `Metadata_metadata_at_version` answers with stripped. `Metadata_metadata_versions` is the runtime's
   * from version 2 of its `Metadata` API, which its version's `apis` names; a runtime below it is read by
   * `state_getMetadata`. Null where the endpoint holds no such block, or answers that it no longer holds that state.
   */
  metadata(state: PolkadotState): Promise<Hex | null>;
}

/** A signed extrinsic's era: mortal, with its period and phase, or immortal. */
export type PolkadotEra = { readonly period: number; readonly phase: number } | "immortal";

/**
 * The read keys of the presented extrinsic, from its signed bytes: the signer's 32-byte account, the account nonce and
 * the era it signed, and the extrinsic itself, which the read validates and compares with what landed; with the
 * accepted option's network, the payee, the `payTo` of the option the payment answers, the key of the two party tests
 * and no search key, and the position at issue that option states, where it states one.
 */
export interface PolkadotRef {
  network: PolkadotNetwork;
  payee: string;
  signer: Hex;
  nonce: string;
  era: PolkadotEra;
  extrinsic: Hex;
  /**
   * The position at issue the option the payment answers states in `extra.legalContextPosition`, as the seller issued
   * it (read-status rule 4): a finalized block height and that block's hash, `0x` and 64 hex digits in lower case.
   * `reference` takes it from that option alone; absent where it states none. `polkadotStatus` searches from the block
   * after it, and reads with no position where it is absent.
   */
  readonly position?: AtIssue<bigint, Hex>;
}

/**
 * The search's position, which a `pending` answer of a search returns and the next call takes: the next block to read,
 * never above the finalized height's next, the one a search read whole gives, so that the next call reads on from it and
 * reads again only the blocks the chain can still change; the items of that block already read; the timepoint of
 * the signer's extrinsic at the signed nonce where the search found it at or below the finalized height, which the next
 * call reads again; and `undecoded`, the items the search could not decode, by their timepoints, which `decide` writes
 * (read-status rule 19): the search reads on past each, and the next call names it again without reading it again.
 */
export interface PolkadotCursor extends CarriesUndecoded {
  readonly next: bigint;
  /**
   * The items of block `next` already read, in the block's order, where a read ended the search inside that block and
   * it is at or below the finalized height: the next call passes over them where it reads that block at or below the
   * finalized height. A positive integer; absent where no item of the block was read.
   */
  readonly skip?: number;
  /**
   * The timepoint of the signer's extrinsic at the signed nonce, the one item that consumed the single-use value where
   * the reference is confirmed (`polkadotStatus`), where the search found it at or below the finalized height, confirmed
   * or not: the next call reads it again, the search being past it, since what the read answers of the value rests on
   * it alone. The read never answers `failed` on it: once the search is read whole it answers `pending`,
   * `absence-unproven`, where a search that proves absence would answer `failed`, `transaction-failed` or
   * `instrument-consumed`, the search proving none, and `pending`, `search-incomplete` before. A read of it that fails
   * ends that call at the position it began from, this one standing: one the endpoint rejects or answers out of its
   * shape, and one that does not locate it, which the finalized chain holds, `history-gap` (read-status rule 19). No
   * other item the search met is carried but those it could not decode (`undecoded`): each is named in the answer of the
   * call that met it.
   */
  readonly instrument?: string;
  /**
   * The head at which the chain's validation of the presented extrinsic answered valid, which proves the era's last
   * block; kept in the position so that the next call takes it back.
   */
  readonly validated?: bigint;
}

/** What `polkadotStatus` takes beside the reference and the reader: the profile `read-status`'s query. */
export type PolkadotQuery = StatusQuery<PolkadotLanded, bigint, PolkadotMark, PolkadotCursor>;

/** The reference with what the caller adds: H, and the timepoint a settler named, a hint. */
export type PolkadotLanded = PolkadotRef & { h: AtrHash; transaction?: string };

/**
 * The answer of `polkadotStatus`, as the profile `read-status` gives it. Its marks are `head` and `finalized`, in that
 * order, and its position the block height. A transaction is named by its timepoint, `<block hash>-<index>`. A
 * `settled` answer states `presented`: `yes` where the landed extrinsic's signed body, its signature apart, is the
 * presented one's, `no` where it is not. Each transfer of what moved is named by the timepoint and its place: the
 * event's index among the extrinsic's events, or, for a transfer call of zero, which emits no event, `call` and the
 * index of each call on the path from the extrinsic's own call down to it (`call 0` for the profile's own). Its
 * `signer` is the extrinsic's signer, and its `authority` the wrapper it acted through for the payer, `proxy.proxy` or
 * `multisig.as_multi_threshold_1`, absent where it signed as the payer. A `pending` answer that holds the head at which the chain's validation of the presented
 * extrinsic answered valid keeps it in its search position, `validated`, for the next call.
 */
export type PolkadotStatus = StatusAnswer<bigint, PolkadotMark, PolkadotCursor>;

export type PolkadotMark = "head" | "finalized";
const MARKS: readonly PolkadotMark[] = ["head", "finalized"];

/** The call the payer's signer wraps in an extrinsic, and how that extrinsic completes the payment. */
export interface PolkadotUnsigned {
  request: { kind: "substrate-call"; network: PolkadotNetwork; call: Uint8Array<ArrayBuffer> };
  complete(extrinsic: Uint8Array): PolkadotPaymentPayload | Refusal;
}

const ID = "x402/exact/polkadot/lcp-assets-remark" as const;

/**
 * The pairing's bounds, each lcp's own with its reason. `extrinsic`: lcp's bound on the bytes of the presented
 * extrinsic, length prefix included, which the profile's extrinsic fits many times over. `remark`: the 77 ASCII bytes
 * `lcp:sha256:` and H. `call`: the longest profile call, both compacts in their widest form, a `u32` asset id and a
 * `u128` amount. `searchBlocks`: lcp's resource bound, the blocks one call of `polkadotStatus` reads of its search, so
 * that each call's reads are bounded; the next call takes the search's position. The search reads every item whatever
 * its size: an item's preamble is decoded by the metadata of the runtime that executed its block, in time linear in its
 * bytes, and so is its call. An act of the payer's holding the remark whose call it does not decode, holding a call it
 * does not read, and whose events name no transfer to the payee, is named among the items the search could not decode,
 * since a transfer of zero in its call would name the payee and emits no event. The era's longest life is the chain's
 * own `System.BlockHashCount`, read from the runtime's metadata.
 */
export const POLKADOT_BOUNDS = Object.freeze({
  extrinsic: 4096,
  remark: 77,
  call: 141,
  searchBlocks: 64,
} as const);
const MAX_EXTRINSIC = POLKADOT_BOUNDS.extrinsic;
const REMARK_LENGTH = POLKADOT_BOUNDS.remark;
const U32_LIMIT = 1n << 32n;
const U128_LIMIT = 1n << 128n;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const LOWER_HEX = /^0x(?:[0-9a-f]{2})*$/;
const ANY_HEX = /^0x(?:[0-9a-fA-F]{2})*$/;
const TIMEPOINT = /^(0x[0-9a-fA-F]{64})-(0|[1-9][0-9]{0,9})$/;
const BARE_HASH = /^0x[0-9a-fA-F]{64}$/;
const SS58_PREFIX = new TextEncoder().encode("SS58PRE");
const ENCODER = new TextEncoder();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ── bytes ────────────────────────────────────────────────────────────────────────────────────────────────────────────

function toHex(b: Uint8Array): Hex {
  let s = "0x";
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, "0");
  return s as Hex;
}

/** The bytes of `0x` and an even count of hex digits, either case. */
function fromHex(h: string): Uint8Array {
  const out = new Uint8Array((h.length - 2) / 2);
  const digit = (c: number): number => (c <= 57 ? c - 48 : (c | 32) - 87);
  for (let i = 0; i < out.length; i++) out[i] = (digit(h.charCodeAt(2 + 2 * i)) << 4) | digit(h.charCodeAt(3 + 2 * i));
  return out;
}

function concat(...parts: readonly (Uint8Array | readonly number[])[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** A canonical `Compact` at `at` of a value of at most `width` bytes, `u128`'s where none is given: the value and the index after it, or null. */
function compactAt(b: Uint8Array, at: number, width = 16): { value: bigint; next: number } | null {
  return compactOf(b, at, width);
}

function blake256(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 32 });
}

// ── the runtime's metadata ───────────────────────────────────────────────────────────────────────────────────────────

/**
 * A runtime the profile's call is built for: the network, and the runtime `polkadotRuntime` read there, its `specName`,
 * `specVersion` and `codeHash` as the reader's `runtime` named them. Only `polkadotRuntime` makes one, holding what it
 * read of the runtime's metadata; `build`, `encodeProfileCall` and `decodeProfileCall` take no other.
 */
export interface PolkadotRuntime {
  readonly network: PolkadotNetwork;
  readonly specName: string;
  readonly specVersion: number;
  readonly codeHash: Hex;
}

/** The layout of each runtime `polkadotRuntime` made. */
const RUNTIMES = new WeakMap<PolkadotRuntime, Layout>();

/**
 * The layouts each reader has given, by the runtime its `runtime` named, its `specName`, `specVersion` and `codeHash`:
 * a runtime's metadata is parsed once a reader, and what one reader's endpoint served never decodes another reader's
 * blocks.
 */
const LAYOUTS = new WeakMap<PolkadotReader, Map<string, Layout | "none">>();

/** The calls of the profile's call, in its order: the batch, the transfer and the remark. */
const PROFILE_CALLS: readonly CallKind[] = ["utility.batch_all", "assets.transfer_keep_alive", "system.remark_with_event"];

/**
 * The runtime the state `state` holds, and its layout: `reader.runtime`, then, where the reader has given no layout for
 * that runtime, `reader.metadata`, parsed (`parseMetadata`, `layoutOf`) and held to the runtime's own `System.Version`,
 * whose `spec_name` and `spec_version` must be those `runtime` named. `none` where the metadata is of a version lcp does
 * not decode, below 14. A read that rejects is `transport`; one answered null, `history-gap`; an answer out of its
 * shape, metadata that does not parse, or a `System.Version` that disagrees, `unparseable`.
 */
async function runtimeLayout(
  reader: PolkadotReader,
  state: PolkadotState,
): Promise<{ runtime: { specName: string; specVersion: number; codeHash: Hex }; layout: Layout | "none" } | "transport" | "history-gap" | "unparseable"> {
  let v: unknown;
  try {
    v = await reader.runtime(state);
  } catch {
    return "transport";
  }
  if (v === null) return "history-gap";
  if (
    !isObject(v) ||
    typeof v["specName"] !== "string" ||
    !Number.isSafeInteger(v["specVersion"]) ||
    (v["specVersion"] as number) < 0 ||
    typeof v["codeHash"] !== "string" ||
    !BARE_HASH.test(v["codeHash"])
  ) {
    return "unparseable";
  }
  const runtime = { specName: v["specName"], specVersion: v["specVersion"] as number, codeHash: v["codeHash"].toLowerCase() as Hex };
  let held = LAYOUTS.get(reader);
  if (held === undefined) LAYOUTS.set(reader, (held = new Map()));
  const key = JSON.stringify([runtime.specName, runtime.specVersion, runtime.codeHash]);
  const known = held.get(key);
  if (known !== undefined) return { runtime, layout: known };
  let hex: unknown;
  try {
    hex = await reader.metadata(state);
  } catch {
    return "transport";
  }
  if (hex === null) return "history-gap";
  if (typeof hex !== "string" || !ANY_HEX.test(hex)) return "unparseable";
  let layout: Layout | "none";
  try {
    const parsed = parseMetadata(fromHex(hex));
    layout = parsed.body === undefined ? "none" : layoutOf(parsed);
  } catch (e) {
    if (e instanceof Unparseable) return "unparseable";
    throw e;
  }
  if (layout !== "none" && (layout.specName !== runtime.specName || layout.specVersion !== runtime.specVersion)) return "unparseable";
  held.set(key, layout);
  return { runtime, layout };
}

/**
 * The runtime that executes the blocks after `block`, a block hash or a height, read through `reader` in that block's
 * own state (`{ after: block }`), for building the profile's call (`build`, `encodeProfileCall`): its version, and its
 * metadata, parsed and held to the runtime's own `System.Version`. A payer builds for the runtime the chain runs by
 * naming the latest block it knows, whose state holds the runtime that executes the next block, an upgrade that block
 * enacted included; a call built across a later runtime upgrade that changes the profile's calls is refused by a
 * facilitator's `/verify`, which decodes it with the network's metadata (the profile's rule 5). A reader or block that
 * is not one is `polkadot/wrong-reader`; a read that rejects, an answer
 * out of its shape, or metadata that does not parse or names another runtime, `polkadot/unreadable`; a block the
 * endpoint does not hold, `polkadot/not-found`; metadata of a version lcp does not decode, or one that does not name
 * the profile's calls (`Utility.batch_all`, `Assets.transfer_keep_alive` and `System.remark_with_event`) with the
 * arguments the profile's rule 3 encodes, `polkadot/runtime-unsupported`.
 */
export async function polkadotRuntime(reader: PolkadotReader, block: Hex | bigint): Promise<PolkadotRuntime | Refusal> {
  if (!isObject(reader) || !isNetwork(reader.network)) return refusal("polkadot/wrong-reader");
  if (!(typeof block === "bigint" && block >= 0n) && !(typeof block === "string" && BARE_HASH.test(block))) return refusal("polkadot/wrong-reader");
  const got = await runtimeLayout(reader, { after: block });
  if (got === "transport" || got === "unparseable") return refusal("polkadot/unreadable");
  if (got === "history-gap") return refusal("polkadot/not-found");
  const layout = got.layout;
  if (layout === "none" || !PROFILE_CALLS.every((k) => layout.callIndex.has(k))) return refusal("polkadot/runtime-unsupported");
  const runtime: PolkadotRuntime = Object.freeze({ network: reader.network, ...got.runtime });
  RUNTIMES.set(runtime, layout);
  return runtime;
}

/** The layout of a runtime `polkadotRuntime` made; undefined for any other value. */
function layoutOfRuntime(runtime: unknown): Layout | undefined {
  return isObject(runtime) ? RUNTIMES.get(runtime as unknown as PolkadotRuntime) : undefined;
}

// ── SS58, SCALE and the extrinsic ────────────────────────────────────────────────────────────────────────────────────

/** A simple-format SS58 address: one prefix byte 0–63, a 32-byte account, and a two-byte checksum. */
export function ss58Decode(address: string): Uint8Array<ArrayBuffer> | Refusal {
  if (typeof address !== "string" || address.length > 64) return refusal("polkadot/address-malformed");
  let raw: Uint8Array;
  try {
    raw = base58.decode(address);
  } catch {
    return refusal("polkadot/address-malformed");
  }
  if (raw.length !== 35 || raw[0]! > 63) return refusal("polkadot/address-malformed");
  const sum = blake2b(concat(SS58_PREFIX, raw.subarray(0, 33)), { dkLen: 64 });
  if (sum[0] !== raw[33] || sum[1] !== raw[34]) return refusal("polkadot/address-malformed");
  return Uint8Array.from(raw.subarray(1, 33));
}

/**
 * `batch_all([transfer_keep_alive(assetId, Id(dest), amount), remark_with_event(remark)])` for `runtime`, by the pallet
 * and call indices its metadata names for `Utility.batch_all`, `Assets.transfer_keep_alive` and
 * `System.remark_with_event`, the inverse of `decodeProfileCall`. Throws TypeError on a runtime `polkadotRuntime` did not
 * make, and on a call that `decodeProfileCall` never gives: `assetId` must be an integer from 0 to 2^32 − 1, `dest` 32
 * bytes, `amount` a bigint from 0 to 2^128 − 1, and `remark` 77 bytes.
 */
export function encodeProfileCall(c: ProfileCall, runtime: PolkadotRuntime): Uint8Array<ArrayBuffer> {
  const layout = layoutOfRuntime(runtime);
  if (layout === undefined) throw new TypeError("not a runtime polkadotRuntime read");
  if (!isObject(c)) throw new TypeError("not a profile call");
  // Each member is read once, so what is checked is what is encoded.
  const { assetId, dest, amount, remark } = c;
  if (
    !isAssetId(assetId) ||
    !(dest instanceof Uint8Array) ||
    dest.length !== 32 ||
    typeof amount !== "bigint" ||
    amount < 0n ||
    amount >= U128_LIMIT ||
    !(remark instanceof Uint8Array) ||
    remark.length !== REMARK_LENGTH
  ) {
    throw new TypeError("not a profile call");
  }
  const [batchAll, transfer, remarkWithEvent] = PROFILE_CALLS.map((k) => layout.callIndex.get(k)!);
  return concat(batchAll!, [0x08], transfer!, compact(BigInt(assetId)), [0x00], dest, compact(amount), remarkWithEvent!, compact(BigInt(remark.length)), remark);
}

/**
 * The profile's call by its shape, whatever pallet and call indices it names: a batch of two calls, the first a transfer
 * of a `Compact<u32>` asset id, a `MultiAddress::Id` and a `Compact<u128>` amount, the second a remark of 77 bytes, each
 * compact canonical, and no byte after it. Its values, their bytes copies of `call`'s, and the three calls' indices.
 */
function profileCallOf(call: Uint8Array): { call: ProfileCall<ArrayBuffer>; indices: readonly (readonly [number, number])[] } | null {
  if (!(call instanceof Uint8Array) || call.length < 5 || call[2] !== 0x08) return null;
  const asset = compactAt(call, 5, 4);
  if (asset === null || call[asset.next] !== 0x00) return null;
  const destAt = asset.next + 1;
  const dest = call.subarray(destAt, destAt + 32);
  if (dest.length !== 32) return null;
  const amount = compactAt(call, destAt + 32);
  if (amount === null) return null;
  const r = amount.next;
  const length = compactAt(call, r + 2, 4);
  if (length === null || length.value !== BigInt(REMARK_LENGTH) || length.next + REMARK_LENGTH !== call.length) return null;
  return {
    call: { assetId: Number(asset.value), dest: new Uint8Array(dest), amount: amount.value, remark: new Uint8Array(call.subarray(length.next)) },
    indices: [
      [call[0]!, call[1]!],
      [call[3]!, call[4]!],
      [call[r]!, call[r + 1]!],
    ],
  };
}

/** The profile's call (`profileCallOf`) whose three calls are those `layout` names `PROFILE_CALLS`; null for any other. */
function profileCallBy(call: Uint8Array, layout: Layout): ProfileCall<ArrayBuffer> | null {
  const p = profileCallOf(call);
  if (p === null) return null;
  const named = PROFILE_CALLS.every((k, i) => {
    const at = layout.callIndex.get(k);
    return at !== undefined && at[0] === p.indices[i]![0] && at[1] === p.indices[i]![1];
  });
  return named ? p.call : null;
}

/**
 * The profile's call, exactly, for `runtime`: by the pallet and call indices its metadata names, with canonical
 * compacts and no trailing byte. Its bytes are copies of `call`'s. A call that is not is `polkadot/call-not-profile`,
 * and a runtime `polkadotRuntime` did not make `polkadot/wrong-reader`.
 */
export function decodeProfileCall(call: Uint8Array, runtime: PolkadotRuntime): ProfileCall<ArrayBuffer> | Refusal {
  const layout = layoutOfRuntime(runtime);
  if (layout === undefined) return refusal("polkadot/wrong-reader");
  return profileCallBy(call, layout) ?? refusal("polkadot/call-not-profile");
}

/**
 * The preamble of a signed v4 extrinsic: the length prefix, `0x84`, `MultiAddress::Id` and a `MultiSignature`. Gives
 * the signer, a copy, and the index after the signature; the extension bytes that follow are not decoded.
 */
export function splitSigned(xt: Uint8Array): { signer: Uint8Array<ArrayBuffer>; end: number } | Refusal {
  if (!(xt instanceof Uint8Array)) return refusal("polkadot/extrinsic-malformed");
  if (xt.length > MAX_EXTRINSIC) return refusal("polkadot/extrinsic-too-large");
  return preambleSplit(xt);
}

/** `splitSigned` of an extrinsic of any size: the preamble its first bytes hold, whatever its length. */
function preambleSplit(xt: Uint8Array): { signer: Uint8Array<ArrayBuffer>; end: number } | Refusal {
  const length = compactAt(xt, 0);
  if (length === null || length.value !== BigInt(xt.length - length.next)) return refusal("polkadot/extrinsic-malformed");
  let at = length.next;
  if (xt[at] !== 0x84) return refusal("polkadot/not-signed-v4");
  at += 1;
  if (xt[at] !== 0x00 || at + 33 > xt.length) return refusal("polkadot/address-not-id");
  const signer = new Uint8Array(xt.subarray(at + 1, at + 33));
  at += 33;
  const variant = xt[at];
  const size = variant === 0 || variant === 1 ? 64 : variant === 2 || variant === 3 ? 65 : -1;
  if (size < 0 || at + 1 + size > xt.length) return refusal("polkadot/signature-malformed");
  return { signer, end: at + 1 + size };
}

/**
 * BLAKE2b-256 of the extrinsic's bytes, its length prefix included. Throws TypeError when `xt` is not a
 * `Uint8Array`.
 */
export function extrinsicHash(xt: Uint8Array): Hex {
  return toHex(blake256(xt));
}

// ── the options ──────────────────────────────────────────────────────────────────────────────────────────────────────

function isNetwork(s: unknown): s is PolkadotNetwork {
  return typeof s === "string" && (POLKADOT_NETWORKS as readonly string[]).includes(s);
}

function check(o: PaymentRequirements): true | Refusal | undefined {
  if (!isObject(o) || typeof o.network !== "string" || !o.network.startsWith("polkadot:")) return undefined;
  if (o.scheme !== "exact") return undefined;
  if (!isNetwork(o.network)) return refusal("polkadot/network-unsupported");
  const extra = o.extra;
  if (!isObject(extra) || extra["assetTransferMethod"] !== LCP_ASSETS_REMARK) return refusal("polkadot/option-malformed");
  const flow = extra["paymentFlow"];
  if (flow !== undefined && flow !== "authorization" && flow !== "upfront") return refusal("polkadot/option-malformed");
  if (typeof o.asset !== "string" || !DECIMAL.test(o.asset) || BigInt(o.asset) >= U32_LIMIT) {
    return refusal("polkadot/option-malformed");
  }
  if (!isAmount(o.amount) || BigInt(o.amount) >= U128_LIMIT) return refusal("polkadot/option-malformed");
  if (!isTimeoutSeconds(o.maxTimeoutSeconds) || o.maxTimeoutSeconds > 3600) {
    return refusal("polkadot/option-malformed");
  }
  const dest = ss58Decode(o.payTo);
  return isRefusal(dest) ? dest : true;
}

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

/** The extrinsic ends with the call, which starts at or after the signature's end. */
function withSuffix(xt: Uint8Array, call: Uint8Array): true | Refusal {
  const split = splitSigned(xt);
  if (isRefusal(split)) return split;
  const start = xt.length - call.length;
  if (start < split.end || !equalBytes(xt.subarray(start), call)) return refusal("polkadot/call-not-suffix");
  return true;
}

/**
 * The profile call for the chosen option, the hash's LCP string as its remark, built by the metadata of the runtime the
 * choice names: one `polkadotRuntime` read, checked after H and before the document, and read from a reader of the
 * accepted option's network, checked after it; any other is `polkadot/wrong-reader`.
 */
async function build(
  c: { required: PaymentRequired; accepted: PaymentRequirements; runtime: PolkadotRuntime },
  h: AtrHash,
): Promise<PolkadotUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("polkadot/option-malformed");
  const runtime = c.runtime;
  if (layoutOfRuntime(runtime) === undefined) return refusal("polkadot/wrong-reader");
  const ok = chosen(c.required, c.accepted, check);
  if (ok !== true) return ok;
  const { required, accepted } = c;
  if (runtime.network !== accepted.network) return refusal("polkadot/wrong-reader");
  const call = encodeProfileCall(
    {
      assetId: Number(accepted.asset),
      dest: ss58Decode(accepted.payTo) as Uint8Array,
      amount: BigInt(accepted.amount),
      remark: ENCODER.encode(toLcpString(nh)),
    },
    runtime,
  );
  return {
    request: { kind: "substrate-call", network: accepted.network as PolkadotNetwork, call: call.slice() },
    complete(extrinsic: Uint8Array): PolkadotPaymentPayload | Refusal {
      const ok = withSuffix(extrinsic, call);
      if (ok !== true) return ok;
      return paymentWith(required, accepted, { extrinsic: toHex(extrinsic), call: toHex(call) });
    },
  };
}

/**
 * The hash a remark carries: the remark must be exactly `utf8(toLcpString(h))`, LCP's string form with lowercase hex,
 * because the chain's `Remarked` event hashes the remark's bytes as signed.
 */
function remarkCarrier(remark: Uint8Array): AtrHash | null {
  let h: AtrHash | null;
  try {
    h = fromLcpString(UTF8.decode(remark));
  } catch {
    return null;
  }
  return h !== null && equalBytes(remark, ENCODER.encode(toLcpString(h))) ? h : null;
}

function carriedOf(
  presented: unknown,
): { network: PolkadotNetwork; accepted: PaymentRequirements; xt: Uint8Array; call: ProfileCall; h: AtrHash } | Refusal {
  const p = presentedWith(presented, check);
  if (isRefusal(p)) return p;
  const { extrinsic, call } = p.payload;
  if (typeof extrinsic !== "string" || !LOWER_HEX.test(extrinsic)) return refusal("polkadot/extrinsic-malformed");
  if (extrinsic.length > 2 * MAX_EXTRINSIC + 2) return refusal("polkadot/extrinsic-too-large");
  if (typeof call !== "string" || !LOWER_HEX.test(call)) return refusal("polkadot/call-not-profile");
  const xt = fromHex(extrinsic);
  const callBytes = fromHex(call);
  const ok = withSuffix(xt, callBytes);
  if (ok !== true) return ok;
  const decoded = profileCallOf(callBytes);
  if (decoded === null) return refusal("polkadot/call-not-profile");
  const h = remarkCarrier(decoded.call.remark);
  if (h === null) return refusal("polkadot/remark-not-lcp");
  return { network: p.accepted.network as PolkadotNetwork, accepted: p.accepted, xt, call: decoded.call, h };
}

/**
 * The hash inside what the payer signed: the remark of the profile call the extrinsic ends with, read by its shape
 * (a batch of a transfer to a `MultiAddress::Id` and a remark of 77 bytes), which must be the hash's LCP string form
 * with lowercase hex, byte for byte. Which pallet and call each index names is the runtime's, which `bound` does not
 * read: `decodeProfileCall` holds a call to a runtime's metadata, and the profile's rule 5 has a facilitator decode the
 * extrinsic with the network's. Amount, payee, asset, signer and timing are not read, and no signature is verified
 * here.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const c = carriedOf(presented);
  return isRefusal(c) ? c : c.h;
}

/**
 * The read keys from the signed bytes, read with no runtime's metadata: the signer, its `MultiAddress::Id`, and the era
 * and the account nonce it signed, the first explicit bytes of its extensions, and the extrinsic; with the accepted
 * option's network, the payee, the `payTo` of the option the payment answers, and the position at issue that option
 * states in `extra.legalContextPosition` (`positionOf`), read from `option` and never from the presented `accepted`,
 * absent where it states none. `polkadotStatus` holds the signer, era and nonce to the extrinsic as the runtime decodes
 * it. A presented `accepted` that is not `option`, its position at issue among its members, is
 * `x402/accepted-not-option`, an option whose position at issue is malformed `x402/issue-position-malformed`, and an
 * extrinsic whose era or nonce does not decode `polkadot/extrinsic-malformed`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<PolkadotRef | Refusal> {
  const c = carriedOf(presented);
  if (isRefusal(c)) return c;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(c.accepted, option)) return refusal("x402/accepted-not-option");
  const stated = positionOf(option);
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated) as AtIssue<bigint, Hex> | undefined;
  const signed = signedOf(c.xt);
  if (isRefusal(signed)) return signed;
  return {
    network: c.network,
    payee,
    signer: toHex(signed.signer),
    nonce: signed.nonce.toString(),
    era: signed.era,
    extrinsic: toHex(c.xt),
    ...(position === undefined ? {} : { position }),
  };
}

/**
 * A signed v4 extrinsic's signer, and the era and the account nonce that follow its signature, read as the first two
 * of its extensions' explicit bytes, the era (`CheckMortality`) and the compact nonce (`CheckNonce`), as the profile's
 * extrinsic carries them; one whose era or nonce does not decode so is `polkadot/extrinsic-malformed`, and one over
 * `POLKADOT_BOUNDS.extrinsic` bytes `polkadot/extrinsic-too-large`.
 */
function signedOf(xt: Uint8Array): { signer: Uint8Array; era: PolkadotEra; nonce: bigint } | Refusal {
  const split = splitSigned(xt);
  if (isRefusal(split)) return split;
  const era = eraAt(xt, split.end);
  const nonce = era === null ? null : compactAt(xt, era.next, 8);
  if (era === null || nonce === null) return refusal("polkadot/extrinsic-malformed");
  return { signer: split.signer, era: era.era, nonce: nonce.value };
}

/**
 * The signed body of a signed v4 extrinsic, its signature apart, read with no runtime's metadata as `splitSigned` reads
 * its preamble, whatever its size: the presented extrinsic's, which `presented` compares with a landed one's. Null where
 * it has no such preamble.
 */
function presentedBodyOf(xt: Uint8Array): Uint8Array | null {
  const split = preambleSplit(xt);
  if (isRefusal(split)) return null;
  // The length prefix, then the version byte and the 33 bytes of `MultiAddress::Id`, which come before the signature.
  const from = compactAt(xt, 0, 4)!.next;
  return concat(xt.subarray(from, from + 34), xt.subarray(split.end));
}

/** A landed item's signed body, its signature apart, as its preamble places the signature. */
function bodyOf(xt: Uint8Array, p: Preamble): Uint8Array {
  return concat(xt.subarray(compactAt(xt, 0, 4)!.next, p.sigStart), xt.subarray(p.sigEnd));
}

// ── settlement ───────────────────────────────────────────────────────────────────────────────────────────────────────

function isExtrinsic(x: unknown): x is PolkadotExtrinsic {
  if (!isObject(x) || !isObject(x["at"]) || typeof x["hash"] !== "string" || typeof x["success"] !== "boolean") {
    return false;
  }
  const at = x["at"];
  return typeof at["height"] === "bigint" && typeof at["hash"] === "string" && Array.isArray(x["events"]);
}

/** A read's answer, or `unreadable` where the read rejected. */
type Read<T> = { ok: T } | { unreadable: true };

async function readSafely<T>(f: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: await f() };
  } catch {
    return { unreadable: true };
  }
}

function hasEvent(x: PolkadotExtrinsic, pallet: string, method: string, test: (data: readonly Json[]) => boolean): boolean {
  return x.events.some(
    (e) => isObject(e) && e.pallet === pallet && e.method === method && Array.isArray(e.data) && test(e.data),
  );
}

/** The `Remarked` event for this remark: its `data[1]` is the BLAKE2b-256 of the remark's bytes. */
function remarked(x: PolkadotExtrinsic, remark: Uint8Array): boolean {
  const remarkHash = toHex(blake256(remark));
  return hasEvent(x, "system", "Remarked", (d) => typeof d[1] === "string" && hashEquals(d[1], remarkHash));
}

/** An asset id as the call encodes it and `reference` writes it: an integer from 0 below 2^32. */
function isAssetId(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 0 && BigInt(n as number) < U32_LIMIT;
}

/**
 * The record a read answers from, by the finality of the extrinsic found at `block`-`index`. While the finalized
 * height is below its block's, it is the record found, at `head`. Once the finalized chain holds that height, it is the
 * record found when the canonical block there is `block`, or the canonical block's record when that block holds the
 * extrinsic with hash `xtHash` at the same index; either is `finalized`. Otherwise it is `not-located`. A failed read
 * is `transport`, and an answer that is not a height or a record `unparseable`.
 */
async function finalRecord(
  reader: PolkadotReader,
  found: PolkadotExtrinsic,
  block: Hex,
  index: number,
  xtHash: string,
): Promise<{ read: PolkadotExtrinsic; finality: PolkadotMark } | "not-located" | "transport" | "unparseable"> {
  const height = found.at.height;
  const finalized = await readSafely(() => reader.finalizedHeight());
  if ("unreadable" in finalized) return "transport";
  if (typeof finalized.ok !== "bigint") return "unparseable";
  if (finalized.ok < height) return { read: found, finality: "head" };
  const canonical = await readSafely(() => reader.extrinsic(height, index));
  if ("unreadable" in canonical) return "transport";
  if (canonical.ok === null) return "not-located";
  if (!isExtrinsic(canonical.ok)) return "unparseable";
  if (hashEquals(canonical.ok.at.hash, block)) return { read: found, finality: "finalized" };
  if (canonical.ok.at.height === height && hashEquals(canonical.ok.hash, xtHash)) {
    return { read: canonical.ok, finality: "finalized" };
  }
  return "not-located";
}

/** An account in an event's data or a call: SS58 in any simple format, or `0x` and 32 bytes; null otherwise. */
function accountOf(v: unknown): Uint8Array | null {
  if (typeof v !== "string") return null;
  if (/^0x[0-9a-fA-F]{64}$/.test(v)) return fromHex(v.toLowerCase());
  const a = ss58Decode(v);
  return isRefusal(a) ? null : a;
}

const ASSET_INSTANCES = ["assets", "foreignAssets", "poolAssets"] as const;
/**
 * The place of a transfer call of zero, which emits no event: `call` and the index of each call on the path from the
 * extrinsic's own call down to it, `0` for the one call of a `proxy.proxy` or a `multisig.as_multi_threshold_1`, and for
 * a `utility.batch`, `batch_all` or `force_batch` the index among the batch's calls of the call the path goes through.
 */
function zeroCallPlace(path: readonly number[]): string {
  return ["call", ...path].join(" ");
}

/**
 * What the extrinsic moved from the payer, as observed: every `balances.Transfer` and every `Transferred` of the assets
 * pallet's instances whose `from` is the payer (polkadot-sdk at 23b84ba4, `substrate/frame/balances/src/lib.rs:349`,
 * `substrate/frame/assets/src/lib.rs:701-706`), each with its asset, amount and recipient (`0x` and its 32 bytes),
 * named by the extrinsic's timepoint and the event's index among its events, no sender recorded; and each transfer call
 * of zero that ran as the payer (`zeroCallsRun`), which emits no event, a transfer of zero to the account it names,
 * named by its call's place.
 */
function movedOf(x: PolkadotExtrinsic, payer: Uint8Array, zeros: readonly ZeroCall[], transaction: string): Moved[] {
  const moved: Moved[] = [];
  for (const [place, e] of x.events.entries()) {
    if (!isObject(e) || !Array.isArray(e.data)) continue;
    const d = e.data;
    let asset: string | undefined;
    let from: unknown;
    let to: unknown;
    let amount: unknown;
    if (e.pallet === "balances" && e.method === "Transfer") [asset, from, to, amount] = ["native", d[0], d[1], d[2]];
    else if ((ASSET_INSTANCES as readonly string[]).includes(e.pallet) && e.method === "Transferred") {
      const id = d[0];
      [asset, from, to, amount] = [`${e.pallet}:${typeof id === "string" || typeof id === "number" ? String(id) : JSON.stringify(id)}`, d[1], d[2], d[3]];
    }
    const sender = accountOf(from);
    const account = accountOf(to);
    if (asset === undefined || account === null || sender === null || !equalBytes(sender, payer)) continue;
    if (typeof amount !== "string" && typeof amount !== "number") continue;
    moved.push({ asset, amount: String(amount), to: toHex(account), transaction, place });
  }
  for (const z of zeros) moved.push({ asset: `assets:${z.assetId}`, amount: "0", to: toHex(z.dest), transaction, place: z.place });
  return moved;
}

/**
 * The account a signed call runs as, and the wrappers it runs through, read from the call decoded: from the signer,
 * each `proxy.proxy` runs its call as its `real`, and each `multisig.as_multi_threshold_1` as the multisig account of
 * its `other_signatories` with the sender, threshold 1 (`multisigAccount`). Every wrapper is followed, as many as the
 * call holds: lcp bounds neither their depth nor the signatories a multisig names, which the runtime decodes whatever
 * their number.
 */
function originOf(call: Call, signer: Uint8Array): { origin: Uint8Array; wrappers: string[] } {
  let origin = signer;
  let c = call;
  const wrappers: string[] = [];
  for (;;) {
    if (c.kind === "proxy") {
      origin = c.real;
      wrappers.push("proxy.proxy");
      c = c.call;
    } else if (c.kind === "multisig") {
      origin = multisigAccount(c.others, origin);
      wrappers.push("multisig.as_multi_threshold_1");
      c = c.call;
    } else break;
  }
  return { origin, wrappers };
}

const MULTISIG_SEED = new TextEncoder().encode("modlpy/utilisuba");

/**
 * The multisig account of `others` with `sender` at threshold 1: BLAKE2b-256 of `modlpy/utilisuba`, the sorted accounts
 * and the threshold, SCALE-encoded (polkadot-sdk at 23b84ba4, `substrate/frame/multisig/src/lib.rs:645-648`,
 * `:789-808`).
 */
function multisigAccount(others: readonly Uint8Array[], sender: Uint8Array): Uint8Array {
  const all = [...others, sender].sort(compareBytes);
  return blake256(concat(MULTISIG_SEED, compact(BigInt(all.length)), ...all, [1, 0]));
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** Whether `needle` occurs in `bytes`. */
function holds(bytes: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * What the search reads of an item before its runtime's metadata (D1, D2): `bare`, an unsigned or v5 bare item, which
 * carries no signer and no nonce; `signed`, a signed v4 item, with the account its address bytes name where they are
 * `MultiAddress::Id`'s, `id`, null where they are not; `general`, a v5 general item, whose signer an extension names;
 * `undecoded`, an item whose length prefix is not its length, or any other format byte.
 */
type Before = { kind: "bare" } | { kind: "signed"; id: Uint8Array | null } | { kind: "general" } | { kind: "undecoded" };

function beforeOf(xt: Uint8Array): Before {
  const length = compactAt(xt, 0, 4);
  if (length === null || length.value !== BigInt(xt.length - length.next)) return { kind: "undecoded" };
  const format = xt[length.next];
  if (format === 0x04 || format === 0x05) return { kind: "bare" };
  if (format === 0x45) return { kind: "general" };
  if (format !== 0x84) return { kind: "undecoded" };
  const at = length.next + 1;
  return { kind: "signed", id: xt[at] === 0x00 && at + 33 <= xt.length ? xt.subarray(at + 1, at + 33) : null };
}

/** The birth of `era` for an extrinsic the chain validated at `head`: the block its period and phase place there. */
function birthOf(era: { period: number; phase: number }, head: bigint): bigint {
  const period = BigInt(era.period);
  const phase = BigInt(era.phase);
  return ((head > phase ? head : phase) - phase) / period * period + phase;
}

/**
 * The last block that can include an extrinsic of `era` that the chain validated at `head`, as the settler takes it:
 * its era's death, and no later than `blockHashCount` + 1 blocks after its birth, the runtime's `System.BlockHashCount`.
 */
function lastBlock(era: { period: number; phase: number }, head: bigint, blockHashCount: bigint): bigint {
  const birth = birthOf(era, head);
  const death = birth + BigInt(era.period);
  const capped = birth + blockHashCount + 1n;
  return death - 1n < capped ? death - 1n : capped;
}

/** Whether an era a preamble read is the era a reference names. */
function sameEra(a: PolkadotEra | undefined, b: PolkadotEra): boolean {
  if (a === undefined) return false;
  if (a === "immortal" || b === "immortal") return a === b;
  return a.period === b.period && a.phase === b.phase;
}

/**
 * An item the read classified: what it saw of it, but whether it consumed the instrument, which is decided once the
 * reference is held (`instrument`, where the item is the signer's at the signed nonce); and its preamble, which the
 * reference is held to where the item is the presented extrinsic landed.
 */
type Found = { seen: Omit<Seen<bigint, PolkadotMark>, "consumed">; instrument: boolean; pre: Preamble | undefined };

/** A read that established nothing, or one that stopped where the search can resume. */
class Stop {
  constructor(readonly reason: UnreadableReason) {}
}

/**
 * Answers the read of the act the query asks about as the profile `read-status` gives it, by the pairing's profile,
 * rule 8: the payment is read by the signer's account nonce, never by the extrinsic's hash. The read takes the
 * finalized height, the latest head, and the account's nonce at each; then reads the timepoint a settler named, the
 * hint, and the instrument's extrinsic an earlier call's search found (the search position's `instrument`), the one
 * item a search position carries that the read reads again; then searches every block after the position at issue the
 * reference states up to the latest head, at most `POLKADOT_BOUNDS.searchBlocks` blocks a call, each kept as it is
 * read, each height resolved to the hash of the block the endpoint holds there once (the reader's `blockHash`) and that
 * block read by it, decoding each signed v4 and v5 general item whole, whatever its size, by the metadata of the
 * runtime that executed its block (the reader's `runtime` and `metadata`, the runtime its parent's state holds): every
 * explicit type before the call skipped by its type, then the call by the runtime's call type, which must end where the
 * item ends before any value of it is read, and the signer, era and nonce read only from the extensions and the address
 * whose identifier and shape the metadata gives (`CheckMortality`, `CheckNonce`, a v4 item's `MultiAddress::Id`, a v5
 * item's `VerifyMultiSignature`); a v4 item whose first address byte is `MultiAddress::Id`'s and names another account,
 * holding no remark of H, is passed by that address before any metadata is read, and so is a v4 item whose address is
 * another variant. The signer's extrinsic at the signed nonce is the instrument's, and every extrinsic whose bytes hold
 * the remark of H is read for the search for H. An item whose preamble the read does not decode, which could be the
 * signer's, is named among the items the search could not decode, and the search reads on past it, its position
 * carrying it (read-status rule 19). An extrinsic meets the profile's success where it dispatched (`success`) with
 * `Remarked` for the remark, and it is the payer's act where the payer signed it or a `Remarked` for the remark names
 * the payer as its sender, whoever signed it; on the act `payment` it names the payee's account where a transfer it
 * made reaches `payTo`'s 32-byte account, a transfer of zero being read from its call. The call begins where the item's
 * extensions end and must end where the extrinsic ends; its pallet and call indices and argument shapes are the
 * metadata's, by name; a destination or a `proxy.proxy`'s `real` other than `MultiAddress::Id` leaves the call unread,
 * since the runtime's address lookup is not in its metadata. An act of the payer's whose call it does not decode,
 * holding a call it does not read, and whose events name no transfer to the payee, is named among the items the search
 * could not decode, and so is any item that does not decode whole by its runtime's metadata, whose signer, or, for the
 * signer's own, whose nonce, that metadata gives no single slot of the expected shape for, or that a runtime executed
 * whose metadata is of a version lcp does not decode. The reference's signer, era and nonce, read from the presented
 * bytes with no metadata, are held to the chain's own decoding of those bytes: a landed copy of the presented
 * extrinsic, its signed body the presented one's, as the runtime that executed its block decodes it whole; and, where
 * an answer needs the reference, where the search met the signer's item at the signed nonce or the lapse is asked, the
 * presented extrinsic as the runtime after the finalized block decodes it whole (the reader's `runtime` and `metadata`
 * of `{ after }` that block). A decoding that names another signer, era or nonce is unreadable `unparseable`; while
 * none names all three as the reference does, which a decoding that names none of them, a presented extrinsic that does
 * not decode whole, and a read of that runtime that fails leave so, no item is the instrument's consumer by the
 * reference's nonce, so none is answered as the transaction that consumed it, and the lapse is not answered. The
 * search, read whole, proves no absence (the profile's rule 8): an act of the payer can land through an XCM alias with
 * no extrinsic whose bytes hold the remark, so where the read would answer any `failed`, `before-position` among them,
 * it answers `pending`, `absence-unproven`; so it fixes no end, and at every call reads on to the latest head. At every
 * call, the hash of the block the endpoint holds at the height of the position at issue, at or below the finalized
 * height, holds that position to the chain: one other than the reference states proves nothing from it, the read still
 * looks for the act, by the lookups and the search, and unless it finds it answers `unreadable`, `position-mismatch`,
 * whatever lookup or search failed beside it; and one the endpoint does not hold, `history-gap`, rejects or answers out
 * of its documented shape ends the read as a lookup that fails does (below). A position at issue above the finalized
 * height the endpoint serves is a range it has not reached: the read makes no search from it, and answers `pending`,
 * `search-incomplete`, with range left and the search position given as it was given, an act a lookup found standing.
 * Where the reference states no position, the read makes no search but the one a search position given resumes, the
 * account nonce, the validation and the hint being its reads, read whole, and where it would state an absence that no
 * read of state proves it answers `pending`, `absence-unproven` (read-status rule 18). The head the read reaches is the
 * latest the endpoint serves, to which the search reads, which a `failed` answer states as `through`. The era's last
 * block is proven only by the chain's validation of the presented extrinsic answering valid,
 * at the head it names (the search position's `validated`), and is no later than `System.BlockHashCount` + 1 blocks
 * after its birth, that of the runtime after the finalized block; the lapse is the finalized height past it with the
 * account nonce not past the signed one and the reference confirmed. A ref, a reader or a query that is not one, a ref
 * whose position is not a block height and its hash as `reference` writes them among them, is unreadable `unparseable`,
 * with nothing read; a reader for another network `chain-mismatch`; a read that rejects `transport`, and an answer out
 * of the endpoint's documented shape `unparseable`. A lookup before the search, of the hint or of the position's
 * `instrument`, that fails so ends the read at the position the call began from, the search not made: it is unreadable
 * by its reason unless what was read answers the act found, `settled` or `below-mark`; so does a read of the position's
 * `instrument` that does not locate it, an extrinsic the search found at or below the finalized height, which the
 * endpoint shows it does not hold, `history-gap`, and so does a search position past the block after the latest head
 * the endpoint serves, `history-gap`. A hint the endpoint does not locate is passed over, and one that names the
 * position's `instrument` is read as that. In the search, a read that ends it, one the endpoint rejects, one out of its
 * documented shape, or a block, or the record of an item of a block it served, or the runtime of such a block or its
 * metadata, that the endpoint answers it does not hold, `history-gap`, metadata that does not parse or whose own
 * `System.Version` is not the runtime the reader named, `unparseable`, and so a record of an item of a block at or
 * below the finalized height that is of another item, or that the finalized chain at its height does not hold, the
 * block being one the chain never gives up, keeps what was read and holds the search at that block, which the next call
 * reads again, and, where the block is at or below the finalized height, at the items of it read before that read,
 * which the next call passes over; it is unreadable by its reason only where that is not past the position the search
 * started from and what was read does not answer the act found, `settled` or `below-mark`. A record of another item
 * above the finalized height, as a reorganisation of the head between the read of the block and that of the record
 * answers, holds the search at that item with no reason, the search not read whole, and the search reads on: the
 * position, never above the finalized height's next, has a later call read the block again, and once the finalized
 * height reaches it, a record of another item there ends the search, `history-gap`.
 */
export async function polkadotStatus(ref: PolkadotLanded, reader: PolkadotReader, query: PolkadotQuery): Promise<PolkadotStatus> {
  if (!isQuery(query, MARKS)) return UNPARSEABLE;
  const facts = await readPolkadot(ref, reader, query).catch((e: unknown) => {
    if (e instanceof Stop) return e;
    throw e;
  });
  if (facts instanceof Stop) return { state: "unreadable", reason: facts.reason, foreign: [] };
  return decide(facts, fromReference(query, ref.position?.number), LEDGER);
}

const LEDGER = ledgerOf<bigint, PolkadotMark>(POLKADOT[ID].coverage, MARKS, bigintOrder);
const NONCE = /^(0|[1-9][0-9]{0,19})$/;

function isEra(e: unknown): e is PolkadotEra {
  if (e === "immortal") return true;
  if (!isObject(e) || !Number.isSafeInteger(e["period"]) || !Number.isSafeInteger(e["phase"])) return false;
  const period = e["period"] as number;
  return period >= 4 && period <= 65536 && (period & (period - 1)) === 0 && (e["phase"] as number) >= 0 && (e["phase"] as number) < period;
}

function isCursor(c: unknown): c is PolkadotCursor {
  return (
    isObject(c) &&
    typeof c["next"] === "bigint" &&
    c["next"] >= 0n &&
    (c["skip"] === undefined || (Number.isSafeInteger(c["skip"]) && (c["skip"] as number) >= 0)) &&
    (c["instrument"] === undefined || (typeof c["instrument"] === "string" && TIMEPOINT.test(c["instrument"]))) &&
    (c["validated"] === undefined || (typeof c["validated"] === "bigint" && c["validated"] >= 0n))
  );
}

async function call<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch {
    throw new Stop("transport");
  }
}

async function readPolkadot(
  ref: PolkadotLanded,
  reader: PolkadotReader,
  query: PolkadotQuery,
): Promise<Facts<bigint, PolkadotMark, PolkadotCursor>> {
  if (!isObject(ref) || !isObject(reader) || typeof reader.network !== "string") throw new Stop("unparseable");
  const payee = typeof ref.payee === "string" ? ss58Decode(ref.payee) : refusal("polkadot/address-malformed");
  const h = normalHash(ref.h);
  if (!isNetwork(ref.network) || isRefusal(payee) || h === null) throw new Stop("unparseable");
  if (typeof ref.signer !== "string" || !/^0x[0-9a-f]{64}$/.test(ref.signer) || typeof ref.nonce !== "string" || !NONCE.test(ref.nonce)) {
    throw new Stop("unparseable");
  }
  if (!isEra(ref.era) || typeof ref.extrinsic !== "string" || !LOWER_HEX.test(ref.extrinsic)) throw new Stop("unparseable");
  if (ref.transaction !== undefined && (typeof ref.transaction !== "string" || !TIMEPOINT.test(ref.transaction))) throw new Stop("unparseable");
  if (ref.position !== undefined && !isAtIssue(ref.position, ref.network)) throw new Stop("unparseable");
  if (query.search !== undefined && !isCursor(query.search)) throw new Stop("unparseable");
  if (reader.network !== ref.network) throw new Stop("chain-mismatch");
  // The position at issue the reference states, the one its option states as issued (read-status rule 4): the read's
  // start, and nothing the caller writes into its query.
  const after = ref.position?.number;

  const signer = fromHex(ref.signer);
  const signedNonce = BigInt(ref.nonce);
  const remark = ENCODER.encode(toLcpString(h));
  const remarkHash = toHex(blake256(remark));
  const big = (v: unknown): bigint => {
    if (typeof v !== "bigint" || v < 0n) throw new Stop("unparseable");
    return v;
  };
  const finalized = big(await call(() => reader.finalizedHeight()));
  const headRead = big(await call(() => reader.headHeight()));
  const head = headRead > finalized ? headRead : finalized;
  const nonceFinal = big(await call(() => reader.accountNonce(ref.signer, "finalized")));
  const nonceHead = big(await call(() => reader.accountNonce(ref.signer, "head")));
  let validated = query.search?.validated;
  if (validated === undefined && ref.era !== "immortal") {
    const v = await call(() => reader.validate(ref.extrinsic));
    if (!isObject(v) || typeof v.valid !== "boolean") throw new Stop("unparseable");
    if (v.valid) validated = big(v.head);
  }
  /** The layout of the runtime each state holds, by its block, read once a call. */
  const layouts = new Map<string, Layout | "none">();
  /**
   * The layout of the runtime the state `state` holds (`PolkadotState`), by the reader's `runtime` and `metadata`
   * (`runtimeLayout`): `none` where its metadata is of a version lcp does not decode. A read that fails ends the read it
   * is part of, by its reason.
   */
  const layoutAt = async (state: PolkadotState): Promise<Layout | "none"> => {
    const key = typeof state === "object" ? `after ${String(state.after).toLowerCase()}` : String(state).toLowerCase();
    const known = layouts.get(key);
    if (known !== undefined) return known;
    const got = await runtimeLayout(reader, state);
    if (typeof got === "string") throw new Stop(got);
    layouts.set(key, got.layout);
    return got.layout;
  };
  const presentedXt = fromHex(ref.extrinsic);
  const others = (query.others ?? []).flatMap((o) =>
    "ref" in o && isObject(o.ref) && typeof o.ref.signer === "string" && typeof o.ref.nonce === "string" ? [o.ref] : [],
  );

  const found = new Map<string, Found>();
  const presentedBody = presentedBodyOf(presentedXt);
  /** The hash of the block at each height the read resolved, once a call. */
  const hashes = new Map<bigint, Hex>();
  /** The hash of the block at height `n`, read once a call: the block whose extrinsics, runtime and records the read reads. */
  const hashAt = async (n: bigint): Promise<Hex> => {
    const known = hashes.get(n);
    if (known !== undefined) return known;
    const hash = await call(() => reader.blockHash(n));
    if (hash === null) throw new Stop("history-gap");
    if (typeof hash !== "string" || !BARE_HASH.test(hash)) throw new Stop("unparseable");
    hashes.set(n, hash.toLowerCase() as Hex);
    return hashes.get(n)!;
  };
  /**
   * Classifies the item at `index` of a block, read whole, where it is the instrument's or holds the remark: `absent`
   * where the endpoint answers it holds no record of the item, and `again` where its record is not of that item, or
   * where, the finalized chain holding the record's height, the block there neither is the record's nor holds the item
   * at that index (`finalRecord`). The caller reads `again` by where the block stands: the search, by the finalized
   * height (`searchBlock`); a lookup by a timepoint, as not located (`readAt`).
   */
  const classify = async (block: Hex, index: number, xt: Uint8Array): Promise<"ok" | "undecoded" | "again" | "absent"> => {
    const before = beforeOf(xt);
    if (before.kind === "undecoded") return "undecoded";
    const carries = holds(xt, remark);
    // A v4 item another account's `MultiAddress::Id` signs, holding no R, is passed by its address alone; every other
    // signed or general item is decoded by the metadata of the runtime that executed its block.
    const byPayer = before.kind === "signed" && before.id !== null && equalBytes(before.id, signer);
    if (!carries && !byPayer && before.kind !== "general") return "ok";
    let layout: Layout | undefined;
    let pre: Preamble | undefined;
    if (before.kind !== "bare") {
      const l = await layoutAt(block);
      const p = l === "none" ? null : preambleOf(xt, l);
      // No layout, a preamble that does not decode by it, or a signer it cannot tell (D2, D3, D6, G1 to G4).
      if (l === "none" || p === null || p.signer === undefined) return "undecoded";
      [layout, pre] = [l, p];
    }
    const itemSigner = pre?.signer ?? null;
    const mine = itemSigner !== null && equalBytes(itemSigner, signer);
    // The signer's own item whose nonce the layout cannot tell could be the instrument's (D6).
    if (mine && pre!.nonce === undefined) return "undecoded";
    const instrument = mine && pre!.nonce === signedNonce;
    if (!instrument && !carries) return "ok";
    const record = await call(() => reader.extrinsic(block, index));
    if (record === null) return "absent";
    if (!isExtrinsic(record)) throw new Stop("unparseable");
    if (!hashEquals(record.hash, extrinsicHash(xt))) return "again";
    const at = await finalRecord(reader, record, record.at.hash, index, record.hash);
    if (at === "transport") throw new Stop("transport");
    if (at === "unparseable") throw new Stop("unparseable");
    if (at === "not-located") return "again";
    const x = at.read;
    // The accounts the remark of H ran as, each `System.Remarked` for it naming its `sender` (polkadot-sdk at 23b84ba4,
    // `substrate/frame/system/src/lib.rs`, `remark_with_event`): the chain's own record of who made the act.
    const remarkedBy = x.success
      ? x.events.flatMap((e) =>
          isObject(e) && e.pallet === "system" && e.method === "Remarked" && Array.isArray(e.data) && typeof e.data[1] === "string" && hashEquals(e.data[1], remarkHash)
            ? [accountOf(e.data[0])]
            : [],
        )
      : [];
    const succeeded = remarkedBy.length > 0;
    if (!succeeded && !instrument) return "ok";
    // The remark of H ran as the payer: the act is the payer's, whoever signed it, whatever wrapper it ran through and
    // whatever its size.
    const forPayer = remarkedBy.some((a) => a !== null && equalBytes(a, signer));
    // The signed call, decoded where the item's extensions end by its runtime's metadata, whatever its size: the call,
    // which must end where the extrinsic does (D7), and the account it runs as.
    const decoded = pre === undefined || layout === undefined ? null : callAt(xt, pre.call, layout);
    const tree = decoded === null || decoded.next !== xt.length ? null : decoded;
    const runs = itemSigner !== null && tree !== null ? originOf(tree.call, itemSigner) : null;
    // The transfer calls of zero that ran as the payer, read from the signed call and the events that show it ran; null
    // where the read did not decode the call, or no reading of the dispatch places its events.
    const zeros = !succeeded ? [] : tree === null || itemSigner === null ? null : zeroCallsRun(tree.call, itemSigner, signer, x.events);
    const signedTo = succeeded || tree === null ? null : transfersOf(tree.call);
    const transaction = `${x.at.hash.toLowerCase()}-${index}`;
    // What it moved where it dispatched: an extrinsic that did not meet the profile's success keeps what its events show.
    const moved = succeeded ? movedOf(x, signer, zeros ?? [], transaction) : x.success ? movedOf(x, signer, [], transaction) : [];
    const signerHex = itemSigner === null ? undefined : toHex(itemSigner);
    const party = itemSigner !== null && equalBytes(itemSigner, payee) ? "payee" : mine || forPayer ? "payer" : "other";
    // An act of the payer's holding R whose call the read did not decode can name the payee by a transfer of zero, which
    // emits no event, or, where it failed, by the transfer its signed call makes: where no event it holds names the
    // payee, it is an item the search could not decode (read-status rule 19).
    const namesPayee = moved.some((m) => equalBytes(fromHex(m.to), payee));
    if (party === "payer" && carries && (succeeded ? zeros === null && !namesPayee : signedTo === null)) return "undecoded";
    // The wrapper the signer acted through for the payer, read from the call where the read decoded it; none where it
    // signed as the payer, or where the read did not decode its call.
    const authority = forPayer && !mine && runs !== null && equalBytes(runs.origin, signer) && runs.wrappers.length > 0 ? runs.wrappers.join(", ") : undefined;
    const given = pre !== undefined && signerHex !== undefined && others.some((o) => o.signer === signerHex && o.nonce === String(pre.nonce));
    // The payment presented: the extrinsic compared with the presented one by its signed body, its signer among it and
    // its signature apart, the members the payer signed that its bytes hold.
    const body = pre === undefined ? null : bodyOf(xt, pre);
    const presented = body === null || presentedBody === null ? "unshown" : equalBytes(body, presentedBody) ? "yes" : "no";
    const seen: Found["seen"] = {
      transaction,
      position: x.at.height,
      mark: at.finality,
      // It succeeded where it dispatched and, holding R, with `Remarked` for it: a failure that took the remark with it
      // is a failed result.
      result: (carries ? succeeded : x.success) ? "succeeded" : "failed",
      carries: carries && (succeeded || instrument),
      party,
      kind: "same",
      // A failed extrinsic's transfers are rolled back with it: the account it names is the one a transfer its signed
      // call makes names, under a batch or a proxy as well.
      account: !succeeded
        ? signedTo === null || signedTo.length === 0 ? "none" : signedTo.some((to) => equalBytes(to, payee)) ? "payee" : "other"
        : moved.length === 0 ? "none" : moved.some((m) => equalBytes(fromHex(m.to), payee)) ? "payee" : "other",
      ...(given ? { given: true } : {}),
      ...(x.success ? { moved } : {}),
      ...(signerHex === undefined ? {} : { signer: signerHex }),
      ...(authority === undefined ? {} : { authority }),
      presented,
    };
    found.set(transaction, { seen, instrument, pre });
    return "ok";
  };
  /**
   * The item a timepoint names: the block's raw extrinsics, then its record. False where the endpoint did not locate
   * it: no block with that hash, no item at that index, no record of it or a record that is not of that item, or, at or
   * below the finalized height, no block at its height that holds it. One the read cannot decode is named.
   */
  const readAt = async (timepoint: string): Promise<boolean> => {
    const tp = TIMEPOINT.exec(timepoint);
    if (tp === null) return false;
    const list = await call(() => reader.rawExtrinsics(tp[1]! as Hex));
    if (list === null) return false;
    if (!Array.isArray(list)) throw new Stop("unparseable");
    const raw: unknown = list[Number(tp[2])];
    if (raw === undefined) return false;
    if (typeof raw !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(raw)) throw new Stop("unparseable");
    const got = await classify(tp[1]! as Hex, Number(tp[2]), fromHex(raw.toLowerCase()));
    if (got === "undecoded") undecoded.push({ transaction: timepoint.toLowerCase() });
    return got !== "again" && got !== "absent";
  };

  /** The items the read could not decode, each named, the search reading on past it (read-status rule 19). */
  const undecoded: Undecoded[] = [];
  // The hint, and the instrument's timepoint an earlier call found, each read once: lookups before the search, which
  // move it nowhere. One that fails ends the read at the position the call began from, keeping what was read, and the
  // search is not made (read-status rule 19). A hint the endpoint does not locate is passed over: it is a hint, and
  // the block it names may have left the chain. The instrument's extrinsic the position carries is one the search
  // found at or below the finalized height, which the chain never gives up: an endpoint that does not locate it shows
  // it does not hold what the read asks, `history-gap`, and the read ends so, the position given, which still names
  // it, standing for the next call. Where the hint names that same extrinsic, it is read once, as the position's.
  const given = query.search?.instrument?.toLowerCase();
  const hint = ref.transaction?.toLowerCase();
  let looked: UnreadableReason | undefined;
  try {
    if (hint !== undefined && hint !== given) await readAt(hint);
    if (given !== undefined && !(await readAt(given))) looked = "history-gap";
  } catch (e) {
    if (!(e instanceof Stop)) throw e;
    looked = e.reason;
  }

  // The position at issue (read-status rules 4 and 18). One above the finalized height the endpoint serves, its final
  // head, is a range it has not reached: no search is made from it, and the answer is `pending`, `search-incomplete`,
  // with range left, an act a lookup found standing. Where the reference states none, the read has no start for a
  // search, whether or not the caller gives a search position: it makes the search that position resumes, or with none
  // makes no search, reads the nonce and the lookups whole; and it states the absence of an act it would otherwise
  // answer as unproven.
  const above = after !== undefined && after > finalized;
  let position: Facts<bigint, PolkadotMark, PolkadotCursor>["start"] = after === undefined ? "none" : above ? "above-head" : undefined;
  // At every call, the hash of the block at that position holds it to the chain. One other than the reference states
  // proves nothing from it, and the read still looks for the act: what the lookups found stands, and the search is made
  // as it would be. One the endpoint does not hold, `history-gap`, rejects or answers out of form ends the read at the
  // position the call began from, the search not made (read-status rule 19).
  if (after !== undefined && !above) {
    try {
      if ((await hashAt(after)) !== ref.position!.hash) position = "mismatch";
    } catch (e) {
      if (!(e instanceof Stop)) throw e;
      looked ??= e.reason;
    }
  }
  // A search position past the block after the head the endpoint serves names blocks it does not hold: the endpoint is
  // behind what an earlier call read, which ends the read at the position the call began from, the search not made
  // (read-status rule 19).
  const from = above ? undefined : (query.search?.next ?? (after === undefined ? undefined : after + 1n));
  if (looked === undefined && from !== undefined && from > head + 1n) looked = "history-gap";
  const start = looked !== undefined ? undefined : from;
  // The items of block `start` an earlier call read, which this call passes over where that block is at or below
  // finalized, the only blocks a position names items of.
  const startSkip = query.search?.skip ?? 0;
  // With no position, the lookups and the reads of the nonce are the read, read whole once they are made.
  let whole = start !== undefined || (position === "none" && query.search === undefined);
  /** The earliest position the search is held at: a block, and the items of it read before. */
  let held: { block: bigint; read: number } | undefined;
  let next = start;
  /** The reason of a read that ended the search. */
  let stop: UnreadableReason | undefined;
  if (start !== undefined) {
    /**
     * Reads block `n` for the search, each item it holds from its item `first`: its height resolved to the hash of the
     * block the endpoint holds there once, and that block's extrinsics, runtime and records read by that hash. A read
     * that ends the search gives its `Stop` and the items of the block read before it: one the endpoint rejects
     * (`call`), one out of its documented shape, and a block, or the record of an item of a block it served, that the
     * endpoint answers it does not hold, `history-gap`, at or below finalized and above it alike: a node behind the head
     * answers so. A record of another item (`again`) at or below the finalized height the call read before the search,
     * where the block is the one the chain never gives up, shows the same, `history-gap`: the endpoint does not hold the
     * record of the item it listed there. Above that height, where the head can reorganise between the read of the
     * block and that of the record, it holds the search at the item, the search not read whole, and the search reads
     * on: the position, never above the finalized height's next, has a later call read the block again, and once the
     * finalized height reaches it, a record of another item there ends the search.
     */
    const searchBlock = async (n: bigint, first: number): Promise<true | { stop: Stop; read: number }> => {
      let read = first;
      try {
        const block = await hashAt(n);
        const list = await call(() => reader.rawExtrinsics(block));
        if (list === null) throw new Stop("history-gap");
        if (!Array.isArray(list)) throw new Stop("unparseable");
        // A position past the block's items is none it gives: the block is read whole.
        if (read > list.length) read = 0;
        for (; read < list.length; read++) {
          const i = read;
          const raw: unknown = list[i];
          if (typeof raw !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(raw)) throw new Stop("unparseable");
          const got = await classify(block, i, fromHex(raw.toLowerCase()));
          if (got === "absent") throw new Stop("history-gap");
          // The block's hash names the item: the block the endpoint holds at that height, read by it.
          if (got === "undecoded") undecoded.push({ transaction: `${block}-${i}` });
          else if (got === "again") {
            if (n <= finalized) throw new Stop("history-gap");
            whole = false;
            held ??= { block: n, read: i };
          }
        }
        return true;
      } catch (e) {
        if (e instanceof Stop) return { stop: e, read };
        throw e;
      }
    };
    for (let n = start; n <= head; n++) {
      if (n - start >= BigInt(POLKADOT_BOUNDS.searchBlocks)) {
        whole = false;
        break;
      }
      next = n + 1n;
      // The blocks and items read stand: a read that ends the search holds it before that read, at its block and the
      // items of it read before, or at an earlier position held, from which the next call reads it again, so an
      // endpoint that serves fewer reads a call than the search needs, as a rate limit makes it, still moves the search
      // on, a block holding more items to read than it serves in one call among them; whether that is past where it
      // started is weighed below.
      const kept = await searchBlock(n, n === start && n <= finalized ? startSkip : 0);
      if (kept === true) continue;
      whole = false;
      held ??= { block: n, read: kept.read };
      stop = kept.stop.reason;
      break;
    }
  }
  // D10: the reference's signer, era and nonce are read from the presented bytes with no metadata, as the first
  // explicit bytes after the signature. They are held to the chain's own decoding of those bytes: a landed copy of the
  // presented extrinsic, its signed body the presented one's, as the runtime that executed its block decodes it whole;
  // and the presented extrinsic as the runtime that executes the blocks after the finalized one decodes it whole, read
  // only where an answer needs the reference: where the search met the signer's item at the signed nonce, which only a
  // confirmed nonce makes the instrument's consumer, and where the lapse is asked. A decoding that names another signer,
  // era or nonce shows the reference does not describe the extrinsic as the chain decodes it, `unparseable`; one that
  // names all three as the reference does confirms it; one that names none of them, or a presented extrinsic that does
  // not decode whole by that runtime, as one signed under an earlier layout does not, or whose runtime the endpoint does
  // not serve, leaves the reference unconfirmed, and nothing then rests on its nonce or era.
  const differs = (p: Preamble): boolean =>
    (p.signer instanceof Uint8Array && !equalBytes(p.signer, signer)) || (p.nonce !== undefined && p.nonce !== signedNonce) || (p.era !== undefined && !sameEra(p.era, ref.era));
  const confirms = (p: Preamble): boolean => p.signer instanceof Uint8Array && p.nonce !== undefined && p.era !== undefined;
  let confirmed = false;
  for (const f of found.values()) {
    if (f.seen.presented !== "yes" || f.pre === undefined) continue;
    if (differs(f.pre)) throw new Stop("unparseable");
    confirmed ||= confirms(f.pre);
  }
  // The lapse is asked only where neither nonce read is past the signed one, and finalized is past the era's second
  // block from the head the validation answered valid at, before which no era can have ended.
  const lapseAsked =
    ref.era !== "immortal" && validated !== undefined && nonceFinal <= signedNonce && nonceHead <= signedNonce && finalized > birthOf(ref.era, validated) + 1n;
  let current: Layout | "none" | undefined;
  if (lapseAsked || (!confirmed && [...found.values()].some((f) => f.instrument))) {
    // A read of that runtime that fails confirms nothing, and gives no `BlockHashCount`: the search read stands.
    current = await hashAt(finalized)
      .then((h) => layoutAt({ after: h }))
      .catch((e: unknown) => {
        if (e instanceof Stop) return undefined;
        throw e;
      });
    const p = current === undefined || current === "none" ? null : preambleOf(presentedXt, current);
    if (!confirmed && p !== null && p.format === "signed") {
      if (differs(p)) throw new Stop("unparseable");
      confirmed = confirms(p);
    }
  }
  // D11: the era's longest life is that runtime's own `System.BlockHashCount`; with none, the lapse is never answered.
  const blockHashCount = current === undefined || current === "none" ? undefined : current.blockHashCount;
  const lapsed = lapseAsked && confirmed && blockHashCount !== undefined && finalized > lastBlock(ref.era as { period: number; phase: number }, validated!, blockHashCount);
  const seen: Seen<bigint, PolkadotMark>[] = [...found.values()]
    .map((f) => ({ ...f.seen, consumed: f.instrument && confirmed }))
    .sort((a, b) => bigintOrder(a.position!, b.position!) || a.transaction.localeCompare(b.transaction));
  // The instrument's extrinsic the search has passed, found at or below finalized, which the next call reads again,
  // confirmed or not. One an earlier call found that this call's read did not locate ended the read above, the position
  // given standing.
  const instrument = [...found.values()].find((f) => f.instrument && f.seen.position! <= finalized)?.seen.transaction;
  // The position at block `n` with its items `read` read: the items only where the block is at or below finalized.
  const cursorAt = (n: bigint, read: number): PolkadotCursor => ({
    next: n < finalized + 1n ? n : finalized + 1n,
    ...(read > 0 && n <= finalized ? { skip: read } : {}),
    ...(instrument === undefined ? {} : { instrument }),
    ...(validated === undefined ? {} : { validated }),
  });
  const resume = held ?? (next === undefined ? undefined : { block: next, read: next === start ? startSkip : 0 });
  // Every search gives its position, one read whole the block it reached, so that the next call reads on from there,
  // reading again only the blocks above finalized, and never searches again from the position at issue (read-status
  // rule 19).
  const at = resume === undefined ? undefined : cursorAt(resume.block, resume.read);
  // A read that ended the search where the position it holds is not past the one it started from: the next call would
  // read only what this one read, so the read's reason is given, and a fault no call can pass surfaces as one.
  const past = (c: PolkadotCursor): boolean => c.next > start! || (c.next === start && (c.skip ?? 0) > startSkip);
  const ended = stop !== undefined && start !== undefined && (at === undefined || !past(at)) ? stop : undefined;
  // The era's end is compared with finalized alone: ended at the head and not at finalized, the extrinsic can still
  // land in a block the finalized chain takes.
  const value = {
    consumed: nonceFinal > signedNonce,
    lapsed,
    mark: "finalized" as const,
    head: { consumed: nonceHead > signedNonce },
  };
  // A lookup that failed leaves the search at the position the call began from, as the caller gave it, and so does a
  // position at issue above the finalized height.
  const search =
    looked !== undefined || above
      ? { whole: false, ...(query.search === undefined ? {} : { at: query.search }) }
      : at === undefined
        ? { whole }
        : { whole, at };
  // The read that ended the search at the position the call began from: `decide` answers by its reason unless what was
  // read decides (read-status rule 19).
  const why = looked ?? ended;
  return {
    seen,
    value,
    search,
    history: after !== undefined,
    // The latest head the endpoint served, to which the search reads and at which the nonce was read last.
    through: head,
    ...(position === undefined ? {} : { start: position }),
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(why === undefined ? {} : { ended: why }),
  };
}


/**
 * A signed call, decoded from its bytes by the calls its runtime's metadata names (D8): `Assets.transfer` and
 * `transfer_keep_alive` and `Balances.transfer_allow_death` and `transfer_keep_alive`, each to a `MultiAddress::Id`,
 * `dest` the account it names; `System.remark` and `remark_with_event`, which transfer nothing; and, holding these,
 * `Utility.batch`, `batch_all` and `force_batch`, `Proxy.proxy` over a `MultiAddress::Id`, and
 * `Multisig.as_multi_threshold_1`. Each pallet and call index is the metadata's, found by name, and each call's arguments
 * have the shape the metadata gives them; any other call is not read. `at` is where the call's bytes begin.
 */
type Call = { at: number } & (
  | { kind: "batch" | "batch_all" | "force_batch"; calls: Call[] }
  | { kind: "proxy"; real: Uint8Array; call: Call }
  | { kind: "multisig"; others: Uint8Array[]; call: Call }
  | { kind: "transfer"; assetId: bigint | undefined; dest: Uint8Array; amount: bigint }
  | { kind: "remark" }
);

const BATCH_KINDS = { "utility.batch": "batch", "utility.batch_all": "batch_all", "utility.force_batch": "force_batch" } as const;

/**
 * The `MultiAddress::Id` at `i`, the variant the layout checks is a 32-byte account (D8): the account it names and the
 * index after it; null for any other variant. The runtime resolves an address by its `Lookup`, which its metadata does
 * not give, so an address other than `Id` is not read (D9): a call holding one is not decoded, and an item whose answer
 * depends on it is one the search could not decode, never one read as failing.
 */
function idAt(b: Uint8Array, i: number): { account: Uint8Array; next: number } | null {
  return b[i] === 0x00 && i + 33 <= b.length ? { account: b.subarray(i + 1, i + 33), next: i + 33 } : null;
}

/**
 * The call whose bytes begin at `at`, by the calls `layout` names, at `depth` levels of batches and wrappers, and where
 * they end; null where the bytes at `at` are no such call. Its calls are decoded as many as its bytes hold them, and as
 * deep as the runtime decodes them, `CALL_DEPTH`: lcp bounds neither a batch's calls nor a multisig's signatories, as
 * the runtime decodes a call whatever their number (pallet_utility, pallet_proxy and pallet_multisig bound them only
 * when they dispatch it, and a dispatch that fails is read from its events). Each call takes at least two bytes, so the
 * work is linear in the bytes decoded.
 */
function callAt(b: Uint8Array, at: number, layout: Layout, depth = 0): { call: Call; next: number } | null {
  const pallet = b[at];
  const index = b[at + 1];
  if (pallet === undefined || index === undefined) return null;
  const entry = layout.calls.get((pallet << 8) | index);
  if (entry === undefined) return null;
  const args = at + 2;
  switch (entry.kind) {
    case "utility.batch":
    case "utility.batch_all":
    case "utility.force_batch": {
      const count = compactAt(b, args, 4);
      if (count === null || count.value > BigInt(b.length - count.next) / 2n || depth >= CALL_DEPTH) return null;
      const calls: Call[] = [];
      let next = count.next;
      for (let i = 0n; i < count.value; i++) {
        const inner = callAt(b, next, layout, depth + 1);
        if (inner === null) return null;
        calls.push(inner.call);
        next = inner.next;
      }
      return { call: { at, kind: BATCH_KINDS[entry.kind], calls }, next };
    }
    case "proxy.proxy": {
      const real = idAt(b, args);
      if (real === null || depth >= CALL_DEPTH) return null;
      // `force_proxy_type: Option<ProxyType>`, a `ProxyType` being a variant the metadata lists, with no fields.
      const option = b[real.next];
      if (option !== 0x00 && !(option === 0x01 && entry.proxyTypes!.has(b[real.next + 1] ?? -1))) return null;
      const inner = callAt(b, real.next + 1 + option, layout, depth + 1);
      return inner === null ? null : { call: { at, kind: "proxy", real: real.account, call: inner.call }, next: inner.next };
    }
    case "multisig.as_multi_threshold_1": {
      const count = compactAt(b, args, 4);
      if (count === null || count.value > BigInt(b.length) || count.next + 32 * Number(count.value) > b.length || depth >= CALL_DEPTH) return null;
      const others: Uint8Array[] = [];
      for (let i = 0; i < Number(count.value); i++) others.push(b.subarray(count.next + 32 * i, count.next + 32 * (i + 1)));
      const inner = callAt(b, count.next + 32 * Number(count.value), layout, depth + 1);
      return inner === null ? null : { call: { at, kind: "multisig", others, call: inner.call }, next: inner.next };
    }
    case "assets.transfer":
    case "assets.transfer_keep_alive": {
      const asset = compactAt(b, args, 4);
      const dest = asset === null ? null : idAt(b, asset.next);
      const amount = dest === null ? null : compactAt(b, dest.next);
      return asset === null || dest === null || amount === null
        ? null
        : { call: { at, kind: "transfer", assetId: asset.value, dest: dest.account, amount: amount.value }, next: amount.next };
    }
    case "balances.transfer_allow_death":
    case "balances.transfer_keep_alive": {
      const dest = idAt(b, args);
      const amount = dest === null ? null : compactAt(b, dest.next);
      return dest === null || amount === null ? null : { call: { at, kind: "transfer", assetId: undefined, dest: dest.account, amount: amount.value }, next: amount.next };
    }
    case "system.remark":
    case "system.remark_with_event": {
      const length = compactAt(b, args, 4);
      if (length === null || length.value > BigInt(b.length - length.next)) return null;
      return { call: { at, kind: "remark" }, next: length.next + Number(length.value) };
    }
  }
}

/** The accounts a call transfers to, in its order. */
function transfersOf(c: Call): Uint8Array[] {
  if (c.kind === "transfer") return [c.dest];
  if (c.kind === "remark") return [];
  if (c.kind === "proxy" || c.kind === "multisig") return transfersOf(c.call);
  return c.calls.flatMap(transfersOf);
}

/** A transfer call of zero on the assets pallet: its asset, the account it names, and its call's place. */
interface ZeroCall {
  assetId: bigint;
  dest: Uint8Array;
  place: string;
}

/**
 * An event the utility, proxy or multisig pallet emits as it dispatches a call it holds (polkadot-sdk at 23b84ba4,
 * `substrate/frame/utility/src/lib.rs:117-125`; `substrate/frame/proxy/src/lib.rs:1032-1035`;
 * `substrate/frame/multisig/src/lib.rs:337-345`): `interrupted` with the index `BatchInterrupted` names, `failed` for
 * `ItemFailed`, `done` for `ItemCompleted`, `end` for `BatchCompleted` or `BatchCompletedWithErrors`, `proxy` with
 * `ProxyExecuted`'s result, `multisig` for `MultisigExecuted` with `Ok`; `other` for any other event of these pallets,
 * which no reading places. Undefined for an event of another pallet.
 */
type Dispatched = { e: "interrupted"; index: number } | { e: "failed" } | { e: "done" } | { e: "end" } | { e: "proxy"; ok: boolean } | { e: "multisig" } | { e: "other" };

function dispatchedOf(ev: PolkadotExtrinsic["events"][number]): Dispatched | undefined {
  if (!isObject(ev)) return undefined;
  const d: readonly Json[] = Array.isArray(ev.data) ? ev.data : [];
  const result = (r: Json | undefined): boolean | undefined =>
    isObject(r) && "ok" in r && !("err" in r) ? true : isObject(r) && "err" in r && !("ok" in r) ? false : undefined;
  if (ev.pallet === "utility") {
    if (ev.method === "BatchInterrupted") {
      const i = typeof d[0] === "number" ? d[0] : typeof d[0] === "string" && DECIMAL.test(d[0]) ? Number(d[0]) : NaN;
      return Number.isSafeInteger(i) ? { e: "interrupted", index: i } : { e: "other" };
    }
    if (ev.method === "ItemFailed") return { e: "failed" };
    if (ev.method === "ItemCompleted") return { e: "done" };
    if (ev.method === "BatchCompleted" || ev.method === "BatchCompletedWithErrors") return { e: "end" };
    return { e: "other" };
  }
  if (ev.pallet === "proxy") {
    const ok = ev.method === "ProxyExecuted" ? result(d[0]) : undefined;
    return ok === undefined ? { e: "other" } : { e: "proxy", ok };
  }
  if (ev.pallet === "multisig") return ev.method === "MultisigExecuted" && result(d[4]) === true ? { e: "multisig" } : { e: "other" };
  return undefined;
}

/**
 * A reading of the dispatch from a place in the events: whether the call ran, how many of the events it placed, and the
 * calls of zero it shows ran.
 */
type Reading = { ok: boolean; at: number; ran: ReadonlySet<string> };
const NONE_RAN: ReadonlySet<string> = new Set();

/**
 * The readings `rs` with those that end alike, whether the call ran and at the same event, made one, which holds a call
 * of zero as run only where every one of them does. What follows a reading depends on where it ends alone, so a call of
 * zero that every reading placing all of the events shows run is the same, and the readings are at most two for each
 * place in the events.
 */
function merged(rs: Iterable<Reading>): Reading[] {
  const out = new Map<string, Reading>();
  for (const r of rs) {
    const key = `${r.ok}|${r.at}`;
    const o = out.get(key);
    out.set(key, o === undefined ? r : { ...o, ran: new Set([...o.ran].filter((p) => r.ran.has(p))) });
  }
  return [...out.values()];
}

/**
 * The transfer calls of zero on the assets pallet that ran as the payer in a succeeded extrinsic whose call is `root`,
 * signed by `signer`; null where no reading of the dispatch places every event of these pallets, so that the call read
 * is not shown to be the one dispatched. A call runs as the account its wrappers make it (`originOf`'s rule). A call of
 * zero ran where every call on its path ran, as the pallets dispatch (polkadot-sdk at 23b84ba4): under a `utility.batch`
 * where the batch was not interrupted or the call comes before the one whose index `BatchInterrupted` names, the batch
 * dispatching its calls in order and stopping at the first that fails (`substrate/frame/utility/src/lib.rs:188-192`,
 * `:214-235`); under a `utility.force_batch` where the batch reports no `ItemFailed` for it (`:404-440`); under a
 * `utility.batch_all` where the batch ran, one failing call failing the batch (`:323-350`); under a `proxy.proxy` where
 * its `ProxyExecuted` carries no error (`substrate/frame/proxy/src/lib.rs:1032-1035`); under a
 * `multisig.as_multi_threshold_1` where the call ran, a failing call failing it (`substrate/frame/multisig/src/lib.rs:337-345`).
 * A failed call's own events are undone with it. The events of these pallets are read in order, each reading of the
 * dispatch placing `BatchInterrupted`, `ItemFailed` and a `ProxyExecuted` with an error where a call failed, and
 * `ItemCompleted`, a batch's closing event, `ProxyExecuted` and `MultisigExecuted` without one where the endpoint lists
 * them; a call of zero ran where every reading that places all of the events shows it ran. The readings are kept at
 * most two for each place in the events (`merged`) and each call is read once from each place, so no bound on their
 * number is needed: their work grows with the calls and the events, never past what they hold. Where no call of zero
 * runs as the payer, no reading is made.
 */
function zeroCallsRun(root: Call, signer: Uint8Array, payer: Uint8Array, events: PolkadotExtrinsic["events"]): ZeroCall[] | null {
  const zeros = new Map<string, ZeroCall>();
  const collect = (c: Call, path: readonly number[], origin: Uint8Array): void => {
    if (c.kind === "transfer") {
      const place = zeroCallPlace(path);
      if (c.amount === 0n && c.assetId !== undefined && equalBytes(origin, payer)) zeros.set(place, { assetId: c.assetId, dest: c.dest, place });
    } else if (c.kind === "multisig") collect(c.call, [...path, 0], multisigAccount(c.others, origin));
    else if (c.kind === "proxy") collect(c.call, [...path, 0], c.real);
    else if (c.kind !== "remark") for (const [i, inner] of c.calls.entries()) collect(inner, [...path, i], origin);
  };
  collect(root, [], signer);
  if (zeros.size === 0) return [];
  const evs = events.flatMap((ev) => dispatchedOf(ev) ?? []);
  /** `r` and, where the event at its place is `e`, `r` past it. */
  const optional = (r: Reading, e: Dispatched["e"]): Reading[] => (evs[r.at]?.e === e ? [r, { ...r, at: r.at + 1 }] : [r]);
  const union = (a: ReadonlySet<string>, b: ReadonlySet<string>): ReadonlySet<string> => (a.size === 0 ? b : b.size === 0 ? a : new Set([...a, ...b]));
  /** Each reading of `c` dispatched from the event at `at`, the calls of zero it shows ran being those within `c`. */
  const memo = new Map<Call, Map<number, Reading[]>>();
  const run = (c: Call, path: readonly number[], at: number): Reading[] => {
    const known = memo.get(c)?.get(at);
    if (known !== undefined) return known;
    const out: Reading[] = [{ ok: false, at, ran: NONE_RAN }];
    if (c.kind === "remark") out.push({ ok: true, at, ran: NONE_RAN });
    else if (c.kind === "transfer") {
      const place = zeroCallPlace(path);
      out.push({ ok: true, at, ran: zeros.has(place) ? new Set([place]) : NONE_RAN });
    } else if (c.kind === "multisig") {
      for (const r of run(c.call, [...path, 0], at)) if (r.ok) out.push(...optional(r, "multisig"));
    } else if (c.kind === "proxy") {
      for (const r of run(c.call, [...path, 0], at)) {
        const e = evs[r.at];
        const executed = e?.e === "proxy" ? e.ok : undefined;
        if (r.ok) out.push(r, ...(executed === true ? [{ ...r, at: r.at + 1 }] : []));
        else if (executed === false) out.push({ ok: true, at: at + 1, ran: NONE_RAN });
      }
    } else {
      let open: Reading[] = [{ ok: true, at, ran: NONE_RAN }];
      const closed: Reading[] = [];
      for (const [i, inner] of c.calls.entries()) {
        const next: Reading[] = [];
        for (const o of open) {
          const e = evs[o.at];
          for (const r of run(inner, [...path, i], o.at)) {
            if (r.ok) next.push(...optional({ ...r, ran: union(o.ran, r.ran) }, "done"));
            else if (c.kind === "batch" && e?.e === "interrupted" && e.index === i) closed.push({ ...o, at: o.at + 1 });
            else if (c.kind === "force_batch" && e?.e === "failed") next.push({ ...o, at: o.at + 1 });
          }
        }
        open = merged(next);
      }
      for (const r of open) closed.push(...optional(r, "end"));
      out.push(...closed.map((r) => ({ ...r, ok: true })));
    }
    const readings = merged(out);
    const byPlace = memo.get(c) ?? new Map<number, Reading[]>();
    byPlace.set(at, readings);
    memo.set(c, byPlace);
    return readings;
  };
  const whole = run(root, [], 0).find((r) => r.ok && r.at === evs.length);
  if (whole === undefined) return null;
  return [...zeros.values()].filter((z) => whole.ran.has(z.place));
}

/**
 * The hash from the landed extrinsic alone, for anyone holding its timepoint. It reads the block's raw extrinsics, then
 * the chain's record of the extrinsic at the index, and ties the two before anything else: the raw bytes' BLAKE2b-256
 * must be the record's hash. A block or a record the reader does not have is `polkadot/not-found`, and a block whose
 * extrinsics hold no entry at the index is `polkadot/not-located`. Extrinsics that are not an array, an entry that is
 * not a hex string, a record that is not an extrinsic's, or raw bytes whose hash is not the record's are
 * `polkadot/unreadable`. The bytes so tied, whatever their size, must be a signed v4 extrinsic or a version 5 general
 * transaction under their length prefix (`polkadot/extrinsic-malformed`, `polkadot/not-signed-v4`), decoded whole by the
 * metadata of the runtime that executed the block (the reader's `runtime` and `metadata`), its call ending where it
 * ends: a read of either that rejects, an answer out of its shape, metadata that does not parse or names another
 * runtime, or bytes that do not decode whole by it, are `polkadot/unreadable`; a runtime or metadata the reader does
 * not hold is `polkadot/not-found`; metadata of a version lcp does not decode, or no decoding of the item's format, its
 * extension version or the runtime's call type, `polkadot/runtime-unsupported`. Its call, read by that metadata's
 * calls through every `proxy.proxy` and `multisig.as_multi_threshold_1` wrapper it holds, must end with the profile call
 * by that metadata's indices, the call the last wrapper holds or the extrinsic's own call, exactly
 * (`polkadot/call-not-profile`), whose remark is the hash's LCP string with lowercase hex. The record read is then
 * chosen as `polkadotStatus` chooses it, and a named block that the finalized chain does not hold, with no copy of the
 * extrinsic at that index of the canonical block at its height, is `polkadot/not-located`. That record must show the
 * extrinsic dispatched with the `Remarked` event for the remark, whatever it moved: one that does not is
 * `polkadot/no-remark` once the finalized chain holds its block, and `polkadot/not-final` while the block is above the
 * finalized height, since that block can be replaced. The input's `tx` is the timepoint, and its `option` the option
 * the payment answers, an object, of which the read needs no member. An input whose `tx` is not a `<block hash>-<index>`
 * timepoint, or whose option is not an object, is `polkadot/wrong-reader`, with nothing read. At most six calls.
 */
export async function polkadotRecover(
  input: RecoverInput<PolkadotNetwork, PaymentRequirements | MppChallenge>,
  reader: PolkadotReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("polkadot/wrong-reader");
  const tp = typeof input.tx === "string" ? TIMEPOINT.exec(input.tx) : null;
  if (tp === null || !isObject(input.option)) return refusal("polkadot/wrong-reader");
  const block = tp[1]! as Hex;
  const index = Number(tp[2]);
  const raws = await readSafely(() => reader.rawExtrinsics(block));
  if ("unreadable" in raws) return refusal("polkadot/unreadable");
  if (raws.ok === null) return refusal("polkadot/not-found");
  if (!Array.isArray(raws.ok)) return refusal("polkadot/unreadable");
  const raw: unknown = raws.ok[index];
  if (raw === undefined) return refusal("polkadot/not-located");
  if (typeof raw !== "string" || !ANY_HEX.test(raw)) return refusal("polkadot/unreadable");
  const x = await readSafely(() => reader.extrinsic(block, index));
  if ("unreadable" in x) return refusal("polkadot/unreadable");
  if (x.ok === null) return refusal("polkadot/not-found");
  if (!isExtrinsic(x.ok)) return refusal("polkadot/unreadable");
  const xt = fromHex(raw);
  const xtHash = extrinsicHash(xt);
  if (!hashEquals(x.ok.hash, xtHash)) return refusal("polkadot/unreadable");
  const length = compactAt(xt, 0, 4);
  if (length === null || length.value !== BigInt(xt.length - length.next)) return refusal("polkadot/extrinsic-malformed");
  if (xt[length.next] !== 0x84 && xt[length.next] !== 0x45) return refusal("polkadot/not-signed-v4");
  const got = await runtimeLayout(reader, block);
  if (got === "transport" || got === "unparseable") return refusal("polkadot/unreadable");
  if (got === "history-gap") return refusal("polkadot/not-found");
  const layout = got.layout;
  if (layout === "none" || layout.call === null || !decodable(xt, length.next, layout)) return refusal("polkadot/runtime-unsupported");
  const pre = preambleOf(xt, layout);
  if (pre === null) return refusal("polkadot/unreadable");
  const decoded = callAt(xt, pre.call, layout);
  let tail = decoded === null || decoded.next !== xt.length ? null : decoded.call;
  while (tail !== null && (tail.kind === "proxy" || tail.kind === "multisig")) tail = tail.call;
  const call = tail === null ? null : profileCallBy(xt.subarray(tail.at), layout);
  if (call === null) return refusal("polkadot/call-not-profile");
  const h = remarkCarrier(call.remark);
  if (h === null) return refusal("polkadot/remark-not-lcp");
  const at = await finalRecord(reader, x.ok, block, index, xtHash);
  if (at === "transport" || at === "unparseable") return refusal("polkadot/unreadable");
  if (at === "not-located") return refusal("polkadot/not-located");
  if (at.read.success && remarked(at.read, call.remark)) return h;
  return at.finality === "finalized" ? refusal("polkadot/no-remark") : refusal("polkadot/not-final");
}

/**
 * Whether `layout` has a decoding for the format and extension version of the item `xt` whose format byte is at `at`: a
 * signed v4 item's, the runtime declaring format 4; a v5 general item's extension version, a V16 metadata declaring
 * format 5.
 */
function decodable(xt: Uint8Array, at: number, layout: Layout): boolean {
  if (xt[at] === 0x84) return layout.formats.has(4) && layout.signed !== null;
  const version = xt[at + 1];
  return (layout.metadataVersion !== 16 || layout.formats.has(5)) && version !== undefined && (layout.general.get(version) ?? null) !== null;
}

/**
 * The option unchanged: the hash rides in the signed call, not in the option. An option that carries a `refused` member
 * is `x402/option-malformed`; a value that is not an object comes back as it is.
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
 * `x402/exact/polkadot/lcp-assets-remark`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's
 * facilitator submits the extrinsic the payer signed and names where it landed; `status` reads it by the signer's
 * account nonce, the timepoint the facilitator named being a hint.
 */
export const exactPolkadotRemark = Object.freeze({
  id: ID,
  data: POLKADOT[ID],
  pattern,
  claims: true as const,
  unplaced,
  tie,
  advertise,
  read,
  build,
  bound,
  broadcaster: x402Broadcaster("payee"),
  reference,
  status: polkadotStatus,
  recover: polkadotRecover,
}) satisfies Entry<
  typeof ID,
  PolkadotPaymentPayload,
  PolkadotRef,
  PolkadotReader,
  X402Forms & {
    choice: { required: PaymentRequired; accepted: PaymentRequirements; runtime: PolkadotRuntime };
    unsigned: PolkadotUnsigned;
    landed: { h: AtrHash; transaction?: string };
    network: PolkadotNetwork;
    query: PolkadotQuery;
    answer: PolkadotStatus;
  }
>;
