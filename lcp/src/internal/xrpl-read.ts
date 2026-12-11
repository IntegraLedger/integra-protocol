/**
 * The read of an XRPL payment, opening or channel, as the profile `read-status` answers it. A payment is found by its
 * instrument, the payer's `Account` with the signed `Sequence` or `TicketSequence`, never by a hash, which only helps
 * to look: the read takes the presented transaction by its hash, reads the instrument at the validated ledger and at
 * the current one, and searches the payer's `account_tx` from the issue ledger, the position at issue the reference
 * states, or, where it states none, the earliest ledger the server lists it from, to the latest validated ledger
 * (`XrplServer.validated`) for every transaction that carries H or took the instrument. A channel at coverage `none` is
 * found by the `PaymentChannelCreate` that made its `PayChannel` entry. The public names are re-exported by `../xrpl.ts`.
 */
import { hashEquals, type AtrHash } from "../core.js";
import { isObject, normalHash } from "../fields.js";
import { isRefusal } from "../refusal.js";
import {
  decide,
  fromReference,
  type DecideQuery,
  type Facts,
  type Moved,
  type OtherAct,
  type Place as Bound,
  type Seen,
  type StatusAnswer,
  type Undecoded,
  type UnreadableReason,
} from "./read.js";
import {
  decodeBlob,
  isXrplNetwork,
  isXrplPosition,
  isXrplQuery,
  lcpMemoOf,
  mppInvoiceId,
  networkId,
  positionHeld,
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
  type XrplMark,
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
import { isAgreedAt, UNSHOWN, type Agreed, type AgreedAt } from "./agreed.js";
import type { AtIssue } from "./position.js";
import { checkOf, sealed } from "./search-position.js";

/**
 * The most `account_tx` pages one read takes, the most `tx` ranges the lookup of a payment presented by its hash alone
 * asks, and the most steps of a channel's thread it looks up: lcp's own bound on the calls a read makes. A search with
 * pages, ranges or steps left answers `pending`, `search-incomplete`, with the position the next read resumes from
 * (`XrplCursor`).
 */
export const XRPL_MAX_PAGES = 16;

/** The form in which a pairing carries H: x402's `InvoiceID` digest, MPP's `InvoiceID`, or an opening's one LCP memo. */
export type XrplForm = "x402" | "mpp" | "memo";

/** A search position as a read builds it, before it is bound to what the read is for (`answered`). */
type Unsealed = Omit<XrplCursor, "check">;
/** An XRPL read's answer, its search position not yet bound. */
type XrplUnsealed = StatusAnswer<number, XrplReached, Unsealed>;

/**
 * The keys a search position is bound to: the payment's, or the channel's, and the position at issue; and on a channel,
 * which coverage `none` reads, the agreement the reference states and the H it names that agreement's transaction by,
 * so that a position of a read under another agreement is another payment's.
 */
const paymentKeys = (r: XrplRef): readonly unknown[] => ["payment", r.network, r.transaction.toUpperCase(), r.h, r.payee, r.position?.number, r.position?.hash];
const channelKeys = (r: XrplChannelRef): readonly unknown[] => [
  "channel",
  r.network,
  r.channel.toUpperCase(),
  r.payer,
  r.payee,
  r.position?.number,
  r.position?.hash,
  r.agreement,
  r.h?.toLowerCase(),
];

/** A read's answer, its search position, where it gives one, bound to `keys` by its `check`. */
function answered(keys: () => readonly unknown[], a: XrplUnsealed): XrplStatus {
  return a.state === "pending" && a.search !== undefined ? { ...a, search: sealed(keys(), a.search) } : (a as XrplStatus);
}

/** What `decide` takes for an XRPL read: the query, with the position at issue the reference states (`fromReference`). */
type XrplDecideQuery<Ref> = DecideQuery<Ref, number, XrplMark, XrplCursor>;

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
 * The first ledger of the latest run of ledgers the ranges hold with no gap, at or below `to`, from which a server lists
 * an account's transactions; undefined where they hold none.
 */
function earliestHeld(ranges: readonly [number, number][], to: number): number | undefined {
  let low: number | undefined;
  for (const [a, b] of [...ranges].sort((x, y) => y[1] - x[1])) {
    if (a <= to && (low === undefined || b >= low - 1)) low = Math.min(low ?? a, a);
  }
  return low;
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

/** A transaction the server answered, decoded: its fields, its hash, and its result. */
interface Decoded {
  readonly tx: XrplTxJson;
  readonly hash: string;
  readonly result: Seen<number, XrplReached>["result"];
}

/**
 * A transaction the server answered, decoded; `"undecodable"` where its blob does not decode, its answer is not of its
 * form, or its result is no ledger's. Without the codec the read is `unparseable`.
 */
async function decodedOf(l: XrplLanded): Promise<Decoded | "undecodable"> {
  if (typeof l.blob !== "string" || typeof l.validated !== "boolean") return "undecodable";
  if ((l.ledgerIndex !== undefined && !isIndex(l.ledgerIndex)) || (l.index !== undefined && !isIndex(l.index))) return "undecodable";
  const result = resultOf(l.result);
  if (result === undefined) return "undecodable";
  const d = await decodeBlob(l.blob);
  if (isRefusal(d)) {
    if (d.code === "xrpl/peer-missing") unparseable();
    return "undecodable";
  }
  return { tx: d.tx, hash: d.hash, result };
}

/** A transaction a server answered by its hash: the one asked, decoded. */
interface ByHash {
  readonly landed: XrplLanded;
  readonly decoded: Decoded;
}

/**
 * `tx` by `hash`, 64 hex digits in upper case, over `range` where one is given: the transaction, or not found. A
 * transaction answered is the one asked, or the answer is out of the reader's form, `unparseable`: the server names it
 * by `hash`, its blob decodes and gives `hash`, and its result is a ledger's. A server that answers another transaction
 * than the one asked answers nothing of the one asked, and an item the read names by its hash that it cannot decode
 * ends the read as a failed read does (read-status rule 19). A not-found answer to a ranged call states `searchedAll`, a
 * boolean. A rejection is unreadable by its reason (`rejectedAs`).
 */
async function txByHash(reader: XrplReader, hash: string, range: { min: number; max: number } | null): Promise<ByHash | { notFound: true; searchedAll: boolean }> {
  const l = await call(() => reader.tx(hash, range));
  if (!isObject(l)) unparseable();
  if ("notFound" in l) {
    if (range !== null && typeof l["searchedAll"] !== "boolean") unparseable();
    return l as { notFound: true; searchedAll: boolean };
  }
  const landed = l as unknown as XrplLanded;
  if (typeof landed.hash !== "string" || landed.hash.toUpperCase() !== hash) unparseable();
  const decoded = await decodedOf(landed);
  if (decoded === "undecodable" || decoded.hash !== hash) unparseable();
  return { landed, decoded };
}

/**
 * What a transaction of an account took from it, as rippled applies it (`Transactor::consumeSeqProxy`, `CreateTicket`):
 * one signed with a `Sequence` advances the account's `Sequence` by one, and one signed with a `TicketSequence` deletes
 * that ticket, its `TicketCount` less one; a TicketCreate that succeeded then takes its `TicketCount` more sequence
 * numbers, one ticket each, and adds as many tickets, while one with a `tec` result takes only its own sequence number
 * or ticket. Undefined where the transaction names no sequence number or ticket, or is a TicketCreate that succeeded
 * naming no count of tickets: it cannot be counted. Only an empty set of transactions moves neither: each moves the
 * `Sequence` forward, or, signed by a ticket and making none, the `TicketCount` back.
 */
function takenBy(tx: XrplTxJson, result: Decoded["result"]): { sequence: number; tickets: number } | undefined {
  const seq = tx["Sequence"];
  if (!isIndex(seq)) return undefined;
  if (seq === 0 && !isIndex(tx["TicketSequence"])) return undefined;
  let made = 0;
  if (tx.TransactionType === "TicketCreate" && result === "succeeded") {
    const count = tx["TicketCount"];
    if (!isIndex(count) || count === 0) return undefined;
    made = count;
  }
  return seq === 0 ? { sequence: made, tickets: made - 1 } : { sequence: 1 + made, tickets: made };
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
  decoded?: Decoded | "undecodable",
): Promise<Seen<number, XrplReached> | "undecodable" | undefined> {
  const l = landed;
  const d = decoded ?? (await decodedOf(l));
  if (d === "undecodable") return "undecodable";
  const { tx, hash, result } = d;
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

/** A place in the ledger: a ledger index, and, where given, the index of a transaction in that ledger. */
interface Place {
  readonly ledger: number;
  readonly seq?: number;
}

/** Whether place `a` is past place `b`: a later ledger, or in the same one a later transaction, none being the first. */
function past(a: Place, b: Place): boolean {
  return a.ledger !== b.ledger ? a.ledger > b.ledger : (a.seq ?? 0) > (b.seq ?? 0);
}

/**
 * What a search read: whether it read its range whole, where the next read resumes where it did not, whether it
 * covered `from`, the items it could not decode, in the order it met them, and, where a read ended it, that read's
 * reason (`ended`).
 */
interface Searched {
  readonly whole: boolean;
  readonly at?: Place;
  readonly covered: boolean;
  readonly undecoded: Undecoded[];
  readonly ended?: UnreadableReason;
}

/**
 * `account_tx` of `account` from `start` to the ledger `to`, page by page, at most `XRPL_MAX_PAGES`, each transaction
 * handed to `take`, which answers false for one it cannot decode: that one is named by its hash, and the search reads on
 * past it (read-status rule 19). A `start` inside a ledger (`seq`) is asked as rippled's marker, the transaction it
 * names and those after it. Whole where no marker is left and the pages reached `to`; not whole, the search resumes from
 * the ledger after the last a page covered, a page that ends short of `to` with no marker showing the server does not
 * hold the rest (`history-gap`), or, where pages are left, from the marker the last page answered, the first
 * transaction it did not read. A page the server fails, or answers out of its form (`isPage`, or a marker that is
 * not past the place the page was asked from or lies past `to`), ends the search, the pages read standing, at the place
 * that page was asked from, with the read's reason (`ended`), so that the next call asks that page again (read-status
 * rule 19). `covered`: the pages began at or before `start`'s ledger.
 */
async function searchAccount(
  reader: XrplReader,
  account: string,
  start: Place,
  to: number,
  take: (landed: XrplLanded) => Promise<boolean>,
): Promise<Searched> {
  const undecoded: Undecoded[] = [];
  if (to < start.ledger) return { whole: true, covered: true, undecoded };
  let asked: Place = start;
  let covered = true;
  for (let pages = 1; ; pages++) {
    const marker = asked.seq === undefined ? undefined : { ledger: asked.ledger, seq: asked.seq };
    let page: XrplPage;
    try {
      page = await call(() => reader.accountTx(account, { min: start.ledger, max: to }, marker));
    } catch (e) {
      // The pages read stand: a page the server fails holds the search where the bound holds it, so a server that serves
      // fewer pages a call than the search needs still moves it on.
      return { whole: false, at: asked, covered, undecoded, ended: (e as Unreadable).reason };
    }
    // So does a page out of its form: the answer does not turn on whether the reader rejects it or passes it on.
    if (!isPage(page)) return { whole: false, at: asked, covered, undecoded, ended: "unparseable" };
    const next = page.marker;
    if (next !== undefined && (!past(next, asked) || next.ledger > to)) return { whole: false, at: asked, covered, undecoded, ended: "unparseable" };
    if (page.min > start.ledger) covered = false;
    for (const l of page.transactions) {
      if (!(await take(l))) undecoded.push({ transaction: l.hash.toUpperCase() });
    }
    if (next === undefined) {
      if (page.max >= to) return { whole: true, covered, undecoded };
      // A server behind the range asked answers it to its own validated ledger, as rippled on API version 1 does: it
      // shows it does not hold the rest, which ends the search there (read-status rule 19), `history-gap`, and the next
      // call asks again from the ledger after the last it answered.
      const at = page.max + 1 > asked.ledger ? { ledger: page.max + 1 } : asked;
      return { whole: false, at, covered, undecoded, ended: "history-gap" };
    }
    asked = { ledger: next.ledger, seq: next.seq };
    if (pages >= XRPL_MAX_PAGES) return { whole: false, at: asked, covered, undecoded };
  }
}

/**
 * A page of `account_tx` of its form: the ledgers it covered, its marker, where it gives one, a ledger index and an
 * index in that ledger, and each transaction named by a hash of 64 hex digits, with its blob and its result as strings,
 * `validated` a boolean, and its ledger index, where given, an index. A
 * transaction out of that form is no item the search could not decode by what it holds: the page is out of the
 * reader's form, and ends the search so that the next call reads it again (read-status rule 19).
 */
function isPage(page: unknown): page is XrplPage {
  if (!isObject(page) || !Array.isArray(page.transactions) || !isIndex(page.min) || !isIndex(page.max)) return false;
  const m: unknown = page.marker;
  if (m !== undefined && !(isObject(m) && isIndex(m["ledger"]) && isIndex(m["seq"]))) return false;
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

/**
 * The single-use value read at one ledger: consumed or not, and the ledger it was read at; `account`, where it was read
 * by `account_info`, the account's `Sequence` and, where the reader gives it, its `TicketCount` there; undefined: no
 * account, at that ledger.
 */
async function valueAt(
  reader: XrplReader,
  signed: XrplSigned,
  ledger: XrplLedgerName,
): Promise<{ consumed: boolean; ledgerIndex: number; account?: AccountAt } | { none: true; ledgerIndex: number }> {
  if (signed.ticket !== undefined) {
    const t = await call(() => reader.ticket(signed.account, signed.ticket!, ledger));
    if (!isObject(t) || typeof t.present !== "boolean" || !isIndex(t.ledgerIndex)) unparseable();
    return { consumed: !t.present, ledgerIndex: t.ledgerIndex };
  }
  const a = await call(() => reader.accountInfo(signed.account, ledger));
  if (!isObject(a) || !isIndex(a.ledgerIndex)) unparseable();
  if ("notFound" in a) return { none: true, ledgerIndex: a.ledgerIndex };
  if (!isIndex(a.sequence) || (a.tickets !== undefined && !isIndex(a.tickets))) unparseable();
  return { consumed: a.sequence > signed.sequence, ledgerIndex: a.ledgerIndex, account: accountOf(a) };
}

/** An account's `Sequence` and `TicketCount` at a ledger, as `account_info` gave them. */
interface AccountAt {
  readonly sequence: number;
  readonly tickets?: number;
}

function accountOf(a: { sequence: number; tickets?: number }): AccountAt {
  return a.tickets === undefined ? { sequence: a.sequence } : { sequence: a.sequence, tickets: a.tickets };
}

/**
 * The single-use value as `decide` takes it, read at the validated ledger and at the current one, the latest head the
 * server serves (`head`): consumed or lapsed past the signed `LastLedgerSequence` at the validated ledger, at the mark
 * `validated`; else lapsed at the current ledger only, read there, `current`, which is no mark; else unconsumed and
 * live. Undefined where the validated ledger shows no account for the payer: deleted or never funded, which gives no
 * read of the value as unconsumed, since a deleted account may have taken it. `ledger` is the validated ledger the value
 * was read at, the one the search reads to; `account`, the payer's account there where `account_info` read it.
 */
async function valueOf(
  reader: XrplReader,
  signed: XrplSigned,
): Promise<{ value: Facts<number, XrplReached>["value"]; ledger: number; account?: AccountAt }> {
  const lapsed = (at: number): boolean => signed.lastLedgerSequence !== null && at > signed.lastLedgerSequence;
  const v = await valueAt(reader, signed, "validated");
  const ledger = v.ledgerIndex;
  if ("none" in v) return { value: undefined, ledger };
  const at = { ledger, ...(v.account === undefined ? {} : { account: v.account }) };
  if (v.consumed) return { value: { consumed: true, lapsed: lapsed(v.ledgerIndex), mark: "validated" }, ...at };
  const c = await valueAt(reader, signed, "current");
  const head = "none" in c ? {} : { head: { consumed: c.consumed } };
  if (lapsed(v.ledgerIndex)) return { value: { consumed: false, lapsed: true, mark: "validated", ...head }, ...at };
  if (!("none" in c) && !c.consumed && lapsed(c.ledgerIndex)) return { value: { consumed: false, lapsed: true, mark: "current", ...head }, ...at };
  return { value: { consumed: false, lapsed: false, mark: "validated", ...head }, ...at };
}

/**
 * Whether the payer's account shows the search's pages hold every transaction of its own from the search's start to
 * the ledger the search reads to (read-status rule 25), `whole`, or that they leave one out, `short`: its `Sequence` and `TicketCount`, read by `account_info` at
 * the ledger before the search's start and at that ledger, each a read of state a server that does not hold the ledger
 * refuses, moved by exactly what the transactions the pages listed took (`counted`). Only an empty set of transactions
 * the pages left out moves neither (`takenBy`), so equal counts leave none out. Any read that does not give both
 * members at the ledger it names, the account not shown there among them, shows neither, `unshown`.
 */
async function listingShown(
  reader: XrplReader,
  account: string,
  base: number,
  end: number,
  atEnd: AccountAt | undefined,
  counted: { readonly sequence: number; readonly tickets: number },
): Promise<"whole" | "short" | "unshown"> {
  const at = async (ledger: number): Promise<AccountAt | undefined> => {
    let a: Awaited<ReturnType<XrplReader["accountInfo"]>>;
    try {
      a = await reader.accountInfo(account, ledger);
    } catch {
      return undefined;
    }
    if (!isObject(a) || "notFound" in a || a.ledgerIndex !== ledger || !isIndex(a.sequence) || !isIndex(a.tickets)) return undefined;
    return { sequence: a.sequence, tickets: a.tickets };
  };
  if (base < 1) return "unshown";
  const first = await at(base);
  const last = atEnd?.tickets !== undefined ? atEnd : await at(end);
  if (first === undefined || last === undefined) return "unshown";
  return last.sequence - first.sequence === counted.sequence && last.tickets! - first.tickets! === counted.tickets ? "whole" : "short";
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

/** A reference of the form `reference` writes, with the position at issue the option states, where it states one. */
function isRef(ref: unknown): ref is XrplRef {
  if (!isObject(ref)) return false;
  const r = ref as Partial<XrplRef>;
  return (
    isXrplNetwork(r.network) &&
    typeof r.transaction === "string" &&
    HASH256.test(r.transaction) &&
    normalHash(r.h) !== null &&
    typeof r.payee === "string" &&
    (r.position === undefined || isXrplPosition(r.position)) &&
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
function normalised<Ref>(query: XrplDecideQuery<Ref>): XrplDecideQuery<Ref> {
  const carried = query.search?.undecoded;
  const search = carried === undefined ? query.search : { ...query.search!, undecoded: carried.map((t) => t.toUpperCase()) };
  if (!Array.isArray(query.others)) return search === undefined ? query : { ...query, search };
  const others = query.others.map((o) =>
    isObject(o) && "transaction" in o && typeof o.transaction === "string" ? { transaction: o.transaction.toUpperCase() } : o,
  );
  return { ...query, ...(search === undefined ? {} : { search }), others };
}

/**
 * A search position of the form `XrplCursor` states: a ledger index; where it names them, an index in that ledger, a
 * transaction's hash it carries as found, the counts of what the payer's transactions took, two integers, the count
 * of sequence numbers not negative, the ledger of the lookup that found a payment presented by its hash alone, and the
 * search's fixed end, a ledger at or past its own; or a
 * transaction's hash on a channel's thread, with an index in that ledger where it names one, and none of the others; or
 * the mark of the lookup of a payment presented by its hash alone, with none of them; its `check`, a string; and, where
 * it carries them, the items the search could not decode, each a transaction's hash.
 */
function isCursor(c: unknown): c is XrplCursor {
  if (!isObject(c)) return false;
  const v = c as Partial<XrplCursor>;
  if (typeof v.check !== "string") return false;
  const u: unknown = v.undecoded;
  if (u !== undefined && !(Array.isArray(u) && u.every((t) => typeof t === "string" && HASH256.test(t)))) return false;
  if (!isIndex(v.ledger)) return false;
  const hash = (h: unknown): boolean => h === undefined || (typeof h === "string" && HASH256.test(h));
  const counted: unknown = v.counted;
  if (counted !== undefined && !(isObject(counted) && isIndex(counted["sequence"]) && Number.isSafeInteger(counted["tickets"]))) return false;
  if (v.looked !== undefined && !isIndex(v.looked)) return false;
  if (v.lookup !== undefined) {
    return (
      v.lookup === true &&
      v.found === undefined &&
      v.seq === undefined &&
      counted === undefined &&
      v.previous === undefined &&
      v.looked === undefined &&
      v.end === undefined
    );
  }
  const seq = v.seq === undefined || isIndex(v.seq);
  if (v.previous !== undefined) {
    return hash(v.previous) && seq && v.found === undefined && counted === undefined && v.looked === undefined && v.end === undefined;
  }
  return seq && hash(v.found) && (v.end === undefined || (isIndex(v.end) && v.ledger <= v.end));
}

/**
 * The checks every read makes before it calls: the query and its search position, bound to `keys`, the reference, the
 * reader and its network.
 */
function precheck(query: unknown, keys: (() => readonly unknown[]) | undefined, reader: unknown, network: XrplNetwork | undefined): XrplStatus | undefined {
  if (!isXrplQuery(query) || keys === undefined) return unreadableAnswer("unparseable");
  if (query.search !== undefined && (!isCursor(query.search) || query.search.check !== checkOf(keys(), query.search))) return unreadableAnswer("unparseable");
  const r = reader as { network?: unknown } | null;
  if (typeof r !== "object" || r === null || !isXrplNetwork(r.network)) return unreadableAnswer("unparseable");
  if (r.network !== network) return unreadableAnswer("chain-mismatch");
  return undefined;
}

/** The widest ledger range rippled searches by `tx`, `max_ledger` less `min_ledger` (rippled 3.4.1, `Tx.cpp`). */
const TX_MAX_RANGE = 1000;

/**
 * What the lookup of a payment presented by its hash alone gives: the transaction, or the ranges it showed it absent
 * from, and, where a read ended it, that read's reason (`ended`); `waits`, where it is held at a range `complete_ledgers`
 * holds that the server answered not found without `searchedAll`, which the next call asks again and only a later
 * validated ledger answers otherwise, so that the lookup has no range left (read-status rule 13).
 */
type Looked =
  | { readonly found: ByHash; readonly at: number; readonly after: boolean }
  | { readonly notFound: true; readonly whole: boolean; readonly at?: number; readonly ended?: UnreadableReason; readonly waits?: true };

/**
 * The lookup of a payment presented by its hash alone: `tx` by the hash, asked from `from` to `to` in ranges of at most
 * `TX_MAX_RANGE` ledgers past their first, as rippled refuses a wider one (`excessiveLgrRange`), at most
 * `XRPL_MAX_PAGES` a read. rippled finds a transaction by its hash whatever ledger holds it, and where it finds none
 * states whether it holds every ledger of the range asked (`searchedAll`; rippled's `getTransaction`,
 * `src/xrpld/app/rdb/backend/detail/Node.cpp`), so the ranges answered so show it in no ledger they cover. Each answer
 * is held to the transaction asked (`txByHash`): one that names another transaction, or one the read cannot decode, is
 * out of the reader's form, and is never taken to show a range without the payment. It ends at the first answer that
 * finds the transaction, in whatever ledger, the payment presented being the act wherever it lies (read-status rule 16)
 * (`at`, the first ledger of the range asked; `after`, whether a range before it was answered), or not whole at a
 * range's first ledger, from which the next call asks it again (read-status rule 19): a range left at the bound; a
 * range the server answers not found without `searchedAll`, `history-gap` where `complete_ledgers` (`ranges`) does not
 * hold it, and with no reason where it does, as a reader answers for a transaction the server knows that no validated
 * ledger holds yet, which the next call asks again and only a later validated ledger answers otherwise (`waits`); and a
 * range the server fails, by its rejection, or answers out of its form, `unparseable`. Where `to` is below `from`, no
 * ledger is left to search, and the transaction is asked by its hash alone; so it is where `from` is undefined, a read
 * with no position at issue, which proves nothing from the ranges, the lookup then at ledger 0 (`at`).
 */
async function lookupByHash(
  reader: XrplReader,
  hash: string,
  from: number | undefined,
  to: number,
  ranges: readonly [number, number][],
): Promise<Looked> {
  if (from === undefined || to < from) {
    const l = await txByHash(reader, hash, null);
    return "notFound" in l ? { notFound: true, whole: true } : { found: l, at: from ?? 0, after: false };
  }
  for (let a = from, asked = 0; a <= to; a += TX_MAX_RANGE + 1, asked++) {
    if (asked === XRPL_MAX_PAGES) return { notFound: true, whole: false, at: a };
    const range = { min: a, max: Math.min(a + TX_MAX_RANGE, to) };
    let l: Awaited<ReturnType<typeof txByHash>>;
    try {
      l = await txByHash(reader, hash, range);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      return { notFound: true, whole: false, at: a, ended: e.reason };
    }
    // rippled answers a transaction by its hash whatever ledger holds it, the range bounding only its search for one it
    // does not find (rippled 3.4.1 on XRPL mainnet, recorded in the settler's xrpl-mainnet-by-hash.json.gz). One it
    // answers is the payment presented, wherever it lies and whatever range was asked (read-status rule 16).
    if (!("notFound" in l)) return { found: l, at: a, after: asked > 0 };
    if (l.searchedAll !== true) {
      return { notFound: true, whole: false, at: a, ...(holds(ranges, range.min, range.max) ? { waits: true as const } : { ended: "history-gap" as const }) };
    }
  }
  return { notFound: true, whole: true };
}

/**
 * Whether a search position is past the one a call began from (read-status rule 19): a position of the search of
 * `account_tx` is past every position of the lookup of a payment presented by its hash alone, which comes before it,
 * and within either, a later ledger is past an earlier one, and in one ledger a later transaction (`seq`), a position
 * without one being at the ledger's first; and at one place of the search of `account_tx`, a later `looked`, the lookup
 * the position carries having moved its own range on. `found`, `counted` and `undecoded` carry what the search met, and
 * move it nowhere.
 */
function movedOn(at: Unsealed, begun: Unsealed): boolean {
  if ((at.lookup === true) !== (begun.lookup === true)) return begun.lookup === true;
  if (past(at, begun) || past(begun, at)) return past(at, begun);
  return at.lookup !== true && at.looked !== undefined && begun.looked !== undefined && at.looked > begun.looked;
}

const FULL = xrplLedger("full");
const NONE = xrplLedger("none");

/**
 * The read of a payment or an opening at coverage `full` whose H rides in `form`, as the profile `read-status` answers
 * it. It reads `server_info`; the presented transaction by its hash, a way to look, which, where the payment was
 * presented by its hash alone, names the instrument once found and is otherwise the read: a lookup from the issue
 * ledger, or the ledger of a lookup's search position (`XrplCursor.lookup`), or the range in which the lookup found the
 * payment that a position of the search after it carries (`XrplCursor.looked`), a read of what that position carries,
 * to the validated ledger, asked in ranges rippled serves, at most `XRPL_MAX_PAGES` a call, read whole where every range
 * is answered not found with each of its ledgers searched;
 * every position given to that read carries the lookup's range, and one that does not, or one that carries it given to
 * another read, is `unparseable`; the instrument at the validated ledger
 * and the current one (`account_info`, or the ticket's `ledger_entry`); the transaction the search position names as
 * `found`, by its hash (`tx`), the first read of the search; and the payer's `account_tx` from the issue ledger, or the
 * place of the search position the query gives (its `ledger`, and `seq` inside it, rippled's marker), to the validated
 * ledger the instrument was read at, each page kept as it is read. Every position it answers names the transaction
 * that took the instrument, where a page of this read or of an earlier one met it, so that a search resumed across
 * calls answers as one read whole in one call, and what the payer's own transactions its pages listed took from the
 * account (`XrplCursor.counted`). A `found` transaction the server fails, does not find or answers out of its form ends
 * the search where the call began. Every answer of `tx` is held to the transaction asked: one the server names by
 * another hash, or whose blob gives another, is out of the reader's form, `unparseable`, as one whose blob does not
 * decode is. A search position that is not an `XrplCursor` is `unparseable`. Every transaction it
 * meets that carries H in any of the family's forms, took the instrument, or is the presented one, is classified for
 * `decide`: its signer against the payee (an `Account` or `Delegate` that is the payee's) and the payer, its kind by the
 * pairing's type and form, the account its `Destination` names, what it delivered (`meta.delivered_amount`, or a
 * create's `Amount`), and an other act the caller gives, by its transaction or its reference's instrument. The history
 * holds where `complete_ledgers` holds the ledgers this call's search reads, from the issue ledger or the place of the
 * search position given to the ledger it reads to, and the search began at its start; without it a value read consumed
 * or lapsed is no evidence. A transaction whose blob does not decode, or whose
 * result is no ledger's, is named among the items the search could not decode, and the search reads on past it, each
 * position it answers carrying it (read-status rule 19), unless the read names it by its hash: that one ends the read as
 * a failed read does, `unparseable`. A read the server fails or answers out of its form, and a page that shows the
 * server behind the range (`history-gap`), ends the search, what was read kept (read-status rule 19): where the position
 * the call answers is past the one it began from, `pending`, `search-incomplete`, at the position of that read; where it
 * is not, `unreadable` by the read's reason, unless what was read settles the act or finds it below the mark. A
 * `settled` answer states `presented`: the act's signed body against the presented blob's, or, for
 * a payment presented by its hash, whether the act is that transaction. An account the validated ledger does not show,
 * deleted or never funded, gives no read of the value: the search decides, and with no act found the answer is
 * `pending`, `search-incomplete`, never `not-found`. A transaction found in a ledger not yet validated was read at
 * `current`, no mark: an act there is `pending`, `below-mark`. `account_tx` is a listing a server can answer short, so a
 * search read whole proves absence only by the payer's account (read-status rule 25): where the answer would otherwise
 * be `failed`, the read reads the account's `Sequence` and `TicketCount` at the ledger before the issue ledger and at
 * the ledger the search reads to, and the search proves absence where both moved by exactly what the payer's
 * transactions its pages listed took (`takenBy`); otherwise the answer is `pending`, `absence-unproven`. Before it
 * states any absence from the position at issue the read holds the position to the ledger by its hash (read-status rule
 * 4): with no act settled, it asks for the ledger at the position's index (`XrplReader.ledger`) after its search, and
 * where that ledger has another hash the answer is `unreadable`, `position-mismatch`, unless an act was found; where
 * the server does not hold that ledger or the call fails, the read proves nothing from the position: an answer that
 * would be `failed` is `pending`, `absence-unproven`, and one that would be `not-found` `unreadable` by that reason,
 * `history-gap` for a ledger not held. `failed`,
 * `before-position` is held to that proof as every `failed` is: a transaction at or before the issue ledger that
 * took the instrument answers it only where no act is found and the search is read whole and proves absence (read-status
 * rule 16). Every `failed` answer states as `through` the ledger the search reads to: the validated ledger the
 * instrument was read at, or, once a call has read there that the payment presented can no longer land, its sequence
 * number or ticket taken or its `LastLedgerSequence` passed, that call's, the search's fixed end, which each position of
 * a search with range left below it carries (`XrplCursor.end`) and a later call reads to; a server whose validated
 * ledger is below it ends the search, `history-gap`. A search read whole gives the ledger after the last it read as its
 * position, with no end, from which the next call reads on with the ledger; but where the read asks for the payer's
 * account, as it does before a `failed` and where the instrument was taken by a transaction no page holds, and the
 * account does not show the listing whole, it gives the search's start, so that the next call lists the payer's
 * transactions again from there. A position at issue above the latest validated ledger `server_info` states, the issue ledger, is a
 * range the server has not reached: the read makes no search and reads no value; it looks the
 * presented transaction up by its hash over no range, and an act it finds there stands; otherwise the answer is
 * `pending`, `search-incomplete`, with range left, at the search position given (read-status rules 18 and 19). A
 * reference that states no position at issue is read with none (read-status rule 18): the presented transaction is
 * looked up by its hash over no range; the search lists the payer's `account_tx` from the first ledger of the latest
 * run of ledgers `complete_ledgers` holds, or from the place of the search position given where that is later, and a
 * server that holds none lists nothing; the account is read for no proof, and every absence the read would otherwise
 * state, a lapse or another transaction that took the instrument among them, is `pending`, `absence-unproven`, never
 * `failed` and never `not-found`; a value read unconsumed, its validity not passed, is `instrument-live`, as a read of
 * the account's state.
 */
export function xrplPaymentStatus(form: XrplForm) {
  const read = async (ref: XrplRef, reader: XrplReader, query: XrplQuery<XrplRef>): Promise<XrplUnsealed> => {
    const fault = precheck(query, isRef(ref) ? () => paymentKeys(ref) : undefined, reader, isObject(ref) ? (ref as XrplRef).network : undefined);
    if (fault !== undefined) return fault;
    // The issue ledger, the position at issue the reference states (read-status rule 4): the search reads from it, that
    // ledger included, and a transaction in it or before it is at or before the position (read-status rule 16). A
    // reference that states none has no position: the read proves no absence (read-status rule 18).
    const issued = ref.position?.number;
    const none = issued === undefined ? ({ start: "none" } as const) : {};
    const asked = normalised(fromReference(query, issued));
    const presentedHash = ref.transaction.toUpperCase();
    const byHash = ref.signed === undefined;
    // The position the call began from: the search position given, or the search's start, which for a payment presented
    // by its hash alone is its lookup's (read-status rule 19), and which with no position at issue `server_info` names,
    // ledger 0 until it does.
    let begun: Unsealed = query.search ?? (byHash && issued !== undefined ? { ledger: issued, lookup: true } : { ledger: issued ?? 0 });
    const met = new Map<string, Seen<number, XrplReached>>();
    // Where the lookup of a payment presented by its hash alone answered a range before the one that found it, the
    // position of that range, or the position given with the lookup at that range: a read that ends the read after it,
    // before the search, keeps that progress, and the next call asks the lookup again from there and finds the payment
    // before it reads anything.
    let reached: Unsealed | undefined;
    // Where the search of `account_tx` starts from the position at issue, as a position of it.
    let began: Unsealed | undefined;
    try {
      const server = await serverOf(reader);
      if (server.networkId !== undefined && server.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
      const ranges = completeRanges(server.completeLedgers);
      // The lookup's range a position carries: a position of the lookup by hash, or of the search of `account_tx` that
      // followed it (`looked`), is the read's of a payment presented by its hash alone, and of no other, and every
      // position given to that read carries one, so that its lookup never starts again from the issue ledger.
      const lookupAt = query.search?.lookup === true ? query.search.ledger : query.search?.looked;
      if (query.search !== undefined && (lookupAt !== undefined) !== byHash) return unreadableAnswer("unparseable");
      // A position on a channel's thread is the channel read's, and of no payment's.
      if (query.search?.previous !== undefined) return unreadableAnswer("unparseable");
      const x402 = await x402InvoiceId(ref.h);
      const contextOf = (signed: XrplSigned): Context => ({
        form,
        h: ref.h,
        x402,
        payee: ref.payee,
        signed,
        others: Array.isArray(query.others) ? query.others : [],
        presented: (hash, body) =>
          byHash ? (hash === presentedHash ? "yes" : "no") : body === undefined ? "unshown" : body === ref.signed!.body ? "yes" : "no",
      });
      // A position at issue above the latest validated ledger the server serves, the issue ledger the search reads from,
      // is a range the server has not reached, not history it lacks (read-status rules 18 and 19): the read makes no
      // search and reads no value. It looks the presented transaction up by its hash, a way to look and no part of the
      // search, and an act it finds there stands; otherwise the answer is `pending`, `search-incomplete`, with range
      // left, at the search position given.
      if (issued !== undefined && issued > server.validated) {
        const l = await txByHash(reader, presentedHash, null);
        if (!("notFound" in l)) {
          const signed = ref.signed ?? (await signedOf(l.decoded.tx));
          if (signed === undefined) unparseable();
          const c = await classify(contextOf(signed), l.landed, presentedHash, l.decoded);
          if (c !== undefined && c !== "undecodable") met.set(c.transaction, c);
        }
        const above: Facts<number, XrplReached, Unsealed> = {
          seen: [...met.values()],
          search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
          history: true,
          start: "above-head",
          through: server.validated,
        };
        return decide(above, asked, FULL);
      }
      // The ledger the search of `account_tx` begins at: the issue ledger, or, with no position at issue, the earliest
      // the server lists it from (read-status rule 18), none where it holds no ledger.
      const from = issued ?? earliestHeld(ranges, server.validated);
      if (query.search === undefined && issued === undefined) begun = { ledger: from ?? 0 };
      // The search of `account_tx` the position given resumes, where it is one of that search: a lookup's position leaves
      // the search to begin at its start, since the payer was unknown until the lookup found the payment.
      const resumed = query.search !== undefined && query.search.lookup !== true ? query.search : undefined;
      // A payment presented by its blob is looked up by its hash alone, a way to look; one presented by its hash alone in
      // the ranges rippled serves, from the issue ledger or the range the position given carries, until an answer finds
      // it. Each answer is held to the transaction asked (`txByHash`).
      let looked: Looked;
      if (byHash) looked = await lookupByHash(reader, presentedHash, issued === undefined ? undefined : (lookupAt ?? issued), server.validated, ranges);
      else {
        const l = await txByHash(reader, presentedHash, null);
        looked = "notFound" in l ? { notFound: true, whole: false } : { found: l, at: issued ?? 0, after: false };
      }
      if ("found" in looked && looked.after) reached = resumed === undefined ? { ledger: looked.at, lookup: true } : { ...resumed, looked: looked.at };
      let signed = ref.signed;
      if ("found" in looked && signed === undefined) {
        signed = await signedOf(looked.found.decoded.tx);
        if (signed === undefined) unparseable();
      }
      let value: Facts<number, XrplReached>["value"];
      let search: Facts<number, XrplReached, Unsealed>["search"];
      let history = from !== undefined && holds(ranges, from, server.validated);
      let accountShown = true;
      let undecoded: Undecoded[] = [];
      let ended: UnreadableReason | undefined;
      // The head the read reached, through which a `failed` answer is proven (read-status rule 25): the validated ledger
      // the search reads to, the one the instrument was read at, or, for a payment presented by its hash alone that the
      // lookup did not find, the one the lookup read to.
      let through = server.validated;
      // What the proof of absence takes, where the search's pages counted every transaction of the payer's from its start.
      let proof: { account: string; end: number; atEnd?: AccountAt; counted: { sequence: number; tickets: number } } | undefined;
      if (signed === undefined) {
        // A payment presented by its hash alone that the lookup did not find: the lookup is the search, at its own position,
        // or, where the call began at a position of the search of `account_tx`, at that position with the lookup's range
        // (read-status rule 19: a read of what the position given carries).
        const l = looked as Extract<Looked, { notFound: true }>;
        // Read whole, the lookup gives the ledger after the last it asked, from which the next call asks on, no validated
        // ledger changing (read-status rule 19).
        const next = l.at ?? (issued === undefined ? undefined : Math.max(lookupAt ?? issued, server.validated + 1));
        const at: Unsealed | undefined = next === undefined ? undefined : resumed === undefined ? { ledger: next, lookup: true } : { ...resumed, looked: next };
        // A lookup held at a range the server holds and answers without `searchedAll` waits there for a later validated
        // ledger: the next call makes the reads this one made, so it has no range left (read-status rule 13).
        search = { whole: l.whole, ...(at === undefined ? {} : { at }), ...(l.waits === true ? { rangeLeft: false } : {}) };
        ended = l.ended;
      } else {
        const payer = signed.account;
        const ctx = contextOf(signed);
        const take = async (landed: XrplLanded, named?: string, decoded?: Decoded | "undecodable"): Promise<boolean> => {
          const c = await classify(ctx, landed, named, decoded);
          if (c === "undecodable") return false;
          if (c !== undefined && !met.has(c.transaction)) met.set(c.transaction, c);
          return true;
        };
        if ("found" in looked) await take(looked.found.landed, presentedHash, looked.found.decoded);
        const v = await valueOf(reader, signed);
        value = v.value;
        accountShown = value !== undefined;
        // The search reads to the validated ledger the value was read at, so that the lapse, or the consumption, and the
        // search are read as of one ledger: a transaction validated after the ledger server_info named, and before the
        // one account_info read, is searched for. Once a validated ledger shows that the payment presented can no longer
        // land, the search's end is fixed at that ledger: the position answered carries it while range is left below it,
        // and a later call reads to it, not to the ledger it finds, so that the search ends however the ledger moves on
        // (the profile x402-exact-xrpl.md, rule 13). A server whose validated ledger is below that end does not hold the
        // range it bounds.
        if (resumed?.end !== undefined && resumed.end > v.ledger) throw new Unreadable("history-gap");
        const dead = value !== undefined && (value.consumed || (value.lapsed && value.mark === "validated"));
        // The transaction a page an earlier call met that took the instrument, which the range this call resumes from no
        // longer lists: read again by its hash before the first page, the first read of the search. One the server fails,
        // answers out of its form, for another transaction or in a form that does not decode, or answers it does not
        // hold, a gap in its history since a page listed it, ends the search where the call began, every call that carries
        // it making that read first (read-status rule 19).
        const carried = resumed?.found?.toUpperCase();
        if (carried !== undefined) {
          const again = await txByHash(reader, carried, null);
          if ("notFound" in again) throw new Unreadable("history-gap");
          await take(again.landed, undefined, again.decoded);
        }
        // An end at which the payment presented could still land is none a read of it fixed: one at or below its signed
        // LastLedgerSequence where only its lapse kills it, and one below the ledger of the transaction that took its
        // instrument, as where the ticket it signs was made only after. The search then reads to this call's ledger.
        const taker = [...met.values()].find((t) => t.consumed && t.mark === "validated")?.position;
        const lls = signed.lastLedgerSequence;
        const live = (end: number): boolean => (value?.consumed === true ? taker !== undefined && taker > end : lls !== null && end <= lls);
        const to = dead && resumed?.end !== undefined && !live(resumed.end) ? resumed.end : v.ledger;
        through = to;
        // The search of `account_tx` resumes from its own position.
        // With no position at issue it begins no lower than the earliest ledger the server lists, which can have passed the
        // position given.
        const start: Place =
          resumed === undefined || (issued === undefined && from !== undefined && resumed.ledger < from)
            ? { ledger: from ?? to }
            : { ledger: resumed.ledger, ...(resumed.seq === undefined ? {} : { seq: resumed.seq }) };
        // The ledgers this call's search reads, which the server shows it holds; the calls before it read those below.
        history = from !== undefined && holds(ranges, start.ledger, to);
        // What the payer's own transactions the pages list take from its account, counted from the search's start: none
        // before it where the search starts here; what the position given carries where it resumes, unknown where it
        // carries none, and with no position at issue, from which no proof of absence is made.
        let counted: { sequence: number; tickets: number } | undefined =
          issued === undefined ? undefined : resumed === undefined ? { sequence: 0, tickets: 0 } : resumed.counted === undefined ? undefined : { ...resumed.counted };
        const page = async (landed: XrplLanded): Promise<boolean> => {
          const d = await decodedOf(landed);
          if (d === "undecodable") return take(landed, undefined, d);
          if (counted !== undefined && issued !== undefined && d.tx.Account === payer && landed.validated && isIndex(landed.ledgerIndex)) {
            if (landed.ledgerIndex >= issued && landed.ledgerIndex <= to) {
              const t = takenBy(d.tx, d.result);
              counted = t === undefined ? undefined : { sequence: counted.sequence + t.sequence, tickets: counted.tickets + t.tickets };
            }
          }
          return take(landed, undefined, d);
        };
        // A server that holds no ledger lists nothing, which with no position at issue is no fault of the search: the
        // listing is not made, and `decide` answers as for a search read whole.
        const s: Searched = from === undefined ? { whole: true, covered: false, undecoded: [] } : await searchAccount(reader, payer, start, to, page);
        if (!s.covered) history = false;
        // Each position this call answers carries the transaction that took the instrument, found by any call, what the
        // payer's transactions the pages listed took, and, for a payment presented by its hash alone, the range of the
        // lookup that found it.
        const found = [...met.values()].find((t) => t.consumed)?.transaction;
        const lookedAt = byHash && "found" in looked ? looked.at : undefined;
        const cursor = (at: Place): Unsealed => ({
          ledger: at.ledger,
          ...(at.seq === undefined ? {} : { seq: at.seq }),
          ...(found === undefined ? {} : { found }),
          ...(counted === undefined ? {} : { counted }),
          ...(lookedAt === undefined ? {} : { looked: lookedAt }),
          ...(dead && !s.whole && issued !== undefined ? { end: to } : {}),
        });
        if (issued !== undefined) began = { ledger: issued, counted: { sequence: 0, tickets: 0 }, ...(lookedAt === undefined ? {} : { looked: lookedAt }) };
        // Read whole, the search gives the ledger after the last it read, from which the next call reads on, no validated
        // ledger changing (read-status rule 19); a listing the server began above the ledger asked gives none, so that the
        // next call asks for the ledgers it left out.
        const at: Place | undefined = s.at ?? (from === undefined || !s.covered ? undefined : start.ledger > to ? start : { ledger: to + 1 });
        search = at === undefined ? { whole: s.whole } : { whole: s.whole, at: cursor(at) };
        undecoded = s.undecoded;
        ended = s.ended;
        if (s.whole && counted !== undefined) {
          proof = { account: payer, end: to, ...(v.account === undefined || v.ledger !== to ? {} : { atEnd: v.account }), counted };
        }
      }
      // Without the history a value read consumed or lapsed is no evidence; with no position at issue the read proves no
      // absence, and what the read of the account's state shows stands (read-status rule 18).
      if (issued !== undefined && !history && value !== undefined && (value.consumed || value.lapsed)) value = undefined;
      const facts: Facts<number, XrplReached, Unsealed> = {
        seen: [...met.values()],
        ...(value === undefined ? {} : { value }),
        search,
        ...(undecoded.length === 0 ? {} : { undecoded }),
        // A read that ended the search where the call began: the next call would make the reads this one made.
        ...(ended !== undefined && search.at !== undefined && !movedOn(search.at, begun) ? { ended } : {}),
        history,
        through,
        ...none,
      };
      let answer = decide(facts, asked, FULL);
      // The position at issue, held to the ledger by its hash before any absence rests on it (read-status rule 4): with no
      // act settled, the read asks for the ledger at its index. One of another hash is a position the read proves nothing
      // from, which `decide` answers; one the server does not hold, or does not answer for, proves nothing either: no
      // proof is made from it, and no `not-found` rests on it.
      if (ref.position !== undefined && answer.state !== "settled" && answer.state !== "unreadable") {
        const held = await positionHeld(reader, ref.position);
        if (held === "mismatch") return decide({ ...facts, start: "mismatch" }, asked, FULL);
        if (held !== "held") {
          proof = undefined;
          if (accountShown && answer.state === "pending" && answer.reason === "not-found") return decide({ ...facts, ended: held }, asked, FULL);
        }
      }
      // The listing proves no absence by itself (read-status rule 25): where the answer would be `failed` but for that,
      // the payer's account is read for the proof, and the answer is decided again on it.
      const untraced = value?.consumed === true && search.whole && ![...met.values()].some((t) => t.consumed);
      const unproven = answer.state === "pending" && answer.reason === "absence-unproven";
      let short = untraced;
      if (answer.state === "pending" && (unproven || untraced) && proof !== undefined && issued !== undefined) {
        const shown = await listingShown(reader, proof.account, issued - 1, proof.end, proof.atEnd, proof.counted);
        if (shown === "whole" && unproven) answer = decide({ ...facts, search: { ...facts.search, proven: true } }, asked, FULL);
        short = shown !== "whole";
      }
      // A listing the payer's account does not show whole, its counts other than the pages' or unread, or, with no count
      // to ask for, its instrument taken by a transaction no page holds, gives the search's start as its position: the
      // next call lists the payer's transactions again from there, where one left out lies, and on to its own ledger.
      // Counts equal to the pages' show none left out, the transaction that took the instrument then lying before the
      // issue ledger.
      if (short && answer.state === "pending") answer = decide({ ...facts, search: { whole: true, ...(began === undefined ? {} : { at: began }) } }, asked, FULL);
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
      return decide(movedOn(at, begun) ? facts : { ...facts, ended: e.reason }, asked, FULL);
    }
  };
  return async (ref: XrplRef, reader: XrplReader, query: XrplQuery<XrplRef>): Promise<XrplStatus> => answered(() => paymentKeys(ref), await read(ref, reader, query));
}

/** The read of an in-band opening, `mpp/session/xrpl`: `xrplPaymentStatus` of the opening's one LCP memo. */
export const xrplOpenStatus = /* @__PURE__ */ xrplPaymentStatus("memo");

/** The read of `x402/exact/xrpl`: `xrplPaymentStatus` of x402's `InvoiceID`, the SHA-256 of H's LCP string. */
export const xrplStatus = /* @__PURE__ */ xrplPaymentStatus("x402");

/** The read of `mpp/charge/xrpl`: `xrplPaymentStatus` of MPP's `InvoiceID`, H itself. */
export const xrplChargeStatus = /* @__PURE__ */ xrplPaymentStatus("mpp");

/**
 * The read keys of a channel at coverage `none`: the network, the channel the presented payment names, in upper case,
 * the payer it names, and the option's payee, position at issue and agreement, which `reference` takes from the option
 * the payment answers.
 */
export interface XrplChannelRef {
  network: XrplNetwork;
  channel: string;
  payer: string;
  payee: string;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a
   * validated ledger's index, the issue ledger, and that ledger's `ledger_hash`, 64 hex digits in upper case. The
   * pairing's `reference` takes it from that option alone; absent where it states none. It is only where the search of
   * `account_tx` starts, that ledger included; with none, that search starts at the earliest ledger the server holds.
   */
  readonly position?: AtIssue<number>;
  /**
   * The agreement the channel's create must come after, as the option the payment answers states it, the seller's: its
   * transaction's hash on this network, 64 hex digits in upper case, or the validated ledger it settled by and that
   * ledger's hash. Without one, `status` answers a create found `pending`, `agreement-unshown`.
   */
  readonly agreement?: AgreedAt<number>;
  /** Where `agreement` names a transaction, H, which that transaction must carry. */
  readonly h?: AtrHash;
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
    (r.position === undefined || isXrplPosition(r.position)) &&
    (r.agreement === undefined || isAgreedAt(r.agreement, "xrpl", isXrplPosition)) &&
    (r.h === undefined || normalHash(r.h) !== null)
  );
}

/**
 * The place of the agreement a channel's reference states, read against the validated ledger `final` (read-status rule
 * 7). Its transaction, looked up by its hash, is shown where it is validated with `tesSUCCESS` in a ledger at or below
 * `final`, is a Payment whose `InvoiceID` carries H, in x402's form or MPP's, and is the payer's own, its `Account` the
 * payer and no `Delegate` signing for it. A position is shown where the server holds that ledger, at or below `final`,
 * under the hash stated; under another, the answer is `position-mismatch`, and one it does not hold is `history-gap`, as
 * a transaction it does not find is where `completeLedgers`, the ledgers it holds, leaves one out from the position at issue on.
 */
async function agreedOf(ref: XrplChannelRef, reader: XrplReader, final: number, completeLedgers: string): Promise<Agreed<number>> {
  const a = ref.agreement;
  if (a === undefined) return UNSHOWN;
  if ("position" in a) {
    const { number, hash } = a.position;
    if (number > final) return UNSHOWN;
    const held: unknown = await call(() => reader.ledger(number));
    if (!isObject(held)) unparseable();
    // Every ledger at or below a validated one was validated: a server that holds none there lacks that history.
    if ("notFound" in held) return { unreadable: "history-gap" };
    if (held["ledgerIndex"] !== number || typeof held["hash"] !== "string" || !HASH256.test(held["hash"])) unparseable();
    return held["hash"].toUpperCase() === hash ? { bound: { position: number } } : { unreadable: "position-mismatch" };
  }
  if (ref.h === undefined) return UNSHOWN;
  const found = await txByHash(reader, a.transaction, null);
  // A server that holds not every ledger from the position at issue, which the agreement comes after, to the validated
  // one shows that it lacks the history the agreement would be in (read-status rule 18).
  if ("notFound" in found) return ref.position !== undefined && !holds(completeRanges(completeLedgers), ref.position.number, final) ? { unreadable: "history-gap" } : UNSHOWN;
  const { landed, decoded } = found;
  if (landed.validated !== true || landed.ledgerIndex === undefined || landed.ledgerIndex > final || decoded.result !== "succeeded") return UNSHOWN;
  const { tx } = decoded;
  const invoice = typeof tx.InvoiceID === "string" ? tx.InvoiceID.toUpperCase() : undefined;
  const carries = tx.TransactionType === "Payment" && invoice !== undefined && (invoice === (await x402InvoiceId(ref.h)) || invoice === mppInvoiceId(ref.h));
  if (!carries || tx.Account !== ref.payer || tx["Delegate"] !== undefined || ref.payer === ref.payee) return UNSHOWN;
  return { bound: { position: landed.ledgerIndex, index: landed.index ?? null, transaction: a.transaction } };
}

/**
 * The read of a channel at coverage `none`, as the profile `read-status` answers it: the `PayChannel` at the validated
 * ledger (`ledger_entry`); where it shows the channel, the channel's thread, from the transaction that last modified the
 * entry (its `PreviousTxnID` and `PreviousTxnLgrSeq`) back, by each transaction's metadata, to the
 * `PaymentChannelCreate` that created it, each step a lookup by hash (`tx`) that lies before the step that named it, at
 * most `XRPL_MAX_PAGES` a call; where it
 * does not, the `account_tx` of the payer the presented payment names, from the issue ledger, the position at issue
 * the reference states, that ledger included, or, where it states none, the first ledger of the latest run
 * `complete_ledgers` states, below which it resumes no search, or the place of the search position the query gives, to the latest validated ledger (`XrplServer.validated`) as
 * `server_info` states it read again after the entry, or as it stated it first where that is later, for the
 * `PaymentChannelCreate` whose metadata creates the channel's entry, or, where the metadata names none, whose
 * `Account`, `Destination` and sequence or ticket give the channel's id. A search position that names a thread step
 * (`XrplCursor.previous`) is read on from that step, which is read, and held to be a step of this channel's thread,
 * before its ledger is placed against the agreement's. That create is the act where its `Account` is the payer and its
 * `Destination` the payee; one another account opened, or one to another account, took the channel and answers
 * `failed`, `instrument-consumed`. A create found is placed against the agreement the reference states (`agreedOf`):
 * at or before it, `failed`, `before-position`; with none stated, one not shown, or one in the create's ledger whose
 * index there the read did not read, `pending`, `agreement-unshown`, naming the create. A thread step in a ledger
 * before the agreement's, named by the entry or by a step this call read, shows the create there or before it:
 * `failed`, `before-position`, naming no transaction, nothing past it read. A step the server does not find is `history-gap`, one it fails is unreadable by its
 * reason, one out of the reader's form, another transaction than the one asked among them, unvalidated, in another
 * ledger than its link names, not before the step that named it, or whose metadata names neither the channel's creation
 * nor an earlier step for it, `unparseable`; each ends the read at that step, `unreadable`
 * where it is the step the call began at and otherwise `pending`, `search-incomplete`, at it. A channel the validated
 * ledger does not show whose create the search does not hold is `pending`, `not-found`, where the history holds, and
 * `unreadable`, `history-gap` where it does not. `presented` is `yes` where the create's `Account` is the payer the
 * payment names, the create being the one whose metadata made the channel's entry, so on every `settled` answer. The
 * read answers once it finds the create, at coverage `none`, so its search position names no transaction found; a
 * `found` in the position given is not read, and one that carries a lookup's range (`lookup`, `looked`) is
 * `unparseable`. A page the server fails or answers out of its form ends the search, the
 * pages read kept (read-status rule 19): `pending`, `search-incomplete`, at that page's place where that is past the
 * place the call began from, and otherwise `unreadable` by the read's reason, unless the create read settles, is below
 * the mark or answers `before-position`. A search position that is not an `XrplCursor` is `unparseable`. Every `failed`
 * answer states as `through` the latest validated ledger the read reached: the one `server_info` states first, at which
 * the entry and the thread are read, or, where the payer's search is read, the ledger that search reads to. Where the
 * validated ledger does not show the channel, a position at issue above the latest validated ledger `server_info`
 * states, the issue ledger, is a range the server has not reached: no search, and `pending`, `search-incomplete`, with
 * range left, at the search position given (read-status rules 18 and 19); and with no position at issue a create the
 * search does not hold is `pending`, `absence-unproven` (rule 18).
 */
export async function xrplChannelStatus(
  ref: XrplChannelRef,
  reader: XrplReader,
  query: XrplQuery<XrplChannelRef>,
): Promise<XrplStatus> {
  return answered(() => channelKeys(ref), await channelRead(ref, reader, query));
}

async function channelRead(ref: XrplChannelRef, reader: XrplReader, query: XrplQuery<XrplChannelRef>): Promise<XrplUnsealed> {
  const fault = precheck(query, isChannelRef(ref) ? () => channelKeys(ref) : undefined, reader, isObject(ref) ? (ref as XrplChannelRef).network : undefined);
  if (fault !== undefined) return fault;
  if (query.search?.lookup !== undefined || query.search?.looked !== undefined) return unreadableAnswer("unparseable");
  // The issue ledger, the position at issue the reference states (read-status rule 4), from which the search reads, that
  // ledger included; where it states none, the read has no position (rule 18).
  const issued = ref.position?.number;
  const asked = normalised(fromReference(query, issued));
  try {
    const first = await serverOf(reader);
    if (first.networkId !== undefined && first.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
    const channel = ref.channel.toUpperCase();
    const met: Seen<number, XrplReached>[] = [];
    // A `PaymentChannelCreate` whose metadata creates the channel's entry, or, where the metadata names none, whose
    // `Account`, `Destination` and sequence or ticket give the channel's id: classified, as the act or the transaction
    // that took the channel. Any other transaction the read decodes is passed; false for one it cannot decode.
    const take = async (l: XrplLanded, decoded?: Decoded): Promise<boolean> => {
      const d = decoded ?? (await decodedOf(l));
      if (d === "undecodable") return false;
      const tx = d.tx;
      if (tx.TransactionType !== "PaymentChannelCreate" || d.result !== "succeeded") return true;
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
        ...(l.index === undefined ? {} : { index: l.index }),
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
    // The agreement the create must come after, read once, where a create found, or a step of the channel's thread, is
    // placed against it.
    const boundAt = async (): Promise<{ bound?: Bound<number> }> => {
      const agreed = await agreedOf(ref, reader, first.validated, first.completeLedgers);
      if ("unreadable" in agreed) throw new Unreadable(agreed.unreadable);
      return "bound" in agreed ? { bound: agreed.bound } : {};
    };
    // A thread the position given names is read on from it, whatever the validated ledger now shows of the channel: each
    // of its steps is history.
    const given = query.search?.previous;
    if (given !== undefined) {
      const below = query.search!.seq;
      return await threadOf(reader, channel, { txn: given.toUpperCase(), ledger: query.search!.ledger, ...(below === undefined ? {} : { below }) }, false, take, met, asked, first.validated, await boundAt());
    }
    const entry = await call(() => reader.channel(channel, "validated"));
    if (typeof entry !== "object" || entry === null) unparseable();
    const shown = !("notFound" in entry);
    if (shown) {
      const e = entry as Partial<XrplChannelEntry>;
      if (typeof e.account !== "string" || typeof e.destination !== "string") unparseable();
      if (typeof e.previousTxn !== "string" || !HASH256.test(e.previousTxn) || !isIndex(e.previousLedger)) unparseable();
      return await threadOf(reader, channel, { txn: e.previousTxn.toUpperCase(), ledger: e.previousLedger }, true, take, met, asked, first.validated, await boundAt());
    }
    // A channel the validated ledger does not show: the payer's search for its create. The entry was read at the
    // validated ledger of that call, which may be later than `first.validated`; `server_info` read again after it states,
    // on one server, a validated ledger no earlier, and the search reads to the later of the two.
    const server = await serverOf(reader);
    if (server.networkId !== undefined && server.networkId !== networkId(ref.network)) return unreadableAnswer("chain-mismatch");
    const to = Math.max(first.validated, server.validated);
    const ranges = completeRanges(server.completeLedgers);
    // A position at issue above the latest validated ledger the server serves is a range the server has not reached, not
    // history it lacks (read-status rules 4, 18 and 19): no search, the search position given answered as given.
    if (issued !== undefined && issued > to) {
      const above: Facts<number, XrplReached, Unsealed> = {
        seen: [],
        search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
        history: true,
        start: "above-head",
        through: to,
      };
      return decide(above, asked, NONE);
    }
    // With no position at issue, the search lists from the earliest ledger the server holds, which can have passed the
    // position given, and a server that holds none lists nothing (read-status rule 18).
    const start = issued ?? earliestHeld(ranges, to);
    const none = issued === undefined ? { start: "none" as const } : {};
    let history = issued !== undefined && holds(ranges, issued, server.validated);
    const resumed = query.search;
    const from: Place =
      resumed === undefined || (issued === undefined && start !== undefined && resumed.ledger < start)
        ? { ledger: start ?? to }
        : { ledger: resumed.ledger, ...(resumed.seq === undefined ? {} : { seq: resumed.seq }) };
    const s: Searched = start === undefined ? { whole: true, covered: false, undecoded: [] } : await searchAccount(reader, ref.payer, from, to, take);
    if (!s.covered) history = false;
    // The read answers once it finds the create, so its position carries no transaction found.
    const search = s.at === undefined ? { whole: s.whole } : { whole: s.whole, at: { ledger: s.at.ledger, ...(s.at.seq === undefined ? {} : { seq: s.at.seq }) } };
    const value: Facts<number, XrplReached>["value"] = met[0] === undefined ? undefined : { consumed: true, lapsed: false, mark: met[0].mark };
    const facts: Facts<number, XrplReached, Unsealed> = {
      seen: met,
      ...(value === undefined ? {} : { value }),
      search,
      ...(s.undecoded.length === 0 ? {} : { undecoded: s.undecoded }),
      // A read that ended the search where the call began: the next call would make the reads this one made.
      ...(s.ended !== undefined && !past(s.at ?? from, from) ? { ended: s.ended } : {}),
      history,
      through: to,
      ...none,
      ...(met.length === 0 ? {} : await boundAt()),
    };
    return decide(facts, asked, NONE);
  } catch (e) {
    if (e instanceof Unreadable) return unreadableAnswer(e.reason);
    throw e;
  }
}

/**
 * The read of a channel along its thread (`xrplChannelStatus`): from `link`, the transaction that last modified the
 * channel's entry and the ledger that holds it, back by each transaction's metadata, which names for the entry it
 * modifies the transaction that modified it before (`XrplLanded.modifiedChannels`), to the create whose metadata creates
 * the entry, or, where its metadata names none, whose account, destination and sequence or ticket give the channel's
 * id. A step in a ledger before the agreement's (`bound`), which a transaction this call read names, or the entry where
 * the call began at it (`shown`), shows the create there or before it: `failed`, `before-position`, nothing more read.
 * Each step is `tx` by its hash, at most `XRPL_MAX_PAGES` a call, and lies before the step that named it: in
 * an earlier ledger, or in the same ledger at a lower index (`XrplLanded.index`), which the position carries as `seq`
 * where the next step is in the ledger of the one that named it, so that the walk goes back through the ledger and
 * never meets a step twice. One the server does not find is `history-gap`, one it fails is unreadable by its reason, and
 * one out of the reader's form (`txByHash`: another transaction than the one asked among them), not validated, in
 * another ledger than the link names, not below the index that bounds it, or whose metadata names neither the channel's
 * creation nor an earlier step for it, or names one in its own ledger while giving no index of its own, is
 * `unparseable`; each ends the read at that step (read-status rule 19), `unreadable` where it is the step the call
 * began at, and otherwise `pending`, `search-incomplete`, at that step, as with steps left at the bound. The create
 * found is answered by `decide`, the entry shown being its consumed instrument. `head` is the validated ledger the
 * channel's entry, or the thread's first step, was read at, through which a `failed` answer is proven. A `start` the
 * search position given names (`shown` false) shows nothing of the channel until it is read, so that it is read, and
 * held to be a step of this channel's thread, before its ledger is placed against the agreement's.
 */
async function threadOf(
  reader: XrplReader,
  channel: string,
  start: Link,
  shown: boolean,
  take: (l: XrplLanded, decoded: Decoded) => Promise<boolean>,
  met: Seen<number, XrplReached>[],
  query: XrplDecideQuery<XrplChannelRef>,
  head: number,
  agreed: { readonly bound?: Bound<number> },
): Promise<XrplUnsealed> {
  const bound = agreed.bound?.position;
  let link = start;
  const stop = (reason: UnreadableReason | undefined): XrplUnsealed => {
    if (reason !== undefined && link.txn === start.txn) return unreadableAnswer(reason);
    const at: Unsealed = { ledger: link.ledger, previous: link.txn, ...(link.below === undefined ? {} : { seq: link.below }) };
    const facts: Facts<number, XrplReached, Unsealed> = { seen: [], search: { whole: false, at }, history: true, through: head };
    return decide(facts, query, NONE);
  };
  for (let steps = 0; ; steps++) {
    if (bound !== undefined && (shown || link !== start) && link.ledger < bound) {
      return { state: "failed", reason: "before-position", finality: "validated", through: head, foreign: [] };
    }
    if (steps === XRPL_MAX_PAGES) return stop(undefined);
    let answered: Awaited<ReturnType<typeof txByHash>>;
    try {
      answered = await txByHash(reader, link.txn, null);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      return stop(e.reason);
    }
    if ("notFound" in answered) return stop("history-gap");
    const l = answered.landed;
    if (l.validated !== true || l.ledgerIndex !== link.ledger) return stop("unparseable");
    // Each step lies before the step that named it: in an earlier ledger, or earlier in the same ledger by its index.
    if (link.below !== undefined && (l.index === undefined || l.index >= link.below)) return stop("unparseable");
    // The create: a `PaymentChannelCreate` whose metadata creates the entry, or, where it names none, whose account,
    // destination and sequence or ticket give the channel's id (`take`).
    const known = met.length;
    if (!(await take(l, answered.decoded))) return stop("unparseable");
    if (met.length > known) {
      const facts: Facts<number, XrplReached, Unsealed> = {
        seen: met,
        value: { consumed: true, lapsed: false, mark: "validated" },
        search: { whole: true },
        history: true,
        through: head,
        ...agreed,
      };
      return decide(facts, query, NONE);
    }
    const next = Array.isArray(l.modifiedChannels)
      ? l.modifiedChannels.find((m) => isObject(m) && typeof m.id === "string" && m.id.toUpperCase() === channel)
      : undefined;
    if (next === undefined || typeof next.previousTxn !== "string" || !HASH256.test(next.previousTxn) || !isIndex(next.previousLedger) || next.previousLedger > link.ledger) {
      return stop("unparseable");
    }
    // A step it names in its own ledger lies below its index there, which bounds it; one it names there without an index
    // of its own cannot be placed before it.
    const sameLedger = next.previousLedger === link.ledger;
    if (sameLedger && l.index === undefined) return stop("unparseable");
    link = { txn: next.previousTxn.toUpperCase(), ledger: next.previousLedger, ...(sameLedger ? { below: l.index! } : {}) };
  }
}

/**
 * A step of a channel's thread: the transaction, the ledger that holds it, and, where the step that named it is in the
 * same ledger, that step's index there (`below`), which the transaction's own index must be below.
 */
interface Link {
  readonly txn: string;
  readonly ledger: number;
  readonly below?: number;
}
