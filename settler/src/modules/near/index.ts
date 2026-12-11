/**
 * The NEAR module for `x402/exact/near` on each configured network: `@x402/near` 2.31.0's facilitator class,
 * registered unchanged. The payer signs a NEP-366 delegate action; the seller's relayer account wraps it in a
 * transaction of its own, which it signs and whose gas and one-yoctoNEAR deposit it pays (`extra.key` `relayer`). The
 * relayer reaches the module as the `FacilitatorNearSigner` the class takes, and its account is in `signers`. lcp's
 * checks name the instrument, the payer's access key and its nonce; lcp's read goes through the seller's RPC node.
 */
import { isRefusal, type Refusal } from "@integraledger/lcp";
import {
  exactNear,
  type NearCursor,
  type NearFunctionCall,
  type NearKeyChange,
  type NearKeyChanges,
  type NearMark,
  type NearNetwork,
  type NearOutcome,
  type NearReader,
  type NearReceipt,
  type NearRef,
} from "@integraledger/lcp/near";
import type { PaymentRequirements as LcpOption } from "@integraledger/lcp/x402";
import type { Network } from "@x402/core/types";
import type { FacilitatorNearSigner } from "@x402/near";
import { ExactNearScheme } from "@x402/near/exact/facilitator";
import { isObject } from "../../answers.js";
import { NodeError, postJson, postJsonWhileActive, postWhileActiveInParts } from "../../http.js";
import { JsonParts, type JsonPath } from "../../json-parts.js";
import { outcomeOf, type Instrumented, type Module, type ModuleStarter, type Refused, type Registration, type X402Payment } from "../../module.js";

export interface NearConfig {
  /** The network, exactly one. */
  readonly network: NearNetwork;
  /** The seller's relayer account and key, with its RPC node, as `@x402/near`'s facilitator class takes them. */
  readonly signer: FacilitatorNearSigner;
  /** The seller's RPC node, which lcp's read and the fee count use. */
  readonly rpc: string;
}

function reasonOf(r: Refusal): string {
  if (r.code === "x402/not-v2") return "invalid_x402_version";
  if (r.code.startsWith("x402/option") || r.code === "near/option-malformed") return "invalid_payment_requirements";
  return "invalid_payload";
}

async function checked(p: X402Payment): Promise<NearRef | Refusal> {
  const bound = await exactNear.bound(p.payload);
  if (isRefusal(bound)) return bound;
  // The requirements arrive as JSON, which lcp's option type names.
  return exactNear.reference(p.payload, p.requirements as LcpOption);
}

/** The error's cause name, where the RPC answered one: `UNKNOWN_ACCESS_KEY`, `UNKNOWN_BLOCK`, `GARBAGE_COLLECTED_BLOCK`. */
function causeOf(error: unknown): string | undefined {
  const cause = isObject(error) ? error["cause"] : undefined;
  return isObject(cause) && typeof cause["name"] === "string" ? cause["name"] : undefined;
}

function height(v: unknown): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  throw new NodeError("malformed", true, "a block height");
}

/** A u64 the RPC writes as a JSON number (a nonce, a height, gas): a safe non-negative integer, else malformed. */
function u64(v: unknown, what: string): bigint {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  throw new NodeError("malformed", true, what);
}

/** A string member of an RPC answer, else malformed. */
function text(v: unknown, what: string): string {
  if (typeof v === "string") return v;
  throw new NodeError("malformed", true, what);
}

/**
 * The actions of a transaction or a delegate action as the RPC writes them (`ActionView`): a `FunctionCall` as
 * `NearFunctionCall`, its `deposit` a decimal string; every other action, `Delegate` among them, as null.
 */
function actionsOf(actions: unknown): (NearFunctionCall | null)[] {
  if (!Array.isArray(actions)) throw new NodeError("malformed", true, "an action list");
  return actions.map((x) => {
    const f = isObject(x) && isObject(x["FunctionCall"]) ? x["FunctionCall"] : undefined;
    if (f === undefined) return null;
    const deposit = text(f["deposit"], "a deposit");
    if (!/^[0-9]+$/.test(deposit)) throw new NodeError("malformed", true, "a deposit");
    return { methodName: text(f["method_name"], "a method name"), argsBase64: text(f["args"], "function-call arguments"), gas: u64(f["gas"], "gas"), deposit: BigInt(deposit) };
  });
}

/**
 * The answer the RPC gave under HTTP 422, its body a JSON-RPC error; any other rejection of a call rejects. nearcore
 * answers `UNKNOWN_BLOCK` so for a height below its own head, and under 200 for one at or above it (2.15.1,
 * `chain/jsonrpc/src/lib.rs`, `handle_unknown_block`).
 */
function unprocessable(e: unknown): unknown {
  const answered = e instanceof NodeError ? e.answered : undefined;
  if (answered?.status === 422) {
    try {
      const a: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(answered.body));
      if (isObject(a) && isObject(a["error"])) return a;
    } catch {
      // A body that is no JSON-RPC answer says nothing beyond its status.
    }
  }
  throw e;
}

/**
 * One call whose answer the chain sizes, read as it arrives: each part of it `wanted` names is given to `give` as soon
 * as it ends, and nothing else of it is held. It answers the RPC's error where the answer is one; an answer that is
 * neither a result nor an error is malformed.
 */
async function callInParts(
  url: string,
  body: { readonly method: string } & Record<string, unknown>,
  deadline: number,
  wanted: (path: JsonPath) => boolean,
  give: (path: JsonPath, value: unknown) => void,
): Promise<unknown> {
  let error: unknown;
  let result = false;
  const parts = new JsonParts(
    (path) => {
      if (path[0] === "result" && path.length > 1) result = true;
      return (path.length === 1 && path[0] === "error") || wanted(path);
    },
    (path, value) => {
      if (path.length === 1) error = value;
      else give(path, value);
    },
  );
  await postWhileActiveInParts(url, body, (part) => parts.push(part), { deadline });
  parts.end();
  if (error === undefined && !result) throw new NodeError("malformed", true, body.method);
  return error;
}

/** The signed transaction of an `EXPERIMENTAL_tx_status` answer and the delegate action among its actions. */
function signedOf(tx: unknown): Pick<NearOutcome, "transaction" | "delegate"> {
  // A transaction the RPC writes with no signer is no signed transaction (its `external_call` envelope).
  const signed = isObject(tx) && typeof tx["signer_id"] === "string" ? tx : undefined;
  const actions: unknown[] = signed !== undefined && Array.isArray(signed["actions"]) ? signed["actions"] : [];
  // The delegate action among the actions: a `Delegate`'s `delegate_action` (NEP-366), or a `DelegateV2`'s, the `V2`
  // of its versioned payload, whose `nonce` is a `TransactionNonce`, an access key's `Nonce` or a gas key's
  // `GasKeyNonce` of one index (nearcore 2.13.0, `ActionView::DelegateV2`); nearcore refuses an action list holding two.
  const delegated = actions.find((x) => isObject(x) && (isObject(x["Delegate"]) || isObject(x["DelegateV2"])));
  const v1 = isObject(delegated) && isObject(delegated["Delegate"]) ? delegated["Delegate"]["delegate_action"] : undefined;
  const v2 = isObject(delegated) && isObject(delegated["DelegateV2"]) && isObject(delegated["DelegateV2"]["delegate_action"]) ? delegated["DelegateV2"]["delegate_action"]["V2"] : undefined;
  const d = isObject(v1) ? v1 : isObject(v2) ? v2 : undefined;
  if (delegated !== undefined && d === undefined) throw new NodeError("malformed", true, "a delegate action");
  const versioned = isObject(d) && isObject(d["nonce"]) ? d["nonce"] : undefined;
  const delegateNonce =
    versioned === undefined
      ? d?.["nonce"]
      : isObject(versioned["Nonce"])
        ? versioned["Nonce"]["nonce"]
        : isObject(versioned["GasKeyNonce"])
          ? versioned["GasKeyNonce"]["nonce"]
          : undefined;
  return {
    transaction:
      signed === undefined
        ? null
        : {
            signerId: text(signed["signer_id"], "a signer"),
            publicKey: text(signed["public_key"], "a public key"),
            nonce: u64(signed["nonce"], "a nonce"),
            receiverId: text(signed["receiver_id"], "a receiver"),
            actions: actionsOf(signed["actions"]),
          },
    delegate:
      d === undefined
        ? null
        : {
            senderId: text(d["sender_id"], "a delegate's sender"),
            publicKey: text(d["public_key"], "a delegate's key"),
            nonce: u64(delegateNonce, "a delegate's nonce"),
            maxBlockHeight: u64(d["max_block_height"], "a delegate's max_block_height"),
            receiverId: text(d["receiver_id"], "a delegate's receiver"),
            actions: actionsOf(d["actions"]),
          },
  };
}

/**
 * Of a receipt's function call, what lcp reads: its method, and of an `ft_on_transfer`'s arguments the `sender_id` and
 * the `amount` alone, so that no argument a payer's contract wrote is held, however many receipts it made. Arguments
 * that name neither read as none.
 */
function receiptCall(c: NearFunctionCall | null): NearFunctionCall | null {
  if (c === null) return null;
  let argsBase64 = "";
  if (c.methodName === "ft_on_transfer") {
    try {
      const args: unknown = JSON.parse(Buffer.from(c.argsBase64, "base64").toString("utf8"));
      const { sender_id, amount } = isObject(args) ? args : {};
      const short = (v: unknown): v is string => typeof v === "string" && v.length <= MAX_NAMED;
      if (short(sender_id) && short(amount)) argsBase64 = Buffer.from(JSON.stringify({ sender_id, amount })).toString("base64");
    } catch {
      // Arguments that are not JSON name neither.
    }
  }
  return { ...c, argsBase64 };
}

/** More than an account id (at most 64 characters) or an amount (39 digits) is written with. */
const MAX_NAMED = 128;

/**
 * The longest `SuccessValue` the reader keeps, in base64 characters. lcp reads a returned value only as the amount an
 * `ft_transfer_call` resolved with, a JSON string of at most 39 digits, 56 characters in base64, and reads a longer
 * one that was left out as it reads any value that is no amount.
 */
const MAX_VALUE = 1_024;

/** An action receipt of an `EXPERIMENTAL_tx_status` answer's `receipts` (`ReceiptView`), by its id; undefined for a data receipt. */
function receiptOf(v: unknown): { id: string; view: Pick<NearReceipt, "actions" | "inputDataIds" | "outputDataReceivers"> } | undefined {
  if (!isObject(v)) return undefined;
  const action = isObject(v["receipt"]) && isObject(v["receipt"]["Action"]) ? v["receipt"]["Action"] : undefined;
  if (action === undefined) return undefined;
  const inputs = action["input_data_ids"];
  const outputs = action["output_data_receivers"];
  if (!Array.isArray(inputs) || !inputs.every((d) => typeof d === "string") || !Array.isArray(outputs)) {
    throw new NodeError("malformed", true, "a receipt's data");
  }
  return {
    id: text(v["receipt_id"], "a receipt id"),
    view: {
      actions: actionsOf(action["actions"]).map(receiptCall),
      inputDataIds: inputs as string[],
      outputDataReceivers: outputs.map((d) => {
        if (!isObject(d)) throw new NodeError("malformed", true, "a receipt's data receiver");
        return { dataId: text(d["data_id"], "a data id"), receiverId: text(d["receiver_id"], "a data receiver") };
      }),
    },
  };
}

/** A receipt's outcome of an `EXPERIMENTAL_tx_status` answer's `receipts_outcome`, with the hash of the block it ran in. */
function ranOf(o: unknown): { receipt: NearReceipt; block?: string } | undefined {
  if (!isObject(o)) return undefined;
  const outcome = isObject(o["outcome"]) ? o["outcome"] : {};
  const status = isObject(outcome["status"]) ? outcome["status"] : {};
  const state = "Failure" in status ? "failure" : "SuccessValue" in status || "SuccessReceiptId" in status ? "success" : "pending";
  const value = typeof status["SuccessValue"] === "string" && status["SuccessValue"].length <= MAX_VALUE ? status["SuccessValue"] : undefined;
  const next = typeof status["SuccessReceiptId"] === "string" ? status["SuccessReceiptId"] : undefined;
  const made = outcome["receipt_ids"];
  if (made !== undefined && !(Array.isArray(made) && made.every((x) => typeof x === "string"))) throw new NodeError("malformed", true, "receipt ids");
  return {
    receipt: {
      id: String(o["id"]),
      executor: String(outcome["executor_id"]),
      outcome: state,
      ...(value === undefined ? {} : { value }),
      ...(next === undefined ? {} : { next }),
      ...(made === undefined ? {} : { receiptIds: made as string[] }),
    },
    ...(state !== "pending" && typeof o["block_hash"] === "string" ? { block: o["block_hash"] } : {}),
  };
}

/**
 * lcp's reader over the RPC node at `url`, its calls ending by `deadline`. `senders` are the accounts that relay the
 * seller's payments: a transaction lcp names without its signer, a settler's hint or `recover`'s transaction, is read
 * with each of them as `sender_account_id` until the node knows it, since the RPC reads a transaction by its hash only
 * with its signer's account (the profile `x402-exact-near-memo`, rule 9).
 */
export function nearReader(network: NearNetwork, url: string, deadline: number, senders: readonly string[] = []): NearReader {
  let id = 0;
  /** One call; `sized`, where the chain sizes its answer, reads it with no bound on its bytes or on its time. */
  async function rpc(method: string, params: unknown, sized = false): Promise<{ result?: unknown; error?: unknown }> {
    const body = { jsonrpc: "2.0", id: ++id, method, params };
    const a = await (sized ? postJsonWhileActive(url, body, { deadline }) : postJson(url, body, deadline - performance.now())).catch(unprocessable);
    if (!isObject(a)) throw new NodeError("malformed", true, method);
    // `query` answers some errors inside its result, as `error` beside the block it read.
    const inner = isObject(a["result"]) && typeof a["result"]["error"] === "string" ? { name: a["result"]["error"] } : undefined;
    if (a["error"] !== undefined || inner !== undefined) return { error: a["error"] ?? { cause: { name: /does not exist/.test(inner!.name) ? "UNKNOWN_ACCESS_KEY" : inner!.name } } };
    return { result: a["result"] };
  }
  /** The heights of the blocks asked, by their hashes: the receipts of one transaction share their blocks. */
  const heights = new Map<string, bigint>();
  async function blockHeight(hash: string): Promise<bigint | undefined> {
    const known = heights.get(hash);
    if (known !== undefined) return known;
    const a = await rpc("block", { block_id: hash });
    const header = isObject(a.result) ? a.result["header"] : undefined;
    if (!isObject(header)) return undefined;
    const at = height(header["height"]);
    heights.set(hash, at);
    return at;
  }
  /**
   * The transaction a receipt was made by and its signer, as `EXPERIMENTAL_receipt_to_tx` reads the receipt back to
   * them (https://docs.near.org/api-reference/post-experimental_receipt_to_tx; nearcore 2.12.0 and later), the height
   * the receipt changed the key at given as the hint near where it was made, from which a node that keeps no
   * receipt-to-transaction index scans the outcomes around it. Undefined where the node does not read it back: a receipt it has not
   * seen or cannot reach (`UNKNOWN_RECEIPT`, `DEPTH_EXCEEDED`), a node that keeps no such index and scans none
   * (`UNSUPPORTED`, `OUTCOMES_NOT_STORED`), and a node without the method (`METHOD_NOT_FOUND`); lcp then names the change
   * only by a transaction it read whose outcome lists the receipt. Any other failure rejects, so that the next read asks again.
   */
  const origins = new Map<string, { hash: string; signer: string } | undefined>();
  async function originOf(receipt: string, h: bigint): Promise<{ hash: string; signer: string } | undefined> {
    if (origins.has(receipt)) return origins.get(receipt);
    const a = await rpc("EXPERIMENTAL_receipt_to_tx", { receipt_id: receipt, block_height: Number(h) });
    let origin: { hash: string; signer: string } | undefined;
    if (a.error !== undefined) {
      const cause = causeOf(a.error);
      if (!["UNKNOWN_RECEIPT", "DEPTH_EXCEEDED", "UNSUPPORTED", "OUTCOMES_NOT_STORED", "METHOD_NOT_FOUND"].includes(cause ?? "")) {
        throw new NodeError("http-status", true, `receipt to tx: ${cause ?? "error"}`);
      }
    } else {
      const r = a.result;
      if (!isObject(r) || typeof r["transaction_hash"] !== "string" || typeof r["sender_account_id"] !== "string") {
        throw new NodeError("malformed", true, "a receipt's transaction");
      }
      origin = { hash: r["transaction_hash"], signer: r["sender_account_id"] };
    }
    origins.set(receipt, origin);
    return origin;
  }
  /** One block's changes of `type` for the account; `none` where the node gives no block at the height, `missing` where it pruned it. */
  async function changesAt(h: bigint, params: object): Promise<NearKeyChange[] | "none" | "missing"> {
    // The changes of the account's keys in one block, as many as the chain put there: read whole.
    const a = await rpc("EXPERIMENTAL_changes", { block_id: Number(h), ...params }, true);
    if (a.error !== undefined) {
      const cause = causeOf(a.error);
      if (cause === "GARBAGE_COLLECTED_BLOCK") return "missing";
      if (cause === "UNKNOWN_BLOCK") return "none";
      throw new NodeError("http-status", true, `changes: ${cause ?? "error"}`);
    }
    const changes = isObject(a.result) && Array.isArray(a.result["changes"]) ? a.result["changes"] : [];
    const out: NearKeyChange[] = [];
    for (const c of changes.filter(isObject)) {
      const change = isObject(c["change"]) ? c["change"] : {};
      const cause = isObject(c["cause"]) ? c["cause"] : {};
      // An access key's update holds the key's nonce in `access_key`; a gas key's nonce update, which nearcore stores
      // under the account's access-key prefix and so answers among these changes, holds it as `nonce`
      // (`StateChangeValueView::GasKeyNonceUpdate`); a deletion holds none.
      const key = change["access_key"];
      const nonce =
        c["type"] === "access_key_deletion" ? null : c["type"] === "gas_key_nonce_update" ? change["nonce"] : isObject(key) ? key["nonce"] : undefined;
      if (typeof change["public_key"] !== "string" || (nonce !== null && typeof nonce !== "number")) throw new NodeError("malformed", true, "a key change");
      // The change's cause (`StateChangeCauseView`): a transaction taken in, named by its hash with the account whose
      // key it is, its signer; or a receipt, named by its hash, read back to its transaction where the node can.
      const tx = cause["type"] === "transaction_processing" && typeof cause["tx_hash"] === "string" ? cause["tx_hash"] : undefined;
      const receipt = cause["type"] === "receipt_processing" && typeof cause["receipt_hash"] === "string" ? cause["receipt_hash"] : undefined;
      const transaction =
        tx !== undefined && typeof change["account_id"] === "string" ? { hash: tx, signer: change["account_id"] } : receipt === undefined ? undefined : await originOf(receipt, h);
      out.push({
        height: h,
        publicKey: change["public_key"],
        nonce: nonce === null ? null : BigInt(nonce),
        ...(receipt === undefined ? {} : { receipt }),
        ...(transaction === undefined ? {} : { transaction }),
      });
    }
    return out;
  }
  /**
   * The lowest and the highest heights whose blocks the node holds, `status`'s `sync_info.earliest_block_height` and
   * `sync_info.latest_block_height`; undefined where the node names none.
   */
  async function heldHeights(): Promise<{ earliest?: bigint; latest?: bigint }> {
    const a = await rpc("status", []);
    const sync = isObject(a.result) ? a.result["sync_info"] : undefined;
    const of = (v: unknown): bigint | undefined => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : undefined);
    const earliest = isObject(sync) ? of(sync["earliest_block_height"]) : undefined;
    const latest = isObject(sync) ? of(sync["latest_block_height"]) : undefined;
    return { ...(earliest === undefined ? {} : { earliest }), ...(latest === undefined ? {} : { latest }) };
  }
  /**
   * `EXPERIMENTAL_tx_status` with `wait_until` "NONE" (https://docs.near.org/api-reference/post-experimental_tx_status):
   * the signed `transaction`, its signer, key, nonce, receiver and actions, the `Delegate` action among them where it
   * holds one; and each of `receipts_outcome`, its `executor_id`, its `status` (`SuccessValue` its value, where it can
   * be an amount, `SuccessReceiptId` the receipt it names, `Failure`, or `Unknown` while it has not run), the height of its
   * `block_hash` and its `receipt_ids`, with, from `receipts`, the receipt's actions as lcp reads them (`receiptCall`),
   * `input_data_ids` and `output_data_receivers`. Null where the node does not know the transaction (`UNKNOWN_TRANSACTION`).
   *
   * The chain sizes the answer, and no fixed bound holds it. The RPC gives one receipt by its id
   * (`EXPERIMENTAL_receipt`) and one receipt's outcome (`light_client_proof`), but the signed transaction only with
   * every receipt it made: up to 1 PGas of them (`max_total_prepaid_gas`), each of at most 4,194,304 bytes
   * (`max_receipt_size`) and returning as many (`max_length_returned_data`), some 300 MB of JSON from one transaction
   * its payer pays about 0.1 NEAR for (nearcore 2.15.1, `core/parameters/res/runtime_configs/parameters.yaml`). So the
   * answer is read as it arrives, for as long as the node keeps sending it, one receipt at a time, and of each only
   * what lcp reads is kept: what is held at once is the transaction, of at most 1,572,864 bytes
   * (`max_transaction_size`), one receipt or outcome, and a few short members of each before it.
   */
  async function statusOf(txHash: string, sender: string | undefined): Promise<NearOutcome | null> {
    const params = { tx_hash: txHash, ...(sender === undefined ? {} : { sender_account_id: sender }), wait_until: "NONE" };
    const held: { status: string; signed: Pick<NearOutcome, "transaction" | "delegate"> } = { status: "", signed: { transaction: null, delegate: null } };
    const views = new Map<string, Pick<NearReceipt, "actions" | "inputDataIds" | "outputDataReceivers">>();
    const ran: { receipt: NearReceipt; block?: string }[] = [];
    const error = await callInParts(
      url,
      { jsonrpc: "2.0", id: ++id, method: "EXPERIMENTAL_tx_status", params },
      deadline,
      ([result, member, element, ...below]) =>
        result === "result" &&
        below.length === 0 &&
        (element === undefined ? member === "final_execution_status" || member === "transaction" : element === "*" && (member === "receipts" || member === "receipts_outcome")),
      ([, member], value) => {
        if (member === "transaction") held.signed = signedOf(value);
        else if (member === "receipts") {
          const r = receiptOf(value);
          if (r !== undefined) views.set(r.id, r.view);
        } else if (member === "receipts_outcome") {
          const r = ranOf(value);
          if (r !== undefined) ran.push(r);
        } else if (typeof value === "string") held.status = value;
      },
    );
    if (error !== undefined) {
      if (causeOf(error) === "UNKNOWN_TRANSACTION") return null;
      throw new NodeError("http-status", true, `tx status: ${causeOf(error) ?? "error"}`);
    }
    const receipts: NearReceipt[] = [];
    for (const { receipt, block } of ran) {
      const at = block === undefined ? undefined : await blockHeight(block);
      receipts.push({ ...receipt, ...(at === undefined ? {} : { height: at }), ...views.get(receipt.id) });
    }
    return { status: held.status, ...held.signed, receipts };
  }
  async function finalHeight(): Promise<bigint> {
    const a = await rpc("block", { finality: "final" });
    const header = isObject(a.result) ? a.result["header"] : undefined;
    if (!isObject(header)) throw new NodeError("malformed", true, "the final block");
    return height(header["height"]);
  }
  /** The header of the block at a height, or null where the node answers none there. */
  async function headerAt(h: bigint): Promise<Record<string, unknown> | null> {
    const a = await rpc("block", { block_id: Number(h) });
    if (a.error !== undefined) {
      const cause = causeOf(a.error);
      if (cause === "UNKNOWN_BLOCK" || cause === "GARBAGE_COLLECTED_BLOCK") return null;
      throw new NodeError("http-status", true, `block: ${cause ?? "error"}`);
    }
    const header = isObject(a.result) ? a.result["header"] : undefined;
    if (!isObject(header)) throw new NodeError("malformed", true, "a block");
    return header;
  }
  /**
   * The height of the next block, at most `to`, where its header shows that NEAR produced no block at `h`: the height
   * of the block before it, `prev_height` (nearcore 2.15.1, `core/primitives/src/views.rs`, `BlockHeaderView`), is
   * below `h`. Undefined where none does: the node answers `UNKNOWN_BLOCK` for a height NEAR skipped as it does for one
   * whose block it pruned and one it has not reached, and only the chain of headers tells the first apart. The blocks
   * after `h` that the node does not hold either are passed over, one it has pruned by the earliest height it states.
   */
  async function afterSkipped(h: bigint, to: bigint): Promise<bigint | undefined> {
    let next = h + 1n;
    let header = next <= to ? await headerAt(next) : null;
    if (header === null && next < to) {
      const held = await heldHeights();
      if (held.earliest !== undefined && held.earliest > next) next = held.earliest - 1n;
      while (header === null && next < to && (held.latest === undefined || next < held.latest) && deadline - performance.now() > 0) header = await headerAt(++next);
    }
    const before = header?.["prev_height"];
    return Number.isSafeInteger(before) && BigInt(before as number) < h ? next : undefined;
  }
  /**
   * Block by block from `from` to `to`, as far as the deadline lets the read go, passing over the heights NEAR skipped.
   * Once it holds a change and half the time it began with has passed, it stops after the block it read last, so that
   * the reads of those changes' transactions, which lcp makes after the range, keep the other half. A read that fails
   * past the range's start, and a height whose block the node neither gives nor shows skipped, pruned or not reached,
   * ends the range before it, and what was read stands; at the range's start, the one rejects, and the other is history
   * the node does not hold.
   */
  async function range(from: bigint, to: bigint, params: object): Promise<NearKeyChanges> {
    const changes: NearKeyChange[] = [];
    let through = from - 1n;
    const began = performance.now();
    const half = began + (deadline - began) / 2;
    for (let h = from; h <= to; h++) {
      const now = performance.now();
      if (deadline - now <= 0 || (changes.length > 0 && now >= half)) break;
      let at: NearKeyChange[] | "none" | "missing";
      let next: bigint | undefined;
      try {
        at = await changesAt(h, params);
        if (at === "none") next = await afterSkipped(h, to);
      } catch (e) {
        if (h === from) throw e;
        break;
      }
      if (at === "missing" || (at === "none" && next === undefined)) {
        if (h === from) return { history: "missing" };
        break;
      }
      if (at === "none") h = next! - 1n;
      else changes.push(...at);
      through = h;
    }
    return { changes, through };
  }
  return {
    network,
    async txStatus(txHash, sender): Promise<NearOutcome | null> {
      // A transaction named without its signer is read as each account that relays the seller's payments signed it.
      for (const account of sender === undefined ? (senders.length === 0 ? [undefined] : senders) : [sender]) {
        const o = await statusOf(txHash, account);
        if (o !== null) return o;
      }
      return null;
    },
    finalHeight,
    /**
     * `status`'s `sync_info.earliest_block_height`, the lowest height whose block the node holds (nearcore
     * `core/primitives/src/views.rs`, `StatusSyncInfo`, an `Option<BlockHeight>`): null where the node names none.
     */
    async earliestHeight(): Promise<bigint | null> {
      const a = await rpc("status", []);
      if (a.error !== undefined) throw new NodeError("http-status", true, `status: ${causeOf(a.error) ?? "error"}`);
      const sync = isObject(a.result) ? a.result["sync_info"] : undefined;
      if (!isObject(sync)) throw new NodeError("malformed", true, "a status");
      const earliest = sync["earliest_block_height"];
      if (earliest === null || earliest === undefined) return null;
      if (typeof earliest !== "number" || !Number.isSafeInteger(earliest) || earliest < 0) {
        throw new NodeError("malformed", true, "a status's earliest_block_height");
      }
      return BigInt(earliest);
    },
    async accessKeyNonce(account, publicKey, finality: NearMark) {
      const a = await rpc("query", { request_type: "view_access_key", finality: finality === "final" ? "final" : "optimistic", account_id: account, public_key: publicKey });
      if (a.error !== undefined) {
        if (causeOf(a.error) !== "UNKNOWN_ACCESS_KEY") throw new NodeError("http-status", true, `view_access_key: ${causeOf(a.error) ?? "error"}`);
        const at = isObject(a.error) && isObject(a.error["cause"]) && isObject(a.error["cause"]["info"]) ? a.error["cause"]["info"]["block_height"] : undefined;
        return { nonce: null, blockHeight: at === undefined ? await finalHeight() : height(at) };
      }
      const r = a.result;
      if (!isObject(r) || typeof r["nonce"] !== "number") throw new NodeError("malformed", true, "an access key");
      return { nonce: BigInt(r["nonce"]), blockHeight: height(r["block_height"]) };
    },
    async accountKeyChanges(account, from, to) {
      return range(from, to, { changes_type: "all_access_key_changes", account_ids: [account] });
    },
  };
}

/** The module of `x402/exact/near` on the configured network. */
export function nearModule(c: NearConfig): Module {
  const network = c.network as Network;
  return {
    // The standard token refuses a zero ft_transfer, so the kind does not take zero.
    descriptor: { name: "near", key: "relayer", pairings: [exactNear.id], acceptsZero: [] },
    network,
    facilitator: new ExactNearScheme(c.signer),
    record: {
      async instrument(p): Promise<Instrumented | Refused> {
        const ref = await checked(p);
        if (isRefusal(ref)) return { refused: reasonOf(ref) };
        return {
          pairing: exactNear.id,
          // The access key's nonce is single-use for that key of the sender's account.
          instrument: { by: "single-use", network, signer: ref.payer, scope: ref.publicKey, value: ref.nonce },
          nonce: exactNear.data.nonce,
          // Its life ends at max_block_height, a height, which no clock bounds from above.
          keep: { until: "settler" },
        };
      },
      async position(_p, at) {
        return nearReader(c.network, c.rpc, at.deadline).finalHeight();
      },
      async read(p, at) {
        const ref = await checked(p);
        if (isRefusal(ref)) return outcomeOf({ state: "unreadable", reason: "unparseable", foreign: [] });
        const search = at.search as NearCursor | undefined;
        const after = at.from as bigint | undefined;
        return outcomeOf(
          await exactNear.status(at.transaction === undefined ? ref : { ...ref, transaction: at.transaction }, nearReader(c.network, c.rpc, at.deadline, c.signer.getRelayerIds()), {
            act: "payment",
            finality: "final",
            ...(search === undefined ? {} : { search }),
            ...(after === undefined ? {} : { after }),
          }),
        );
      },
      /**
       * The signed delegate action's validity, from one `view_access_key` of the payer's key at the latest head
       * (`optimistic`), which gives the key's nonce and that head's height: `passed` where the key is gone, where its
       * nonce is at or past the one signed, the runtime taking a delegate action only above it, or where the head's
       * height is at or past `max_block_height`, a relayer's transaction sent now running the action in a later block,
       * which the runtime refuses above that height; else `open`. A payment lcp's checks refuse is `passed`.
       */
      async validity(p, at) {
        const ref = await checked(p);
        if (isRefusal(ref)) return "passed";
        const key = await nearReader(c.network, c.rpc, at.deadline).accessKeyNonce(ref.payer, ref.publicKey, "optimistic");
        if (key.nonce === null || key.nonce >= BigInt(ref.nonce)) return "passed";
        return key.blockHeight >= BigInt(ref.maxBlockHeight) ? "passed" : "open";
      },
    },
    fees: {
      // The relayer pays the gas of every transaction it sends.
      paysFee: () => true,
      payerBroadcast: () => false,
      async charged(_p, sent) {
        // The gas the relayer's transaction burnt, its own and its receipts', as the node's outcome shows it, read one
        // outcome at a time, for the chain sizes the answer (`nearReader`'s `statusOf`).
        let fee = 0n;
        let outcomes = 0;
        const error = await callInParts(
          c.rpc,
          { jsonrpc: "2.0", id: 1, method: "EXPERIMENTAL_tx_status", params: { tx_hash: sent.transaction, sender_account_id: c.signer.getRelayerIds()[0], wait_until: "NONE" } },
          sent.deadline,
          ([result, member, ...element]) => result === "result" && ((member === "transaction_outcome" && element.length === 0) || (member === "receipts_outcome" && element.length === 1)),
          (_path, o) => {
            const burnt = isObject(o) && isObject(o["outcome"]) ? o["outcome"]["tokens_burnt"] : undefined;
            if (typeof burnt !== "string" || !/^\d+$/.test(burnt)) throw new NodeError("malformed", true, "tokens_burnt");
            fee += BigInt(burnt);
            outcomes++;
          },
        );
        if (error !== undefined || outcomes === 0) throw new NodeError("malformed", true, "a transaction status");
        return { fee, included: true };
      },
    },
  };
}

export function nearRegistration(c: NearConfig): Registration {
  return { network: c.network as Network, module: nearModule(c), own: [] };
}

/** The module's start: one registration of `exact` per configured network. */
export const starter: ModuleStarter<readonly NearConfig[]> = {
  name: "near",
  async start(config) {
    return { registrations: config.map(nearRegistration) };
  },
};
