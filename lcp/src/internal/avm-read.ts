/**
 * The read of `x402/exact/algorand`, as the profiles `read-status` and `x402/exact/algorand/note` state it: the lookup
 * of the transaction id on an Indexer; where the reference states a position at issue, the walk of algod's blocks from
 * its round to the head, each held to its header's transaction commitment, which proves absence; and where it states
 * none, the search for H over the payer's transactions on the Indexer, which proves none. `../avm.ts` exports it as
 * `avmStatus`; no entry point exports this module.
 */
import type { AtrHash } from "../core.js";
import { toLcpString } from "../core.js";
import { isObject, normalHash } from "../fields.js";
import type { AvmAssetTransfer, AvmCursor, AvmIndexed, AvmPage, AvmReader, AvmRef, AvmSearch, AvmStatus, AvmWalk } from "../avm.js";
import { ALGORAND } from "./data/algorand.js";
import { addressOf, isAlgorandAddress } from "./avm.js";
import { blockOf, membersOf, type BlockEntry, type Item } from "./avm-block.js";
import { isAtIssue } from "./position.js";
import { digestOf } from "./search-position.js";
import { decide, fromReference, type Facts, type Ledger, type Moved, type StatusQuery, type Undecoded, type UnreadableReason } from "./read.js";

/**
 * lcp's own resource bound on one read with no position at issue: the search for H reads at most 32 pages of the
 * payer's transactions in one call, and an answer that stops there carries the search's position, from which the next
 * call resumes.
 */
export const AVM_SEARCH_PAGES = 32;
/**
 * lcp's own resource bound on one read with a position at issue: the walk reads at most 64 of algod's blocks in one
 * call, and an answer that stops there carries the walk's position, from which the next call resumes. It paces the walk
 * and fails nothing: every call that reads a block moves the walk on.
 */
export const AVM_WALK_BLOCKS = 64;
/** The deepest nesting of inner transactions the read takes in an Indexer answer, as `MSGPACK_MAX_DEPTH` bounds an entry. */
const MAX_INNER_DEPTH = 32;
const ID = "x402/exact/algorand" as const;
const ENCODER = new TextEncoder();
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
/** A transaction id as `reference` writes it: 52 base32 characters, the last holding one bit and four zero bits. */
const TXID = /^[A-Z2-7]{51}[AQ]$/;
const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
/** CAIP-2: `algorand:` and the first 32 characters of the URL-safe base64 genesis hash. */
const NETWORK = /^algorand:[-_a-zA-Z0-9]{32}$/;
const isTxid = (t: unknown): t is string => typeof t === "string" && TXID.test(t);
const isRound = (s: unknown): boolean => typeof s === "string" && DECIMAL.test(s) && BigInt(s) < 1n << 64n;

/** A rejected read: a `ReaderError` by its kind, anything else `transport`. */
function rejected(e: unknown): UnreadableReason {
  const kind = e instanceof Error && e.name === "ReaderError" ? (e as { kind?: unknown }).kind : undefined;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

/** Algorand's ledger: one mark, and positions ordered by round. */
const AVM_LEDGER: Ledger<bigint, "final"> = {
  coverage: ALGORAND[ID].coverage,
  final: "final",
  markOrder: () => 0,
  positionOrder: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
};

type Seen = Facts<bigint, "final", AvmCursor>["seen"][number];
type Query = StatusQuery<AvmRef, bigint, "final", AvmCursor>;
const unreadable = (reason: UnreadableReason): AvmStatus => ({ state: "unreadable", reason, foreign: [] });

/**
 * The read of the payment, as the profiles `read-status` and `x402/exact/algorand/note` answer it. Its start is the
 * position at issue the reference states, which `reference` takes from the option the payment answers (read-status rule
 * 4), and nothing else: an `after` a caller writes into its query is not read. The transaction id is the single-use
 * value: a transaction confirmed under it is the act asked about, or consumed it as another. The Indexer's lookup of
 * the id is made first, and is no part of the search (read-status rule 19); where it finds the act, in whatever round,
 * at or before the reference's round included, the act decides (read-status rule 16), and nothing else is read.
 * Otherwise the search for H decides. Where the reference states a position, a lookup the reader rejects, or answers
 * out of its form, is unread, and the walk decides alone; where it states none, it ends the read, `unreadable` by its
 * reason. Where the lookup finds the id as a transaction that is not the act asked about and the reference states a
 * position, its reading of that transaction decides nothing: the Indexer's answer, or the reader's mapping of it, can
 * leave out or alter a member the act test reads, and the walk reads the same entry under its block's commitment, which
 * binds every member. The lookup's find stands only as the id consumed, so an id it finds that the walk does not meet,
 * in a round above algod's head, answers `pending`, `search-incomplete` (read-status rule 23).
 *
 * Where the reference states a position, the search is the walk of algod's blocks (`walkFor`), which proves absence
 * (read-status rule 25): it reads every block from its round to the head, and every block of the id's validity at or
 * below that round, each held to its round, its network and its transaction commitment, and computes every entry's
 * transaction id. The position is held to the ledger by the block after it, whose header's `prev` must be the hash the
 * position states: another hash is `start` `mismatch`, which answers `unreadable`, `position-mismatch`, where the call
 * finds no act (read-status rules 4 and 19), and a walk that has not read that block, the position at algod's head,
 * proves nothing yet. The id is counted unconsumed only by that walk (`fromSearch`), so it is read unconsumed
 * only where the walk is read whole (read-status rule 22): `pending`, `instrument-live`, before `lastValid`; `failed`,
 * `instrument-unused`, once block `lastValid` is read without it and no act is found; `failed`, where it landed as a
 * transaction that is not the act asked about and no act is found: `before-position` at or before the reference's
 * round, `instrument-consumed` after it. The walk follows algod's head until a call shows that the id can land in no
 * later round, its head at or past `lastValid`, or the id confirmed at or below its head; that call's head is then the
 * walk's end, which its position carries, and every `failed` answer states it as `through`. A walk read whole to its end
 * that still answers `pending`, as one an entry it could not read holds, gives its position without it, so that the
 * next call reads on above it (read-status rule 19). A position stated above algod's head is a
 * range the node has not reached (`start` `above-head`): the walk reads no block, and the answer is `pending`,
 * `search-incomplete`, with range left, an act the lookup found standing.
 *
 * Where the reference states no position, the read has none at issue (`start` `none`, read-status rule 18) and walks no
 * block: the search is the payer's transactions on the Indexer from round 0 (`searchFor`), an index's listing that an
 * Indexer can answer short without saying so, so a search read whole proves no absence: where the read would answer
 * `failed` or `instrument-live`, it answers `pending`, `absence-unproven`, and `search-incomplete` before (the
 * profile's rules 14 and 16). A read that ends the search keeps what was read: `pending`, `search-incomplete`, where
 * the search moved on from the position the call began from, and otherwise `unreadable` by the read's reason unless
 * what was read decides.
 */
export async function avmRead(ref: AvmRef, reader: AvmReader, query: Query): Promise<AvmStatus> {
  if (!isRef(ref)) return unreadable("unparseable");
  const lastValid = BigInt(ref.lastValid);
  if (!isObject(query)) return unreadable("unparseable");
  // The start: the round of the position at issue the reference states, from the option as issued (read-status rule 4).
  const issued = ref.position;
  const after = issued?.number;
  const span = issued === undefined ? undefined : spanOf(BigInt(ref.firstValid), lastValid, issued.number);
  const cursor = query.search;
  if (cursor !== undefined && (span === undefined ? !isListing(cursor) : !isWalk(cursor, span, ref))) return unreadable("unparseable");
  if (!isObject(reader) || reader.network !== ref.network) return unreadable("chain-mismatch");
  const others = Array.isArray(query.others) ? query.others : [];
  const givenIds = new Set(
    others.flatMap((o) => {
      if (!isObject(o)) return [];
      const id = "ref" in o && isObject(o.ref) ? (o.ref as { txid?: unknown }).txid : "transaction" in o ? o.transaction : undefined;
      return typeof id === "string" ? [id.toUpperCase()] : [];
    }),
  );
  const carrier = ENCODER.encode(toLcpString(ref.h));

  // The lookup: where the reference states a position, one the reader rejects or answers out of its form is unread, and
  // the walk alone decides, since the lookup only finds sooner what the walk reads; with none, it ends the read by its
  // reason.
  const lookup = await lookupOf(ref, reader);
  const look = typeof lookup === "string" ? undefined : lookup;
  if (typeof lookup === "string" && span === undefined) return unreadable(lookup);
  const found = look?.found ?? null;
  const looked: Seen | undefined = found === null ? undefined : { ...classify(found, ref, givenIds), carries: sameBytes(found.note, carrier) };
  const asked = query.act === "agreement" ? "agreement" : "payment";
  const isAct = (x: Seen): boolean =>
    x.carries && x.party === "payer" && x.kind === "same" && x.given !== true && (asked === "agreement" || x.account === "payee");
  // The search runs wherever the lookup does not find the act asked about: where it finds no id, its validity passed or
  // not, since nothing else reads the id unconsumed; and where the id landed as a transaction that is not the act, in
  // whatever round, since only a search read whole that proves absence answers `failed`, `before-position` included
  // (read-status rules 16 and 24).
  const needSearch = looked === undefined || !isAct(looked);
  // The lookup's reading of the id stands where it decides, and where the listing, which reads no commitment, is the
  // search; on the walk, the entry the walk reads under its block's commitment stands in its place.
  const seen: Seen[] = looked === undefined || (needSearch && span !== undefined) ? [] : [looked];

  // Where no search runs, a search position the caller gave is carried back unchanged, for the next call to take.
  let search: { whole: boolean; at?: Unsealed | AvmSearch; proven?: true } = cursor === undefined ? { whole: false } : { whole: false, at: cursor };
  let undecoded: Undecoded[] = [];
  let ended: UnreadableReason | undefined;
  let consumed = found !== null;
  let lapsed = look !== undefined && !consumed && look.currentRound > lastValid;
  // The head the read reached (read-status rule 25): with a position at issue, the round the walk reads to, its end
  // where it has one and otherwise algod's head; with none, the lookup's round, to which the listing reads. Every
  // `failed` answer states it.
  let through: bigint | undefined = span === undefined ? look?.currentRound : undefined;
  // Where the reference states no position, the read has none at issue (read-status rule 18): it finds the act by the
  // lookup and the listing, which reads the payer's transactions from round 0, and walks no block.
  let start: "none" | "above-head" | "mismatch" | undefined = span === undefined ? "none" : undefined;
  if (needSearch && span !== undefined) {
    // The round the lookup found the id confirmed in, act or not: it can land in no later one.
    const walk = await walkFor(ref, reader, carrier, givenIds, span, issued!, cursor as AvmWalk | undefined, found?.confirmedRound, isAct);
    through = walk.top;
    if (walk.above) {
      // A position stated above algod's head is a range the node has not reached: the walk reads nothing from it, and a
      // search position the caller gave is carried back unchanged (read-status rules 18 and 19).
      start = "above-head";
    } else {
      // The block after the position names another hash as its parent's than the position states: the walk proves nothing
      // from it, and an act it found stands (read-status rules 4 and 19).
      if (walk.tie === "mismatch") start = "mismatch";
      for (const s of walk.seen) seen.push(s);
      undecoded = walk.undecoded;
      // The walk proves absence only from a position held to the ledger: where that block is not yet read, it is not.
      search = { whole: walk.whole, at: walk.at, ...(walk.tie === "held" ? { proven: true } : {}) };
      ended = walk.ended;
      consumed ||= walk.consumed;
      // Block `lastValid` read without the id: it can land in no later round (go-algorand `block.go` `Alive`).
      lapsed = !consumed && walk.through >= lastValid;
    }
  } else if (needSearch) {
    // With no position, the lookup was read, or the read has ended.
    const read = await searchFor(ref, reader, carrier, (cursor as AvmSearch | undefined) ?? { through: -1n }, look!.currentRound);
    for (const t of read.hits) {
      if (t.root.id === ref.txid && found !== null && t.inner === undefined) continue;
      if (t.inner === undefined) seen.push({ ...classify(t.root, ref, givenIds), consumed: t.root.id === ref.txid });
      else seen.push(innerSeen(t.root, t.inner, t.path!, ref, givenIds));
    }
    undecoded = read.undecoded;
    search = { whole: read.whole, at: read.at };
    ended = read.ended;
  }
  // No read shows the id's state: it is counted unconsumed only because the lookup and the search found no transaction
  // under it (`fromSearch`), and is read unconsumed only where the search, read whole, proves absence: the walk, never
  // the Indexer's listing (read-status rules 22 and 25). The one mark is final, and the walk, read whole, reads the id
  // at the head its call read.
  const value = { consumed, lapsed, mark: "final", head: { consumed }, fromSearch: true } as const;
  const facts = {
    seen,
    value,
    search,
    history: true,
    ...(through === undefined ? {} : { through }),
    ...(start === undefined ? {} : { start }),
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(ended === undefined ? {} : { ended }),
  };
  const answer = decide(facts as Facts<bigint, "final", AvmCursor>, fromReference(query, after), AVM_LEDGER) as AvmStatus;
  if (answer.state !== "pending" || answer.search === undefined || !("walked" in answer.search)) return answer;
  // The walk's position, sealed for this payment. One read whole to its end that answers no `failed` gives no end: the
  // next call reads on from it to algod's head, so that an act landed above the end is found (read-status rule 19).
  const { end, ...rest } = answer.search;
  return { ...answer, search: sealed(end === undefined || search.whole ? rest : { ...rest, end }, ref) };
}

/** A walk's position before it is sealed: what it carries beside what binds it to its payment. */
type Unsealed = Omit<AvmWalk, "for" | "check">;

/** The payment a walk's position is for (`AvmWalk.for`): the digest of the reference's members its walk reads by. */
function forOf(ref: AvmRef): string {
  const { network, txid, firstValid, lastValid, h, sender, payee, position } = ref;
  return digestOf({ network, txid, firstValid, lastValid, h: h.toLowerCase(), sender, payee, position });
}

/** A walk's position sealed for `ref`: `for`, and `check`, the digest of every other member with it. */
function sealed(at: Unsealed & { check?: string }, ref: AvmRef): AvmWalk {
  const { check: _check, ...rest } = at;
  const unsealed = { ...rest, for: forOf(ref) };
  return { ...unsealed, check: digestOf(unsealed) };
}

/** The Indexer's lookup of the reference's id, as `AvmReader` states it, or why it is unread. */
async function lookupOf(ref: AvmRef, reader: AvmReader): Promise<{ currentRound: bigint; found: AvmIndexed | null } | UnreadableReason> {
  let look: Awaited<ReturnType<AvmReader["transaction"]>>;
  try {
    look = await reader.transaction(ref.txid);
  } catch (e) {
    return rejected(e);
  }
  if (!isObject(look) || typeof look.currentRound !== "bigint") return "unparseable";
  const found = look.found;
  if (found !== null && (!isIndexed(found) || found.id !== ref.txid)) return "unparseable";
  return { currentRound: look.currentRound, found };
}

/**
 * A transaction met, against the reference and the option's payee. It is the payment presented where its id is the
 * reference's: the id covers the whole transaction the payer signed, its signature apart.
 */
function classify(t: AvmIndexed, ref: AvmRef, given: ReadonlySet<string>): Seen {
  const signer = t.authAddr ?? t.sender;
  const tr = t.type === "axfer" ? t.transfer : null;
  const byKey = t.signature === "sig" || t.signature === "multisig" || t.signature === "pqsig";
  const party =
    t.sender === ref.payee || signer === ref.payee
      ? "payee"
      : t.sender === ref.sender && byKey && (tr === null || tr.assetSender === null)
        ? "payer"
        : "other";
  return {
    transaction: t.id,
    position: t.confirmedRound,
    mark: "final",
    result: "succeeded",
    consumed: t.id === ref.txid,
    carries: true,
    party,
    kind: tr !== null ? "same" : "other",
    account: tr === null ? "none" : tr.receiver === ref.payee ? "payee" : "other",
    ...(given.has(t.id.toUpperCase()) ? { given: true } : {}),
    presented: t.id === ref.txid ? "yes" : "no",
    ...(tr === null ? {} : { moved: movedOf(tr, t.id, "") }),
    signer,
    authority: t.signature,
  };
}

/**
 * An inner transaction carrying H: an application's act, named by its root, which no key of the payer signed; what it
 * moved is placed by its path among the root's `inner-txns`.
 */
function innerSeen(root: AvmIndexed, inner: AvmIndexed, path: string, ref: AvmRef, given: ReadonlySet<string>): Seen {
  const tr = inner.type === "axfer" ? inner.transfer : null;
  const party = inner.sender === ref.payee || (inner.authAddr ?? inner.sender) === ref.payee ? "payee" : "other";
  return {
    transaction: root.id,
    position: root.confirmedRound,
    mark: "final",
    result: "succeeded",
    consumed: false,
    carries: true,
    party,
    kind: "other",
    account: tr === null ? "none" : tr.receiver === ref.payee ? "payee" : "other",
    ...(given.has(root.id.toUpperCase()) ? { given: true } : {}),
    // No key signed an inner transaction, so it is not the transaction the payer signed and presented.
    presented: "no",
    ...(tr === null ? {} : { moved: movedOf(tr, root.id, path) }),
    signer: inner.sender,
    authority: "none",
  };
}

/**
 * What an asset transfer moved: `aamt` of `xaid` to `arcv`, and where it closes, the close amount to `aclose`. Each is
 * named by its transaction and its place, the member naming the account it reached, `arcv` or `aclose`, under the
 * path of `inner-txns` indexes that leads to an inner transaction (`inner-txns/0/arcv`), and alone at the top level.
 */
function movedOf(tr: AvmAssetTransfer, transaction: string, path: string): Moved[] {
  const asset = tr.assetId.toString();
  const moved: Moved[] = [{ asset, amount: tr.amount.toString(), to: tr.receiver, transaction, place: `${path}arcv` }];
  if (tr.closeTo !== null) moved.push({ asset, amount: tr.closeAmount.toString(), to: tr.closeTo, transaction, place: `${path}aclose` });
  return moved;
}

/** A transaction the search found carrying H: a top-level one, or an inner one under its root, with its path there. */
type Hit = { root: AvmIndexed; inner?: AvmIndexed; path?: string };

// ---------------------------------------------------------------------------------------------------------------------
// The walk of algod's blocks, where the reference states a position.

/**
 * The rounds the walk reads, for the id's validity `[firstValid, lastValid]` and the position `after`: every round after
 * the position, and, below it, the rounds of the validity at or below the position, from round 1 (round 0 is the
 * genesis block, which holds no transaction). The walk starts at `start`, the round before the first it reads, and
 * `next` gives the round after `r` that it reads; `holds` is whether the walk writes a position at `r`: `start`, a
 * round it reads, never one of the rounds above `lastValid` and at or below the position that it skips.
 */
interface Span {
  readonly start: bigint;
  readonly next: (r: bigint) => bigint;
  readonly holds: (r: bigint) => boolean;
}

function spanOf(firstValid: bigint, lastValid: bigint, after: bigint): Span {
  const from = firstValid > 1n ? firstValid : 1n;
  const to = lastValid < after ? lastValid : after;
  if (from > to) return { start: after, next: (r) => r + 1n, holds: (r) => r >= after };
  return {
    start: from - 1n,
    next: (r) => (r >= to && r < after ? after + 1n : r + 1n),
    holds: (r) => r >= from - 1n && (r <= to || r > after),
  };
}

/** What the walk read in one call. */
interface Walked {
  readonly seen: Seen[];
  readonly undecoded: Undecoded[];
  readonly whole: boolean;
  readonly at: Unsealed;
  readonly ended?: UnreadableReason;
  /** Whether the walk met the id: in this call, or in the round its position carries. */
  readonly consumed: boolean;
  /** The round through which the walk is read. */
  readonly through: bigint;
  /** The round the walk reads to: its end, where it has one, and otherwise algod's head, where the call read it. */
  readonly top?: bigint;
  /**
   * The reference's position against the block after it: `held` where that block's header names the position's hash as
   * its parent's, in this call or in an earlier one, the walk being read past the position; `mismatch` where it names
   * another; absent where the walk has not read it.
   */
  readonly tie?: "held" | "mismatch";
  /**
   * True where the reference's position is above algod's head: the walk read no block, and its position is the one it
   * began at.
   */
  readonly above?: true;
}

/**
 * The walk of algod's blocks (the profile's rule 15), from the reference's position, or from `start`, at most
 * `AVM_WALK_BLOCKS` blocks a call, to its end, `end`, where its position carries one, and otherwise to the head, which
 * `reader.head()` answers in each call. Each block is held to its round, its network and its transaction commitment
 * (`blockOf`): a block algod does not hold (`null`) ends the walk at that round, `history-gap`; one that fails a check
 * ends it `unparseable`, or `chain-mismatch` for another network's; a rejected read ends it by its reason. Each entry's
 * transaction id is computed for the commitment, so the walk meets the id wherever it landed, carrying H or not; and
 * each entry, and each of its inner transactions at any depth, whose note is H's carrier is read as `classify` and
 * `innerSeen` read the Indexer's. An entry whose members the walk cannot read is named by its id, and the walk reads on
 * (read-status rule 19). The walk stops early at the block that holds the act asked about under the id presented, which
 * nothing it could read later outranks (read-status rule 15).
 *
 * The block after the reference's position holds the position to the ledger (`tie`): its header's `prev` is the hash of
 * the block at the position. One that names another hash proves nothing from the position, and the call reads on, since
 * an act it finds stands (read-status rule 19).
 *
 * The end is fixed by the first call that shows the id can land in no later round, its head past the position: the head
 * is at or past `lastValid`, the lookup found the id confirmed at or below it (`landed`), or the walk met the id in a
 * block. The end is that call's head, and the walk reads to it across calls, whatever algod's head is since
 * (read-status rule 25). A call whose head is below it, from a node behind, reads to that head and ends the walk there,
 * `history-gap`.
 *
 * The position is the round through which the walk is read; the end, once fixed; and, where the walk met the id as a
 * transaction that is not the act asked about, `consumer`, its round and what the walk read of it, so that what consumed
 * it is named by a later call, whatever the lookup finds and whether or not the node still holds its block. An entry the
 * walk could not read gives its round alone, the id then consumed and no transaction named: `pending`,
 * `search-incomplete` (read-status rule 23). An entry carried that would be the act asked about, the caller having given
 * it as another act before and no more, is read again from its block before anything else: no act is settled on from a
 * search position.
 * A read that ends the walk keeps what was read: where the walk moved on, the position is that of the last block read;
 * where it did not, `ended` gives the read's reason. A position stated above the head is a range algod has not reached:
 * the walk reads no block (`above`). A walk position past the head is a node behind the walk: `history-gap`.
 */
async function walkFor(
  ref: AvmRef,
  reader: AvmReader,
  carrier: Uint8Array,
  given: ReadonlySet<string>,
  span: Span,
  issued: NonNullable<AvmRef["position"]>,
  cursor: AvmWalk | undefined,
  landed: bigint | undefined,
  isAct: (s: Seen) => boolean,
): Promise<Walked> {
  const network = ref.network.slice("algorand:".length);
  const after = issued.number;
  const begun = cursor?.walked ?? span.start;
  const carried = cursor?.consumer;
  const at = (through: bigint, end: bigint | undefined, consumer: AvmWalk["consumer"]): Unsealed => ({
    walked: through,
    ...(end === undefined ? {} : { end }),
    ...(consumer === undefined ? {} : { consumer }),
  });
  // A walk read past the position read the block after it, whose header held the position to the ledger: one that named
  // another hash answered `position-mismatch`, with no search position.
  let tie: Walked["tie"] = begun > after ? "held" : undefined;
  const unmoved = (top?: bigint): Omit<Walked, "ended" | "above"> => ({
    seen: [],
    undecoded: [],
    whole: false,
    at: at(begun, cursor?.end, carried),
    consumed: carried !== undefined,
    through: begun,
    ...(top === undefined ? {} : { top }),
    ...(tie === undefined ? {} : { tie }),
  });
  let head: bigint;
  try {
    head = await reader.head();
  } catch (e) {
    return { ...unmoved(), ended: rejected(e) };
  }
  if (typeof head !== "bigint" || head < 0n) return { ...unmoved(), ended: "unparseable" };
  // A position stated above the head is a range the node has not reached, never history it lacks: the walk reads
  // nothing from it (read-status rules 18 and 19).
  if (after > head) return { ...unmoved(head), above: true };
  // A node behind the walk's position, the reference's position at or below its head, does not hold the rounds the walk
  // asks.
  if (begun > head) return { ...unmoved(head), ended: "history-gap" };
  // The round the call reads to: the walk's end, or algod's head. A node whose head is below the end is read to that
  // head, and ends the walk there, `history-gap`: it does not hold the rounds after it, and the walk is whole only at its
  // end, read through a node that has reached it.
  const top = cursor?.end ?? head;

  const seen: Seen[] = [];
  const undecoded: Undecoded[] = [];
  const presentedSeen = (t: AvmIndexed, carries: boolean): Seen => ({ ...classify(t, ref, given), carries });
  let through = begun;
  let consumer = carried;
  let stop: UnreadableReason | undefined;
  let reads = 0;
  /** The id's own transaction as the walk read it, met in this call, act or not. */
  const meet = (entry: BlockEntry, round: bigint): void => {
    const t = indexedOf(entry, round);
    consumer = t === null ? { round } : { round, read: readOf(presentedSeen(t, sameBytes(t.note, carrier))) };
    if (t === null) undecoded.push({ transaction: entry.txid });
    else seen.push(presentedSeen(t, sameBytes(t.note, carrier)));
  };
  if (carried?.read !== undefined) {
    const s: Seen = {
      transaction: ref.txid,
      position: carried.round,
      mark: "final",
      result: "succeeded",
      consumed: true,
      presented: "yes",
      ...carried.read,
      ...(given.has(ref.txid) ? { given: true } : {}),
    };
    if (!isAct(s)) seen.push(s);
    else {
      const read = await blockAt(reader, carried.round, network);
      reads++;
      const entry = typeof read === "string" ? undefined : read.entries.find((e) => e.txid === ref.txid);
      if (entry === undefined) stop = typeof read === "string" ? read : "unparseable";
      else meet(entry, carried.round);
    }
  }
  const acted = (): boolean => seen.some((s) => s.transaction === ref.txid && isAct(s));
  for (; stop === undefined && !acted() && reads < AVM_WALK_BLOCKS; reads++) {
    const r = span.next(through);
    if (r > top) break;
    const read = r > head ? "history-gap" : await blockAt(reader, r, network);
    if (typeof read === "string") {
      stop = read;
      break;
    }
    // The block after the reference's position holds it to the ledger: its header's `prev` is the position's hash.
    if (r === after + 1n) tie = read.prev === issued.hash ? "held" : "mismatch";
    for (const entry of read.entries) {
      const presented = entry.txid === ref.txid;
      // The id's own transaction is met whether or not it carries H, and read from the block whatever the lookup found.
      if (presented) meet(entry, r);
      const t = indexedOf(entry, r);
      if (t === null) {
        if (!presented) undecoded.push({ transaction: entry.txid });
        continue;
      }
      for (const hit of hitsIn(t, carrier)) {
        if (hit.inner !== undefined) seen.push(innerSeen(t, hit.inner, hit.path!, ref, given));
        else if (!presented) seen.push(classify(t, ref, given));
      }
    }
    through = r;
  }
  const whole = stop === undefined && span.next(through) > top;
  // The id met as the act asked about settles, and its round need not be carried.
  const keep = consumer !== undefined && !acted() ? consumer : undefined;
  // The end: fixed by the first call whose head is past the position and that shows the id can land in no later round.
  const dead = keep !== undefined || top >= BigInt(ref.lastValid) || (landed !== undefined && landed <= top);
  const end = cursor?.end ?? (top > after && dead ? top : undefined);
  return {
    seen,
    undecoded,
    whole,
    at: at(through, end, keep),
    ...(stop !== undefined && through === begun ? { ended: stop } : {}),
    consumed: consumer !== undefined,
    through,
    top,
    ...(tie === undefined ? {} : { tie }),
  };
}

/** What the walk read of the entry that consumed the id, as its position carries it (`AvmWalk.consumer`). */
function readOf(s: Seen): NonNullable<NonNullable<AvmWalk["consumer"]>["read"]> {
  return {
    carries: s.carries,
    party: s.party,
    kind: s.kind,
    account: s.account,
    ...(s.moved === undefined ? {} : { moved: s.moved }),
    signer: s.signer!,
    authority: s.authority!,
  };
}

/** algod's block at `round`, held to its header (`blockOf`), or why the walk ends there. */
async function blockAt(reader: AvmReader, round: bigint, network: string): Promise<{ entries: BlockEntry[]; prev?: string } | UnreadableReason> {
  let bytes: Uint8Array | null;
  try {
    bytes = await reader.block(round);
  } catch (e) {
    return rejected(e);
  }
  // algod answers 404 for a round it does not hold: above its head, below what it keeps, or stored without its
  // certificate.
  if (bytes === null) return "history-gap";
  if (!(bytes instanceof Uint8Array)) return "unparseable";
  return blockOf(bytes, round, network);
}

const SIGNATURE_MEMBERS = [
  ["lsig", "logicsig"],
  ["msig", "multisig"],
  ["pqsig", "pqsig"],
  ["sig", "sig"],
] as const;

/**
 * A payset entry as the Indexer would report it (`AvmIndexed`), from the block's own members: `type`, `snd`, `note`,
 * and of an asset transfer `xaid`, `aamt`, `arcv`, `aclose` and `asnd`, from its transaction; `sgnr`, the signature member
 * that is set (a logic signature read first, so that no entry it authorises is read as a key's), and the asset closing
 * amount `aca`, from the entry; and its inner transactions, `dt.itx`, at any depth, each with its own `aca`, read with
 * a stack of their own, an inner transaction carrying its root's id and the authority `none`. A member absent is at its
 * zero value, as go-algorand writes none. Null where a member is not of its type, or a map repeats a key or has a key
 * that is not a string: the entry is one the walk cannot read.
 */
export function indexedOf(entry: BlockEntry, round: bigint): AvmIndexed | null {
  type Building = { -readonly [K in keyof AvmIndexed]: AvmIndexed[K] } & { inner: AvmIndexed[] };
  const one = (item: Item, top: boolean): { t: Building; itx: Item[] } | null => {
    const m = membersOf(item);
    if (m === null) return null;
    const txnItem = m.get("txn");
    const txn = txnItem === undefined ? new Map<string, Item>() : membersOf(txnItem);
    if (txn === null) return null;
    const type = textOf(txn.get("type"));
    const sender = addressMember(txn.get("snd"));
    const note = bytesOf(txn.get("note"));
    if (type === null || sender === null || note === null) return null;
    let authAddr: string | null = null;
    let signature: AvmIndexed["signature"] = "none";
    if (top) {
      const sgnr = addressMember(m.get("sgnr"));
      if (sgnr === null) return null;
      authAddr = sgnr === ZERO_ADDRESS ? null : sgnr;
      for (const [member, name] of SIGNATURE_MEMBERS) {
        const s = m.get(member);
        if (s === undefined) continue;
        if (member === "sig" ? s.k !== "bin" : s.k !== "map") return null;
        signature = name;
        break;
      }
    }
    let transfer: AvmAssetTransfer | null = null;
    if (type === "axfer") {
      const assetId = uintOf(txn.get("xaid"));
      const amount = uintOf(txn.get("aamt"));
      const receiver = addressMember(txn.get("arcv"));
      const closeTo = addressMember(txn.get("aclose"));
      const assetSender = addressMember(txn.get("asnd"));
      const closeAmount = uintOf(m.get("aca"));
      if (assetId === null || amount === null || receiver === null || closeTo === null || assetSender === null || closeAmount === null) {
        return null;
      }
      transfer = {
        assetId,
        receiver,
        amount,
        closeTo: closeTo === ZERO_ADDRESS ? null : closeTo,
        closeAmount,
        assetSender: assetSender === ZERO_ADDRESS ? null : assetSender,
      };
    }
    let itx: Item[] = [];
    const dtItem = m.get("dt");
    if (dtItem !== undefined) {
      const dt = membersOf(dtItem);
      const list = dt?.get("itx");
      if (dt === null || (list !== undefined && list.k !== "array")) return null;
      itx = list?.k === "array" ? list.items : [];
    }
    return { t: { id: entry.txid, confirmedRound: round, type, sender, authAddr, signature, note, transfer, inner: [] }, itx };
  };
  const root = one(entry.stib, true);
  if (root === null) return null;
  const todo = [root];
  while (todo.length > 0) {
    const { t, itx } = todo.pop()!;
    for (const item of itx) {
      const child = one(item, false);
      if (child === null) return null;
      t.inner.push(child.t);
      todo.push(child);
    }
  }
  return root.t;
}

/** The transaction and each of its inner transactions, at any depth, in order, whose note is exactly H's carrier. */
function hitsIn(root: AvmIndexed, carrier: Uint8Array): { inner?: AvmIndexed; path?: string }[] {
  const hits: { inner?: AvmIndexed; path?: string }[] = [];
  const todo: { t: AvmIndexed; path: string }[] = [{ t: root, path: "" }];
  while (todo.length > 0) {
    const { t, path } = todo.pop()!;
    if (sameBytes(t.note, carrier)) hits.push(t === root ? {} : { inner: t, path });
    for (let n = t.inner.length - 1; n >= 0; n--) todo.push({ t: t.inner[n]!, path: `${path}inner-txns/${n}/` });
  }
  return hits;
}

const ZERO_ADDRESS = addressOf(new Uint8Array(32));
/** A member that is a uint64, absent being 0; null otherwise. */
function uintOf(item: Item | undefined): bigint | null {
  if (item === undefined) return 0n;
  return item.k === "int" && item.v >= 0n && item.v < 1n << 64n ? item.v : null;
}
/** A member that is a byte string, absent being empty; null otherwise. */
function bytesOf(item: Item | undefined): Uint8Array | null {
  if (item === undefined) return new Uint8Array(0);
  return item.k === "bin" ? item.b.slice() : null;
}
/** A member that is a string of UTF-8 text, absent being empty; null otherwise. */
function textOf(item: Item | undefined): string | null {
  if (item === undefined) return "";
  if (item.k !== "str") return null;
  try {
    return UTF8.decode(item.b);
  } catch {
    return null;
  }
}
/** A member that is a 32-byte address, as its text, absent being the zero address; null otherwise. */
function addressMember(item: Item | undefined): string | null {
  if (item === undefined) return ZERO_ADDRESS;
  return item.k === "bin" && item.b.length === 32 ? addressOf(item.b) : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// The Indexer's listing, where the reference states no position.

/**
 * The search for H over the payer's transactions, from one past `from.through`, in sub-ranges topped by the Indexer's
 * own round and paged by its token, to the top of a sub-range at or past `reach`, the round of the id's lookup. It reads
 * at most `AVM_SEARCH_PAGES` pages. Whole where it reached `reach`, which proves no absence: the pages are an index's
 * listing, which an Indexer can answer short without saying so (the profile's rule 16). Otherwise its position, where
 * the bound ended it, or held at the page that ended the search. An item the reader cannot parse is named by its id, in
 * the order the search met it, and the search reads on past it (read-status rule 19). A page the Indexer fails, answers
 * out of the reader's form, or answers from behind the round it asks (a sub-range's first page whose round is not past
 * `through`, or a later page whose round is below its sub-range's top) ends the search: what was read stands, and the
 * position is held at that page, which the next call reads again, nothing of it kept, so the position never moves back;
 * where that position is not past `from` (`movedOn`), the next call would make the reads this one made, and `ended`
 * gives the read's reason, `history-gap` for a page from behind the round it asks (read-status rule 19).
 */
async function searchFor(
  ref: AvmRef,
  reader: AvmReader,
  carrier: Uint8Array,
  from: AvmSearch,
  reach: bigint,
): Promise<{ hits: Hit[]; undecoded: Undecoded[]; whole: boolean; at: AvmSearch; ended?: UnreadableReason }> {
  const hits: Hit[] = [];
  const undecoded: Undecoded[] = [];
  let { through, top, next } = from;
  // A page that ends the search: what was read stands, and the search is held at this page, which the next call reads
  // again; where that is the position the call began from, with the read's reason.
  const ended = (why: UnreadableReason) => {
    const at = atOf(through, top, next);
    return { hits, undecoded, whole: false, at, ...(movedOn(at, from) ? {} : { ended: why }) };
  };
  for (let pages = 0; ; ) {
    if (top === undefined && through >= reach) return { hits, undecoded, whole: true, at: { through } };
    if (pages >= AVM_SEARCH_PAGES) return { hits, undecoded, whole: false, at: atOf(through, top, next) };
    let page: AvmPage;
    try {
      page = await reader.accountPage(
        ref.sender,
        top === undefined ? { minRound: through + 1n } : { minRound: through + 1n, maxRound: top, ...(next === undefined ? {} : { next }) },
      );
    } catch (e) {
      return ended(rejected(e));
    }
    pages++;
    if (!isObject(page) || typeof page.currentRound !== "bigint" || !Array.isArray(page.transactions)) return ended("unparseable");
    if (page.next !== undefined && typeof page.next !== "string") return ended("unparseable");
    // An Indexer behind the round the page asks, as one of several behind one endpoint can be: a sub-range's first page
    // whose round is not past `through`, which holds no round the page asks, or a later page whose round is below its
    // sub-range's top. It does not show that it holds the rounds the act would be in, and ends the search at that page,
    // nothing of it kept, by `history-gap` (read-status rule 19); so `through` never moves back to its round.
    if (page.currentRound < (top ?? through + 1n)) return ended("history-gap");
    const subTop = top ?? page.currentRound;
    // An item the reader cannot parse, which it gives as `{ unparseable: true, id }`, is one the search cannot decode
    // by what it holds: named by its id, and the search reads on past it, the position carrying it (read-status rule
    // 19), and an act found in the rest of the range decides. Any other item out of the reader's form, one with no id
    // or an empty one among them, puts the page out of that form, and nothing of the page is kept.
    const pageHits: Hit[] = [];
    const pageUndecoded: Undecoded[] = [];
    for (const t of page.transactions) {
      if (isIndexed(t)) collect(t, t, carrier, pageHits);
      else if (isObject(t) && t["unparseable"] === true && typeof t["id"] === "string" && t["id"] !== "") {
        pageUndecoded.push({ transaction: t["id"] });
      } else return ended("unparseable");
    }
    hits.push(...pageHits);
    undecoded.push(...pageUndecoded);
    if (page.transactions.length === 0) {
      through = subTop;
      top = undefined;
      next = undefined;
    } else {
      top = subTop;
      next = page.next;
    }
  }
}

function atOf(through: bigint, top: bigint | undefined, next: string | undefined): AvmSearch {
  return { through, ...(top === undefined ? {} : { top }), ...(next === undefined ? {} : { next }) };
}

/**
 * Whether a search position is past the one the call began from (read-status rule 19): read through a later round; or,
 * through the same round, a sub-range under way where none was; or, in the same sub-range, a page past the one it began
 * at, named by a `next` token the Indexer gave after it. `undecoded` carries what the search met, and moves it nowhere.
 * The search never reads through an earlier round than the one it began from: a page from behind it ends the search.
 */
function movedOn(at: AvmSearch, begun: AvmSearch): boolean {
  if (at.through !== begun.through) return at.through > begun.through;
  if (begun.top === undefined) return at.top !== undefined;
  return at.top === begun.top && at.next !== undefined && at.next !== begun.next;
}

/** The transaction and each of its inner transactions, at any depth, whose note is exactly H's carrier. */
function collect(root: AvmIndexed, t: AvmIndexed, carrier: Uint8Array, hits: Hit[], path = ""): void {
  if (sameBytes(t.note, carrier)) hits.push(t === root ? { root } : { root, inner: t, path });
  t.inner.forEach((i, n) => collect(root, i, carrier, hits, `${path}inner-txns/${n}/`));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const SIGNATURES: ReadonlySet<unknown> = new Set(["sig", "multisig", "logicsig", "pqsig", "none"]);

function isIndexed(t: unknown, depth = 0): t is AvmIndexed {
  if (!isObject(t) || depth > MAX_INNER_DEPTH) return false;
  const tr = t["transfer"];
  const inner = t["inner"];
  return (
    typeof t["id"] === "string" &&
    typeof t["confirmedRound"] === "bigint" &&
    typeof t["type"] === "string" &&
    typeof t["sender"] === "string" &&
    (t["authAddr"] === null || typeof t["authAddr"] === "string") &&
    SIGNATURES.has(t["signature"]) &&
    t["note"] instanceof Uint8Array &&
    (tr === null || isTransfer(tr)) &&
    Array.isArray(inner) &&
    inner.every((i) => isIndexed(i, depth + 1))
  );
}

function isTransfer(tr: unknown): tr is AvmAssetTransfer {
  return (
    isObject(tr) &&
    typeof tr["assetId"] === "bigint" &&
    typeof tr["receiver"] === "string" &&
    typeof tr["amount"] === "bigint" &&
    (tr["closeTo"] === null || typeof tr["closeTo"] === "string") &&
    typeof tr["closeAmount"] === "bigint" &&
    (tr["assetSender"] === null || typeof tr["assetSender"] === "string")
  );
}

/** A reference in the form `reference` writes it. */
function isRef(ref: unknown): ref is AvmRef {
  return (
    isObject(ref) &&
    typeof ref["network"] === "string" &&
    NETWORK.test(ref["network"]) &&
    isTxid(ref["txid"]) &&
    isRound(ref["firstValid"]) &&
    isRound(ref["lastValid"]) &&
    normalHash(ref["h"] as AtrHash) !== null &&
    isAlgorandAddress(ref["sender"]) &&
    isAlgorandAddress(ref["signer"]) &&
    isAlgorandAddress(ref["payee"]) &&
    (ref["position"] === undefined || isAtIssue(ref["position"], ref["network"]))
  );
}

/** The items a position carries that the search could not decode, where it carries any: each a non-empty id. */
function undecodedForm(c: Record<string, unknown>): boolean {
  const u = c["undecoded"];
  return u === undefined || (Array.isArray(u) && u.every((t) => typeof t === "string" && t !== ""));
}

/**
 * A position of the listing, where the reference states no position, in the form `AvmSearch` states: the round it is
 * read through; a sub-range's top and `next` token where given, the top past that round, as the search writes it, so
 * that a search position given never moves the search back; no `walked`, which only the walk writes; and the items it
 * could not decode.
 */
function isListing(c: unknown): c is AvmSearch {
  return (
    isObject(c) &&
    c["walked"] === undefined &&
    typeof c["through"] === "bigint" &&
    c["through"] >= -1n &&
    (c["top"] === undefined || (typeof c["top"] === "bigint" && c["top"] > c["through"])) &&
    (c["next"] === undefined || typeof c["next"] === "string") &&
    undecodedForm(c)
  );
}

/** What a walk's position carries of the entry that consumed the id, in the form the walk writes it. */
function isConsumer(c: unknown, span: Span, ref: AvmRef, walked: bigint): c is NonNullable<AvmWalk["consumer"]> {
  if (!isObject(c)) return false;
  const { round, read } = c;
  if (typeof round !== "bigint" || round < 1n || round < BigInt(ref.firstValid) || round > BigInt(ref.lastValid) || round > walked || !span.holds(round)) return false;
  if (read === undefined) return true;
  if (!isObject(read)) return false;
  const { carries, party, kind, account, moved, signer, authority } = read;
  return (
    typeof carries === "boolean" &&
    (party === "payer" || party === "payee" || party === "other") &&
    (kind === "same" || kind === "other") &&
    (account === "payee" || account === "other" || account === "none") &&
    typeof signer === "string" &&
    typeof authority === "string" &&
    (moved === undefined || (Array.isArray(moved) && moved.every((m) => isObject(m) && [m["asset"], m["amount"], m["to"], m["transaction"], m["place"]].every((x) => typeof x === "string"))))
  );
}

/**
 * A position of the walk, where the reference states a position, in the form `AvmWalk` states and as the walk writes it
 * for this reference: `for` this payment's, and `check` the position's own, so that one made for another payment, or
 * under another stated position, or edited in a member is refused; a round the walk writes a position at (`Span.holds`),
 * so that a search position given never moves the walk back or into rounds it skips; `consumer`, where given, at a round
 * of the id's validity at or before it, where the walk can have read; `end`, where given, at or past it; no `through`,
 * which only the listing writes; and the items it could not decode. A position forged in that form, its digests made
 * again, is not told from the walk's own: the read trusts the position the caller carries back.
 */
function isWalk(c: unknown, span: Span, ref: AvmRef): c is AvmWalk {
  if (!isObject(c) || c["through"] !== undefined) return false;
  const { walked, consumer, end, check, ...rest } = c;
  return (
    c["for"] === forOf(ref) &&
    check === digestOf({ ...rest, walked, consumer, end }) &&
    typeof walked === "bigint" &&
    span.holds(walked) &&
    (consumer === undefined || isConsumer(consumer, span, ref, walked)) &&
    (end === undefined || (typeof end === "bigint" && end >= walked)) &&
    undecodedForm(c)
  );
}
