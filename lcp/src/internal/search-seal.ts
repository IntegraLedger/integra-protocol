/**
 * What binds a search position to the payment it was made for (read-status rule 19), as the pairings that fix their
 * search's end write it: `for`, the digest of the reference's search keys, and `check`, the digest of the position's
 * own members, so that a position made for another payment, or edited in one member, is told from the read's own. The
 * digests are no secret: one a writer edits and digests again is read as given.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import type { Hex } from "../evm.js";
import { isObject } from "../fields.js";
import { hexOf } from "../rail-bytes.js";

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
 * names (by UTF-16 code unit), one whose value is undefined left out, and a bigint as its decimal string.
 */
export function digestOf(v: unknown): Hex {
  return hexOf(sha256(new TextEncoder().encode(ordered(v))));
}
