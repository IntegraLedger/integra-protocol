/**
 * Sui, and the `x402/exact/sui` pairing: the ATR hash as the one `Pure` input of the payer's programmable transaction
 * that no command uses.
 *
 * The payer's signature covers it, the rail executes the transaction unchanged, and the hash stays on chain in the
 * transaction's input list. Settlement is read by the transaction digest, which the signed bytes fix before any money
 * moves. BCS decoding uses @mysten/sui, loaded once when this module is, and decoding a transaction's bytes is the one
 * step that needs it: without it a function refuses `sui/peer-missing` only when it reaches that step, after the checks
 * that need no peer; `build` gives the request it gives with it; and `status` reads as it does with it until it meets a
 * transaction's bytes, where the transaction the digest names is unreadable `unparseable`, and each transaction of the
 * sender's that the search passes is an item it could not decode, which it names and reads on past. A digest is base58,
 * read and written with the package's own dependency @scure/base, so it is checked without the peer.
 *
 * @module
 */
import { blake2b } from "@noble/hashes/blake2.js";
import { base58 } from "@scure/base";
import type { bcs as SuiBcs } from "@mysten/sui/bcs";
import { fromRawBytes, toRawBytes, type AtrHash } from "./core.js";
import { canonicalJson } from "./internal/core.js";
import { deepFreeze, isObject, normalHash } from "./fields.js";
import type { SuiPaymentPayload } from "./internal/sui.js";
import {
  advertiseFor,
  chosen,
  isAmount,
  isTimeoutSeconds,
  paymentWith,
  positionOf,
  presentedWith,
  readFor,
  type OptionFilter,
  x402Broadcaster,
  type X402Read,
  type X402Forms,
} from "./internal/x402.js";
import { heldToLedger, issuedIs } from "./internal/issue-hash.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import { base64Bytes, decimalBelow, hexOf, sameBytes, toBase64, U64_LIMIT } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { SUI } from "./internal/data/sui.js";
import type { Entry } from "./internal/registry.js";
import { x402Payee } from "./internal/payee.js";
import {
  decide,
  fromReference,
  type CarriesUndecoded,
  type Facts,
  type Moved,
  type RecoverInput,
  type Seen,
  type StatusAnswer,
  type StatusQuery,
  type Undecoded,
  type UnreadableReason,
} from "./internal/read.js";
import { bigintOrder, isQuery, ledgerOf, UNPARSEABLE } from "./internal/read-ledger.js";
import type { MppChallenge } from "./mpp-challenge.js";
export type { Broadcaster } from "./internal/broadcaster.js";
export type { AtIssue } from "./internal/position.js";
export type { SuiPaymentPayload } from "./internal/sui.js";
export type { X402Read } from "./internal/x402.js";

const peer: { bcs: typeof SuiBcs } | undefined = await import("@mysten/sui/bcs").then(
  (b) => ({ bcs: b.bcs }),
  () => undefined,
);

export type SuiNetwork = "sui:mainnet" | "sui:testnet" | "sui:devnet";

/**
 * A decoded `TransactionData`: the bytes as received, their digest, the unused `Pure` inputs, and the epoch bound. `B`
 * is what its bytes are backed by: `decodeSuiTx` gives `SuiTx<ArrayBuffer>`, each byte field in its own fresh
 * `ArrayBuffer`, and `suiCarrier` takes any backing.
 */
export interface SuiTx<B extends ArrayBufferLike = ArrayBufferLike> {
  bytes: Uint8Array<B>;
  /** Base58 of Blake2b-256 over `"TransactionData::"` followed by the bytes. */
  digest: string;
  unusedPure: readonly Uint8Array<B>[];
  untilEpoch: bigint | null;
  /** The sender, who signed the bytes: `0x` and 64 lowercase hex digits. */
  sender: string;
  /** The transfers the signed commands name, each with the recipient it names (`SuiTransfer`). */
  transfers: readonly SuiTransfer[];
}

/**
 * A transfer a signed command names: `TransferObjects` to an address given as a `Pure` input, or a call of
 * `0x2::coin::send_funds<T>(coin, recipient)` with the recipient given so. `command` is the command's index among the
 * transaction's commands; `coinType` is the type the command shows, `T` of `send_funds`, or `0x2::sui::SUI` where every
 * object transferred is split from the gas coin, and absent where the bytes do not show it.
 */
export interface SuiTransfer {
  command: number;
  recipient: string;
  coinType?: string;
}

/** One owner's net change in one coin type, an entry of the effects' `balanceChanges`. */
export interface SuiBalanceChange {
  owner: string;
  coinType: string;
  amount: bigint;
}

export interface SuiExecuted {
  transactionBcs: Uint8Array;
  status: "SUCCESS" | "FAILURE";
  /** The checkpoint that holds the effects, or null for a transaction executed and not yet in one. */
  checkpoint: bigint | null;
  /** The effects' balance changes, each owner's net change in each coin type (`balanceChangesJson`). */
  balanceChanges: readonly SuiBalanceChange[];
}

/** A transaction a page of the search returns: its digest as the endpoint names it, with the read's members. */
export interface SuiFound extends SuiExecuted {
  digest: string;
}

/**
 * The range of checkpoints the endpoint states it holds for the sender filter of `transactions`
 * (`serviceConfig.availableRange(type: "Query", field: "transactions", filters: ["sentAddress"])`): its first and
 * last checkpoints, and the epoch of the last.
 */
export interface SuiSearchRange {
  first: bigint;
  last: bigint;
  epoch: bigint;
}

/**
 * One page of the sender's transactions, in checkpoint order, with the endpoint's `pageInfo`. A page may hold fewer
 * transactions than were asked for, none included, where the endpoint ends it at its own scan limit: `hasNextPage` is
 * then true and `endCursor` names where it ended, from which the next page reads on.
 */
export interface SuiPage {
  transactions: readonly SuiFound[];
  hasNextPage: boolean;
  endCursor: string | null;
}

/**
 * Bounded, read-only calls against one network's GraphQL endpoint. Every failure rejects, for example with
 * `ReaderError` from `@integraledger/lcp/evm`; `suiStatus` states what a rejection answers. `read` is one request, so one
 * snapshot: `query($d:String!){transaction(digest:$d){transactionBcs effects{status checkpoint{sequenceNumber}
 * balanceChangesJson}} checkpoint{epoch{epochId}} serviceConfig{availableRange(type:"Query",field:"transaction"){first{sequenceNumber}}
 * sender:availableRange(type:"Query",field:"transactions",filters:["sentAddress"]){first{sequenceNumber}
 * last{sequenceNumber epoch{epochId}}}}}`. `epoch` is the latest checkpoint's epoch. `firstCheckpoint` is the first
 * checkpoint from which the endpoint holds transactions (the available range's inclusive lower bound), or null when the
 * endpoint states none. `searchRange` is the range it states for the sender filter, its first and last checkpoints and
 * the last one's epoch (`SuiSearchRange`). Every executed transaction carries its effects' balance changes
 * (`balanceChangesJson`), each owner's net change in each coin type, whole: an answer without them is `unparseable`.
 */
export interface SuiReader {
  readonly network: SuiNetwork;
  read(digest: string): Promise<{
    tx: SuiExecuted | null;
    epoch: bigint;
    firstCheckpoint: bigint | null;
    /** The range the endpoint states it holds for the sender filter; null, or absent, where it states none. */
    searchRange?: SuiSearchRange | null;
  }>;
  /**
   * One page of the sender's transactions: `transactions(first, after: cursor, filter: {sentAddress: sender,
   * afterCheckpoint, beforeCheckpoint}) { pageInfo { hasNextPage endCursor } nodes { digest transactionBcs effects {
   * status checkpoint { sequenceNumber } balanceChangesJson } } }`, `cursor` null for the first page of a search, and
   * otherwise the `endCursor` of the page before it, which a search position carries from one call to the next under
   * the same `afterCheckpoint` and `beforeCheckpoint`.
   */
  search(sender: string, afterCheckpoint: bigint, beforeCheckpoint: bigint, cursor: string | null): Promise<SuiPage>;
  /**
   * The digest of the checkpoint with this sequence number, `checkpoint(sequenceNumber: $n) { digest }`: base58, the
   * hash of the checkpoint's summary, which names the digest of the checkpoint before it; null where the endpoint holds
   * no such checkpoint, `checkpoint` null, because it never existed or was pruned (MystenLabs/sui mainnet-v1.85.3,
   * `crates/sui-indexer-alt-graphql/schema.graphql`).
   */
  checkpointDigest(sequenceNumber: bigint): Promise<string | null>;
}

/**
 * The read keys: the network, the digest, the epoch bound, the payee, the `payTo` of the option the payment answers,
 * the sender, by which the search for H finds the payer's acts, and the position at issue that option states, where it
 * states one, from which the search reads. The digest is over the whole transaction data the payer signed, its
 * signatures apart, so it also names the payment presented.
 */
export interface SuiRef {
  network: SuiNetwork;
  payee: string;
  sender: string;
  digest: string;
  /** The last epoch the transaction can execute in, as a decimal string, or null when it sets no maximum epoch. */
  untilEpoch: string | null;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): a
   * checkpoint's sequence number and that checkpoint's digest in base58, to which `status` holds the ledger. `reference`
   * takes it from that option alone, and `status` reads from it and from nowhere else; absent where the option states
   * none, which `status` reads with no position.
   */
  readonly position?: AtIssue<bigint>;
}

/**
 * The search's position, which a `pending` answer returns and the next call takes: `checkpoint`, the checkpoint after
 * which the search reads the sender's transactions; and, where it stopped inside the range it was reading, `head`, the
 * last checkpoint of that range, and `cursor`, the endpoint's `endCursor` of the last page it read, with which the next
 * call asks the page after it under the same filter, so that a page the endpoint ends at its own scan limit, or a
 * checkpoint holding more of the sender's transactions than one call reads, still moves the search on. `head` and
 * `cursor` are given together or not at all; `head` is above `checkpoint`, and `cursor` is a non-empty string of at
 * most `MAX_SUI_CURSOR_LENGTH` characters. `undecoded` holds the items the search could not decode, by their digests,
 * which `decide` writes (read-status rule 19): the search reads on past each, and the next call names it again. `issued`
 * is the position at issue the search reads from, once a call held it to the ledger by its checkpoint's digest, so that
 * no later call of the search reads that checkpoint again; one that is not the reference's is another search's.
 */
export interface SuiCursor extends CarriesUndecoded {
  readonly checkpoint: bigint;
  readonly head?: bigint;
  readonly cursor?: string;
  readonly issued?: AtIssue<bigint>;
}

/**
 * The answer of `suiStatus`, as the profile `read-status` gives it, and on `settled` whether its act is the payment
 * presented. Positions are checkpoint sequence numbers, and the search's position is a `SuiCursor`. The one mark a query
 * can ask for is `final`, certified effects in a checkpoint; `executed`, a transaction the endpoint returns with no
 * checkpoint, is the state below it that the endpoint tells apart and no query names.
 */
export type SuiStatus = StatusAnswer<bigint, SuiMark, SuiCursor>;

export type SuiMark = "executed" | "final";
/** The marks a query can ask for. */
const QUERY_MARKS: readonly SuiMark[] = ["final"];

/** The payload x402's Sui scheme defines. */
export interface SuiPayload {
  signature: string;
  transaction: string;
}

/** What `build` hands the payer's wallet, and how it checks what comes back. */
export interface SuiUnsigned {
  request: {
    kind: "sui-transaction";
    accepted: PaymentRequirements;
    pureInput: Uint8Array<ArrayBuffer>;
    expiration: "epoch-bounded";
  };
  /**
   * The payment, once the signed transaction carries H. `sent` is the transaction the client sent to the option's gas
   * station (`extra.gasStation`), base64 of its `TransactionData`: on the sponsored path it is required, and the signed
   * transaction must equal it in everything but the gas data (its owner, payment, price and budget), else
   * `sui/not-as-sent`, since a gas station that changed the sender, an input, a command or the expiration could raise
   * the amount or remove the lapse under a valid H.
   */
  complete(signed: SuiPayload, sent?: string): SuiPaymentPayload | Refusal;
}

const ID = "x402/exact/sui" as const;
/**
 * Sui's `max_tx_size_bytes`, 128 KiB: the most a signed transaction, its data and its signatures, serialises to, which
 * `SenderSignedData::validity_check` holds every transaction to (MystenLabs/sui mainnet-v1.85.3,
 * `crates/sui-protocol-config/src/lib.rs`, `crates/sui-types/src/transaction.rs`), so the data of every transaction Sui
 * executes fits.
 */
const MAX_TX_BYTES = 128 * 1024;
const NETWORKS: readonly string[] = ["sui:mainnet", "sui:testnet", "sui:devnet"];
/**
 * The most balance changes the read takes of one executed transaction, Sui's own maximum. Each balance change is an
 * address's net change in one coin type, read from a coin the address holds among the objects the transaction modified
 * or wrote, or from an accumulator it wrote (`crates/sui-types/src/balance_change.rs`); execution fails a transaction
 * whose effects, as Sui estimates them, are over `max_serialized_tx_effects_size_bytes`, 512 KiB, and the estimate
 * counts 128 bytes for each object written or modified and at least 96 for each accumulator written
 * (`crates/sui-types/src/effects/mod.rs`, `estimate_effects_size_upperbound_v2`, which counts accumulator writes from
 * protocol version 141). So a transaction holds at most 524,288 / 96 = 5,461 (MystenLabs/sui mainnet-v1.85.3,
 * `crates/sui-protocol-config/src/lib.rs`). One with more is out of the reader's form.
 */
export const MAX_SUI_BALANCE_CHANGES = 5461;
/**
 * The most nodes of a coin type the read takes from a balance change: the Move VM writes an object's type as a type tag
 * within a budget of `MAX_TYPE_INSTANTIATION_NODES`, 128 nodes, the limit of every type it instantiates (MystenLabs/sui
 * mainnet-v1.85.3, `external-crates/move/crates/move-vm-runtime/src/shared/constants.rs`, `TypeLimits::VM_DEFAULT`).
 */
const MAX_COIN_TYPE_NODES = 128;
/**
 * The longest coin type, in characters, the read takes from a balance change, Sui's own maximum: a coin type holds at
 * most 128 nodes, the Move VM's limit on a type it writes, which the read also holds it to, each written in at most 329
 * characters, an address of `0x` and 64 hex digits, two identifiers of at most 128 characters
 * (`max_move_identifier_len`, from protocol version 9) after `::` each, and the `<`, `, ` or `>` that set it among its
 * type parameters: 128 × 329 = 42,112. A coin type with type parameters, such as a pool's share
 * `…::reserve::CToken<P, T>`, is a coin type all the same.
 */
export const MAX_SUI_COIN_TYPE_LENGTH = 42_112;
const PAY_TO = /^0x[0-9a-f]{64}$/;
const IDENT = "[A-Za-z_][A-Za-z0-9_]*";
const COIN_TYPE = new RegExp(`^0x[0-9a-fA-F]{1,64}::${IDENT}::${IDENT}$`);
const DIGEST_PREFIX = new TextEncoder().encode("TransactionData::");
/**
 * Sui's `max_type_argument_depth`, 16: Sui's transaction checks refuse a type with a node at that depth, the outermost
 * node at depth 1.
 */
const TYPE_DEPTH_LIMIT = 16;
const PRIMITIVE_TYPES: ReadonlySet<string> = new Set(["address", "bool", "signer", "u8", "u16", "u32", "u64", "u128", "u256"]);
/** A vector type and a struct type as @mysten/sui writes them, and reads them back to serialise them. */
const VECTOR_TYPE = /^vector<(.+)>$/;
const STRUCT_TYPE = /^([^:]+)::([^:]+)::([^<]+)(<(.+)>)?/;

/**
 * Decodes a base64 `TransactionData` V1 with a programmable kind. A programmable transaction with a type (a call's
 * type argument, a vector's element type, a funds withdrawal's type) that has a node at depth 16, Sui's type depth
 * limit, is `sui/tx-malformed`, the code of bytes that do not decode: @mysten/sui decodes a type by recursion, and the
 * bound gives the same answer whether this host's stack would hold the type or not. A V1 `TransactionData` of another
 * kind is `sui/not-programmable`, answered from its kind's tag before its body is decoded. The base64, the size bound
 * and the two tags are read without @mysten/sui: without it, bytes they refuse get the code they get with it, and any
 * other bytes are `sui/peer-missing`.
 */
export function decodeSuiTx(base64: string): SuiTx<ArrayBuffer> | Refusal {
  const bytes = base64Bytes(base64, MAX_TX_BYTES);
  if (bytes === "too-large") return refusal("sui/tx-too-large");
  if (bytes === "malformed") return refusal("sui/tx-malformed");
  // TransactionData opens with two BCS enum tags: its version, V1 (0), and its kind, ProgrammableTransaction (0), one
  // byte each. Both are read here, without the peer. V1 is the only version @mysten/sui reads: bytes that do not open
  // with its tag and a kind's do not decode. Another kind is answered from its tag before its body is decoded: the
  // bound below reads no type of it.
  if (bytes.length < 2 || bytes[0] !== 0) return refusal("sui/tx-malformed");
  if (bytes[1] !== 0) return refusal("sui/not-programmable");
  if (peer === undefined) return refusal("sui/peer-missing");
  const { bcs } = peer;

  let data: ReturnType<typeof SuiBcs.TransactionData.parse>;
  let epoch: bigint | null = null;
  try {
    data = bcs.TransactionData.parse(bytes);
    if (!typesOf(data).every(typeWithinDepth)) return refusal("sui/tx-malformed");
    // @mysten/sui reads an `Epoch` expiration as a JavaScript number, exact only up to 2^53 - 1, where Sui's epoch is
    // a u64. The expiration is the transaction's last field, so the epoch is read as a u64 from the last eight bytes,
    // and the round trip below holds only when those bytes are that field.
    let value: Parameters<typeof SuiBcs.TransactionData.serialize>[0] = data;
    if (data.$kind === "V1" && data.V1.expiration.$kind === "Epoch") {
      epoch = BigInt(bcs.U64.parse(bytes.subarray(bytes.length - 8)));
      value = { V1: { ...data.V1, expiration: { Epoch: epoch.toString() } } };
    }
    // BCS has one encoding per value: bytes that do not serialise back to themselves carry trailing or
    // non-canonical data.
    if (!sameBytes(bcs.TransactionData.serialize(value).toBytes(), bytes)) return refusal("sui/tx-malformed");
  } catch {
    return refusal("sui/tx-malformed");
  }
  if (data.$kind !== "V1") return refusal("sui/not-programmable");
  const v1 = data.V1;
  if (v1.kind.$kind !== "ProgrammableTransaction") return refusal("sui/not-programmable");
  const { inputs, commands } = v1.kind.ProgrammableTransaction;

  const used = new Set<number>();
  for (const command of commands) {
    for (const arg of commandArguments(command)) {
      if (arg.$kind === "Input") used.add(arg.Input);
    }
  }
  const unusedPure: Uint8Array<ArrayBuffer>[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const input = inputs[i]!;
    if (input.$kind !== "Pure" || used.has(i)) continue;
    const b = base64Bytes(input.Pure.bytes, MAX_TX_BYTES);
    if (typeof b === "string") return refusal("sui/tx-malformed");
    unusedPure.push(b);
  }

  const exp = v1.expiration;
  let untilEpoch: bigint | null = null;
  if (exp.$kind === "Epoch") untilEpoch = epoch;
  else if (exp.$kind === "ValidDuring" && exp.ValidDuring.maxEpoch !== null) untilEpoch = BigInt(exp.ValidDuring.maxEpoch);
  else if (exp.$kind === "Validity" && exp.Validity.maxEpoch !== null) untilEpoch = BigInt(exp.Validity.maxEpoch);

  return { bytes, digest: suiDigest(bytes), unusedPure, untilEpoch, sender: v1.sender, transfers: transfersOf(inputs, commands) };
}

/** `0x2`, the Sui framework's package, as @mysten/sui writes an address. */
const SUI_FRAMEWORK = "0x" + "0".repeat(63) + "2";
/** SUI's coin type, the gas coin's. */
const SUI_COIN = "0x2::sui::SUI";

type ParsedInput = ReturnType<typeof SuiBcs.CallArg.parse>;

/**
 * The transfers the commands name (`SuiTransfer`): each `TransferObjects` whose address is a `Pure` input of 32 bytes,
 * and each call of `0x2::coin::send_funds<T>(coin, recipient)` whose recipient is one, the function @mysten/sui's
 * coin intents call to send funds to an address balance (`@mysten/sui` 2.35.0
 * `src/transactions/intents/CoinWithBalance.ts:436-445`).
 */
function transfersOf(inputs: readonly ParsedInput[], commands: readonly ParsedCommand[]): SuiTransfer[] {
  const address = (arg: ParsedArgument): string | undefined => {
    if (arg.$kind !== "Input") return undefined;
    const input = inputs[arg.Input];
    if (input === undefined || input.$kind !== "Pure") return undefined;
    const b = base64Bytes(input.Pure.bytes, 64);
    return typeof b === "string" || b.length !== 32 ? undefined : hexOf(b);
  };
  const gasSplits = new Set<number>();
  commands.forEach((c, i) => {
    if (c.$kind === "SplitCoins" && c.SplitCoins.coin.$kind === "GasCoin") gasSplits.add(i);
  });
  const fromGas = (a: ParsedArgument): boolean =>
    (a.$kind === "Result" && gasSplits.has(a.Result)) || (a.$kind === "NestedResult" && gasSplits.has(a.NestedResult[0]));
  const out: SuiTransfer[] = [];
  commands.forEach((c, command) => {
    if (c.$kind === "TransferObjects") {
      const recipient = address(c.TransferObjects.address);
      if (recipient === undefined) return;
      const objects = c.TransferObjects.objects;
      out.push(objects.length > 0 && objects.every(fromGas) ? { command, recipient, coinType: SUI_COIN } : { command, recipient });
    } else if (c.$kind === "MoveCall") {
      const call = c.MoveCall;
      if (call.package !== SUI_FRAMEWORK || call.module !== "coin" || call.function !== "send_funds") return;
      const recipient = call.arguments.length === 2 ? address(call.arguments[1]!) : undefined;
      if (recipient === undefined) return;
      const coinType = call.typeArguments[0];
      out.push(coinType === undefined ? { command, recipient } : { command, recipient, coinType });
    }
  });
  return out;
}

/**
 * The hash carried by exactly one unused `Pure` input of exactly 32 bytes. A `tx` that is not a decoded transaction, an
 * object whose `unusedPure` is an array of `Uint8Array`s, is `sui/tx-malformed`.
 */
export function suiCarrier(tx: SuiTx): AtrHash | Refusal {
  if (!isObject(tx) || !Array.isArray(tx.unusedPure) || !tx.unusedPure.every((b) => b instanceof Uint8Array)) {
    return refusal("sui/tx-malformed");
  }
  if (tx.unusedPure.length === 0) return refusal("sui/hash-not-carried");
  if (tx.unusedPure.length > 1) return refusal("sui/ambiguous");
  const h = fromRawBytes(tx.unusedPure[0]!);
  return h === null ? refusal("sui/hash-not-carried") : h;
}

/**
 * The pages one call of `status` reads of the search before it answers with the search's position: lcp's own bound on
 * the reads one call makes. The position carries the cursor of the last page read, and the next call resumes from it.
 */
export const MAX_SUI_SEARCH_PAGES = 8;
/**
 * The longest page cursor, in characters, a search position carries: lcp's own bound on what a position holds. The
 * endpoint takes a cursor back as an argument of a request, and Sui's GraphQL service takes a request of at most 5,000
 * bytes at its defaults (`max_query_payload_size`, MystenLabs/sui mainnet-v1.85.3,
 * `crates/sui-indexer-alt-graphql/src/config.rs`), so no cursor it can take back is longer. A page whose cursor is
 * longer is an answer over this bound.
 */
export const MAX_SUI_CURSOR_LENGTH = 5000;

/**
 * Answers the read of the recorded digest as the profile `read-status` gives it, with the search for H the profile
 * `x402/exact/sui` states, from the position at issue the reference states (`ref.position`), which `reference` takes
 * from the option the payment answers, as the seller issued it, and from nowhere else: the query gives none, and an
 * `after` a caller writes into it is not read (read-status rule 4). The digest is the single-use value: Sui derives it
 * from the signed bytes alone, so the transaction with it, succeeded or not, consumed it. That transaction must be
 * these bytes carrying this hash, else the answer is unreadable `unparseable`. It is classified from what landed: its
 * signer, the sender, against the option's payee and the reference's sender; the account it names, a positive balance
 * change the payee's address owns or a recipient a signed transfer names, against the payee; and whether it is another
 * act the caller gave by its reference. One with no checkpoint is in the state `executed`, after every checkpoint, so
 * after the position at issue, and below the final mark. An absent transaction can still land while the endpoint holds
 * transactions from the position at issue and the epoch at the search's head is not past its bound, or it has none;
 * past it, it lapsed. No read shows the digest's state: an absent digest is counted unconsumed only by its lookup and
 * by the search for H, which prove no absence, so the read never answers `instrument-live`, but `absence-unproven`
 * where the search is read whole and `search-incomplete` where it is not (read-status rule 22). The act the digest
 * names, found in a checkpoint, decides first, wherever it lies, at or before the position at issue included
 * (read-status rule 16). Wherever the digest is not found, and wherever what it names is not the act asked about, it
 * reads the search for H: the sender's transactions after the position at issue, or from the search's position an
 * earlier answer returned, to the last checkpoint the endpoint states it holds for the sender filter, or to the head a
 * position's cursor was read under, at most `MAX_SUI_SEARCH_PAGES` pages a call, each kept as it is read, each
 * transaction read as `bound` reads one, those that carry H classified as the digest's is. The search rests on the
 * endpoint's `sentAddress` listing, which can answer short without saying so, so it proves no absence: read to the
 * range's last checkpoint it is whole, and where the read would answer `failed`, `before-position` among them, it
 * answers `pending`, `absence-unproven`, its position that checkpoint, from which the next call reads on; a `failed`
 * answer would state as `through` the head the search reads to. A transaction it passes that does not hash to its
 * digest or does not decode is named among the items the search could not decode, and the search reads on past it, its
 * position carrying it. A page the endpoint fails, answers out of the reader's form, or answers with a cursor longer
 * than `MAX_SUI_CURSOR_LENGTH` ends the search at the position before that page, from which the next call reads it
 * again: where a page was read before it in the same call, the answer keeps what was read, `pending`,
 * `search-incomplete` at that position, or the act found; otherwise it is unreadable by the page's reason, `transport`,
 * `unparseable` or `too-large`, unless what was read settles the act or names it below the mark. A position at issue
 * above the last checkpoint the endpoint states for the sender filter is a range it has not reached: the answer is
 * `pending`, `search-incomplete`, with range left, at the search's position given where one was, an act the digest
 * names standing. Where the reference states no position the read reads the digest alone and makes no search: the act
 * it names stands, and where the read would state an absence the answer is `pending`, `absence-unproven` (read-status
 * rule 18). A range the endpoint does not state for the sender filter, one that begins after the position, or one that
 * ends before the checkpoint the search resumes after or a position's head, an endpoint behind the search, is
 * unreadable `history-gap`. Before the search, the read holds the position at issue to the ledger by the digest of the
 * checkpoint at its number (`SuiReader.checkpointDigest`), once a search, whose position carries it held: an endpoint
 * that serves that checkpoint under another digest proves nothing from the position, and the answer is unreadable
 * `position-mismatch` unless the act is found (read-status rule 19); one that serves none is unreadable `history-gap`,
 * a digest out of form `unparseable`, and a read it fails `transport`, unless the act is found. The digest's own read
 * rejected is unreadable `transport`; its answer out of the reader's form `unparseable`; transaction bytes over the
 * bound `too-large`; a reader for another network `chain-mismatch`; a ref, a reader, a query or a search position that
 * is not one, a ref whose position is not a checkpoint sequence number below 2^64 as a bigint and a checkpoint digest
 * in base58 and a search position that carries another position at issue than the reference's among them, is
 * `unparseable`, with nothing read.
 */
export async function suiStatus(
  ref: SuiRef & { h: AtrHash },
  reader: SuiReader,
  query: StatusQuery<SuiRef & { h: AtrHash }, bigint, SuiMark, SuiCursor>,
): Promise<SuiStatus> {
  // The read's start is the reference's position at issue, and the query `decide` takes holds it as its `after`, never
  // an `after` the caller wrote into its query (read-status rule 4).
  const after = startOf(isObject(ref) ? ref["position"] : undefined);
  if (after === null) return UNPARSEABLE;
  const asked = fromReference(query, after);
  if (!isQuery(asked, QUERY_MARKS)) return UNPARSEABLE;
  if (asked.search !== undefined && !(isCursor(asked.search) && issuedIs(asked.search, ref))) return UNPARSEABLE;
  const keys = keysOf(ref, asked);
  if (keys === undefined) return UNPARSEABLE;
  if (!isObject(reader) || typeof reader.network !== "string") return UNPARSEABLE;
  if (reader.network !== keys.network) return unreadable("chain-mismatch");
  const answer = await readOnce(reader, keys.digest);
  if (typeof answer === "string") return unreadable(answer);
  const { tx, epoch, firstCheckpoint, searchRange } = answer;
  const holds = after !== undefined && firstCheckpoint !== null && firstCheckpoint <= after;
  // With no position at issue the read has no start for the search: it reads the digest alone and makes no search, and
  // proves no absence, the lookup being answered by the endpoint's index (read-status rule 18; the profile, rule 14).
  const none = after === undefined ? ({ start: "none" } as const) : {};

  if (tx !== null) {
    if (suiDigest(tx.transactionBcs) !== keys.digest) return unreadable("unparseable");
    const own = seenOf(keys, keys.digest, tx, true);
    // A transaction found by the digest whose bytes do not decode, or do not carry the H asked about, releases nothing.
    if (own === undefined || !own.carries) return unreadable("unparseable");
    if (tx.checkpoint === null) {
      const below: Facts<bigint, SuiMark, SuiCursor> = {
        seen: [own],
        value: { consumed: true, lapsed: false, mark: "executed", head: { consumed: true } },
        search: { whole: true },
        history: holds,
        ...none,
      };
      // Executed and in no checkpoint yet: after every checkpoint, so after the position at issue, which `decide` is
      // not given, so that it places the transaction against none.
      const unplaced = fromReference<SuiRef & { h: AtrHash }, bigint, SuiMark, SuiCursor>(asked, undefined);
      return decide(below, unplaced, LEDGER);
    }
    // The digest is read at the latest head the endpoint serves: consumed there, as at the final mark where in a checkpoint.
    const value = { consumed: true, lapsed: false, mark: "final", head: { consumed: true } } as const;
    if (after === undefined) return decide({ seen: [own], value, search: { whole: true }, history: false, ...none }, asked, LEDGER);
    // The act found by the digest decides first, wherever it lies, and is the first by rule 15's order, the payment
    // presented; anything else it shows waits for the search for H (read-status rule 16; the profile, rule 13).
    const first = decide({ seen: [own], value, search: { whole: true }, history: holds }, asked, LEDGER);
    if (first.state === "settled") return first;
    const found = await searchFrom(reader, keys, ref.position!, asked.search, searchRange);
    if ("unreadable" in found) return unreadable(found.unreadable);
    const facts: Facts<bigint, SuiMark, SuiCursor> = {
      seen: [own, ...found.seen],
      value,
      search: found.search,
      undecoded: found.undecoded,
      ...(found.ended === undefined ? {} : { ended: found.ended }),
      history: holds,
      ...(found.through === undefined ? {} : { through: found.through }),
      ...(found.start === undefined ? {} : { start: found.start }),
    };
    return decide(facts, asked, LEDGER);
  }

  const head = searchRange === undefined || searchRange === null ? epoch : searchRange.epoch;
  const lapsed = keys.untilEpoch !== null && head > keys.untilEpoch;
  // No read shows the digest's state: a digest the endpoint does not find is counted unconsumed only by that lookup and
  // by the search, which an endpoint whose index has not reached the transaction, or left it out, answers alike
  // (`fromSearch`); so the search runs wherever the digest is not found, its bound passed or not, and `decide` reads the
  // digest unconsumed only where that search proves absence, which it never does here (read-status rules 22 and 25).
  const value = { consumed: false, lapsed, mark: "final", head: { consumed: false }, fromSearch: true } as const;
  if (after === undefined) return decide({ seen: [], value, search: { whole: true }, history: false, ...none }, asked, LEDGER);
  if (!holds) return decide({ seen: [], search: { whole: true }, history: false }, asked, LEDGER);
  const found = await searchFrom(reader, keys, ref.position!, asked.search, searchRange);
  if ("unreadable" in found) return unreadable(found.unreadable);
  const facts: Facts<bigint, SuiMark, SuiCursor> = {
    seen: found.seen,
    value,
    search: found.search,
    undecoded: found.undecoded,
    ...(found.ended === undefined ? {} : { ended: found.ended }),
    history: true,
    ...(found.through === undefined ? {} : { through: found.through }),
    ...(found.start === undefined ? {} : { start: found.start }),
  };
  return decide(facts, asked, LEDGER);
}

const LEDGER = ledgerOf<bigint, SuiMark>(SUI[ID].coverage, ["executed", "final"], bigintOrder);

function isCheckpoint(p: unknown): p is bigint {
  return typeof p === "bigint" && p >= 0n && p < U64_LIMIT;
}

/**
 * The read's start: the number of the position at issue a reference states, or undefined where it states none; null
 * where `position` is present and is not one, a checkpoint sequence number below 2^64 as a bigint and a checkpoint
 * digest in base58, the spelling the option's `legalContextPosition` holds on Sui.
 */
function startOf(position: unknown): bigint | undefined | null {
  if (position === undefined) return undefined;
  return isAtIssue(position, "sui") ? position.number : null;
}

/**
 * A search position (`SuiCursor`): a checkpoint, alone or with a head above it and a cursor within lcp's bound, and,
 * where it carries one, the position at issue it was read from (`issuedIs` holds it to the reference's).
 */
function isCursor(c: unknown): c is SuiCursor {
  if (!isObject(c) || !isCheckpoint(c["checkpoint"])) return false;
  const { head, cursor } = c;
  if (head === undefined && cursor === undefined) return true;
  return isCheckpoint(head) && head > c["checkpoint"] && isPageCursor(cursor);
}

/** A page cursor a position can carry: a non-empty string of at most `MAX_SUI_CURSOR_LENGTH` characters. */
function isPageCursor(c: unknown): c is string {
  return typeof c === "string" && c.length > 0 && c.length <= MAX_SUI_CURSOR_LENGTH;
}

function unreadable(reason: UnreadableReason): SuiStatus {
  return { state: "unreadable", reason, foreign: [] };
}

/** The reference's keys, checked, with the digests of the other acts the caller gave by their references. */
interface Keys {
  network: SuiNetwork;
  digest: string;
  untilEpoch: bigint | null;
  h: AtrHash;
  payee: string;
  sender: string;
  given: ReadonlySet<string>;
}

function keysOf(ref: SuiRef & { h: AtrHash }, query: { others?: readonly unknown[] }): Keys | undefined {
  if (!isObject(ref)) return undefined;
  const untilEpoch = ref.untilEpoch === null ? null : decimalBelow(ref.untilEpoch, U64_LIMIT);
  const h = normalHash(ref.h);
  if (!NETWORKS.includes(ref.network) || untilEpoch === undefined || h === null || !isDigest(ref.digest)) return undefined;
  if (typeof ref.payee !== "string" || !PAY_TO.test(ref.payee)) return undefined;
  if (typeof ref.sender !== "string" || !PAY_TO.test(ref.sender)) return undefined;
  const given = new Set<string>();
  for (const o of query.others ?? []) {
    const r = isObject(o) ? o["ref"] : undefined;
    if (isObject(r) && isDigest(r["digest"])) given.add(r["digest"]);
  }
  return { network: ref.network, digest: ref.digest, untilEpoch, h, payee: ref.payee, sender: ref.sender, given };
}

/**
 * A transaction the read met, classified from what landed, or undefined where its bytes do not decode. `consumed` for
 * the transaction with the reference's digest alone, which is also the one `presented` states `yes` of: the digest is
 * over the whole data the payer signed, so any other is another message.
 */
function seenOf(keys: Keys, digest: string, tx: SuiExecuted, consumed: boolean): Seen<bigint, SuiMark> | undefined {
  const decoded = decodeSuiTx(toBase64(tx.transactionBcs));
  if (isRefusal(decoded)) return undefined;
  const carried = suiCarrier(decoded);
  const sender = decoded.sender;
  // A failed result moved nothing but gas: the account it names is the recipient the payer signed (read-status rules
  // 9, 20), and what it moved is none.
  const failed = tx.status !== "SUCCESS";
  const moved = failed ? [] : movedOf(tx.balanceChanges, decoded.transfers, digest, sender);
  const named = failed ? decoded.transfers.map((t) => t.recipient).filter((to) => to !== sender) : moved.map((m) => m.to);
  return {
    transaction: digest,
    ...(tx.checkpoint === null ? {} : { position: tx.checkpoint }),
    mark: tx.checkpoint === null ? "executed" : "final",
    result: tx.status === "SUCCESS" ? "succeeded" : "failed",
    consumed,
    carries: !isRefusal(carried) && carried === keys.h,
    party: sender === keys.payee ? "payee" : sender === keys.sender ? "payer" : "other",
    kind: "same",
    account: named.some((to) => to === keys.payee) ? "payee" : named.length > 0 ? "other" : "none",
    ...(keys.given.has(digest) ? { given: true } : {}),
    presented: digest === keys.digest ? "yes" : "no",
    moved,
    signer: sender,
  };
}

/**
 * What moved, as observed, each entry named by the transaction's digest and its place in it: each positive balance
 * change, the account it reached being its owner, its place `<owner>:<coin type>`, one owner's net change in one coin
 * type; and each transfer a signed command names whose recipient no positive change in its coin type shows, a transfer
 * of zero or one the recipient's own gas outweighs, recorded with the recipient's net change in that coin type where it
 * has one, else zero, its place the command's index. A command whose coin type the bytes do not show is recorded with
 * no asset and zero where its recipient shows no positive change. A transfer to the sender, such as the remainder of a
 * balance sent back to it, is the sender's own and is not recorded.
 */
function movedOf(changes: readonly SuiBalanceChange[], transfers: readonly SuiTransfer[], digest: string, sender: string): Moved[] {
  // Each coin type is written in its normal form once, so that the work is linear in the answer's text.
  const types = changes.map((c) => normalType(c.coinType));
  const moved: Moved[] = [];
  const movedTypes: string[] = [];
  changes.forEach((c, i) => {
    if (c.amount <= 0n) return;
    moved.push({ asset: c.coinType, amount: c.amount.toString(), to: c.owner, transaction: digest, place: `${c.owner}:${c.coinType}` });
    movedTypes.push(types[i]!);
  });
  for (const t of transfers) {
    if (t.recipient === sender) continue;
    const type = t.coinType === undefined ? undefined : normalType(t.coinType);
    if (moved.some((m, i) => m.to === t.recipient && (type === undefined || movedTypes[i] === type))) continue;
    const net = type === undefined ? undefined : changes.find((c, i) => c.owner === t.recipient && types[i] === type);
    const amount = net === undefined ? "0" : net.amount.toString();
    moved.push({ asset: t.coinType ?? "", amount, to: t.recipient, transaction: digest, place: t.command });
    movedTypes.push(normalType(t.coinType ?? ""));
  }
  return moved;
}

/** A type with every address written as `0x` and 64 lowercase hex digits, so that two spellings of one type compare equal. */
function normalType(t: string): string {
  return t.replace(/0x[0-9a-fA-F]{1,64}/g, (a) => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`);
}

/** The tokens of a coin type, each matched where the reading stands. */
const COIN_ADDRESS = /0x[0-9a-fA-F]{1,64}::/y;
const COIN_IDENT = /[A-Za-z_][A-Za-z0-9_]*/y;
const COIN_PRIMITIVE = /(?:address|bool|u8|u16|u32|u64|u128|u256)(?![A-Za-z0-9_])/y;
const SPACES = /\s*/y;

/**
 * True for a coin type a balance change may carry: a struct type `address::module::name`, with type parameters where
 * the struct has them, each a primitive other than `signer`, `vector<T>` or a struct type, set apart by commas and any
 * spaces around each, at most `MAX_COIN_TYPE_NODES` nodes and `MAX_SUI_COIN_TYPE_LENGTH` characters. The text is read
 * once, left to right.
 */
function isCoinType(s: unknown): s is string {
  if (typeof s !== "string" || s.length > MAX_SUI_COIN_TYPE_LENGTH) return false;
  let at = 0;
  let nodes = 0;
  const take = (token: RegExp): boolean => {
    token.lastIndex = at;
    if (!token.test(s)) return false;
    at = token.lastIndex;
    return true;
  };
  const type = (struct: boolean): boolean => {
    if (++nodes > MAX_COIN_TYPE_NODES) return false;
    if (!struct && take(COIN_PRIMITIVE)) return true;
    if (!struct && s.startsWith("vector<", at)) {
      at += 7;
      return type(false) && s[at++] === ">";
    }
    if (!take(COIN_ADDRESS) || !take(COIN_IDENT) || !s.startsWith("::", at)) return false;
    at += 2;
    if (!take(COIN_IDENT)) return false;
    if (s[at] !== "<") return true;
    at++;
    for (;;) {
      take(SPACES);
      if (!type(false)) return false;
      take(SPACES);
      const c = s[at++];
      if (c === ">") return true;
      if (c !== ",") return false;
    }
  };
  return type(true) && at === s.length;
}

/**
 * What the search read, with `ended` where the check of the position at issue, or a page, ended it at the position the
 * call began from, `through` the head it reads to, and `start` `above-head` where the position at issue is above the
 * last checkpoint the endpoint states for the sender filter, which it has not reached, or `mismatch` where the endpoint
 * serves its checkpoint under another digest.
 */
interface Searched {
  seen: Seen<bigint, SuiMark>[];
  search: { whole: boolean; at?: SuiCursor };
  undecoded: Undecoded[];
  /** The reason of the read that ended the search where it read nothing before it in this call (`Facts.ended`). */
  ended?: UnreadableReason;
  /** The head the search reads to (`Facts.through`). */
  through?: bigint;
  /** The position at issue, where it is above the head the endpoint states or its digest is not the ledger's (`Facts.start`). */
  start?: "above-head" | "mismatch";
}

/**
 * The search for H from the position at issue, `searchFor`'s, once the position is held to the ledger by its
 * checkpoint's digest (`heldToLedger`), save where the endpoint states no range for the sender filter or one that ends
 * below the position, where `searchFor` reads no page. Where the position is not held, the search is made all the same,
 * since an act it finds stands, and gives the search position given back. Held, each search position it gives carries
 * the position.
 */
async function searchFrom(
  reader: SuiReader,
  keys: Keys,
  position: AtIssue<bigint>,
  given: SuiCursor | undefined,
  range: SuiSearchRange | null | undefined,
): Promise<Searched | { unreadable: UnreadableReason }> {
  if (range === undefined || range === null || range.last < position.number) return searchFor(reader, keys, position.number, given, range);
  const { issued, start, ended } = await heldToLedger(position, keys.network, given, (n) => reader.checkpointDigest(n), () => "transport");
  const found = await searchFor(reader, keys, position.number, given, range);
  if (issued === undefined) {
    const seen = "unreadable" in found ? [] : found.seen;
    const search = { whole: false, ...(given === undefined ? {} : { at: given }) };
    return { seen, search, undecoded: [], ...(start === "mismatch" ? { start } : {}), ...(ended === undefined ? {} : { ended }) };
  }
  if ("unreadable" in found || found.search.at === undefined) return found;
  return { ...found, search: { ...found.search, at: { ...found.search.at, issued } } };
}

/**
 * The search for H in the sender's transactions after the position at issue, or after the checkpoint the search's
 * position an earlier answer returned names, to the last checkpoint the endpoint states it holds for the sender filter;
 * where that position carries a page's cursor, from the page after it, to the head that cursor was read under, the next
 * call reading on from there; read to the range's last checkpoint, whole, at that checkpoint, and never proving absence.
 * A position at issue above the range's last checkpoint is a range the endpoint has not reached: no page is read, and
 * the search is not read whole, at the search's position given, where one was (read-status rules 18 and 19). A range
 * that is not stated, that begins after the checkpoint the search reads after, or that ends before that checkpoint or a
 * cursor's head, the endpoint behind the search, is `history-gap`. Each page is kept as it is read, and the search's
 * position moves with each page's cursor. A page the endpoint fails, answers out of the reader's form, or answers over
 * lcp's bound ends the search at the position before it, from which the next call reads it again: where a page was read
 * before it in this call that position is past where the call began, and the search is held there; otherwise the page's
 * reason is the search's `ended`. Called only with a position at issue.
 */
async function searchFor(
  reader: SuiReader,
  keys: Keys,
  after: bigint,
  given: SuiCursor | undefined,
  range: SuiSearchRange | null | undefined,
): Promise<Searched | { unreadable: UnreadableReason }> {
  if (range === undefined || range === null) return { unreadable: "history-gap" };
  if (range.last < after) {
    return { seen: [], search: given === undefined ? { whole: false } : { whole: false, at: given }, undecoded: [], through: range.last, start: "above-head" };
  }
  const from: SuiCursor = given ?? { checkpoint: after };
  if (range.first > from.checkpoint) return { unreadable: "history-gap" };
  // A range that ends before the checkpoint the search reads after, or before a position's head: the endpoint is behind
  // the search and does not hold what the read asks (read-status rule 19).
  if (range.last < from.checkpoint || (from.head !== undefined && from.head > range.last)) return { unreadable: "history-gap" };
  const start = from.checkpoint;
  const head = from.head ?? range.last;
  const seen: Seen<bigint, SuiMark>[] = [];
  const undecoded: Undecoded[] = [];
  // Read whole where read to the range's last checkpoint, its position that checkpoint, from which the next call reads
  // on. The search rests on the `sentAddress` listing, which an endpoint can answer short without saying so, so it never
  // proves absence (`Facts.search.proven` absent; the profile's rules 13 and 15).
  const end = (): Searched => ({
    seen,
    search: { whole: head === range.last, at: { checkpoint: head > start ? head : start } },
    undecoded,
    through: head,
  });
  if (head <= start) return end();
  // The position from which the next call reads again the page this one would read next.
  let at: SuiCursor = from;
  let cursor = from.cursor ?? null;
  for (let pages = 0; pages < MAX_SUI_SEARCH_PAGES; pages++) {
    // The page that ends the search: the pages read stand, held at the position before it; with none read before it,
    // the next call would read exactly what this one did, and the page's reason is the answer's.
    const ended = (reason: UnreadableReason): Searched =>
      pages > 0 ? { seen, search: { whole: false, at }, undecoded, through: head } : { seen, search: { whole: false, at }, undecoded, ended: reason, through: head };
    let page: unknown;
    try {
      page = await reader.search(keys.sender, start, head + 1n, cursor);
    } catch {
      return ended("transport");
    }
    const checked = pageOf(page, start, head, cursor);
    if (typeof checked === "string") return ended(checked);
    for (const found of checked.transactions) {
      if (found.digest === keys.digest) continue;
      const decoded =
        "transactionBcs" in found && suiDigest(found.transactionBcs) === found.digest ? seenOf(keys, found.digest, found, false) : undefined;
      if (decoded === undefined) {
        // Named, and the search reads on past it: the search's position carries it (read-status rule 19).
        undecoded.push({ transaction: found.digest });
        continue;
      }
      if (decoded.carries) seen.push(decoded);
    }
    if (checked.endCursor === null) return end();
    cursor = checked.endCursor;
    at = { checkpoint: start, head, cursor };
  }
  return { seen, search: { whole: false, at }, undecoded, through: head };
}

/**
 * A page of the search, its shape checked, every transaction named by its digest in a checkpoint of the range, in
 * checkpoint order; and where it has a next page, the cursor it ends at, a non-empty string other than the cursor it was
 * asked with, which would read it again. A transaction so named whose other members are out of the reader's form is
 * kept by its digest and checkpoint alone, an item the search could not decode, and fails nothing else of the page
 * (read-status rule 19). A page otherwise out of the reader's form is `unparseable`; one in it whose cursor is longer
 * than `MAX_SUI_CURSOR_LENGTH` is `too-large`. `endCursor` is null where the page has no next one.
 */
function pageOf(
  page: unknown,
  start: bigint,
  head: bigint,
  asked: string | null,
):
  | { transactions: ((SuiFound & { checkpoint: bigint }) | { digest: string; checkpoint: bigint })[]; endCursor: string | null }
  | "unparseable"
  | "too-large" {
  if (!isObject(page) || !Array.isArray(page["transactions"]) || typeof page["hasNextPage"] !== "boolean") return "unparseable";
  const endCursor = page["endCursor"];
  if (endCursor !== null && typeof endCursor !== "string") return "unparseable";
  const next = page["hasNextPage"];
  if (next && (typeof endCursor !== "string" || endCursor === "" || endCursor === asked)) return "unparseable";
  const out: ((SuiFound & { checkpoint: bigint }) | { digest: string; checkpoint: bigint })[] = [];
  let previous = start;
  for (const t of page["transactions"] as unknown[]) {
    const digest = isObject(t) ? t["digest"] : undefined;
    const checkpoint = isObject(t) ? t["checkpoint"] : undefined;
    if (!isDigest(digest) || !isCheckpoint(checkpoint) || checkpoint <= start || checkpoint > head || checkpoint < previous) {
      return "unparseable";
    }
    previous = checkpoint;
    const executed = executedOf(t);
    out.push(typeof executed === "string" ? { digest, checkpoint } : { ...executed, digest, checkpoint });
  }
  if (next && !isPageCursor(endCursor)) return "too-large";
  return { transactions: out, endCursor: next ? (endCursor as string) : null };
}

/**
 * Reads the hash back from the executed transaction alone, by its digest, the input's `tx`; the input's `option` is
 * the option the payment answers, an object, of which the read needs no member. An input whose `tx` is not base58 of
 * 32 bytes, or whose option is not an object, is `sui/wrong-reader`, with nothing read. Bytes that do not hash to the
 * digest are `sui/unreadable`; bytes that do, and that `decodeSuiTx` refuses, give its refusal, as `suiStatus` reads
 * no act in them. Without @mysten/sui the transaction cannot be decoded: bytes that hash to the digest, of a
 * transaction that did not abort, are `sui/peer-missing`, after the input, the reader and the read are checked, which
 * need no peer. One call.
 */
export async function suiRecover(
  input: RecoverInput<SuiNetwork, PaymentRequirements | MppChallenge>,
  reader: SuiReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("sui/wrong-reader");
  if (!isDigest(input.tx) || !isObject(input.option)) return refusal("sui/wrong-reader");
  const answer = await readOnce(reader, input.tx);
  if (typeof answer === "string") return refusal("sui/unreadable");
  const { tx } = answer;
  if (tx === null) return refusal("sui/not-found");
  if (suiDigest(tx.transactionBcs) !== input.tx) return refusal("sui/unreadable");
  if (tx.status === "FAILURE") return refusal("sui/aborted");
  const decoded = decodeSuiTx(toBase64(tx.transactionBcs));
  if (isRefusal(decoded)) return decoded;
  return suiCarrier(decoded);
}

/** The pairing's filter: undefined for an option this pairing can pay, or the refusal naming why not. */
function suiOptionCheck(option: unknown): Refusal | undefined {
  if (!isObject(option) || option["scheme"] !== "exact") return refusal("x402/option-not-this-pairing");
  const network = option["network"];
  if (typeof network !== "string" || !network.startsWith("sui:")) return refusal("x402/option-not-this-pairing");
  if (!NETWORKS.includes(network)) return refusal("sui/network-malformed");
  const extra = option["extra"];
  if (extra !== undefined && !isObject(extra)) return refusal("x402/option-not-this-pairing");
  if (extra?.["assetTransferMethod"] !== undefined) return refusal("x402/option-not-this-pairing");
  const flow = extra?.["paymentFlow"];
  if (flow !== undefined && flow !== "authorization") return refusal("x402/option-not-this-pairing");
  // The gas path the option fixes (the profile, rule 7): sponsored by the gas station `extra.gasStation` names, an
  // https URL; gasless where `extra.gasless` is true; else the buyer pays. Never both.
  const station = extra?.["gasStation"];
  const gasless = extra?.["gasless"];
  if (station !== undefined && !isStation(station)) return refusal("x402/option-not-this-pairing");
  if (gasless !== undefined && (gasless !== true || station !== undefined)) return refusal("x402/option-not-this-pairing");
  const payTo = option["payTo"];
  const asset = option["asset"];
  if (typeof payTo !== "string" || !PAY_TO.test(payTo)) return refusal("x402/option-not-this-pairing");
  if (typeof asset !== "string" || !COIN_TYPE.test(asset)) return refusal("x402/option-not-this-pairing");
  // The agreement's floor by gas path (the profile, rule 16): zero where a sponsor or the buyer pays gas; on the gasless
  // path the coin type's smallest transfer on the network, a ledger parameter, so "0" is not admitted there.
  const amount = option["amount"];
  const zero = amount === "0" && gasless === undefined;
  if (!(isAmount(amount) || zero) || decimalBelow(amount, U64_LIMIT) === undefined) return refusal("x402/option-not-this-pairing");
  if (!isTimeoutSeconds(option["maxTimeoutSeconds"])) return refusal("x402/option-not-this-pairing");
  return undefined;
}

/** An https URL of at most 2048 characters, as the gas station's endpoint. */
function isStation(v: unknown): boolean {
  if (typeof v !== "string" || v.length > 2048) return false;
  try {
    return new URL(v).protocol === "https:";
  } catch {
    return false;
  }
}

/** The filter step over `suiOptionCheck`. */
const suiFilter: OptionFilter = (o) => suiOptionCheck(o) ?? true;

function advertise(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  return advertiseFor(suiFilter)(doc, h, link, offer, agreementUrl);
}

function read(doc: PaymentRequired): X402Read | Refusal {
  return readFor(suiFilter)(doc);
}

/**
 * The wallet request: the scheme's payment plus one unused `Pure` input holding the hash, bounded by epoch. H is checked
 * first, then the choice's document and option. The request is written without @mysten/sui, so `build` gives it with
 * the peer and without it. `complete` reads the signed transaction as `bound` does: one whose hash is not H, or that
 * `bound` refuses, is `x402/signed-not-bound`; without the peer, a transaction whose form, size and tags pass is
 * `sui/peer-missing`, as its decode is the one step that needs the peer.
 */
async function build(
  choice: { required: PaymentRequired; accepted: PaymentRequirements },
  h: AtrHash,
): Promise<SuiUnsigned | Refusal> {
  const expected = normalHash(h);
  if (expected === null) return refusal("x402/payload-malformed");
  const ok = chosen(choice?.required, choice?.accepted, suiFilter);
  if (ok !== true) return ok;
  const accepted = choice.accepted;
  const { required } = choice;
  return {
    request: { kind: "sui-transaction", accepted, pureInput: toRawBytes(expected), expiration: "epoch-bounded" },
    complete(signed: SuiPayload, sent?: string): SuiPaymentPayload | Refusal {
      const payment = paymentWith(required, accepted, signed);
      const got = boundNow(payment);
      if (isRefusal(got) && got.code === "sui/peer-missing") return got;
      if (isRefusal(got) || got !== expected) return refusal("x402/signed-not-bound");
      const sponsored = isObject(accepted.extra) && accepted.extra["gasStation"] !== undefined;
      if (sponsored || sent !== undefined) {
        const same = sameButGas(signed.transaction, sent);
        if (same !== true) return same;
      }
      return payment;
    },
  };
}

/**
 * True where `signed` equals `sent` in everything but the gas data: the sender, the transaction kind (its inputs and
 * commands) and the expiration, compared as their BCS bytes. `sui/not-as-sent` where they differ, or where `sent` is
 * absent or does not decode; `sui/peer-missing` without @mysten/sui.
 */
function sameButGas(signed: unknown, sent: unknown): true | Refusal {
  if (typeof signed !== "string" || typeof sent !== "string") return refusal("sui/not-as-sent");
  if (peer === undefined) return refusal("sui/peer-missing");
  const { bcs } = peer;
  const parse = (b64: string) => {
    const bytes = base64Bytes(b64, MAX_TX_BYTES);
    if (typeof bytes === "string") return undefined;
    try {
      const d = bcs.TransactionData.parse(bytes);
      return d.$kind === "V1" ? d.V1 : undefined;
    } catch {
      return undefined;
    }
  };
  const a = parse(signed);
  const b = parse(sent);
  if (a === undefined || b === undefined) return refusal("sui/not-as-sent");
  const same =
    a.sender === b.sender &&
    sameBytes(bcs.TransactionKind.serialize(a.kind).toBytes(), bcs.TransactionKind.serialize(b.kind).toBytes()) &&
    sameBytes(bcs.TransactionExpiration.serialize(a.expiration).toBytes(), bcs.TransactionExpiration.serialize(b.expiration).toBytes());
  return same ? true : refusal("sui/not-as-sent");
}

/** The hash inside the transaction the payer signed. The signature is not verified here. */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  return boundNow(presented);
}

/**
 * The read keys for this payment: network, digest and the epoch bound, null for a transaction that sets none; the
 * sender; the payee, the `payTo` of the option the payment answers, which must be the option the payment presents,
 * compared by RFC 8785 form, else `x402/accepted-not-option`; and the position at issue that option states, where it
 * states one, from its `extra.legalContextPosition` (`positionOf`; malformed, `x402/issue-position-malformed`): the
 * checkpoint's sequence number as a bigint and its digest as stated, never read from the payment's `accepted`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<SuiRef | Refusal> {
  return referenceNow(presented, option);
}

function boundNow(presented: unknown): AtrHash | Refusal {
  const tx = presentedTx(presented);
  return isRefusal(tx) ? tx : suiCarrier(tx.tx);
}

function referenceNow(presented: unknown, option: PaymentRequirements): SuiRef | Refusal {
  const tx = presentedTx(presented);
  if (isRefusal(tx)) return tx;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  const accepted = acceptedIs(presented, option);
  if (accepted !== undefined) return accepted;
  // The position is the seller's, read from the option the payment answers, after the payment's `accepted` is held to
  // it, so that a changed one is refused as any other changed member is (read-status rule 4).
  const stated = positionOf(option);
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated);
  const { digest, untilEpoch, sender } = tx.tx;
  return {
    network: tx.network,
    payee,
    sender,
    digest,
    untilEpoch: untilEpoch === null ? null : untilEpoch.toString(),
    ...(position === undefined ? {} : { position }),
  };
}

/**
 * Undefined where the presented payment's `accepted` is the option `reference` is given, compared by RFC 8785 form;
 * else `x402/accepted-not-option`.
 */
function acceptedIs(presented: unknown, option: PaymentRequirements): Refusal | undefined {
  const accepted = isObject(presented) ? presented["accepted"] : undefined;
  const a = canonicalJson(accepted);
  const b = canonicalJson(option);
  return typeof a === "string" && typeof b === "string" && a === b ? undefined : refusal("x402/accepted-not-option");
}

function presentedTx(presented: unknown): { network: SuiNetwork; tx: SuiTx } | Refusal {
  const parts = presentedWith(presented, suiFilter);
  if (isRefusal(parts)) return parts;
  const { signature, transaction } = parts.payload;
  if (typeof signature !== "string" || signature.length === 0) return refusal("x402/signature-malformed");
  if (typeof transaction !== "string") return refusal("x402/payload-malformed");
  const tx = decodeSuiTx(transaction);
  if (isRefusal(tx)) return tx;
  return { network: parts.accepted.network as SuiNetwork, tx };
}

/**
 * The option unchanged: the hash rides in the transaction, not in the option. An option that carries a `refused` member
 * is `x402/option-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return option;
}

/**
 * The agreement's floor, the smallest amount an agreement option can name, in the coin type's base units, by the gas
 * path the option fixes (the profile `x402-exact-sui`, rules 7 and 16): 0 where the buyer pays gas (`buyer`, the option
 * carrying neither `extra.gasStation` nor `extra.gasless`) or a sponsor does (`sponsored`, `extra.gasStation`); on the
 * gasless path (`gasless`, `extra.gasless` true) the larger of 1 and the coin type's smallest transfer on the network,
 * `smallestTransfer`: the minimum Sui's protocol configuration lists beside the coin type among the tokens a gasless
 * transaction may move (`gasless_allowed_token_types`), which the caller reads for the option's network, since a
 * protocol upgrade can change it; the option filter refuses an amount of `"0"` on that path. A gas path not one of the
 * three, or on the gasless path a `smallestTransfer` that is not a non-negative bigint, is `sui/floor-input`.
 */
export function suiFloor(input: { gasPath: "buyer" | "sponsored" | "gasless"; smallestTransfer?: bigint }): bigint | Refusal {
  if (!isObject(input)) return refusal("sui/floor-input");
  const { gasPath, smallestTransfer } = input;
  if (gasPath === "buyer" || gasPath === "sponsored") return 0n;
  if (gasPath !== "gasless" || typeof smallestTransfer !== "bigint" || smallestTransfer < 0n) return refusal("sui/floor-input");
  return smallestTransfer > 1n ? smallestTransfer : 1n;
}

const pattern: LcpPattern = deepFreeze({
  pattern: "native-field",
  profile: ID,
  onChain: true,
  zeroPartyRecoverable: true,
  forwardIndexable: false,
});

/**
 * `x402/exact/sui`. The payee broadcasts (`broadcaster` answers `"payee"`): the seller's facilitator executes the
 * transaction the payer signed; `status` reads it by the digest the signed bytes fix.
 */
export const exactSui = Object.freeze({
  id: ID,
  data: SUI[ID],
  pattern,
  claims: true as boolean,
  unplaced,
  tie,
  advertise,
  read,
  build,
  bound,
  broadcaster: x402Broadcaster("payee"),
  reference,
  status: suiStatus,
  recover: suiRecover,
}) satisfies Entry<
  typeof ID,
  SuiPaymentPayload,
  SuiRef,
  SuiReader,
  X402Forms & {
    choice: { required: PaymentRequired; accepted: PaymentRequirements };
    unsigned: SuiUnsigned;
    landed: { h: AtrHash };
    network: SuiNetwork;
    query: StatusQuery<SuiRef & { h: AtrHash }, bigint, SuiMark, SuiCursor>;
    answer: SuiStatus;
  }
>;

type ParsedCommand = ReturnType<typeof SuiBcs.Command.parse>;
type ParsedArgument = ReturnType<typeof SuiBcs.Argument.parse>;

/** Every argument a command names: the definition of "used" that Sui's own gasless check applies. */
function commandArguments(c: ParsedCommand): readonly ParsedArgument[] {
  switch (c.$kind) {
    case "MoveCall":
      return c.MoveCall.arguments;
    case "TransferObjects":
      return [...c.TransferObjects.objects, c.TransferObjects.address];
    case "SplitCoins":
      return [c.SplitCoins.coin, ...c.SplitCoins.amounts];
    case "MergeCoins":
      return [c.MergeCoins.destination, ...c.MergeCoins.sources];
    case "MakeMoveVec":
      return c.MakeMoveVec.elements;
    case "Upgrade":
      return [c.Upgrade.ticket];
    case "Publish":
      return [];
  }
}

/**
 * The types a programmable transaction carries: each call's type arguments, each vector's element type, and each funds
 * withdrawal's type. None for any other kind. Each is listed on its own, so the list takes constant stack however many
 * types a call carries.
 */
function typesOf(data: ReturnType<typeof SuiBcs.TransactionData.parse>): readonly string[] {
  if (data.$kind !== "V1" || data.V1.kind.$kind !== "ProgrammableTransaction") return [];
  const { inputs, commands } = data.V1.kind.ProgrammableTransaction;
  const out: string[] = [];
  for (const input of inputs) {
    if (input.$kind === "FundsWithdrawal") out.push(input.FundsWithdrawal.typeArg.Balance);
  }
  for (const command of commands) {
    if (command.$kind === "MoveCall") for (const type of command.MoveCall.typeArguments) out.push(type);
    else if (command.$kind === "MakeMoveVec" && command.MakeMoveVec.type !== null) out.push(command.MakeMoveVec.type);
  }
  return out;
}

/**
 * True when every node of `type`, as @mysten/sui writes a type, sits at a depth below `TYPE_DEPTH_LIMIT`. The walk
 * reads the text one level at a time the way @mysten/sui reads it back, keeps its own list and stops at the limit: a
 * primitive, `vector<T>`, or `address::module::name` followed by `<T, U, …>` when the struct has type parameters, split
 * on the commas outside angle brackets. Text that reads as no type is not within the limit.
 */
function typeWithinDepth(type: string): boolean {
  const todo: [string, number][] = [[type, 1]];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const [t, depth] = next;
    if (depth >= TYPE_DEPTH_LIMIT) return false;
    if (PRIMITIVE_TYPES.has(t)) continue;
    const vector = VECTOR_TYPE.exec(t);
    if (vector !== null) {
      todo.push([vector[1]!, depth + 1]);
      continue;
    }
    const struct = STRUCT_TYPE.exec(t);
    if (struct === null) return false;
    if (struct[5] !== undefined) for (const p of typeParameters(struct[5])) todo.push([p, depth + 1]);
  }
  return true;
}

/** `a, b<c, d>` split on the commas outside angle brackets, each part trimmed. */
function typeParameters(s: string): string[] {
  const out: string[] = [];
  let level = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "<") level++;
    else if (c === ">") level--;
    else if (c === "," && level === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out;
}

/**
 * True for a transaction digest as `suiDigest` writes one: base58 of 32 bytes, at most 44 characters, as @mysten/sui's
 * `isValidTransactionDigest` reads it with the same base58.
 */
function isDigest(d: unknown): d is string {
  if (typeof d !== "string" || d.length > 44) return false;
  try {
    return base58.decode(d).length === 32;
  } catch {
    return false;
  }
}

/** The digest: base58 of the BLAKE2b-256 of `TransactionData::` and the bytes. */
function suiDigest(bytes: Uint8Array): string {
  const m = new Uint8Array(DIGEST_PREFIX.length + bytes.length);
  m.set(DIGEST_PREFIX, 0);
  m.set(bytes, DIGEST_PREFIX.length);
  return base58.encode(blake2b(m, { dkLen: 32 }));
}

/**
 * One read, with its answer's shape checked; `transport` for a failed read, `too-large` for transaction bytes over the
 * bound, and `unparseable` for any other malformed answer.
 */
async function readOnce(
  reader: SuiReader,
  digest: string,
): Promise<
  | { tx: SuiExecuted | null; epoch: bigint; firstCheckpoint: bigint | null; searchRange: SuiSearchRange | null }
  | "transport"
  | "unparseable"
  | "too-large"
> {
  let answer: unknown;
  try {
    answer = await reader.read(digest);
  } catch {
    return "transport";
  }
  if (!isObject(answer) || typeof answer["epoch"] !== "bigint") return "unparseable";
  const epoch = answer["epoch"];
  const firstCheckpoint = answer["firstCheckpoint"];
  if (firstCheckpoint !== null && typeof firstCheckpoint !== "bigint") return "unparseable";
  const range = answer["searchRange"];
  let searchRange: SuiSearchRange | null = null;
  if (range !== undefined && range !== null) {
    if (!isObject(range) || !isCheckpoint(range["first"]) || !isCheckpoint(range["last"]) || typeof range["epoch"] !== "bigint") {
      return "unparseable";
    }
    searchRange = { first: range["first"], last: range["last"], epoch: range["epoch"] };
  }
  const tx = answer["tx"];
  if (tx === null) return { tx: null, epoch, firstCheckpoint, searchRange };
  const executed = executedOf(tx);
  return typeof executed === "string" ? executed : { tx: executed, epoch, firstCheckpoint, searchRange };
}

/** An executed transaction as a reader gives it, its shape checked; its owners' addresses read in lowercase. */
function executedOf(tx: unknown): SuiExecuted | "unparseable" | "too-large" {
  if (!isObject(tx) || !(tx["transactionBcs"] instanceof Uint8Array)) return "unparseable";
  if (tx["status"] !== "SUCCESS" && tx["status"] !== "FAILURE") return "unparseable";
  if (tx["checkpoint"] !== null && !isCheckpoint(tx["checkpoint"])) return "unparseable";
  if (tx["transactionBcs"].length > MAX_TX_BYTES) return "too-large";
  const changes = tx["balanceChanges"];
  if (!Array.isArray(changes) || changes.length > MAX_SUI_BALANCE_CHANGES) return "unparseable";
  const balanceChanges: SuiBalanceChange[] = [];
  for (const c of changes as unknown[]) {
    if (!isObject(c) || typeof c["owner"] !== "string" || !PAY_TO.test(c["owner"].toLowerCase())) return "unparseable";
    if (!isCoinType(c["coinType"]) || typeof c["amount"] !== "bigint") return "unparseable";
    balanceChanges.push({ owner: c["owner"].toLowerCase(), coinType: c["coinType"], amount: c["amount"] });
  }
  return {
    transactionBcs: tx["transactionBcs"],
    status: tx["status"],
    checkpoint: tx["checkpoint"] as bigint | null,
    balanceChanges,
  };
}
