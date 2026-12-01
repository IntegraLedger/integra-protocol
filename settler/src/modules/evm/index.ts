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
import type { Eip155, Hex } from "@integraledger/lcp/evm";
import type { PendingSettlementStore } from "@x402/core/facilitator";
import type { Network, PaymentPayload, PaymentRequirements, SchemeNetworkFacilitator } from "@x402/core/types";
import { AuthCaptureEvmScheme, type AuthCaptureFacilitatorConfig } from "@x402/evm/auth-capture/facilitator";
import { batchSettlementABI, computeChannelId } from "@x402/evm/batch-settlement";
import { BatchSettlementEvmScheme } from "@x402/evm/batch-settlement/facilitator";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { UptoEvmScheme } from "@x402/evm/upto/facilitator";
import { BATCH_SETTLEMENT_ADDRESS, type FacilitatorEvmSigner } from "@x402/evm";
import { encodeEventTopics } from "viem";
import { NODE_TIMEOUT_MS } from "../../http.js";
import { outcomeOf, phaseOf, type ChainRead, type FeeMeter, type FeeNeeds, type Module, type ModuleStarter, type ModuleState, type RecordNeeds, type Registration, type X402Payment } from "../../module.js";
import { exactEip3009 } from "@integraledger/lcp/x402";
import { admit, instrumentOf, PAIRINGS, readOf, type EvmScheme } from "./forms.js";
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
   * sends every transaction the module submits and pays its gas.
   */
  readonly signer: FacilitatorEvmSigner;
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

/** A JSON-RPC object, as the node answers one. */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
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
      return new AuthCaptureEvmScheme(signer, c.authCapture);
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
 * The class behind the profile's pure checks: a payment they refuse is answered with their reason and never reaches
 * the class; every other call is the class's own, its `getExtra` and `getSigners` included. At `/settle` of `upto`,
 * whose requirements carry the charge, the class's `verify` is given them at the maximum the payment accepted, as its
 * own `settle` verifies the permit before it submits. At `/settle` of a batch settlement's `claim`, `settle` or
 * `refund`, which the class's `verify` does not take under the channel manager's requirements (`settleChecks`), the
 * class's check is its own `settle`, which simulates the contract's call before it sends anything; at `/verify` the
 * class's `verify` answers them, as it answers them without the settler.
 */
function checked(scheme: EvmScheme, inner: SchemeNetworkFacilitator, pairings: readonly string[]): SchemeNetworkFacilitator {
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
      return inner.verify(payload, held, context);
    },
    async settle(payload: PaymentPayload, requirements: PaymentRequirements, context) {
      const a = await admit(scheme, { payload, requirements }, pairings as never);
      if ("refused" in a) return { success: false, errorReason: a.refused, transaction: "", network: requirements.network };
      return inner.settle(payload, requirements, context);
    },
  };
}

/**
 * The `evm` module's schemes on one network, each x402's class with what the core needs beside it, the gas key counted
 * by `meter`, the network's fee meter. `pending` is where `exact`, `upto` and `batch-settlement` keep a settlement they
 * sent and the chain does not yet show, so that a retried settle reconciles against it; each class keeps its own in
 * memory where absent.
 */
export function evmModules(c: EvmConfig, meter: FeeMeter, state: ModuleState, pending?: PendingSettlementStore): EvmModule[] {
  const network = c.network as Network;
  // The blocks a proof showed on the finalized chain, kept so that a later proof walks on from them.
  registerAnchors(c.rpc, anchorsIn(state, `finalized-anchors:${c.network}`));
  const signer = counted(c.signer, meter, c.rpc);
  return (c.schemes ?? SCHEMES).map((scheme): EvmModule => {
    const pairings = PAIRINGS[scheme];
    const record: RecordNeeds = {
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
        return readOf(reader, a, at);
      },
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
      facilitator: checked(scheme, classOf(scheme, c, signer, pending), pairings),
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
    const pending = core.state.pendingSettlements();
    return {
      registrations: networks.flatMap((c) =>
        evmModules(c, core.meter(c.network as Network), core.state, pending).map(
          (module): Registration => ({ network: module.network, module, own: [] }),
        ),
      ),
    };
  },
};
