// A constructed Polkadot Asset Hub ledger for the read's tests: polkadot-rest-api answers made by hand (no recorded
// endpoint answers these), each block's raw extrinsics and each item's record, the heights, the payer's nonce and the
// validation. A signed v4 extrinsic is its length, 0x84, `MultiAddress::Id` and the signer, an Ed25519 signature of
// zeros (the read verifies no signature), the era (period 4, phase 0), the compact nonce, a zero tip, no fee asset and
// the metadata-hash mode 0, then the call, as Polkadot Asset Hub's runtime at spec 2007000 (`statemint`) lays out
// extension version 0. Every state holds that runtime, whose real metadata the reader serves from the vector file's
// store, unless the ledger names another of the store's, or one for each height on from which a state holds it; a block
// is executed by the runtime its parent's state holds, and the reader answers `runtime` and `metadata` so.
import { blake2b } from "@noble/hashes/blake2.js";
import { toLcpString, type AtrHash } from "../src/core.js";
import { extrinsicHash, ss58Decode, type PolkadotExtrinsic, type PolkadotLanded, type PolkadotNetwork, type PolkadotReader } from "../src/polkadot.js";
import { metadataHex, runtimeAnswer, type RecordedRuntime, type StoreName } from "./polkadot-metadata-store.js";

export const NETWORK = "polkadot:68d56f15f85d3136970ec16946040bc1" as const;
export const H = "0xba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" as AtrHash;
export const PAYEE_SS58 = "15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5";
export const PAYEE = ss58Decode(PAYEE_SS58) as Uint8Array;
export const PAYER = Uint8Array.from(Buffer.from("f0a9102f0c58b6b1616671d59b86bfe96ab7211ce9f3eec1a3f6b43e24cc957e", "hex"));
export const DELEGATE = new Uint8Array(32).fill(0x44);
export const REMARK = new TextEncoder().encode(toLcpString(H));
export const NONCE = 5;
export const ASSET = 1337;

export const hex = (b: Uint8Array): `0x${string}` => `0x${Buffer.from(b).toString("hex")}`;
export const blockHash = (n: bigint): `0x${string}` => `0x${n.toString(16).padStart(64, "0")}`;

/** SCALE `Compact<u32>` in its shortest mode, for values below 2^30. */
export function compact(n: number): number[] {
  if (n < 1 << 6) return [n << 2];
  if (n < 1 << 14) return [((n << 2) | 1) & 0xff, (n << 2) >> 8];
  const x = (n << 2) | 2;
  return [x & 0xff, (x >> 8) & 0xff, (x >> 16) & 0xff, (x >>> 24) & 0xff];
}

export function signed(signer: Uint8Array, nonce: number, call: readonly number[] | Uint8Array): Uint8Array {
  const body = [0x84, 0x00, ...signer, 0x00, ...new Uint8Array(64), 0x01, 0x00, ...compact(nonce), 0x00, 0x00, 0x00, ...call];
  return Uint8Array.from([...compact(body.length), ...body]);
}

/** The calls the tests build, as SCALE bytes: Polkadot Asset Hub's pallet and call indices. */
export const call = {
  remarkWithEvent: (bytes: Uint8Array = REMARK): number[] => [0, 7, ...compact(bytes.length), ...bytes],
  remark: (bytes: Uint8Array = new Uint8Array(0)): number[] => [0, 0, ...compact(bytes.length), ...bytes],
  transferKeepAlive: (dest: Uint8Array, amount: number, asset = ASSET): number[] => [50, 9, ...compact(asset), 0x00, ...dest, ...compact(amount)],
  batch: (calls: readonly number[][]): number[] => [40, 0, ...compact(calls.length), ...calls.flat()],
  batchAll: (calls: readonly number[][]): number[] => [40, 2, ...compact(calls.length), ...calls.flat()],
  forceBatch: (calls: readonly number[][]): number[] => [40, 4, ...compact(calls.length), ...calls.flat()],
  proxy: (real: Uint8Array, inner: readonly number[]): number[] => [42, 0, 0x00, ...real, 0x00, ...inner],
  asMultiThreshold1: (others: readonly Uint8Array[], inner: readonly number[]): number[] => [41, 0, ...compact(others.length), ...others.flatMap((o) => [...o]), ...inner],
};

type Event = PolkadotExtrinsic["events"][number];
/** The events the pallets emit, as polkadot-rest-api lists them. */
export const ev = {
  remarked: (sender: Uint8Array): Event => ({ pallet: "system", method: "Remarked", data: [hex(sender), hex(blake2b(REMARK, { dkLen: 32 }))] }),
  transferred: (from: Uint8Array, to: Uint8Array, amount: number, asset = ASSET): Event => ({
    pallet: "assets",
    method: "Transferred",
    data: [String(asset), hex(from), hex(to), String(amount)],
  }),
  itemCompleted: (): Event => ({ pallet: "utility", method: "ItemCompleted", data: [] }),
  itemFailed: (): Event => ({ pallet: "utility", method: "ItemFailed", data: [{ module: { index: 0, error: "0x00000000" } }] }),
  batchInterrupted: (index: number): Event => ({ pallet: "utility", method: "BatchInterrupted", data: [index, { module: { index: 41, error: "0x00000000" } }] }),
  batchCompleted: (): Event => ({ pallet: "utility", method: "BatchCompleted", data: [] }),
  proxyExecuted: (): Event => ({ pallet: "proxy", method: "ProxyExecuted", data: [{ ok: null }] }),
  success: (): Event => ({ pallet: "system", method: "ExtrinsicSuccess", data: [] }),
};

export type Item = { raw: Uint8Array; events: readonly Event[]; success?: boolean; noRecord?: boolean };
/** The state a runtime is read in, as the reader names it: a block's parent's, or `{ after }` a block's own. */
type State = `0x${string}` | bigint | { readonly after: `0x${string}` | bigint };
export type Ledger = {
  blocks: Map<bigint, Item[]>;
  finalized: bigint;
  head: bigint;
  nonce: { finalized: bigint; head: bigint };
  /** The head at which the validation answered valid; none where it answered invalid. */
  valid?: bigint;
  /** Heights whose raw extrinsics the endpoint answers it does not hold. */
  missing?: readonly bigint[];
  /** The store's runtime every state holds: `statemint-2007000-v16` where the ledger names none. */
  runtime?: StoreName;
  /**
   * The runtime the states hold from each height given on, in order, a state below the first holding `runtime`'s: a
   * store file's, or one constructed, its `runtime` answer and its metadata. Block n is executed by the runtime the
   * state of block n − 1 holds.
   */
  runtimes?: readonly (readonly [from: bigint, runtime: StoreName | HeldRuntime])[];
  /** The hash of each height the ledger names one for; every other height's is the height in 32 bytes (`blockHash`). */
  hashes?: ReadonlyMap<bigint, `0x${string}`>;
  /** The network the reader reads: Polkadot Asset Hub where the ledger names none. */
  network?: PolkadotNetwork;
  /** The metadata the reader serves for that runtime, where it is not the store's own: a constructed control. */
  metadata?: `0x${string}`;
};

/** A runtime a state holds: the reader's `runtime` answer for it, and its metadata. */
export type HeldRuntime = { readonly runtime: RecordedRuntime; readonly metadata: `0x${string}` };

/**
 * Every read the reader was asked, by its kind and its block, so that a test shows what it exercised: a block named by
 * its hash by its height, one named by its height by `#` and its height.
 */
export type Asked = string[];

/**
 * A reader of the ledger: every height from 0 to the head holds the block the ledger gives, or none (an empty one). The
 * runtime it names for a block is the one the state of the block's parent holds, and for `{ after: block }` the one the
 * state of that block holds, with that runtime's metadata.
 */
export function readerOf(l: Ledger, asked: Asked = []): PolkadotReader {
  const hashOf = (n: bigint): `0x${string}` => l.hashes?.get(n) ?? blockHash(n);
  const heightOf = (b: `0x${string}` | bigint): bigint | undefined => {
    if (typeof b === "bigint") return b;
    const h = b.toLowerCase();
    for (const [n, x] of l.hashes ?? []) if (x === h) return n;
    if (!/^0x[0-9a-f]{64}$/.test(h)) return undefined;
    const n = BigInt(h);
    return n <= l.head && hashOf(n) === h ? n : undefined;
  };
  /** The runtime the state of block `n` holds. */
  const held = (n: bigint): HeldRuntime => {
    let r: StoreName | HeldRuntime = l.runtime ?? "statemint-2007000-v16";
    for (const [from, x] of l.runtimes ?? []) if (n >= from) r = x;
    return typeof r === "string" ? { runtime: runtimeAnswer(r), metadata: metadataHex(r) } : r;
  };
  /** The height of the block whose state `s` names, or undefined where the ledger holds no such state. */
  const stateOf = (s: State): bigint | undefined => {
    const n = heightOf(typeof s === "object" ? s.after : s);
    if (n === undefined || n > l.head) return undefined;
    if (typeof s === "object") return n;
    return n === 0n ? undefined : n - 1n;
  };
  const shown = (b: `0x${string}` | bigint): string => (typeof b === "bigint" ? `#${b}` : String(heightOf(b)));
  const named = (s: State): string => (typeof s === "object" ? `after ${shown(s.after)}` : shown(s));
  return {
    network: l.network ?? NETWORK,
    extrinsic: async (b, index) => {
      const n = heightOf(b);
      asked.push(`extrinsic ${shown(b)} ${index}`);
      const item = n === undefined ? undefined : l.blocks.get(n)?.[index];
      if (item === undefined || n === undefined || item.noRecord === true || n > l.head || l.missing?.includes(n) === true) return null;
      return { at: { height: n, hash: hashOf(n) }, hash: extrinsicHash(item.raw), success: item.success ?? true, events: item.events };
    },
    rawExtrinsics: async (b) => {
      const n = heightOf(b);
      asked.push(`raw ${shown(b)}`);
      if (n === undefined || n > l.head || l.missing?.includes(n) === true) return null;
      return (l.blocks.get(n) ?? []).map((i) => hex(i.raw));
    },
    blockHash: async (n) => {
      asked.push(`hash ${n}`);
      return n > l.head ? null : hashOf(n);
    },
    finalizedHeight: async () => l.finalized,
    headHeight: async () => l.head,
    accountNonce: async (_a, mark) => (mark === "finalized" ? l.nonce.finalized : l.nonce.head),
    validate: async () => (l.valid === undefined ? { valid: false, head: 0n } : { valid: true, head: l.valid }),
    runtime: async (s) => {
      asked.push(`runtime ${named(s)}`);
      const n = stateOf(s);
      return n === undefined ? null : { ...held(n).runtime };
    },
    metadata: async (s) => {
      asked.push(`metadata ${named(s)}`);
      const n = stateOf(s);
      return n === undefined ? null : (l.metadata ?? held(n).metadata);
    },
  };
}

/**
 * The reference of the payer's presented extrinsic: the profile call at the signed nonce, paying the payee 99,999; and,
 * where `position` is given, the position at issue its option states, that height and the ledger's hash of its block.
 */
export function refOf(presented: Uint8Array, position?: bigint): PolkadotLanded {
  return {
    network: NETWORK,
    payee: PAYEE_SS58,
    signer: hex(PAYER),
    nonce: String(NONCE),
    era: { period: 4, phase: 0 },
    extrinsic: hex(presented),
    h: H,
    ...(position === undefined ? {} : { position: issuedAt(position) }),
  };
}

/** The position at issue at block `n` of the ledger: its height and the ledger's hash of its block. */
export const issuedAt = (n: bigint): { number: bigint; hash: `0x${string}` } => ({ number: n, hash: blockHash(n) });

/** The answer with its bigints as strings, as the vectors write them. */
export const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x)));
