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
import { exactEip3009 } from "@integraledger/lcp/x402";
import { captureLanded, countAt, escrowPosition, escrowRead, finalizedBlock, isVoidCall, unexecutedAt, voidOf, type FinalizedBlock, type SignedCall } from "./escrow.js";
import { admit, escrowMessage, instrumentOf, PAIRINGS, readOf, type Admitted, type EvmScheme } from "./forms.js";
import { chargedFrom, evmReader, feeShown, rpcCall } from "./node.js";
import { anchorsIn, finalizedReceipt, registerAnchors } from "./nonce-proof.js";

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
 * Where the module keeps the block an escrow message is read from (`escrowPosition`), by the message's row key: the
 * node's head read before anything was signed for it, at its claim or, where that read failed, before its first
 * signing. The read searches from it where the record's row holds none.
 */
function positionAt(message: string): string {
  return `position-for:${message}`;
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
  await state.delete(positionAt(message));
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
        // The first signing for a message whose position could not be read at its claim: the node's head is read now,
        // before anything is signed, and nothing is signed where it cannot be read. Without it the read could never
        // search the escrow's events for the message.
        if (sendsNamed() && message !== undefined && earlier.length === 0 && (await state.get(positionAt(message.key))) === undefined) {
          await state.set(positionAt(message.key), await escrowPosition(rpc, deadline));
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
 * The final answer for a transaction the finalized chain shows mined and reverted (`finalizedReceipt`: its block, by
 * the receipt's hash, on the chain below the finalized block's own hash): `failed` (`transaction-failed`), naming it.
 * Undefined while its receipt is not shown, it executed, or its block is not shown on the finalized chain: its fate is
 * then not known, or not this read's to state.
 */
async function revertedAtFinalized(rpc: string, transaction: Hex, deadline: number): Promise<ChainRead | undefined> {
  const r = await finalizedReceipt(rpc, transaction, deadline);
  if (r === undefined || r.status !== 0) return undefined;
  return outcomeOf({ state: "failed", reason: "transaction-failed", transaction, finality: "finalized", foreign: [] });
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

/**
 * The gas key as the classes take it, each transaction it sends (`writeContract`, `sendTransaction`) given to the
 * network's fee meter once sent and again once a class's wait for its receipt ends; every other member unchanged.
 */
function counted(signer: FacilitatorEvmSigner, meter: FeeMeter, rpc: string): FacilitatorEvmSigner {
  const count = (transaction: Hex): void => meter.sent(transaction, () => feeShown(rpc, transaction, performance.now() + NODE_TIMEOUT_MS));
  return new Proxy(signer, {
    get(inner, member) {
      const value: unknown = Reflect.get(inner, member);
      if (typeof value !== "function") return value;
      if (member === "writeContract" || member === "sendTransaction") {
        return async (args: unknown) => {
          const transaction = (await value.call(inner, args)) as Hex;
          count(transaction);
          return transaction;
        };
      }
      if (member === "waitForTransactionReceipt") {
        return async (args: { hash: Hex }) => {
          try {
            return await value.call(inner, args);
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
): SchemeNetworkFacilitator {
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
      if (message === undefined) return inner.settle(payload, requirements, context);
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
  const signer = counted(c.signer, meter, c.rpc);
  return (c.schemes ?? SCHEMES).map((scheme): EvmModule => {
    const key = scheme === "auth-capture" ? counted(named(c.signer, c.rpc, state), meter, c.rpc) : signer;
    const pairings = PAIRINGS[scheme];
    const facilitator = checked(
      scheme,
      classOf(scheme, c, key, pending),
      pairings,
      state,
      c.rpc,
      () => evmReader(c.network as Eip155, c.rpc, performance.now() + NODE_TIMEOUT_MS),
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
        if (scheme === "batch-settlement" && a.later === true && at.transaction !== undefined && kindOf(p) === "refund") {
          const reverted = await revertedAtFinalized(c.rpc, at.transaction.toLowerCase() as Hex, at.deadline).catch(() => undefined);
          if (reverted !== undefined) return reverted;
          const refunded = await refundedAtFinalized(c.rpc, at.transaction.toLowerCase() as Hex, p, at.deadline).catch(() => undefined);
          if (refunded !== undefined) return refunded;
        }
        if (!escrowMessage(a)) {
          const read = await readOf(reader, a, at);
          // The escrow's hold (its authorize or charge): an authorization the chain shows unused, while a transaction of
          // the gas key is unmined, which may be the hold's own send. Read as `escrowRead` reads a later message: pending
          // (`below-mark`), so that no repeat signs the hold again beside it, at any nonce.
          if (scheme === "auth-capture" && read.outcome === "live" && read.answer.state === "pending" && read.answer.reason === "instrument-live" && (await keyHolds(c.rpc, gasKeys(c.signer), at.deadline))) {
            return outcomeOf({ state: "pending", reason: "below-mark", ...(at.transaction === undefined ? {} : { transaction: at.transaction }), foreign: [] });
          }
          return read;
        }
        const message = await messageKey(network, p, a);
        // A capture whose claim carries the void of its remainder is read as carrying it, whatever body is presented.
        const voids = message !== undefined && (await state.get(voidAt(message))) !== undefined;
        // The record names one of the transactions signed at a nonce (a replacement, or the one it replaced where the
        // node holds that one): the read judges the one at that nonce the node shows a receipt for, whichever is named.
        const named = message === undefined || at.transaction === undefined ? at.transaction : await shownAtNonce(state, message, at.transaction, reader);
        // The position kept for the message where the row holds none (the read of the head at its claim failed).
        const kept = message === undefined || at.from !== undefined ? undefined : await state.get(positionAt(message));
        const from = at.from === undefined && typeof kept === "string" && /^[0-9]+$/.test(kept) ? { from: kept } : {};
        const own = message === undefined ? [] : await signedCalls(state, message, p, at.transaction);
        const read = await escrowRead(reader, c.rpc, gasKeys(c.signer), p, { ...at, ...from, ...(named === undefined || named === at.transaction ? {} : { transaction: named }) }, voids, own);
        // The signed bytes are no longer needed: a failure to delete them leaves them, and changes no answer.
        if (message !== undefined && read.outcome === "final") await forget(state, message).catch(() => {});
        return read;
      },
      async position(p, at) {
        const a = await admit(scheme, p, pairings);
        if ("refused" in a || !escrowMessage(a)) return undefined;
        const position = await escrowPosition(c.rpc, at.deadline);
        // Kept for the message too: its first signing reads the head again only where none is kept (`named`).
        const message = await messageKey(network, p, a);
        if (message !== undefined && (await state.get(positionAt(message))) === undefined) await state.set(positionAt(message), position);
        return position;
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
