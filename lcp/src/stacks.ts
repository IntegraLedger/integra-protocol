/**
 * Stacks rail pieces: the transaction id, the reader a read goes through, the read of a payment by its origin and the
 * nonce the origin signed, and the zero-party recovery of the ATR hash from a mined transaction.
 *
 * The read searches for H over the origin's nonces. The profile `mpp/charge/usdc/stacks` states the read.
 *
 * @module
 */
import { sha512_256 } from "@noble/hashes/sha2.js";
import { fromRawBytes, type AtrHash } from "./core.js";
import { bytesOf, hexOf, type Hex } from "./evm-abi.js";
import { isObject, normalHash } from "./fields.js";
import { isCanonicalPrincipal } from "./internal/c32.js";
import { bufferArgument, MEMO_PREFIX, memoArgument, originSigned, principalArgument, transferMemo } from "./internal/stacks.js";
import type { AtIssue } from "./internal/position.js";
import {
  decide,
  fromReference,
  type CarriesUndecoded,
  type Facts,
  type Moved,
  type OtherAct,
  type RecoverInput,
  type Seen,
  type StatusAnswer,
  type StatusQuery,
  type Undecoded,
  type UnreadableReason,
} from "./internal/read.js";
import { bigintOrder, isQuery, ledgerOf, UNPARSEABLE } from "./internal/read-ledger.js";
import { checkOf, sealed } from "./internal/search-position.js";
import { STACKS } from "./internal/data/stacks.js";
import { decodeObject, isChallengeShape, type MppChallenge } from "./mpp-challenge.js";
import { refusal, type Refusal } from "./refusal.js";
import type { PaymentRequirements } from "./x402.js";
export type { AtIssue } from "./internal/position.js";

/** CAIP-2: `stacks:1` (mainnet), `stacks:2147483648` (testnet). */
export type StacksNetwork = `stacks:${string}`;

/**
 * The largest Stacks transaction lcp decodes, in bytes: 16,384. A credential carries the transaction whole, and no
 * Stacks specification lcp reads bounds a transaction's size below a block's, so lcp bounds the work of decoding one.
 */
export const MAX_STACKS_TX_BYTES = 16_384;

/**
 * The most of an origin's nonces one read searches for H: 32. The search covers every nonce the origin used after the
 * position it starts from, which a busy origin makes long, so one read reads at most these and answers
 * `search-incomplete` with the next nonce to read, from which the next read resumes.
 */
export const MAX_SEARCH_NONCES = 32;

/**
 * The most transactions a Stacks block holds: 41,943. A leader sends at most `MAX_EPOCH_SIZE`, 2 MiB, of transactions
 * in its tenure, a limit block validation applies as it adds each transaction (stacks-core 4.0.5, d736ba0:
 * stackslib/src/chainstate/stacks/mod.rs:518-519, stackslib/src/chainstate/nakamoto/miner.rs:793, reached from
 * stackslib/src/net/api/postblock_proposal.rs:740-748), and every transaction serializes at least 50 bytes: its
 * version, chain id, authorization flag, the origin's hash mode, signer, nonce and fee, anchor mode, post-condition
 * mode, its post-conditions' length and its payload's type (stacks-codec/src/transaction.rs:3084-3091; each spending
 * condition's first four, :805-818, :997-1010, :1186-1199). The lookup's fallback reads every page of 50 a block's
 * `total` names, across calls where a read stops it (the search's position carries the page), so a valid block is
 * always read whole; a `total` above this is an answer no block gives.
 */
const MAX_BLOCK_TXS = Math.floor((2 * 1024 * 1024) / 50);
/**
 * The most pages of 50 of an origin's transactions the scan for nonce 0 reads: 4. It bounds that scan's work and
 * stops no read: past them, the fallback finds the transaction in its block.
 */
const MAX_ORIGIN_PAGES = 4;

/**
 * The Bitcoin blocks, the anchoring block among them, that make a Stacks block final: 6. Stacks' documentation names
 * no depth (*Bitcoin Finality*, *Bitcoin Reorgs*), and 6 is Bitcoin's common one.
 */
const BITCOIN_FINALITY = 6n;

/**
 * SHA-512/256 of a transaction's whole consensus serialization, as `0x` and lowercase hex. Throws TypeError when `wire`
 * is not a `Uint8Array`.
 */
export function stacksTxid(wire: Uint8Array): Hex {
  return hexOf(sha512_256(wire));
}

/** A `fungible_token_asset` event of `asset_event_type` `transfer`, as the API lists it among a transaction's events. */
export interface StacksAssetEvent {
  /** `event_index`: its place among the transaction's events, as the endpoint lists them. */
  index: number;
  /** `asset.asset_id`: the token's contract, `::` and the token's name. */
  assetId: string;
  sender: string;
  recipient: string;
  amount: bigint;
}

/**
 * A mined transaction as the Stacks Blockchain API reports it (`GET /extended/v1/tx/<id>`, stacks-blockchain-api 9.9.0
 * `src/api/schemas/v1/entities/transactions.ts`). `raw` is the transaction's bytes (`GET /extended/v1/tx/<id>/raw`),
 * or null where the reader does not read them.
 */
export interface StacksLanded {
  mined: true;
  /** `tx_id`. */
  txid: Hex;
  /** `canonical`: the block is on the canonical chain. */
  canonical: boolean;
  /** `is_unanchored`: in a microblock no anchor block has confirmed, so no block places it. */
  unanchored: boolean;
  status: "success" | "abort_by_response" | "abort_by_post_condition" | "problematic_skipped";
  /** `sender_address` and `nonce`: the origin, never the sponsor. */
  sender: { address: string; nonce: bigint };
  /** `sponsor_address`, or null for a standard authorization. */
  sponsor: string | null;
  blockHeight: bigint;
  /** The contract call, with each argument's consensus serialization as `0x` hex; null for any other payload. */
  call: { contractId: string; functionName: string; args: readonly Hex[] } | null;
  /** A token transfer's `recipient_address`, `amount` and 34-byte `memo` as `0x` hex; null for any other payload. */
  transfer: { recipient: string; amount: bigint; memo: Hex } | null;
  /** Its `fungible_token_asset` `transfer` events. */
  events: readonly StacksAssetEvent[];
  raw: Uint8Array | null;
}

/** An unmined transaction: `pending`, or one of the `dropped_…` states. It decides nothing. */
export interface StacksMempool {
  mined: false;
  status: string;
}

/** A transaction as a list of the API's names it: its id, its origin and its nonce. */
export interface StacksListed {
  txid: Hex;
  sender: string;
  nonce: bigint;
}

/** A page of a list, with the count the list holds in all (`total`). */
export interface StacksPage {
  results: readonly StacksListed[];
  total: number;
}

/**
 * Bounded reads of one network's Stacks Blockchain API, stacks-blockchain-api 9.9.0's routes. Any failure rejects, for
 * example with `ReaderError` from `@integraledger/lcp/evm`: one of kind `too-large` reads as `too-large`, one of kind
 * `malformed` as `unparseable`, and any other rejection as `transport`, except one inside the search for H once the
 * search has moved past the position it started from, which holds the search there (`stacksStatus`). A route that
 * answers 404 for a height it does not know answers `{ unknownHeight: true }`, which is never absence.
 */
export interface StacksReader {
  readonly network: StacksNetwork;
  /**
   * `GET /extended`: the chain tip the indexer serves, `chain_tip`: its Stacks block height, its index block hash, and
   * the Bitcoin block height.
   */
  tip(): Promise<{ height: bigint; burnHeight: bigint; indexBlockHash: Hex }>;
  /** `GET /extended/v1/tx/<id>` with its events, and its bytes; `notFound` where the API does not know it. */
  transaction(txid: Hex): Promise<StacksLanded | StacksMempool | { notFound: true }>;
  /**
   * `GET /v2/accounts/<principal>?proof=0&tip=<tip>`, `tip` the index block hash of a block as 64 hex digits in lower
   * case with no `0x`, which the read gives as the request takes it: stacks-core takes any other text as no `tip` and
   * answers from its latest block instead, without saying so (stacks-core 4.0.5, `stackslib/src/net/httpcore.rs`,
   * `TipRequest::from`). It is the Stacks node's own read of the account in the state of that block, which the API
   * serves from the node it runs on: `nonce`, the next nonce the account takes, 0 where the state holds no entry for
   * it. `unknownTip` where the node answers 404, as it does for a block it does not hold, which is never absence. The
   * read asks it at the chain tip, and at the block the position at issue names.
   */
  accountNonce(principal: string, tip: string): Promise<{ nonce: bigint } | { unknownTip: true }>;
  /**
   * `GET /extended/v1/address/<principal>/nonces?block_height=<height>`: `last_executed_tx_nonce` at that height, the
   * greatest nonce of the transactions the API indexed at or below it, null where it indexed none.
   */
  lastNonce(principal: string, height: bigint): Promise<{ nonce: bigint | null } | { unknownHeight: true }>;
  /** `GET /extended/v1/tx/?from_address=<principal>&nonce=<nonce>`: the results, each by its id, origin and nonce. */
  byNonce(principal: string, nonce: bigint): Promise<readonly StacksListed[]>;
  /** `GET /extended/v1/tx/?from_address=<principal>&order=asc&limit=50&offset=<offset>`: a page of the origin's transactions. */
  byOrigin(principal: string, offset: number): Promise<StacksPage>;
  /** `GET /extended/v1/tx/block_height/<height>?limit=50&offset=<offset>`: a page of a block's transactions. */
  inBlock(height: bigint, offset: number): Promise<StacksPage | { unknownHeight: true }>;
  /**
   * The Bitcoin height of the burn block of the first tenure that starts after the tenure of the Stacks block at
   * `height` and builds on it, read from the tenures the indexer lists with their burn blocks; null where it lists none
   * yet.
   */
  nextTenureBurn(height: bigint): Promise<bigint | null>;
}

/**
 * The read keys of a Stacks payment: its network, the origin and the nonce it signed as a decimal string, the payee,
 * the recipient of the challenge the payment answers, for the read's two party tests, each a principal as a Stacks node
 * writes it (the API's spelling, which the read compares as written), `signed`, the digest of what the
 * origin signed (`0x` and 64 hex digits), the member `presented` compares, `transaction`, the id of a standard
 * authorization's transaction, which is a hint the read takes first, and `position`, the position at issue. A sponsored
 * transaction's id is fixed only by the sponsor's signature, so its reference names none.
 */
export interface StacksRef {
  network: StacksNetwork;
  payee: string;
  origin: string;
  nonce: string;
  signed: Hex;
  transaction?: Hex;
  /**
   * The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a
   * Stacks block height and that block's `index_block_hash`, `0x` and 64 hex digits in lower case. The pairing's
   * `reference` takes it from that challenge alone; absent where it states none, and the read then has no position at
   * issue. The read starts its search for H at the nonce the node reads for the origin in the state of the block that
   * hash names, which a node that holds no such block refuses: so one read both gives the start and holds the position
   * to the ledger.
   */
  readonly position?: AtIssue<bigint, Hex>;
}

/**
 * The search's position: `nonce`, the next of the origin's nonces to read. Where the lookup's fallback was finding
 * that nonce's transaction, `low` and `high` are the heights between which, both included, lies the first block at
 * which the origin's last executed nonce reaches it; once they are one block, `page` is the next of that block's pages
 * of 50 transactions to read, every page before it read (absent for the first), and `found` the origin's transaction
 * at the nonce where a page read holds one, which the next call reads first, a read of it that fails ending that call
 * at this position (the profile `read-status`, rule 19); where that read shows it no longer deciding at the nonce, as a
 * reorganisation that moves it off the canonical chain makes it, the block is no longer one the nonce is known to pass
 * at, and that call finds the nonce's transaction again from the nonce's lookup (`stacksStatus`). `undecoded` holds the
 * transactions the search could not decode, by their ids, which `decide` writes (rule 19), so that each later call
 * names them again.
 *
 * A Stacks block below Bitcoin finality can be replaced, so a nonce whose transaction was not at `bitcoin` when the
 * search read it is not passed for good, and neither is one whose transaction no lookup found: `again` is the lowest
 * such nonce, from which the search reads on once it has read to `to`, the last nonce of its pass; and `acts` the
 * transactions it found that carry H, the payer's own, below that mark, each with the height of its block, which the
 * next call reads again before anything else, so that a search never loses an act it found. `end` is the search's fixed
 * end, which the first call that read the transaction at the signed nonce at `bitcoin`, by which the payment presented
 * can no longer land, fixed: the last nonce the origin had taken at that call's tip, and that tip's height.
 *
 * `from` is the first nonce of the search, the one it starts at with no search position, and `check` the digest of the
 * payment's keys and of every other member here, `undecoded` among them (`checkOf`): a position of another payment's
 * search, one of a search that started at another nonce, or one a writer changed, an item dropped from its `undecoded`
 * among them, is `unparseable`.
 */
export interface StacksCursor extends CarriesUndecoded {
  readonly check: Hex;
  readonly from: bigint;
  readonly nonce: bigint;
  readonly low?: bigint;
  readonly high?: bigint;
  readonly page?: number;
  readonly found?: Hex;
  readonly again?: bigint;
  readonly to?: bigint;
  readonly acts?: readonly { readonly transaction: Hex; readonly block: bigint }[];
  readonly end?: { readonly nonce: bigint; readonly height: bigint };
}

/** The place in a search a read inside it is held at: the nonce, and the progress of that nonce's fallback. */
type StacksPlace = Pick<StacksCursor, "nonce" | "low" | "high" | "page" | "found">;

/** A search position as the read builds it, before the answer seals it (`answered`). */
type Unsealed = Omit<StacksCursor, "check">;

/**
 * The answer of `stacksStatus`, as the profile `read-status` gives it. Its marks are `block` and `bitcoin`, in that
 * order, its position the block height, its search position a `StacksCursor`, and a transfer's place the index of its
 * event among the transaction's events, or `payload` for an STX token transfer.
 */
export type StacksStatus = StatusAnswer<bigint, StacksMark, StacksCursor>;

/** A Stacks mark: the block (`block`), and Bitcoin finality (`bitcoin`), the final one. */
export type StacksMark = "block" | "bitcoin";
const MARKS: readonly StacksMark[] = ["block", "bitcoin"];

/** What `stacksStatus` takes beside the reference and the reader. */
export type StacksQuery = StatusQuery<StacksRef, bigint, StacksMark, StacksCursor>;

const NONCE = /^(?:0|[1-9][0-9]{0,19})$/;
const NONCE_LIMIT = 1n << 64n;
/** A standard principal as c32check writes it: `S`, the version and the checked hash160, 28 to 41 characters in all. */
const PRINCIPAL = /^S[0-9A-HJKMNP-TV-Z]{27,40}$/;
/** A contract principal: a standard principal, `.` and a Clarity contract name of at most 128 characters. */
const CONTRACT = /^S[0-9A-HJKMNP-TV-Z]{27,40}\.[a-zA-Z][a-zA-Z0-9_-]{0,127}$/;
const PAGE = 50;
const INCLUDED = new Set(["success", "abort_by_response", "abort_by_post_condition"]);
const STATUSES = new Set([...INCLUDED, "problematic_skipped"]);

/** H from a memo argument that is `(some <32-byte buffer>)`, or null. */
function memoHash(arg: unknown): AtrHash | null {
  if (typeof arg !== "string" || arg.length !== MEMO_PREFIX.length + 64) return null;
  if (arg.slice(0, MEMO_PREFIX.length).toLowerCase() !== MEMO_PREFIX) return null;
  const raw = bytesOf(`0x${arg.slice(MEMO_PREFIX.length)}`);
  return raw === undefined ? null : fromRawBytes(raw);
}

/** A read that established nothing, with its reason. */
type Unread = { readonly unreadable: UnreadableReason };
const unread = (unreadable: UnreadableReason): Unread => ({ unreadable });
const isUnread = (v: unknown): v is Unread => isObject(v) && typeof v["unreadable"] === "string";

/**
 * The reason a rejected read gives: a `ReaderError` of kind `too-large` is `too-large`, one of kind `malformed`
 * `unparseable`, and any other rejection `transport`.
 */
function rejectedAs(e: unknown): UnreadableReason {
  if (!isObject(e) || e["name"] !== "ReaderError") return "transport";
  return e["kind"] === "too-large" ? "too-large" : e["kind"] === "malformed" ? "unparseable" : "transport";
}

async function call<T>(f: () => Promise<T>): Promise<T | Unread> {
  try {
    return await f();
  } catch (e) {
    return unread(rejectedAs(e));
  }
}

/** The reference, checked: undefined where a member is not of its form. `position`, its position at issue. */
interface Keys {
  network: string;
  payee: string;
  origin: string;
  nonce: bigint;
  signed: Hex;
  hint: Hex | undefined;
  h: AtrHash;
  position: AtIssue<bigint, Hex> | undefined;
}

/** The keys of the payment a search is for, to which its positions are bound (`StacksCursor.check`). */
const keysFor = (k: Keys): readonly unknown[] => [k.network, k.payee, k.origin, k.nonce, k.signed, k.h, k.position?.number, k.position?.hash];

/** A Stacks block's `index_block_hash` as the position at issue spells it: `0x` and 64 hex digits in lower case. */
const INDEX_BLOCK_HASH = /^0x[0-9a-f]{64}$/;

/** A position at issue of the form a Stacks reference carries: a height below 2^64 and an `index_block_hash`. */
function isStacksPosition(p: unknown): p is AtIssue<bigint, Hex> {
  if (!isObject(p)) return false;
  const { number, hash } = p as { number?: unknown; hash?: unknown };
  return typeof number === "bigint" && number >= 0n && number < NONCE_LIMIT && typeof hash === "string" && INDEX_BLOCK_HASH.test(hash);
}

function keysOf(ref: unknown): Keys | undefined {
  if (!isObject(ref)) return undefined;
  const { network, payee, origin, nonce, signed, transaction, h, position } = ref;
  if (typeof network !== "string" || typeof payee !== "string" || !isCanonicalPrincipal(payee)) return undefined;
  if (typeof origin !== "string" || !PRINCIPAL.test(origin) || !isCanonicalPrincipal(origin)) return undefined;
  if (typeof nonce !== "string" || !NONCE.test(nonce)) return undefined;
  const n = BigInt(nonce);
  const hh = normalHash(h);
  if (n >= NONCE_LIMIT || hh === null) return undefined;
  const s = normalHash(signed);
  const hint = transaction === undefined ? undefined : normalHash(transaction);
  if (s === null || hint === null) return undefined;
  if (position !== undefined && !isStacksPosition(position)) return undefined;
  return { network, payee, origin, nonce: n, signed: s as Hex, hint: hint as Hex | undefined, h: hh, position };
}

/** True for an answer of `StacksLanded`'s shape. */
function isLanded(v: unknown): v is StacksLanded {
  if (!isObject(v) || v["mined"] !== true || typeof v["status"] !== "string" || !STATUSES.has(v["status"])) return false;
  if (normalHash(v["txid"]) === null || typeof v["canonical"] !== "boolean" || typeof v["unanchored"] !== "boolean") return false;
  const sender = v["sender"];
  if (!isObject(sender) || typeof sender["address"] !== "string" || typeof sender["nonce"] !== "bigint") return false;
  if (v["sponsor"] !== null && typeof v["sponsor"] !== "string") return false;
  if (typeof v["blockHeight"] !== "bigint") return false;
  if (!(v["raw"] === null || v["raw"] instanceof Uint8Array)) return false;
  const c = v["call"];
  if (c !== null) {
    if (!isObject(c) || typeof c["contractId"] !== "string" || typeof c["functionName"] !== "string") return false;
    const args = c["args"];
    if (!Array.isArray(args) || !args.every((a) => typeof a === "string")) return false;
  }
  const t = v["transfer"];
  if (t !== null) {
    if (!isObject(t) || typeof t["recipient"] !== "string" || typeof t["amount"] !== "bigint" || typeof t["memo"] !== "string") {
      return false;
    }
  }
  const events = v["events"];
  return (
    Array.isArray(events) &&
    events.every(
      (e) =>
        isObject(e) &&
        Number.isSafeInteger(e["index"]) &&
        typeof e["assetId"] === "string" &&
        typeof e["sender"] === "string" &&
        typeof e["recipient"] === "string" &&
        typeof e["amount"] === "bigint",
    )
  );
}

/** True for an answer of `StacksMempool`'s shape. */
function isMempool(v: unknown): v is StacksMempool {
  return isObject(v) && v["mined"] === false && typeof v["status"] === "string";
}

function isListed(v: unknown): v is StacksListed {
  return isObject(v) && normalHash(v["txid"]) !== null && typeof v["sender"] === "string" && typeof v["nonce"] === "bigint";
}

function isPage(v: unknown): v is StacksPage {
  return isObject(v) && Array.isArray(v["results"]) && v["results"].every(isListed) && Number.isSafeInteger(v["total"]);
}

const unknownHeight = (v: unknown): boolean => isObject(v) && v["unknownHeight"] === true;

/** The transaction by its id: landed, or null where it is unmined or unknown. */
async function landedTx(reader: StacksReader, txid: Hex): Promise<StacksLanded | null | Unread> {
  const t = await call(() => reader.transaction(txid));
  if (isUnread(t)) return t;
  if (isLanded(t)) return normalHash(t.txid) === normalHash(txid) ? t : unread("unparseable");
  if (isMempool(t) || (isObject(t) && t["notFound"] === true)) return null;
  return unread("unparseable");
}

/**
 * The next nonce the account takes in the state of the block `tip` names, by the node's read of the account; `unknown`
 * where the node does not hold that block.
 */
async function nextNonce(reader: StacksReader, principal: string, tip: Hex): Promise<bigint | "unknown" | Unread> {
  // The hash as the request takes it: a node answers any other text, one with `0x` among them, from its latest block.
  const n = await call(() => reader.accountNonce(principal, tip.slice(2)));
  if (isUnread(n)) return n;
  if (isObject(n) && (n as Record<string, unknown>)["unknownTip"] === true) return "unknown";
  const nonce: unknown = isObject(n) ? (n as Record<string, unknown>)["nonce"] : undefined;
  return typeof nonce !== "bigint" || nonce < 0n || nonce >= NONCE_LIMIT ? unread("unparseable") : nonce;
}

/** The last nonce the API indexed for the principal at `height`; `history-gap` where the route does not know it. */
async function lastNonce(reader: StacksReader, principal: string, height: bigint): Promise<bigint | null | Unread> {
  const n = await call(() => reader.lastNonce(principal, height));
  if (isUnread(n)) return n;
  if (unknownHeight(n)) return unread("history-gap");
  const nonce: unknown = isObject(n) ? (n as Record<string, unknown>)["nonce"] : undefined;
  return nonce === null || typeof nonce === "bigint" ? nonce : unread("unparseable");
}

/** Whether a landed transaction is the origin's, at the nonce, on the canonical chain and included. */
const decidesAt = (t: StacksLanded, origin: string, nonce: bigint): boolean =>
  t.canonical && INCLUDED.has(t.status) && t.sender.address === origin && t.sender.nonce === nonce;

/**
 * Where a read inside the lookup of a nonce ended it: `held`, the position from which the next call reads it again,
 * the read's reason, and the transactions that decide at the nonce where the pages read hold two, an answer no chain
 * gives, which the search names as items it could not decode. `missing` where every read was made and none found a
 * transaction at a nonce the node names executed (`history-gap`).
 */
type Held = { readonly held: StacksPlace; readonly unreadable: UnreadableReason; readonly undecodable: readonly Hex[]; readonly missing?: true };
const isHeld = (v: unknown): v is Held => isObject(v) && isObject(v["held"]);

/** The origin's transaction at a nonce, and the position from which the next call finds it again. */
type Found = { readonly landed: StacksLanded; readonly at: StacksPlace };

/** The fallback's progress at a nonce, as the search's position carries it. */
type Reach = Pick<StacksPlace, "page" | "found"> & { readonly low: bigint; readonly high: bigint };

/**
 * The origin's transaction at `nonce` on the canonical chain, included: by the lookup by origin and nonce, or for nonce
 * 0, which the route does not filter, by a scan of the origin's transactions in ascending order; then, where neither
 * finds it, by the fallback, a bisection on the origin's nonce by block height from `low` to the tip and a read of the
 * block where the nonce passes it. With `reach`, the fallback's progress an earlier call made, the read resumes it,
 * reading first the transaction an earlier call's page of that block held (`found`), before the block's pages: a read
 * of it that fails, or that the API answers it does not know or holds unmined (`history-gap`), an earlier page having
 * listed it in that block and its read having shown it included, ends it at the position `reach` gives, still carrying
 * it (the profile `read-status`, rule 19), until that block is at the final mark (`markAt`), which shows it gone. One the API now answers that no longer decides at the nonce, as a
 * reorganisation that moves it off the canonical chain makes it, shows that the block is no longer one the nonce is
 * known to pass at, and the nonce's transaction can land again, in another block or not yet: the read then finds it
 * as with no `reach`, by the lookup, then the fallback's bisection from `low` to the tip, never reading that
 * transaction again in the call. A lookup or scan answer naming another origin's transaction, or another nonce's for a
 * nonce other than 0, is not the route's documented answer and proves nothing. Every result is read: two that decide
 * at the one nonce are an answer no chain gives, named as undecodable, never one of them taken. A read that fails ends
 * it, held where the next call reads it again: a transaction whose answer is out of the reader's form among them,
 * which is no item the search could not decode, so that a transaction an endpoint answered so once is read again (the
 * profile `read-status`, rule 19).
 */
async function transactionAt(
  reader: StacksReader,
  origin: string,
  nonce: bigint,
  low: bigint,
  tip: bigint,
  markAt: (height: bigint) => Promise<StacksMark | Unread>,
  reach?: Reach,
): Promise<Found | Undecodable | Held> {
  /** The transaction at the nonce this call read before the lookup, by its id: the position's `found`. */
  const read = new Map<string, StacksLanded>();
  if (reach !== undefined) {
    const carried = reach.found;
    if (carried === undefined) return fallback(reader, origin, nonce, low, tip, reach);
    // The transaction an earlier call's page held, which the position given carries, read first for what it is now: a
    // read of it that fails ends the search at the position the call began from, which still carries it, however far
    // the block's pages would move it on (the profile `read-status`, rule 19). An earlier page listed it in this block
    // and its read showed it included, so the API answering that it does not know it, or holds it unmined, shows it
    // does not hold what the read asks, `history-gap`.
    const given: StacksPlace = { nonce, ...reach };
    const t = await landedTx(reader, carried);
    if (isUnread(t)) return { held: given, unreadable: t.unreadable, undecodable: [] };
    if (t === null) {
      // Nothing found shows the transaction gone only once the final mark has passed the block it was in: below it, an
      // endpoint behind that block answers the same.
      const mark = await markAt(reach.high);
      if (isUnread(mark)) return { held: given, unreadable: mark.unreadable, undecodable: [] };
      if (mark !== LEDGER.final) return { held: given, unreadable: "history-gap", undecodable: [] };
    } else {
      read.set(carried, t);
      if (decidesAt(t, origin, nonce)) return fallback(reader, origin, nonce, low, tip, reach, read);
    }
    // It no longer decides at the nonce, as one a reorganisation moved off the canonical chain: the block the range
    // narrowed to is no longer one the nonce is known to pass at, and the nonce's transaction can land again, in
    // another block or not yet. The lookup starts again, as with no position inside the nonce, and that transaction,
    // read, is not read again.
  }
  const hold = (unreadable: UnreadableReason): Held => ({ held: { nonce }, unreadable, undecodable: [] });
  let ids: Hex[];
  if (nonce === 0n) {
    ids = [];
    for (let page = 0; page < MAX_ORIGIN_PAGES; page++) {
      const p = await call(() => reader.byOrigin(origin, page * PAGE));
      if (isUnread(p)) return hold(p.unreadable);
      if (!isPage(p)) return hold("unparseable");
      if (p.results.some((r) => r.sender !== origin)) {
        ids = [];
        break;
      }
      ids.push(...p.results.filter((r) => r.nonce === 0n).map((r) => r.txid));
      if (p.results.some((r) => r.nonce > 0n) || (page + 1) * PAGE >= p.total) break;
    }
  } else {
    const l = await call(() => reader.byNonce(origin, nonce));
    if (isUnread(l)) return hold(l.unreadable);
    if (!Array.isArray(l) || !l.every(isListed)) return hold("unparseable");
    ids = l.every((r) => r.sender === origin && r.nonce === nonce) ? l.map((r) => r.txid) : [];
  }
  const deciding = new Map<string, StacksLanded>();
  for (const id of ids) {
    if (read.has(normalHash(id)!)) continue;
    const t = await landedTx(reader, id);
    if (isUnread(t)) return hold(t.unreadable);
    if (t !== null && decidesAt(t, origin, nonce)) deciding.set(normalHash(t.txid)!, t);
  }
  const one = decided(deciding);
  if (one === undefined) return fallback(reader, origin, nonce, low, tip, undefined, read);
  return isUndecodable(one) ? one : { landed: one, at: { nonce } };
}

/**
 * The one transaction that decides at a nonce, from every result read there: undecodable where two decide, naming
 * them; undefined where none decides.
 */
function decided(deciding: ReadonlyMap<string, StacksLanded>): StacksLanded | Undecodable | undefined {
  if (deciding.size > 1) return { undecodable: [...deciding.keys()] as Hex[] };
  return deciding.values().next().value;
}

/** Transactions a lookup named that the read cannot take as the one at the nonce, by their ids: two that decide at it. */
type Undecodable = { readonly undecodable: readonly Hex[] };
const isUndecodable = (v: unknown): v is Undecodable => isObject(v) && Array.isArray(v["undecodable"]) && !isHeld(v);

/**
 * The lookup's fallback: the first block at which the origin's last nonce reaches `nonce`, and its transaction there,
 * every page of that block read. The bisection starts at `low`, or at height 1 where the nonce at `low` already reaches
 * `nonce`, the transaction being at or before it; with `reach`, it resumes from the range, or the block's page, an
 * earlier call reached. `read` holds the transactions at the nonce this call already read, by their ids, each read once
 * a call: the one an earlier call's page held (`found`), read first, deciding at the nonce where the fallback resumes
 * from `reach`, and deciding nothing where the lookup started again (`transactionAt`); one that decides there counts as
 * one a page read holds. A read that fails ends it, held at the range or the page reached, from which the next call
 * reads on, the transaction a page read held carried as `found`; a block read whole with no transaction at the nonce
 * is held at its last page, which the next call reads again.
 */
async function fallback(
  reader: StacksReader,
  origin: string,
  nonce: bigint,
  low: bigint,
  tip: bigint,
  reach?: Reach,
  read: ReadonlyMap<string, StacksLanded> = new Map(),
): Promise<Found | Undecodable | Held> {
  let lo: bigint;
  let hi: bigint;
  const ranged = (unreadable: UnreadableReason): Held => ({ held: { nonce, low: lo, high: hi }, unreadable, undecodable: [] });
  if (reach === undefined) {
    const top = await lastNonce(reader, origin, tip);
    if (isUnread(top)) return { held: { nonce }, unreadable: top.unreadable, undecodable: [] };
    if (top === null || top < nonce) return { held: { nonce }, unreadable: "history-gap", undecodable: [], missing: true };
    lo = low < 1n ? 1n : low;
    hi = tip;
    if (lo > 1n && lo < hi) {
      const n = await lastNonce(reader, origin, lo);
      if (isUnread(n)) {
        lo = 1n;
        return ranged(n.unreadable);
      }
      if (n !== null && n >= nonce) lo = 1n;
    }
  } else {
    lo = reach.low;
    hi = reach.high;
  }
  while (lo < hi) {
    const mid = lo + (hi - lo) / 2n;
    const n = await lastNonce(reader, origin, mid);
    if (isUnread(n)) return ranged(n.unreadable);
    if (n !== null && n >= nonce) hi = mid;
    else lo = mid + 1n;
  }
  const block = hi;
  const deciding = new Map<string, StacksLanded>();
  const met = new Set<string>();
  for (const [id, t] of read) {
    met.add(id);
    if (decidesAt(t, origin, nonce)) deciding.set(id, t);
  }
  /** The transactions at the nonce that decide there: those the pages read hold, and the one read before them. */
  const candidates = (): Hex[] => [...(deciding.keys() as Iterable<Hex>)];
  /** The position at a page of the block, with the one transaction at the nonce the pages read hold, where one does. */
  const at = (page: number): StacksPlace => {
    const found = candidates();
    return { nonce, low: block, high: block, ...(page === 0 ? {} : { page }), ...(found.length === 1 ? { found: found[0]! } : {}) };
  };
  // Two transactions at the nonce are an answer no chain gives, named as items the read could not decode.
  const held = (page: number, unreadable: UnreadableReason, missing = false): Held => ({
    held: at(page),
    unreadable,
    undecodable: candidates().length > 1 ? candidates() : [],
    ...(missing ? { missing: true as const } : {}),
  });
  let page = reach?.page ?? 0;
  // Every page the block's `total` names, which no block holds more than `MAX_BLOCK_TXS` of, so the loop ends.
  for (; ; page++) {
    const p = await call(() => reader.inBlock(block, page * PAGE));
    if (isUnread(p)) return held(page, p.unreadable);
    if (unknownHeight(p)) return held(page, "history-gap");
    if (!isPage(p) || p.total > MAX_BLOCK_TXS) return held(page, "unparseable");
    for (const r of p.results) {
      if (r.sender !== origin || r.nonce !== nonce) continue;
      const id = normalHash(r.txid) as Hex;
      if (met.has(id)) continue;
      const t = await landedTx(reader, r.txid);
      if (isUnread(t)) return held(page, t.unreadable);
      met.add(id);
      if (t !== null && decidesAt(t, origin, nonce)) deciding.set(id, t);
    }
    if ((page + 1) * PAGE >= p.total) break;
  }
  const one = decided(deciding);
  if (one === undefined) return held(page, "history-gap", true);
  return isUndecodable(one) ? one : { landed: one, at: at(page) };
}

/** The read's view of a landed transaction against the reference and the query, as `decide` takes it. */
interface Classified {
  seen: Seen<bigint, StacksMark>;
  landed: StacksLanded;
}

/** The forms a landed transaction carries H in: the pairing's own (`same`), another (`other`), or none. */
function carriage(t: StacksLanded, k: Keys): "same" | "other" | "none" {
  const memo = memoArgument(k.h);
  const stx = transferMemo(k.h);
  const buffer = bufferArgument(k.h);
  const c = t.call;
  if (c !== null && c.functionName === "transfer" && c.args[3]?.toLowerCase() === memo) return "same";
  if (t.transfer !== null && t.transfer.memo.toLowerCase() === stx) return "same";
  if (c !== null && c.args.some((a) => a.toLowerCase() === memo || a.toLowerCase() === buffer)) return "other";
  return "none";
}

/**
 * What a landed transaction moved, each transfer named by the transaction and its place: each transfer event of the
 * called contract's token, by its event index, or an STX token transfer, the transaction's own payload, `payload`.
 */
function movedOf(t: StacksLanded): Moved[] {
  const transaction = normalHash(t.txid)!;
  if (t.transfer !== null) {
    return [{ asset: "STX", amount: t.transfer.amount.toString(), to: t.transfer.recipient, transaction, place: "payload" }];
  }
  if (t.call === null) return [];
  const contract = t.call.contractId;
  return t.events
    .filter((e) => e.assetId.startsWith(`${contract}::`))
    .map((e) => ({ asset: e.assetId, amount: e.amount.toString(), to: e.recipient, transaction, place: e.index }));
}

/** The accounts a transaction names against the payee: the payee's where one is the payee, none where it names none. */
function accountOf(named: readonly (string | undefined)[], payee: string): Seen<bigint, StacksMark>["account"] {
  const accounts = named.filter((a): a is string => a !== undefined);
  return accounts.length === 0 ? "none" : accounts.includes(payee) ? "payee" : "other";
}

/** The account a transaction included with a failed result would have paid: a `transfer` call's recipient, or an STX transfer's. */
function intended(t: StacksLanded): (string | undefined)[] {
  if (t.transfer !== null) return [t.transfer.recipient];
  if (t.call !== null && t.call.functionName === "transfer" && t.call.args[2] !== undefined) return [principalArgument(t.call.args[2])];
  return [];
}

/** The read's mark of a transaction's block: `bitcoin` once 6 Bitcoin blocks stand on the block that anchors it. */
async function markOf(reader: StacksReader, height: bigint, burnTip: bigint): Promise<StacksMark | Unread> {
  const b = await call(() => reader.nextTenureBurn(height));
  if (isUnread(b)) return b;
  if (b !== null && typeof b !== "bigint") return unread("unparseable");
  return b !== null && burnTip - b >= BITCOIN_FINALITY ? "bitcoin" : "block";
}

/**
 * The marks of one call's blocks, each read once: a block at or below one at `bitcoin` is at `bitcoin`, and one at or
 * above one below that mark is below it, since the tenures after them start in their order.
 */
function marksOf(reader: StacksReader, burnTip: bigint): (height: bigint) => Promise<StacksMark | Unread> {
  let finalTo = -1n;
  let openFrom: bigint | undefined;
  return async (height) => {
    if (height <= finalTo) return "bitcoin";
    if (openFrom !== undefined && height >= openFrom) return "block";
    const mark = await markOf(reader, height, burnTip);
    if (mark === "bitcoin") finalTo = height;
    else if (mark === "block") openFrom = height;
    return mark;
  };
}

/** Whether a transaction is one of the other acts the caller gave, by its transaction or its reference. */
function givenIn(t: StacksLanded, others: readonly OtherAct<StacksRef>[] | undefined): boolean {
  const id = normalHash(t.txid);
  return (others ?? []).some((o) => {
    if ("transaction" in o) return normalHash(o.transaction) === id;
    const r = o.ref;
    if (!isObject(r)) return false;
    if (r.transaction !== undefined && normalHash(r.transaction) === id) return true;
    return r.origin === t.sender.address && typeof r.nonce === "string" && NONCE.test(r.nonce) && BigInt(r.nonce) === t.sender.nonce;
  });
}

/**
 * The row of a landed transaction the read met: none for one that is not on the canonical chain or was not included,
 * or that neither carries H nor consumed the signed nonce. Its party is the origin against the option's payee and the
 * reference's origin, never the sponsor; the account it names is the recipient of the called contract's transfer
 * events, or of the STX transfer: the payee's where one reaches the payee, another where none does, none where it moved
 * nothing. A transaction included with a failed result moved nothing, so the account it names is the one it would have
 * paid: the recipient argument of a call of `transfer`, or the token transfer's recipient. Its kind is the act's only where it carries H in the pairing's form: an origin's transaction at the signed
 * nonce that does not, included with a failed result, consumed the nonce and is not the act's own failed result.
 */
async function classify(
  t: StacksLanded,
  k: Keys,
  query: StacksQuery,
  markAt: (height: bigint) => Promise<StacksMark | Unread>,
): Promise<Classified | null | Unread> {
  if (!t.canonical || !INCLUDED.has(t.status)) return null;
  const carries = carriage(t, k);
  const consumed = t.sender.address === k.origin && t.sender.nonce === k.nonce;
  if (carries === "none" && !consumed) return null;
  const mark = await markAt(t.blockHeight);
  if (isUnread(mark)) return mark;
  const moved = movedOf(t);
  const result = t.status === "success" ? "succeeded" : "failed";
  const party = t.sender.address === k.payee ? "payee" : t.sender.address === k.origin ? "payer" : "other";
  const seen: Seen<bigint, StacksMark> = {
    transaction: normalHash(t.txid)!,
    ...(t.unanchored ? {} : { position: t.blockHeight }),
    mark,
    result,
    consumed,
    carries: carries !== "none",
    party,
    kind: carries === "same" ? "same" : "other",
    account: accountOf(result === "failed" ? intended(t) : moved.map((m) => m.to), k.payee),
    ...(givenIn(t, query.others) ? { given: true } : {}),
    moved,
    signer: t.sender.address,
    presented: presentedOf(t, k.signed),
  };
  return { seen, landed: t };
}

/**
 * Answers the read of the act the query asks about as the profile `read-status` gives it, by the origin and the nonce
 * it signed (the profile `mpp/charge/usdc/stacks`). The read takes the tip, then the reference's transaction where it
 * names one, a hint that decides only where it is the origin's at the signed nonce; then the last nonce the account
 * took in the state of the tip block, by the node's read of the account at the tip's index block hash
 * (`StacksReader.accountNonce`), the signed nonce being consumed where that is at or past it; then, where the hint has
 * not, the origin's transaction at the signed nonce: by the lookup by origin and nonce (for nonce 0 a scan of the
 * origin's transactions), and where that finds none, by its fallback, a bisection of the origin's nonce by block height
 * and a read of every page of the block where the nonce passes it. That transaction, where it is the act at or above
 * the finality asked for, settles; otherwise the read searches for H every nonce the origin executed after the position
 * it starts from: the query's `search` where given, else the next nonce the node reads for the origin in the state of
 * the block the position at issue the reference states names by its hash (its `position`, which `reference` takes from
 * the challenge the payment answers; `StacksReader.accountNonce`), else 0; through the last the account took at the
 * tip, each found as the signed one is, at most `MAX_SEARCH_NONCES` in one read. Once the transaction at the signed
 * nonce is read at `bitcoin`, by which the payment presented can no longer land, and never before, the search's end is
 * fixed at the last nonce the origin had taken at that call's tip, which each position of the search carries with that
 * tip's height (`StacksCursor.end`); a node whose tip is below that height ends the search, `history-gap`. A `failed`
 * comes once the search has read the transaction of every nonce up to the end at `bitcoin`, whatever the origin took
 * after it, and once the call has read on past the end to a nonce whose transaction lies in a block above `through`, or
 * to the last nonce the tip shows taken: a reorganisation below `bitcoin` can put the origin's next nonce in the end
 * nonce's own block, so a call that stops before, at a read that fails or at its bound, answers `pending`,
 * `search-incomplete`, at the nonce it stopped at, and a nonce past the end that no lookup finds before that block holds
 * the `failed` as one up to the end does. The end bounds nothing else: each call reads on to the tip's last nonce, and
 * an act it finds above the end is answered as found. A nonce the search passes whose transaction is below `bitcoin`, which a reorganisation can
 * replace, or is found by no lookup, is not passed for good: a position past it carries the lowest
 * (`StacksCursor.again`) and the tip's last nonce when it was passed (`StacksCursor.to`), and once the search has read
 * to that one it reads on from the lowest; where it has read to the tip's last nonce, only a later tip gives it more to
 * read, and the answer states no range left. The acts found below that mark are carried too (`StacksCursor.acts`), by
 * the position of a search read whole as well, and the next call reads each again before anything else: a read of one
 * that fails, or that the API answers it does not know while the block it was seen in is below `bitcoin`
 * (`history-gap`), ends the search at the position the call began from; once that block is at `bitcoin`, such an answer
 * shows it gone, and it is dropped. The search proves absence: the node's reads of the origin's nonce at the block it
 * starts from and at the tip, each of a state a node that does not hold it refuses, witness that no nonce of the
 * account's between them is left unread. The position at issue is none of this ledger's, and proves nothing, where the
 * node, though it answers for the tip's block, answers none of the position's hash, or answers a nonce the chain does
 * not bear out, as it answers of another block: one past the nonce at the tip, or one past a nonce whose transaction
 * lies above the position's height, the one before the start among them, which is read before a `failed` rests on that
 * start, and which, found by no lookup, leaves the search proving no absence. The read then looks for the act from
 * where the nonce route answers the origin stood at that height, at most `MAX_SEARCH_NONCES` in a read, and with none
 * found answers `unreadable`, `position-mismatch` (read-status rules 4 and 19). A search position of another payment's
 * search, or one a writer changed, which its `check` shows, or one whose `from` is not the nonce the search starts at,
 * is `unparseable`. A transaction counts only on the canonical chain and included; its mark is `bitcoin` once 6 Bitcoin
 * blocks stand on the block that anchors it (`nextTenureBurn` against the tip's Bitcoin height), else `block`. A Stacks
 * transaction has no expiry, so the signed nonce never lapses; read at the tip, a nonce unconsumed there is unconsumed
 * at the final mark. Two transactions that decide at one nonce of the search, an answer no chain gives, are named as
 * items it could not decode, and the search reads on past them, its position carrying them; at the signed nonce, which
 * the read names by its number, they are `unparseable`. The search's position, a `StacksCursor`, names the next nonce
 * to read and, inside that nonce's fallback, the range its bisection narrowed to, or the page of the block it reached
 * and the transaction at the nonce a page read held. A read inside the search that ends it keeps what was read: a read
 * of a nonce's lookup or of its fallback, the read of a transaction either names among them, or the mark read of the
 * transaction it finds, that the reader rejects, answers out of its form or answers for a height the route does not
 * know, holds the search where the next call reads that read again (at the nonce, or at the fallback's range or page),
 * so that every call that reads anything moves it on; a nonce the node names executed whose transaction none of those
 * reads finds is read past, so that an act after it is found, and read again by a later call. Where that is the
 * position the search started from, the search moved nowhere, and the answer is `unreadable` by that read's reason, and
 * `history-gap` where the call began at a nonce whose transaction is not found, unless what the read found settles or
 * is below the mark asked for. The transaction at the nonce an earlier call's page held, which the position carries as
 * `found`, is read first, before the block's pages: a read of it that the reader rejects or answers out of its form, or
 * that the API answers it does not know or holds unmined while the block it was read in is below `bitcoin`
 * (`history-gap`), ends the search at the position the call began from, which still carries it, however far the pages
 * would move it on, and is answered so. One the API answers so once that block is at `bitcoin`, or answers as no longer
 * deciding at the nonce, as one a reorganisation moved off the canonical chain, shows that the block is no longer one
 * the nonce is known to pass at, and the nonce's transaction can land again, in another block or not yet: the read
 * finds it again as it would with no position inside that nonce, by the lookup by origin and nonce, then the fallback's
 * bisection from the height of the position at issue, or 1, to the tip, never reading that transaction again in the
 * call. It goes back no further: each read of that lookup is kept in the position as before, so a node that serves few
 * reads a call still moves the search on; a position carries as `found` only a transaction a read in the same call
 * showed deciding at the nonce, so the lookup starts again once for each transaction that decided at one call and not
 * at a later one, never in a cycle on a chain that stands; and a search read whole gives no position but for the acts
 * it carries, the next call reading its range again from its start. Every other read, made before the search, ends the
 * search where it began where it fails, and so answers likewise: a rejection `transport`, `too-large` or `unparseable`
 * by its kind, an answer of no documented shape `unparseable`, a height a route does not know `history-gap`, unless
 * what was read before it decides the answer so. A reader for another network than the reference's is `chain-mismatch`.
 * A reference whose payee or origin is not a principal as a Stacks node writes it, or whose position at issue is not a
 * height below 2^64 with an `index_block_hash` (`0x` and 64 hex digits in lower case), and a reference or query not of
 * its form (a search position among them that is not a `StacksCursor`: `check`, a 32-byte digest; a nonce below 2^64;
 * `from`, a nonce at most that, and `again`, one from `from` and below it, with `to`, a nonce; `acts`, each a
 * transaction id and a height; `end`, a nonce and a height; `low` and `high` together, heights from 1, `low` at most
 * `high`; `page`, a whole number, and `found`, a 32-byte hash, only where they are one block; `undecoded`, transaction
 * ids), are `unparseable`, with nothing read. A `settled` answer states `presented`: `yes` where the digest of what the
 * landed transaction's origin signed is the reference's `signed`, `no` where it differs, and `unshown` where the reader
 * gives no bytes that are the transaction's. Every `failed` answer states as `through` the highest block, at `bitcoin`,
 * of the transactions up to the end that call read. A position at issue above the tip is a range the node has not
 * reached: the read makes no search for H; the reads before it, of the reference's transaction and of the signed
 * nonce's, whose fallback then bisects from height 1, stand where one is the act, and it answers otherwise `pending`,
 * `search-incomplete`, with range left, at the search position given (read-status rules 18 and 19). Where the reference
 * states no position at issue the read has none (read-status rule 18), and states an absence only by its search from
 * nonce 0, which proves it.
 */
export async function stacksStatus(ref: StacksRef & { h: AtrHash }, reader: StacksReader, query: StacksQuery): Promise<StacksStatus> {
  if (!isQuery(query, MARKS)) return UNPARSEABLE;
  const search = query.search === undefined ? undefined : cursorOf(query.search);
  if (query.search !== undefined && search === undefined) return UNPARSEABLE;
  const k = keysOf(ref);
  if (k === undefined || !isObject(reader) || typeof reader.network !== "string") return UNPARSEABLE;
  if (reader.network !== k.network) return { state: "unreadable", reason: "chain-mismatch", foreign: [] };
  if (search !== undefined && checkOf(keysFor(k), search) !== search.check) return UNPARSEABLE;
  const { search: _, ...rest } = query;
  const read = await readStacks(k, reader, search === undefined ? rest : { ...rest, search });
  if ("unreadable" in read) return { state: "unreadable", reason: read.unreadable, foreign: [] };
  return answered(keysFor(k), decide(read.facts, fromReference(query, k.position?.number), LEDGER));
}

/**
 * The answer with its search position, where it gives one, sealed for the payment `keys` name (`StacksCursor.check`):
 * after `decide` has written the items the search could not decode, so that `check` binds them too.
 */
function answered(keys: readonly unknown[], a: StatusAnswer<bigint, StacksMark, Unsealed>): StacksStatus {
  return a.state === "pending" && a.search !== undefined ? { ...a, search: sealed(keys, a.search) } : (a as StacksStatus);
}

const LEDGER = ledgerOf<bigint, StacksMark>(STACKS["mpp/charge/usdc/stacks"].coverage, MARKS, bigintOrder);

/** Whether the landed transaction is the one presented, by the digest of what its origin signed. */
function presentedOf(t: StacksLanded, signed: Hex): "yes" | "no" | "unshown" {
  if (t.raw === null) return "unshown";
  if (stacksTxid(t.raw) !== normalHash(t.txid)) return "unshown";
  const digest = originSigned(t.raw);
  return digest === undefined ? "unshown" : digest === signed ? "yes" : "no";
}

/**
 * What the read observed, its facts carrying as `ended` the reason of a read that ended the search at the position the
 * call began from, where one did.
 */
type Read = { facts: Facts<bigint, StacksMark, Unsealed> };

async function readStacks(
  k: Keys,
  reader: StacksReader,
  query: StacksQuery,
): Promise<Read | Unread> {
  const tip = await call(() => reader.tip());
  if (isUnread(tip)) return tip;
  if (!isObject(tip) || typeof tip.height !== "bigint" || typeof tip.burnHeight !== "bigint") return unread("unparseable");
  const tipBlock = normalHash(tip.indexBlockHash);
  if (tipBlock === null) return unread("unparseable");
  const seen: Seen<bigint, StacksMark>[] = [];
  const markAt = marksOf(reader, tip.burnHeight);
  const add = async (t: StacksLanded): Promise<Unread | undefined> => {
    const id = normalHash(t.txid)!;
    if (seen.some((s) => s.transaction === id)) return undefined;
    const c = await classify(t, k, query, markAt);
    if (isUnread(c)) return c;
    if (c !== null) seen.push(c.seen);
    return undefined;
  };

  // The position at issue the reference states, whose block the search starts from (read-status rule 4).
  const after = k.position?.number;
  // What every answer states of the read beside what it found: the head it reached, the tip's height, or the final block
  // below through which a `failed` answer is proven; and, where the reference states no position at issue, that it has
  // none (read-status rule 18).
  const reached = { history: true, through: tip.height, ...(after === undefined ? { start: "none" as const } : {}) };
  // A read before the search that fails ends the search at the position the call began from: what was read stands
  // where it decides the answer, the act found, and the answer is otherwise unreadable by that read's reason
  // (read-status rule 19), so that a failure never hides an act read before.
  const endedBefore = (u: Unread, value?: Facts<bigint, StacksMark, Unsealed>["value"]): Read => ({
    facts: { seen, ...(value === undefined ? {} : { value }), search: { whole: false }, ...reached, ended: u.unreadable },
  });
  const given = query.search;
  // The acts an earlier call found below the final mark, read again before anything else decides: one that still stands
  // is the act the answer names. One the API answers off the canonical chain is replaced, and is dropped; one it does
  // not know, or holds unmined, is shown gone only once the final mark has passed the block it was seen in, since an
  // endpoint behind that block answers the same, and until then ends the read here.
  for (const { transaction, block } of given?.acts ?? []) {
    const t = await landedTx(reader, transaction);
    if (isUnread(t)) return endedBefore(t);
    if (t === null) {
      const mark = await markAt(block);
      if (isUnread(mark)) return endedBefore(mark);
      if (mark !== LEDGER.final) return endedBefore(unread("history-gap"));
      continue;
    }
    const u = await add(t);
    if (u !== undefined) return endedBefore(u);
  }

  let atNonce: StacksLanded | undefined;
  if (k.hint !== undefined) {
    const t = await landedTx(reader, k.hint);
    if (isUnread(t)) return endedBefore(t);
    if (t !== null) {
      const u = await add(t);
      if (u !== undefined) return endedBefore(u);
      if (decidesAt(t, k.origin, k.nonce)) atNonce = t;
    }
  }
  // A position at issue above the tip is a range the node has not reached, not history it lacks (read-status rules 18
  // and 19): the read makes no search for H, the reads before it finding the act where they can.
  const above = after !== undefined && after > tip.height;
  // The origin's nonce in the state of the tip block, read by the node, which refuses a block it does not hold: the
  // value, and the last nonce the search reads to.
  const taken = await nextNonce(reader, k.origin, tipBlock as Hex);
  if (isUnread(taken) || taken === "unknown") return endedBefore(taken === "unknown" ? unread("history-gap") : taken);
  const last = taken === 0n ? null : taken - 1n;
  const consumed = last !== null && last >= k.nonce;
  // The nonce is read at the tip: unconsumed there, it is unconsumed at the final mark, and consumed there it is held so.
  const value = { consumed, lapsed: false, mark: "bitcoin" as const, head: { consumed } };
  // The height the lookup's fallback bisects from: the position at issue, or 1 where the reference states none or it is
  // above the tip.
  const low = above ? 1n : (after ?? 1n);
  if (consumed && atNonce === undefined) {
    const t = await transactionAt(reader, k.origin, k.nonce, low, tip.height, markAt);
    // A read before the search: where it fails, it ends the search where it began; where every read was made and none
    // found the transaction, the nonce is read consumed with its transaction not found.
    if (isHeld(t) && t.missing !== true) return endedBefore(unread(t.unreadable), value);
    // The transaction at the signed nonce is one the read names by its number: an answer it cannot decode is unparseable.
    if (isUndecodable(t)) return endedBefore(unread("unparseable"), value);
    if (!isHeld(t)) {
      atNonce = t.landed;
      const u = await add(t.landed);
      if (u !== undefined) return endedBefore(u, value);
    }
  }
  const own = atNonce === undefined ? undefined : seen.find((s) => s.transaction === normalHash(atNonce.txid));
  const settles =
    own !== undefined &&
    own.result === "succeeded" &&
    own.carries &&
    own.party === "payer" &&
    own.kind === "same" &&
    own.given !== true &&
    (query.act === "agreement" || own.account === "payee") &&
    LEDGER.markOrder(own.mark, query.finality) >= 0;
  if (settles) return { facts: { seen, value, search: { whole: true }, ...reached } };
  // Above the tip, an act the reads before the search found stands, and the answer is otherwise `pending`,
  // `search-incomplete`, with range left, at the search position given.
  if (above) {
    const search = { whole: false, ...(query.search === undefined ? {} : { at: query.search }) };
    return { facts: { seen, value, search, ...reached, start: "above-head" } };
  }

  // The search for H over the origin's nonces, from its start through the last the node reads taken at the tip. Each
  // nonce in that range is a transaction of the account's, found by its lookups or held where none finds it, so a
  // listing that leaves one out holds the search and never shortens it. It starts at nonce 0, or, from a position at
  // issue, at the next nonce the node reads for the origin in the state of the block the position's hash names: every
  // act answering the challenge is after that block, so takes that nonce or a later one, and the search proves absence
  // (read-status rule 25). `final`: the transaction at the signed nonce at the final mark, by which the payment
  // presented can no longer land, the only read a `failed` answer comes from.
  const final = own !== undefined && own.mark === LEDGER.final;
  let first = 0n;
  let mismatch = false;
  let shown = true;
  if (k.position !== undefined) {
    const { number, hash } = k.position;
    const n = await nextNonce(reader, k.origin, hash);
    if (isUnread(n)) return endedBefore(n, value);
    // The position is none of this ledger's (read-status rule 4) where the node, asked after it answered for the tip's
    // block, holds no block of its hash; and where the nonce it answers is not the one the origin had at the position's
    // height, as a node's read of another block is, a block on a fork or its latest among them: one past the nonce at
    // the tip, or one past a nonce whose transaction lies above that height.
    const past = (t: StacksLanded): boolean => !t.unanchored && t.blockHeight > number;
    mismatch = n === "unknown" || n > taken || (atNonce !== undefined && k.nonce < n && past(atNonce));
    if (!mismatch && n !== "unknown") {
      first = n;
      // Before absence rests on that start, the transaction at the last nonce before it is read: it lies at or before
      // the position, so that every nonce the search does not read does. One no lookup finds shows nothing.
      if (final && first > 0n && first - 1n !== k.nonce) {
        const t = await transactionAt(reader, k.origin, first - 1n, 1n, tip.height, markAt);
        if (isHeld(t) && t.missing !== true) return endedBefore(unread(t.unreadable), value);
        if (isHeld(t) || isUndecodable(t)) shown = false;
        else mismatch = past(t.landed);
      }
    }
    // Under a position that is none of this ledger's the read proves nothing, and starts where the nonce route answers
    // the origin stood at that height, only to look for the act.
    if (mismatch) {
      const indexed = await lastNonce(reader, k.origin, number);
      if (isUnread(indexed)) return { facts: { seen, value, search: { whole: false }, ...reached, start: "mismatch" } };
      first = indexed === null ? 0n : indexed + 1n;
    }
  }
  if (given !== undefined && !mismatch && given.from !== first) return endedBefore(unread("unparseable"), value);
  // The search's end: the tip's last nonce, or, once a call read the transaction at the signed nonce at the final mark,
  // the last at that call's tip, which the position given carries, so that the search ends however many nonces the
  // origin takes after it. A node whose tip is below that call's does not hold the range it bounds; one at which the
  // origin has taken fewer, as a reorganisation leaves it, bounds it at the last of them.
  if (given?.end !== undefined && given.end.height > tip.height) return endedBefore(unread("history-gap"), value);
  const top = last ?? -1n;
  const end = consumed ? (given?.end ?? (final ? { nonce: top, height: tip.height } : undefined)) : undefined;
  const bound = end === undefined || end.nonce > top ? top : end.nonce;
  // The last nonce this call reads to: the tip's, or, where the position given is past a nonce to read again, the one
  // that was when it passed it, so that the search reads that nonce again however many the origin takes.
  const limit = given?.to !== undefined && given.to < top ? given.to : top;
  const start: StacksPlace = given === undefined ? { nonce: first } : placeOf(given);
  let next = start.nonce;
  const undecoded: Undecoded[] = [];
  // A read inside the search that ends it, among the reads of a nonce, keeps what was read (read-status): the lookup
  // of that nonce, a read of its fallback or the mark read of its transaction, rejected, answered out of the reader's
  // form or at a height the route does not know, or a nonce the node names executed whose transaction it does not
  // hold. The search is held where the next call reads that read again: at the nonce, or at the fallback's range or
  // page, so a node that serves fewer calls a read than the search needs, as a rate limit makes it, still moves it on;
  // where that is the position it started from, nothing was read.
  let held: StacksPlace | undefined;
  let ended: UnreadableReason | undefined;
  const stop = (at: StacksPlace, reason: UnreadableReason): void => {
    held = at;
    if (samePlace(at, start)) ended = reason;
  };
  // The lowest nonce this call passed that the search must read again: one up to the end whose transaction is below the
  // final mark, which a reorganisation can replace, or one whose transaction no lookup found, up to the end or past it
  // before the call read a nonce above `through` (`past`).
  let open: bigint | undefined;
  let missing: bigint | undefined;
  // The highest block the read found final, of the transactions up to the end: the head a `failed` is proven to.
  let through = final && atNonce !== undefined ? atNonce.blockHeight : tip.height;
  // Whether this call read, past the end, a nonce whose transaction lies above `through`. A reorganisation can put the
  // origin's next nonce in a block at or below `through`, the end nonce's own among them, so a `failed` rests on reading
  // on past the end to a block above `through`, every later nonce's block being no lower, or on the tip showing no nonce
  // taken past the end; a nonce past the end before it that no lookup found, or that the read could not decode, holds it.
  let past = false;
  for (let read = 0; next <= limit; next++) {
    // The transaction at the signed nonce, which every call reads again before its search.
    if (next === k.nonce && consumed) continue;
    if (read === MAX_SEARCH_NONCES) {
      held = { nonce: next };
      break;
    }
    read++;
    // The fallback's progress the position it started from carries, at that nonce.
    const { nonce: _, low: from, high: to, ...onPage } = start;
    const reach = next === start.nonce && from !== undefined && to !== undefined ? { low: from, high: to, ...onPage } : undefined;
    const t = await transactionAt(reader, k.origin, next, low, tip.height, markAt, reach);
    if (isHeld(t) && t.missing === true) {
      // A nonce the node names taken whose transaction no read finds holds every `failed`, and the search reads on past
      // it, so that an act after it is found.
      if (next <= bound || !past) {
        open ??= next;
        missing ??= next;
      }
      continue;
    }
    if (isHeld(t)) {
      for (const id of t.undecodable) undecoded.push({ transaction: id });
      stop(t.held, t.unreadable);
      break;
    }
    if (isUndecodable(t)) {
      for (const id of t.undecodable) undecoded.push({ transaction: id });
      continue;
    }
    const u = await add(t.landed);
    if (u !== undefined) {
      stop(t.at, u.unreadable);
      break;
    }
    if (next > bound) {
      if (t.landed.blockHeight > through) past = true;
      continue;
    }
    const mark = t.landed.unanchored ? "block" : await markAt(t.landed.blockHeight);
    if (isUnread(mark)) {
      stop(t.at, mark.unreadable);
      break;
    }
    if (mark !== LEDGER.final) open ??= next;
    else if (end !== undefined && t.landed.blockHeight > through) through = t.landed.blockHeight;
  }
  // What a position of this search carries: its start, the acts found that a reorganisation can still take off the
  // chain, and its fixed end.
  const acts = seen
    .filter((s) => s.carries && s.party === "payer" && s.result === "succeeded" && s !== own && s.mark !== LEDGER.final)
    .map((s) => ({ transaction: s.transaction as Hex, block: s.position ?? tip.height }));
  const at = (place: StacksPlace & Pick<StacksCursor, "again" | "to">): Unsealed => ({
    from: first,
    ...place,
    ...(acts.length === 0 ? {} : { acts }),
    ...(end === undefined ? {} : { end }),
  });
  const again = given?.again ?? open;
  const stands = undecoded.length > 0 || (given?.undecoded ?? []).length > 0;
  let search: Facts<bigint, StacksMark, Unsealed>["search"];
  // Past the end, the call read on to a block above `through`, or to the last nonce the tip shows taken.
  const beyond = past || (held === undefined && next > top);
  if (end !== undefined && next > bound && beyond && again === undefined && !stands && shown && !mismatch) {
    // Every nonce up to the end is read at the final mark, and every nonce in a block at or below `through`, and nothing
    // holds the answer: what a read above that did not reach decides nothing, and an act one found there stands.
    // An act found there that a reorganisation can still take off the chain is carried, past what need not be read again.
    search = { whole: true, proven: true, ...(acts.length === 0 ? {} : { at: at({ nonce: bound + 1n }) }) };
    ended = undefined;
  } else if (held !== undefined) {
    search = {
      whole: false,
      at: at({ ...held, ...(again === undefined ? {} : { again, to: limit }) }),
    };
  } else if (again !== undefined && (end !== undefined || given?.again !== undefined || missing !== undefined)) {
    // Read as far as this call reads, but for the nonces below that can still change, or that no lookup found: the next
    // call reads on from the lowest, and once the tip's last nonce is read only a later tip gives it more to read. One
    // no lookup found, at the nonce the call began at, is a gap in the endpoint's history the next call would meet again.
    search = { whole: false, at: at({ nonce: again }), ...(limit < top ? {} : { rangeLeft: false }) };
    if (missing === again && again === start.nonce) ended = "history-gap";
  } else {
    // Read whole, it gives no position but for the acts it found that a reorganisation can still take off the chain: the
    // next call reads it again from its start, and on to its own tip.
    search = { whole: true, proven: !mismatch && shown, ...(acts.length === 0 ? {} : { at: at({ nonce: first }) }) };
  }
  const facts = {
    seen,
    value,
    search,
    undecoded,
    ...reached,
    through,
    ...(mismatch ? { start: "mismatch" as const } : {}),
    ...(ended === undefined ? {} : { ended }),
  };
  return { facts };
}

/** The place a search position resumes at, apart from what else it carries. */
function placeOf({ nonce, low, high, page, found }: StacksCursor): StacksPlace {
  return {
    nonce,
    ...(low === undefined ? {} : { low }),
    ...(high === undefined ? {} : { high }),
    ...(page === undefined ? {} : { page }),
    ...(found === undefined ? {} : { found }),
  };
}

/** Whether two places in a search are one: where a read ended the search at the position it started from. */
function samePlace(a: StacksPlace, b: StacksPlace): boolean {
  return a.nonce === b.nonce && a.low === b.low && a.high === b.high && (a.page ?? 0) === (b.page ?? 0) && a.found === b.found;
}

/**
 * A search position as `stacksStatus` takes it, or undefined where it is not a `StacksCursor`: `check`, a 32-byte digest;
 * `nonce` a nonce; `from`, a nonce at most `nonce`; `again` and `to` given together, a nonce from `from` and below `nonce`, and
 * a nonce; `acts`, where given, each a transaction id and a height; `end`, where given, a nonce and a
 * height; `low` and `high` given together, heights from 1 with `low` at most `high`; `page`, a whole number, and
 * `found`, a 32-byte hash, only where they are one block; and `undecoded`, where given, transaction ids.
 */
function cursorOf(v: unknown): StacksCursor | undefined {
  const u64 = (n: unknown): n is bigint => typeof n === "bigint" && n >= 0n && n < NONCE_LIMIT;
  if (!isObject(v) || !u64(v["nonce"])) return undefined;
  const { check, nonce, from, low, high, page, found, again, to, acts, end, undecoded } = v as Record<string, unknown> & { nonce: bigint };
  if (undecoded !== undefined && !(Array.isArray(undecoded) && undecoded.every((t) => typeof t === "string" && t !== ""))) return undefined;
  const digest = normalHash(check);
  if (digest === null || !u64(from) || from > nonce) return undefined;
  if (again !== undefined && !(u64(again) && again >= from && again < nonce)) return undefined;
  if ((again === undefined) !== (to === undefined) || !(to === undefined || u64(to))) return undefined;
  if (end !== undefined && !(isObject(end) && u64(end["nonce"]) && u64(end["height"]))) return undefined;
  const carried: { transaction: Hex; block: bigint }[] = [];
  if (acts !== undefined && !Array.isArray(acts)) return undefined;
  for (const a of (acts ?? []) as unknown[]) {
    const id = isObject(a) ? normalHash(a["transaction"]) : null;
    const block = isObject(a) ? a["block"] : undefined;
    if (id === null || !u64(block)) return undefined;
    carried.push({ transaction: id as Hex, block });
  }
  const base = {
    check: digest as Hex,
    from,
    nonce,
    ...(again === undefined ? {} : { again }),
    ...(to === undefined ? {} : { to }),
    ...(acts === undefined ? {} : { acts: carried }),
    ...(end === undefined ? {} : { end: { nonce: end["nonce"] as bigint, height: end["height"] as bigint } }),
    ...(undecoded === undefined ? {} : { undecoded: undecoded as string[] }),
  };
  if (low === undefined && high === undefined) return page === undefined && found === undefined ? base : undefined;
  if (typeof low !== "bigint" || typeof high !== "bigint" || low < 1n || low > high) return undefined;
  if (page === undefined && found === undefined) return { ...base, low, high };
  if (low !== high || (page !== undefined && !(typeof page === "number" && Number.isSafeInteger(page) && page >= 0))) return undefined;
  const f = found === undefined ? undefined : normalHash(found);
  if (f === null) return undefined;
  return { ...base, low, high, ...(page === undefined || page === 0 ? {} : { page }), ...(f === undefined ? {} : { found: f as Hex }) };
}

/**
 * Zero-party: H from a mined, successful transaction: the fourth argument of its call to the contract's `transfer`, or
 * an STX token transfer's memo, H followed by two zero bytes; in one reader call, or three for a failed one. A failed
 * status is `stacks/not-success` once 6 Bitcoin blocks stand on the block that anchors the transaction's block, as
 * `stacksStatus` reads `bitcoin`, and `stacks/not-final` below that or where a mark read fails, since that block can be
 * replaced. An input or reader that is not one, a reader for another network, or an input whose `tx` is not a 32-byte
 * hash or whose option is not a challenge whose decoded request names a contract in `methodDetails.stacks` (its
 * `contractAddress`, `.` and its `contractName`) is `stacks/wrong-reader`, with nothing read; a failed read or an answer
 * of no documented shape, `stacks/unreadable`; an unknown or unmined transaction, or one not on the canonical chain,
 * `stacks/not-found`; no H in either form, `stacks/no-memo`.
 */
export async function stacksRecover(
  input: RecoverInput<StacksNetwork, PaymentRequirements | MppChallenge>,
  reader: StacksReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("stacks/wrong-reader");
  const txid = normalHash(input.tx);
  const contract = contractOf(input.option);
  if (txid === null || contract === undefined) return refusal("stacks/wrong-reader");
  const t = await landedTx(reader, txid as Hex);
  if (isUnread(t)) return refusal("stacks/unreadable");
  if (t === null || !t.canonical || t.status === "problematic_skipped") return refusal("stacks/not-found");
  if (t.status !== "success") {
    const tip = await call(() => reader.tip());
    if (isUnread(tip) || !isObject(tip) || typeof tip.burnHeight !== "bigint") return refusal("stacks/not-final");
    const mark = await markOf(reader, t.blockHeight, tip.burnHeight);
    return mark === "bitcoin" ? refusal("stacks/not-success") : refusal("stacks/not-final");
  }
  if (t.transfer !== null) {
    const memo = bytesOf(t.transfer.memo);
    const h = memo !== undefined && memo.length === 34 && memo[32] === 0 && memo[33] === 0 ? fromRawBytes(memo.subarray(0, 32)) : null;
    return h ?? refusal("stacks/no-memo");
  }
  const c = t.call;
  if (c === null || c.contractId !== contract || c.functionName !== "transfer") return refusal("stacks/no-memo");
  const h = memoHash(c.args[3]);
  return h === null ? refusal("stacks/no-memo") : h;
}

/** The contract a Stacks challenge's decoded request names in `methodDetails.stacks`, or undefined. */
function contractOf(option: unknown): string | undefined {
  if (!isChallengeShape(option)) return undefined;
  const details = decodeObject(option.request)?.["methodDetails"];
  const stacks = isObject(details) ? details["stacks"] : undefined;
  if (!isObject(stacks)) return undefined;
  const { contractAddress, contractName } = stacks;
  if (typeof contractAddress !== "string" || typeof contractName !== "string") return undefined;
  const contract = `${contractAddress}.${contractName}`;
  return CONTRACT.test(contract) ? contract : undefined;
}
