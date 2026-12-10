/**
 * Polkadot Asset Hub: the profile pairing `x402/exact/polkadot/lcp-assets-remark`, in which the payer signs one
 * extrinsic that transfers an asset and remarks the ATR hash's LCP string.
 *
 * Its call is `utility.batch_all([assets.transfer_keep_alive, system.remark_with_event])`, the remark the hash's LCP
 * string; the settlement is read by the signer's account nonce through polkadot-rest-api. SCALE is encoded and decoded
 * here for these shapes only.
 *
 * @module
 */
import { blake2b } from "@noble/hashes/blake2.js";
import { base58 } from "@scure/base";
import { fromLcpString, hashEquals, toLcpString, type AtrHash, type Json } from "./core.js";
import type { Hex } from "./evm.js";
import { deepFreeze, isObject, normalHash } from "./fields.js";
import type { PolkadotPaymentPayload } from "./internal/polkadot.js";
import { advertiseFor, chosen, isAmount, isTimeoutSeconds, paymentWith, presentedWith, readFor, sameJson, x402Broadcaster, type X402Read, type X402Forms } from "./internal/x402.js";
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
export type { PolkadotPayload, PolkadotPaymentPayload } from "./internal/polkadot.js";
export type { X402Payment, X402Read } from "./internal/x402.js";

export type PolkadotNetwork = "polkadot:68d56f15f85d3136970ec16946040bc1" | "polkadot:67f9723393ef76214df0118c34bbbd3d";
const POLKADOT_NETWORKS: readonly PolkadotNetwork[] = Object.freeze([
  "polkadot:68d56f15f85d3136970ec16946040bc1",
  "polkadot:67f9723393ef76214df0118c34bbbd3d",
]);

/** The profile's `assetTransferMethod`. */
export const LCP_ASSETS_REMARK = "lcp-assets-remark";

/** Pallet and call indices, the same on both networks. */
export const CALL = Object.freeze({
  batchAll: Object.freeze([40, 2]),
  transferKeepAlive: Object.freeze([50, 9]),
  remarkWithEvent: Object.freeze([0, 7]),
} as const);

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
 * Bounded, read-only calls against one network's `polkadot-rest-api`, and its declared `json-rpc` side endpoint for the
 * validation of a presented extrinsic. Every failure rejects.
 */
export interface PolkadotReader {
  readonly network: PolkadotNetwork;
  /** `GET /blocks/{block}/extrinsics/{index}`; null when the block or extrinsic does not exist. */
  extrinsic(block: Hex | bigint, index: number): Promise<PolkadotExtrinsic | null>;
  /** `GET /blocks/{block}/extrinsics-raw`; null when the block does not exist. */
  rawExtrinsics(block: Hex | bigint): Promise<readonly Hex[] | null>;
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
   * The version of the runtime that executed the block with hash `block`, which decoded its extrinsics: its `specName`
   * and `specVersion`, as `state_getRuntimeVersion` answers at the block's parent's hash (polkadot-rest-api:
   * `GET /runtime/spec?at=` that hash), a block running the runtime its parent's state holds; null where the endpoint
   * holds no block with that hash. The read decodes an item's call only under a runtime whose transaction extensions
   * it knows.
   */
  runtime(block: Hex): Promise<{ specName: string; specVersion: number } | null>;
}

/** A signed extrinsic's era: mortal, with its period and phase, or immortal. */
export type PolkadotEra = { readonly period: number; readonly phase: number } | "immortal";

/**
 * The read keys of the presented extrinsic, from its signed bytes: the signer's 32-byte account, the account nonce and
 * the era it signed, and the extrinsic itself, which the read validates and compares with what landed; with the
 * accepted option's network and the payee, the `payTo` of the option the payment answers, the key of the two party
 * tests and no search key.
 */
export interface PolkadotRef {
  network: PolkadotNetwork;
  payee: string;
  signer: Hex;
  nonce: string;
  era: PolkadotEra;
  extrinsic: Hex;
}

/**
 * The search's position, which a `pending` answer returns while the search has range left and the next call takes:
 * the next block to read, never above the finalized height's next, and the items of it already read; the timepoint of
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
   * The timepoint of the signer's extrinsic at the signed nonce, the one item that consumed the single-use value, where
   * the search found it at or below the finalized height: the next call reads it again, the search being past it, since
   * `failed`, but `before-position` and `instrument-unused`, is answered on it alone. A read of it that fails ends that
   * call at the position it began from, this one standing: one the endpoint rejects or answers out of its shape, and
   * one that does not locate it, which the finalized chain holds, `history-gap` (read-status rule 19). No other item
   * the search met is carried but those it could not decode (`undecoded`): each is named in the answer of the call that
   * met it.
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
 * The pairing's bounds, each lcp's own or the chain's, with its reason. `extrinsic`: lcp's bound on the bytes of the
 * presented extrinsic, length prefix included, which the profile's extrinsic fits many times over. `remark`: the 77
 * ASCII bytes `lcp:sha256:` and H. `call`: the longest profile call, both compacts in their widest form, a `u32` asset
 * id and a `u128` amount. `blockHashCount`: the chain's `BlockHashCount`, the number of block hashes an extrinsic's era
 * can name (the profile's rule 7). `searchBlocks`: lcp's resource bound, the blocks one call of `polkadotStatus` reads
 * of its search, so that each call's reads are bounded; the next call takes the search's position. The search reads
 * every item's preamble, its signer, era and nonce, which its first bytes hold whatever its size, and who an act ran as
 * from the chain's `Remarked` event; it decodes an item's call whatever its size, where the transaction extensions of
 * the runtime that executed its block end, in time linear in its bytes. An act of the payer's holding the remark whose
 * call it does not decode, under a runtime whose extensions it does not know or holding a call it does not read, and
 * whose events name no transfer to the payee, is named among the items the search could not decode, since a transfer
 * of zero in its call would name the payee and emits no event.
 */
export const POLKADOT_BOUNDS = Object.freeze({
  extrinsic: 4096,
  remark: 77,
  call: 141,
  blockHashCount: 4096,
  searchBlocks: 64,
} as const);
const MAX_EXTRINSIC = POLKADOT_BOUNDS.extrinsic;
const REMARK_LENGTH = POLKADOT_BOUNDS.remark;
const MAX_CALL = POLKADOT_BOUNDS.call;
const U32_LIMIT = 1n << 32n;
const U128_LIMIT = 1n << 128n;
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const LOWER_HEX = /^0x(?:[0-9a-f]{2})*$/;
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

function fromHex(h: string): Uint8Array {
  const out = new Uint8Array((h.length - 2) / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(h.slice(2 + 2 * i, 4 + 2 * i), 16);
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

/** SCALE `Compact<uN>`, in its shortest mode. */
function compact(v: bigint): Uint8Array {
  if (v < 1n << 6n) return Uint8Array.of(Number(v << 2n));
  if (v < 1n << 14n) {
    const x = Number((v << 2n) | 1n);
    return Uint8Array.of(x & 0xff, x >> 8);
  }
  if (v < 1n << 30n) {
    const x = (v << 2n) | 2n;
    return Uint8Array.from([0, 1, 2, 3].map((i) => Number((x >> BigInt(8 * i)) & 0xffn)));
  }
  const bytes: number[] = [];
  for (let x = v; x > 0n; x >>= 8n) bytes.push(Number(x & 0xffn));
  return Uint8Array.from([((bytes.length - 4) << 2) | 3, ...bytes]);
}

/** A canonical `Compact<uN>` at `at`: the value and the index after it, or null. */
function compactAt(b: Uint8Array, at: number): { value: bigint; next: number } | null {
  const first = b[at];
  if (first === undefined) return null;
  const mode = first & 3;
  let value: bigint;
  let next: number;
  if (mode === 0) {
    value = BigInt(first >> 2);
    next = at + 1;
  } else if (mode === 1 || mode === 2) {
    const size = mode === 1 ? 2 : 4;
    if (at + size > b.length) return null;
    let x = 0n;
    for (let i = size - 1; i >= 0; i--) x = (x << 8n) | BigInt(b[at + i]!);
    value = x >> 2n;
    next = at + size;
  } else {
    const size = (first >> 2) + 4;
    if (size > 17 || at + 1 + size > b.length) return null;
    let x = 0n;
    for (let i = size; i >= 1; i--) x = (x << 8n) | BigInt(b[at + i]!);
    value = x;
    next = at + 1 + size;
  }
  return equalBytes(compact(value), b.subarray(at, next)) ? { value, next } : null;
}

function blake256(b: Uint8Array): Uint8Array {
  return blake2b(b, { dkLen: 32 });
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
 * `batch_all([transfer_keep_alive(assetId, Id(dest), amount), remark_with_event(remark)])`, the inverse of
 * `decodeProfileCall`. Throws TypeError on a call that `decodeProfileCall` never gives: `assetId` must be an integer
 * from 0 to 2^32 − 1, `dest` 32 bytes, `amount` a bigint from 0 to 2^128 − 1, and `remark` 77 bytes.
 */
export function encodeProfileCall(c: ProfileCall): Uint8Array<ArrayBuffer> {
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
  return concat(
    CALL.batchAll,
    [0x08],
    CALL.transferKeepAlive,
    compact(BigInt(assetId)),
    [0x00],
    dest,
    compact(amount),
    CALL.remarkWithEvent,
    compact(BigInt(remark.length)),
    remark,
  );
}

/** The profile's call, exactly, with canonical compacts and no trailing byte. Its bytes are copies of `call`'s. */
export function decodeProfileCall(call: Uint8Array): ProfileCall<ArrayBuffer> | Refusal {
  const no = refusal("polkadot/call-not-profile");
  if (!(call instanceof Uint8Array)) return no;
  const head = concat(CALL.batchAll, [0x08], CALL.transferKeepAlive);
  if (!equalBytes(call.subarray(0, head.length), head)) return no;
  const asset = compactAt(call, head.length);
  if (asset === null || asset.value >= U32_LIMIT || call[asset.next] !== 0x00) return no;
  const destAt = asset.next + 1;
  const dest = call.subarray(destAt, destAt + 32);
  if (dest.length !== 32) return no;
  const amount = compactAt(call, destAt + 32);
  if (amount === null || amount.value >= U128_LIMIT) return no;
  const r = amount.next;
  if (call[r] !== CALL.remarkWithEvent[0] || call[r + 1] !== CALL.remarkWithEvent[1]) return no;
  const length = compactAt(call, r + 2);
  if (length === null || length.value !== BigInt(REMARK_LENGTH) || length.next + REMARK_LENGTH !== call.length) return no;
  return {
    assetId: Number(asset.value),
    dest: new Uint8Array(dest),
    amount: amount.value,
    remark: new Uint8Array(call.subarray(length.next)),
  };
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

/** The profile call for the chosen option, the hash's LCP string as its remark. */
async function build(
  c: { required: PaymentRequired; accepted: PaymentRequirements },
  h: AtrHash,
): Promise<PolkadotUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("polkadot/option-malformed");
  const ok = chosen(c.required, c.accepted, check);
  if (ok !== true) return ok;
  const { required, accepted } = c;
  const call = encodeProfileCall({
    assetId: Number(accepted.asset),
    dest: ss58Decode(accepted.payTo) as Uint8Array,
    amount: BigInt(accepted.amount),
    remark: ENCODER.encode(toLcpString(nh)),
  });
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
  const decoded = decodeProfileCall(callBytes);
  if (isRefusal(decoded)) return decoded;
  const h = remarkCarrier(decoded.remark);
  if (h === null) return refusal("polkadot/remark-not-lcp");
  return { network: p.accepted.network as PolkadotNetwork, accepted: p.accepted, xt, call: decoded, h };
}

/**
 * The hash inside what the payer signed: the remark of the profile call the extrinsic ends with, which must be the
 * hash's LCP string form with lowercase hex, byte for byte. Amount, payee, asset, signer and timing are not read, and
 * no signature is verified here.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const c = carriedOf(presented);
  return isRefusal(c) ? c : c.h;
}

/**
 * The read keys from the signed bytes: the signer, the account nonce and the era it signed, and the extrinsic; with the
 * accepted option's network and the payee, the `payTo` of the option the payment answers. A presented `accepted` that
 * is not `option` is `x402/accepted-not-option`, and an extrinsic whose era or nonce does not decode
 * `polkadot/extrinsic-malformed`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<PolkadotRef | Refusal> {
  const c = carriedOf(presented);
  if (isRefusal(c)) return c;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(c.accepted, option)) return refusal("x402/accepted-not-option");
  const signed = signedOf(c.xt);
  if (isRefusal(signed)) return signed;
  return {
    network: c.network,
    payee,
    signer: toHex(signed.signer),
    nonce: signed.nonce.toString(),
    era: signed.era,
    extrinsic: toHex(c.xt),
  };
}

/** A mortal era's two bytes, or the one zero byte of an immortal era, as polkadot-sdk's `Era` decodes them. */
function eraAt(xt: Uint8Array, at: number): { era: PolkadotEra; next: number } | null {
  const first = xt[at];
  if (first === undefined) return null;
  if (first === 0) return { era: "immortal", next: at + 1 };
  const second = xt[at + 1];
  if (second === undefined) return null;
  const encoded = first + (second << 8);
  const period = 2 << encoded % 16;
  const quantize = Math.max(period >> 12, 1);
  const phase = (encoded >> 4) * quantize;
  return period >= 4 && phase < period ? { era: { period, phase }, next: at + 2 } : null;
}

/**
 * A signed v4 extrinsic's signer, and the era and the account nonce that follow its signature, the first two of its
 * extensions' explicit bytes: the era (`CheckMortality`) and the compact nonce (`CheckNonce`). An extrinsic whose era or
 * nonce does not decode is `polkadot/extrinsic-malformed`. `bounded`: one over `POLKADOT_BOUNDS.extrinsic` bytes is
 * `polkadot/extrinsic-too-large`, as a presented extrinsic is; a search reads an item's preamble whatever its size.
 */
function signedOf(xt: Uint8Array, bounded = true): Signed | Refusal {
  const split = bounded ? splitSigned(xt) : preambleSplit(xt);
  if (isRefusal(split)) return split;
  const era = eraAt(xt, split.end);
  const nonce = era === null ? null : compactAt(xt, era.next);
  if (era === null || nonce === null) return refusal("polkadot/extrinsic-malformed");
  // The length prefix, the version byte and the 33 bytes of `MultiAddress::Id` come before the signature's variant.
  const sigStart = compactAt(xt, 0)!.next + 34;
  return { signer: split.signer, era: era.era, nonce: nonce.value, sigStart, sigEnd: split.end, extensions: split.end, afterNonce: nonce.next };
}

/**
 * A signed item's signer, era and account nonce; where its signature starts and ends; where the explicit bytes of its
 * extensions from `CheckMortality` on start; and where those after `CheckNonce`'s begin, which `callBegins` reads.
 */
type Signed = { signer: Uint8Array; era: PolkadotEra; nonce: bigint; sigStart: number; sigEnd: number; extensions: number; afterNonce: number };

/** Polkadot Asset Hub, the network whose runtime signs a v5 general transaction through `VerifyMultiSignature`. */
const ASSET_HUB: PolkadotNetwork = "polkadot:68d56f15f85d3136970ec16946040bc1";

/**
 * The signer of a v5 general transaction on Polkadot Asset Hub under extension version 1, whose extensions are, in order,
 * `UnitTransactionExtension`, `VerifyMultiSignature`, `AuthorizeCall`, `AsPgas`, `AsDotnsGateway`, `RestrictOrigins`,
 * `CheckNonZeroSender`, `CheckSpecVersion`, `CheckTxVersion`, `CheckGenesis`, `CheckMortality`, `CheckNonce` and the
 * rest of extension version 0's (the runtime's metadata v16 at spec 2005003): the length prefix, `0x45` (version 5, a
 * general transaction), the extension version `0x01`, `VerifyMultiSignature`'s variant `Signed` (`0x01`) with its
 * `MultiSignature` and the signer's 32-byte account, `AsPgas` and `AsDotnsGateway` each `None` (`0x00`), and
 * `RestrictOrigins`, a bool; then the era and the compact nonce, as in a signed v4 extrinsic, whatever the item's size.
 * Null for any other item.
 */
function generalOf(xt: Uint8Array): Signed | null {
  const length = compactAt(xt, 0);
  if (length === null) return null;
  const at = length.next;
  if (xt[at] !== 0x45 || xt[at + 1] !== 0x01 || xt[at + 2] !== 0x01) return null;
  const sigStart = at + 3;
  const variant = xt[sigStart];
  const size = variant === 0 || variant === 1 ? 64 : variant === 2 || variant === 3 ? 65 : -1;
  if (size < 0) return null;
  const sigEnd = sigStart + 1 + size;
  const tail = sigEnd + 32;
  if (tail + 3 > xt.length || xt[tail] !== 0x00 || xt[tail + 1] !== 0x00 || (xt[tail + 2] !== 0x00 && xt[tail + 2] !== 0x01)) return null;
  const extensions = tail + 3;
  const era = eraAt(xt, extensions);
  const nonce = era === null ? null : compactAt(xt, era.next);
  if (era === null || nonce === null) return null;
  return { signer: new Uint8Array(xt.subarray(sigEnd, tail)), era: era.era, nonce: nonce.value, sigStart, sigEnd, extensions, afterNonce: nonce.next };
}

/**
 * The signed preamble the search reads of an item on `network`, whatever its size: a signed v4 extrinsic's, or a v5
 * one's (`generalOf`).
 */
function signedItemOf(xt: Uint8Array, network: PolkadotNetwork): Signed | null {
  const length = compactAt(xt, 0);
  if (length === null) return null;
  if (xt[length.next] === 0x45) return network === ASSET_HUB ? generalOf(xt) : null;
  const s = signedOf(xt, false);
  return isRefusal(s) ? null : s;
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
 * The account a signed call runs as, and the wrappers it runs through: from the signer, each `proxy.proxy` (42; 0) runs
 * its call as its `real`, and each `multisig.as_multi_threshold_1` (41; 0) as the multisig account of its
 * `other_signatories` with the sender, threshold 1: BLAKE2b-256 of `modlpy/utilisuba`, the sorted accounts and the
 * threshold, SCALE-encoded (polkadot-sdk at 23b84ba4, `substrate/frame/multisig/src/lib.rs:311-337`, `:645-648`,
 * `:789-808`; Multisig is pallet 41 of Polkadot Asset Hub, polkadot-fellows/runtimes at 30696143,
 * `system-parachains/asset-hubs/asset-hub-polkadot/src/lib.rs:1767`). `start` is where the call begins, `inner` where
 * the call the wrappers lead to begins. Every wrapper is followed, as many as the bytes hold: lcp bounds neither their
 * depth nor the signatories a multisig names, which the runtime decodes whatever their number. A `proxy.proxy` whose
 * `real` is not a `MultiAddress::Id` ends the walk: its lookup fails, and the call it wraps never runs (`addressAt`).
 */
function originOf(xt: Uint8Array, start: number, signer: Uint8Array): { origin: Uint8Array; wrappers: string[]; inner: number } {
  let origin = signer;
  let at = start;
  const wrappers: string[] = [];
  for (;;) {
    const pallet = xt[at];
    const index = xt[at + 1];
    const args = at + 2;
    if (pallet === 42 && index === 0 && xt[args] === 0x00 && args + 34 <= xt.length) {
      const kind = xt[args + 33];
      if (kind !== 0x00 && kind !== 0x01) break;
      origin = xt.subarray(args + 1, args + 33);
      wrappers.push("proxy.proxy");
      at = args + 34 + kind;
    } else if (pallet === 41 && index === 0) {
      const count = compactAt(xt, args);
      if (count === null || count.value > BigInt(xt.length) || count.next + 32 * Number(count.value) > xt.length) break;
      const others: Uint8Array[] = [];
      for (let i = 0; i < Number(count.value); i++) others.push(xt.subarray(count.next + 32 * i, count.next + 32 * (i + 1)));
      const all = [...others, origin].sort(compareBytes);
      origin = blake256(concat(MULTISIG_SEED, compact(BigInt(all.length)), ...all, [1, 0]));
      wrappers.push("multisig.as_multi_threshold_1");
      at = count.next + 32 * Number(count.value);
    } else break;
  }
  return { origin, wrappers, inner: at };
}

const MULTISIG_SEED = new TextEncoder().encode("modlpy/utilisuba");

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length && i < b.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/**
 * The runtimes whose transaction extensions the read decodes, by network: the `specName` and the `specVersion`s their
 * runtime version names. Each of them encodes, after the signature of a signed v4 extrinsic (extension version 0) or,
 * on Polkadot Asset Hub, after `RestrictOrigins` of a version 5 general transaction (extension version 1, `generalOf`),
 * the explicit bytes of its extensions in this order, every other extension of its pipeline encoding none: the era
 * (`CheckMortality`), the compact nonce (`CheckNonce`), `ChargeAssetTxPayment`'s compact tip and `Option<Location>` fee
 * asset, an XCM v5 `Location`, and `CheckMetadataHash`'s mode, a byte 0 or 1; then the call (`callBegins`).
 * - Polkadot Asset Hub, `statemint`: every release of polkadot-fellows/runtimes from v2.0.0 (spec 2000000) to v2.7.1
 *   (spec 2007001), each tag's `system-parachains/asset-hubs/asset-hub-polkadot/src/lib.rs` read: `TxExtension`, then
 *   `TxExtensionV0` and `TxExtensionV1`, whose other extensions (`AuthorizeCall`, `CheckNonZeroSender`,
 *   `CheckSpecVersion`, `CheckTxVersion`, `CheckGenesis`, `CheckWeight`, `PrevalidateAttests`, `pallet_revive`'s
 *   `SetOrigin`, `ChargePGAS` around `ChargeAssetTxPayment`, and `StorageWeightReclaim` around them all) encode no byte
 *   of their own, `pallet_asset_conversion_tx_payment::Config::AssetId` being `Location`, `xcm::latest`'s.
 * - Westend Asset Hub, `westmint`: the specs read in polkadot-sdk's `cumulus/parachains/runtimes/assets/asset-hub-westend/
 *   src/lib.rs` at the tags polkadot-stable2509 (1020001), 2512 (1021001), 2603 (1022002), 2606 (1024001), 2609
 *   (1025002) and 2611 (1026001), and at commits 23b84ba4 (1025004) and 249ed3e8 (1026002), whose `AssetId` is
 *   `xcm::v5::Location`.
 * The encodings are polkadot-sdk's at 23b84ba4: `substrate/frame/system/src/extensions/` (`check_mortality.rs:39`,
 * `check_nonce.rs:52`, the rest `PhantomData`), `substrate/frame/transaction-payment/asset-conversion-tx-payment/src/
 * lib.rs:178-182`, `substrate/frame/metadata-hash-extension/src/lib.rs:56-59`, `:118-123`,
 * `substrate/frame/transaction-payment/pgas-allowance/src/lib.rs:122-129`, `substrate/frame/revive/src/evm/
 * tx_extension.rs:48-53`, `cumulus/pallets/weight-reclaim/src/lib.rs:88` and `polkadot/runtime/common/src/claims/
 * mod.rs:651`. The runtime a block runs is the one its parent's state holds, which the reader names (`runtime`); a
 * block executed by any other runtime has its calls decoded by no layout, since its extensions may encode other bytes.
 */
const KNOWN_RUNTIMES: Readonly<Record<PolkadotNetwork, { readonly specName: string; readonly specVersions: ReadonlySet<number> }>> = deepFreeze({
  "polkadot:68d56f15f85d3136970ec16946040bc1": {
    specName: "statemint",
    specVersions: new Set([
      2_000_000, 2_000_001, 2_000_002, 2_000_003, 2_000_004, 2_000_005, 2_000_006, 2_000_007, 2_001_000, 2_001_001, 2_002_000,
      2_002_001, 2_002_002, 2_003_000, 2_003_001, 2_003_002, 2_004_000, 2_005_000, 2_005_001, 2_005_002, 2_005_003, 2_006_000,
      2_007_000, 2_007_001,
    ]),
  },
  "polkadot:67f9723393ef76214df0118c34bbbd3d": {
    specName: "westmint",
    specVersions: new Set([1_020_001, 1_021_001, 1_022_002, 1_024_001, 1_025_002, 1_025_004, 1_026_001, 1_026_002]),
  },
});

/**
 * Where the call of a signed item begins, under the extensions of a runtime `KNOWN_RUNTIMES` names: after its nonce,
 * `ChargeAssetTxPayment`'s compact tip (a `u128`) and `Option<Location>` fee asset (`locationEnd`), then
 * `CheckMetadataHash`'s mode, `Disabled` (0) or `Enabled` (1). Null where those bytes are not so encoded: the runtime
 * decodes no such extrinsic.
 */
function callBegins(xt: Uint8Array, s: Signed): number | null {
  const tip = compactAt(xt, s.afterNonce);
  if (tip === null || tip.value >= U128_LIMIT) return null;
  let at = tip.next;
  if (xt[at] === 0x01) {
    const end = locationEnd(xt, at + 1);
    if (end === null) return null;
    at = end;
  } else if (xt[at] === 0x00) at += 1;
  else return null;
  return xt[at] === 0x00 || xt[at] === 0x01 ? at + 1 : null;
}

/** A canonical `Compact` at `at` of a value below 2^`bits`, as SCALE decodes one: the index after it, or null. */
function compactBelow(b: Uint8Array, at: number, bits: bigint): number | null {
  const c = compactAt(b, at);
  return c === null || c.value >= 1n << bits ? null : c.next;
}

/** `n` bytes at `at`, where `at` is not null: the index after them, or null where the bytes do not hold them. */
function bytesEnd(b: Uint8Array, at: number | null, n: number): number | null {
  return at === null || at + n > b.length ? null : at + n;
}

/**
 * The XCM v5 `Location` at `at`, as SCALE decodes it (polkadot-sdk at 23b84ba4, `polkadot/xcm/src/v5/location.rs:66-71`,
 * `junctions.rs:48-67`, `junction.rs:50-105`, `:138-163`; `BodyId` and `BodyPart`, `polkadot/xcm/src/v3/junction.rs`,
 * which v4 and v5 use): `parents`, a byte, then `Junctions`, `Here` (0) or `X1` to `X8` (1 to 8) with as many
 * `Junction`s. The index after it, or null where the bytes hold no such `Location`.
 */
function locationEnd(b: Uint8Array, at: number): number | null {
  const count = b[at + 1];
  if (b[at] === undefined || count === undefined || count > 8) return null;
  let next: number | null = at + 2;
  for (let i = 0; i < count && next !== null; i++) next = junctionEnd(b, next);
  return next;
}

/**
 * A `Junction`: `Parachain` (0, `Compact<u32>`), `AccountId32` (1, `Option<NetworkId>` and 32 bytes), `AccountIndex64`
 * (2, `Option<NetworkId>` and `Compact<u64>`), `AccountKey20` (3, `Option<NetworkId>` and 20 bytes), `PalletInstance`
 * (4, a byte), `GeneralIndex` (5, `Compact<u128>`), `GeneralKey` (6, a length byte and 32 bytes), `OnlyChild` (7),
 * `Plurality` (8, `BodyId` and `BodyPart`) and `GlobalConsensus` (9, `NetworkId`).
 */
function junctionEnd(b: Uint8Array, at: number): number | null {
  switch (b[at]) {
    case 0:
      return compactBelow(b, at + 1, 32n);
    case 1:
      return bytesEnd(b, networkOptionEnd(b, at + 1), 32);
    case 2: {
      const n = networkOptionEnd(b, at + 1);
      return n === null ? null : compactBelow(b, n, 64n);
    }
    case 3:
      return bytesEnd(b, networkOptionEnd(b, at + 1), 20);
    case 4:
      return bytesEnd(b, at + 1, 1);
    case 5:
      return compactBelow(b, at + 1, 128n);
    case 6:
      return bytesEnd(b, at + 1, 33);
    case 7:
      return at + 1;
    case 8: {
      const id = bodyIdEnd(b, at + 1);
      return id === null ? null : bodyPartEnd(b, id);
    }
    case 9:
      return networkEnd(b, at + 1);
    default:
      return null;
  }
}

/** An `Option<NetworkId>`: `None` (0) or `Some` (1) and a `NetworkId`. */
function networkOptionEnd(b: Uint8Array, at: number): number | null {
  return b[at] === 0 ? at + 1 : b[at] === 1 ? networkEnd(b, at + 1) : null;
}

/**
 * A v5 `NetworkId`: `ByGenesis` (0, 32 bytes), `ByFork` (1, a `u64` and 32 bytes), `Polkadot` (2), `Kusama` (3),
 * `Ethereum` (7, `Compact<u64>`), `BitcoinCore` (8), `BitcoinCash` (9) and `PolkadotBulletin` (10); v5 has no variant
 * 4, 5 or 6.
 */
function networkEnd(b: Uint8Array, at: number): number | null {
  switch (b[at]) {
    case 0:
      return bytesEnd(b, at + 1, 32);
    case 1:
      return bytesEnd(b, at + 1, 40);
    case 2:
    case 3:
    case 8:
    case 9:
    case 10:
      return at + 1;
    case 7:
      return compactBelow(b, at + 1, 64n);
    default:
      return null;
  }
}

/**
 * A `BodyId`: `Unit` (0), `Moniker` (1, 4 bytes), `Index` (2, `Compact<u32>`), `Executive` to `Treasury` (3 to 9).
 */
function bodyIdEnd(b: Uint8Array, at: number): number | null {
  const v = b[at];
  if (v === 1) return bytesEnd(b, at + 1, 4);
  if (v === 2) return compactBelow(b, at + 1, 32n);
  return v !== undefined && v <= 9 ? at + 1 : null;
}

/**
 * A `BodyPart`: `Voice` (0), `Members` (1, `Compact<u32>`), and `Fraction`, `AtLeastProportion` and
 * `MoreThanProportion` (2 to 4, each two `Compact<u32>`).
 */
function bodyPartEnd(b: Uint8Array, at: number): number | null {
  const v = b[at];
  if (v === 0) return at + 1;
  if (v === 1) return compactBelow(b, at + 1, 32n);
  if (v === 2 || v === 3 || v === 4) {
    const nom = compactBelow(b, at + 1, 32n);
    return nom === null ? null : compactBelow(b, nom, 32n);
  }
  return null;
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
 * What the search reads of an item on `network`: `bare`, an unsigned or v5 bare item; `signed`, a signed v4 extrinsic
 * with its signer where its address is a 32-byte account, or on Polkadot Asset Hub a v5 general transaction its
 * `VerifyMultiSignature` signs (`generalOf`), with its era and its nonce; `undecoded`, any other, which could be the
 * signer's. Its preamble, its signer, era and nonce, is read whatever its size, its first bytes holding it.
 */
type Item =
  | { kind: "bare" }
  | { kind: "signed"; signer: Uint8Array | null; era: PolkadotEra | null; nonce: bigint | null }
  | { kind: "undecoded" };

function itemOf(xt: Uint8Array, network: PolkadotNetwork): Item {
  const length = compactAt(xt, 0);
  if (length === null || length.value !== BigInt(xt.length - length.next)) return { kind: "undecoded" };
  const version = xt[length.next];
  if (version === 0x04 || version === 0x05) return { kind: "bare" };
  if (version === 0x45) {
    if (network !== ASSET_HUB) return { kind: "undecoded" };
    const general = generalOf(xt);
    return general === null ? { kind: "undecoded" } : { kind: "signed", signer: general.signer, era: general.era, nonce: general.nonce };
  }
  if (version !== 0x84) return { kind: "undecoded" };
  const signed = signedOf(xt, false);
  if (!isRefusal(signed)) return { kind: "signed", signer: signed.signer, era: signed.era, nonce: signed.nonce };
  const address = xt[length.next + 1];
  // An address that is not a 32-byte account (an index, raw bytes, a 20-byte address) is not the signer's `Id`.
  return address === 0x00 || address === 0x03 ? { kind: "undecoded" } : { kind: "signed", signer: null, era: null, nonce: null };
}

/** The signed body of a signed item on `network` (`signedItemOf`), its signature apart, or null. */
function bodyOf(xt: Uint8Array, network: PolkadotNetwork): Uint8Array | null {
  const s = signedItemOf(xt, network);
  return s === null ? null : concat(xt.subarray(compactAt(xt, 0)!.next, s.sigStart), xt.subarray(s.sigEnd));
}

/** The last block that can include an extrinsic of `era` that the chain validated at `head`, as the settler takes it. */
function lastBlock(era: { period: number; phase: number }, head: bigint): bigint {
  const period = BigInt(era.period);
  const phase = BigInt(era.phase);
  const birth = ((head > phase ? head : phase) - phase) / period * period + phase;
  const death = birth + period;
  const capped = birth + BigInt(POLKADOT_BOUNDS.blockHashCount) + 1n;
  return death - 1n < capped ? death - 1n : capped;
}

type Found = { seen: Seen<bigint, PolkadotMark>; raw: Uint8Array };

/** A read that established nothing, or one that stopped where the search can resume. */
class Stop {
  constructor(readonly reason: UnreadableReason) {}
}

/**
 * Answers the read of the act the query asks about as the profile `read-status` gives it, by the pairing's profile, rule
 * 8: the payment is read by the signer's account nonce, never by the extrinsic's hash. The read takes the finalized
 * height, the latest head, and the account's nonce at each; then reads the timepoint a settler named, the hint, and the
 * instrument's extrinsic an earlier call's search found (the search position's `instrument`), the one item a search
 * position carries that the read reads again; then searches every block after the position the caller gave up to the
 * latest head, at most `POLKADOT_BOUNDS.searchBlocks` blocks a call, each kept as it is read, decoding each item's
 * preamble, a signed v4 extrinsic's or, on Polkadot Asset Hub, that of a v5 general transaction `VerifyMultiSignature`
 * signs, whatever its size: the signer's extrinsic at the signed nonce is the instrument's, and every extrinsic whose
 * bytes hold the remark of H is read for the search for H. An item whose preamble the read does not decode, which could
 * be the signer's, is named among the items the search could not decode, and the search reads on past it, its position
 * carrying it (read-status rule 19). An extrinsic meets the profile's success where it dispatched (`success`) with
 * `Remarked` for the remark, and it is the payer's act where the payer signed it or a `Remarked` for the remark names
 * the payer as its sender, whoever signed it; on the act `payment` it names the payee's account where a transfer it
 * made reaches `payTo`'s 32-byte account, a transfer of zero being read from its call. The call begins where the
 * transaction extensions of the runtime that executed its block end, read by `reader.runtime` and decoded as each
 * runtime `KNOWN_RUNTIMES` names encodes them, and ends where the extrinsic ends; a destination other than
 * `MultiAddress::Id` names no account, the runtimes resolving no other. An act of the payer's whose call it does not
 * decode, under a runtime it does not know or holding a call it does not read, and whose events name no transfer to the
 * payee, is named among the items the search could not decode. The search, read whole, proves no
 * absence (the profile's rule 8): an act of the payer can land through an XCM alias with no extrinsic whose bytes hold
 * the remark, so where the read would answer a `failed` but `before-position` it answers `pending`,
 * `absence-unproven`. The era's last block is proven only by the chain's validation of the presented extrinsic
 * answering valid, at the head it names (the search position's `validated`), and the lapse is the finalized height past
 * it with the account nonce not past the signed one. A ref, a reader or a query that is not one is unreadable
 * `unparseable`, with nothing read; a reader for another network `chain-mismatch`; a read that rejects `transport`, and
 * an answer out of the endpoint's documented shape `unparseable`. A lookup before the search, of the hint or of the
 * position's `instrument`, that fails so ends the read at the position the call began from, the search not made: it is
 * unreadable by its reason unless what was read answers the act found, `settled` or `below-mark`, or `failed`,
 * `before-position`; so does a read of the position's `instrument` that does not locate it, an extrinsic the search
 * found at or below the finalized height, which the endpoint shows it does not hold, `history-gap`, and so does a
 * position past the block after the latest head the endpoint serves, `history-gap`. A hint the endpoint does not
 * locate is passed over, and one that names the position's `instrument` is read as that. In the search, a read that
 * ends it, one the endpoint rejects, one out of its documented shape, or a block, or the record of an item of a block
 * it served, or the runtime of such a block, that the endpoint answers it does not hold, `history-gap`, and so a
 * record of an item of a block at or below the finalized height that is of another item, or that the finalized chain
 * at its height does not hold, the block being one the chain never gives up, keeps what was read and holds the search
 * at that block, which the next call reads again, and, where the block is at or below the finalized height, at the
 * items of it read before that read, which the next call passes over; it is unreadable by its reason only where that
 * is not past the position the search started from and what was read answers neither the act found, `settled` or
 * `below-mark`, nor `failed`, `before-position`. A record of another item above the finalized height, as a
 * reorganisation of the head between the read of the block and that of the record answers, holds the search at that
 * item with no reason, the search not read whole, and the search reads on: the position, never above the finalized
 * height's next, has a later call read the block again, and once the finalized height reaches it, a record of another
 * item there ends the search, `history-gap`.
 */
export async function polkadotStatus(ref: PolkadotLanded, reader: PolkadotReader, query: PolkadotQuery): Promise<PolkadotStatus> {
  if (!isQuery(query, MARKS, (p) => typeof p === "bigint")) return UNPARSEABLE;
  const facts = await readPolkadot(ref, reader, query).catch((e: unknown) => {
    if (e instanceof Stop) return e;
    throw e;
  });
  if (facts instanceof Stop) return { state: "unreadable", reason: facts.reason, foreign: [] };
  return decide(facts, query, LEDGER);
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
  if (query.search !== undefined && !isCursor(query.search)) throw new Stop("unparseable");
  if (reader.network !== ref.network) throw new Stop("chain-mismatch");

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
  const bound = ref.era === "immortal" || validated === undefined ? undefined : lastBlock(ref.era, validated);
  const others = (query.others ?? []).flatMap((o) =>
    "ref" in o && isObject(o.ref) && typeof o.ref.signer === "string" && typeof o.ref.nonce === "string" ? [o.ref] : [],
  );

  const found = new Map<string, Found>();
  const presentedBody = bodyOf(fromHex(ref.extrinsic), ref.network);
  /** Whether each block, by its hash, was executed by a runtime whose extensions the read decodes, read once a call. */
  const runtimes = new Map<string, boolean>();
  /**
   * Whether the runtime that executed the block with hash `block` is one `KNOWN_RUNTIMES` names for the network. A
   * block the endpoint answers it does not hold, `history-gap`; an answer out of its shape, `unparseable`.
   */
  const knownRuntime = async (block: Hex): Promise<boolean> => {
    const key = block.toLowerCase();
    const cached = runtimes.get(key);
    if (cached !== undefined) return cached;
    const v: unknown = await call(() => reader.runtime(block));
    if (v === null) throw new Stop("history-gap");
    if (!isObject(v) || typeof v["specName"] !== "string" || !Number.isSafeInteger(v["specVersion"])) throw new Stop("unparseable");
    const known = KNOWN_RUNTIMES[ref.network];
    const is = v["specName"] === known.specName && known.specVersions.has(v["specVersion"] as number);
    runtimes.set(key, is);
    return is;
  };
  /**
   * Classifies the item at `index` of a block, read whole, where it is the instrument's or holds the remark: `absent`
   * where the endpoint answers it holds no record of the item, and `again` where its record is not of that item, or
   * where, the finalized chain holding the record's height, the block there neither is the record's nor holds the item
   * at that index (`finalRecord`). The caller reads `again` by where the block stands: the search, by the finalized
   * height (`searchBlock`); a lookup by a timepoint, as not located (`readAt`).
   */
  const classify = async (block: Hex | bigint, index: number, xt: Uint8Array): Promise<"ok" | "undecoded" | "again" | "absent"> => {
    const item = itemOf(xt, ref.network);
    if (item.kind === "undecoded") return "undecoded";
    const itemSigner = item.kind === "signed" ? item.signer : null;
    const mine = itemSigner !== null && equalBytes(itemSigner, signer);
    const instrument = mine && item.kind === "signed" && item.nonce === signedNonce;
    const carries = holds(xt, remark);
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
    // The signed call, decoded where the extensions of the runtime that executed its block end, whatever its size: the
    // call, which ends where the extrinsic does, and the account it runs as. Under a runtime whose extensions the read
    // does not know, the call is not decoded.
    const signedItem = item.kind === "signed" ? signedItemOf(xt, ref.network) : null;
    const start = signedItem === null || !(await knownRuntime(x.at.hash)) ? null : callBegins(xt, signedItem);
    const decoded = start === null ? null : callAt(xt, start);
    const tree = decoded === null || decoded.next !== xt.length ? null : decoded;
    const runs = itemSigner !== null && tree !== null ? originOf(xt, start!, itemSigner) : null;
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
    const given = item.kind === "signed" && signerHex !== undefined && others.some((o) => o.signer === signerHex && o.nonce === String(item.nonce));
    // The payment presented: the extrinsic compared with the presented one by its signed body, its signer among it and
    // its signature apart, the members the payer signed that its bytes hold.
    const body = bodyOf(xt, ref.network);
    const presented = body === null || presentedBody === null ? "unshown" : equalBytes(body, presentedBody) ? "yes" : "no";
    const seen: Seen<bigint, PolkadotMark> = {
      transaction,
      position: x.at.height,
      mark: at.finality,
      // It succeeded where it dispatched and, holding R, with `Remarked` for it: a failure that took the remark with it
      // is a failed result.
      result: (carries ? succeeded : x.success) ? "succeeded" : "failed",
      consumed: instrument,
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
    found.set(transaction, { seen, raw: xt });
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

  // A position past the block after the head the endpoint serves names blocks it does not hold: the endpoint is behind
  // what the read asks, which ends the read at the position the call began from, the search not made (read-status
  // rule 19).
  const from = query.search?.next ?? (query.after === undefined ? undefined : query.after + 1n);
  if (looked === undefined && from !== undefined && from > head + 1n) looked = "history-gap";
  const start = looked !== undefined ? undefined : from;
  // The items of block `start` an earlier call read, which this call passes over where that block is at or below
  // finalized, the only blocks a position names items of.
  const startSkip = query.search?.skip ?? 0;
  let whole = start !== undefined;
  /** The earliest position the search is held at: a block, and the items of it read before. */
  let held: { block: bigint; read: number } | undefined;
  let next = start;
  /** The reason of a read that ended the search. */
  let stop: UnreadableReason | undefined;
  if (start !== undefined) {
    /**
     * Reads block `n` for the search, each item it holds from its item `first`. A read that ends the search gives its
     * `Stop` and the items of the block read before it: one the endpoint rejects (`call`), one out of its documented
     * shape, and a block, or the record of an item of a block it served, that the endpoint answers it does not hold,
     * `history-gap`, at or below finalized and above it alike: a node behind the head answers so. A record of another
     * item (`again`) at or below the finalized height the call read before the search, where the block read by its
     * height is the one the chain never gives up, shows the same, `history-gap`: the endpoint does not hold the record
     * of the item it listed there. Above that height, where the head can reorganise between the read of the block and
     * that of the record, it holds the search at the item, the search not read whole, and the search reads on: the
     * position, never above the finalized height's next, has a later call read the block again, and once the finalized
     * height reaches it, a record of another item there ends the search.
     */
    const searchBlock = async (n: bigint, first: number): Promise<true | { stop: Stop; read: number }> => {
      let read = first;
      try {
        const list = await call(() => reader.rawExtrinsics(n));
        if (list === null) throw new Stop("history-gap");
        if (!Array.isArray(list)) throw new Stop("unparseable");
        // A position past the block's items is none it gives: the block is read whole.
        if (read > list.length) read = 0;
        for (; read < list.length; read++) {
          const i = read;
          const raw: unknown = list[i];
          if (typeof raw !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(raw)) throw new Stop("unparseable");
          const got = await classify(n, i, fromHex(raw.toLowerCase()));
          if (got === "absent") throw new Stop("history-gap");
          if (got === "undecoded") {
            // The block's hash names the item: the block read by height is the one the endpoint holds at it now.
            const record = await call(() => reader.extrinsic(n, i));
            const named = isExtrinsic(record) ? `${record.at.hash.toLowerCase()}-${i}` : `${n}-${i}`;
            undecoded.push({ transaction: named });
          } else if (got === "again") {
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
  const seen = [...found.values()].map((f) => f.seen).sort((a, b) => bigintOrder(a.position!, b.position!) || a.transaction.localeCompare(b.transaction));
  // The instrument's extrinsic the search has passed, found at or below finalized, which the next call reads again. One
  // an earlier call found that this call's read did not locate ended the read above, the position given standing.
  const instrument = seen.find((s) => s.consumed && s.position! <= finalized)?.transaction;
  // The position at block `n` with its items `read` read: the items only where the block is at or below finalized.
  const cursorAt = (n: bigint, read: number): PolkadotCursor => ({
    next: n < finalized + 1n ? n : finalized + 1n,
    ...(read > 0 && n <= finalized ? { skip: read } : {}),
    ...(instrument === undefined ? {} : { instrument }),
    ...(validated === undefined ? {} : { validated }),
  });
  const resume = held ?? (next === undefined ? undefined : { block: next, read: next === start ? startSkip : 0 });
  // The position is given while the search has range left, and wherever it keeps the head the validation proved.
  const at =
    resume === undefined || (whole && validated === undefined) ? undefined : cursorAt(resume.block, resume.read);
  // A read that ended the search where the position it holds is not past the one it started from: the next call would
  // read only what this one read, so the read's reason is given, and a fault no call can pass surfaces as one.
  const past = (c: PolkadotCursor): boolean => c.next > start! || (c.next === start && (c.skip ?? 0) > startSkip);
  const ended = stop !== undefined && start !== undefined && (at === undefined || !past(at)) ? stop : undefined;
  // The era's end is compared with finalized alone: ended at the head and not at finalized, the extrinsic can still
  // land in a block the finalized chain takes.
  const value = {
    consumed: nonceFinal > signedNonce,
    lapsed: bound !== undefined && finalized > bound,
    mark: "finalized" as const,
    head: { consumed: nonceHead > signedNonce },
  };
  // A lookup that failed leaves the search at the position the call began from, as the caller gave it.
  const search =
    looked !== undefined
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
    history: query.after !== undefined,
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(why === undefined ? {} : { ended: why }),
  };
}

/**
 * A signed call, decoded from its bytes: `assets.transfer` and `transfer_keep_alive` (pallet 50, calls 8 and 9) and
 * `balances.transfer_allow_death` and `transfer_keep_alive` (10; 0 and 3), each to a `MultiAddress` (`addressAt`), `dest`
 * the account it names or null where it names none; `system.remark` and `remark_with_event` (0; 0 and 7), which transfer
 * nothing; and, holding these, `utility.batch`, `batch_all` and `force_batch` (40; 0, 2 and 4), `proxy.proxy` (42; 0)
 * over a `MultiAddress`, `real` null where it names no account, and `multisig.as_multi_threshold_1` (41; 0). Pallet and
 * call indices are those of every runtime `KNOWN_RUNTIMES` names (each one's `construct_runtime`; polkadot-sdk at
 * 23b84ba4, each pallet's `call_index`).
 */
type Call =
  | { kind: "batch" | "batch_all" | "force_batch"; calls: Call[] }
  | { kind: "proxy"; real: Uint8Array | null; call: Call }
  | { kind: "multisig"; others: Uint8Array[]; call: Call }
  | { kind: "transfer"; assetId: bigint | undefined; dest: Uint8Array | null; amount: bigint }
  | { kind: "remark" };

const BATCH_KINDS = { 0: "batch", 2: "batch_all", 4: "force_batch" } as const;

/**
 * `MAX_EXTRINSIC_DEPTH`, 256: the depth to which a runtime decodes an extrinsic it applies or validates (polkadot-sdk at
 * 23b84ba4, `substrate/frame/support/src/lib.rs:39`, `substrate/frame/executive/src/lib.rs:873-877`, `:972-976`), each
 * batch's `Vec` of calls and each `Box` of a wrapper's call one level deeper (parity-scale-codec's `Vec` and `Box`
 * decodes each descend one level). No extrinsic in a block nests its calls deeper.
 */
const CALL_DEPTH = 256;

/**
 * The `MultiAddress<AccountId, ()>` at `i`, as SCALE decodes it (polkadot-sdk at 23b84ba4,
 * `substrate/primitives/runtime/src/multiaddress.rs:28-39`): `Id` (0) and its 32 bytes, the account it names; `Index`
 * (1), whose `Compact<()>` is no byte; `Raw` (2), a `Vec<u8>`; `Address32` (3), 32 bytes; and `Address20` (4), 20
 * bytes. Each runtime `KNOWN_RUNTIMES` names resolves an address by `AccountIdLookup<AccountId, ()>`, which resolves `Id`
 * alone (`substrate/primitives/runtime/src/traits/mod.rs:289-307`), so every other variant names no account, `account`
 * null, and a call that looks it up fails, `CannotLookup`: the indices pallet those runtimes hold (pallet 43) is no part
 * of the lookup, and `Index` carries no index to read it by. The index after the address, or null.
 */
function addressAt(b: Uint8Array, i: number): { account: Uint8Array | null; next: number } | null {
  switch (b[i]) {
    case 0x00:
      return i + 33 <= b.length ? { account: b.subarray(i + 1, i + 33), next: i + 33 } : null;
    case 0x01:
      return { account: null, next: i + 1 };
    case 0x02: {
      const length = compactAt(b, i + 1);
      return length === null || length.value > BigInt(b.length - length.next) ? null : { account: null, next: length.next + Number(length.value) };
    }
    case 0x03:
      return i + 33 <= b.length ? { account: null, next: i + 33 } : null;
    case 0x04:
      return i + 21 <= b.length ? { account: null, next: i + 21 } : null;
    default:
      return null;
  }
}

/**
 * The call whose bytes begin at `at`, at `depth` levels of batches and wrappers, and where they end; null where the
 * bytes at `at` are no such call. Its calls are decoded as many as its bytes hold them, and as deep as the runtime
 * decodes them, `CALL_DEPTH`: lcp bounds neither a batch's calls nor a multisig's signatories, as the runtime decodes a
 * call whatever their number (pallet_utility, pallet_proxy and pallet_multisig bound them only when they dispatch it,
 * and a dispatch that fails is read from its events). Each call takes at least two bytes, so the work is linear in the
 * bytes decoded.
 */
function callAt(b: Uint8Array, at: number, depth = 0): { call: Call; next: number } | null {
  const pallet = b[at];
  const index = b[at + 1];
  if (pallet === undefined || index === undefined) return null;
  const args = at + 2;
  if (pallet === 40 && (index === 0 || index === 2 || index === 4)) {
    const count = compactAt(b, args);
    if (count === null || count.value > BigInt(b.length - count.next) / 2n || depth >= CALL_DEPTH) return null;
    const calls: Call[] = [];
    let next = count.next;
    for (let i = 0n; i < count.value; i++) {
      const inner = callAt(b, next, depth + 1);
      if (inner === null) return null;
      calls.push(inner.call);
      next = inner.next;
    }
    return { call: { kind: BATCH_KINDS[index], calls }, next };
  }
  if (pallet === 42 && index === 0) {
    const real = addressAt(b, args);
    if (real === null || depth >= CALL_DEPTH) return null;
    // `force_proxy_type: Option<ProxyType>`, a `ProxyType` being one byte.
    const kind = b[real.next];
    if (kind !== 0x00 && kind !== 0x01) return null;
    const inner = callAt(b, real.next + 1 + kind, depth + 1);
    return inner === null ? null : { call: { kind: "proxy", real: real.account, call: inner.call }, next: inner.next };
  }
  if (pallet === 41 && index === 0) {
    const count = compactAt(b, args);
    if (count === null || count.value > BigInt(b.length) || count.next + 32 * Number(count.value) > b.length) return null;
    if (depth >= CALL_DEPTH) return null;
    const others: Uint8Array[] = [];
    for (let i = 0; i < Number(count.value); i++) others.push(b.subarray(count.next + 32 * i, count.next + 32 * (i + 1)));
    const inner = callAt(b, count.next + 32 * Number(count.value), depth + 1);
    return inner === null ? null : { call: { kind: "multisig", others, call: inner.call }, next: inner.next };
  }
  if (pallet === 50 && (index === 8 || index === 9)) {
    const asset = compactAt(b, args);
    if (asset === null || asset.value >= U32_LIMIT) return null;
    const dest = addressAt(b, asset.next);
    const amount = dest === null ? null : compactAt(b, dest.next);
    return dest === null || amount === null || amount.value >= U128_LIMIT
      ? null
      : { call: { kind: "transfer", assetId: asset.value, dest: dest.account, amount: amount.value }, next: amount.next };
  }
  if (pallet === 10 && (index === 0 || index === 3)) {
    const dest = addressAt(b, args);
    const amount = dest === null ? null : compactAt(b, dest.next);
    return dest === null || amount === null || amount.value >= U128_LIMIT
      ? null
      : { call: { kind: "transfer", assetId: undefined, dest: dest.account, amount: amount.value }, next: amount.next };
  }
  if (pallet === 0 && (index === 0 || index === 7)) {
    const length = compactAt(b, args);
    if (length === null || length.value > BigInt(b.length - length.next)) return null;
    return { call: { kind: "remark" }, next: length.next + Number(length.value) };
  }
  return null;
}

/** The accounts a call transfers to, in its order: a transfer to an address that names no account names none. */
function transfersOf(c: Call): Uint8Array[] {
  if (c.kind === "transfer") return c.dest === null ? [] : [c.dest];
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
      if (c.amount === 0n && c.assetId !== undefined && c.dest !== null && equalBytes(origin, payer)) zeros.set(place, { assetId: c.assetId, dest: c.dest, place });
    } else if (c.kind === "multisig") {
      const all = [...c.others, origin].sort(compareBytes);
      collect(c.call, [...path, 0], blake256(concat(MULTISIG_SEED, compact(BigInt(all.length)), ...all, [1, 0])));
    } else if (c.kind === "proxy") {
      // A `real` that names no account fails its lookup: the call it wraps never runs.
      if (c.real !== null) collect(c.call, [...path, 0], c.real);
    }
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
      // A destination that names no account fails its lookup, `CannotLookup`: such a transfer never runs.
      const place = zeroCallPlace(path);
      if (c.dest !== null) out.push({ ok: true, at, ran: zeros.has(place) ? new Set([place]) : NONE_RAN });
    } else if (c.kind === "proxy" && c.real === null) {
      // A `real` that names no account fails its lookup before the call it wraps is dispatched, with no event.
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

/** The profile call an extrinsic ends with, starting at or after `from`: the longest such suffix, or null. */
function endingProfileCall(xt: Uint8Array, from: number): ProfileCall | null {
  for (let start = Math.max(from, xt.length - MAX_CALL); start < xt.length; start++) {
    const call = decodeProfileCall(xt.subarray(start));
    if (!isRefusal(call)) return call;
  }
  return null;
}

/**
 * The hash from the landed extrinsic alone, for anyone holding its timepoint. It reads the block's raw extrinsics, then
 * the chain's record of the extrinsic at the index, and ties the two before anything else: the raw bytes' BLAKE2b-256
 * must be the record's hash. A block or a record the reader does not have is `polkadot/not-found`, and a block whose
 * extrinsics hold no entry at the index is `polkadot/not-located`. Extrinsics that are not an array, an entry that is
 * not a hex string, a record that is not an extrinsic's, or raw bytes whose hash is not the record's are
 * `polkadot/unreadable`. The bytes so tied must end with the profile call, after the signature, whose remark is the
 * hash's LCP string with lowercase hex. The record read is then chosen as `polkadotStatus` chooses it, and a named
 * block that the finalized chain does not hold, with no copy of the extrinsic at that index of the canonical block at
 * its height, is `polkadot/not-located`. That record must show the extrinsic dispatched with the `Remarked` event for
 * the remark, whatever it moved: one that does not is `polkadot/no-remark` once the finalized chain holds its block, and
 * `polkadot/not-final` while the block is above the finalized height, since that block can be replaced. The input's `tx` is the timepoint, and its `option` the option
 * the payment answers, an object, of which the read needs no member. An input whose `tx` is not a
 * `<block hash>-<index>` timepoint, or whose option is not an object, is `polkadot/wrong-reader`, with nothing read. At
 * most four calls.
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
  if (typeof raw !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(raw)) return refusal("polkadot/unreadable");
  const x = await readSafely(() => reader.extrinsic(block, index));
  if ("unreadable" in x) return refusal("polkadot/unreadable");
  if (x.ok === null) return refusal("polkadot/not-found");
  if (!isExtrinsic(x.ok)) return refusal("polkadot/unreadable");
  const xt = fromHex(raw);
  const xtHash = extrinsicHash(xt);
  if (!hashEquals(x.ok.hash, xtHash)) return refusal("polkadot/unreadable");
  const split = splitSigned(xt);
  if (isRefusal(split)) return split;
  const call = endingProfileCall(xt, split.end);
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
    choice: { required: PaymentRequired; accepted: PaymentRequirements };
    unsigned: PolkadotUnsigned;
    landed: { h: AtrHash; transaction?: string };
    network: PolkadotNetwork;
    query: PolkadotQuery;
    answer: PolkadotStatus;
  }
>;
