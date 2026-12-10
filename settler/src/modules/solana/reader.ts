/**
 * lcp's Solana reader over one Solana JSON-RPC endpoint: the calls `SvmReader` names, each a POST of one JSON-RPC
 * request bounded by the settler's node bounds and by the read's deadline, a `performance.now()` time, but `getBlock`,
 * read whole for as long as the node keeps sending it (`postJsonWhileSending`). Every failure rejects, an error answer
 * of the node among them, so lcp reads it as `unreadable`; a `getSignaturesForAddress` the node refuses as not yet at
 * its `minContextSlot` is first asked again, a few times within the deadline.
 */
import type { SolanaNetwork, SvmBlock, SvmCommitment, SvmInner, SvmLanded, SvmReader, SvmSignature, SvmTokenBalance } from "@integraledger/lcp/svm";
import { getBase58Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { isObject } from "../../answers.js";
import { NODE_TIMEOUT_MS, NodeError, postJson, site, sleep } from "../../http.js";

/** A JSON-RPC error the node answered, with its code where it gave a number. */
class RpcRefusal extends NodeError {
  constructor(
    readonly rpcCode: number | undefined,
    detail: string,
  ) {
    super("malformed", true, detail);
  }
}

/**
 * The JSON-RPC errors by which a node answers `getBlock` that it holds no block at the slot: cleaned up (-32001), not
 * available (-32004), skipped or missing after a ledger jump (-32007), skipped or missing in long-term storage (-32009),
 * and its status not yet available (-32014) (agave `rpc-client-api/src/custom_error.rs`).
 */
const NO_BLOCK = new Set([-32001, -32004, -32007, -32009, -32014]);

/** Solana's JSON-RPC error for a request whose `minContextSlot` the node has not reached. */
const MIN_CONTEXT_SLOT_NOT_REACHED = -32016;
/** The tries of a call the node answers with that error, and the wait before each next one: about a slot. */
const BEHIND_TRIES = 5;
const BEHIND_WAIT_MS = 400;

/**
 * One JSON-RPC call within the node bounds and the read's deadline: its `result`, or a rejection where the node answers
 * an error or no result.
 */
export async function solanaRpc(url: string, method: string, params: unknown[], deadline: number): Promise<unknown> {
  const body = { jsonrpc: "2.0", id: 1, method, params };
  return resultOf(method, await postJson(url, body, deadline - performance.now()));
}

/**
 * How long a `getBlock` answer may go with no byte arriving, from the request to its first byte and between any two of
 * its chunks: the node bounds' timeout.
 */
export const BLOCK_IDLE_MS = NODE_TIMEOUT_MS;

/**
 * POSTs a JSON body and reads the JSON answer for as long as the node keeps sending it, aborting only where no byte
 * arrives for `idleMs`, from the request to the answer's first byte and between any two of its chunks: no total time
 * and no byte count bounds it. A block's answer is as large and as slow to send as the chain and the node make it, so a
 * fixed bound on either would fail a large or slow block at every call; the node is the operator's own, which the
 * settler trusts for size. A call whose deadline has passed before it starts is not sent (`spent`); one that started
 * runs on past the deadline while bytes arrive, so a read overruns its deadline by at most the block it was reading.
 */
export async function postJsonWhileSending(url: string, body: unknown, deadline: number, idleMs: number = BLOCK_IDLE_MS): Promise<unknown> {
  if (deadline - performance.now() <= 0) throw new NodeError("spent", false, site(url));
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const idle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), idleMs);
  };
  const failed = (e: unknown, where: string): NodeError =>
    controller.signal.aborted
      ? new NodeError("timeout", true, `${site(url)}: no byte for ${idleMs} ms ${where}`, { cause: e })
      : new NodeError("transport", true, e instanceof Error ? e.message : String(e), { cause: e });
  idle();
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (e) {
      throw failed(e, "before the answer");
    }
    const parts: Uint8Array[] = [];
    if (res.body !== null) {
      const reader = res.body.getReader();
      try {
        for (;;) {
          idle();
          const { done, value } = await reader.read();
          if (done) break;
          parts.push(value);
        }
      } catch (e) {
        throw failed(e, "within the answer");
      }
    }
    const bytes = Buffer.concat(parts);
    if (res.status < 200 || res.status > 299) {
      const retryAfter = res.headers.get("retry-after");
      throw new NodeError("http-status", true, `status ${res.status}`, { answered: { status: res.status, body: new Uint8Array(bytes), ...(retryAfter === null ? {} : { retryAfter }) } });
    }
    try {
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (e) {
      throw new NodeError("malformed", true, "the answer is not JSON", { cause: e });
    }
  } finally {
    clearTimeout(timer);
  }
}

/** A JSON-RPC answer's `result`, or a rejection where the node answers an error or no result. */
function resultOf(method: string, answer: unknown): unknown {
  if (!isObject(answer)) throw new NodeError("malformed", true, `${method}: the answer is not an object`);
  const error = answer["error"];
  if (error !== undefined) {
    const code = isObject(error) && typeof error["code"] === "number" ? error["code"] : undefined;
    throw new RpcRefusal(code, `${method}: ${JSON.stringify(error)}`);
  }
  if (!("result" in answer)) throw new NodeError("malformed", true, `${method}: no result`);
  return answer["result"];
}

function malformed(what: string): never {
  throw new NodeError("malformed", true, what);
}

function int(v: unknown, what: string): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  return malformed(`${what} is not a slot`);
}

const base58 = getBase58Encoder();

function keyBytes(v: unknown, what: string): Uint8Array {
  if (typeof v !== "string") return malformed(`${what} is not base58`);
  try {
    return new Uint8Array(base58.encode(v));
  } catch {
    return malformed(`${what} is not base58`);
  }
}

function base64Of(v: unknown, what: string): Uint8Array {
  if (!Array.isArray(v) || typeof v[0] !== "string" || v[1] !== "base64") return malformed(`${what} is not base64 data`);
  return new Uint8Array(Buffer.from(v[0], "base64"));
}

function balances(v: unknown): SvmTokenBalance[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) return malformed("token balances are not a list");
  return v.map((b) => {
    if (!isObject(b) || typeof b["accountIndex"] !== "number" || typeof b["mint"] !== "string") {
      return malformed("a token balance");
    }
    return {
      account: b["accountIndex"],
      mint: b["mint"],
      ...(typeof b["owner"] === "string" ? { owner: b["owner"] } : {}),
    };
  });
}

function inner(v: unknown): SvmInner[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return malformed("inner instructions are not a list");
  const out: SvmInner[] = [];
  for (const group of v) {
    if (!isObject(group) || typeof group["index"] !== "number" || !Array.isArray(group["instructions"])) {
      return malformed("an inner instruction group");
    }
    for (const ix of group["instructions"]) {
      if (!isObject(ix) || typeof ix["programIdIndex"] !== "number" || !Array.isArray(ix["accounts"])) {
        return malformed("an inner instruction");
      }
      out.push({
        index: group["index"],
        program: ix["programIdIndex"],
        accounts: ix["accounts"].map((a) => (typeof a === "number" ? a : malformed("an inner instruction account"))),
        data: keyBytes(ix["data"], "an inner instruction's data"),
      });
    }
  }
  return out;
}

/** A landed transaction as `getTransaction` gives it with encoding `base64`. */
export function landedOf(result: unknown): SvmLanded {
  if (!isObject(result) || !isObject(result["meta"])) return malformed("a transaction without meta");
  const meta = result["meta"];
  const loaded = isObject(meta["loadedAddresses"]) ? meta["loadedAddresses"] : {};
  const keys = (v: unknown) => (Array.isArray(v) ? v.map((k) => keyBytes(k, "a loaded address")) : []);
  const pre = balances(meta["preTokenBalances"]);
  const post = balances(meta["postTokenBalances"]);
  return {
    wire: base64Of(result["transaction"], "the transaction"),
    err: meta["err"] ?? null,
    ...(result["slot"] === undefined ? {} : { slot: int(result["slot"], "the slot") }),
    loaded: { writable: keys(loaded["writable"]), readonly: keys(loaded["readonly"]) },
    inner: inner(meta["innerInstructions"]),
    ...(pre === undefined ? {} : { pre }),
    ...(post === undefined ? {} : { post }),
  };
}

/**
 * A block as `getBlock` gives it with `transactionDetails: "full"` and encoding `base64`: each transaction as `landedOf`
 * reads one, a transaction with no `meta` having `err` undefined and nothing loaded.
 */
export function blockOf(slot: bigint, result: unknown): SvmBlock {
  if (!isObject(result) || !Array.isArray(result["transactions"])) return malformed("a block without transactions");
  const { blockhash, previousBlockhash } = result;
  if (typeof blockhash !== "string" || typeof previousBlockhash !== "string") return malformed("a block's blockhashes");
  return {
    slot,
    parent: int(result["parentSlot"], "the parent slot"),
    previousBlockhash,
    blockhash,
    transactions: result["transactions"].map((t): SvmLanded => {
      if (!isObject(t)) return malformed("a block's transaction");
      if (t["meta"] === null || t["meta"] === undefined) {
        return { wire: base64Of(t["transaction"], "the transaction"), err: undefined, slot, loaded: { writable: [], readonly: [] }, inner: [] };
      }
      return { ...landedOf(t), slot };
    }),
  };
}

/** lcp's reader for `network` over the JSON-RPC endpoint at `url`, its calls ending by `deadline`. */
export function svmReader(network: SolanaNetwork, url: string, deadline: number): SvmReader {
  const call = (method: string, params: unknown[]) => solanaRpc(url, method, params, deadline);
  const slot = async (commitment: SvmCommitment, minContextSlot?: bigint) => {
    if (minContextSlot !== undefined && (minContextSlot < 0n || minContextSlot > BigInt(Number.MAX_SAFE_INTEGER))) {
      return malformed("getSlot's minContextSlot is not a slot");
    }
    const config = minContextSlot === undefined ? { commitment } : { commitment, minContextSlot: Number(minContextSlot) };
    return int(await call("getSlot", [config]), "getSlot");
  };
  return {
    network,
    slot,
    async transaction(signature, commitment) {
      const result = await call("getTransaction", [
        signature,
        { encoding: "base64", commitment, maxSupportedTransactionVersion: 1 },
      ]);
      return result === null ? { notFound: true } : landedOf(result);
    },
    async signatures(address, page) {
      // lcp gives `minContextSlot` as a bigint, which JSON cannot carry: the node takes it as a JSON number, within the
      // range this reader reads a slot in.
      const { minContextSlot, ...rest } = page;
      if (minContextSlot !== undefined && (minContextSlot < 0n || minContextSlot > BigInt(Number.MAX_SAFE_INTEGER))) {
        return malformed("getSignaturesForAddress's minContextSlot is not a slot");
      }
      const options = minContextSlot === undefined ? rest : { ...rest, minContextSlot: Number(minContextSlot) };
      // A node not yet at `minContextSlot` refuses the call: a load-balanced endpoint can answer it from a backend a
      // slot or two behind the one that gave lcp the slot. It is asked again, about a slot later, a few times within the
      // deadline; the refusal is never an answer, and the last one rejects.
      let result: unknown;
      for (let tried = 1; ; tried++) {
        try {
          result = await call("getSignaturesForAddress", [address, options]);
          break;
        } catch (e) {
          const behind = e instanceof RpcRefusal && e.rpcCode === MIN_CONTEXT_SLOT_NOT_REACHED;
          if (!behind || tried >= BEHIND_TRIES || deadline - performance.now() <= BEHIND_WAIT_MS) throw e;
          await sleep(BEHIND_WAIT_MS);
        }
      }
      if (!Array.isArray(result)) return malformed("getSignaturesForAddress is not a list");
      return result.map((s): SvmSignature => {
        if (!isObject(s) || typeof s["signature"] !== "string") return malformed("a signature entry");
        const memo = s["memo"];
        return { signature: s["signature"], slot: int(s["slot"], "a signature's slot"), memo: typeof memo === "string" ? memo : null };
      });
    },
    // A block's size is the chain's, and no constant of the reader's bounds it, nor its time: the answer is read whole
    // for as long as the node keeps sending it (`postJsonWhileSending`). A node that holds no block at the slot answers
    // one of `NO_BLOCK`, or null.
    async block(at) {
      if (at > BigInt(Number.MAX_SAFE_INTEGER)) return malformed("getBlock's slot is not a slot");
      const config = { commitment: "finalized", transactionDetails: "full", encoding: "base64", rewards: false, maxSupportedTransactionVersion: 255 };
      let result: unknown;
      try {
        result = resultOf("getBlock", await postJsonWhileSending(url, { jsonrpc: "2.0", id: 1, method: "getBlock", params: [Number(at), config] }, deadline));
      } catch (e) {
        if (e instanceof RpcRefusal && e.rpcCode !== undefined && NO_BLOCK.has(e.rpcCode)) return { noBlock: true };
        throw e;
      }
      return result === null ? { noBlock: true } : blockOf(at, result);
    },
    async firstAvailableBlock() {
      return int(await call("getFirstAvailableBlock", []), "getFirstAvailableBlock");
    },
    async account(address, commitment) {
      const result = await call("getAccountInfo", [address, { encoding: "base64", commitment }]);
      if (!isObject(result) || !isObject(result["context"])) return malformed("getAccountInfo");
      const at = int(result["context"]["slot"], "the context slot");
      const value = result["value"];
      if (value === null) return { slot: at, value: null };
      if (!isObject(value) || typeof value["owner"] !== "string") return malformed("an account");
      return { slot: at, value: { owner: value["owner"], data: base64Of(value["data"], "the account's data") } };
    },
  };
}

/** The Compute Budget program, whose instructions set a transaction's compute-unit limit (2) and price (3). */
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
/** Solana's base fee per signature, in lamports. */
const LAMPORTS_PER_SIGNATURE = 5_000n;
/** The most compute units one transaction may request, the bound where none is set. */
const MAX_COMPUTE_UNITS = 1_400_000n;

/**
 * The most a transaction's own fields let it pay, in lamports: its base fee, one per signature its message requires,
 * and its priority fee, its compute-unit limit times its price in micro-lamports, rounded up.
 */
export function feeBound(wireBase64: string): bigint {
  const tx = getTransactionDecoder().decode(Buffer.from(wireBase64, "base64"));
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  const base = BigInt(message.header.numSignerAccounts) * LAMPORTS_PER_SIGNATURE;
  if (!("instructions" in message)) {
    // A version-1 message states its priority fee in lamports among its configuration values, the first when its mask
    // sets both bits of it (TRANSACTION_CONFIG_PRIORITY_FEE_LAMPORTS_BIT_MASK, 3).
    const first = (message.configMask & 3) === 3 ? message.configValues[0] : undefined;
    return base + (first?.kind === "u64" ? first.value : 0n);
  }
  let limit = MAX_COMPUTE_UNITS;
  let price = 0n;
  for (const ix of message.instructions) {
    if (message.staticAccounts[ix.programAddressIndex] !== COMPUTE_BUDGET || ix.data === undefined) continue;
    const data = Buffer.from(ix.data);
    if (data[0] === 2 && data.length >= 5) limit = BigInt(data.readUInt32LE(1));
    if (data[0] === 3 && data.length >= 9) price = data.readBigUInt64LE(1);
  }
  return base + (limit * price + 999_999n) / 1_000_000n;
}

/**
 * The fee a transaction a class sent paid, as the node shows it once included (`meta.fee`); until then the bound of the
 * transaction the payer gave, where the payment carries one; a transaction neither shown nor given rejects.
 */
export async function chargedOn(
  url: string,
  signature: string,
  given: string | undefined,
  deadline: number,
): Promise<{ fee: bigint; included: boolean }> {
  const result = await solanaRpc(url, "getTransaction", [signature, { encoding: "base64", commitment: "confirmed", maxSupportedTransactionVersion: 1 }], deadline);
  if (result !== null) {
    const meta = isObject(result) ? result["meta"] : undefined;
    return { fee: int(isObject(meta) ? meta["fee"] : undefined, "the fee"), included: true };
  }
  if (given === undefined) throw new NodeError("malformed", true, `the node holds no transaction ${signature}`);
  return { fee: feeBound(given), included: false };
}
