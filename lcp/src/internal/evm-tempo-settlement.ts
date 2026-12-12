/**
 * `x402/exact/eip155/tempo-settlement`: x402's `exact` scheme settled by Tempo's facilitator
 * (x402-exact-eip155-tempo-settlement.md). The payer signs an EIP-3009 `TransferWithAuthorization` to Tempo's deposit
 * address, and Tempo pays the seller on Tempo, at the option's `extra.tempoSettlement`. The payer's nonce is `nonce-v1`'s
 * digest over the chain, that address and a salt, and the salt is H. The read of the payment is the EIP-3009 read with
 * that nonce. The read of the payout, a call of its own, is `tempo-payout.ts`'s.
 */
import type { AtrHash } from "./core.js";
import { addressWord, bytes32Word, concat, keccakHex, uintWord, type Hex } from "../evm-abi.js";
import { chainIdOf, checksumRefusal, deepFreeze, isAddress, isObject, normalHash, sameJson, uint256Of } from "../fields.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "../refusal.js";
import { tie, type Eip3009Authorization, type LcpPattern, type PaymentPayload, type PaymentRequirements, type X402Choice } from "../x402.js";
import { MAX_SIGNATURE_BYTES } from "./bounds.js";
import { EIP155_X402 } from "./data/eip155-x402.js";
import {
  eip3009Recover,
  eip3009TypedData,
  evmPosition,
  signableAddress,
  type Eip155,
  type Eip3009TypedData,
  type EvmQuery,
  type EvmReader,
  type EvmStatus,
} from "./evm.js";
import { eip3009Spec } from "./evm-eip3009.js";
import { same, statusOf } from "./evm-x402.js";
import { isEip3009Ref, type Eip3009Ref } from "./evm-x402-reads.js";
import { x402Payee } from "./payee.js";
import type { Entry } from "./registry.js";
import { tempoPayout, type TempoPayout } from "./tempo-payout.js";
import type { Act } from "./read.js";
import {
  acceptedBy,
  advertiseFor,
  chosen,
  isAmount,
  isTimeoutSeconds,
  legalContextOf,
  paymentWith,
  positionOf,
  readFor,
  x402Broadcaster,
  type OptionFilter,
  type X402Forms,
  withoutAgreement,
} from "./x402.js";

const ID = "x402/exact/eip155/tempo-settlement" as const;

/** The value of the option's `extra.tempoSettlementBinding` by which it asks the payer for the `nonce-v1` nonce. */
const BINDING = "nonce-v1";

/** The string `nonce-v1` writes first in the nonce's preimage. */
const TAG = "tempo:x402:settlement:v1";

/** Seconds before the signing time at which the authorization becomes valid, as mppx's client signs it. */
const VALID_BEFORE_SIGNING = 600;

/** The shortest signature `complete` takes: `r ‖ s ‖ v`. */
const MIN_SIGNED_BYTES = 65;

/** A payment of `x402/exact/eip155/tempo-settlement`: the EIP-3009 payload, and the salt its nonce is made with, H. */
export type TempoSettlementPayment = PaymentPayload & {
  payload: { signature: Hex; authorization: Eip3009Authorization; tempoSettlementSalt: string };
};

/** What `exactTempoSettlement.build` gives: the typed data the payer signs, and the step that wraps the signature. */
export interface TempoSettlementUnsigned {
  typedData: Eip3009TypedData;
  complete(signature: Hex): TempoSettlementPayment | Refusal;
}

/**
 * The reference the read takes: the EIP-3009 read's, with `h` the salt, and the option's `extra.tempoSettlement`. The
 * nonce the read finds the payment by is the one these two and the network make (`tempoSettlementNonce`).
 */
export interface TempoSettlementRef extends Eip3009Ref {
  /** The seller's address on Tempo, the option's `extra.tempoSettlement`, lowercase. */
  readonly tempoSettlement: Hex;
}


/**
 * The nonce `nonce-v1` gives a payment on `network` for the seller's address on Tempo and the salt, which is H:
 * `keccak256(abi.encode("tempo:x402:settlement:v1", chainId, tempoSettlement, h))`, the four encoded as `string`,
 * `uint256`, `address` and `bytes32`, as Tempo's facilitator and mppx 0.22.10 (`dist/x402/internal/TempoSettlement.js`)
 * compute it. The payer signs it as the EIP-3009 nonce, so a holder of the ATR recomputes it from H and the option and
 * finds the payment by it. A network that is not `eip155:<chain id>` is `evm/network-malformed`; an address whose
 * letters mix cases and are not its EIP-55 checksum is `eip155/address-checksum`; any other address or H that is not
 * one is `evm/field-malformed`.
 */
export function tempoSettlementNonce(network: string, tempoSettlement: Hex, h: AtrHash): AtrHash | Refusal {
  const chainId = chainIdOf(network);
  if (chainId === undefined) return refusal("evm/network-malformed");
  const salt = normalHash(h);
  if (!isAddress(tempoSettlement)) return checksumRefusal(tempoSettlement) ?? refusal("evm/field-malformed");
  if (salt === null) return refusal("evm/field-malformed");
  return nonceOf(chainId, tempoSettlement, salt);
}

function nonceOf(chainId: number, tempoSettlement: Hex, salt: AtrHash): AtrHash {
  // abi.encode of (string, uint256, address, bytes32): the string's offset, the three words, then its length and bytes.
  const tag = new TextEncoder().encode(TAG);
  const padded = new Uint8Array(32);
  padded.set(tag);
  return keccakHex(
    concat([uintWord(128n), uintWord(BigInt(chainId)), addressWord(tempoSettlement), bytes32Word(salt), uintWord(BigInt(tag.length)), padded]),
  ) as AtrHash;
}

/**
 * The `exact` option on an `eip155` network whose `extra` holds `tempoSettlement` or `tempoSettlementBinding`: one that
 * names a settlement on Tempo, paid to Tempo's deposit address, which every seller shares.
 */
export function namesTempoSettlement(option: PaymentRequirements): boolean {
  return memberOf(option, "tempoSettlement") || memberOf(option, "tempoSettlementBinding");
}

/**
 * Whether an option asks for Tempo's settlement binding: an `exact` option on an `eip155` network whose `extra` holds
 * `tempoSettlementBinding`. It asks the payer for a nonce that `x402/exact/eip155/eip3009` and
 * `x402/exact/eip155/permit2` do not make, and is this pairing's alone.
 */
export function asksTempoBinding(option: PaymentRequirements): boolean {
  return memberOf(option, "tempoSettlementBinding");
}

function memberOf(option: PaymentRequirements, key: string): boolean {
  if (!isObject(option) || option.scheme !== "exact" || chainIdOf(option.network) === undefined) return false;
  const extra: unknown = option.extra;
  return isObject(extra) && extra[key] !== undefined;
}

/**
 * The option filter: `true` for an option that asks for Tempo's settlement binding (`asksTempoBinding`) where this
 * pairing can pay it, undefined for any other option. Of those, it refuses a non-empty `extra.splits`
 * (`x402/splits-not-carried`), and as `x402/option-malformed` one whose `extra.tempoSettlementBinding` is not
 * `nonce-v1`, the one binding this pairing signs; whose `extra.tempoSettlement`, `asset` or `payTo` is not an address,
 * one whose letters mix cases and are not its EIP-55 checksum `eip155/address-checksum`, the first in that order;
 * that is not paid by EIP-3009 under the asset's own domain; or whose `amount` or `maxTimeoutSeconds` the payment cannot
 * carry.
 */
const filter: OptionFilter = (o) => {
  if (!asksTempoBinding(o)) return undefined;
  const extra = o.extra as Record<string, unknown>;
  const splits = extra["splits"];
  if (splits !== undefined && !(Array.isArray(splits) && splits.length === 0)) return refusal("x402/splits-not-carried");
  const method = extra["assetTransferMethod"];
  const flow = extra["paymentFlow"];
  const verifying = extra["verifyingContract"];
  const payable =
    extra["tempoSettlementBinding"] === BINDING &&
    isAddress(extra["tempoSettlement"]) &&
    isAddress(o.asset) &&
    isAddress(o.payTo) &&
    (method === undefined || method === "eip3009") &&
    (flow === undefined || flow === "authorization" || flow === "upfront") &&
    isNonEmpty(extra["name"]) &&
    isNonEmpty(extra["version"]) &&
    // Circle's batched payment signs under the Gateway Wallet's domain, not the token's.
    extra["name"] !== "GatewayWalletBatched" &&
    (verifying === undefined || (isAddress(verifying) && verifying.toLowerCase() === o.asset.toLowerCase())) &&
    isAmount(o.amount) &&
    uint256Of(o.amount) !== undefined &&
    isTimeoutSeconds(o.maxTimeoutSeconds);
  if (payable) return true;
  if (extra["tempoSettlementBinding"] !== BINDING) return refusal("x402/option-malformed");
  return checksumRefusal(extra["tempoSettlement"], o.asset, o.payTo, ...(verifying === undefined ? [] : [verifying])) ?? refusal("x402/option-malformed");
};

/** Whether the `x402/exact/eip155/tempo-settlement` filter serves an option. */
export function isTempoSettlement(option: PaymentRequirements): boolean {
  return filter(option) === true;
}

function isNonEmpty(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

/** `0x` and an even number of hex digits, from `min` bytes to `MAX_SIGNATURE_BYTES`. */
function isSignature(s: unknown, min: number): s is Hex {
  if (typeof s !== "string" || s.length % 2 !== 0 || !/^0x[0-9a-fA-F]*$/.test(s)) return false;
  const bytes = (s.length - 2) / 2;
  return bytes >= min && bytes <= MAX_SIGNATURE_BYTES;
}

/**
 * The `TransferWithAuthorization` the payer signs for the chosen option, as mppx 0.22.10's client signs it with H for
 * its salt (`dist/x402/client/Exact.js`): the nonce `tempoSettlementNonce` gives for H and the option's
 * `extra.tempoSettlement`, `validAfter` 600 seconds before `now`, and `validBefore` `now` plus the option's
 * `maxTimeoutSeconds`. H is checked first, then the act: the pairing's payment is no agreement, and the act `agreement`
 * is `x402/nonce-not-agreement`. Then the choice's `from` and `now` (at least 600), then its document and option. The
 * authorization's `from` and `to`, and the typed data's addresses, are written as `signableAddress` gives
 * them. `complete` writes H beside the signature as `tempoSettlementSalt`, from which the facilitator remakes the nonce.
 */
async function build(choice: X402Choice, h: AtrHash, act?: Act): Promise<TempoSettlementUnsigned | Refusal> {
  const salt = normalHash(h);
  if (salt === null) return refusal("x402/payload-malformed");
  if (act === "agreement") return refusal("x402/nonce-not-agreement");
  if (!isObject(choice)) return refusal("x402/not-v2");
  const { required, accepted, from, now } = choice;
  if (!isAddress(from) || !Number.isSafeInteger(now) || now < VALID_BEFORE_SIGNING) return checksumRefusal(from) ?? refusal("x402/option-malformed");
  const wrong = chosen(required, accepted, filter);
  if (wrong !== true) return wrong;

  const extra = accepted.extra as { name: string; version: string; tempoSettlement: Hex };
  const nonce = nonceOf(chainIdOf(accepted.network)!, extra.tempoSettlement, salt);
  const validAfter = BigInt(now - VALID_BEFORE_SIGNING);
  const validBefore = BigInt(now) + BigInt(accepted.maxTimeoutSeconds);
  const typedData = eip3009TypedData({
    network: accepted.network as Eip155,
    asset: accepted.asset as Hex,
    name: extra.name,
    version: extra.version,
    from,
    to: accepted.payTo as Hex,
    value: accepted.amount,
    validAfter,
    validBefore,
    nonce,
  });
  if (isRefusal(typedData)) return typedData;
  const authorization: Eip3009Authorization = {
    from: signableAddress(from),
    to: signableAddress(accepted.payTo as Hex),
    value: accepted.amount,
    validAfter: validAfter.toString(),
    validBefore: validBefore.toString(),
    nonce,
  };
  return {
    typedData,
    complete(signature: Hex): TempoSettlementPayment | Refusal {
      if (!isSignature(signature, MIN_SIGNED_BYTES)) return refusal("x402/signature-malformed");
      return paymentWith(required, accepted, { signature, authorization: { ...authorization }, tempoSettlementSalt: salt });
    },
  };
}

/** The payment's shape as this pairing requires it, or the refusal that names what is wrong. */
function paymentOf(presented: unknown): TempoSettlementPayment | Refusal {
  if (!isObject(presented) || presented["x402Version"] !== 2) return refusal("x402/not-v2");
  if (carriesRefused(presented)) return refusal("x402/payload-malformed");
  const accepted = acceptedBy(presented["accepted"], filter);
  if (isRefusal(accepted)) return accepted;
  const payload = presented["payload"];
  if (!isObject(payload)) return refusal("x402/payload-malformed");
  const a = payload["authorization"];
  if (!isObject(a)) return refusal("x402/payload-malformed");
  for (const k of ["from", "to", "value", "validAfter", "validBefore", "nonce"]) {
    if (typeof a[k] !== "string") return refusal("x402/payload-malformed");
  }
  if (!isSignature(payload["signature"], 1)) return refusal("x402/signature-malformed");
  return presented as TempoSettlementPayment;
}

/**
 * H inside what the payer signed: the payment's `tempoSettlementSalt`, lowercase, where the signed nonce is the one it
 * makes with the option's network and `extra.tempoSettlement`. A salt that is not 32 bytes in hex, or none, is
 * `x402/salt-malformed`; a nonce the salt does not make is `x402/nonce-not-payment`. Where the payment echoes an
 * `extensions.legalContext` that decodes, its H must be the salt, else `x402/signed-not-bound`: a stock client draws its
 * own salt, which carries no H. Given the act `agreement`, a payment of this pairing is never one: `x402/nonce-not-agreement`.
 * The signature is not verified here; the token contract verifies it when it executes the transfer. `bound` reads the
 * payment the seller holds, and nothing it checks binds what another holder of the payment sends to Tempo.
 */
async function bound(presented: unknown, given?: { readonly act: Act; readonly h: AtrHash }): Promise<AtrHash | Refusal> {
  const p = paymentOf(presented);
  if (isRefusal(p)) return p;
  if (isObject(given) && given.act === "agreement") return refusal("x402/nonce-not-agreement");
  const salt = normalHash(p.payload.tempoSettlementSalt);
  if (salt === null) return refusal("x402/salt-malformed");
  if (normalHash(p.payload.authorization.nonce) !== nonceOf(chainIdOf(p.accepted.network)!, settlementOf(p.accepted), salt)) {
    return refusal("x402/nonce-not-payment");
  }
  const echoed = legalContextOf(p.extensions);
  if (!isRefusal(echoed) && normalHash(echoed.h) !== salt) return refusal("x402/signed-not-bound");
  return salt;
}

/** The seller's address on Tempo that an option the filter serves names. */
function settlementOf(option: PaymentRequirements): Hex {
  return option.extra!["tempoSettlement"] as Hex;
}

/**
 * The read keys of a presented payment: the network, the token, the payer (the authorization's `from`), `validBefore`,
 * H, the seller's address on Tempo, and the members of the payment presented, which `status` compares with what landed:
 * the token, `from`, `to`, `value` and `nonce`, lowercase, the value in decimal; and, from `option`, the issued option
 * the payment answers, its payee, Tempo's deposit address, and the position at issue it states. A refusal of the payment
 * comes first, then the option's payee's, then a presented `accepted` that is not `option` by RFC 8785 form
 * (`x402/accepted-not-option`), one whose `extra.tempoSettlement` or position the buyer changed among them, then a
 * malformed position (`x402/issue-position-malformed`). Tempo's facilitator does not compare the two, so the seller's
 * side holds the payment to its own option by this refusal. Given the act `agreement`, `x402/nonce-not-agreement`.
 */
async function reference(
  presented: unknown,
  option: PaymentRequirements,
  given?: { readonly act: Act; readonly h: AtrHash },
): Promise<TempoSettlementRef | Refusal> {
  const h = await bound(presented, given);
  if (isRefusal(h)) return h;
  const { accepted, payload } = presented as TempoSettlementPayment;
  const a = payload.authorization;
  const validBefore = uint256Of(a.validBefore);
  const value = uint256Of(a.value);
  if (!isAddress(a.from) || !isAddress(a.to) || value === undefined || validBefore === undefined) {
    return checksumRefusal(a.from, a.to) ?? refusal("x402/payload-malformed");
  }
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(accepted, option)) return refusal("x402/accepted-not-option");
  const position = evmPosition(positionOf(option));
  if (isRefusal(position)) return position;
  const asset = accepted.asset.toLowerCase() as Hex;
  return {
    network: accepted.network as Eip155,
    asset,
    payer: a.from.toLowerCase() as Hex,
    validBefore: validBefore.toString(),
    h,
    tempoSettlement: settlementOf(accepted).toLowerCase() as Hex,
    presented: {
      token: asset,
      from: a.from.toLowerCase(),
      to: a.to.toLowerCase(),
      value: value.toString(),
      nonce: normalHash(a.nonce)!,
    },
    payee,
    ...position,
  };
}

/** The account whose signature authorises the pull: the authorization's `from`, lowercase. */
async function authorizer(presented: unknown): Promise<Hex | Refusal> {
  const h = await bound(presented);
  if (isRefusal(h)) return h;
  const from = (presented as TempoSettlementPayment).payload.authorization.from;
  return isAddress(from) ? (from.toLowerCase() as Hex) : (checksumRefusal(from) ?? refusal("x402/payload-malformed"));
}

function isRef(r: unknown): r is TempoSettlementRef {
  return isObject(r) && isEip3009Ref(r) && normalHash(r.h) !== null && isAddress((r as { tempoSettlement?: unknown }).tempoSettlement);
}

/**
 * The read of the payment: `x402/exact/eip155/eip3009`'s, with the nonce the reference's H, network and address on
 * Tempo make in the place H has there. That nonce names the seller and H, so a use of any other, another seller's
 * payment to the same deposit address among them, is never met.
 */
const paymentRead = statusOf(
  eip3009Spec<TempoSettlementRef>({
    coverage: "full",
    agreementValue: false,
    check: isRef,
    nonce: (ref) => nonceOf(chainIdOf(ref.network)!, ref.tempoSettlement, normalHash(ref.h)!),
    token: (ref) => ref.asset,
    payer: (ref) => ref.payer,
    validBefore: (ref) => BigInt(ref.validBefore),
  }),
);

const UNPARSEABLE: EvmStatus = Object.freeze({ state: "unreadable", reason: "unparseable", foreign: [] });

/**
 * `status` of `x402/exact/eip155/tempo-settlement`: the read of the buyer's payment on the option's network, as
 * `x402/exact/eip155/eip3009` reads one. It reads nothing on Tempo, and its `settled` says that the payment reached
 * Tempo's deposit address, never that Tempo paid this seller. The pairing has no act `agreement`: asked about one, it
 * answers `unreadable`, `unparseable`, with nothing read.
 */
async function status(ref: TempoSettlementRef & { transaction?: Hex }, reader: EvmReader, query: EvmQuery<unknown>): Promise<EvmStatus> {
  if (isObject(query) && query["act"] === "agreement") return UNPARSEABLE;
  return paymentRead(ref, reader, query);
}

/**
 * The read of the payout Tempo's facilitator makes for the payment `answer` names, a call of its own, so that the
 * payment's answer never waits on Tempo: `answer` is what `status` answered for `ref` through `reader`, the payment's
 * network's reader, and `query` the payout the facilitator's settle response names, with a reader of Tempo
 * (`TempoPayoutQuery`). It reads only where the answer names a payment to the option's payee, `settled` or `pending`,
 * `below-mark`, and else answers `no-payment`, with nothing read; and it states what it observed, which changes no
 * answer of `status` (`tempoPayout`). It never rejects: a reader that throws is `unreadable`, `transport`.
 */
async function payout(ref: TempoSettlementRef, answer: EvmStatus, reader: EvmReader, query: unknown): Promise<TempoPayout> {
  try {
    if (!isRef(ref) || typeof answer !== "object" || answer === null) return { state: "unreadable", reason: "unparseable" };
    const names = answer.state === "settled" || (answer.state === "pending" && answer.reason === "below-mark");
    // `below-mark` can name a transaction that is no payment, as the payer's cancellation: a payment moved to the payee.
    const paid = names && answer.moved?.some((m) => same(m.to, ref.payee)) === true && answer.position !== undefined && answer.transaction !== undefined;
    if (!paid) return { state: "no-payment" };
    return await tempoPayout({ to: ref.tempoSettlement, transaction: answer.transaction as Hex, block: answer.position! }, reader, query);
  } catch {
    return { state: "unreadable", reason: "transport" };
  }
}

/**
 * The option as the ATR's binding slot holds it: the pairing carries no hash inside the option, and the agreement its
 * payment follows, which the seller writes after H, is left out (`withoutAgreement`). One that carries a `refused`
 * member is refused.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return withoutAgreement(option);
}

const pattern: LcpPattern = deepFreeze({
  pattern: "id-reuse",
  profile: ID,
  onChain: true,
  zeroPartyRecoverable: false,
  forwardIndexable: false,
});

/**
 * `x402/exact/eip155/tempo-settlement`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's
 * facilitator, Tempo's, submits the `transferWithAuthorization` the payer signed, and names its transaction; `status`
 * reads it. `payout`, a call of its own, reads on Tempo the payout the settle response names for the payment `status`
 * found. `recover` gives the nonce the transaction used, the value it carries in H's place, which a holder of the
 * ATR compares with `tempoSettlementNonce` of its own H and the option's network and `extra.tempoSettlement`, since a
 * digest is not read back to H.
 */
export const exactTempoSettlement = Object.freeze({
  id: ID,
  data: EIP155_X402[ID],
  pattern,
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseFor(filter),
  read: readFor(filter),
  build,
  bound,
  broadcaster: x402Broadcaster("payee", { refused: () => refusal("x402/payload-malformed") }),
  reference,
  authorizer,
  status,
  payout,
  recover: eip3009Recover,
}) satisfies Entry<
  typeof ID,
  TempoSettlementPayment,
  TempoSettlementRef,
  EvmReader,
  X402Forms & {
    choice: X402Choice;
    unsigned: TempoSettlementUnsigned;
    landed: { transaction?: Hex };
    network: Eip155;
    query: EvmQuery<unknown>;
    answer: EvmStatus;
  }
>;
