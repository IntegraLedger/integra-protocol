/**
 * Rule 5 of `x402/exact/polkadot/lcp-assets-remark` against one network's RPC node: `/verify` decodes the extrinsic
 * with the network's runtime metadata, checks its call against the requirements and asks the node to validate it;
 * `/settle` repeats that, submits, and reads the payment by lcp's read until it is final. Which payments were already
 * settled is the settler's record, not the rail's: the rail keeps no row.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { ApiPromise } from "@polkadot/api";
import type { ApiOptions } from "@polkadot/api/types";
import { pairingOf } from "@integraledger/lcp";
import { isRefusal } from "@integraledger/lcp/core";
import {
  exactPolkadotRemark,
  extrinsicHash,
  ss58Decode,
  type PolkadotCursor,
  type PolkadotNetwork,
  type PolkadotReader,
  type PolkadotState,
  type PolkadotStatus,
} from "@integraledger/lcp/polkadot";
import { positionOf } from "@integraledger/lcp/x402";
import {
  failed,
  invalid,
  isObject,
  pending,
  type FacilitatorRequest,
  type InvalidReason,
  type OperatorLog,
  type SettleAnswer,
  type VerifyAnswer,
} from "../../answers.js";
import { NODE_MAX_BYTES, NODE_TIMEOUT_MS, NodeError, Slots, isSpent, postJson, sleep, within, type Spent } from "../../http.js";
import { settleReason, unexpectedSettle, unexpectedVerify } from "../../unexpected.js";

export interface PolkadotNode {
  network: PolkadotNetwork;
  rpc: string;
}

const POLL_MS = 1_000;
/**
 * The longest a metadata load may take. Each of its calls is bounded by the node call bound and by the time the load
 * has left, and a call the load has no time left for is not sent: a load given up at this bound has no call in flight
 * and sends no further call.
 */
const INIT_TIMEOUT_MS = 30_000;
/** `TransactionSource::External`. */
const EXTERNAL = "02";
/**
 * How many `chain_getBlock` reads, each bounded by the runtime's `System.BlockLength`, run at once in this process:
 * for Polkadot Asset Hub's runtime 2005000, at most 4 × 28,504,064 = 114,016,256 bytes of block answers.
 */
export const BLOCK_READS = 4;
/** The slots of `BLOCK_READS`, shared by every network and every scan in this process. */
export const blockReads = new Slots(BLOCK_READS);
/** The JSON-RPC error `author_submitExtrinsic` gives for an extrinsic already in the pool. */
const ALREADY_IMPORTED = 1013;
/** The JSON-RPC error for an extrinsic the pool refuses as invalid; its message or data names the reason. */
const INVALID_TRANSACTION = 1010;
/** The JSON-RPC error for an extrinsic the pool has recently seen and will not take again for a while. */
const TEMPORARILY_BANNED = 1012;
/**
 * `InvalidTransaction`'s variants (sp-runtime `transaction_validity.rs`) that show the extrinsic as signed can never be
 * taken: its nonce used (`Stale`), its signed payload no longer verifying (`BadProof`), its era's birth block gone
 * (`AncientBirthBlock`).
 */
const STALE = 3;
const BAD_PROOF = 4;
const ANCIENT_BIRTH_BLOCK = 5;

type Provider = NonNullable<ApiOptions["provider"]>;

/** No slot of `blockReads` came free before the pass's deadline, so block `n` was not read. */
class NoBlockReadSlot extends Error {
  constructor(n: number) {
    super(`block ${n}: no block read slot before the deadline`);
  }
}

/** A JSON-RPC error answer: the node read the call and refused it. */
class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data: string,
  ) {
    super(message);
  }
}

/**
 * True when a refused submission says the node has already seen the extrinsic or its nonce (already in the pool,
 * temporarily banned, or an outdated nonce): the payment's replay primitive, the payer's nonce, is consumed.
 */
function seenBefore(e: RpcError): boolean {
  if (e.code === ALREADY_IMPORTED || e.code === TEMPORARILY_BANNED) return true;
  return e.code === INVALID_TRANSACTION && /outdated|stale/i.test(`${e.message} ${e.data}`);
}

async function rpc(url: string, method: string, params: unknown[], timeoutMs?: number, maxBytes?: number): Promise<unknown> {
  const answer = await postJson(url, { jsonrpc: "2.0", id: 1, method, params }, timeoutMs, maxBytes);
  if (!isObject(answer)) throw new NodeError("malformed", true, `${method}: not a JSON-RPC answer`);
  const error = answer["error"];
  if (isObject(error)) {
    const data = error["data"] === undefined ? "" : String(error["data"]);
    throw new RpcError(typeof error["code"] === "number" ? error["code"] : 0, String(error["message"]), data);
  }
  return answer["result"];
}

/**
 * A provider for `@polkadot/api`, with no subscriptions, for one metadata load that ends at `deadline` (on
 * `performance.now()`). Every call is one JSON-RPC POST bounded by the node call bound and by the time left before
 * `deadline`; once `deadline` has passed, a call is not sent and fails as `spent`. `@polkadot/api` goes on with a
 * load's calls once its caller stops waiting for the load; this bound ends them, so a load given up at its deadline has
 * no call in flight and sends no further call.
 */
function boundedProvider(url: string, deadline: number): Provider {
  const provider = {
    hasSubscriptions: false,
    isClonable: false,
    isConnected: true,
    clone(): Provider {
      return boundedProvider(url, deadline);
    },
    async connect(): Promise<void> {},
    async disconnect(): Promise<void> {},
    on(): () => void {
      return () => {};
    },
    send<T>(method: string, params: unknown[]): Promise<T> {
      const left = deadline - performance.now();
      if (left <= 0) return Promise.reject(new NodeError("spent", false, method));
      return rpc(url, method, params, left) as Promise<T>;
    },
    subscribe(): Promise<number | string> {
      return Promise.reject(new Error("subscriptions are not used"));
    },
    unsubscribe(): Promise<boolean> {
      return Promise.resolve(false);
    },
  };
  return provider as unknown as Provider;
}

function hexOf(b: Uint8Array): string {
  return Buffer.from(b).toString("hex");
}

/** The storage key of the runtime's code, `:code`. */
const CODE_KEY = "0x3a636f6465";

/**
 * The most bytes a metadata answer may take: 16 MiB, past a node's own cap on any answer it sends, 15 MiB unless its
 * operator raises it (polkadot-sdk at polkadot-stable2611, `substrate/client/cli/src/config.rs:56`), so no metadata a
 * node serves is refused here; the largest measured is about 1.5 MB of hex.
 */
const METADATA_ANSWER_BYTES = 16 * 1024 * 1024;

/** A SCALE `Compact<u32>` at the start of `b`: its value and the bytes it takes; undefined where `b` holds none. */
function compactU32(b: Buffer): { value: number; size: number } | undefined {
  const first = b[0];
  if (first === undefined) return undefined;
  const mode = first & 3;
  if (mode === 0) return { value: first >> 2, size: 1 };
  if (mode === 1) return b.length < 2 ? undefined : { value: b.readUInt16LE(0) >> 2, size: 2 };
  if (mode === 2) return b.length < 4 ? undefined : { value: b.readUInt32LE(0) >>> 2, size: 4 };
  return first === 3 && b.length >= 5 ? { value: b.readUInt32LE(1), size: 5 } : undefined;
}

/**
 * The metadata versions `Metadata_metadata_versions` lists, a SCALE `Vec<u32>`; undefined for an answer that is not
 * one. The unstable version, `u32::MAX`, is among them on some runtimes (polkadot-sdk at polkadot-stable2611,
 * `substrate/primitives/metadata-ir/src/lib.rs:50`), and is never asked for.
 */
function versionsOf(answer: unknown): number[] | undefined {
  if (!isLowerHex(answer)) return undefined;
  const b = Buffer.from(answer.slice(2), "hex");
  const count = compactU32(b);
  if (count === undefined || b.length !== count.size + 4 * count.value) return undefined;
  return Array.from({ length: count.value }, (_, i) => b.readUInt32LE(count.size + 4 * i));
}

/**
 * The metadata `Metadata_metadata_at_version` answers, an `Option<OpaqueMetadata>`: `0x01`, a compact length, and that
 * many bytes, given as hex; undefined for `None` or any answer that is not one.
 */
function optionalMetadata(answer: unknown): `0x${string}` | undefined {
  if (!isLowerHex(answer) || !answer.startsWith("0x01")) return undefined;
  const b = Buffer.from(answer.slice(4), "hex");
  const length = compactU32(b);
  if (length === undefined || length.value !== b.length - length.size) return undefined;
  return `0x${b.subarray(length.size).toString("hex")}`;
}

function isLowerHex(v: unknown): v is string {
  return typeof v === "string" && /^0x(?:[0-9a-f]{2})+$/.test(v);
}

/** The id of the runtime's `Metadata` API in a runtime version's `apis`: BLAKE2b-64 of `Metadata`. */
const METADATA_API = "0x37e397fc7c91f5e4";

/**
 * The version of the runtime's `Metadata` API its version's `apis` names, 0 where it names none; a version whose `apis`
 * is no list of `[id, version]` is no answer the node gives. Version 2 added `Metadata_metadata_versions` and
 * `Metadata_metadata_at_version` (polkadot-sdk at polkadot-stable2611, `substrate/primitives/api/src/lib.rs:846-860`).
 */
function metadataApiOf(version: unknown): number {
  const apis = isObject(version) ? version["apis"] : undefined;
  if (!Array.isArray(apis)) throw new NodeError("malformed", true, "state_getRuntimeVersion: apis");
  const entry = apis.find((a) => Array.isArray(a) && a[0] === METADATA_API) as unknown[] | undefined;
  if (entry === undefined) return 0;
  if (!Number.isSafeInteger(entry[1])) throw new NodeError("malformed", true, "state_getRuntimeVersion: apis");
  return entry[1] as number;
}

/**
 * The node's answer that the runtime it ran has no `Metadata_metadata_versions`, as a node answers a runtime below the
 * API's version 2 (measured at Polkadot Asset Hub's block 1,000,000: code 4003, "Exported method
 * Metadata_metadata_versions is not found"): the only error the metadata read takes as an answer.
 */
function versionsNotFound(e: unknown): boolean {
  return e instanceof RpcError && e.code === 4003 && /Exported method Metadata_metadata_versions is not found/.test(e.message);
}

/**
 * A node's refusal of a read of state it no longer holds, a pruned node's (`sc-client-db`'s "State already discarded
 * for" the block): the reader answers it does not hold that state, null.
 */
function stateDiscarded(e: unknown): boolean {
  return e instanceof RpcError && /State already discarded/.test(`${e.message} ${e.data}`);
}

/** The read a node's reader serves: the network's metadata checked for the payment, and the read's deadline. */
interface Reading {
  readonly c?: Checked;
  readonly deadline: number;
}

function blockNumber(header: unknown): number | undefined {
  const n = isObject(header) ? header["number"] : undefined;
  if (typeof n === "number") return n;
  if (typeof n === "string" && /^0x[0-9a-f]+$/i.test(n)) return Number.parseInt(n, 16);
  return undefined;
}

/**
 * The runtime's bounds, from its metadata. `blockAnswerBytes` is the most bytes a `chain_getBlock` answer can take for
 * a block within `System.BlockLength`: an extrinsic of n encoded bytes (n >= 2: its length prefix and its version
 * byte) is at most 2n + 5 JSON characters (`"0x…",`), so the body's largest class limit L takes at most 9L/2; a
 * header digest item of n >= 1 bytes takes at most 7n, within `maxHeaderSize`; and `NODE_MAX_BYTES` more holds the
 * header's fixed fields and the JSON-RPC envelope. `blockHashCount` is `System.BlockHashCount`.
 */
interface RuntimeBounds {
  blockAnswerBytes: number;
  blockHashCount: number;
}

function isCount(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/** `System.BlockLength` and `System.BlockHashCount` from the metadata; undefined when either is missing or malformed. */
function runtimeBounds(api: ApiPromise): RuntimeBounds | undefined {
  const system = api.consts["system"];
  const length = system?.["blockLength"]?.toJSON();
  const count = Number(system?.["blockHashCount"]?.toString());
  if (!isObject(length) || !isObject(length["max"]) || !isCount(count) || count === 0) return undefined;
  const classes = [length["max"]["normal"], length["max"]["operational"], length["max"]["mandatory"]];
  if (!classes.every(isCount)) return undefined;
  const header = length["maxHeaderSize"];
  const headerBytes = isCount(header) ? header : 0;
  const body = Math.max(...classes);
  return { blockAnswerBytes: NODE_MAX_BYTES + Math.ceil((9 * body) / 2) + 7 * headerBytes, blockHashCount: count };
}

interface EventRecordLike {
  phase: { isApplyExtrinsic: boolean; asApplyExtrinsic: { toNumber(): number } };
  event: { section: string; method: string; data: readonly { toString(): string; toHex(): string; toPrimitive(): unknown }[] };
}

/** An extrinsic that passed every check that does not ask the node about chain state. */
interface Checked {
  network: PolkadotNetwork;
  api: ApiPromise;
  hex: string;
  id: string;
  payer: string;
  era: { birth(current: number): number; death(current: number): number };
  /** The storage key of `System.Events`. */
  eventsKey: string;
  bounds: RuntimeBounds;
}

/** What rule 5 checks from the request alone: the lcp profile, the requirements, and the extrinsic's hash. */
interface Local {
  node: PolkadotNode;
  extrinsic: string;
  call: string;
  id: string;
  /** The option's asset id, amount and `payTo` account, as hex, which the call's transfer must name exactly. */
  asset: bigint;
  amount: bigint;
  dest: string;
}

/**
 * Where the rail keeps what the read of each extrinsic it submits starts with (`startAt`), by network and extrinsic
 * hash: durable, so that a read after a restart has it too. The settler's module state is one.
 */
export interface PolkadotStarts {
  get(key: string): Promise<unknown>;
  /** Writes `value` only where nothing is kept under `key`, as the module state's `swap` from no value does. */
  swap(key: string, expected: undefined, value: unknown): Promise<boolean>;
  delete(key: string): Promise<void>;
}

/** What `starts` keeps an extrinsic's start under. */
function startKey(network: string, id: string): string {
  return `start:${network}:${id}`;
}

/** What the read of a payment starts with, as `starts` gives it back; undefined where it is not one. */
function startOf(v: unknown): PolkadotCursor | undefined {
  if (typeof v !== "object" || v === null) return undefined;
  const { next, validated } = v as Record<string, unknown>;
  return typeof next === "bigint" && typeof validated === "bigint" ? { next, validated } : undefined;
}

export function createPolkadot(nodes: readonly PolkadotNode[], settleWaitMs: number, log: OperatorLog, starts?: PolkadotStarts) {
  const byNetwork = new Map(nodes.map((n) => [n.network as string, n]));
  const apis = new Map<string, Promise<ApiPromise>>();
  /** The fields that name a payment in an operator entry: the payer once the extrinsic is decoded. */
  const about = (c: { network: string; id: string; payer?: string }) => ({
    network: c.network,
    ...(c.payer === undefined ? {} : { payer: c.payer }),
    transaction: c.id,
  });
  /**
   * `unexpected_verify_error` for an answer to `call` this facilitator cannot read: a `node-call-failed` entry whose
   * cause is a `malformed` NodeError naming the part it cannot read.
   */
  const malformed = (c: { network: string; id: string; payer?: string }, call: string, part: string) =>
    unexpectedVerify(
      log,
      { event: "node-call-failed", ...about(c), call },
      new NodeError("malformed", true, `${call}: ${part}`),
    );
  /** The entry for a settle whose deadline, `settleWaitMs` after its request, passed before `before`. */
  const deadlinePassed = (c: { network: string; id: string; payer?: string }, before: string) => ({
    event: "settle-deadline-passed",
    ...about(c),
    before,
    settleWaitMs,
  });
  /**
   * `unexpected_verify_error` for a `/verify` step whose own bound left no time for its call `call`: the call was not
   * sent, and the entry is a failed call's, its cause a `spent` NodeError.
   */
  const notSent = (c: { network: string; id: string; payer?: string }, call: string) =>
    unexpectedVerify(log, { event: "node-call-failed", ...about(c), call }, new NodeError("spent", false, call));
  /**
   * The network's metadata, loaded once and loaded again when the node's runtime version changes, within `timeoutMs`:
   * the version read, the wait for a load another request started, and the wait for a new load. One failed load is one
   * failure, with one operator entry. A load that fails while the request that started it waits is that request's
   * failure, which it reports; one that fails once that request has stopped waiting goes to the operator log from the
   * handler below, with that request's payment `fields` and the load's cause. Once `timeoutMs` is spent, a new load is
   * not started and a load in flight is not waited for: that is a `spent` NodeError.
   */
  async function apiFor(node: PolkadotNode, fields: Record<string, string>, timeoutMs: number): Promise<ApiPromise> {
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    const version = await rpc(node.rpc, "state_getRuntimeVersion", [], timeoutMs);
    const spec = isObject(version) ? version["specVersion"] : undefined;
    if (typeof spec !== "number") throw new NodeError("malformed", true, "state_getRuntimeVersion: no specVersion");
    let loading = apis.get(node.network);
    if (loading !== undefined) {
      // A load that failed has gone to the operator log, from the request that started it or from the handler below;
      // a new one is made.
      // With no time left, a load in flight ends the wait at once: this request sends nothing.
      const spent = left() <= 0;
      const api = await within(loading.catch(() => undefined), left()).catch((e: unknown) => {
        throw spent ? new NodeError("spent", false, "metadata") : e;
      });
      if (api !== undefined && api.runtimeVersion.specVersion.toNumber() === spec) return api;
      apis.delete(node.network);
      void api?.disconnect();
    }
    if (left() <= 0) throw new NodeError("spent", false, "metadata");
    const fresh = load(node);
    apis.set(node.network, fresh);
    let waiting = true;
    // Registered before the wait below, so a failure that ends the wait reaches this handler while `waiting` holds.
    fresh.catch((e: unknown) => {
      if (apis.get(node.network) === fresh) apis.delete(node.network);
      if (!waiting) log({ event: "node-call-failed", ...fields, call: "metadata" }, e);
    });
    try {
      return await within(fresh, left());
    } finally {
      waiting = false;
    }
  }

  /**
   * The network's metadata, loaded through a provider whose calls end at the load's deadline, `INIT_TIMEOUT_MS` after
   * the load starts. The load is given up at that deadline: it has no call in flight then and sends none after it, and
   * a later request starts a fresh load.
   */
  async function load(node: PolkadotNode): Promise<ApiPromise> {
    const deadline = performance.now() + INIT_TIMEOUT_MS;
    const api = new ApiPromise({ provider: boundedProvider(node.rpc, deadline), noInitWarn: true, initWasm: false });
    try {
      await within(api.isReadyOrError, deadline - performance.now());
    } catch (e) {
      void api.disconnect();
      throw e;
    }
    if (api.genesisHash.toHex().slice(2, 34) !== node.network.slice("polkadot:".length)) {
      void api.disconnect();
      throw new Error(`the node at ${node.network} serves another chain`);
    }
    return api;
  }

  /** The checks of rule 5 that read nothing from the node. */
  async function local(r: FacilitatorRequest): Promise<Local | InvalidReason> {
    const req = r.paymentRequirements;
    const node = byNetwork.get(req.network);
    if (node === undefined) return "invalid_network";
    if (pairingOf(req as never) !== "x402/exact/polkadot/lcp-assets-remark") return "invalid_payment_requirements";
    const { extrinsic, call } = r.paymentPayload.payload;
    if (!isLowerHex(extrinsic) || !isLowerHex(call)) return "invalid_payload";
    const bound = await exactPolkadotRemark.bound({ x402Version: 2, accepted: req as never, payload: { extrinsic, call } } as never);
    if (typeof bound !== "string") return "invalid_payload";
    const dest = ss58Decode(req.payTo);
    if (isRefusal(dest)) return "invalid_payload";
    return {
      node,
      extrinsic,
      call,
      id: extrinsicHash(Buffer.from(extrinsic.slice(2), "hex")),
      asset: BigInt(req.asset),
      dest: hexOf(dest),
      amount: BigInt(req.amount),
    };
  }

  /**
   * The checks of rule 5 that decode the extrinsic with the network's metadata, within `timeoutMs`. A metadata read that
   * `timeoutMs` leaves no time for is not made, and the answer is `{ spent: "metadata" }`.
   */
  async function decode(l: Local, timeoutMs: number): Promise<Checked | InvalidReason | Spent> {
    const fields = about({ network: l.node.network, id: l.id });
    let api: ApiPromise;
    try {
      api = await apiFor(l.node, fields, timeoutMs);
    } catch (e) {
      if (isSpent(e)) return { spent: "metadata" };
      return unexpectedVerify(log, { event: "node-call-failed", ...fields, call: "metadata" }, e);
    }
    let xt;
    try {
      xt = api.createType("Extrinsic", l.extrinsic);
    } catch {
      // The payer's own extrinsic bytes do not decode: refused `invalid_payload` to the client that sent them.
      return "invalid_payload";
    }
    if (!xt.isSigned || xt.type !== 4 || xt.toHex() !== l.extrinsic || xt.method.toHex() !== l.call) return "invalid_payload";
    const calls = xt.method.args[0] as unknown as readonly { section: string; method: string }[] | undefined;
    if (
      xt.method.section !== "utility" ||
      xt.method.method !== "batchAll" ||
      !Array.isArray(calls) ||
      calls.length !== 2 ||
      calls[0]!.section !== "assets" ||
      calls[0]!.method !== "transferKeepAlive" ||
      calls[1]!.section !== "system" ||
      calls[1]!.method !== "remarkWithEvent"
    ) {
      return "invalid_payload";
    }
    // The transfer, as the network's metadata decodes it, for the option's asset, `payTo` and amount exactly.
    // `@polkadot/api` gives a compact as a codec with `toBigInt`, and a `MultiAddress` as an enum: its variant's name as
    // `type`, its value as `value`.
    type Arg = { toBigInt?(): bigint; type?: unknown; value?: { toHex?(): string } } | undefined;
    const [id, target, amount] = (calls[0] as unknown as { args: readonly Arg[] }).args;
    if (id?.toBigInt?.() !== l.asset || amount?.toBigInt?.() !== l.amount || target?.type !== "Id" || target.value?.toHex?.() !== `0x${l.dest}`) {
      return "invalid_payload";
    }
    if (!xt.era.isMortalEra) return "invalid_payload";
    const payer = xt.signer.toString();
    const decoded = { network: l.node.network, id: l.id, payer };
    const eventsKey = api.query["system"]?.["events"]?.key();
    if (eventsKey === undefined) return malformed(decoded, "metadata", "System.Events");
    const bounds = runtimeBounds(api);
    if (bounds === undefined) return malformed(decoded, "metadata", "System.BlockLength, System.BlockHashCount");
    return {
      network: l.node.network,
      api,
      hex: l.extrinsic,
      id: l.id,
      payer,
      era: xt.era.asMortalEra,
      eventsKey,
      bounds,
    };
  }

  /**
   * The last block that can include the extrinsic, for a block `at` from its era's birth to that last block: the era's
   * last block, and no later than `BlockHashCount` + 1 blocks after its birth. Each block's execution keeps the hashes of
   * the `BlockHashCount` + 1 blocks before it in `System.BlockHash`, and `CheckMortality` refuses an extrinsic whose
   * birth block's hash is not there.
   */
  function lastBlock(c: Checked, at: number): number {
    const birth = c.era.birth(at);
    return Math.min(c.era.death(at) - 1, birth + c.bounds.blockHashCount + 1);
  }

  /**
   * `TaggedTransactionQueue_validate_transaction` at the best block, within `timeoutMs`: the best block's height, at which
   * the chain answered the extrinsic valid. A call `timeoutMs` leaves no time for is not sent, and the answer names it.
   */
  async function validate(
    c: Checked,
    timeoutMs = 3 * NODE_TIMEOUT_MS,
  ): Promise<{ best: number } | InvalidReason | Spent> {
    const url = byNetwork.get(c.network)!.rpc;
    const deadline = performance.now() + timeoutMs;
    const left = () => deadline - performance.now();
    let best: unknown;
    let header: unknown;
    let validity: unknown;
    let call = "chain_getBlockHash";
    try {
      best = await rpc(url, call, [], left());
      if (!isLowerHex(best) || best.length !== 66) return malformed(c, call, "the block hash");
      call = "chain_getHeader";
      header = await rpc(url, call, [best], left());
      call = "state_call";
      validity = await rpc(
        url,
        call,
        ["TaggedTransactionQueue_validate_transaction", `0x${EXTERNAL}${c.hex.slice(2)}${best.slice(2)}`, best],
        left(),
      );
    } catch (e) {
      if (isSpent(e)) return { spent: call };
      return unexpectedVerify(log, { event: "node-call-failed", ...about(c), call }, e);
    }
    const height = blockNumber(header);
    if (height === undefined) return malformed(c, "chain_getHeader", "number");
    if (typeof validity !== "string") return malformed(c, "state_call", "the validity");
    if (!validity.startsWith("0x00")) return "invalid_transaction";
    return { best: height };
  }

  async function verify(r: FacilitatorRequest): Promise<VerifyAnswer> {
    const l = await local(r);
    if (typeof l === "string") return invalid(l);
    const c = await decode(l, INIT_TIMEOUT_MS);
    if (typeof c === "string") return invalid(c);
    if ("spent" in c) return invalid(notSent({ network: l.node.network, id: l.id }, c.spent));
    const v = await validate(c);
    if (typeof v === "string") return invalid(v, c.payer);
    if ("spent" in v) return invalid(notSent(c, v.spent), c.payer);
    return { isValid: true, payer: c.payer };
  }

  /**
   * The finalized head's height, read before `deadline`. Undefined when a read fails or the header names no number, a
   * node answer this facilitator cannot read; either is a `node-call-failed` entry with the call. A read `deadline`
   * leaves no time for is not sent, and the answer names it.
   */
  async function finalizedHeight(c: Checked, url: string, deadline: number): Promise<number | undefined | Spent> {
    let call = "chain_getFinalizedHead";
    try {
      const hash = await rpc(url, call, [], deadline - performance.now());
      call = "chain_getHeader";
      const height = blockNumber(await rpc(url, call, [hash], deadline - performance.now()));
      if (height === undefined) throw new NodeError("malformed", true, `${call}: number`);
      return height;
    } catch (e) {
      if (isSpent(e)) return { spent: call };
      log({ event: "node-call-failed", ...about(c), call }, e);
      return undefined;
    }
  }

  /** The reader of each network's node, kept for the rail's life (`nodeReader`). */
  const readers = new Map<string, PolkadotReader>();
  /** The read each reader's call is part of. */
  const reading = new AsyncLocalStorage<Reading>();
  const readerFor = (network: string): PolkadotReader => {
    let r = readers.get(network);
    if (r === undefined) {
      r = nodeReader(byNetwork.get(network)!, () => {
        const now = reading.getStore();
        if (now === undefined) throw new Error("a Polkadot node read outside a read");
        return now;
      });
      readers.set(network, r);
    }
    return r;
  };

  /**
   * lcp's read of the payment, the act `payment` at the final mark, `finalized`, resuming from `search`, the search
   * position an earlier answer returned, or else starting after the position at issue the option states. `start` is what
   * `settle` read before it submitted the extrinsic and kept (`startAt`, `kept`): the head at which the chain answered
   * the extrinsic valid, which proves the era's last block and no later read of an ended era gives again; and a block,
   * taken as the search's start only where the option states no position, a place to start and never a bound. lcp's
   * read then makes no search without a search position (read-status rule 18), and finds a landed extrinsic by that
   * search alone, so that a payment that landed would never be named. Such a search states no absence but as unproven,
   * so what it leaves unread, the blocks before the submission, is never answered as a failure, and it proves nothing.
   * A
   * request whose payment the form's checks refuse, or that lcp's `reference` or `bound` refuses, is read as nothing:
   * `unreadable`, `unparseable`. One whose metadata cannot be loaded is `unreadable`, `transport`.
   */
  async function status(r: FacilitatorRequest, deadline: number, start?: PolkadotCursor, search?: unknown): Promise<PolkadotStatus> {
    const l = await local(r);
    if (typeof l === "string") return { state: "unreadable", reason: "unparseable", foreign: [] };
    const c = await decode(l, deadline - performance.now());
    if (typeof c === "string") return { state: "unreadable", reason: "unparseable", foreign: [] };
    if ("spent" in c) return { state: "unreadable", reason: "transport", foreign: [] };
    return read(c, r, deadline, start, search);
  }

  async function read(c: Checked, r: FacilitatorRequest, deadline: number, start?: PolkadotCursor, search?: unknown): Promise<PolkadotStatus> {
    const ref = await exactPolkadotRemark.reference(r.paymentPayload as never, r.paymentRequirements as never);
    const h = await exactPolkadotRemark.bound(r.paymentPayload as never);
    if (isRefusal(ref) || isRefusal(h)) return { state: "unreadable", reason: "unparseable", foreign: [] };
    // The search's start is the block after the position the option states, never a block read at the claim.
    const begun = start === undefined || ref.position === undefined ? start : { ...start, next: ref.position.number + 1n };
    const resume = search ?? begun;
    // The node's one reader, so that lcp parses each runtime's metadata once (its cache is the reader's); this read's
    // deadline and checked metadata reach its calls through `reading`.
    return reading.run({ c, deadline }, () =>
      exactPolkadotRemark.status({ ...ref, h }, readerFor(c.network), {
        act: "payment",
        finality: "finalized",
        ...(resume === undefined ? {} : { search: resume as never }),
      }),
    );
  }

  /**
   * Reads the payment by lcp's read every second until `deadline`, from `start` (`status`), answering with the first
   * final answer: success once lcp's read settles the extrinsic presented at the finalized head, naming its
   * timepoint, and `invalid_transaction_state` naming the transaction once it answers `failed`. Each live answer's
   * search position is where the next read resumes. Once `deadline` has passed, nothing is read: the answer is pending
   * with the extrinsic's hash. Submits nothing.
   */
  async function watch(c: Checked, r: FacilitatorRequest, start: PolkadotCursor | undefined, deadline: number): Promise<SettleAnswer> {
    let search: PolkadotCursor | undefined;
    for (;;) {
      if (deadline - performance.now() <= 0) return pending(c.id, c.network);
      const st = await read(c, r, deadline, start, search);
      if (st.state === "settled" && st.presented === "yes") {
        await forget(c.network, c.id);
        return { success: true, transaction: st.transaction, network: c.network, payer: c.payer };
      }
      if (st.state === "failed") {
        await forget(c.network, c.id);
        log({ event: "settlement-failed", ...about(c), why: st.reason, ...(st.transaction === undefined ? {} : { at: st.transaction }) });
        return failed("invalid_transaction_state", st.transaction ?? c.id, c.network);
      }
      if (st.state === "pending" && st.search !== undefined) search = st.search;
      if (performance.now() + POLL_MS > deadline) return pending(c.id, c.network);
      await sleep(POLL_MS);
    }
  }

  /**
   * Submits, then reads the payment until `deadline`. A refusal that says the node has already seen the extrinsic or
   * its nonce is read as a submission is: the node holding the same bytes, or having included them, they can still land
   * or have landed, and a nonce another extrinsic took is shown only by lcp's read, which answers `failed` only where its
   * search proves it, so the answer is lcp's read's, never a failure the refusal alone gives. Any other refusal, or a
   * request that cannot have reached the node, gives `unexpected_settle_error` with no transaction: nothing was
   * submitted, the nonce is not consumed, and the answer is not final. So does a submission `deadline` leaves no time
   * for: it is not sent, and its entry is `settle-deadline-passed`.
   */
  async function submit(c: Checked, r: FacilitatorRequest, start: PolkadotCursor | undefined, deadline: number): Promise<SettleAnswer> {
    const url = byNetwork.get(c.network)!.rpc;
    try {
      await rpc(url, "author_submitExtrinsic", [c.hex], deadline - performance.now());
    } catch (e) {
      if (isSpent(e)) return unexpectedSettle(log, deadlinePassed(c, "author_submitExtrinsic"));
      const entry = { event: "node-call-failed", ...about(c), call: "author_submitExtrinsic" };
      const notSubmitted = e instanceof RpcError ? !seenBefore(e) : e instanceof NodeError && !e.sent;
      if (notSubmitted) return unexpectedSettle(log, entry, e);
      log(entry, e);
      if (!(e instanceof RpcError)) return pending(c.id, c.network);
    }
    return watch(c, r, start, deadline);
  }

  /**
   * Answers within `settleWaitMs`, less a reserve in which the settler stores the answer: a second, or a quarter of a
   * shorter wait. The deadline is checked before each node read: the decode, the finalized head read, made only where
   * the option states no position at issue, and the validation. A deadline spent there sends no node call, and gives `unexpected_settle_error`; so does a call inside
   * one of them that the deadline leaves no time for, which is not sent, with its entry naming the call. A refusal the
   * client's own bytes give comes first, so the decode's refusals, which need the metadata, are given when the deadline
   * leaves time for it. lcp's read of the payment starts as `status` states, with what `startAt` gives.
   */
  async function settle(r: FacilitatorRequest): Promise<SettleAnswer> {
    const deadline = performance.now() + settleWaitMs;
    const left = () => deadline - performance.now();
    const network = r.paymentRequirements.network;
    const l = await local(r);
    if (typeof l === "string") return failed(l, "", network);
    const hashed = { network: l.node.network, id: l.id };
    if (left() <= 0) return unexpectedSettle(log, deadlinePassed(hashed, "node reads"));
    const c = await decode(l, left());
    if (typeof c === "string") return failed(settleReason(c), "", network);
    if ("spent" in c) return unexpectedSettle(log, deadlinePassed(hashed, c.spent));
    const stated = statesPosition(r);
    if (left() <= 0) return unexpectedSettle(log, deadlinePassed(c, stated ? "validation" : "finalized head"));
    const finalized = stated ? undefined : await finalizedHeight(c, l.node.rpc, deadline);
    if (typeof finalized === "object") return unexpectedSettle(log, deadlinePassed(c, finalized.spent));
    if (left() <= 0) return unexpectedSettle(log, deadlinePassed(c, "validation"));
    const v = await validate(c, left());
    if (typeof v === "string") return failed(settleReason(v), "", network);
    if ("spent" in v) return unexpectedSettle(log, deadlinePassed(c, v.spent));
    const waitUntil = deadline - Math.min(1_000, settleWaitMs / 4);
    if (waitUntil - performance.now() <= 0) return unexpectedSettle(log, deadlinePassed(c, "author_submitExtrinsic"));
    const start = startAt(c, finalized, v.best);
    // Kept before the submission, so that every later read of the extrinsic, after a restart too, starts with it; where
    // it cannot be kept, nothing is submitted. The first one kept for the extrinsic stays.
    try {
      await starts?.swap(startKey(c.network, c.id), undefined, start);
    } catch (e) {
      return unexpectedSettle(log, { event: "store-call-failed", ...about(c), call: "start" }, e);
    }
    return submit(c, r, start, waitUntil);
  }

  /**
   * What the read of the payment `r` starts with, as `settle` kept it before it submitted the extrinsic (`startAt`):
   * the head the chain validated it at, and the block its search starts from, which `read` takes only where the option
   * states no position. Undefined where nothing is kept: a payment the form's checks refuse, or one this rail never
   * submitted.
   */
  async function kept(r: FacilitatorRequest): Promise<PolkadotCursor | undefined> {
    if (starts === undefined) return undefined;
    const l = await local(r);
    if (typeof l === "string") return undefined;
    return startOf(await starts.get(startKey(l.node.network, l.id)));
  }

  /** Drops what `settle` kept for the extrinsic once a read shows it final; a failure leaves it, and changes no answer. */
  async function forget(network: string, id: string): Promise<void> {
    await starts?.delete(startKey(network, id)).catch(() => undefined);
  }

  /** `forget` for the payment `r`, once the settler's read of it is final. */
  async function done(r: FacilitatorRequest): Promise<void> {
    const l = await local(r);
    if (typeof l !== "string") await forget(l.node.network, l.id);
  }

  /** Whether the option the payment answers states a position at issue, from which lcp's read of the payment searches. */
  function statesPosition(r: FacilitatorRequest): boolean {
    return positionOf(r.paymentRequirements) !== undefined;
  }

  /**
   * What the read of an extrinsic validated at the best block `best` starts with (`status`): `best`, the head the chain
   * answered it valid at, which proves the era's last block; and, for an option that states no position at issue, the
   * block it searches from: after the finalized head read before that validation (never before the era's birth), since
   * validation at the best block shows the extrinsic absent from that block's ancestry, and the finalized head is in
   * every later best chain.
   */
  function startAt(c: Checked, finalized: number | undefined, best: number): PolkadotCursor {
    const birth = c.era.birth(best);
    const since = Math.min(finalized === undefined ? birth : Math.max(birth, finalized + 1), lastBlock(c, best));
    return { next: BigInt(since), validated: BigInt(best) };
  }

  /**
   * The extrinsic's validity, as the chain's runtime answers it at the node's best block
   * (`TaggedTransactionQueue_validate_transaction`, the call the pool makes): `passed` where the runtime refuses it as
   * `Stale`, its nonce below the account's in `System.Account`, or as `AncientBirthBlock` or `BadProof`, its mortal
   * era's birth block no longer in `System.BlockHash` or no longer the block the era names at that head, so that the
   * signed payload no longer verifies (as after a runtime upgrade that changes what is signed); `open` where it answers
   * the extrinsic valid, or refuses it for a reason that is not its own validity (its fee, the block's resources).
   * Only the runtime places a mortal era: the bytes give its period and phase, not the birth block the payer signed.
   * Its node calls end by `deadline`, and an answer out of form rejects. A request the form's checks refuse is
   * `passed`.
   */
  async function validity(r: FacilitatorRequest, deadline: number): Promise<"open" | "passed"> {
    const l = await local(r);
    if (typeof l === "string") return "passed";
    const left = () => deadline - performance.now();
    const best = await rpc(l.node.rpc, "chain_getBlockHash", [], left());
    if (!isLowerHex(best) || best.length !== 66) throw new NodeError("malformed", true, "chain_getBlockHash");
    const answer = await rpc(
      l.node.rpc,
      "state_call",
      ["TaggedTransactionQueue_validate_transaction", `0x${EXTERNAL}${l.extrinsic.slice(2)}${best.slice(2)}`, best],
      left(),
    );
    if (!isLowerHex(answer)) throw new NodeError("malformed", true, "state_call: the validity");
    // `TransactionValidity`: `Ok` (00), or `Err` (01) of `Invalid` (00) or `Unknown` (01), then the variant.
    if (answer.startsWith("0x00")) return "open";
    if (!answer.startsWith("0x01") || answer.length < 8) throw new NodeError("malformed", true, "state_call: the validity");
    const invalid = answer.slice(4, 6) === "00";
    const variant = Number.parseInt(answer.slice(6, 8), 16);
    return invalid && (variant === STALE || variant === BAD_PROOF || variant === ANCIENT_BIRTH_BLOCK) ? "passed" : "open";
  }

  async function close(): Promise<void> {
    const all = [...apis];
    apis.clear();
    readers.clear();
    // A load that failed has gone to the operator log from `decode` or `apiFor`; a failed disconnect goes there here.
    await Promise.all(
      all.map(([network, p]) =>
        p.then(
          (api) => api.disconnect().catch((e: unknown) => log({ event: "node-call-failed", network, call: "disconnect" }, e)),
          () => undefined,
        ),
      ),
    );
  }

  return { verify, settle, local, status, kept, done, validity, close, networks: nodes.map((n) => n.network as string) };
}

/**
 * The reader lcp's Polkadot read takes over one network's JSON-RPC node, kept for the rail's life so that lcp, whose
 * cache of parsed metadata is the reader's, parses each runtime's metadata once. Each call is bounded by the deadline of
 * the read it is part of, which `now` gives with the network's metadata checked for the payment, and by the node call
 * bound: a block's hash by `chain_getBlockHash`; a block's extrinsics by `chain_getBlock`, read in one of `blockReads`'
 * slots and bounded by the runtime's `System.BlockLength`; an extrinsic's events by `System.Events` at its block, decoded
 * with that metadata, each argument as the codec gives it plainly (an account in SS58, an amount as an integer or its
 * decimal, a result as `{ ok }` or `{ err }`); the account nonce from `System.Account` at the finalized head or the best
 * block; the heights from the headers; the validation at the best block; and the runtime a state holds
 * (`PolkadotState`), read at the block hash of that state, a block's parent's (the `parentHash` of its
 * `chain_getHeader`) for the runtime that executed it, the block's own for `{ after: block }`: its version by
 * `state_getRuntimeVersion` and its code hash by `state_getStorageHash` of `:code` there, and its metadata, where the
 * version's `apis` names the `Metadata` API at version 2 or later, by `state_call` of `Metadata_metadata_at_version` at
 * 16 where `Metadata_metadata_versions` lists 16, else at 15 where it lists 15, its `Option` and length stripped, and
 * otherwise by `state_getMetadata`. A read the node refuses rejects, and lcp's read answers it `unreadable`, but a node
 * that holds no such block, or answers that it no longer holds that state, is answered null; and a refusal of
 * `Metadata_metadata_versions` that says the runtime has no such call is read as a runtime below the API's version 2.
 */
export function nodeReader(node: PolkadotNode, now: () => Reading): PolkadotReader {
  const url = node.rpc;
  const checked = (): Checked => {
    const c = now().c;
    if (c === undefined) throw new Error("a Polkadot node read with no checked metadata");
    return c;
  };
  const call = (method: string, params: unknown[], maxBytes?: number) => rpc(url, method, params, now().deadline - performance.now(), maxBytes);
  /** A read at a state, or null where the node answers that it no longer holds that state. */
  const atState = async (method: string, params: unknown[], maxBytes?: number): Promise<{ ok: unknown } | null> => {
    try {
      return { ok: await call(method, params, maxBytes) };
    } catch (e) {
      if (stateDiscarded(e)) return null;
      throw e;
    }
  };
  const hashAt = async (block: `0x${string}` | bigint): Promise<string | null> => {
    if (typeof block !== "bigint") return block;
    const hash = await call("chain_getBlockHash", [Number(block)]);
    if (hash === null) return null;
    if (!isLowerHex(hash) || hash.length !== 66) throw new NodeError("malformed", true, "chain_getBlockHash");
    return hash;
  };
  const blockAt = async (hash: string): Promise<{ height: bigint; extrinsics: string[] } | null> => {
    const release = await blockReads.take(now().deadline - performance.now());
    if (release === undefined) throw new NodeError("spent", false, "chain_getBlock: no block read slot");
    let block: unknown;
    try {
      block = await call("chain_getBlock", [hash], checked().bounds.blockAnswerBytes);
    } finally {
      release();
    }
    if (block === null) return null;
    const inner = isObject(block) ? block["block"] : undefined;
    const xts = isObject(inner) ? inner["extrinsics"] : undefined;
    if (!isObject(inner) || !Array.isArray(xts) || !xts.every(isLowerHex)) throw new NodeError("malformed", true, "chain_getBlock");
    return { height: heightOf(inner["header"], "chain_getBlock"), extrinsics: xts as string[] };
  };
  /**
   * The block hash of the state `state` names: a block's parent's, the state the block was executed in, the
   * `parentHash` of its `chain_getHeader`; for `{ after: block }`, the block's own. Null where the node holds no such
   * block.
   */
  const stateOf = async (state: PolkadotState): Promise<string | null> => {
    if (typeof state === "object") return hashAt(state.after);
    const hash = await hashAt(state);
    const header = hash === null ? null : await call("chain_getHeader", [hash]);
    if (header === null) return null;
    const parent = isObject(header) ? header["parentHash"] : undefined;
    if (!isLowerHex(parent) || parent.length !== 66) throw new NodeError("malformed", true, "chain_getHeader: parentHash");
    return parent;
  };
  const finalizedHash = async () => {
    const hash = await call("chain_getFinalizedHead", []);
    if (!isLowerHex(hash) || hash.length !== 66) throw new NodeError("malformed", true, "chain_getFinalizedHead");
    return hash;
  };
  return {
    network: node.network,
    async blockHash(height) {
      return (await hashAt(height)) as `0x${string}` | null;
    },
    async rawExtrinsics(block) {
      const hash = await hashAt(block);
      const read = hash === null ? null : await blockAt(hash);
      return read === null ? null : (read.extrinsics as `0x${string}`[]);
    },
    async extrinsic(block, index) {
      const hash = await hashAt(block);
      const read = hash === null ? null : await blockAt(hash);
      const xt = read?.extrinsics[index];
      if (hash === null || read === null || xt === undefined) return null;
      const c = checked();
      const raw = await call("state_getStorage", [c.eventsKey, hash]);
      const records = c.api.createType("Vec<EventRecord>", raw) as unknown as readonly EventRecordLike[];
      const mine = records.filter((r) => r.phase.isApplyExtrinsic && r.phase.asApplyExtrinsic.toNumber() === index);
      const events = mine.map((r) => ({
        pallet: r.event.section,
        method: r.event.method,
        data: r.event.data.map((d) => d.toPrimitive() as never),
      }));
      return {
        at: { height: read.height, hash: hash as `0x${string}` },
        hash: extrinsicHash(Buffer.from(xt.slice(2), "hex")),
        success: events.some((e) => e.pallet === "system" && e.method === "ExtrinsicSuccess"),
        events,
      };
    },
    async finalizedHeight() {
      return heightOf(await call("chain_getHeader", [await finalizedHash()]), "chain_getHeader");
    },
    async headHeight() {
      return heightOf(await call("chain_getHeader", []), "chain_getHeader");
    },
    async accountNonce(account, at) {
      const hash = at === "finalized" ? await finalizedHash() : await call("chain_getBlockHash", []);
      const c = checked();
      const key = c.api.query["system"]?.["account"]?.key(account);
      if (key === undefined) throw new NodeError("malformed", true, "metadata: System.Account");
      const raw = await call("state_getStorage", [key, hash]);
      if (raw === null) return 0n;
      const info = c.api.createType("AccountInfo", raw) as unknown as { nonce: { toBigInt(): bigint } };
      return info.nonce.toBigInt();
    },
    async validate(extrinsic) {
      const best = await call("chain_getBlockHash", []);
      if (!isLowerHex(best) || best.length !== 66) throw new NodeError("malformed", true, "chain_getBlockHash");
      const head = heightOf(await call("chain_getHeader", [best]), "chain_getHeader");
      const validity = await call("state_call", [
        "TaggedTransactionQueue_validate_transaction",
        `0x${EXTERNAL}${extrinsic.slice(2)}${best.slice(2)}`,
        best,
      ]);
      if (typeof validity !== "string") throw new NodeError("malformed", true, "state_call: the validity");
      return { valid: validity.startsWith("0x00"), head };
    },
    async runtime(state) {
      const at = await stateOf(state);
      if (at === null) return null;
      const version = await atState("state_getRuntimeVersion", [at]);
      if (version === null) return null;
      const specName = isObject(version.ok) ? version.ok["specName"] : undefined;
      const specVersion = isObject(version.ok) ? version.ok["specVersion"] : undefined;
      if (typeof specName !== "string" || !Number.isSafeInteger(specVersion)) {
        throw new NodeError("malformed", true, "state_getRuntimeVersion: specName, specVersion");
      }
      const codeHash = await atState("state_getStorageHash", [CODE_KEY, at]);
      if (codeHash === null) return null;
      if (!isLowerHex(codeHash.ok) || codeHash.ok.length !== 66) throw new NodeError("malformed", true, "state_getStorageHash: :code");
      return { specName, specVersion: specVersion as number, codeHash: codeHash.ok as `0x${string}` };
    },
    async metadata(state) {
      const at = await stateOf(state);
      if (at === null) return null;
      const version = await atState("state_getRuntimeVersion", [at]);
      if (version === null) return null;
      // The version to ask for, from the runtime's own `apis`: never from an error, so that a refusal a busy node or a
      // rate limit gives is a read that failed, never V14, which describes extension version 0 alone.
      let versions: number[] | undefined = [];
      if (metadataApiOf(version.ok) >= 2) {
        try {
          const listed = await atState("state_call", ["Metadata_metadata_versions", "0x", at]);
          if (listed === null) return null;
          versions = versionsOf(listed.ok);
        } catch (e) {
          if (!versionsNotFound(e)) throw e;
        }
      }
      if (versions === undefined) throw new NodeError("malformed", true, "state_call: Metadata_metadata_versions");
      const asked = versions.includes(16) ? "0x10000000" : versions.includes(15) ? "0x0f000000" : undefined;
      if (asked === undefined) {
        const metadata = await atState("state_getMetadata", [at], METADATA_ANSWER_BYTES);
        if (metadata === null) return null;
        if (!isLowerHex(metadata.ok)) throw new NodeError("malformed", true, "state_getMetadata");
        return metadata.ok as `0x${string}`;
      }
      const answer = await atState("state_call", ["Metadata_metadata_at_version", asked, at], METADATA_ANSWER_BYTES);
      if (answer === null) return null;
      const metadata = optionalMetadata(answer.ok);
      if (metadata === undefined) throw new NodeError("malformed", true, "state_call: Metadata_metadata_at_version");
      return metadata;
    },
  };
}

/** A JSON-RPC block number, as a header prints it. */
function heightOf(header: unknown, call: string): bigint {
  const n = blockNumber(header);
  if (n === undefined) throw new NodeError("malformed", true, `${call}: number`);
  return BigInt(n);
}
