/**
 * An algod block answer, `GET /v2/blocks/{round}?format=msgpack`, held to its header: its round, its network and the
 * transaction commitment `txn`, recomputed over the payset as go-algorand v5.1.1 computes it. `./avm-read.ts` walks the
 * blocks with `blockOf`; no entry point exports this module.
 *
 * The parse keeps each value's bytes, since the commitment covers the bytes algod sent: each payset entry, a
 * `SignedTxnInBlock`, is hashed as it stands, and each transaction id is computed over the entry's `txn` map with the
 * genesis id and hash the block left out put back. The parse keeps its own stack, so it sets no bound on how deep an
 * answer nests, and its work is linear in the answer's bytes; lcp sets no bound on an answer's size.
 */
import { sha512_256 } from "@noble/hashes/sha2.js";
import { base32 } from "@scure/base";
import { toBase64Url } from "../rail-bytes.js";

/** One msgpack value of an answer, with the span of its bytes. */
export type Item =
  | { readonly k: "nil" | "float" | "ext"; readonly start: number; readonly end: number }
  | { readonly k: "bool"; readonly v: boolean; readonly start: number; readonly end: number }
  | { readonly k: "int"; readonly v: bigint; readonly start: number; readonly end: number }
  | { readonly k: "str" | "bin"; readonly b: Uint8Array; readonly start: number; readonly end: number }
  | { readonly k: "array"; readonly items: Item[]; readonly start: number; end: number }
  | { readonly k: "map"; readonly entries: [Item, Item][]; readonly start: number; end: number };

type Open = { node: Extract<Item, { k: "array" } | { k: "map" }>; left: number; key: Item | undefined };

/**
 * `b` as exactly one msgpack value, in the msgpack specification's formats, each value with the span of its bytes; null
 * for anything else: bytes after the value, a declared length or count past the bytes that remain, or the unused byte
 * 0xc1. Containers are read with a stack of their own, so no nesting depth is refused.
 */
export function parseAnswer(b: Uint8Array): Item | null {
  const n = b.length;
  let i = 0;
  const stack: Open[] = [];
  let root: Item | null = null;
  const uint = (width: number): number | null => {
    if (i + width > n) return null;
    let v = 0;
    for (let k = 0; k < width; k++) v = v * 256 + b[i + k]!;
    i += width;
    return v;
  };
  const big = (width: number, signed: boolean): bigint | null => {
    if (i + width > n) return null;
    let v = 0n;
    for (let k = 0; k < width; k++) v = (v << 8n) | BigInt(b[i + k]!);
    i += width;
    const bits = BigInt(8 * width);
    return signed && v >= 1n << (bits - 1n) ? v - (1n << bits) : v;
  };
  const skip = (length: number | null): boolean => {
    if (length === null || length > n - i) return false;
    i += length;
    return true;
  };
  for (;;) {
    if (i >= n) return null;
    const start = i;
    const t = b[i++]!;
    let item: Item | null = null;
    let open: { k: "array" | "map"; count: number | null } | null = null;
    if (t <= 0x7f) item = { k: "int", v: BigInt(t), start, end: i };
    else if (t >= 0xe0) item = { k: "int", v: BigInt(t - 0x100), start, end: i };
    else if (t <= 0x8f) open = { k: "map", count: t & 0x0f };
    else if (t <= 0x9f) open = { k: "array", count: t & 0x0f };
    else if (t <= 0xbf) {
      const length = t & 0x1f;
      if (!skip(length)) return null;
      item = { k: "str", b: b.subarray(i - length, i), start, end: i };
    } else {
      switch (t) {
        case 0xc0:
          item = { k: "nil", start, end: i };
          break;
        case 0xc2:
        case 0xc3:
          item = { k: "bool", v: t === 0xc3, start, end: i };
          break;
        case 0xc4:
        case 0xc5:
        case 0xc6:
        case 0xd9:
        case 0xda:
        case 0xdb: {
          const length = uint(t <= 0xc6 ? 1 << (t - 0xc4) : 1 << (t - 0xd9));
          if (length === null || !skip(length)) return null;
          item = { k: t <= 0xc6 ? "bin" : "str", b: b.subarray(i - length, i), start, end: i };
          break;
        }
        case 0xc7:
        case 0xc8:
        case 0xc9: {
          const length = uint(1 << (t - 0xc7));
          if (length === null || !skip(length + 1)) return null;
          item = { k: "ext", start, end: i };
          break;
        }
        case 0xca:
        case 0xcb:
          if (!skip(t === 0xca ? 4 : 8)) return null;
          item = { k: "float", start, end: i };
          break;
        case 0xcc:
        case 0xcd:
        case 0xce:
        case 0xcf:
        case 0xd0:
        case 0xd1:
        case 0xd2:
        case 0xd3: {
          const v = big(1 << ((t - 0xcc) % 4), t >= 0xd0);
          if (v === null) return null;
          item = { k: "int", v, start, end: i };
          break;
        }
        case 0xd4:
        case 0xd5:
        case 0xd6:
        case 0xd7:
        case 0xd8:
          if (!skip((1 << (t - 0xd4)) + 1)) return null;
          item = { k: "ext", start, end: i };
          break;
        case 0xdc:
        case 0xdd:
          open = { k: "array", count: uint(t === 0xdc ? 2 : 4) };
          break;
        case 0xde:
        case 0xdf:
          open = { k: "map", count: uint(t === 0xde ? 2 : 4) };
          break;
        default:
          return null;
      }
    }
    if (open !== null) {
      const { k, count } = open;
      // Each element is at least one byte, so a count the bytes left cannot hold is refused before anything is kept.
      if (count === null || (k === "map" ? 2 * count : count) > n - i) return null;
      const node = k === "map" ? { k, entries: [] as [Item, Item][], start, end: i } : { k, items: [] as Item[], start, end: i };
      if (count > 0) {
        stack.push({ node, left: k === "map" ? 2 * count : count, key: undefined });
        continue;
      }
      item = node;
    }
    // A value is done: it closes every container it completes, then becomes the root.
    let done: Item = item!;
    for (;;) {
      const top = stack[stack.length - 1];
      if (top === undefined) {
        root = done;
        break;
      }
      if (top.node.k === "array") top.node.items.push(done);
      else if (top.key === undefined) top.key = done;
      else {
        top.node.entries.push([top.key, done]);
        top.key = undefined;
      }
      if (--top.left > 0) break;
      top.node.end = i;
      stack.pop();
      done = top.node;
    }
    if (root !== null) return i === n ? root : null;
  }
}

/** Bytes as text, one character for each byte, so that two texts are equal only where their bytes are. */
export function bytesText(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return s;
}

/** A map's members by their keys' bytes as text, or null where a key is not a string or a key is repeated. */
export function membersOf(item: Item | undefined): Map<string, Item> | null {
  if (item?.k !== "map") return null;
  const out = new Map<string, Item>();
  for (const [key, value] of item.entries) {
    if (key.k !== "str") return null;
    const name = bytesText(key.b);
    if (out.has(name)) return null;
    out.set(name, value);
  }
  return out;
}

const ENC = new TextEncoder();
const TX = ENC.encode("TX");
const TL = ENC.encode("TL");
const STIB = ENC.encode("STIB");
const MA = ENC.encode("MA");
const PF = ENC.encode("PF");
const ZERO = new Uint8Array(32);
/**
 * The protocols before v16, under which a payset entry's transaction holds the genesis hash only where the entry's
 * `hgh` says so (`RequireGenesisHash` is set from v16 on, go-algorand `config/consensus.go:1050`): v7 to v12 and the
 * three spec URLs of v13 to v15 (`protocol/consensus.go`). Every later protocol restores the hash on every entry.
 */
const BEFORE_V16: ReadonlySet<string> = new Set([
  "v7",
  "v8",
  "v9",
  "v10",
  "v11",
  "v12",
  "https://github.com/algorand/spec/tree/0c8a9dc44d7368cc266d5407b79fb3311f4fc795",
  "https://github.com/algorand/spec/tree/2526b6ae062b4fe5e163e06e41e1d9b9219135a9",
  "https://github.com/algorand/spec/tree/a26ed78ed8f834e2b9ccb6eb7d3ee9f629a6e622",
]);

/** The parts' bytes in order, taken as one list so that no count of parts reaches a call's argument limit. */
function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function mapHead(count: number): Uint8Array {
  if (count < 16) return Uint8Array.of(0x80 | count);
  if (count < 0x10000) return Uint8Array.of(0xde, count >> 8, count & 0xff);
  return Uint8Array.of(0xdf, count >>> 24, (count >> 16) & 0xff, (count >> 8) & 0xff, count & 0xff);
}

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let j = 0; j < a.length && j < b.length; j++) if (a[j] !== b[j]) return a[j]! - b[j]!;
  return a.length - b.length;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, j) => x === b[j]);
}

/** A digest's text, a transaction id's or a block hash's: the base32 of its 32 bytes, unpadded. */
const digestText = (digest: Uint8Array): string => base32.encode(digest).replace(/=+$/, "");

/** One payset entry of a block held to its header: its transaction id, and its `SignedTxnInBlock` as parsed. */
export interface BlockEntry {
  readonly txid: string;
  readonly stib: Item;
}

/** Why a block answer is refused: out of form, or a block of another network. */
export type BlockRefusal = "unparseable" | "chain-mismatch";

/**
 * algod's answer for one round, `{ block, cert }`, held to its header (the profile x402/exact/algorand/note, rule 15):
 * exactly one msgpack map holding `block`, a map whose keys are strings and none repeated; its `rnd` the round asked;
 * its `gh` 32 bytes whose URL-safe base64 opens with `network`, the 32 characters a CAIP-2 Algorand network names, else
 * `chain-mismatch`; its `proto` a string; and its payset, `txns`, recomputed to its `txn`, 32 zero bytes where absent.
 * Each entry's transaction id is SHA-512/256 of "TX" and its `txn` map with `gen` put back where the entry's `hgi` is
 * set and `gh` where its `hgh` is set or the block's protocol is v16 or later, the keys in byte order, each value as
 * the block wrote it (go-algorand `data/bookkeeping/block.go` `DecodeSignedTxn`). The commitment is the Merkle root of
 * the leaves SHA-512/256("TL" ‖ txid ‖ SHA-512/256("STIB" ‖ the entry's bytes)), each inner node SHA-512/256("MA" ‖
 * left ‖ right), a missing right child 32 zero bytes, one leaf being the root and none 32 zero bytes (v26 on); or, where
 * that does not match, the flat hash SHA-512/256("PF" ‖ the bytes of `txns`, 0xc0 where absent) (v11 to v25). Either
 * match binds every entry, its ApplyData and its inner transactions, in order. Anything else is `unparseable`.
 *
 * `prev` is the header's: the hash of the block of the round before (go-algorand v5.1.1 `data/bookkeeping/block.go:45`,
 * `:674`, `:796`), as the base32 of its 32 bytes with no padding, the text algod's `GET /v2/blocks/{round}/hash`
 * answers of that round (`daemon/algod/api/server/v2/handlers.go:892-911`, `crypto/util.go:63-65`); absent where the
 * header has none, as the genesis block's has. The read holds the position at issue to it (read-status rule 4).
 */
export function blockOf(answer: Uint8Array, round: bigint, network: string): { entries: BlockEntry[]; prev?: string } | BlockRefusal {
  const root = parseAnswer(answer);
  const outer = membersOf(root ?? undefined);
  const block = membersOf(outer?.get("block"));
  if (block === null) return "unparseable";
  const rnd = block.get("rnd");
  if (rnd?.k !== "int" || rnd.v !== round) return "unparseable";
  const gh = block.get("gh");
  if (gh?.k !== "bin" || gh.b.length !== 32) return "unparseable";
  if (toBase64Url(gh.b).slice(0, 32) !== network) return "chain-mismatch";
  const proto = block.get("proto");
  if (proto?.k !== "str") return "unparseable";
  const gen = block.get("gen");
  if (gen !== undefined && gen.k !== "str") return "unparseable";
  const prev = block.get("prev");
  if (prev !== undefined && (prev.k !== "bin" || prev.b.length !== 32)) return "unparseable";
  const committed = block.get("txn");
  if (committed !== undefined && (committed.k !== "bin" || committed.b.length !== 32)) return "unparseable";
  const txns = block.get("txns");
  if (txns !== undefined && txns.k !== "array") return "unparseable";
  const ghAlways = !BEFORE_V16.has(bytesText(proto.b));
  const ghValue = answer.subarray(gh.start, gh.end);
  const genValue = gen === undefined ? null : answer.subarray(gen.start, gen.end);

  const entries: BlockEntry[] = [];
  const leaves: Uint8Array[] = [];
  for (const stib of txns?.items ?? []) {
    const m = membersOf(stib);
    if (m === null) return "unparseable";
    const txn = m.get("txn") ?? { k: "map", entries: [], start: 0, end: 0 };
    if (txn.k !== "map") return "unparseable";
    const flag = (name: string): boolean | null => {
      const f = m.get(name);
      return f === undefined ? false : f.k === "bool" ? f.v : null;
    };
    const hgi = flag("hgi");
    const hgh = flag("hgh");
    if (hgi === null || hgh === null) return "unparseable";
    // The transaction's members as the block wrote them, then the genesis id and hash the block left out.
    const members: [Uint8Array, Uint8Array][] = [];
    for (const [key, value] of txn.entries) {
      if (key.k !== "str") return "unparseable";
      members.push([answer.subarray(key.start, value.end), key.b]);
    }
    const restore = (name: string, value: Uint8Array) => members.push([concat([Uint8Array.of(0xa0 | name.length), ENC.encode(name), value]), ENC.encode(name)]);
    if (hgi && genValue !== null) restore("gen", genValue);
    if (hgh || ghAlways) restore("gh", ghValue);
    members.sort((a, b) => compare(a[1], b[1]));
    for (let j = 1; j < members.length; j++) if (sameBytes(members[j - 1]![1], members[j]![1])) return "unparseable";
    const digest = sha512_256(concat([TX, mapHead(members.length), ...members.map(([bytes]) => bytes)]));
    leaves.push(sha512_256(concat([TL, digest, sha512_256(concat([STIB, answer.subarray(stib.start, stib.end)]))])));
    entries.push({ txid: digestText(digest), stib });
  }
  const header = committed?.k === "bin" ? committed.b : ZERO;
  if (!sameBytes(merkleRoot(leaves), header)) {
    const flat = sha512_256(concat([PF, txns === undefined ? Uint8Array.of(0xc0) : answer.subarray(txns.start, txns.end)]));
    if (!sameBytes(flat, header)) return "unparseable";
  }
  return { entries, ...(prev?.k === "bin" ? { prev: digestText(prev.b) } : {}) };
}

/** The Merkle root of `leaves`: 32 zero bytes for none, the leaf for one, each inner node SHA-512/256("MA" ‖ left ‖ right). */
function merkleRoot(leaves: readonly Uint8Array[]): Uint8Array {
  if (leaves.length === 0) return ZERO;
  let layer = leaves;
  while (layer.length > 1) {
    const next: Uint8Array[] = [];
    for (let j = 0; j < layer.length; j += 2) next.push(sha512_256(concat([MA, layer[j]!, layer[j + 1] ?? ZERO])));
    layer = next;
  }
  return layer[0]!;
}
