/**
 * The reads of the MPP charges on EVM chains, as the profile `read-status` and the `mpp-charge` profile state them, and
 * of the EVM session's opening (`mpp/session/evm`, the profile `mpp/session/evm-tempo`). The EIP-3009 charges
 * (`mpp/charge/evm/authorization`, `mpp/charge/usdc/evm`) make the EIP-3009 read of `evm-eip3009.ts` over `statusOf`.
 * The Permit2 charge reads the single-use value at the final mark and at the latest head, and searches for the payer's
 * acts carrying the nonce or the challenge's witness word, from the position at issue the reference states (`startOf`),
 * which its `reference` takes from the challenge the payment answers, to the latest head, in the pages, with the
 * position carrying the transaction that consumed the value and with the look-back below the position at issue, that
 * the EIP-3009 read makes (`evm-x402.ts` `search` and `searchDown`); each transaction met is
 * classified from what landed against the reference's payer and the option's payee. The session's opening is read
 * alike, by its funding, its search being no search for H. The `transaction` and `hash` charges, at coverage `none`,
 * read the transaction the credential names. `decide` composes every answer.
 */
import {
  addressOfWord,
  addressWord,
  bytes32Word,
  bytesOf,
  concat,
  hexOf,
  keccakHex,
  uintOf,
  uintWord,
  wordAt,
  type Hex,
} from "../evm-abi.js";
import { isAddress, isHexAddress, isObject, normalHash, uint256Of } from "../fields.js";
import {
  AUTHORIZATION_STATE_SELECTOR,
  AUTHORIZATION_USED_TOPIC,
  NONCE_BITMAP_SELECTOR,
  TRANSFER_TOPIC,
  carriedActs,
  evmLedger,
  isEvmQuery,
  isLog,
  isReceipt,
  movedOn,
  pagesMovedOn,
  namesAsked,
  proofMovedOn,
  readerFault,
  receiptIndex,
  rejected,
  startOf,
  type EvmDecideQuery,
  type EvmLog,
  type EvmCursor,
  type EvmMark,
  type EvmQuery,
  type EvmReceipt,
  type EvmTransaction,
} from "./evm.js";
import type { EvmLogEntry, EvmSearchReader } from "./evm-search.js";
import { decide, fromReference, type Facts, type Moved, type Seen, type StatusAnswer, type UnreadableReason } from "./read.js";
import { isAgreedAt, type AgreedAt } from "./agreed.js";
import type { AtrHash } from "./core.js";
import { evmAgreed } from "./evm-agreed.js";
import { challengeHash, challengeId } from "../mpp-challenge.js";
import { MAX_CHALLENGES } from "./bounds.js";
import type { AtIssue } from "./position.js";
import { EIP3009_PRESENTED, eip3009CallsIn, eip3009Spec } from "./evm-eip3009.js";
import { MAX_SEARCH_PAGES, SEARCH_PAGE_BLOCKS, search, searchDown, spelledAs, statusOf, walkedBody, type Filter } from "./evm-x402.js";
import { memoCalls, notMet, placeByHash, setAside, walkBlocks, walkCovers, walkFloor, walkMet, type EvmBlockReader, type EvmProof, type NotMet, type ValueAt, type Walked, type WalkMet } from "./evm-block-walk.js";
import { bindWord, isOfSearch, searchDigest } from "./search-position.js";

/** keccak256("AuthorizationCanceled(address,bytes32)"), EIP-3009's cancellation of a nonce. */
export const AUTHORIZATION_CANCELED_TOPIC = keccakHex("AuthorizationCanceled(address,bytes32)");
/** keccak256("UnorderedNonceInvalidation(address,uint256,uint256)"), Permit2's cancellation of a word of nonces. */
export const UNORDERED_NONCE_INVALIDATION_TOPIC = keccakHex("UnorderedNonceInvalidation(address,uint256,uint256)");

/** Whether an act is the payment the reference was built from, `Seen.presented`. */
export type Presentation = Seen<bigint, EvmMark>["presented"];

/** One transfer an act made, named by its transaction and its `Transfer` log's position among the receipt's logs. */
export type EvmMoved = Moved & { readonly transaction: Hex; readonly place: number };

/**
 * What an MPP EVM charge's `status` answers: `read-status`'s answer, with `presented` on `settled`, its search position
 * an `EvmCursor`.
 */
export type MppEvmStatus = StatusAnswer<bigint, EvmMark, EvmCursor>;

/**
 * The reader of an MPP EVM charge's read: `EvmSearchReader`, and `archival`, set where the seller declares the endpoint
 * archival, by which a lookup at coverage `none` shows that it holds the history its transaction would be in.
 */
export type MppEvmReader = EvmSearchReader & { readonly archival?: boolean };

/** The members of what the payer signed, as read from a landed act or as presented, each a lowercase string. */
export type Signed = Readonly<Record<string, string>>;

/**
 * A transaction a read met, with what the payer signed in it where the read shows every member its form names;
 * `landed`, the members of what the payer signed as the token logged them, where the read reads them from logs, as a
 * Permit2 witness transfer's `transfers`, each recipient with the amount its token logged to it; and `takenIn`,
 * `block` where the read shows that the value was consumed within this transaction's block and cannot show that this
 * transaction consumed it, as a Permit2 invalidation that covers a bit unset at the block before it shows: a
 * transaction earlier in the block may have taken the bit, and the invalidation, which does not revert on a bit already
 * set, then took nothing. Such a consumer proves no absence (read-status rule 25).
 */
type SeenEvm = Seen<bigint, EvmMark> & {
  readonly signed?: Signed;
  readonly landed?: Signed;
  readonly moved?: readonly EvmMoved[];
  readonly takenIn?: "block";
};
type Act = Omit<SeenEvm, "transaction" | "position" | "mark" | "presented">;

/** `yes` where every member the landed act shows equals the presented one, `no` where one differs, `unshown` else. */
export function presentation(presented: Signed | undefined, signed: Signed | undefined): Presentation {
  if (presented === undefined || signed === undefined) return "unshown";
  for (const [k, v] of Object.entries(signed)) {
    if (presented[k] === undefined) return "unshown";
    if (presented[k] !== v) return "no";
  }
  return "yes";
}

/**
 * Whether an act is the payment presented: `no` where what its token logged (`landed`) differs from a member presented,
 * as where a fee-on-transfer token moved less than the payer signed for; else what the payer signed compared.
 */
function presentedAs(presented: Signed | undefined, act: { readonly signed?: Signed; readonly landed?: Signed }): Presentation {
  return presentation(presented, act.landed) === "no" ? "no" : presentation(presented, act.signed);
}

/** The reason of a rejected read: a rejection that names missing history `history-gap`, any other as `rejected` reads it. */
export function whyRejected(e: unknown): UnreadableReason {
  return isObject(e) && e["kind"] === "history" ? "history-gap" : rejected(e);
}

const lower = (h: string): string => h.toLowerCase();
const same = (a: unknown, b: unknown): boolean => typeof a === "string" && typeof b === "string" && lower(a) === lower(b);

/** The party a signer is against the reference's payer and the option's payee. */
function partyOf(signer: string | undefined, payer: string, payee: string): "payer" | "payee" | "other" {
  if (signer === undefined) return "other";
  if (same(signer, payee)) return "payee";
  return same(signer, payer) ? "payer" : "other";
}

function topicAddress(t: unknown): Hex | undefined {
  const b = bytesOf(t);
  return b === undefined || b.length !== 32 ? undefined : addressOfWord(b);
}

function addressTopic(a: Hex): Hex {
  return hexOf(addressWord(a));
}

/** A `Transfer` log's parts and its position among the receipt's logs. */
interface TransferAt {
  readonly token: Hex;
  readonly from: Hex;
  readonly to: Hex;
  readonly value: bigint;
  readonly log: number;
}

/**
 * The system emitter of EIP-7708's native-value `Transfer` log. On Arc each USDC transfer also emits a `Transfer` from
 * it, in 18 decimals and before every other log of its transaction, beside the USDC contract's own `Transfer` in 6, and
 * a plain native send emits it alone (Arc's documentation, *How-to: Detect and process deposits* and *USDC system
 * events*, read on 2026-11-16). It is no asset contract's own `Transfer`: no read pairs it, records it as what moved, or
 * counts it as a second transfer.
 */
export const SYSTEM_TRANSFER_EMITTER = "0xfffffffffffffffffffffffffffffffffffffffe" as Hex;

/** The ERC-20 `Transfer` logs of a receipt: three topics, one data word, from a contract, never the system emitter. */
function transfersIn(logs: readonly EvmLog[]): TransferAt[] {
  const out: TransferAt[] = [];
  logs.forEach((l, i) => {
    if (l.topics.length !== 3 || !same(l.topics[0], TRANSFER_TOPIC) || !isHexAddress(l.address)) return;
    if (same(l.address, SYSTEM_TRANSFER_EMITTER)) return;
    const from = topicAddress(l.topics[1]);
    const to = topicAddress(l.topics[2]);
    const data = bytesOf(l.data);
    if (from === undefined || to === undefined || data === undefined || data.length !== 32) return;
    out.push({ token: lower(l.address) as Hex, from, to, value: uintOf(data), log: i });
  });
  return out;
}

function movedOf(t: TransferAt, transaction: Hex): EvmMoved {
  return { asset: t.token, amount: t.value.toString(), to: t.to, transaction, place: t.log };
}

/** A selector's call found at any byte offset of `input`: its offset, its selector and its argument bytes. */
function callsIn(input: Uint8Array, selectors: readonly Hex[]): { at: number; selector: Hex; args: Uint8Array }[] {
  const sel = selectors.map((s) => bytesOf(s)!);
  const out: { at: number; selector: Hex; args: Uint8Array }[] = [];
  for (let at = 0; at + 4 <= input.length; at++) {
    const i = sel.findIndex((s) => s.every((b, j) => input[at + j] === b));
    if (i >= 0) out.push({ at, selector: selectors[i]!, args: input.subarray(at + 4) });
  }
  return out;
}

/** Whether `input` holds the 32-byte `word` at any byte offset. */
function inputCarries(input: Uint8Array, word: Hex): boolean {
  const w = bytesOf(word);
  if (w === undefined || w.length !== 32) return false;
  next: for (let i = 0; i + 32 <= input.length; i++) {
    for (let j = 0; j < 32; j++) if (input[i + j] !== w[j]) continue next;
    return true;
  }
  return false;
}

/**
 * The members of an EIP-3009 payment presented (`read-status`, `presented`): the token under whose domain it is signed,
 * the challenge's `currency`, and `from`, `to`, `value` and `nonce`, lowercase, `value` in decimal; the validity window
 * is no member.
 */
export function eip3009Presented(token: Hex, from: Hex, to: Hex, value: bigint, nonce: Hex): Readonly<Record<string, string>> {
  return { token: token.toLowerCase(), from: from.toLowerCase(), to: to.toLowerCase(), value: value.toString(), nonce: nonce.toLowerCase() };
}

/** A word as `0x` and 64 lowercase hex digits. */
function wordHex(w: Uint8Array): Hex {
  return hexOf(w);
}

// ── The read every logs-searching charge shares.

/** The heads a read is made at, each with its time. */
interface Heads {
  readonly final: { readonly number: bigint; readonly timestamp: bigint };
  readonly safe: { readonly number: bigint; readonly timestamp: bigint };
  readonly latest: { readonly number: bigint; readonly timestamp: bigint };
}

/**
 * A transaction a read classifies: its hash, its receipt, and its body, read once where asked for. A body the endpoint
 * does not return, though it returned the receipt, is the node not holding a transaction its own receipt names,
 * `history-gap`, and one out of the reader's form, one that names another transaction among them, `unparseable`: either
 * ends the search at the transaction, and never makes it one the read cannot decode (read-status rule 19). The body of a
 * transaction the block walk met is taken from the signed bytes the walk held to its hash, never from an answer by its
 * hash (the profile `eip155-block-walk`, rule 8): `undecodable` where lcp does not read those bytes, which makes the
 * transaction an item the search could not decode.
 */
interface TxView {
  readonly hash: Hex;
  readonly receipt: EvmReceipt;
  readonly tx: () => Promise<EvmTransaction | { readonly unreadable: UnreadableReason } | { readonly undecodable: true }>;
}

/** What classifying a transaction gives: the acts it holds, an item the read cannot decode, or a read that failed. */
type Classified = { readonly seen: readonly Act[] } | { readonly undecodable: true } | { readonly unreadable: UnreadableReason };

/** The reference fields every logs-searching read takes. */
export interface ChargeRefBase {
  readonly network: `eip155:${string}`;
  readonly payee: string;
  readonly payer: Hex;
  /**
   * The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a
   * block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status`
   * starts its read from it (`startOf`); absent where the challenge states none.
   */
  readonly position?: AtIssue<bigint, Hex>;
  /** A transaction a settler or the caller named, read beside the search, as the landed form gives it; never needed. */
  readonly transaction?: Hex;
}

/** A read of a charge that searches its logs: the value it reads, its bound, its filters, how it classifies a transaction. */
interface ChargeSpec<R extends ChargeRefBase> {
  readonly check: (ref: unknown) => ref is R;
  /** Whether the single-use value is consumed in the state after `block`. */
  readonly value: (ref: R, reader: MppEvmReader, block: bigint) => Promise<boolean | { readonly unreadable: UnreadableReason }>;
  /** The signed bound: lapsed at a block whose time is at or past `at` (`inclusive`), or past it. */
  readonly deadline: (ref: R) => { readonly at: bigint; readonly inclusive: boolean };
  readonly filters: (ref: R) => readonly Filter[];
  /**
   * Set where the filters reach every act carrying H that the charge reads, on every contract, so that the block walk
   * of the profile `eip155-block-walk`, read whole, proves absence (read-status rule 25) on a network that profile
   * lists: the walk begins in the first call that reads, at the final mark, that the instrument presented can land no
   * more, and is the search a `failed` rests on from then on. It
   * answers what the walk's position is bound to beside its filters: H, the nonce and the signed bound. Absent where an
   * index narrows the search to one token, payee or channel, which no walk of its filters widens.
   */
  readonly walks?: (ref: R) => readonly Hex[];
  /**
   * The logs that find the transaction that consumed the value, read downward from the position at issue (`searchDown`)
   * where the search read to the latest head found none above it; absent where no indexed log finds it.
   */
  readonly consumers?: (ref: R) => readonly Filter[];
  /**
   * The acts a transaction holds, classified against the reference; `below` where the read met it below the position
   * at issue, where only an act that consumed the value is kept.
   */
  readonly classify: (ref: R, view: TxView, reader: MppEvmReader, below: boolean) => Promise<Classified>;
  /** The members of the payment presented, as a reference holds them. */
  readonly presented: (ref: unknown) => Signed | undefined;
}

const QUERY_UNPARSEABLE: MppEvmStatus = Object.freeze({ state: "unreadable", reason: "unparseable", foreign: [] });

/** The `status` of a charge whose read searches its logs, at coverage `full`. */
function chargeStatus<R extends ChargeRefBase>(
  spec: ChargeSpec<R>,
): (ref: R, reader: MppEvmReader, query: EvmQuery<unknown>) => Promise<MppEvmStatus> {
  return async (ref, reader, query) => {
    // The read starts from the position at issue the reference states, and from nothing the caller's query holds.
    const start = startOf(ref);
    if (!isEvmQuery(query) || start === null) return QUERY_UNPARSEABLE;
    const q = fromReference(query, start);
    const read = await chargeFacts(spec, ref, reader, q);
    if ("unreadable" in read) return { state: "unreadable", reason: read.unreadable, foreign: [] };
    return decide(read.facts, q, evmLedger("full"));
  };
}

/** The final, `safe` and latest heads, each with its time; a network that serves no `safe` mark reads it as the final one. */
async function headsOf(reader: MppEvmReader): Promise<Heads | { unreadable: UnreadableReason }> {
  try {
    const final = await reader.block("finalized");
    let safe = final;
    try {
      safe = await reader.block("safe");
    } catch {
      // A mark the endpoint refuses is not declared: the final one stands for it.
    }
    const latest = await reader.block("latest");
    if (!isBlock(final) || !isBlock(safe) || !isBlock(latest)) return { unreadable: "unparseable" };
    const s = safe.number < final.number ? final : safe;
    return { final, safe: s, latest: latest.number < s.number ? s : latest };
  } catch (e) {
    return { unreadable: whyRejected(e) };
  }
}

function isBlock(b: unknown): b is { number: bigint; timestamp: bigint } {
  return isObject(b) && typeof b["number"] === "bigint" && typeof b["timestamp"] === "bigint" && b["number"] >= 0n;
}

/** The other acts the caller gave: by transaction, each in the caller's spelling by its lowercase form; and by reference. */
function othersOf(query: EvmQuery<unknown>): { byTx: Map<string, string>; byRef: unknown[] } {
  const byTx = new Map<string, string>();
  const byRef: unknown[] = [];
  for (const o of (query.others ?? []) as readonly Record<string, unknown>[]) {
    if (typeof o["transaction"] === "string") byTx.set(lower(o["transaction"]), o["transaction"]);
    else if ("ref" in o) byRef.push(o["ref"]);
  }
  return { byTx, byRef };
}

/**
 * What a logs-searching read observed, for `decide`, or the reason it established nothing. `query.after` is the block
 * of the position at issue the reference states (`startOf`), where it states one.
 */
async function chargeFacts<R extends ChargeRefBase>(
  spec: ChargeSpec<R>,
  ref: R,
  reader: MppEvmReader,
  query: EvmDecideQuery,
): Promise<{ facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } | { unreadable: UnreadableReason }> {
  if (!isObject(ref)) return { unreadable: "unparseable" };
  const fault = readerFault(ref, reader);
  if (fault !== undefined) return { unreadable: fault };
  if (!spec.check(ref)) return { unreadable: "unparseable" };
  if (ref.transaction !== undefined && normalHash(ref.transaction) === null) return { unreadable: "unparseable" };
  // The position at issue the reference states, its block and that block's hash; `query.after` is its block.
  const issued = query.after === undefined ? undefined : ref.position!;
  // The block the read starts from, the one after the position at issue. A walk position given is this search's only
  // where it began there and walks its network and filters, for this H, nonce and signed bound, under that position's
  // hash, to an end it was fixed to (`EvmProof`, `isOfSearch`): one carried from another payment's search, or made under
  // another stated position, or edited, is refused before anything is read, as a position out of form is.
  const from = query.after !== undefined ? query.after + 1n : 0n;
  const digest = searchDigest(ref.network, spec.filters(ref), [...(spec.walks?.(ref) ?? []), issued?.hash ?? "0x"]);
  const givenProof = query.search?.proof;
  if (givenProof !== undefined && !isOfSearch(givenProof, from, digest)) return { unreadable: "unparseable" };

  const heads = await headsOf(reader);
  if ("unreadable" in heads) return heads;
  const markOf = (block: bigint): EvmMark =>
    block <= heads.final.number ? "finalized" : block <= heads.safe.number ? "safe" : "latest";
  // What a `failed` answer states its absence is proven to (read-status rule 25), a final block: the final head, and
  // the walk's end where that is lower (`compose`).
  const through = heads.final.number;
  // A position at issue above the final head the reader serves is a range the reader has not reached (read-status rules
  // 4, 18 and 19): the read makes no search from it, and an act carrying H that the lookup by hash finds stands. Where
  // the reference states no position, the read has no start for a search to prove absence from (rule 18): its listing
  // from block 0 finds the act where it can, and it makes no walk.
  const aboveHead = query.after !== undefined && query.after > heads.final.number;
  const startFact = query.after === undefined ? { start: "none" as const } : aboveHead ? { start: "above-head" as const } : {};

  // The single-use value at the final mark and at the latest head; the bound against each head's time.
  const atFinal = await spec.value(ref, reader, heads.final.number);
  if (typeof atFinal !== "boolean") return atFinal;
  const atLatest = heads.latest.number === heads.final.number ? atFinal : await spec.value(ref, reader, heads.latest.number);
  if (typeof atLatest !== "boolean") return atLatest;
  const bound = spec.deadline(ref);
  const past = (t: bigint): boolean => (bound.inclusive ? t >= bound.at : t > bound.at);
  const lapsedFinal = past(heads.final.timestamp);
  const lapsed = lapsedFinal || past(heads.safe.timestamp) || past(heads.latest.timestamp);
  const valueMark: EvmMark = lapsedFinal || !lapsed ? "finalized" : past(heads.safe.timestamp) ? "safe" : "latest";
  const value = { consumed: atFinal, lapsed, mark: valueMark, head: { consumed: atLatest } };
  // Whether the instrument presented can land no more, read at the final mark: the value consumed there, or its bound
  // passed there and the value unconsumed at both heads. The first call that reads so begins the block walk (below).
  const dead = atFinal || (lapsedFinal && !atLatest);

  const { byTx, byRef } = othersOf(query);
  const name = (h: Hex): Hex => (byTx.get(lower(h)) as Hex | undefined) ?? h;
  const seen: SeenEvm[] = [];
  // The items the search could not decode, each with its block, by which they are named in the order the search meets
  // them: the search reads on past each, and none holds its position (read-status rule 19). `listed` is one the pages
  // met: under the block walk, which meets every one up to its end itself, it is no item of the search.
  const undecoded: { transaction: Hex; block: bigint; listed?: boolean }[] = [];
  // Whatever ends the search keeps what was read (read-status rule 19): a call the endpoint fails, a rate limit among
  // them, an answer out of the reader's form, or a classification that cannot be completed holds the search at the read
  // that ended it. Where that read ended the search at the position the call began from, the answer is `unreadable` by
  // its reason unless what was read decides it (`Facts.ended`). One transaction read and classified: `missing` where
  // the endpoint holds no receipt for it, and `failed` where a read of it did not complete: its receipt, its body or a
  // call its classification makes failed or answered out of its form. Below the position at issue (`below`), only the
  // acts that consumed the value are kept, and an item the read cannot decode there is no item of the search. A
  // transaction the block walk met is read by its receipt as the walk read it, held whole to its block's header, which
  // stands for the receipt read by its hash, and by the body its signed bytes hold, which the walk held to its hash,
  // never by an answer by its hash. The reader the classification reads through, each `call` made once (`memoCalls`): a
  // transaction the walk met is classified as part of its block's read, and again after the walk, which then reads
  // nothing again.
  const classing = memoCalls(reader);
  // Each receipt read by its transaction's hash that a transaction was classed by, by that hash in lowercase; one classed
  // by the receipt the walk held whole to its block's header is not in it (`placeByHash`, `notMet`).
  const placed = new Map<string, EvmReceipt>();
  // The value as read at the final mark and at the latest head, to which such a receipt is held.
  const valueAt: ValueAt = { final: { block: heads.final.number, consumed: atFinal }, latest: { block: heads.latest.number, consumed: atLatest } };
  /**
   * On a charge the walk serves, each transaction classed by its receipt read by its hash, which the walk did not meet,
   * held to what the call read of the chain, with or without the walk (`notMet`, the profile `eip155-block-walk` rule
   * 8), the walk's range running from the block after the position at issue to the latest head: one that does not hold
   * is set aside (`setAside`) and decides nothing; what it does to the search is the caller's.
   */
  const aside: SeenEvm[] = [];
  const notHeld = async (walk?: { readonly walked: Walked; readonly carried?: EvmProof; readonly reader?: EvmBlockReader }): Promise<NotMet[]> => {
    if (spec.walks === undefined) return [];
    const off = await notMet(placed, seen, { start: query.after !== undefined ? query.after + 1n : 0n, latest: heads.latest.number, value: valueAt, ...walk });
    setAside(seen, off, aside);
    return off;
  };
  /** The transaction `hash`'s classification by its receipt and its body (`TxView`), as `read` makes it. */
  const classifiedBy = (hash: Hex, receipt: EvmReceipt, below: boolean, met?: WalkMet) => {
    let body: EvmTransaction | { unreadable: UnreadableReason } | { undecodable: true } | undefined;
    const view: TxView = {
      hash,
      receipt,
      tx: async () => {
        if (body !== undefined) return body;
        if (met !== undefined) {
          body = walkedBody(hash, met.signed);
          return body;
        }
        try {
          const t = await reader.transaction(hash);
          // A body the endpoint does not return, though it returned the receipt: the node does not hold a transaction its
          // own receipt names.
          body =
            t === null
              ? { unreadable: "history-gap" }
              : isObject(t) && namesAsked(t.hash, hash) && typeof t.input === "string"
                ? t
                : { unreadable: "unparseable" };
        } catch (e) {
          body = { unreadable: whyRejected(e) };
        }
        return body;
      },
    };
    return spec.classify(ref, view, classing, below);
  };
  const read = async (
    key: string,
    hash: Hex,
    below = false,
    met?: WalkMet,
    listed = false,
  ): Promise<{ missing: true } | { failed: UnreadableReason } | undefined> => {
    let receipt: EvmReceipt | null;
    try {
      receipt = met?.receipt ?? (await reader.receipt(hash));
    } catch (e) {
      return { failed: whyRejected(e) };
    }
    if (receipt === null) return { missing: true };
    if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, hash) || !receipt.logs.every(isLog)) return { failed: "unparseable" };
    placeByHash(placed, hash, receipt, met);
    const c = await classifiedBy(hash, receipt, below, met);
    if ("unreadable" in c) return { failed: c.unreadable };
    if ("undecodable" in c) {
      if (!below) undecoded.push({ transaction: name(hash), block: receipt.blockNumber, listed });
      return undefined;
    }
    for (const a of below ? c.seen.filter((x) => x.consumed) : c.seen) {
      const given = byTx.has(key) || (a.signed !== undefined && byRef.some((o) => presentation(spec.presented(o), a.signed) === "yes"));
      seen.push({
        ...a,
        presented: presentedAs(spec.presented(ref), a),
        transaction: name(hash),
        position: receipt.blockNumber,
        mark: markOf(receipt.blockNumber),
        ...(given ? { given } : {}),
      });
    }
    return undefined;
  };

  // The transaction the reference names, read before the search by its hash: no part of the search, it moves it nowhere,
  // and an act it finds is an act found. A failure to read it ends the read where the call began: `unreadable` by its
  // reason.
  const named = ref.transaction === undefined ? undefined : lower(ref.transaction);
  // Where the read finds more than one act asked about, under whatever single-use value, `decide` settles on one of them
  // by read-status rule 15's one order, which the read does not choose for: before it answers, the read marks the
  // transaction the reference names, as a settler names the one it sent (`referenced`), and keeps the transactions by
  // position, the lowest first.
  const isNamed = (x: SeenEvm): boolean => named !== undefined && lower(x.transaction) === named;
  const inOrder = (): void => {
    for (let i = 0; i < seen.length; i++) if (isNamed(seen[i]!)) seen[i] = { ...seen[i]!, referenced: true };
    seen.sort((x, y) => (x.position! < y.position! ? -1 : x.position! > y.position! ? 1 : 0));
  };
  let namedMissing = false;
  if (ref.transaction !== undefined) {
    const r = await read(named!, ref.transaction);
    if (r !== undefined && "missing" in r) namedMissing = true;
    else if (r !== undefined) return { unreadable: r.failed };
  }

  // Above the final head the reader serves, the lookup of the transaction the reference names is the whole read: no
  // search from the position at issue, no read of what the search position given carries, and that search position
  // answered as given, so that no progress is lost (read-status rules 18 and 19).
  if (aboveHead) {
    await notHeld();
    inOrder();
    return {
      facts: {
        seen,
        value,
        search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
        ...(undecoded.length === 0 ? {} : { undecoded: undecoded.map((u) => ({ transaction: u.transaction })) }),
        history: true,
        through,
        ...startFact,
      },
    };
  }

  // The transaction the position given carries (`found`): a page of an earlier call met it and it took the value, and
  // the range this call resumes from no longer lists it, so it is read again by its hash, before the search, as every
  // call that resumes from that position reads it first. A read of it that does not complete is one no call passes by
  // moving the search on with the head: it ends the search at the position the call began from, and the answer is
  // `unreadable` by its reason unless what was read decides it (read-status rule 19). So is each act an earlier call
  // found above the final head (`acts`), but that one the endpoint holds no receipt for may have been replaced, and
  // proves nothing until the final head has passed its block (`carriedActs`), so it ends no search.
  const carried = query.search?.found;
  const acts = query.search?.acts ?? [];
  // The transactions read by their hash before the search, by it in lowercase, and those the endpoint holds no receipt
  // for. The transaction the reference names was read above.
  const looked = new Map<string, Hex>(ref.transaction === undefined ? [] : [[named!, ref.transaction]]);
  const missing = new Set<string>(namedMissing ? [named!] : []);
  for (const hash of [...(carried === undefined ? [] : [carried]), ...acts.map((a) => a.transaction)]) {
    const key = lower(hash);
    const first = !looked.has(key);
    looked.set(key, hash);
    let r = first ? await read(key, hash) : missing.has(key) ? ({ missing: true } as const) : undefined;
    if (r !== undefined && "missing" in r) {
      missing.add(key);
      if (hash !== carried) r = undefined;
    }
    if (r !== undefined) {
      await notHeld();
      inOrder();
      return {
        facts: {
          seen,
          value,
          search: { whole: false, at: query.search! },
          ...(undecoded.length === 0 ? {} : { undecoded: undecoded.map((u) => ({ transaction: u.transaction })) }),
          ended: "failed" in r ? r.failed : "history-gap",
          history: true,
          through,
          ...startFact,
        },
      };
    }
  }

  // The search, from the position an earlier answer returned, else just after the position at issue. A first
  // page that fails ends the search where the call began: what the named transaction's lookup read stands only where it
  // decides the answer (`Facts.ended`).
  const start = query.search?.block ?? (query.after !== undefined ? query.after + 1n : 0n);
  // An endpoint whose latest head is below the block before the search position an earlier answer returned, the
  // position at issue, where the reference states one, being one its final head has reached, shows that it does not
  // hold what the search asks: it is behind the search's own position, and ends the search where the call began,
  // `history-gap`, never a range read whole with nothing in it (read-status rule 19).
  if (start > heads.latest.number + 1n) {
    await notHeld();
    inOrder();
    return {
      facts: {
        seen,
        value,
        search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
        ...(undecoded.length === 0 ? {} : { undecoded: undecoded.map((u) => ({ transaction: u.transaction })) }),
        ended: "history-gap",
        history: true,
        through,
        ...startFact,
      },
    };
  }
  const filters = spec.filters(ref);
  // The block walk (the profile `eip155-block-walk`): on a charge whose search reaches every act carrying H, from a
  // position at issue, on a network that profile lists from a block at or below the search's start, through a reader
  // with `headers`, `blockReceipts` and `raw`; where the reference states no position, no walk, and the listing
  // answers. It begins in the first call that reads, at the final mark, that the instrument presented can land no more
  // (`dead`), and once begun, as the position given carries it (`EvmCursor.proof`), it is the search a `failed` answer
  // rests on, from the search's start to the head it is fixed to read to (`EvmProof.end`). Beside it, each call reads the
  // pages from where they stood to the latest head, which find an act above that end; no `failed` waits on them.
  const floor = spec.walks !== undefined ? walkFloor(ref.network) : undefined;
  const walker: EvmBlockReader | undefined =
    issued !== undefined && floor !== undefined && from >= floor && filters.length > 0
      ? { headers: (a, b) => reader.headers(a, b), blockReceipts: (h) => reader.blockReceipts(h), receipt: (t) => reader.receipt(t), raw: (t) => reader.raw(t) }
      : undefined;
  const carriedProof = walker === undefined ? undefined : query.search?.proof;
  // lcp's read order (the profile `eip155-block-walk`, rules 12 and 14): the transactions the walk met in a block are
  // classified as part of that block's read, before the walk reads the next, so that a reader that finishes the block in
  // hand past its deadline finishes their classification reads too; the classification after the walk reads them again
  // through `classing`, which answers what they answered.
  const finish = async (es: readonly EvmLogEntry[], met: (hash: string) => WalkMet | undefined): Promise<void> => {
    const keys = new Map<string, Hex>();
    for (const e of es) keys.set(e.transactionHash.toLowerCase(), e.transactionHash);
    for (const [key, hash] of keys) {
      const m = met(key);
      if (m === undefined) continue;
      try {
        await classifiedBy(hash, m.receipt, false, m);
      } catch {
        // The classification after the walk makes this read again through `classing`, and answers its failure.
      }
    }
  };
  const walk = (reader: EvmBlockReader, proof?: EvmProof): Promise<Walked> =>
    walkBlocks(reader, filters, {
      start: from,
      issued: issued!.hash,
      digest,
      ...(proof === undefined ? {} : { proof }),
      final: heads.final.number,
      latest: heads.latest.number,
      finish,
    });
  // The position the call began from (read-status rule 19): `block` and how far below the position at issue the read
  // has read, nothing where the reference states none (`below` the block after that position), and the block walk's
  // position.
  const below0 = query.search?.below ?? (query.after !== undefined ? query.after + 1n : undefined);
  const began = { block: start, ...(below0 === undefined ? {} : { below: below0 }), ...(carriedProof === undefined ? {} : { proof: carriedProof }) };
  // Each read of the pages above the position at issue that ended the search, with its reason and the block it holds
  // the search at; with the transaction, by its lowercase hash, where it is the read of a transaction the search met
  // (`hold`); `walk` where it is a read of a transaction the block walk met, or of one in a block it read.
  const stops: { block: bigint; why: UnreadableReason; key?: string; walk?: boolean }[] = [];
  let span = query.search?.span;
  let walked: Walked | undefined;
  // Every transaction the search met, but those read by their hash before it (`looked`).
  const hashes = new Map<string, Hex>();
  // The lowest block the search met each transaction in.
  const metAt = new Map<string, bigint>();
  const meet = (list: readonly EvmLogEntry[]): [string, Hex][] => {
    const fresh: [string, Hex][] = [];
    for (const e of list) {
      const key = lower(e.transactionHash);
      if (!looked.has(key) && !hashes.has(key)) {
        hashes.set(key, e.transactionHash);
        fresh.push([key, e.transactionHash]);
      }
      const met = metAt.get(key);
      if (met === undefined || e.blockNumber < met) metAt.set(key, e.blockNumber);
    }
    return fresh;
  };
  // The lowest block of a transaction the pages met that the read could not read, and of one the block walk met.
  let unread: bigint | undefined;
  let walkUnread: bigint | undefined;
  // A transaction the search met whose receipt the endpoint does not hold, as where the logs and the receipt are answered
  // by backends at different heads (`history-gap`: the node does not hold what its own listing names), or a read of
  // which did not complete after the pages that met it were read, by its reason: it is unread, and so is the search.
  // The pages read stand. One the pages met holds the pages alone, and one the walk met the walk.
  const hold = (key: string, why: UnreadableReason): void => {
    const met = metAt.get(key)!;
    if (walkMet(walked, key) !== undefined) return holdWalk(key, met, why);
    if (unread === undefined || met < unread) unread = met;
    stops.push({ block: met, why, key });
  };
  const holdWalk = (key: string, block: bigint, why: UnreadableReason): void => {
    if (walkUnread === undefined || block < walkUnread) walkUnread = block;
    stops.push({ block, why, key, walk: true });
  };
  // Sets aside what the pages read of the transaction `key` before the walk: its rows, where they met it (those read by
  // their hash before the search keep what their lookups gave, which the walk's receipt replaces where the walk met
  // them), the block it was met in, and the reads of it that held the search.
  const forget = (key: string): void => {
    if (!looked.has(key)) {
      for (let i = seen.length - 1; i >= 0; i--) if (lower(seen[i]!.transaction) === key) seen.splice(i, 1);
      for (let i = undecoded.length - 1; i >= 0; i--) if (lower(undecoded[i]!.transaction) === key) undecoded.splice(i, 1);
      hashes.delete(key);
    }
    metAt.delete(key);
    for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.key === key) stops.splice(i, 1);
    unread = undefined;
    for (const x of stops) if (x.key !== undefined && (unread === undefined || x.block < unread)) unread = x.block;
  };
  // Each transaction met and not yet read, read and classified: by the receipt the walk read where it read one
  // (`byWalk`). A transaction the walk met is classified by that receipt, held whole to its block's header, never by an
  // answer by its hash: those read by their hash before the search (`looked`) are read again so where the walk met them,
  // what their lookups gave set aside. One its lookup found no receipt for, met by the search where the walk read no
  // receipt of it, is unread.
  const classify = async (met: readonly [string, Hex][], byWalk: boolean): Promise<void> => {
    for (const [key, hash] of looked) {
      const verified = byWalk ? walkMet(walked, key) : undefined;
      if (verified === undefined) {
        if (missing.has(key) && metAt.has(key) && walkMet(walked, key) === undefined) hold(key, "history-gap");
        continue;
      }
      for (let i = seen.length - 1; i >= 0; i--) if (lower(seen[i]!.transaction) === key) seen.splice(i, 1);
      for (let i = undecoded.length - 1; i >= 0; i--) if (lower(undecoded[i]!.transaction) === key) undecoded.splice(i, 1);
      const r = await read(key, hash, false, verified);
      if (r !== undefined) hold(key, "failed" in r ? r.failed : "history-gap");
    }
    for (const [key, hash] of met) {
      const r = await read(key, hash, false, walkMet(walked, key), !byWalk);
      if (r !== undefined) hold(key, "failed" in r ? r.failed : "history-gap");
    }
  };
  // The walk the position given carries reads on first, from its own position, so that a listing that is slow, narrow or
  // refused takes nothing from it.
  if (carriedProof !== undefined) {
    walked = await walk(walker!, carriedProof);
    await classify(meet(walked.entries), true);
  }
  // The pages, from the position the call began from, or, where the block at the position at issue has another hash than
  // the position states, from the search's start: the read then proves nothing, and an act it finds decides.
  const searched = await search(reader, filters, walked?.mismatch === true ? from : start, heads.latest.number, span === undefined ? {} : { span });
  if ("unreadable" in searched) stops.push({ block: start, why: searched.unreadable });
  const s: { entries: readonly EvmLogEntry[]; whole: boolean; at?: bigint; pages: number; span?: bigint } =
    "unreadable" in searched ? { entries: [], whole: false, at: start, pages: 0 } : searched;
  span = s.span ?? span;
  // The blocks the walk has read are its own.
  await classify(meet(walked === undefined || walked.mismatch ? s.entries : s.entries.filter((e) => e.blockNumber >= walked!.next)), false);
  // Below the position at issue. Where the value reads consumed, the logs were read from the search's start to the
  // latest head with every transaction they met read, and no act read took the value, the transaction that consumed it
  // lies at or before the position at issue. The pairing's indexed logs that name it are read downward from that
  // position (`searchDown`), from below the lowest block an earlier call read (`EvmCursor.below`), until an act that
  // took the value is found: logs, which a node that keeps recent state only serves, never the value's state at old
  // blocks. A read there that does not complete, or a receipt the node does not hold for a log it listed there, holds
  // the search below at the blocks read (`belowStop`).
  let below = query.search?.below;
  let belowStop: UnreadableReason | undefined;
  // Whether this call reads below the position at issue. Only then has the read below range a call reads on, from the
  // `below` it reached above block 0, or, where the pages above spent the call's budget before it began, from the
  // position at issue (read-status rule 19): a `below` the search position given carries where the value reads
  // unconsumed is read by no call while that holds.
  const readsBelow =
    spec.consumers !== undefined &&
    query.after !== undefined &&
    (atFinal || atLatest) &&
    s.whole &&
    (walked === undefined || (walked.whole && walkUnread === undefined)) &&
    unread === undefined &&
    !seen.some((a) => a.consumed) &&
    (below === undefined || below > 0n);
  if (readsBelow) {
    const consumers = spec.consumers(ref);
    let budget = MAX_SEARCH_PAGES - s.pages;
    // The position marks the read below begun, at the block after the position at issue where it has read nothing there
    // yet (`EvmCursor.below`), so that the read below has its own position.
    if (budget > 0) below ??= query.after + 1n;
    while (budget > 0 && below !== undefined && below > 0n && !seen.some((a) => a.consumed)) {
      const down = await searchDown(reader, consumers, below - 1n, {
        pages: budget,
        ...(span === undefined ? {} : { span }),
      });
      if ("unreadable" in down) {
        belowStop = down.unreadable;
        break;
      }
      budget -= down.pages;
      span = down.span;
      // The highest block of a transaction met below whose read did not complete, or whose receipt the node does not
      // hold, with its reason: the blocks from it up stay unread.
      let held: { block: bigint; why: UnreadableReason } | undefined;
      for (const e of down.entries) {
        const key = lower(e.transactionHash);
        // The transaction the reference names, whose lookup before the search found its receipt not held, listed here:
        // the node lists what it does not hold, so it is unread, as one read here and not held is.
        if (key === named && namedMissing && (held === undefined || e.blockNumber > held.block)) held = { block: e.blockNumber, why: "history-gap" };
        if (looked.has(key) || hashes.has(key)) continue;
        hashes.set(key, e.transactionHash);
        const r = await read(key, e.transactionHash, true);
        if (r !== undefined && (held === undefined || e.blockNumber > held.block)) held = { block: e.blockNumber, why: "failed" in r ? r.failed : "history-gap" };
      }
      if (held !== undefined) {
        below = held.block + 1n;
        belowStop = held.why;
        break;
      }
      if (down.low !== undefined) below = down.low;
      if (down.ended !== undefined) belowStop = down.ended;
      if (down.ended !== undefined || down.pages === 0) break;
    }
  }
  // The read below the position at issue is judged by its own position, `below`: where a read there ended it at the
  // `below` the position given carries, the read below having begun in an earlier call, the next call would make that
  // read again and end where this one did, however far the pages above moved on with the head, so the answer is
  // `unreadable` by that read's reason unless what was read decides it.
  const belowEnded = belowStop !== undefined && query.search?.below !== undefined && below === query.search.below ? belowStop : undefined;

  // Each transaction classed by its receipt read by its hash, which the walk did not meet, held to what the call read of
  // the chain (`notMet`, the profile `eip155-block-walk` rule 8): one that does not hold is set aside and decides nothing.
  // One out of form at a block the walk read in the call also holds the walk at that block (read-status rule 19), and one
  // that does not hold to a block an earlier call's walk read ends the search where the call began, a fault no call
  // passes by moving the search on (`stale`).
  let stale: UnreadableReason | undefined;
  const judge = async (): Promise<void> => {
    const walk = walked === undefined ? undefined : { walked, ...(carriedProof === undefined ? {} : { carried: carriedProof }), ...(walker === undefined ? {} : { reader: walker }) };
    for (const o of await notHeld(walk)) {
      if (o.by === "walk") holdWalk(o.transaction, o.block, o.why);
      else if (o.by === "earlier") stale ??= o.why;
      else if (o.by === "held") {
      // Held to the root of a block an earlier call's walk read: classed again by that block's receipt and the signed
      // bytes held to the hash alone, as a transaction the walk met is; a read of it that fails ends the search where the
      // call began, the block lying below where this call's walk began.
        const hash = (seen.find((s) => lower(s.transaction) === o.transaction)?.transaction ?? o.met.receipt.transactionHash) as Hex;
        for (let i = seen.length - 1; i >= 0; i--) if (lower(seen[i]!.transaction) === o.transaction) seen.splice(i, 1);
        for (let i = undecoded.length - 1; i >= 0; i--) if (lower(undecoded[i]!.transaction) === o.transaction) undecoded.splice(i, 1);
        const r = await read(o.transaction, hash, false, o.met);
        if (r !== undefined) stale ??= "failed" in r ? r.failed : "history-gap";
      }
    }
  };

  /** The facts of what was read: composed once, and again where the walk begins after the listing. */
  const compose = (): { facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } => {
    inOrder();
    undecoded.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
    // A transaction shown to have consumed the value only within its block took nothing where another transaction of
    // that block is shown to have consumed it itself: the value admits one consumer.
    for (let i = 0; i < seen.length; i++) {
      const a = seen[i]!;
      if (a.consumed && a.takenIn === "block" && seen.some((o) => o.consumed && o.takenIn === undefined && o.position === a.position)) {
        seen[i] = { ...a, consumed: false };
      }
    }
    // The position the search answers is never past a transaction it met and could not read, and is that transaction's
    // block where the search read its range to the end: the next call, resuming from the position, meets it again. (One
    // it read and named, above the final mark, does not hold the position: the answer names it, and the position carries
    // it.) A search read past the final head, with nothing it met unread, answers the block after the final head, so
    // that the next call reads on from there and reads again whatever lies above the final mark, which can still change;
    // never before the block it started from. The walk holds its own position instead: where it stopped, or, where
    // earlier, the block of a transaction it met that the read could not read, or of an act above the final mark that
    // this call's search met, the transaction the reference names among them, which the next call must meet again, the
    // walk reading no block twice but after a reorganisation: a lookup by hash that missed it in this call can miss it in
    // the next.
    const resume = heads.final.number + 1n > start ? heads.final.number + 1n : start;
    const capped = s.at !== undefined && s.at > resume;
    const stood = s.at === undefined || capped ? resume : s.at;
    const at = unread !== undefined && unread < stood ? unread : stood;
    let proof: EvmProof | undefined;
    if (walked !== undefined) {
      let holdAt = walkUnread;
      for (const a of seen) {
        const p = a.position!;
        if (metAt.has(lower(a.transaction)) && p > heads.final.number && (holdAt === undefined || p < holdAt)) holdAt = p;
      }
      proof = walked.at(holdAt);
    }
    // Each position the read answers carries the transaction that consumed the value where it lies below the position,
    // met by this call or an earlier one, since the next call's pages, or its walk, do not meet it again; the span the
    // endpoint last answered; how far below the position at issue the read has read; the walk's position; and each act
    // found above the final head (`carriedActs`). `decide` writes on it the items the search could not decode, those the
    // position given carries and those this call met (read-status rule 19).
    const consumer = seen.find((a) => a.consumed);
    // Under the walk, a consumer below its `next` and at or below the final head too: one above it the next call meets
    // again, by its block, which the walk holds, or by the lookup of the transaction the reference names.
    const walkPassed = proof === undefined ? 0n : proof.next <= heads.final.number ? proof.next : heads.final.number + 1n;
    const passed = at < walkPassed ? walkPassed : at;
    const kept = spec.walks !== undefined ? carriedActs(seen, query.act, heads.final.number, acts, placed) : { acts: [], lost: false };
    const cursor = (block: bigint): EvmCursor => ({
      block,
      ...(consumer !== undefined && consumer.position! < passed ? { found: consumer.transaction as Hex } : {}),
      ...(span !== undefined && span < BigInt(SEARCH_PAGE_BLOCKS) ? { span } : {}),
      ...(below === undefined ? {} : { below }),
      ...(proof === undefined ? {} : { proof }),
      ...(kept.acts.length === 0 ? {} : { acts: kept.acts }),
    });
    const position = cursor(at);
    // A read that ended the search where the call began, the position answered not past the one given: the next call
    // would make the reads this one made and end where it did, so the answer is `unreadable` by that read's reason
    // unless what was read decides it (read-status rule 19). The read is the one at the position answered. The walk is
    // judged by its own position, however far the pages moved on; one that read on from `settled` after a reorganisation
    // read nothing that failed at the position it began from.
    // A walk that moved nowhere in this call, refused at the block it held: where the pages beside it moved nowhere
    // either, the call ended the search where it began; where they moved on, it ends nothing, and the answer has range
    // left only while the pages have it, never for a walk the node refuses for ever.
    const walkRefused =
      walked === undefined || walked.restarted || proofMovedOn(proof, carriedProof)
        ? undefined
        : (stops.find((x) => x.walk === true && x.block === proof!.next)?.why ?? walked.failed ?? stops.find((x) => x.walk === true)?.why);
    const walkStop = pagesMovedOn(position, began) ? undefined : walkRefused;
    const pageStops = stops.filter((x) => x.walk !== true);
    const pageStop = movedOn(position, began) ? undefined : (pageStops.find((x) => x.block === at) ?? pageStops[0])?.why;
    const stop = stale ?? belowEnded ?? walkStop;
    // Whether the pages have range left that a call made at once reads: not where they read the most a call reads from
    // the block after the final head, which the next call reads again (read-status rule 13).
    const pagesLeft = (!s.whole || unread !== undefined) && !(capped && at === start);
    // The search is the block walk once begun, whole where it read every block to its end and every transaction it met
    // was read, and so read whole it proves absence (read-status rule 25). A listing of logs proves none.
    // The block walk, read whole, proves absence (read-status rule 25), but not of a transaction that took the value
    // within its block where the read shows only that the value was unset when the block began, nor while an act an
    // earlier call found is lost (`carriedActs`).
    const searchWhole = (walked === undefined ? s.whole && unread === undefined : walked.whole && walkUnread === undefined) && stale === undefined;
    const proven = walked !== undefined && searchWhole && consumer?.takenIn !== "block" && !kept.lost;
    const items = undecoded.filter((u) => walked === undefined || u.listed !== true);
    const of = (ended: UnreadableReason | undefined): { facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } => ({
      facts: {
        seen,
        value,
        search: {
          whole: searchWhole,
          at: position,
          ...(proven ? { proven } : {}),
          // The read below the position at issue, made in this call and not yet down to the consumer or to block 0, has
          // range of its own left, which the next call reads on, whether it has begun or the pages above spent the
          // call's budget before it could (read-status rule 19).
          ...(readsBelow && searchWhole && (below === undefined || below > 0n) && !seen.some((a) => a.consumed)
            ? { rangeLeft: true }
            : walked !== undefined
              ? { rangeLeft: (!searchWhole && walkRefused === undefined) || pagesLeft }
              : capped && at === start
                ? { rangeLeft: false }
                : {}),
        },
        ...(items.length === 0 ? {} : { undecoded: items.map((u) => ({ transaction: u.transaction })) }),
        ...(ended === undefined ? {} : { ended }),
        history: true,
        // The head the answer's absence is proven to: the lower of the walk's end and the final head, every block at or
        // below which is the one the walk read.
        through: walked !== undefined && walked.end < through ? walked.end : through,
        ...(walked?.mismatch === true ? { start: "mismatch" as const } : startFact),
      },
    });
    // A page that ended the pages where the call began ends no `failed`, which rests on the walk and not on them.
    if (stop !== undefined || pageStop === undefined) return of(stop);
    const answer = of(undefined);
    return walked !== undefined && decide(answer.facts, query, evmLedger("full")).state === "failed" ? answer : of(pageStop);
  };

  await judge();
  const facts = compose();
  // The walk begins in the first call that reads, at the final mark, that the instrument presented can land no more
  // (`dead`), whatever the pages read or failed to read, but where they found an act that decides the answer. It reads
  // from the search's start to the latest head of this call, its end from here on (`EvmProof.end`), within the calls one
  // call may make, and from then on is the search a `failed` rests on (`EvmCursor.proof`). A transaction it meets that
  // the pages did not is read and classified as theirs are.
  if (walker === undefined || walked !== undefined || !dead) return facts;
  const answer = decide(facts.facts, query, evmLedger("full"));
  if (answer.state === "settled" || (answer.state === "pending" && answer.reason === "below-mark")) return facts;
  walked = await walk(walker);
  // What the rule set aside before the walk is put back and held again once the walk has read (`setAside`).
  seen.push(...aside.splice(0));
  // The walk is the search for the blocks it read (the profile eip155-block-walk, rule 8): every transaction the listing
  // met in them is read again by the walk's receipt where the walk met it, and its rows are dropped where the walk did
  // not, the listing's answer by hash, or its row of a transaction no block holds, set aside; one the walk met wherever
  // the listing placed it, likewise. A transaction the listing met above the blocks the walk read keeps its row, read as
  // the listing's are.
  const over = walked;
  for (const [key, at] of [...metAt]) if (walkCovers(over, key, at)) forget(key);
  await classify(meet(walked.entries), true);
  await judge();
  return compose();
}

/** An `eth_call` answer of one word, or the reason it is not one. */
async function callWord(reader: MppEvmReader, to: Hex, data: Hex, block: bigint): Promise<Uint8Array | { unreadable: UnreadableReason }> {
  let answer: unknown;
  try {
    answer = await reader.call(to, data, block);
  } catch (e) {
    return { unreadable: whyRejected(e) };
  }
  const word = bytesOf(answer, 32);
  return word === undefined || word.length !== 32 ? { unreadable: "unparseable" } : word;
}

// ── EIP-3009: `mpp/charge/evm/authorization` and `mpp/charge/usdc/evm`.

/** The reference an MPP EIP-3009 charge's read takes; the pairing's `reference` writes it. */
export interface MppEip3009Ref extends ChargeRefBase {
  /** The challenge's `currency`, the token under whose domain the payer signed, which records the nonce's use. */
  readonly authorization: { readonly at: Hex; readonly nonce: Hex; readonly deadline: string };
  /** The members of the payment presented: the token, `from`, `to`, `value` and `nonce`, lowercase, `value` in decimal. */
  readonly presented: Signed;
}

function isSigned(s: unknown, names: readonly string[]): s is Signed {
  return isObject(s) && Object.values(s).every((v) => typeof v === "string") && names.every((n) => typeof s[n] === "string");
}

function isEip3009Ref(r: unknown): r is MppEip3009Ref {
  if (!isObject(r) || !isAddress(r["payer"]) || typeof r["payee"] !== "string" || !isObject(r["authorization"])) return false;
  const a = r["authorization"];
  return (
    isAddress(a["at"]) &&
    normalHash(a["nonce"]) !== null &&
    uint256Of(a["deadline"]) !== undefined &&
    isSigned(r["presented"], EIP3009_PRESENTED) &&
    typeof r["network"] === "string" &&
    /^eip155:[1-9][0-9]*$/.test(r["network"])
  );
}

/**
 * The `status` of an MPP EIP-3009 charge, the EIP-3009 read `x402/exact/eip155/eip3009` makes (`eip3009Spec`), its
 * nonce the challenge's digest the reference holds: the value, `authorizationState(payer, nonce)` on the challenge's
 * `currency`, at the `finalized` block and at the latest block, lapsed where a head's time is at or past `validBefore`;
 * the search `[AuthorizationUsed, payer, nonce]` on every contract and `[AuthorizationCanceled, null, nonce]` on
 * `currency`; where the value reads used and no transaction the search read to the latest head took it, `currency`'s
 * use or cancellation of the payer's nonce, read downward from the position at issue; `presented` on `settled`, from
 * the token's two paired logs. The read starts from the position at issue the reference states (`position`), which
 * `reference` takes from the challenge the payment answers. The search, a listing of logs, proves no absence; from that
 * position, on a network the profile `eip155-block-walk` lists, the read walks the blocks from the first call that
 * reads, at the final mark, that the nonce can be used no more, and the walk, read whole, proves absence. Where the
 * reference states no position, the listing reads from block 0 and the read makes no walk (read-status rule 18). Every
 * `failed` answer states as `through` the lower of the walk's end, the latest block of the call that began the walk
 * (`EvmProof.end`), and the final head of the call that answers; a position whose block the chain holds under another
 * hash proves nothing, and where no act is found the answer is `unreadable`, `position-mismatch`. A position at issue
 * above the reader's `finalized` block is one the reader has not reached: the read makes no search from it, and, unless
 * the lookup of the transaction the reference names finds the act, answers `pending`, `search-incomplete`, with range
 * left.
 */
export const mppEip3009Status = statusOf(
  eip3009Spec<MppEip3009Ref>({
    coverage: "full",
    agreementValue: false,
    check: isEip3009Ref,
    nonce: (ref) => ref.authorization.nonce,
    token: (ref) => ref.authorization.at,
    payer: (ref) => ref.payer,
    validBefore: (ref) => BigInt(ref.authorization.deadline),
  }),
);

// ── Permit2: `mpp/charge/evm/permit2`.

/** The reference the MPP Permit2 charge's read takes; the pairing's `reference` writes it. */
export interface MppPermit2Ref extends ChargeRefBase {
  /** The Permit2 deployment that records the owner's nonce, the nonce, and the permit's `deadline`. */
  readonly authorization: { readonly at: Hex; readonly nonce: Hex; readonly deadline: string };
  /**
   * The members of the payment presented: the permit's `permitted` list (`token:amount`, comma-separated), `nonce`
   * and `deadline`, the `owner`, the transfer details (`to:requestedAmount`, comma-separated) and the witness's hash.
   */
  readonly presented: Signed;
  /**
   * The witness words the search counts: the chosen challenge's, and each of the other challenges of the sale's issue
   * on this pairing and chain that `reference` was given. Absent, the presented `witness` alone.
   */
  readonly witnesses?: readonly Hex[];
}

const PRESENTED_PERMIT2 = ["permitted", "nonce", "deadline", "owner", "transfers", "witness"] as const;

function isPermit2Ref(r: unknown): r is MppPermit2Ref {
  if (!isObject(r) || !isAddress(r["payer"]) || typeof r["payee"] !== "string" || !isObject(r["authorization"])) return false;
  const a = r["authorization"];
  return (
    isAddress(a["at"]) &&
    normalHash(a["nonce"]) !== null &&
    uint256Of(a["deadline"]) !== undefined &&
    isSigned(r["presented"], PRESENTED_PERMIT2) &&
    (r["witnesses"] === undefined || (Array.isArray(r["witnesses"]) && r["witnesses"].every((w) => normalHash(w) !== null))) &&
    typeof r["network"] === "string" &&
    /^eip155:[1-9][0-9]*$/.test(r["network"])
  );
}

/** Permit2's witness transfers: `permitWitnessTransferFrom`, single and batch. */
export const PERMIT2_WITNESS_SELECTORS: readonly Hex[] = Object.freeze([
  keccakHex(
    "permitWitnessTransferFrom(((address,uint256),uint256,uint256),(address,uint256),address,bytes32,string,bytes)",
  ).slice(0, 10) as Hex,
  keccakHex(
    "permitWitnessTransferFrom(((address,uint256)[],uint256,uint256),(address,uint256)[],address,bytes32,string,bytes)",
  ).slice(0, 10) as Hex,
]);

/** A Permit2 witness transfer decoded from a transaction's input. */
interface Permit2Call {
  readonly own: boolean;
  readonly permitted: readonly { readonly token: Hex; readonly amount: bigint }[];
  readonly nonce: Hex;
  readonly deadline: bigint;
  readonly transfers: readonly { readonly to: Hex; readonly amount: bigint }[];
  readonly owner: Hex;
  readonly witness: Hex;
}

/** A dynamic ABI array of two-word tuples at byte offset `at` of `args`, at most `max` long. */
function pairsAt(args: Uint8Array, at: bigint, max: number): [Uint8Array, Uint8Array][] | undefined {
  if (at > BigInt(args.length)) return undefined;
  const body = args.subarray(Number(at));
  const n = wordAt(body, 0);
  if (n === undefined || uintOf(n) > BigInt(max)) return undefined;
  const out: [Uint8Array, Uint8Array][] = [];
  for (let i = 0; i < Number(uintOf(n)); i++) {
    const a = wordAt(body, 1 + 2 * i);
    const b = wordAt(body, 2 + 2 * i);
    if (a === undefined || b === undefined) return undefined;
    out.push([a, b]);
  }
  return out;
}

function permit2CallsIn(input: Uint8Array, txTo: Hex | null, permit2: Hex): Permit2Call[] {
  const out: Permit2Call[] = [];
  for (const c of callsIn(input, PERMIT2_WITNESS_SELECTORS)) {
    const own = c.at === 0 && same(txTo, permit2);
    if (c.selector === PERMIT2_WITNESS_SELECTORS[0]) {
      const w = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => wordAt(c.args, i));
      if (w.some((x) => x === undefined)) continue;
      const token = addressOfWord(w[0]!);
      const to = addressOfWord(w[4]!);
      const owner = addressOfWord(w[6]!);
      if (token === undefined || to === undefined || owner === undefined) continue;
      out.push({
        own,
        permitted: [{ token, amount: uintOf(w[1]!) }],
        nonce: wordHex(w[2]!),
        deadline: uintOf(w[3]!),
        transfers: [{ to, amount: uintOf(w[5]!) }],
        owner,
        witness: wordHex(w[7]!),
      });
      continue;
    }
    const w = [0, 1, 2, 3].map((i) => wordAt(c.args, i));
    if (w.some((x) => x === undefined)) continue;
    const owner = addressOfWord(w[2]!);
    const permitAt = uintOf(w[0]!);
    if (owner === undefined || permitAt > BigInt(c.args.length)) continue;
    const permit = c.args.subarray(Number(permitAt));
    const p = [0, 1, 2].map((i) => wordAt(permit, i));
    if (p.some((x) => x === undefined)) continue;
    const permitted = pairsAt(permit, uintOf(p[0]!), 16);
    const details = pairsAt(c.args, uintOf(w[1]!), 16);
    if (permitted === undefined || details === undefined) continue;
    const tokens = permitted.map(([t, a]) => ({ token: addressOfWord(t), amount: uintOf(a) }));
    const tos = details.map(([t, a]) => ({ to: addressOfWord(t), amount: uintOf(a) }));
    if (tokens.some((t) => t.token === undefined) || tos.some((t) => t.to === undefined)) continue;
    out.push({
      own,
      permitted: tokens as { token: Hex; amount: bigint }[],
      nonce: wordHex(p[1]!),
      deadline: uintOf(p[2]!),
      transfers: tos as { to: Hex; amount: bigint }[],
      owner,
      witness: wordHex(w[3]!),
    });
  }
  return out;
}

/** The members of a decoded witness transfer, as `presented` compares them. */
function permit2Signed(c: Permit2Call): Signed {
  return {
    permitted: c.permitted.map((p) => `${lower(p.token)}:${p.amount}`).join(","),
    nonce: lower(c.nonce),
    deadline: c.deadline.toString(),
    owner: lower(c.owner),
    transfers: c.transfers.map((t) => `${lower(t.to)}:${t.amount}`).join(","),
    witness: lower(c.witness),
  };
}

/** Bit `nonce & 0xff` of `nonceBitmap(owner, nonce >> 8)` on Permit2 at `block`. */
async function bitSet(at: Hex, owner: Hex, nonce: Hex, block: bigint, reader: MppEvmReader): Promise<boolean | { unreadable: UnreadableReason }> {
  const n = BigInt(nonce);
  const data = hexOf(concat([bytesOf(NONCE_BITMAP_SELECTOR)!, addressWord(owner), uintWord(n >> 8n)]));
  const w = await callWord(reader, at, data, block);
  if (!(w instanceof Uint8Array)) return w;
  return ((uintOf(w) >> (n & 0xffn)) & 1n) === 1n;
}

/**
 * The acts a transaction holds over Permit2 that carry H: the reference's nonce, or the witness word of a challenge of
 * the issue it names (the presented `witness` and `witnesses`, each the EIP-712 hash of `PaymentWitness{challengeHash,
 * externalId}`, draft-evm-charge-00 at tempoxyz/mpp-specs 08e7dd87, lines 449-483). Each witness transfer found at any
 * byte offset of the input whose owner is the payer and that carries the nonce or the witness word, in a transaction
 * that succeeded, is an act where the receipt holds, for each transfer it names, a `Transfer` of its token from the
 * owner to its recipient, of whatever amount (the one of the amount it names where there is one), and the owner's bit
 * for the call's own nonce is set at the receipt's block and unset at the block before; what moved is those transfers
 * as the token logged them, a fee-on-transfer token's less than the amount named, and `landed` the recipients with
 * those amounts, so that an act whose token moved another amount than presented is found and is not the payment
 * presented; it consumed the value where its nonce is the reference's. The asset and the amount never make such a call
 * disappear: one whose lists of tokens and transfers differ in length, which Permit2 reverts, one with a transfer its
 * token logged nothing for, or one whose own bit the read shows it did not take (unset after its block, or set before
 * it), makes the transaction an item the search could not decode. An input that carries the nonce or the witness word
 * with no such call decoded makes the transaction an item the search could not decode, unless it holds another
 * pairing's act over the nonce, an EIP-3009 use the token logged (`eip3009Uses`). Each Permit2
 * `UnorderedNonceInvalidation` that covers the nonce, an act of another kind naming no account, which consumed the
 * value only where its owner is the payer and the payer's bit for the nonce reads unset at the block before the
 * invalidation's (`invalidateUnorderedNonces` does not revert on a bit already set); met below the position at issue
 * (`below`), one whose owner is the payer consumed it with no read of state, the bit being set at or before the
 * position whichever transaction set it first. In a reverted transaction, each such call.
 */
async function permit2Classify(ref: MppPermit2Ref, view: TxView, reader: MppEvmReader, below: boolean): Promise<Classified> {
  const nonce = lower(ref.authorization.nonce) as Hex;
  const at = ref.authorization.at;
  const acts: Act[] = [];
  const { receipt } = view;
  const n = BigInt(nonce);
  for (const l of receipt.logs) {
    if (!same(l.address, at) || l.topics.length !== 2 || !same(l.topics[0], UNORDERED_NONCE_INVALIDATION_TOPIC)) continue;
    const owner = topicAddress(l.topics[1]);
    const data = bytesOf(l.data);
    if (owner === undefined || data === undefined || data.length !== 64) continue;
    const word = uintOf(data.subarray(0, 32));
    const mask = uintOf(data.subarray(32, 64));
    if (word !== n >> 8n || ((mask >> (n & 0xffn)) & 1n) === 0n) continue;
    // Permit2's `invalidateUnorderedNonces` ORs the mask into the word and does not revert on a bit already set, so an
    // invalidation consumed the payer's nonce only where its bit was unset before it: read at the block before the
    // invalidation's, a state the endpoint answers or refuses, never answers short. Below the position at issue no such
    // read is made: the bit set by the invalidation's block places the nonce's use at or before the position, whichever
    // transaction set it first, so the answer is `before-position` either way, and the invalidation is its transaction.
    let consumed = false;
    if (same(owner, ref.payer)) {
      const before = below || receipt.blockNumber === 0n ? false : await bitSet(at, owner, nonce, receipt.blockNumber - 1n, reader);
      if (typeof before !== "boolean") return before;
      consumed = !before;
    }
    acts.push({
      result: "succeeded",
      consumed,
      ...(consumed && !below ? { takenIn: "block" as const } : {}),
      carries: true,
      party: partyOf(owner, ref.payer, ref.payee),
      kind: "other",
      account: "none",
      moved: [],
      signer: owner,
    });
  }
  const tx = await view.tx();
  if ("unreadable" in tx || "undecodable" in tx) return tx;
  const input = bytesOf(tx.input);
  if (input === undefined) return { unreadable: "unparseable" };
  const words = [lower(ref.presented["witness"] ?? ""), ...(ref.witnesses ?? []).map(lower)] as Hex[];
  if (!inputCarries(input, nonce) && !words.some((w) => inputCarries(input, w))) return { seen: acts };
  const calls = permit2CallsIn(input, tx.to, at).filter((c) => (same(c.nonce, nonce) || words.some((w) => same(c.witness, w))) && same(c.owner, ref.payer));
  const transfers = transfersIn(receipt.logs);
  if (calls.length === 0) {
    const used = eip3009Uses(receipt, input, nonce, transfers, ref, view.hash);
    if (used.length > 0) return { seen: [...acts, ...used] };
    return acts.length > 0 ? { seen: acts } : { undecodable: true };
  }
  const taken = new Set<number>();
  for (const c of calls) {
    const party = partyOf(c.owner, ref.payer, ref.payee);
    if (receipt.status === 0) {
      const account = c.transfers.some((t) => same(t.to, ref.payee)) ? "payee" : "other";
      acts.push({ result: "failed", consumed: false, carries: true, party, kind: "same", account, signer: c.owner });
      continue;
    }
    // Permit2 reverts a batch whose lists differ in length: a transaction that succeeded ran such a call only inside a
    // call that swallowed the revert, and the read cannot show what moved.
    if (c.permitted.length !== c.transfers.length) return { undecodable: true };
    // Each transfer named, paired with its token's `Transfer` from the owner to its recipient: the one of the amount it
    // names where the token logged one, else the first not paired yet, a fee-on-transfer token logging less.
    const paid: TransferAt[] = [];
    for (const [i, d] of c.transfers.entries()) {
      const token = c.permitted[i]!.token;
      const to = transfers.filter((x) => !taken.has(x.log) && !paid.includes(x) && same(x.token, token) && same(x.from, c.owner) && same(x.to, d.to));
      const t = to.find((x) => x.value === d.amount) ?? to[0];
      if (t !== undefined) paid.push(t);
    }
    // A transfer named that its token logged nothing for: the read cannot show what moved.
    if (paid.length !== c.transfers.length) return { undecodable: true };
    const after = await bitSet(at, c.owner, c.nonce, receipt.blockNumber, reader);
    if (typeof after !== "boolean") return after;
    const before = !after || receipt.blockNumber === 0n ? false : await bitSet(at, c.owner, c.nonce, receipt.blockNumber - 1n, reader);
    if (typeof before !== "boolean") return before;
    // The call's own bit unset after its block, or set before it: Permit2 did not run it there, and what moved the tokens
    // is not shown.
    if (!after || before) return { undecodable: true };
    for (const t of paid) taken.add(t.log);
    acts.push({
      result: "succeeded",
      consumed: same(c.owner, ref.payer) && same(c.nonce, nonce),
      carries: true,
      party,
      kind: "same",
      account: paid.some((t) => same(t.to, ref.payee)) ? "payee" : "other",
      moved: paid.map((t) => movedOf(t, view.hash)),
      landed: { transfers: paid.map((t) => `${lower(t.to)}:${t.value}`).join(",") },
      signer: c.owner,
      // What the payer signed: the decoded call where it is the transaction's own; a wrapped call's arguments are not
      // shown to be what ran, and `presented` is then `unshown`, or `no` where what its token logged differs.
      ...(c.own ? { signed: permit2Signed(c) } : {}),
    });
  }
  return { seen: acts };
}

/**
 * The acts of another pairing over the same nonce in a transaction that holds no Permit2 call carrying it: each
 * EIP-3009 call whose nonce it is (the `authorization` charge of the same challenge signs that digest as its nonce)
 * and whose use the token logged, `AuthorizationUsed` of its `from` and the nonce, an act of another kind that
 * consumes no Permit2 bit, with the token's `Transfer` from `from` to the call's `to` as the token logged it: of the
 * call's value where there is one, else the first, a fee-on-transfer token logging less.
 */
function eip3009Uses(
  receipt: EvmReceipt,
  input: Uint8Array,
  nonce: Hex,
  transfers: readonly TransferAt[],
  ref: MppPermit2Ref,
  hash: Hex,
): Act[] {
  if (receipt.status !== 1) return [];
  const out: Act[] = [];
  for (const c of eip3009CallsIn(input)) {
    if (!same(c.nonce, nonce)) continue;
    const use = receipt.logs.find(
      (l) => l.topics.length === 3 && same(l.topics[0], AUTHORIZATION_USED_TOPIC) && same(topicAddress(l.topics[1]), c.from) && same(l.topics[2], nonce),
    );
    if (use === undefined) continue;
    // What the token logged: the transfer of the call's value where there is one, else its first to the call's `to`.
    const to = transfers.filter((x) => same(x.token, use.address) && same(x.from, c.from) && same(x.to, c.to));
    const t = to.find((x) => x.value === c.value) ?? to[0];
    out.push({
      result: "succeeded",
      consumed: false,
      carries: true,
      party: partyOf(c.from, ref.payer, ref.payee),
      kind: "other",
      account: same(c.to, ref.payee) ? "payee" : "other",
      moved: t === undefined ? [] : [movedOf(t, hash)],
      signer: c.from,
    });
  }
  return out;
}

/** Every contract's `[Transfer, payer]` and Permit2's `[UnorderedNonceInvalidation, payer]`. */
function permit2Filters(ref: MppPermit2Ref): Filter[] {
  return [
    { topics: [TRANSFER_TOPIC, addressTopic(ref.payer)] },
    { address: ref.authorization.at, topics: [UNORDERED_NONCE_INVALIDATION_TOPIC, addressTopic(ref.payer)] },
  ];
}

const PERMIT2_SPEC: ChargeSpec<MppPermit2Ref> = {
  check: isPermit2Ref,
  value: (ref, reader, block) => bitSet(ref.authorization.at, ref.payer, ref.authorization.nonce, block, reader),
  deadline: (ref) => ({ at: BigInt(ref.authorization.deadline), inclusive: false }),
  filters: permit2Filters,
  // Every contract's `Transfer` from the payer, which every witness transfer the payer signs makes, and Permit2's
  // invalidations of the payer's nonces: every act carrying H the read counts, so that the block walk, read whole,
  // proves absence.
  walks: (ref) => [...(ref.witnesses ?? [ref.presented["witness"] as Hex]), ref.authorization.nonce, bindWord(BigInt(ref.authorization.deadline))],
  // The payer's `Transfer` whose transaction carries the nonce in a Permit2 call, or its `UnorderedNonceInvalidation`.
  consumers: permit2Filters,
  classify: permit2Classify,
  presented: (ref) => (isObject(ref) && isSigned(ref["presented"], PRESENTED_PERMIT2) ? ref["presented"] : undefined),
};

/**
 * The `status` of the MPP Permit2 charge: the value, the owner's bit for the nonce on the Permit2 deployment, at the
 * `finalized` block and at the latest block, lapsed where a head's time is past `deadline`; the search, every
 * contract's `Transfer` from the payer and Permit2's `UnorderedNonceInvalidation` of the payer; each transaction met
 * classified as `permit2Classify` states; `presented` on `settled`, from the decoded call where it is the transaction's
 * own. The search is a log listing and proves no absence (read-status rule 25), so where the read would answer
 * `failed`, `before-position` included, it answers `pending`, `absence-unproven`; from the position at issue the
 * reference states (`position`, which `reference` takes from
 * the challenge the payment answers), on a network the profile `eip155-block-walk` lists, the read walks the blocks from
 * the first call that reads, at the final mark, that the bit can be set no more, and the walk, read whole, proves
 * absence, but of an invalidation shown to have taken the bit only within its
 * block. Where the reference states no position, the listing reads from block 0 and the read makes no walk (read-status
 * rule 18). Every `failed` answer states as `through` the lower of the walk's end, the latest block of the call that
 * began the walk (`EvmProof.end`), and the final head of the call that answers; a position whose block the chain holds under another hash proves nothing, and where no act is found
 * the answer is `unreadable`, `position-mismatch`. A position at issue above the reader's `finalized` block is one the
 * reader has not reached: the read makes no search from it, and, unless the lookup of the transaction the reference
 * names finds the act, answers `pending`, `search-incomplete`, with range left, the search position given answered as
 * given. The transaction the position carries is read by its hash before the pages; a read below the position at issue
 * is judged by its own position (`below`); and an endpoint whose latest head is below the block before the search
 * position given ends the search where the call began, `history-gap` (read-status rule 19).
 */
export const mppPermit2Status = chargeStatus(PERMIT2_SPEC);

// ── The EVM session's opening: `mpp/session/evm`.

/** `openWithAuthorization(address,address,uint128,bytes32,address,address,uint256,uint256,bytes32,bytes)`. */
export const OPEN_WITH_AUTHORIZATION_SELECTOR = keccakHex(
  "openWithAuthorization(address,address,uint128,bytes32,address,address,uint256,uint256,bytes32,bytes)",
).slice(0, 10) as Hex;
/** `openWithPermit2(address,address,uint128,bytes32,address,address,uint256,uint256,bytes)`. */
export const OPEN_WITH_PERMIT2_SELECTOR = keccakHex(
  "openWithPermit2(address,address,uint128,bytes32,address,address,uint256,uint256,bytes)",
).slice(0, 10) as Hex;
/** `open(address,address,uint128,bytes32,address)`, the opening its payer sends itself, funded by a `hash`. */
const OPEN_SELECTOR = keccakHex("open(address,address,uint128,bytes32,address)").slice(0, 10) as Hex;

/** The reference the EVM session's opening read takes; the pairing's `reference` writes it. */
export interface MppSessionOpeningRef extends ChargeRefBase {
  /** The escrow, the channel the opening opens, H and the chain. */
  readonly opens: { readonly escrow: Hex; readonly channel: Hex; readonly h: Hex; readonly chainId: number };
  /**
   * The funding the payer signed: its type; the challenge's `currency`; the contract that keeps its single-use value,
   * the token for an `authorization` and the Permit2 deployment for a `permit2`; that value, the authorization's nonce
   * or the permit's nonce as a 32-byte word; and its signed bound, `validBefore` or `deadline`, in decimal.
   */
  readonly funding: {
    readonly type: "authorization" | "permit2";
    readonly token: Hex;
    readonly at: Hex;
    readonly nonce: Hex;
    readonly deadline: string;
  };
  /**
   * The members of the payment presented, lowercase, numbers in decimal: `funding`, the type; on an `authorization`
   * the token, `from`, `to` and `value` and `nonce`, EIP-3009's members; on a `permit2` the token, `amount`, `nonce`,
   * `deadline`, `spender` and `owner`, and `witness`, the witness's `payee:salt:authorizedSigner`.
   */
  readonly presented: Signed;
}

const PRESENTED_OPENING: Readonly<Record<"authorization" | "permit2", readonly string[]>> = {
  authorization: ["funding", "token", "from", "to", "value", "nonce"],
  permit2: ["funding", "token", "amount", "nonce", "deadline", "spender", "owner", "witness"],
};

function isOpeningRef(r: unknown): r is MppSessionOpeningRef {
  if (!isObject(r) || !isAddress(r["payer"]) || typeof r["payee"] !== "string") return false;
  const o = r["opens"];
  const f = r["funding"];
  if (!isObject(o) || !isObject(f)) return false;
  const chainId = o["chainId"];
  const type = f["type"];
  return (
    isAddress(o["escrow"]) &&
    normalHash(o["channel"]) !== null &&
    normalHash(o["h"]) !== null &&
    typeof chainId === "number" &&
    Number.isSafeInteger(chainId) &&
    chainId > 0 &&
    (type === "authorization" || type === "permit2") &&
    isAddress(f["token"]) &&
    isAddress(f["at"]) &&
    normalHash(f["nonce"]) !== null &&
    uint256Of(f["deadline"]) !== undefined &&
    isSigned(r["presented"], PRESENTED_OPENING[type]) &&
    typeof r["network"] === "string" &&
    /^eip155:[1-9][0-9]*$/.test(r["network"])
  );
}

/** An escrow open call decoded from a transaction's input: the channel's members and its funding's. */
interface OpenCall {
  readonly funding: "authorization" | "permit2" | "hash";
  /** Whether it is the transaction's own call to the escrow. */
  readonly own: boolean;
  readonly payee: Hex;
  readonly token: Hex;
  readonly deposit: bigint;
  readonly salt: Hex;
  readonly signer: Hex;
  /** The payer: the funding's `from`, or the sender of an `open` it sends itself. */
  readonly from: Hex;
  /** The funding's nonce and bound: EIP-3009's `nonce` and `validBefore`, or Permit2's `nonce` and `deadline`. */
  readonly nonce?: Hex;
  readonly deadline?: bigint;
}

/**
 * The escrow's open calls in `input`: `openWithAuthorization` and `openWithPermit2` at any byte offset, their payer
 * being their `from`; and `open`, funded by a `hash`, only as the transaction's own call to the escrow, its payer the
 * sender, since a wrapped one's caller is not shown.
 */
function openCallsIn(input: Uint8Array, tx: EvmTransaction, escrow: Hex): OpenCall[] {
  const out: OpenCall[] = [];
  for (const c of callsIn(input, [OPEN_WITH_AUTHORIZATION_SELECTOR, OPEN_WITH_PERMIT2_SELECTOR, OPEN_SELECTOR])) {
    const own = c.at === 0 && same(tx.to, escrow);
    const plain = c.selector === OPEN_SELECTOR;
    if (plain && !own) continue;
    const n = c.selector === OPEN_WITH_AUTHORIZATION_SELECTOR ? 9 : plain ? 5 : 8;
    const w = Array.from({ length: n }, (_, i) => wordAt(c.args, i));
    if (w.some((x) => x === undefined)) continue;
    const payee = addressOfWord(w[0]!);
    const token = addressOfWord(w[1]!);
    const signer = addressOfWord(w[4]!);
    const from = plain ? (isHexAddress(tx.from) ? (lower(tx.from) as Hex) : undefined) : addressOfWord(w[5]!);
    if (payee === undefined || token === undefined || signer === undefined || from === undefined) continue;
    const common = { own, payee, token, deposit: uintOf(w[2]!), salt: wordHex(w[3]!), signer, from };
    if (plain) out.push({ funding: "hash", ...common });
    else if (c.selector === OPEN_WITH_AUTHORIZATION_SELECTOR) {
      out.push({ funding: "authorization", ...common, nonce: wordHex(w[8]!), deadline: uintOf(w[7]!) });
    } else out.push({ funding: "permit2", ...common, nonce: wordHex(w[6]!), deadline: uintOf(w[7]!) });
  }
  return out;
}

/** The nonce `openWithAuthorization` recomputes and the token consumes: keccak256(abi.encode(from, payee, token, salt, signer)). */
function openingNonce(c: OpenCall): Hex {
  return keccakHex(concat([addressWord(c.from), addressWord(c.payee), addressWord(c.token), bytes32Word(c.salt), addressWord(c.signer)]));
}

/**
 * The acts a transaction holds that open a channel at the reference's escrow. The draft's escrow emits no event, so an
 * open call decoded from the input (`openCallsIn`) counts only where the receipt shows the escrow ran it: an
 * `openWithAuthorization` by its token's `AuthorizationUsed` of its `from` and its nonce, the nonce being the one the
 * escrow recomputes over the call's from, payee, token, salt and signer (`openingNonce`) before the token consumes it
 * (draft-evm-session-00, `openWithAuthorization`); an `openWithPermit2` or an `open` only as the transaction's own call,
 * sent to the escrow with the call at the input's start. Each counts with its deposit, a `Transfer` of its token from
 * its payer to the escrow of the deposit, which no other call took. A decoded call that carries H, or the funding's
 * nonce, and that the receipt does not show so makes the transaction an item the read cannot decode: calldata alone
 * shows no opening ran. A counted call carries H where its salt is H; its signer is its payer; it names the payee's
 * account where its `payee` is the option's payee; what moved is the deposit, recorded with the channel's `payee` as the
 * beneficiary and the escrow its `Transfer` reaches as the contract; it is of the pairing's kind where an `authorization` or a `permit2` funds it, and of another where its
 * payer sent it itself (`hash`). It consumed the reference's value where its funding is the reference's, of the
 * payer and the nonce: on an `authorization` the token logged `AuthorizationUsed` of the payer and the nonce, on a
 * `permit2` the payer's bit for the nonce is set at its block and unset at the block before. What the payer signed is
 * read on an `authorization` from the token's two logs, on a `permit2` from the call. A transaction that holds the
 * payer's `AuthorizationUsed` of the nonce, or a deposit of the payer's, in any token, to the escrow, whose input
 * carries H or the nonce in no call so counted is an item the read cannot decode; on an `authorization` an EIP-3009 call
 * of the payer over the nonce that is no opening is an act of another kind that consumed the value. A reverted
 * transaction's own call to the escrow is a failed act that consumed nothing; a wrapped call in it carrying H or the
 * nonce is an item the read cannot decode.
 */
async function openingClassify(ref: MppSessionOpeningRef, view: TxView, reader: MppEvmReader): Promise<Classified> {
  const { receipt } = view;
  const escrow = ref.opens.escrow;
  const f = ref.funding;
  const nonce = lower(f.nonce) as Hex;
  const tx = await view.tx();
  if ("unreadable" in tx || "undecodable" in tx) return tx;
  const input = bytesOf(tx.input);
  if (input === undefined) return { unreadable: "unparseable" };
  const calls = openCallsIn(input, tx, escrow);
  const acts: Act[] = [];
  const carries = (c: OpenCall): boolean => same(c.salt, ref.opens.h);
  const party = (c: OpenCall) => partyOf(c.from, ref.payer, ref.payee);
  const account = (c: OpenCall): "payee" | "other" => (same(c.payee, ref.payee) ? "payee" : "other");
  // A call carrying H or the funding's nonce that the receipt does not show the escrow ran.
  const unshown = (c: OpenCall): boolean => carries(c) || (c.nonce !== undefined && same(c.nonce, nonce));
  if (receipt.status === 0) {
    for (const c of calls) {
      if (!c.own) {
        if (unshown(c)) return { undecodable: true };
        continue;
      }
      if (c.funding === "hash") continue;
      acts.push({ result: "failed", consumed: false, carries: carries(c), party: party(c), kind: "same", account: account(c), signer: c.from });
    }
    return { seen: acts };
  }
  const transfers = transfersIn(receipt.logs);
  const usedOn = (token: Hex, from: Hex, n: Hex): boolean =>
    receipt.logs.some(
      (l) => l.topics.length === 3 && same(l.address, token) && same(l.topics[0], AUTHORIZATION_USED_TOPIC) && same(topicAddress(l.topics[1]), from) && same(l.topics[2], n),
    );
  const used = (from: Hex, n: Hex): boolean => usedOn(f.token, from, n);
  const taken = new Set<number>();
  for (const c of calls) {
    const ran = c.funding === "authorization" ? same(c.nonce, openingNonce(c)) && usedOn(c.token, c.from, c.nonce!) : c.own;
    const t = ran
      ? transfers.find((x) => !taken.has(x.log) && same(x.token, c.token) && same(x.from, c.from) && same(x.to, escrow) && x.value === c.deposit)
      : undefined;
    if (t === undefined) {
      if (unshown(c)) return { undecodable: true };
      continue;
    }
    taken.add(t.log);
    let consumed = false;
    // Permit2 keeps one bitmap across the payer's tokens; EIP-3009 keeps each token's nonces apart.
    if (c.funding === f.type && same(c.from, ref.payer) && same(c.nonce, nonce) && (f.type === "permit2" || same(c.token, f.token))) {
      if (f.type === "authorization") consumed = used(c.from, nonce);
      else {
        const after = await bitSet(f.at, c.from, nonce, receipt.blockNumber, reader);
        if (typeof after !== "boolean") return after;
        const before = !after || receipt.blockNumber === 0n ? false : await bitSet(f.at, c.from, nonce, receipt.blockNumber - 1n, reader);
        if (typeof before !== "boolean") return before;
        consumed = after && !before;
      }
    }
    let signed: Signed | undefined;
    if (c.funding === "authorization") {
      signed = { funding: "authorization", token: lower(c.token), from: lower(c.from), to: lower(escrow), value: c.deposit.toString(), nonce: lower(c.nonce!) };
    } else if (c.funding === "permit2") {
      signed = {
        funding: "permit2",
        token: lower(c.token),
        amount: c.deposit.toString(),
        nonce: lower(c.nonce!),
        deadline: c.deadline!.toString(),
        spender: lower(escrow),
        owner: lower(c.from),
        witness: `${lower(c.payee)}:${lower(c.salt)}:${lower(c.signer)}`,
      };
    }
    acts.push({
      result: "succeeded",
      consumed,
      carries: carries(c),
      party: party(c),
      kind: c.funding === "hash" ? "other" : "same",
      account: account(c),
      moved: [{ asset: c.token, amount: c.deposit.toString(), to: c.payee, contract: lower(t.to), beneficiary: c.payee, transaction: view.hash, place: t.log }],
      signer: c.from,
      ...(signed === undefined ? {} : { signed }),
    });
  }
  // A use of the payer's value, or a deposit of the payer's to the escrow, that no open call above accounts for.
  const unaccounted =
    f.type === "authorization"
      ? used(ref.payer, nonce) && !acts.some((a) => a.consumed)
      : transfers.some((x) => !taken.has(x.log) && same(x.from, ref.payer) && same(x.to, escrow));
  if (unaccounted) {
    if (f.type === "authorization") {
      const other = eip3009CallsIn(input).filter((c) => same(c.from, ref.payer) && same(c.nonce, nonce));
      if (other.length === 1) {
        const c = other[0]!;
        const t = transfers.find((x) => same(x.token, f.token) && same(x.from, c.from) && same(x.to, c.to) && x.value === c.value);
        acts.push({
          result: "succeeded",
          consumed: true,
          carries: false,
          party: "payer",
          kind: "other",
          account: same(c.to, ref.payee) ? "payee" : "other",
          moved: t === undefined ? [] : [movedOf(t, view.hash)],
          signer: c.from,
        });
        return { seen: acts };
      }
    }
    if (inputCarries(input, ref.opens.h) || inputCarries(input, nonce)) return { undecodable: true };
  }
  return { seen: acts };
}

const OPENING_SPEC: ChargeSpec<MppSessionOpeningRef> = {
  check: isOpeningRef,
  value: async (ref, reader, block) => {
    const f = ref.funding;
    if (f.type === "permit2") return bitSet(f.at, ref.payer, f.nonce, block, reader);
    const data = hexOf(concat([bytesOf(AUTHORIZATION_STATE_SELECTOR)!, addressWord(ref.payer), bytes32Word(f.nonce)]));
    const w = await callWord(reader, f.at, data, block);
    if (!(w instanceof Uint8Array)) return w;
    const v = uintOf(w);
    return v <= 1n ? v === 1n : { unreadable: "unparseable" };
  },
  // EIP-3009 takes an authorization before `validBefore`; Permit2 a permit at or before `deadline`.
  deadline: (ref) => ({ at: BigInt(ref.funding.deadline), inclusive: ref.funding.type === "authorization" }),
  filters: (ref) =>
    ref.funding.type === "authorization"
      ? [{ address: ref.funding.token, topics: [AUTHORIZATION_USED_TOPIC, addressTopic(ref.payer), lower(ref.funding.nonce) as Hex] }]
      : [{ topics: [TRANSFER_TOPIC, addressTopic(ref.payer), addressTopic(ref.opens.escrow)] }],
  // The funding's own logs: the currency's `AuthorizationUsed` of the payer and the nonce, or the payer's `Transfer` to
  // the escrow.
  consumers: (ref) => OPENING_SPEC.filters(ref),
  classify: openingClassify,
  presented: (ref) => {
    if (!isObject(ref) || !isObject(ref["funding"])) return undefined;
    const type = ref["funding"]["type"];
    if (type !== "authorization" && type !== "permit2") return undefined;
    return isSigned(ref["presented"], PRESENTED_OPENING[type]) ? ref["presented"] : undefined;
  },
};

/**
 * The `status` of the EVM session's opening, met by its funding (mpp-session-evm-tempo.md rule 6). The value is the
 * funding's: `authorizationState(payer, nonce)` on the challenge's `currency` for an `authorization`, lapsed at a head
 * whose time is at or past `validBefore`, and the payer's Permit2 bit at the nonce it signed for a `permit2`, lapsed
 * past `deadline`; each read at the `finalized` block and at the latest block. The search: the currency's
 * `AuthorizationUsed` of the payer and the nonce, whose nonce is over the token; or every contract's `Transfer` from
 * the payer to the escrow, by a filter that names no address, since the payer's Permit2 bit is one across its tokens
 * and the read compares no asset; each transaction met classified as `openingClassify` states, an opening counted only
 * where the receipt shows the escrow ran it; where the value reads used and no transaction the search read to the
 * latest head took it, the search's logs read downward from the position at issue (`searchDown`), the acts there that
 * used it kept. The nonce of an `authorization` is a digest over the recipient and the token as well as H, and a
 * `permit2`'s any unused value, so an index narrows each search to one token and payee, and an opening of the payer's
 * under H through another token or escrow is one it does not meet: the search proves no absence (read-status rule 25).
 * Read to the latest head, with every transaction it met read, it is read whole, never `proven`, so where the read
 * would answer `failed`, `before-position` included, it answers `pending`, `absence-unproven`; the position carries the
 * transaction that took the value where it lies below it (`found`), read again first by the next call, as on the
 * charges. The search starts from the position at issue the reference states (`position`), which `reference` takes from
 * the challenge the payment answers; where it states none, the search reads from block 0 (read-status rule 18). A
 * position at issue above the reader's `finalized` block is one the reader has not reached: the read makes no search
 * from it, and, unless the lookup of the transaction the reference names finds the act, answers `pending`,
 * `search-incomplete`, with range left, the search position given answered as given. `presented` on `settled`, from
 * what `openingClassify` reads. A read below the position at issue is judged by its own position (`below`), and an
 * endpoint whose latest head is below the block before the search position given ends the search where the call began,
 * `history-gap` (read-status rule 19).
 */
export const mppSessionOpeningStatus = chargeStatus(OPENING_SPEC);

// ── Coverage `none`: `mpp/charge/evm/transaction` and `mpp/charge/evm/hash`.

/** The reference the named-transaction read takes: the transaction the credential carries or names, its payer, the payee. */
export interface MppNamedRef {
  readonly network: `eip155:${string}`;
  readonly payee: string;
  readonly payer: Hex;
  /**
   * The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a
   * block number and that block's hash. The pairing's `reference` takes it from that challenge alone, and `status`
   * reads from it (`startOf`); absent where the challenge states none.
   */
  readonly position?: AtIssue<bigint, Hex>;
  /** The transaction the credential names (`hash`) or carries (`transaction`, by the hash of its signed bytes). */
  readonly transaction: Hex;
  /**
   * The agreement the payment follows, as the challenge the payment answers states it, the seller's: its transaction on
   * this network, or the position it settled by. Without one, `status` answers a payment found `pending`,
   * `agreement-unshown`.
   */
  readonly agreement?: AgreedAt<bigint, Hex>;
  /** Where `agreement` names a transaction, H, which that transaction must carry, and the realm of the sale's challenges. */
  readonly h?: AtrHash;
  readonly realm?: string;
  /** The challenge's `currency`, on which a use of the agreement's nonce is the payer's by the token's own check. */
  readonly asset?: Hex;
}

function isNamedRef(r: unknown): r is MppNamedRef {
  return (
    isObject(r) &&
    isAddress(r["payer"]) &&
    typeof r["payee"] === "string" &&
    normalHash(r["transaction"]) !== null &&
    typeof r["network"] === "string" &&
    /^eip155:[1-9][0-9]*$/.test(r["network"]) &&
    (r["agreement"] === undefined || isAgreedAt(r["agreement"], "eip155")) &&
    (r["h"] === undefined || normalHash(r["h"]) !== null) &&
    (r["realm"] === undefined || typeof r["realm"] === "string") &&
    (r["asset"] === undefined || isAddress(r["asset"]))
  );
}

/**
 * The `status` of the `transaction` and `hash` charges, at coverage `none`: the act is the transaction the reference
 * names. Found, it is read whole: its signer, the transaction's `from`, against the reference's payer and the option's
 * payee; what it moved, each `Transfer` from its signer by its log (never the system emitter's); the account test, a
 * transfer to the payee, or, where it reverted and moved nothing, the recipient of the `transfer` call that is the
 * transaction's own; its result; and the payer's account nonce it consumed by its inclusion, whatever its result. Not
 * found, the lookup was read whole, and the reader shows the history it would be in where the seller declares the
 * endpoint archival or it answers a read at the block of the position at issue the reference states (`position`, which
 * `reference` takes from the challenge the payment answers): `pending`, `not-found`, and otherwise `unreadable`,
 * `history-gap`. Where the reference states no position, a transaction not found is `pending`, `absence-unproven`,
 * never `not-found` or `history-gap` (read-status rule 18), and where it states one above the reader's `finalized`
 * block, `pending`, `search-incomplete`, with range left (`rangeLeft`). A transaction found is placed against the
 * agreement the reference states (`evmAgreed`): after it, as above; at or before it, `failed`, `before-position`; with
 * none stated, or one not shown, `pending`, `agreement-unshown`. The position at issue places nothing. Every `failed`
 * answer states as `through` the final head the call reached. A transaction whose receipt the endpoint returns and
 * whose body it does not is the node not holding a transaction its own receipt names, `unreadable`, `history-gap`,
 * never one not found. `presented` on `settled` is `yes`, the act being the transaction the credential names.
 */
export async function mppNamedStatus(ref: MppNamedRef, reader: MppEvmReader, query: EvmQuery<unknown>): Promise<MppEvmStatus> {
  // The read starts from the position at issue the reference states, and from nothing the caller's query holds.
  const start = startOf(ref);
  if (!isEvmQuery(query) || start === null) return QUERY_UNPARSEABLE;
  const q = fromReference(query, start);
  const read = await namedFacts(ref, reader, q);
  if ("unreadable" in read) return { state: "unreadable", reason: read.unreadable, foreign: [] };
  return decide(read, q, evmLedger("none"));
}

/**
 * What the named read observed; `query.after` is the block of the position at issue the reference states (`startOf`).
 */
async function namedFacts(
  ref: MppNamedRef,
  reader: MppEvmReader,
  query: EvmDecideQuery,
): Promise<Facts<bigint, EvmMark, EvmCursor> | { unreadable: UnreadableReason }> {
  if (!isObject(ref)) return { unreadable: "unparseable" };
  const fault = readerFault(ref, reader);
  if (fault !== undefined) return { unreadable: fault };
  if (!isNamedRef(ref)) return { unreadable: "unparseable" };
  const heads = await headsOf(reader);
  if ("unreadable" in heads) return heads;
  // The final head the call reached: every `failed` answer states it as `through`, a final block, as at coverage `full`
  // (read-status rules 13 and 17).
  const through = heads.final.number;
  // A position at issue above the final head the reader serves is one the reader has not reached: a transaction the
  // lookup finds stands (read-status rules 16 and 18). Where the reference states no position, a
  // lookup that does not find the transaction states no absence (rule 18).
  const aboveHead = query.after !== undefined && query.after > heads.final.number;
  const startFact = query.after === undefined ? { start: "none" as const } : aboveHead ? { start: "above-head" as const } : {};
  let receipt: EvmReceipt | null;
  let tx: EvmTransaction | null;
  try {
    receipt = await reader.receipt(ref.transaction);
    tx = receipt === null ? null : await reader.transaction(ref.transaction);
  } catch (e) {
    return { unreadable: whyRejected(e) };
  }
  if (receipt === null) {
    let history = reader.archival === true;
    if (!history && query.after !== undefined && !aboveHead) {
      try {
        history = isBlock(await reader.block(query.after));
      } catch (e) {
        const why = whyRejected(e);
        if (why !== "history-gap") return { unreadable: why };
      }
    }
    return { seen: [], search: { whole: !aboveHead }, history, through, ...startFact };
  }
  // A body the endpoint does not return, though it returned the receipt, is the node not holding a transaction its own
  // receipt names, never a transaction not found (read-status rules 18 and 19).
  if (tx === null) return { unreadable: "history-gap" };
  if (
    !isReceipt(receipt) ||
    !namesAsked(receipt.transactionHash, ref.transaction) ||
    !receipt.logs.every(isLog) ||
    !isObject(tx) ||
    !namesAsked(tx.hash, ref.transaction) ||
    !isHexAddress(tx.from)
  ) {
    return { unreadable: "unparseable" };
  }
  const block = receipt.blockNumber;
  const index = receiptIndex(receipt);
  const mark: EvmMark = block <= heads.final.number ? "finalized" : block <= heads.safe.number ? "safe" : "latest";
  const signer = lower(tx.from) as Hex;
  const sent = transfersIn(receipt.logs).filter((t) => same(t.from, signer));
  const named = (byTx: Map<string, string>): Hex => (byTx.get(lower(ref.transaction)) as Hex | undefined) ?? ref.transaction;
  const { byTx } = othersOf(query);
  // The account the act names: a succeeded one's by the transfers it made; a reverted one, which made none, by the
  // recipient of the `transfer` call the payer signed as the transaction's own.
  const recipients: readonly Hex[] = receipt.status === 1 ? sent.map((t) => t.to) : transferCallRecipient(tx);
  const seen: SeenEvm = {
    transaction: named(byTx),
    position: block,
    ...(index === undefined ? {} : { index }),
    mark,
    result: receipt.status === 1 ? "succeeded" : "failed",
    consumed: true,
    carries: false,
    party: partyOf(signer, ref.payer, ref.payee),
    kind: "same",
    account: recipients.some((to) => same(to, ref.payee)) ? "payee" : recipients.length > 0 ? "other" : "none",
    moved: receipt.status === 1 ? sent.map((t) => movedOf(t, ref.transaction)) : [],
    signer,
    // What was presented is the transaction the credential names, and the act is that transaction.
    presented: "yes",
    ...(byTx.has(lower(ref.transaction)) ? { given: true } : {}),
  };
  // The agreement the payment must come after (read-status rule 7): an authorization of the payer's whose nonce is the
  // agreement's, or, as the EIP-3009 charges write it, the hash of a challenge of this realm whose id carries H.
  const { realm } = ref;
  const agreed = await evmAgreed(ref, reader, heads.final.number, (h) =>
    Array.from({ length: realm === undefined ? 0 : MAX_CHALLENGES }, (_, i) => challengeHash(challengeId(h, i) as string, realm!)),
  );
  if ("unreadable" in agreed) return agreed;
  return {
    seen: [seen],
    ...("bound" in agreed ? { bound: spelledAs(agreed.bound, [seen]) } : {}),
    value: { consumed: true, lapsed: false, mark, head: { consumed: true } },
    search: { whole: !aboveHead },
    history: true,
    through,
    ...startFact,
  };
}

/** ERC-20 `transfer(address,uint256)`. */
const TRANSFER_CALL_SELECTOR = "0xa9059cbb";

/** The recipient of a transaction whose own call is an ERC-20 `transfer`, its input exactly that call; else none. */
function transferCallRecipient(tx: EvmTransaction): Hex[] {
  const input = bytesOf(tx.input);
  if (input === undefined || input.length !== 68 || hexOf(input.subarray(0, 4)) !== TRANSFER_CALL_SELECTOR) return [];
  const to = addressOfWord(input.subarray(4, 36));
  return to === undefined ? [] : [to];
}
