/**
 * The reads of the x402 pairings on eip155 chains, and of the MPP EIP-3009 charges (`evm-eip3009.ts`), as the profile
 * `read-status` and each pairing's own profile state them: the single-use value read at the final mark and at the
 * latest head, the search for the payer's acts carrying H from the position at issue the reference states (`startOf`),
 * which its `reference` takes from the option the payment answers, to the latest head, and each transaction met,
 * classified from what landed against the reference's payer and the option's payee. A position above the final head the
 * reader serves is a range the reader has not reached: no search is made from it (`Facts.start` `above-head`). Where
 * the reference states no position the search reads from block 0 and makes no block walk (`Facts.start` `none`). A read
 * that would prove absence from the position holds it to the chain by its block's hash first (`Facts.start`
 * `mismatch`): the block walk before its first block, and the read of `x402/exact/eip155/erc7710-salt` by a read of the
 * block at the position (`positionHeld`). The `through` of every `failed` answer at coverage `full` is a final block:
 * the lower of the walk's end and the final head where it walks, and the final head otherwise. `decide` composes the answer; each pairing's `status` is `statusOf` over its
 * read.
 */
import type { Agreed, AgreedAt } from "./agreed.js";
import type { AtIssue } from "./position.js";
import { agreementValue, type AtrHash } from "./core.js";
import { addressOfWord, addressWord, bytesOf, concat, hexOf, keccakHex, uintOf, uintWord, wordAt, type Hex } from "../evm-abi.js";
import { isHexAddress, isObject, normalHash, uint256Of } from "../fields.js";
import {
  AUTHORIZATION_STATE_SELECTOR,
  AUTHORIZATION_USED_TOPIC,
  NONCE_BITMAP_SELECTOR,
  PERMIT2,
  ReaderError,
  TRANSFER_TOPIC,
  carriedActs,
  evmLedger,
  isEvmQuery,
  isLog,
  isReceipt,
  movedOn,
  namesAsked,
  positionHeld,
  proofMovedOn,
  readerFault,
  receiptIndex,
  rejected,
  startOf,
  type EvmDecideQuery,
  type EvmLog,
  type EvmLogEntry,
  type EvmCursor,
  type EvmMark,
  type EvmQuery,
  type EvmReader,
  type EvmReceipt,
  type EvmTransaction,
} from "./evm.js";
import {
  decide,
  fromReference,
  needsBound,
  type Act,
  type Facts,
  type Moved,
  type Place,
  type Seen,
  type StatusAnswer,
  type UnreadableReason,
} from "./read.js";
import type { Coverage } from "./registry.js";
import { memoCalls, notMet, placeByHash, setAside, walkBlocks, walkCovers, walkFloor, walkMet, type EvmBlockReader, type EvmProof, type ValueAt, type Walked, type WalkMet } from "./evm-block-walk.js";
import { bindWord, isOfSearch, searchDigest } from "./search-position.js";
import { signedBody } from "./evm-transaction.js";

/** keccak256("AuthorizationCanceled(address,bytes32)") */
export const AUTHORIZATION_CANCELED_TOPIC = keccakHex("AuthorizationCanceled(address,bytes32)");
/** keccak256("UnorderedNonceInvalidation(address,uint256,uint256)"), Permit2's cancellation of a word of nonces. */
export const UNORDERED_NONCE_INVALIDATION_TOPIC = keccakHex("UnorderedNonceInvalidation(address,uint256,uint256)");

/**
 * The blocks one page of a search reads: a public endpoint refuses a wider range (Arc's refused a range above 10,000
 * blocks on 2026-11-16), and a page an endpoint refuses is halved.
 */
export const SEARCH_PAGE_BLOCKS = 10_000;
/**
 * lcp's own bound on the pages one `status` call reads, so that one call makes a bounded number of reader calls; a
 * search with range left answers its position, from which the next call resumes.
 */
export const MAX_SEARCH_PAGES = 8;

/** Whether an act is the payment the reference was built from, what the payer signed compared: `Seen.presented`. */
type Presentation = Seen<bigint, EvmMark>["presented"];

/** The members of what the payer signed, as read from a landed act or as presented, each a lowercase string. */
export type Signed = Readonly<Record<string, string>>;

/**
 * A transaction a read met, with what the payer signed in it where the read shows every member its form names; and
 * `takenIn`, `block` where the read shows that the value was consumed within this transaction's block and cannot show
 * that this transaction consumed it, as an invalidation of a word of Permit2 nonces that covers a bit unset at the block
 * before it shows: a transaction earlier in the block may have taken the bit, and the invalidation, which does not
 * revert on a bit already set, then took nothing. Such a consumer proves no absence (read-status rule 25).
 */
export type SeenEvm = Seen<bigint, EvmMark> & { readonly signed?: Signed; readonly takenIn?: "block" };

/** The single-use value of the act asked about, and the other act's under the same H where the pairing has one. */
export interface Values {
  /** H, where the reference holds it. */
  readonly h?: AtrHash;
  readonly act: Act;
  /** The value the act asked about consumes: H, the agreement's own value, or a value the pairing derives. */
  readonly v: Hex;
  /** The value the other act under the same H carries, where the pairing's agreement has its own. */
  readonly w?: Hex;
}

/** A log filter of a search. */
export interface Filter {
  readonly address?: Hex;
  readonly topics: readonly (Hex | null)[];
}

/** The heads a read is made at: the final block with its time, the `safe` block, the latest block with its time. */
export interface Heads {
  readonly final: { readonly number: bigint; readonly timestamp?: bigint };
  readonly safe: { readonly number: bigint; readonly timestamp?: bigint };
  readonly latest?: { readonly number: bigint; readonly timestamp: bigint };
}

/**
 * A transaction a read classifies: its hash, its receipt, and its body, read once where asked for. A body the endpoint
 * does not return, though it returned the receipt, is the node not holding a transaction its own receipt names,
 * `history-gap`, and one out of the reader's form, one that names another transaction among them, `unparseable`: either
 * ends the search at the transaction, which the next call reads again, and never makes it one the read cannot decode
 * (read-status rule 19). The body of a transaction the block walk met is taken from the signed bytes the walk held to
 * its hash, never from an answer by its hash (the profile `eip155-block-walk`, rule 8): `undecodable` where lcp does not
 * read those bytes (`signedBody`), which makes the transaction an item the search could not decode.
 */
export interface TxView {
  readonly hash: Hex;
  readonly receipt: EvmReceipt;
  readonly tx: () => Promise<EvmTransaction | { readonly unreadable: UnreadableReason } | { readonly undecodable: true }>;
}

/** The body of a transaction the walk met, from its signed bytes; `undecodable` where lcp does not read them. */
export function walkedBody(hash: Hex, signed: Uint8Array): EvmTransaction | { readonly undecodable: true } {
  const b = signedBody(signed);
  return b === undefined ? { undecodable: true } : { hash, from: b.from, to: b.to, input: b.input };
}

/** What classifying a transaction gives: the acts it holds, an item the read cannot decode, or a read that failed. */
export type Classified =
  | { readonly seen: readonly Omit<SeenEvm, "transaction" | "position" | "mark" | "presented">[] }
  | { readonly undecodable: true }
  | { readonly unreadable: UnreadableReason };

/** A pairing's read: what its reference holds, how its value and lapse are read, what it searches, how it classifies. */
export interface ReadSpec<R> {
  readonly coverage: Coverage;
  /** Whether the pairing's agreement has its own value, so that the two acts' values differ. */
  readonly agreementValue: boolean;
  /** True for a reference of the pairing's form. */
  readonly check: (ref: unknown) => ref is R;
  /** The value the payment consumes, where it is not H itself. */
  readonly paymentValue?: (ref: R) => Hex;
  /** `false` where the reference holds no H, the value being `paymentValue`'s alone. */
  readonly holdsH?: false;
  /** Whether the value is consumed in the state after `block`; absent where the read holds no single-use value. */
  readonly value?: (ref: R, v: Hex, reader: EvmReader, block: bigint) => Promise<boolean | { readonly unreadable: UnreadableReason }>;
  /** The signed bound: lapsed at a block whose time is at or past `at` (`inclusive`), or past it. */
  readonly deadline?: (ref: R) => { readonly at: bigint; readonly inclusive: boolean };
  /**
   * How the search for H reads: `value`, the read of the value's state at the final mark and at the latest head is the
   * search (read-status rule 26), the logs read only to find the act that consumed it, and the search proves absence
   * (rule 25) where the value reads unconsumed at both, or where the transaction that consumed it is found and shown to
   * have consumed it itself; `logs`, the logs read whole to the latest head, a listing an endpoint can answer short
   * without saying so, which proves no absence, but where the block walk is the search (`walks`); `open`, the search runs for as long as the caller asks, the read holding no
   * single-use value that could end it: read to the latest head, it is read whole, a listing that proves no absence
   * (read-status rules 25 and 26), and it answers from the block after the final head on, so that the next call reads on
   * from there.
   */
  readonly search: "value" | "logs" | "open";
  /**
   * Set where the search's filters reach every act carrying H that the pairing reads, on every contract, so that the
   * block walk of the profile `eip155-block-walk`, read whole, proves absence (read-status rule 25) on a network that
   * profile lists, through a reader with `headers`, `blockReceipts` and `raw`: the walk begins in the first call that
   * reads, at the final mark, that the instrument presented can land no more, and is the search a `failed` rests on from
   * then on. Absent where an index narrows the search to one contract,
   * channel or permission, which no walk of its filters widens.
   */
  readonly walks?: true;
  /** The log filters of the search. */
  readonly filters: (ref: R, values: Values) => readonly Filter[];
  /**
   * Whether a log entry the search found can be an act of this read, tested on the entry before its receipt is read, so
   * that a filter that names only an event's topic reads no receipt of another user's event; absent, every entry's
   * receipt is read.
   */
  readonly entry?: (ref: R, values: Values, e: EvmLogEntry) => boolean;
  /**
   * The indexed logs that name the transaction that consumed the value: read downward from the position at issue
   * (`searchDown`), resumed across calls from `EvmCursor.below`, where the value reads consumed and the search, read to
   * the latest head, found no transaction that consumed it, so that it lies at or before that position. Absent where
   * the read holds no single-use value.
   */
  readonly consumers?: (ref: R, values: Values) => readonly Filter[];
  /** The acts a transaction holds that carry H or the value, classified against the reference. */
  readonly classify: (ref: R, values: Values, view: TxView, reader: EvmReader) => Promise<Classified>;
  /** The members of the payment presented, as the reference holds them; undefined where the pairing compares none. */
  readonly presented: (ref: unknown) => Signed | undefined;
  /** The reference's payer, against which a signer is tested. */
  readonly payer: (ref: R) => Hex;
  /**
   * At coverage `none`, the place of the agreement the reference states, read against the final block (`Facts.bound`),
   * where the read found a transaction to place against it; absent at coverage `full`.
   */
  readonly agreed?: (ref: R, reader: EvmReader, final: bigint) => Promise<Agreed<bigint>>;
}

/**
 * The reference every read over `statusOf` takes: the network, the option's payee, the position at issue where the
 * option states one, and a named transaction as a hint.
 */
export interface EvmReadRefBase {
  readonly network: `eip155:${string}`;
  readonly payee: string;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a block
   * number and that block's hash. The pairing's `reference` takes it from that option alone; absent where it states none.
   */
  readonly position?: AtIssue<bigint, Hex>;
  /** A transaction a settler or the caller named, read beside the search; never needed. */
  readonly transaction?: Hex;
  /**
   * On a pairing at coverage `none`, the agreement the payment follows, as the option the payment answers states it: its
   * transaction on this network, or the position it settled by. The pairing's `reference` takes it from that option
   * alone; absent where it states none, and on every pairing at coverage `full`.
   */
  readonly agreement?: AgreedAt<bigint, Hex>;
}

/** The reference every x402 eip155 read takes: `EvmReadRefBase` and H. */
export interface X402EvmRefBase extends EvmReadRefBase {
  readonly h: AtrHash;
}

const QUERY_UNPARSEABLE: StatusAnswer<bigint, EvmMark, EvmCursor> = Object.freeze({ state: "unreadable", reason: "unparseable", foreign: [] });

/** The `status` of a pairing over its read. */
export function statusOf<R extends EvmReadRefBase>(
  spec: ReadSpec<R>,
): (ref: R, reader: EvmReader, query: EvmQuery<unknown>) => Promise<StatusAnswer<bigint, EvmMark, EvmCursor>> {
  return async (ref, reader, query) => {
    // The read starts from the position at issue the reference states, and from nothing the caller's query holds.
    const start = startOf(ref);
    if (!isEvmQuery(query) || start === null) return QUERY_UNPARSEABLE;
    const q = fromReference(query, start);
    const read = await factsOf(spec, ref, reader, q);
    if ("unreadable" in read) return { state: "unreadable", reason: read.unreadable, foreign: [] };
    return decide(read.facts, q, evmLedger(spec.coverage));
  };
}

/** `yes` where every member the landed act shows equals the presented one, `no` where one differs, `unshown` else. */
function presentation(presented: Signed | undefined, signed: Signed | undefined): Presentation {
  if (presented === undefined || signed === undefined) return "unshown";
  for (const [k, v] of Object.entries(signed)) {
    if (presented[k] === undefined) return "unshown";
    if (presented[k] !== v) return "no";
  }
  return "yes";
}

/** The values of the act asked about: on a pairing whose agreement has its own value, the agreement's for `agreement`. */
async function valuesOf<R extends EvmReadRefBase>(spec: ReadSpec<R>, ref: R, act: Act): Promise<Values | undefined> {
  if (spec.holdsH === false) {
    const v = spec.paymentValue === undefined ? null : normalHash(spec.paymentValue(ref));
    return v === null ? undefined : { act, v };
  }
  const h = normalHash((ref as { h?: unknown }).h);
  if (h === null) return undefined;
  if (spec.agreementValue) {
    const d = await agreementValue(h);
    return act === "agreement" ? { h, act, v: d, w: h } : { h, act, v: h, w: d };
  }
  return { h, act, v: spec.paymentValue?.(ref) ?? h };
}

/**
 * What the read observed, for `decide`, or the reason it established nothing. `query.after` is the block of the
 * position at issue the reference states (`startOf`), where it states one.
 */
async function factsOf<R extends EvmReadRefBase>(
  spec: ReadSpec<R>,
  ref: R,
  reader: EvmReader,
  query: EvmDecideQuery,
): Promise<{ facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } | { unreadable: UnreadableReason }> {
  if (!isObject(ref)) return { unreadable: "unparseable" };
  const fault = readerFault(ref, reader);
  if (fault !== undefined) return { unreadable: fault };
  if (!spec.check(ref)) return { unreadable: "unparseable" };
  if (ref.transaction !== undefined && normalHash(ref.transaction) === null) return { unreadable: "unparseable" };
  const values = await valuesOf(spec, ref, query.act);
  if (values === undefined) return { unreadable: "unparseable" };
  // The position at issue the reference states, its block and that block's hash; `query.after` is its block.
  const issued = query.after === undefined ? undefined : ref.position!;
  // The block the read starts from, the one after the position at issue. A walk position given is this search's only
  // where it began there and walks its network and filters, for this single-use value and its signed bound, under that
  // position's hash, to an end it was fixed to (`EvmProof`, `isOfSearch`): one carried from another payment's search, or
  // made under another stated position, or edited, is refused before anything is read, as a position out of form is.
  const from = query.after !== undefined ? query.after + 1n : 0n;
  const digest = searchDigest(ref.network, spec.filters(ref, values), [values.h ?? "0x", values.v, bindWord(spec.deadline?.(ref)?.at), issued?.hash ?? "0x"]);
  const givenProof = query.search?.proof;
  if (givenProof !== undefined && !isOfSearch(givenProof, from, digest)) return { unreadable: "unparseable" };

  const heads = await headsOf(reader);
  if ("unreadable" in heads) return heads;
  const markOf = (block: bigint): EvmMark =>
    block <= heads.final.number ? "finalized" : block <= heads.safe.number ? "safe" : "latest";
  // The head the read reaches: the latest head, to which its search reads, or, through a reader that serves no blocks,
  // the final one, at which it reads the value.
  const reached = heads.latest?.number ?? heads.final.number;
  // A position at issue above the final head the reader serves is a range the reader has not reached (read-status rules
  // 4, 18 and 19): the read makes no search from it, and an act carrying H that the lookups by hash find stands. Where
  // the reference states no position, the read has no start for a search to prove absence from (rule 18).
  const aboveHead = query.after !== undefined && query.after > heads.final.number;

  // The single-use value, at the final mark and at the latest head, and the signed bound against each head's time.
  let value: Facts<bigint, EvmMark>["value"];
  let consumedLatest = false;
  // Whether the instrument presented can land no more, read at the final mark: the value consumed there, or its bound
  // passed there and the value unconsumed at both heads. The first call that reads so begins the block walk (below).
  let dead = false;
  if (spec.value !== undefined) {
    const atFinal = await spec.value(ref, values.v, reader, heads.final.number);
    if (typeof atFinal !== "boolean") return atFinal;
    let atLatest: boolean | undefined;
    if (heads.latest !== undefined) {
      const l = heads.latest.number === heads.final.number ? atFinal : await spec.value(ref, values.v, reader, heads.latest.number);
      if (typeof l !== "boolean") return l;
      atLatest = l;
    }
    consumedLatest = atFinal || atLatest === true;
    const bound = spec.deadline?.(ref);
    const past = (t: bigint | undefined): boolean =>
      bound !== undefined && t !== undefined && (bound.inclusive ? t >= bound.at : t > bound.at);
    const lapsedFinal = past(heads.final.timestamp);
    const lapsedSafe = past(heads.safe.timestamp);
    const lapsedLatest = past(heads.latest?.timestamp);
    dead = atFinal || (lapsedFinal && atLatest === false);
    const lapsed = lapsedFinal || lapsedSafe || lapsedLatest;
    const mark: EvmMark = lapsedFinal || !lapsed ? "finalized" : lapsedSafe ? "safe" : "latest";
    value = { consumed: atFinal, lapsed, mark, ...(atLatest === undefined ? {} : { head: { consumed: atLatest } }) };
  }

  // On a pairing whose value is H's own carrier, the value's two reads are the search (read-status rule 26): the logs
  // are read only to find the act that consumed it, and the search is whole by those reads.
  const valueIsSearch = spec.search === "value" && value !== undefined && value.head !== undefined;
  // A read whose search can end at the value carries in its position the transaction a page met that consumed the
  // value; one whose search runs for as long as the caller asks holds no value and carries none.
  const carries = spec.search !== "open";

  const others = (query.others ?? []) as readonly Record<string, unknown>[];
  // An other act given by its transaction, or by a reference that names the transaction it landed in, is that
  // transaction's act; one given by a reference alone is matched by the members of what its payer signed.
  const givenTx = new Set(
    others.flatMap((o) => {
      const r = o["ref"];
      const t = typeof o["transaction"] === "string" ? o["transaction"] : isObject(r) && typeof r["transaction"] === "string" ? r["transaction"] : undefined;
      return t === undefined ? [] : [t.toLowerCase()];
    }),
  );
  const givenRefs = others.flatMap((o) => ("ref" in o ? [spec.presented(o["ref"])] : []));
  const presentedHere = spec.presented(ref);
  // Whatever ends the search keeps what was read (read-status rule 19): a call the endpoint fails, a rate limit among
  // them, an answer out of the reader's form, or a classification that cannot be completed holds the search at the read
  // that ended it, from which the next call makes that read again. Where that read ended the search at the position the
  // call began from, the answer is `unreadable` by its reason unless what was read decides it (`Facts.ended`).
  // One transaction read and classified: the acts it holds, placed at its block; `undecodable`, with its block, where the
  // read cannot decode it; `missing` where the endpoint holds no receipt for it; `failed` where a read of it did not
  // complete: its receipt, its body or a call its classification makes failed, or answered out of its form.
  // A transaction the block walk met is classified by its receipt as the walk read it, held whole to its block's header,
  // which stands for the receipt read by its hash, and by the body its signed bytes hold, which the walk held to its
  // hash, never by an answer by its hash.
  // The reader the classification reads through, each `call` made once (`memoCalls`): a transaction the walk met is
  // classified as part of its block's read, and again after the walk, which then reads nothing again.
  const classing = memoCalls(reader);
  // Each receipt read by its transaction's hash that a transaction was classed by, by that hash in lowercase; one classed
  // by the receipt the walk held whole to its block's header is not in it (`placeByHash`, `notMet`).
  const placed = new Map<string, EvmReceipt>();
  const classified = async (
    key: string,
    hash: Hex,
    met?: WalkMet,
  ): Promise<{ seen: SeenEvm[] } | { undecodable: bigint } | { missing: true } | { failed: UnreadableReason }> => {
    let receipt: EvmReceipt | null;
    try {
      receipt = met?.receipt ?? (await reader.receipt(hash));
    } catch (e) {
      return { failed: rejected(e) };
    }
    if (receipt === null) return { missing: true };
    if (!isReceipt(receipt) || !namesAsked(receipt.transactionHash, hash) || !receipt.logs.every(isLog)) return { failed: "unparseable" };
    placeByHash(placed, hash, receipt, met);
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
          body =
            t === null
              ? { unreadable: "history-gap" }
              : isObject(t) && namesAsked(t.hash, hash) && typeof t.input === "string"
                ? t
                : { unreadable: "unparseable" };
        } catch (e) {
          body = { unreadable: rejected(e) };
        }
        return body;
      },
    };
    const c = await spec.classify(ref, values, view, classing);
    if ("unreadable" in c) return { failed: c.unreadable };
    if ("undecodable" in c) return { undecodable: receipt.blockNumber };
    const at = receipt.blockNumber;
    // Its index in its block, by which a transaction at coverage `none` is placed against its agreement's.
    const index = spec.agreed === undefined ? undefined : receiptIndex(receipt);
    const placedIn = index === undefined ? {} : { index };
    return {
      seen: c.seen.map((s) => {
        const given = givenTx.has(key) || (s.signed !== undefined && givenRefs.some((p) => presentation(p, s.signed) === "yes"));
        const presented = presentation(presentedHere, s.signed);
        return { ...s, transaction: hash, position: at, ...placedIn, mark: markOf(at), ...(given ? { given } : {}), presented };
      }),
    };
  };
  const seen: SeenEvm[] = [];
  // The items the search could not decode, each with its block, by which they are named in the order the search meets
  // them: the search reads on past each, and none holds its position (read-status rule 19). `listed` is one the pages
  // met: under the block walk, which meets every one up to its end itself, it is no item of the search.
  const undecoded: { transaction: Hex; block: bigint; listed?: boolean }[] = [];

  // Whether the block the reader serves at the position at issue has another hash than the position states
  // (`Facts.start` `mismatch`): the read then proves nothing from the position.
  let mismatch = false;
  // Whether the reader showed it holds the history the act would be in: a read answered at the position at issue, made
  // before the search, so that a failure there is unreadable by its reason and discards nothing. At coverage `full` the
  // same read holds the position to the chain by its hash.
  let history = true;
  if (spec.value === undefined) {
    history = false;
    if (issued !== undefined && !aboveHead && reader.block !== undefined) {
      if (spec.coverage === "full") {
        const b = await positionHeld({ block: (n) => reader.block!(n) }, issued);
        if (b === "mismatch") mismatch = true;
        else if ("number" in b) history = true;
        else if (b.unreadable !== "history-gap") return b;
      } else {
        try {
          const b = await reader.block(issued.number);
          history = isObject(b) && typeof b.number === "bigint";
        } catch (e) {
          const why = rejected(e);
          if (why !== "history-gap") return { unreadable: why };
        }
      }
    }
  }

  // The transactions read before the search by their hash, no part of it, each by its hash in lowercase, and those among
  // them the endpoint holds no receipt for. An act one finds is an act found.
  const looked = new Map<string, Hex>();
  const missing = new Set<string>();
  const lookUp = async (hash: Hex): Promise<UnreadableReason | undefined> => {
    const key = hash.toLowerCase();
    if (looked.has(key)) return undefined;
    looked.set(key, hash);
    const c = await classified(key, hash);
    if ("failed" in c) return c.failed;
    if ("missing" in c) missing.add(key);
    else if ("undecodable" in c) {
      if (!valueIsSearch) undecoded.push({ transaction: hash, block: c.undecodable });
    } else seen.push(...c.seen);
    return undefined;
  };
  // The transaction the reference names: a failure to read it ends the read where the call began, `unreadable` by its
  // reason.
  const named = ref.transaction?.toLowerCase();
  if (ref.transaction !== undefined) {
    const why = await lookUp(ref.transaction);
    if (why !== undefined) return { unreadable: why };
  }
  const lookupMissing = named !== undefined && missing.has(named);
  // The transaction the position given carries (`EvmCursor.found`), which a page of an earlier call met and which
  // consumed the value, read again by its hash before the search's first page, since the range this call resumes from
  // no longer lists it. It is what the position given holds, so a read of it that fails, or a receipt the endpoint does
  // not hold for it, ends the search at the position the call began from (read-status rule 19): the next call would make
  // that read first again, so the answer is `unreadable` by its reason unless what was read decides it, and a fault no
  // call passes is never answered `pending` while the head advances. It stays carried.
  const carried = carries && !aboveHead ? query.search?.found : undefined;
  let carriedUnread: UnreadableReason | undefined;
  if (carried !== undefined) carriedUnread = (await lookUp(carried)) ?? (missing.has(carried.toLowerCase()) ? "history-gap" : undefined);
  // Each act an earlier call found above the final head, which the position given carries (`EvmCursor.acts`), read again
  // the same way; but one the endpoint holds no receipt for may have been replaced, and proves nothing until the final
  // head has passed its block (`carriedActs`), so it ends no search.
  const acts = aboveHead ? [] : (query.search?.acts ?? []);
  const actsUnread = new Set<string>();
  for (const a of acts) {
    const why = await lookUp(a.transaction);
    if (why === undefined) continue;
    carriedUnread ??= why;
    actsUnread.add(a.transaction.toLowerCase());
  }
  // The search, from the position at issue, or the search position an earlier answer returned, to the latest head.
  const start = query.search?.block ?? (query.after !== undefined ? query.after + 1n : 0n);
  const filters = spec.filters(ref, values);
  // The block walk (the profile `eip155-block-walk`): on a pairing whose search reaches every act carrying H, from a
  // position at issue, on a network that profile lists from a block at or below the search's start, through a reader
  // with `headers`, `blockReceipts` and `raw`; where the reference states no position, no walk, and the listing
  // answers. It begins in the first call that reads, at the final mark, that the instrument presented can land no more
  // (`dead`), and once begun, as the position given carries it (`EvmCursor.proof`), it is the search a `failed` answer
  // rests on, from the search's start to the head it is fixed to read to (`EvmProof.end`). Beside it, each call reads the
  // pages from where they stood to the latest head, which find an act above that end; no `failed` waits on them.
  const floor = spec.walks === true ? walkFloor(ref.network) : undefined;
  const walker: EvmBlockReader | undefined =
    issued !== undefined && floor !== undefined && from >= floor && heads.latest !== undefined && filters.length > 0 && reader.headers !== undefined && reader.blockReceipts !== undefined && reader.raw !== undefined
      ? { headers: (a, b) => reader.headers!(a, b), blockReceipts: (h) => reader.blockReceipts!(h), receipt: (t) => reader.receipt(t), raw: (t) => reader.raw!(t) }
      : undefined;
  const carriedProof = walker === undefined || aboveHead ? undefined : query.search?.proof;
  // lcp's read order (the profile `eip155-block-walk`, rules 12 and 14): the transactions the walk met in a block are
  // classified as part of that block's read, before the walk reads the next, so that a reader that finishes the block in
  // hand past its deadline finishes their classification reads too; the classification after the walk reads them again
  // through `classing`, which answers what they answered.
  const finish = async (es: readonly EvmLogEntry[], met: (hash: string) => WalkMet | undefined): Promise<void> => {
    const keys = new Map<string, Hex>();
    for (const e of es) keys.set(e.transactionHash.toLowerCase(), e.transactionHash);
    for (const [key, hash] of keys) await classified(key, hash, met(key));
  };
  const walk = (reader: EvmBlockReader, proof?: EvmProof): Promise<Walked> =>
    walkBlocks(reader, filters, {
      start: from,
      issued: issued!.hash,
      digest,
      ...(proof === undefined ? {} : { proof }),
      final: heads.final.number,
      latest: reached,
      entry: (e) => spec.entry?.(ref, values, e) ?? true,
      finish,
    });
  // The position the call began from (read-status rule 19): `block` and how far below the position at issue the read
  // has read, nothing where the reference states none (`below` the block after that position), and the block walk's
  // position.
  const below0 = query.search?.below ?? (query.after !== undefined ? query.after + 1n : undefined);
  const began = { block: start, ...(below0 === undefined ? {} : { below: below0 }), ...(carriedProof === undefined ? {} : { proof: carriedProof }) };
  // Each read that ended the search, with its reason: at the block it holds the search at, or, for one the search does
  // not place by a block (the carried transaction's, a read below the position at issue), at the position answered; with
  // the transaction, by its lowercase hash, where it is the read of a transaction the search met (`hold`); `walk` where
  // it is a read of a transaction the block walk met, or of one in a block it read.
  const stops: { block?: bigint; why: UnreadableReason; key?: string; walk?: boolean }[] = [];
  const searches = heads.latest !== undefined && reader.logs !== undefined && filters.length > 0;
  let whole = false;
  let at: bigint | undefined;
  // Whether the logs were read from the search's start to the latest head, and the pages read and the span reached.
  let toHead = false;
  let pages = 0;
  let span = query.search?.span;
  let walked: Walked | undefined;
  // An endpoint whose latest head is below the block before the search position an earlier answer returned, the
  // position at issue being one its final head has reached, does not hold the range the search asks: it is behind it,
  // and shows it (read-status rule 19). The search ends where the call began, `history-gap`, and nothing is answered of
  // a range it does not hold.
  const behind = heads.latest !== undefined && start > heads.latest.number + 1n;
  // Every transaction the search met, but those read by their hash before it (`looked`).
  const hashes = new Map<string, Hex>();
  // The lowest block the search met each transaction in.
  const metAt = new Map<string, bigint>();
  const meet = (list: readonly EvmLogEntry[]): [string, Hex][] => {
    const fresh: [string, Hex][] = [];
    for (const e of list) {
      if (!(spec.entry?.(ref, values, e) ?? true)) continue;
      const key = e.transactionHash.toLowerCase();
      if (!looked.has(key) && !hashes.has(key) && !metAt.has(key)) fresh.push([key, e.transactionHash]);
      if (!looked.has(key)) hashes.set(key, e.transactionHash);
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
    whole = false;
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
      for (let i = seen.length - 1; i >= 0; i--) if (seen[i]!.transaction.toLowerCase() === key) seen.splice(i, 1);
      for (let i = undecoded.length - 1; i >= 0; i--) if (undecoded[i]!.transaction.toLowerCase() === key) undecoded.splice(i, 1);
      hashes.delete(key);
    }
    metAt.delete(key);
    for (let i = stops.length - 1; i >= 0; i--) if (stops[i]!.key === key) stops.splice(i, 1);
    unread = undefined;
    for (const x of stops) if (x.key !== undefined && (unread === undefined || x.block! < unread)) unread = x.block;
  };
  // Each transaction met and not yet read, classified: by the receipt the walk read where it read one (`byWalk`). A
  // transaction the walk met is classified by that receipt, held whole to its block's header, never by an answer by its
  // hash: those read by their hash before the search (`looked`) are classified again so where the walk met them, what
  // their lookups gave set aside. One its lookup found no receipt for, met by the search where the walk read no receipt
  // of it, is unread.
  const classify = async (met: readonly [string, Hex][], byWalk: boolean): Promise<void> => {
    for (const [key, hash] of looked) {
      const verified = byWalk ? walkMet(walked, key) : undefined;
      if (verified === undefined) {
        if (missing.has(key) && metAt.has(key) && walkMet(walked, key) === undefined) hold(key, "history-gap");
        continue;
      }
      for (let i = seen.length - 1; i >= 0; i--) if (seen[i]!.transaction.toLowerCase() === key) seen.splice(i, 1);
      for (let i = undecoded.length - 1; i >= 0; i--) if (undecoded[i]!.transaction.toLowerCase() === key) undecoded.splice(i, 1);
      const c = await classified(key, hash, verified);
      if ("failed" in c) hold(key, c.failed);
      else if ("missing" in c) hold(key, "history-gap");
      else if ("undecodable" in c) {
        if (!valueIsSearch) undecoded.push({ transaction: hash, block: c.undecodable });
      } else seen.push(...c.seen);
    }
    for (const [key, hash] of met) {
      const c = await classified(key, hash, walkMet(walked, key));
      if ("failed" in c) hold(key, c.failed);
      else if ("missing" in c) hold(key, "history-gap");
      else if ("undecodable" in c) {
        if (!valueIsSearch) undecoded.push({ transaction: hash, block: c.undecodable, listed: !byWalk });
      } else seen.push(...c.seen);
    }
  };
  // The walk the position given carries reads on first, from its own position, so that a listing that is slow, narrow or
  // refused takes nothing from it.
  if (carriedProof !== undefined && carriedUnread === undefined && !behind) {
    walked = await walk(walker!, carriedProof);
    await classify(meet(walked.entries), true);
  }
  // The pages, from the position the call began from, or, where the block at the position at issue has another hash than
  // the position states, from the search's start: the read then proves nothing, and an act it finds decides.
  const resume = heads.final.number + 1n > start ? heads.final.number + 1n : start;
  let capped = false;
  if (carriedUnread !== undefined) {
    // The read of what the position given carries failed: the search ends where the call began.
    at = start;
  } else if (aboveHead) {
    // The position at issue is above the final head: no search, the search position given answered as given.
  } else if (behind) {
    at = start;
    stops.push({ block: start, why: "history-gap" });
  } else if (valueIsSearch && !consumedLatest) {
    whole = true;
  } else if (searches) {
    const first = mismatch || walked?.mismatch === true ? from : start;
    const s = await search(reader, filters, first, heads.latest!.number, span === undefined ? {} : { span });
    if ("unreadable" in s) {
      // The search's first page failed: the search ends where the call began, and what the named transaction's lookup
      // read stands only where it decides the answer (`Facts.ended`).
      at = start;
      stops.push({ block: start, why: s.unreadable });
    } else {
      // On a value that is H's carrier, read consumed, the logs are the search for the act that consumed it: whole where
      // read to its end, and otherwise held at its position, as every search with range left is. A search that runs for
      // as long as the caller asks is whole where read to the latest head, as any listing is (read-status rule 25).
      whole = s.whole;
      toHead = s.whole;
      // A search read on past the final head answers the block after it, so that the next call reads again whatever lies
      // above the final mark, which can still change, at every coverage; never before the block it started from.
      capped = s.at !== undefined && s.at > resume;
      at = capped ? resume : s.at;
      pages = s.pages;
      span = s.span;
      // The blocks the walk has read are its own.
      await classify(meet(walked === undefined || walked.mismatch ? s.entries : s.entries.filter((e) => e.blockNumber >= walked!.next)), false);
    }
  }
  // The position the search answers is never past a transaction it met and could not read, and is that transaction's
  // block where the search read its range to the end: the next call, resuming from the position, meets it again. (One
  // it read and named, above the final mark, does not hold the position: the answer names it, and the position carries
  // it.) The walk holds its own position at one it met (below).
  if (unread !== undefined && (at === undefined || unread < at)) at = unread;

  // Below the position at issue. Where the value reads consumed, the logs were read from the search's start to the
  // latest head with every transaction they met read, and no transaction read consumed the value, the transaction that
  // consumed it lies at or before the position at issue. The pairing's indexed logs that name it are read downward from
  // that position (`searchDown`), from below the lowest block an earlier call read (`EvmCursor.below`), until a
  // transaction that consumed the value is found: logs, which a node that keeps recent state only serves, never the
  // value's state at old blocks. A read there that does not complete, or a receipt the node does not hold for a log it
  // listed there, holds the search below at the blocks read. The position marks the read below begun, at the block
  // after the position at issue where it has read nothing there yet (`EvmCursor.below`), so that a read there that
  // fails again at the `below` the position given carries ends the search where the call began: the read below has its
  // own position, and the search after the position moving on with the head does not move it (read-status rule 19).
  let below = query.search?.below;
  let belowStop: UnreadableReason | undefined;
  // Whether this call reads below the position at issue. Only then does its `below` above block 0 leave range a call
  // reads on (read-status rule 19): a `below` the search position given carries where the value reads unconsumed, or
  // where the reference states no position, is read by no call while that holds.
  const readsBelow =
    value !== undefined &&
    consumedLatest &&
    query.after !== undefined &&
    spec.consumers !== undefined &&
    reader.logs !== undefined &&
    toHead &&
    (walked === undefined || (walked.whole && walkUnread === undefined)) &&
    unread === undefined &&
    !seen.some((s) => s.consumed) &&
    (below === undefined || below > 0n);
  if (readsBelow) {
    const consumers = spec.consumers(ref, values);
    let budget = MAX_SEARCH_PAGES - pages;
    below ??= query.after + 1n;
    while (budget > 0 && below > 0n && !seen.some((s) => s.consumed)) {
      const down = await searchDown(reader, consumers, below - 1n, {
        pages: budget,
        ...(span === undefined ? {} : { span }),
      });
      if ("unreadable" in down) {
        stops.push({ why: down.unreadable });
        belowStop = down.unreadable;
        break;
      }
      budget -= down.pages;
      span = down.span;
      const met = new Map<string, { hash: Hex; block: bigint }>();
      for (const e of down.entries) met.set(e.transactionHash.toLowerCase(), { hash: e.transactionHash, block: e.blockNumber });
      // The highest block of a transaction met below whose read did not complete, or whose receipt the node does not
      // hold, with its reason: the blocks from it up stay unread.
      let held: { block: bigint; why: UnreadableReason } | undefined;
      for (const [key, t] of met) {
        const c = await classified(key, t.hash);
        const why = "failed" in c ? c.failed : "missing" in c ? "history-gap" : undefined;
        if (why !== undefined && (held === undefined || t.block > held.block)) held = { block: t.block, why };
        else if ("seen" in c) seen.push(...c.seen.filter((s) => s.consumed));
      }
      if (held !== undefined) {
        // The blocks read below the position at issue are those above every one whose transaction was not read.
        below = held.block + 1n;
        stops.push({ why: held.why });
        belowStop = held.why;
        break;
      }
      if (down.low !== undefined) below = down.low;
      if (down.ended !== undefined) {
        stops.push({ why: down.ended });
        belowStop = down.ended;
      }
      if (down.ended !== undefined || down.pages === 0) break;
    }
  }
  // The read below ended at the `below` the position given carries: the next call would end there again.
  const belowEnded = belowStop !== undefined && query.search?.below !== undefined && below === query.search.below ? belowStop : undefined;

  if (spec.coverage === "none" && filters.length === 0) {
    // At coverage `none` a read with no search is the lookup of the transaction the reference names, read whole where
    // it is named.
    // A named transaction the endpoint holds shows the history it is in. The read holds no single-use value, so a named
    // transaction that is not the act answers no `instrument-live`: one that reverted `search-incomplete`, and one that
    // holds no transfer to the payee's account, or that the caller gave, `not-found`.
    whole = ref.transaction !== undefined;
    if (ref.transaction !== undefined && !lookupMissing) history = true;
  }
  // A search read to the latest head, with nothing it met unread, answers the block after the final head, so that the
  // next call reads on from there and reads again whatever lies above the final mark, which can still change; never
  // before the block it started from.
  if (searches && !aboveHead && at === undefined) at = resume;
  const maxSpan = BigInt(SEARCH_PAGE_BLOCKS);

  // On a pairing the walk serves, each transaction classed by its receipt read by its hash, which the walk did not meet,
  // held to what the call read of the chain, with or without the walk (`notMet`, the profile `eip155-block-walk` rule 8):
  // one that does not hold is set aside and decides nothing. One out of form at a block the walk read in the call also
  // holds the walk at that block (read-status rule 19), and one that does not hold to a block an earlier call's walk read
  // ends the search where the call began, a fault no call passes by moving the search on (`stale`).
  let stale: UnreadableReason | undefined;
  const aside: SeenEvm[] = [];
  const valueAt: ValueAt | undefined =
    value === undefined
      ? undefined
      : {
          final: { block: heads.final.number, consumed: value.consumed },
          ...(value.head === undefined || heads.latest === undefined ? {} : { latest: { block: heads.latest.number, consumed: value.head.consumed } }),
        };
  const judge = async (): Promise<void> => {
    if (spec.walks !== true) return;
    const off = await notMet(placed, seen, {
      start: from,
      ...(heads.latest === undefined ? {} : { latest: heads.latest.number }),
      ...(valueAt === undefined ? {} : { value: valueAt }),
      ...(walked === undefined ? {} : { walked }),
      ...(carriedProof === undefined ? {} : { carried: carriedProof }),
      ...(walker === undefined ? {} : { reader: walker }),
    });
    setAside(seen, off, aside);
    for (const o of off) {
      if (o.by === "walk") holdWalk(o.transaction, o.block, o.why);
      else if (o.by === "earlier") stale ??= o.why;
      else if (o.by === "held") {
      // Held to the root of a block an earlier call's walk read: classed again by that block's receipt and the signed
      // bytes held to the hash alone, as a transaction the walk met is; a read of it that fails ends the search where the
      // call began, the block lying below where this call's walk began.
        const hash = (seen.find((s) => s.transaction.toLowerCase() === o.transaction)?.transaction ?? o.met.receipt.transactionHash) as Hex;
        for (let i = seen.length - 1; i >= 0; i--) if (seen[i]!.transaction.toLowerCase() === o.transaction) seen.splice(i, 1);
        for (let i = undecoded.length - 1; i >= 0; i--) if (undecoded[i]!.transaction.toLowerCase() === o.transaction) undecoded.splice(i, 1);
        const c = await classified(o.transaction, hash, o.met);
        if ("failed" in c) stale ??= c.failed;
        else if ("missing" in c) stale ??= "history-gap";
        else if ("undecodable" in c) {
          if (!valueIsSearch) undecoded.push({ transaction: hash, block: c.undecodable });
        } else seen.push(...c.seen);
      }
    }
  };

  /** The facts of what was read: composed once, and again where the walk begins after the listing. */
  const compose = (): { facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } => {
    // Where the read finds more than one act asked about, under whatever single-use value, `decide` settles on one of
    // them by read-status rule 15's one order, which the read does not choose for: it marks the transaction the reference
    // names, as a settler names the one it sent (`referenced`), and keeps the transactions by position, the lowest first.
    for (let i = 0; i < seen.length; i++) {
      if (named !== undefined && seen[i]!.transaction.toLowerCase() === named) seen[i] = { ...seen[i]!, referenced: true };
    }
    seen.sort((a, b) => (a.position! < b.position! ? -1 : a.position! > b.position! ? 1 : 0));
    // A transaction shown to have consumed the value only within its block took nothing where another transaction of
    // that block is shown to have consumed it itself: the value admits one consumer.
    for (let i = 0; i < seen.length; i++) {
      const s = seen[i]!;
      if (s.consumed && s.takenIn === "block" && seen.some((o) => o.consumed && o.takenIn === undefined && o.position === s.position)) {
        seen[i] = { ...s, consumed: false };
      }
    }
    // The walk's position: where it stopped, or, where earlier, the block of a transaction it met that the read could
    // not read, or of an act above the final mark that this call's search met, the transaction the reference names
    // among them, which the next call must meet again, the walk reading no block twice but after a reorganisation: a
    // lookup by hash that missed it in this call can miss it in the next.
    let proof: EvmProof | undefined;
    if (walked !== undefined) {
      let holdAt = walkUnread;
      for (const s of seen) {
        const p = s.position!;
        if (metAt.has(s.transaction.toLowerCase()) && p > heads.final.number && (holdAt === undefined || p < holdAt)) holdAt = p;
      }
      proof = walked.at(holdAt);
    }
    // Each position the read answers carries the transaction that consumed the value where it lies below the position,
    // met by this call or an earlier one, since the next call's pages, or its walk, do not meet it again; the span the
    // endpoint last answered; how far below the position at issue the read has read; the walk's position; and each act
    // found above the final head (`carriedActs`). `decide` writes on it the items the search could not decode, those the
    // position given carries and those this call met (read-status rule 19).
    const consumer = !carries ? undefined : carriedUnread !== undefined && carried !== undefined ? { transaction: carried, position: -1n } : seen.find((s) => s.consumed);
    // Under the walk, a consumer below its `next` and at or below the final head too: one above it the next call meets
    // again, by its block, which the walk holds, or by the lookup of the transaction the reference names.
    const walkPassed = proof === undefined ? 0n : proof.next <= heads.final.number ? proof.next : heads.final.number + 1n;
    const passed = at === undefined || at < walkPassed ? walkPassed : at;
    const kept = spec.coverage === "full" && (spec.walks === true || spec.search === "value") ? carriedActs(seen, query.act, heads.final.number, acts, placed, (key) => actsUnread.has(key)) : { acts: [], lost: false };
    const cursor = (block: bigint): EvmCursor => ({
      block,
      ...(consumer !== undefined && consumer.position! < passed ? { found: consumer.transaction as Hex } : {}),
      ...(span !== undefined && span < maxSpan ? { span } : {}),
      ...(below === undefined ? {} : { below }),
      ...(proof === undefined ? {} : { proof }),
      ...(kept.acts.length === 0 ? {} : { acts: kept.acts }),
    });
    // Above the final head, the search position given, as given: the read made no search from it. A walk begun through a
    // reader that serves no log query leaves the pages where the call began.
    const position = aboveHead ? query.search : at !== undefined ? cursor(at) : walked !== undefined ? cursor(start) : undefined;
    // The walk, once begun, is the search: whole where it read every block to its end and every transaction it met was
    // read.
    const searchWhole = (walked === undefined ? whole : walked.whole && walkUnread === undefined) && stale === undefined;
    // A read that ended the search where the call began, the position answered not past the one given: the next call
    // would make the reads this one made and end where it did, so the answer is `unreadable` by that read's reason unless
    // what was read decides it (read-status rule 19). The read is the one at the position answered. A read of what the
    // position given carries that failed, the `found` transaction, one of its `acts` or the read below at its `below`,
    // ended the search where the call began, however far the search after the position moved on with the head; so did
    // one of the walk's, judged by its own position, however far the pages moved on. A walk that read on from `settled`
    // after a reorganisation read nothing that failed at the position it began from.
    const walkStop =
      walked === undefined || walked.restarted || proofMovedOn(proof, carriedProof)
        ? undefined
        : (stops.find((s) => s.walk === true && s.block === proof!.next)?.why ?? walked.failed ?? stops.find((s) => s.walk === true)?.why);
    const pageStops = stops.filter((s) => s.walk !== true);
    const pageStop = movedOn(position, began) ? undefined : (pageStops.find((s) => s.block === undefined || s.block === at) ?? pageStops[0])?.why;
    const stop = carriedUnread ?? stale ?? belowEnded ?? walkStop;
    // Whether the pages have range left that a call made at once reads: not where they read the most a call reads from
    // the block after the final head, which the next call reads again (read-status rule 13).
    const pagesLeft = searches && !whole && !(capped && at === start);
    // The search proves absence (read-status rule 25) where it is the block walk, read whole, every block from the
    // search's start to the walk's end read and its receipts held whole to its header; or where it is the value's two
    // reads of state (rule 26), read whole: the value unconsumed at the final mark and at the latest head; or read
    // consumed, the transaction that consumed it found and shown to have consumed it itself, never only within its block
    // (`SeenEvm.takenIn`), so that it is the one act the value admitted. A search through the logs is a listing, which
    // proves none.
    // Neither proves it while an act an earlier call found is lost (`carriedActs`).
    const taker = seen.find((s) => s.consumed);
    const proven =
      !kept.lost &&
      ((walked !== undefined && searchWhole && taker?.takenIn !== "block") ||
        (valueIsSearch && whole && (!consumedLatest || (taker !== undefined && taker.takenIn === undefined))));
    const items = undecoded.filter((u) => walked === undefined || u.listed !== true);
    const of = (ended: UnreadableReason | undefined): { facts: Facts<bigint, EvmMark, EvmCursor> & { seen: readonly SeenEvm[] } } => ({
      facts: {
        seen,
        ...(value === undefined ? {} : { value }),
        search: {
          whole: searchWhole,
          ...(position === undefined ? {} : { at: position }),
          ...(proven ? { proven } : {}),
          // A read that makes no search, its pairing searching for nothing, as ERC-7710's lookup, or its reader serving
          // no log query or no block, has no range a later call reads; and the read below the position at issue, made
          // in this call, begun and not yet down to the consumer or to block 0, has range of its own left, which the
          // next call reads on (read-status rules 13 and 19).
          ...(!searches && walked === undefined && !aboveHead
            ? { rangeLeft: false }
            : readsBelow && searchWhole && below !== undefined && below > 0n && !seen.some((s) => s.consumed)
              ? { rangeLeft: true }
              : walked !== undefined
                ? { rangeLeft: !searchWhole || pagesLeft }
                : capped && at === start
                  ? { rangeLeft: false }
                  : {}),
        },
        ...(items.length === 0
          ? {}
          : {
              undecoded: items
                .sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0))
                .map((u) => ({ transaction: u.transaction })),
            }),
        ...(ended === undefined ? {} : { ended }),
        history,
        // The head the answer's absence is proven to: the lower of the walk's end and the final head, every block at or
        // below which is the one the walk read; on a read of the value's state alone, the final head.
        through: spec.coverage === "none" ? reached : walked !== undefined && walked.end < heads.final.number ? walked.end : heads.final.number,
        ...(query.after === undefined
          ? { start: "none" as const }
          : aboveHead
            ? { start: "above-head" as const }
            : mismatch || walked?.mismatch === true
              ? { start: "mismatch" as const }
              : {}),
      },
    });
    // A page that ended the pages where the call began ends no `failed`, which rests on the walk, or on the value's two
    // reads, and not on them.
    if (stop !== undefined || pageStop === undefined) return of(stop);
    const answer = of(undefined);
    return walked !== undefined && decide(answer.facts, query, evmLedger(spec.coverage)).state === "failed" ? answer : of(pageStop);
  };

  await judge();
  const read = compose();
  // At coverage `none`, a transaction found is placed against the agreement the reference states.
  if (spec.agreed !== undefined) {
    if (!needsBound(read.facts)) return read;
    const agreed = await spec.agreed(ref, reader, heads.final.number);
    if ("unreadable" in agreed) return agreed;
    return "bound" in agreed ? { facts: { ...read.facts, bound: spelledAs(agreed.bound, read.facts.seen) } } : read;
  }
  // The walk begins in the first call that reads, at the final mark, that the instrument presented can land no more
  // (`dead`), whatever the pages read or failed to read, but where they found an act that decides the answer. It reads
  // from the search's start to the latest head of this call, its end from here on (`EvmProof.end`), within the calls one
  // call may make, and from then on is the search a `failed` rests on (`EvmCursor.proof`). A transaction it meets that
  // the pages did not is read and classified as theirs are.
  if (walker === undefined || walked !== undefined || !dead || carriedUnread !== undefined || aboveHead || behind) return read;
  const answer = decide(read.facts, query, evmLedger(spec.coverage));
  if (answer.state === "settled" || (answer.state === "pending" && answer.reason === "below-mark")) return read;
  walked = await walk(walker);
  // What the rule set aside before the walk is put back and held again once the walk has read (`setAside`).
  seen.push(...aside.splice(0));
  // The walk is the search for the blocks it read (the profile eip155-block-walk, rule 8): every transaction the listing
  // met in them is classified again by the walk's receipt where the walk met it, and its rows are dropped where the walk
  // did not, the listing's answer by hash, or its row of a transaction no block holds, set aside; one the walk met
  // wherever the listing placed it, likewise. A transaction the listing met above the blocks the walk read keeps its
  // row, classified as the listing's are.
  const over = walked;
  for (const [key, at] of [...metAt]) if (walkCovers(over, key, at)) forget(key);
  await classify(meet(walked.entries), true);
  await judge();
  return compose();
}

/**
 * A bound whose agreement's own transaction is named as the transactions a read met are (`Seen.transaction`), in the
 * caller's spelling, where one of them is that transaction.
 */
export function spelledAs(bound: Place<bigint>, seen: readonly { readonly transaction: string }[]): Place<bigint> {
  const own = seen.find((s) => same(s.transaction, bound.transaction))?.transaction;
  return own === undefined ? bound : { ...bound, transaction: own };
}

/** The final, `safe` and latest heads, each with its time where the reader reads blocks. */
export async function headsOf(reader: EvmReader): Promise<Heads | { unreadable: UnreadableReason }> {
  try {
    if (reader.block === undefined) {
      const final = await reader.blockNumber("finalized");
      let safe = final;
      try {
        safe = await reader.blockNumber("safe");
      } catch {
        // A network that serves no `safe` mark reads it as the final one.
      }
      if (typeof final !== "bigint" || typeof safe !== "bigint") return { unreadable: "unparseable" };
      return { final: { number: final }, safe: { number: safe < final ? final : safe } };
    }
    const final = await reader.block("finalized");
    if (!isBlock(final)) return { unreadable: "unparseable" };
    let safe = final;
    try {
      safe = await reader.block("safe");
    } catch {
      // As above.
    }
    const latest = await reader.block("latest");
    if (!isBlock(safe) || !isBlock(latest)) return { unreadable: "unparseable" };
    const s = safe.number < final.number ? final : safe;
    const l = latest.number < s.number ? s : latest;
    return { final, safe: s, latest: l };
  } catch (e) {
    return { unreadable: rejected(e) };
  }
}

function isBlock(b: unknown): b is { number: bigint; timestamp: bigint } {
  return isObject(b) && typeof b["number"] === "bigint" && typeof b["timestamp"] === "bigint" && b["number"] >= 0n;
}

/** Where a search starts and what it may spend: the span of its first page, and the most pages it reads. */
export interface SearchFrom {
  /**
   * The span the endpoint last answered, from an earlier call's position (`EvmCursor.span`): the first page asks twice it,
   * at most `SEARCH_PAGE_BLOCKS`, so that a span a refusal halved grows back across calls at one refused call each.
   * Absent, the first page asks `SEARCH_PAGE_BLOCKS`.
   */
  readonly span?: bigint;
  /** The most pages the search reads, at most `MAX_SEARCH_PAGES`; absent, `MAX_SEARCH_PAGES`. */
  readonly pages?: number;
}

/** What a search read: its entries, whether it read its range to the end, where it stopped, its pages and span. */
export interface Searched {
  readonly entries: EvmLogEntry[];
  /** True where every page of the range was read. */
  readonly whole: boolean;
  /** Where the range was not read to its end, the first block not read, from which the next call resumes. */
  readonly at?: bigint;
  /** The pages read, each answered in form. */
  readonly pages: number;
  /**
   * The span the endpoint has shown it answers: the span of the last page of that many blocks it answered, else the span
   * `start.span` carried, or less where it refused a page since; never a span no page tested.
   */
  readonly span: bigint;
}

/** The span a search's first page asks, from the span an earlier call's position carries. */
function firstSpan(span: bigint | undefined): bigint {
  const max = BigInt(SEARCH_PAGE_BLOCKS);
  if (span === undefined || span < 1n) return max;
  return span * 2n < max ? span * 2n : max;
}

/**
 * Whether a rejected page is a range the endpoint will not serve in time or in size: a `ReaderError` of kind `too-large`,
 * or of kind `timeout`, since a node answers a wide range of logs more slowly than a narrow one.
 */
function rangeRefused(e: unknown): boolean {
  return e instanceof ReaderError && (e.kind === "too-large" || e.kind === "timeout");
}

/**
 * The logs of `filters` from `from` to `to`, in pages of at most `SEARCH_PAGE_BLOCKS` blocks, starting at the span
 * `start.span` gives, halved where the endpoint refuses a page's range or times out on it; at most `start.pages`, else
 * `MAX_SEARCH_PAGES`, pages, after which the search answers where it stopped. Each page is kept as it is read: once a
 * page was read, a page the endpoint fails, answers out of the reader's form, or refuses at one block ends the search
 * at that page's first block, from which the next call reads it again (read-status rule 19). A failure of the first
 * page ends the search at `from`, and answers its reason (`unreadable`): a page out of form `unparseable`, a range
 * refused at one block `transport`, never absence.
 */
export async function search(
  reader: EvmReader,
  filters: readonly Filter[],
  from: bigint,
  to: bigint,
  start: SearchFrom = {},
): Promise<Searched | { unreadable: UnreadableReason }> {
  const entries: EvmLogEntry[] = [];
  const most = start.pages === undefined || start.pages > MAX_SEARCH_PAGES ? MAX_SEARCH_PAGES : start.pages;
  let pos = from;
  let span = firstSpan(start.span);
  // The span the endpoint has shown it answers: a page of a span the call asks counts only where it is that wide.
  let shown = start.span !== undefined && start.span >= 1n && start.span < span ? start.span : span;
  let pages = 0;
  while (pos <= to) {
    if (pages >= most) return { entries, whole: false, at: pos, pages, span: shown };
    const end = pos + span - 1n < to ? pos + span - 1n : to;
    const page: EvmLogEntry[] = [];
    let fault: UnreadableReason | undefined;
    try {
      for (const f of filters) {
        const got = await reader.logs!({ ...(f.address === undefined ? {} : { address: f.address }), topics: f.topics, fromBlock: pos, toBlock: end });
        if (!Array.isArray(got) || !got.every(isEntry)) {
          fault = "unparseable";
          break;
        }
        page.push(...got);
      }
    } catch (e) {
      if (rangeRefused(e) && end > pos) {
        span = (end - pos + 1n) / 2n;
        if (span < shown) shown = span;
        continue;
      }
      fault = rangeRefused(e) ? "transport" : rejected(e);
    }
    // The pages read stand: the next call resumes at the page that failed.
    if (fault !== undefined) return pages > 0 ? { entries, whole: false, at: pos, pages, span: shown } : { unreadable: fault };
    entries.push(...page);
    pages++;
    if (end - pos + 1n === span) shown = span;
    pos = end + 1n;
  }
  return { entries, whole: true, pages, span: shown };
}

/** What a search read downward: its entries, the lowest block it read, its pages and span. */
export interface SearchedDown {
  readonly entries: EvmLogEntry[];
  /** The lowest block read, every block from it to the search's top having been read; absent where no page was read. */
  readonly low?: bigint;
  /** The pages read, each answered in form. */
  readonly pages: number;
  /** The span the endpoint has shown it answers, as `Searched.span` states it. */
  readonly span: bigint;
  /** Where a page failed after a page before it was read, the reason it failed; the blocks read stand. */
  readonly ended?: UnreadableReason;
}

/**
 * The logs of `filters` read downward from `hi` to block 0, in pages that each end one block below the last one read,
 * asked and halved as `search` asks and halves them, so that a log in a recent block is met without reading the
 * network's history up from its first block. The search stops after the first page that lists an entry, after
 * `start.pages`, else `MAX_SEARCH_PAGES`, pages, or at block 0. Once a page was read, a page that fails, answers out of
 * the reader's form, or is refused at one block ends it, the blocks read standing (read-status rule 19); a failure of
 * the first page ends it at `hi`, and answers its reason (`unreadable`), as in `search`.
 */
export async function searchDown(
  reader: EvmReader,
  filters: readonly Filter[],
  hi: bigint,
  start: SearchFrom = {},
): Promise<SearchedDown | { unreadable: UnreadableReason }> {
  const entries: EvmLogEntry[] = [];
  const most = start.pages === undefined || start.pages > MAX_SEARCH_PAGES ? MAX_SEARCH_PAGES : start.pages;
  let top = hi;
  let span = firstSpan(start.span);
  let shown = start.span !== undefined && start.span >= 1n && start.span < span ? start.span : span;
  let pages = 0;
  const done = (ended?: UnreadableReason): SearchedDown => ({
    entries,
    ...(pages === 0 ? {} : { low: top + 1n }),
    pages,
    span: shown,
    ...(ended === undefined ? {} : { ended }),
  });
  while (top >= 0n && pages < most && entries.length === 0) {
    const bottom = top - span + 1n > 0n ? top - span + 1n : 0n;
    const page: EvmLogEntry[] = [];
    let fault: UnreadableReason | undefined;
    try {
      for (const f of filters) {
        const got = await reader.logs!({ ...(f.address === undefined ? {} : { address: f.address }), topics: f.topics, fromBlock: bottom, toBlock: top });
        if (!Array.isArray(got) || !got.every(isEntry)) {
          fault = "unparseable";
          break;
        }
        page.push(...got);
      }
    } catch (e) {
      if (rangeRefused(e) && top > bottom) {
        span = (top - bottom + 1n) / 2n;
        if (span < shown) shown = span;
        continue;
      }
      fault = rangeRefused(e) ? "transport" : rejected(e);
    }
    if (fault !== undefined) return pages > 0 ? done(fault) : { unreadable: fault };
    entries.push(...page);
    pages++;
    if (top - bottom + 1n === span) shown = span;
    top = bottom - 1n;
  }
  return done();
}

function isEntry(e: unknown): e is EvmLogEntry {
  return (
    isLog(e) &&
    normalHash((e as EvmLogEntry).transactionHash) !== null &&
    typeof (e as EvmLogEntry).blockNumber === "bigint"
  );
}

// ── Helpers the pairings' reads share.

/** The address in a topic or word, lowercase, or undefined. */
export function topicAddress(t: unknown): Hex | undefined {
  const b = bytesOf(t);
  return b === undefined || b.length !== 32 ? undefined : addressOfWord(b);
}

/** Two addresses or words, equal by bytes whatever their case. */
export function same(a: unknown, b: unknown): boolean {
  return typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
}

/** The party a signer is against the reference's payer and the option's payee. */
export function partyOf(signer: string | undefined, payer: string, payee: string): "payer" | "payee" | "other" {
  if (signer === undefined) return "other";
  if (same(signer, payee)) return "payee";
  return same(signer, payer) ? "payer" : "other";
}

/** An address as a log topic: a 32-byte word. */
export function addressTopic(a: Hex): Hex {
  return hexOf(addressWord(a));
}

/** A `Transfer` log's parts: the token, `from`, `to`, `value`, and the log's position among the receipt's logs. */
export interface TransferAt {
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

/** The ERC-20 `Transfer` logs of a receipt, each with its position: an asset contract's own, never the system emitter's. */
export function transfersIn(logs: readonly EvmLog[]): TransferAt[] {
  const out: TransferAt[] = [];
  logs.forEach((l, i) => {
    if (l.topics.length !== 3 || !same(l.topics[0], TRANSFER_TOPIC) || !isHexAddress(l.address)) return;
    if (same(l.address, SYSTEM_TRANSFER_EMITTER)) return;
    const from = topicAddress(l.topics[1]);
    const to = topicAddress(l.topics[2]);
    const data = bytesOf(l.data);
    const w = data === undefined || data.length !== 32 ? undefined : wordAt(data, 0);
    if (from === undefined || to === undefined || w === undefined) return;
    out.push({ token: l.address.toLowerCase() as Hex, from, to, value: uintOf(w), log: i });
  });
  return out;
}

/** What a transfer moved, as an answer names it: by its transaction and its log's position among the receipt's logs. */
export function movedOf(t: TransferAt, transaction: Hex, to?: Hex): Moved {
  return { asset: t.token, amount: t.value.toString(), to: to ?? t.to, transaction, place: t.log };
}

/** Whether `input` holds the 32-byte `word` at any byte offset. */
export function inputCarries(input: Uint8Array, word: Hex): boolean {
  const w = bytesOf(word);
  if (w === undefined || w.length !== 32) return false;
  next: for (let i = 0; i + 32 <= input.length; i++) {
    for (let j = 0; j < 32; j++) if (input[i + j] !== w[j]) continue next;
    return true;
  }
  return false;
}

/** A selector's call found at any byte offset of `input`: its offset and its argument words from there. */
export function callsIn(input: Uint8Array, selectors: readonly Hex[]): { at: number; selector: Hex; args: Uint8Array }[] {
  const sel = selectors.map((s) => bytesOf(s)!);
  const out: { at: number; selector: Hex; args: Uint8Array }[] = [];
  for (let at = 0; at + 4 <= input.length; at++) {
    const i = sel.findIndex((s) => s.every((b, j) => input[at + j] === b));
    if (i >= 0) out.push({ at, selector: selectors[i]!, args: input.subarray(at + 4) });
  }
  return out;
}

/**
 * `authorizationState(authorizer, nonce)` on `token` (EIP-3009), or bit `nonce & 0xff` of `nonceBitmap(authorizer,
 * nonce >> 8)` on Permit2, in the state after `block`: whether the nonce is used. A call the reader rejects is unreadable
 * by its error; an answer that is not one word, or for EIP-3009 one holding neither 0 nor 1, `unparseable`.
 */
export async function nonceUsed(
  scheme: "eip3009" | "permit2",
  at: Hex,
  authorizer: Hex,
  nonce: Hex,
  block: bigint,
  reader: EvmReader,
): Promise<boolean | { unreadable: UnreadableReason }> {
  const n = BigInt(nonce);
  const data =
    scheme === "eip3009"
      ? hexOf(concat([bytesOf(AUTHORIZATION_STATE_SELECTOR)!, addressWord(authorizer), uintWord(n)]))
      : hexOf(concat([bytesOf(NONCE_BITMAP_SELECTOR)!, addressWord(authorizer), uintWord(n >> 8n)]));
  let answer: unknown;
  try {
    answer = await reader.call(scheme === "eip3009" ? at : PERMIT2, data, block);
  } catch (e) {
    return { unreadable: rejected(e) };
  }
  const word = bytesOf(answer, 32);
  if (word === undefined || word.length !== 32) return { unreadable: "unparseable" };
  const v = uintOf(word);
  if (scheme === "eip3009") return v <= 1n ? v === 1n : { unreadable: "unparseable" };
  return ((v >> (n & 0xffn)) & 1n) === 1n;
}

/** A uint256 member as a decimal string, or undefined. */
export function decimal(v: unknown): string | undefined {
  const n = uint256Of(v);
  return n === undefined ? undefined : n.toString();
}

export { AUTHORIZATION_USED_TOPIC, TRANSFER_TOPIC };
