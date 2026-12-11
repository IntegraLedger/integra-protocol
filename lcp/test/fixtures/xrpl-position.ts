// The position at issue an XRPL option or challenge states (read-status rule 4), for the tests of the XRPL reads: the
// issue ledger the read searches from, that ledger included, written as the seller writes it before H is made, in an
// x402 option's `extra.legalContextPosition` or an MPP challenge's `opaque.legalContextPosition`, which each pairing's
// `reference` reads into the reference's `position`. And the agreement a channel at coverage `none` follows (rule 7), as
// the seller states it after the agreement, in `legalContextAgreement` beside it.
import { canonicalJson } from "../../src/core.js";
import { isRefusal } from "../../src/refusal.js";
import { withPosition as withChallengePosition, type MppChallenge } from "../../src/mpp.js";
import { withPosition, type IssuePosition, type PaymentRequirements } from "../../src/x402.js";
import { sealed } from "../../src/internal/search-position.js";
import type { XrplChannelRef, XrplCursor, XrplRef } from "../../src/xrpl.js";

/**
 * The `ledger_hash` the tests' options state for their issue ledger: 64 hex digits in upper case, as rippled writes a
 * ledger's hash. The tests' servers answer it for every ledger (`xrplReader`).
 */
export const ISSUE_HASH = "08EC35C2B63029E0BC3BF485EBE62D96D2DFDF3DE917EECAE95906E7F8DC3E97";

/** The position at issue at ledger `ledger`, as an XRPL reference carries it. */
export const issuedAt = (ledger: number) => ({ number: ledger, hash: ISSUE_HASH });

/** The position at issue an offer states: ledger `at`, with `ISSUE_HASH`, or the one given as the offer writes it. */
const wire = (at: number | IssuePosition): IssuePosition => (typeof at === "number" ? { number: String(at), hash: ISSUE_HASH } : at);

/** `option` as issued stating `at` as its position at issue, every other member kept. */
export function stating(option: PaymentRequirements, at: number | IssuePosition): PaymentRequirements {
  const written = withPosition(option, wire(at));
  if (isRefusal(written)) throw new Error(written.code);
  return written;
}

/** `challenge` stating `at` as its position at issue in its `opaque`, every other member kept. */
export function challengeStating<C extends MppChallenge>(challenge: C, at: number | IssuePosition): C {
  const written = withChallengePosition(challenge, wire(at));
  if (isRefusal(written)) throw new Error(written.code);
  return written as C;
}

/** The agreement an offer follows as it states it: the ledger `at` it settled by, with `ISSUE_HASH`, or the one given. */
const agreed = (at: number | object): object => (typeof at === "number" ? { position: { number: String(at), hash: ISSUE_HASH } } : at);

/** `option` stating the agreement its payment follows, every other member kept. */
export function following(option: PaymentRequirements, at: number | object): PaymentRequirements {
  return { ...option, extra: { ...option.extra, legalContextAgreement: agreed(at) } } as PaymentRequirements;
}

/** `challenge` stating in its `opaque` the agreement its session follows, every other member kept. */
export function challengeFollowing<C extends MppChallenge>(challenge: C, at: number | object): C {
  const members = JSON.parse(Buffer.from(challenge.opaque!, "base64url").toString("utf8")) as Record<string, string>;
  const opaque = canonicalJson({ ...members, legalContextAgreement: JSON.stringify(agreed(at)) }) as string;
  return { ...challenge, opaque: Buffer.from(opaque, "utf8").toString("base64url") };
}

/** A search position as the read of `ref` writes it: with its `check`, over what the read is for and the position's members. */
export function positionFor(ref: XrplRef | XrplChannelRef, at: Omit<XrplCursor, "check">): XrplCursor {
  const issued = [ref.payee, ref.position?.number, ref.position?.hash];
  return sealed(
    "channel" in ref ? ["channel", ref.network, ref.channel, ref.payer, ...issued, ref.agreement, ref.h?.toLowerCase()] : ["payment", ref.network, ref.transaction, ref.h, ...issued],
    at,
  );
}

/** An answer, its search position, if it has one, without its `check`, as a vector file writes it. */
export function unchecked<A>(answer: A): A {
  const a = answer as { search?: { check?: unknown } };
  if (a.search?.check === undefined) return answer;
  const { check: _check, ...search } = a.search;
  return { ...answer, search };
}
