/**
 * The Solana read, as the profile `read-status` answers it: `status` of the pairings whose act is a transfer
 * (`x402/exact/solana`, `mpp/charge/solana`, `mpp/charge/usdc/solana`) and of those whose act is a payment channel's
 * opening (`x402/upto/solana`, `x402/batch-settlement/solana`), the search for H by the buyer's own account, the read of
 * the signed message's life, the reference's keys, and `recover`. Every fact `status` gives `decide` is read from the
 * landed transactions against the reference and the option's payee; none is a constant.
 */
import { fromLcpString, toLcpString, type AtrHash } from "../core.js";
import type { Hex } from "../evm.js";
import { isObject } from "../fields.js";
import { echoesOption, positionOf as challengePosition, type MppChallenge } from "../mpp-challenge.js";
import { isRefusal, refusal, type Refusal } from "../refusal.js";
import { mppPayee, x402Payee } from "./payee.js";
import { isAgreedAt, UNSHOWN, type AgreedAt } from "./agreed.js";
import { bigintAtIssue, type AtIssue, type IssuePosition } from "./position.js";
import { positionOf as optionPosition } from "./x402.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { hexOf } from "../rail-bytes.js";
import type { PaymentRequirements } from "../x402.js";
import {
  decode,
  decodeSvmTx,
  durableNonce,
  isKey,
  isSignature,
  isSolanaNetwork,
  keyString,
  memoData,
  PAYMENT_CHANNELS,
  staticNonce,
  svmCarrier,
  svmDigest,
  SYSTEM,
  TOKEN,
  TOKEN_2022,
  type SolanaNetwork,
  type SvmNonce,
  type SvmTx,
} from "./svm.js";
import {
  decide,
  fromReference,
  type CarriesUndecoded,
  type Facts,
  type Place,
  type Ledger,
  type Moved,
  type RecoverInput,
  type Seen,
  type StatusAnswer,
  type StatusQuery,
  type Undecoded,
  type UnreadableReason,
} from "./read.js";

/**
 * The one Solana mark: `finalized`, a block at maximum lockout, the default and the final mark. A seller names it
 * alone, and a caller asks for it alone.
 */
export type SvmMark = "finalized";

/**
 * A commitment an RPC call names: `finalized`, the mark, or `confirmed`, a block a supermajority of the cluster voted
 * on, which is the latest head the search for H and the lookups read on to before a `failed`, and no mark.
 */
export type SvmCommitment = "confirmed" | "finalized";

/**
 * Where the read met a transaction or read the value: at the mark, or only above the final head, at the latest head
 * (`head`), which is no mark: a transaction met there answers `pending`, `below-mark`, naming no finality.
 */
type Reached = SvmMark | "head";

const REACHED: readonly Reached[] = ["head", "finalized"];

/** One instruction of `meta.innerInstructions`: the top-level instruction it ran under (`index`), and its own fields. */
export interface SvmInner {
  /** The index, among the message's top-level instructions, of the instruction it ran under. */
  index: number;
  /** Indexes the static keys, then `loaded.writable`, then `loaded.readonly`, as a top-level instruction does. */
  program: number;
  accounts: readonly number[];
  data: Uint8Array;
}

/** One entry of `meta.preTokenBalances` or `meta.postTokenBalances`. */
export interface SvmTokenBalance {
  /** `accountIndex`: the token account, indexing the keys as an instruction does. */
  account: number;
  mint: string;
  /**
   * The token account's owner, which the read requires: a landed transaction whose balances name no owner cannot show
   * whose account a transfer reached, so the search names it as an item it could not decode, never another account.
   */
  owner?: string;
}

/**
 * A landed transaction as `getTransaction` returns it with encoding `base64` and `maxSupportedTransactionVersion` 1,
 * the highest message version this package decodes, or as `getBlock` returns each of a block's transactions.
 */
export interface SvmLanded {
  wire: Uint8Array;
  /**
   * `meta.err`: null where the transaction succeeded. Undefined only in a block's transaction the node answered with no
   * `meta`, whose result and balances the read cannot read.
   */
  err: unknown | null;
  /** The slot of the block that holds it, as `getTransaction` gives it; absent where the endpoint gives none. */
  slot?: bigint;
  loaded: { writable: readonly Uint8Array[]; readonly: readonly Uint8Array[] };
  /** `meta.innerInstructions`, in the node's order, each with the top-level instruction it ran under. */
  inner: readonly SvmInner[];
  /** `meta.preTokenBalances`; absent read as none. */
  pre?: readonly SvmTokenBalance[];
  /** `meta.postTokenBalances`; absent read as none. */
  post?: readonly SvmTokenBalance[];
}

/** One entry of `getSignaturesForAddress`. */
export interface SvmSignature {
  signature: string;
  slot: bigint;
  /** The RPC's rendering of the transaction's memos (`[len] text`, joined by `; `), or null when it has none. */
  memo: string | null;
}

/** One block of the chain, as `getBlock` answers it. */
export interface SvmBlock {
  /** The slot asked. */
  slot: bigint;
  /** `parentSlot`: the slot of the block before it on its chain; the slots between them are skipped on that chain. */
  parent: bigint;
  /** `previousBlockhash`: the blockhash of the block at `parent`. */
  previousBlockhash: string;
  /** `blockhash`: the hash of the block's last entry. */
  blockhash: string;
  /**
   * Every transaction of the block, in the block's order, each as `SvmLanded` gives one, `slot` the block's: a
   * transaction the node answered with no `meta` has `err` undefined.
   */
  transactions: readonly SvmLanded[];
}

/**
 * Bounded, read-only calls against one network's endpoint. Every failure rejects, for example with `ReaderError` from
 * `@integraledger/lcp/evm`, and no function in this package reads a rejection as finding nothing: a call rejected
 * before the search, or one that ends the search at the handle the call began from, is `unreadable`, `transport`
 * (`too-large` or `unparseable` for a `ReaderError` of kind `too-large` or `malformed`), unless what was read decides;
 * one that ends it after the search moved on holds the search where it is made again (read-status rule 19).
 */
export interface SvmReader {
  readonly network: SolanaNetwork;
  /**
   * `getTransaction` at that commitment, with encoding `base64` and `maxSupportedTransactionVersion: 1`, or `notFound`
   * where the node answers null. A reader must ask with 1: a node asked with 0 answers a version-1 transaction with an
   * error (-32015). No read takes a lookup that finds nothing as absence, so the answer names no slot.
   */
  transaction(signature: string, commitment: SvmCommitment): Promise<SvmLanded | { notFound: true }>;
  /**
   * `getSignaturesForAddress` at that commitment, newest first, `before` as the RPC takes it (exclusive), and
   * `minContextSlot`, "the minimum slot that the request can be evaluated at", so a node that has not reached it fails
   * the call. A node that does not hold the `before` signature fails the call from Agave 4.0.0 and answers an empty list
   * before it, and a node without long-term storage lists nothing below its first available block; the read takes none
   * of these as the end of the listing. A node that has reached `minContextSlot` can still list less than the ledger
   * holds, and says nothing of it: it lists from the address index its transaction-status service writes behind replay,
   * through Agave 4.4 to the confirmed bank's slot with no check that the index holds each slot it lists, a slot
   * `getBlock` answers `BlockStatusNotAvailableYet` (`rpc/src/rpc.rs`, `get_signatures_for_address`); it lists across
   * slots its ledger lacks, as a ledger that jumped to a newer snapshot lacks them, which `getBlock` answers -32007,
   * "missing due to ledger jump to recent snapshot"; and an endpoint with long-term storage lists below the node's own
   * ledger from that storage, which its upload fills behind the node. So no listing proves absence (read-status rule 25).
   */
  signatures(
    address: string,
    page: { before?: string; limit: 1000; commitment: SvmCommitment; minContextSlot?: bigint },
  ): Promise<readonly SvmSignature[]>;
  /** `getSlot` at that commitment. */
  slot(commitment: SvmCommitment): Promise<bigint>;
  /**
   * `getBlock(slot, { commitment: "finalized", transactionDetails: "full", encoding: "base64", rewards: false,
   * maxSupportedTransactionVersion: 255 })`: the block, its transactions in the form `SvmLanded` gives, or `{ noBlock:
   * true }` where the node answers that it holds no block at the slot: the errors -32001 (cleaned up), -32004 (not
   * available), -32007 (skipped, or missing after a ledger jump), -32009 (skipped, or missing in long-term storage) and
   * -32014 (its status not yet available), and a `null` result. Any other failure rejects, an RPC that does not serve the
   * method, as Firedancer's answers HTTP 501, among them. A reader asks with 255: a node asked with a lower version
   * refuses a whole block that holds a later one (-32015), while asked with 255 it answers that transaction, which the
   * read names as one it could not decode, and reads on. With `details` `none`, which the read asks for a block it takes
   * the blockhash of alone, it asks with `transactionDetails: "none"`, and gives `transactions` as none. The read never
   * takes `noBlock` as a skipped slot: it asks only for a slot a block it read names as its parent, one `getSlot` named
   * at `finalized`, the search's fixed end (`SvmCursor.end`), once the slot `getSlot` names at `finalized` is past it,
   * or, at coverage `none`, that of the agreement the reference states, which `noBlock` leaves unshown. A fixed end that
   * holds no block is a bound the walk reads past, and no block missing.
   */
  block(slot: bigint, details?: "none"): Promise<SvmBlock | { noBlock: true }>;
  /** `getFirstAvailableBlock`: the lowest slot whose block the node still holds. */
  firstAvailableBlock(): Promise<bigint>;
  /**
   * `getAccountInfo` at that commitment with encoding `base64`: the response's context slot, and the account's owner and
   * data, or null when no account exists at that address.
   */
  account(address: string, commitment: SvmCommitment): Promise<{ slot: bigint; value: { owner: string; data: Uint8Array } | null }>;
}

/**
 * The read keys of a presented payment, which `reference` returns: the network; the transaction id once the message is
 * signed in its first slot; the digest of the message the payer signed, the payment presented compared whole, absent
 * where the payment was presented as a transaction alone; the buyer's account, which the search pages and whose
 * signature is the act's; H as the presented payment carries it, which the search looks for; the option's payee, the
 * key of the read's two party tests; the fee payer; what bounds the message's life: its recent blockhash, or the
 * durable nonce it uses; and the position at issue the option states, where it states one.
 */
export interface SvmRef {
  network: SolanaNetwork;
  transaction?: string;
  digest?: Hex;
  payer: string;
  h: AtrHash;
  payee: string;
  feePayer?: string;
  /** The recent blockhash; absent for a durable-nonce message and for a transaction alone. */
  blockhash?: string;
  /** Present exactly when the message uses a durable nonce. */
  nonce?: SvmNonce;
  /**
   * The position at issue (read-status rule 4): the slot, `number`, and that slot's blockhash in base58, `hash`, as the
   * option the payment answers states them as issued, in an x402 option's `extra.legalContextPosition` or an MPP
   * challenge's `opaque.legalContextPosition`. `reference` takes it from the option it is given, the seller's, and
   * never from the payment's `accepted` or echoed challenge; absent where the option states none. The read starts from
   * `number`, its search listing down to it and its walk reading from the first block above it, and reads with no
   * position where the reference has none (read-status rule 18). The walk, the one search of the read's that proves
   * absence, holds it to the chain: the first block above it names its parent's slot and blockhash, which must be
   * `number` and `hash`, and where either is not the read answers `unreadable`, `position-mismatch`, unless an act asked
   * about is found (read-status rule 19). Both are bound into the search position the walk carries (`SvmCursor.for`).
   */
  readonly position?: AtIssue<bigint>;
  /**
   * On `mpp/session/solana/stock`, the agreement the opening must come after, as the challenge the payment answers
   * states it, the seller's, in `opaque.legalContextAgreement`: its transaction's signature, or the finalized slot it
   * settled by and that slot's blockhash. Without one, `status` answers an opening found `pending`,
   * `agreement-unshown`; no other read takes it.
   */
  readonly agreement?: AgreedAt<bigint>;
}

/**
 * The search's handle, which a `pending` answer returns and the next call takes: `before`, the signature the next pass
 * asks its first page below, in the range the buyer's account has left to read, the first signature below it being one
 * an earlier pass listed, which that page lists again to show that the node holds `before`; `to`, where that range
 * ends above the position at issue: a signature an earlier pass listed, below which every range down to the position
 * was read, the range ending where its listing lists it; `head`, the newest signature an earlier pass read, so the
 * next pass, once it has read the range below `before`, reads from the head down until it lists that signature; `met`,
 * the signatures of the transactions carrying H an earlier pass met that the answer rests on, each a transaction that
 * consumed the value or one the payer signed, other than those the caller gave and the transaction the reference
 * names, which the next pass looks up by signature, since the ranges it resumes no longer list them, and the
 * transactions the walk met that the answer rests on; `above`, those of them, and the candidates a listing named that
 * no lookup found, met only above the final head, where a block can still be dropped, which the next pass looks up as
 * well; `undecoded`, the items the search could not decode, by their signatures, which `decide` writes (read-status
 * rule 19): the search reads on past each, and the next call names it again; and the walk of the chain's blocks
 * (`began`, `reached`, `anchor`, `top`, `base`, `end`, `walk`). Of the listing, only `before` moves the search on
 * (read-status rule 19): a pass moves it where the handle it answers resumes below a signature that pass listed other
 * than the `before` the handle given resumes below (a handle with no `head` resumes below none, its pass reading from
 * the head), or where it read to its end the range below that `before`, or from a handle with no `head` the whole
 * listing; `to`, `head`, `met`, `above` and `undecoded` move it nowhere. Of the walk, each block it reads moves the
 * search on.
 *
 * Every handle is bound to the payment it was made for: `for`, the search's keys, the position at issue the reference
 * states among them; and `check`, over every member but `undecoded`. The read refuses, `unreadable`, `unparseable`, a
 * handle given with any member whose `for` is not the reference's or whose `check` is not its own; one that carries any
 * member of the walk where the reference states no position or holds a durable nonce, under which the read makes no
 * walk; and one whose anchor does not lie above the reference's position with that position its parent, or whose `top`
 * lies below its anchor.
 * So a handle made for another payment, under another stated position, or edited in one member, never moves the walk.
 * The handle is the read's own state, and the check is no secret: one a writer edits and checks again is read as given,
 * and can turn absence into a wrong `failed`.
 */
export interface SvmCursor extends CarriesUndecoded {
  readonly before?: string;
  readonly to?: string;
  readonly head?: string;
  readonly met?: readonly string[];
  /**
   * The transactions that carry H an earlier pass met only above the final head, at `confirmed`, that the answer rests
   * on, and the candidates its listing named that neither lookup found, each by its signature and the slot it was met
   * at, a decimal string. The block that held one can still be dropped, so a lookup that finds it nowhere stops nothing:
   * it is carried until the walk, whose blocks are final, has read past its slot, and either met it there or shown it
   * dropped.
   */
  readonly above?: readonly { readonly signature: string; readonly slot: string }[];
  /**
   * The latest head the search's first call read, the slot `getSlot` named at `confirmed`, as a decimal string, on a
   * handle whose read can walk.
   */
  readonly began?: string;
  /**
   * The highest slot any call of the search has read as the chain's head, at either commitment, or met an act, a
   * candidate no lookup found or the message's landing at, as a decimal string, on a handle whose read can walk. A
   * later call, whichever node answers it, reads to it before it states any absence, and fixes no end below it.
   */
  readonly reached?: string;
  /**
   * The payment the handle is for: `0x` and the SHA-256, as lowercase hex, of the reference's search keys written as
   * canonical JSON: `network`, `payer`, `h`, and where the reference holds them `digest`, `transaction`, `blockhash`,
   * `nonce` (`account`, `value`) and `position`, the position at issue (`number` as a decimal string, `hash`), `h` and
   * `digest` in lowercase.
   */
  readonly for?: string;
  /**
   * The first block above the position at issue: its slot, its blockhash, and `parent`, its parent's slot, the position's
   * own, each slot as a decimal string: the block the walk's range begins at, once the first descent reads it and holds
   * the position to the parent it names, that parent's slot and blockhash the position's `number` and `hash`.
   */
  readonly anchor?: { readonly slot: string; readonly blockhash: string; readonly parent: string };
  /**
   * `0x` and the SHA-256, as lowercase hex, of the handle written as canonical JSON (members in name order, a member
   * absent where undefined), every member but `check` and `undecoded`, which `decide` writes after the read.
   */
  readonly check?: string;
  /**
   * The walk's top: the highest block of the range the walk has read whole, every block linked to its child by the
   * parent's slot and blockhash the child names, from the first block above the position at issue; the slot as a
   * decimal string.
   */
  readonly top?: { readonly slot: string; readonly blockhash: string };
  /**
   * For a message whose lifetime is a recent blockhash: the block whose blockhash it is, where the walk has met it (the
   * slot as a decimal string), and how many blocks above it the walk has read, linked, counted up to 151, the blocks in
   * which the message can land.
   */
  readonly base?: { readonly slot: string; readonly above: number };
  /**
   * The search's fixed end, a slot as a decimal string, once the read has shown that the message presented can no longer
   * land: that the walk has read the 151 blocks after its blockhash's own and it is in none, or that it landed, at
   * `finalized`, in a transaction that is not the act asked about. It is the highest slot the search has reached
   * (`reached`) by the call that first showed it, that call's latest head and that transaction's slot among them; an act
   * a later call meets above the final head, or a candidate no lookup finds, past it raises it to its slot, and nothing
   * else does. It is a bound, and need hold no block. The walk reads to it, in that call and the calls after, and no
   * further, and a `failed` answer states it as `through`; until it is fixed the walk follows the head.
   */
  readonly end?: string;
  /**
   * The walk's pass in progress: `until`, the slot `getSlot` named at `confirmed` when the pass began, the pass being
   * read whole once `top` is at or past it, or once the search's end is fixed, at or past `end`; and the descent in
   * progress, from `from`, the block at `finalized` it began at: `next`, the block it reads next, by the slot and
   * blockhash its child named (no blockhash for `from` itself), and `read`, the blocks it has read; and, on the first
   * descent, below the first block above the position, `below`, how many of that block's ancestors it has read looking
   * for the blockhash's own block.
   */
  readonly walk?: {
    readonly until: string;
    readonly from?: { readonly slot: string; readonly blockhash: string };
    readonly next?: { readonly slot: string; readonly blockhash?: string };
    readonly read?: number;
    readonly below?: number;
  };
}

/** What a Solana status read takes with the reference and the reader. */
export type SvmQuery = StatusQuery<SvmRef, bigint, SvmMark, SvmCursor>;

/**
 * The place of the instruction a transfer was read from, in this family's spelling: its index among the message's
 * top-level instructions, a number; for an inner instruction, the index of the top-level instruction it ran under and
 * its place among that one's inner instructions as `meta.innerInstructions` gives them, the string `"<index>.<place>"`.
 */
function placeOf(instruction: number, inner?: number): number | string {
  return inner === undefined ? instruction : `${instruction}.${inner}`;
}

/**
 * A Solana settlement read, as the profile `read-status` answers it, the position a slot and the one mark `finalized`.
 * A `settled` answer states `presented`: `yes` where the landed message is the one the reference holds, by its digest,
 * or, for a payment presented as a transaction alone, where the act is that transaction; `no` otherwise; never
 * `unshown`, since the read decodes every message it settles on. A `pending` or `failed` answer that names a
 * transaction met only above the final head names no finality.
 */
export type SvmStatus = StatusAnswer<bigint, SvmMark, SvmCursor>;

/** A channel opening's read: the answer `svmStatus` gives. */
export type ChannelStatus = SvmStatus;

/**
 * The most candidates one pass of the search reads: lcp's own bound, since each candidate costs up to two
 * `getTransaction` calls, so one pass makes at most 100 lookups beside its 10 pages. A pass that meets more is not read
 * whole, and the next call resumes it.
 */
export const SVM_MAX_CANDIDATES = 50;
/**
 * The pages of one pass, each of 1,000 signatures, a page after a range's first listing again the last signature the
 * page before it listed.
 */
const MAX_PAGES = 10;
const PAGE = 1000;
/**
 * The blocks after its blockhash's own block in which a message can land, the chain's own rule: a bank executes with
 * `max_age` `MAX_PROCESSING_AGE`, 150 (solana-clock 4.0.0 `lib.rs`), against a queue whose last hash, while block *h*
 * runs, is its parent's, so a message whose blockhash is block *b*'s is valid in block *h* exactly where (*h* − 1) −
 * *b* ≤ 150: the 151 blocks *b* + 1 to *b* + 151 ("check if the lifetime specifier is one of the last 151 blockhashes",
 * agave v4.5.0 `runtime/src/bank/check_transactions.rs`). A skipped slot adds no block. `lastValidBlockHeight` from a
 * frozen bank is *b* + 150, one block short, and the read never takes it.
 */
const WINDOW = 151;
/**
 * The most reader calls the walk of the chain's blocks makes in one call, `getSlot` and `getBlock` together: lcp's own
 * pace, which holds the walk and never fails it. A call that meets it answers `pending`, `search-incomplete`, with the
 * walk's position, from which the next call reads on.
 */
export const SVM_WALK_CALLS = 32;
const NONCE_ACCOUNT_BYTES = 80;
const SLOT = /^(0|[1-9][0-9]{0,19})$/;

/** The read's ledger at a coverage: the one mark, `finalized`, above the latest head, and slots in order. */
function ledgerAt(coverage: "full" | "none"): Ledger<bigint, Reached> {
  return {
    coverage,
    final: "finalized",
    markOrder: (a, b) => REACHED.indexOf(a) - REACHED.indexOf(b),
    positionOrder: (a, b) => (a < b ? -1 : a > b ? 1 : 0),
  };
}

type Unread = { unreadable: UnreadableReason };

function isUnread(v: unknown): v is Unread {
  return typeof v === "object" && v !== null && "unreadable" in v;
}

/**
 * The reason a rejected read gives: a `ReaderError` of kind `too-large` is `too-large`, one of kind `malformed`
 * `unparseable`, and any other rejection, a timeout among them, `transport`.
 */
function rejectedAs(e: unknown): UnreadableReason {
  if (typeof e !== "object" || e === null || (e as { name?: unknown }).name !== "ReaderError") return "transport";
  const kind = (e as { kind?: unknown }).kind;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

async function call<T>(f: () => Promise<T>): Promise<T | Unread> {
  try {
    return await f();
  } catch (e) {
    return { unreadable: rejectedAs(e) };
  }
}

// ── the landed transaction ──────────────────────────────────────────────────────────────────────────────────────

function isBalances(v: unknown): boolean {
  return (
    v === undefined ||
    (Array.isArray(v) &&
      v.every(
        (b) =>
          isObject(b) &&
          Number.isInteger(b["account"]) &&
          typeof b["mint"] === "string" &&
          (b["owner"] === undefined || typeof b["owner"] === "string"),
      ))
  );
}

/** Whether every token balance of a landed transaction names the token account's owner, which the read requires. */
function ownersNamed(landed: SvmLanded): boolean {
  return [...(landed.pre ?? []), ...(landed.post ?? [])].every((b) => b.owner !== undefined);
}

function isLanded(v: unknown): v is SvmLanded {
  if (!isObject(v)) return false;
  const l = v as unknown as SvmLanded;
  return (
    l.wire instanceof Uint8Array &&
    "err" in l &&
    (l.slot === undefined || typeof l.slot === "bigint") &&
    isObject(l.loaded) &&
    Array.isArray(l.loaded.writable) &&
    Array.isArray(l.loaded.readonly) &&
    Array.isArray(l.inner) &&
    l.inner.every(
      (x) =>
        Number.isInteger(x?.index) &&
        Number.isInteger(x.program) &&
        Array.isArray(x.accounts) &&
        x.accounts.every((a: unknown) => Number.isInteger(a)) &&
        x.data instanceof Uint8Array,
    ) &&
    isBalances(l.pre) &&
    isBalances(l.post)
  );
}

/** A landed transaction decoded: the transaction, every key its instructions may index, and its signers. */
interface Opened {
  tx: SvmTx;
  keys: readonly string[];
  signers: readonly string[];
}

/**
 * A landed transaction's wire, decoded, with every key its instructions may index, in the runtime's order: the static
 * keys, then the addresses its lookup tables loaded, writable, then read-only (`meta.loadedAddresses`). Null when the
 * wire does not decode, when `loaded` does not hold 32-byte keys in exactly the numbers the message's lookups name, or
 * when a loaded key repeats a static or another loaded key, which the runtime refuses (`AccountLoadedTwice`).
 */
export function decodeLanded(landed: SvmLanded): Opened | null {
  const d = decode(landed.wire);
  if (isRefusal(d)) return null;
  const { writable, readonly } = landed.loaded;
  const isKeyList = (list: readonly unknown[], n: number) =>
    list.length === n && list.every((k) => k instanceof Uint8Array && k.length === 32);
  if (!isKeyList(writable, d.loads.writable) || !isKeyList(readonly, d.loads.readonly)) return null;
  const keys = [...d.keys, ...writable, ...readonly].map(keyString);
  if (new Set(keys).size !== keys.length) return null;
  const { requiredSignatures, loads: _, lookups: __, ...tx } = d;
  return { tx, keys, signers: keys.slice(0, requiredSignatures) };
}

/** A u64 little-endian at `at` of `data`, or null where the data is too short. */
function u64At(data: Uint8Array, at: number): bigint | null {
  if (data.length < at + 8) return null;
  return new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(at, true);
}

/** The owner and mint a token account has by the transaction's token balances, after then before. */
function balanceOf(landed: SvmLanded, account: number): { mint?: string; owner?: string } {
  const all = [...(landed.post ?? []), ...(landed.pre ?? [])].filter((b) => b.account === account);
  const mint = all.find((b) => b.mint !== "")?.mint;
  const owner = all.find((b) => b.owner !== undefined)?.owner;
  return { ...(mint === undefined ? {} : { mint }), ...(owner === undefined ? {} : { owner }) };
}

/** A transfer the buyer's account made, as read: from a token account it owns, or by System `transfer` from it. */
interface Transfer extends Moved {
  readonly fromBuyer: boolean;
}

/**
 * Every Token or Token-2022 `TransferChecked` (12) or `Transfer` (3), and every System `transfer` (2), top-level or
 * inner, with its place. A token transfer is the buyer's where its source's owner, by the token balances, is the buyer,
 * or, where the balances name no owner, its authority is; its `to` is its destination's owner by the balances, else the
 * destination. A System transfer is the buyer's where its source is the buyer.
 */
function transfersOf(o: Opened, landed: SvmLanded, buyer: string, transaction: string): Transfer[] {
  const out: Transfer[] = [];
  const places: { instruction: number; inner?: number; program: number; accounts: readonly number[]; data: Uint8Array }[] = [
    ...o.tx.instructions.map((ix, i) => ({ instruction: i, program: ix.program, accounts: ix.accounts, data: ix.data })),
  ];
  const seenPerIndex = new Map<number, number>();
  for (const x of landed.inner) {
    const n = seenPerIndex.get(x.index) ?? 0;
    seenPerIndex.set(x.index, n + 1);
    places.push({ instruction: x.index, inner: n, program: x.program, accounts: x.accounts, data: x.data });
  }
  for (const p of places) {
    const program = o.keys[p.program];
    const at = { transaction, place: placeOf(p.instruction, p.inner) };
    if ((program === TOKEN || program === TOKEN_2022) && (p.data[0] === 12 || p.data[0] === 3)) {
      const checked = p.data[0] === 12;
      const [source, second, third, fourth] = p.accounts;
      const destination = checked ? third : second;
      const authority = checked ? fourth : third;
      const amount = u64At(p.data, 1);
      if (source === undefined || destination === undefined || authority === undefined || amount === null) continue;
      const from = balanceOf(landed, source);
      const to = balanceOf(landed, destination);
      const fromBuyer = from.owner !== undefined ? from.owner === buyer : o.keys[authority] === buyer;
      const mint = (checked ? o.keys[second!] : undefined) ?? to.mint ?? from.mint ?? "";
      const destKey = o.keys[destination] ?? "";
      out.push({
        asset: mint,
        amount: amount.toString(),
        to: to.owner ?? destKey,
        ...at,
        fromBuyer,
      });
    } else if (program === SYSTEM && p.data.length >= 12 && p.data[0] === 2 && p.data[1] === 0 && p.data[2] === 0 && p.data[3] === 0) {
      const [from, to] = p.accounts;
      const lamports = u64At(p.data, 4);
      if (from === undefined || to === undefined || lamports === null) continue;
      out.push({ asset: "sol", amount: lamports.toString(), to: o.keys[to] ?? "", ...at, fromBuyer: o.keys[from] === buyer });
    }
  }
  return out;
}

/** The transaction's top-level payment-channels instructions. */
function channelIxs(o: Opened) {
  return o.tx.instructions.map((ix, i) => ({ ix, i })).filter(({ ix }) => o.keys[ix.program] === PAYMENT_CHANNELS);
}

/**
 * A channel `open`'s payee, deposit and distribution: `01` ‖ salt u64 ‖ deposit u64 ‖ gracePeriod u32 ‖ openSlot u64 ‖
 * count u32 ‖ (recipient 32 ‖ bps u16) per recipient; its accounts name the payer first, the payee third, the mint fourth
 * and the channel sixth (`openInstructionData`, `buildChannelMessage`; `@solana/mpp` 0.7.0
 * `src/generated/payment-channels/instructions/open.ts`). The payee is a seed of the channel's address, and the
 * program's `distribute` pays the payee's token account the remainder of 10,000 bps the distribution leaves
 * (`givesShare`). Null where the instruction is no `open` of that form.
 */
function openOf(o: Opened, ix: { program: number; accounts: readonly number[]; data: Uint8Array }) {
  const d = ix.data;
  if (d[0] !== 1 || d.length < 33 || ix.accounts.length < 6) return null;
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const deposit = u64At(d, 9)!;
  const count = view.getUint32(29, true);
  if (d.length < 33 + 34 * count) return null;
  const recipients: { recipient: string; bps: number }[] = [];
  for (let r = 0; r < count; r++) {
    recipients.push({ recipient: keyString(d.subarray(33 + 34 * r, 65 + 34 * r)), bps: view.getUint16(65 + 34 * r, true) });
  }
  return {
    payer: o.keys[ix.accounts[0]!] ?? "",
    payee: o.keys[ix.accounts[2]!] ?? "",
    mint: o.keys[ix.accounts[3]!] ?? "",
    channel: o.keys[ix.accounts[5]!] ?? "",
    deposit,
    recipients,
  };
}

/**
 * The transaction's one top-level payment-channels `open` and its place, where its one payment-channels instruction is
 * an `open` (discriminator 1) that reads; else null. A transaction holding any other payment-channels instruction, beside
 * the `open` or in its place, is no opening.
 */
function theOpen(o: Opened): { open: NonNullable<ReturnType<typeof openOf>>; at: number } | null {
  const channels = channelIxs(o);
  if (channels.length !== 1) return null;
  const open = openOf(o, channels[0]!.ix);
  return open === null ? null : { open, at: channels[0]!.i };
}

/**
 * Whether the open gives `account` a share above zero basis points of what its channel pays out, read from the open's
 * accounts and its distribution alone, with no arithmetic on its deposit: the payee account where the distribution
 * leaves a remainder of 10,000 bps (its recipients' bps sum below 10,000), or a recipient listed above
 * zero bps (`payment-channels` `instructions/distribute.rs`, `instructions/helpers/distribution.rs` `payee_bps`).
 */
function givesShare(open: NonNullable<ReturnType<typeof openOf>>, account: string): boolean {
  const sum = open.recipients.reduce((t, r) => t + r.bps, 0);
  return (open.payee === account && sum < 10_000) || open.recipients.some((r) => r.recipient === account && r.bps > 0);
}

/** The H the one top-level Memo holding an LCP string carries, where exactly one does; else null. */
function carriedH(tx: SvmTx): AtrHash | null {
  const found: AtrHash[] = [];
  for (const data of memoData(tx)) {
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      continue;
    }
    const h = fromLcpString(text);
    if (h !== null) found.push(h);
  }
  return found.length === 1 ? found[0]! : null;
}

/** The durable nonce account the message's first instruction, `AdvanceNonceAccount`, advances, or null. */
function advancedNonce(o: Opened): string | null {
  const first = o.tx.instructions[0];
  if (first === undefined || o.keys[first.program] !== SYSTEM) return null;
  const d = first.data;
  if (!(d.length >= 4 && d[0] === 4 && d[1] === 0 && d[2] === 0 && d[3] === 0)) return null;
  const account = first.accounts[0];
  return account === undefined ? null : (o.keys[account] ?? null);
}

/** Which act a pairing's read asks about: a transfer, or a payment channel's opening. */
export type SvmActKind = "transfer" | "channel";

/** A landed transaction classified against the reference, the option's payee and the pairing's act. */
type Classified = Seen<bigint, Reached>;

/**
 * The profile's facts of one landed transaction, from its data alone: its result by `meta.err`; whether it carries H
 * (exactly one top-level Memo holds an LCP string, and it is H's); its signer against the reference's payer and the
 * option's payee (`payer` where the buyer signed it and is not the payee, `payee` where the payee signed it, else
 * `other`); its kind (a transfer pairing's act holds no payment-channels instruction, a channel pairing's exactly one
 * `open`); the account it names (`payee` where a transfer of the buyer's reaches the payee or the `open` gives the
 * payee a share above zero bps (`givesShare`), `other` where it moves value elsewhere or the `open` gives the payee no
 * such share, `none` where it moves nothing), for a failed result the destination of what the payer signed, its
 * top-level instructions, since that result moved nothing; whether it consumed the act's single-use value (the same
 * signed message, or the reference's durable nonce advanced); whether it is an act the caller gave by its reference;
 * whether its message is the one presented (by its digest, or, for a payment presented as a transaction alone, by that
 * transaction); what moved, each transfer by its transaction and place, and an `open`'s deposit as one entry into the
 * channel at the `open`'s place, none for a failed result.
 */
async function classify(
  kind: SvmActKind,
  ref: SvmRef,
  query: SvmQuery,
  signature: string,
  landed: SvmLanded,
  mark: Reached,
  o: Opened,
): Promise<Classified> {
  const digest = await svmDigest(o.tx);
  const channels = channelIxs(o);
  const one = theOpen(o);
  const open = one?.open ?? null;
  // A failed result moved nothing: the account it names is the destination in what the payer signed, its top-level
  // instructions, and what moved is empty.
  const failed = landed.err !== null && landed.err !== undefined;
  let moved: Moved[];
  let account: Classified["account"];
  if (kind === "channel") {
    // The open pays the option's payee where it gives the payee a share above zero bps. What moved is the deposit the
    // open names, one entry into the channel: its beneficiary the option's payee where the open pays it, else the
    // distribution's first recipient above zero bps, or the open's payee where the distribution lists none.
    const pays = open !== null && givesShare(open, ref.payee);
    const beneficiary = open === null ? "" : pays ? ref.payee : (open.recipients.find((r) => r.bps > 0)?.recipient ?? open.payee);
    moved =
      one === null || failed
        ? []
        : [
            {
              asset: one.open.mint,
              amount: one.open.deposit.toString(),
              to: beneficiary,
              contract: one.open.channel,
              beneficiary,
              transaction: signature,
              place: placeOf(one.at),
            },
          ];
    account = open === null ? "none" : pays ? "payee" : "other";
  } else {
    const transfers = transfersOf(o, failed ? { ...landed, inner: [] } : landed, ref.payer, signature).filter((t) => t.fromBuyer);
    moved = failed ? [] : transfers.map(({ fromBuyer: _, ...m }) => m);
    account = transfers.length === 0 ? "none" : transfers.some((t) => t.to === ref.payee) ? "payee" : "other";
  }
  const payerSigned = o.signers.includes(ref.payer) && ref.payer !== ref.payee;
  const party = payerSigned ? "payer" : o.signers.includes(ref.payee) ? "payee" : "other";
  const sameKind = kind === "channel" ? open !== null : channels.length === 0;
  const nonce = ref.nonce;
  const consumed =
    (ref.digest !== undefined ? digest === ref.digest.toLowerCase() : signature === ref.transaction) ||
    (nonce !== undefined && advancedNonce(o) === nonce.account && keyString(o.tx.blockhash) === nonce.value);
  const given = (query.others ?? []).some(
    (x) =>
      isObject(x) &&
      "ref" in x &&
      isObject(x.ref) &&
      ((typeof x.ref.digest === "string" && x.ref.digest.toLowerCase() === digest) || x.ref.transaction === signature),
  );
  // Past the fee payer the signers are ordered by role and address (@solana/kit 8.4.0
  // `transaction-messages/src/compile/v0/accounts.ts:225-236`), so their order says nothing of who signed H: another
  // signer is named only where one alone signed beside the fee payer, or the fee payer signed alone.
  const others = o.signers.slice(1);
  const signer = payerSigned ? ref.payer : party === "payee" ? ref.payee : others.length <= 1 ? (others[0] ?? o.signers[0]) : undefined;
  return {
    transaction: signature,
    ...(landed.slot === undefined ? {} : { position: landed.slot }),
    mark,
    result: failed ? "failed" : "succeeded",
    consumed,
    carries: carriedH(o.tx)?.toLowerCase() === ref.h.toLowerCase(),
    party,
    kind: sameKind ? "same" : "other",
    account,
    ...(given ? { given: true } : {}),
    // The payment presented, compared whole by its message's digest; where it was presented as a transaction alone, that
    // transaction is what was presented (read-status rule 13).
    presented: (ref.digest !== undefined ? digest === ref.digest.toLowerCase() : signature === ref.transaction) ? "yes" : "no",
    moved,
    ...(signer === undefined ? {} : { signer }),
  };
}

/** Whether an answer of `SvmReader.transaction` is its not-found answer, `{ notFound: true }`. */
export function isNotFound(v: unknown): boolean {
  return isObject(v) && v["notFound"] === true;
}

/**
 * One transaction looked up at `finalized`, then at the latest head (`confirmed`): landed, at the mark or found only
 * above the final head (`head`); `missing` where neither lookup finds it; `undecodable` where the transaction, as the
 * node answered it in the reader's form, holds what the read cannot decode: a wire or loaded keys that do not decode, or
 * token balances that name no owner; or unreadable, by the reason of a lookup the node rejects, and `unparseable` for an
 * answer out of the reader's form, which is no item the search could not decode: it ends the search where it is made,
 * so that the next call makes that lookup again (read-status rule 19).
 */
async function lookUp(
  reader: SvmReader,
  signature: string,
): Promise<{ landed: SvmLanded; mark: Reached; o: Opened } | { missing: true } | { undecodable: true } | Unread> {
  for (const commitment of ["finalized", "confirmed"] as const) {
    const answer = await call(() => reader.transaction(signature, commitment));
    if (isUnread(answer)) return answer;
    if (isNotFound(answer)) continue;
    if (!isLanded(answer)) return { unreadable: "unparseable" };
    const o = decodeLanded(answer);
    if (o === null || !ownersNamed(answer)) return { undecodable: true };
    return { landed: answer, mark: commitment === "finalized" ? "finalized" : "head", o };
  }
  return { missing: true };
}

// ── the search for H ────────────────────────────────────────────────────────────────────────────────────────────

interface Searched {
  seen: Classified[];
  whole: boolean;
  /** The handle's ranges to resume from where the pass was not read whole. */
  cursor: Pick<SvmCursor, "head" | "before" | "to">;
  /**
   * The newest signature the listing has read, this pass's or the handle's `head`, where the pass read every range to
   * the position or to the signature the range ends at; absent where a range ended short of that, at the end of what
   * the node lists, below which another node may list more, so that the next call lists it again from the head.
   */
  newest?: string;
  /** The transactions of the handle's `met` that this pass did not look up, or that no lookup found or decoded. */
  kept: string[];
  /**
   * The transactions of the handle's `above` that this pass did not look up or that no lookup found, and the candidates
   * its listing named that no lookup found.
   */
  above: Above[];
  /** Each candidate whose answer did not decode, by its signature, which the pass read on past. */
  undecoded: Undecoded[];
  /**
   * The reason of the read that ended the pass where its handle does not move the search on from the handle the call
   * began from (`movesOn`), which `decide` answers `unreadable` by unless what was read decides (read-status rule 19).
   */
  ended?: UnreadableReason;
}

/** A transaction of a handle's `above`, or a candidate a pass's listing named: its signature, and the slot it was met at. */
interface Above {
  signature: string;
  slot: bigint;
  /** Whether this pass's listing named it, as a candidate no lookup found, rather than the handle given. */
  listed: boolean;
}

/** One entry of a page in the form `SvmSignature` documents. */
function isEntry(v: unknown): v is SvmSignature {
  return (
    isObject(v) &&
    typeof v["signature"] === "string" &&
    typeof v["slot"] === "bigint" &&
    (v["memo"] === null || typeof v["memo"] === "string")
  );
}

/**
 * The search for H: the buyer's own account's signatures at `confirmed`, which lists the finalized ones too, newest
 * first, each page asked with `minContextSlot` `contextSlot`, so a node that has not reached that slot fails it, from
 * the head down to and including the position at issue, in two ranges where the handle holds them: its `before` down
 * to its `to`, or to the position where it holds none, then the head down to its `head`, so that a node that serves a
 * call fewer pages than both need spends them on the range left and each call moves the search on. A signature is a
 * candidate where its memo rendering holds H's LCP string, case ignored; each, but one in `named`, which the read has
 * looked up already, is looked up and classified. Each page after a range's first is asked below the signature listed
 * before the last one, so that it lists that last one again: a node that does not hold the signature a page is asked
 * below fails the page or answers an empty one, and only a page that lists first the signature the pass listed last,
 * or, the range's first page from a handle, any signature, shows that the node holds it. A range ends where it lists
 * the signature it ends at, a handle's `to` or `head`, or a signature below the position at issue, or at a page that
 * lists at most one signature, the last one listed again or the account's only one: the end of what the node lists,
 * the account's first transaction or the node's first available block, which no listing tells apart. A page shorter
 * than the 1,000 asked ends nothing, since an endpoint may page shorter. No end shows that the listing holds every
 * transaction of the buyer's above it (`SvmReader.signatures`), so a search read to its end proves no absence and
 * shows no history; the walk does both, where the read makes it. At most 10 pages and `SVM_MAX_CANDIDATES` candidates.
 * A pass that meets either bound, a page that does not show the node holds the signature it is asked below, a
 * candidate whose lookup the node fails or answers out of the reader's form, or one neither lookup finds, is not read
 * whole, and its handle holds the range left, at the first such candidate, with the transactions met that the answer
 * rests on (`met`), which the next pass looks up by signature before its ranges, so a pass that meets one still
 * advances. A pass that stops in the head range resumes below where it stopped down to the handle's `head`, below
 * which every range was read, its own newest signature becoming the `head`. A candidate whose transaction, as the node
 * answered it in the reader's form, does not decode (`lookUp`) is named, and the pass reads on past it: it holds no
 * handle, and the answer's handle carries it (read-status rule 19). Whatever ends the pass keeps what was read: a page
 * the node fails, answers out of the reader's form or with more than the 1,000 entries asked for, or a lookup of `met`
 * the node fails or answers out of the reader's form, leaves the pass not read whole, its handle holding that page, or
 * the handle's own ranges with the failed lookup and those after it in `met`, so the next call makes that read again.
 * Where the handle it answers does not move the search on from the handle given (`movesOn`), `ended` is the reason of
 * the read that stopped it: the node's rejection, `unparseable` for an answer out of form or over the bound, and
 * `history-gap` where the node does not hold what a listing named, a signature a page is asked below or a candidate
 * neither lookup finds (read-status rule 19). A lookup of a transaction in `met`, which the handle given holds, that
 * fails ends the search at that handle however far the ranges moved on: `ended` is its reason, `history-gap` where
 * neither lookup finds the transaction and `unparseable` where its answer does not decode, the transaction staying in
 * `met` (read-status rule 19). A transaction in `above`, met only above the final head, is looked up first, as one in
 * `met` is, and one no lookup finds stops nothing, since its block may have been dropped. A bound gives none: the pass
 * holds there, `pending`.
 */
async function search(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
  contextSlot: bigint,
  handle: SvmCursor,
  named: readonly Classified[],
): Promise<Searched> {
  const carrier = toLcpString(ref.h);
  const seen: Classified[] = [];
  const isSeen = (signature: string) => named.some((s) => s.transaction === signature) || seen.some((s) => s.transaction === signature);
  let pages = 0;
  let candidates = 0;
  let newest: string | undefined;
  // Where the next pass resumes, where this one is not read whole: at an item (`at`, the signature listed just before
  // it), or, where the pass stopped at a page (`held`), below the signature the page that would come next is asked
  // below (`below`), the handle's own ranges where there is none; each with the reason of the read that stopped it
  // there, where a read did: a call the node rejects or answers out of the reader's form, or a node that does not hold
  // what a listing named, `history-gap`. A bound gives none.
  let at: { prior: string | undefined; why?: UnreadableReason; range: { before?: string; to?: string } } | undefined;
  let held = false;
  let below: string | undefined;
  let heldWhy: UnreadableReason | undefined;
  const holdBelow = (signature: string | undefined, why?: UnreadableReason) => {
    whole = false;
    held = true;
    below = signature;
    heldWhy = why;
  };
  const position = ref.position?.number;
  const undecodable: Undecoded[] = [];
  let whole = true;
  // Whether a range ended at the end of what the node lists, short of the position or of the signature it ends at.
  let short = false;
  // The transactions an earlier pass met only above the final head, and the candidates it found by no lookup, read again
  // before anything else decides. One no lookup finds may lie above the node's head, or its block may have been dropped:
  // it stops nothing, and the walk, which reads past its slot before it proves any absence, decides (`SvmCursor.above`).
  const above: Above[] = [];
  const again = handle.above ?? [];
  for (const [i, a] of again.entries()) {
    if (isSeen(a.signature)) continue;
    const found = await lookUp(reader, a.signature);
    if (isUnread(found)) {
      above.push(...again.slice(i).filter((x) => !isSeen(x.signature)).map((x) => ({ signature: x.signature, slot: BigInt(x.slot), listed: false })));
      holdBelow(undefined, found.unreadable);
      break;
    }
    if ("undecodable" in found) undecodable.push({ transaction: a.signature });
    else if ("missing" in found) above.push({ signature: a.signature, slot: BigInt(a.slot), listed: false });
    else seen.push(await classify(kind, ref, query, a.signature, found.landed, found.mark, found.o));
  }
  // The transactions an earlier pass met that the answer rests on, looked up again by signature. The handle given holds
  // each, so a lookup of one that fails ends the search at the handle the call began from, however far the ranges move
  // on (read-status rule 19): the next call would make that lookup again and end where this one did. One neither lookup
  // finds is one a listing named that the node does not hold, `history-gap`, and one whose answer does not decode is
  // one the read names, `unparseable` (`metWhy`); each stays in the handle, and the pass reads its ranges, an act it
  // finds deciding. A lookup the node fails or answers out of the reader's form holds the pass at the handle's own
  // ranges, the failed one and those after it staying in the handle.
  let metWhy: UnreadableReason | undefined;
  const kept: string[] = [];
  const carried = handle.met ?? [];
  if (held) kept.push(...carried.filter((m) => !isSeen(m)));
  for (const [i, signature] of held ? [] : carried.entries()) {
    if (isSeen(signature)) continue;
    const found = await lookUp(reader, signature);
    if (isUnread(found)) {
      kept.push(...carried.slice(i).filter((m) => !isSeen(m)));
      holdBelow(undefined, found.unreadable);
      break;
    }
    if ("missing" in found || "undecodable" in found) {
      metWhy ??= "missing" in found ? "history-gap" : "unparseable";
      whole = false;
      kept.push(signature);
      continue;
    }
    seen.push(await classify(kind, ref, query, signature, found.landed, found.mark, found.o));
  }
  // A handle's range below its `before` is read first, down to its `to` or the position, then the head range, from the
  // head until it lists the handle's `head`: a node that serves a call fewer pages than both need spends them on the
  // range left, so each call moves the search on (read-status rule 19). A range with an end reads until it lists that
  // signature, the start of the range an earlier pass read, or to the end of what the node lists.
  const ranges: { before?: string; to?: string }[] =
    handle.head === undefined
      ? [{}]
      : [
          ...(handle.before === undefined ? [] : [{ before: handle.before, ...(handle.to === undefined ? {} : { to: handle.to }) }]),
          { to: handle.head },
        ];
  // The range the pass is reading, where it stops at a page.
  let stoppedIn: { before?: string; to?: string } | undefined;
  ranges: for (const range of held ? [] : ranges) {
    stoppedIn = range;
    // The signature the next page is asked below, and the one this pass listed last in the range, which that page
    // lists first.
    let onward = range.before;
    let last: string | undefined;
    for (;;) {
      if (pages === MAX_PAGES) {
        holdBelow(onward);
        break ranges;
      }
      pages++;
      const asked = onward;
      const list = await call(() =>
        reader.signatures(ref.payer, {
          ...(asked === undefined ? {} : { before: asked }),
          limit: PAGE,
          commitment: "confirmed",
          minContextSlot: contextSlot,
        }),
      );
      // What was read stands: a page the node fails, or one out of the reader's form or longer than the 1,000 it was
      // asked for, holds the pass where it stopped, and the next call asks that page again.
      const malformed = !isUnread(list) && (!Array.isArray(list) || list.length > PAGE || !list.every(isEntry));
      if (isUnread(list) || malformed) {
        holdBelow(asked, isUnread(list) ? list.unreadable : "unparseable");
        break ranges;
      }
      // A node that does not hold `asked` fails the page (Agave from 4.0.0) or lists nothing (before it). A page that
      // does not list first the signature this pass listed last below `asked`, or lists nothing below a handle's
      // `before`, is no end of the search: the node does not hold a signature a listing named, and it holds the pass
      // where a failed page does, `history-gap`.
      if (asked !== undefined && (list.length === 0 || (last !== undefined && list[0]!.signature !== last))) {
        holdBelow(asked, "history-gap");
        break ranges;
      }
      let ended = false;
      for (const [i, entry] of list.entries()) {
        // The first entry of a page after the range's first is the last of the page before, read there.
        if (i === 0 && last !== undefined) continue;
        // The signature the range ends at and what follows it an earlier pass read.
        if (entry.signature === range.to) {
          ended = true;
          break;
        }
        if (range.before === undefined) newest ??= entry.signature;
        // The pages end below the position, and a candidate already listed there is read all the same: an act asked
        // about found there answers as found, wherever it lies (read-status rule 16).
        if (position !== undefined && entry.slot < position) ended = true;
        const prior = last ?? range.before;
        onward = prior;
        last = entry.signature;
        if (entry.memo === null || !entry.memo.toLowerCase().includes(carrier)) continue;
        if (isSeen(entry.signature)) continue;
        if (++candidates > SVM_MAX_CANDIDATES) {
          whole = false;
          at ??= { prior, range };
          break ranges;
        }
        const found = await lookUp(reader, entry.signature);
        if (isUnread(found)) {
          // A rate limit counts calls, not pages: a lookup the node fails or answers out of the reader's form holds the
          // pass at this candidate, which the next call reads again.
          whole = false;
          at ??= { prior, why: found.unreadable, range };
          break ranges;
        }
        // A signature the node lists and neither lookup finds: the node does not hold what its listing named. The next
        // call reads it again, where its listing names it and where it does not.
        if ("missing" in found) {
          whole = false;
          at ??= { prior, why: "history-gap", range };
          if (isSignature(entry.signature)) above.push({ signature: entry.signature, slot: entry.slot, listed: true });
          continue;
        }
        // Named, and the pass reads on past it: the answer's handle carries it (read-status rule 19).
        if ("undecodable" in found) {
          undecodable.push({ transaction: entry.signature });
          continue;
        }
        seen.push(await classify(kind, ref, query, entry.signature, found.landed, found.mark, found.o));
      }
      if (ended) break;
      // The end of what the node lists, the account's first transaction or the node's first available block: a page
      // that lists at most one signature, the last one listed again, or the account's only one. The listing is read
      // whole there all the same, since it only finds: the walk proves, and shows the history (read-status rules 18 and
      // 25).
      if (list.length <= 1) {
        short = true;
        break;
      }
    }
  }
  const head = newest ?? handle.head;
  // Where the pass stopped, in the range it was reading, below `onward`, the signature listed just before the item or
  // the page it stopped at, which the next pass's first page lists again: in the range below the handle's `before`, the
  // rest of that range, the head range left as the handle gave it; in the head range, or the whole listing from a
  // handle with no `head`, the head down to the newest signature this pass listed, then the range below `onward`, down
  // to the handle's `head`, below which every range was read; and where no signature precedes the stop in that range,
  // the head range again, from the head. A pass held before its ranges, by a lookup of `met` the node fails, keeps the
  // handle's own ranges.
  const resume = (range: { before?: string; to?: string } | undefined, onward: string | undefined): Searched["cursor"] => {
    if (range === undefined) {
      if (handle.head === undefined) return {};
      if (handle.before === undefined) return { head: handle.head };
      return { head: handle.head, before: handle.before, ...(handle.to === undefined ? {} : { to: handle.to }) };
    }
    if (range.before !== undefined) {
      return { ...(handle.head === undefined ? {} : { head: handle.head }), before: onward ?? range.before, ...(range.to === undefined ? {} : { to: range.to }) };
    }
    if (onward === undefined) return handle.head === undefined ? {} : { head: handle.head };
    return { ...(head === undefined ? {} : { head }), before: onward, ...(handle.head === undefined ? {} : { to: handle.head }) };
  };
  // A pass that read its ranges to their end but holds an item it met is resumed from the head down to its newest, and
  // from the head down again where a range ended short.
  const complete: Pick<SvmCursor, "head"> = head === undefined || short ? {} : { head };
  const cursor = whole ? {} : at !== undefined ? resume(at.range, at.prior) : held ? resume(stoppedIn, below) : complete;
  const read = { seen, whole, cursor, kept, above, undecoded: undecodable };
  // Where the pass ended without moving the search on from the handle the call began from, the next call would make
  // the reads this one made and end where it did: the reason of the read that stopped it is the answer's, unless what
  // was read decides (read-status rule 19). A lookup of a transaction in `met` that failed ended the search at that
  // handle however far the ranges moved on, the handle given holding it, and its reason, the first met, is the answer's.
  if (whole) return { ...read, ...(complete.head === undefined ? {} : { newest: complete.head }) };
  const stop: { range: { before?: string } | undefined; onward: string | undefined; why: UnreadableReason | undefined } | undefined =
    at !== undefined
      ? { range: at.range, onward: at.prior, why: at.why }
      : held
        ? { range: stoppedIn, onward: below, why: heldWhy }
        : undefined;
  const ended = metWhy ?? (stop !== undefined && !movesOn(handle, stop) ? stop.why : undefined);
  return { ...read, ...(ended === undefined ? {} : { ended }) };
}

/**
 * Whether a pass moves the search on from `handle`, the handle the call began from (read-status rule 19). The search
 * reads the buyer's listing down from the head, and its position is where the next pass resumes reading down. A pass
 * that stopped in a range (`range`, below `onward`, a signature it listed there) moves it on where it resumes below a
 * signature it listed other than the `before` the handle given resumes below: in the range below that `before`, where
 * `onward` is another signature; in the head range, or the whole listing from a handle with no `head`, where `onward` is
 * one, or where the pass read the range below the handle's `before` to its end before it. A pass held before its ranges
 * resumes where the handle given does. A pass that read its ranges to their end is not read whole only where a lookup
 * of `met` failed, which ends the search where the handle given holds it, however far the ranges moved on. The
 * handle's `head`, which bounds only what landed since an earlier pass, and its `to`, `met`, `above` and `undecoded`,
 * which carry what was read, move it nowhere.
 */
function movesOn(handle: SvmCursor, stop: { range: { before?: string } | undefined; onward: string | undefined }): boolean {
  if (stop.range === undefined) return false;
  if (stop.range.before !== undefined) return stop.onward !== undefined && stop.onward !== stop.range.before;
  return stop.onward !== undefined || (handle.head !== undefined && handle.before !== undefined);
}

// ── the single-use value ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Whether the durable nonce the reference records is spent, with the context slot of the read: the nonce account read
 * at that commitment holds another value, is no initialized current-version nonce account, or is gone. A legacy-version
 * account is not read as spent.
 */
async function nonceSpent(
  nonce: SvmNonce,
  reader: SvmReader,
  commitment: SvmCommitment,
): Promise<{ spent: boolean; slot: bigint } | Unread> {
  const read = await call(() => reader.account(nonce.account, commitment));
  if (isUnread(read)) return read;
  if (!isObject(read) || typeof read.slot !== "bigint" || !("value" in read)) return { unreadable: "unparseable" };
  const spent = (s: boolean) => ({ spent: s, slot: read.slot });
  if (read.value === null) return spent(true);
  const { owner, data } = read.value;
  if (owner !== SYSTEM || !(data instanceof Uint8Array) || data.length !== NONCE_ACCOUNT_BYTES) return spent(true);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (view.getUint32(4, true) !== 1) return spent(true);
  const version = view.getUint32(0, true);
  if (version === 0) return spent(false);
  if (version !== 1) return spent(true);
  return spent(keyString(data.subarray(40, 72)) !== nonce.value);
}

// ── the walk of the chain's blocks ──────────────────────────────────────────────────────────────────────────────

/** Whether a block answer is in the form `SvmBlock` documents: a parent below its slot, two blockhashes, landed transactions. */
function isBlock(v: unknown): v is SvmBlock {
  if (!isObject(v)) return false;
  const b = v as unknown as SvmBlock;
  return (
    typeof b.slot === "bigint" &&
    typeof b.parent === "bigint" &&
    b.parent < b.slot &&
    isKey(b.previousBlockhash) &&
    isKey(b.blockhash) &&
    Array.isArray(b.transactions) &&
    b.transactions.every(isLanded)
  );
}

/**
 * The name of a block's transaction whose wire does not decode: its first signature, where the wire lays its signatures
 * first, as a legacy and a version-0 transaction do; else its slot and its index in the block, `<slot>:<index>`.
 */
function undecodedName(wire: Uint8Array, slot: bigint, index: number): string {
  return wire.length >= 65 && wire[0]! > 0 && wire[0]! < 0x80 ? keyString(wire.subarray(1, 65)) : `${slot}:${index}`;
}

/** What one call of the walk read, and where it left the walk. */
interface Walked {
  /** The transactions of the blocks read that carry H or consumed the single-use value, classified, at `finalized`. */
  seen: Classified[];
  /** The transactions of the blocks read that the read must examine and could not decode. */
  undecoded: Undecoded[];
  anchor?: NonNullable<SvmCursor["anchor"]>;
  top?: NonNullable<SvmCursor["top"]>;
  base?: NonNullable<SvmCursor["base"]>;
  /** The highest slot the search has reached (`SvmCursor.reached`), the finalized slots this call read among them. */
  reached: bigint;
  /** The search's fixed end (`SvmCursor.end`), where this call or an earlier one fixed it. */
  end?: bigint;
  /** The pass in progress, absent where the pass is read whole. */
  walk?: NonNullable<SvmCursor["walk"]>;
  /** Whether the pass is read whole: `top` at or past its `until`, or at or past the fixed end; or none is begun (`walkBlocks`). */
  whole: boolean;
  /**
   * Whether the first block above the position at issue names another block as its parent than the position states, by
   * its slot or its blockhash: the chain holds no such block there, and the walk proves nothing from it (read-status
   * rule 19).
   */
  mismatch: boolean;
  /** Whether the pass that is read whole began in this call, at the latest head this call read. */
  beganHere: boolean;
  /** The reason of the read that stopped the walk, where this call read no block it took. */
  ended?: UnreadableReason;
}

/** The greatest of the slots given. */
const highest = (slots: readonly bigint[]): bigint => slots.reduce((a, b) => (b > a ? b : a));

/** Whether a transaction met shows at `finalized` that the message presented landed, so that it can land no more. */
const isLanding = (s: Classified): boolean => s.consumed && s.mark === "finalized";

/**
 * The walk of the chain's blocks, from the first block above the position at issue to a block at `finalized` at or past
 * the head it reads to, each block read by `getBlock` at `finalized` and linked to the block above it by the parent's
 * slot and blockhash that block names. It reads only slots a block named or one `getSlot` named at `finalized`, each of
 * which holds a block on the finalized chain, so that an answer that holds none is `history-gap`, never a skip, and the
 * fixed end (below), which need hold none; a block whose `blockhash` is not the one its child named, or whose parent
 * lies below the walk's `top` it should link to, is `unparseable`. A pass is a series of descents: each from a slot
 * `getSlot` names at `finalized` above the walk's `top` (above the position, on the first), or from the fixed end where
 * that slot is past it, down to the block that names `top` as its parent (on the first, down to the first block whose
 * parent is at or below the position, the walk's `anchor`), after which `top` is the block it began at; the pass is
 * read whole once `top` is at or past the head it reads to. Where `getSlot` names no slot above `top`, or, before the
 * first descent, none above the position at issue, the pass waits for the next call: the walk is not read whole, and
 * the read answers, but for an act found, `pending`, `search-incomplete`, with range left.
 *
 * **The position held to the chain.** The first block above the position names its parent's slot and blockhash, which
 * must be the position's `number` and `hash`. Where either is not, the chain holds no block at that slot under that
 * hash, so the walk proves nothing from it, and it ends there (`mismatch`), every block above it read, so that an act
 * found in one stands.
 *
 * **The head it reads to.** Until the message presented is shown able to land no more, the head follows the chain's: a
 * pass reads to its `until`, `reached` as the call the pass begins in gives it, the highest slot any call of the
 * search has read as the chain's head or met an act or a candidate at, so that no node behind an earlier one ends a
 * pass below what that one showed. The call that first shows it, by the window read to its 151st block with the
 * message in none, or by a transaction met at `finalized` that consumed the message and is not the act asked about,
 * fixes the search's end at that highest slot, the finalized slots it read itself among them; `fixed` is the end where
 * an earlier call, or the listing in this one, fixed it. The walk reads to it and no further, in this call and the
 * calls after, however far the chain's head runs on, and whatever item the search could not decode still holds every
 * absence: such a walk could lead to no `failed`, at the cost of every block for as long as a seller reads. The listing
 * reads on to the head at every call, and an act it finds above the end decides as any does. The end is a bound,
 * a slot read at `confirmed` that the chain may never finalize: where the node holds no block at it, at the position a
 * call begins from, the last descent begins at the finalized slot above it, and links down past it.
 *
 * **A message whose block is nowhere.** Where the walk reads no lifetime, the payment presented as a transaction alone
 * or the message's blockhash no block's it has read, at or past `began`, the latest head the search's first call read,
 * and 151 slots more, it begins no further pass, and is read whole as it stands: otherwise a payer holds a seller's
 * walk open for as long as the seller reads, with a blockhash no block has. That shows no lapse, and fixes no end: the
 * block may be one above the node that answered, or one not made yet, whose blockhash a payer can know, since under
 * Alpenglow the blockhash of a block with no transaction is the SHA-256 of its parent's (agave v4.5.0
 * `entry/src/poh.rs`, `tick`; `poh/src/poh_recorder.rs`, `tick_alpenglow`; `ledger/src/blockstore_processor.rs`,
 * `InvalidTickHashCount`).
 *
 * In each block it examines every transaction the buyer signed: each is classified as a looked-up one is (`classify`),
 * and kept where it carries H or consumed the single-use value; one whose wire, `meta` or token balances do not decode
 * is named, and the walk reads on. For a message whose lifetime is a recent blockhash it places the blockhash's own
 * block (`base`): the block whose `blockhash` is the message's, read through the `previousBlockhash` of its child, and
 * counts the blocks read above it, linked, up to `WINDOW`. Where the first descent reaches the first block above the
 * position without placing it, and the message is not found consumed (`found`, or a transaction the walk met), it
 * reads on below, at most `WINDOW` − 1 ancestors of that block, so that the window's every block is read; a block
 * below the position that it reads is classified as any other, and an act asked about it finds there answers as found,
 * wherever it lies (read-status rule 16). A message with a durable nonce has no such lifetime, and the read makes no
 * walk for it (`observe`).
 *
 * It makes at most `SVM_WALK_CALLS` reader calls. A read that fails, answers out of form or holds no block stops it at
 * that read, which the next call makes again: where this call took no block, `ended` is its reason. A descent's first
 * slot, in the call that begins it, that the node answers it holds no block for holds the walk there with no reason,
 * since a later call can pass it: Agave serves `getBlock` at `finalized` only up to the slot its transaction-status
 * service has written, which it raises behind the root, and no call names that slot (`getBlocks` at `finalized` is
 * bounded by the root alone; agave v4.5.0 `rpc/src/rpc.rs`, `get_block`, `get_blocks`). Answered so again at the
 * position the next call begins from, it is `history-gap`.
 */
async function walkBlocks(
  kind: SvmActKind,
  ref: SvmRef,
  query: SvmQuery,
  reader: SvmReader,
  position: AtIssue<bigint>,
  handle: SvmCursor,
  began: bigint,
  head: bigint,
  fixed: bigint | undefined,
  found: boolean,
): Promise<Walked> {
  const message = ref.digest !== undefined ? ref.blockhash : undefined;
  // Whether the message is found consumed, by the listing or the walk: its window then decides nothing.
  const landed = () => found || seen.some((c) => c.consumed);
  const seen: Classified[] = [];
  const undecoded: Undecoded[] = [];
  let anchor = handle.anchor;
  let top = handle.top;
  let base = handle.base;
  let reached = head;
  let end = fixed;
  let walk = handle.walk;
  let beganHere = false;
  let whole = false;
  let mismatch = false;
  let calls = 0;
  let took = false;
  let stopped: UnreadableReason | undefined;
  // The slot a descent begun in this call begins at, and whether one is to begin above the fixed end, which holds no
  // block.
  let named: bigint | undefined;
  let pastEnd = false;

  for (;;) {
    // The end is fixed in the call that first shows that the message presented can land no more (read-status rule 25).
    if (end === undefined && (base?.above === WINDOW || seen.some(isLanding))) end = reached;
    if (end !== undefined && top !== undefined && BigInt(top.slot) >= end) {
      walk = undefined;
      whole = true;
      break;
    }
    if (walk?.next === undefined) {
      if (walk === undefined) {
        // A message whose lifetime no block the walk has read begins: no further pass (above).
        if (end === undefined && base === undefined && top !== undefined && BigInt(top.slot) >= began + BigInt(WINDOW)) {
          whole = true;
          break;
        }
        walk = { until: (end ?? head).toString() };
        beganHere = true;
      }
      if (end === undefined && top !== undefined && BigInt(top.slot) >= BigInt(walk.until)) {
        walk = undefined;
        whole = true;
        break;
      }
      if (calls >= SVM_WALK_CALLS) break;
      calls++;
      const s: bigint | Unread = await call(() => reader.slot("finalized"));
      if (isUnread(s)) {
        stopped = s.unreadable;
        break;
      }
      if (typeof s !== "bigint") {
        stopped = "unparseable";
        break;
      }
      // Nothing finalized above the range read, or, before the first descent, above the position at issue: the pass
      // waits for a later call (read-status rule 19).
      const low = top === undefined ? position.number : BigInt(top.slot);
      if (s <= low) break;
      reached = highest([reached, s]);
      // A finalized slot past the fixed end: the descent begins at the end itself, so that it reads no block above it,
      // but where the node holds none there.
      named = end !== undefined && low < end && end < s && !pastEnd ? end : s;
      walk = { until: walk.until, next: { slot: named.toString() }, read: 0 };
    }
    if (calls >= SVM_WALK_CALLS) break;
    calls++;
    const next: NonNullable<NonNullable<SvmCursor["walk"]>["next"]> = walk.next!;
    const asked: bigint = BigInt(next.slot);
    const answer: SvmBlock | { noBlock: true } | Unread = await call(() => reader.block(asked));
    if (isUnread(answer)) {
      stopped = answer.unreadable;
      break;
    }
    // The slot is one a block named or a root `getSlot` named, and a node that answers it holds no block does not hold
    // what the chain names; or it is the fixed end. The first slot of a descent this call began is the exception, a race
    // a later call passes: the node serves `getBlock` at `finalized` only up to the slot its transaction-status service
    // has written, which it raises behind the root, and a load-balanced endpoint answers each call from whichever node it
    // reaches. The call holds there, its position naming the slot, and the same refusal at the position the next call
    // begins from is `history-gap`; or, at the fixed end, a slot no block may hold, the descent begins above it.
    if (isObject(answer) && (answer as { noBlock?: unknown }).noBlock === true) {
      if (next.blockhash === undefined && named === asked) break;
      if (next.blockhash === undefined && asked === end) {
        pastEnd = true;
        walk = { until: walk.until };
        continue;
      }
      stopped = "history-gap";
      break;
    }
    if (!isBlock(answer) || answer.slot !== asked || (next.blockhash !== undefined && answer.blockhash !== next.blockhash)) {
      stopped = "unparseable";
      break;
    }
    const b: SvmBlock = answer;
    const later = top !== undefined && walk.below === undefined;
    // A later descent ends at the block that names `top` as its parent, by its blockhash; one whose parent lies below
    // `top` is on no chain `top` is on.
    if (later && b.parent <= BigInt(top!.slot) && (b.parent !== BigInt(top!.slot) || b.previousBlockhash !== top!.blockhash)) {
      stopped = "unparseable";
      break;
    }
    took = true;
    const read: number = (walk.read ?? 0) + 1;
    const from: NonNullable<SvmCursor["top"]> = walk.from ?? { slot: b.slot.toString(), blockhash: b.blockhash };
    await examine(kind, ref, query, b, seen, undecoded);
    if (message !== undefined && base === undefined) {
      if (walk.from === undefined && b.blockhash === message) base = { slot: b.slot.toString(), above: read - 1 };
      else if (b.previousBlockhash === message) base = { slot: b.parent.toString(), above: Math.min(WINDOW, read) };
    }
    const parent: { slot: string; blockhash: string } = { slot: b.parent.toString(), blockhash: b.previousBlockhash };
    let done: boolean;
    if (walk.below !== undefined) {
      const below: number = walk.below + 1;
      done = base !== undefined || below >= WINDOW - 1 || landed();
      if (!done) walk = { until: walk.until, from, next: parent, read, below };
    } else if (top === undefined) {
      // The first block above the position: its parent is at or below it.
      const first = b.parent <= position.number;
      // The position held to the chain: that parent is the block it states, by its slot and its blockhash (read-status
      // rules 4 and 19).
      if (first && (b.parent !== position.number || b.previousBlockhash !== position.hash)) {
        mismatch = true;
        break;
      }
      if (first) anchor = { slot: b.slot.toString(), blockhash: b.blockhash, parent: b.parent.toString() };
      // A blockhash not yet placed is looked for below it, among the window's blocks.
      const looks = first && message !== undefined && base === undefined && !landed();
      done = first && !looks;
      if (!done) walk = { until: walk.until, from, next: parent, read, ...(looks ? { below: 0 } : {}) };
    } else {
      done = b.parent === BigInt(top.slot);
      if (!done) walk = { until: walk.until, from, next: parent, read };
    }
    if (done) {
      // A base placed below this descent counts its blocks; one placed in it counted those above it there.
      if (base !== undefined && top !== undefined && BigInt(base.slot) <= BigInt(top.slot)) {
        base = { slot: base.slot, above: Math.min(WINDOW, base.above + read) };
      }
      top = from;
      walk = { until: walk.until };
    }
  }
  return {
    seen,
    undecoded,
    ...(anchor === undefined ? {} : { anchor }),
    ...(top === undefined ? {} : { top }),
    ...(base === undefined ? {} : { base }),
    reached,
    ...(end === undefined ? {} : { end }),
    ...(walk === undefined ? {} : { walk }),
    whole,
    beganHere,
    mismatch,
    ...(stopped !== undefined && !took ? { ended: stopped } : {}),
  };
}

/**
 * The transactions of a block the walk examines, each the buyer signed, classified into `seen` where they carry H or
 * consumed the single-use value. One whose wire does not decode, which may be the buyer's, one the node answered with no
 * `meta`, and one whose loaded keys or token balances do not decode, is named in `undecoded`.
 */
async function examine(
  kind: SvmActKind,
  ref: SvmRef,
  query: SvmQuery,
  b: SvmBlock,
  seen: Classified[],
  undecoded: Undecoded[],
): Promise<void> {
  for (const [i, t] of b.transactions.entries()) {
    const landed: SvmLanded = { ...t, slot: b.slot };
    const d = decode(landed.wire);
    if (isRefusal(d)) {
      undecoded.push({ transaction: undecodedName(landed.wire, b.slot, i) });
      continue;
    }
    if (!d.keys.slice(0, d.requiredSignatures).map(keyString).includes(ref.payer)) continue;
    const first = d.signatures[0];
    if (first === undefined) {
      undecoded.push({ transaction: undecodedName(landed.wire, b.slot, i) });
      continue;
    }
    const signature = keyString(first);
    const o = landed.err === undefined ? null : decodeLanded(landed);
    if (o === null || !ownersNamed(landed)) {
      undecoded.push({ transaction: signature });
      continue;
    }
    const c = await classify(kind, ref, query, signature, landed, "finalized", o);
    if (c.carries || c.consumed) seen.push(c);
  }
}

// ── status ──────────────────────────────────────────────────────────────────────────────────────────────────────

function isRef(ref: unknown): ref is SvmRef {
  if (!isObject(ref)) return false;
  const r = ref as Partial<SvmRef>;
  return (
    isSolanaNetwork(r.network) &&
    isKey(r.payer) &&
    isKey(r.payee) &&
    typeof r.h === "string" &&
    /^0x[0-9a-f]{64}$/.test(r.h) &&
    (r.transaction === undefined || isSignature(r.transaction)) &&
    (r.digest === undefined || (typeof r.digest === "string" && /^0x[0-9a-fA-F]{64}$/.test(r.digest))) &&
    (r.blockhash === undefined || isKey(r.blockhash)) &&
    (r.nonce === undefined || (isObject(r.nonce) && isKey(r.nonce.account) && isKey(r.nonce.value))) &&
    (r.position === undefined || isAtIssue(r.position)) &&
    (r.agreement === undefined || isAgreedAt(r.agreement, "solana", isAtIssue)) &&
    (r.digest !== undefined || r.transaction !== undefined)
  );
}

/** Whether `v` is a position at issue as a reference carries it: a slot as a bigint, and a blockhash. */
function isAtIssue(v: unknown): boolean {
  return isObject(v) && typeof v["number"] === "bigint" && v["number"] >= 0n && isKey(v["hash"]);
}

/** Whether `v` is a block's place as the cursor carries it: its slot as a decimal string, and its blockhash. */
function isPlace(v: unknown): boolean {
  return isObject(v) && typeof v["slot"] === "string" && SLOT.test(v["slot"]) && isKey(v["blockhash"]);
}

/** Whether `v` is a slot as the cursor carries it, a decimal string, or absent. */
function isSlot(v: unknown): boolean {
  return v === undefined || (typeof v === "string" && SLOT.test(v));
}

/** Whether `v` is a count the walk carries: an integer from 0 to `most`. */
function isCount(v: unknown, most: number): boolean {
  return Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= most;
}

/** Whether a pass in progress is in its form: `until` a slot, and a descent's `from`, `next`, `read` and `below`. */
function isWalk(w: unknown): boolean {
  if (!isObject(w) || typeof w["until"] !== "string" || !SLOT.test(w["until"])) return false;
  const next = w["next"];
  const nextOk =
    next === undefined ||
    (isObject(next) && typeof next["slot"] === "string" && SLOT.test(next["slot"]) && (next["blockhash"] === undefined || isKey(next["blockhash"])));
  return (
    nextOk &&
    (w["from"] === undefined || isPlace(w["from"])) &&
    (w["read"] === undefined || isCount(w["read"], Number.MAX_SAFE_INTEGER)) &&
    (w["below"] === undefined || isCount(w["below"], WINDOW - 1))
  );
}

const DIGEST = /^0x[0-9a-f]{64}$/;

/** `0x` and the SHA-256, as lowercase hex, of a value written as canonical JSON (`canonical`). */
function digestOf(v: unknown): string {
  return hexOf(sha256(new TextEncoder().encode(canonical(v))));
}

/**
 * The search a handle's walk is for (`SvmCursor.for`): the digest of the reference's search keys, its network, payer and
 * H, and the message digest, transaction, recent blockhash, durable nonce and position at issue it holds, H and the
 * digest in lowercase, the position's slot as a decimal string.
 */
export function forOf(ref: SvmRef): string {
  return digestOf({
    network: ref.network,
    payer: ref.payer,
    h: ref.h.toLowerCase(),
    digest: ref.digest?.toLowerCase(),
    transaction: ref.transaction,
    blockhash: ref.blockhash,
    nonce: ref.nonce === undefined ? undefined : { account: ref.nonce.account, value: ref.nonce.value },
    position:
      ref.position === undefined ? undefined : { number: ref.position.number.toString(), hash: ref.position.hash },
  });
}

/** A handle's `check` (`SvmCursor.check`): the digest of every member but `check` and `undecoded`. */
export function checkOf(c: SvmCursor): string {
  const { check: _check, undecoded: _undecoded, ...rest } = c;
  return digestOf(rest);
}

/** Whether a handle carries any member of the walk. */
function walking(c: SvmCursor): boolean {
  return [c.began, c.reached, c.anchor, c.top, c.base, c.end, c.walk].some((m) => m !== undefined);
}

/** A handle the read answers, bound to the payment it is for: `for` the reference's, and its `check`. */
function bound(c: SvmCursor, ref: SvmRef): SvmCursor {
  const { check: _check, ...rest } = c;
  const unsealed: SvmCursor = { ...rest, for: forOf(ref) };
  return { ...unsealed, check: checkOf(unsealed) };
}

/**
 * Whether a handle given was made for this payment (`SvmCursor`): it holds no member, or its `for` is the reference's,
 * which binds the position at issue, and its `check` is its own; and where it carries the walk, the reference states a
 * position at issue and holds no durable nonce, its anchor lies above the position with the position its parent, and
 * its `top` is at or above its anchor.
 */
function madeFor(c: SvmCursor, ref: SvmRef): boolean {
  if (Object.values(c).every((m) => m === undefined)) return true;
  if (c.for !== forOf(ref) || c.check !== checkOf(c)) return false;
  if (!walking(c)) return true;
  const after = ref.position?.number;
  if (after === undefined || ref.nonce !== undefined) return false;
  const anchor = c.anchor;
  if (anchor !== undefined && !(BigInt(anchor.parent) === after && after < BigInt(anchor.slot))) return false;
  return c.top === undefined || (anchor !== undefined && BigInt(c.top.slot) >= BigInt(anchor.slot));
}

/**
 * Whether a handle given is an `SvmCursor`: each member in its form, `met` a list of signatures, `above` a list of
 * signatures each with its slot, and `undecoded` a list of
 * non-empty strings, the signatures a listing named or the names the walk gave, each however many the search met, so
 * that the read takes every handle it writes.
 */
function isCursor(c: unknown): c is SvmCursor {
  const base = isObject(c) ? c["base"] : undefined;
  const anchor = isObject(c) ? c["anchor"] : undefined;
  return (
    isObject(c) &&
    (c["before"] === undefined || isSignature(c["before"])) &&
    (c["to"] === undefined || isSignature(c["to"])) &&
    (c["head"] === undefined || isSignature(c["head"])) &&
    (c["met"] === undefined || (Array.isArray(c["met"]) && c["met"].every((m: unknown) => isSignature(m)))) &&
    (c["above"] === undefined ||
      (Array.isArray(c["above"]) && c["above"].every((a: unknown) => isObject(a) && isSignature(a["signature"]) && a["slot"] !== undefined && isSlot(a["slot"])))) &&
    (c["for"] === undefined || (typeof c["for"] === "string" && DIGEST.test(c["for"]))) &&
    (c["check"] === undefined || (typeof c["check"] === "string" && DIGEST.test(c["check"]))) &&
    (anchor === undefined || (isPlace(anchor) && isObject(anchor) && typeof anchor["parent"] === "string" && SLOT.test(anchor["parent"]))) &&
    (c["top"] === undefined || isPlace(c["top"])) &&
    (base === undefined || (isObject(base) && typeof base["slot"] === "string" && SLOT.test(base["slot"]) && isCount(base["above"], WINDOW))) &&
    isSlot(c["began"]) &&
    isSlot(c["reached"]) &&
    isSlot(c["end"]) &&
    (c["walk"] === undefined || isWalk(c["walk"])) &&
    (c["undecoded"] === undefined ||
      (Array.isArray(c["undecoded"]) && c["undecoded"].every((t: unknown) => typeof t === "string" && t !== "")))
  );
}

/**
 * Whether a query is an object of a known act and mark, with a handle and a list where it gives them. A position a
 * caller writes into its query is not read: the read's position is the reference's.
 */
function isQuery(query: unknown): query is SvmQuery {
  if (!isObject(query)) return false;
  const q = query as Partial<SvmQuery>;
  return (
    (q.act === "payment" || q.act === "agreement") &&
    q.finality === "finalized" &&
    (q.search === undefined || isCursor(q.search)) &&
    (q.others === undefined || Array.isArray(q.others))
  );
}

const unreadable = (reason: UnreadableReason): SvmStatus => ({ state: "unreadable", reason, foreign: [] });

/** The value of a message the read holds, as the transactions found and the nonce account read show it, where they do. */
function valueOf(
  seen: readonly Classified[],
  whole: boolean,
  spent: { final: boolean; head: boolean } | undefined,
): Facts<bigint, Reached>["value"] {
  let atFinal = seen.some((s) => s.consumed && s.mark === "finalized");
  let atHead = seen.some((s) => s.consumed);
  let known = atHead || whole;
  if (spent !== undefined) {
    atFinal ||= spent.final;
    atHead ||= spent.head || spent.final;
    known = true;
  }
  if (!known) return undefined;
  return {
    consumed: atFinal,
    lapsed: false,
    mark: "finalized",
    head: { consumed: atHead },
    ...(spent === undefined && !atHead ? { fromSearch: true as const } : {}),
  };
}

/**
 * The transactions met, ordered for `decide`, which settles by read-status rule 15's one order and does not choose for
 * the read: the transaction the reference names marked (`referenced`), and the rest by slot, the lowest first, those
 * met in one slot in the order met.
 */
function ordered(seen: readonly Classified[], ref: SvmRef): Classified[] {
  return seen
    .map((s) => (ref.transaction !== undefined && s.transaction === ref.transaction ? { ...s, referenced: true } : s))
    .sort((x, y) => (x.position === undefined ? (y.position === undefined ? 0 : 1) : y.position === undefined ? -1 : x.position < y.position ? -1 : x.position > y.position ? 1 : 0));
}

/** Whether a transaction met is an act the caller gave as another act under the same H, by its reference or its transaction. */
function isGiven(s: Classified, query: SvmQuery): boolean {
  return s.given === true || (query.others ?? []).some((o) => isObject(o) && "transaction" in o && o.transaction === s.transaction);
}

/**
 * The transactions met that the answer rests on, a consumer of the value or one the payer signed, other than those the
 * caller gave and the one the reference names, which the next call looks up by signature, since neither the walk nor
 * the listing read whole reads again what it read; however many, each the payer's own act or one that used the value it
 * signed. A transaction another signed that carries H and consumed nothing decides nothing, and is named, as a foreign
 * item, only by the call that meets it: carried, a stranger's would lengthen every later call by a lookup that a rate
 * limit can fail, which would end the search at the position the call began from (read-status rules 13, 15 and 19).
 */
function restedOn(seen: readonly Classified[], ref: SvmRef, query: SvmQuery): Classified[] {
  return seen.filter((s) => (s.consumed || s.party === "payer") && !isGiven(s, query) && s.transaction !== ref.transaction);
}

/**
 * Whether a transaction met is the act asked about, as `decide` takes it at coverage `full` (read-status rules 7 to 9):
 * it succeeded, carries H, the payer signed it, the caller did not give it, it is of the pairing's kind, and for a
 * payment it names the payee's account.
 */
function isAct(s: Classified, query: SvmQuery): boolean {
  return (
    s.result === "succeeded" &&
    s.carries &&
    s.party === "payer" &&
    !isGiven(s, query) &&
    s.kind === "same" &&
    (query.act === "agreement" || s.account === "payee")
  );
}

/**
 * What a handle carries of the transactions met: `met`, those at `finalized` that the answer rests on (`restedOn`),
 * after the signatures `kept` from the handle given; and `above`, those met only above the final head, each with its
 * slot, after the `unresolved` the handle given or the listing named. A member with none is absent.
 */
function carry(
  seen: readonly Classified[],
  kept: readonly string[],
  unresolved: readonly Above[],
  ref: SvmRef,
  query: SvmQuery,
  headSlot: bigint,
): Pick<SvmCursor, "met" | "above"> {
  const rested = restedOn(seen, ref, query);
  const met = [...kept, ...rested.filter((s) => s.mark === "finalized").map((s) => s.transaction)];
  const above = new Map<string, string>(unresolved.map((a) => [a.signature, a.slot.toString()]));
  for (const s of rested) if (s.mark !== "finalized") above.set(s.transaction, (s.position ?? headSlot).toString());
  return {
    ...(met.length === 0 ? {} : { met }),
    ...(above.size === 0 ? {} : { above: [...above].map(([signature, slot]) => ({ signature, slot })) }),
  };
}

/** The walk's members of a handle: its `anchor`, `top`, `base`, fixed end and pass in progress. */
function walkOf(c: SvmCursor): Pick<SvmCursor, "anchor" | "top" | "base" | "end" | "walk"> {
  return {
    ...(c.anchor === undefined ? {} : { anchor: c.anchor }),
    ...(c.top === undefined ? {} : { top: c.top }),
    ...(c.base === undefined ? {} : { base: c.base }),
    ...(c.end === undefined ? {} : { end: c.end }),
    ...(c.walk === undefined ? {} : { walk: c.walk }),
  };
}

/**
 * What the read observed, in the profile's terms. The single-use value is the signed message; for a durable nonce the
 * nonce account is read at `finalized` and at `confirmed` first, a read of state. The reference's transaction is
 * looked up, and the search for H lists the buyer's signatures (`search`), each page asked with `minContextSlot` the
 * highest of the latest head's slot and the nonce account's context slots; the listing finds acts and, an endpoint
 * being able to answer it short (`SvmReader.signatures`), proves no absence and shows no history. Where the reference
 * states a position, every handle answered carries what the calls have found (`met`, `above`), and where the read can
 * walk the highest slot they have reached (`reached`): each call reads what it carries again before anything else
 * decides, and states no absence until the walk has read past that slot, whichever node answers it. With no position
 * at issue the read has none (`start` `none`). A position at issue above the final head the reader serves is a range
 * the reader has not reached, from which no walk reads: above the latest head (`start` `above-head`), the transaction
 * the reference names is looked up, and the read makes no search and no read of the value; above the `finalized` slot
 * the nonce account's read names (`start` `above-head`), the listing, which reads down to the position, is the read's
 * whole search; and above the `finalized` slot the walk's first descent would begin at, the walk waits, its pass not
 * read whole.
 *
 * Where the reference states a position, the message's lifetime is a recent blockhash or the payment was presented as a
 * transaction alone, the listing is read whole, to the position or to the end of what the node lists, and what it found
 * answers `pending`, `absence-unproven`, `not-found` or `search-incomplete`, whatever items the search could not decode
 * stand, the read walks the chain's blocks (`walkBlocks`) from the first block above the position, which it holds to
 * the position's hash, to a block at `finalized` at or past the latest head named when the walk's pass began, or past
 * the search's end once it is fixed (`SvmCursor.end`). The walk, read whole, proves absence (read-status rule 25) and
 * shows the history (rule 18), since a block is served whole or refused and the walk asks only for slots the chain
 * names; a position whose hash the chain does not bear out proves nothing (`start` `mismatch`).
 * For a blockhash message the value is then read from the blocks: consumed where a transaction found carries the
 * message; lapsed once the walk has read the 151 blocks above the blockhash's own block (`base`) and the message is in
 * none; unconsumed where fewer are read, at the latest head only where the pass read whole began in this call
 * (read-status rule 22); and unread where the walk has not met the blockhash's block. A blockhash message with no walk
 * is counted unconsumed only from the listing (`fromSearch`), which proves no absence. A transaction alone reads no
 * value. The walk read whole to the fixed end proves absence as of it (`Facts.through`).
 *
 * Under a durable nonce the read makes no walk: no run has shown the rule by which a transaction consumes a nonce, so
 * no walk would prove absence there, and it would cost every block of the chain for as long as a caller reads. So an
 * absence the read would state there is `absence-unproven`, and no answer rests on the position or its hash.
 */
async function observe(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
): Promise<Facts<bigint, Reached, SvmCursor> | Unread> {
  const handle: SvmCursor = query.search ?? {};
  const position = ref.position?.number;
  // A handle made for another payment, under another stated position, or edited, is refused.
  if (!madeFor(handle, ref)) return { unreadable: "unparseable" };
  const headSlot = await call(() => reader.slot("confirmed"));
  if (isUnread(headSlot)) return headSlot;
  if (typeof headSlot !== "bigint") return { unreadable: "unparseable" };

  // Whether the read can walk the chain's blocks: it has a position at issue, and no durable nonce (above).
  const walks = position !== undefined && ref.nonce === undefined;
  // What a handle of such a read carries of the heads: the one the search's first call read, and the highest slot any
  // call has reached, the acts found above the final head and the candidates no lookup found, at `met`, among them.
  const began = handle.began === undefined ? headSlot : BigInt(handle.began);
  const reachedAt = (met: readonly bigint[]): bigint => highest([headSlot, ...(handle.reached === undefined ? [] : [BigInt(handle.reached)]), ...met]);
  const actsAbove = (seen: readonly Classified[]): bigint[] =>
    seen.flatMap((s) => (s.mark === "head" && isAct(s, query) ? [s.position ?? headSlot] : []));

  // A position at issue above the latest head is above the final head the reader serves, a range the reader has not
  // reached (read-status rules 4 and 19): the read makes no search, no walk and no read of the value. The transaction the
  // reference names is looked up, an act found standing, and the handle given is kept, so that a later call, from a node
  // that has reached the position, reads on from it.
  if (position !== undefined && position > headSlot) {
    const named = await lookUpNamed(kind, ref, reader, query);
    if (isUnread(named)) return named;
    const at = walks
      ? bound({ ...handle, began: began.toString(), reached: reachedAt(actsAbove(named)).toString() }, ref)
      : query.search;
    return {
      seen: ordered(named, ref),
      search: { whole: false, ...(at === undefined ? {} : { at }) },
      history: false,
      start: "above-head",
    };
  }

  // The value of a durable nonce, at the final mark and at the latest head, before the search, whose pages are asked
  // at or past every slot it was read at. The read at `finalized` names the final head the reader serves, its context
  // slot: a position at issue above it is a range the reader has not reached (read-status rule 19).
  let floor = headSlot;
  const holdsValue = ref.digest !== undefined;
  let spent: { final: boolean; head: boolean } | undefined;
  let finalSlot: bigint | undefined;
  let aboveFinal = false;
  if (holdsValue && ref.nonce !== undefined) {
    const final = await nonceSpent(ref.nonce, reader, "finalized");
    if (isUnread(final)) return final;
    const head = await nonceSpent(ref.nonce, reader, "confirmed");
    if (isUnread(head)) return head;
    spent = { final: final.spent, head: head.spent };
    finalSlot = final.slot;
    floor = highest([headSlot, final.slot, head.slot]);
    aboveFinal = position !== undefined && position > final.slot;
  }

  const named = await lookUpNamed(kind, ref, reader, query);
  if (isUnread(named)) return named;
  const found = await search(kind, ref, reader, query, floor, handle, named);
  const listed = [...named, ...found.seen];
  // The slots this call met acts at above the final head, and candidates no lookup found; and the transactions that show
  // the message presented landed. The search's end is the handle's, raised to those slots; or where this call's lookups
  // and listing first show that landing, the highest slot the search has reached, the landing's own among them.
  const risen = [...actsAbove(listed), ...found.above.filter((a) => a.listed).map((a) => a.slot)];
  const landing = listed.filter(isLanding);
  const reached = reachedAt([...risen, ...landing.flatMap((s) => (s.position === undefined ? [] : [s.position]))]);
  const fixed = handle.end !== undefined ? highest([BigInt(handle.end), ...risen]) : walks && landing.length > 0 ? reached : undefined;
  // A transaction the handle's `above` names that no lookup found stays there until the final head has passed its slot:
  // the walk's top, below, or under a durable nonce, for which the read makes no walk and proves nothing, the slot the
  // nonce account was read at.
  const unresolved = (final: bigint | undefined) => found.above.filter((a) => a.listed || final === undefined || a.slot > final);
  // The walk's state the handle carries, kept beside the listing's handle so that no block read is read again, with the
  // heads the search has reached.
  const state = walks ? { ...walkOf(handle), began: began.toString(), reached: reached.toString(), ...(fixed === undefined ? {} : { end: fixed.toString() }) } : {};
  // A listing read whole is carried by its newest signature, so that the next call lists only what landed since, and a
  // node that serves a call fewer pages than the whole listing needs still lets the walk go on. A read that makes no
  // walk lists the whole again, the listing its whole search.
  const newest = found.newest === undefined ? {} : { head: found.newest };
  const carried = carry(listed, found.kept, unresolved(finalSlot), ref, query, headSlot);
  // Where the reference states a position, every handle carries what the calls have found; each is bound to the payment.
  const listingAt: SvmCursor | undefined = !found.whole
    ? bound({ ...found.cursor, ...carried, ...state }, ref)
    : walks
      ? bound({ ...newest, ...carried, ...state }, ref)
      : position === undefined || Object.keys(carried).length === 0
        ? undefined
        : bound(carried, ref);
  const listingValue = holdsValue ? valueOf(listed, found.whole, spent) : undefined;
  // With no position at issue the read has no start for a search to prove absence from, and makes no walk: `start`
  // `none`, so that an absence the listing would state is answered `pending`, `absence-unproven` (read-status rule 18).
  // A position above the final head the nonce's read named is `above-head`. The listing shows no history: the walk does.
  const listing: Facts<bigint, Reached, SvmCursor> = {
    seen: ordered(listed, ref),
    ...(listingValue === undefined ? {} : { value: listingValue }),
    search: { whole: found.whole, ...(listingAt === undefined ? {} : { at: listingAt }) },
    history: false,
    ...(found.undecoded.length === 0 ? {} : { undecoded: found.undecoded }),
    ...(found.ended === undefined ? {} : { ended: found.ended }),
    ...(position === undefined ? { start: "none" as const } : aboveFinal ? { start: "above-head" as const } : {}),
  };
  // Under a durable nonce the read makes no walk (above).
  if (ref.position === undefined || !walks || !found.whole) return listing;
  // The listing finds; the walk proves, and shows the history. It runs only where what the listing found leaves absence
  // to state, whatever items the search could not decode stand: such an item holds every answer of absence, never the
  // walk, which can still find the act, and an act found anywhere in the range answers as found (read-status rule 19).
  const asked = fromReference(query as StatusQuery<SvmRef, bigint, Reached, SvmCursor>, position);
  const provisional = decide({ ...listing, history: true }, asked, ledgerAt("full"));
  const open =
    provisional.state === "pending" &&
    (provisional.reason === "absence-unproven" || provisional.reason === "not-found" || provisional.reason === "search-incomplete");
  if (!open) return listing;

  const walked = await walkBlocks(kind, ref, query, reader, ref.position, handle, began, reached, fixed, listed.some((s) => s.consumed));
  // A transaction the walk read in its block, at `finalized` and at the block's slot, stands for one the listing met only
  // above the final head, or whose lookup named no slot.
  const placed = (s: Classified) => s.mark === "finalized" && s.position !== undefined;
  const seen = [
    ...listed.filter((s) => placed(s) || !walked.seen.some((w) => w.transaction === s.transaction)),
    ...walked.seen.filter((w) => !listed.some((s) => s.transaction === w.transaction && placed(s))),
  ];
  const whole = walked.whole;
  let value: Facts<bigint, Reached>["value"];
  if (holdsValue) {
    const base = walked.base;
    value = seen.some((s) => s.consumed)
      ? valueOf(seen, whole, undefined)
      : base === undefined
        ? undefined
        : base.above >= WINDOW
          ? { consumed: false, lapsed: true, mark: "finalized", head: { consumed: false } }
          : { consumed: false, lapsed: false, mark: "finalized", ...(whole && walked.beganHere ? { head: { consumed: false } } : {}) };
  }
  const at: SvmCursor = bound(
    {
      ...newest,
      ...carry(seen, found.kept, unresolved(walked.top === undefined ? undefined : BigInt(walked.top.slot)), ref, query, headSlot),
      began: began.toString(),
      reached: walked.reached.toString(),
      ...(walked.anchor === undefined ? {} : { anchor: walked.anchor }),
      ...(walked.top === undefined ? {} : { top: walked.top }),
      ...(walked.base === undefined ? {} : { base: walked.base }),
      ...(walked.end === undefined ? {} : { end: walked.end.toString() }),
      ...(walked.walk === undefined ? {} : { walk: walked.walk }),
    },
    ref,
  );
  const undecoded = [...found.undecoded, ...walked.undecoded];
  // The walk read whole proves absence from the position to the head it read to: once the message presented can land no
  // more, the fixed end, which a `failed` answer, given only then, states as `through` (read-status rule 25). A position
  // the chain does not bear out proves nothing (`start` `mismatch`; read-status rule 19).
  return {
    seen: ordered(seen, ref),
    ...(value === undefined ? {} : { value }),
    search: { whole, at, proven: whole },
    history: whole,
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(walked.ended === undefined ? {} : { ended: walked.ended }),
    ...(whole && walked.end !== undefined ? { through: walked.end } : {}),
    ...(walked.mismatch ? { start: "mismatch" as const } : {}),
  };
}

/**
 * The transaction the reference names, looked up at `finalized` and at the latest head, classified where it landed;
 * none where neither lookup finds it, or where the reference names none. One that, as the node answered it in the
 * reader's form, does not decode is `unparseable`, the reference naming it by its id.
 */
async function lookUpNamed(kind: SvmActKind, ref: SvmRef, reader: SvmReader, query: SvmQuery): Promise<Classified[] | Unread> {
  if (ref.transaction === undefined) return [];
  const looked = await lookUp(reader, ref.transaction);
  if (isUnread(looked)) return looked;
  if ("undecodable" in looked) return { unreadable: "unparseable" };
  if ("missing" in looked) return [];
  return [await classify(kind, ref, query, ref.transaction, looked.landed, looked.mark, looked.o)];
}

/**
 * What the read observed at coverage `none`, where it makes no search: the transaction the reference names, looked up
 * at `finalized` and at the latest head, is the act whether or not it carries H, placed against the agreement the
 * reference states (`agreedOf`). The read first reads the final head the reader serves, `getSlot` at `finalized`, which a
 * `failed` answer states as `through`. With nothing found, a position at issue above that head is a range the reader has
 * not reached: `pending`, `search-incomplete`, with range left (`start` `above-head`; read-status rules 16 and 19). The value is the signed message, consumed where
 * that transaction landed, whatever its result; where the lookup finds nothing the read holds no value, and, with a
 * position at issue, answers `not-found` where the node shows the history, its first available block at or below the
 * position, and `history-gap` otherwise, since with no search nothing else shows it. With no position at issue, no read
 * shows the history, and the read does not ask for the first available block: a lookup that finds nothing answers
 * `pending`, `absence-unproven` (`start` `none`; read-status rule 18). A named transaction that, as the node answered
 * it in the reader's form, does not decode (`lookUp`) is an item the read could not decode, named, the answer giving no
 * search position: the next call looks the transaction up again. A lookup answered out of the reader's form is
 * `unreadable`, `unparseable`, as one the node rejects is by its reason.
 */
async function observeNamed(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
): Promise<Facts<bigint, Reached, SvmCursor> | Unread> {
  const finalHead = await call(() => reader.slot("finalized"));
  if (isUnread(finalHead)) return finalHead;
  if (typeof finalHead !== "bigint") return { unreadable: "unparseable" };
  const position = ref.position?.number;
  const looked = await lookUp(reader, ref.transaction!);
  if (isUnread(looked)) return looked;
  if ("landed" in looked) {
    const seen = await classify(kind, ref, query, ref.transaction!, looked.landed, looked.mark, looked.o);
    const agreed = await agreedOf(ref, reader, finalHead, seen);
    if ("unreadable" in agreed) return agreed;
    return {
      seen: [agreed.seen],
      ...("bound" in agreed ? { bound: agreed.bound } : {}),
      value: { consumed: looked.mark === "finalized", lapsed: false, mark: "finalized", head: { consumed: true } },
      search: { whole: true },
      history: true,
      through: finalHead,
    };
  }
  if (position !== undefined && position > finalHead) return { seen: [], search: { whole: false }, history: false, start: "above-head" };
  let history = false;
  if (position !== undefined) {
    const first = await call(() => reader.firstAvailableBlock());
    if (isUnread(first)) return first;
    if (typeof first !== "bigint") return { unreadable: "unparseable" };
    history = first <= position;
  }
  const held = { through: finalHead, ...(position === undefined ? { start: "none" as const } : {}) };
  // The lookup is the search at coverage `none`: an answer that does not decode is an item it could not decode, which
  // holds every absence, and the next call looks it up again.
  if ("undecodable" in looked) return { seen: [], search: { whole: true }, history, undecoded: [{ transaction: ref.transaction! }], ...held };
  return { seen: [], search: { whole: true }, history, ...held };
}

/**
 * The place of the agreement a reference at coverage `none` states, read against the final head (read-status rule 7),
 * and `seen`, the opening, with its index in the agreement's slot where it lies there. The agreement's transaction is
 * shown where the lookup finds it at `finalized`, without error, its one LCP memo H's, signed by the reference's payer,
 * no payee's signature its only one. A slot is shown where it is at or below the final head and the node's block there
 * (`getBlock`) has the blockhash stated; under another, the answer is `position-mismatch`. A slot, or a transaction,
 * below the first block the node holds is history it lacks, `history-gap`. Where the opening and the
 * agreement's transaction are in one slot, the block's own order of its transactions places the two (`getBlock`), and
 * where the node answers no block there, nothing does.
 */
async function agreedOf(
  ref: SvmRef,
  reader: SvmReader,
  finalHead: bigint,
  seen: Classified,
): Promise<({ readonly unshown: true } | { readonly bound: Place<bigint> }) & { readonly seen: Classified } | Unread> {
  const a = ref.agreement;
  if (a === undefined) return { ...UNSHOWN, seen };
  if ("position" in a) {
    const { number, hash } = a.position;
    if (number > finalHead) return { ...UNSHOWN, seen };
    const block: unknown = await call(() => reader.block(number, "none"));
    if (isUnread(block)) return block;
    if (isObject(block) && block["noBlock"] === true) {
      // No block at the slot: one the chain skipped, or one the node no longer holds, history it lacks.
      const first: unknown = await call(() => reader.firstAvailableBlock());
      if (isUnread(first)) return first;
      if (typeof first !== "bigint") return { unreadable: "unparseable" };
      return first > number ? { unreadable: "history-gap" } : { ...UNSHOWN, seen };
    }
    if (!isBlock(block) || block.slot !== number) return { unreadable: "unparseable" };
    return block.blockhash === hash ? { bound: { position: number }, seen } : { unreadable: "position-mismatch" };
  }
  const looked = await lookUp(reader, a.transaction);
  if (isUnread(looked)) return looked;
  if ("missing" in looked && ref.position !== undefined) {
    // The node does not show that it holds the history from the position at issue, which the agreement comes after.
    const first: unknown = await call(() => reader.firstAvailableBlock());
    if (isUnread(first)) return first;
    if (typeof first !== "bigint") return { unreadable: "unparseable" };
    if (first > ref.position.number) return { unreadable: "history-gap" };
  }
  if (!("landed" in looked) || looked.mark !== "finalized" || looked.landed.slot === undefined || looked.landed.slot > finalHead) return { ...UNSHOWN, seen };
  const { landed, o } = looked;
  const signed = o.signers.includes(ref.payer) && ref.payer !== ref.payee;
  if ((landed.err !== null && landed.err !== undefined) || !signed || carriedH(o.tx)?.toLowerCase() !== ref.h.toLowerCase()) return { ...UNSHOWN, seen };
  const slot = landed.slot!;
  if (seen.position !== slot || seen.transaction === a.transaction) return { bound: { position: slot, index: null, transaction: a.transaction }, seen };
  // Both in one slot: the block's own order.
  const block: unknown = await call(() => reader.block(slot));
  if (isUnread(block)) return block;
  if (isObject(block) && block["noBlock"] === true) return { bound: { position: slot, index: null }, seen };
  if (!isBlock(block) || block.slot !== slot) return { unreadable: "unparseable" };
  const at = (signature: string): number =>
    block.transactions.findIndex((t) => {
      const x = decodeLanded(t);
      return x !== null && keyString(x.tx.signatures[0]!) === signature;
    });
  const [mine, its] = [at(seen.transaction), at(a.transaction)];
  return { bound: { position: slot, index: its < 0 ? null : its }, seen: mine < 0 ? seen : { ...seen, index: mine } };
}

/** The answer in the read's terms: one that names a transaction met only above the final head names no finality. */
function atMark(answer: StatusAnswer<bigint, Reached, SvmCursor>): SvmStatus {
  if (!("finality" in answer) || answer.finality !== "head") return answer as SvmStatus;
  const { finality: _, ...rest } = answer;
  return rest as SvmStatus;
}

/**
 * The read of a Solana pairing's act, by the profile `read-status`, at the one mark `finalized`. A ref, reader or
 * query of the wrong form (a finality other than `finalized` among them), and, at coverage `full`, a search position
 * not made for this reference's payment (`SvmCursor`), are `unreadable`, `unparseable`, and a reader for another
 * network `chain-mismatch`, each with nothing read; a call rejected before the search is unreadable by `rejectedAs`,
 * and one answered out of the reader's form `unparseable`. A page or a lookup of the search that fails, answers out of
 * the reader's form, or shows that the node does not hold what a listing named ends the search there: where the search
 * moved on from the handle the call began from (`SvmCursor`), `pending`, `search-incomplete`, at that read, an act
 * found answering as found; where it did not, `unreadable` by the read's reason, `history-gap` where the node does not
 * hold what a listing named, unless what was read decides: an act found, `settled` or `pending`, `below-mark`. The
 * named transaction's lookup, made before the search, moves it nowhere (read-status rule 19). At coverage `full` the
 * listing, read whole, proves no absence (`SvmReader.signatures`); where the reference states a position and no
 * durable nonce, and what the listing found leaves absence to state, the walk of the chain's blocks (`walkBlocks`)
 * proves it, read whole, and moves the search on with each block it reads: a block read that fails, answers out of
 * form or holds no block ends the walk at that read, `pending`, `search-incomplete`, where the call read a block, and
 * otherwise `unreadable` by its reason, `history-gap` for a block the chain names that the node does not hold; the
 * first slot of a descent the call begins that the node answers it holds no block for holds the call, `pending`,
 * `search-incomplete`, and is `history-gap` where it is so answered at the position the next call begins from. The
 * walk holds the position at issue to the chain: where the first block above it names another slot or blockhash as its
 * parent than the position states, the answer is `unreadable`, `position-mismatch`, an act found standing (read-status
 * rule 19). The call that first shows that the message presented can land no more fixes the search's end at its own
 * latest head (`SvmCursor.end`); the walk reads to that end and no further, and a `failed` answer states it as
 * `through`. A position at issue above the final head the reader serves is a range the reader has not reached, and
 * answers `pending`, `search-incomplete`, with range left, an act found standing (read-status rules 16 and 19): above
 * the latest head, the read's first call, it looks up the transaction the reference names, makes no search, no walk
 * and no read of the value, and keeps the search position given; above the `finalized` slot the nonce account's read
 * names, or the one the walk's first descent would begin at, the listing, which reads down to the position, finds what
 * it finds, and the walk reads no block. Under a durable nonce the read makes no walk, so that where it would answer
 * `failed` it answers `pending`, `absence-unproven`. With no position at issue the read makes no walk, and has no
 * history to show (`start` `none`): where it would answer `failed`, `not-found` or `history-gap`, or `instrument-live`
 * on a blockhash message, it answers `pending`, `absence-unproven` (read-status rules 18 and 25). At coverage `full`
 * the calls are: `getSlot` at the latest head; for a durable nonce the nonce account at `finalized` and at
 * `confirmed`; the named transaction's lookup; the lookups of the handle's `met`; the search's pages, each asked with
 * `minContextSlot` the highest of the latest head's slot and the nonce account's context slots, and its candidates'
 * lookups; and, where the walk runs, at most `SVM_WALK_CALLS` calls of `getSlot` at `finalized` and `getBlock`. At
 * coverage `none` (`observeNamed`) the calls are `getSlot` at `finalized`, `firstAvailableBlock` where the position at
 * issue is at or below that head, and the named transaction's lookup, and the read makes no search; a `failed` answer
 * states as `through` that `finalized` slot.
 */
export async function svmRead(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
  coverage: "full" | "none" = "full",
): Promise<SvmStatus> {
  if (!isQuery(query) || !isRef(ref)) return unreadable("unparseable");
  if (coverage === "none" && ref.transaction === undefined) return unreadable("unparseable");
  if (!isObject(reader) || !isSolanaNetwork(reader.network)) return unreadable("unparseable");
  if (reader.network !== ref.network) return unreadable("chain-mismatch");
  const facts = coverage === "full" ? await observe(kind, ref, reader, query) : await observeNamed(kind, ref, reader, query);
  if (isUnread(facts)) return unreadable(facts.unreadable);
  const asked = fromReference(query as StatusQuery<SvmRef, bigint, Reached, SvmCursor>, ref.position?.number);
  return atMark(decide(facts, asked, ledgerAt(coverage)));
}

/** The read of a transfer pairing (`x402/exact/solana`, the three MPP charges, `mpp/subscription/solana`). */
export function svmStatus(ref: SvmRef, reader: SvmReader, query: SvmQuery): Promise<SvmStatus> {
  return svmRead("transfer", ref, reader, query);
}

/** The read of a channel opening that carries H (`x402/upto/solana`, `x402/batch-settlement/solana`, `mpp/session/solana/memo`). */
export function svmChannelStatus(ref: SvmRef, reader: SvmReader, query: SvmQuery): Promise<ChannelStatus> {
  return svmRead("channel", ref, reader, query);
}

/**
 * The read of a named channel opening at coverage `none` (`mpp/session/solana/stock`): the opening the reference names
 * is the act, whether or not it carries H, and the read makes no search.
 */
export function svmOpeningStatus(ref: SvmRef, reader: SvmReader, query: SvmQuery): Promise<ChannelStatus> {
  return svmRead("channel", ref, reader, query, "none");
}

// ── the reference ───────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The read keys of a signed transaction: its message digest; the fee payer (static key 0); the buyer: an `open`'s
 * payer where the transaction holds one payment-channels `open` (`theOpen`), else the first signer other than the fee
 * payer, or the fee payer where it signs alone; the fee payer's signature as the transaction id when that slot is
 * signed; and what bounds the message's life: the recent blockhash, or the durable nonce it uses. A message
 * `staticNonce` refuses has no reference.
 */
export async function svmReference(
  network: SolanaNetwork,
  tx: SvmTx,
): Promise<Omit<SvmRef, "h" | "payee"> | Refusal> {
  const fromTable = staticNonce(tx);
  if (fromTable !== null) return fromTable;
  const keys = tx.keys.map(keyString);
  const signers = keys.slice(0, tx.signatures.length);
  const opened: Opened = { tx, keys, signers };
  const open = theOpen(opened)?.open ?? null;
  const feePayer = keys[0]!;
  const payer = open !== null && open.payer !== "" ? open.payer : (signers.find((s) => s !== feePayer) ?? feePayer);
  const digest = await svmDigest(tx);
  const signed = tx.signatures[0]!.some((x) => x !== 0);
  const nonce = durableNonce(tx);
  return {
    network,
    ...(signed ? { transaction: keyString(tx.signatures[0]!) } : {}),
    digest,
    feePayer,
    payer,
    ...(nonce === null ? { blockhash: keyString(tx.blockhash) } : { nonce }),
  };
}

/**
 * Whether two option or challenge objects hold the same members with the same values, members compared in name order
 * and arrays in order, as canonical JSON (RFC 8785) orders them.
 */
export function sameOption(accepted: unknown, option: unknown): boolean {
  return canonical(accepted) === canonical(option);
}

/**
 * An option or `accepted` with the `extra` members named in `mayDiffer` taken out, each where present; a value that is
 * not an object, or whose `extra` is not one, comes back as it is.
 */
function withoutDynamic(o: unknown, mayDiffer: readonly string[]): unknown {
  if (!isObject(o) || !isObject(o.extra)) return o;
  const extra: Record<string, unknown> = { ...o.extra };
  for (const k of mayDiffer) delete extra[k];
  return { ...o, extra };
}

/**
 * An x402 Solana payment's reference: the transaction's keys (`svmReference`), H, the payee of `option`, the option the
 * payment answers (`x402Payee`), and the position at issue `option` states in `extra.legalContextPosition`, its slot
 * and blockhash (`positionOf`), absent where it states none. A presented payment whose `accepted` is not `option`,
 * member for member, is `x402/accepted-not-option`: the payment answers another option, so `option`'s payee is not its
 * payee. The `extra` members named in `mayDiffer`, the scheme's fixed list of values a server writes afresh for each
 * request (the stock server's `dynamicExtraFields` for that scheme), are left out of that comparison on both sides,
 * present or absent; every other member must be equal, `extra.legalContextPosition` among them, which no such list
 * names. The position is read from `option`, the seller's, after that comparison, never from `accepted`; a malformed
 * one is `x402/issue-position-malformed`.
 */
export async function x402SvmReference(
  accepted: PaymentRequirements,
  tx: SvmTx,
  h: AtrHash,
  option: PaymentRequirements,
  mayDiffer: readonly string[],
): Promise<SvmRef | Refusal> {
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameOption(withoutDynamic(accepted, mayDiffer), withoutDynamic(option, mayDiffer))) {
    return refusal("x402/accepted-not-option");
  }
  const stated = optionPosition(option);
  if (isRefusal(stated)) return stated;
  const ref = await svmReference(accepted.network as SolanaNetwork, tx);
  return isRefusal(ref) ? ref : positioned({ ...ref, h, payee }, stated);
}

/**
 * An MPP Solana payment's reference: the transaction's keys, H, the payee of `option`, the challenge the payment
 * answers (`mppPayee`), and the position at issue `option` states in `opaque.legalContextPosition`, its slot and
 * blockhash (`positionOf`), absent where it states none. A credential whose echoed challenge is not `option`, by its
 * `id` and each member MPP binds the id to (`echoesOption`), `opaque` among them, is `mpp/challenge-not-option`. The
 * position is read from `option`, the challenge as issued, after that comparison, never from the echoed challenge; a
 * malformed one is `mpp/issue-position-malformed`.
 */
export async function mppSvmReference(
  echoed: unknown,
  network: SolanaNetwork,
  tx: SvmTx,
  h: AtrHash,
  option: MppChallenge,
): Promise<SvmRef | Refusal> {
  const payee = mppPayee(option);
  if (isRefusal(payee)) return payee;
  const held = echoesOption(echoed, option);
  if (held !== true) return held;
  const stated = challengePosition(option);
  if (isRefusal(stated)) return stated;
  const ref = await svmReference(network, tx);
  return isRefusal(ref) ? ref : positioned({ ...ref, h, payee }, stated);
}

/** A reference with the position at issue its option states, the slot a bigint; the reference as it is where none. */
function positioned(ref: SvmRef, stated: IssuePosition | undefined): SvmRef {
  const position = bigintAtIssue(stated);
  return position === undefined ? ref : { ...ref, position };
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (isObject(v)) {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

// ── recover ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Zero-party recovery: the ATR hash in the landed transaction's one memo, read by `tx`, the transaction's signature, at
 * `finalized`; `option`, the x402 option or MPP challenge the ATR's binding slot holds, must be an object, and no
 * member of it is read. A transaction that landed with an error at `finalized` is `svm/err`; one the read at
 * `confirmed` alone holds, with an error or none, is `svm/not-final`, a read to repeat, since a block not yet finalized
 * can be replaced. A landed wire that does not decode is `svm/unreadable`. An input or option that is not an object,
 * and a `tx` that is not a signature, are `svm/wrong-reader`, with nothing read. One or two calls.
 */
export async function svmRecover(
  input: RecoverInput<SolanaNetwork, PaymentRequirements | MppChallenge>,
  reader: SvmReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(input.option)) return refusal("svm/wrong-reader");
  const tx = await landedTransaction({ network: input.network, transaction: input.tx }, reader);
  if (isRefusal(tx)) return tx;
  const c = svmCarrier(tx);
  return isRefusal(c) ? c : c.h;
}

/**
 * The named transaction, landed without error at `finalized` and decoded. An error the read at `finalized` holds is
 * `svm/err`; a transaction only the read at `confirmed` holds is `svm/not-final`, with an error or none. A landed wire
 * that does not decode is `svm/unreadable`. One or two calls.
 */
export async function landedTransaction(
  ref: { network: SolanaNetwork; transaction: string },
  reader: SvmReader,
): Promise<SvmTx | Refusal> {
  if (!isObject(ref) || !isObject(reader) || reader.network !== ref.network) return refusal("svm/wrong-reader");
  if (!isSignature(ref.transaction)) return refusal("svm/wrong-reader");
  for (const mark of ["finalized", "confirmed"] as const) {
    const read: unknown = await call(() => reader.transaction(ref.transaction, mark));
    if (isUnread(read)) return refusal("svm/unreadable");
    if (isNotFound(read)) continue;
    const answer = read as Record<string, unknown>;
    if (!isObject(read) || !(answer["wire"] instanceof Uint8Array) || !("err" in answer)) return refusal("svm/unreadable");
    if (mark === "confirmed") return refusal("svm/not-final");
    if (answer["err"] !== null && answer["err"] !== undefined) return refusal("svm/err");
    const tx = decodeSvmTx(answer["wire"]);
    return isRefusal(tx) ? refusal("svm/unreadable") : tx;
  }
  return refusal("svm/not-found");
}
