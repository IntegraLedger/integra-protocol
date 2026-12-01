/**
 * The `erc7710` module: x402's `exact` scheme with the `erc7710` asset transfer method, at both of lcp's levels (the
 * leaf delegation's salt H, through the reference DelegationManager; and every other delegation, which signs no H).
 * x402 specifies the method and leaves the `permissionContext` opaque, and no published facilitator class settles it,
 * so the module is the settler's own: it simulates the redemption the payment names, and then sends it, calling
 * `redeemDelegations` on the delegation manager the payload names with one single-call execution that transfers the
 * option's amount of its asset to `payTo`. The redemption is signed first: the module keeps the signed bytes, and the
 * record holds their hash before they are sent, so a repeat can send exactly those bytes again, replace them at the same
 * nonce with a higher fee where the node holds them unmined below the base fee, or, where one finalized block shows that a
 * different transaction took their nonce (`nonceProof`), retire the hash. Its key is the seller's gas key, which must be the delegate the leaf delegation
 * names (or the reference implementation's wildcard delegate); it sends the transaction and pays its gas.
 * It registers nothing of its own: it is offered to the `exact` registration the `evm` module makes on each of its
 * networks, which hands it every payment whose option names `erc7710`, and the settler does not start where the `evm`
 * module does not register `exact` on such a network.
 */
import { decodePermissionContext, type Eip155, type Hex } from "@integraledger/lcp/evm";
import { isRefusal } from "@integraledger/lcp";
import { exactErc7710 } from "@integraledger/lcp/x402";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator, SettleResponse, VerifyResponse } from "@x402/core/types";
import type { FacilitatorEvmSigner } from "@x402/evm";
import { encodeFunctionData, encodePacked, getAddress, isAddress, isHex, keccak256, parseTransaction, recoverTransactionAddress, type Log } from "viem";
import { outcomeOf, type Core, type Handoff, type ModuleStarter, type RecordNeeds } from "../../module.js";
import { admit, ERC7710_PAIRINGS, instrumentOf, readOf } from "../evm/forms.js";
import { chargedFrom, evmReader, rpcCall } from "../evm/node.js";
import { anchorsIn, finalizedReceipt, nonceProof, registerAnchors } from "../evm/nonce-proof.js";
import { NODE_TIMEOUT_MS } from "../../http.js";
import { unexpectedSettle } from "../../unexpected.js";
import { ownReceipt, type EvmModule, type EvmSender } from "../evm/index.js";

/** One `eip155` network the `erc7710` module serves. */
export interface Erc7710Config {
  readonly network: `eip155:${number}`;
  /** The seller's node, an EVM JSON-RPC endpoint, which lcp's reads and the fee's read go through. */
  readonly rpc: string;
  /**
   * The seller's gas key, the delegate the leaf delegations it redeems name, as x402's EVM classes take a signer; it must
   * simulate calls (`eth_simulateV1`), since the simulation's logs show the transfer the redemption would make; and it
   * must sign without sending (`EvmSender`), since the module signs each redemption first and the record holds its
   * hash before it is sent; and its `signTransaction` must sign with the fee members a request names
   * (`maxFeePerGas`, `maxPriorityFeePerGas`), since a replacement at the same nonce names a higher fee.
   */
  readonly signer: FacilitatorEvmSigner & EvmSender;
}

/** The reference implementation's wildcard delegate, which any redeemer may redeem as. */
const ANY_DELEGATE = "0x0000000000000000000000000000000000000a11";
/** keccak256("Transfer(address,address,uint256)"). */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/** ERC-7579's mode for one call that reverts on failure: call type single (0x00), exec type default (0x00). */
const SINGLE_DEFAULT_MODE = `0x${"00".repeat(32)}` as Hex;

const REDEEM_ABI = [
  {
    type: "function",
    name: "redeemDelegations",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_permissionContexts", type: "bytes[]" },
      { name: "_modes", type: "bytes32[]" },
      { name: "_executionCallDatas", type: "bytes[]" },
    ],
    outputs: [],
  },
] as const;

const TRANSFER_ABI = [
  {
    type: "function",
    name: "transfer",
    stateMutability: "nonpayable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;

/** The members of x402's ERC-7710 payload, once lcp's checks have admitted it. */
interface Redemption {
  readonly manager: Hex;
  readonly context: Hex;
  readonly delegator: Hex;
  readonly token: Hex;
  readonly payTo: Hex;
  readonly amount: bigint;
}

function redemptionOf(payload: PaymentPayload, requirements: PaymentRequirements): Redemption | undefined {
  const p = payload.payload as Record<string, unknown>;
  const manager = p["delegationManager"];
  const context = p["permissionContext"];
  const delegator = p["delegator"];
  if (typeof manager !== "string" || !isAddress(manager) || typeof delegator !== "string" || !isAddress(delegator)) return undefined;
  if (typeof context !== "string" || !isHex(context) || !isAddress(requirements.asset) || !isAddress(requirements.payTo)) return undefined;
  return {
    manager: getAddress(manager) as Hex,
    context: context as Hex,
    delegator: getAddress(delegator) as Hex,
    token: getAddress(requirements.asset) as Hex,
    payTo: getAddress(requirements.payTo) as Hex,
    amount: BigInt(requirements.amount),
  };
}

/** The `redeemDelegations` call the redemption is: one context, one single-call execution of the token's `transfer`. */
function redeemCall(r: Redemption): readonly [readonly Hex[], readonly Hex[], readonly Hex[]] {
  const transfer = encodeFunctionData({ abi: TRANSFER_ABI, functionName: "transfer", args: [r.payTo, r.amount] });
  const execution = encodePacked(["address", "uint256", "bytes"], [r.token, 0n, transfer]);
  return [[r.context], [SINGLE_DEFAULT_MODE], [execution]];
}

function same(a: unknown, b: string): boolean {
  return typeof a === "string" && a.toLowerCase() === b.toLowerCase();
}

/** Whether `logs` hold the token's `Transfer` of exactly the option's amount from the delegator to `payTo`. */
function transfers(logs: readonly Pick<Log, "address" | "topics" | "data">[] | undefined, r: Redemption): boolean {
  const word = (a: string) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;
  return (logs ?? []).some(
    (l) =>
      same(l.address, r.token) &&
      l.topics.length === 3 &&
      same(l.topics[0], TRANSFER_TOPIC) &&
      same(l.topics[1], word(r.delegator)) &&
      same(l.topics[2], word(r.payTo)) &&
      isHex(l.data) &&
      l.data.length === 66 &&
      BigInt(l.data) === r.amount,
  );
}

/** Where the module keeps the signed bytes of a redemption it named, by their hash. */
function keptAt(transaction: string): string {
  return `signed:${transaction.toLowerCase()}`;
}

/** Where the module keeps, by the hash of each redemption signed at one nonce, every hash signed at it (`Signed`). */
function nonceAt(transaction: string): string {
  return `nonce:${transaction.toLowerCase()}`;
}

/**
 * The redemptions signed at one nonce of the key: the hash of each, first to last; the block the node's head was when
 * the first was signed, below which the nonce was not yet taken (a decimal string); and when the last was signed (Unix
 * milliseconds).
 */
interface Signed {
  readonly hashes: readonly string[];
  readonly since?: string;
  readonly last?: number;
}

function isSigned(v: unknown): v is Signed {
  return typeof v === "object" && v !== null && Array.isArray((v as Signed).hashes) && (v as Signed).hashes.every((h) => typeof h === "string");
}


/** The fee a replacement at the same nonce must at least raise by, as nodes take one: an eighth, above their tenth. */
function raised(fee: bigint): bigint {
  return fee + fee / 8n + 1n;
}

/** A transaction count or a nonce as the node answers it. */
function quantity(v: unknown, what: string): bigint {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]+$/.test(v)) throw new TypeError(`the node's ${what} is not a quantity`);
  return BigInt(v);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * What the chain shows of a signed redemption, `signed` being every redemption signed at its nonce:
 * - `held`, where the node holds a transaction by its hash, mined or in its pool, with its fee cap;
 * - `landed`, where one finalized block, read by its hash, shows it took its nonce (`nonceProof` `ours`);
 * - `gone`, where one finalized block shows a different transaction took its nonce, another key's redemption or
 *   another of those signed at the nonce (`nonceProof`), so that these bytes can never land;
 * - `open`, where the key's count at the finalized block has not passed the nonce, with whether the nonce is still the
 *   key's next, no transaction of the key at or past it in the node's pool;
 * - `unknown`, where the finalized chain, as read, shows none of these: a read failed, or the node does not hold the
 *   block or the state the proof reads. A lookup by hash that finds nothing is none of these facts.
 * Each node call ends by `deadline`, a `performance.now()` time; a failed lookup by hash or count rejects.
 */
type Fate =
  | { readonly held: { readonly mined: boolean; readonly feeCap: bigint | undefined } }
  | "landed"
  | "gone"
  | { readonly open: { readonly next: boolean } }
  | "unknown";

async function fateOf(rpc: string, signed: Hex, at: Signed, deadline: number): Promise<Fate> {
  const transaction = keccak256(signed);
  const t = await rpcCall(rpc, "eth_getTransactionByHash", [transaction], deadline);
  if (isObject(t)) {
    const cap = t["maxFeePerGas"] ?? t["gasPrice"];
    return { held: { mined: t["blockNumber"] !== null && t["blockNumber"] !== undefined, feeCap: typeof cap === "string" ? quantity(cap, "fee cap") : undefined } };
  }
  const nonce = BigInt(parseTransaction(signed).nonce ?? 0);
  const from = await recoverTransactionAddress({ serializedTransaction: signed as never });
  const since = at.since === undefined ? undefined : BigInt(at.since);
  const proof = await nonceProof(rpc, from as Hex, nonce, [...at.hashes, transaction], { deadline, ...(since === undefined ? {} : { from: since }) });
  if (proof.answer === "taken-by-another") return "gone";
  if (proof.answer === "ours") return proof.transaction === transaction.toLowerCase() ? "landed" : "gone";
  if (proof.reason !== "not-finalized") return "unknown";
  const pending = quantity(await rpcCall(rpc, "eth_getTransactionCount", [from, "pending"], deadline), "pending transaction count");
  return { open: { next: pending <= nonce } };
}

/**
 * The module's own facilitator for x402's `erc7710` method, and the record's resend of a redemption it named: `naming`
 * keeps a transaction in the record before it is sent, and `state` keeps its signed bytes and, by each hash, the
 * redemptions signed at its nonce.
 */
function facilitatorOf(
  c: Erc7710Config,
  core: Pick<Core, "naming" | "state" | "log" | "settleWaitMs">,
): { readonly facilitator: SchemeNetworkFacilitator; readonly resend: NonNullable<RecordNeeds["resend"]> } {
  const signer = c.signer;

  /** Every redemption signed at the nonce of the one `transaction` names; that one alone where none is kept. */
  async function signedAt(transaction: string): Promise<Signed> {
    const kept = await core.state.get(nonceAt(transaction));
    return isSigned(kept) ? kept : { hashes: [transaction.toLowerCase()] };
  }

  /**
   * Sends the redemption, signed first. Its signed bytes are kept in the module's state, then its hash goes in the
   * claim's record, and only then is it sent: where either cannot be kept, nothing is sent. A send that fails may still
   * have reached the node (its answer lost, or a gateway that forwarded it and then answered an error), so it is read
   * on by the hash, and a repeat sends the same bytes again; the hash is taken back only where the node shows the bytes
   * can never land (`fateOf`). The transaction; undefined where nothing was sent, which a repeat may settle: the signer
   * failed to sign it (it reads the gas, the fees and the nonce from the node), a call to the module's state failed, or
   * the node shows the bytes can never land right after a send that failed.
   */
  async function send(r: Redemption, network: string): Promise<Hex | undefined> {
    const data = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: redeemCall(r) });
    let signed: Hex;
    let since: bigint | undefined;
    try {
      // The head before signing: the nonce the signer takes is not yet taken at or below it.
      since = quantity(await rpcCall(c.rpc, "eth_blockNumber", [], performance.now() + NODE_TIMEOUT_MS), "block number");
    } catch (e) {
      core.log({ event: "read-failed", network }, e);
    }
    try {
      signed = await signer.signTransaction({ to: r.manager, data });
    } catch (e) {
      core.log({ event: "sign-failed", network }, e);
      return undefined;
    }
    const transaction = keccak256(signed);
    try {
      await core.state.set(keptAt(transaction), signed);
      await core.state.set(nonceAt(transaction), { hashes: [transaction], ...(since === undefined ? {} : { since: since.toString() }), last: Date.now() } satisfies Signed);
    } catch (e) {
      core.log({ event: "store-call-failed", network, transaction, call: "state" }, e);
      return undefined;
    }
    const withdraw = await core.naming(transaction);
    try {
      await signer.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      let fate: Fate | undefined;
      try {
        fate = await fateOf(c.rpc, signed, await signedAt(transaction), performance.now() + NODE_TIMEOUT_MS);
      } catch (f) {
        core.log({ event: "read-failed", network, transaction }, f);
      }
      if (fate === "gone") {
        core.log({ event: "send-failed", network, transaction, named: "withdrawn" }, e);
        await withdraw();
        return undefined;
      }
      core.log({ event: "send-failed", network, transaction, named: "kept" }, e);
    }
    return transaction;
  }

  /** lcp's checks, the leaf's delegate, the manager's code and the simulation, in that order; nothing is sent. */
  async function check(payload: PaymentPayload, requirements: PaymentRequirements): Promise<{ redemption: Redemption; from: Hex } | VerifyResponse> {
    const a = await admit("erc7710", { payload, requirements }, ERC7710_PAIRINGS);
    if ("refused" in a) return { isValid: false, invalidReason: a.refused };
    const r = redemptionOf(payload, requirements);
    if (r === undefined) return { isValid: false, invalidReason: "invalid_payload" };
    const payer = r.delegator;
    // A context the reference manager's encoding reads names its leaf's delegate, which alone may redeem it; another
    // manager's context is opaque, and its simulation shows whether the module's key may redeem it. The key signs from
    // its first address (`EvmSender.signTransaction`), so that is the delegate the leaf must name, and the account
    // the simulation runs from.
    const delegations = decodePermissionContext(r.context);
    const from = signer.getAddresses()[0];
    if (from === undefined) return { isValid: false, invalidReason: "invalid_payload", payer };
    if (!isRefusal(delegations) && delegations.length > 0) {
      const delegate = delegations[0]!.delegate.toLowerCase();
      if (delegate !== ANY_DELEGATE && delegate !== from.toLowerCase()) return { isValid: false, invalidReason: "invalid_payload", payer };
    }
    const code = await signer.getCode({ address: r.manager });
    if (code === undefined || code === "0x") return { isValid: false, invalidReason: "invalid_transaction", payer };
    if (signer.simulateCalls === undefined) return { isValid: false, invalidReason: "invalid_transaction", payer };
    const [contexts, modes, executions] = redeemCall(r);
    const data = encodeFunctionData({ abi: REDEEM_ABI, functionName: "redeemDelegations", args: [contexts, modes, executions] });
    const simulated = await signer.simulateCalls({ account: from, calls: [{ to: r.manager, data }] });
    const result = simulated.results[0];
    if (result === undefined || result.status !== "success" || !transfers(result.logs, r)) {
      return { isValid: false, invalidReason: "invalid_transaction", payer };
    }
    return { redemption: r, from };
  }

  /**
   * Replaces a redemption the node holds unmined and underpriced by the same call signed at the same nonce: its fee cap
   * below the base fee of the node's latest block, or its tip below the tip the node suggests
   * (`eth_maxPriorityFeePerGas`) a whole settle wait after the last redemption at its nonce was signed. One priced by
   * `gasPrice` alone tips its price less the base fee, and offers its whole price as its tip. The replacement's tip is
   * the larger of the tip the held one offers raised by an eighth and the node's suggestion, and its fee cap the
   * larger of the held one's raised by an eighth and twice the base fee and the tip, so that a replacement is made again
   * only where the base fee passes its cap or the node's suggested tip rises past its own: the fees follow what the
   * node asks, and repeats alone never raise them. Named in the row first (`Core.naming`), kept with every redemption
   * signed at the nonce, and sent. Both can be the one that lands, and the nonce lets one only. Nothing
   * is sent where the signer does not sign at that nonce with those fees. Where its send fails and the node does not
   * show it by its hash, the row names the held one again, which a later repeat replaces again: with the
   * same fees while the node asks the same. Where the node shows it later, the sale's next repeat names it in the row
   * (`resend`).
   */
  async function replace(p: Parameters<NonNullable<RecordNeeds["resend"]>>[0], transaction: string, signed: Hex, at: Signed, feeCap: bigint, deadline: number): Promise<void> {
    const network = p.requirements.network;
    const latest = await rpcCall(c.rpc, "eth_getBlockByNumber", ["latest", false], deadline);
    if (!isObject(latest) || typeof latest["baseFeePerGas"] !== "string") return;
    const base = quantity(latest["baseFeePerGas"], "base fee");
    const held = parseTransaction(signed);
    // A transaction priced by `gasPrice` alone tips what its price leaves above the base fee, and offers its whole price
    // as its tip (EIP-1559): its replacement's tip is raised from that price, so that it pays no less at any base fee.
    const price = held.gasPrice ?? 0n;
    const heldTip = held.maxPriorityFeePerGas ?? (price > base ? price - base : 0n);
    const offered = held.maxPriorityFeePerGas ?? price;
    let suggested = 0n;
    try {
      suggested = quantity(await rpcCall(c.rpc, "eth_maxPriorityFeePerGas", [], deadline), "suggested tip");
    } catch (e) {
      core.log({ event: "read-failed", network, transaction }, e);
    }
    const waited = at.last === undefined || Date.now() - at.last >= core.settleWaitMs;
    if (feeCap >= base && !(waited && heldTip < suggested)) return;
    const old = held;
    if (old.to === undefined || old.to === null || old.nonce === undefined) return;
    const larger = (a: bigint, b: bigint) => (a > b ? a : b);
    const tip = larger(raised(offered), suggested);
    const cap = larger(raised(old.maxFeePerGas ?? old.gasPrice ?? 0n), 2n * base + tip);
    const request: Parameters<EvmSender["signTransaction"]>[0] = { to: old.to, data: old.data ?? "0x", ...(old.gas === undefined ? {} : { gas: old.gas }), nonce: old.nonce, maxFeePerGas: cap, maxPriorityFeePerGas: tip };
    let next: Hex;
    try {
      next = await signer.signTransaction(request);
    } catch (e) {
      core.log({ event: "sign-failed", network, transaction }, e);
      return;
    }
    const n = parseTransaction(next);
    if (n.nonce !== old.nonce || n.maxFeePerGas !== cap || n.maxPriorityFeePerGas !== tip || n.to?.toLowerCase() !== old.to.toLowerCase() || n.data !== old.data) {
      core.log({ event: "replacement-not-signed", network, transaction });
      return;
    }
    const replacement = keccak256(next);
    await core.state.set(keptAt(replacement), next);
    try {
      await core.naming(replacement);
    } catch (e) {
      core.log({ event: "store-call-failed", network, transaction: replacement, call: "naming" }, e);
      return;
    }
    // Named: kept with every redemption signed at the nonce before it is sent.
    const all: Signed = { ...at, hashes: [...at.hashes.filter((h) => h !== replacement), replacement], last: Date.now() };
    for (const h of all.hashes) await core.state.set(nonceAt(h), all);
    try {
      await signer.sendRawTransaction({ serializedTransaction: next });
      core.log({ event: "replaced", network, transaction, replacement });
    } catch (e) {
      core.log({ event: "send-failed", network, transaction: replacement, named: "kept" }, e);
      // A replacement the node does not hold is judged only once the node shows it: the row names again the redemption it
      // holds, which a later repeat replaces again.
      let shown: unknown;
      try {
        shown = await rpcCall(c.rpc, "eth_getTransactionByHash", [replacement], deadline);
      } catch (f) {
        core.log({ event: "read-failed", network, transaction: replacement }, f);
        return;
      }
      if (isObject(shown)) return;
      try {
        await core.naming(transaction);
      } catch (f) {
        core.log({ event: "store-call-failed", network, transaction, call: "naming" }, f);
      }
    }
  }

  /**
   * Whether the node shows, by its hash, any redemption signed at the nonce after `transaction` (`at` lists them first to
   * last): such a one is judged on its own, and `transaction` is then not replaced. A failed lookup rejects.
   */
  async function shownAfter(at: Signed, transaction: string, deadline: number): Promise<boolean> {
    const i = at.hashes.findIndex((h) => h.toLowerCase() === transaction.toLowerCase());
    for (const h of i < 0 ? [] : at.hashes.slice(i + 1)) {
      if (isObject(await rpcCall(c.rpc, "eth_getTransactionByHash", [h], deadline))) return true;
    }
    return false;
  }

  /**
   * A redemption named before it was sent, on a repeat. Its kept bytes are sent again where their nonce is still the
   * key's next and the finalized chain has not passed it; where the node holds them unmined below the base fee they are
   * replaced at the same nonce (`replace`); `gone` only where one finalized block shows a different transaction took
   * their nonce (`fateOf`). Where the chain as read shows none of these, nothing is sent and the hash stays named.
   */
  async function resend(p: Parameters<NonNullable<RecordNeeds["resend"]>>[0], transaction: string, at: { readonly deadline: number }): Promise<"gone" | "kept"> {
    const network = p.requirements.network;
    const signed = await core.state.get(keptAt(transaction));
    if (typeof signed !== "string" || !isHex(signed)) return "kept";
    const all = await signedAt(transaction);
    const fate = await fateOf(c.rpc, signed, all, at.deadline);
    if (fate === "gone") return "gone";
    if (fate === "landed" || fate === "unknown") return "kept";
    if ("held" in fate) {
      // Replaced where the node shows it unmined and shows none signed after it at the nonce, which is judged on its
      // own: a replacement the node never took is judged only once the node shows it.
      if (!fate.held.mined && fate.held.feeCap !== undefined && !(await shownAfter(all, transaction, at.deadline))) {
        // The one the node holds is the one the row names (a replacement whose send failed and that reached the node
        // later, or the redemption it would have replaced).
        await core.naming(transaction);
        await replace(p, transaction, signed, all, fate.held.feeCap, at.deadline);
      }
      return "kept";
    }
    if (!fate.open.next) return "kept";
    // Named again under this repeat's hold before it is sent, as any send of the claim is: the core then counts it
    // against the fee budget, and nothing is sent where the claim was taken since.
    await core.naming(transaction);
    try {
      await signer.sendRawTransaction({ serializedTransaction: signed });
    } catch (e) {
      core.log({ event: "send-failed", network, transaction, named: "kept" }, e);
    }
    return "kept";
  }

  const facilitator: SchemeNetworkFacilitator = {
    scheme: "exact",
    caipFamily: "eip155:*",
    getExtra: () => undefined,
    getSigners: () => [...signer.getAddresses()],
    async verify(payload, requirements): Promise<VerifyResponse> {
      const checked = await check(payload, requirements);
      return "redemption" in checked ? { isValid: true, payer: checked.redemption.delegator } : checked;
    },
    async settle(payload, requirements): Promise<SettleResponse> {
      const network = requirements.network;
      const refusal = (v: VerifyResponse): SettleResponse => ({
        success: false,
        errorReason: v.invalidReason ?? "invalid_payload",
        transaction: "",
        network,
        ...(v.payer === undefined ? {} : { payer: v.payer }),
      });
      const checked = await check(payload, requirements);
      if (!("redemption" in checked)) return refusal(checked);
      const r = checked.redemption;
      const payer = r.delegator;
      const transaction = await send(r, network);
      // Nothing sent, and a repeat may send it: the sale's own refusal is its simulation's, above.
      if (transaction === undefined) return { ...(unexpectedSettle(core.log, { event: "redemption-not-sent", network }) as SettleResponse), payer };
      let receipt: Awaited<ReturnType<FacilitatorEvmSigner["waitForTransactionReceipt"]>>;
      try {
        // Its own receipt only (`ownReceipt`): another transaction at its nonce is no fact about this sale, and what it
        // signed is kept, so that a repeat reads its fate.
        receipt = ownReceipt(transaction, await signer.waitForTransactionReceipt({ hash: transaction }));
      } catch {
        return { success: false, errorReason: "settlement_pending", transaction, network, payer };
      }
      // Mined: its bytes are not sent again, and its nonce is taken.
      await core.state.delete(keptAt(transaction)).catch(() => {});
      await core.state.delete(nonceAt(transaction)).catch(() => {});
      // Mined and reverted: the claim's failure, naming it, once the record's read shows it at the finalized block.
      if (receipt.status !== "success") return { success: false, errorReason: "invalid_transaction_state", transaction, network, payer };
      if (!transfers(receipt.logs, r)) return { success: false, errorReason: "invalid_transaction", transaction, network, payer };
      return { success: true, transaction, network, payer };
    },
  };
  return { facilitator, resend };
}

/**
 * The `erc7710` module on one network, as the hand-off the `exact` registration there takes: every payment whose option
 * names the `erc7710` method, by the option's own member, before x402's `exact` class sees it.
 */
export function erc7710Handoff(c: Erc7710Config, core: Pick<Core, "naming" | "state" | "log" | "settleWaitMs">): Handoff & { readonly module: EvmModule } {
  const network = c.network as Network;
  // The blocks a proof showed on the finalized chain, kept so that a later proof walks on from them.
  registerAnchors(c.rpc, anchorsIn(core.state, `finalized-anchors:${c.network}`));
  const own = facilitatorOf(c, core);
  const record: RecordNeeds = {
    async instrument(p) {
      const a = await admit("erc7710", p, ERC7710_PAIRINGS);
      return "refused" in a ? a : instrumentOf(network, p, a);
    },
    // The level that signs no H is found only by the transaction the record holds, the one this module's settle named.
    // lcp reads a named redemption that mined and reverted as pending (its profile, rule 8), and on that level nothing
    // else can show the sale paid: the module reads that receipt itself, and one reverted at or below the finalized
    // block is the claim's failure, naming it, as nothing was paid by it and nothing named will be sent again. On the
    // salt level lcp's search for H, which is never read whole, can still meet another redemption carrying H, so its
    // answer stands.
    async read(p, at) {
      const a = await admit("erc7710", p, ERC7710_PAIRINGS);
      if ("refused" in a) return { outcome: "live", answer: { state: "unreadable", reason: "unparseable", foreign: [] } };
      const reader = evmReader(c.network as Eip155, c.rpc, at.deadline);
      const read = await readOf(reader, a, at);
      if (a.pairing !== exactErc7710.id || read.outcome !== "live" || read.answer.state !== "pending" || at.transaction === undefined) return read;
      const transaction = at.transaction.toLowerCase() as Hex;
      try {
        // Final only on the finalized chain: the receipt's block, by its hash, shown below the finalized block's own hash.
        const receipt = await finalizedReceipt(c.rpc, transaction, at.deadline);
        if (receipt === undefined || receipt.status !== 0) return read;
      } catch (e) {
        core.log({ event: "read-failed", network, transaction }, e);
        return read;
      }
      return outcomeOf({ state: "failed", reason: "transaction-failed", transaction, finality: "finalized", foreign: [] });
    },
    resend: own.resend,
  };
  const module: EvmModule = {
    descriptor: { name: "erc7710", key: "relayer", pairings: ERC7710_PAIRINGS, acceptsZero: [] },
    network,
    facilitator: own.facilitator,
    record,
    fees: {
      paysFee: () => true,
      payerBroadcast: () => false,
      charged: chargedFrom(c.rpc),
    },
  };
  return {
    claim: {
      by: "option",
      claims: (requirements) => requirements.scheme === "exact" && requirements.extra?.["assetTransferMethod"] === "erc7710",
    },
    module,
  };
}

/**
 * How the core starts the module: the configuration's `erc7710` member lists the networks, one entry each, and on each
 * the module is offered to the `exact` registration there, behind which it takes every option naming `erc7710`.
 */
export const starter: ModuleStarter<readonly Erc7710Config[]> = {
  name: "erc7710",
  async start(networks, core) {
    for (const c of networks) {
      if (typeof c.signer.signTransaction !== "function" || typeof c.signer.sendRawTransaction !== "function") {
        throw new TypeError(`erc7710 on ${c.network}: the signer must give signTransaction and sendRawTransaction`);
      }
    }
    return {
      registrations: [],
      handoffs: networks.map((c) => ({ scheme: "exact", network: c.network as Network, handoff: erc7710Handoff(c, core) })),
    };
  },
};
