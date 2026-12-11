/**
 * The binding of a search position to the read that answered it (read-status rule 5): a digest over the keys of the
 * payment the read is for and over the position's own members, which a position given back is held to, so that one of
 * another payment's search, or one a writer edited, is none of this read's. It is no secret: the position is the read's
 * own state, which its caller keeps, and one a writer edits and digests again is taken as given.
 */
import { sha256 } from "@noble/hashes/sha2.js";

/** A value as the digest writes it: an object's members in the order of their names, a bigint in decimal. */
function ordered(v: unknown): unknown {
  if (typeof v === "bigint") return v.toString();
  if (Array.isArray(v)) return v.map(ordered);
  if (typeof v !== "object" || v === null) return v;
  const o = v as Record<string, unknown>;
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, ordered(o[k])]));
}

/**
 * The digest of `keys`, the payment's, and of every member of `position` but `check` and `undecoded`, which `decide`
 * writes after the read: the SHA-256 of their JSON, `0x` and 64 hex digits in lower case.
 */
export function checkOf(keys: readonly unknown[], position: object): `0x${string}` {
  const { check: _check, undecoded: _undecoded, ...members } = position as Record<string, unknown>;
  const digest = sha256(new TextEncoder().encode(JSON.stringify(ordered([keys, members]))));
  return `0x${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A position of the search of the payment `keys` names, with its `check`. */
export function sealed<C extends object>(keys: readonly unknown[], position: C): C & { readonly check: `0x${string}` } {
  return { ...position, check: checkOf(keys, position) };
}
