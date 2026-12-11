// The read kit's form: what a pairing gives the read kit so that the cases common to every pairing's read
// (vectors/read-status.json) run through its own reader.
import type { PairingId } from "../../src/index.js";
import type { Act, Facts, Presented, Seen, StatusAnswer, StatusQuery } from "../../src/internal/read.js";

/** A mark of the cases: their order is the vector file's `marks`. */
export type CaseMark = "included" | "safe" | "final";

/** A transaction of a case: it states `presented` only in the cases about the comparison. */
export type CaseSeen = Omit<Seen<number, CaseMark>, "presented"> & { readonly presented?: Presented };

/**
 * An item a case's search could not decode: its transaction, and where the case's ledger holds it, where it gives one,
 * so that a pairing's form places it there; it holds no search position.
 */
export interface CaseUndecoded {
  readonly transaction: string;
  readonly at?: number;
}

/** What a case's read observed, its transactions and the items it could not decode as the case states them. */
export type CaseFacts = Omit<Facts<number, CaseMark, number>, "seen" | "undecoded"> & {
  readonly seen: readonly CaseSeen[];
  readonly undecoded?: readonly CaseUndecoded[];
};

/** One case of read-status.json. */
export interface ReadCase {
  readonly case: string;
  readonly rules: string;
  readonly coverage: "full" | "none";
  readonly facts: CaseFacts;
  /**
   * The position at issue the case's reference states, where it gives one: a pairing's form writes it into the reference
   * its `status` reads, as the option the payment answers states it, and `decide` takes it as `after`.
   */
  readonly position?: number;
  /**
   * At coverage `none`, the agreement the case's reference states, where it states one: a pairing's form writes it into
   * the reference its `status` reads, and makes it on the pairing's ledger.
   */
  readonly agreement?: CaseAgreement;
  readonly query: Omit<StatusQuery<never, number, CaseMark, number>, "act">;
  readonly expect: { readonly payment: CaseAnswer; readonly agreement: CaseAnswer };
}

/**
 * An agreement a case states: with `transaction`, the agreement's own, or the one the case's read met where it names
 * that one, at `at` where the ledger holds it, with its index there where the case gives one; without, the position `at` it settled by. `mark`, where it lies below the final one;
 * `carries`, `false` where the transaction carries no H; `signer`, `other` where an account that is not the payer
 * signed it; `hash`, `other` where the ledger's block at `at` has another hash than the reference states.
 */
export interface CaseAgreement {
  readonly transaction?: string;
  readonly at?: number;
  readonly index?: number;
  readonly mark?: CaseMark;
  readonly carries?: false;
  readonly signer?: "other";
  readonly hash?: "other";
}

/** The agreement's place as a case's read shows it, or the facts it gives where it does not. */
export function agreedFacts(c: ReadCase): Partial<Facts<number, CaseMark, number>> {
  const a = c.agreement;
  if (a === undefined || a.at === undefined || (a.mark !== undefined && a.mark !== "final") || a.carries === false || a.signer === "other") return {};
  if (a.hash === "other") return { unreadable: "position-mismatch" };
  return { bound: a.transaction === undefined ? { position: a.at } : { position: a.at, index: a.index ?? null, transaction: a.transaction } };
}

/** An answer in the cases' terms: their transaction names, integer positions and marks. */
export type CaseAnswer = StatusAnswer<number, CaseMark, number>;

/**
 * A case made on a pairing's ledger for one act: the call of its `status`, with the answer put back in the cases' terms;
 * and `searched`, false where the pairing's read makes no search in this case, as a read that searches only before a
 * `failed` makes none where the value reads live, so that its answer carries no position its search reached.
 */
export interface Arranged {
  readonly run: () => Promise<CaseAnswer>;
  readonly searched?: false;
}

/** A pairing's share of the read kit. */
export interface ReadKitForm {
  /** The pairing whose `status` the cases run through, or `decide`, the machinery every pairing's `status` answers with. */
  readonly subject: PairingId | "decide";
  /** The case made for the act on this ledger, or the statement of why it cannot arise there. */
  readonly arrange: (c: ReadCase, act: Act) => Arranged | { readonly inapplicable: string };
  /**
   * True where the pairing's read gives, on a `pending` answer of a search read whole, the position it reached, from
   * which the next call reads on (read-status rule 19): such an answer then carries a search position wherever the
   * case's search is read whole and the read makes its search (`Arranged.searched`), which a read whose position at
   * issue is above the final head the reader serves does not make.
   */
  readonly reached?: true;
  /**
   * True where the pairing's read holds the position given to the ledger by its hash, as its profile states
   * (read-status rule 4), so that the cases whose facts give the position under another hash than the block the reader
   * serves at its number (`start` `mismatch`) run through it. On a read that holds none that fact cannot arise, and the
   * harness leaves those cases out (read-status rule 28).
   */
  readonly ties?: true;
}

/**
 * A case the pairing's profile states cannot arise on its ledger: the case by its name in read-status.json, the acts
 * the statement covers (both where absent), and where the profile states it.
 */
export interface Inapplicable {
  readonly case: string;
  readonly acts?: readonly Act[];
  readonly stated: string;
}

/** A form with the cases its pairing's profile states cannot arise on its ledger, the only cases the form may skip. */
export interface DeclaredForm {
  readonly form: ReadKitForm;
  readonly inapplicable: readonly Inapplicable[];
}
