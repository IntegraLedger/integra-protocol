/**
 * The agreement a payment at coverage `none` follows (read-status rule 7), as the offer states it in the member
 * `legalContextAgreement`: the agreement's own transaction on the payment's network, or, for an agreement on another
 * network, the final block of the payment's ledger when it settled, which is the seller's statement. The payment is
 * the sale's only where it comes after. This module holds the member's wire form and the form a pairing's reference
 * carries it in. Each protocol reads the member from the seller's own offer with its own `agreementOf`, refusing a
 * malformed one with its own code; none reads it from what the payer presents.
 */
import { base58 } from "@scure/base";
import { isAtIssue, issuePositionIn, namespaceOf, type AtIssue, type IssuePosition } from "./position.js";
import type { Place, UnreadableReason } from "./read.js";

/**
 * The member that states the agreement a payment at coverage `none` follows: in an x402 option's `extra`, and in an MPP
 * challenge's `opaque` as one JSON string.
 */
export const LEGAL_CONTEXT_AGREEMENT = "legalContextAgreement";

/**
 * The agreement as an offer states it, in one of two forms. `transaction`: the agreement's transaction on the payment's
 * own network, in the spelling the pairing's read names a transaction by, which the read looks up and checks.
 * `position`: the final block of the payment's ledger when the agreement settled on another network, its number and its
 * hash, which the seller states and whose hash the read checks.
 */
export type StatedAgreement = { readonly transaction: string } | { readonly position: IssuePosition };

/**
 * The agreement as a pairing's reference carries it: the transaction as the offer states it, or the position, its number
 * in the pairing's own spelling. Every pairing's `reference` takes it from the option the payment answers, as the
 * seller issued it, and from nowhere else; a reference with none is a read that shows no agreement.
 */
export type AgreedAt<N, H extends string = string> = { readonly transaction: string } | { readonly position: AtIssue<N, H> };

/**
 * What a read of the agreement gives: its place, the bound every transaction is placed against; `unshown`, where the
 * reference states none or the one it states is not shown, as one not found, not final, not carrying H or not the
 * payer's; or the reason the read established nothing, `position-mismatch` among them.
 */
export type Agreed<Position> = { readonly bound: Place<Position> } | { readonly unshown: true } | { readonly unreadable: UnreadableReason };

/** The agreement not shown. */
export const UNSHOWN: { readonly unshown: true } = Object.freeze({ unshown: true });

const HASH_0X = /^0x[0-9a-f]{64}$/;
const HASH_UPPER = /^[0-9A-F]{64}$/;
/**
 * A Hedera transaction id, as an x402 receipt gives it, `shard.realm.num@seconds.nanos`, or in the Mirror Node's form,
 * `shard.realm.num-seconds-nanos`, nanoseconds in nine digits.
 */
const HEDERA_ID = /^(?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18})(?:@(?:0|[1-9][0-9]{0,18})\.[0-9]{1,9}|-(?:0|[1-9][0-9]{0,18})-[0-9]{9})$/;
const TOKEN = /^[\x21-\x7e]{1,128}$/;

/** Whether `s` is the base58 of exactly 64 bytes, as Solana writes a transaction's signature. */
function isSignature(s: string): boolean {
  if (s.length < 64 || s.length > 88) return false;
  try {
    return base58.decode(s).length === 64;
  } catch {
    return false;
  }
}

/**
 * A transaction as each ledger a coverage-`none` read reads names it, by the namespace of the network's CAIP-2 id: on
 * EVM and Aptos `0x` and 64 hex digits in lower case, on the XRP Ledger 64 hex digits in upper case, on Hedera the
 * transaction id, as an x402 receipt or as the Mirror Node spells it, on Solana the first signature in base58; on any other, a token of 1 to 128
 * printable ASCII characters.
 */
function isTransaction(s: string, namespace: string): boolean {
  switch (namespace) {
    case "eip155":
    case "aptos":
      return HASH_0X.test(s);
    case "xrpl":
      return HASH_UPPER.test(s);
    case "hedera":
      return HEDERA_ID.test(s);
    case "solana":
      return isSignature(s);
    default:
      return TOKEN.test(s);
  }
}

/**
 * The agreement in `value`, held to the wire form and to the spelling of the ledger `namespace` names: an object with
 * exactly one member, `transaction`, a string in that ledger's spelling of a transaction (`isTransaction`), or
 * `position`, a position in its spelling (`issuePositionIn`); undefined for any other value.
 */
export function statedAgreementIn(value: unknown, namespace: string): StatedAgreement | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 1) return undefined;
  const { transaction, position } = value as { transaction?: unknown; position?: unknown };
  if (keys[0] === "transaction") {
    return typeof transaction === "string" && isTransaction(transaction, namespace) ? { transaction } : undefined;
  }
  if (keys[0] !== "position") return undefined;
  const at = issuePositionIn(position, namespace);
  return at === undefined ? undefined : { position: at };
}

/**
 * The one text of an agreement in an MPP challenge's `opaque`: what `JSON.stringify` writes of `{ transaction }`, or of
 * `{ position: { number, hash } }`, in that order.
 */
export function agreementText(a: StatedAgreement): string {
  return JSON.stringify("transaction" in a ? { transaction: a.transaction } : { position: { number: a.position.number, hash: a.position.hash } });
}

/** The agreement a pairing's reference carries, from the one its offer states; undefined where the offer states none. */
export function agreedAt<N, H extends string = string>(
  stated: StatedAgreement | undefined,
  toNumber: (n: string) => N,
): AgreedAt<N, H> | undefined {
  if (stated === undefined) return undefined;
  if ("transaction" in stated) return { transaction: stated.transaction };
  return { position: { number: toNumber(stated.position.number), hash: stated.position.hash as H } };
}

/** `agreedAt` for a pairing whose positions are bigints. */
export function bigintAgreedAt<H extends string = string>(stated: StatedAgreement | undefined): AgreedAt<bigint, H> | undefined {
  return agreedAt<bigint, H>(stated, BigInt);
}

/**
 * Whether `a` is an agreement as a pairing's `reference` writes it for `network`, a CAIP-2 id or its namespace: exactly
 * `transaction`, in that ledger's spelling, or exactly `position`, which `position` tests, a position of a pairing whose
 * positions are bigints by default (`isAtIssue`).
 */
export function isAgreedAt(a: unknown, network: string, position: (p: unknown) => boolean = (p) => isAtIssue(p, network)): boolean {
  if (typeof a !== "object" || a === null || Array.isArray(a) || Object.keys(a).length !== 1) return false;
  const { transaction, position: at } = a as { transaction?: unknown; position?: unknown };
  if (typeof transaction === "string") return isTransaction(transaction, namespaceOf(network));
  return at !== undefined && position(at);
}

/**
 * Whether `read`, a Hedera block's hash as a mirror or a relay answers it, is the block's that the option's `stated`
 * hash names; null where `read` is no such hash, `0x` and the hex of 48 bytes or of 32. The mirror writes the 48 bytes
 * of the block's SHA-384 digest, and a relay the first 32 of them, so the shorter is compared with the start of the
 * longer.
 */
export function sameBlockHash(read: unknown, stated: string): boolean | null {
  if (typeof read !== "string" || !/^0x(?:[0-9a-f]{64}|[0-9a-f]{96})$/i.test(read)) return null;
  const x = read.toLowerCase();
  return x.startsWith(stated) || stated.startsWith(x);
}
