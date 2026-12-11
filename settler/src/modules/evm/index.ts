/**
 * The `evm` module: x402's published EVM facilitator classes of `@x402/evm` 2.31.0, one module for each configured
 * scheme on one `eip155` network. `exact` settles EIP-3009 and Permit2 (`ExactEvmScheme`), `upto` Permit2
 * (`UptoEvmScheme`), `auth-capture` the commerce-payments escrow over either (`AuthCaptureEvmScheme`), and
 * `batch-settlement` the payment channel, in each of its modes (`BatchSettlementEvmScheme`). Each class verifies and
 * settles unchanged; the module adds the profile's pure checks, which lcp's codecs make before the class is asked, the
 * record's key and lcp's read, and what the fee budget counts. The key is the seller's gas key: it sends each
 * transaction and pays its gas, so `extra.key` is `relayer` and its address is the class's signer. A class names in its
 * answer the one transaction that pays, which the core counts; the module counts every transaction the key sends, so
 * that one the class sends and does not name, the deployment of a payer's ERC-6492 wallet, is counted too.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Eip155, EvmReader, Hex } from "@integraledger/lcp/evm";
import type { PendingSettlementStore } from "@x402/core/facilitator";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator, SettleResponse } from "@x402/core/types";
import { AuthCaptureEvmScheme, type AuthCaptureFacilitatorConfig } from "@x402/evm/auth-capture/facilitator";
import { batchSettlementABI, computeChannelId } from "@x402/evm/batch-settlement";
import { BatchSettlementEvmScheme } from "@x402/evm/batch-settlement/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { UptoEvmScheme } from "@x402/evm/upto/facilitator";
import { BATCH_SETTLEMENT_ADDRESS, type FacilitatorEvmSigner } from "@x402/evm";
import { concat, encodeEventTopics, encodeFunctionData, keccak256, parseTransaction, recoverTransactionAddress, type Abi } from "viem";
import { NODE_TIMEOUT_MS } from "../../http.js";
import {
  beforeSend,
  namedBefore,
  outcomeOf,
  type ChainRead,
  phaseOf,
  sendsNamed,
  type Core,
  type FeeMeter,
  type FeeNeeds,
  type Module,
  type ModuleStarter,
  type ModuleState,
  type RecordNeeds,
  type Registration,
  type X402Payment,
} from "../../module.js";
import { isRefusal } from "@integraledger/lcp";
import { exactEip3009, positionOf } from "@integraledger/lcp/x402";
import { captureLanded, countAt, drainedAt, escrowRead, finalizedBlock, isVoidCall, unexecutedAt, voidOf, type FinalizedBlock, type SignedCall } from "./escrow.js";
import { admit, authorizationValidity, escrowMessage, instrumentOf, PAIRINGS, readOf, type Admitted, type EvmScheme } from "./forms.js";
import { chargedFrom, evmReader, feeShown, rpcCall } from "./node.js";
import { anchorsIn, finalizedReceipt, nonceProof, registerAnchors } from "./nonce-proof.js";

/** One `eip155` network the `evm` module serves. */
export interface EvmConfig {
  /** The network, `eip155:<chain id>`: one module per scheme on it. */
  readonly network: `eip155:${number}`;
  /** The seller's node, an EVM JSON-RPC endpoint, which lcp's reads and the fee's read go through. */
  readonly rpc: string;
  /**
   * The seller's gas key, as x402's EVM classes take it (`toFacilitatorEvmSigner` of a client over the same node): it
   * sends every transaction the module submits and pays its gas. For `auth-capture` it must also sign a transaction
   * without sending it, and send one signed (`EvmSender`): the escrow's calls are signed first, named in the record,
   * then sent, and the module does not start where `auth-capture` is registered with a key without these members.
   */
  readonly signer: FacilitatorEvmSigner & Partial<EvmSender>;
  /** The schemes registered on the network; every one of the four where absent. */
  readonly schemes?: readonly EvmScheme[];
  /** ERC-6492 factories `exact` and `batch-settlement` may call to deploy a payer's wallet; none where absent. */
  readonly eip6492AllowedFactories?: readonly string[];
  /** `auth-capture`'s own configuration (fee terms, operators, its authorizers), passed to its class unchanged. */
  readonly authCapture?: AuthCaptureFacilitatorConfig;
}

/**
 * A gas key that signs a transaction without sending it, and sends one signed: with viem's wallet client over a local
 * account, `prepareTransactionRequest` then `signTransaction`, and `sendRawTransaction`.
 */
export interface EvmSender {
  /**
   * Signs, and does not send, a transaction from the key calling `to` with `data`: its gas and fees filled as viem's
   * `prepareTransactionRequest` fills them, unless the request names them (`gas`, and `maxFeePerGas` with
   * `maxPriorityFeePerGas`, which a replacement at the same nonce names), and its nonce, unless `nonce`
   * names one, the key's `pending` count. The signed transaction, serialized.
   */
  signTransaction(request: {
    readonly to: Hex;
    readonly data: Hex;
    readonly gas?: bigint;
    readonly nonce?: number;
    readonly maxFeePerGas?: bigint;
    readonly maxPriorityFeePerGas?: bigint;
  }): Promise<Hex>;
  /** Sends a signed, serialized transaction (`eth_sendRawTransaction`), once: its hash. */
  sendRawTransaction(request: { readonly serializedTransaction: Hex }): Promise<Hex>;
}

/** Where the module keeps the signed bytes of an escrow call it named, by their hash. */
function keptAt(transaction: string): string {
  return `signed:${transaction.toLowerCase()}`;
}

/**
 * Where the module records the void of the payment's remainder an escrow capture's claim carries, by the message's row
 * key: written before anything is sent for it, so that the void is sent whichever body of the row is presented next.
 */
function voidAt(message: string): string {
  return `void-for:${message}`;
}

/** The void the claim of the escrow capture `p` (row key `message`) carries, as recorded before its send; undefined where none. */
async function recordedVoid(state: ModuleState, message: string, p: X402Payment): Promise<X402Payment | undefined> {
  const body = await state.get(voidAt(message));
  return typeof body === "object" && body !== null ? { payload: { ...p.payload, payload: body as Record<string, unknown> }, requirements: p.requirements } : undefined;
}

/**
 * Where the module marks an escrow call it signed and has not yet named in the claim's row (`beforeSend`), by its hash:
 * set before the naming, deleted once the naming holds. Nothing sends those bytes unless a row names them first (this
 * settle's send, or another's same bytes again, each after its own naming), so a marked transaction no row named was
 * never given to the node: a settle whose naming the fence refused, or one stopped between signing and naming.
 */
function unnamedAt(transaction: string): string {
  return `unnamed:${transaction.toLowerCase()}`;
}

/** Where the module lists the transactions whose signed bytes it keeps for one escrow message, by the message's row key. */
function listedAt(message: string): string {
  return `signed-for:${message}`;
}

/**
 * Where the module keeps the position at issue the option of an escrow's hold states, by the payment it opens: its
 * network, its payer and the salt of its `PaymentInfo`, which the hold's payload carries and every later message's
 * `paymentInfo` names. The capture, void and refund of the payment read the escrow's events from it where their own
 * requirements state none, as x402's lifecycle manager builds them.
 */
function issuedAt(network: string, payer: string, salt: unknown): string | undefined {
  let n: bigint;
  try {
    n = BigInt(String(salt));
  } catch {
    return undefined;
  }
  return /^0x[0-9a-fA-F]{40}$/.test(payer) && n >= 0n ? `issued-for:${network}:${payer.toLowerCase()}:${n.toString(10)}` : undefined;
}

/** `issuedAt` for a hold's payment: its signer and its `salt`, as x402's auth-capture payload carries them. */
function issuedOfHold(network: string, payload: PaymentPayload): string | undefined {
  const body = payload.payload as Record<string, unknown>;
  const signed = (isRecord(body["authorization"]) ? body["authorization"] : isRecord(body["permit2Authorization"]) ? body["permit2Authorization"] : {}) as Record<string, unknown>;
  return typeof signed["from"] === "string" ? issuedAt(network, signed["from"], body["salt"]) : undefined;
}

/** `issuedAt` for a later message's payment: the payer and the salt of the `paymentInfo` it names. */
function issuedOfMessage(network: string, payload: PaymentPayload): string | undefined {
  const body = payload.payload as Record<string, unknown>;
  const info = isRecord(body["paymentInfo"]) ? body["paymentInfo"] : {};
  return typeof info["payer"] === "string" ? issuedAt(network, info["payer"], info["salt"]) : undefined;
}

/**
 * Where the module lists, beside the hold's kept position (`issuedAt`), the later messages of the payment whose last read
 * was not final, by their row keys: the position stays while one of them may still be read.
 */
function openAt(issued: string): string {
  return `open-for:${issued.slice("issued-for:".length)}`;
}

/** Adds `message` to the list `key` names, or takes it out, once, beside what other calls list. */
async function listed(state: ModuleState, key: string, message: string, add: boolean): Promise<readonly string[]> {
  for (;;) {
    const was = await state.get(key);
    const list = Array.isArray(was) ? (was as string[]) : [];
    const next = add ? (list.includes(message) ? list : [...list, message]) : list.filter((m) => m !== message);
    if (next.length === list.length && (add || !list.includes(message))) return list;
    if (await state.swap(key, was, next)) return next;
  }
}

/** The row key of an escrow message: its instrument's digest, as the record keys it. */
async function messageKey(network: string, p: X402Payment, a: Admitted): Promise<string | undefined> {
  const i = await instrumentOf(network as Network, p, a);
  return "refused" in i || i.instrument.by !== "digest" ? undefined : i.instrument.digest;
}

/**
 * The escrow message whose class settle is running, where one is: its row key (the instrument's digest), and the
 * transactions this settle named for it, first to last.
 */
const settlingMessage = new AsyncLocalStorage<{ readonly key: string; readonly names: string[]; readonly payment: X402Payment }>();

/** Lists `transaction` under the escrow message `message`, beside those listed before, once. */
async function listUnder(state: ModuleState, message: string, transaction: string): Promise<void> {
  for (;;) {
    const was = await state.get(listedAt(message));
    const listed = Array.isArray(was) ? (was as string[]) : [];
    if (listed.includes(transaction.toLowerCase())) return;
    if (await state.swap(listedAt(message), was, [...listed, transaction.toLowerCase()])) return;
  }
}

/** The transactions whose signed bytes the module keeps for the escrow message `message`: those its claim named. */
async function listedOf(state: ModuleState, message: string): Promise<readonly string[]> {
  const listed = await state.get(listedAt(message));
  return Array.isArray(listed) ? (listed as string[]) : [];
}

/**
 * Deletes the signed bytes the module keeps for the escrow message `message`, and their list: called once the read
 * shows the message final at the finalized block, after which no settle of its row sends anything again.
 */
async function forget(state: ModuleState, message: string): Promise<void> {
  const listed = await state.get(listedAt(message));
  for (const t of Array.isArray(listed) ? (listed as string[]) : []) {
    await state.delete(keptAt(t));
    await state.delete(whenAt(t));
    await state.delete(unnamedAt(t));
  }
  await state.delete(listedAt(message));
  await state.delete(voidAt(message));
}

/** A JSON-RPC object, as the node answers one. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * What the node shows of a signed transaction by its hash: `mined` where it names the block that holds it, `held` where
 * it holds it unmined, `unshown` where it answers nothing for it. `unshown` is no fact about the chain: a node behind
 * the block that holds it, or one that dropped it from its pool, answers the same.
 */
async function shownOf(rpc: string, signed: Hex, deadline: number): Promise<"mined" | "held" | "unshown"> {
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [keccak256(signed)], deadline);
  if (t === null) return "unshown";
  if (!isRecord(t)) throw new Error("the node's transaction is not one JSON-RPC defines");
  return t["blockNumber"] === null || t["blockNumber"] === undefined ? "held" : "mined";
}

/**
 * Whether the node's `pending` count for `from`, or its count at the latest block, is above `nonce`: it holds a
 * transaction at that nonce, mined or in its pool, perhaps this one. Both are read, since a node can answer a `pending`
 * count below its own `latest` count for a moment after a block.
 */
async function heldAt(rpc: string, from: Hex, nonce: number, deadline: number): Promise<boolean> {
  for (const at of ["pending", "latest"]) {
    const v = await rpcCall(rpc, "eth_getTransactionCount", [from, at], deadline);
    if (typeof v !== "string") throw new Error("the node's transaction count is not a quantity");
    if (BigInt(v) > BigInt(nonce)) return true;
  }
  return false;
}

/** The nonce and the sending account of a signed transaction. */
async function senderOf(signed: Hex): Promise<{ readonly nonce: number; readonly from: Hex }> {
  const from = (await recoverTransactionAddress({ serializedTransaction: signed as never })).toLowerCase() as Hex;
  return { nonce: parseTransaction(signed).nonce ?? 0, from };
}

/**
 * Whether a signed transaction makes the same call as one to `to` with `data`: the same contract and the same function
 * (its selector). Every transaction judged is one signed for the same message, so another function is the only other
 * call among them (a capture's, beside the void of its remainder); call data that differs past the selector (a
 * `dataSuffix` the class appends from the payment's extensions) is still the same call, and could execute it.
 */
function calls(signed: Hex, to: string, data: string): boolean {
  const t = parseTransaction(signed);
  return (t.to ?? "").toLowerCase() === to.toLowerCase() && (t.data ?? "0x").slice(0, 10).toLowerCase() === data.slice(0, 10).toLowerCase();
}

/**
 * The gas key as the auth-capture class takes it, each escrow call it writes (`writeContract`) signed first, its signed
 * bytes kept in the module's state for a claim whose calls are named (a capture's, void's or refund's, listed under its
 * message until the class answers it success or the read shows it final, then deleted), its hash named in the claim's
 * record (`beforeSend`, which writes only while no other settle has taken the claim since, and throws otherwise), and
 * only then sent. Every transaction signed before for the message (named by an earlier settle, by this one, or kept as a
 * replacement) is first judged, and nothing is sent where one of them may still execute it:
 *
 * - One still marked signed and not named (`unnamedAt`), and not named in the row as this run sees it (before this
 *   settle's claim, or by this run): the mark is deleted before its only fresh send, so it was never given to the node
 *   (the fence refused its naming, a stop came first, or the mark's deletion failed), and it is passed over unread.
 * - One the node shows mined, or holds unmined: for the same call, nothing more is sent (the read decides it, and a held
 *   one is replaced only at its own nonce, `replaced`); for another call (a capture, before the void of its remainder),
 *   it does not stop this one.
 * - One the node does not show, which is no fact about the chain: the block the node names `finalized` is read, by its
 *   hash, for two facts (EIP-1898). The gas key's transaction count there has passed its nonce, and the escrow's state
 *   there shows this message unexecuted (`unexecutedAt`): then it can never execute, and it is passed over. Where the
 *   count has not passed its nonce, it may still land: for the same call, its same signed bytes are sent again, and no
 *   other, unless the node's `pending` count shows a transaction held at its nonce (then nothing is sent); for another
 *   call, nothing is sent. Where the count has passed and the state does not show the message
 *   unexecuted, nothing is sent.
 *
 * A transaction is signed at a new nonce (the key's `pending` count) only where every one signed before is passed over.
 * A failed read sends nothing. A key that does not sign without sending sends no escrow call. A wait for a receipt
 * ends only with the receipt of the transaction waited for (`ownReceipt`), so that the class answers pending, and the
 * record's read decides, where another transaction took its nonce. Every other member is the key's own.
 */
function named(signer: FacilitatorEvmSigner & Partial<EvmSender>, rpc: string, state: ModuleState): FacilitatorEvmSigner {
  const { signTransaction, sendRawTransaction } = signer;
  return new Proxy(signer, {
    get(inner, member) {
      const value: unknown = Reflect.get(inner, member);
      if (member === "waitForTransactionReceipt" && typeof value === "function") {
        // A wait for an escrow call's receipt ends only with that call's own receipt (`ownReceipt`).
        return async (args: { hash: Hex }) => ownReceipt(args.hash, await value.call(inner, args));
      }
      if (member !== "writeContract") return typeof value === "function" ? value.bind(inner) : value;
      return async (args: { address: Hex; abi: Abi; functionName: string; args?: readonly unknown[]; gas?: bigint; dataSuffix?: Hex }) => {
        if (signTransaction === undefined || sendRawTransaction === undefined) {
          throw new Error("the gas key does not sign without sending (EvmSender): no escrow call is sent");
        }
        const deadline = performance.now() + NODE_TIMEOUT_MS;
        const data = concat([
          encodeFunctionData({ abi: args.abi, functionName: args.functionName, args: (args.args ?? []) as never }),
          ...(args.dataSuffix === undefined ? [] : [args.dataSuffix]),
        ]);
        const to = args.address.toLowerCase();
        const message = settlingMessage.getStore();
        const earlier: string[] = [];
        for (const t of [...namedBefore(), ...(message?.names ?? []), ...(message === undefined ? [] : await listedOf(state, message.key))]) {
          if (!earlier.includes(t.toLowerCase())) earlier.push(t.toLowerCase());
        }
        let finalized: FinalizedBlock | undefined;
        // The same signed bytes to send again, where one signed before for this call may still land: the last signed
        // at its nonce (a replacement after the one it replaced).
        let again: { readonly raw: Hex; readonly nonce: number } | undefined;
        // The transactions a row named, before this settle's claim or by it: only these can have been given to the node.
        const rowNamed = new Set([...namedBefore(), ...(message?.names ?? [])].map((t) => t.toLowerCase()));
        for (const t of earlier) {
          // Signed for the claim and never named in its row (its naming refused by the fence, or a stop before it): never
          // sent, so it can never land, and it stops nothing.
          if (!rowNamed.has(t) && (await state.get(unnamedAt(t))) !== undefined) continue;
          const kept = await state.get(keptAt(t));
          if (typeof kept !== "string") throw new Error(`the transaction named before, ${t}, has no signed bytes kept: nothing is sent`);
          const raw = kept as Hex;
          const same = calls(raw, to, data);
          const shown = await shownOf(rpc, raw, deadline);
          if (shown !== "unshown") {
            if (same) throw new Error(`the node shows ${t}, signed before for this call, ${shown}: nothing more is sent`);
            continue;
          }
          const { nonce, from } = await senderOf(raw);
          finalized ??= await finalizedBlock(rpc, deadline);
          const passed = (await countAt(rpc, from, finalized, deadline)) > BigInt(nonce);
          if (!passed) {
            if (!same) throw new Error(`${t}, another call signed before for this claim, may still land: nothing is sent`);
            if (again !== undefined && again.nonce !== nonce) throw new Error(`two transactions signed for this call at different nonces may still land: nothing is sent`);
            again = { raw, nonce };
            continue;
          }
          if (!same) continue;
          // The message this call sends: the void of a capture's remainder where the class sends that void inside the
          // capture's settle, else the message settled.
          const subject = message === undefined ? undefined : isVoidCall(data) ? (voidOf(message.payment) ?? message.payment) : message.payment;
          if (subject === undefined || !(await unexecutedAt(rpc, subject, finalized, deadline))) {
            throw new Error(`the escrow's state at the finalized block ${finalized.hash} does not show the message unexecuted: nothing is sent for ${t}`);
          }
        }
        if (again !== undefined) {
          // Where the node holds a transaction at its nonce (perhaps this one, which its lookup did not find), nothing.
          if (await heldAt(rpc, (await senderOf(again.raw)).from, again.nonce, deadline)) {
            throw new Error(`the node holds a transaction of the key at nonce ${again.nonce}: nothing more is sent`);
          }
          // The same signed bytes, named again under this settle's hold, and sent.
          const transaction = keccak256(again.raw);
          await beforeSend(transaction);
          message?.names.push(transaction);
          await sendRawTransaction.call(inner, { serializedTransaction: again.raw });
          return transaction;
        }
        const raw = await signTransaction.call(inner, { to: args.address, data, ...(args.gas === undefined ? {} : { gas: args.gas }) });
        const transaction = keccak256(raw);
        // Kept only for a claim whose calls are named (an escrow message's): a later settle of the same claim reads
        // them. Listed under the message, so that they are deleted once the read shows it final.
        if (sendsNamed() && message !== undefined) {
          // Marked first: a stop at any point before the naming leaves it marked, and a mark with nothing listed is never read.
          await state.set(unnamedAt(transaction), Date.now());
          await state.set(keptAt(transaction), raw);
          await state.set(whenAt(transaction), Date.now());
          await listUnder(state, message.key, transaction);
        }
        await beforeSend(transaction);
        // Named in the row: from here it may be sent. Where the mark cannot be deleted, nothing is sent: the row names
        // it, so a later settle judges it and sends its same bytes, never a new nonce.
        if (sendsNamed() && message !== undefined) await state.delete(unnamedAt(transaction));
        message?.names.push(transaction);
        return sendRawTransaction.call(inner, { serializedTransaction: raw });
      };
    },
  });
}

/** Where the module keeps when it signed a transaction for an escrow message, by its hash (milliseconds). */
function whenAt(transaction: string): string {
  return `signed-when:${transaction.toLowerCase()}`;
}

/** The fee a replacement at the same nonce must at least raise by, as nodes take one: an eighth, above their tenth. */
function raised(fee: bigint): bigint {
  return fee + fee / 8n + 1n;
}

/**
 * Replaces a transaction signed for an escrow message that the node holds unmined and underpriced by the same call
 * signed at the same nonce: its fee cap below the base fee of the node's latest block, or its tip below the tip the
 * node suggests (`eth_maxPriorityFeePerGas`) a whole settle wait after the last transaction at its nonce was signed.
 * One priced by `gasPrice` alone tips its price less the base fee, and offers its whole price as its tip. The
 * replacement's tip is the larger of the tip the held one offers raised by an eighth and the node's suggestion, and its
 * fee cap the larger of the held one's raised by an eighth and twice the base fee and the tip, so that a replacement is made
 * again only where the base fee passes its cap or the node's suggested tip rises past its own: the fees follow what
 * the node asks, and repeats alone never raise them. Named in the row first (`Core.naming`, under the repeat's
 * fencing number), kept and listed under the message like the transaction it replaces, and only then sent; nothing is
 * sent where its naming fails or the signer does not sign at that nonce with those fees. Both can be the one that
 * lands, and the nonce lets one only. `signed` is the transaction the node holds at that nonce for the message, and
 * `when` when the last at that nonce was signed (`heldAtNonce`); one the node does not show goes again only by the
 * class's settle (`named`). Where the replacement's send fails and the node does not show it by its hash, the row names
 * `signed` again, which a later repeat replaces again: with the same fees while the node asks the same.
 *
 * `dropped`: the node shows none of the transactions signed at the nonce. Then the same call is signed again at that
 * nonce, with the same fees a replacement takes, only where neither the node's `pending` count nor its count at the
 * latest block shows a transaction of the key at the nonce (`heldAt`: it holds none there, and none is mined there) and the fee cap of `signed`, the last signed at the nonce,
 * is below the base fee of the node's latest block: the same bytes would be refused, or dropped again, for their price
 * alone. Both are at one nonce, so one only can land.
 *
 * No replacement is signed whose own bound, its gas limit times its fee cap, is above the network's whole fee budget
 * (`FeeMeter.budget`): the transaction signed before stays the last at its nonce.
 */
async function replaced(
  signer: FacilitatorEvmSigner & Partial<EvmSender>,
  rpc: string,
  state: ModuleState,
  message: string,
  signed: Hex,
  when: number | undefined,
  meter: FeeMeter,
  core: Pick<Core, "naming" | "settleWaitMs">,
  deadline: number,
  dropped = false,
): Promise<void> {
  const { signTransaction, sendRawTransaction } = signer;
  if (signTransaction === undefined || sendRawTransaction === undefined) return;
  if ((await shownOf(rpc, signed, deadline)) !== (dropped ? "unshown" : "held")) return;
  const held = parseTransaction(signed);
  if (held.to === undefined || held.to === null || held.nonce === undefined) return;
  if (dropped && (await heldAt(rpc, (await senderOf(signed)).from, held.nonce, deadline))) return;
  const block = await rpcCall(rpc, "eth_getBlockByNumber", ["latest", false], deadline);
  const tipNow = await rpcCall(rpc, "eth_maxPriorityFeePerGas", [], deadline);
  if (!isRecord(block) || typeof block["baseFeePerGas"] !== "string" || typeof tipNow !== "string") throw new Error("the node's fees are not quantities");
  const base = BigInt(block["baseFeePerGas"]);
  const suggested = BigInt(tipNow);
  // A transaction priced by `gasPrice` alone tips what its price leaves above the base fee, and offers its whole price
  // as its tip (EIP-1559): its replacement's tip is raised from that price, so that it pays no less at any base fee.
  const price = held.gasPrice ?? 0n;
  const heldTip = held.maxPriorityFeePerGas ?? (price > base ? price - base : 0n);
  const offered = held.maxPriorityFeePerGas ?? price;
  const feeCap = held.maxFeePerGas ?? price;
  const waited = when === undefined || Date.now() - when >= core.settleWaitMs;
  if (feeCap >= base && (dropped || !(waited && heldTip < suggested))) return;
  const larger = (a: bigint, b: bigint) => (a > b ? a : b);
  const tip = larger(raised(offered), suggested);
  const cap = larger(raised(feeCap), 2n * base + tip);
  if (meter.budget !== undefined && held.gas !== undefined && held.gas * cap > meter.budget) return;
  const request = { to: held.to, data: held.data ?? "0x", nonce: held.nonce, ...(held.gas === undefined ? {} : { gas: held.gas }), maxFeePerGas: cap, maxPriorityFeePerGas: tip };
  const raw = await signTransaction.call(signer, request);
  const next = parseTransaction(raw);
  if ((await senderOf(raw)).from !== (await senderOf(signed)).from || next.nonce !== held.nonce || next.maxFeePerGas !== cap || next.maxPriorityFeePerGas !== tip || next.to?.toLowerCase() !== held.to.toLowerCase() || next.data !== held.data) {
    throw new Error("the signer did not sign the replacement from that account at that nonce with those fees: nothing is sent");
  }
  const transaction = keccak256(raw);
  await state.set(keptAt(transaction), raw);
  await state.set(whenAt(transaction), Date.now());
  // Named in the row before it is listed and sent; where the naming throws (the claim taken since, or the store call
  // failed), nothing is sent, and the transaction it would replace stays the last at its nonce.
  await core.naming(transaction);
  await listUnder(state, message, transaction);
  try {
    await sendRawTransaction.call(signer, { serializedTransaction: raw });
  } catch (e) {
    // A replacement the node does not show is judged only once the node shows it: the row names again the transaction it holds.
    if ((await shownOf(rpc, raw, deadline).catch(() => undefined)) === "unshown") await core.naming(keccak256(signed));
    throw e;
  }
  meter.sent(transaction, () => feeShown(rpc, transaction, performance.now() + NODE_TIMEOUT_MS));
}

/**
 * Of the transactions signed for the escrow message `message` at the nonce of `transaction` (the one the record names
 * and those it replaced or replaced it), the one whose receipt the node shows; `transaction` where it shows none.
 */
async function shownAtNonce(state: ModuleState, message: string, transaction: string, reader: EvmReader): Promise<string> {
  const first = await state.get(keptAt(transaction));
  if (typeof first !== "string") return transaction;
  const { nonce } = await senderOf(first as Hex);
  const at: string[] = [];
  for (const t of await listedOf(state, message)) {
    const raw = await state.get(keptAt(t));
    if (typeof raw === "string" && (await senderOf(raw as Hex)).nonce === nonce) at.push(t);
  }
  for (const t of at) if ((await reader.receipt(t.toLowerCase() as Hex)) !== null) return t;
  return transaction;
}

/**
 * Of the transactions signed for the escrow message `message` at the nonce of `transaction`, by their kept bytes: the
 * last signed that the node shows by its hash, mined or not, and when the last of them was signed; where the node shows
 * none, the last signed of them, `unshown`. Undefined where none is kept. A failed lookup rejects.
 */
async function heldAtNonce(rpc: string, state: ModuleState, message: string, transaction: string, deadline: number): Promise<{ signed: Hex; when: number | undefined; unshown?: true } | undefined> {
  const first = await state.get(keptAt(transaction));
  if (typeof first !== "string") return undefined;
  const { nonce } = await senderOf(first as Hex);
  // First to last as listed; `transaction` first where it is not listed.
  const at: Hex[] = [];
  for (const t of await listedOf(state, message)) {
    const raw = await state.get(keptAt(t));
    if (typeof raw === "string" && (await senderOf(raw as Hex)).nonce === nonce) at.push(raw as Hex);
  }
  if (!at.includes(first as Hex)) at.unshift(first as Hex);
  let when: number | undefined;
  for (const raw of at) {
    const w = await state.get(whenAt(keccak256(raw)));
    if (typeof w === "number" && (when === undefined || w > when)) when = w;
  }
  for (const raw of at.reverse()) if ((await shownOf(rpc, raw, deadline)) !== "unshown") return { signed: raw, when };
  return { signed: at[0]!, when, unshown: true };
}

/**
 * The transactions signed for the escrow message `message` that make the message's own call (a void's for a void; for
 * a capture or refund, not the void of a capture's remainder), each with the account and nonce its kept bytes name
 * (`SignedCall`): every one listed under the message, and `transaction`, the one the row names; by its hash alone
 * where no bytes are kept for it. One still marked signed and not named is among them: a row may have named it since,
 * and its same bytes been sent.
 */
async function signedCalls(state: ModuleState, message: string, p: X402Payment, transaction: string | undefined): Promise<SignedCall[]> {
  const voidMessage = kindOf(p) === "void";
  const named = transaction?.toLowerCase();
  const out: SignedCall[] = [];
  const listed = await listedOf(state, message);
  for (const t of named === undefined || listed.includes(named) ? listed : [...listed, named]) {
    const raw = await state.get(keptAt(t));
    if (typeof raw !== "string") {
      out.push({ hash: t });
      continue;
    }
    if (isVoidCall(parseTransaction(raw as Hex).data ?? "0x") !== voidMessage) continue;
    const { nonce, from } = await senderOf(raw as Hex);
    out.push({ hash: t, from, nonce: BigInt(nonce) });
  }
  return out;
}

/**
 * Whether the node holds a transaction of one of the gas key's addresses unmined: its `pending` count above its `latest`
 * one. The pending count is read first, so that a transaction mined between the two reads counts as mined, not held.
 */
async function keyHolds(rpc: string, keys: readonly Hex[], deadline: number): Promise<boolean> {
  for (const k of keys) {
    const pending = await rpcCall(rpc, "eth_getTransactionCount", [k, "pending"], deadline);
    const latest = await rpcCall(rpc, "eth_getTransactionCount", [k, "latest"], deadline);
    if (typeof pending !== "string" || typeof latest !== "string") throw new Error("the node's transaction count is not a quantity");
    if (BigInt(pending) > BigInt(latest)) return true;
  }
  return false;
}

/** The gas key's own addresses, the accounts that sign and send its transactions, in lowercase. */
function gasKeys(signer: FacilitatorEvmSigner): readonly Hex[] {
  return signer.getAddresses().map((a) => a.toLowerCase() as Hex);
}

/** The type a batch settlement's later message names (`claim`, `settle`, `refund`); undefined for any other payload. */
function kindOf(p: X402Payment): unknown {
  return (p.payload.payload as Record<string, unknown> | undefined)?.["type"];
}

/**
 * The final answer for a channel refund the finalized chain shows mined and executed (`finalizedReceipt`), whose own
 * receipt, in that same block, holds the channel contract's `Refunded` for the channel the refund names (its id
 * computed from the payload's `channelConfig`, as the contract computes it): `settled`, naming it. Undefined while its
 * receipt is not shown on the finalized chain, it reverted, or its logs hold no such event: its fate is then not known,
 * or not this read's to state.
 */
async function refundedAtFinalized(rpc: string, transaction: Hex, p: X402Payment, deadline: number): Promise<ChainRead | undefined> {
  const config = (p.payload.payload as Record<string, unknown> | undefined)?.["channelConfig"];
  if (!isRecord(config)) return undefined;
  const channel = computeChannelId(config as never, p.requirements.network).toLowerCase();
  const r = await finalizedReceipt(rpc, transaction, deadline);
  if (r === undefined || r.status !== 1) return undefined;
  const receipt = await rpcCall(rpc, "eth_getTransactionReceipt", [transaction], deadline);
  if (!isRecord(receipt) || typeof receipt["blockHash"] !== "string" || receipt["blockHash"].toLowerCase() !== r.blockHash.toLowerCase()) return undefined;
  if (typeof receipt["transactionHash"] !== "string" || receipt["transactionHash"].toLowerCase() !== transaction.toLowerCase()) return undefined;
  const [topic] = encodeEventTopics({ abi: batchSettlementABI, eventName: "Refunded" }) as Hex[];
  const logs = Array.isArray(receipt["logs"]) ? receipt["logs"] : [];
  const refunded = logs.some(
    (l) =>
      isRecord(l) &&
      typeof l["address"] === "string" &&
      l["address"].toLowerCase() === BATCH_SETTLEMENT_ADDRESS.toLowerCase() &&
      Array.isArray(l["topics"]) &&
      String(l["topics"][0]).toLowerCase() === topic!.toLowerCase() &&
      String(l["topics"][1]).toLowerCase() === channel,
  );
  if (!refunded) return undefined;
  return outcomeOf({ state: "settled", transaction, finality: "finalized", presented: "yes", foreign: [] });
}

/** A pending-settlement store that keeps nothing: the record and the escrow's read decide what is sent again. */
const KEEPS_NOTHING: PendingSettlementStore = { get: async () => undefined, set: async () => {}, delete: async () => {} };

/** A module whose key pays the fee of what it sends, with the read of each transaction's fee. */
export type EvmModule = Module & { readonly fees: Required<FeeNeeds> };

const SCHEMES: readonly EvmScheme[] = ["exact", "upto", "auth-capture", "batch-settlement"];

/** A transaction's hash, as JSON-RPC answers one. */
const HASH = /^0x[0-9a-fA-F]{64}$/;

/** Where the module keeps the sending account, nonce, call and send head of a pending settlement's transaction, by its hash. */
function sentAt(transaction: string): string {
  return `sent-at:${transaction.toLowerCase()}`;
}

/**
 * The most the module's own node calls hold a class's settle, in milliseconds: before a wait for a transaction the
 * class keeps (the proof that lets it go, where no earlier call made it; a proof still running then goes on beside the
 * wait, and the next repeat has its answer), and after a wait that ended with a receipt that does not name the
 * transaction waited for. A wait that ends with the transaction's own receipt, and one that ends with none, make no
 * node call of the module's before the class has its answer.
 */
const HELD_MS = 2_000;

/** The call a transaction makes, as one value: the contract it calls and its call data. */
function callOf(to: string, data: string): string {
  return keccak256(concat([to.toLowerCase() as Hex, data.toLowerCase() as Hex]));
}

/**
 * What the module knows of a transaction a class sent through the key, by its hash: its account, its nonce and its call
 * (`callOf`), from the signed transaction where the key signs without sending (`EvmSender`), else from the node's answer
 * by its hash; and `since`, the node's head as it was signed, which only steers where the proof's search reads first
 * (where its nonce was already taken by then, the search reads below it, and a node that keeps recent state only may
 * then give no answer). `kept` once `exact` or `upto` keeps the transaction as a pending settlement: what is known of it
 * is then in the module's state too (`keep`), and what is learnt later is written there.
 */
interface Note {
  from?: string;
  nonce?: string;
  call?: string;
  since?: string;
  kept?: true;
}

/** What a transaction that took a kept transaction's nonce on the finalized chain is to its payment (`takenBy`). */
interface Taken {
  /** The transaction the finalized block holds at the nonce. */
  readonly transaction: Hex;
  /**
   * Whether it executed the kept transaction's own call: it makes that call (a repricing of the kept transaction), and
   * its receipt on the finalized chain states success. One that makes the call and reverted executed nothing.
   */
  readonly executed: boolean;
}

/**
 * What the gas key the stock classes are given, and the pending-settlement store beside it, hold between them, in
 * memory, the oldest dropped past `NOTED`: what is known of each transaction (`n`); for a transaction whose wait ended
 * with the receipt of its repricing, that repricing (`landed`), until the class's answer names it; what a finalized
 * block showed at a kept transaction's nonce (`taken`), which no later block changes; and the proofs under way
 * (`proving`).
 */
interface Notes {
  readonly n: Map<string, Note>;
  readonly state: ModuleState;
  readonly landed: Map<string, Hex>;
  readonly taken: Map<string, Taken>;
  readonly proving: Map<string, Promise<Taken | undefined>>;
}
const NOTED = 4096;

/** Sets `key` in `m`, the oldest entry dropped past `NOTED`. */
function capped<V>(m: Map<string, V>, key: string, value: V): V {
  m.set(key, value);
  if (m.size > NOTED) m.delete(m.keys().next().value!);
  return value;
}

function noted(notes: Notes, transaction: string): Note {
  const key = transaction.toLowerCase();
  return notes.n.get(key) ?? capped(notes.n, key, {});
}

/**
 * Writes what is known of `transaction` to the module's state, where a class keeps it and its account and nonce are
 * known. A write that fails leaves nothing, and the pending settlement then stays as x402's class keeps it.
 */
async function keep(notes: Notes, transaction: string): Promise<void> {
  const key = transaction.toLowerCase();
  const v = notes.n.get(key);
  if (v?.kept !== true || v.from === undefined || v.nonce === undefined) return;
  const row = { from: v.from, nonce: v.nonce, ...(v.call === undefined ? {} : { call: v.call }), ...(v.since === undefined ? {} : { since: v.since }) };
  await notes.state.set(sentAt(key), row).catch(() => {});
  // Shown or let go while it was written: nothing is left of it.
  if (notes.n.get(key)?.kept !== true) await notes.state.delete(sentAt(key)).catch(() => {});
}

/** Forgets `transaction`: what is known of it, and what the module's state keeps of it where a class kept it. */
async function forgetSent(notes: Notes, transaction: string, kept?: boolean): Promise<void> {
  const key = transaction.toLowerCase();
  const was = notes.n.get(key);
  notes.n.delete(key);
  notes.taken.delete(key);
  if (kept ?? was?.kept === true) await notes.state.delete(sentAt(key)).catch(() => {});
}

/** The node's head, as a decimal string; undefined where the read fails. Never rejects. */
async function headOf(rpc: string): Promise<string | undefined> {
  try {
    const head = await rpcCall(rpc, "eth_blockNumber", [], performance.now() + NODE_TIMEOUT_MS);
    return typeof head === "string" && /^0x[0-9a-fA-F]{1,16}$/.test(head) ? BigInt(head).toString(10) : undefined;
  } catch {
    // No head noted: the proof then searches from the network's first block.
    return undefined;
  }
}

/** Notes `head`, once it is read, as the head `transaction` was signed at; written where a class keeps it by then. */
function sinceHead(notes: Notes, transaction: string, head: Promise<string | undefined>): void {
  void head.then(async (since) => {
    const v = notes.n.get(transaction.toLowerCase());
    if (since === undefined || v === undefined || v.since !== undefined) return;
    v.since = since;
    await keep(notes, transaction);
  });
}

/** A transaction as the node answers it by `hash`: its account, nonce and call. Undefined where it answers another, or none. */
async function shownBy(rpc: string, hash: string, deadline: number): Promise<{ from: string; nonce: string; call: string } | undefined> {
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [hash], deadline);
  if (!isRecord(t) || typeof t["hash"] !== "string" || t["hash"].toLowerCase() !== hash.toLowerCase()) return undefined;
  if (typeof t["from"] !== "string" || typeof t["nonce"] !== "string" || !/^0x[0-9a-fA-F]{1,16}$/.test(t["nonce"])) return undefined;
  if (typeof t["to"] !== "string" || typeof t["input"] !== "string" || !/^0x([0-9a-fA-F]{2})*$/.test(t["input"]) || !/^0x[0-9a-fA-F]{40}$/.test(t["to"])) return undefined;
  return { from: t["from"].toLowerCase(), nonce: BigInt(t["nonce"]).toString(10), call: callOf(t["to"], t["input"]) };
}

/**
 * Notes the account, nonce and call of `transaction` from the node's answer by its hash. A node that shows nothing, or
 * answers another hash, notes nothing, and decides nothing. Only for a transaction whose account and nonce are not
 * known from its signing: a key that does not sign without sending. Never awaited by a class's settle.
 */
async function noteSent(rpc: string, notes: Notes, transaction: string): Promise<void> {
  const key = transaction.toLowerCase();
  if (notes.n.get(key)?.from !== undefined) return;
  try {
    const t = await shownBy(rpc, key, performance.now() + NODE_TIMEOUT_MS);
    const v = notes.n.get(key);
    if (t === undefined || v === undefined || v.from !== undefined) return;
    Object.assign(v, t);
    await keep(notes, key);
  } catch {
    // Nothing noted: the pending settlement then stays as x402's class keeps it.
  }
}

/** The call a class writes, as the transaction's `to` and `data`: what viem's `writeContract` sends. */
function writeOf(args: { address: Hex; abi: Abi; functionName: string; args?: readonly unknown[]; dataSuffix?: Hex }): { to: Hex; data: Hex } {
  return {
    to: args.address,
    data: concat([encodeFunctionData({ abi: args.abi, functionName: args.functionName, args: (args.args ?? []) as never }), ...(args.dataSuffix === undefined ? [] : [args.dataSuffix])]),
  };
}

/**
 * Sends a call a stock class writes. Where the key signs without sending (`EvmSender`), the call is signed first, so
 * that its account, nonce and call are known from the signed bytes whatever the node later shows of it, then those
 * bytes are sent. Where the key does not, or does not sign this call (its own preparation failed, or it signed another
 * call), the call goes to the key's own `writeContract`, whose answer or error is then the class's as without the
 * settler, and the node is asked for the transaction by its hash beside the class's wait for it (`counted`). The
 * node's head is read beside the signing, and nothing waits for it.
 */
async function written(inner: FacilitatorEvmSigner & Partial<EvmSender>, write: (args: unknown) => Promise<Hex>, args: unknown, rpc: string, notes: Notes): Promise<Hex> {
  const head = headOf(rpc);
  const { signTransaction, sendRawTransaction } = inner;
  if (signTransaction !== undefined && sendRawTransaction !== undefined) {
    let signed: { raw: Hex; transaction: Hex; from: string; nonce: string; call: string } | undefined;
    try {
      const a = args as Parameters<typeof writeOf>[0] & { gas?: bigint };
      const { to, data } = writeOf(a);
      const raw = await signTransaction.call(inner, { to, data, ...(a.gas === undefined ? {} : { gas: a.gas }) });
      const t = parseTransaction(raw);
      if ((t.to ?? "").toLowerCase() === to.toLowerCase() && (t.data ?? "0x").toLowerCase() === data.toLowerCase() && t.nonce !== undefined) {
        const { from, nonce } = await senderOf(raw);
        signed = { raw, transaction: keccak256(raw), from, nonce: String(nonce), call: callOf(to, data) };
      }
    } catch {
      // Not signed: the key's own `writeContract` answers the class.
    }
    if (signed !== undefined) {
      Object.assign(noted(notes, signed.transaction), { from: signed.from, nonce: signed.nonce, call: signed.call });
      sinceHead(notes, signed.transaction, head);
      await sendRawTransaction.call(inner, { serializedTransaction: signed.raw });
      return signed.transaction;
    }
  }
  const transaction = await write(args);
  if (typeof transaction === "string" && HASH.test(transaction)) {
    noted(notes, transaction);
    sinceHead(notes, transaction, head);
  }
  return transaction;
}

/**
 * Whether the node shows the receipt of `transaction` itself, mined, with the status `receipt` states: then a receipt
 * that names no transaction, as x402's own receipt type (`{ status, logs? }`) names none, is that transaction's own,
 * since the chain that holds it holds no other transaction of the key at its nonce. A read that fails, or a node that
 * does not show it (one behind the block that holds it), is false, and the settle is then answered pending.
 */
async function ownShown(rpc: string, transaction: Hex, receipt: unknown, deadline: number): Promise<boolean> {
  try {
    const r = await rpcCall(rpc, "eth_getTransactionReceipt", [transaction], deadline);
    if (!isRecord(r) || typeof r["transactionHash"] !== "string" || r["transactionHash"].toLowerCase() !== transaction.toLowerCase()) return false;
    if (typeof r["blockHash"] !== "string" || !HASH.test(r["blockHash"])) return false;
    const status = (receipt as { status?: unknown } | null)?.status;
    return (r["status"] === "0x1" && status === "success") || (r["status"] === "0x0" && status === "reverted");
  } catch {
    return false;
  }
}

/**
 * Whether `other`, the transaction whose receipt ended the wait for `transaction`, carries this payment's own
 * execution: the node shows it by its hash as a transaction of the same account at the same nonce making the same call
 * (the same contract, the same call data), which is the transaction waited for at another fee. Its receipt is then this
 * payment's. Any other transaction at the nonce is another's, and so is one the node does not show, or whose call is
 * not known: for a transaction whose account and nonce were never learnt, they are noted from it, as viem matched it
 * to them.
 */
async function carries(rpc: string, notes: Notes, transaction: Hex, other: string, deadline: number): Promise<boolean> {
  try {
    const t = await shownBy(rpc, other, deadline);
    if (t === undefined) return false;
    const v = noted(notes, transaction);
    if (v.from === undefined) {
      v.from = t.from;
      v.nonce = t.nonce;
      void keep(notes, transaction);
      return false;
    }
    return v.call !== undefined && t.from === v.from && t.nonce === v.nonce && t.call === v.call;
  } catch {
    return false;
  }
}

/**
 * The gas key as the classes take it, each transaction it sends (`writeContract`, `sendTransaction`) given to the
 * network's fee meter once sent and again once a class's wait for its receipt ends. A wait for a receipt ends only with
 * a receipt that carries the execution of the transaction waited for: its own (`ownReceipt`), or, for the key of the
 * stock classes (`notes`), that of the same call signed again at its nonce at another fee (`carries`), which the
 * class's answer then names (`landed`), or one that names no transaction where the node shows the transaction's own
 * receipt (`ownShown`). viem's `waitForTransactionReceipt` answers the receipt of another transaction of the key at the
 * same nonce where it finds one, and x402's classes answer success on any receipt whose status is success: a receipt
 * that does not carry this payment ends the wait with an error, which the classes answer pending. Where `notes` is
 * given, the key of the classes whose pending settlements `proven` reads (the one key every scheme of the network is
 * given, `batch-settlement` included, whose notes no store writes), each call a class writes is signed before it is
 * sent where the key can (`written`), so that what `proven` needs of it is known without the node; a wait makes none of
 * the module's node calls before it, and none after it but for a receipt that does not name the transaction waited for
 * (one lookup, `HELD_MS` at most); and a wait that ends with the transaction's own receipt forgets what is known of
 * it, and deletes what `proven` kept for it. Every other member unchanged.
 */
function counted(signer: FacilitatorEvmSigner & Partial<EvmSender>, meter: FeeMeter, rpc: string, notes?: Notes): FacilitatorEvmSigner {
  const count = (transaction: Hex): void => meter.sent(transaction, () => feeShown(rpc, transaction, performance.now() + NODE_TIMEOUT_MS));
  return new Proxy(signer, {
    get(inner, member) {
      const value: unknown = Reflect.get(inner, member);
      if (typeof value !== "function") return value;
      if (member === "writeContract" || member === "sendTransaction") {
        return async (args: unknown) => {
          const transaction = member === "writeContract" && notes !== undefined ? await written(inner, (a) => value.call(inner, a) as Promise<Hex>, args, rpc, notes) : ((await value.call(inner, args)) as Hex);
          count(transaction);
          return transaction;
        };
      }
      if (member === "waitForTransactionReceipt") {
        return async (args: { hash: Hex }) => {
          try {
            // Its account and nonce, where they are not known from its signing, asked of the node beside the wait.
            if (notes !== undefined && noted(notes, args.hash).from === undefined) void noteSent(rpc, notes, args.hash);
            let receipt: unknown;
            try {
              receipt = await value.call(inner, args);
            } catch (e) {
              // And again where they are still not known: beside the class's answer.
              if (notes !== undefined) void noteSent(rpc, notes, args.hash);
              throw e;
            }
            if (notes === undefined) return ownReceipt(args.hash, receipt);
            const named = (receipt as { transactionHash?: unknown } | null)?.transactionHash;
            if (typeof named !== "string") {
              if (!(await ownShown(rpc, args.hash, receipt, performance.now() + HELD_MS))) {
                throw new Error(`the receipt answered for ${args.hash} names no transaction, and the node does not show that transaction's own: its fate is not shown`);
              }
            } else if (named.toLowerCase() !== args.hash.toLowerCase()) {
              if (!HASH.test(named) || !(await carries(rpc, notes, args.hash, named, performance.now() + HELD_MS))) return ownReceipt(args.hash, receipt);
              capped(notes.landed, args.hash.toLowerCase(), named.toLowerCase() as Hex);
              count(named.toLowerCase() as Hex);
            }
            // No longer needed once a receipt that carries it is shown: what is known of it, and what `proven` kept.
            await forgetSent(notes, args.hash);
            return receipt;
          } finally {
            count(args.hash);
          }
        };
      }
      return value.bind(inner);
    },
  });
}

/**
 * What one finalized block, read by its hash, shows at the nonce of `transaction`, a transaction `exact` or `upto`
 * keeps as a pending settlement, of which `v` is known: undefined while it shows no other transaction of the account
 * there (`nonceProof` is not `taken-by-another`; its search starts at the head noted as the transaction was signed, so
 * that a node that keeps only recent state can answer it), or where that other transaction's call, or the receipt of
 * one that makes the same call, cannot be read; else that transaction, and whether it executed the same call (the
 * node's answer by the hash the proof names, of the same account and nonce, and its receipt on the finalized chain,
 * `finalizedReceipt`). A finalized block's facts stand for ever, so what it showed is kept in memory and read no more. The answer
 * is waited for `waitMs` at most: a proof that takes longer goes on, bounded by its own deadline, and a later call has
 * its answer. A lookup that finds nothing, or a failed read, is undefined: it decides nothing.
 */
async function takenBy(rpc: string, notes: Notes, transaction: string, v: Note, waitMs: number): Promise<Taken | undefined> {
  const key = transaction.toLowerCase();
  const known = notes.taken.get(key);
  if (known !== undefined) return known;
  if (v.from === undefined || v.nonce === undefined) return undefined;
  const { from, nonce, call, since } = v;
  const prove = async (): Promise<Taken | undefined> => {
    const deadline = performance.now() + NODE_TIMEOUT_MS;
    const proof = await nonceProof(rpc, from as Hex, BigInt(nonce), [key], { deadline, ...(since === undefined ? {} : { from: BigInt(since) }) });
    if (proof.answer !== "taken-by-another") return undefined;
    let executed = false;
    if (call !== undefined) {
      const t = await shownBy(rpc, proof.transaction, deadline).catch(() => undefined);
      if (t === undefined || t.from !== from || t.nonce !== nonce) return undefined;
      if (t.call === call) {
        // The same call: whether it executed is its receipt's to state, on the finalized chain.
        const r = await finalizedReceipt(rpc, proof.transaction, deadline);
        if (r === undefined) return undefined;
        executed = r.status === 1;
      }
    }
    return capped(notes.taken, key, { transaction: proof.transaction, executed });
  };
  let running = notes.proving.get(key);
  if (running === undefined) {
    running = prove()
      .catch(() => undefined)
      .finally(() => notes.proving.delete(key));
    notes.proving.set(key, running);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((r) => {
    timer = setTimeout(() => r(undefined), waitMs);
  });
  try {
    return await Promise.race([running, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What is known of `transaction` where a class keeps it as a pending settlement: from memory, else from the module's
 * state (after a restart), which is then held in memory again. Undefined where nothing is kept of it, or what is kept
 * names no account and nonce.
 */
async function keptOf(notes: Notes, transaction: string): Promise<Note | undefined> {
  const key = transaction.toLowerCase();
  const v = notes.n.get(key);
  if (v?.kept === true) return v.from === undefined || v.nonce === undefined ? undefined : v;
  const kept = await notes.state.get(sentAt(key));
  if (!isRecord(kept) || typeof kept["from"] !== "string" || typeof kept["nonce"] !== "string" || !/^[0-9]+$/.test(kept["nonce"])) return undefined;
  return capped(notes.n, key, {
    from: kept["from"].toLowerCase(),
    nonce: kept["nonce"],
    ...(typeof kept["call"] === "string" && HASH.test(kept["call"]) ? { call: kept["call"].toLowerCase() } : {}),
    ...(typeof kept["since"] === "string" && /^[0-9]+$/.test(kept["since"]) ? { since: kept["since"] } : {}),
    kept: true,
  });
}

/**
 * x402's pending-settlement store, as `exact` and `upto` keep in it the transaction they sent and wait for again on a
 * repeat instead of sending. Where the class keeps a transaction, what is known of it (`counted`) is written to the
 * module's state. A transaction it holds is given back to the class unless one finalized block, read by its hash, shows
 * a different transaction of the same account at its nonce that did not execute its call (`takenBy`): another call, or
 * the same call reverted. Then it can never land, and nothing executed its payment at its nonce: the entry is deleted,
 * and the class checks the payment again and may send the same signed authorization, which the token or Permit2
 * executes once. A transaction at its nonce that executed the same call executed this payment: nothing is let go, and
 * the record's read answers the payment once it shows it. A lookup that finds nothing, a failed read or an account and
 * nonce never learnt changes nothing. `batch-settlement` is not given it: the core never gives a repeat of a channel's
 * deposit back to the class (its row is keyed by a digest, neither `resendable` nor `landsOnce`), so it would never be
 * read.
 */
function proven(store: PendingSettlementStore, rpc: string, notes: Notes): PendingSettlementStore {
  return {
    async get(key) {
      const transaction = await store.get(key);
      if (transaction === undefined) return transaction;
      try {
        const v = await keptOf(notes, transaction);
        if (v === undefined) return transaction;
        const taken = await takenBy(rpc, notes, transaction, v, HELD_MS);
        if (taken === undefined || taken.executed) return transaction;
        await store.delete(key);
        await forgetSent(notes, transaction, true);
        return undefined;
      } catch {
        return transaction;
      }
    },
    async set(key, transaction) {
      const v = notes.n.get(transaction.toLowerCase());
      if (v !== undefined && v.kept !== true) {
        v.kept = true;
        await keep(notes, transaction);
      }
      await store.set(key, transaction);
    },
    delete: (key) => store.delete(key),
  };
}

/**
 * `receipt` where it is the receipt of `transaction`; otherwise it throws, so that the escrow's class or the `erc7710`
 * module answers the transaction pending and the record's read decides (neither keeps a pending settlement of its own). viem's `waitForTransactionReceipt` answers, by default, the receipt of another
 * transaction of the same key at the same nonce where it finds one: a replacement of the same call, which the read
 * then shows, or another payment's transaction, which paid nothing of this one.
 */
export function ownReceipt<R>(transaction: Hex, receipt: R): R {
  const hash = (receipt as { transactionHash?: unknown } | null)?.transactionHash;
  if (typeof hash !== "string" || hash.toLowerCase() !== transaction.toLowerCase()) {
    throw new Error(`the receipt answered for ${transaction} is another transaction's (${String(hash)}): its own fate is not shown`);
  }
  return receipt;
}

/** x402's class for `scheme`, given the module's key and configuration, unchanged. */
function classOf(
  scheme: EvmScheme,
  c: EvmConfig,
  signer: FacilitatorEvmSigner,
  pendingSettlementStore?: PendingSettlementStore,
): SchemeNetworkFacilitator {
  const factories = [...(c.eip6492AllowedFactories ?? [])];
  const pending = pendingSettlementStore === undefined ? {} : { pendingSettlementStore };
  switch (scheme) {
    case "exact":
      return new ExactEvmScheme(signer, { eip6492AllowedFactories: factories, ...pending });
    case "upto":
      return new UptoEvmScheme(signer, pending);
    case "auth-capture":
      // The class's own store would keep a transaction it waited for in vain and wait on it again on every resend.
      return new AuthCaptureEvmScheme(signer, { ...c.authCapture, pendingSettlementStore: KEEPS_NOTHING });
    case "batch-settlement":
      return new BatchSettlementEvmScheme(signer, undefined, { eip6492AllowedFactories: factories, ...pending });
  }
}

/** The payer a payload names, where it names one, for a refusal's answer. */
function payerOf(payload: PaymentPayload): string | undefined {
  const body = payload.payload as Record<string, unknown> | undefined;
  for (const k of ["authorization", "permit2Authorization"]) {
    const a = body?.[k] as Record<string, unknown> | undefined;
    if (typeof a?.["from"] === "string") return a["from"];
  }
  return undefined;
}

/**
 * Whether the class's own `settle` is the check of a payment at `/settle`: a batch settlement's `claim`, `settle` or
 * `refund`. The channel manager sends each under requirements of its own (amount `"0"`, no `extra`), which the class's
 * `verify` refuses for a refund (`invalid_batch_settlement_evm_receiver_authorizer_mismatch`, as it reads the
 * requirements' `receiverAuthorizer`); the manager itself never asks `verify`, and the class's `settle` checks the
 * refundable amount and the signatures and simulates the contract's call before it sends anything.
 */
function settleChecks(scheme: EvmScheme, payload: PaymentPayload): boolean {
  const kind = (payload.payload as Record<string, unknown> | undefined)?.["type"];
  return scheme === "batch-settlement" && (kind === "claim" || kind === "settle" || kind === "refund");
}

/**
 * The reason `AuthCaptureEvmScheme` of `@x402/evm` 2.31.0 gives a lifecycle message whose expected amounts do not stand.
 */
const UNEXPECTED_PAYMENT_STATE = "invalid_auth_capture_evm_unexpected_payment_state";

/**
 * The class behind the profile's pure checks: a payment they refuse is answered with their reason and never reaches
 * the class; every other call is the class's own, its `getExtra` and `getSigners` included. At `/settle` of `upto`,
 * whose requirements carry the charge, the class's `verify` is given them at the maximum the payment accepted, as its
 * own `settle` verifies the permit before it submits. At `/settle` of a batch settlement's `claim`, `settle` or
 * `refund`, which the class's `verify` does not take under the channel manager's requirements (`settleChecks`), the
 * class's check is its own `settle`, which simulates the contract's call before it sends anything; at `/verify` the
 * class's `verify` answers them, as it answers them without the settler. An escrow capture that also voids the
 * payment's remainder (`carriesVoid`) is settled as the class settles it, its void sent once the capture settled; where
 * the class answers the capture a success and the node does not show that void, its call goes to the gas key again,
 * which sends only what every escrow call may be sent (`named`: its same signed bytes, or nothing); where its capture
 * failed after a send the escrow took, or a transaction its claim named holds the capture's event, only the void is
 * sent (the class's `verify` and `settle` of it), and the answer names the capture.
 */
function checked(
  scheme: EvmScheme,
  inner: SchemeNetworkFacilitator,
  pairings: readonly string[],
  state: ModuleState,
  rpc: string,
  reader: () => EvmReader,
  landed?: Map<string, Hex>,
): SchemeNetworkFacilitator {
  // The class's answer, naming the transaction whose receipt ended its wait where that was the same call signed again
  // at its nonce (`counted`): the transaction that executed the payment, in place of the one the class sent.
  const naming = (s: SettleResponse): SettleResponse => {
    const key = typeof s.transaction === "string" ? s.transaction.toLowerCase() : "";
    const by = landed?.get(key);
    if (by === undefined) return s;
    landed!.delete(key);
    return { ...s, transaction: by };
  };
  return {
    scheme: inner.scheme,
    caipFamily: inner.caipFamily,
    getExtra: (network) => inner.getExtra(network),
    getSigners: (network) => inner.getSigners(network),
    async verify(payload: PaymentPayload, requirements: PaymentRequirements, context) {
      const a = await admit(scheme, { payload, requirements }, pairings as never);
      if ("refused" in a) {
        const payer = payerOf(payload);
        return payer === undefined ? { isValid: false, invalidReason: a.refused } : { isValid: false, invalidReason: a.refused, payer };
      }
      if (phaseOf(context) === "settle" && settleChecks(scheme, payload)) return { isValid: true };
      const held = scheme === "upto" && phaseOf(context) === "settle" ? { ...requirements, amount: payload.accepted.amount } : requirements;
      const v = await inner.verify(payload, held, context);
      // A capture that voids the payment's remainder, whose capture its own claim sent and the escrow took: at
      // `/settle`, its check is the class's check of the void it carries, which `settle` then sends. A capture the
      // claim's own transactions do not show landed keeps the class's refusal.
      const message = phaseOf(context) === "settle" && !v.isValid && v.invalidReason === UNEXPECTED_PAYMENT_STATE && escrowMessage(a) ? await messageKey(requirements.network, { payload, requirements }, a) : undefined;
      const remainder = message === undefined ? undefined : (voidOf({ payload, requirements }) ?? (await recordedVoid(state, message, { payload, requirements })));
      if (message !== undefined && remainder !== undefined) {
        const own = await listedOf(state, message);
        const landed = await captureLanded(reader(), rpc, { payload, requirements }, own, performance.now() + NODE_TIMEOUT_MS, true).catch(() => undefined);
        if (landed !== undefined) return inner.verify(remainder.payload, remainder.requirements, context);
      }
      return v;
    },
    async settle(payload: PaymentPayload, requirements: PaymentRequirements, context) {
      const a = await admit(scheme, { payload, requirements }, pairings as never);
      if ("refused" in a) return { success: false, errorReason: a.refused, transaction: "", network: requirements.network };
      const message = escrowMessage(a) ? await messageKey(requirements.network, { payload, requirements }, a) : undefined;
      if (message === undefined) {
        // An escrow's hold: the position at issue its option states, as the seller issued it, kept for the payment's
        // later messages before anything is sent, the first one kept standing.
        const issued = scheme === "auth-capture" && a.later !== true ? positionOf(requirements) : undefined;
        const key = issued === undefined || isRefusal(issued) ? undefined : issuedOfHold(requirements.network, payload);
        if (key !== undefined && issued !== undefined && !isRefusal(issued)) await state.swap(key, undefined, issued.number);
        return naming(await inner.settle(payload, requirements, context));
      }
      // A capture that voids the payment's remainder, whose own capture an earlier settle of the claim sent and the escrow
      // took (its answer lost): the void is still to send, as x402's class sends it once its capture settled. Only the
      // void is sent, and the answer names the capture.
      // The void this body carries, recorded before anything is sent for the claim; else the one its claim carries.
      const presented = voidOf({ payload, requirements });
      if (presented !== undefined) await state.set(voidAt(message), presented.payload.payload);
      const remainder = presented ?? (await recordedVoid(state, message, { payload, requirements }));
      const landed = (named: readonly string[]) =>
        remainder === undefined ? Promise.resolve(undefined) : captureLanded(reader(), rpc, { payload, requirements }, named, performance.now() + NODE_TIMEOUT_MS, true).catch(() => undefined);
      const run = (p: X402Payment, names: string[]) => settlingMessage.run({ key: message, names, payment: p }, () => inner.settle(p.payload, p.requirements, context));
      // The capture's amount as x402's class answers a capture it settled (`amount` read with `BigInt`).
      const captured = (() => {
        try {
          return BigInt(String((payload.payload as Record<string, unknown>)["amount"])).toString(10);
        } catch {
          return undefined;
        }
      })();
      // The answer for the capture where the void's answer decides it: the void's outcome and reason, with the capture's
      // transaction, network, payer and amount, never the void's amount.
      const forCapture = (v: SettleResponse, transaction: string): SettleResponse => ({
        success: v.success,
        ...(v.success ? {} : { errorReason: v.errorReason, ...(v.errorMessage === undefined ? {} : { errorMessage: v.errorMessage }) }),
        transaction,
        network: v.network,
        ...(v.payer === undefined ? {} : { payer: v.payer }),
        ...(captured === undefined ? {} : { amount: captured }),
      });
      const voided = async (capture: Hex): Promise<SettleResponse> => {
        const v = await run(remainder!, []);
        // What was signed is kept until the read shows the message final: a success on a receipt at the head leaves the
        // row open, and a repeat may find the transaction it named not on the chain.
        // Answered for the capture: a void not sent leaves the capture's own transaction named, so the core answers it pending.
        return forCapture(v, capture);
      };
      const earlier = await landed(namedBefore());
      if (earlier !== undefined) return voided(earlier);
      const names: string[] = [];
      const s = await run({ payload, requirements }, names);
      if (s.success && remainder !== undefined) {
        // x402's class answers the capture a success whatever became of the void it sends after it: where the node
        // does not show that void (the capture's own transaction the only one named, or the void's send never reached
        // the node), its call goes to the gas key again now, which sends only its same signed bytes where one was signed
        // (`named`, never a new nonce on a lookup that found nothing), and where that fails the answer is the void's
        // failure naming the capture, which the core answers pending, and a repeat sends the void.
        const last = names.length >= 2 ? names.at(-1) : undefined;
        let held: unknown = null;
        if (last !== undefined) {
          try {
            held = await reader().transaction(last.toLowerCase() as Hex);
            // The node holds the void unmined: the row stays open until it is mined, so that a void the node drops is
            // sent again. The capture's own transaction is named, so the core answers it pending.
            if (held !== null && (await reader().receipt(last.toLowerCase() as Hex)) === null) {
              return forCapture({ success: false, errorReason: "the void of the remainder is not yet mined", transaction: "", network: s.network, ...(s.payer === undefined ? {} : { payer: s.payer }) }, s.transaction);
            }
          } catch (e) {
            // The node could not say: nothing more is sent. The capture's own transaction is named, so the core answers
            // it pending, and a repeat finds the void the node holds or sends it.
            return forCapture({ success: false, errorReason: e instanceof Error ? e.message : "the node's answer for the void is unreadable", transaction: "", network: s.network, ...(s.payer === undefined ? {} : { payer: s.payer }) }, s.transaction);
          }
        }
        if (held === null) {
          const v = await run(remainder, []);
          if (!v.success) return forCapture(v, s.transaction);
        }
      }
      // A success on a receipt at the head: the core keeps the row open until its read shows the message final, which
      // deletes what was signed (`read`); until then a repeat may need it.
      if (s.success || remainder === undefined) return s;
      // The class's capture failed after a send: where the escrow took it (its answer lost), the void is sent now.
      const now = await landed(names);
      return now === undefined ? s : voided(now);
    },
  };
}

/**
 * The `evm` module's schemes on one network, each x402's class with what the core needs beside it, the gas key counted
 * by `meter`, the network's fee meter. `pending` is where `exact`, `upto` and `batch-settlement` keep a settlement they
 * sent and the chain does not yet show, so that a retried settle reconciles against it; each class keeps its own in
 * memory where absent. `core` names an escrow call's replacement in the row before it is sent (`Core.naming`) and
 * gives the settle wait a tip-only replacement waits for; where absent, no replacement is made.
 */
export function evmModules(
  c: EvmConfig,
  meter: FeeMeter,
  state: ModuleState,
  pending?: PendingSettlementStore,
  core?: Pick<Core, "naming" | "settleWaitMs">,
): EvmModule[] {
  const network = c.network as Network;
  // The blocks a proof showed on the finalized chain, kept so that a later proof walks on from them.
  registerAnchors(c.rpc, anchorsIn(state, `finalized-anchors:${c.network}`));
  // What is known of each transaction the stock classes send, and of what took the place of one they keep.
  const notes: Notes | undefined = pending === undefined ? undefined : { n: new Map(), state, landed: new Map(), taken: new Map(), proving: new Map() };
  const signer = counted(c.signer, meter, c.rpc, notes);
  const stored = pending === undefined || notes === undefined ? undefined : proven(pending, c.rpc, notes);
  return (c.schemes ?? SCHEMES).map((scheme): EvmModule => {
    const key = scheme === "auth-capture" ? counted(named(c.signer, c.rpc, state), meter, c.rpc) : signer;
    const pairings = PAIRINGS[scheme];
    const facilitator = checked(
      scheme,
      classOf(scheme, c, key, scheme === "exact" || scheme === "upto" ? stored : pending),
      pairings,
      state,
      c.rpc,
      () => evmReader(c.network as Eip155, c.rpc, performance.now() + NODE_TIMEOUT_MS),
      scheme === "auth-capture" ? undefined : notes?.landed,
    );
    const record: RecordNeeds = {
      // x402's classes answer a success on viem's first receipt, at the head.
      successAtHead: true,
      async instrument(p) {
        const a = await admit(scheme, p, pairings);
        return "refused" in a ? a : instrumentOf(network, p, a);
      },
      async read(p, at) {
        const a = await admit(scheme, p, pairings);
        if ("refused" in a) return { outcome: "live", answer: { state: "unreadable", reason: "unparseable", foreign: [] } };
        const reader = evmReader(c.network as Eip155, c.rpc, at.deadline);
        // A channel refund the record names: settled where the finalized chain shows it executed with the channel's
        // `Refunded`. One that reverted moved nothing and consumed nothing, so it fails nothing (`transaction-failed` needs
        // a failed result that consumed the single-use value: read-status rule 12), at whatever depth: no read here shows
        // the refund can no longer be made, and it is answered as the read below answers it, pending.
        if (scheme === "batch-settlement" && a.later === true && at.transaction !== undefined && kindOf(p) === "refund") {
          const refunded = await refundedAtFinalized(c.rpc, at.transaction.toLowerCase() as Hex, p, at.deadline).catch(() => undefined);
          if (refunded !== undefined) return refunded;
        }
        if (!escrowMessage(a)) {
          const read = await readOf(reader, a, at);
          // Final: no settle of the row gives the payment to the class again, so what was kept of the transaction the
          // row names is no longer needed. A failure to delete it leaves it, and changes no answer.
          if ((scheme === "exact" || scheme === "upto") && notes !== undefined && at.transaction !== undefined && read.outcome === "final") {
            await forgetSent(notes, at.transaction, true);
          }
          // The escrow's hold (its authorize or charge): an authorization the chain shows unused, while a transaction of
          // the gas key is unmined, which may be the hold's own send. Read as `escrowRead` reads a later message: pending
          // (`below-mark`), so that no repeat signs the hold again beside it, at any nonce. The answer gives no search
          // position, so the next call searches again from the one the row holds, the range this read covered included,
          // and meets a hold that lands there after this read; it states lcp's `rangeLeft`, whether this read left range
          // unread below the head it read to.
          if (scheme === "auth-capture" && read.outcome === "live" && read.answer.state === "pending" && read.answer.reason === "instrument-live" && (await keyHolds(c.rpc, gasKeys(c.signer), at.deadline))) {
            return outcomeOf({ state: "pending", reason: "below-mark", ...(at.transaction === undefined ? {} : { transaction: at.transaction }), rangeLeft: read.answer.rangeLeft, foreign: [] });
          }
          return read;
        }
        const message = await messageKey(network, p, a);
        // A capture whose claim carries the void of its remainder is read as carrying it, whatever body is presented.
        const voids = message !== undefined && (await state.get(voidAt(message))) !== undefined;
        // The record names one of the transactions signed at a nonce (a replacement, or the one it replaced where the
        // node holds that one): the read judges the one at that nonce the node shows a receipt for, whichever is named.
        const named = message === undefined || at.transaction === undefined ? at.transaction : await shownAtNonce(state, message, at.transaction, reader);
        // The block the escrow's events are read from: the position at issue the hold's option states, as the seller
        // issued it: carried in this message's requirements where its caller carries it (`positionOf`), else kept at
        // the hold's settle (`issuedAt`); none where neither states one.
        const issued = positionOf(p.requirements);
        const keptAt = issuedOfMessage(network, p.payload);
        const kept = issued === undefined && keptAt !== undefined ? await state.get(keptAt) : undefined;
        const from = issued !== undefined && !isRefusal(issued) ? { from: issued.number } : typeof kept === "string" && /^[0-9]+$/.test(kept) ? { from: kept } : {};
        const own = message === undefined ? [] : await signedCalls(state, message, p, at.transaction);
        const read = await escrowRead(reader, c.rpc, gasKeys(c.signer), p, { ...at, ...from, ...(named === undefined || named === at.transaction ? {} : { transaction: named }) }, voids, own);
        // The signed bytes are no longer needed: a failure to delete them leaves them, and changes no answer.
        if (message !== undefined && read.outcome === "final") await forget(state, message).catch(() => {});
        // The hold's position stays while a later message of the payment may still be read (its last read not final),
        // and goes once the last of them is final and the payment is drained at the finalized block, after which no
        // capture, void or refund of it can execute. A failure leaves it, and changes no answer.
        if (keptAt !== undefined && kept !== undefined && message !== undefined) {
          try {
            const open = await listed(state, openAt(keptAt), message, read.outcome !== "final");
            if (read.outcome === "final" && open.length === 0) {
              const drained = await drainedAt(c.rpc, p, await finalizedBlock(c.rpc, at.deadline), at.deadline);
              if (drained) {
                await state.delete(keptAt);
                await state.delete(openAt(keptAt));
              }
            }
          } catch {
            // Kept: a later read decides.
          }
        }
        return read;
      },
      // The payment's own validity, from the chain's state at the latest block (`authorizationValidity`): the bound the
      // payer signed not yet reached and its single-use value unused. An auth-capture hold is open only while nothing of
      // the gas key is unmined, since one that is may be the hold's own send, signed again at another nonce on a resend.
      // An escrow's capture, void or refund is open where the escrow's read of it, naming no transaction, shows the
      // escrow's amounts as the message expects them and nothing of the gas key unmined (`instrument-live`), the
      // module's own read of the escrow's state; a batch settlement's later message is never sent again.
      async validity(p, at) {
        const a = await admit(scheme, p, pairings);
        if ("refused" in a) return "passed";
        if (escrowMessage(a)) {
          const read = await this.read(p, { deadline: at.deadline });
          return read.outcome === "live" && read.answer.state === "pending" && read.answer.reason === "instrument-live" ? "open" : "passed";
        }
        const reader = evmReader(c.network as Eip155, c.rpc, at.deadline);
        const open = await authorizationValidity(reader, a);
        if (open === "open" && scheme === "auth-capture" && (await keyHolds(c.rpc, gasKeys(c.signer), at.deadline))) return "passed";
        return open;
      },
      ...(scheme === "auth-capture"
        ? {
            // Before a repeat reads the chain: each transaction the row names, where the node holds it unmined for fees
            // below those it asks, is replaced at its own nonce (`replaced`). Never `gone`: a name stays in the row,
            // and anything else is sent only by the class's settle (`named`), a new nonce only on the finalized chain's
            // facts.
            async resend(p: X402Payment, transaction: string, at: { readonly deadline: number }): Promise<"gone" | "kept"> {
              const a = await admit(scheme, p, pairings);
              if ("refused" in a || !escrowMessage(a)) return "kept";
              // Only for a payment the class's own check passes (its receiver authorizer's signature, the escrow's
              // amounts): a copy it refuses sends nothing, not even the bytes signed for the message it copies.
              const message = await messageKey(network, p, a);
              if (message === undefined) return "kept";
              // The one the node shows at the nonce, the last signed of those it shows: a replacement it never took
              // is judged only once the node shows it, and each is replaced only on the repeat's call for its own hash.
              const shown = await heldAtNonce(c.rpc, state, message, transaction, at.deadline);
              const last = shown !== undefined && keccak256(shown.signed) === transaction.toLowerCase() ? shown.signed : undefined;
              // The void of a capture's remainder is checked as the void it is, by the class's check of that void, since
              // the class refuses the capture once the capture executed.
              const subject = last !== undefined && isVoidCall(parseTransaction(last).data ?? "0x") ? (voidOf(p) ?? (await recordedVoid(state, message, p))) : p;
              if (subject === undefined || (await facilitator.verify(subject.payload, subject.requirements).catch(() => undefined))?.isValid !== true) return "kept";
              if (last !== undefined && core !== undefined) await replaced(c.signer, c.rpc, state, message, last, shown?.when, meter, core, at.deadline, shown?.unshown === true);
              return "kept";
            },
          }
        : {}),
    };
    return {
      descriptor: {
        name: "evm",
        key: "relayer",
        pairings,
        // At 0 on Base Sepolia: EIP-3009's transfer lands (test/fixtures/base-sepolia-eip3009-zero.json), x402's Permit2
        // proxies revert `InvalidAmount`, the escrow's `authorize` reverts `ZeroAmount`; batch settlement's facilitator
        // requires a deposit above 0.
        acceptsZero: scheme === "exact" ? [exactEip3009.id] : [],
      },
      network,
      facilitator,
      record,
      fees: {
        paysFee: () => true,
        payerBroadcast: () => false,
        charged: chargedFrom(c.rpc),
      },
    };
  });
}

/**
 * How the core starts the module: the configuration's `evm` member lists the networks, one entry each, and each
 * configured scheme on a network is one registration of x402's class, whose pending settlements are kept in the
 * settler's database. The `erc7710` module offers itself to the `exact` registration made here.
 */
export const starter: ModuleStarter<readonly EvmConfig[]> = {
  name: "evm",
  async start(networks, core) {
    // An auth-capture call is signed before it is sent: a key that cannot is refused at the start, not at its first hold.
    for (const c of networks) {
      if ((c.schemes ?? SCHEMES).includes("auth-capture") && (typeof c.signer.signTransaction !== "function" || typeof c.signer.sendRawTransaction !== "function")) {
        throw new TypeError(`evm on ${c.network}: auth-capture needs a signer that gives signTransaction and sendRawTransaction`);
      }
    }
    const pending = core.state.pendingSettlements();
    return {
      registrations: networks.flatMap((c) =>
        evmModules(c, core.meter(c.network as Network), core.state, pending, core).map(
          (module): Registration => ({ network: module.network, module, own: [] }),
        ),
      ),
    };
  },
};
