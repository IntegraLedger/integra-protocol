/**
 * `mpp/charge/card`, `mpp/charge/stripe` and `mpp/subscription/stripe`: the ATR hash in the MPP challenge the seller's
 * server binds, and in the method's reference field (the card request's `externalId`, or the Stripe
 * `methodDetails.metadata.legal_context` that settlement copies into the PaymentIntent). Nothing the buyer's card or
 * Stripe token signs carries the hash, so `build` and `bound` refuse `mpp/no-signed-place`. The subscription is a
 * channel: one ATR covers every billing period, and its key is the Stripe subscription the activation receipt names.
 */
import { toLcpString, type AtrHash, type Json } from "./core.js";
import { normalHash } from "./fields.js";
import {
  credentialOf,
  credentialShape,
  decodeObject,
  deepFreeze,
  echoedFor,
  isObject,
  offeredFor,
  placeCarrier,
  read,
  tie,
  withoutCarrier,
  type MppChallenge,
  type MppChoice,
  type MppCredential,
  type MppPairingId,
  type MppForms,
  withoutAgreement,
} from "./mpp-challenge.js";
import { stripeMetadataValid } from "./mpp-method-checks.js";
import { broadcastsWithin } from "./internal/broadcaster.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import type { LcpPattern } from "./x402.js";
import { CARD } from "./internal/data/card.js";
import type { Act } from "./internal/read.js";
import type { Entry, NoRead } from "./internal/registry.js";

/** The Stripe metadata key the seller places H under: at most 40 characters, no square brackets. */
export const LEGAL_CONTEXT_METADATA_KEY = "legal_context";

type ConfirmOnly = "mpp/charge/card" | "mpp/charge/stripe" | "mpp/subscription/stripe";

/** The card and Stripe charges' record; `mpp/subscription/stripe` names its own profile. */
const pattern: LcpPattern = deepFreeze({
  pattern: "opaque-challenge",
  profile: "mpp/charge",
  onChain: false,
  zeroPartyRecoverable: false,
  forwardIndexable: false,
});

/**
 * MPP's `place`, once the offer names `pairing` (`offeredFor`, else its refusal or `mpp/not-this-pairing`), with the
 * agreement URL when given, then the carrier set to H's LCP string. An issued carrier holding another value is
 * `mpp/carrier-occupied`. On Stripe, metadata that could not take one more key within Stripe's bounds is
 * `mpp/metadata-malformed`.
 */
function advertiseAs(pairing: ConfirmOnly) {
  return (
    doc: readonly MppChallenge[],
    h: AtrHash,
    link: string,
    offer: MppChallenge,
    position: number | null,
    act?: Act,
    agreementUrl?: string,
  ): MppChallenge[] | Refusal => {
    if (normalHash(h) === null) return refusal("mpp/challenge-malformed");
    const offered = offeredFor(offer, pairing);
    if (isRefusal(offered)) return offered;
    if (offer.method === "stripe") {
      const request = typeof offer.request === "string" ? decodeObject(offer.request) : undefined;
      const details = request?.["methodDetails"];
      const metadata = isObject(details) ? details["metadata"] : undefined;
      const missing = isObject(metadata) && Object.hasOwn(metadata, LEGAL_CONTEXT_METADATA_KEY) ? 0 : 1;
      const ok = stripeMetadataValid(metadata, missing);
      if (ok !== true) return ok;
    }
    const value = toLcpString(h);
    return placeCarrier(
      doc,
      h,
      link,
      offer,
      position,
      act,
      (issued: Json | undefined) => (issued === undefined || issued === value ? value : refusal("mpp/carrier-occupied")),
      agreementUrl,
    );
  };
}

/**
 * The challenge as issued: its request without the carrier, the card request's `externalId` or the Stripe
 * `methodDetails.metadata.legal_context`, with a `metadata` object that removal empties removed too; and without the
 * agreement its payment follows, which the seller writes after H (`withoutAgreement`). A challenge that carries a
 * `refused` member is `mpp/challenge-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: MppChallenge): MppChallenge | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("mpp/challenge-malformed");
  return withoutCarrier(withoutAgreement(option));
}

/** Nothing the buyer signs has a place for H. */
async function build(_choice: MppChoice, _h: AtrHash): Promise<Refusal> {
  return refusal("mpp/no-signed-place");
}

/** The echoed challenge is checked as this pairing's; nothing the buyer signed carries H. */
function boundAs(pairing: ConfirmOnly) {
  return async (input: unknown): Promise<AtrHash | Refusal> => {
    const credential = credentialOf(input);
    if (isRefusal(credential)) return credential;
    const e = echoedFor(credential, pairing as MppPairingId);
    if (isRefusal(e)) return e;
    return refusal("mpp/no-signed-place");
  };
}

function pairingOf<Id extends ConfirmOnly>(id: Id) {
  return Object.freeze({
    id,
    data: CARD[id],
    pattern,
    claims: false as boolean,
    unplaced,
    tie,
    advertise: advertiseAs(id),
    read,
    build,
    bound: boundAs(id),
    broadcaster: broadcastsWithin(credentialShape, "payee"),
  });
}

/**
 * `mpp/charge/card`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller submits the card payment the
 * payer's credential authorizes to its processor; nothing here reads it.
 */
export const chargeCard = pairingOf("mpp/charge/card") satisfies Entry<
  "mpp/charge/card",
  MppCredential,
  never,
  never,
  MppForms & NoRead & { choice: MppChoice; unsigned: never }
>;
/**
 * `mpp/charge/stripe`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's server creates the Stripe
 * payment with the payer's shared payment token; nothing here reads it.
 */
export const chargeStripe = pairingOf("mpp/charge/stripe") satisfies Entry<
  "mpp/charge/stripe",
  MppCredential,
  never,
  never,
  MppForms & NoRead & { choice: MppChoice; unsigned: never }
>;
/**
 * The Stripe subscription's activation receipt: the `Payment-Receipt` payload the seller's server answered the opening
 * with, decoded from its base64url JSON (or the MCP transport's receipt object as given). `channel.ref` takes it with
 * the opening.
 */
export interface StripeSubscriptionReceipt {
  method: "stripe";
  /** The Stripe invoice whose payment activated the subscription. */
  reference: string;
  status: "success";
  /** The seller's own identifier for the subscription. */
  subscriptionId: string;
  /** The Stripe subscription ID. */
  stripeSubscription: string;
  timestamp: string;
  externalId?: string;
}

/** The network name every Stripe subscription channel key carries. */
const SUBSCRIPTION_CHANNEL_NETWORK = "stripe";
/** A Stripe ID: 1 to 255 visible ASCII characters. */
const STRIPE_ID = /^[\x21-\x7e]{1,255}$/;

/**
 * The channel's key from the activation receipt: `{network: "stripe", channel: stripeSubscription}`. The presented
 * credential is not read. No receipt is `mpp/receipt-missing`; one that is not a successful Stripe receipt with a
 * Stripe subscription ID is `mpp/receipt-malformed`.
 */
async function subscriptionRef(
  _presented: unknown,
  receipt?: StripeSubscriptionReceipt,
): Promise<{ network: string; channel: string } | Refusal> {
  if (receipt === undefined) return refusal("mpp/receipt-missing");
  if (!isObject(receipt) || receipt.method !== "stripe" || receipt.status !== "success") {
    return refusal("mpp/receipt-malformed");
  }
  const id: unknown = receipt.stripeSubscription;
  if (typeof id !== "string" || !STRIPE_ID.test(id)) return refusal("mpp/receipt-malformed");
  return { network: SUBSCRIPTION_CHANNEL_NETWORK, channel: id };
}

/** Renewal invoices are Stripe's own off-session charges: none carries the hash. */
async function subscriptionBoundWithin(_presented: unknown): Promise<AtrHash | Refusal> {
  return refusal("mpp/not-bound-within");
}

/**
 * `mpp/subscription/stripe`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's server creates the
 * Stripe subscription with the payer's shared payment token and reports its activation; nothing here reads it.
 */
export const subscriptionStripe = Object.freeze({
  ...pairingOf("mpp/subscription/stripe"),
  pattern: deepFreeze({ ...pattern, profile: "mpp/subscription/stripe" }) as LcpPattern,
  channel: Object.freeze({
    /** Every payment the seller reports on this pairing is the activation, which opens the subscription. */
    kind: (_presented: unknown): "open" => "open",
    ref: subscriptionRef,
    boundWithin: subscriptionBoundWithin,
    /** The subscription request carries no expiry: the draft refuses `subscriptionExpires`. */
    until: (_presented: unknown): number | undefined => undefined,
  }),
}) satisfies Entry<
  "mpp/subscription/stripe",
  MppCredential,
  never,
  never,
  MppForms & NoRead & { choice: MppChoice; unsigned: never }
>;
