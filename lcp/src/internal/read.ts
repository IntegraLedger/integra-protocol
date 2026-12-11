/**
 * The read of a landed payment or agreement, as the profile `read-status` states it: what `status` takes, what it
 * answers, and `decide`, which applies the profile's rules to what a pairing's read observed.
 */
import type { Coverage } from "./registry.js";

/** The act `status` is asked about. */
export type Act = "payment" | "agreement";

/** The reasons of a `pending` answer, in the order in which they are answered: the first that holds. */
export type PendingReason = "agreement-unshown" | "below-mark" | "instrument-live" | "search-incomplete" | "absence-unproven" | "not-found";
/** The reasons of a `failed` answer. */
export type FailedReason = "instrument-unused" | "instrument-consumed" | "transaction-failed" | "before-position";
/** The reasons of an `unreadable` answer. */
export type UnreadableReason = "history-gap" | "transport" | "unparseable" | "too-large" | "chain-mismatch" | "position-mismatch";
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
 * them, the search position an earlier answer returned and the other acts under the same H. The position the read starts
 * from is not among them: it is the position at issue the reference states, which the pairing's `reference` takes from
 * the option the payment answers, as the seller issued it (read-status rule 4).
 */
export interface StatusQuery<Ref, Position, Mark, Cursor = Position> {
  readonly act: Act;
  readonly finality: Mark;
  readonly search?: Cursor;
  readonly others?: readonly OtherAct<Ref>[];
}

/** What `decide` takes: a pairing's query, with the position at issue its reference states. */
export interface DecideQuery<Ref, Position, Mark, Cursor = Position> extends StatusQuery<Ref, Position, Mark, Cursor> {
  /**
   * The position at issue the reference states, in the pairing's spelling of a position, where it states one: the
   * seller's statement, written into the option before H was made, that no act asked about can precede it. At coverage
   * `full`, any position at or below the chain as it stood when H was made is correct, and a lower one costs only the
   * search's length; an act carrying H that the read finds is answered as found wherever it lies, at or before this
   * position included, the read searching only from it on, and only a transaction that consumed the instrument
   * presented, or answers `transaction-failed`, at or before it answers `failed`, `before-position`, and only where every
   * other `failed` could be answered (read-status rules 4 and 16). At
   * coverage `none` it bounds nothing: it is only where a search starts, and the bound is the agreement's
   * (`Facts.bound`).
   */
  readonly after?: Position;
}

/**
 * The query `decide` takes for a read whose reference states `after` as its position at issue, or states none: the
 * caller's query with `after` set to it, and with no `after` the caller wrote into its query, which `status` never takes
 * from its caller. A query that is not an object comes back as it is, for `decide` to answer `unparseable`.
 */
export function fromReference<Ref, Position, Mark, Cursor>(
  query: StatusQuery<Ref, Position, Mark, Cursor>,
  after: Position | undefined,
): DecideQuery<Ref, Position, Mark, Cursor> {
  if (typeof query !== "object" || query === null) return query;
  const { after: _given, ...own } = query as DecideQuery<Ref, Position, Mark, Cursor>;
  return after === undefined ? own : { ...own, after };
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
       * Whether the search has range left to read: `true` where it has range below the head it reads to that it has not
       * read, so that the next call reads on; `false` where it is read to that head, so that only a later head gives it
       * more to read: a search read whole that proves no absence, one held by an item it could not decode, and one that
       * read the value consumed and has not found the transaction that consumed it, among them (read-status rules 13
       * and 19). A position at issue above the final head the reader serves leaves the whole range to read: `true`.
       */
      readonly rangeLeft: boolean;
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
      /**
       * The block the absence is proven to, in the pairing's spelling of a position: the answer states what the read
       * proved as of that block and nothing above it, that the instrument presented can never pay and that no act asked
       * about landed up to it (read-status rules 13 and 25). At coverage `full` it is a final block, the lower of the
       * search's end and the final head of the call that answers, or a lower final block the search read, where the
       * pairing's profile states one; at coverage `none` too, a final block, the final head the call reached
       * (read-status rule 17). An act that lands above it is a later event, which a later read answers.
       */
      readonly through: Position;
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

/**
 * A transaction's place in the ledger's order: the position it lies at, in the pairing's spelling of a position, and its
 * index among the transactions at that position, in the order the ledger applied them, as its pairing's profile states
 * it: on EVM its index in the block, on the XRP Ledger the `TransactionIndex` its metadata states, on Hedera its
 * consensus timestamp in nanoseconds. Indexes are compared as integers, a `number` and a `bigint` alike. A place with no
 * index is the whole position, every transaction there being at it; one whose index is `null` is a transaction whose
 * index the read did not read, against which it orders no other transaction at that position.
 */
export interface Place<Position> {
  readonly position: Position;
  readonly index?: number | bigint | null;
  /**
   * Where the place is an agreement's own transaction (`Facts.bound`), that transaction as the read names it in
   * `Seen.transaction`: the one transaction that holds both the agreement and the payment is not before it.
   */
  readonly transaction?: string;
}

/** A transaction a read met, as the pairing's read classified it against the reference and the option. */
export interface Seen<Position, Mark> {
  readonly transaction: string;
  readonly position?: Position;
  /**
   * Its index among the transactions at its position, as `Place.index` states it, where the read read it. It is read
   * only against a bound that is a transaction (`Facts.bound`), and only at that transaction's position: a transaction
   * there with no index cannot be placed against it.
   */
  readonly index?: number | bigint;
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
  /**
   * Set where the read established nothing: `decide` then reads no other fact but `start`, so a read that found an act
   * before a later read failed gives no `unreadable`, and reports that read as `ended` (read-status rule 19).
   */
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
   * answer `failed` at coverage `full`, `before-position` included. With no position at issue (`start` `none`), only a
   * search whose reads are all reads of state (read-status rule 26) proves absence, or a search from an account's first
   * nonce, which needs no start, where its pairing's profile states that it proves absence (rule 18).
   *
   * `rangeLeft`: whether the search has range left to read, where `whole` alone does not say it (read-status rules 13
   * and 19); absent where it is `!whole`, as on every search that does not set it. `false` where the search is read to
   * the head it reads to, though the read states it not `whole` because something it met there holds every answer of
   * absence until a later head resolves it, as a transaction still in flight at that head, or a value the read can read
   * at neither of its heads, so that a caller does not read again at once a search that waits at the head. `true` where
   * the range is read to that head but a read the search position carries apart from it, as the read below the position
   * given for the transaction that consumed the value, has range of its own left, which the next call reads on.
   */
  readonly search: { readonly whole: boolean; readonly at?: Cursor; readonly proven?: boolean; readonly rangeLeft?: boolean };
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
  /**
   * The block the read's absence is proven to, in the pairing's spelling of a position, which every `failed` answer
   * states as `through` (read-status rules 13 and 25). At coverage `full` it is a final block: the lower of the
   * search's end, which the first call that reads at the final mark that the instrument presented can land no more
   * fixes, and the final head of the call that answers, every block at or below it one the search read; or a lower
   * final block the search read, where the pairing's profile states one. At coverage `none`, where the read makes no
   * search, a final block too: the final head the call reached (read-status rule 17). A read that states none proves no
   * absence to any head, and where it would answer `failed` answers `pending`, `absence-unproven`.
   */
  readonly through?: Position;
  /**
   * The position at issue as the read held it to the ledger (read-status rules 4, 16, 18 and 19); absent where the read
   * has a position at issue that it reached:
   * - `none`: the read has no position at issue. It finds the act where it can, makes no search whose proof needs a
   *   start, and proves absence only by reads of state (rule 26), or by a search from an account's first nonce that its
   *   pairing's profile states proves absence (rule 18), which its `search.proven` states. Where it would
   *   otherwise state an absence, `failed` for want of an act at coverage `full` with no such proof, `not-found`, or,
   *   its history unshown, `history-gap`, it answers `pending`, `absence-unproven`.
   * - `above-head`: the position is above the final head the reader serves, which has not reached it. An act carrying H
   *   found stands, and otherwise the answer is `pending`, `search-incomplete`, its range left whole.
   * - `mismatch`: the block the reader serves at the position's number has another hash than the position states, so
   *   the read proves nothing from it. An act carrying H found stands, and otherwise the answer is `unreadable`,
   *   `position-mismatch`, a fault no call can pass (rule 19).
   *
   * A pairing's read that holds the position's hash to the ledger reports a block of another hash here, and only here.
   */
  readonly start?: "none" | "above-head" | "mismatch";
  /**
   * At coverage `none`, the place of the agreement the payment follows, as the read showed it (read-status rule 7): the
   * agreement's own transaction, which the read looked up at the final mark, carrying H and signed by the payer, its
   * position and its index there (`Place`); or the position the seller states the agreement settled by, whose hash the
   * read held to the ledger, a place with no index. It is the one bound every transaction is placed against
   * (`placeAgainst`): the agreement's own transaction is after it, a payment there being no earlier; one at an earlier
   * position, or at its position at or before its index, is at or before it; one at
   * a later position, or at its position past its index, is after it; one the read gives no position, or at its
   * position no index, cannot be placed against it. Absent where the read showed no agreement: the reference states
   * none, or the one it states is not found, not final, does not carry H or is not the payer's; a payment found is then
   * `pending`, `agreement-unshown`. A read at coverage `full` gives none.
   */
  readonly bound?: Place<Position>;
}

/**
 * Where a transaction lies against a bound (read-status rules 7 and 16): `at-or-before`, `after`, or `unplaced` where the
 * read cannot tell. The bound is a position, at which every transaction is at or before it, or a transaction's place
 * (`Place`), at whose position a transaction is at or before it only at or before its index, and cannot be placed
 * where either index is unread; the bound's own transaction (`Place.transaction`) is after it, a payment in its
 * agreement's own transaction being no earlier than the agreement. A transaction with no position cannot be placed
 * against either.
 */
export function placeAgainst<Position>(
  at: { readonly position?: Position; readonly index?: number | bigint; readonly transaction?: string },
  bound: Place<Position>,
  positionOrder: (a: Position, b: Position) => number,
): "at-or-before" | "after" | "unplaced" {
  if (bound.transaction !== undefined && at.transaction === bound.transaction) return "after";
  if (at.position === undefined) return "unplaced";
  const by = positionOrder(at.position, bound.position);
  if (by !== 0 || bound.index === undefined) return by <= 0 ? "at-or-before" : "after";
  if (at.index === undefined || bound.index === null) return "unplaced";
  return at.index <= bound.index ? "at-or-before" : "after";
}

/**
 * Whether what a read at coverage `none` observed needs the agreement's place (`Facts.bound`) for its answer: it met a
 * transaction to place, or read a validity passed, and would answer `settled` or `failed`. Where it needs none, the read
 * makes no read of the agreement.
 */
export function needsBound(facts: { readonly seen: readonly unknown[]; readonly value?: { readonly lapsed: boolean } }): boolean {
  return facts.seen.length > 0 || facts.value?.lapsed === true;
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
  "agreement-unshown",
  "below-mark",
  "instrument-live",
  "search-incomplete",
  "absence-unproven",
  "not-found",
];

/**
 * The answer the profile `read-status` gives for what a read observed. A query that is not an object naming the act
 * `payment` or `agreement` is `unreadable`, `unparseable`, as a malformed reference is. Applies, in order:
 *
 * - **The act decides first** (rules 7, 15 and 16): the act asked about, identified by its binding and its parties,
 *   under whatever single-use value, and never one the caller gave, settled at or above the finality asked for and
 *   `below-mark` under it. At coverage `full` it decides wherever it lies, at or before the position at issue included,
 *   and whatever the position at issue (`Facts.start`). Where several are found, the one settled on is, of those at the
 *   finality asked for, the transaction the reference names (`Seen.referenced`), then one whose `presented` is `yes`,
 *   then the first that landed, and with none at that finality the first in the same order below it, answered
 *   `below-mark`. At coverage `none`, where the act is the transaction the reference names and carries no H, the bound
 *   is the place of the agreement it follows (`Facts.bound`), never the position at issue, and every transaction is
 *   placed against it by `placeAgainst`: a transaction it names, or one that consumed the value, at or before it answers
 *   `failed`, `before-position`, before anything else; an act after it is settled on; and where the read showed no
 *   agreement, or cannot place the transaction against it, the answer is `pending`, `agreement-unshown`, naming it, with
 *   no range left, never `settled` and never `failed`.
 * - **The position at issue** (`Facts.start`): one the ledger holds under another hash answers `unreadable`,
 *   `position-mismatch`; one above the final head the reader serves answers `pending`, `search-incomplete`, with range
 *   left, each only where no act is found.
 * - **The failures**, each only where no act is found: `transaction-failed` only for the act asked about but for its
 *   result, any other transaction that consumed the value, whatever its result, being the transaction of
 *   `instrument-consumed`; at coverage `full`, `before-position` where such a transaction lies at or before the bound,
 *   held to the proof every other `failed` is held to, and `search-incomplete` where the read cannot
 *   place it against the position at issue; at coverage `none` `agreement-unshown` where the read showed no agreement; `failed` only at the final mark and, at coverage `full`, only once the search was read
 *   whole, an item it could not decode that the caller did not give holding it, and only where the search proves
 *   absence (`Facts.search.proven`), a search read whole that does not answering `absence-unproven` instead; and only
 *   where the read states the block its absence is proven to (`Facts.through`), which the answer states as `through`.
 * - **The value**: read consumed, at the final mark or at the latest head, with no transaction found, `search-incomplete`,
 *   and so is a value unread beside a failed result of the payer's that the read does not show consumed it;
 *   `instrument-live` only where the value reads unconsumed at the final mark and at the latest head, and, for a value
 *   counted unconsumed only because the search found nothing (`fromSearch`), only where that search, read whole, proves
 *   absence, `absence-unproven` or `search-incomplete` otherwise as it was read whole or not.
 * - **The rest**: with no position at issue (`start` `none`), an absence stated by no read of state is
 *   `absence-unproven`, a `not-found` or a `history-gap` among them; otherwise `not-found` only where the reader showed
 *   its history, and `history-gap` otherwise; and the `pending` reasons in their order, `search-incomplete` naming each
 *   item the search could not decode.
 *
 * A `settled` answer states `presented` as the read compared the act with what was presented; it never changes which
 * state is answered. Every `pending` answer states `rangeLeft`, whether the search has range left below the head it
 * reads to (`Facts.search.rangeLeft`, where the read gives it, and otherwise `!Facts.search.whole`; `true` where the
 * position is above the final head). Every transaction that
 * carries H, succeeded, is not the act and is not named as the consumer of the value is a foreign item where a reason
 * holds, named with the first; and an item the caller gave by its transaction that the read could not decode is named
 * `given`.
 *
 * An item the search could not decode never holds its position: the answer's search position is the one the read gives,
 * and, where it is an object, carries as `undecoded` every such item, those the position given carried first, then
 * those met in this call, so that the search reads on past them and the next call names them again; while one the
 * caller did not give stands, no answer states absence. A search position given whose `undecoded` is not a list of
 * strings is `unreadable`, `unparseable`. Where a read ended the search at the position the call began from
 * (`Facts.ended`), the answer is `unreadable` by that read's reason unless what was read decides it whatever a read not
 * made would show: `settled`; `pending`, `below-mark`, naming a transaction; or, at coverage `none`, `failed`,
 * `before-position`.
 */
export function decide<Ref, Position, Mark, Cursor>(
  facts: Facts<Position, Mark, Cursor>,
  query: DecideQuery<Ref, Position, Mark, Cursor>,
  ledger: Ledger<Position, Mark>,
): StatusAnswer<Position, Mark, Cursor> {
  const answer = answerOf(facts, query, ledger);
  if (facts.ended === undefined || answer.state === "unreadable" || standsUnread(answer, ledger)) return answer;
  return { state: "unreadable", reason: facts.ended, foreign: [] };
}

/**
 * Whether an answer stands whatever a read not made would show: an act found, `settled`, or below the mark asked for,
 * `pending`, `below-mark`, or at coverage `none` with its agreement not shown, `agreement-unshown`, naming it; or, at
 * coverage `none`, a transaction at or before the agreement, `failed`, `before-position`, which is decided there
 * before anything else. At coverage `full`, `before-position` comes only
 * from a search read whole, which a read that ended it has not.
 */
function standsUnread<Position, Mark, Cursor>(answer: StatusAnswer<Position, Mark, Cursor>, ledger: Ledger<Position, Mark>): boolean {
  if (answer.state === "settled") return true;
  if (answer.state === "failed") return ledger.coverage === "none" && answer.reason === "before-position";
  return answer.state === "pending" && (answer.reason === "below-mark" || answer.reason === "agreement-unshown") && answer.transaction !== undefined;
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
  query: DecideQuery<Ref, Position, Mark, Cursor>,
  ledger: Ledger<Position, Mark>,
): StatusAnswer<Position, Mark, Cursor> {
  if (facts.unreadable !== undefined) {
    return { state: "unreadable", reason: facts.start === "mismatch" ? "position-mismatch" : facts.unreadable, foreign: [] };
  }
  if (typeof query !== "object" || query === null || (query.act !== "payment" && query.act !== "agreement")) {
    return { state: "unreadable", reason: "unparseable", foreign: [] };
  }
  const carried = carriedOf(query.search);
  if (carried === null) return { state: "unreadable", reason: "unparseable", foreign: [] };
  const isFinal = (m: Mark): boolean => ledger.markOrder(m, ledger.final) >= 0;
  const full = ledger.coverage === "full";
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
  // Every transaction that would answer a failure by consuming the value: a consumer, or the act's own failed result.
  const consuming = facts.seen.filter((s) => consumer(s) || (ownFailed(s) && s.consumed));
  // The bound every transaction is placed against (rules 7 and 16): at coverage `full` the position at issue, and at
  // coverage `none` the agreement's place, never the position at issue.
  const after = query.after;
  const bound: Place<Position> | undefined = full ? (after === undefined ? undefined : { position: after }) : facts.bound;
  const placeOf = (s: Seen<Position, Mark>): "at-or-before" | "after" | "unplaced" =>
    bound === undefined ? "unplaced" : placeAgainst(s, bound, ledger.positionOrder);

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
  // A `failed` answer states the head its absence is proven to (rule 25); a read that states none proves it to none.
  const failedOf = (reason: FailedReason, by: Seen<Position, Mark> | undefined): StatusAnswer<Position, Mark, Cursor> => {
    const through = facts.through;
    if (through === undefined) return pending("absence-unproven", undefined);
    if (by === undefined) return { state: "failed", reason, finality: ledger.final, through, foreign: foreignOf(undefined) };
    const carries = by.carries ? reasonOf(by) : undefined;
    return {
      state: "failed",
      reason,
      ...namedOf(by),
      ...(reason === "instrument-consumed" && carries !== undefined ? { carries } : {}),
      through,
      foreign: foreignOf(by),
    };
  };

  // At coverage `none` the act carries no H, and the bound is its agreement's place: a transaction the reference names, or
  // one that consumed the value, at or before it answers `before-position`, decided before anything else (rule 16); read
  // below the final mark, the same transaction answers `below-mark`, naming it, since `failed` comes only from the final
  // mark (rule 17).
  const toPlace = full ? [] : facts.seen.filter((s) => isAct(s) || consumer(s) || (ownFailed(s) && s.consumed));
  const early = toPlace.find((s) => placeOf(s) === "at-or-before");
  if (early !== undefined) return isFinal(early.mark) ? failedOf("before-position", early) : pending("below-mark", early);

  const acts = facts.seen.filter(isAct);
  // The act decides first (rules 15 and 16). At coverage `full` an act carrying H is proof of agreement wherever it lies,
  // whatever the position at issue. At coverage `none` an act stands only placed after its agreement.
  const placed = full ? acts : acts.filter((s) => placeOf(s) === "after");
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

  // At coverage `none` a transaction found with no agreement shown, or that the read cannot place against it, is neither
  // settled on nor failed (rule 16).
  const unshown = firstOf(acts.filter((s) => placeOf(s) === "unplaced"), ledger) ?? toPlace.find((s) => placeOf(s) === "unplaced");
  if (unshown !== undefined) return pending("agreement-unshown", unshown, false);

  // The position at issue, held to the ledger: one under another hash proves nothing, a fault no call can pass (rule
  // 19); one above the final head the reader serves leaves the whole range to read.
  if (facts.start === "mismatch") return { state: "unreadable", reason: "position-mismatch", foreign: [] };
  if (facts.start === "above-head") return pending("search-incomplete", undefined, true);

  const pendingReasons = new Set<PendingReason>();
  let below: Seen<Position, Mark> | undefined;
  let failed: { reason: FailedReason; by?: Seen<Position, Mark> } | undefined;
  const failedAt = (reason: FailedReason, mark: Mark, by?: Seen<Position, Mark>): void => {
    if (!isFinal(mark)) {
      pendingReasons.add("below-mark");
      below ??= by;
    } else if (!full && bound === undefined) {
      // No failed at coverage `none` where the read showed no agreement (rule 16).
      pendingReasons.add("agreement-unshown");
    } else if (facts.value === undefined || (full && !whole)) {
      // No failed where the value is unread or the search not whole (rules 23 and 24).
      pendingReasons.add("search-incomplete");
    } else if (full && facts.search.proven !== true) {
      // A search read whole that cannot show it missed nothing proves no absence (rule 25).
      pendingReasons.add("absence-unproven");
    } else {
      failed = by === undefined ? { reason } : { reason, by };
    }
  };

  const consumedBy = facts.seen.find(consumer);
  const failedOwn = facts.seen.find((s) => ownFailed(s) && s.consumed);
  // At coverage `full`, a transaction that consumed the value at or before the bound answers `before-position`, held to
  // the proof of every other `failed`; one the read cannot place against it decides nothing, since it may lie on either
  // side of it, and the answer is `search-incomplete` (rule 16).
  const before = full && bound !== undefined ? consuming.find((s) => placeOf(s) === "at-or-before") : undefined;
  if (before !== undefined) failedAt("before-position", before.mark, before);
  else if (full && bound !== undefined && consuming.some((s) => placeOf(s) === "unplaced")) pendingReasons.add("search-incomplete");
  else if (consumedBy !== undefined) failedAt("instrument-consumed", consumedBy.mark, consumedBy);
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

  if (failed !== undefined) return failedOf(failed.reason, failed.by);

  if (!whole) pendingReasons.add("search-incomplete");
  const first = PENDING_ORDER.find((r) => pendingReasons.has(r));
  if (first !== undefined) return pending(first, first === "below-mark" ? below : undefined);
  // With no position at issue, an absence the read would state by no read of state is unproven (rule 18).
  if (facts.start === "none") return pending("absence-unproven", undefined);
  if (facts.value === undefined && !facts.history) return { state: "unreadable", reason: "history-gap", foreign: foreignOf(undefined) };
  return pending("not-found", undefined);

  function pending(
    reason: PendingReason,
    by: Seen<Position, Mark> | undefined,
    rangeLeft = facts.search.rangeLeft ?? !facts.search.whole,
  ): StatusAnswer<Position, Mark, Cursor> {
    return {
      state: "pending",
      reason,
      ...(by === undefined ? {} : namedOf(by)),
      ...(searchAt === undefined ? {} : { search: searchAt }),
      rangeLeft,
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
