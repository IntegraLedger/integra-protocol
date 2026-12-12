/**
 * The `x402/upto/solana` pairing: the ATR hash placed as the option's `extra.memo` in LCP string form, written by the
 * payer as the one Memo instruction of the transaction that opens a one-request payment channel.
 *
 * The channel escrows the signed maximum. The hash is read back from that transaction, and settlement is read from the
 * opening.
 *
 * @module
 */
import { toLcpString, type AtrHash } from "./core.js";
import {
  buildChannelMessage,
  channelInstruction,
  channelPda,
  decodeSvmTx,
  isKey,
  isPayerInput,
  isSolanaNetwork,
  isU64,
  staticNonce,
  versionNotAdmitted,
  svmCarrier,
  svmOptionFilter,
  svmSigning,
  builtVersion,
  X402_V1,
  wireOf,
  TOKEN,
  TOKEN_2022,
  type UptoSvmPaymentPayload,
  type SolanaNetwork,
} from "./internal/svm.js";
import {
  svmChannelStatus,
  svmRecover,
  svmReference,
  type SvmQuery,
  type SvmReader,
  type SvmRef,
  type SvmStatus,
  x402SvmReference,
} from "./internal/svm-read.js";
import { isObject, normalHash } from "./fields.js";
import {
  acceptedBy,
  advertiseFor,
  chosen,
  filterOf,
  isAmount,
  isTimeoutSeconds,
  offeredAt,
  paymentWith,
  readFor,
  withExtra,
  withOption,
  withoutExtra,
  x402Broadcaster,
  type X402Read,
  type X402Forms,
  withoutAgreement,
} from "./internal/x402.js";
import { toBase64 } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import type { SvmUnsigned } from "./x402-exact-solana.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { SOLANA } from "./internal/data/solana.js";
import { x402Payee } from "./internal/payee.js";
import type { Entry } from "./internal/registry.js";
export type { Broadcaster } from "./internal/broadcaster.js";
export type { UptoSvmPaymentPayload } from "./internal/svm.js";
export type { X402Read } from "./internal/x402.js";

const ID = "x402/upto/solana" as const;
const MAX_MEMO = 256;
const U64_LIMIT = 1n << 64n;
const U64_DECIMAL = /^[0-9]{1,20}$/;

export interface UptoSvmPayload {
  from: string;
  maxAmount: string;
  expiresAt: number;
  validAfter: number;
  nonce: string;
  openSlot: number;
  channelId: string;
  deposit: string;
  authorizedSigner: string;
  /** Base64 of the partially signed `open` transaction. */
  openTransaction: string;
}

export interface UptoSvmChoice {
  required: PaymentRequired;
  accepted: PaymentRequirements;
  payer: string;
  nonce: bigint;
  openSlot: bigint;
  now: number;
  tokenProgram: string;
  recentBlockhash: string;
  computeUnitLimit?: number;
  computeUnitPrice?: bigint;
}

/**
 * True for an option of this pairing: `upto` on a Solana network, with `asset`, `payTo`, `extra.feePayer` and
 * `extra.receiverAuthorizer` each the base58 of a 32-byte key, a positive safe-integer `extra.withdrawDelay`, the token
 * program or Token-2022 as `extra.tokenProgram`, an `extra.memo`, when present, of at most 256 UTF-8 bytes, and an
 * `extra.paymentFlow`, when present, of `escrow`.
 */
function isThis(option: PaymentRequirements): boolean {
  if (!isObject(option) || option.scheme !== "upto" || !isSolanaNetwork(option.network)) return false;
  if (!isKey(option.asset) || !isKey(option.payTo)) return false;
  const extra: unknown = option.extra;
  if (!isObject(extra) || !isKey(extra["feePayer"]) || !isKey(extra["receiverAuthorizer"])) return false;
  const delay = extra["withdrawDelay"];
  if (!Number.isSafeInteger(delay) || (delay as number) <= 0) return false;
  if (extra["tokenProgram"] !== TOKEN && extra["tokenProgram"] !== TOKEN_2022) return false;
  const memo = extra["memo"];
  if (memo !== undefined && (typeof memo !== "string" || new TextEncoder().encode(memo).length > MAX_MEMO)) return false;
  const flow = extra["paymentFlow"];
  return flow === undefined || flow === "escrow";
}

/**
 * The pairing's option filter, which `advertise`, `read`, `build`, `bound` and `reference` apply: an option of this
 * pairing that `build` can pay (`payable`), else `x402/option-malformed`; then one that no Solana build honours
 * (`unbuiltOption`: an `extra.transactionVersions` that admits neither version, or an `extra.splits`) is refused.
 */
const filter = svmOptionFilter(filterOf(isThis, payable));

/** True when the amount is a positive u64 in decimal (`isAmount`) and the timeout a positive safe integer. */
function payable(o: PaymentRequirements): boolean {
  return (
    isAmount(o.amount) &&
    U64_DECIMAL.test(o.amount) &&
    BigInt(o.amount) < U64_LIMIT &&
    isTimeoutSeconds(o.maxTimeoutSeconds)
  );
}

/**
 * The option without `extra.memo`: the option as the seller issued it, before the carrier was placed, and without the
 * agreement its payment follows, which the seller writes after H (`withoutAgreement`). An option that carries a
 * `refused` member is `x402/option-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return withoutExtra(withoutAgreement(option), "memo");
}

/**
 * The challenge's `extensions.legalContext` set and the option's `extra.memo` set to the hash's LCP string. The option
 * must name its flow, `escrow`.
 */
function advertise(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  const placed = advertiseFor(filter)(doc, h, link, offer, agreementUrl);
  if (isRefusal(placed)) return placed;
  if (offer.extra?.["paymentFlow"] !== "escrow") return refusal("x402/flow-missing");
  const memo = toLcpString(h);
  const current = offer.extra["memo"];
  if (current !== undefined && current !== memo) return refusal("svm/carrier-occupied");
  return withOption(placed, offeredAt(placed.accepts, offer), withExtra(offer, "memo", memo));
}

function read(doc: PaymentRequired): X402Read | Refusal {
  return readFor(filter)(doc);
}

/**
 * The `open` message the payer signs: the channel escrows the option's amount, and its one memo is `extra.memo`. It is
 * version 1 where the option's `extra.transactionVersions` holds 1, as @x402/svm 2.31.0's upto client writes it, else
 * v0 (`builtVersion`). The payload carries `openSlot` as a JSON number, so an `openSlot` above 2^53 − 1 is
 * `svm/input-malformed`. H is checked first, then the form of the choice's payer, token program, blockhash and compute
 * budget (`isPayerInput`), nonce, `openSlot` and `now`, then its document and option, then the option's memo against H
 * and its token program against the choice's.
 */
async function build(c: UptoSvmChoice, h: AtrHash): Promise<SvmUnsigned<UptoSvmPaymentPayload> | Refusal> {
  if (normalHash(h) === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("x402/not-v2");
  if (
    !isPayerInput(c) ||
    !isU64(c.nonce) ||
    !isU64(c.openSlot) ||
    c.openSlot > BigInt(Number.MAX_SAFE_INTEGER) ||
    !Number.isSafeInteger(c.now) ||
    c.now < 0
  ) {
    return refusal("svm/input-malformed");
  }
  const ok = chosen(c.required, c.accepted, filter);
  if (ok !== true) return ok;
  const { accepted, required } = c;
  const extra = accepted.extra!;
  const version = builtVersion(extra);
  if (version === null) return refusal("x402/option-malformed");
  const memo = extra["memo"];
  if (memo !== toLcpString(h)) return refusal("svm/carrier-mismatch");
  if (c.tokenProgram !== extra["tokenProgram"]) return refusal("svm/input-malformed");
  const feePayer = extra["feePayer"] as string;
  const signer = extra["receiverAuthorizer"] as string;
  const channel = channelPda({ payer: c.payer, payee: feePayer, mint: accepted.asset, signer, salt: c.nonce, openSlot: c.openSlot });
  if (typeof channel !== "string") return channel;
  const amount = BigInt(accepted.amount);
  const message = await buildChannelMessage({
    feePayer,
    payer: c.payer,
    mint: accepted.asset,
    tokenProgram: c.tokenProgram,
    recentBlockhash: c.recentBlockhash,
    memo,
    computeUnitLimit: c.computeUnitLimit ?? 200_000,
    computeUnitPrice: c.computeUnitPrice ?? 1n,
    ...(version === 1 ? { v1: X402_V1 } : {}),
    instruction: {
      kind: "open",
      channel,
      signer,
      salt: c.nonce,
      deposit: amount,
      gracePeriod: extra["withdrawDelay"] as number,
      openSlot: c.openSlot,
      recipient: accepted.payTo,
    },
  });
  if (isRefusal(message)) return message;
  const validAfter = extra["validAfter"];
  const signing = svmSigning(message, c.payer);
  return {
    request: signing.request,
    complete(signature: Uint8Array): UptoSvmPaymentPayload | Refusal {
      const wire = signing.wire(signature);
      if (isRefusal(wire)) return wire;
      return paymentWith(required, accepted, {
        from: c.payer,
        maxAmount: accepted.amount,
        expiresAt: c.now + accepted.maxTimeoutSeconds,
        validAfter: Number.isSafeInteger(validAfter) ? (validAfter as number) : c.now,
        nonce: c.nonce.toString(),
        openSlot: Number(c.openSlot),
        channelId: channel,
        deposit: accepted.amount,
        authorizedSigner: signer,
        openTransaction: toBase64(wire),
      });
    },
  };
}

/** The payment's option and decoded opening, with its memo checked, or the refusal that names what is wrong. */
function openingOf(presented: unknown) {
  if (!isObject(presented) || presented["x402Version"] !== 2) return refusal("x402/not-v2");
  const accepted = acceptedBy(presented["accepted"], filter);
  if (isRefusal(accepted)) return accepted;
  const payload = presented["payload"];
  if (!isObject(payload)) return refusal("x402/payload-malformed");
  const wire = wireOf(payload["openTransaction"]);
  if (isRefusal(wire)) return wire;
  const tx = decodeSvmTx(wire);
  if (isRefusal(tx)) return tx;
  const fromTable = staticNonce(tx);
  if (fromTable !== null) return fromTable;
  const version = versionNotAdmitted(accepted.extra, tx, "x402");
  if (version !== null) return version;
  const carrier = svmCarrier(tx);
  if (isRefusal(carrier)) return carrier;
  if (carrier.memo !== accepted.extra?.["memo"]) return refusal("svm/carrier-mismatch");
  const ix = channelInstruction(tx);
  if (isRefusal(ix) || ix.kind !== "open") return refusal("x402/not-an-opening");
  return { accepted, tx, h: carrier.h };
}

/**
 * The hash in the one memo of the `open` transaction the payer signed, which must equal the option's `extra.memo`. No
 * signature is verified here; the chain verifies the payer's.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const p = openingOf(presented);
  return isRefusal(p) ? p : p.h;
}

/**
 * The `extra` members of an `upto` Solana option that may differ between the presented `accepted` and the option: the
 * three the stock server writes afresh for each request when it is given a node (`@x402/svm` 2.31.0's upto server
 * declares `dynamicExtraFields` `["recentBlockhash", "lastValidBlockHeight", "recentSlot"]`). Every other member, in
 * `extra` or outside it, is compared, `extra.memo` among them.
 */
const MAY_DIFFER: readonly string[] = Object.freeze(["recentBlockhash", "lastValidBlockHeight", "recentSlot"]);

/**
 * The opening's read keys: digest, fee payer, blockhash, and the transaction id once the fee payer has signed; the payee
 * of `option`, the option the payment answers (`x402Payee`); and the position at issue `option` states, read from it
 * (`x402SvmReference`). The presented `accepted` must be `option`, except for `extra.recentBlockhash`,
 * `extra.lastValidBlockHeight` and `extra.recentSlot`, else `x402/accepted-not-option`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<SvmRef | Refusal> {
  const p = openingOf(presented);
  if (isRefusal(p)) return p;
  return x402SvmReference(p.accepted, p.tx, p.h, option, MAY_DIFFER);
}

const pattern: LcpPattern = Object.freeze({
  pattern: "native-field",
  profile: ID,
  onChain: true,
  zeroPartyRecoverable: true,
  forwardIndexable: false,
});

/**
 * `x402/upto/solana`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator, the option's
 * `feePayer`, co-signs and sends the opening the payer signed, and settles the metered amount in a later transaction;
 * `status` reads the opening.
 */
export const uptoSvm = Object.freeze({
  id: ID,
  data: SOLANA[ID],
  pattern,
  claims: true as const,
  unplaced,
  tie,
  advertise,
  read,
  build,
  bound,
  broadcaster: x402Broadcaster("payee"),
  reference,
  status: svmChannelStatus,
  recover: svmRecover,
}) satisfies Entry<
  typeof ID,
  UptoSvmPaymentPayload,
  SvmRef,
  SvmReader,
  X402Forms & {
    choice: UptoSvmChoice;
    unsigned: SvmUnsigned<UptoSvmPaymentPayload>;
    landed: object;
    network: SolanaNetwork;
    query: SvmQuery;
    answer: SvmStatus;
  }
>;
