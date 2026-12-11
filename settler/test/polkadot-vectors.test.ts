// lcp's vectors for x402/exact/polkadot/lcp-assets-remark through the Polkadot module, and through the settler's
// /supported, /verify and /settle over HTTP, against a local JSON-RPC node stub whose metadata answers are Polkadot Asset Hub's live answers (fixtures/polkadot-asset-hub-2005000.json.gz). Every
// expected answer is the vector's or the profile's: the payer the vector's events name, lcp's own refusal of a payload
// (an x402 `invalid_payload`), the instrument by the signer and the nonce the vector's reference reads, and, for the
// read, the answer the vector states for the reader answers it gives. The node gives those answers in its own form: a
// block by `chain_getBlock`, an extrinsic's events as `System.Events` SCALE-encoded here with the live metadata from the
// vector's events, an account's nonce as `System.Account` at a block, and the validation by `state_call`.
import { ApiPromise } from "@polkadot/api";
import { readFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import type { Network, PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { OperatorEntry } from "../src/answers.js";
import { serveProfileFacilitator } from "../src/index.js";
import type { Module, X402Payment } from "../src/module.js";
import { createPolkadot, polkadotModules, type PolkadotStarts } from "../src/modules/polkadot/index.js";
import { nodeReader } from "../src/modules/polkadot/rail.js";
import { fixture, freshDatabase, onLockedPort, post, stub, type Stub } from "./support.js";

/** The vector file, read as lcp ships it; a plant points this at a changed copy. */
const FILE = new URL("../../lcp/vectors/x402-exact-polkadot-lcp-assets-remark.json", import.meta.url);

interface Event {
  pallet: string;
  method: string;
  data: unknown[];
}
interface StatusRow {
  case: string;
  /** The position at issue the row's option states, as lcp's vector gives it: a height and that block's hash. */
  position?: { number: string; hash: string };
  finalized?: string;
  head?: string;
  nonceFinal?: string;
  nonceHead?: string;
  valid?: string;
  raws?: string[];
  change?: { events?: Event[] } & Record<string, unknown>;
  readerError?: boolean;
  /** The height from which the endpoint fails every read of a block by its height, as a rate limit makes it. */
  failFrom?: string;
  /** Whether the endpoint fails every read of an extrinsic's record, as a rate limit makes it. */
  failRecords?: boolean;
  /** The height from which the endpoint answers every block out of its documented shape. */
  unshapedFrom?: string;
  /** A height at which the endpoint holds no block. */
  gapAt?: string;
  /** A height whose block holds, after its bare item, `count` extrinsics a stranger signed, each holding R. */
  strangers?: { at: string; count: number };
  /** The reads of an extrinsic's record the endpoint serves in the call, every one after them failing. */
  records?: string;
  /** The search position the row is read from. */
  search?: { next: string; skip?: number; instrument?: string };
  expect?: unknown;
  [k: string]: unknown;
}
/** The members of the vector file read here. */
interface Vectors {
  fixed: { O: PaymentRequirements; resource: NonNullable<PaymentPayload["resource"]> };
  V2: { expectCall: string };
  V3: {
    extrinsic: string;
    expectHash: string;
    expectReference: { signer: string; nonce: string; era: { period: number } };
    refusals: { case: string; extrinsic: string; call: string; expect: string }[];
  };
  V4: {
    block: string;
    index: number;
    expectRemarkHash: string;
    raw: string[];
    extrinsicAt: { at: { height: number | string }; events: Event[] };
    status: StatusRow[];
  };
}
const V = JSON.parse(readFileSync(FILE, "utf8")) as Vectors;
const O = V.fixed.O;
const NETWORK = O.network as Network;
const SIGNER = V.V3.expectReference.signer;
/** The payer as the vector's events name it: the transfer's sender. */
const PAYER = V.V4.extrinsicAt.events.find((e) => e.method === "Transferred")!.data[1] as string;

const init = (fixture("polkadot-asset-hub-2005000.json.gz") as { calls: { method: string; params: unknown[]; result: unknown }[] }).calls;

/** lcp's store of real runtime metadata, and its reader conformance fixture (lcp/vectors/polkadot-runtime-metadata.json). */
const STORE = JSON.parse(readFileSync(new URL("../../lcp/vectors/polkadot-runtime-metadata.json", import.meta.url), "utf8")) as {
  files: { name: string; brotli: string; runtime: { specName: string; specVersion: number; codeHash: string } }[];
  readerConformance: { rows: { case: string; block: { hash: string }; parent: { hash: string }; runtime: { specName: string; specVersion: number; codeHash: string }; metadata: string }[] };
};
/** A store file: its runtime as recorded, and its metadata as hex. */
const stored = (name: string) => {
  const f = STORE.files.find((x) => x.name === name)!;
  return { runtime: f.runtime, hex: `0x${brotliDecompressSync(Buffer.from(f.brotli, "base64")).toString("hex")}` };
};
/** `Metadata_metadata_at_version`'s answer for metadata `hex`: `Some`, its SCALE `Compact<u32>` length, the bytes. */
const atVersion = (hex: string) => {
  const n = (hex.length - 2) / 2;
  const length = Buffer.alloc(4);
  length.writeUInt32LE(((n << 2) | 2) >>> 0);
  return `0x01${length.toString("hex")}${hex.slice(2)}`;
};
/** The recorded node's runtime version answer, Polkadot Asset Hub's at spec 2005000, with its `apis`. */
const RECORDED_VERSION = init.find((c) => c.method === "state_getRuntimeVersion")!.result as Record<string, unknown>;
const BEST_HASH = `0x${"bb".repeat(32)}`;
const FINALIZED_HASH = `0x${"cc".repeat(32)}`;
/** `Ok(ValidTransaction { priority: 0, requires: [], provides: [], longevity: 64, propagate: true })` */
const VALID = `0x00${"00".repeat(8)}0000${"40"}${"00".repeat(7)}01`;
/** `Err(Invalid(BadProof))`. */
const BAD_PROOF = "0x010004";

let api: ApiPromise;
beforeAll(async () => {
  const provider = {
    hasSubscriptions: false,
    isClonable: false,
    isConnected: true,
    clone: () => provider,
    async connect() {},
    async disconnect() {},
    on: () => () => {},
    async send(method: string, params: unknown[]) {
      return init.find((c) => c.method === method && JSON.stringify(c.params) === JSON.stringify(params))?.result;
    },
    subscribe: async () => 0,
    unsubscribe: async () => false,
  };
  api = await ApiPromise.create({ provider: provider as never, noInitWarn: true, initWasm: false });
});
afterAll(async () => {
  await api.disconnect();
});

/** A value's SCALE bytes, in hex without `0x`. */
const scale = (v: { toU8a(): Uint8Array }) => Buffer.from(v.toU8a()).toString("hex");
const u32le = (n: number) => Buffer.from(Uint32Array.of(n).buffer).toString("hex");

/**
 * `System.Events` holding, for each index, its `events`, each in phase `ApplyExtrinsic(index)`: the pallet's and the
 * variant's index from the live metadata, then each argument encoded as the variant's field type, then no topics.
 */
function eventsAt(applied: readonly (readonly [number, readonly Event[]])[]): string {
  const pallets = api.runtimeMetadata.asLatest.pallets;
  const records = applied.flatMap(([index, events]) => events.map((e) => {
    const pallet = pallets.find((p) => p.name.toString().toLowerCase() === e.pallet.toLowerCase());
    if (pallet === undefined) throw new Error(`no pallet ${e.pallet} in the metadata`);
    const variants = api.registry.lookup.getSiType(pallet.events.unwrap().type).def.asVariant.variants;
    const variant = variants.find((v) => v.name.toString() === e.method);
    if (variant === undefined) throw new Error(`no event ${e.pallet}.${e.method} in the metadata`);
    const data = variant.fields.map((f, i) => scale(api.registry.createType(api.registry.createLookupType(f.type), e.data[i])));
    const at = `${pallet.index.toNumber().toString(16).padStart(2, "0")}${variant.index.toNumber().toString(16).padStart(2, "0")}`;
    return `00${u32le(index)}${at}${data.join("")}00`;
  }));
  return `0x${scale(api.registry.createType("Compact<u32>", records.length))}${records.join("")}`;
}

function accountInfo(nonce: number): string {
  return `0x${scale(api.createType("AccountInfo", { nonce }))}`;
}

const hex = (n: number | bigint) => `0x${n.toString(16)}`;
/** A block's hash: V4's block at its height, and one made of the height at every other. */
const hashAt = (n: number) => (n === Number(V.V4.extrinsicAt.at.height) ? V.V4.block : `0x${n.toString(16).padStart(64, "0")}`);
/** The height of a block hash `hashAt` gives; undefined for any other. */
const heightOfHash = (h: unknown): number | undefined => {
  if (h === V.V4.block) return Number(V.V4.extrinsicAt.at.height);
  if (typeof h !== "string" || !/^0x0{50}[0-9a-f]{14}$/.test(h)) return undefined;
  const n = Number.parseInt(h.slice(2), 16);
  return hashAt(n) === h ? n : undefined;
};
/**
 * The code hash of the recorded runtime, constructed: none was recorded with it, and lcp keys its parse by it, never
 * checks it.
 */
const CODE_HASH = `0x${"c0de".repeat(16)}`;
/** statemint 2005003, the runtime of every state but block 99's, from lcp's store. */
const LATER = stored("statemint-2005003-v16");
/** The account of the stranger who signs the extrinsics a row's `strangers` names. */
const STRANGER = `0x${"33".repeat(32)}`;
/**
 * The `i`th extrinsic a stranger signed holding R, from 0, as lcp's own fixture makes it: V4's signer's extrinsic with
 * the stranger its signer, after the length prefix, `0x84` and `MultiAddress::Id`, and `i + 1` in every byte of its
 * 64-byte signature.
 */
const strangerAt = (i: number): string => {
  const x = V.V4.raw[2]!;
  return `${x.slice(0, 10)}${STRANGER.slice(2)}${x.slice(74, 76)}${(i + 1).toString(16).padStart(2, "0").repeat(64)}${x.slice(204)}`;
};

/**
 * A JSON-RPC node for a status row, as lcp's own fixture reads it: V4's extrinsics at block 100 (or the row's), its
 * record's events at index 2, the block the row's `strangers` names, after its bare item each stranger's extrinsic with
 * its events, and one bare item at every other height from 90 to 120; the row's finalized height, head, nonces at each
 * and validation; and, where the row names `failFrom`, an error for every read of a block by a height at or past it,
 * and where it names `failRecords`, an error for every read of `System.Events`, which only the read of an extrinsic's
 * record makes, as lcp's own fixture rejects those reads, and for those after its `records`; where it names
 * `unshapedFrom`, a block at or past that height whose extrinsics are no list, which the module's reader rejects and
 * lcp's search holds as it holds lcp's own fixture's answer out of shape; and where it names `gapAt`, no block at that
 * height read by its height. The runtime each state holds: block 99's, the state V4's block 100 is executed in, the
 * recorded node's, statemint at spec 2005000, its V16 metadata as recorded and its code hash constructed; every other
 * state's, statemint 2005003, whose real metadata and code hash lcp's store holds, its version answer the recorded one's
 * with that spec (constructed). Both decode V4's items alike; a reader that reads block 100's runtime at the block's own
 * hash reads 2005003's, and the state it asked shows it.
 */
function rowNode(row: StatusRow) {
  const height = Number(V.V4.extrinsicAt.at.height);
  const events = row.change?.events ?? V.V4.extrinsicAt.events;
  const accountKey = api.query["system"]!["account"]!.key(SIGNER);
  const eventsKey = api.query["system"]!["events"]!.key();
  const validAt = row.valid === undefined || row.valid === "invalid" ? undefined : Number(row.valid);
  const strangersAt = row.strangers === undefined ? undefined : Number(row.strangers.at);
  /** The reads of `System.Events`, which only the read of an extrinsic's record makes, served before the row's `records`. */
  let served = row.records === undefined ? Infinity : Number(row.records);
  /** The block the last call asked the hash of by its height, which a read of that block's extrinsics follows. */
  let byHeight: string | undefined;
  return (method: string, params: unknown[]): unknown => {
    const asked = byHeight;
    byHeight = undefined;
    const known = init.find((c) => c.method === method && JSON.stringify(c.params) === JSON.stringify(params));
    if (known !== undefined) return { result: known.result };
    if (row.readerError) return { error: { code: -32000, message: "unavailable" } };
    const p = JSON.stringify(params);
    // The runtime a state holds: block 99's, 2005000, and every other state's, 2005003.
    const recorded = heightOfHash(params[params.length - 1]) === height - 1;
    if (method === "state_call" && params[0] === "Metadata_metadata_versions") return { result: init.find((c) => c.method === method && c.params[0] === params[0])!.result };
    if (method === "state_call" && params[0] === "Metadata_metadata_at_version" && params[1] === "0x10000000") {
      return { result: recorded ? init.find((c) => c.method === method && c.params[0] === params[0])!.result : atVersion(LATER.hex) };
    }
    if (method === "state_getStorageHash" && params[0] === "0x3a636f6465") return { result: recorded ? CODE_HASH : LATER.runtime.codeHash };
    if (method === "chain_getFinalizedHead") return { result: FINALIZED_HASH };
    if (method === "chain_getBlockHash" && p === "[]") return { result: BEST_HASH };
    if (method === "chain_getHeader" && p === JSON.stringify([FINALIZED_HASH])) return { result: { number: hex(Number(row.finalized ?? 0)) } };
    if (method === "chain_getHeader" && p === JSON.stringify([BEST_HASH])) return { result: { number: hex(validAt ?? 0) } };
    if (method === "chain_getHeader" && p === "[]") return { result: { number: hex(Number(row.head ?? row.finalized ?? 0)) } };
    if (method === "state_call") return { result: validAt === undefined ? BAD_PROOF : VALID };
    // A block's header, naming its parent, at every height.
    if (method === "chain_getHeader") {
      const n = heightOfHash(params[0]);
      return { result: n === undefined || n < 1 ? null : { number: hex(n), parentHash: hashAt(n - 1) } };
    }
    if (method === "state_getRuntimeVersion") return { result: recorded ? RECORDED_VERSION : { ...RECORDED_VERSION, specVersion: LATER.runtime.specVersion } };
    // Every height has a hash; a block, by its hash, only from 90 to 120. A read of a block's extrinsics that asked its
    // hash by its height fails at or past `failFrom`, and finds no block at `gapAt`, as lcp's own fixture answers a read
    // of a block by its height; a read of the runtime at that height is answered.
    if (method === "chain_getBlockHash") {
      const n = params[0] as number;
      byHeight = hashAt(n);
      return { result: hashAt(n) };
    }
    if (method === "chain_getBlock") {
      const n = heightOfHash(params[0]);
      if (n === undefined || n < 90 || n > 120) return { result: null };
      if (row.gapAt !== undefined && asked === params[0] && n === Number(row.gapAt)) return { result: null };
      if (row.failFrom !== undefined && asked === params[0] && n >= Number(row.failFrom)) return { error: { code: -32000, message: "rate limited" } };
      const extrinsics =
        n === height
          ? (row.raws ?? V.V4.raw)
          : strangersAt === n
            ? ["0x0c040000", ...Array.from({ length: row.strangers!.count }, (_, i) => strangerAt(i))]
            : ["0x0c040000"];
      if (row.unshapedFrom !== undefined && n >= Number(row.unshapedFrom)) return { result: { block: { header: { number: hex(n) }, extrinsics: "not a list" } } };
      return { result: { block: { header: { number: hex(n) }, extrinsics } } };
    }
    if (method === "state_getStorage" && params[0] === eventsKey) {
      if (row.failRecords === true) return { error: { code: -32000, message: "rate limited" } };
      if (served-- <= 0) return { error: { code: -32000, message: "rate limited" } };
      if (strangersAt !== undefined && params[1] === hashAt(strangersAt)) {
        // Each stranger's extrinsic dispatched with `Remarked` for R, as lcp's own fixture's records show.
        const remarked = { pallet: "system", method: "Remarked", data: [STRANGER, V.V4.expectRemarkHash] };
        const success = V.V4.extrinsicAt.events.find((e) => e.method === "ExtrinsicSuccess")!;
        return { result: eventsAt(Array.from({ length: row.strangers!.count }, (_, i) => [i + 1, [remarked, success]] as const)) };
      }
      return { result: params[1] === V.V4.block ? eventsAt([[V.V4.index, events]]) : "0x00" };
    }
    if (method === "state_getStorage" && params[0] === accountKey) {
      return { result: accountInfo(Number((params[1] === FINALIZED_HASH ? row.nonceFinal : row.nonceHead) ?? 0)) };
    }
    return { error: { code: -32601, message: `no stub for ${method} ${p}` } };
  };
}

const entries: OperatorEntry[] = [];
const log = (e: OperatorEntry) => void entries.push(e);
let node: Stub | undefined;
let db: Awaited<ReturnType<typeof freshDatabase>> | undefined;
let closeSettler: (() => Promise<void>) | undefined;

afterEach(async () => {
  await closeSettler?.();
  closeSettler = undefined;
  await node?.close();
  node = undefined;
  await db?.drop();
  db = undefined;
  entries.length = 0;
}, 60_000);

/** A JSON-RPC node stub whose answer to each call is `answer`'s. */
async function rpcNode(answer: (method: string, params: unknown[]) => unknown): Promise<Stub> {
  return stub(async (_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    return { jsonrpc: "2.0", id, ...(answer(method, params) as object) };
  });
}

/** What the rail of the last `polkadotOn` kept, as the settler's module state keeps it. */
let starts = new Map<string, unknown>();

/** A `PolkadotStarts` over `starts`, as the module state answers its calls. */
const kept: PolkadotStarts = {
  get: async (key) => starts.get(key),
  swap: async (key, _expected, value) => (starts.has(key) ? false : (starts.set(key, value), true)),
  delete: async (key) => void starts.delete(key),
};

async function polkadotOn(answer: (method: string, params: unknown[]) => unknown, settleWaitMs = 400): Promise<Module> {
  node = await rpcNode(answer);
  starts = new Map();
  const rail = createPolkadot([{ network: NETWORK as never, rpc: node.url }], settleWaitMs, log, kept);
  return polkadotModules(rail, log)[0]!;
}

/** The settler, started as an operator starts it, with the Polkadot module on one node stub and a database of its own. */
async function settlerOn(answer: (method: string, params: unknown[]) => unknown, settleWaitMs = 4_000, network = NETWORK): Promise<string> {
  node = await rpcNode(answer);
  db = await freshDatabase();
  const url = db.url;
  const { port, server } = await onLockedPort((p) =>
    serveProfileFacilitator({
      listen: `127.0.0.1:${p}`,
      store: { url },
      settleWaitMs,
      polkadot: [{ network: network as never, rpc: node!.url }],
      operatorLog: log,
    }),
  );
  closeSettler = server.close;
  return `http://127.0.0.1:${port}`;
}

/** The x402 facilitator request for `p`. */
const request = (p: X402Payment) => ({ x402Version: 2, paymentPayload: p.payload, paymentRequirements: p.requirements });

/** A payment of `extrinsic` and `call` under `requirements`, the option it accepts `accepted`, the requirements where none is given. */
function payment(extrinsic = V.V3.extrinsic, call = V.V2.expectCall, requirements: PaymentRequirements = O, accepted: PaymentRequirements = requirements): X402Payment {
  return { payload: { x402Version: 2, resource: V.fixed.resource, accepted, payload: { extrinsic, call } }, requirements };
}

/** `O` stating the position at issue `p` in `extra.legalContextPosition`, as the seller writes it; `O` where `p` is none. */
const stating = (p: StatusRow["position"]): PaymentRequirements => (p === undefined ? O : { ...O, extra: { ...O.extra, legalContextPosition: p } });
/** V3's payment under an option that states the row's position at issue, which lcp's reference takes from it. */
const issuedPayment = (row: StatusRow): X402Payment => payment(V.V3.extrinsic, V.V2.expectCall, stating(row.position));

/** Every bigint as its decimal string, as the vector file writes them. */
function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x)));
}

describe("lcp's V3 payment through the Polkadot module", () => {
  it("refuses each of V3's payloads lcp refuses, as invalid_payload, reading no node", async () => {
    const m = await polkadotOn(rowNode({ case: "valid", valid: "21054320" }));
    for (const row of V.V3.refusals) {
      const p = payment(row.extrinsic, row.call);
      expect([row.case, await m.facilitator.verify(p.payload, p.requirements)]).toEqual([row.case, { isValid: false, invalidReason: "invalid_payload" }]);
      expect([row.case, await m.record.instrument(p)]).toEqual([row.case, { refused: "invalid_payload" }]);
    }
    expect(node!.calls).toEqual([]);
  });

  it("is keyed by the signer and the nonce the vector's reference reads, never by the extrinsic's hash", async () => {
    const m = await polkadotOn(rowNode({ case: "valid" }));
    expect(await m.record.instrument(payment())).toEqual({
      pairing: "x402/exact/polkadot/lcp-assets-remark",
      instrument: { by: "single-use", network: NETWORK, signer: SIGNER, value: V.V3.expectReference.nonce },
      nonce: "single-use",
      // The era's period, 64 blocks, at 12 s a block.
      keep: { until: "life", ms: V.V3.expectReference.era.period * 12_000 },
    });
    expect(node!.calls).toEqual([]);
  });
});

describe("lcp's read of the payment, through the module's reader over the node", () => {
  // The settler reads the act `payment` at the final mark, from the extrinsic it was given, with no timepoint named:
  // the rows that read another act or mark, name a hint or another signer, or give a record the endpoint names by a
  // hash other than its bytes' or a `success` its events do not show, ask what this node cannot answer.
  const applies = (r: StatusRow) =>
    r.act === undefined &&
    r.finality === undefined &&
    r.hint === undefined &&
    r.signer === undefined &&
    r.canonicalExtrinsicHash === undefined &&
    Object.keys(r.change ?? {}).every((k) => k === "events");

  it("answers V4's status rows as the vector states", async () => {
    const rows = V.V4.status.filter(applies);
    expect(rows).not.toHaveLength(0);
    for (const row of rows) {
      const m = await polkadotOn(rowNode(row));
      // The option states the row's position at issue, which lcp's reference takes, and the read starts from it, or
      // resumes from the row's search position.
      const search = row.search === undefined ? undefined : { ...row.search, next: BigInt(row.search.next) };
      const read = await m.record.read(issuedPayment(row), { deadline: performance.now() + 10_000, ...(search === undefined ? {} : { search }) });
      expect([row.case, plain(read.answer)]).toEqual([row.case, row.expect]);
      // Block 100's runtime is read in its parent's state, block 99's: the asked hash shows it, whatever both runtimes
      // decode alike.
      const bodies = node!.calls.map((c) => c.body as { method: string; params: unknown[] });
      const asked = bodies.flatMap(({ method, params }) => (method === "state_getRuntimeVersion" && params.length === 1 ? [heightOfHash(params[0])] : []));
      const decoded = bodies.some(({ method, params }) => method === "chain_getBlock" && params[0] === V.V4.block) && (row.raws ?? V.V4.raw).some((r) => r.length > 10);
      if (decoded) expect([row.case, asked.includes(99)]).toEqual([row.case, true]);
      await node!.close();
    }
  });

  it("starts at the position at issue the option states, never at the claim: an act carrying the remark that ran as the payer and landed between the two is found", async () => {
    // The settler gave lcp's search a start of its own, the finalized head at the claim, whatever the option stated: an
    // act of the payer's landed after the option was issued and before the claim was never read. V4's row of a
    // delegate's extrinsic that ran as the payer in block 100, which consumes no nonce of the payer's, so that the
    // chain still answers V3 valid at the claim, at block 105, once block 100 is final.
    const landed = V.V4.status.find((r) => r.case.startsWith("proxy.proxy over the profile call, signed by a delegate whose real is the payer"))!;
    const now = rowNode({ ...landed, finalized: "105", head: "105", valid: "105" });
    // The settle's own wait, as `settlerOn` gives it: a shorter one can run out before the settle keeps its start, under
    // a loaded machine, and the test would then read nothing kept.
    const m = await polkadotOn((method, params) => (method === "author_submitExtrinsic" ? { result: V.V3.expectHash } : now(method, params)), 4_000);
    const p = issuedPayment(landed);
    // The settle keeps, before it submits, the head the chain validated the extrinsic at; the record's read takes it, and
    // starts after block 95, the position the option states.
    await m.facilitator.settle(p.payload, p.requirements);
    expect([...starts.values()]).toMatchObject([{ validated: 105n }]);
    const read = await m.record.read(p, { deadline: performance.now() + 10_000 });
    expect(landed.expect).toMatchObject({ state: "settled", presented: "no" });
    expect(plain(read.answer)).toEqual(landed.expect);
    // Final: what the settle kept goes.
    expect(starts.size).toBe(0);
    await node!.close();
  });

  it("the option stating a position, the lapse after the era's end, by the head the chain validated the extrinsic at at the claim: pending, absence-unproven, never instrument-live (V4's lapse row)", async () => {
    // Once the era has ended the chain no longer answers the extrinsic valid, so only the head the module kept at the
    // claim proves the era's last block. With it dropped, the read answered an extrinsic that can land no more live.
    const lapse = V.V4.status.find((r) => r.case.startsWith("validation answered valid at 50: the era (64, 42) ends at block 105"))!;
    const bare = ["0x0c040000"];
    let now = rowNode({ ...lapse, finalized: "96", head: "96", raws: bare });
    // The settle's own wait, as `settlerOn` gives it: a shorter one can run out before the settle keeps its start, under
    // a loaded machine, and the read would then answer as though nothing were kept.
    const m = await polkadotOn((method, params) => (method === "author_submitExtrinsic" ? { result: V.V3.expectHash } : now(method, params)), 4_000);
    const p = issuedPayment(lapse);
    await m.facilitator.settle(p.payload, p.requirements);
    // The settle kept the head the chain validated the extrinsic at, block 50, which the read below rests on.
    expect([...starts.values()]).toMatchObject([{ validated: 50n }]);
    now = rowNode({ ...lapse, valid: "invalid", raws: bare });
    const read = await m.record.read(p, { deadline: performance.now() + 10_000 });
    expect(read.answer).toMatchObject({ state: "pending", reason: "absence-unproven", rangeLeft: false });
    await node!.close();
  });
});

/** A node at which V3 validates at block 99 over a finalized head at 98, and, once submitted, lands at index 2 of block 100, its events V4's. */
function landing(submit: () => unknown = () => ({ result: V.V4.block })) {
  const row = { case: "landed", finalized: "98", head: "98", valid: "99", nonceFinal: "0", nonceHead: "0" };
  let submitted = false;
  const before = rowNode(row);
  const after = rowNode({ ...row, finalized: "100", head: "101", nonceFinal: "1", nonceHead: "1" });
  return (method: string, params: unknown[]) => {
    if (method === "author_submitExtrinsic") {
      const answer = submit() as { result?: unknown };
      submitted ||= answer.result !== undefined;
      return answer;
    }
    return submitted ? after(method, params) : before(method, params);
  };
}

describe("the Polkadot module's own answer to a submission", () => {
  it("reads a submission the node answers it has already imported as a submitted one: the same bytes land, and it settles", async () => {
    // The module answered such a refusal invalid_transaction_state, a failure no read showed, for an extrinsic the
    // node held and then included: the refusal says the node has the bytes, not that the payment cannot land.
    const node = landing();
    const m = await polkadotOn((method, params) => {
      if (method !== "author_submitExtrinsic") return node(method, params);
      node(method, params);
      return { error: { code: 1013, message: "Transaction Already Imported" } };
    }, 3_000);
    const p = payment();
    expect(await m.facilitator.settle(p.payload, p.requirements)).toEqual({
      success: true,
      transaction: `${V.V4.block}-${V.V4.index}`,
      network: NETWORK,
      payer: PAYER,
    });
  });
});

describe("lcp's V3 payment through the settler's /supported, /verify and /settle", () => {
  const SUCCESS = { success: true, transaction: `${V.V4.block}-${V.V4.index}`, network: NETWORK, payer: PAYER };
  const submits = () => node!.calls.filter((c) => (c.body as { method: string }).method === "author_submitExtrinsic").length;
  const settle = async (base: string) => (await post(`${base}/settle`, request(payment()))).json;

  it("/supported states the kind: the profile's transfer method, no key and no signer (the payer pays every fee), no zero (the assets pallet emits no event for one), its pairing", async () => {
    const base = await settlerOn(landing());
    const res = await fetch(`${base}/supported`);
    expect(await res.json()).toEqual({
      kinds: [
        {
          x402Version: 2,
          scheme: "exact",
          network: NETWORK,
          extra: { assetTransferMethod: "lcp-assets-remark", key: "none", acceptsZero: [], pairings: ["x402/exact/polkadot/lcp-assets-remark"] },
        },
      ],
      extensions: [],
      signers: { "polkadot:*": [] },
    });
  });

  it("verifies V3 with the payer its events name, settles it with the timepoint V4's block names, and refuses it once settled: a repeat submits nothing", async () => {
    const base = await settlerOn(landing());
    expect((await post(`${base}/verify`, request(payment()))).json).toEqual({ isValid: true, payer: PAYER });
    expect(await settle(base)).toEqual(SUCCESS);
    // The option states no position at issue: the search starts after the finalized head read before the validation,
    // not after the best block validated, which can be a fork; the validated head is kept, which proves the era's last
    // block. The module's state keeps it until a read shows the payment final, which the settle's own read did here.
    const kept = await db!.pool.query<{ key: string; value: unknown }>("SELECT key, value FROM module_state WHERE module = 'polkadot'");
    expect(kept.rows).toEqual([]);
    // x402's exact scheme: a consumed payment is a settlement failure, never a second success.
    expect(await settle(base)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: SUCCESS.transaction, network: NETWORK });
    expect(submits()).toBe(1);
  });

  it("refuses at /verify what rule 5 requires: another call, transfer or method, an immortal era, an extrinsic the chain's validation refuses", async () => {
    let row: StatusRow = { case: "valid", finalized: "98", head: "98", valid: "99", nonceFinal: "0", nonceHead: "0" };
    const base = await settlerOn((method, params) => rowNode(row)(method, params));
    const verdict = async (p: X402Payment) => (await post(`${base}/verify`, request(p))).json;
    const refused = { isValid: false, invalidReason: "invalid_payload" };
    expect(await verdict(payment())).toEqual({ isValid: true, payer: PAYER });
    // The call equal byte for byte to payload.call.
    const call = `${V.V2.expectCall.slice(0, -2)}${V.V2.expectCall.endsWith("64") ? "65" : "64"}`;
    expect(await verdict(payment(V.V3.extrinsic, call))).toEqual(refused);
    // For asset, payTo and amount exactly, under the profile's transfer method.
    for (const change of [{ asset: "1984" }, { payTo: "16SYiSu5tWgdV4sWiaxir7GYEiFfTc9GYnRd34PDGCUMgkmP" }, { amount: "10001" }]) {
      expect([change, await verdict(payment(V.V3.extrinsic, V.V2.expectCall, { ...O, ...change }))]).toEqual([change, refused]);
    }
    for (const extra of [{ assetTransferMethod: "lcp-assets" }, {}]) {
      const answer = await verdict(payment(V.V3.extrinsic, V.V2.expectCall, { ...O, extra }));
      expect([extra, answer]).toEqual([extra, { isValid: false, invalidReason: "invalid_payment_requirements" }]);
    }
    // A mortal era: V3 with its era bytes a502 (after the prefix, 0x84, the address and the signature) replaced by 00,
    // immortal, one byte shorter, so the length prefix is 0x8d03.
    expect(V.V3.extrinsic.slice(204, 208)).toBe("a502");
    expect(await verdict(payment(`0x8d03${V.V3.extrinsic.slice(6, 204)}00${V.V3.extrinsic.slice(208)}`))).toEqual(refused);
    // TaggedTransactionQueue_validate_transaction at the best block answering Ok.
    row = { ...row, valid: "invalid" };
    expect(await verdict(payment())).toEqual({ isValid: false, invalidReason: "invalid_transaction", payer: PAYER });
    expect(submits()).toBe(0);
  });

  it("serves no network whose node answers another genesis: CAIP-2 names a Polkadot chain by its genesis hash", async () => {
    const other = "polkadot:67f9723393ef76214df0118c34bbbd3d";
    const base = await settlerOn(landing(), 4_000, other);
    const there = { ...O, network: other as Network };
    const p = payment(V.V3.extrinsic, V.V2.expectCall, there);
    const res = await post(`${base}/verify`, request({ ...p, payload: { ...p.payload, accepted: there } }));
    expect(res.json).toEqual({ isValid: false, invalidReason: "unexpected_verify_error" });
  });

  it("a submission the node refuses as invalid is not final: unexpected_settle_error with no transaction, and a repeat submits again and settles", async () => {
    // The facilitator this settler grew from stored the refusal as the payment's final answer, so a payment whose
    // submission a node refused could never be settled; nothing was submitted, and the nonce is not consumed.
    let refuse = true;
    const base = await settlerOn(
      landing(() => (refuse ? { error: { code: 1010, message: "Invalid Transaction", data: "Transaction has a bad signature" } } : { result: V.V4.block })),
    );
    expect(await settle(base)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK });
    refuse = false;
    expect(await settle(base)).toEqual(SUCCESS);
    expect(submits()).toBe(2);
  });

  it("reads the lapse once the era's last block is final and holds nothing, by the validated head the record kept at the claim, and answers it settlement_pending: lcp's search proves no absence (V4's lapse row)", async () => {
    // V4's row: validation answered valid at 50, so the era (64, 42) ends at block 105; finalized 110, the nonce not
    // past the signed one, the search to the head whole and empty. Once the era has ended the node no longer answers
    // the extrinsic valid, so only the head kept at the claim proves the era's last block. lcp's search proves no
    // absence (its profile's rule 8), so it answers pending, absence-unproven, and the settler never fails the payment.
    const lapse = V.V4.status.find((r) => r.case.startsWith("validation answered valid at 50: the era (64, 42) ends at block 105"))!;
    expect(lapse).toMatchObject({ position: { number: "95" }, finalized: "110", valid: "50", expect: { state: "pending", reason: "absence-unproven" } });
    const bare = ["0x0c040000"];
    let now = rowNode({ case: "submitted", finalized: "94", head: "94", valid: lapse.valid!, nonceFinal: "0", nonceHead: "0", raws: bare });
    const base = await settlerOn((method, params) => (method === "author_submitExtrinsic" ? { result: V.V3.expectHash } : now(method, params)), 2_000);
    expect(await settle(base)).toEqual({ success: false, errorReason: "settlement_pending", transaction: V.V3.expectHash, network: NETWORK });
    // Kept in the module's state before the submission: the head the chain validated the extrinsic at, 50, and, the
    // option stating no position, the block after the finalized head read then, 94, from which the search starts.
    const kept = await db!.pool.query<{ key: string; value: unknown }>("SELECT key, value FROM module_state WHERE module = 'polkadot'");
    expect(kept.rows).toEqual([{ key: `start:${NETWORK}:${V.V3.expectHash}`, value: { next: { $bigint: "95" }, validated: { $bigint: "50" } } }]);
    now = rowNode({ ...lapse, valid: "invalid", raws: bare });
    // The answer names the extrinsic the settler submitted, by the hash its pending answer named.
    expect(await settle(base)).toEqual({ success: false, errorReason: "settlement_pending", transaction: V.V3.expectHash, network: NETWORK });
    expect(submits()).toBe(1);
  });

  it("answers success, submitting nothing more, once the node shows in a block the extrinsic a pending answer named by its hash (V4's settled row)", async () => {
    // The facilitator this settler grew from answered this repeat success; lcp's read names the landed extrinsic by
    // its timepoint, where the pending answer named its hash (the profile's rule 5).
    const landed = V.V4.status.find((r) => r.case.startsWith("the signer's extrinsic at the signed nonce, found by the search"))!;
    expect(landed.expect).toMatchObject({ state: "settled", transaction: SUCCESS.transaction, presented: "yes" });
    let now = rowNode({ case: "submitted", finalized: "94", head: "94", valid: "50", nonceFinal: "0", nonceHead: "0", raws: ["0x0c040000"] });
    const base = await settlerOn((method, params) => (method === "author_submitExtrinsic" ? { result: V.V3.expectHash } : now(method, params)), 2_000);
    expect(await settle(base)).toEqual({ success: false, errorReason: "settlement_pending", transaction: V.V3.expectHash, network: NETWORK });
    now = rowNode(landed);
    expect(await settle(base)).toEqual(SUCCESS);
    expect(submits()).toBe(1);
  });
});

describe("the module's node reader against lcp's reader conformance fixture", () => {
  // Blocks 6,593,078 and 6,593,079 of Polkadot Asset Hub, either side of its upgrade from statemint 1002004 to 1002005,
  // which added CheckMetadataHash: the state of block 6,593,077 holds 1002004 and that of 6,593,078 1002005, each with
  // its recorded code hash, and its V14 metadata from lcp's store. The node answers each header with its parent, and the
  // runtime, code hash and metadata of each state; the runtimes' `apis` were not recorded, so it names version 1 of the
  // Metadata API, constructed, and the reader reads `state_getMetadata`, whose answers the store holds.
  const [first, second] = STORE.readerConformance.rows;
  const states = new Map([
    [first!.parent.hash, first!],
    [first!.block.hash, second!],
  ]);
  const headers = new Map([
    [first!.block.hash, first!.parent.hash],
    [second!.block.hash, second!.parent.hash],
  ]);
  const answer = (method: string, params: unknown[]): unknown => {
    const at = params[params.length - 1] as string;
    const held = states.get(at);
    if (method === "chain_getHeader" && headers.has(at)) return { result: { number: "0x1", parentHash: headers.get(at) } };
    if (held === undefined) return { error: { code: -32601, message: `no stub for ${method} ${JSON.stringify(params)}` } };
    if (method === "state_getRuntimeVersion") return { result: { specName: held.runtime.specName, specVersion: held.runtime.specVersion, apis: [["0x37e397fc7c91f5e4", 1]] } };
    if (method === "state_getStorageHash" && params[0] === "0x3a636f6465") return { result: held.runtime.codeHash };
    if (method === "state_getMetadata") return { result: stored(held.metadata).hex };
    return { error: { code: -32601, message: `no stub for ${method} ${JSON.stringify(params)}` } };
  };

  it("names for each block the runtime its parent's state holds, and its metadata; for the runtime after a block, its own state's", async () => {
    node = await rpcNode(answer);
    const reader = nodeReader({ network: NETWORK as never, rpc: node.url }, () => ({ deadline: performance.now() + 10_000 }));
    for (const r of [first!, second!]) {
      expect([r.case, await reader.runtime(r.block.hash as `0x${string}`)]).toEqual([r.case, r.runtime]);
      expect([r.case, await reader.metadata(r.block.hash as `0x${string}`)]).toEqual([r.case, stored(r.metadata).hex]);
    }
    expect(await reader.runtime({ after: first!.block.hash as `0x${string}` })).toEqual(second!.runtime);
    // Each state was read at the hash of the block's parent: never at the block's own hash for the block.
    const at = node.calls.flatMap((c) => {
      const { method, params } = c.body as { method: string; params: unknown[] };
      return method.startsWith("state_") ? [params[params.length - 1]] : [];
    });
    expect(new Set(at)).toEqual(new Set([first!.parent.hash, first!.block.hash]));
  });
});

describe("the module's reads of a runtime's metadata", () => {
  const rowOf = (start: string) => V.V4.status.find((r) => r.case.startsWith(start))!;
  const methodsOf = (from: number) =>
    node!.calls.slice(from).map((c) => {
      const { method, params } = c.body as { method: string; params: unknown[] };
      return method === "state_call" ? `${method} ${String(params[0])}` : method;
    });

  it("a refusal of Metadata_metadata_versions that is no answer, a rate limit, is a read that failed: the search holds at the block, never reading it by V14", async () => {
    // V4's row of a v5 general transaction another account signed in block 100 (P4, of extension version 1), every
    // state holding statemint 2007000, whose version's apis name the Metadata API at version 2; the node refuses
    // Metadata_metadata_versions at each state as a rate limit does, and would serve the runtime's V14, which describes
    // extension version 0 alone, by state_getMetadata.
    const row = rowOf("validation answered valid at 50, finalized 110, the nonce not past the signed one; block 100 holds a v5 general transaction");
    const at2007000 = stored("statemint-2007000-v14");
    const base = rowNode(row);
    const m = await polkadotOn((method, params) => {
      if (params.length === 0 || (method === "state_call" && params.length < 3)) return base(method, params);
      if (method === "state_getRuntimeVersion") return { result: { ...RECORDED_VERSION, specVersion: 2007000 } };
      if (method === "state_getStorageHash") return { result: at2007000.runtime.codeHash };
      if (method === "state_call" && params[0] === "Metadata_metadata_versions") return { error: { code: -32000, message: "rate limited" } };
      if (method === "state_getMetadata") return { result: at2007000.hex };
      return base(method, params);
    });
    const read = await m.record.read(issuedPayment(row), { deadline: performance.now() + 10_000 });
    // The search holds at block 100, after its bare item, and the next read reads it again, with range left (read-status
    // rule 13); the lapse, whose reference the same refusal leaves unconfirmed, is not answered.
    expect(plain(read.answer)).toEqual({ state: "pending", reason: "instrument-live", search: { next: "100", skip: 1, validated: "50" }, rangeLeft: true, foreign: [] });
    expect(methodsOf(0)).not.toContain("state_getMetadata");
  });

  it("a second read of a payment through the module parses no metadata again: one reader for the node, whose cache holds each runtime's", async () => {
    const row = rowOf("the signer's extrinsic at the signed nonce, found by the search at block 100, finalized");
    const m = await polkadotOn(rowNode(row));
    const first = await m.record.read(issuedPayment(row), { deadline: performance.now() + 10_000 });
    const before = node!.calls.length;
    const second = await m.record.read(issuedPayment(row), { deadline: performance.now() + 10_000 });
    expect([plain(first.answer), plain(second.answer)]).toEqual([row.expect, row.expect]);
    const again = methodsOf(before);
    expect(again.filter((x) => x.startsWith("state_call Metadata_") || x === "state_getMetadata")).toEqual([]);
  });

  it("a node that answers it no longer holds the state a block was executed in: history-gap, never transport", async () => {
    // The node's refusal of a read of pruned state, `sc-client-db`'s "State already discarded for" the block (its
    // wording, not observed from a public endpoint, every one of which is an archive), for block 99's state, the state
    // V4's block 100, holding the signer's extrinsic alone, was executed in.
    const row: StatusRow = { case: "pruned", position: { number: "99", hash: hashAt(99) }, finalized: "100", head: "100", nonceFinal: "0", nonceHead: "0", raws: [V.V4.raw[V.V4.index]!] };
    const base = rowNode(row);
    const m = await polkadotOn((method, params) =>
      method.startsWith("state_") && params.length > 0 && heightOfHash(params[params.length - 1]) === 99
        ? { error: { code: 4003, message: `Client error: UnknownBlock: State already discarded for ${hashAt(99)}` } }
        : base(method, params),
    );
    const read = await m.record.read(issuedPayment(row), { deadline: performance.now() + 10_000 });
    expect(plain(read.answer)).toEqual({ state: "unreadable", reason: "history-gap", foreign: [] });
  });
});
