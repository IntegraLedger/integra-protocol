/**
 * The read of a landed payment or agreement, as the profile `read-status` states it: what `status` takes, what it
 * answers, and `decide`, which applies the profile's rules to what a pairing's read observed.
 */
import type { Coverage } from "./registry.js";

/** The act `status` is asked about. */
export type Act = "payment" | "agreement";

/** The reasons of a `pending` answer, in the order in which they are answered: the first that holds. */
export type PendingReason = "below-mark" | "instrument-live" | "search-incomplete" | "absence-unproven" | "not-found";
/** The reasons of a `failed` answer. */
export type FailedReason = "instrument-unused" | "instrument-consumed" | "transaction-failed" | "before-position";
/** The reasons of an `unreadable` answer. */
export type UnreadableReason = "history-gap" | "transport" | "unparseable" | "too-large" | "chain-mismatch";
/** Why a transaction that carries H is not the act asked about, in the order in which they are tried. */
export type ForeignReason = "payee-signed" | "other-signer" | "given" | "other-kind" | "other-account";

/**
 * One transfer or deposit an act made, as the read observed it, named by its transaction and its place in it, so that
 * two answers that name one transfer are told from two transfers.
 */
export interface Moved {
  readonly asset: string;
  readonly amount: string;
  /**
   * The account it reached; on a deposit into a contract, as each pairing's profile states, the beneficiary the contract
   * names or the contract itself. `contract` and `beneficiary` name the two apart.
   */
  readonly to: string;
  /**
   * On a deposit into a contract, the contract it was deposited into, in the chain's own spelling, as the act names it:
   * on EVM the contract's address, on the XRP Ledger the channel's id, on Solana the channel's account, on Cardano the
   * script's address in Bech32. Absent on a transfer, so that its presence marks a deposit. Observed, and never judged.
   */
  readonly contract?: string;
  /**
   * On a deposit into a contract, the account that contract names as the payment's beneficiary, where the act names
   * one; absent on a transfer, and on a deposit that names none. Observed, and never judged.
   */
  readonly beneficiary?: string;
  /** The transaction it was read from. */
  readonly transaction?: string;
  /**
   * Its place in that transaction, in the pairing's own spelling: on EVM the position of its `Transfer` log among the
   * receipt's logs; elsewhere the position of the instruction, operation, output or event it was read from.
   */
  readonly place?: number | string;
  /**
   * Where the ledger states it for the asset, the number of decimals in which `amount` is written: `amount` counts the
   * asset's smallest unit, and the amount in the asset's own unit is `amount` × 10^-`decimals`. Observed, and never
   * compared with anything.
   */
  readonly decimals?: number;
  /**
   * True where the ledger records that the payer signed the payment as one that may deliver less than the amount it
   * names, and `amount` is then what it delivered; absent otherwise. Observed, and never judged.
   */
  readonly partial?: true;
}

/** A transaction that carries H, succeeded, and is not the act asked about. */
export interface ForeignItem<Position> {
  readonly transaction: string;
  readonly position?: Position;
  readonly signer?: string;
  /** The authority the ledger records for its signer, where the read records one. */
  readonly authority?: string;
  readonly moved?: readonly Moved[];
  /** The account it names apart from what it moved, where the read records one, as `Named.named` states it. */
  readonly named?: string;
  readonly reason: ForeignReason;
}

/** Another act under the same H, which `status` never settles on: by its reference, or by its transaction. */
export type OtherAct<Ref> = { readonly ref: Ref } | { readonly transaction: string };

/**
 * What `status` takes beside the reference and the reader: the act, the finality asked for, and, where the caller gives
 * them, the final position the transaction must come after, the search position an earlier answer returned, and the
 * other acts under the same H.
 */
export interface StatusQuery<Ref, Position, Mark, Cursor = Position> {
  readonly act: Act;
  readonly finality: Mark;
  /**
   * The final position the transaction must come after: the caller's statement that no act asked about can precede it.
   * At coverage `full`, any position at or below the chain as it stood when H was made is correct, and a lower one costs
   * only the search's length. A position above the act answers `failed`, `before-position`, which the read cannot tell
   * from a real one (read-status rules 4 and 16).
   */
  readonly after?: Position;
  readonly search?: Cursor;
  readonly others?: readonly OtherAct<Ref>[];
}

export interface Named<Position, Mark> {
  readonly transaction?: string;
  readonly position?: Position;
  /** The mark the read reached for the transaction it names. */
  readonly finality?: Mark;
  readonly moved?: readonly Moved[];
  /**
   * The account the act names apart from what it moved, where the read records one: on an activation, the one
   * recipient the key authorization it carries lets its key pay, whether or not the act moved anything to it. Absent
   * where the act names no such account. Observed, and never judged.
   */
  readonly named?: string;
  readonly signer?: string;
  readonly authority?: string;
  /**
   * True where the act stands though its transaction's calls reverted, as its pairing's profile states one can: on
   * `mpp/subscription/tempo`, a key authorization the keychain registered before the calls ran, which their revert
   * keeps. Absent otherwise. Observed, and never judged.
   */
  readonly reverted?: true;
}

/** The answer of `status`: one state, one reason of a closed list, what it read, and the foreign items it met. */
export type StatusAnswer<Position, Mark, Cursor = Position> =
  | (Named<Position, Mark> & {
      readonly state: "settled";
      readonly transaction: string;
      readonly finality: Mark;
      /**
       * Whether the act is the payment the reference was built from: `yes` where every member its form names of the
       * message the payer signed equals the one presented, `no` where one differs, `unshown` where the read could not
       * read every member. It decides no answer.
       */
      readonly presented: "yes" | "no" | "unshown";
      readonly foreign: readonly ForeignItem<Position>[];
    })
  | (Named<Position, Mark> & {
      readonly state: "pending";
      readonly reason: PendingReason;
      readonly search?: Cursor;
      /**
       * On `search-incomplete`, each item the search could not decode that stands, by its transaction: those the search
       * position given carried first, then those met in this call.
       */
      readonly undecoded?: readonly string[];
      readonly foreign: readonly ForeignItem<Position>[];
    })
  | (Named<Position, Mark> & {
      readonly state: "failed";
      readonly reason: FailedReason;
      /** On `instrument-consumed`, the reason that holds for the transaction named, where it carries H. */
      readonly carries?: ForeignReason;
      readonly foreign: readonly ForeignItem<Position>[];
    })
  | { readonly state: "unreadable"; readonly reason: UnreadableReason; readonly foreign: readonly ForeignItem<Position>[] };

/** What `recover` takes: the network, the transaction id, and the option or challenge the ATR's binding slot holds. */
export interface RecoverInput<Network, Option> {
  readonly network: Network;
  readonly tx: string;
  readonly option: Option;
}

/** Whether a landed act is the payment presented, its signed message compared member by member with that payment's. */
export type Presented = "yes" | "no" | "unshown";

/** A transaction a read met, as the pairing's read classified it against the reference and the option. */
export interface Seen<Position, Mark> {
  readonly transaction: string;
  readonly position?: Position;
  /** The highest mark the read reached for it. */
  readonly mark: Mark;
  /** `succeeded`, or included with a failed result. */
  readonly result: "succeeded" | "failed";
  /** Whether it consumed the act's single-use value. */
  readonly consumed: boolean;
  /** Whether it carries H, or for an agreement on a pairing that has one, the agreement's own value. */
  readonly carries: boolean;
  /** Its signer against the reference's payer and the option's payee. */
  readonly party: "payer" | "payee" | "other";
  /** Whether it is an act of the reference's pairing and of the act's kind. */
  readonly kind: "same" | "other";
  /**
   * The account it names against the option's payee's: `none` where it names no account. For a transaction with a
   * failed result, which moved nothing, the destination in what the payer signed, as the pairing identifies it.
   */
  readonly account: "payee" | "other" | "none";
  /** True where the pairing's read matched it to an other act the caller gave by its reference. */
  readonly given?: boolean;
  /**
   * True where it is the transaction the reference names, as a settler names the one it sent. Among the acts found at
   * one finality, `decide` settles on it first (read-status rule 15); it makes no transaction an act.
   */
  readonly referenced?: boolean;
  /**
   * Whether the message signed in it equals, member by member as the pairing's form names them, the payment presented:
   * `yes`; `no` where a member differs; `unshown` where the read could not read every member. A `settled` answer
   * states the act's.
   */
  readonly presented: "yes" | "no" | "unshown";
  readonly moved?: readonly Moved[];
  /** The account it names apart from what it moved, where the read records one, as `Named.named` states it. */
  readonly named?: string;
  readonly signer?: string;
  readonly authority?: string;
  /** True where it is an act that stands though its transaction's calls reverted, as `Named.reverted` states it. */
  readonly reverted?: true;
}

/** An item a search met and could not decode, by its transaction. */
export interface Undecoded {
  readonly transaction: string;
}

/**
 * What a search position carries beside where the search resumes (read-status rule 19): `undecoded`, every item the
 * search could not decode in the calls before, by its transaction, in the order the search met it; absent where there
 * is none. The search reads on past such an item, and the next call names it again without reading it again, and holds
 * every absence while it stands. `decide` writes it on each search position that is an object, so that a pairing whose
 * read can meet an item it cannot decode gives its search position as an object.
 */
export interface CarriesUndecoded {
  readonly undecoded?: readonly string[];
}

/** What a pairing's read observed, from which `decide` composes the answer. */
export interface Facts<Position, Mark, Cursor = Position> {
  /** Set where the read established nothing. */
  readonly unreadable?: UnreadableReason;
  /** Every transaction the read met that carries H, consumed the single-use value, or is the one the reference names. */
  readonly seen: readonly Seen<Position, Mark>[];
  /**
   * The single-use value as read: whether it is consumed, whether its validity has passed, and the mark it was read at;
   * and `head`, whether it is consumed at the latest head the endpoint serves, absent where the read did not read it
   * there, which never answers `instrument-live`. Absent where the read has no means to read the value. A value read
   * unconsumed states an absence: where no search proves it beside the read, as at coverage `none`, a lookup that an
   * endpoint behind the head, or an index that leaves the transaction out, can answer as missing reads no value
   * (read-status rule 25).
   *
   * `fromSearch`: true where the read reads no state of the value and counts it unconsumed only because the search
   * found no transaction that consumed it, as a Solana blockhash still valid is counted. Such a value is read
   * unconsumed only where that search, read whole, proves absence (read-status rules 22 and 25): otherwise, where the
   * value would answer `instrument-live`, the answer is `absence-unproven` where the search was read whole, and
   * `search-incomplete` where it was not. Absent where the read of the value proves it, by a read of its state or of a
   * value that is H's own carrier (rule 26).
   */
  readonly value?: {
    readonly consumed: boolean;
    readonly lapsed: boolean;
    readonly mark: Mark;
    readonly head?: { readonly consumed: boolean };
    readonly fromSearch?: true;
  };
  /**
   * The search, or the lookup at coverage `none`: `whole` where its range was read to its end and the endpoint answered
   * in the form it documents; `at`, the position to resume from: where the range was not read to its end, the position
   * of the read that ended it or of the first item left unread, and where it was, the position it reached, where the
   * pairing's read gives one. An item the search could not decode never holds `at`: the search reads on past it. On a
   * pairing whose single-use value is H's own carrier (read-status rule 26), the read of the value at the final mark and
   * at the latest head is the search, read whole by those two reads, and such a read reports no item it could not
   * decode, the value admitting no act but one that consumed it.
   *
   * `proven`: true where the search, read whole, proves that no act it covers is missing from what it read, against an
   * endpoint behind the head the read names and one that leaves an entry out (read-status rule 25): each of its reads is
   * one the endpoint answers with what the ledger holds or refuses, never with less, as a read of state or of a block
   * is, and as a read of state of a value that is H's own carrier is (rule 26). Absent or false where the search rests
   * on a listing an endpoint can answer short without saying so, or on a fact its pairing's profile states as not yet
   * shown: such a search, read whole, proves no absence, and answers `pending`, `absence-unproven`, where it would
   * answer `failed` for any reason but `before-position` at coverage `full`.
   */
  readonly search: { readonly whole: boolean; readonly at?: Cursor; readonly proven?: boolean };
  /**
   * The items the search met in this call and could not decode, however it found them, in the order it met them. With
   * those the search position given carries (`CarriesUndecoded`), each one the caller did not give by its transaction
   * holds every absence; one the caller gave holds none, and is named `given`.
   */
  readonly undecoded?: readonly Undecoded[];
  /**
   * The reason of a read that ended the search at the position the call began from, where one did: a read the reader
   * rejected, an answer out of the reader's form, or one over a bound, before the search moved on. The next call would
   * make the reads this one made, so the answer is `unreadable` by it, unless what was read decides whatever a read not
   * made would show (read-status rule 19).
   */
  readonly ended?: UnreadableReason;
  /** Whether the reader showed that it holds the history the act would be in. */
  readonly history: boolean;
}

/** A pairing's marks and positions: their order, and the final mark. */
export interface Ledger<Position, Mark> {
  readonly coverage: Coverage;
  readonly final: Mark;
  /** Negative, zero or positive as `a` is below, at or above `b`. */
  readonly markOrder: (a: Mark, b: Mark) => number;
  /** Negative, zero or positive as `a` is before, at or after `b`. */
  readonly positionOrder: (a: Position, b: Position) => number;
}

const FOREIGN_ORDER: readonly ForeignReason[] = ["payee-signed", "other-signer", "given", "other-kind", "other-account"];
const PENDING_ORDER: readonly PendingReason[] = [
  "below-mark",
  "instrument-live",
  "search-incomplete",
  "absence-unproven",
  "not-found",
];

/**
 * The answer the profile `read-status` gives for what a read observed. A query that is not an object naming the act
 * `payment` or `agreement` is `unreadable`, `unparseable`, as a malformed reference is. Applies, in order:
 * `before-position` first; the act asked about, identified by its binding and its parties, under whatever single-use
 * value, and never one the caller gave, settled at or above the finality asked for and `below-mark` under it; where
 * several are found, the one settled on is, of those at the finality asked for, the transaction the reference names
 * (`Seen.referenced`), then one whose `presented` is `yes`, then the first that landed, and with none at that finality
 * the first in the same order below it, answered `below-mark`; `transaction-failed` only for the act
 * asked about but for its result, any other transaction that consumed the value, whatever its result, being the
 * transaction of `instrument-consumed`; `failed` only at the final mark and, at
 * coverage `full`, only once the search was read whole, an item it could not decode that the caller did not give
 * holding it, and only where the search proves absence (`Facts.search.proven`), a search read whole that does not
 * answering `absence-unproven` instead; a value read consumed, at the final mark or at the latest head, with no
 * transaction found as
 * `search-incomplete`, and so is a value unread beside a failed result of the payer's that the read does not show
 * consumed it; `instrument-live` only where the value reads unconsumed at the final mark and at the latest head, and,
 * for a value counted unconsumed only because the search found nothing (`fromSearch`), only where that search, read
 * whole, proves absence, `absence-unproven` or `search-incomplete` otherwise as it was read whole or not;
 * `not-found` only where the reader showed its history, and `history-gap` otherwise; and the `pending` reasons in
 * their order, `search-incomplete` naming each item the search could not decode. A `settled` answer states
 * `presented` as the read compared the act with what was presented; it never changes which state is answered. Every
 * transaction that carries H, succeeded, is not the act and is not named as the consumer of the value is a foreign item
 * where a reason holds, named with the first; and an item the caller gave by its transaction that the read could not
 * decode is named `given`.
 *
 * An item the search could not decode never holds its position: the answer's search position is the one the read gives,
 * and, where it is an object, carries as `undecoded` every such item, those the position given carried first, then
 * those met in this call, so that the search reads on past them and the next call names them again; while one the
 * caller did not give stands, no answer states absence. A search position given whose `undecoded` is not a list of
 * strings is `unreadable`, `unparseable`. Where a read ended the search at the position the call began from
 * (`Facts.ended`), the answer is `unreadable` by that read's reason unless what was read decides it whatever a read not
 * made would show: `settled`; `pending`, `below-mark`, naming a transaction; or `failed`, `before-position`.
 */
export function decide<Ref, Position, Mark, Cursor>(
  facts: Facts<Position, Mark, Cursor>,
  query: StatusQuery<Ref, Position, Mark, Cursor>,
  ledger: Ledger<Position, Mark>,
): StatusAnswer<Position, Mark, Cursor> {
  const answer = answerOf(facts, query, ledger);
  if (facts.ended === undefined || answer.state === "unreadable" || standsUnread(answer)) return answer;
  return { state: "unreadable", reason: facts.ended, foreign: [] };
}

/**
 * Whether an answer stands whatever a read not made would show: an act found, `settled`, or below the mark asked for,
 * `pending`, `below-mark`, naming it; or a transaction at or before the position given, `failed`, `before-position`,
 * which is decided before anything else.
 */
function standsUnread<Position, Mark, Cursor>(answer: StatusAnswer<Position, Mark, Cursor>): boolean {
  if (answer.state === "settled") return true;
  if (answer.state === "failed") return answer.reason === "before-position";
  return answer.state === "pending" && answer.reason === "below-mark" && answer.transaction !== undefined;
}

/**
 * The items a search position carries that the search could not decode: none where it carries none or is no object,
 * and null where its `undecoded` is not a list of strings.
 */
function carriedOf(search: unknown): readonly string[] | null {
  if (typeof search !== "object" || search === null || !("undecoded" in search)) return [];
  const u = (search as CarriesUndecoded).undecoded;
  if (u === undefined) return [];
  return Array.isArray(u) && u.every((t) => typeof t === "string" && t !== "") ? u : null;
}

function answerOf<Ref, Position, Mark, Cursor>(
  facts: Facts<Position, Mark, Cursor>,
  query: StatusQuery<Ref, Position, Mark, Cursor>,
  ledger: Ledger<Position, Mark>,
): StatusAnswer<Position, Mark, Cursor> {
  if (facts.unreadable !== undefined) return { state: "unreadable", reason: facts.unreadable, foreign: [] };
  if (typeof query !== "object" || query === null || (query.act !== "payment" && query.act !== "agreement")) {
    return { state: "unreadable", reason: "unparseable", foreign: [] };
  }
  const carried = carriedOf(query.search);
  if (carried === null) return { state: "unreadable", reason: "unparseable", foreign: [] };
  const isFinal = (m: Mark): boolean => ledger.markOrder(m, ledger.final) >= 0;
  const givenTx = new Set(
    (query.others ?? []).flatMap((o) => ("transaction" in o && typeof o.transaction === "string" ? [o.transaction] : [])),
  );
  const isGiven = (s: Seen<Position, Mark>): boolean => s.given === true || givenTx.has(s.transaction);
  // The items the search could not decode: those the position given carries, then those met in this call; one met
  // twice, by two keys, or carried and met again, is one item, and one the read decoded in this call is none. Each holds
  // every absence, unless the caller gave it by its transaction; and one given is named `given`.
  const undecoded = [...carried, ...(facts.undecoded ?? []).map((u) => u.transaction)].filter(
    (t, i, all) => all.indexOf(t) === i && !facts.seen.some((s) => s.transaction === t),
  );
  const holding = undecoded.filter((t) => !givenTx.has(t));
  const givenUndecoded = undecoded.filter((t) => givenTx.has(t));
  const whole = facts.search.whole && holding.length === 0;
  // The position the read gives, carrying every item the search could not decode, so that the search reads on past
  // them and none is lost: a position that is no object carries none.
  const searchAt = carrying(facts.search.at, undecoded);
  const bindsAct = (s: Seen<Position, Mark>): boolean => ledger.coverage === "none" || s.carries;
  const isAct = (s: Seen<Position, Mark>): boolean =>
    s.result === "succeeded" &&
    bindsAct(s) &&
    s.party === "payer" &&
    !isGiven(s) &&
    s.kind === "same" &&
    (query.act === "agreement" || s.account === "payee");
  // The act asked about but for its result (rules 7 to 9): at coverage `full` it carries H, and an act `payment` names
  // the payee's account, the destination in what the payer signed. Only such a transaction answers `transaction-failed`.
  const ownFailed = (s: Seen<Position, Mark>): boolean =>
    s.result === "failed" &&
    bindsAct(s) &&
    s.party === "payer" &&
    !isGiven(s) &&
    s.kind === "same" &&
    (query.act === "agreement" || s.account === "payee");
  // Any other transaction that consumed the value, whatever its result, is the transaction of `instrument-consumed`.
  const consumer = (s: Seen<Position, Mark>): boolean => s.consumed && !isAct(s) && !ownFailed(s);

  const reasonOf = (s: Seen<Position, Mark>): ForeignReason | undefined =>
    FOREIGN_ORDER.find((r) => {
      switch (r) {
        case "payee-signed":
          return s.party === "payee";
        case "other-signer":
          return s.party === "other";
        case "given":
          return isGiven(s);
        case "other-kind":
          return s.kind === "other";
        case "other-account":
          return query.act === "payment" && s.account !== "payee";
      }
    });
  const foreignOf = (except: Seen<Position, Mark> | undefined): ForeignItem<Position>[] => [
    ...facts.seen.flatMap((s) => {
      if (s === except || s.result !== "succeeded" || !s.carries || isAct(s)) return [];
      const reason = reasonOf(s);
      return reason === undefined ? [] : [itemOf(s, reason)];
    }),
    ...givenUndecoded.map((t): ForeignItem<Position> => ({ transaction: t, reason: "given" })),
  ];

  // Before the position: decided before any other reason.
  const deciding = facts.seen.filter((s) => isAct(s) || consumer(s) || (ownFailed(s) && s.consumed));
  if (query.after !== undefined) {
    const after = query.after;
    const before = deciding.find((s) => s.position !== undefined && ledger.positionOrder(s.position, after) <= 0);
    if (before !== undefined) {
      return { state: "failed", reason: "before-position", ...namedOf(before), foreign: foreignOf(before) };
    }
  }

  const acts = facts.seen.filter(isAct);
  const placed = query.after === undefined ? acts : acts.filter((s) => s.position !== undefined);
  // Every act found is the act, under whatever single-use value, and the answer settles on one by one order (rule 15),
  // whatever order the read met them in: of those read at the finality asked for, the first by `firstOf`; with none
  // there, the first of those below it, answered `below-mark`.
  const reached = placed.filter((s) => ledger.markOrder(s.mark, query.finality) >= 0);
  const act = firstOf(reached.length > 0 ? reached : placed, ledger);
  if (act !== undefined) {
    if (ledger.markOrder(act.mark, query.finality) >= 0) {
      return {
        state: "settled",
        ...namedOf(act),
        transaction: act.transaction,
        finality: act.mark,
        presented: act.presented,
        foreign: foreignOf(act),
      };
    }
    return pending("below-mark", act);
  }

  const pendingReasons = new Set<PendingReason>();
  let below: Seen<Position, Mark> | undefined;
  let failed: { reason: FailedReason; by?: Seen<Position, Mark> } | undefined;
  const failedAt = (reason: FailedReason, mark: Mark, by?: Seen<Position, Mark>): void => {
    if (!isFinal(mark)) {
      pendingReasons.add("below-mark");
      below ??= by;
    } else if (facts.value === undefined || (ledger.coverage === "full" && !whole) || acts.length > placed.length) {
      // No failed where the value is unread, the search not whole, or an act was found that cannot be placed (rule 16).
      pendingReasons.add("search-incomplete");
    } else if (ledger.coverage === "full" && facts.search.proven !== true) {
      // A search read whole that cannot show it missed nothing proves no absence (rule 25).
      pendingReasons.add("absence-unproven");
    } else {
      failed = by === undefined ? { reason } : { reason, by };
    }
  };

  if (acts.length > placed.length) pendingReasons.add("search-incomplete");
  const consumedBy = facts.seen.find(consumer);
  const failedOwn = facts.seen.find((s) => ownFailed(s) && s.consumed);
  if (consumedBy !== undefined) failedAt("instrument-consumed", consumedBy.mark, consumedBy);
  else if (failedOwn !== undefined) failedAt("transaction-failed", failedOwn.mark, failedOwn);
  else if (facts.value !== undefined) {
    const v = facts.value;
    // A value consumed at the latest head, though unconsumed at the final mark, was consumed by an act above it.
    if (v.consumed || v.head?.consumed === true) pendingReasons.add("search-incomplete");
    else if (v.lapsed) failedAt("instrument-unused", v.mark);
    else if (!isFinal(v.mark) || v.head === undefined) pendingReasons.add("search-incomplete");
    // A value counted unconsumed only because the search found nothing is read unconsumed only where that search, read
    // whole, proves absence: the signed act can still land is never said on less (rules 22 and 25).
    else if (v.fromSearch === true && !(whole && facts.search.proven === true)) pendingReasons.add(whole ? "absence-unproven" : "search-incomplete");
    else pendingReasons.add("instrument-live");
  } else if (facts.seen.some((s) => s.result === "failed" && s.party === "payer" && !s.consumed)) {
    // With the value unread, a failed result of the payer's that the read does not show consumed it, the act's own or
    // another, leaves the value's state unshown: it may have been taken, or the signed act may still land.
    pendingReasons.add("search-incomplete");
  }

  if (failed !== undefined) {
    const by = failed.by;
    if (by === undefined) return { state: "failed", reason: failed.reason, finality: ledger.final, foreign: foreignOf(undefined) };
    const carries = by.carries ? reasonOf(by) : undefined;
    return {
      state: "failed",
      reason: failed.reason,
      ...namedOf(by),
      ...(failed.reason === "instrument-consumed" && carries !== undefined ? { carries } : {}),
      foreign: foreignOf(by),
    };
  }

  if (!whole) pendingReasons.add("search-incomplete");
  const first = PENDING_ORDER.find((r) => pendingReasons.has(r));
  if (first !== undefined) return pending(first, first === "below-mark" ? below : undefined);
  if (facts.value === undefined && !facts.history) return { state: "unreadable", reason: "history-gap", foreign: foreignOf(undefined) };
  return pending("not-found", undefined);

  function pending(reason: PendingReason, by: Seen<Position, Mark> | undefined): StatusAnswer<Position, Mark, Cursor> {
    return {
      state: "pending",
      reason,
      ...(by === undefined ? {} : namedOf(by)),
      ...(searchAt === undefined ? {} : { search: searchAt }),
      ...(reason === "search-incomplete" && holding.length > 0 ? { undecoded: holding } : {}),
      foreign: foreignOf(by),
    };
  }
}

/**
 * The act an answer settles on among several found (read-status rule 15), the first in one order, the same on every
 * pairing: the transaction the reference names (`Seen.referenced`); then one whose signed message is the payment
 * presented (`presented` `yes`); then the first that landed, by ledger position, and of two whose positions do not tell
 * them apart, the one the read met first.
 */
function firstOf<Position, Mark>(acts: readonly Seen<Position, Mark>[], ledger: Ledger<Position, Mark>): Seen<Position, Mark> | undefined {
  const rank = (s: Seen<Position, Mark>): number => (s.referenced === true ? 0 : s.presented === "yes" ? 1 : 2);
  let first: Seen<Position, Mark> | undefined;
  for (const s of acts) {
    if (first === undefined) {
      first = s;
      continue;
    }
    const by = rank(s) - rank(first);
    const earlier = s.position !== undefined && first.position !== undefined && ledger.positionOrder(s.position, first.position) < 0;
    if (by < 0 || (by === 0 && earlier)) first = s;
  }
  return first;
}

/**
 * The search position `at` carrying `undecoded`, every item the search could not decode, as `CarriesUndecoded` states
 * it; without the member where there is none. A position that is no object carries none.
 */
function carrying<Cursor>(at: Cursor | undefined, undecoded: readonly string[]): Cursor | undefined {
  if (typeof at !== "object" || at === null) return at;
  const { undecoded: _carried, ...rest } = at as Cursor & CarriesUndecoded;
  return (undecoded.length === 0 ? rest : { ...rest, undecoded }) as Cursor;
}

function namedOf<Position, Mark>(s: Seen<Position, Mark>): Named<Position, Mark> & { transaction: string; finality: Mark } {
  return {
    transaction: s.transaction,
    ...(s.position === undefined ? {} : { position: s.position }),
    finality: s.mark,
    ...(s.moved === undefined ? {} : { moved: s.moved }),
    ...(s.named === undefined ? {} : { named: s.named }),
    ...(s.signer === undefined ? {} : { signer: s.signer }),
    ...(s.authority === undefined ? {} : { authority: s.authority }),
    ...(s.reverted === true ? { reverted: true as const } : {}),
  };
}

function itemOf<Position, Mark>(s: Seen<Position, Mark>, reason: ForeignReason): ForeignItem<Position> {
  return {
    transaction: s.transaction,
    ...(s.position === undefined ? {} : { position: s.position }),
    ...(s.signer === undefined ? {} : { signer: s.signer }),
    ...(s.authority === undefined ? {} : { authority: s.authority }),
    ...(s.moved === undefined ? {} : { moved: s.moved }),
    ...(s.named === undefined ? {} : { named: s.named }),
    reason,
  };
}
