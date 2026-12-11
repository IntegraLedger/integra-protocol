/**
 * The pieces the x402 pairings share: the option filter's type, the seller's placement over a filter (each x402
 * pairing's `advertise`), the step that holds a presented `accepted` to a filter (each x402 pairing's `bound`), the
 * legal context's extension key and schema, the bounds on a document's options and on a link, an option's match by
 * RFC 8785 form, and the other types and helpers each pairing's own module is built from.
 * `../x402.ts` re-exports `LEGAL_CONTEXT` and `LEGAL_CONTEXT_SCHEMA`. `X402Read`, what a pairing's `read` gives,
 * `X402Advertise`, its `advertise`, and `X402Payment`, the payment a pairing's own payload type fills in, are exported
 * by each entry point whose declarations name them; no entry point exports the other names.
 */
import {
  canonicalJson,
  fromLegalContext,
  isHashWithNonHttpsLink,
  isHttpsLink,
  toLegalContext,
  type AtrHash,
  type Json,
} from "./core.js";
import { deepFreeze, isObject, normalHash } from "../fields.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "../refusal.js";
import type { PaymentPayload, PaymentRequired, PaymentRequirements, X402Offer } from "../x402.js";
import { AGREEMENT_URL, agreementIn, agreementUrlFault } from "./agreement.js";
import { broadcastsWithin, type Broadcaster } from "./broadcaster.js";
import { MAX_LINK_LENGTH, MAX_OPTIONS } from "./bounds.js";
import { LEGAL_CONTEXT_AGREEMENT, statedAgreementIn, type StatedAgreement } from "./agreed.js";
import { issuePositionIn, LEGAL_CONTEXT_POSITION, namespaceOf, type IssuePosition } from "./position.js";

/** The key of the x402 extension that carries the ATR hash and link, in a document's or payment's `extensions`. */
export const LEGAL_CONTEXT = "legalContext";

/**
 * The JSON Schema `advertise` writes as the `schema` of the `legalContext` extension: an object whose `type` is
 * `"sha256"`, whose `value` is H as `0x` and 64 lowercase hex digits, and whose `legalContextUrl` is an `https` URL.
 */
export const LEGAL_CONTEXT_SCHEMA: Json = deepFreeze({
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object",
  properties: {
    type: { const: "sha256" },
    value: { type: "string", pattern: "^0x[0-9a-f]{64}$" },
    legalContextUrl: { type: "string", pattern: "^https://" },
  },
  required: ["type", "value", "legalContextUrl"],
});


/**
 * A pairing's option filter: `true` for an option the pairing serves, a refusal naming why an option of this pairing
 * cannot be served, and undefined for an option that is not this pairing's.
 */
export type OptionFilter = (option: PaymentRequirements) => true | Refusal | undefined;

/**
 * True when an option's `maxTimeoutSeconds` is a positive safe integer: the one rule every x402 pairing's option filter
 * holds the member to. A pairing's own upper bound, where it has one, applies beside it.
 */
export function isTimeoutSeconds(maxTimeoutSeconds: unknown): maxTimeoutSeconds is number {
  return Number.isSafeInteger(maxTimeoutSeconds) && (maxTimeoutSeconds as number) > 0;
}

const AMOUNT = /^[1-9][0-9]*$/;

/**
 * True when an option's `amount` is the canonical decimal string of a positive integer: digits only, the first not `0`,
 * so no sign, point, exponent, space or leading zero. The one rule every x402 pairing's option filter holds the member
 * to; a pairing's own width bound applies beside it. The batch-settlement EVM and Solana filters, and the TON one, also take `"0"`, and
 * the XRPL filter takes an issued currency's `value` in the canonical decimal form of a positive STAmount value (no
 * sign, exponent or leading zero, a fraction that ends in a digit other than 0, at most 16 significant digits, at least
 * 10^-81, and digits below 2^63 with the point removed), as those schemes define the member.
 */
export function isAmount(amount: unknown): amount is string {
  return typeof amount === "string" && AMOUNT.test(amount);
}

/** An x402 v2 payment whose `payload` is the pairing's own. */
export type X402Payment<P> = Omit<PaymentPayload, "payload"> & { payload: P };

/**
 * A pairing's `advertise`: the document with the legal context placed, and the agreement URL when one is given. A
 * document, or an option in its `accepts`, that carries a `refused` member is `x402/option-malformed`.
 */
export type X402Advertise = (
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
) => PaymentRequired | Refusal;

/** What a pairing's `read` returns: the hash, the link, the agreement URL when the document carries one, the offer. */
export interface X402Read {
  h: AtrHash;
  link: string;
  agreement?: string;
  offer: X402Offer;
}

/** The members of an x402 pairing's family descriptor that the x402 surface fixes. */
export interface X402Forms {
  readonly doc: PaymentRequired;
  readonly offered: X402Read;
  readonly placedIn: PaymentRequired;
  readonly offer: PaymentRequirements;
  readonly rest: [agreementUrl?: string];
  readonly advertised: PaymentRequired;
  readonly option: PaymentRequirements;
}

/**
 * The seller's placement over a pairing's filter: a copy of `doc` whose `extensions.legalContext` carries the hash, the link and, when
 * given, the agreement URL after the link. The legal context is one per document, so each pairing placing the same
 * values into it leaves it as it is. Other extensions are kept and `accepts` is untouched. It refuses a `doc`, or an
 * option in its `accepts`, that carries a `refused` member, as `x402/option-malformed`, before any other check, since
 * the copy keeps every option; an `offer` outside `doc.accepts` or refused by the filter; an `offer` whose position at
 * issue, or the agreement it follows, is malformed, as `x402/issue-position-malformed` (`positionOf`) and
 * `x402/agreement-malformed` (`agreementOf`), an `offer` stating one being placed with it as it states it; a link or an agreement URL
 * that is not an `https` link, as `x402/link-not-https` (LCP §8.1), and an `https` one over 2048 characters, as
 * `x402/legal-context-malformed`; and a legal context already present with other values.
 */
export function advertiseFor(filter: OptionFilter): X402Advertise {
  return (doc, h, link, offer, agreementUrl) => {
    if (carriesRefusedMember(doc)) return refusal("x402/option-malformed");
    if (!isObject(doc) || doc.x402Version !== 2) return refusal("x402/not-v2");
    if (!Array.isArray(doc.accepts) || doc.accepts.length > MAX_OPTIONS) return refusal("x402/option-malformed");
    if (!isOffered(doc.accepts, offer)) return refusal("x402/option-not-in-document");
    const f = isObject(offer) ? filter(offer) : undefined;
    if (f === undefined) return refusal("x402/option-not-this-pairing");
    if (f !== true) return f;
    const stated = statedFault(offer);
    if (stated !== undefined) return stated;
    if (!isHttpsLink(link)) return refusal("x402/link-not-https");
    if (link.length > MAX_LINK_LENGTH) return refusal("x402/legal-context-malformed");
    const agreementFaulted = agreementUrlFault(agreementUrl);
    if (agreementFaulted?.fault === "link-not-https") return refusal("x402/link-not-https");
    if (agreementFaulted !== undefined) return refusal("x402/legal-context-malformed");
    if (normalHash(h) === null) return refusal("x402/legal-context-malformed");
    const lc = toLegalContext(h, link).legalContext;
    const info = agreementUrl === undefined ? lc : { ...lc, [AGREEMENT_URL]: agreementUrl };
    const extensions: unknown = doc.extensions;
    if (extensions !== undefined && !isObject(extensions)) return refusal("x402/legal-context-malformed");
    const present = extensions?.[LEGAL_CONTEXT];
    if (present !== undefined && !sameJson(isObject(present) ? present["info"] : undefined, info)) {
      return refusal("x402/legal-context-conflict");
    }
    return {
      ...doc,
      extensions: { ...(extensions ?? {}), [LEGAL_CONTEXT]: { info, schema: LEGAL_CONTEXT_SCHEMA } } as NonNullable<
        PaymentRequired["extensions"]
      >,
    };
  };
}

/**
 * The position at issue an x402 option states (read-status rule 4): `extra.legalContextPosition`, an object of exactly
 * `number`, the block's position in the pairing's own spelling as a decimal string with no sign and no leading zero,
 * and `hash`, that block's hash as the ledger the option's `network` names writes it (`issuePositionIn`). Undefined where
 * the option states none, `extra` absent or not an object among them. `x402/issue-position-malformed` where the member is
 * present and is not such an object, or where the option is not an object or names no network. Every x402 pairing's
 * `reference` reads the position from the option it is given, the seller's, through this one function, and never from
 * the payment's `accepted`; its `advertise`, `read`, `build`, `bound` and `reference` refuse an option whose member is
 * malformed with this code, and `read` passes over it.
 */
export function positionOf(option: unknown): IssuePosition | undefined | Refusal {
  if (!isObject(option)) return refusal("x402/issue-position-malformed");
  const extra = option["extra"];
  if (!isObject(extra) || !Object.hasOwn(extra, LEGAL_CONTEXT_POSITION)) return undefined;
  const network = option["network"];
  if (typeof network !== "string") return refusal("x402/issue-position-malformed");
  return issuePositionIn(extra[LEGAL_CONTEXT_POSITION], namespaceOf(network)) ?? refusal("x402/issue-position-malformed");
}

/**
 * A copy of an x402 option that states `position` as its position at issue, in `extra.legalContextPosition`, every
 * other member kept: the seller writes it before `tie`, so that the option the ATR's binding slot holds states it.
 * `x402/issue-position-malformed` where `position` is not one in the spelling of the option's network (`positionOf`), or the
 * option is not an object.
 */
export function withPosition(option: PaymentRequirements, position: IssuePosition): PaymentRequirements | Refusal {
  if (!isObject(option) || (option.extra !== undefined && !isObject(option.extra))) return refusal("x402/issue-position-malformed");
  const written = withExtra(option, LEGAL_CONTEXT_POSITION, { number: position?.number, hash: position?.hash } as Json);
  const read = isObject(position) && Object.keys(position).length === 2 ? positionOf(written) : refusal("x402/issue-position-malformed");
  return read === undefined || isRefusal(read) ? refusal("x402/issue-position-malformed") : written;
}

/**
 * The agreement an x402 option's payment follows, where the option states one (read-status rule 7):
 * `extra.legalContextAgreement`, an object of exactly `transaction`, the agreement's transaction on the option's own
 * network in the spelling its reads name one by, or exactly `position`, the final block of that network's ledger when
 * an agreement on another network settled, `{ number, hash }` as the position at issue is written (`statedAgreementIn`).
 * Undefined where the option states none, `extra` absent or not an object among them. `x402/agreement-malformed` where
 * the member is present and is neither, or where the option is not an object or names no network. The `reference` of
 * every x402 pairing at coverage `none` that has a read takes the agreement from the option it is given, the seller's,
 * through this one function, and never from the payment's `accepted`; a pairing at coverage `full` reads none. Every
 * x402 pairing's `advertise`, `build` and `bound` refuse an option whose member is malformed with this code, and `read`
 * passes over it.
 */
export function agreementOf(option: unknown): StatedAgreement | undefined | Refusal {
  if (!isObject(option)) return refusal("x402/agreement-malformed");
  const extra = option["extra"];
  if (!isObject(extra) || !Object.hasOwn(extra, LEGAL_CONTEXT_AGREEMENT)) return undefined;
  const network = option["network"];
  if (typeof network !== "string") return refusal("x402/agreement-malformed");
  return statedAgreementIn(extra[LEGAL_CONTEXT_AGREEMENT], namespaceOf(network)) ?? refusal("x402/agreement-malformed");
}

/**
 * A copy of an x402 option that states `agreement` as the one its payment follows, in `extra.legalContextAgreement`,
 * every other member kept. The seller writes it once the agreement is recorded, after H, so the option the ATR's
 * binding slot holds does not state it (`withoutAgreement`), and it reproduces the option exactly on the paid request:
 * one H states one agreement. `x402/agreement-malformed` where `agreement` is not one in the spelling of the option's
 * network (`agreementOf`), or the option is not an object.
 */
export function withAgreement(option: PaymentRequirements, agreement: StatedAgreement): PaymentRequirements | Refusal {
  if (!isObject(option) || (option.extra !== undefined && !isObject(option.extra))) return refusal("x402/agreement-malformed");
  const network: unknown = option.network;
  const stated = typeof network === "string" ? statedAgreementIn(agreement, namespaceOf(network)) : undefined;
  return stated === undefined ? refusal("x402/agreement-malformed") : withExtra(option, LEGAL_CONTEXT_AGREEMENT, stated as unknown as Json);
}

/**
 * An option as the ATR's binding slot holds it: without `extra.legalContextAgreement`, which the seller writes after the
 * agreement, and so after H; `extra` itself removed where that leaves it empty. An option that states none, or a value
 * that is not an object, comes back as it is.
 */
export function withoutAgreement(option: PaymentRequirements): PaymentRequirements {
  return withoutExtra(option, LEGAL_CONTEXT_AGREEMENT);
}

/** The refusal of an option whose position at issue, or whose agreement, is malformed; undefined where neither is. */
function statedFault(option: unknown): Refusal | undefined {
  const position = positionOf(option);
  if (isRefusal(position)) return position;
  const agreement = agreementOf(option);
  return isRefusal(agreement) ? agreement : undefined;
}

/**
 * True when an x402 document, or an option in its `accepts`, carries a `refused` member. The options are read only
 * when `accepts` holds at most 32 of them; a longer `accepts` is refused by the bound check that follows.
 */
export function carriesRefusedMember(doc: unknown): boolean {
  if (!isObject(doc)) return false;
  if (carriesRefused(doc)) return true;
  const accepts = doc["accepts"];
  if (!Array.isArray(accepts) || accepts.length > MAX_OPTIONS) return false;
  return accepts.some((o) => isObject(o) && carriesRefused(o));
}

/**
 * The filter for the options `pairs` accepts: those that `payable` also accepts (every one, without it) are served,
 * and the rest are refused with the refusal `payable` gives, `x402/option-malformed` where it gives `false`.
 */
export function filterOf(
  pairs: (option: PaymentRequirements) => boolean,
  payable: (option: PaymentRequirements) => boolean | Refusal = () => true,
): OptionFilter {
  return (o) => {
    if (!pairs(o)) return undefined;
    const pays = payable(o);
    return pays === false ? refusal("x402/option-malformed") : pays;
  };
}

/**
 * The buyer's reading over a pairing's filter: the hash, the link, the agreement URL when `extensions.legalContext` carries one, and
 * the options the filter serves, in document order. A link or agreement URL of at most 2048 characters that parses as
 * an absolute URL with a scheme other than `https` is `x402/link-not-https`; any other value that is not a link, or two
 * spellings that disagree, is `x402/legal-context-malformed`. An option whose position at issue, or agreement, is malformed
 * (`positionOf`, `agreementOf`) is passed over, as an option the filter refuses is. A document in which the filter serves no option is
 * `x402/no-payable-option`. Every pairing's filter reads its options without the rail's optional peer, so a document
 * gets the same answer with the peer or without it.
 */
export function readFor(filter: OptionFilter): (doc: unknown) => X402Read | Refusal {
  return (doc) => {
    if (!isObject(doc) || doc["x402Version"] !== 2) return refusal("x402/not-v2");
    const accepts = doc["accepts"];
    if (!Array.isArray(accepts) || accepts.length > MAX_OPTIONS) return refusal("x402/option-malformed");
    const extensions = doc["extensions"];
    const lc = legalContextOf(extensions);
    if (isRefusal(lc)) return lc;
    const present = isObject(extensions) ? extensions[LEGAL_CONTEXT] : undefined;
    const agreement = agreementIn(isObject(present) ? present["info"] : undefined);
    if (typeof agreement === "object" && agreement.fault === "link-not-https") return refusal("x402/link-not-https");
    if (typeof agreement === "object") return refusal("x402/legal-context-malformed");
    const options: PaymentRequirements[] = [];
    for (const o of accepts as PaymentRequirements[]) {
      if (isObject(o) && filter(o) === true && statedFault(o) === undefined) options.push(o);
    }
    if (options.length === 0) return refusal("x402/no-payable-option");
    const offer = { required: doc as PaymentRequired, options };
    return agreement === undefined ? { h: lc.h, link: lc.link, offer } : { h: lc.h, link: lc.link, agreement, offer };
  };
}

/** The hash and link in a document's `extensions.legalContext`, or the refusal that names what is wrong. */
export function legalContextOf(extensions: unknown): { h: AtrHash; link: string } | Refusal {
  const lc = isObject(extensions) ? extensions[LEGAL_CONTEXT] : undefined;
  if (lc === undefined) return refusal("x402/no-legal-context");
  const info = isObject(lc) ? lc["info"] : undefined;
  const decoded = fromLegalContext({ legalContext: info });
  if (decoded === null) {
    return isHashWithNonHttpsLink(info) ? refusal("x402/link-not-https") : refusal("x402/legal-context-malformed");
  }
  if (decoded.url.length > MAX_LINK_LENGTH) return refusal("x402/legal-context-malformed");
  return { h: decoded.h, link: decoded.url };
}

/**
 * The checks `build` makes on the buyer's choice before anything pairing-specific: the document is x402 v2 with at
 * most 32 options, the chosen option is one it offers, the filter serves it, and its position at issue and the agreement
 * it follows, where it states one, are well formed (`positionOf`, else `x402/issue-position-malformed`; `agreementOf`,
 * else `x402/agreement-malformed`). Every x402 `build` that reads H checks
 * it before these, then the form of each choice member the caller passes that needs neither the document nor the
 * rail's peer: those are the caller's own arguments, so a malformed one gets one code whatever the document holds.
 * Checks that compare a member with the option come after these.
 */
export function chosen(required: unknown, accepted: unknown, filter: OptionFilter): true | Refusal {
  if (!isObject(required) || required["x402Version"] !== 2) return refusal("x402/not-v2");
  const accepts = required["accepts"];
  if (!Array.isArray(accepts) || accepts.length > MAX_OPTIONS) return refusal("x402/option-malformed");
  if (!isOffered(accepts as PaymentRequirements[], accepted as PaymentRequirements)) {
    return refusal("x402/option-not-in-document");
  }
  const f = isObject(accepted) ? filter(accepted as PaymentRequirements) : undefined;
  if (f === undefined) return refusal("x402/option-not-this-pairing");
  if (f !== true) return f;
  return statedFault(accepted) ?? true;
}

/**
 * A presented payment's `accepted`, held to the option filter the pairing's `read` applies. Every x402 pairing's
 * `bound` takes the presented `accepted` through this one step, passing that filter, so it binds no payment whose
 * option its own `read` would not offer: an option the filter serves comes back, one it refuses gives the filter's
 * refusal, one whose position at issue is malformed `x402/issue-position-malformed` (`positionOf`), one whose agreement is
 * malformed `x402/agreement-malformed` (`agreementOf`), and one that is not the
 * pairing's `x402/option-not-this-pairing`, as `advertise` and `build` answer for the same option. An `accepted` that is
 * not an object is `x402/payload-malformed`.
 */
export function acceptedBy(accepted: unknown, filter: OptionFilter): PaymentRequirements | Refusal {
  if (!isObject(accepted)) return refusal("x402/payload-malformed");
  const f = filter(accepted as PaymentRequirements);
  if (f === undefined) return refusal("x402/option-not-this-pairing");
  if (f !== true) return f;
  return statedFault(accepted) ?? (accepted as PaymentRequirements);
}

/**
 * The refusals an x402 pairing's `bound` gives a payment outside its shape gate, where they are not x402's own: one that
 * is not an x402 v2 object (`envelope`, else `x402/not-v2`); one that carries a `refused` member, where `bound` reads
 * that before `accepted` (`refused`); and one whose `payload` is not an object (`payload`, else
 * `x402/payload-malformed`, or `null` where `bound` reads no payload).
 */
export interface X402ShapeRefusals {
  readonly envelope?: () => Refusal;
  readonly refused?: () => Refusal;
  readonly payload?: (() => Refusal) | null;
}

/**
 * The shape gate an x402 pairing's `bound` applies before anything else: the payment is an x402 v2 object, its
 * `accepted` an object and its `payload` an object, each refused as `refusals` names. Which option `accepted` is, and
 * what the payload carries, are not read here.
 */
export function x402Shape(presented: unknown, refusals: X402ShapeRefusals = {}): true | Refusal {
  if (!isObject(presented) || presented["x402Version"] !== 2) {
    return refusals.envelope === undefined ? refusal("x402/not-v2") : refusals.envelope();
  }
  if (refusals.refused !== undefined && carriesRefused(presented)) return refusals.refused();
  if (!isObject(presented["accepted"])) return refusal("x402/payload-malformed");
  if (refusals.payload === null || isObject(presented["payload"])) return true;
  return refusals.payload === undefined ? refusal("x402/payload-malformed") : refusals.payload();
}

/**
 * The `broadcaster` of an x402 pairing whose every payment takes one path: `answer` for a payment within `x402Shape`'s
 * gate, and the refusal `bound` gives any other.
 */
export function x402Broadcaster(
  answer: Broadcaster,
  refusals?: X402ShapeRefusals,
): (presented: unknown) => Promise<Broadcaster | Refusal> {
  return broadcastsWithin((presented) => x402Shape(presented, refusals), answer);
}

/** A presented payment's `accepted`, held to the filter by `acceptedBy`, its `payload` object and its `extensions`. */
export function presentedWith(
  presented: unknown,
  filter: OptionFilter,
): { accepted: PaymentRequirements; payload: Record<string, unknown>; extensions: unknown } | Refusal {
  if (!isObject(presented) || presented["x402Version"] !== 2) return refusal("x402/not-v2");
  const accepted = acceptedBy(presented["accepted"], filter);
  if (isRefusal(accepted)) return accepted;
  const payload = presented["payload"];
  if (!isObject(payload)) return refusal("x402/payload-malformed");
  return { accepted, payload, extensions: presented["extensions"] };
}

/** The index of the first of `accepts` that is `offer`, by identity or by equal RFC 8785 form, or -1. */
export function offeredAt(accepts: readonly PaymentRequirements[], offer: PaymentRequirements): number {
  return accepts.findIndex((a) => a === offer || sameJson(a, offer));
}

/** The document with option `at` replaced. */
export function withOption(doc: PaymentRequired, at: number, option: PaymentRequirements): PaymentRequired {
  const accepts = doc.accepts.slice();
  accepts[at] = option;
  return { ...doc, accepts };
}

/** A copy of an option with `extra[key] = value`. */
export function withExtra(option: PaymentRequirements, key: string, value: Json): PaymentRequirements {
  return { ...option, extra: { ...(option.extra ?? {}), [key]: value } };
}

/** A copy of an option with `extra[key]` removed; `extra` itself is removed when that leaves it empty. */
export function withoutExtra(option: PaymentRequirements, key: string): PaymentRequirements {
  if (!isObject(option) || !isObject(option.extra) || !(key in option.extra)) return option;
  const { [key]: _, ...rest } = option.extra;
  const { extra: __, ...base } = option;
  return Object.keys(rest).length === 0 ? base : { ...base, extra: rest };
}

/** The payment for the chosen option: the challenge's `resource` and `extensions` unchanged, omitted when absent. */
export function paymentWith<P>(required: PaymentRequired, accepted: PaymentRequirements, payload: P): X402Payment<P> {
  return {
    x402Version: 2,
    ...(required.resource !== undefined ? { resource: required.resource } : {}),
    accepted,
    payload,
    ...(required.extensions !== undefined ? { extensions: required.extensions } : {}),
  };
}

/** True when `offer` is one of `accepts`, by identity or by equal RFC 8785 form. */
export function isOffered(accepts: readonly PaymentRequirements[], offer: PaymentRequirements): boolean {
  return accepts.some((a) => a === offer || sameJson(a, offer));
}

export function sameJson(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return false;
  const x = canonicalJson(a);
  const y = canonicalJson(b);
  return typeof x === "string" && x === y;
}
