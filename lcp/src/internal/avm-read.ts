/**
 * The read of `x402/exact/algorand`, as the profiles `read-status` and `x402/exact/algorand/note` state it: the lookup of
 * the transaction id, the history, and the search for H over the payer's transactions. `../avm.ts` exports it as
 * `avmStatus`; no entry point exports this module.
 */
import type { AtrHash } from "../core.js";
import { toLcpString } from "../core.js";
import { isObject, normalHash } from "../fields.js";
import type { AvmAssetTransfer, AvmIndexed, AvmPage, AvmReader, AvmRef, AvmSearch, AvmStatus } from "../avm.js";
import { ALGORAND } from "./data/algorand.js";
import { isAlgorandAddress } from "./avm.js";
import { decide, type Facts, type Ledger, type Moved, type StatusQuery, type Undecoded, type UnreadableReason } from "./read.js";

/**
 * lcp's own resource bound on one read: the search for H reads at most 32 pages of the payer's transactions in one
 * call, and an answer that stops there carries the search's position, from which the next call resumes.
 */
export const AVM_SEARCH_PAGES = 32;
/** The deepest nesting of inner transactions the read takes in an Indexer answer, as `MSGPACK_MAX_DEPTH` bounds an entry. */
const MAX_INNER_DEPTH = 32;
const ID = "x402/exact/algorand" as const;
const ENCODER = new TextEncoder();
/** A transaction id as `reference` writes it: 52 base32 characters, the last holding one bit and four zero bits. */
const TXID = /^[A-Z2-7]{51}[AQ]$/;
const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const isTxid = (t: unknown): t is string => typeof t === "string" && TXID.test(t);
const isRound = (s: unknown): boolean => typeof s === "string" && DECIMAL.test(s) && BigInt(s) < 1n << 64n;

/** A rejected read: a `ReaderError` by its kind, anything else `transport`. */
function rejected(e: unknown): UnreadableReason {
  const kind = e instanceof Error && e.name === "ReaderError" ? (e as { kind?: unknown }).kind : undefined;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

/** The Indexer's ledger: one mark, and positions ordered by round. */
const AVM_LEDGER: Ledger<bigint, "final"> = {
  coverage: ALGORAND[ID].coverage,
  final: "final",
  markOrder: () => 0,
  positionOrder: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
};

type Seen = Facts<bigint, "final", AvmSearch>["seen"][number];
type Query = StatusQuery<AvmRef, bigint, "final", AvmSearch>;
const unreadable = (reason: UnreadableReason): AvmStatus => ({ state: "unreadable", reason, foreign: [] });

/**
 * The read of the payment, as the profiles `read-status` and `x402/exact/algorand/note` answer it. The transaction id
 * is the single-use value: a transaction confirmed under it is the act asked about, or consumed it as another. An id
 * the Indexer holds none of is counted unconsumed only by that lookup and by the search for H, which an Indexer behind
 * the round the id landed in, or one that left it out, answers alike (`fromSearch`): so wherever the id is not found,
 * before `lastValid` as past it, and wherever it landed as another act, the search for H decides, and the read never
 * answers `instrument-live`, which `decide` answers `absence-unproven` where the search is read whole and
 * `search-incomplete` where it is not (read-status rule 22; the profile's rule 14). Absence is read only where the Indexer is declared archival or answers the header at the
 * position the caller gives, and `history-gap` otherwise. A page that ends the search keeps what was read: `pending`,
 * `search-incomplete`, at that page where the search moved on from the position the call began from, and otherwise
 * `unreadable` by the read's reason unless what was read decides, `history-gap` for a page the Indexer answers from
 * behind the round it asks; the lookup of the id, made before the search, moves it nowhere, and the transaction it
 * finds answers through `decide` (read-status rule 19). A search read whole proves no absence: the account's pages are
 * an index's listing, which an Indexer can answer short without saying so, one that prunes old transactions and keeps
 * their block headers among them, and which no witness shows whole; so where it would answer `failed`,
 * `instrument-unused` or `instrument-consumed`, `decide` answers `pending`, `absence-unproven` (the profile's rule 16).
 */
export async function avmRead(ref: AvmRef, reader: AvmReader, query: Query): Promise<AvmStatus> {
  if (!isRef(ref)) return unreadable("unparseable");
  const lastValid = BigInt(ref.lastValid);
  if (!isObject(query)) return unreadable("unparseable");
  const after = query.after;
  if (after !== undefined && (typeof after !== "bigint" || after < 0n)) return unreadable("unparseable");
  const cursor = query.search;
  if (cursor !== undefined && !isCursor(cursor)) return unreadable("unparseable");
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
  const seenOf = (t: AvmIndexed): Seen => classify(t, ref, givenIds);

  let look: Awaited<ReturnType<AvmReader["transaction"]>>;
  try {
    look = await reader.transaction(ref.txid);
  } catch (e) {
    return unreadable(rejected(e));
  }
  if (!isObject(look) || typeof look.currentRound !== "bigint") return unreadable("unparseable");
  const found = look.found;
  if (found !== null && (!isIndexed(found) || found.id !== ref.txid)) return unreadable("unparseable");
  const seen: Seen[] = [];
  if (found !== null) seen.push({ ...seenOf(found), carries: sameBytes(found.note, carrier) });
  // The Indexer serves confirmed rounds alone, so its round is both the final mark and the latest head: one read gives
  // the value at both. No read shows the id's state: an id not found is counted unconsumed only by that lookup and the
  // search for H, which an Indexer behind the round it landed in, or one that left it out, answers alike, so the value
  // is counted from the search (`fromSearch`), and is read unconsumed only where that search proves absence, which it
  // never does here (read-status rules 22 and 25).
  const consumed = found !== null;
  const value = { consumed, lapsed: !consumed && look.currentRound > lastValid, mark: "final", head: { consumed }, fromSearch: true } as const;
  const asked = query.act === "agreement" ? "agreement" : "payment";
  const isAct = (x: Seen): boolean =>
    x.carries && x.party === "payer" && x.kind === "same" && x.given !== true && (asked === "agreement" || x.account === "payee");
  const before = found !== null && after !== undefined && found.confirmedRound <= after;
  // The search runs wherever the id is not found, its validity passed or not, since nothing else reads the id
  // unconsumed; and where it landed as a transaction that is not the act asked about.
  const needSearch = found === null || (!before && !isAct(seen[0]!));

  if (needSearch) {
    let history = reader.archival === true;
    if (!history && after !== undefined) {
      try {
        history = (await reader.header(after)) === true;
      } catch (e) {
        return unreadable(rejected(e));
      }
    }
    if (!history) return unreadable("history-gap");
  }

  // Where no search runs, a position the caller gave is carried back unchanged, for the next call to take.
  let search: { whole: boolean; at?: AvmSearch } = cursor === undefined ? { whole: false } : { whole: false, at: cursor };
  let undecoded: Undecoded[] = [];
  let ended: UnreadableReason | undefined;
  if (needSearch) {
    const from: AvmSearch = cursor ?? { through: after ?? -1n };
    const read = await searchFor(ref, reader, carrier, from, look.currentRound);
    for (const t of read.hits) {
      if (t.root.id === ref.txid && found !== null && t.inner === undefined) continue;
      if (t.inner === undefined) seen.push({ ...seenOf(t.root), consumed: t.root.id === ref.txid });
      else seen.push(innerSeen(t.root, t.inner, t.path!, ref, givenIds));
    }
    undecoded = read.undecoded;
    search = { whole: read.whole, at: read.at };
    ended = read.ended;
  }
  const facts = {
    seen,
    value,
    search,
    history: true,
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(ended === undefined ? {} : { ended }),
  };
  return decide(facts, query, AVM_LEDGER) as AvmStatus;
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
    isTxid(ref["txid"]) &&
    isRound(ref["lastValid"]) &&
    normalHash(ref["h"] as AtrHash) !== null &&
    isAlgorandAddress(ref["sender"]) &&
    isAlgorandAddress(ref["signer"]) &&
    isAlgorandAddress(ref["payee"])
  );
}

/**
 * A search position of the form `AvmSearch` states: the round it is read through; a sub-range's top and `next` token
 * where given, the top past that round, as the search writes it, so that a position given never moves the search back;
 * and, where it carries them, the items the search could not decode, each a non-empty id.
 */
function isCursor(c: unknown): c is AvmSearch {
  const u = isObject(c) ? c["undecoded"] : undefined;
  return (
    isObject(c) &&
    typeof c["through"] === "bigint" &&
    c["through"] >= -1n &&
    (c["top"] === undefined || (typeof c["top"] === "bigint" && c["top"] > c["through"])) &&
    (c["next"] === undefined || typeof c["next"] === "string") &&
    (u === undefined || (Array.isArray(u) && u.every((t) => typeof t === "string" && t !== "")))
  );
}

