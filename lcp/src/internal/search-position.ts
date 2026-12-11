/**
 * What binds a search position to the payment it was made for (read-status rule 19), for every pairing whose search
 * position a later call is given back: a digest over what the read is for, the payment's keys with its position at
 * issue among them, and over the position's own members, so that a position of another payment's search, or one a
 * writer edited, is none of this read's and is `unparseable`. The digests are no secret: the position is the read's
 * own state, which its caller keeps, and one a writer edits and digests again is read as given.
 *
 * Each family binds its own keys, in one of three forms:
 * - one `check` over the keys and the members (`checkOf`, `sealed`), sealed after `decide` writes `undecoded`: the XRP
 *   Ledger and Stacks; and Starknet, whose `check` leaves `undecoded` out, since no `failed` there rests on it;
 * - `for`, the digest of the keys, and `check`, the digest of the members with `for` among them (`digestOf`):
 *   Algorand, Hedera and Solana;
 * - on EVM chains and Tempo, the digest of the search a walk reads (`searchDigest`: the network, the log filters and
 *   the values the search is bound to), which the walk's position carries with its end (`proofDigest`, `isOfSearch`).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { hexOf, uintWord, type Hex } from "../evm-abi.js";
import { isObject } from "../fields.js";
import type { EvmProof, WalkFilter } from "./evm-block-walk.js";

/** `v` as JSON, a map's members in the order of their names, one whose value is undefined left out, a bigint as its decimal string. */
function ordered(v: unknown): string {
  if (typeof v === "bigint") return JSON.stringify(v.toString());
  if (Array.isArray(v)) return `[${v.map(ordered).join(",")}]`;
  if (isObject(v)) {
    const names = Object.keys(v).sort();
    return `{${names.flatMap((k) => (v[k] === undefined ? [] : [`${JSON.stringify(k)}:${ordered(v[k])}`])).join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/**
 * `0x` and the SHA-256, as lowercase hex, of `v` written as JSON with no space: a map's members in the order of their
 * names (by UTF-16 code unit), one whose value is undefined left out, a list's undefined item as `null`, and a bigint as
 * its decimal string.
 */
export function digestOf(v: unknown): Hex {
  return hexOf(sha256(new TextEncoder().encode(ordered(v))));
}

/**
 * The digest of `keys`, the payment's, and of every member of `position` but `check`, `undecoded` among them: a position
 * is sealed once `decide` has written the items it carries that the search could not decode, so that one with an item
 * dropped is one a writer edited.
 */
export function checkOf(keys: readonly unknown[], position: object): Hex {
  const { check: _check, ...members } = position as Record<string, unknown>;
  return digestOf([keys, members]);
}

/** A position of the search of the payment `keys` names, with its `check` (`checkOf`). */
export function sealed<C extends object>(keys: readonly unknown[], position: C): C & { readonly check: Hex } {
  return { ...position, check: checkOf(keys, position) };
}

/**
 * The digest of the search a walk reads (`digestOf`): of the network's CAIP-2 id; of each filter in order, its emitter
 * (null where it names none) and its topics (each null where any matches), in lower case; and of the values the search
 * is bound to that its filters need not name (`binds`: H, the hash the position at issue states, the single-use value of
 * the instrument presented and its signed bound, `bindWord`), in lower case, `0x` for one there is none of.
 */
export function searchDigest(network: string, filters: readonly WalkFilter[], binds: readonly Hex[] = []): Hex {
  const lower = (h: Hex | null | undefined): string | null => (h === undefined || h === null ? null : h.toLowerCase());
  return digestOf({
    network,
    filters: filters.map((f) => ({ address: lower(f.address), topics: f.topics.map(lower) })),
    binds: binds.map(lower),
  });
}

/** A number a search is bound to, as `searchDigest` takes it: its 32-byte word, and `0x` for one there is none of. */
export function bindWord(n: bigint | null | undefined): Hex {
  return n === undefined || n === null ? "0x" : hexOf(uintWord(n));
}

/** The digest a walk's position carries (`EvmProof.filters`): of its search's digest (`searchDigest`) and of its end. */
export function proofDigest(search: Hex, end: bigint): Hex {
  return digestOf({ search: search.toLowerCase(), end });
}

/** Whether a walk position is one of the search that begins at `start` under the digest `search`, its end unedited. */
export function isOfSearch(proof: EvmProof, start: bigint, search: Hex): boolean {
  return proof.from === start && typeof proof.filters === "string" && proof.filters.toLowerCase() === proofDigest(search, proof.end);
}
