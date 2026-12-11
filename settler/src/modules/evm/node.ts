/**
 * The seller's EVM node, read over JSON-RPC: lcp's `EvmReader` for the pairings' reads, and the fee of a transaction
 * the module's key sent. Every call is bounded by the node call's own bounds and by the deadline the caller gives, but
 * the reads whose answers the chain sizes, the block walk's (`headers`, `blockReceipts`, `raw`) and a transaction's
 * receipt and body by its hash: each takes no deadline and no bound on its answer's size, and fails only where the node
 * sends nothing for the node call's timeout, the settler trusting its configured node for the size of what it answers.
 */
import {
  ReaderError,
  type EvmBlockReceipt,
  type EvmHeader,
  type EvmLogEntry,
  type EvmReader,
  type EvmReceipt,
  type EvmTransaction,
  type Hex,
} from "@integraledger/lcp/evm";
import type { Eip155 } from "@integraledger/lcp/evm";
import { encodeFunctionData, serializeTransaction } from "viem";
import { NODE_TIMEOUT_MS, NodeError, postJson, postJsonWhileActive, sleep } from "../../http.js";
import type { Charged, FeeNeeds } from "../../module.js";

const HEX_QUANTITY = /^0x[0-9a-fA-F]{1,64}$/;
const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/;
const HASH = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function malformed(what: string): never {
  throw new ReaderError("malformed", `the node's ${what} is not one JSON-RPC defines`);
}

function quantity(v: unknown, what: string): bigint {
  if (typeof v !== "string" || !HEX_QUANTITY.test(v)) malformed(what);
  return BigInt(v);
}

function data(v: unknown, what: string): Hex {
  if (typeof v !== "string" || !HEX_DATA.test(v)) malformed(what);
  return v.toLowerCase() as Hex;
}

/**
 * The hash an answer read by the transaction `asked` names its transaction by, lower case: it must be 32 bytes in hex
 * and `asked`, but for case. An answer that names another transaction, as a proxy or a batched answer matched to
 * another request can give it, is malformed: no read takes another transaction's answer as the one asked.
 */
function named(v: unknown, asked: Hex, what: string): Hex {
  if (typeof v !== "string" || !HASH.test(v)) malformed(what);
  if (v.toLowerCase() !== asked.toLowerCase()) {
    throw new ReaderError("malformed", `the node's ${what} names ${v}, not the transaction asked, ${asked}`);
  }
  return v.toLowerCase() as Hex;
}

function hex(v: bigint): string {
  return `0x${v.toString(16)}`;
}

/**
 * A refusal the node answered, as lcp's `ReaderError`, with what the reader's own log search acts on: `why`, and for a
 * log range the node bounds, the most blocks it says it takes (`span`), or for a rate limit, how long it asks the
 * caller to wait (`waitMs`).
 */
export class Refusal extends ReaderError {
  constructor(
    kind: ReaderError["kind"],
    message: string,
    readonly why: "rate" | "range" | "ahead" | "other",
    readonly span?: bigint,
    readonly waitMs?: number,
  ) {
    super(kind, message);
  }
}

/** A rate limit, in the words endpoints answer one with. */
const RATE = /rate.?limit|request rate|too many requests|request limit|\/second|over rate|cu limit|too fast|traffic is too high|throttl/i;
/** A log range that ends past the head of the node that answered: no bound on the range, and no smaller range helps. */
const AHEAD = /beyond current head|BlockOutOfRange/i;
/** A log query the node will not serve whole: its range in blocks, or the size of its answer. */
const RANGE = /range|too many|limit|exceed|too big|too large|more than \d+ results/i;
/** A refusal that speaks of a range of blocks: a bound on the query, whatever other words it uses. */
const BLOCKS = /block range|\bblocks\b|\d range\b/i;
/** The contract's own revert of a call, which is no refusal of the endpoint's, whatever its reason says. */
const REVERT = /^execution reverted|^VM Exception|\brevert/i;
/**
 * The words after which an endpoint states the most blocks one log query may span, the number as digits with an
 * optional `k` for thousands; a number of results is no span.
 */
const SPAN = [
  /"maxAllowedRange"\s*:\s*([\d,]+)()/i,
  /(?:maximum|max(?:imum)? block range:?|up to a|limited to a|ranges over|range greater than|max allowed range:?)\s*([\d,]+)(k?)(?![\d,.]*\s*(?:results|logs|bytes))/i,
];

/** The most blocks one log query may span, where the endpoint's refusal states it. */
function spanIn(text: string): bigint | undefined {
  for (const r of SPAN) {
    const m = r.exec(text);
    if (m === null) continue;
    const n = BigInt(m[1]!.replace(/,/g, "")) * (m[2] === "" ? 1n : 1000n);
    if (n > 0n) return n;
  }
  return undefined;
}

/** A `Retry-After` header as milliseconds: its seconds, or the time until its date. */
function waitOf(retryAfter: string | undefined): number | undefined {
  if (retryAfter === undefined) return undefined;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const at = Date.parse(retryAfter);
  return Number.isNaN(at) ? undefined : Math.max(0, at - Date.now());
}

/**
 * A JSON-RPC error the node answered, with the HTTP status and `Retry-After` it came with where it had one: a rate
 * limit (`transport`: asking for less changes nothing), the range of a log query it will not serve (`too-large`),
 * a range past its head (`transport`), history it does not hold, or other. The error's `data` is read with its
 * message, since some endpoints state the bound there.
 */
function nodeRefused(e: unknown, status?: number, retryAfter?: string): Error {
  const code = isObject(e) ? e["code"] : undefined;
  const own = typeof e === "string" ? e : isObject(e) && typeof e["message"] === "string" ? e["message"] : "";
  const data = isObject(e) && e["data"] !== undefined ? (typeof e["data"] === "string" ? e["data"] : JSON.stringify(e["data"])) : "";
  const message = data === "" ? own : `${own}: ${data}`;
  // A contract's revert is the call's own answer, never the endpoint's limit, whatever words its reason holds.
  if (code === 3 || REVERT.test(own)) return new ReaderError("transport", message);
  // A method the endpoint does not serve: a refusal of the call, never history it lacks, whatever words it uses.
  if (code === -32601) return new ReaderError("transport", message);
  if (AHEAD.test(message)) return new Refusal("transport", message, "ahead");
  // A bound on a range of blocks first: one stated as a "request limit" is still a range to split, not a rate.
  if (status !== 429 && code !== 429 && BLOCKS.test(message) && RANGE.test(message)) return new Refusal("too-large", message, "range", spanIn(message));
  if (status === 429 || code === 429 || RATE.test(message)) return new Refusal("transport", message || "rate limit", "rate", undefined, waitOf(retryAfter));
  if (code === -32005 || status === 413 || RANGE.test(message)) return new Refusal("too-large", message, "range", spanIn(message));
  if (/missing trie node|pruned|history|not available|header not found/i.test(message)) return new ReaderError("history", message);
  return new ReaderError("transport", message || `JSON-RPC error ${String(code)}`);
}

/** The JSON-RPC error in the body a node answered with an HTTP status that is not a success, where it holds one. */
function errorIn(body: Uint8Array): unknown {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    return isObject(parsed) ? parsed["error"] : undefined;
  } catch {
    return undefined;
  }
}

/** How a JSON-RPC body reaches the node: `postJson` within a deadline, or `postJsonWhileActive`. */
type Post = (body: unknown) => Promise<unknown>;

/** The answer `post` gives `body`, a failure read as lcp's `ReaderError`, a refusal the node answered as `nodeRefused` reads it. */
async function answerOf(post: Post, body: unknown): Promise<unknown> {
  try {
    return await post(body);
  } catch (e) {
    if (e instanceof NodeError && (e.code === "malformed" || e.code === "too-large")) {
      throw new ReaderError(e.code === "too-large" ? "too-large" : "malformed", e.message);
    }
    // A refusal answered with an HTTP status: a rate limit (429), or a JSON-RPC error in the body, read as one is.
    if (e instanceof NodeError && e.answered !== undefined) {
      const error = errorIn(e.answered.body);
      if (error !== undefined || e.answered.status === 429) throw nodeRefused(error, e.answered.status, e.answered.retryAfter);
    }
    throw new ReaderError(e instanceof NodeError && e.code === "timeout" ? "timeout" : "transport", String(e));
  }
}

/**
 * One JSON-RPC call to `rpc` that ends by `deadline`, a `performance.now()` time, or, where `post` is given, as it
 * ends. An answer to `eth_getTransactionReceipt` or `eth_getTransactionByHash` that names another transaction than the
 * one asked rejects, `malformed`.
 */
export async function rpcCall(rpc: string, method: string, params: readonly unknown[], deadline: number, post?: Post): Promise<unknown> {
  const answer = await answerOf(post ?? ((body) => postJson(rpc, body, deadline - performance.now())), { jsonrpc: "2.0", id: 1, method, params });
  if (!isObject(answer)) malformed(method);
  if (answer["error"] !== undefined) throw nodeRefused(answer["error"]);
  if (!("result" in answer)) malformed(method);
  const result = answer["result"];
  // An answer to a call by a transaction's hash names that transaction, a receipt by its `transactionHash` and a body by
  // its `hash`: one that names another, as a proxy or a batched answer matched to another request can give it, is out
  // of form, so that nothing the module or lcp reads by a hash is another transaction's.
  if (result !== null && (method === "eth_getTransactionReceipt" || method === "eth_getTransactionByHash")) {
    const names = isObject(result) ? result[method === "eth_getTransactionReceipt" ? "transactionHash" : "hash"] : undefined;
    const asked = params[0];
    if (typeof names !== "string" || typeof asked !== "string" || names.toLowerCase() !== asked.toLowerCase()) malformed(method);
  }
  return result;
}

/**
 * One JSON-RPC batch of `calls` to `rpc`, as `post` sends it: each call's result in order, as far as the node answered
 * them, from the first; the first's refusal, or an answer that is no batch, rejects. A call after the first that the
 * node refused or left out ends the results before it.
 */
async function rpcBatch(post: Post, calls: readonly (readonly [string, readonly unknown[]])[]): Promise<unknown[]> {
  const answer = await answerOf(post, calls.map(([method, params], i) => ({ jsonrpc: "2.0", id: i + 1, method, params })));
  if (!Array.isArray(answer)) {
    if (isObject(answer) && answer["error"] !== undefined) throw nodeRefused(answer["error"]);
    malformed("batch answer");
  }
  const byId = new Map<unknown, Record<string, unknown>>();
  for (const a of answer) if (isObject(a)) byId.set(a["id"], a);
  const out: unknown[] = [];
  for (let i = 0; i < calls.length; i++) {
    const a = byId.get(i + 1);
    if (a === undefined || a["error"] !== undefined || !("result" in a)) {
      if (i > 0) break;
      if (a !== undefined && a["error"] !== undefined) throw nodeRefused(a["error"]);
      malformed("batch answer");
    }
    out.push(a["result"]);
  }
  return out;
}

/** The headers one `headers` call asks for, in one JSON-RPC batch: it paces the walk, and ends none. */
export const HEADER_PAGE = 100;

function hash32(v: unknown, what: string): Hex {
  if (typeof v !== "string" || !HASH.test(v)) malformed(what);
  return v.toLowerCase() as Hex;
}

/** A header from `eth_getBlockByNumber(n, false)`, for block `n`; `null` where the node holds no such block. */
function headerOf(h: unknown, n: bigint): EvmHeader | null {
  if (h === null) return null;
  if (!isObject(h)) malformed("block header");
  const number = quantity(h["number"], "block number");
  if (number !== n) throw new ReaderError("malformed", `the node answered block ${number} for block ${n}`);
  return {
    number,
    hash: hash32(h["hash"], "block hash"),
    parentHash: hash32(h["parentHash"], "parent hash"),
    logsBloom: data(h["logsBloom"], "logs bloom"),
    receiptsRoot: hash32(h["receiptsRoot"], "receipts root"),
    gasUsed: quantity(h["gasUsed"], "gas used"),
  };
}

/** A receipt from `eth_getBlockReceipts`, the members of its consensus encoding and what names it. */
function blockReceiptOf(r: unknown): EvmBlockReceipt {
  if (!isObject(r) || !Array.isArray(r["logs"])) malformed("block receipt");
  const present = (v: unknown): boolean => v !== undefined && v !== null;
  const status = present(r["status"]) ? quantity(r["status"], "receipt status") : undefined;
  if (status !== undefined && status !== 0n && status !== 1n) malformed("receipt status");
  const type = present(r["type"]) ? quantity(r["type"], "receipt type") : 0n;
  if (type > 0xffn) malformed("receipt type");
  return {
    transactionHash: hash32(r["transactionHash"], "receipt transaction hash"),
    blockHash: hash32(r["blockHash"], "receipt block hash"),
    type: Number(type),
    ...(status === undefined ? {} : { status: status === 1n ? 1 : 0 }),
    ...(present(r["root"]) ? { root: hash32(r["root"], "receipt state root") } : {}),
    cumulativeGasUsed: quantity(r["cumulativeGasUsed"], "cumulative gas"),
    logs: r["logs"].map((l) => logOf(l, "receipt log")),
    ...(present(r["depositNonce"]) ? { depositNonce: quantity(r["depositNonce"], "deposit nonce") } : {}),
    ...(present(r["depositReceiptVersion"]) ? { depositReceiptVersion: quantity(r["depositReceiptVersion"], "deposit receipt version") } : {}),
  };
}

/** How often a read the endpoint refused for its rate, or for a range past the answering node's head, is asked again. */
const READ_RETRIES = 4;
/** The longest one pause before a read is asked again. */
const PAUSE_MAX_MS = 2_000;
/** The most `eth_getLogs` calls one `logs` call of the reader makes for a range the endpoint bounds. */
export const LOG_CALLS_MAX = 20n;

/** The most blocks one `eth_getLogs` call may span, as each endpoint stated it in a refusal, for the process's life. */
const spans = new Map<string, bigint>();

/** Forgets the bound each endpoint stated on a log query's range. */
export function forgetEndpoints(): void {
  spans.clear();
}

function logOf(l: unknown, what: string): { address: Hex; topics: Hex[]; data: Hex } {
  if (!isObject(l) || typeof l["address"] !== "string" || !ADDRESS.test(l["address"]) || !Array.isArray(l["topics"])) {
    malformed(what);
  }
  const topics = l["topics"].map((t) => {
    if (typeof t !== "string" || !HASH.test(t)) malformed(what);
    return t.toLowerCase() as Hex;
  });
  return { address: l["address"].toLowerCase() as Hex, topics, data: data(l["data"], what) };
}

/** The block tag of a read: a mark, or a number. */
function tag(at: "latest" | "safe" | "finalized" | bigint): string {
  return typeof at === "bigint" ? hex(at) : at;
}

/**
 * lcp's reader of `network` over the JSON-RPC endpoint `rpc`, each call ending by `deadline`, but those that read what
 * the chain sizes, the block walk's and a transaction's receipt and body by its hash, which end only where the node
 * sends nothing for `idleMs` (5 s unless given) and start none once `deadline` has passed (`postJsonWhileActive`). The
 * block whose receipts the walk read last is finished past the deadline: the receipt and the signed bytes of each of its
 * transactions, which the walk's label check reads by its hash, and each `eth_call` at that block or the one before it,
 * which is how lcp classifies those transactions as part of the block's read (Permit2's bitmap at the block and before
 * it, an EIP-3009 token's domain and a payer's ERC-1271 answer at it), are read under the idle timeout alone, as Solana's
 * `getBlock` finishes the block it reads, so that a block whose receipts take the call's budget still passes, or fails,
 * the label check, and has its transactions classified. No new block starts once the deadline has passed.
 */
export function evmReader(network: Eip155, rpc: string, deadline: number, idleMs = NODE_TIMEOUT_MS): EvmReader {
  // A read the endpoint refuses for its rate is asked again after the pause it names, or a short one that doubles; one
  // it refuses because the node that answered is behind the range, at once and then after short pauses, since another
  // of the endpoint's nodes may hold it. Neither is asked again past the deadline, where the read has one: the refusal
  // then stands.
  const again = async <T>(ask: () => Promise<T>, until: number): Promise<T> => {
    for (let tries = 0; ; tries++) {
      try {
        return await ask();
      } catch (e) {
        if (!(e instanceof Refusal) || (e.why !== "rate" && e.why !== "ahead") || tries === READ_RETRIES) throw e;
        const pause = e.why === "ahead" ? 50 * tries : (e.waitMs ?? 250 * 2 ** tries);
        if (pause > PAUSE_MAX_MS || performance.now() + pause >= until) throw e;
        if (pause > 0) await sleep(pause);
      }
    }
  };
  const call = (method: string, params: readonly unknown[]): Promise<unknown> => again(() => rpcCall(rpc, method, params, deadline), deadline);
  // The reads of what the chain sizes, a block's header page, its receipts, a transaction's signed bytes, its receipt,
  // whose logs the walk's label check reads, and its body, whose call data any contract can make as large as a block
  // takes: no bound on the answer's size or on its whole time, a node that keeps sending never cut off, and none
  // started, nor asked again, once the deadline has passed.
  const active: Post = (body) => postJsonWhileActive(rpc, body, { deadline, idleMs });
  const activeCall = (method: string, params: readonly unknown[]): Promise<unknown> =>
    again(() => rpcCall(rpc, method, params, deadline, active), deadline);
  // The block in hand, the one whose receipts the walk read last, and its transactions by their lowercase hashes: until
  // the next header page or receipts read, their label reads, and the calls at that block and the one before it, which
  // classify them, are part of that block's read, sent and asked again past the deadline, each failing only where the
  // node sends nothing for `idleMs`.
  let inHand = new Set<string>();
  let inHandBlock: bigint | undefined;
  const finishing: Post = (body) => postJsonWhileActive(rpc, body, { idleMs });
  const finish = (method: string, params: readonly unknown[]): Promise<unknown> =>
    again(() => rpcCall(rpc, method, params, deadline, finishing), Number.POSITIVE_INFINITY);
  const labelCall = (tx: Hex, method: string, params: readonly unknown[]): Promise<unknown> =>
    inHand.has(tx.toLowerCase()) ? finish(method, params) : activeCall(method, params);
  const letGo = (): void => {
    inHand = new Set();
    inHandBlock = undefined;
  };
  const block = async (at: "latest" | "safe" | "finalized" | bigint) => {
    const b = await call("eth_getBlockByNumber", [tag(at), false]);
    if (b === null) throw new ReaderError("history", `no block ${tag(at)}`);
    if (!isObject(b)) malformed("block");
    return {
      number: quantity(b["number"], "block number"),
      timestamp: quantity(b["timestamp"], "block timestamp"),
      ...(b["hash"] !== undefined && b["hash"] !== null ? { hash: hash32(b["hash"], "block hash") } : {}),
    };
  };
  return {
    network,
    async receipt(tx: Hex): Promise<EvmReceipt | null> {
      const r = await labelCall(tx, "eth_getTransactionReceipt", [tx]);
      if (r === null) return null;
      if (!isObject(r) || !Array.isArray(r["logs"])) malformed("receipt");
      const status = quantity(r["status"], "receipt status");
      if (status !== 0n && status !== 1n) malformed("receipt status");
      const index = r["transactionIndex"];
      return {
        transactionHash: named(r["transactionHash"], tx, "receipt"),
        status: status === 1n ? 1 : 0,
        blockNumber: quantity(r["blockNumber"], "receipt block"),
        logs: r["logs"].map((l) => logOf(l, "receipt log")),
        ...(r["blockHash"] === undefined || r["blockHash"] === null ? {} : { blockHash: hash32(r["blockHash"], "receipt block hash") }),
        ...(index === undefined || index === null ? {} : { transactionIndex: Number(quantity(index, "receipt transaction index")) }),
      };
    },
    async blockNumber(mark: "safe" | "finalized"): Promise<bigint> {
      return (await block(mark)).number;
    },
    async transaction(tx: Hex): Promise<EvmTransaction | null> {
      const t = await activeCall("eth_getTransactionByHash", [tx]);
      if (t === null) return null;
      if (!isObject(t) || typeof t["from"] !== "string" || !ADDRESS.test(t["from"])) malformed("transaction");
      const to = t["to"];
      if (to !== null && (typeof to !== "string" || !ADDRESS.test(to))) malformed("transaction");
      return {
        hash: named(t["hash"], tx, "transaction"),
        from: t["from"].toLowerCase() as Hex,
        to: to === null ? null : (to.toLowerCase() as Hex),
        input: data(t["input"], "transaction input"),
      };
    },
    async call(to: Hex, input: Hex, at: bigint): Promise<Hex> {
      const params = [{ to, data: input }, hex(at)];
      const classifying = inHandBlock !== undefined && (at === inHandBlock || at === inHandBlock - 1n);
      return data(await (classifying ? finish("eth_call", params) : call("eth_call", params)), "call result");
    },
    /**
     * `eth_getLogs` over the range asked, in as many calls as the endpoint's bound on a call's range needs: the bound
     * the endpoint stated before, or states now in refusing a call (the blocks it names, else half the range refused).
     * A range that would take more than `LOG_CALLS_MAX` calls rejects `too-large`, as one the endpoint refuses at one
     * block does, so that a caller that pages asks for less. Nothing of a range is answered unless every call of it
     * was: a call that fails rejects the whole.
     */
    async logs(filter): Promise<readonly EvmLogEntry[]> {
      const one = async (fromBlock: bigint, toBlock: bigint): Promise<EvmLogEntry[]> => {
        const params: Record<string, unknown> = { topics: filter.topics, fromBlock: hex(fromBlock), toBlock: hex(toBlock) };
        if (filter.address !== undefined) params["address"] = filter.address;
        const logs = await call("eth_getLogs", [params]);
        if (!Array.isArray(logs)) malformed("logs");
        return logs.map((l) => {
          if (!isObject(l) || typeof l["transactionHash"] !== "string" || !HASH.test(l["transactionHash"])) malformed("log");
          return {
            ...logOf(l, "log"),
            transactionHash: l["transactionHash"].toLowerCase() as Hex,
            blockNumber: quantity(l["blockNumber"], "log block"),
            logIndex: Number(quantity(l["logIndex"], "log index")),
          };
        });
      };
      const out: EvmLogEntry[] = [];
      // The bound for this call alone, where the endpoint refuses a range without stating one.
      let halved: bigint | undefined;
      let calls = 0n;
      let lo = filter.fromBlock;
      while (lo <= filter.toBlock) {
        const stated = spans.get(rpc);
        const span = halved !== undefined && (stated === undefined || halved < stated) ? halved : stated;
        const hi = span === undefined || lo + span - 1n > filter.toBlock ? filter.toBlock : lo + span - 1n;
        if (span !== undefined && calls + (filter.toBlock - lo) / span + 1n > LOG_CALLS_MAX) {
          throw new Refusal("too-large", `the range takes more than ${LOG_CALLS_MAX} calls of ${span} blocks`, "range", span);
        }
        let page: EvmLogEntry[];
        try {
          page = await one(lo, hi);
        } catch (e) {
          if (!(e instanceof Refusal) || e.why !== "range" || hi === lo) throw e;
          const width = hi - lo + 1n;
          if (e.span !== undefined && e.span < width) spans.set(rpc, e.span);
          else halved = width / 2n;
          continue;
        }
        calls++;
        out.push(...page);
        lo = hi + 1n;
      }
      return out;
    },
    block,
    /**
     * `eth_getBlockByNumber(n, false)` for blocks `from` to `to`, at most `HEADER_PAGE` in one JSON-RPC batch: the
     * headers in order, as far as the node answered them, `null` for a block it does not hold.
     */
    async headers(from: bigint, to: bigint): Promise<readonly (EvmHeader | null)[]> {
      letGo();
      const last = to - from + 1n > BigInt(HEADER_PAGE) ? from + BigInt(HEADER_PAGE) - 1n : to;
      const calls: (readonly [string, readonly unknown[]])[] = [];
      for (let n = from; n <= last; n++) calls.push(["eth_getBlockByNumber", [hex(n), false]]);
      const results = await again(() => rpcBatch(active, calls), deadline);
      return results.map((h, i) => headerOf(h, from + BigInt(i)));
    },
    /**
     * `eth_getBlockReceipts(header.hash)`: the block's receipts in order, `null` where the node holds none. The block is
     * then the block in hand, whose transactions' label reads, and the calls at it and the block before it, are finished
     * past the deadline.
     */
    async blockReceipts(header: EvmHeader): Promise<readonly EvmBlockReceipt[] | null> {
      letGo();
      const rs = await activeCall("eth_getBlockReceipts", [header.hash]);
      if (rs === null) return null;
      if (!Array.isArray(rs)) malformed("block receipts");
      const receipts = rs.map(blockReceiptOf);
      inHand = new Set(receipts.map((r) => r.transactionHash));
      inHandBlock = header.number;
      return receipts;
    },
    /** `eth_getRawTransactionByHash(tx)`: the signed bytes, `null` where the node holds none (some answer `0x`). */
    async raw(tx: Hex): Promise<Hex | null> {
      const r = await labelCall(tx, "eth_getRawTransactionByHash", [tx]);
      return r === null ? null : data(r, "raw transaction");
    },
  };
}

/** The OP Stack's GasPriceOracle predeploy, as viem's `op-stack` contracts name it. */
const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F";
const GET_L1_FEE = [
  { type: "function", name: "getL1Fee", stateMutability: "view", inputs: [{ name: "_data", type: "bytes" }], outputs: [{ type: "uint256" }] },
] as const;

/**
 * The L1 data fee the transaction `t`, as the node answers it unmined, would pay now on an OP Stack chain: the
 * GasPriceOracle's `getL1Fee` over its serialized form, as viem's `estimateL1Fee` asks it. 0 where the call answers no
 * one word, as on a chain with no such predeploy, or the node refuses it.
 */
async function l1FeeNow(rpc: string, t: Record<string, unknown>, deadline: number): Promise<bigint> {
  try {
    const optional = (v: unknown, what: string) => (v === undefined || v === null ? undefined : quantity(v, what));
    const serialized = serializeTransaction({
      type: "eip1559",
      chainId: Number(quantity(t["chainId"], "chain id")),
      nonce: Number(quantity(t["nonce"], "nonce")),
      gas: quantity(t["gas"], "gas limit"),
      maxFeePerGas: quantity(t["maxFeePerGas"] ?? t["gasPrice"], "fee cap"),
      maxPriorityFeePerGas: optional(t["maxPriorityFeePerGas"], "priority fee") ?? 0n,
      ...(typeof t["to"] === "string" ? { to: t["to"] as Hex } : {}),
      value: optional(t["value"], "value") ?? 0n,
      data: data(t["input"] ?? "0x", "input"),
    });
    const call = encodeFunctionData({ abi: GET_L1_FEE, functionName: "getL1Fee", args: [serialized] });
    const word = await rpcCall(rpc, "eth_call", [{ to: GAS_PRICE_ORACLE, data: call }, "latest"], deadline);
    return typeof word === "string" && HASH.test(word) ? BigInt(word) : 0n;
  } catch {
    return 0n;
  }
}

/**
 * What a transaction the module's key sent costs it, in wei: once the node shows its receipt, the fee it paid, the gas
 * used times the effective gas price, and on an OP Stack chain the L1 data fee the receipt shows (`l1Fee`), which the
 * key pays beside it; until then the most it can pay, its gas limit times its fee cap (or its gas price, for a
 * transaction of a type that has no cap), and the L1 data fee it would pay now. Undefined where the node holds neither.
 */
export async function transactionFee(
  rpc: string,
  transaction: Hex,
  deadline: number,
): Promise<{ readonly included: bigint } | { readonly bound: bigint } | undefined> {
  const r = await rpcCall(rpc, "eth_getTransactionReceipt", [transaction], deadline);
  if (r !== null) {
    if (!isObject(r)) malformed("receipt");
    const l1 = r["l1Fee"] === undefined || r["l1Fee"] === null ? 0n : quantity(r["l1Fee"], "L1 fee");
    return { included: quantity(r["gasUsed"], "gas used") * quantity(r["effectiveGasPrice"], "effective gas price") + l1 };
  }
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [transaction], deadline);
  if (t === null) return undefined;
  if (!isObject(t)) malformed("transaction");
  const cap = t["maxFeePerGas"] ?? t["gasPrice"];
  return { bound: quantity(t["gas"], "gas limit") * quantity(cap, "fee cap") + (await l1FeeNow(rpc, t, deadline)) };
}

/** `transactionFee` as the fee count takes it: what was paid once included, the bound until then. */
export async function feeShown(rpc: string, transaction: string, deadline: number): Promise<Charged | undefined> {
  const fee = await transactionFee(rpc, transaction as Hex, deadline);
  if (fee === undefined) return undefined;
  return "included" in fee ? { fee: fee.included, included: true } : { fee: fee.bound, included: false };
}

/**
 * The fee budget's read of a transaction a class sent, from the module's node: the fee the chain shows once included,
 * its own bound until then. A transaction the node holds neither as sent nor as included rejects.
 */
export function chargedFrom(rpc: string): NonNullable<FeeNeeds["charged"]> {
  return async (_payment, sent) => {
    const shown = await feeShown(rpc, sent.transaction, sent.deadline);
    if (shown === undefined) throw new Error(`the node holds no transaction ${sent.transaction}`);
    return shown;
  };
}
