/**
 * Hedera: the x402 pairings `x402/exact/hedera` (the ATR hash as the signed body memo) and
 * `x402/exact/hedera/transfer-executor` (the hash advertised in the challenge only), with the transaction wire form and
 * the Mirror Node settlement read.
 *
 * The wire form is read and written by hand (protobuf, five messages). The entry point also holds the escrow channel
 * pieces `hederaChannelId` and `hederaVoucher`, and `FETCHED`, the key under which a pairing's `fetchPresented` writes
 * the seller's read onto a credential.
 *
 * @module
 */
import { canonicalJson, fromLcpString, fromLegalContext, hash, toLcpString, type AtrHash, type Json } from "./core.js";
import type { Hex } from "./evm.js";
import { deepFreeze, isObject, normalHash } from "./fields.js";
import {
  amountOf,
  INT64_LIMIT,
  isEntity,
  type ExecutorPayload,
  type ExecutorPaymentPayload,
  type HederaPaymentPayload,
} from "./internal/hedera.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import {
  advertiseFor,
  chosen,
  isAmount,
  isTimeoutSeconds,
  paymentWith,
  agreementOf,
  positionOf,
  withoutAgreement,
  presentedWith,
  readFor,
  x402Broadcaster,
  type X402Read,
  type X402Forms,
} from "./internal/x402.js";
import { fromBase64 } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { HEDERA } from "./internal/data/hedera.js";
import {
  decide,
  fromReference,
  type CarriesUndecoded,
  type Facts,
  type Ledger,
  type Moved,
  type RecoverInput,
  type Undecoded,
  type StatusAnswer,
  type StatusQuery,
  type UnreadableReason,
} from "./internal/read.js";
import {
  completeWith,
  consensusKey,
  counted,
  decides,
  ENCODER,
  entriesOf,
  executes,
  FEE_ACCOUNTS,
  fieldsOf,
  int64Of,
  isEntry,
  MAX_ROWS,
  memoOf,
  netOf,
  NOT_COUNTED,
  partiesOf,
  single,
  UINT64_LIMIT,
  writeBody,
  type Field,
} from "./internal/hedera-wire.js";
import { bigintAgreedAt, isAgreedAt, sameBlockHash, UNSHOWN, type Agreed, type AgreedAt } from "./internal/agreed.js";
import { hederaAgreement, mirrorId } from "./internal/hedera-agreed.js";
import { x402Payee } from "./internal/payee.js";
import { digestOf } from "./internal/search-position.js";
import type { Entry } from "./internal/registry.js";
import type { MppChallenge } from "./mpp-challenge.js";
export type { Broadcaster } from "./internal/broadcaster.js";
export type { AgreedAt } from "./internal/agreed.js";
export type { AtIssue } from "./internal/position.js";

export type HederaNetwork = "hedera:mainnet" | "hedera:testnet" | "hedera:previewnet" | "hedera:devnet";
/** The four CAIP-2 Hedera networks. */
const HEDERA_NETWORKS: readonly HederaNetwork[] = Object.freeze([
  "hedera:mainnet",
  "hedera:testnet",
  "hedera:previewnet",
  "hedera:devnet",
]);

export interface HederaTxId {
  /** "shard.realm.num" */
  account: string;
  /** A non-negative bigint. */
  seconds: bigint;
  /** An integer from 0 to 999,999,999. */
  nanos: number;
}

/** "0.0.1235@1700000000.000000000". Throws TypeError on an id that is not a `HederaTxId`. */
export function txIdText(id: HederaTxId): string {
  txIdOf(id);
  return `${id.account}@${id.seconds}.${String(id.nanos).padStart(9, "0")}`;
}

/** "0.0.1235-1700000000-000000000", the Mirror Node's form. Throws TypeError on an id that is not a `HederaTxId`. */
export function txIdMirror(id: HederaTxId): string {
  txIdOf(id);
  return `${id.account}-${id.seconds}-${String(id.nanos).padStart(9, "0")}`;
}

/**
 * Throws TypeError unless `id` is a `HederaTxId`: an account `shard.realm.num`, `seconds` a non-negative bigint, and
 * `nanos` an integer from 0 to 999,999,999, the range of protobuf's `Timestamp`.
 */
function txIdOf(id: unknown): asserts id is HederaTxId {
  if (!isObject(id) || !isEntity(id["account"])) throw new TypeError("not a Hedera transaction id");
  const { seconds, nanos } = id;
  if (typeof seconds !== "bigint" || seconds < 0n) throw new TypeError("not a Hedera transaction id");
  if (!Number.isInteger(nanos) || (nanos as number) < 0 || (nanos as number) > 999_999_999) {
    throw new TypeError("not a Hedera transaction id");
  }
}

/** One row of a transfer list, as the signed body or the mirror holds it: the account and its signed change. */
export interface HederaRow {
  account: string;
  /** The change in the asset's smallest unit, a decimal integer, negative for a debit. */
  amount: string;
  /** `is_approval`: true where the row spends an allowance the account granted, so the account did not sign it. */
  isApproval: boolean;
}

/** A crypto transfer as the signed body holds it: its HBAR rows, and its rows per token. */
export interface HederaTransfer {
  hbar: readonly HederaRow[];
  tokens: readonly { token: string; rows: readonly HederaRow[] }[];
}

export interface HederaBody {
  id: HederaTxId;
  /** `nodeAccountID`: the node the body is for. */
  node: string;
  /** `transactionFee`: the most the fee payer pays, in tinybars, a decimal integer. */
  maxFee: string;
  /** `transactionValidDuration`, in seconds. */
  validDuration: number;
  memo: string;
  /** The body's `cryptoTransfer`; absent where the body is another transaction. */
  transfer?: HederaTransfer;
  bodyBytes: Uint8Array<ArrayBuffer>;
}

/** A transfer row of a Mirror Node entry: `transfers`, `token_transfers` (with `token_id`) or `staking_reward_transfers`. */
export interface MirrorRow {
  account: string;
  amount: number;
  is_approval?: boolean;
  token_id?: string;
}

/** A row of a Mirror Node entry's `nft_transfers`: one serial of an NFT, from its sender to its receiver. */
export interface MirrorNftRow {
  token_id: string;
  serial_number: number;
  /** Null on a mint. */
  sender_account_id: string | null;
  /** Null on a burn. */
  receiver_account_id: string | null;
  /** True where the sender's debit spends an allowance the sender granted. */
  is_approval?: boolean;
}

/**
 * A block as the Mirror Node lists it (`GET /api/v1/blocks`): the members the walk of the search for H reads (the
 * profile `x402/exact/hedera`, rule 13).
 */
export interface MirrorBlock {
  /** The block's number, consecutive across the cutover from record files to block streams. */
  number: number;
  /**
   * The number of transactions the mirror's importer handled in the block, counted as it hands each to the listener
   * that writes its row, a transaction its filter drops included, and written in the same database transaction as those
   * rows (hiero-mirror-node 0.168.0, `RecordFileParser` and `EntityRecordItemListener`).
   */
  count: number;
  /** The consensus timestamps of the block's first and last transactions; equal for a block that holds none. */
  timestamp: { from: string; to: string };
  /**
   * The block's hash as the mirror writes it, `0x` and hex (hiero-mirror-node 0.168.0, `rest/viewmodel/blockViewModel.js:17`):
   * 48 bytes, the record file's running hash (`ProtoRecordFileReader.java:89`), or, for a block read from a block stream,
   * the block's root hash (`BlockStreamReaderImpl.java:90`), 32 bytes on the network that has cut over to them
   * (previewnet from block 8,021). A read whose reference states a position at issue takes it of the block the position
   * names, and of no other; one whose option states the position its agreement settled by, of that block, and of no other.
   */
  hash: string;
}

/** The Mirror Node's `Transaction` entry: the fields read here. */
export interface MirrorEntry {
  result: string;
  memo_base64: string | null;
  nonce: number;
  scheduled: boolean;
  consensus_timestamp: string;
  /** The transaction id, `shard.realm.num-seconds-nanos`. */
  transaction_id?: string;
  /** The transaction's type: `CRYPTOTRANSFER` for a transfer. */
  name?: string;
  /** The node the transaction was submitted through. */
  node?: string | null;
  max_fee?: string;
  valid_duration_seconds?: string;
  valid_start_timestamp?: string;
  /** The fee charged to the transaction's fee payer, in tinybars; its `transfers` row includes it. */
  charged_tx_fee?: number;
  transfers?: readonly MirrorRow[];
  token_transfers?: readonly MirrorRow[];
  /** The NFTs the transaction moved, each serial with its sender and receiver; read as transfers. */
  nft_transfers?: readonly MirrorNftRow[];
  /**
   * HIP-406 staking rewards paid by this transaction, in tinybars. `transfers` already holds each account's total
   * change, so a reward is in the rewarded account's credit there, and the staking reward account `0.0.800` pays it.
   */
  staking_reward_transfers?: readonly MirrorRow[];
  /** The custom fees a token transfer assessed (the detail of `GET /api/v1/transactions/{id}`); they change its rows. */
  assessed_custom_fees?: readonly unknown[];
  /** The entity the transaction created or changed: of a `CRYPTOCREATEACCOUNT`, the account it created. */
  entity_id?: string | null;
}

/** One page of the account's transactions: the answer's `transactions` and its `links.next`. */
export interface MirrorPage {
  transactions: readonly MirrorEntry[];
  next: string | null;
}

/** Bounded, read-only calls against one network's Mirror Node. Every failure rejects. */
export interface HederaReader {
  readonly network: HederaNetwork;
  /** `GET /api/v1/transactions/{id}`: the answer's `transactions`; null on the mirror's 404 for the id. */
  transactions(mirrorId: string): Promise<readonly MirrorEntry[] | null>;
  /**
   * The mirror's newest block: `blocks[0]` of `GET /api/v1/blocks?order=desc&limit=1`. Its `timestamp.to`, the
   * consensus timestamp of its last transaction, is the mirror's latest consensus timestamp.
   */
  newestBlock(): Promise<MirrorBlock>;
  /**
   * The newest block that ends at or before `t`: `blocks[0]` of `GET /api/v1/blocks?timestamp=lte:{t}&order=desc&limit=1`,
   * whose `timestamp` filter is on the block's end; null where the answer lists no block. The walk of the search for H
   * starts after it (the profile `x402/exact/hedera`, rule 13).
   */
  blockEndingBy(t: string): Promise<MirrorBlock | null>;
  /**
   * The blocks numbered `first` to `last`, oldest first, at most 100: the answer's `blocks` to
   * `GET /api/v1/blocks?block.number=gte:{first}&block.number=lte:{last}&order=asc&limit=100`. A mirror that serves
   * fewer a page answers fewer. The walk takes the count of each block the page lists but the last, a block's count
   * being taken only from a page that also lists the block after it, and asks the next page from the last. A read whose
   * reference states a position at issue asks, on the call that starts its walk, the block it names alone (`first` and
   * `last` its number), which it holds to the hash the position states and whose end it takes as its start (the profile
   * `x402/exact/hedera`, rule 13); the transfer-executor's read asks it on every call, for its end.
   */
  blocks(q: { first: number; last: number }): Promise<readonly MirrorBlock[]>;
  /**
   * One page of every transaction after `after` and at or before `until`, oldest first: the answer's `transactions` and
   * `links.next` to `GET /api/v1/transactions?timestamp=gt:{after}&timestamp=lte:{until}&order=asc&limit=100`. The walk
   * of the search for H holds each block's listing to the block's `count` (the profile `x402/exact/hedera`, rule 13).
   */
  transactionsIn(q: { after: string; until: string }): Promise<MirrorPage>;
  /**
   * How far back the mirror holds records: the start of its oldest block, `timestamp.from` of
   * `GET /api/v1/blocks?order=asc&limit=1`, or `archival` where the endpoint is declared archival. Read only by the
   * transfer-executor's read whose reference states a position, where its lookup finds no entry that decides; a read
   * whose reference states none asks no history (the profile `read-status`, rule 18).
   */
  oldest(): Promise<string | "archival">;
  /**
   * One page of the transactions of an account and of a witness's account, oldest first: `GET /api/v1/transactions`
   * with `account.id` given twice, the account and then the witness (`account.id=<account>&account.id=<witness>`),
   * `timestamp` `gt:` `after` and `lte:` `until`, `order` `asc` and `limit` 100. The page lists the transactions of
   * either account; a page that lists the witness's transaction shows that the view answering it reached that
   * transaction, never that it holds every row before it (the profile `x402/exact/hedera`, rule 13).
   */
  accountTransactions(q: { account: string; after: string; until: string; witness: string }): Promise<MirrorPage>;
  /**
   * The account creations at or before `t`, newest first: the answer's `transactions` to `GET /api/v1/transactions`
   * with `transactiontype` `CRYPTOCREATEACCOUNT`, `result` `success`, `timestamp` `lte:` `t`, `order` `desc` and
   * `limit` 100. The search for H takes witnesses from them, which carry its position past the payer's own entries
   * (the profile `x402/exact/hedera`, rule 13).
   */
  created(t: string): Promise<readonly MirrorEntry[]>;
  /**
   * The newest transaction at or before `t`: the answer's `transactions` to `GET /api/v1/transactions` with
   * `timestamp` `lte:` `t`, `order` `desc` and `limit` 1. The search for H takes from it the witness of the head, the
   * transaction at the mirror's latest consensus timestamp (the profile `x402/exact/hedera`, rule 13).
   */
  newest(t: string): Promise<readonly MirrorEntry[]>;
}

/** The members of the body the payer signed that the read compares with the landed entry, as presented. */
export interface HederaPresented {
  /** The node of each body the presented list holds; one for a single `Transaction`. */
  nodes: readonly string[];
  maxFee: string;
  transfer: HederaTransfer;
}

/** The read keys `reference` returns. */
export interface HederaRef {
  network: HederaNetwork;
  /** The transaction id, the single-use value, in the Mirror Node's form. */
  transactionId: string;
  /** The valid start the id names, as a consensus timestamp `seconds.nanos`, nanoseconds in nine digits. */
  validStart: string;
  /** `transactionValidDuration`, in seconds. */
  validDuration: number;
  /** The body's memo: H's LCP string. */
  expectMemo: string;
  /** The one account the signed body debits: the payer, the signer the read names, and the search's key. */
  payer: string;
  /** The option's `payTo`. */
  payee: string;
  /** The rest of the members of the payment presented. */
  presented: HederaPresented;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a mirror
   * block's number and that block's hash as the option states it, `0x` and hex: the mirror's `hash` of it, 48 bytes or
   * 32, or a relay's, the first 32 bytes of the mirror's. `reference` takes it from that option alone (`positionOf`);
   * absent where it states none. The read holds the hash to the block the mirror lists under that number, and takes the
   * end of that block, its last transaction's consensus timestamp, as the start its walk and its answer use.
   */
  readonly position?: AtIssue<bigint, Hex>;
}

/**
 * Where the walk of the search for H stands (the profile `x402/exact/hedera`, rule 13), carried by the search position
 * from one call to the next: what the next call reads, and nothing it would read again.
 */
export interface HederaWalk {
  /**
   * The newest block the walk has read. A call that shows every block below it whole reads the newest block, where it
   * has not read it yet: the walk is whole where that block is this one, a later one becomes the target, and an earlier
   * one, from a view behind, holds the walk, the head being the one the endpoint serves at the read. Once it is the
   * walk's end (`fixed`) no later block becomes it, and the walk is whole where the newest block is this one or a later.
   */
  readonly target: number;
  /**
   * True once `target` is the walk's end, which no later block moves: a call read, as the mirror's newest block, one that
   * starts after the presented id's validity or after the entry that consumed the id, so that the id can land in no
   * block from it on, or met that entry in a block below it. The walk is whole once every block below `target` is shown
   * whole, and every `failed` answer states the end of the block before `target` as `through`. Absent until then, and
   * again once a walk read whole to its end still answers `pending`, the walk then reading on above it.
   */
  readonly fixed?: true;
  /** The first block not yet shown whole. */
  readonly next: number;
  /** The blocks read from `next` on and not yet shown whole, in order: each one's range and `count`. */
  readonly blocks?: readonly { readonly from: string; readonly to: string; readonly count: number }[];
  /**
   * How far the listing of block `next` has read: the last entry it listed, or the end of a window the mirror cut a page
   * at; absent where it has read nothing of block `next`, the listing then reading on from the cursor's `at`.
   */
  readonly after?: string;
  /** How many entries of block `next` the listing has listed. */
  readonly listed?: number;
  /** The consensus timestamp of the deciding entry under the presented transaction id, where a read met it. */
  readonly id?: string;
  /**
   * What the read read of that entry, by which a later call names it without asking the mirror for it again; absent
   * where it could not decode it.
   */
  readonly entry?: {
    readonly result: "succeeded" | "failed";
    /** Whether its memo is H's. */
    readonly carries: boolean;
    readonly party: "payer" | "payee" | "other";
    readonly kind: "same" | "other";
    readonly account: "payee" | "other" | "none";
    readonly presented: "yes" | "no" | "unshown";
    readonly moved?: readonly Moved[];
    readonly signer?: string;
  };
  /**
   * True while the walk reads the presented id's validity window, which ends before the position at issue: once the block
   * that ends at or after the window's end is shown whole, the walk goes on after the block the position names. Absent
   * once it does, and where the window does not end before the position.
   */
  readonly window?: true;
  /**
   * The block the reference's position at issue names, by its number, and its end as the mirror listed it under the hash
   * the position states, on the call that started the walk: the start the walk and the answer use, which each later
   * call takes from here and reads no more.
   */
  readonly issued: { readonly number: number; readonly at: string };
  /**
   * The payment the walk is for: `0x` and the SHA-256, as lowercase hex, of the reference's `network`, `transactionId`,
   * `validStart`, `validDuration`, `expectMemo`, `payer`, `payee` and `position` (`number`, `hash`), written as JSON with
   * no space, each map's members in the order of their names and each bigint as its decimal string. A walk carried to a
   * read of another payment, or under another stated position, is `unparseable`.
   */
  readonly for: string;
  /** The same digest of the whole search position but this member, so that one edited in a member is `unparseable`. */
  readonly check: string;
}

/**
 * The search position of the search for H (the profile `x402/exact/hedera`, rule 13), which a `pending` answer of
 * `hederaStatus` returns and the next call takes. With `walk`, the walk of a read whose reference states a position at
 * issue: `at`, the end of the last block the walk showed whole, and `walk`, where it stands. Without it, the listing
 * search of a read whose reference states none:
 * `at`, the consensus timestamp (`seconds.nanos`) of the last entry a page listed, a point the view that answered the
 * page had reached, from which the next call reads on. `undecoded`, on either, holds the entries the search could not
 * decode, each by its transaction id, or by its consensus timestamp where its id is not in the mirror's form, which
 * `decide` writes (read-status rule 19): the search reads on past each, and the next call names it again.
 */
export interface HederaCursor extends CarriesUndecoded {
  readonly at: string;
  readonly walk?: HederaWalk;
}

/**
 * The answer of `hederaStatus` and `executorStatus`: positions are the Mirror Node's `consensus_timestamp`
 * (`seconds.nanos`), the search position a `HederaCursor`, and the one mark is `consensus`, the record the Mirror Node
 * serves, which is final. A `settled` answer of `hederaStatus` states `presented` (the profile `x402/exact/hedera`, rule
 * 12). `executorStatus` makes no search, and its answer gives no search position.
 */
export type HederaStatus = StatusAnswer<string, "consensus", HederaCursor>;

/** The body the payer signs, and how its signature completes the wire transaction. */
export interface HederaUnsigned {
  request: { kind: "hedera-body"; bodyBytes: Uint8Array<ArrayBuffer> };
  /** The signed `Transaction`, base64. */
  complete(s: { publicKey: Uint8Array; signature: Uint8Array; type: "ed25519" | "ecdsa-secp256k1" }): string | Refusal;
}

export interface ExecutorRef {
  network: HederaNetwork;
  asset: string;
  /** The option's `payTo`. */
  payee: string;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a mirror
   * block's number and that block's hash as the option states it, `0x` and the hex of 48 bytes, as the mirror writes a
   * block's `hash`, or of 32. `reference` takes it from that option alone (`positionOf`); absent where it states none.
   * The read takes it only where its lookup finds no transaction, for the history that shows (the profile
   * `x402/exact/hedera`, rule 15).
   */
  readonly position?: AtIssue<bigint, Hex>;
  /**
   * The agreement the payment must come after, as the option the payment answers states it, the seller's: its
   * transaction's id on this network, as a receipt or the Mirror Node spells it, or the mirror block it settled by and
   * that block's hash.
   * Without one, `status` answers a transaction found `pending`, `agreement-unshown`.
   */
  readonly agreement?: AgreedAt<bigint, Hex>;
  /** Where `agreement` names a transaction, H, which that transaction's memo must carry. */
  readonly h?: AtrHash;
  /** `hederaIdDigest` of the payer. */
  idDigest: Hex;
  /** Unix seconds: the time `reference` ran plus `maxTimeoutSeconds`. */
  settleBy: number;
  /** The facilitator's `SettlementResponse.transaction`, mirror form. */
  transaction?: string;
}

const EXACT = "x402/exact/hedera" as const;
const EXECUTOR = "x402/exact/hedera/transfer-executor" as const;
const MAX_TX = 8192;
const MAX_LIST = 16;
const MAX_DEPTH = 8;
const MAX_MEMO = 100;
/**
 * The chain's longest `transactionValidDuration`, `transaction.maxValidDuration`, in seconds: a body above it never
 * reaches consensus (`INVALID_TRANSACTION_DURATION`).
 */
const MAX_VALID_DURATION = 180;
const MAX_EXECUTORS = 16;
const MAX_AUTHORIZATION_HEX = 8192;
/** The most pages of the payer's transactions one read reads before it answers with the search's position. */
const MAX_SEARCH_PAGES = 8;
/**
 * The most reader calls one read makes on the walk of the search for H before it answers with the search's position:
 * a pace, never a bound on the walk, since every call that reads moves it on and the position carries it.
 */
const MAX_WALK_READS = 16;
/** The most entries one page of the payer's transactions holds: the `limit` the search asks for. */
const PAGE_LIMIT = 100;
const SUCCESS = "SUCCESS";
const MIRROR_ID = /^((?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18}))-(\d{1,19})-(\d{1,9})$/;
const HEX_BYTES = /^0x(?:[0-9a-fA-F]{2})*$/;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

// ── protobuf, read ───────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Reads a wire `Transaction`, or the SDK's `TransactionList` of them (a top-level field 1): each body's transaction
 * id, node, maximum fee, valid duration, memo, crypto transfer and exact bytes, the bytes a copy of `wire`'s. Every
 * body of a list must equal the first in all but its node, else `hedera/list-inconsistent`; a valid duration above
 * the chain's 180 seconds is `hedera/valid-duration`.
 */
export function decodeHederaTx(wire: Uint8Array): { bodies: readonly HederaBody[] } | Refusal {
  if (!(wire instanceof Uint8Array)) return refusal("hedera/tx-malformed");
  if (wire.length > MAX_TX) return refusal("hedera/tx-too-large");
  const top = fieldsOf(wire);
  if (top === null || top.length === 0) return refusal("hedera/tx-malformed");
  if (!top.some((f) => f.n === 1)) {
    const body = transactionOf(top, 1);
    return isRefusal(body) ? body : { bodies: [body] };
  }
  if (top.some((f) => f.n !== 1 || f.wt !== 2)) return refusal("hedera/tx-malformed");
  if (top.length > MAX_LIST) return refusal("hedera/tx-malformed");
  const bodies: HederaBody[] = [];
  for (const entry of top) {
    const fields = fieldsOf(entry.bytes);
    if (fields === null) return refusal("hedera/tx-malformed");
    const body = transactionOf(fields, 2);
    if (isRefusal(body)) return body;
    bodies.push(body);
  }
  const first = withoutNode(bodies[0]!.bodyBytes);
  return bodies.every((b) => withoutNode(b.bodyBytes) === first) ? { bodies } : refusal("hedera/list-inconsistent");
}

/** A body's fields other than `nodeAccountID` (2), in wire order, as one comparable string. */
function withoutNode(bodyBytes: Uint8Array): string {
  return (fieldsOf(bodyBytes) ?? [])
    .filter((f) => f.n !== 2)
    .map((f) => `${f.n}:${f.wt}:${f.varint}:${Array.from(f.bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`)
    .join(",");
}

/** `Transaction` → `SignedTransaction` → `TransactionBody`. */
function transactionOf(tx: readonly Field[], depth: number): HederaBody | Refusal {
  if (depth > MAX_DEPTH) return refusal("hedera/tx-malformed");
  if (tx.some((f) => f.n >= 1 && f.n <= 4)) return refusal("hedera/deprecated-fields");
  const signed = single(tx, 5, 2);
  if (!signed) return refusal("hedera/tx-malformed");
  const signedFields = fieldsOf(signed.bytes);
  if (signedFields === null) return refusal("hedera/tx-malformed");
  const bodyField = single(signedFields, 1, 2);
  if (!bodyField) return refusal("hedera/tx-malformed");
  const body = bodyOf(bodyField.bytes, depth + 2);
  if (body === "duration") return refusal("hedera/valid-duration");
  return body === null ? refusal("hedera/tx-malformed") : body;
}

/**
 * `TransactionBody`: `transactionID` (1), `nodeAccountID` (2), `transactionFee` (3), `transactionValidDuration` (4),
 * `memo` (6) and `cryptoTransfer` (14). Null where the body is not well formed; `duration` where its valid duration is
 * above the chain's maximum.
 */
function bodyOf(bodyBytes: Uint8Array, depth: number): HederaBody | "duration" | null {
  if (depth + 3 > MAX_DEPTH) return null;
  const fields = fieldsOf(bodyBytes);
  if (fields === null) return null;
  const idField = single(fields, 1, 2);
  const nodeField = single(fields, 2, 2);
  const feeField = single(fields, 3, 0);
  const durationField = single(fields, 4, 2);
  const memoField = single(fields, 6, 2);
  const transferField = single(fields, 14, 2);
  if (!idField || !nodeField || feeField === null || durationField === null || memoField === null || transferField === null) {
    return null;
  }

  const idFields = fieldsOf(idField.bytes);
  if (idFields === null) return null;
  const startField = single(idFields, 1, 2);
  const accountField = single(idFields, 2, 2);
  if (!startField || !accountField) return null;
  const start = fieldsOf(startField.bytes);
  const account = accountOf(accountField.bytes);
  const node = accountOf(nodeField.bytes);
  if (start === null || account === null || node === null) return null;
  const seconds = single(start, 1, 0);
  const nanos = single(start, 2, 0);
  if (seconds === null || nanos === null) return null;
  const s = seconds === undefined ? 0n : int64Of(seconds.varint);
  const ns = nanos === undefined ? 0n : int64Of(nanos.varint);
  if (s < 0n || ns < 0n || ns > 999_999_999n) return null;

  let validDuration = 0;
  if (durationField !== undefined) {
    const d = fieldsOf(durationField.bytes);
    if (d === null) return null;
    const ds = single(d, 1, 0);
    if (ds === null) return null;
    const v = ds === undefined ? 0n : int64Of(ds.varint);
    if (v < 0n) return null;
    if (v > BigInt(MAX_VALID_DURATION)) return "duration";
    validDuration = Number(v);
  }

  let memo = "";
  if (memoField !== undefined) {
    if (memoField.bytes.length > MAX_MEMO) return null;
    try {
      memo = UTF8.decode(memoField.bytes);
    } catch {
      return null;
    }
  }
  let transfer: HederaTransfer | undefined;
  if (transferField !== undefined) {
    const t = transferOf(transferField.bytes);
    if (t === null) return null;
    transfer = t;
  }
  return {
    id: { account, seconds: s, nanos: Number(ns) },
    node,
    maxFee: (feeField === undefined ? 0n : feeField.varint).toString(),
    validDuration,
    memo,
    ...(transfer === undefined ? {} : { transfer }),
    bodyBytes: new Uint8Array(bodyBytes),
  };
}

/**
 * `CryptoTransferTransactionBody`: `transfers` (1), a `TransferList` of `AccountAmount`s, and `tokenTransfers` (2),
 * each a `TokenTransferList` of `token` (1), `transfers` (2) and `expected_decimals` (4). Null for any other field, NFT
 * transfers (3) among them, or a row that is not an `AccountAmount` of `accountID` (1), `amount` (2) and
 * `is_approval` (3) alone.
 */
function transferOf(bytes: Uint8Array): HederaTransfer | null {
  const fields = fieldsOf(bytes);
  if (fields === null || fields.some((f) => f.n !== 1 && f.n !== 2) || fields.some((f) => f.wt !== 2)) return null;
  const list = single(fields, 1, 2);
  if (list === null) return null;
  let hbar: HederaRow[] = [];
  if (list !== undefined) {
    const rows = rowsOf(list.bytes, 1);
    if (rows === null) return null;
    hbar = rows;
  }
  const tokens: { token: string; rows: HederaRow[] }[] = [];
  for (const f of fields.filter((x) => x.n === 2)) {
    const t = fieldsOf(f.bytes);
    if (t === null || t.some((x) => x.n !== 1 && x.n !== 2 && x.n !== 4)) return null;
    const token = single(t, 1, 2);
    if (!token) return null;
    const id = accountOf(token.bytes);
    const rows = rowsOf(f.bytes, 2);
    if (id === null || rows === null) return null;
    tokens.push({ token: id, rows });
  }
  return { hbar, tokens };
}

/** The `AccountAmount`s numbered `n` in a message. */
function rowsOf(bytes: Uint8Array, n: number): HederaRow[] | null {
  const fields = fieldsOf(bytes);
  if (fields === null) return null;
  const out: HederaRow[] = [];
  for (const f of fields.filter((x) => x.n === n)) {
    if (f.wt !== 2) return null;
    const a = fieldsOf(f.bytes);
    if (a === null || a.some((x) => x.n < 1 || x.n > 3)) return null;
    const id = single(a, 1, 2);
    const amount = single(a, 2, 0);
    const approval = single(a, 3, 0);
    if (!id || amount === null || approval === null) return null;
    const account = accountOf(id.bytes);
    if (account === null) return null;
    const z = amount === undefined ? 0n : amount.varint;
    const value = z & 1n ? -((z + 1n) >> 1n) : z >> 1n;
    out.push({ account, amount: value.toString(), isApproval: approval !== undefined && approval.varint !== 0n });
  }
  return out;
}

/** `AccountID` {shardNum 1, realmNum 2, accountNum 3} as "shard.realm.num"; an alias account is not read. */
function accountOf(bytes: Uint8Array): string | null {
  const f = fieldsOf(bytes);
  if (f === null || f.some((x) => x.n === 4)) return null;
  const parts: bigint[] = [];
  for (const n of [1, 2, 3]) {
    const x = single(f, n, 0);
    if (x === null) return null;
    const v = x === undefined ? 0n : int64Of(x.varint);
    if (v < 0n) return null;
    parts.push(v);
  }
  return parts.join(".");
}

// ── settlement ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The Mirror Node's ledger: one mark, the record it serves, and positions ordered by consensus timestamp. */
function hederaLedger(coverage: "full" | "none"): Ledger<string, "consensus"> {
  return {
    coverage,
    final: "consensus",
    markOrder: () => 0,
    positionOrder: (a, b) => {
      const d = consensusKey(a) - consensusKey(b);
      return d < 0n ? -1 : d > 0n ? 1 : 0;
    },
  };
}

export type HederaQuery<Ref> = StatusQuery<Ref, string, "consensus", HederaCursor>;
type HederaFacts = Facts<string, "consensus", HederaCursor>;
type HederaSeen = HederaFacts["seen"][number];

/**
 * Whether a search position given is a `HederaCursor`: an object whose `at` is a consensus timestamp, whose
 * `undecoded`, where it has one, is a list of non-empty strings, and whose `walk`, where it has one, is a `HederaWalk`.
 */
function isHederaCursor(c: unknown): c is HederaCursor {
  if (!isObject(c) || consensusKey(c["at"]) < 0n) return false;
  const u = c["undecoded"];
  if (u !== undefined && !(Array.isArray(u) && u.every((t) => typeof t === "string" && t !== ""))) return false;
  return c["walk"] === undefined || isHederaWalk(c["walk"]);
}

/** A block number or a count: a non-negative safe integer. */
function isCount(n: unknown): n is number {
  return Number.isSafeInteger(n) && (n as number) >= 0;
}

/**
 * Whether a walk carried is a `HederaWalk`: `target` and `next` block numbers, `issued` a block number and a
 * consensus timestamp, `blocks` a list of ranges with counts, `after` and `id` consensus timestamps, `listed` a count and
 * `window` and `fixed` true, each where present.
 */
function isHederaWalk(w: unknown): w is HederaWalk {
  if (!isObject(w) || !isCount(w["target"]) || !isCount(w["next"])) return false;
  const issued = w["issued"];
  if (!isObject(issued) || !isCount(issued["number"]) || consensusKey(issued["at"]) < 0n) return false;
  const b = w["blocks"];
  const blocks =
    b === undefined ||
    (Array.isArray(b) && b.every((x) => isObject(x) && consensusKey(x["from"]) >= 0n && consensusKey(x["to"]) >= 0n && isCount(x["count"])));
  return (
    blocks &&
    (w["after"] === undefined || consensusKey(w["after"]) >= 0n) &&
    (w["listed"] === undefined || isCount(w["listed"])) &&
    (w["id"] === undefined || consensusKey(w["id"]) >= 0n) &&
    (w["entry"] === undefined || (w["id"] !== undefined && isWalkEntry(w["entry"]))) &&
    (w["window"] === undefined || w["window"] === true) &&
    (w["fixed"] === undefined || w["fixed"] === true)
  );
}

/** Whether what a walk carries of the deciding entry under the id is in the form the walk writes it (`HederaWalk.entry`). */
function isWalkEntry(e: unknown): e is NonNullable<HederaWalk["entry"]> {
  if (!isObject(e)) return false;
  const { result, carries, party, kind, account, presented, moved, signer } = e;
  return (
    (result === "succeeded" || result === "failed") &&
    typeof carries === "boolean" &&
    (party === "payer" || party === "payee" || party === "other") &&
    (kind === "same" || kind === "other") &&
    (account === "payee" || account === "other" || account === "none") &&
    (presented === "yes" || presented === "no" || presented === "unshown") &&
    (moved === undefined || (Array.isArray(moved) && moved.every(isObject))) &&
    (signer === undefined || typeof signer === "string")
  );
}

/** The end of a presented id's validity, in nanoseconds: a body under the id lands at a consensus time no later. */
function validEndOf(ref: HederaRef): bigint {
  return consensusKey(ref.validStart) + BigInt(ref.validDuration) * 1_000_000_000n;
}

/** The payment a walk is for (`HederaWalk.for`): the digest of the reference's members its walk reads by. */
function forOf(ref: HederaRef): string {
  const { network, transactionId, validStart, validDuration, expectMemo, payer, payee, position } = ref;
  return digestOf({ network, transactionId, validStart, validDuration, expectMemo, payer, payee, position });
}

/** A walk's search position sealed for `ref` (`HederaWalk.for`, `HederaWalk.check`). */
function sealed(at: HederaCursor & { walk: Omit<HederaWalk, "for" | "check"> & { check?: string } }, ref: HederaRef): HederaCursor {
  const { check: _check, ...rest } = at.walk;
  const walk = { ...rest, for: forOf(ref) };
  return { ...at, walk: { ...walk, check: digestOf({ ...at, walk }) } };
}

/** Whether a search position is one the walk of `ref` wrote: its `for` this payment's, and its `check` its own. */
function isSealed(c: HederaCursor & { walk: HederaWalk }, ref: HederaRef): boolean {
  const { check, ...walk } = c.walk;
  return walk.for === forOf(ref) && check === digestOf({ ...c, walk });
}

/**
 * Whether the block the mirror lists is the one a position at issue names, by its hash: the mirror's `hash`, or, where the
 * position states 32 bytes, the first 32 of it, which are the hash a JSON-RPC relay gives the same block.
 */
function isBlockHash(stated: string, listed: string): boolean {
  const [a, b] = [stated.toLowerCase(), listed.toLowerCase()];
  return a === b || (a.length === 66 && b.length > 66 && b.startsWith(a));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/**
 * An entry's facts against the payer the reference names and the option's payee, from what landed: its signer, the
 * one account its rows debit, or the fee payer where they debit none (an act of another kind); `payee` where the payee
 * is among the accounts debited, `payer` where the payer is the one account debited and spent no allowance, `other`
 * otherwise; the account it names, `payee` where its rows credit the payee, `other` where they credit another account
 * and `none` where they credit only the node and the fee accounts; and what moved, each credited account with its
 * asset; and `debits`, how many accounts its rows debit. Null where a member the read needs is not well formed.
 */
async function entryFacts(
  entries: readonly MirrorEntry[],
  payee: string,
  payerMatches: (account: string) => boolean | Promise<boolean>,
): Promise<(Pick<HederaSeen, "transaction" | "position" | "party" | "account" | "moved" | "signer"> & { debits: number }) | null> {
  const user = entries[0]!;
  const id = typeof user.transaction_id === "string" ? MIRROR_ID.exec(user.transaction_id) : null;
  if (id === null) return null;
  // A scheduled execution's fee is charged to the schedule's payer, which the entry does not name: none is added back.
  const net = netOf(entries, user.scheduled ? null : id[1]!);
  if (net === null) return null;
  const { debited, approved, credited } = partiesOf(net, user.node, user.transaction_id!);
  const signers = debited.size === 0 ? [id[1]!] : [...debited];
  const one = signers.length === 1 ? signers[0]! : undefined;
  const party = signers.includes(payee) ? "payee" : one !== undefined && !approved && (await payerMatches(one)) ? "payer" : "other";
  const account = credited.some((m) => m.to === payee) ? "payee" : credited.length > 0 ? "other" : "none";
  return {
    transaction: user.transaction_id!,
    position: user.consensus_timestamp,
    party,
    account,
    moved: credited,
    ...(one === undefined ? {} : { signer: one }),
    debits: debited.size,
  };
}

/** The account the presented body names: `payee` where it credits the payee, `other` where it credits another, else `none`. */
function signedCredit(ref: HederaRef): "payee" | "other" | "none" {
  const rows = [...ref.presented.transfer.hbar, ...ref.presented.transfer.tokens.flatMap((t) => t.rows)];
  const credited = rows.filter((r) => BigInt(r.amount) > 0n).map((r) => r.account);
  return credited.includes(ref.payee) ? "payee" : credited.length > 0 ? "other" : "none";
}

/** The transaction ids of the other acts the caller gave, by transaction or by reference, in the mirror's form. */
function givenIds(others: unknown): Set<string> {
  const out = new Set<string>();
  if (!Array.isArray(others)) return out;
  for (const o of others as readonly unknown[]) {
    if (!isObject(o)) continue;
    const t = "ref" in o ? (isObject(o["ref"]) ? (o["ref"]["transactionId"] ?? o["ref"]["transaction"]) : undefined) : o["transaction"];
    const m = typeof t === "string" ? mirrorFormOf(t) : null;
    if (m !== null) out.add(m);
  }
  return out;
}

/** A transaction id in either spelling, `shard.realm.num@seconds.nanos` or the mirror's, in the mirror's; else null. */
function mirrorFormOf(t: string): string | null {
  if (MIRROR_ID.test(t)) return t;
  const m = /^((?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18})\.(?:0|[1-9][0-9]{0,18}))@(\d{1,19})\.(\d{1,9})$/.exec(t);
  return m === null ? null : `${m[1]}-${m[2]}-${m[3]!.padStart(9, "0")}`;
}

/** A decimal integer as `reference` writes a row's amount or the maximum fee: at most 20 digits, signed where `signed`. */
function isDecimal(v: unknown, signed: boolean): boolean {
  return typeof v === "string" && (signed ? /^-?(?:0|[1-9][0-9]{0,19})$/ : /^(?:0|[1-9][0-9]{0,19})$/).test(v);
}

/** Rows as `reference` writes them: each an entity account, a signed decimal amount and a boolean `isApproval`. */
function isRows(rows: unknown): boolean {
  return (
    Array.isArray(rows) &&
    rows.length <= MAX_ROWS &&
    rows.every((r) => isObject(r) && isEntity(r["account"]) && isDecimal(r["amount"], true) && typeof r["isApproval"] === "boolean")
  );
}

/** The payment presented as `reference` writes it: each body's node, the maximum fee and the transfer rows. */
function isPresented(p: unknown): boolean {
  if (!isObject(p) || !isObject(p["transfer"])) return false;
  const { hbar, tokens } = p["transfer"];
  return (
    Array.isArray(p["nodes"]) &&
    p["nodes"].length >= 1 &&
    p["nodes"].length <= MAX_LIST &&
    p["nodes"].every(isEntity) &&
    isDecimal(p["maxFee"], false) &&
    isRows(hbar) &&
    Array.isArray(tokens) &&
    tokens.length <= MAX_ROWS &&
    tokens.every((t) => isObject(t) && isEntity(t["token"]) && isRows(t["rows"]))
  );
}

/** Whether a reference is one `hederaStatus` reads: every member in its form. */
function isHederaRef(ref: unknown): ref is HederaRef {
  if (!isObject(ref) || !isHederaNetwork(ref["network"])) return false;
  return (
    typeof ref["transactionId"] === "string" &&
    MIRROR_ID.test(ref["transactionId"]) &&
    consensusKey(ref["validStart"]) >= 0n &&
    Number.isSafeInteger(ref["validDuration"]) &&
    (ref["validDuration"] as number) >= 0 &&
    typeof ref["expectMemo"] === "string" &&
    isEntity(ref["payer"]) &&
    typeof ref["payee"] === "string" &&
    isPresented(ref["presented"]) &&
    (ref["position"] === undefined || isAtIssue(ref["position"], ref["network"]))
  );
}

/**
 * The block the reference's position at issue names, as the mirror lists it: `blocks` asked from its number to its
 * number, the one block it lists, which must be that block in the mirror's form, else `unparseable`. Null where the
 * mirror lists none; the read's reason where it fails.
 */
async function issuedBlock(reader: HederaReader, number: bigint): Promise<MirrorBlock | null | UnreadableReason> {
  if (number > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  let listed: unknown;
  try {
    listed = await reader.blocks({ first: Number(number), last: Number(number) });
  } catch {
    return "transport";
  }
  const fault = listFault(listed);
  if (fault !== undefined) return fault;
  const blocks = listed as readonly unknown[];
  if (blocks.length === 0) return null;
  const b = blocks[0];
  return blocks.length === 1 && isBlock(b) && BigInt(b.number) === number ? b : "unparseable";
}

/**
 * The search for H over the payer's transactions: the acts it found, the entries it could not decode, by their
 * transaction ids, its position, the last point a page showed its view had reached, whether that point is the head the
 * read took, and the reason of a read that ended it at the position it began from (`searchForH`).
 */
type Search = { seen: HederaSeen[]; undecoded: Undecoded[]; at?: string; whole: boolean; ended?: UnreadableReason };

/**
 * A witness (the profile `x402/exact/hedera`, rule 13): a transaction at `at`, and an account it names. A page asked up
 * to `at` with the account beside the payer's lists that transaction only where the view that answered the page has
 * reached it, every block before it imported: the search's position may move to it. It shows nothing of a row the view
 * left out, so the search proves no absence through it.
 */
type Witness = { account: string; at: string };

/** A witness read: the witness, undefined where the mirror names none, or the reason the read failed. */
type Witnessed = Witness | undefined | { readonly failed: UnreadableReason };

/** The reason a list read failed: an answer that is no list `unparseable`, and one past `PAGE_LIMIT` entries `too-large`. */
function listFault(listed: unknown): UnreadableReason | undefined {
  return !Array.isArray(listed) ? "unparseable" : listed.length > PAGE_LIMIT ? "too-large" : undefined;
}

/**
 * The newest account creation at or before `t` that the reader's `created` names and whose `transfers` credit the
 * account it creates, as a witness: no transaction names that account before its creation, so it adds the one entry to
 * the pages. Undefined where the reader names none; `failed`, `transport`, where it refuses, and by `listFault` where it
 * answers out of its form.
 */
async function creationAt(reader: HederaReader, t: string): Promise<Witnessed> {
  let created: unknown;
  try {
    created = await reader.created(t);
  } catch {
    return { failed: "transport" };
  }
  const fault = listFault(created);
  if (fault !== undefined) return { failed: fault };
  let found: Witness | undefined;
  for (const e of created as readonly unknown[]) {
    if (!isObject(e) || e["name"] !== "CRYPTOCREATEACCOUNT" || e["result"] !== SUCCESS || !isEntity(e["entity_id"])) continue;
    const k = consensusKey(e["consensus_timestamp"]);
    if (k < 0n || k > consensusKey(t) || (found !== undefined && k <= consensusKey(found.at))) continue;
    const rows = e["transfers"];
    const credits =
      Array.isArray(rows) &&
      rows.some((r) => isObject(r) && r["account"] === e["entity_id"] && typeof r["amount"] === "number" && r["amount"] > 0);
    if (credits) found = { account: e["entity_id"] as string, at: e["consensus_timestamp"] as string };
  }
  return found;
}

/**
 * The newest transaction at or before `t` that the reader's `newest` names, as a witness, with the account of the
 * highest number among those its `transfers` and `token_transfers` name, the payer aside: the account created last, as
 * a rule the one with the fewest entries before it. Undefined where the reader names none, or the transaction names no
 * other account; `failed`, `transport`, where the reader refuses, and by `listFault` where it answers out of its form.
 */
async function transactionAt(reader: HederaReader, t: string, payer: string): Promise<Witnessed> {
  let listed: unknown;
  try {
    listed = await reader.newest(t);
  } catch {
    return { failed: "transport" };
  }
  const fault = listFault(listed);
  if (fault !== undefined) return { failed: fault };
  let e: Record<string, unknown> | undefined;
  for (const x of listed as readonly unknown[]) {
    const k = isObject(x) ? consensusKey(x["consensus_timestamp"]) : -1n;
    if (k >= 0n && k <= consensusKey(t) && (e === undefined || k > consensusKey(e["consensus_timestamp"]))) e = x as Record<string, unknown>;
  }
  if (e === undefined) return undefined;
  let account: string | undefined;
  for (const m of ["transfers", "token_transfers"] as const) {
    const rows = e[m];
    if (!Array.isArray(rows)) continue;
    for (const r of rows as readonly unknown[]) {
      const a = isObject(r) ? r["account"] : undefined;
      if (isEntity(a) && a !== payer && (account === undefined || entityKey(a) > entityKey(account))) account = a;
    }
  }
  return account === undefined ? undefined : { account, at: e["consensus_timestamp"] as string };
}

/** An entity `shard.realm.num` as one number that orders entities as the network numbers them. */
function entityKey(a: string): bigint {
  const [shard, realm, num] = a.split(".").map(BigInt) as [bigint, bigint, bigint];
  return (shard << 128n) | (realm << 64n) | num;
}

/**
 * A witness within the window a page was cut at, after `floor` and at or before `end`: the newest account creation in
 * it that credits the account it creates, else its newest transaction; `failed` where the read of the newest
 * transaction failed, the creation's read having given none.
 */
async function windowAt(reader: HederaReader, end: string, floor: string, payer: string): Promise<Witnessed> {
  const created = await creationAt(reader, end);
  if (isWitness(created) && consensusKey(created.at) > consensusKey(floor)) return created;
  const newest = await transactionAt(reader, end, payer);
  return isWitness(newest) ? (consensusKey(newest.at) > consensusKey(floor) ? newest : undefined) : newest;
}

function isWitness(w: Witnessed): w is Witness {
  return w !== undefined && !("failed" in w);
}

/**
 * The listing search for H of a read whose reference states no position (the profile `x402/exact/hedera`, rule 13):
 * the payer's transactions after `from` up to `head`, the end of the newest block read first, page by page, each entry that decides and whose memo is H's string
 * byte for byte classified. Every page is asked up to a witness, a transaction the read knows, with an account it names
 * beside the payer's. A view that lists an entry has imported every block up to it, so a page shows how far the view
 * that answered it reached, and the search's position, the consensus timestamp of the last entry a page listed, is a
 * point every view it read had reached; a view can still leave a row out, so the search proves no absence. It is read
 * to two witnesses in turn: the newest account creation at or before `head` that credits the account it creates, where
 * it lies after the position, and then the transaction at `head` itself, with the account of the highest number its
 * rows name; a page that lists the transaction at `head` reaches the head, and the search is read whole there. Where
 * the mirror names no
 * transaction at `head`, the pages after the creation are asked up to `head` with the creation's account, so that an
 * act there is found, and the search is read whole only where a page lists a transaction at `head`. A position at or
 * after `head` is read whole with no page. An entry under the presented id is the one the id's read already holds;
 * where that read held none that decides, an entry under the id that decides holds the search before it, the two reads
 * having been answered by views that differ. An entry that names the witness's account and not the payer's is no
 * transaction of the payer's. A page that lists no entry and names a next page with a later lower bound, the end of the
 * window the mirror cut the page at, is asked again up to a witness within that window, the newest account creation in
 * it that credits its account, else its newest transaction, and the search goes on from that witness once a page lists
 * it. An entry it cannot decode is named by its transaction id, and the search reads on past it: it holds no position,
 * and the answer's search position carries it (read-status rule 19). A page the mirror refuses or answers out of its
 * form (no list, a `next` that is no link, more than 100 entries, an entry with no consensus timestamp in the range
 * asked, or, on a page that lists no entry, a `next` the read cannot follow: one with no single `gt:` bound, for other
 * accounts than the payer's and the witness's, or whose bound is not past the search's position) ends the search at the
 * last entry read, and so do a witness read that fails where the search has no other witness to read to and a read of
 * a window's witness that fails; a `next` whose bound is at or past the witness's transaction holds the search where it
 * is, the page answered by a view behind the witness. The search moves on where its position is past `from`; where a
 * read ended it without moving it on, `ended` is that read's reason (read-status rule 19).
 */
async function searchForH(
  ref: HederaRef,
  reader: HederaReader,
  from: string,
  head: string,
  idHeld: boolean,
  classify: (e: MirrorEntry) => Promise<HederaSeen | null | undefined>,
): Promise<Search> {
  const seen: HederaSeen[] = [];
  const undecoded: Undecoded[] = [];
  let cursor = from;
  // A position at or after the head is one an earlier read's pages reached: nothing is left to read.
  if (consensusKey(cursor) >= consensusKey(head)) return { seen, undecoded, at: cursor, whole: true };
  // The failure that ended the search, and the last witness read that failed.
  let ended: UnreadableReason | undefined;
  let witnessFailed: UnreadableReason | undefined;
  const witnessOf = (w: Witnessed): Witness | undefined => {
    if (isWitness(w)) return w;
    if (w !== undefined) witnessFailed = w.failed;
    return undefined;
  };
  const creation = witnessOf(await creationAt(reader, head));
  // The leg to the head: the transaction at the head as its witness; with none, the creation's account, which finds an
  // act up to the head and moves the position only to the last entry a page lists.
  const toHead = async (): Promise<Witness | undefined> => {
    const w = witnessOf(await transactionAt(reader, head, ref.payer));
    if (w !== undefined && consensusKey(w.at) === consensusKey(head)) return w;
    return creation === undefined ? undefined : { account: creation.account, at: head };
  };
  let leg = creation !== undefined && consensusKey(creation.at) > consensusKey(cursor) ? creation : await toHead();
  let target = leg;
  let whole = false;
  pages: for (let page = 0; page < MAX_SEARCH_PAGES && leg !== undefined && target !== undefined; page++) {
    let answer: MirrorPage;
    try {
      answer = await reader.accountTransactions({ account: ref.payer, after: cursor, until: target.at, witness: target.account });
    } catch {
      ended = "transport";
      break;
    }
    const fault = isObject(answer) ? listFault(answer.transactions) : "unparseable";
    if (fault !== undefined || (answer.next !== null && typeof answer.next !== "string")) {
      ended = fault ?? "unparseable";
      break;
    }
    let reached = false;
    for (const e of answer.transactions as readonly unknown[]) {
      const t = isObject(e) ? e["consensus_timestamp"] : undefined;
      const k = consensusKey(t);
      // An entry with no consensus timestamp in the range cannot be placed: the page is out of the reader's form.
      if (k <= consensusKey(cursor) || k > consensusKey(target.at)) {
        ended = "unparseable";
        break pages;
      }
      if (k === consensusKey(target.at)) reached = true;
      // An entry of the witness's account is no transaction of the payer's unless it names the payer.
      if (namesAccount(e, target.account) && !namesAccount(e, ref.payer)) {
        cursor = t as string;
        continue;
      }
      if (isEntry(e) && e.transaction_id === ref.transactionId && !e.scheduled) {
        // The id's read held no entry that decides, and the search lists one: the two were answered by views that differ.
        if (!idHeld && decides(e)) break pages;
        cursor = t as string;
        continue;
      }
      const id = isObject(e) && typeof e["transaction_id"] === "string" && MIRROR_ID.test(e["transaction_id"]) ? e["transaction_id"] : undefined;
      const s = isEntry(e) ? await classify(e) : null;
      // An entry it cannot decode is named, and the search reads on past it (read-status rule 19).
      if (s === null) undecoded.push({ transaction: id ?? (t as string) });
      else if (s !== undefined) seen.push(s);
      cursor = t as string;
    }
    if (reached) {
      // A window's witness reached: the leg goes on from it.
      if (target !== leg) {
        target = leg;
        continue;
      }
      if (consensusKey(leg.at) >= consensusKey(head)) {
        whole = true;
        break;
      }
      leg = await toHead();
      target = leg;
      continue;
    }
    if (answer.next === null) break;
    if (answer.transactions.length > 0) continue;
    // A page with no entry whose next page starts later: the mirror cut it at a window that ends at that lower bound, and
    // nothing in the window is shown absent until a page asked up to a witness within it lists the witness.
    // A `next` the read cannot follow, one with no such bound or for other accounts, or one that points back, is out of
    // the reader's form and ends the search; a window that ends at or past the witness was answered by a view behind it,
    // which clears, and the search holds where it is.
    const bound = boundOf(answer.next, ref.payer, target.account);
    if (bound === undefined || consensusKey(bound) <= consensusKey(cursor)) {
      ended = "unparseable";
      break;
    }
    if (consensusKey(bound) >= consensusKey(target.at)) break;
    const w = await windowAt(reader, bound, cursor, ref.payer);
    if (!isWitness(w)) {
      // A window's witness read that failed ends the search; with no witness named, it holds where it is.
      if (w !== undefined) ended = w.failed;
      break;
    }
    target = w;
  }
  // The read that ended the search: the failure that ended it, or with no witness to read to, the witness read that
  // failed; with neither, the search holds where it is. Where it ended the search at `from`, the next call would make
  // the reads this one made and end where it did: `ended` is its reason (read-status rule 19).
  const why = ended ?? (leg === undefined || target === undefined ? witnessFailed : undefined);
  const moved = consensusKey(cursor) > consensusKey(from);
  return { seen, undecoded, at: cursor, whole, ...(why === undefined || moved || whole ? {} : { ended: why }) };
}

/**
 * The lower bound a page's `next` link names, its `timestamp` `gt:` value, where the link is a page of the
 * transactions of `account` and `witness`, with one such bound; else undefined.
 */
function boundOf(next: string, account: string, witness: string): string | undefined {
  const at = next.indexOf("?");
  if (at < 0) return undefined;
  const q = new URLSearchParams(next.slice(at + 1));
  const ids = q.getAll("account.id");
  if (ids.length !== 2 || !ids.includes(account) || !ids.includes(witness)) return undefined;
  const bounds = q.getAll("timestamp").filter((t) => t.startsWith("gt:"));
  if (bounds.length !== 1) return undefined;
  const bound = bounds[0]!.slice(3);
  return consensusKey(bound) >= 0n ? bound : undefined;
}

/** Whether an entry names `account`: its transaction id's account, or a row of its transfers. */
function namesAccount(e: unknown, account: string): boolean {
  if (!isObject(e)) return false;
  const id = typeof e["transaction_id"] === "string" ? MIRROR_ID.exec(e["transaction_id"]) : null;
  if (id !== null && id[1] === account) return true;
  return (["transfers", "token_transfers", "staking_reward_transfers"] as const).some((m) => {
    const rows = e[m];
    return Array.isArray(rows) && rows.some((r) => isObject(r) && r["account"] === account);
  });
}

/** Whether the mirror holds records back to `t`: the start of its oldest block at or before `t`, or archival. */
async function holds(reader: HederaReader, t: string): Promise<boolean | UnreadableReason> {
  let oldest: string;
  try {
    oldest = await reader.oldest();
  } catch {
    return "transport";
  }
  if (oldest === "archival") return true;
  if (consensusKey(oldest) < 0n) return "unparseable";
  return consensusKey(oldest) <= consensusKey(t);
}

/** The mirror's newest block, read first: a block in its form, else the reason its read failed. */
async function newestOf(reader: HederaReader): Promise<MirrorBlock | UnreadableReason> {
  try {
    const b = await reader.newestBlock();
    return isBlock(b) ? b : "unparseable";
  } catch {
    return "transport";
  }
}

/**
 * Whether a block is in the mirror's form: a block number, a count, and a range whose start is not after its end. Only
 * these members are read.
 */
function isBlock(b: unknown): b is MirrorBlock {
  if (!isObject(b) || !isCount(b["number"]) || !isCount(b["count"]) || !isObject(b["timestamp"])) return false;
  const from = consensusKey(b["timestamp"]["from"]);
  const to = consensusKey(b["timestamp"]["to"]);
  return from >= 0n && to >= from;
}

/**
 * Whether the landed entry is the body presented, member by member as the mirror shows it (the profile
 * `x402/exact/hedera`, rule 12): the transaction id and valid start, the memo, the valid duration, the maximum fee,
 * the node, any the presented list names, and the transfer rows: each HBAR row read with its staking reward taken out
 * and the fee added back, the rows of the node and of the fee accounts and the rows that net to zero set aside, and the
 * token rows. `unshown` where the entry lacks a member, the body itself lists the node or a fee account, or the entry
 * assessed a custom fee. An entry with no `assessed_custom_fees`, a member the mirror's `TransactionDetail` makes
 * optional and leaves out where no custom fee is assessed, assessed none, as one with `[]`; a member that is not an
 * array is not shown.
 */
function presentedOf(e: MirrorEntry, ref: HederaRef): "yes" | "no" | "unshown" {
  const p = ref.presented;
  if (
    typeof e.transaction_id !== "string" ||
    typeof e.valid_start_timestamp !== "string" ||
    typeof e.valid_duration_seconds !== "string" ||
    typeof e.max_fee !== "string" ||
    typeof e.node !== "string" ||
    (e.assessed_custom_fees !== undefined && !Array.isArray(e.assessed_custom_fees))
  ) {
    return "unshown";
  }
  const listed = [...p.transfer.hbar, ...p.transfer.tokens.flatMap((t) => t.rows)].map((r) => r.account);
  if ((e.assessed_custom_fees ?? []).length > 0 || listed.some((a) => a === e.node || FEE_ACCOUNTS.has(a) || p.nodes.includes(a))) {
    return "unshown";
  }
  const memo = memoOf(e);
  if (
    e.transaction_id !== ref.transactionId ||
    consensusKey(e.valid_start_timestamp) !== consensusKey(ref.validStart) ||
    memo === null ||
    !sameBytes(memo, ENCODER.encode(ref.expectMemo)) ||
    e.valid_duration_seconds !== String(ref.validDuration) ||
    e.max_fee !== p.maxFee ||
    !p.nodes.includes(e.node)
  ) {
    return "no";
  }
  const net = netOf([e], ref.transactionId.split("-")[0]!);
  if (net === null) return "unshown";
  const landed: string[] = [];
  for (const [asset, byAccount] of net) {
    for (const [account, c] of byAccount) {
      if (c.amount === 0n || (asset === "0.0.0" && (account === e.node || FEE_ACCOUNTS.has(account)))) continue;
      landed.push(`${asset}|${account}|${c.amount}|${c.approval}`);
    }
  }
  const body = [
    ...p.transfer.hbar.map((r) => `0.0.0|${r.account}|${r.amount}|${r.isApproval && BigInt(r.amount) < 0n}`),
    ...p.transfer.tokens.flatMap((t) => t.rows.map((r) => `${t.token}|${r.account}|${r.amount}|${r.isApproval && BigInt(r.amount) < 0n}`)),
  ];
  return landed.length === body.length && body.every((r) => landed.includes(r)) ? "yes" : "no";
}

/**
 * How the read classifies an entry: `classify`, an entry's facts with `presented` (null where it cannot be parsed, or,
 * where `guarded`, where its rows may hide that it is the act); and `isAct`, whether a transaction it classified is the
 * act asked about.
 */
interface Classifier {
  readonly memo: Uint8Array;
  classify(group: readonly MirrorEntry[], consumed: boolean, guarded: boolean): Promise<HederaSeen | null>;
  isAct(s: HederaSeen): boolean;
}

/** Whether a member of an entry lists no row: absent, or an empty list. */
function noRows(rows: unknown): boolean {
  return rows === undefined || (Array.isArray(rows) && rows.length === 0);
}

/** The classifier of a read of `ref` for `query` (the profile `x402/exact/hedera`, rules 10 to 14). */
function classifierOf(ref: HederaRef, query: HederaQuery<HederaRef>): Classifier {
  const given = givenIds(query.others);
  const memo = ENCODER.encode(ref.expectMemo);
  const kindOf = (e: MirrorEntry): "same" | "other" | null =>
    typeof e.name !== "string" ? null : e.name === "CRYPTOTRANSFER" ? "same" : "other";
  const isAct = (s: HederaSeen): boolean =>
    s.result === "succeeded" &&
    s.carries &&
    s.party === "payer" &&
    s.kind === "same" &&
    s.given !== true &&
    (query.act === "agreement" || s.account === "payee");
  /**
   * An entry's facts, with `presented`: the entry under the id compared with the body presented (rule 12), and any
   * other `no`, its transaction id differing; null where it cannot be parsed. Where `guarded`, the read proving absence,
   * null as well for a crypto transfer that carries H, succeeded and was not given, whose rows a mirror may have shorn of
   * what would make it the act (rule 14): rows that debit no account, a payer's debit the mirror may have dropped; or, for
   * the act `payment`, rows that debit the payer alone, spending no allowance, and credit the payee in no row, with its
   * HBAR rows or its token and NFT rows all absent, a credit to the payee the mirror may have dropped. A mirror with
   * `persist.cryptoTransferAmounts` off lists no HBAR row, and one with `persist.tokens` off no token or NFT row, and
   * nothing in the entry says so. Null as well, where `guarded`, for such a transfer a schedule executed whose rows do
   * not debit the payer alone: they are read with no fee added back, the network charging its fee to the schedule's
   * payer, which the entry does not name, so an account they debit beside the payer, or in its place, may only have paid
   * the fee.
   */
  const classify = async (group: readonly MirrorEntry[], consumed: boolean, guarded: boolean): Promise<HederaSeen | null> => {
    const e = group[0]!;
    const m = memoOf(e);
    const kind = kindOf(e);
    if (m === null || kind === null) return null;
    const read = await entryFacts(group, ref.payee, (a) => a === ref.payer);
    if (read === null) return null;
    const failed = e.result !== SUCCESS;
    // A failed result under the id is the act's own (the profile `x402/exact/hedera`, rule 11): its rows show the fee
    // alone, so they name no signer and move nothing. The account it names is the one the body presented credits, by
    // that rule and not by a read: the id names the settler, whose key could land another body under it, and the mirror
    // shows nothing of what a failed body would have credited. Whether it carries H is read from its memo.
    const { signer, debits, ...facts } = read;
    const s: HederaSeen = {
      ...facts,
      ...(failed && consumed
        ? { party: "payer" as const, kind: "same" as const, account: signedCredit(ref) }
        : { kind, ...(signer === undefined ? {} : { signer }) }),
      mark: "consensus",
      result: failed ? "failed" : "succeeded",
      consumed,
      carries: sameBytes(m, memo),
      presented: consumed ? presentedOf(e, ref) : "no",
      ...(given.has(facts.transaction) ? { given: true } : {}),
    };
    const hidden =
      s.result === "succeeded" &&
      s.carries &&
      s.kind === "same" &&
      s.given !== true &&
      (debits === 0 ||
        // A scheduled execution, read with no fee added back: an account its rows debit beside the payer, or in its
        // place, may only have paid the fee as the schedule's payer, so the rows show no one signer.
        (e.scheduled && s.party !== "payer") ||
        (query.act === "payment" &&
          s.party === "payer" &&
          s.account !== "payee" &&
          (noRows(e.transfers) || (noRows(e.token_transfers) && noRows(e.nft_transfers)))));
    return guarded && hidden ? null : s;
  };
  return { memo, classify, isAct };
}

/**
 * The read of the act the query asks about (the profiles `read-status` and `x402/exact/hedera`, rules 11 to 14). The
 * entries under the presented transaction id, its single-use value, are read first after the mirror's newest block: an
 * entry under the id that decides consumed the id, and is the act where it succeeded, its memo is H's string, it is the
 * payer's own transfer and, for the act `payment`, it credits the option's payee; a failed result under the id is the
 * act's own failed result. Wherever no entry under the id is the act asked about, the search for H looks for the act
 * under whatever transaction id. Which search it makes turns on the position at issue the reference states, which
 * `reference` takes from the option the payment answers (read-status rule 4); an `after` a caller writes into its query
 * is not read.
 *
 * Where the reference states a position, a mirror block's number and hash, the read takes the end of that block, its last
 * transaction's consensus timestamp, as the mirror's `blocks` lists it, as its start, and the search is the walk of the
 * mirror's blocks, which proves absence: from the block after the newest that ends at or before the earlier of the
 * start and the valid start (the block the position names, where the valid start is not earlier), to the end of the
 * block before the newest block the walk read, its head, which a `failed` answer states as `through`. The walk follows
 * the mirror's newest block until it shows that the id can land no more, the newest block it read starting after the
 * id's validity or after the entry that consumed it, or that entry met in a block below it: that newest block is then
 * its end, which its position carries (`HederaWalk.fixed`), and no later block moves it. A walk read whole to its end
 * that still answers `pending`, as one an entry it could not decode holds, gives its position without it, so that the
 * next call reads on above it (read-status rule 19). Where the mirror lists that block under another hash, the
 * read proves nothing from the position: the call still looks for the act, and where it finds none answers `unreadable`,
 * `position-mismatch` (read-status rules 4 and 19). A block the
 * mirror's newest block read first numbers or passes, or one whose end is at or after that block's start, lies above
 * that head: the read makes no walk, and answers `pending`, `search-incomplete`, with range left, an act the lookup by id
 * found standing; a block below the newest that the mirror does not list is `unreadable`, `history-gap`. The walk
 * carries the block and its end to each later call (`HederaWalk.issued`), which reads it no more. Below the start the
 * walk reads the presented id's validity window alone, and where that window ends before the start, it goes on after
 * the block the position names once the window is shown whole. Each block's listing of every transaction in its range is held to the
 * block's `count`, taken only from a block page that also lists the block after it, its numbers consecutive; a listing
 * short of a count is `history-gap`, one past it, an entry outside every block or a page out of its form `unparseable`,
 * and a block page that lists no block after the first it asks holds the walk where it is. Each entry that carries H
 * and decides or is a transaction a schedule executed, or is under the presented id, is classified, a scheduled
 * execution read with no fee added back and held where its rows do not debit the payer alone; an entry whose rows may
 * hide that it is the act is held as one the search could not decode, and named by the lookup by id it is
 * `unparseable`. The id is
 * unconsumed while the walk meets no entry under it that decides: `pending`, `instrument-live` until the newest block the
 * walk read starts after the valid start plus the valid duration, so that a body under the id could land in none but the
 * blocks below it, and `failed`, `instrument-unused` then; a deciding entry under the
 * id that is not the act answers `failed`, `instrument-consumed` or `transaction-failed`, or `before-position` where it
 * lies at or before the start, each once the walk is whole and found no act, an act found deciding first wherever it
 * lies; one after the head, as the lookup can find one in the newest block, answers `pending`, `search-incomplete`, with
 * no range left. A call makes at most 16 reader calls on the walk, and the search position, `walk`, carries it to the next
 * call, which reads on where this one stopped and reads the newest block again only once the walk reaches the block it
 * carries, holding where that newest block is an earlier one, since the head is the one the endpoint serves at the
 * read; the deciding entry under the id an earlier call met is named by what the position carries of
 * it (`HederaWalk.entry`), and read again by the lookup, once the walk is whole, only where it could be the act asked
 * about, as one the caller gave as another act and gives no more.
 *
 * Where the reference states none, the read has no position at issue (read-status rule 18): it asks the mirror no
 * history and makes no walk,
 * and the search is the listing of the payer's transactions, from the start of the chain, which a mirror that keeps less
 * answers from the earliest history it serves, or from the search position an earlier answer returned, to the end of the
 * newest block, read to the newest account creation at or before
 * it that credits the account it creates and then to the transaction at the head, a witness's account named on each
 * page: it proves no absence, the listing able to leave a row out, so where it is read whole and finds no act the answer
 * is `pending`, `absence-unproven`, and never `failed`; an id with no deciding entry is counted unconsumed only by that
 * search, so the read never answers `instrument-live`. A deciding entry under the id after the position the listing
 * reached, as the lookup can find one in a block newer than the one read first, holds the answer `pending`,
 * `search-incomplete`, with no range left, since only a later head's pages list it.
 *
 * On either search, an entry the search cannot decode is named by its transaction id, or by its consensus timestamp
 * where its id is not in the mirror's form, and the search reads on past it; the search position carries it, and while
 * one stands no answer states absence (read-status rule 19). A read that ends the search where the call began is
 * `unreadable` by its reason, `transport` for a refused read, unless what was read settles the act; where the search
 * moved on, the answer is `pending`, `search-incomplete`, at its position.
 * A search position given that is not a `HederaCursor`, one that carries `walk` given to a read whose reference states
 * no position, one that carries none given to a read whose reference states one, one whose walk is for another payment or
 * under another stated position, and one edited in a member, are `unreadable`, `unparseable`, with nothing read, and so is a reference whose position is
 * not a block number and a hash. A `settled` answer states `presented`.
 */
export async function hederaStatus(ref: HederaRef, reader: HederaReader, query: HederaQuery<HederaRef>): Promise<HederaStatus> {
  const unreadable = (reason: UnreadableReason): HederaStatus => ({ state: "unreadable", reason, foreign: [] });
  if (!isHederaRef(ref)) return unreadable("unparseable");
  // A query that is not one asking about an act, or whose search position is not a `HederaCursor` of the search its
  // position chooses, is unparseable, as `decide` answers it, before anything is read.
  if (!isObject(query) || (query.act !== "payment" && query.act !== "agreement")) return unreadable("unparseable");
  // The start is the reference's position at issue alone (read-status rule 4): a walk carried from a read under another
  // position is not this read's.
  const issued = ref.position;
  const walk = isObject(query.search) ? query.search.walk : undefined;
  if (query.search !== undefined && (!isHederaCursor(query.search) || (walk !== undefined) !== (issued !== undefined))) {
    return unreadable("unparseable");
  }
  if (walk !== undefined && !isSealed({ ...query.search!, walk }, ref)) return unreadable("unparseable");
  if (!isObject(reader) || reader.network !== ref.network) return unreadable("chain-mismatch");
  const c = classifierOf(ref, query);
  return issued === undefined ? listingStatus(ref, reader, query, c) : walkStatus(ref, reader, query, issued, c);
}

/**
 * The read whose reference states no position (`hederaStatus`): the mirror's newest block, the entries under the id,
 * and the listing search of the payer's transactions to the end of that block, which proves no absence.
 */
async function listingStatus(ref: HederaRef, reader: HederaReader, query: HederaQuery<HederaRef>, c: Classifier): Promise<HederaStatus> {
  const ledger = hederaLedger(HEDERA[EXACT].coverage);
  const unreadable = (reason: UnreadableReason): HederaStatus => ({ state: "unreadable", reason, foreign: [] });
  const newest = await newestOf(reader);
  if (typeof newest === "string") return unreadable(newest);
  const head = newest.timestamp.to;
  const entries = await entriesOf(ref.network, ref.transactionId, reader);
  if (entries !== "not-found" && typeof entries === "string") return unreadable(entries);
  const seen: HederaSeen[] = [];
  const own = entries === "not-found" ? [] : counted(entries);
  const under = own[0];
  let underSeen: HederaSeen | undefined;
  if (under !== undefined) {
    const s = await c.classify([under], true, false);
    if (s === null) return unreadable("unparseable");
    underSeen = s;
    seen.push(s);
  }
  const validEnd = validEndOf(ref);
  const lapsed = under === undefined && validEnd < consensusKey(head);

  let search: Search = { seen: [], undecoded: [], whole: false };
  // The search runs wherever no entry under the id is the act asked about, its validity open or passed: an id with no
  // entry that decides is counted unconsumed only by that lookup and by the search, so nothing else reads it unconsumed.
  // It lists from the start of the chain, which the mirror answers from the earliest history it serves, archival or
  // not: with no position the read proves no absence from it (read-status rule 18), so no history is asked of it.
  if (underSeen === undefined || !c.isAct(underSeen)) {
    const from = query.search !== undefined ? query.search.at : "0.0";
    search = await searchForH(ref, reader, from, head, under !== undefined, async (e) => {
      if (!executes(e)) return undefined;
      const m = memoOf(e);
      if (m === null) return null;
      return sameBytes(m, c.memo) ? c.classify([e], false, false) : undefined;
    });
  }
  // A search read whole reached the head the read took, or an earlier read's position beyond it: it is whole only where
  // the entry under the id lies at or before that position. It proves no absence, the listing able to leave a row out
  // (the profile `x402/exact/hedera`, rule 13), so it gives no `proven`, and `decide` answers `absence-unproven` where
  // it would answer `failed`. A lapse is read against the head, so the validity passed before it. An entry under the id
  // after that position, as the id's read, made after the newest block's, can find in a newer block, holds the answer
  // with no range left below the head: only a later head's pages list it (read-status rules 13 and 23).
  const past = under !== undefined && search.at !== undefined && consensusKey(under.consensus_timestamp) > consensusKey(search.at);
  const whole = search.whole && search.at !== undefined && !past;
  const facts: HederaFacts = {
    seen: [...seen, ...search.seen],
    // One mark, the latest consensus timestamp, which is final: the value read at the final mark is read at the head. No
    // read shows the id's state: an id with no entry that decides is counted unconsumed only by the entries under it and
    // the search, which a view behind the head, or one that left a row out, answers alike (`fromSearch`), and which
    // prove no absence, so `decide` never reads it unconsumed (read-status rules 22 and 25).
    value: { consumed: under !== undefined, lapsed, mark: "consensus", head: { consumed: under !== undefined }, fromSearch: true },
    // The position the search reached, on which `decide` writes the entries it could not decode (read-status rule 19).
    search: { whole, ...(search.at === undefined ? {} : { at: { at: search.at } }), ...(search.whole && past ? { rangeLeft: false } : {}) },
    // No position: the read finds the act by the id and by the listing, and states no absence that a read of state does
    // not prove, so a `failed`, a `not-found` or a `history-gap` it would otherwise give is `absence-unproven`
    // (read-status rule 18). It shows no history the act would be in.
    start: "none",
    history: false,
    // The head the listing reads to, the end of the newest block read first.
    through: head,
    ...(search.undecoded.length === 0 ? {} : { undecoded: search.undecoded }),
    // A read that ended the search at the position the call began from: `decide` answers `unreadable` by its reason
    // unless what was read decides (read-status rule 19). The entry under the id, read before the search, moves it
    // nowhere.
    ...(search.ended === undefined ? {} : { ended: search.ended }),
  };
  return decide(facts, fromReference(query, undefined), ledger);
}

/** The walk's place as it moves within one call: `HederaWalk` with its members filled in, and `at`. */
interface WalkState {
  target: number;
  next: number;
  blocks: { from: string; to: string; count: number }[];
  after: string;
  listed: number;
  id: string | undefined;
  entry: HederaWalk["entry"];
  /** The end of the last block shown whole, or of the block the walk starts after. */
  at: string;
  /** Whether the walk reads the presented id's validity window, which ends before the position (`HederaWalk.window`). */
  window: boolean;
  /** Whether `target` is the walk's end (`HederaWalk.fixed`). */
  fixed: boolean;
  /** The block the position at issue names, by its number, and its end, the start (`HederaWalk.issued`). */
  issued: { number: number; at: string };
}

/** The walk's place as the search position carries it before it is sealed: only the members that say something. */
function carriedOf(s: WalkState): { at: string; walk: Omit<HederaWalk, "for" | "check"> } {
  const walk = {
    target: s.target,
    next: s.next,
    ...(s.blocks.length === 0 ? {} : { blocks: s.blocks.map((b) => ({ ...b })) }),
    ...(consensusKey(s.after) === consensusKey(s.at) ? {} : { after: s.after }),
    ...(s.listed === 0 ? {} : { listed: s.listed }),
    ...(s.id === undefined ? {} : { id: s.id }),
    ...(s.entry === undefined ? {} : { entry: s.entry }),
    ...(s.window ? { window: true as const } : {}),
    ...(s.fixed ? { fixed: true as const } : {}),
    issued: { ...s.issued },
  };
  return { at: s.at, walk };
}

/** What a walk carries of the deciding entry under the id, as the read classified it (`HederaWalk.entry`). */
function entryOfSeen(s: HederaSeen): NonNullable<HederaWalk["entry"]> {
  const { result, carries, party, kind, account, presented, moved, signer } = s;
  return { result, carries, party, kind, account, presented, ...(moved === undefined ? {} : { moved }), ...(signer === undefined ? {} : { signer }) };
}

/** One walk's place as a comparable string: a call moves the search on where the place it answers differs from it. */
function placeOf(s: WalkState): string {
  return JSON.stringify(carriedOf(s));
}

/**
 * The lower bound a transaction page's `next` link names, its one `timestamp` `gt:` value, where it is a consensus
 * timestamp; else undefined.
 */
function windowEnd(next: string): string | undefined {
  const at = next.indexOf("?");
  if (at < 0) return undefined;
  const bounds = new URLSearchParams(next.slice(at + 1)).getAll("timestamp").filter((t) => t.startsWith("gt:"));
  if (bounds.length !== 1) return undefined;
  const bound = bounds[0]!.slice(3);
  return consensusKey(bound) >= 0n ? bound : undefined;
}

/**
 * The read whose reference states a position at issue, the mirror block `stated` (`hederaStatus`, the profile
 * `x402/exact/hedera`, rules 11 and 13): on the call that starts the walk, the mirror's newest block, the entries under
 * the id, the block the position names, held to the hash the position states, whose end is the start, and, where the
 * valid start is earlier, the block that ends at or before the valid start; then the walk, block page by block page and
 * transaction page by transaction page, each block's listing held to its `count`, to the end of the block before the
 * newest block read in the call, or before the walk's end, once it is fixed, below the position the id's validity
 * window alone.
 */
async function walkStatus(
  ref: HederaRef,
  reader: HederaReader,
  query: HederaQuery<HederaRef>,
  stated: NonNullable<HederaRef["position"]>,
  c: Classifier,
): Promise<HederaStatus> {
  const number = stated.number;
  const ledger = hederaLedger(HEDERA[EXACT].coverage);
  const unreadable = (reason: UnreadableReason): HederaStatus => ({ state: "unreadable", reason, foreign: [] });
  const seen: HederaSeen[] = [];
  const undecoded: Undecoded[] = [];
  let reads = 0;
  // The newest block read in this call, where one was.
  let newest: MirrorBlock | undefined;
  // The deciding entry under the id, as this call classified it, where it did.
  let idSeen: HederaSeen | undefined;
  /** The entries under the id that decide, from the lookup by id; null for the mirror's 404, or the read's fault. */
  const lookup = async (): Promise<MirrorEntry | null | UnreadableReason> => {
    reads++;
    const entries = await entriesOf(ref.network, ref.transactionId, reader);
    if (entries === "not-found") return null;
    if (typeof entries === "string") return entries;
    return counted(entries)[0] ?? null;
  };
  // An act found decides whatever a read not made would show, wherever it lies, at or before the position included
  // (read-status rules 16 and 19): the walk reads no further. An entry that consumed the id at or before the position
  // decides nothing alone: `before-position` waits for the walk read whole, as every other `failed` does.
  const decided = (): boolean => seen.some((s) => c.isAct(s));
  // The end of the id's validity window: a body under the id lands at a consensus time no later.
  const validEnd = validEndOf(ref);
  // Whether the mirror lists the block the position names under another hash, so that the read proves nothing from it.
  let mismatch = false;
  /**
   * Whether the id can land in no block from `n` on, the mirror's newest: consensus has passed the end of its validity
   * where that block starts, or the entry that consumed it, at `id`, lies below that block. The newest block is then the
   * walk's end: every block the id can have landed in lies below it.
   */
  const ends = (n: MirrorBlock, id: string | undefined): boolean => {
    const from = consensusKey(n.timestamp.from);
    return from > validEnd || (id !== undefined && consensusKey(id) < from);
  };

  let state: WalkState;
  // The start: the end of the block the position at issue names, as the mirror lists it, read on the call that starts the
  // walk and carried by the walk to each later call (`HederaWalk.issued`).
  let position: string;
  const given = query.search;
  if (given === undefined || given.walk === undefined) {
    const n = await newestOf(reader);
    reads++;
    if (typeof n === "string") return unreadable(n);
    newest = n;
    const under = await lookup();
    if (typeof under === "string") return unreadable(under);
    if (under !== null) {
      // The lookup names the entry by its id: one the read cannot decode, its rows among it, is `unparseable`.
      const s = await c.classify([under], true, true);
      if (s === null) return unreadable("unparseable");
      seen.push(s);
      idSeen = s;
      if (decided()) return decide({ seen, search: { whole: false }, history: true }, fromReference(query, undefined), ledger);
    }
    // A position in the newest block or past it lies above the walk's head, the end of the block before it, which is all
    // a call can show whole: the reader has not reached the position, and no walk is made from it. The answer is
    // `pending`, `search-incomplete`, its range left whole, an act the lookup found standing (read-status rule 18); the
    // next call takes the position again, with no search position. So does a block whose end, as the mirror lists it, is
    // at or after the start of the newest block.
    const aboveHead = (at: string | undefined) =>
      decide({ seen, search: { whole: false }, history: true, start: "above-head" }, fromReference(query, at), ledger);
    if (number >= BigInt(n.number)) return aboveHead(undefined);
    const issued = await issuedBlock(reader, number);
    reads++;
    // A mirror that does not list a block below its newest does not show that it holds the history (read-status rule 18).
    if (issued === null) return unreadable("history-gap");
    if (typeof issued === "string") return unreadable(issued);
    if (typeof issued.hash !== "string") return unreadable("unparseable");
    // A block under another hash than the position states proves nothing from the position, at any call; the call still
    // looks for the act, which stands where it finds it (read-status rules 4 and 19).
    mismatch = !isBlockHash(stated.hash, issued.hash);
    position = issued.timestamp.to;
    if (consensusKey(position) >= consensusKey(n.timestamp.from)) return aboveHead(position);
    // The walk starts after the newest block that ends at or before the earlier of the position and the valid start,
    // since a body under the id can land from its valid start: the block the position names, or, where the valid start
    // is earlier, the block that ends at or before it. Below the position only the id's own window is read.
    let first: MirrorBlock | null = issued;
    if (consensusKey(ref.validStart) < consensusKey(position)) {
      try {
        first = await reader.blockEndingBy(ref.validStart);
      } catch {
        return unreadable("transport");
      }
      reads++;
      // A mirror that lists no block at or before the start does not show that it holds the history (read-status rule 18).
      if (first === null) return unreadable("history-gap");
      if (!isBlock(first) || consensusKey(first.timestamp.to) > consensusKey(ref.validStart)) return unreadable("unparseable");
    }
    const at = first.timestamp.to;
    const window = validEnd < consensusKey(position);
    state = {
      target: n.number,
      next: first.number + 1,
      blocks: [],
      after: at,
      listed: 0,
      id: under?.consensus_timestamp,
      entry: idSeen === undefined ? undefined : entryOfSeen(idSeen),
      at,
      window,
      fixed: ends(n, under?.consensus_timestamp),
      issued: { number: issued.number, at: position },
    };
  } else {
    const w = given.walk;
    position = w.issued.at;
    state = {
      target: w.target,
      next: w.next,
      blocks: (w.blocks ?? []).map((b) => ({ from: b.from, to: b.to, count: b.count })),
      after: w.after ?? given.at,
      listed: w.listed ?? 0,
      id: w.id,
      entry: w.entry,
      at: given.at,
      window: w.window === true,
      fixed: w.fixed === true,
      issued: { number: w.issued.number, at: w.issued.at },
    };
  }
  const began = given?.walk === undefined ? undefined : placeOf(state);
  // The deciding entry under the id an earlier call read, named without asking the mirror for it again, so that one the
  // mirror no longer holds changes no answer. A crypto transfer that carries H and succeeded, which the caller does not
  // give, is read again instead, once the walk is whole: it could be the act asked about, or one whose rows hide that
  // it is, as the caller gave it in an earlier call, and no act is settled on from a search position.
  const carried = given?.walk?.entry;
  if (carried !== undefined) {
    const isGiven = givenIds(query.others).has(ref.transactionId);
    if (isGiven || !(carried.result === "succeeded" && carried.carries && carried.kind === "same")) {
      idSeen = { transaction: ref.transactionId, position: state.id!, mark: "consensus", consumed: true, ...carried, ...(isGiven ? { given: true } : {}) };
      seen.push(idSeen);
    }
  }

  /** Block `next` shown whole: its listing equals its count, a listing short of it `history-gap`, one past it `unparseable`. */
  const close = (): UnreadableReason | undefined => {
    const b = state.blocks[0]!;
    if (state.listed !== b.count) return state.listed < b.count ? "history-gap" : "unparseable";
    state.blocks.shift();
    state.next += 1;
    state.at = b.to;
    state.listed = 0;
    if (state.blocks.length === 0) state.after = b.to;
    return undefined;
  };

  /** An entry listed in block `next`, classified: the id's, or one that carries H, or one the walk cannot decode. */
  const meet = async (e: unknown, t: string): Promise<void> => {
    const named = isObject(e) && typeof e["transaction_id"] === "string" && MIRROR_ID.test(e["transaction_id"]) ? e["transaction_id"] : undefined;
    if (!isEntry(e)) {
      undecoded.push({ transaction: named ?? t });
      return;
    }
    if (!executes(e)) return;
    if (named === undefined) {
      undecoded.push({ transaction: t });
      return;
    }
    if (named === ref.transactionId && !e.scheduled) {
      // The deciding entry under the id: the lookup's, where this call read it there, or one a view the lookup read
      // left out, which the walk shows. A second entry under one id that decides is one the read cannot decode.
      if (state.id !== undefined && consensusKey(state.id) !== consensusKey(t)) {
        undecoded.push({ transaction: named });
        return;
      }
      state.id = t;
      // The entry that consumed the id lies in a block below the target: the id can land in no block past it.
      state.fixed = true;
      if (idSeen !== undefined) return;
      const s = await c.classify([e], true, true);
      if (s === null) undecoded.push({ transaction: named });
      else {
        seen.push(s);
        idSeen = s;
        state.entry = entryOfSeen(s);
      }
      return;
    }
    const m = memoOf(e);
    if (m === null) {
      undecoded.push({ transaction: named });
      return;
    }
    if (!sameBytes(m, c.memo)) return;
    const s = await c.classify([e], false, true);
    if (s === null) undecoded.push({ transaction: named });
    else seen.push(s);
  };

  /** One transaction page over the blocks read: each entry placed in its block, each block's listing held to its count. */
  const txPage = async (answer: unknown, until: string): Promise<UnreadableReason | undefined> => {
    if (!isObject(answer)) return "unparseable";
    const fault = listFault(answer["transactions"]);
    if (fault !== undefined) return fault;
    const next = answer["next"];
    if (next !== null && typeof next !== "string") return "unparseable";
    const entries = answer["transactions"] as readonly unknown[];
    for (const e of entries) {
      const t = isObject(e) ? e["consensus_timestamp"] : undefined;
      const k = consensusKey(t);
      // Each entry after the last listed and within the range asked, oldest first, and inside a block's range.
      if (k <= consensusKey(state.after) || k > consensusKey(until)) return "unparseable";
      while (consensusKey(state.blocks[0]!.to) < k) {
        const f = close();
        if (f !== undefined) return f;
      }
      if (k < consensusKey(state.blocks[0]!.from)) return "unparseable";
      state.listed += 1;
      if (state.listed > state.blocks[0]!.count) return "unparseable";
      state.after = t as string;
      await meet(e, t as string);
    }
    if (next === null) {
      // The listing ended at the last block's end: every block left is whole only where its listing equals its count.
      while (state.blocks.length > 0) {
        const f = close();
        if (f !== undefined) return f;
      }
      return undefined;
    }
    if (entries.length > 0) return undefined;
    // A page that lists nothing and names a later lower bound: the mirror cut the page at a window that ends there. The
    // walk goes on from it, and each block that ends within the window is whole only where its count is what was listed.
    const bound = windowEnd(next);
    if (bound === undefined || consensusKey(bound) <= consensusKey(state.after) || consensusKey(bound) > consensusKey(until)) {
      return "unparseable";
    }
    while (state.blocks.length > 0 && consensusKey(state.blocks[0]!.to) <= consensusKey(bound)) {
      const f = close();
      if (f !== undefined) return f;
    }
    if (state.blocks.length > 0) state.after = bound;
    return undefined;
  };

  /**
   * One block page from block `next`: consecutive numbers from it, each range after the one before. A block's count is
   * taken only from a page that also lists the block after it: the view that answered the page holds that next block,
   * and a view stopped by `importer.endDate` cuts only its newest block, so the block is whole there. The page's last
   * block is held for the next page, which asks from it.
   */
  const blockPage = (answer: unknown, last: number): UnreadableReason | "behind" | undefined => {
    const fault = listFault(answer);
    if (fault !== undefined) return fault;
    const listed = answer as readonly unknown[];
    let end = consensusKey(state.at);
    const blocks: { from: string; to: string; count: number }[] = [];
    for (const [i, b] of listed.entries()) {
      if (!isBlock(b) || b.number > last) return "unparseable";
      if (b.number !== state.next + i) return b.number > state.next + i ? "history-gap" : "unparseable";
      if (consensusKey(b.timestamp.from) <= end) return "unparseable";
      end = consensusKey(b.timestamp.to);
      blocks.push({ from: b.timestamp.from, to: b.timestamp.to, count: b.count });
    }
    // A page that lists no block after `next`: the view that answered it does not show `next` followed, and the walk
    // holds where it is.
    if (blocks.length < 2) return "behind";
    const taken = blocks.slice(0, -1);
    // Reading the id's window below the position, the walk takes no block past the first that ends at or after it.
    const lastOf = state.window ? taken.findIndex((b) => consensusKey(b.to) >= validEnd) : -1;
    state.blocks = lastOf < 0 ? taken : taken.slice(0, lastOf + 1);
    return undefined;
  };

  let ended: UnreadableReason | undefined;
  let whole = false;
  while (reads < MAX_WALK_READS && !decided()) {
    if (state.blocks.length === 0 && state.window && consensusKey(state.at) >= validEnd) {
      // The id's window is shown whole, and it ends before the position: every act after it and at or before the
      // position lies before the position at issue (read-status rule 4), and no body under the id lands there. The walk
      // goes on after the block the position names, the block that ends at the position, where that block is past its
      // place; one past it that ends no later than the walk's place is out of the mirror's form.
      const b = state.issued;
      if (b.number >= state.next && consensusKey(b.at) <= consensusKey(state.at)) {
        ended = "unparseable";
        break;
      }
      state.window = false;
      if (b.number >= state.next) {
        state.next = b.number + 1;
        state.at = b.at;
        state.after = b.at;
        state.target = Math.max(state.target, state.next);
      }
      continue;
    }
    if (state.blocks.length > 0) {
      const until = state.blocks.at(-1)!.to;
      let answer: unknown;
      try {
        answer = await reader.transactionsIn({ after: state.after, until });
      } catch {
        ended = "transport";
        break;
      }
      reads++;
      ended = await txPage(answer, until);
      if (ended !== undefined) break;
      continue;
    }
    if (state.next < state.target) {
      // Up to the newest block read, which follows the block before it on the page and is itself never taken.
      const last = Math.min(state.next + PAGE_LIMIT - 1, state.target);
      let answer: unknown;
      try {
        answer = await reader.blocks({ first: state.next, last });
      } catch {
        ended = "transport";
        break;
      }
      reads++;
      const r = blockPage(answer, last);
      if (r === "behind") break;
      ended = r;
      if (ended !== undefined) break;
      continue;
    }
    // Every block below the block the walk carries is shown whole. The newest block is read once a call: past the one
    // the walk carries, the walk goes on to it, unless that one is the walk's end, fixed by a call that showed the id can
    // land in no later block, at which the walk is whole (read-status rule 25). The head is the one the endpoint serves
    // at this read: where this call's newest block is below the one the walk carries, the view that answered is behind
    // the walk's place, a head carried from an earlier read decides nothing, and the walk holds where it is. A place the
    // walk carries at or after the start of the newest block is none it reached, every block it shows being below it.
    if (newest === undefined) {
      const n = await newestOf(reader);
      reads++;
      if (typeof n === "string") {
        ended = n;
        break;
      }
      newest = n;
    }
    if (newest.number > state.target && !state.fixed) {
      state.target = newest.number;
      state.fixed = ends(newest, state.id);
      continue;
    }
    if (newest.number < state.target) break;
    if (newest.number === state.target) state.fixed ||= ends(newest, state.id);
    if (consensusKey(state.at) >= consensusKey(newest.timestamp.from)) {
      ended = "unparseable";
      break;
    }
    whole = true;
    break;
  }
  // The entry under the id an earlier call met that could be the act asked about, which the walk no longer lists: read
  // again by its id once the walk is whole. A read of it that fails, or a mirror that no longer holds it, ends the search.
  // One the walk could not decode is named by the search position, and holds every answer of absence already.
  const heldId = [...(given?.undecoded ?? []), ...undecoded.map((u) => u.transaction)].includes(ref.transactionId);
  if (whole && state.id !== undefined && idSeen === undefined && !heldId && !decided()) {
    if (reads >= MAX_WALK_READS) whole = false;
    else {
      const under = await lookup();
      const s = under === null || typeof under === "string" || consensusKey(under.consensus_timestamp) !== consensusKey(state.id)
        ? undefined
        : await c.classify([under], true, true);
      if (s === undefined || s === null) {
        whole = false;
        ended = typeof under === "string" ? under : under === null || s === undefined ? "history-gap" : "unparseable";
      } else {
        seen.push(s);
        idSeen = s;
      }
    }
  }
  const moved = began === undefined || placeOf(state) !== began;
  // The walk is whole at the end of the last block it showed whole, its head; an id that no block up to its end consumed,
  // and that can land in none from it on, has lapsed.
  const consumed = state.id !== undefined;
  // A deciding entry under the id above the walk's head, as the lookup can find one in the newest block, is a later
  // event the walk has not reached: as of the head it consumed nothing the walk shows, so it answers no `failed`, and
  // the id, read consumed by the lookup, holds the answer `pending`, `search-incomplete` (read-status rule 23), its
  // range read to the head and left to a later head (`rangeLeft` false). An act it is decides all the same.
  const above = whole && consumed && consensusKey(state.id!) > consensusKey(state.at);
  const facts: HederaFacts = {
    seen: above ? seen.map((s) => (s === idSeen && !c.isAct(s) ? { ...s, consumed: false } : s)) : seen,
    value: { consumed, lapsed: !consumed && state.fixed, mark: "consensus", head: { consumed }, fromSearch: true },
    search: { whole, proven: true, at: carriedOf(state) as HederaCursor },
    history: true,
    // The head a walk read whole reached, the end of the block before the newest block it read, or before its end once
    // that is fixed, to which every `failed` answer's absence is proven (read-status rule 25). A walk not read whole
    // answers no `failed`.
    ...(whole ? { through: state.at } : {}),
    ...(mismatch ? { start: "mismatch" as const } : {}),
    ...(undecoded.length === 0 ? {} : { undecoded }),
    ...(ended === undefined || moved ? {} : { ended }),
  };
  const answer = decide(facts, fromReference(query, position), ledger);
  if (answer.state !== "pending" || answer.search?.walk === undefined) return answer;
  // The walk's position, sealed for this payment. One read whole to its end that answers no `failed` gives no end: the
  // next call reads on from it to the mirror's newest block, so that an act landed above the end is found (read-status
  // rule 19).
  const { fixed, ...open } = answer.search.walk;
  return { ...answer, search: sealed({ ...answer.search, walk: fixed === undefined || whole ? open : { ...open, fixed } }, ref) };
}

/**
 * The hash from the landed user transaction's memo alone, for anyone holding the transaction id. A transaction id that
 * no counted user entry uses yet is `hedera/not-found`; counted user entries with no `SUCCESS` among them are
 * `hedera/not-success`: the transaction reached consensus and failed, and a later read gives the same answer. An input
 * whose `tx` is not a Mirror Node transaction id (`shard.realm.num-seconds-nanos`, as `reference` writes it), or whose
 * option is not an object, is `hedera/wrong-reader`, with nothing read; the option is not read further. One call.
 */
async function recover(
  input: RecoverInput<HederaNetwork, PaymentRequirements | MppChallenge>,
  reader: HederaReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("hedera/wrong-reader");
  if (typeof input.tx !== "string" || !MIRROR_ID.test(input.tx) || !isObject(input.option)) return refusal("hedera/wrong-reader");
  const entries = await entriesOf(input.network, input.tx, reader);
  if (entries === "not-found") return refusal("hedera/not-found");
  if (typeof entries === "string") return refusal("hedera/unreadable");
  const own = counted(entries);
  const success = own.find((e) => e.result === SUCCESS);
  if (success === undefined) return own.length === 0 ? refusal("hedera/not-found") : refusal("hedera/not-success");
  const memo = memoOf(success);
  if (memo === null) return refusal("hedera/unreadable");
  if (memo.length === 0) return refusal("hedera/no-memo");
  let text: string;
  try {
    text = UTF8.decode(memo);
  } catch {
    return refusal("hedera/memo-not-lcp");
  }
  return fromLcpString(text) ?? refusal("hedera/memo-not-lcp");
}

// ── the options ──────────────────────────────────────────────────────────────────────────────────────────────────────

function isHederaNetwork(s: unknown): s is HederaNetwork {
  return typeof s === "string" && (HEDERA_NETWORKS as readonly string[]).includes(s);
}

function methodOf(o: PaymentRequirements): unknown {
  return isObject(o.extra) ? o.extra["assetTransferMethod"] : undefined;
}

/** The option's common Hedera shape: `exact` on a `hedera:` network. Undefined when it is not a Hedera option. */
function onHedera(o: PaymentRequirements): boolean {
  return isObject(o) && o.scheme === "exact" && typeof o.network === "string" && o.network.startsWith("hedera:");
}

/** The option's network, asset and payee, with `extra` an object when present. */
function isNamed(o: PaymentRequirements): boolean {
  return isHederaNetwork(o.network) && (o.extra === undefined || isObject(o.extra)) && isEntity(o.asset) && isEntity(o.payTo);
}

/** Everything but the transfer method: network, asset, payee, amount and timeout. */
function isServable(o: PaymentRequirements): boolean {
  return isNamed(o) && isAmount(o.amount) && amountOf(o.amount) !== undefined && isTimeoutSeconds(o.maxTimeoutSeconds);
}

/**
 * The `cryptoTransfer` method (or none) with a `feePayer`, on a servable option: the option `advertise`, `read` and
 * `build` serve, and the one `bound` and `reference` hold a presented payment's option to. `build` writes the
 * transfers from its amount.
 */
function checkExact(o: PaymentRequirements): true | Refusal | undefined {
  if (!onHedera(o)) return undefined;
  const method = methodOf(o);
  if (method === "transferExecutor") return undefined;
  if (method !== undefined && method !== "cryptoTransfer") return refusal("hedera/option-malformed");
  if (!isServable(o) || !isEntity((o.extra as Record<string, unknown>)?.["feePayer"])) {
    return refusal("hedera/option-malformed");
  }
  return true;
}

function executorsOf(o: PaymentRequirements): readonly string[] | undefined {
  const list = isObject(o.extra) ? o.extra["executors"] : undefined;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_EXECUTORS || !list.every(isEntity)) {
    return undefined;
  }
  return list as string[];
}

function checkExecutor(o: PaymentRequirements): true | Refusal | undefined {
  if (!onHedera(o)) return undefined;
  const method = methodOf(o);
  if (method !== "transferExecutor") {
    return method === undefined || method === "cryptoTransfer" ? undefined : refusal("hedera/option-malformed");
  }
  return isServable(o) && executorsOf(o) !== undefined ? true : refusal("hedera/option-malformed");
}

// ── x402/exact/hedera ────────────────────────────────────────────────────────────────────────────────────────────────

function advertise(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  return advertiseFor(checkExact)(doc, h, link, offer, agreementUrl);
}

function read(doc: PaymentRequired): X402Read | Refusal {
  return readFor(checkExact)(doc);
}

/**
 * The `TransactionBody` the payer signs: the fee payer's transaction id, the hash's LCP string as the memo, and the
 * payer's debit and the payee's credit of the option's amount, in HBAR or the option's token. H is checked first, then
 * the form of the choice's payer, node, valid start, maximum fee and decimals, then its document and option.
 */
async function build(
  c: {
    required: PaymentRequired;
    accepted: PaymentRequirements;
    payer: string;
    node: string;
    validStart: { seconds: bigint; nanos: number };
    maxFee: bigint;
    decimals?: number;
  },
  h: AtrHash,
): Promise<HederaUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("hedera/option-malformed");
  const vs = c.validStart;
  if (
    !isEntity(c.payer) ||
    !isEntity(c.node) ||
    !isObject(vs) ||
    typeof vs.seconds !== "bigint" ||
    vs.seconds < 0n ||
    vs.seconds >= INT64_LIMIT ||
    !Number.isInteger(vs.nanos) ||
    vs.nanos < 0 ||
    vs.nanos > 999_999_999 ||
    typeof c.maxFee !== "bigint" ||
    c.maxFee < 0n ||
    c.maxFee >= UINT64_LIMIT ||
    (c.decimals !== undefined && (!Number.isInteger(c.decimals) || c.decimals < 0 || c.decimals > 0xffffffff))
  ) {
    return refusal("hedera/option-malformed");
  }
  if (startsLater(vs)) return refusal("hedera/valid-start-future");
  const ok = chosen(c.required, c.accepted, checkExact);
  if (ok !== true) return ok;
  const a = c.accepted;
  const bodyBytes = writeBody({
    feePayer: (a.extra as Record<string, string>)["feePayer"]!,
    seconds: vs.seconds,
    nanos: vs.nanos,
    node: c.node,
    maxFee: c.maxFee,
    memo: toLcpString(nh),
    asset: a.asset,
    payer: c.payer,
    payTo: a.payTo,
    amount: amountOf(a.amount)!,
    ...(c.decimals !== undefined ? { decimals: c.decimals } : {}),
  });
  return {
    request: { kind: "hedera-body", bodyBytes },
    complete: (s) => completeWith(bodyBytes, s),
  };
}

/**
 * Whether a valid start is later than the time of the check: the network takes no valid start later than its consensus
 * time (HAPI `ResponseCode` `INVALID_TRANSACTION_START`).
 */
function startsLater(vs: { seconds: bigint; nanos: number }): boolean {
  return vs.seconds * 1_000_000_000n + BigInt(vs.nanos) > BigInt(Date.now()) * 1_000_000n;
}

/** The signed body of a presented x402 Hedera payment, under an option `read` offers. */
function signedBody(presented: unknown): { accepted: PaymentRequirements; body: HederaBody } | Refusal {
  const p = presentedWith(presented, checkExact);
  if (isRefusal(p)) return p;
  const wire = fromBase64(p.payload["transaction"]);
  if (wire === null) return refusal("hedera/tx-malformed");
  const decoded = decodeHederaTx(wire);
  if (isRefusal(decoded)) return decoded;
  return { accepted: p.accepted, body: decoded.bodies[0]! };
}

/**
 * The hash inside what the payer signed: the body memo, byte for byte H's LCP string, `lcp:sha256:0x` and 64 lowercase
 * hex digits; an empty memo is `hedera/no-memo` and any other `hedera/memo-not-lcp`, an uppercase digit among them,
 * since the read settles only on the exact string. A body whose valid start is later than the time of the check is
 * `hedera/valid-start-future`, as the network refuses it. The presented option is held to the filter `read` applies,
 * so a payment under an option `read` would not offer is refused. Transfers, amounts, the fee payer and the payer are
 * not read, and no signature is verified here.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const s = signedBody(presented);
  if (isRefusal(s)) return s;
  if (startsLater(s.body.id)) return refusal("hedera/valid-start-future");
  if (s.body.memo === "") return refusal("hedera/no-memo");
  const h = fromLcpString(s.body.memo);
  return h !== null && toLcpString(h) === s.body.memo ? h : refusal("hedera/memo-not-lcp");
}

/**
 * The one account a crypto transfer debits, by its rows in every asset; undefined where the body is no crypto
 * transfer, or its rows debit no account or more than one.
 */
function debitedBy(t: HederaTransfer | undefined): string | undefined {
  if (t === undefined) return undefined;
  const debited = new Set([...t.hbar, ...t.tokens.flatMap((x) => x.rows)].filter((r) => BigInt(r.amount) < 0n).map((r) => r.account));
  return debited.size === 1 ? [...debited][0] : undefined;
}

/**
 * The read keys, from the signed body: the mirror-form id, its valid start to the nanosecond, the valid duration, the
 * memo, the one account the body debits, which is the payer, and the members of the payment presented (each body's
 * node, the maximum fee and the transfer rows); and, from the option the payment answers, the payee, its `payTo`, and
 * the position at issue, where it states one in `extra.legalContextPosition` (`positionOf`): a mirror block's number
 * and that block's hash. A presented `accepted` that is not that option, compared by its RFC 8785 form, is
 * `x402/accepted-not-option`, a position the buyer changed among it; a body that is no crypto transfer, or whose rows
 * do not debit exactly one account, is `hedera/tx-malformed`; and one whose debited account is the account the
 * transaction id names, the fee payer, is `hedera/payer-not-buyer`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<HederaRef | Refusal> {
  const h = await bound(presented);
  if (isRefusal(h)) return h;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  const { accepted } = signedBody(presented) as { accepted: PaymentRequirements; body: HederaBody };
  if (canonicalJson(accepted as unknown as Json) !== canonicalJson(option as unknown as Json)) return refusal("x402/accepted-not-option");
  const position = positionOf(option);
  if (isRefusal(position)) return position;
  const wire = fromBase64((presented as { payload: { transaction: string } }).payload.transaction)!;
  const { bodies } = decodeHederaTx(wire) as { bodies: readonly HederaBody[] };
  const body = bodies[0]!;
  const payer = debitedBy(body.transfer);
  if (payer === undefined) return refusal("hedera/tx-malformed");
  if (payer === body.id.account) return refusal("hedera/payer-not-buyer");
  return {
    network: accepted.network as HederaNetwork,
    transactionId: txIdMirror(body.id),
    validStart: `${body.id.seconds}.${String(body.id.nanos).padStart(9, "0")}`,
    validDuration: body.validDuration,
    expectMemo: body.memo,
    payer,
    payee,
    presented: { nodes: bodies.map((b) => b.node), maxFee: body.maxFee, transfer: body.transfer! },
    ...(position === undefined ? {} : { position: bigintAtIssue(position) as AtIssue<bigint, Hex> }),
  };
}

/**
 * The option as the ATR's binding slot holds it: neither Hedera x402 pairing carries the hash inside the option, and the
 * agreement a transfer-executor's payment follows, which the seller writes after H, is left out (`withoutAgreement`).
 * An option that carries a `refused` member is `x402/option-malformed`; a value that is not an object comes back as it
 * is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return withoutAgreement(option);
}

const exactPattern: LcpPattern = deepFreeze({
  pattern: "native-field",
  profile: EXACT,
  onChain: true,
  zeroPartyRecoverable: true,
  forwardIndexable: false,
});

/**
 * `x402/exact/hedera`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator, the
 * transaction's fee payer, adds its signature to the transaction the payer signed and submits it; `status` reads it by
 * its transaction id.
 */
export const exactHedera = Object.freeze({
  id: EXACT,
  data: HEDERA[EXACT],
  pattern: exactPattern,
  claims: true as boolean,
  unplaced,
  tie,
  advertise,
  read,
  build,
  bound,
  broadcaster: x402Broadcaster("payee"),
  reference,
  status: hederaStatus,
  recover,
}) satisfies Entry<
  typeof EXACT,
  HederaPaymentPayload,
  HederaRef,
  HederaReader,
  X402Forms & {
    choice: Parameters<typeof build>[0];
    unsigned: HederaUnsigned;
    landed: unknown;
    network: HederaNetwork;
    query: HederaQuery<HederaRef>;
    answer: HederaStatus;
  }
>;

// ── x402/exact/hedera/transfer-executor ─────────────────────────────────────────────────────────────────────────────

/** The core's hash over the ASCII of `payer`: the payer's identity, never shown in the clear. */
export async function hederaIdDigest(payer: string): Promise<Hex> {
  return hash(ENCODER.encode(payer));
}

function executorPayloadOf(payload: Record<string, unknown>): ExecutorPayload | Refusal {
  const { payer, executor, authorization } = payload;
  if (
    !isEntity(payer) ||
    !isEntity(executor) ||
    typeof authorization !== "string" ||
    authorization.length > MAX_AUTHORIZATION_HEX + 2 ||
    !HEX_BYTES.test(authorization)
  ) {
    return refusal("hedera/executor-malformed");
  }
  return { payer, executor, authorization: authorization as Hex };
}

function advertiseExecutor(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  return advertiseFor(checkExecutor)(doc, h, link, offer, agreementUrl);
}

function readExecutor(doc: PaymentRequired): X402Read | Refusal {
  return readFor(checkExecutor)(doc);
}

/**
 * What the buyer's wallet or executor tooling needs to obtain an authorization, and how that authorization completes
 * the payment. Nothing here carries the hash. `validBefore` is `now` plus the option's `maxTimeoutSeconds`; a `now`
 * that is not a non-negative safe integer, or whose sum with `maxTimeoutSeconds` is not a safe integer, is
 * `hedera/option-malformed`. H is checked first, then the form of `now`, then the choice's document and option, then
 * the sum.
 */
async function buildExecutor(
  c: { required: PaymentRequired; accepted: PaymentRequirements; now: number },
  h: AtrHash,
): Promise<
  | {
      request: {
        kind: "hedera-executor";
        network: HederaNetwork;
        executors: readonly string[];
        asset: string;
        payTo: string;
        amount: string;
        validBefore: number;
      };
      complete(a: { payer: string; executor: string; authorization: Hex }): ExecutorPaymentPayload | Refusal;
    }
  | Refusal
> {
  if (normalHash(h) === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("hedera/option-malformed");
  if (!Number.isSafeInteger(c.now) || c.now < 0) return refusal("hedera/option-malformed");
  const ok = chosen(c.required, c.accepted, checkExecutor);
  if (ok !== true) return ok;
  const validBefore = c.now + c.accepted.maxTimeoutSeconds;
  if (!Number.isSafeInteger(validBefore)) return refusal("hedera/option-malformed");
  const { required, accepted } = c;
  const executors = executorsOf(accepted)!;
  return {
    request: {
      kind: "hedera-executor",
      network: accepted.network as HederaNetwork,
      executors,
      asset: accepted.asset,
      payTo: accepted.payTo,
      amount: accepted.amount,
      validBefore,
    },
    complete(a) {
      if (!isObject(a)) return refusal("hedera/executor-malformed");
      const payload = executorPayloadOf(a);
      if (isRefusal(payload)) return payload;
      if (!executors.includes(payload.executor)) return refusal("hedera/executor-not-offered");
      return paymentWith(required, accepted, payload);
    },
  };
}

/** The presented option, checked, and its executor payload. */
function executorPresented(presented: unknown): { accepted: PaymentRequirements; payload: ExecutorPayload } | Refusal {
  const p = presentedWith(presented, checkExecutor);
  if (isRefusal(p)) return p;
  const payload = executorPayloadOf(p.payload);
  if (isRefusal(payload)) return payload;
  return { accepted: p.accepted, payload };
}

/** The hash from the echoed, unsigned `extensions.legalContext`. Nothing the payer signed carries it. */
async function boundExecutor(presented: unknown): Promise<AtrHash | Refusal> {
  const p = executorPresented(presented);
  if (isRefusal(p)) return p;
  const extensions = (presented as Record<string, unknown>)["extensions"];
  const lc = isObject(extensions) ? extensions["legalContext"] : undefined;
  const decoded = isObject(lc) ? fromLegalContext({ legalContext: lc["info"] }) : null;
  return decoded === null ? refusal("hedera/no-legal-context") : decoded.h;
}

/**
 * Read keys only: the network, the asset, the digest of the payer, and the time by which the transfer settles, counted
 * from the time `reference` runs: that time in Unix seconds plus the option's `maxTimeoutSeconds`. A sum that is not a
 * safe integer is `hedera/option-malformed`, as `build`'s `validBefore` is. The payee is the `payTo` of the option the
 * payment answers, and the position at issue the one it states in `extra.legalContextPosition`, where it states one
 * (`positionOf`): a mirror block's number and that block's hash; and the agreement the one it states its payment
 * follows (`agreementOf`), with, where that names a transaction, the H the payment echoes. A presented `accepted` that
 * is not that option, compared by its RFC 8785 form, is `x402/accepted-not-option`, a position the buyer changed among it. The amount is not
 * recorded: the facilitator builds the executor's transfer and reports what it moved.
 */
async function referenceExecutor(presented: unknown, option: PaymentRequirements): Promise<ExecutorRef | Refusal> {
  const h = await boundExecutor(presented);
  if (isRefusal(h)) return h;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  const { accepted, payload } = executorPresented(presented) as { accepted: PaymentRequirements; payload: ExecutorPayload };
  if (canonicalJson(accepted as unknown as Json) !== canonicalJson(option as unknown as Json)) return refusal("x402/accepted-not-option");
  const position = positionOf(option);
  if (isRefusal(position)) return position;
  const stated = agreementOf(option);
  if (isRefusal(stated)) return stated;
  const agreement = bigintAgreedAt<Hex>(stated);
  const settleBy = Math.floor(Date.now() / 1000) + accepted.maxTimeoutSeconds;
  if (!Number.isSafeInteger(settleBy)) return refusal("hedera/option-malformed");
  return {
    network: accepted.network as HederaNetwork,
    asset: accepted.asset,
    payee,
    ...(position === undefined ? {} : { position: bigintAtIssue(position) as AtIssue<bigint, Hex> }),
    ...(agreement === undefined ? {} : { agreement, ...("transaction" in agreement ? { h } : {}) }),
    idDigest: await hederaIdDigest(payload.payer),
    settleBy,
  };
}

/**
 * The read of the executor's transfer by the transaction the facilitator named, as the profile `read-status` answers
 * it at coverage `none` (the profile `x402/exact/hedera`, rule 15): the named transaction is the act, read in its
 * merged consensus record, the user entry and its child entries, each account's net change in every asset taken with
 * HIP-406 staking rewards taken back out and the user entry's `charged_tx_fee` added back to the fee payer. Its signer
 * is the one account the record debits, which is the payer where its digest is the one `reference` recorded and the
 * option's payee where it is that account; it pays where it credits the payee. The named transaction id is single-use,
 * and an entry under it that decides consumed it. The lookup by the id reads the value only where it finds such an
 * entry: the mirror answers its 404, or entries none of which decides, as well from a view behind the transaction or
 * one that left it out, so such an answer reads no value, the id neither consumed nor lapsed (read-status rule 25), and
 * the answer is, where the reference states a position at issue, `pending`, `not-found`, where the mirror holds records
 * back to the id's valid start, else `unreadable`, `history-gap`, and where it states none, `pending`,
 * `absence-unproven`, no history asked (read-status rule 18); never `failed`. No search is made, the act being the
 * transaction named. The transaction found is placed against the agreement the reference states (`agreedOf`), which
 * `reference` takes from the option the payment answers: after it, as above; at or before it, `failed`,
 * `before-position`; with none stated, or one not shown, `pending`, `agreement-unshown`. The position at issue places
 * nothing: where the lookup finds no entry that decides and the reference states one, the mirror's newest block is
 * read, and a block past it, or one whose end is after the newest block's end, the mirror's latest consensus
 * timestamp, is one the mirror has not reached, `pending`, `search-incomplete`, with range left; one at or below the
 * newest that the mirror does not list is `unreadable`, `history-gap`. A `failed` answer states as `through` the named
 * entry's consensus timestamp, or the agreement's where that is later. A ref whose `transaction` is not a Mirror Node transaction id, whose
 * `asset` is not `shard.realm.num` (it is read for nothing else), whose `idDigest` is not `0x` and 64 hex digits, or
 * whose position is not a block number and a hash, is `unparseable`, with nothing read, and so is a query that gives a
 * search position, which the read never makes; a record whose rows are not well formed is `unparseable`, and more than
 * 64 entries `too-large`.
 */
export async function executorStatus(
  ref: ExecutorRef & { transaction: string },
  reader: HederaReader,
  query: HederaQuery<ExecutorRef & { transaction: string }>,
): Promise<HederaStatus> {
  const unreadable = (reason: UnreadableReason): HederaStatus => ({ state: "unreadable", reason, foreign: [] });
  if (!isObject(ref)) return unreadable("unparseable");
  const id = typeof ref.transaction === "string" ? MIRROR_ID.exec(ref.transaction) : null;
  const idDigest = normalHash(ref.idDigest);
  if (
    id === null ||
    idDigest === null ||
    !isEntity(ref.asset) ||
    typeof ref.payee !== "string" ||
    (ref.position !== undefined && !isAtIssue(ref.position, ref.network)) ||
    (ref.agreement !== undefined && !isAgreedAt(ref.agreement, ref.network))
  ) {
    return unreadable("unparseable");
  }
  // The read makes no search position: a query that gives one gives what no read of this pairing made.
  if (isObject(query) && query.search !== undefined) return unreadable("unparseable");
  if (!isObject(reader) || reader.network !== ref.network) return unreadable("chain-mismatch");
  const ledger = hederaLedger(HEDERA[EXECUTOR].coverage);
  const entries = await entriesOf(ref.network, ref.transaction, reader);
  if (entries !== "not-found" && typeof entries === "string") return unreadable(entries);
  const own = entries === "not-found" ? [] : counted(entries);
  const user = own.find((e) => e.result === SUCCESS) ?? own[0];
  if (user === undefined) {
    // No entry under the id that decides: a view behind the transaction, or one that left it out, answers so as well,
    // so the read reads no value and no lapse (read-status rule 25). With no position at issue the read states no
    // absence it does not prove, `pending`, `absence-unproven` (read-status rule 18), and asks no history. With one, the
    // mirror's newest block is read: a block past it, or one whose end is after it, is one the mirror has not reached,
    // `pending`, `search-incomplete`, its range left whole; one at or below it that the mirror does not list is history
    // it does not show, `history-gap`. The history the transaction would be in begins at its valid start, the id's
    // nanoseconds an integer, as `txIdMirror` writes them.
    if (ref.position === undefined) return decide({ seen: [], search: { whole: true }, history: false, start: "none" }, fromReference(query, undefined), ledger);
    const n = await newestOf(reader);
    if (typeof n === "string") return unreadable(n);
    const above = (): HederaStatus => decide({ seen: [], search: { whole: false }, history: true, start: "above-head" }, fromReference(query, undefined), ledger);
    if (ref.position.number > BigInt(n.number)) return above();
    const issued = await issuedBlock(reader, ref.position.number);
    if (issued === null) return unreadable("history-gap");
    if (typeof issued === "string") return unreadable(issued);
    if (consensusKey(issued.timestamp.to) > consensusKey(n.timestamp.to)) return above();
    const held = await holds(reader, `${id[2]}.${id[3]!.padStart(9, "0")}`);
    if (typeof held === "string") return unreadable(held);
    return decide({ seen: [], search: { whole: true }, history: held }, fromReference(query, issued.timestamp.to), ledger);
  }
  const merged = (entries as readonly MirrorEntry[]).filter((e) => e === user || (e.scheduled === false && !NOT_COUNTED.has(e.result) && e.nonce > 0));
  const facts = await entryFacts([{ ...user, transaction_id: ref.transaction }, ...merged.filter((e) => e !== user)], ref.payee, async (a) => (await hederaIdDigest(a)) === idDigest);
  if (facts === null) return unreadable("unparseable");
  const given = givenIds(isObject(query) ? query.others : undefined);
  const failed = user.result !== SUCCESS;
  const agreed = await agreedOf(ref, reader, idDigest as Hex);
  if ("unreadable" in agreed) return unreadable(agreed.unreadable);
  const { signer, debits: _debits, ...rest } = facts;
  const seen: HederaSeen = {
    ...rest,
    // A failed result of the named transaction is the act's own, the transaction the reference names being the act at
    // coverage none (the profile `x402/exact/hedera`, rule 15): its rows show the fee alone, and the authorization the
    // payer signed is one the read does not decode, so it names the payee the facilitator named it for, by that rule
    // and not by a read.
    ...(failed ? { party: "payer" as const, account: "payee" as const } : signer === undefined ? {} : { signer }),
    mark: "consensus",
    result: failed ? "failed" : "succeeded",
    consumed: true,
    carries: false,
    kind: "same",
    // The read decodes no authorization the payer signed, so no member of the payment presented is shown.
    presented: "unshown",
    ...(given.has(ref.transaction) ? { given: true } : {}),
  };
  // The head the read reached: the named entry's consensus timestamp, or the agreement's where that is later, which the
  // view that answered each had reached. The read makes no search, and a `failed` answer states what the entry shows
  // as of that head (read-status rule 25).
  const at = user.consensus_timestamp;
  const after = "bound" in agreed ? agreed.bound.position : at;
  const through = consensusKey(after) > consensusKey(at) ? after : at;
  return decide(
    {
      seen: [seen],
      value: { consumed: true, lapsed: false, mark: "consensus", head: { consumed: true } },
      search: { whole: true },
      history: true,
      through,
      ...("bound" in agreed ? { bound: agreed.bound } : {}),
    },
    fromReference(query, undefined),
    ledger,
  );
}

/**
 * The place of the agreement a transfer-executor's reference states, as a consensus timestamp (read-status rule 7): its
 * transaction's, where the mirror's record of it carries H and is the payer's (`hederaAgreement`), the payer the
 * account whose digest the reference holds; or the end of the mirror block it settled by, where the mirror lists that
 * block under the hash stated; under another, `position-mismatch`. A block at or below the mirror's newest that it does
 * not list, and a transaction it holds no record of whose valid start is before its oldest block, are history it lacks,
 * `history-gap`.
 */
async function agreedOf(ref: ExecutorRef, reader: HederaReader, idDigest: Hex): Promise<Agreed<string>> {
  const a = ref.agreement;
  if (a === undefined) return UNSHOWN;
  if ("position" in a) {
    const block = await issuedBlock(reader, a.position.number);
    if (block === null) {
      // The mirror lists no such block: one it has not reached, or, at or below its newest, history it lacks.
      const n = await newestOf(reader);
      if (typeof n === "string") return { unreadable: n };
      return a.position.number > BigInt(n.number) ? UNSHOWN : { unreadable: "history-gap" };
    }
    if (typeof block === "string") return { unreadable: block };
    const named = sameBlockHash(block.hash, a.position.hash);
    if (named === null) return { unreadable: "unparseable" };
    return named ? { bound: { position: block.timestamp.to } } : { unreadable: "position-mismatch" };
  }
  const h = normalHash(ref.h);
  if (h === null) return UNSHOWN;
  const at = await hederaAgreement(ref.network, a.transaction, h, ref.payee, async (p) => (await hederaIdDigest(p)) === idDigest, (id) => reader.transactions(id));
  if (at === undefined) return UNSHOWN;
  if (at === null) {
    // The mirror holds no record under the id: where it holds none back to the id's valid start, it lacks the history.
    const id = MIRROR_ID.exec(mirrorId(a.transaction))!;
    const held = await holds(reader, `${id[2]}.${id[3]}`);
    if (typeof held === "string") return { unreadable: held };
    return held ? UNSHOWN : { unreadable: "history-gap" };
  }
  return typeof at === "string" ? { bound: { position: at } } : at;
}

const executorPattern: LcpPattern = deepFreeze({
  pattern: "http-advisory",
  profile: "x402/exact/hedera",
  onChain: false,
  zeroPartyRecoverable: false,
  forwardIndexable: false,
});

/**
 * `x402/exact/hedera/transfer-executor`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's
 * facilitator submits the executor's transfer under the authorization the payer signed, and names its transaction;
 * `status` reads it.
 */
export const exactHederaExecutor = Object.freeze({
  id: EXECUTOR,
  data: HEDERA[EXECUTOR],
  pattern: executorPattern,
  claims: false as boolean,
  unplaced,
  tie,
  advertise: advertiseExecutor,
  read: readExecutor,
  build: buildExecutor,
  bound: boundExecutor,
  broadcaster: x402Broadcaster("payee"),
  reference: referenceExecutor,
  status: executorStatus,
}) satisfies Entry<
  typeof EXECUTOR,
  ExecutorPaymentPayload,
  ExecutorRef,
  HederaReader,
  X402Forms & {
    choice: Parameters<typeof buildExecutor>[0];
    unsigned: Exclude<Awaited<ReturnType<typeof buildExecutor>>, Refusal>;
    landed: { transaction: string };
    network: never;
    query: HederaQuery<ExecutorRef & { transaction: string }>;
    answer: HederaStatus;
  }
>;

export { FETCHED } from "./mpp-challenge.js";
export {
  CHANNEL_CLOSED_TOPIC,
  CHANNEL_OPENED_TOPIC,
  hederaChannelId,
  hederaVoucher,
  type HederaChannelConfig,
  type HederaCloseRef,
} from "./internal/hedera-session.js";
export type { HederaVoucherTypedData } from "./internal/hedera-session.js";
export type { ExecutorPayload, ExecutorPaymentPayload } from "./internal/hedera.js";
export type { X402Payment, X402Read } from "./internal/x402.js";
