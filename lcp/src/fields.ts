/** Shape checks for JSON objects, EVM and hash values, shared by the entry points. */
import { keccak_256 } from "@noble/hashes/sha3.js";
import { canonicalJson, fromRawBytes, MAX_JSON_DEPTH, toRawBytes, type AtrHash } from "./internal/core.js";
import { refusal, type Refusal } from "./refusal.js";

const ascii = new TextEncoder();

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const NETWORK = /^eip155:([1-9][0-9]{0,15})$/;
const DECIMAL = /^[0-9]{1,78}$/;
export const UINT256_LIMIT = 1n << 256n;

/** The decimal chain id of an `eip155:<decimal>` network, or undefined. */
export function chainIdOf(network: unknown): number | undefined {
  const m = typeof network === "string" ? NETWORK.exec(network) : null;
  if (m === null) return undefined;
  const id = Number(m[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

/** A string of decimal digits below 2^256 as a bigint, or undefined. */
export function uint256Of(value: unknown): bigint | undefined {
  if (typeof value !== "string" || !DECIMAL.test(value)) return undefined;
  const v = BigInt(value);
  return v < UINT256_LIMIT ? v : undefined;
}

export function isUint256(v: unknown): v is bigint {
  return typeof v === "bigint" && v >= 0n && v < UINT256_LIMIT;
}

/**
 * An EVM address as a party writes one: `0x` and 40 hex digits, all in lower case, all in upper case, or mixed in the
 * address's EIP-55 checksummed spelling. EIP-55 reads mixed case as a checksum and gives a spelling in one case none, so
 * a mixed-case spelling that is not the checksum is no address: it is the mark of a corrupted or mistyped address, and
 * paying the 20 bytes it spells can pay a stranger. ethers 6.16.0 refuses it ("bad address checksum",
 * `src.ts/address/address.ts:123-132`), and so does viem 2.58.10's `isAddress` in its default, strict form
 * (`utils/address/isAddress.ts`). Stock clients differ by path. mppx 0.22.10's Tempo clients refuse it before they
 * sign: a charge's `currency`, `recipient` and split recipients (`dist/tempo/client/Charge.js:267-272`), a session's
 * payee, token and operator (`dist/tempo/session/client/ChannelOps.js:245-249`), and a subscription's `currency`,
 * `recipient` and access key (`dist/tempo/subscription/KeyAuthorization.js:310-314`); so does its EVM charge client
 * for the `currency` it signs under (`dist/evm/client/Charge.js:53`). Its EVM charge client re-checksums the
 * `recipient`, and its x402 `exact` client an option's `payTo` and `asset`, with viem's `getAddress`, which ignores the
 * input's casing, and pays (`dist/evm/client/Charge.js:58`, `:66`; `dist/x402/client/Exact.js:49`, `:58`), as
 * `@x402/evm` 2.31.0's `exact` and `upto` clients do (`dist/esm/chunk-374U7QOG.mjs:31`, `:59`;
 * `chunk-QKR4OFMY.mjs:414`, `:421`; `chunk-3EVS7UJG.mjs:39`, `:46`); its `batch-settlement` and `auth-capture` clients
 * refuse `payTo` and `asset` (`chunk-7DJ4WEQ5.mjs:194-196`; `chunk-BBPWOJXX.mjs:162-163`). Every address lcp takes from
 * a challenge, an option, a payment presented, a reference or a build input is held to it, on every EVM pairing, x402's
 * among them, and a refusal for a failed checksum has a code of its own (`checksumRefusal`).
 */
export function isAddress(s: unknown): s is `0x${string}` {
  if (typeof s !== "string" || !ADDRESS.test(s)) return false;
  const digits = s.slice(2);
  if (!/[a-f]/.test(digits) || !/[A-F]/.test(digits)) return true;
  return eip55(digits.toLowerCase()) === digits;
}

/**
 * The refusal a failed EIP-55 checksum earns, `eip155/address-checksum`, of a check that holds `values` to `isAddress`
 * in the order given and stops at the first that fails: where that one is `0x` and 40 hex digits whose letters mix
 * cases and are not the address's checksum. Undefined where it is malformed some other way, which keeps the check's own
 * code, or where every value is an address, so that what the check reads after them fails it.
 */
export function checksumRefusal(...values: readonly unknown[]): Refusal | undefined {
  return isHexAddress(values.find((v) => !isAddress(v))) ? refusal("eip155/address-checksum") : undefined;
}

/**
 * `0x` and 40 hex digits in any case: an address as a node answers it, which lcp compares as 20 bytes. A node writes no
 * checksum (go-ethereum's JSON form of an address is lower case), so its answer is not held to one.
 */
export function isHexAddress(s: unknown): s is `0x${string}` {
  return typeof s === "string" && ADDRESS.test(s);
}

/**
 * EIP-55's spelling of 40 lower-case hex digits: each letter in upper case where its nibble of keccak-256 of the
 * digits' ASCII is 8 or more (ethers 6.16.0 `getChecksumAddress`, `src.ts/address/address.ts:8-33`).
 */
export function eip55(lower: string): string {
  const digest = keccak_256(ascii.encode(lower));
  let out = "";
  for (let i = 0; i < lower.length; i++) {
    const c = lower[i]!;
    const nibble = (digest[i >> 1]! >> (i % 2 === 0 ? 4 : 0)) & 15;
    out += c >= "a" && nibble >= 8 ? c.toUpperCase() : c;
  }
  return out;
}

/** The lowercase form of a 32-byte hash written as `0x` and 64 hex digits in either case, or null. */
export function normalHash(h: unknown): AtrHash | null {
  if (typeof h !== "string" || !HASH.test(h)) return null;
  return fromRawBytes(toRawBytes(h as AtrHash));
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Reads a reader's not-found answer, `{ notFound: true, [key]: point }`, where the point is how far the answering
 * source had read: undefined when `v` is not a not-found answer, else its point, or null when it names none.
 */
export function notFoundPoint(v: unknown, key: string): bigint | null | undefined {
  if (!isObject(v) || v["notFound"] !== true) return undefined;
  const point = v[key];
  return typeof point === "bigint" ? point : null;
}

/** Freezes `v` and everything reachable from it. */
export function deepFreeze<T>(v: T): T {
  if (typeof v === "object" && v !== null) {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
}

/** True when `a` and `b` are both JSON values with the same RFC 8785 form. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return false;
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return typeof x === "string" && x === y;
}

const utf8 = new TextEncoder();

/**
 * The UTF-8 length of `v` written by `JSON.stringify`, or undefined when `v` cannot be written. A value in which
 * objects and arrays nest more than 64 levels measures `Infinity`, over every size limit: the walk stops at the 65th
 * level, so the answer is the same on every host, whatever its stack.
 */
export function jsonBytes(v: unknown): number | undefined {
  const levels = new WeakMap<object, number>();
  let deep = false;
  try {
    const s = JSON.stringify(v, function (this: object, _key: string, value: unknown): unknown {
      if (typeof value !== "object" || value === null) return value;
      const level = (levels.get(this) ?? 0) + 1;
      if (level > MAX_JSON_DEPTH) {
        deep = true;
        throw new RangeError("nested too deep");
      }
      levels.set(value, level);
      return value;
    });
    return typeof s === "string" ? utf8.encode(s).length : undefined;
  } catch {
    return deep ? Number.POSITIVE_INFINITY : undefined;
  }
}
