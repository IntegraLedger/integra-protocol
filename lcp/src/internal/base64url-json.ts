/**
 * The base64url JSON objects an MPP `Payment` challenge carries, its `request` and its `opaque`, decoded with the
 * bounds the challenge's parsing holds. It imports no pairing, so the return after an agreement reads an `opaque` with
 * it as the challenge's own checks do.
 */
import { isObject } from "../fields.js";
import { base64UrlBytes } from "../rail-bytes.js";
import { MAX_CHALLENGE_DEPTH, MAX_CHALLENGE_MEMBER_BYTES } from "./bounds.js";
import { canonicalJson, parseJson, type Json } from "./core.js";

/**
 * The decoded JSON object of a base64url-nopad value: at most 8 KiB (`MAX_CHALLENGE_MEMBER_BYTES`), UTF-8, depth 16,
 * serialisable.
 */
export function decodeObject(s: string): { [k: string]: Json } | undefined {
  const bytes = base64UrlBytes(s, MAX_CHALLENGE_MEMBER_BYTES);
  if (typeof bytes === "string") return undefined;
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
  const v = parseJson(text);
  if (!isObject(v) || depthOf(v, 0) > MAX_CHALLENGE_DEPTH) return undefined;
  if (typeof canonicalJson(v) !== "string") return undefined;
  return v as { [k: string]: Json };
}

/**
 * The members of a challenge's `opaque`: the flat string-to-string map its base64url decodes to, or, where a credential
 * echoes `opaque` as that map itself, as `mppx` releases before 0.6.4 write it (0.6.3's `Credential.serialize` spreads
 * the challenge with `opaque` decoded; 0.6.5's `Credential.deserialize` reads both), the object's own members, each a
 * string, at most 8 KiB as RFC 8785 text (`MAX_CHALLENGE_MEMBER_BYTES`), as a decoded one is. Undefined for any other
 * value.
 */
export function opaqueMembers(v: unknown): { [k: string]: string } | undefined {
  if (typeof v === "string") return decodeStringMap(v);
  if (!isObject(v) || !Object.values(v).every((x) => typeof x === "string")) return undefined;
  const text = canonicalJson(v);
  if (typeof text !== "string" || new TextEncoder().encode(text).length > MAX_CHALLENGE_MEMBER_BYTES) return undefined;
  return { ...(v as { [k: string]: string }) };
}

/** A decoded `opaque`: a flat string-to-string map. */
export function decodeStringMap(s: string): { [k: string]: string } | undefined {
  const o = decodeObject(s);
  if (o === undefined || !Object.values(o).every((v) => typeof v === "string")) return undefined;
  return o as { [k: string]: string };
}

function depthOf(v: unknown, d: number): number {
  if (d > MAX_CHALLENGE_DEPTH || typeof v !== "object" || v === null) return d;
  let max = d + 1;
  for (const x of Object.values(v)) max = Math.max(max, depthOf(x, d + 1));
  return max;
}
