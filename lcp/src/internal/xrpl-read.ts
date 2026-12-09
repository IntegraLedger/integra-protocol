/**
 * The read of an XRPL payment, opening or channel, as the profile `read-status` answers it. A payment is found by its
 * instrument, the payer's `Account` with the signed `Sequence` or `TicketSequence`, never by a hash, which only helps
 * to look: the read takes the presented transaction by its hash, reads the instrument at the validated ledger and at
 * the current one, and searches the payer's `account_tx` from the issue ledger to the latest validated ledger
 * (`XrplServer.validated`) for every transaction that carries H or took the instrument. A channel at coverage `none` is
 * found by the `PaymentChannelCreate` that made its `PayChannel` entry. The public names are re-exported by `../xrpl.ts`.
 */
import { hashEquals, type AtrHash } from "../core.js";
import { isObject, normalHash } from "../fields.js";
import { isRefusal } from "../refusal.js";
import {
  decide,
  type Facts,
  type Moved,
  type OtherAct,
  type Seen,
  type Undecoded,
  type UnreadableReason,
} from "./read.js";
import {
  decodeBlob,
  isXrplNetwork,
  isXrplQuery,
  lcpMemoOf,
  mppInvoiceId,
  networkId,
  rejectedAs,
  signedBodyOf,
  signedOf,
  x402InvoiceId,
  xrplLedger,
  type XrplAmount,
  type XrplChannelEntry,
  type XrplCursor,
  type XrplLanded,
  type XrplLedgerName,
  type XrplNetwork,
  type XrplPage,
  type XrplQuery,
  type XrplReached,
  type XrplReader,
  type XrplRef,
  type XrplServer,
  type XrplSigned,
  type XrplStatus,
  type XrplTxJson,
} from "./xrpl.js";
import { xrplChannelId } from "./xrpl-session.js";

/**
 * The most `account_tx` pages one read takes, and the most `tx` ranges the lookup of a payment presented by its hash
 * alone asks: lcp's own bound on the calls a read makes. A search with pages or ranges left answers `pending`,
 * `search-incomplete`, with the position the next read resumes from (`XrplCursor`).
 */
export const XRPL_MAX_PAGES = 16;

/** The form in which a pairing carries H: x402's `InvoiceID` digest, MPP's `InvoiceID`, or an opening's one LCP memo. */
export type XrplForm = "x402" | "mpp" | "memo";

const TYPE_OF: { readonly [f in XrplForm]: string } = { x402: "Payment", mpp: "Payment", memo: "PaymentChannelCreate" };
const HASH256 = /^[0-9A-Fa-f]{64}$/;
const RANGE = /^([0-9]{1,10})(?:-([0-9]{1,10}))?$/;

/** A read that established nothing, with its reason. */
class Unreadable {
  constructor(readonly reason: UnreadableReason) {}
}

/** A reader's call, whose rejection is unreadable by `rejectedAs`. */
async function call<T>(f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    throw new Unreadable(rejectedAs(e));
  }
}

function unparseable(): never {
  throw new Unreadable("unparseable");
}

const isIndex = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/** `server_info`, held to the form of the members the read takes. */
async function serverOf(reader: XrplReader): Promise<XrplServer> {
  const s = await call(() => reader.server());
  if (!isObject(s) || !isIndex(s.validated) || typeof s.completeLedgers !== "string") unparseable();
  if (s.networkId !== undefined && !isIndex(s.networkId)) unparseable();
  return s;
}

/** `complete_ledgers` as ranges, each `[first, last]`; `"empty"` is none. Another form is `unparseable`. */
export function completeRanges(text: string): [number, number][] {
  if (text === "empty") return [];
  const out: [number, number][] = [];
  for (const part of text.split(",")) {
    const m = RANGE.exec(part);
    if (m === null) unparseable();
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (b < a) unparseable();
    out.push([a, b]);
  }
  return out;
}

/** Whether the ranges hold every ledger from `from` to `to`, adjacent ranges joined. */
export function holds(ranges: readonly [number, number][], from: number, to: number): boolean {
  if (to < from) return true;
  const sorted = [...ranges].sort((x, y) => x[0] - y[0]);
  let reach = from - 1;
  for (const [a, b] of sorted) {
    if (a > reach + 1) {
      if (a <= from) reach = b;
      else if (reach >= from - 1) break;
      continue;
    }
    if (b > reach) reach = b;
  }
  return sorted.some(([a]) => a <= from) && reach >= to;
}

/**
 * An amount as rippled writes it, as what moved: XRP in drops, an issued currency as `CUR:issuer`, an MPT by its id,
 * named by the transaction it was read from. A Payment delivers one amount to its one `Destination` and a
 * PaymentChannelCreate makes one deposit, so its place is the whole transaction, and no `place` is stated; an inner
 * `Batch` payment is named by its own inner transaction.
 */
function movedOf(amount: XrplAmount | undefined, to: string | undefined, transaction: string): Moved | undefined {
  if (to === undefined) return undefined;
  if (typeof amount === "string") return /^[0-9]{1,20}$/.test(amount) ? { asset: "XRP", amount, to, transaction } : undefined;
  if (!isObject(amount) || typeof amount.value !== "string") return undefined;
  if ("mpt_issuance_id" in amount && typeof amount.mpt_issuance_id === "string") {
    return { asset: amount.mpt_issuance_id, amount: amount.value, to, transaction };
  }
  if ("currency" in amount && typeof amount.currency === "string" && typeof amount.issuer === "string") {
    return { asset: `${amount.currency}:${amount.issuer}`, amount: amount.value, to, transaction };
  }
  return undefined;
}

/**
 * A PaymentChannelCreate's deposit: its channel's `Destination` recorded as the beneficiary beside `to`, and the channel
 * as the contract, by the id XRPL derives from the create's `Account`, `Destination` and sequence (or ticket), where
 * that derives.
 */
function deposited(m: Moved | undefined, tx: XrplTxJson): Moved | undefined {
  if (m === undefined) return undefined;
  const seq = tx["Sequence"] === 0 ? tx["TicketSequence"] : tx["Sequence"];
  const id = typeof tx["Destination"] === "string" && typeof seq === "number" ? xrplChannelId(tx.Account, tx["Destination"], seq) : undefined;
  return { ...m, ...(id === undefined || isRefusal(id) ? {} : { contract: id }), beneficiary: m.to };
}

/**
 * Whether a Payment sets `tfPartialPayment` (131072, ripple-binary-codec 2.11.0 `dist/enums/definitions.json` L5283),
 * by which its payer let it deliver less than its `Amount`.
 */
function partialPayment(tx: XrplTxJson): boolean {
  const flags = tx["Flags"];
  return typeof flags === "number" && Number.isInteger(flags) && (flags & 131072) !== 0;
}

/** The authority a transaction acted under, beside its signer: its `Signers`, its `Delegate`, or its `Batch`. */
function authorityOf(tx: XrplTxJson, landed: XrplLanded): string | undefined {
  if (Array.isArray(tx["Signers"])) {
    const accounts = (tx["Signers"] as unknown[]).map((s) =>
      isObject(s) && isObject(s["Signer"]) ? String((s["Signer"] as { Account?: unknown }).Account) : "?",
    );
    return `Signers ${accounts.join(",")}`;
  }
  if (typeof tx["Delegate"] === "string") return `Delegate for ${tx.Account}`;
  if (typeof landed.parent === "string") return `inner Batch of ${landed.parent.toUpperCase()}`;
  return undefined;
}

/**
 * What one read classifies a transaction against: the pairing's form, H, the payee, the instrument, the others, and
 * the comparison of a transaction, by its hash and its signed body, with the payment presented.
 */
interface Context {
  readonly form: XrplForm;
  readonly h: AtrHash;
  readonly x402: string;
  readonly payee: string;
  readonly signed: XrplSigned;
  readonly others: readonly OtherAct<XrplRef>[];
  readonly presented: (hash: string, body: string | undefined) => "yes" | "no" | "unshown";
}

function sameInstrument(tx: XrplTxJson, signed: XrplSigned): boolean {
  if (tx.Account !== signed.account) return false;
  return signed.ticket !== undefined
    ? tx["Sequence"] === 0 && tx["TicketSequence"] === signed.ticket
    : signed.sequence !== 0 && tx["Sequence"] === signed.sequence;
}

function givenBy(others: readonly OtherAct<XrplRef>[], tx: XrplTxJson, hash: string): boolean {
  return others.some((o) => {
    if (!isObject(o)) return false;
    if ("transaction" in o) return typeof o.transaction === "string" && o.transaction.toUpperCase() === hash;
    const r = (o as { ref?: unknown }).ref;
    if (!isObject(r)) return false;
    const ref = r as Partial<XrplRef>;
    if (typeof ref.transaction === "string" && ref.transaction.toUpperCase() === hash) return true;
    return isObject(ref.signed) && sameInstrument(tx, ref.signed as XrplSigned);
  });
}

/** The result of a transaction in a ledger: `tesSUCCESS`, or a `tec` code; any other is no ledger's. */
function resultOf(result: unknown): Seen<number, XrplReached>["result"] | undefined {
  if (result === "tesSUCCESS") return "succeeded";
  return typeof result === "string" && /^tec[A-Z_]+$/.test(result) ? "failed" : undefined;
}

/**
 * A transaction as the read classifies it against the context: undefined where it neither carries H, nor took the
 * instrument, nor is `named`; `"undecodable"` where its blob does not decode, its answer is not of its form, or its
 * result is no ledger's.
 */
async function classify(
  ctx: Context,
  landed: XrplLanded,
  named: string | undefined,
): Promise<Seen<number, XrplReached> | "undecodable" | undefined> {
  const l = landed;
  if (typeof l.blob !== "string" || typeof l.validated !== "boolean") return "undecodable";
  if (l.ledgerIndex !== undefined && !isIndex(l.ledgerIndex)) return "undecodable";
  const result = resultOf(l.result);
  if (result === undefined) return "undecodable";
  const d = await decodeBlob(l.blob);
  if (isRefusal(d)) {
    if (d.code === "xrpl/peer-missing") unparseable();
    return "undecodable";
  }
  const { tx, hash } = d;
  const invoice = typeof tx.InvoiceID === "string" ? tx.InvoiceID.toUpperCase() : undefined;
  const memo = lcpMemoOf(tx);
  const byForm: { [f in XrplForm]: boolean } = {
    x402: invoice === ctx.x402,
    mpp: invoice === mppInvoiceId(ctx.h),
    memo: !isRefusal(memo) && hashEquals(memo, ctx.h),
  };
  const carries = byForm.x402 || byForm.mpp || byForm.memo;
  const consumed = sameInstrument(tx, ctx.signed);
  if (!carries && !consumed && hash !== named) return undefined;
  const delegate = typeof tx["Delegate"] === "string" ? (tx["Delegate"] as string) : undefined;
  const party = tx.Account === ctx.payee || delegate === ctx.payee ? "payee" : tx.Account === ctx.signed.account ? "payer" : "other";
  const destination = typeof tx["Destination"] === "string" ? (tx["Destination"] as string) : undefined;
  let moved: Moved[] | undefined = [];
  if (result === "succeeded") {
    const m =
      tx.TransactionType === "PaymentChannelCreate"
        ? deposited(movedOf(tx["Amount"] as XrplAmount, destination, hash), tx)
        : tx.TransactionType === "Payment"
          ? movedOf(l.delivered, destination, hash)
          : undefined;
    moved = m === undefined ? undefined : [tx.TransactionType === "Payment" && partialPayment(tx) ? { ...m, partial: true } : m];
  }
  const authority = authorityOf(tx, l);
  return {
    transaction: hash,
    ...(l.ledgerIndex === undefined ? {} : { position: l.ledgerIndex }),
    mark: l.validated ? "validated" : "current",
    result,
    consumed,
    carries,
    party,
    kind: tx.TransactionType === TYPE_OF[ctx.form] && byForm[ctx.form] ? "same" : "other",
    account: destination === undefined ? "none" : destination === ctx.payee ? "payee" : "other",
    ...(givenBy(ctx.others, tx, hash) ? { given: true } : {}),
    presented: ctx.presented(hash, await signedBodyOf(tx)),
    ...(moved === undefined ? {} : { moved }),
    signer: delegate ?? tx.Account,
    ...(authority === undefined ? {} : { authority }),
  };
}

/**
 * What a search read: whether it read its range whole, where the next read resumes where it did not, whether it
 * covered `from`, the items it could not decode, in the order it met them, and, where a read ended it, that read's
 * reason (`ended`).
 */
interface Searched {
  readonly whole: boolean;
  readonly at?: number;
  readonly covered: boolean;
  readonly undecoded: Undecoded[];
  readonly ended?: UnreadableReason;
}

/**
 * `account_tx` of `account` from `from` to `to`, page by page, at most `XRPL_MAX_PAGES`, each transaction handed to
 * `take`, which answers false for one it cannot decode: that one is named by its hash, and the search reads on past it
 * (read-status rule 19). Whole where no marker is left and the pages reached `to`; not whole, the search resumes from
 * the ledger after the last a page covered, or, where pages are left, the ledger of the last transaction read. A page
 * the server fails, or answers out of its form (`isPage`), ends the search, the pages read standing, at the ledger of
 * the last transaction read, or at `from` where it read none, with the read's reason (`ended`), so that the next call
 * reads that page again (read-status rule 19). `covered`: the pages began at or before `from`.
 */
async function searchAccount(
  reader: XrplReader,
  account: string,
  from: number,
  to: number,
  take: (landed: XrplLanded) => Promise<boolean>,
): Promise<Searched> {
  const undecoded: Undecoded[] = [];
  if (to < from) return { whole: true, covered: true, undecoded };
  let marker: unknown;
  let last = from;
  let covered = true;
  for (let pages = 1; ; pages++) {
    let page: XrplPage;
    try {
      page = await call(() => reader.accountTx(account, { min: from, max: to }, marker));
    } catch (e) {
      // The pages read stand: a page the server fails holds the search where the bound holds it, so a server that serves
      // fewer pages a call than the search needs still moves it on.
      return { whole: false, at: last, covered, undecoded, ended: (e as Unreadable).reason };
    }
    // So does a page out of its form: the answer does not turn on whether the reader rejects it or passes it on.
    if (!isPage(page)) return { whole: false, at: last, covered, undecoded, ended: "unparseable" };
    if (page.min > from) covered = false;
    for (const l of page.transactions) {
      const at = isIndex(l.ledgerIndex) ? l.ledgerIndex : undefined;
      if (at !== undefined && at > last) last = at;
      if (!(await take(l))) undecoded.push({ transaction: l.hash.toUpperCase() });
    }
    marker = page.marker;
    if (marker === undefined) {
      return page.max >= to
        ? { whole: true, covered, undecoded }
        : { whole: false, at: page.max + 1, covered, undecoded };
    }
    if (pages >= XRPL_MAX_PAGES) return { whole: false, at: last, covered, undecoded };
  }
}

/**
 * A page of `account_tx` of its form: the ledgers it covered, and each transaction named by a hash of 64 hex digits,
 * with its blob and its result as strings, `validated` a boolean, and its ledger index, where given, an index. A
 * transaction out of that form is no item the search could not decode by what it holds: the page is out of the
 * reader's form, and ends the search so that the next call reads it again (read-status rule 19).
 */
function isPage(page: unknown): page is XrplPage {
  if (!isObject(page) || !Array.isArray(page.transactions) || !isIndex(page.min) || !isIndex(page.max)) return false;
  return (page.transactions as unknown[]).every(
    (t) =>
      isObject(t) &&
      typeof t["hash"] === "string" &&
      HASH256.test(t["hash"]) &&
      typeof t["blob"] === "string" &&
      typeof t["result"] === "string" &&
      typeof t["validated"] === "boolean" &&
      (t["ledgerIndex"] === undefined || isIndex(t["ledgerIndex"])),
  );
}

/** The single-use value read at one ledger: consumed or not, and the ledger it was read at; undefined: no account. */
async function valueAt(
  reader: XrplReader,
  signed: XrplSigned,
  ledger: XrplLedgerName,
): Promise<{ consumed: boolean; ledgerIndex: number } | undefined> {
  if (signed.ticket !== undefined) {
    const t = await call(() => reader.ticket(signed.account, signed.ticket!, ledger));
    if (!isObject(t) || typeof t.present !== "boolean" || !isIndex(t.ledgerIndex)) unparseable();
    return { consumed: !t.present, ledgerIndex: t.ledgerIndex };
  }
  const a = await call(() => reader.accountInfo(signed.account, ledger));
  if (!isObject(a) || !isIndex(a.ledgerIndex)) unparseable();
  if ("notFound" in a) return undefined;
  if (!isIndex(a.sequence)) unparseable();
  return { consumed: a.sequence > signed.sequence, ledgerIndex: a.ledgerIndex };
}

/**
 * The single-use value as `decide` takes it, read at the validated ledger and at the current one, the latest head the
 * server serves (`head`): consumed or lapsed past the signed `LastLedgerSequence` at the validated ledger, at the mark
 * `validated`; else lapsed at the current ledger only, read there, `current`, which is no mark; else unconsumed and
 * live. Undefined where the validated ledger shows no account for the payer: deleted or never funded, which gives no
 * read of the value as unconsumed, since a deleted account may have taken it.
 */
async function valueOf(reader: XrplReader, signed: XrplSigned): Promise<Facts<number, XrplReached>["value"]> {
  const lapsed = (at: number): boolean => signed.lastLedgerSequence !== null && at > signed.lastLedgerSequence;
  const v = await valueAt(reader, signed, "validated");
  if (v === undefined) return undefined;
  if (v.consumed) return { consumed: true, lapsed: lapsed(v.ledgerIndex), mark: "validated" };
  const c = await valueAt(reader, signed, "current");
  const head = c === undefined ? {} : { head: { consumed: c.consumed } };
  if (lapsed(v.ledgerIndex)) return { consumed: false, lapsed: true, mark: "validated", ...head };
  if (c !== undefined && !c.consumed && lapsed(c.ledgerIndex)) return { consumed: false, lapsed: true, mark: "current", ...head };
  return { consumed: false, lapsed: false, mark: "validated", ...head };
}

function isSigned(s: unknown): s is XrplSigned {
  if (!isObject(s)) return false;
  const v = s as Partial<XrplSigned>;
  return (
    typeof v.account === "string" &&
    Number.isSafeInteger(v.sequence) &&
    (v.ticket === undefined || Number.isSafeInteger(v.ticket)) &&
    (v.lastLedgerSequence === null || Number.isSafeInteger(v.lastLedgerSequence)) &&
    typeof v.body === "string"
  );
}

/** A reference of the form `reference` writes, with the issue ledger the caller adds. */
function isRef(ref: unknown): ref is XrplRef {
  if (!isObject(ref)) return false;
  const r = ref as Partial<XrplRef>;
  return (
    isXrplNetwork(r.network) &&
    typeof r.transaction === "string" &&
    HASH256.test(r.transaction) &&
    normalHash(r.h) !== null &&
    typeof r.payee === "string" &&
    isIndex(r.fromLedger) &&
    (r.signed === undefined || isSigned(r.signed))
  );
}

function unreadableAnswer(reason: UnreadableReason): XrplStatus {
  return { state: "unreadable", reason, foreign: [] };
}

/**
 * The query with each other act given by its transaction, and each item its search position carries that the search
 * could not decode, spelled as the read names transactions, in upper case.
 */
function normalised<Ref>(query: XrplQuery<Ref>): XrplQuery<Ref> {
  const carried = query.search?.undecoded;
  const search = carried === undefined ? query.search : { ...query.search!, undecoded: carried.map((t) => t.toUpperCase()) };
  if (!Array.isArray(query.others)) return search === undefined ? query : { ...query, search };
  const others = query.others.map((o) =>
    isObject(o) && "transaction" in o && typeof o.transaction === "string" ? { transaction: o.transaction.toUpperCase() } : o,
  );
  return { ...query, ...(search === undefined ? {} : { search }), others };
}

/**
 * A search position of the form `XrplCursor` states: a ledger index; either, where it names one, a transaction's hash,
 * or the mark of the lookup of a payment presented by its hash alone; and, where it carries them, the items the search
 * could not decode, each a transaction's hash.
 */
function isCursor(c: unknown): c is XrplCursor {
  if (!isObject(c)) return false;
  const v = c as Partial<XrplCursor>;
  const u: unknown = v.undecoded;
  if (u !== undefined && !(Array.isArray(u) && u.every((t) => typeof t === "string" && HASH256.test(t)))) return false;
  if (v.lookup !== undefined) return v.lookup === true && v.found === undefined && isIndex(v.ledger);
  return isIndex(v.ledger) && (v.found === undefined || (typeof v.found === "string" && HASH256.test(v.found)));
}

/**
 * The checks every read makes before it calls: the query and its search position, the reference, the reader and its
 * network.
 */
function precheck(query: unknown, refOk: boolean, reader: unknown, network: XrplNetwork | undefined): XrplStatus | undefined {
  if (!isXrplQuery(query) || !refOk) return unreadableAnswer("unparseable");
  if (query.search !== undefined && !isCursor(query.search)) return unreadableAnswer("unparseable");
  const r = reader as { network?: unknown } | null;
  if (typeof r !== "object" || r === null || !isXrplNetwork(r.network)) return unreadableAnswer("unparseable");
  if (r.network !== network) return unreadableAnswer("chain-mismatch");
  return undefined;
}

/** The widest ledger range rippled searches by `tx`, `max_ledger` less `min_ledger` (rippled 3.4.1, `Tx.cpp`). */
const TX_MAX_RANGE = 1000;

/**
 * What the lookup of a payment presented by its hash alone gives: the transaction, or the ranges it showed it absent
 * from, and, where a read ended it, that read's reason (`ended`).
 */
type Looked =
  | { readonly landed: XrplLanded; readonly at: number; readonly after: boolean }
  | { readonly notFound: true; readonly whole: boolean; readonly at?: number; readonly ended?: UnreadableReason };

/**
 * The lookup of a payment presented by its hash alone: `tx` by the hash, asked from `from` to `to` in ranges of at most
 * `TX_MAX_RANGE` ledgers past their first, as rippled refuses a wider one (`excessiveLgrRange`), at most
 * `XRPL_MAX_PAGES` a read. rippled finds a transaction by its hash whatever ledger holds it, and where it finds none
 * states whether it holds every ledger of the range asked (`searchedAll`; rippled's `getTransaction`,
 * `src/xrpld/app/rdb/backend/detail/Node.cpp`), so the ranges answered so show it in no ledger they cover. It ends at
 * the first answer that finds the transaction (`at`, the range's first ledger; `after`, whether a range before it was
 * answered), or not whole at a range's first ledger, from which the next call asks it again (read-status rule 19): a
 * range left at the bound; a range the server answers not found without `searchedAll`, `history-gap` where
 * `complete_ledgers` (`ranges`) does not hold it, and with no reason where it does, as a reader answers for a
 * transaction the server knows that no validated ledger holds yet; and a range the server fails, by its rejection, or
 * answers out of its form, `unparseable`. Where `to` is below `from`, no ledger is left to search, and the transaction
 * is asked by its hash alone.
 */
async function lookupByHash(
  reader: XrplReader,
  hash: string,
  from: number,
  to: number,
  ranges: readonly [number, number][],
): Promise<Looked> {
  if (to < from) {
    const l = await call(() => reader.tx(hash, null));
    if (!isObject(l)) unparseable();
    return "notFound" in l ? { notFound: true, whole: true } : { landed: l, at: from, after: false };
  }
  for (let a = from, asked = 0; a <= to; a += TX_MAX_RANGE + 1, asked++) {
    if (asked === XRPL_MAX_PAGES) return { notFound: true, whole: false, at: a };
    const range = { min: a, max: Math.min(a + TX_MAX_RANGE, to) };
    let l: unknown;
    try {
      l = await call(() => reader.tx(hash, range));
    } catch (e) {
      return { notFound: true, whole: false, at: a, ended: (e as Unreadable).reason };
    }
    if (!isObject(l) || ("notFound" in l && typeof l["searchedAll"] !== "boolean")) {
      return { notFound: true, whole: false, at: a, ended: "unparseable" };
    }
    if (!("notFound" in l)) return { landed: l as unknown as XrplLanded, at: a, after: asked > 0 };
    if (l["searchedAll"] !== true) {
      return { notFound: true, whole: false, at: a, ...(holds(ranges, range.min, range.max) ? {} : { ended: "history-gap" as const }) };
    }
  }
  return { notFound: true, whole: true };
}

/**
 * Whether a search position is past the one a call began from (read-status rule 19): a position of the search of
 * `account_tx` is past every position of the lookup of a payment presented by its hash alone, which comes before it,
 * and within either, a later ledger is past an earlier one. `found` and `undecoded` carry what the search met, and move
 * it nowhere.
 */
function movedOn(at: XrplCursor, begun: XrplCursor): boolean {
  if ((at.lookup === true) !== (begun.lookup === true)) return begun.lookup === true;
  return at.ledger > begun.ledger;
}

const FULL = xrplLedger("full");
const NONE = xrplLedger("none");

/**
 * The read of a payment or an opening at coverage `full` whose H rides in `form`, as the profile `read-status` answers
 * it. It reads `server_info`; the presented transaction by its hash, a way to look, which, where the payment was
 * presented by its hash alone, names the instrument once found and is otherwise the read: a lookup from the issue
 * ledger, or the ledger of a lookup's search position (`XrplCursor.lookup`), to the validated ledger, asked in ranges
 * rippled serves, at most `XRPL_MAX_PAGES` a call, and read whole where every range is answered not found with each of
 * its ledgers searched; the instrument at the validated ledger and the current one (`account_info`, or the ticket's
 * `ledger_entry`); and the payer's `account_tx` from the issue ledger, or the ledger of the search position the query
 * gives, to the latest validated ledger (`XrplServer.validated`), each page kept as it is read, and the transaction
 * that position names as `found` by its hash (`tx`), unless a page of this read met it. Every position it answers names
 * the transaction that took the instrument, where a page of this read or of an earlier one met it, so that a search
 * resumed across calls answers as one read whole in one call; a `found` transaction the server fails, does not find or
 * answers out of its form leaves the search not whole, and the position carries it on, from the ledger after the
 * validated ledger where the pages read to it. A search position that is not an `XrplCursor` is `unparseable`. Every
 * transaction it meets that carries H in any of the family's forms, took the instrument, or is the presented one, is
 * classified for `decide`: its signer against the payee (an `Account` or `Delegate` that is the payee's) and the payer,
 * its kind by the pairing's type and form, the account its `Destination` names, what it delivered
 * (`meta.delivered_amount`, or a create's `Amount`), and an other act the caller gives, by its transaction or its
 * reference's instrument. The history holds where `complete_ledgers` holds the issue ledger to the validated ledger and
 * the search began at its start; without it a value read consumed or lapsed is no evidence. A transaction whose blob
 * does not decode, or whose result is no ledger's, is named among the items the search could not decode, and the search
 * reads on past it, each position it answers carrying it (read-status rule 19), unless the read names it by its hash:
 * that one ends the read as a failed read does, `unparseable`. A read the server fails or answers out of its form, and
 * a `found` transaction it answers it does not hold (`history-gap`), ends the search, what was read kept (read-status
 * rule 19): where the position the call answers is past the one it began from, the search position given or the
 * search's start, `pending`, `search-incomplete`, at the position of that read; where it is not, the next call would
 * make the reads this one made, and the answer is `unreadable` by the read's reason, unless what was read settles the
 * act, finds it below the mark or answers `before-position`. A search moves on by its ledger: the lookup by the hash
 * presented, made before the search, moves it nowhere, and an act it finds answers as found; the lookup of a payment
 * presented by its hash alone is that read's search until it finds the payment, and every position of its `account_tx`
 * is past every position of that lookup. A `settled` answer states `presented`: the act's signed body against the
 * presented blob's, or, for a payment presented by its hash, whether the act is that transaction. An account the
 * validated ledger does not show, deleted or never funded, gives no read of the value: the search decides, and with no
 * act found the answer is `pending`, `search-incomplete`, never `not-found`. A transaction found in a ledger not yet
 * validated was read at `current`, no mark: an act there is `pending`, `below-mark`. A search read whole proves
 * absence: `account_tx` lists every transaction of the payer's account, a delegated payment (`Delegate`) and an inner
 * `Batch` transaction among them, each taking the account's sequence number or ticket, as rippled 3.4.1 lists them on
 * the XRPL Testnet (`test/fixtures/xrpl-delegated-batch-testnet.json`).
 */
export function xrplPaymentStatus(form: XrplForm) {
  return async (ref: XrplRef, reader: XrplReader, query: XrplQuery<XrplRef>): Promise<XrplStatus> => {
    const fault = precheck(query, isRef(ref), reader, isObject(ref) ? (ref as XrplRef).network : undefined);
    if (fault !== undefined) return fault;
    const presentedHash = ref.transaction.toUpperCase();
    const byHash = ref.signed === undefined;
    // The position the call began from: the search position given, or the search's start, which for a payment presented
    // by its hash alone is its lookup's (read-status rule 19).
    const begun: XrplCursor = query.search ?? (byHash ? { ledger: ref.fromLedger, lookup: true } : { ledger: ref.fromLedger });
    const met = new Map<string, Seen<number, XrplReached>>();
    // Where the lookup of a payment presented by its hash alone answered a range before the one that found it, the
    // position of that range: a read that ends the read after it, before the search, keeps that progress, and the next
    // call asks the lookup again from there and finds the payment before it reads anything.
    let reached: XrplCursor | undefined;
    try {
      const server = await serverOf(reader);
      if (server.networkId !== undefined && server.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
      const ranges = completeRanges(server.completeLedgers);
      let history = holds(ranges, ref.fromLedger, server.validated);
      // A position of the lookup by hash is the read's of a payment presented by its hash alone, and of no other.
      const lookupAt = query.search?.lookup === true ? query.search.ledger : undefined;
      if (lookupAt !== undefined && !byHash) return unreadableAnswer("unparseable");
      // A payment presented by its blob is looked up by its hash alone, a way to look; one presented by its hash alone in
      // the ranges rippled serves, from the issue ledger or the lookup's position, until an answer finds it.
      let looked: Looked;
      if (byHash) looked = await lookupByHash(reader, presentedHash, lookupAt ?? ref.fromLedger, server.validated, ranges);
      else {
        const l = await call(() => reader.tx(presentedHash, null));
        if (!isObject(l)) unparseable();
        looked = "notFound" in l ? { notFound: true, whole: false } : { landed: l, at: ref.fromLedger, after: false };
      }
      if ("landed" in looked && looked.after) reached = { ledger: looked.at, lookup: true };
      let signed = ref.signed;
      if ("landed" in looked && signed === undefined) {
        const d = await decodeBlob(looked.landed.blob);
        if (isRefusal(d) && d.code === "xrpl/peer-missing") unparseable();
        signed = isRefusal(d) || d.hash !== presentedHash ? undefined : await signedOf(d.tx);
        if (signed === undefined) unparseable();
      }
      let value: Facts<number, XrplReached>["value"];
      let search: Facts<number, XrplReached, XrplCursor>["search"];
      let accountShown = true;
      let undecoded: Undecoded[] = [];
      let ended: UnreadableReason | undefined;
      if (signed === undefined) {
        // A payment presented by its hash alone that the lookup did not find: the lookup is the search.
        const l = looked as Extract<Looked, { notFound: true }>;
        search = l.at === undefined ? { whole: l.whole } : { whole: l.whole, at: { ledger: l.at, lookup: true } };
        ended = l.ended;
      } else {
        const ctx: Context = {
          form,
          h: ref.h,
          x402: await x402InvoiceId(ref.h),
          payee: ref.payee,
          signed,
          others: Array.isArray(query.others) ? query.others : [],
          presented: (hash, body) =>
            byHash ? (hash === presentedHash ? "yes" : "no") : body === undefined ? "unshown" : body === ref.signed!.body ? "yes" : "no",
        };
        const take = async (landed: XrplLanded, named?: string): Promise<boolean> => {
          const c = await classify(ctx, landed, named);
          if (c === "undecodable") return false;
          if (c !== undefined && !met.has(c.transaction)) met.set(c.transaction, c);
          return true;
        };
        if ("landed" in looked && !(await take(looked.landed, presentedHash))) unparseable();
        value = await valueOf(reader, signed);
        accountShown = value !== undefined;
        // The search of `account_tx` resumes from its own position; a lookup's position leaves it to begin at the issue
        // ledger, since the payer was unknown until the lookup found the payment.
        const from = query.search !== undefined && lookupAt === undefined ? query.search.ledger : ref.fromLedger;
        const s = await searchAccount(reader, signed.account, from, server.validated, (t) => take(t));
        if (!s.covered) history = false;
        // The transaction a page an earlier call read met that took the instrument, which the range this call resumes
        // from no longer lists: read again by its hash, unless this call met it. One the server fails, answers out of its
        // form or in a form that does not decode, or answers it does not hold, a gap in its history since a page listed
        // it, is unread: the search is not whole, and its position carries it on.
        const carried = query.search?.found?.toUpperCase();
        let unread: UnreadableReason | undefined;
        if (carried !== undefined && !met.has(carried)) {
          let again: Awaited<ReturnType<XrplReader["tx"]>> | undefined;
          try {
            again = await call(() => reader.tx(carried, null));
          } catch (e) {
            unread = (e as Unreadable).reason;
          }
          if (again !== undefined) {
            if (!isObject(again)) unread = "unparseable";
            else if ("notFound" in again) unread = "history-gap";
            else if (!(await take(again))) unread = "unparseable";
          }
        }
        // Each position this call answers carries the transaction that took the instrument, found by any call.
        const found = unread !== undefined ? carried : [...met.values()].find((t) => t.consumed)?.transaction;
        const cursor = (ledger: number): XrplCursor => (found === undefined ? { ledger } : { ledger, found });
        const whole = s.whole && unread === undefined;
        // A search read to its end with that transaction unread resumes after the ledger it read to, never before the
        // ledger it began at.
        const resume = s.at ?? (whole ? undefined : Math.max(from, server.validated + 1));
        search = resume === undefined ? { whole } : { whole, at: cursor(resume) };
        undecoded = s.undecoded;
        // The read that ended the search: a page's, or, where the pages read their range to its end, that transaction's.
        ended = s.ended ?? (s.whole ? unread : undefined);
      }
      if (!history && value !== undefined && (value.consumed || value.lapsed)) value = undefined;
      const facts: Facts<number, XrplReached, XrplCursor> = {
        seen: [...met.values()],
        ...(value === undefined ? {} : { value }),
        search,
        ...(undecoded.length === 0 ? {} : { undecoded }),
        // A read that ended the search where the call began: the next call would make the reads this one made.
        ...(ended !== undefined && search.at !== undefined && !movedOn(search.at, begun) ? { ended } : {}),
        history,
      };
      const answer = decide(facts, normalised(query), FULL);
      // An account the validated ledger does not show gives no read of the value: the search decides, and with no act
      // found the answer is search-incomplete, never not-found, since a deleted account may have taken the value.
      if (!accountShown && answer.state === "pending" && answer.reason === "not-found") {
        return { ...answer, reason: "search-incomplete" };
      }
      return answer;
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      // A read that ended the read before its search, or the transaction the read names by its hash out of form: what
      // was read stands, at the range the lookup reached past the position the call began from, where it reached one,
      // and otherwise unreadable by the read's reason unless what was read decides (read-status rule 19).
      const at = reached ?? begun;
      const facts = { seen: [...met.values()], search: { whole: false, at }, history: false };
      return decide(movedOn(at, begun) ? facts : { ...facts, ended: e.reason }, normalised(query), FULL);
    }
  };
}

/** The read of an in-band opening, `mpp/session/xrpl`: `xrplPaymentStatus` of the opening's one LCP memo. */
export const xrplOpenStatus = /* @__PURE__ */ xrplPaymentStatus("memo");

/** The read of `x402/exact/xrpl`: `xrplPaymentStatus` of x402's `InvoiceID`, the SHA-256 of H's LCP string. */
export const xrplStatus = /* @__PURE__ */ xrplPaymentStatus("x402");

/** The read of `mpp/charge/xrpl`: `xrplPaymentStatus` of MPP's `InvoiceID`, H itself. */
export const xrplChargeStatus = /* @__PURE__ */ xrplPaymentStatus("mpp");

/**
 * The read keys of a channel at coverage `none`: the network, the channel the presented payment names, in upper case,
 * the payer it names, the option's payee, and the ledger index the create must come after, which is the caller's.
 */
export interface XrplChannelRef {
  network: XrplNetwork;
  channel: string;
  payer: string;
  payee: string;
  fromLedger: number;
}

function isChannelRef(ref: unknown): ref is XrplChannelRef {
  if (!isObject(ref)) return false;
  const r = ref as Partial<XrplChannelRef>;
  return (
    isXrplNetwork(r.network) &&
    typeof r.channel === "string" &&
    HASH256.test(r.channel) &&
    typeof r.payer === "string" &&
    typeof r.payee === "string" &&
    isIndex(r.fromLedger)
  );
}

/**
 * The read of a channel at coverage `none`, as the profile `read-status` answers it: the `PayChannel` at the validated
 * ledger (`ledger_entry`); then the `account_tx` of the channel's `Account`, or, where the validated ledger does not
 * show the channel, of the payer the presented payment names, from the ledger the create must come after, or the
 * ledger of the search position the query gives, to the latest validated ledger (`XrplServer.validated`) as
 * `server_info` states it read again after the entry, or as it stated it first where that is later, which on one
 * server reaches the ledger the entry was read at, for the `PaymentChannelCreate` whose metadata creates the channel's entry, or, where the metadata names none, whose `Account`, `Destination` and sequence
 * or ticket give the channel's id. That create is the act where its `Account` is the payer and its `Destination` the
 * payee; one another account opened, or one to another account, took the channel and answers `failed`,
 * `instrument-consumed`; one at or before the query's `after`, `failed`, `before-position`. A channel the validated
 * ledger shows whose create the search, read whole, does not hold is `unreadable`, `history-gap` where the server does
 * not hold the range; where it holds it, the create was made at or before the search's start, so at or before the
 * query's `after` where the search began no later than the ledger after it, `failed`, `before-position`, since
 * `account_tx` lists every transaction of the opener's account, a delegated create and an inner `Batch` create among
 * them. A channel it does not show whose create the search does not hold is
 * `pending`, `not-found`, where the history holds, and `unreadable`, `history-gap` where it does not. `presented` is
 * `yes` where the create's `Account` is the payer the payment names, the create being the one whose metadata made the
 * channel's entry, so on every `settled` answer. The read answers once it finds the create, at coverage `none`, so its
 * search position names no transaction found; a `found` in the position given is not read. A page the server fails or
 * answers out of its form ends the search, the pages read kept (read-status rule 19): `pending`, `search-incomplete`,
 * at the ledger of the last transaction read where that is past the ledger the call began from, the search position's
 * or the one the create must come after, and otherwise `unreadable` by the read's reason, unless the create read
 * settles, is below the mark or answers `before-position`. A search position that is not an `XrplCursor` is
 * `unparseable`.
 */
export async function xrplChannelStatus(
  ref: XrplChannelRef,
  reader: XrplReader,
  query: XrplQuery<XrplChannelRef>,
): Promise<XrplStatus> {
  const fault = precheck(query, isChannelRef(ref), reader, isObject(ref) ? (ref as XrplChannelRef).network : undefined);
  if (fault !== undefined) return fault;
  if (query.search?.lookup !== undefined) return unreadableAnswer("unparseable");
  try {
    const first = await serverOf(reader);
    if (first.networkId !== undefined && first.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
    const channel = ref.channel.toUpperCase();
    const entry = await call(() => reader.channel(channel, "validated"));
    if (typeof entry !== "object" || entry === null) unparseable();
    // The entry was read at the validated ledger of that call, which may be later than `first.validated`: a create
    // validated between the two calls is shown by the entry and lies past `first.validated`. On one server, whose
    // validated ledger does not go back, `server_info` read again after the entry states a validated ledger no earlier
    // than the entry's, so the search and the history it is held to end at or past the ledger the entry was read at.
    // Behind a balancer whose second `server_info` reaches a node behind the one that read the entry, the race stays:
    // the entry names no ledger to search to. The search never ends before the first answer's validated ledger.
    const server = await serverOf(reader);
    if (server.networkId !== undefined && server.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
    let history = holds(completeRanges(server.completeLedgers), ref.fromLedger, server.validated);
    const shown = !("notFound" in entry);
    const e = entry as Partial<XrplChannelEntry>;
    if (shown && (typeof e.account !== "string" || typeof e.destination !== "string")) unparseable();
    const opener = shown ? e.account! : ref.payer;
    const met: Seen<number, XrplReached>[] = [];
    const take = async (l: XrplLanded): Promise<boolean> => {
      if (typeof l.blob !== "string" || typeof l.validated !== "boolean") return false;
      if (l.ledgerIndex !== undefined && !isIndex(l.ledgerIndex)) return false;
      if (resultOf(l.result) === undefined) return false;
      const d = await decodeBlob(l.blob);
      if (isRefusal(d)) {
        if (d.code === "xrpl/peer-missing") unparseable();
        return false;
      }
      const tx = d.tx;
      if (tx.TransactionType !== "PaymentChannelCreate" || l.result !== "tesSUCCESS") return true;
      const created = Array.isArray(l.createdChannels)
        ? l.createdChannels.some((c) => typeof c === "string" && c.toUpperCase() === channel)
        : (() => {
            const seq = tx["Sequence"] === 0 ? tx["TicketSequence"] : tx["Sequence"];
            const id = xrplChannelId(tx.Account, tx["Destination"] as string, seq as number);
            return !isRefusal(id) && id === channel;
          })();
      if (!created || met.some((s) => s.transaction === d.hash)) return true;
      const delegate = typeof tx["Delegate"] === "string" ? (tx["Delegate"] as string) : undefined;
      const destination = typeof tx["Destination"] === "string" ? (tx["Destination"] as string) : undefined;
      const moved = deposited(movedOf(tx["Amount"] as XrplAmount, destination, d.hash), tx);
      const authority = authorityOf(tx, l);
      met.push({
        transaction: d.hash,
        ...(l.ledgerIndex === undefined ? {} : { position: l.ledgerIndex }),
        mark: l.validated ? "validated" : "current",
        result: "succeeded",
        consumed: true,
        carries: false,
        party: tx.Account === ref.payee || delegate === ref.payee ? "payee" : tx.Account === ref.payer ? "payer" : "other",
        kind: "same",
        account: destination === ref.payee ? "payee" : "other",
        presented: tx.Account === ref.payer ? "yes" : "no",
        ...(moved === undefined ? {} : { moved: [moved] }),
        signer: delegate ?? tx.Account,
        ...(authority === undefined ? {} : { authority }),
      });
      return true;
    };
    const from = query.search?.ledger ?? ref.fromLedger;
    const s = await searchAccount(reader, opener, from, Math.max(first.validated, server.validated), take);
    if (!s.covered) history = false;
    // The read answers once it finds the create, so its position carries no transaction found.
    const search = s.at === undefined ? { whole: s.whole } : { whole: s.whole, at: { ledger: s.at } };
    const undecoded = s.undecoded;
    const after = query.after;
    // A channel the validated ledger shows whose create the search, read whole, does not hold: on a server that does not
    // hold the range, the read proves nothing and goes to an endpoint that does; on one that holds it, the channel was
    // created at or before the search's start, since the search lists every transaction of the opener's account.
    const absent = shown && met.length === 0 && s.whole && s.undecoded.length === 0;
    if (absent && !history) return unreadableAnswer("history-gap");
    if (absent && after !== undefined && from <= after + 1) {
      return { state: "failed", reason: "before-position", finality: "validated", foreign: [] };
    }
    const value: Facts<number, XrplReached>["value"] = shown
      ? { consumed: true, lapsed: false, mark: "validated" }
      : met[0] === undefined
        ? undefined
        : { consumed: true, lapsed: false, mark: met[0].mark };
    const facts: Facts<number, XrplReached, XrplCursor> = {
      seen: met,
      ...(value === undefined ? {} : { value }),
      search,
      ...(undecoded.length === 0 ? {} : { undecoded }),
      // A read that ended the search where the call began: the next call would make the reads this one made.
      ...(s.ended !== undefined && !movedOn({ ledger: s.at ?? from }, { ledger: from }) ? { ended: s.ended } : {}),
      history,
    };
    return decide(facts, normalised(query), NONE);
  } catch (e) {
    if (e instanceof Unreadable) return unreadableAnswer(e.reason);
    throw e;
  }
}
