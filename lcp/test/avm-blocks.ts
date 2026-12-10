// The recorded algod blocks of fixtures/avm-blocks.json.gz, and readers over them. Each block is the `block` value of
// algod's msgpack answer, the bytes it held; `answerOf` writes it back as an answer, `{ block }`, its certificate left
// out as the fixture leaves it out, and `wholeAnswer` is the one answer the fixture keeps whole.
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { sha512_256 } from "@noble/hashes/sha2.js";
import { base32 } from "@scure/base";
import type { AlgorandNetwork, AvmIndexed, AvmReader, AvmRef } from "../src/avm.js";

interface Recorded {
  block: string;
  sha256: string;
}
const F = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/avm-blocks.json.gz", import.meta.url))).toString("utf8")) as {
  testnet: {
    network: AlgorandNetwork;
    window: { first: number; blocks: string[]; sha256: string[] };
    flat: Recorded & { round: number; txids: string[] };
    answer: { round: number; bytes: string; txids: string[] };
  };
  mainnet: { network: AlgorandNetwork; blocks: Record<string, Recorded> };
};

export const TESTNET = F.testnet.network;
export const MAINNET = F.mainnet.network;
/** The first and last rounds of the recorded window: the validity of the payment OBNAVMFO…. */
export const WINDOW = { first: BigInt(F.testnet.window.first), last: BigInt(F.testnet.window.first + F.testnet.window.blocks.length - 1) };

/** A block value written back as algod's answer, `{ block }`. */
export function answerOf(block: Uint8Array): Uint8Array {
  return Uint8Array.from([0x81, 0xa5, ...new TextEncoder().encode("block"), ...block]);
}

/** The recorded TestNet block of `round`, as an answer; undefined outside the window and the flat block. */
export function testnetAnswer(round: bigint): Uint8Array | undefined {
  if (round === BigInt(F.testnet.flat.round)) return answerOf(Buffer.from(F.testnet.flat.block, "base64"));
  const i = Number(round - WINDOW.first);
  const b = F.testnet.window.blocks[i];
  return i >= 0 && b !== undefined ? answerOf(Buffer.from(b, "base64")) : undefined;
}

/** The recorded MainNet block of `round`, as an answer. */
export function mainnetAnswer(round: bigint): Uint8Array {
  const b = F.mainnet.blocks[round.toString()];
  if (b === undefined) throw new Error(`no recorded MainNet block ${round}`);
  return answerOf(Buffer.from(b.block, "base64"));
}

/** The one whole answer the fixture keeps, certificate included: TestNet round 70043020, and algod's txids of it. */
export const wholeAnswer = { round: BigInt(F.testnet.answer.round), bytes: Uint8Array.from(Buffer.from(F.testnet.answer.bytes, "base64")), txids: F.testnet.answer.txids };
/** The TestNet block under protocol v17, whose payset commitment is the flat hash, and algod's txids of it. */
export const flatBlock = { round: BigInt(F.testnet.flat.round), txids: F.testnet.flat.txids };

/** The payment presented, OBNAVMFO…, whose note is H, landed in round 70043020: its reference, as `reference` gives it. */
export const PAYMENT: AvmRef = {
  network: TESTNET,
  txid: "OBNAVMFOXJXBCVJI4HFA5F26PIME3F7M4FZ2QHXNMJ43CRTSBGVA",
  firstValid: "70043016",
  lastValid: "70043316",
  h: "0xa1c80f14a0009359cbf8da5f1afde2a81952f675ed28cd570228366daa2ee954",
  sender: "HKUZPA57XTJUS3U4AROXAQ3N6UFCMO7HAJEKZNB5FTI3VTWH3AZFBSFIUM",
  signer: "HKUZPA57XTJUS3U4AROXAQ3N6UFCMO7HAJEKZNB5FTI3VTWH3AZFBSFIUM",
  payee: "KCEN4AXIVK33HKP5OWJRBJG5DFUUOFART2UZ4LVGT3DMLAINA7ZN6PMFAE",
};

/** A transaction id that is no transaction's: the base32 of SHA-512/256 of a label. */
export const idOf = (label: string): string => base32.encode(sha512_256(new TextEncoder().encode(label))).replace(/=+$/, "");

/** Bigints as decimal strings, so that an answer compares as JSON. */
export const show = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));

/**
 * A reader over recorded TestNet blocks: `head` answers `head`, `block` the recorded answer of each round at or below
 * it, or `blocks[round]` where given (null for algod's 404), and the Indexer's lookup answers `lookup`. Counts the blocks
 * it served and records the rounds asked.
 */
export function testnetReader(o: {
  head: bigint;
  lookup?: { currentRound: bigint; found: AvmIndexed | null };
  blocks?: Record<string, Uint8Array | null | "reject">;
  network?: AlgorandNetwork;
}): AvmReader & { asked: bigint[] } {
  const asked: bigint[] = [];
  return {
    network: o.network ?? TESTNET,
    asked,
    transaction: async () => o.lookup ?? { currentRound: o.head, found: null },
    accountPage: async () => {
      throw new Error("the walk reads no account page");
    },
    head: async () => o.head,
    block: async (round) => {
      asked.push(round);
      const given = o.blocks?.[round.toString()];
      if (given === "reject") throw new Error("transport");
      if (given !== undefined) return given;
      if (round > o.head) return null;
      return testnetAnswer(round) ?? null;
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Blocks written by hand, for a read kit's ledger: msgpack as go-algorand's generated encoders write it (each map's keys
// in byte order, each integer, string and byte string in its shortest form), and each block's `txn` the Merkle root of
// its payset, computed here apart from lcp.

/** A msgpack value: bytes, text, an unsigned integer, a flag, a list, or a map whose members, in any order, are written sorted. */
export type Msgpack = Uint8Array | string | bigint | boolean | readonly Msgpack[] | { readonly [key: string]: Msgpack | undefined };

function head(fix: number, fixMax: number, wide: number, n: number, b8?: number): number[] {
  if (n <= fixMax) return [fix | n];
  if (b8 !== undefined && n < 0x100) return [b8, n];
  if (n < 0x10000) return [wide, n >> 8, n & 0xff];
  return [wide + 1, n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

/** `v` in msgpack, as go-algorand writes it. */
export function msgpack(v: Msgpack): Uint8Array {
  const out: number[] = [];
  const put = (x: Msgpack): void => {
    if (x instanceof Uint8Array) out.push(...head(0xc4, -1, 0xc5, x.length, 0xc4), ...x);
    else if (typeof x === "string") {
      const b = new TextEncoder().encode(x);
      out.push(...head(0xa0, 31, 0xda, b.length, 0xd9), ...b);
    } else if (typeof x === "bigint") {
      if (x < 0x80n) out.push(Number(x));
      else {
        const width = x < 0x100n ? 1 : x < 0x10000n ? 2 : x < 0x100000000n ? 4 : 8;
        out.push(0xcc + Math.log2(width));
        for (let k = width - 1; k >= 0; k--) out.push(Number((x >> BigInt(8 * k)) & 0xffn));
      }
    } else if (typeof x === "boolean") out.push(x ? 0xc3 : 0xc2);
    else if (Array.isArray(x)) {
      out.push(...head(0x90, 15, 0xdc, x.length));
      for (const i of x as readonly Msgpack[]) put(i);
    } else {
      const members = Object.entries(x as { [key: string]: Msgpack | undefined })
        .filter((m): m is [string, Msgpack] => m[1] !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      out.push(...head(0x80, 15, 0xde, members.length));
      for (const [k, i] of members) {
        put(k);
        put(i);
      }
    }
  };
  put(v);
  return Uint8Array.from(out);
}

const TESTNET_GH = Uint8Array.from(Buffer.from("SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=", "base64"));
/** The protocol TestNet ran at round 70043020, from its recorded block. */
const PROTO = "https://github.com/algorandfoundation/specs/tree/73c43b4a9699390884c51e2a9598d49e28373d10";
const cat = (...parts: Uint8Array[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const ascii = (s: string) => new TextEncoder().encode(s);

/** A transaction's id under a protocol from v16 on, where the block restores its genesis hash: base32 of SHA-512/256. */
export function txidOf(txn: { readonly [key: string]: Msgpack | undefined }): string {
  return base32.encode(sha512_256(cat(ascii("TX"), msgpack({ ...txn, gh: TESTNET_GH })))).replace(/=+$/, "");
}

/** A TestNet block of `round` holding `stibs`, its `txn` their Merkle root, as algod answers it: `{ block }`. */
export function testnetBlock(round: bigint, stibs: readonly { readonly [key: string]: Msgpack | undefined }[]): Uint8Array {
  let layer: Uint8Array[] = stibs.map((s) => {
    const txn = s["txn"] as { readonly [key: string]: Msgpack | undefined };
    const id = sha512_256(cat(ascii("TX"), msgpack({ ...txn, gh: TESTNET_GH })));
    return sha512_256(cat(ascii("TL"), id, sha512_256(cat(ascii("STIB"), msgpack(s)))));
  });
  while (layer.length > 1) {
    const next: Uint8Array[] = [];
    for (let j = 0; j < layer.length; j += 2) next.push(sha512_256(cat(ascii("MA"), layer[j]!, layer[j + 1] ?? new Uint8Array(32))));
    layer = next;
  }
  const root = layer[0];
  return msgpack({
    block: { gen: "testnet-v1.0", gh: TESTNET_GH, proto: PROTO, rnd: round, ...(root === undefined ? {} : { txn: root }), ...(stibs.length === 0 ? {} : { txns: stibs }) },
  });
}
