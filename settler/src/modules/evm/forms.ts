/**
 * The EVM forms x402's published classes settle, as lcp's codecs read them: which pairing a payment is, the pure checks
 * of its profile, the instrument the record keys it by, how long a final row is kept, and lcp's read of it. Nothing here
 * reads the chain or the clock but the read itself.
 */
import { canonicalJson, digestJson, isRefusal, pairingOf, type PairingId, type Refusal } from "@integraledger/lcp";
import { AUTHORIZATION_STATE_SELECTOR, NONCE_BITMAP_SELECTOR, PERMIT2, type EvmReader, type Hex } from "@integraledger/lcp/evm";
import {
  authCaptureEip3009,
  authCapturePermit2,
  exactEip3009,
  exactErc7710,
  exactErc7710Salt,
  exactPermit2,
  pairingOfPayment,
  uptoPermit2,
  type PaymentRequirements as LcpRequirements,
} from "@integraledger/lcp/x402";
import { batchEvm } from "@integraledger/lcp/x402-batch-settlement";
import type { Network, PaymentRequirements } from "@x402/core/types";
import { resolveAuthCaptureDeployment } from "@x402/evm";
import { outcomeOf, type ChainRead, type Instrument, type Instrumented, type Keep, type ReadAnswer, type Refused, type X402Payment } from "../../module.js";

/** The forms of one scheme on EVM, by the lcp pairing ids the scheme's class submits. */
export type EvmScheme = "exact" | "upto" | "auth-capture" | "batch-settlement";

/** The pairings each scheme's class submits on an `eip155` network. */
export const PAIRINGS = {
  exact: [exactEip3009.id, exactPermit2.id],
  upto: [uptoPermit2.id],
  "auth-capture": [authCaptureEip3009.id, authCapturePermit2.id],
  "batch-settlement": [batchEvm.id],
} as const satisfies Record<EvmScheme, readonly PairingId[]>;

/** Both ERC-7710 levels, which share the `erc7710` option of `exact`. */
export const ERC7710_PAIRINGS = [exactErc7710.id, exactErc7710Salt.id] as const;

type EvmPairing = (typeof PAIRINGS)[EvmScheme][number] | (typeof ERC7710_PAIRINGS)[number];

/** A presented payment's read keys, as the pairing's `reference` gives them: an object lcp checks again at `status`. */
type Ref = Record<string, unknown>;
type Status = (ref: never, reader: EvmReader, query: { act: "payment"; finality: "finalized"; search?: unknown }) => Promise<ReadAnswer>;
type Reference = (presented: unknown, option: LcpRequirements) => Promise<object | Refusal>;

/** Each pairing's lcp members the module calls. */
const CODEC: Record<EvmPairing, { readonly reference: Reference; readonly status: Status; readonly nonce: Instrumented["nonce"] }> = {
  [exactEip3009.id]: codec(exactEip3009),
  [exactPermit2.id]: codec(exactPermit2),
  [uptoPermit2.id]: codec(uptoPermit2),
  [authCaptureEip3009.id]: codec(authCaptureEip3009),
  [authCapturePermit2.id]: codec(authCapturePermit2),
  [batchEvm.id]: codec(batchEvm),
  [exactErc7710.id]: codec(exactErc7710),
  [exactErc7710Salt.id]: codec(exactErc7710Salt),
};

function codec(b: { reference: unknown; status: unknown; data: { nonce: Instrumented["nonce"] } }) {
  return { reference: b.reference as Reference, status: b.status as Status, nonce: b.data.nonce };
}

/**
 * What the pure checks found: the payment's pairing and the read keys lcp gives it, where its form has them; `later`
 * where it is a later message of its scheme (`laterMessage`).
 */
export interface Admitted {
  readonly pairing: EvmPairing;
  readonly ref?: Ref;
  readonly later?: true;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The payload types x402's classes (`@x402/evm` 2.31.0) take as a later message on an instrument an earlier payment
 * opened, which a resource server sends and the payer did not sign as a payment: `AuthCaptureEvmScheme` takes every
 * payload of type `capture`, `void` or `refund` as the escrow's lifecycle call of that name (`isLifecyclePayload`),
 * the hold's own payload the resource server stamps with a type (its capture after the handler, its void on cancel)
 * among them; `BatchSettlementEvmScheme` takes `claim`, `settle` and `refund` as the channel contract's call of that
 * name, `claim` and `settle` as x402's channel manager builds them, under requirements of its own (amount `"0"`, no
 * `extra`) that name no lcp pairing.
 */
const LATER: Partial<Record<EvmScheme, readonly string[]>> = {
  "auth-capture": ["capture", "void", "refund"],
  "batch-settlement": ["claim", "settle", "refund"],
};

/** A payment's payload's `type`, where it states one. */
function laterType(payload: unknown): string | undefined {
  const body = isObject(payload) ? payload["payload"] : undefined;
  const kind = isObject(body) ? body["type"] : undefined;
  return typeof kind === "string" ? kind : undefined;
}

/** Whether a payment under `scheme` is a later message of the scheme, by its payload's type alone. */
export function laterMessage(scheme: EvmScheme | "erc7710", payload: unknown): boolean {
  const kind = laterType(payload);
  return scheme !== "erc7710" && kind !== undefined && (LATER[scheme] ?? []).includes(kind);
}

/**
 * The options of `exact` on EVM that no published EVM class may settle: one that pays several payees (a non-empty
 * `extra.splits`, which `exact` does not carry); Circle's batched option, which signs under the Gateway Wallet's
 * EIP-712 domain and not the token's (`extra.name` `GatewayWalletBatched`, or an `extra.verifyingContract` other than
 * the asset); and one that names a settlement on Tempo (`extra.tempoSettlement` or `extra.tempoSettlementBinding`),
 * whose `payTo` is the deposit address of Tempo's facilitator, which pays the seller on Tempo only for a payment it
 * settles itself. Each is refused before x402's class is asked, which reads none of these members.
 */
export function exactOptionRefused(requirements: { readonly asset: string; readonly extra?: Record<string, unknown> }): boolean {
  const extra = requirements.extra;
  if (extra === undefined) return false;
  const splits = extra["splits"];
  if (splits !== undefined && !(Array.isArray(splits) && splits.length === 0)) return true;
  if (extra["name"] === "GatewayWalletBatched") return true;
  if (extra["tempoSettlement"] !== undefined || extra["tempoSettlementBinding"] !== undefined) return true;
  const verifying = extra["verifyingContract"];
  return (
    verifying !== undefined &&
    !(typeof verifying === "string" && typeof requirements.asset === "string" && verifying.toLowerCase() === requirements.asset.toLowerCase())
  );
}

const DECIMAL = /^[0-9]+$/;

/**
 * The option an `upto` payment is held to. x402's `upto` settles the amount its requirements state, at most the maximum
 * the payment accepted: requirements that are the option the payment accepted in every member but an `amount` at or
 * below the accepted one, as RFC 8785 forms compare them, are held as the resource server's requirements with the
 * accepted `amount`. Any other requirements are the option as given. Either way lcp is handed the resource server's
 * own requirements and never the payment's `accepted`, so that every member lcp's `reference` reads from the option,
 * the position at issue among them, is the seller's (read-status rule 4).
 */
function uptoOption(p: X402Payment): PaymentRequirements {
  const { requirements } = p;
  const accepted = p.payload.accepted as PaymentRequirements | undefined;
  if (!isObject(accepted)) return requirements;
  const charge: unknown = requirements.amount;
  const max: unknown = accepted.amount;
  if (typeof charge !== "string" || typeof max !== "string" || !DECIMAL.test(charge) || !DECIMAL.test(max)) return requirements;
  if (BigInt(charge) > BigInt(max)) return requirements;
  const held = { ...requirements, amount: max };
  const asAccepted = canonicalJson(held);
  return typeof asAccepted === "string" && asAccepted === canonicalJson(accepted) ? held : requirements;
}

/**
 * The profile's pure checks of a payment answering an option of `scheme`: the option is one of the pairings `pairings`
 * names, as lcp's option filter reads it alone (`invalid_payment_requirements` otherwise), and the payment is that
 * pairing's as lcp's `reference` reads it against the option (`invalid_payload` otherwise), an `upto` option being
 * the one `uptoOption` holds it to. A batch settlement's payment that is no opening has no reference: lcp's channel
 * read holds a voucher's or top-up's configuration to its voucher's channel. A later message of the scheme
 * (`laterMessage`: an escrow's capture, void or refund; a channel's claim, settle or refund) has no reference either,
 * since lcp does not decode it: it is x402's class's to check, and the escrow or the channel contract bounds what it
 * moves by what the opening funded. A batch settlement's is admitted before its requirements are read, since the
 * channel manager's name no pairing; an auth-capture one's are what its caller sends, x402's lifecycle manager building
 * them from the hold's stored payment, without the position at issue the hold's option states, which the module keeps
 * at the hold's settle.
 */
export async function admit(scheme: EvmScheme | "erc7710", p: X402Payment, pairings: readonly PairingId[]): Promise<Admitted | Refused> {
  const { payload, requirements } = p;
  if (requirements.scheme !== (scheme === "erc7710" ? "exact" : scheme)) return { refused: "invalid_payment_requirements" };
  if (requirements.scheme === "exact" && exactOptionRefused(requirements)) return { refused: "invalid_payment_requirements" };
  const later = laterMessage(scheme, payload);
  if (later && scheme === "batch-settlement") return { pairing: batchEvm.id, later: true };
  const option = pairingOf(requirements as LcpRequirements);
  if (option === undefined) return { refused: "invalid_payment_requirements" };
  const level = option === exactErc7710.id ? pairingOfPayment(payload as never) : option;
  if (level === undefined || !(pairings as readonly string[]).includes(level) || !(level in CODEC)) {
    return { refused: "invalid_payment_requirements" };
  }
  const pairing = level as EvmPairing;
  if (later) return { pairing, later: true };
  if (pairing === batchEvm.id) {
    const k = batchEvm.channel.kind(payload as never);
    if (isRefusal(k)) return { refused: "invalid_payload" };
    if (k !== "open") {
      const channel = await batchEvm.channel.ref(payload as never);
      return isRefusal(channel) ? { refused: "invalid_payload" } : { pairing };
    }
  }
  const held = requirements.scheme === "upto" ? uptoOption(p) : requirements;
  const ref = await CODEC[pairing].reference(payload, held as LcpRequirements);
  if (isRefusal(ref)) return { refused: "invalid_payload" };
  return { pairing, ref: ref as Ref };
}

function lower(v: unknown): string {
  return String(v).toLowerCase();
}

/** A Permit2 nonce in decimal, one spelling for every pairing that signs one, so that one nonce of one owner is one row. */
function permit2Nonce(v: unknown): string {
  return BigInt(String(v)).toString(10);
}

/** Unix seconds, as a decimal the reference gives, in Unix milliseconds. */
function lapse(seconds: unknown): Keep {
  return { until: "lapse", at: Number(BigInt(String(seconds))) * 1000 };
}

/**
 * The delegation an admitted ERC-7710 payment redeems, as signed, whatever its spelling: the manager and the delegator
 * in lowercase, and the leaf delegation's EIP-712 hash where the context decodes as the reference manager's encoding,
 * else the context's bytes in lowercase hex. A redemption's record key is its digest with the sale's H.
 */
export function delegationOf(p: X402Payment, a: Admitted): Record<string, string> {
  const r = isObject(p.payload.payload) ? p.payload.payload : {};
  const leaf = isObject(a.ref?.["presented"]) ? a.ref["presented"]["delegation"] : undefined;
  return {
    delegationManager: lower(r["delegationManager"]),
    delegator: lower(r["delegator"]),
    ...(typeof leaf === "string" ? { delegation: lower(leaf) } : { permissionContext: lower(r["permissionContext"]) }),
  };
}

/**
 * The record's key and keep for an admitted payment. EIP-3009: the network, the token, the authorization's `from` and
 * its nonce, kept to `validBefore`; the auth-capture escrow's ERC-3009 collector signs its nonce in the token's one
 * nonce space, so it is keyed alike. Permit2: the network, the owner and the permit's nonce in Permit2's one bitmap per
 * owner, kept to the deadline. Neither is the nonce alone, and for an agreement the nonce signed is the agreement's own
 * value, so one payer's agreement and payment under one H are two rows. A batch settlement's call and an ERC-7710
 * redemption hold no single-use value: each is keyed by a digest, for the settler's life. A batch call's is the digest
 * of its signed payload. A redemption's is the digest of the delegation it redeems as signed, whatever its spelling, and
 * of the sale: the manager and the delegator in lowercase, the leaf delegation's EIP-712 hash where the context decodes
 * as the reference manager's encoding (the hash commits to its caveats, its salt and, through its authority, the chain
 * above it; not to the signatures or the encoding's padding), else the context's bytes in lowercase hex, and the H the
 * payment echoes. So one sale through one delegation is one row, presented in any letter case or re-encoded, and each
 * other sale through a delegation that may be redeemed again (x402's ERC-7710 is one-time or multi-use, its caveats
 * the limit) is its own row, which the redemption's simulation refuses once the caveats are spent.
 * An escrow's capture, void or refund (`Admitted.later`) is its own row, never the row of the hold whose signed
 * authorization a payload the resource server stamps with a type still carries: the digest of the message its receiver
 * authorizer signs (`signedMessage`), every member it signs and nothing else, its signature excluded; the core also
 * takes that message as the row's body (`Instrumented.body`). The escrow's amounts only fall as a payment's lifecycle
 * goes on, so each such message occurs once in it, and one message spelt two ways, or signed again, is one row: never
 * sent twice at once. A batch settlement's later message is keyed by the digest of its signed payload; its claim and settle are not
 * recorded (`Instrumented.unrecorded`).
 */
export async function instrumentOf(network: Network, p: X402Payment, a: Admitted): Promise<Instrumented | Refused> {
  const nonce = CODEC[a.pairing].nonce;
  const ref = a.ref;
  const digestOf = async (signed: unknown): Promise<Instrumented | Refused> => {
    const d = await digestJson(signed as never);
    if (isRefusal(d)) return { refused: "invalid_payload" };
    const unrecorded = a.later === true && a.pairing === batchEvm.id && laterType(p.payload) !== "refund";
    return {
      pairing: a.pairing,
      instrument: { by: "digest", network, digest: d },
      nonce,
      keep: { until: "settler" },
      ...(a.later ? { later: true } : {}),
      ...(unrecorded ? { unrecorded: true } : {}),
    };
  };
  const digest = () => digestOf(p.payload.payload);
  if (escrowMessage(a)) {
    // The row's key and its body are the message the receiver authorizer signs, so that one message signed again (a
    // signer that does not sign deterministically) is one row and one body, and its signature is the class's to judge.
    const message = signedMessage(p);
    const keyed = await digestOf(message);
    return "refused" in keyed ? keyed : { ...keyed, resendable: true, body: message };
  }
  if (a.pairing === exactErc7710.id || a.pairing === exactErc7710Salt.id) return digestOf({ ...delegationOf(p, a), h: lower(a.ref?.["h"]) });
  if (ref === undefined) return digest();
  const presented = isObject(ref["presented"]) ? ref["presented"] : {};
  let instrument: Instrument;
  let keep: Keep;
  switch (a.pairing) {
    case exactEip3009.id:
      instrument = { by: "single-use", network, signer: lower(ref["payer"]), value: lower(presented["nonce"]), scope: lower(ref["asset"]) };
      keep = lapse(ref["validBefore"]);
      break;
    case exactPermit2.id:
    case uptoPermit2.id:
      instrument = { by: "single-use", network, signer: lower(ref["payer"]), value: permit2Nonce(presented["nonce"]), scope: PERMIT2.toLowerCase() };
      keep = lapse(ref["deadline"]);
      break;
    case authCaptureEip3009.id:
      instrument = { by: "single-use", network, signer: lower(ref["payer"]), value: lower(ref["signatureNonce"]), scope: lower(ref["asset"]) };
      keep = lapse(ref["expiry"]);
      break;
    case authCapturePermit2.id:
      instrument = { by: "single-use", network, signer: lower(ref["payer"]), value: permit2Nonce(ref["signatureNonce"]), scope: PERMIT2.toLowerCase() };
      keep = lapse(ref["expiry"]);
      break;
    default:
      return digest();
  }
  return { pairing: a.pairing, instrument, nonce, keep };
}

/**
 * A value as a signature binds it: text `BigInt` reads as an integer, as its decimal digits, since x402's class and
 * viem's encoder read a message's numbers with `BigInt` (so `" 400000"`, `"+400000"` and `"0x61a80"` are one amount);
 * other text in lowercase.
 */
function bound(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return BigInt(v).toString(10);
  } catch {
    return v.toLowerCase();
  }
}

/**
 * The signed authorization's own validity (`RecordNeeds.validity`) on an EVM chain, read at the node's latest block:
 * `open` where that block's time is within the bound the payer signed, as lcp's read places it: before EIP-3009's
 * `validBefore`, at or before a Permit2 `deadline`, and before an auth-capture authorization's `expiry` on EIP-3009 or
 * at or before it on Permit2, each a time the token or Permit2 holds to `block.timestamp`; and
 * the single-use value is unused in the state after that block (the token's `authorizationState(payer, nonce)`, or the
 * bit of Permit2's `nonceBitmap(payer, word)`), so that the chain would still take the authorization as signed; `passed`
 * where either shows it would not. A payment of another form, or one whose reference holds no such bound, is `passed`:
 * the core never sends it again. A node call that fails, or answers out of form, rejects.
 */
export async function authorizationValidity(reader: EvmReader, a: Admitted): Promise<"open" | "passed"> {
  const ref = a.ref;
  if (ref === undefined || a.later === true || reader.block === undefined) return "passed";
  const presented = isObject(ref["presented"]) ? ref["presented"] : {};
  const payer = String(ref["payer"]);
  let bound: unknown;
  // Whether the bound has passed at a block whose time equals it (EIP-3009's), or only after it (Permit2's).
  let inclusive = true;
  let used: (block: bigint) => Promise<boolean>;
  const word = (hex: string): string => hex.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const bitmap = async (nonce: unknown, block: bigint): Promise<boolean> => {
    const n = BigInt(String(nonce));
    const answer = await reader.call(PERMIT2 as Hex, `${NONCE_BITMAP_SELECTOR}${word(payer)}${word((n >> 8n).toString(16))}` as Hex, block);
    return ((BigInt(answer) >> (n & 0xffn)) & 1n) === 1n;
  };
  const state = async (token: unknown, nonce: unknown, block: bigint): Promise<boolean> =>
    BigInt(await reader.call(String(token) as Hex, `${AUTHORIZATION_STATE_SELECTOR}${word(payer)}${word(String(nonce))}` as Hex, block)) !== 0n;
  switch (a.pairing) {
    case exactEip3009.id:
      bound = ref["validBefore"];
      used = (b) => state(ref["asset"], presented["nonce"], b);
      break;
    case exactPermit2.id:
    case uptoPermit2.id:
      bound = ref["deadline"];
      inclusive = false;
      used = (b) => bitmap(presented["nonce"], b);
      break;
    case authCaptureEip3009.id:
      bound = ref["expiry"];
      used = (b) => state(ref["asset"], ref["signatureNonce"], b);
      break;
    case authCapturePermit2.id:
      bound = ref["expiry"];
      inclusive = false;
      used = (b) => bitmap(ref["signatureNonce"], b);
      break;
    default:
      return "passed";
  }
  if (bound === undefined) return "passed";
  const head = await reader.block("latest");
  const at = BigInt(String(bound));
  if (inclusive ? head.timestamp >= at : head.timestamp > at) return "passed";
  return (await used(head.number)) ? "passed" : "open";
}

/** Whether an admitted payment is an auth-capture escrow's later message: its capture, void or refund. */
export function escrowMessage(a: Admitted): boolean {
  return a.later === true && (a.pairing === authCaptureEip3009.id || a.pairing === authCapturePermit2.id);
}

/** The members of the commerce-payments escrow's `PaymentInfo`, in its order. */
const PAYMENT_INFO = [
  "operator",
  "payer",
  "receiver",
  "token",
  "maxAmount",
  "preApprovalExpiry",
  "authorizationExpiry",
  "refundExpiry",
  "minFeeBps",
  "maxFeeBps",
  "feeReceiver",
  "salt",
] as const;

/**
 * The EIP-712 domain's name and version under which x402's `AuthCaptureEvmScheme` of `@x402/evm` 2.31.0 has the receiver
 * authorizer sign a capture, void or refund (its `getOperatorEip712Domain`, whose `verifyingContract` is the
 * requirements' `captureAuthorizer` and whose `chainId` is the network's).
 */
const OPERATOR_DOMAIN = { name: "x402 Auth Capture Operator", version: "1" } as const;

/**
 * The message the receiver authorizer of an auth-capture lifecycle message signs, as x402's `AuthCaptureEvmScheme` of
 * `@x402/evm` 2.31.0 has it signed and verifies it, every member it signs, as `instrumentOf` keys the row and states
 * its body; the signatures are not in it. The typed-data domain: its name and version, the network's chain id, and the
 * requirements' `captureAuthorizer` as its verifying contract. The payment's hash (`paymentInfoHash`) as the members it
 * commits to: the chain id, the escrow of the requirements' deployment, and the twelve members of the escrow's
 * `PaymentInfo`. Its type; for a capture, its amount, its fee receiver and fee (`feeBps` or `feeAmount`, as the
 * deployment's version signs) and the capturable and refundable amounts it expects; for a refund, its amount, its token
 * collector (the deployment's `operatorRefundCollector`, which the class has signed and verifies) and the amounts it
 * expects. Each integer or address is the number it is, so one message spelt two ways is one. The void of the
 * payment's remainder a capture may carry is another message the receiver authorizer signs (`Void`, over the payment's
 * hash alone), which the escrow's event of the capture does not show: a capture with it and the same capture without
 * it are one message, one row and one body, and the void goes with whichever carries it.
 */
function signedMessage(p: X402Payment): Record<string, unknown> {
  const payload = p.payload.payload;
  const body = isObject(payload) ? payload : {};
  const extra = isObject(p.requirements.extra) ? p.requirements.extra : {};
  const info = isObject(body["paymentInfo"]) ? body["paymentInfo"] : {};
  const deployment = resolveAuthCaptureDeployment(typeof extra["authCaptureEscrow"] === "string" ? extra["authCaptureEscrow"] : undefined);
  const chainId = String(p.requirements.network).startsWith("eip155:") ? bound(String(p.requirements.network).slice("eip155:".length)) : null;
  const domain = { ...OPERATOR_DOMAIN, chainId, verifyingContract: bound(extra["captureAuthorizer"]) ?? null };
  // The members the escrow's `PaymentInfo` holds, and so its hash: a member the escrow does not take changes nothing.
  const paymentInfo = Object.fromEntries(PAYMENT_INFO.map((k) => [k, bound(info[k]) ?? null]));
  const payment = { chainId, escrow: deployment === undefined ? null : bound(deployment.escrow), paymentInfo };
  const type = body["type"];
  const member = (k: string) => bound(body[k]) ?? null;
  const expected = [member("expectedCapturableAmount"), member("expectedRefundableAmount")];
  if (type === "capture") {
    const fee = body["feeAmount"] !== undefined ? { feeAmount: member("feeAmount") } : { feeBps: member("feeBps") };
    return { domain, type, payment, amount: member("amount"), feeReceiver: member("feeReceiver"), ...fee, expected };
  }
  if (type === "refund") {
    const tokenCollector = deployment === undefined ? null : bound(deployment.operatorRefundCollector);
    return { domain, type, payment, amount: member("amount"), tokenCollector, expected };
  }
  return { domain, type, payment };
}

/**
 * lcp's read of an admitted payment, by the pairing's search, at the final mark `finalized`, as the act `payment`: the
 * value an agreement signs stands in H's place in its reference, so the search for it is the search for that value.
 * `at.search` resumes an earlier search. `at.transaction` is the transaction the settler's record holds for the
 * payment, which the reference names as the transaction a settler names: read beside the search, and on a level that
 * signs no H (`x402/exact/eip155/erc7710`) the only way the read finds the payment. A batch settlement's payment that
 * is no opening has no reference and no read of its own: `pending`, `search-incomplete`, live, with no range left, since
 * nothing is read that a later call reads on (the module reads a channel refund's own receipt before it,
 * `refundedAtFinalized`). Any act of the payer under H
 * that lcp's read takes for the act settles it, under whatever single-use value it spent (read-status rules 7 and 15):
 * an `exact` EIP-3009 payer's use of H on another token is that act, answered with `presented` `no`.
 */
export async function readOf(
  reader: EvmReader,
  a: Admitted,
  at: { readonly search?: unknown; readonly transaction?: string },
): Promise<ChainRead> {
  if (a.ref === undefined) return outcomeOf({ state: "pending", reason: "search-incomplete", rangeLeft: false, foreign: [] });
  const ref = at.transaction === undefined ? a.ref : { ...a.ref, transaction: at.transaction.toLowerCase() };
  const query =
    at.search === undefined
      ? { act: "payment" as const, finality: "finalized" as const }
      : { act: "payment" as const, finality: "finalized" as const, search: at.search };
  return outcomeOf(await CODEC[a.pairing].status(ref as never, reader, query));
}
