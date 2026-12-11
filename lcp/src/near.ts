/**
 * NEAR: the pairing `x402/exact/near`. The payer signs a NEP-366 delegate action for one NEP-141 `ft_transfer` whose
 * `memo` argument is the ATR hash's LCP string; a facilitator's relayer submits it.
 *
 * The read finds the payer's act by the payer's access key, through a bounded reader, and searches every access key of
 * the payer's account for H.
 *
 * @module
 */
import type * as Borsh from "borsh";
import { fromLcpString, hash, hashEquals, parseJson, toLcpString, type AtrHash } from "./core.js";
import { deepFreeze, isObject, normalHash, sameJson } from "./fields.js";
import { jsonObjectKeys } from "./internal/core.js";
import type { NearPayment } from "./internal/near.js";
import {
  decodeDelegateAction,
  decodeSignedDelegate,
  delegateMessage,
  encodeDelegateAction,
  encodeSignedDelegate,
  isNearAccountId,
  isNearEd25519Signature,
  nearKeyOf,
  nearKeyText,
  type DelegateRefused,
  type FunctionCallDelegate,
} from "./internal/near-delegate.js";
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
import { heldToLedger, issuedIs, type IssueHeld } from "./internal/issue-hash.js";
import { bigintAtIssue, isAtIssue, type AtIssue } from "./internal/position.js";
import { bytesOfHexDigits, decimalBelow, fromBase64, toBase64 } from "./rail-bytes.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import {
  tie,
  type LcpPattern,
  type PaymentRequired,
  type PaymentRequirements,
} from "./x402.js";
import { NEAR } from "./internal/data/near.js";
import type { Entry } from "./internal/registry.js";
import { x402Payee } from "./internal/payee.js";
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
import { bigintOrder, isQuery, ledgerOf } from "./internal/read-ledger.js";
import type { MppChallenge } from "./mpp-challenge.js";
export type { Broadcaster } from "./internal/broadcaster.js";

/** The optional peer, loaded once; undefined when it is not installed, and every function needing it refuses. */
const borsh: typeof Borsh | undefined = await import("borsh").catch(() => undefined);

export type { AtIssue } from "./internal/position.js";
export { NEP461_DELEGATE } from "./internal/near.js";
export type { NearPayment } from "./internal/near.js";
export type { X402Payment, X402Read } from "./internal/x402.js";

/** x402's NEAR network identifiers. */
export type NearNetwork = "near:mainnet" | "near:testnet";
export const FT_TRANSFER_GAS = 30_000_000_000_000n;

/** A function call of a delegate action: its method, its base64 arguments, its gas, and its deposit in yoctoNEAR. */
export interface NearFunctionCall {
  methodName: string;
  argsBase64: string;
  gas: bigint;
  deposit: bigint;
}

/**
 * A transaction as nearcore's `EXPERIMENTAL_tx_status` answers it (NEAR RPC, `RpcTransactionResponse`,
 * https://docs.near.org/api-reference/post-experimental_tx_status, read 2026-12-10).
 */
export interface NearOutcome {
  /** `final_execution_status`: `FINAL` once the transaction and all its receipts are in final blocks. */
  status: "FINAL" | "EXECUTED" | string;
  /**
   * The signed transaction, as the RPC writes `transaction`: its signer (`signer_id`), the public key it is signed with
   * (`public_key`), written as the RPC writes one, its nonce, its receiver (`receiver_id`), and its actions in order,
   * each a `FunctionCall` or null for an action of any other kind, a `Delegate` among them. The signer and the receiver
   * are NEAR account ids. Null where the RPC's transaction is not a signed transaction.
   */
  transaction: null | {
    signerId: string;
    publicKey: string;
    nonce: bigint;
    receiverId: string;
    actions: readonly (NearFunctionCall | null)[];
  };
  /**
   * The delegate action among the transaction's actions, as the RPC writes a `Delegate` action's `delegate_action`
   * (NEP-366), or a `DelegateV2` action's (nearcore 2.13.0), whose `nonce` names an access key's nonce or a gas key's
   * nonce of one index, given here as that nonce: its `sender_id`, `public_key`, `nonce`, `max_block_height` and
   * `receiver_id`, and its actions in order,
   * each a `FunctionCall` or null for an action of any other kind. The sender and the receiver are NEAR account ids,
   * and the key is written as the RPC writes one. Null: the transaction carries no delegate action. A transaction
   * carries one at most: nearcore refuses an action list that holds two (`DelegateActionMustBeOnlyOne`).
   */
  delegate: null | {
    senderId: string;
    publicKey: string;
    nonce: bigint;
    maxBlockHeight: bigint;
    receiverId: string;
    actions: readonly (NearFunctionCall | null)[];
  };
  /**
   * Each receipt of `receipts_outcome`, in the RPC's order: its `id`, its `executor_id`, a NEAR account id, its outcome
   * (`SuccessValue` or `SuccessReceiptId` as `success`, `Failure` as `failure`, `Unknown` as `pending`), and the height
   * of the block it executed in, which the reader reads from the outcome's `block_hash`, absent while it has not
   * executed; and, where its outcome gives one, `value`, the `SuccessValue` the receipt returned, base64 as the RPC
   * writes it, or `next`, the receipt id a `SuccessReceiptId` names, whose outcome is this receipt's result. With them,
   * where the reader gives them, what the RPC answers of the receipt itself, by which the read follows an
   * `ft_transfer_call` that is not its receipt's last action (`NearReceipt`).
   */
  receipts: readonly NearReceipt[];
}

/**
 * A receipt of a transaction's outcome, as `NearOutcome.receipts` states it. Beside its outcome, where the reader gives
 * them: `receiptIds`, the outcome's `receipt_ids`, the receipts it made, in the order it made them (nearcore lists a
 * receipt's new action receipts in the order its actions made them, and its result is its last action's); and, from
 * the RPC's `receipts`, the receipt with its `receipt_id` (`EXPERIMENTAL_tx_status` lists each receipt whose outcome
 * it gives, with its actions), `actions`, each a `FunctionCall` or null for an action of any other kind, `inputDataIds`,
 * its `input_data_ids`, the data it waits on, and `outputDataReceivers`, its `output_data_receivers`, each `data_id` and
 * `receiver_id`, the account its result is sent to as that data. The read needs them only for an `ft_transfer_call`
 * that is not its receipt's last action: without them it names such an act as an item it could not decode.
 */
export interface NearReceipt {
  id: string;
  executor: string;
  outcome: "success" | "failure" | "pending";
  height?: bigint;
  value?: string;
  next?: string;
  receiptIds?: readonly string[];
  actions?: readonly (NearFunctionCall | null)[];
  inputDataIds?: readonly string[];
  outputDataReceivers?: readonly { readonly dataId: string; readonly receiverId: string }[];
}

/**
 * One change of an access key, as the RPC's `changes` answers it for `all_access_key_changes`
 * (https://docs.near.org/api-reference/post-changes, read 2026-11-16): the height of the block it is in; the key,
 * written as the RPC writes one; the key's nonce after it, or, for a gas key's nonce change (`gas_key_nonce_update`,
 * which nearcore stores under the account's access-key prefix), the nonce of the index it changed, or null where it
 * deleted the key (`access_key_deletion`);
 * `receipt`, the id of the receipt the change's `cause` names where it names one (`receipt_processing`, its
 * `receipt_hash`), as it does for a delegate action's nonce, which the receipt the relayer's transaction made changes;
 * and, where the reader can name them, the transaction that carried it and that transaction's signer: the one a
 * `transaction_processing` cause names by its `tx_hash`, with the account whose key it is, and for a receipt, the one
 * `EXPERIMENTAL_receipt_to_tx` reads it back to (https://docs.near.org/api-reference/post-experimental_receipt_to_tx,
 * nearcore 2.12.0 and later), its `transaction_hash` and `sender_account_id`. A transaction named for a receipt must list
 * that receipt among its outcome's receipts (the profile `x402-exact-near-memo`, rule 8).
 */
export interface NearKeyChange {
  readonly height: bigint;
  readonly publicKey: string;
  readonly nonce: bigint | null;
  readonly receipt?: string;
  readonly transaction?: { readonly hash: string; readonly signer: string };
}

/**
 * A range read of access-key changes: every change in the blocks from `from` to `through`, the last height the reader
 * read, at most the range's end, a height with no block holding none; or `history: "missing"` where the node holds no
 * block at the range's start (the RPC's `GARBAGE_COLLECTED_BLOCK` or `UNKNOWN_BLOCK` for a height it should hold). The
 * read takes a block's changes in an order of its own, whatever order the reader gives them in.
 */
export type NearKeyChanges =
  | { readonly changes: readonly NearKeyChange[]; readonly through: bigint }
  | { readonly history: "missing" };

/**
 * Bounded, read-only calls against one network's RPC (https://docs.near.org/api/rpc/introduction, read 2026-11-16).
 * Every failure rejects, for example with `ReaderError` from `@integraledger/lcp/evm`: a `ReaderError` reads by its
 * kind (`too-large` as `too-large`, `malformed` as `unparseable`), any other rejection as `transport`.
 */
export interface NearReader {
  readonly network: NearNetwork;
  /**
   * `EXPERIMENTAL_tx_status` with `wait_until` "NONE", for the transaction's hash and its signer's account where the
   * read knows it (the RPC's `sender_account_id`); null: unknown. The RPC refuses a hash named without its signer,
   * so a reader resolves the signer itself, as a seller's reader can from the accounts that relayed its payments (the
   * profile `x402-exact-near-memo`, rule 9).
   */
  txStatus(txHash: string, sender?: string): Promise<NearOutcome | null>;
  /** `block` at finality "final": its header's height. */
  finalHeight(): Promise<bigint>;
  /**
   * `status`'s `sync_info.earliest_block_height`: the lowest height whose block the node holds, from which it serves
   * history; null where the node names none, as nearcore's `StatusSyncInfo` admits (`Option<BlockHeight>`). The read
   * asks it only where the reference states no position, to start the search's listing there.
   */
  earliestHeight(): Promise<bigint | null>;
  /**
   * `query` `view_access_key` at the finality asked, "final" or "optimistic" (the latest head), for the account and the
   * key, written as the RPC writes one: the key's nonce, or null where the account holds no such key, and the
   * `block_height` of the block whose state the answer reads, which the RPC gives in both answers.
   */
  accessKeyNonce(account: string, publicKey: string, finality: NearMark): Promise<{ nonce: bigint | null; blockHeight: bigint }>;
  /**
   * `changes` `all_access_key_changes` for every key of the account, block by block from `from` to `to`, each change
   * as `NearKeyChange` states it: the receipt its cause names, and the transaction that carried it where the reader can
   * name it.
   */
  accountKeyChanges(account: string, from: bigint, to: bigint): Promise<NearKeyChanges>;
  /**
   * `block` by height (`block_id`): its header's `hash`, base58 (nearcore 2.15.1, `core/primitives/src/views.rs`,
   * `BlockHeaderView`); null where the node answers `UNKNOWN_BLOCK` or `GARBAGE_COLLECTED_BLOCK`, for a height at which
   * NEAR produced no block, or whose block the node does not hold.
   */
  blockHash(height: bigint): Promise<string | null>;
}

/**
 * The read keys `reference` returns, JSON-serialisable save the number of `position`, a bigint: the option's payee
 * (`payTo`), the key of the read's two party tests; the network; the delegate action the payer signed, whole, its
 * signature apart: its sender (`payer`), its receiver (`asset`), its key, `nonce` and `maxBlockHeight` as decimal
 * strings, and its one function call, an `ft_transfer` whose arguments are held by their SHA-256 (`argsDigest`, `0x`
 * and lowercase hex) with its `gas` and `deposit` as decimal strings; `h`, the hash its memo carries; and the position
 * at issue the option states, where it states one, from which the search reads. `transaction` is a hint where a settler
 * names one: it shortens the search and proves nothing.
 */
export interface NearRef {
  network: NearNetwork;
  payee: string;
  asset: string;
  payer: string;
  publicKey: string;
  nonce: string;
  maxBlockHeight: string;
  argsDigest: `0x${string}`;
  gas: string;
  deposit: string;
  h: AtrHash;
  transaction?: string;
  /**
   * The position at issue the option the payment answers states, as the seller issued it (read-status rule 4): the
   * height of a block, one NEAR produced, and that block's hash in base58, to which `status` holds the ledger.
   * `reference` takes it from that option alone, and `status` reads from it and from nowhere else; absent where the
   * option states none, which `status` reads with no position.
   */
  readonly position?: AtIssue<bigint>;
}

/** The marks of a NEAR read, lowest first: optimistic (the latest head) and `FINAL`, the final mark. */
export type NearMark = "optimistic" | "final";
const MARKS: readonly NearMark[] = ["optimistic", "final"];

/**
 * The search's position, which a `pending` answer returns and the next call takes as `query.search`. `height` is the
 * block height through which the search read every change of the payer's account's keys, never above the final
 * height, and the next call reads on from the block after it. `read`, where the search stopped inside that next block,
 * is the number of its changes it read, in the order the read takes a block's changes (by key, then by nonce, then by
 * transaction), which the next call passes over, so that a block holding more changes than a node serves reads in one
 * call is read across calls. `consumed` is the change that carried the key's nonce to or past the signed one, its
 * height at or below the final height and the transaction that carried it, which the next call reads again by its
 * hash, since the range it resumes from no longer lists it, so that a search resumed across calls answers as one read
 * whole in one call, a node that no longer gives it ending the read where the call began, `history-gap`; absent where
 * no call read it. `undecoded` holds the transactions the search could not decode, by
 * their hashes, which `decide` writes (the profile `read-status`, rule 19), so that each later call names them again.
 * `issued` is the position at issue the search reads from, once a call held it to the ledger by its block's hash, so
 * that no later call reads that block again, which a node that keeps a recent window of history has dropped by then;
 * one that is not the reference's is another search's.
 */
export interface NearCursor extends CarriesUndecoded {
  readonly height: bigint;
  readonly read?: number;
  readonly consumed?: { readonly height: bigint; readonly transaction: { readonly hash: string; readonly signer: string } };
  readonly issued?: AtIssue<bigint>;
}

/**
 * What `status` takes beside the reference and the reader, as the profile `read-status` states it: positions are block
 * heights, and the search position a `NearCursor`.
 */
export type NearQuery = StatusQuery<NearRef, bigint, NearMark, NearCursor>;

export type Answer = StatusAnswer<bigint, NearMark, NearCursor>;

/**
 * The answer of `status`, as the profile `read-status` gives it, positions being block heights and the search position
 * a `NearCursor`. A `settled` answer states `presented`: `yes` where the delegate action it settled on is, member by
 * member, the one the reference was built from, `no` where a member differs, `unshown` where the read could not read
 * the delegate. Each transfer it names in `moved` is named by the transaction and, as `place`, the id of the receipt
 * the token contract executed for it and the index of its call among the act's actions, `<receipt>:<index>`.
 */
export type NearStatus = Answer;

export interface NearChoice {
  required: PaymentRequired;
  accepted: PaymentRequirements;
  /** The payer's account: a NEAR account id, as nearcore reads a delegate action's sender, or `x402/option-malformed`. */
  payer: string;
  /**
   * The access key, read as nearcore's `PublicKey::from_str` reads it: the key type before the first `:`, `ed25519` or
   * `secp256k1` in ASCII letters of either case, or no key type, which is Ed25519; then the base58 of exactly that
   * type's key size, 32 bytes or 64. Any other text is `x402/option-malformed`.
   */
  publicKey: string;
  /** `view_access_key`'s nonce for the key. */
  accessKeyNonce: bigint;
  /** `block` at finality "final": its height. */
  finalHeight: bigint;
}

export interface NearUnsigned {
  /**
   * What the key signs. `delegateAction` is the borsh of the NEP-366 `DelegateAction`; `hash` is the SHA-256 of the
   * NEP-461 prefix, `NEP461_DELEGATE` as a little-endian u32, followed by those bytes. `nearRequest` reads them.
   */
  request: { kind: "near-delegate"; hash: Uint8Array<ArrayBuffer>; delegateAction: Uint8Array<ArrayBuffer> };
  /**
   * Takes the key type (0 Ed25519, 1 secp256k1) and its 64- or 65-byte signature. An Ed25519 signature whose last byte
   * is 0x20 or more is `x402/signature-malformed`: nearcore reads none, and a valid signature never has one.
   */
  complete(signature: { keyType: 0 | 1; bytes: Uint8Array }): NearPayment | Refusal;
}

const ID = "x402/exact/near" as const;

/**
 * The longest `signedDelegateAction` lcp decodes, in base64 characters: lcp's own resource bound. x402's NEAR scheme
 * sets no size for it; it bounds the text `bound`, `reference` and `nearCarrier` decode before anything is read, and
 * holds a delegate whose one `ft_transfer` carries arguments of `MAX_FT_TRANSFER_ARGS_BYTES`.
 */
export const MAX_SIGNED_DELEGATE_BASE64 = 8192;
/**
 * The longest `ft_transfer` arguments lcp reads in a payment presented to it, in bytes: lcp's own resource bound.
 * NEP-141 sets no size for a memo; the bound holds the arguments lcp's client writes, a NEAR account id, a 128-bit
 * amount and an LCP string, many times over, and bounds the JSON `bound`, `reference`, `nearCarrier` and `nearRequest`
 * parse. `status` and `recover` read the arguments of a transaction on the chain up to the protocol's own bound instead.
 */
export const MAX_FT_TRANSFER_ARGS_BYTES = 4096;
/**
 * The longest arguments a function call on NEAR carries, in bytes: the protocol's `max_arguments_length`, which the
 * runtime checks on every function call, a delegate action's included (nearcore 2.15.1,
 * `core/parameters/res/runtime_configs/parameters.yaml` L333, `runtime/runtime/src/action_validation.rs` L357). The
 * search reads every transaction's arguments up to it, so a valid one always fits.
 */
const NEAR_MAX_ARGUMENTS_LENGTH = 4_194_304;
/** The base64 text of the longest arguments a function call carries. */
const NEAR_MAX_ARGUMENTS_BASE64 = Math.ceil(NEAR_MAX_ARGUMENTS_LENGTH / 3) * 4;
const U128_LIMIT = 1n << 128n;
const U64_LIMIT = 1n << 64n;

const utf8 = new TextEncoder();
/** The arguments' text: strict UTF-8, a leading byte-order mark kept, so arguments that begin with one are not JSON. */
const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * `ft_transfer`'s arguments: `receiver_id`, `amount` and `memo`, in that order, as `JSON.stringify` writes them. A
 * `payTo` that is not a NEAR account id, or an `amount` that is not the canonical decimal string of a positive integer
 * below 2^128, is `near/option-malformed`, as the option filter answers an option carrying it, since the token contract
 * reads `receiver_id` as an `AccountId` and `amount` as a `U128` and refuses anything else; then a value that is not a
 * 32-byte hash is `x402/payload-malformed`.
 */
export function ftTransferArgs(payTo: string, amount: string, h: AtrHash): Uint8Array<ArrayBuffer> | Refusal {
  if (!isNearAccountId(payTo)) return refusal("near/option-malformed");
  if (!isAmount(amount) || decimalBelow(amount, U128_LIMIT) === undefined) return refusal("near/option-malformed");
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  return utf8.encode(JSON.stringify({ receiver_id: payTo, amount, memo: toLcpString(nh) }));
}

/**
 * Reads a base64 `SignedDelegateAction` whose one action is a `FunctionCall` of `ft_transfer` with a JSON object of
 * arguments whose `receiver_id` is a NEAR account id and whose `memo` is an LCP string. The bytes are read in the order
 * nearcore reads them: the sender and the receiver, where one that is not UTF-8, or not a NEAR account id, is
 * `near/sda-malformed`, then the count of actions, where a count other than one is `near/actions`, then the action's
 * variant index, where any index other than `FunctionCall`'s is `near/not-ft-transfer`, the bytes after it unread.
 * Otherwise the bytes must be exactly the borsh encoding of what is read, every string in it UTF-8, the key and the
 * signature each Ed25519 or secp256k1, and an Ed25519 signature's last byte below 0x20, as nearcore reads one, or they
 * are `near/sda-malformed`. The arguments are strict UTF-8 JSON text whose leading byte-order mark is kept as a
 * character, so arguments that begin with one are `near/args-malformed`. So are arguments the token contract refuses:
 * it reads them as near-sdk does, with serde's derived reader over `receiver_id: AccountId`, `amount: U128` and
 * `memo: Option<String>`. Those are arguments whose object names `receiver_id`, `amount` or `memo` more than once, each
 * key read with its escapes decoded, or has a key that decodes to a lone surrogate, or whose `receiver_id` is not a NEAR
 * account id, or whose `amount` is not a string of an optional `+` and one or more ASCII digits below 2^128, leading
 * zeros allowed (Rust's `u128::from_str`). Any other key is ignored, however often it repeats. Then a `memo` that is not
 * a string is `near/memo-missing`, and one that is not an LCP string `near/memo-not-lcp`. The amount is not compared
 * with the option's. A NEAR account id is 2 to 64 characters, each a lowercase ASCII letter, a digit, `-`, `_` or `.`,
 * where a separator (`-`, `_` or `.`) is never first, never last, and never follows another (near-account-id's
 * `AccountId`). borsh reads the bytes from the sender on, the action count and variant included. Without it, a value
 * that is not a string, is too long or is not base64 gets the code it gets with borsh, as those checks need no peer,
 * and any other value is `near/peer-missing`.
 */
export function nearCarrier(signedDelegateAction: string): {
  h: AtrHash;
  payer: string;
  publicKey: string;
  nonce: bigint;
  maxBlockHeight: bigint;
  asset: string;
} | Refusal {
  const c = carrierOf(signedDelegateAction);
  if (isRefusal(c)) return c;
  const { args: _args, gas: _gas, deposit: _deposit, payTo: _payTo, amount: _amount, ...carried } = c;
  return carried;
}

/** `nearCarrier`'s reading, with the signed `ft_transfer` arguments' bytes. */
function carrierOf(signedDelegateAction: string): Carried | Refusal {
  if (typeof signedDelegateAction !== "string") return refusal("near/sda-malformed");
  if (signedDelegateAction.length > MAX_SIGNED_DELEGATE_BASE64) return refusal("near/sda-too-large");
  const bytes = signedDelegateAction === "" ? null : fromBase64(signedDelegateAction);
  if (bytes === null) return refusal("near/sda-malformed");
  if (borsh === undefined) return refusal("near/peer-missing");
  const d = decodeSignedDelegate(borsh, bytes);
  return typeof d === "string" ? delegateRefused(d) : carriedIn(d.delegateAction);
}

/** What a delegate action carries, as `nearCarrier` reads it, with what its `ft_transfer` arguments name. */
interface Carried {
  h: AtrHash;
  payer: string;
  publicKey: string;
  nonce: bigint;
  maxBlockHeight: bigint;
  asset: string;
  args: Uint8Array;
  gas: bigint;
  deposit: bigint;
  /** The arguments' `receiver_id`. */
  payTo: string;
  /** The arguments' `amount`, as the canonical decimal of the value the token contract reads. */
  amount: string;
}

function delegateRefused(d: DelegateRefused): Refusal {
  if (d === "action-count") return refusal("near/actions");
  if (d === "not-function-call") return refusal("near/not-ft-transfer");
  return refusal("near/sda-malformed");
}

/** The delegate action's one function call read as `ft_transfer` and its arguments as `nearCarrier` states. */
function carriedIn(da: FunctionCallDelegate): Carried | Refusal {
  if (da.functionCall.methodName !== "ft_transfer") return refusal("near/not-ft-transfer");
  const args = da.functionCall.args;
  const parsed = argsObject(args);
  if (isRefusal(parsed)) return parsed;
  const memo = memoIn(parsed);
  if (isRefusal(memo)) return memo;
  const amount = parsed["amount"] as string;
  return {
    h: memo,
    payer: da.senderId,
    publicKey: nearKeyText(da.publicKey),
    nonce: da.nonce,
    maxBlockHeight: da.maxBlockHeight,
    asset: da.receiverId,
    args,
    gas: da.functionCall.gas,
    deposit: da.functionCall.deposit,
    payTo: parsed["receiver_id"] as string,
    amount: BigInt(amount.startsWith("+") ? amount.slice(1) : amount).toString(),
  };
}

/**
 * Reads the delegate action a `near-delegate` request carries, its borsh bytes, as `nearCarrier` reads the delegate
 * action of a signed one, with its codes, and gives `hash`, the SHA-256 of the NEP-461 prefix followed by those bytes,
 * which is the request's `hash` when the bytes are its `delegateAction`. It gives every member the bytes hold: the
 * sender (`payer`) and its access key, the token contract (`asset`, the receiver), the one function call's gas and
 * attached deposit in yoctoNEAR, the nonce, `maxBlockHeight`, the last block height at which the action can run, and
 * the `ft_transfer` arguments' `receiver_id` (`payTo`), `amount` and the hash in `memo`. A delegate action holds one
 * action, an `ft_transfer`, or it is refused, so nothing else runs under the signature. A value that is not a
 * `Uint8Array` is `near/sda-malformed`, and bytes longer than those of the longest signed delegate action lcp decodes
 * are `near/sda-too-large`; without borsh, bytes within the bound are `near/peer-missing`.
 */
export async function nearRequest(delegateAction: Uint8Array): Promise<{
  hash: Uint8Array<ArrayBuffer>;
  payer: string;
  publicKey: string;
  asset: string;
  payTo: string;
  amount: string;
  h: AtrHash;
  nonce: bigint;
  maxBlockHeight: bigint;
  gas: bigint;
  deposit: bigint;
} | Refusal> {
  if (!(delegateAction instanceof Uint8Array)) return refusal("near/sda-malformed");
  if (delegateAction.length > (MAX_SIGNED_DELEGATE_BASE64 / 4) * 3) return refusal("near/sda-too-large");
  if (borsh === undefined) return refusal("near/peer-missing");
  const d = decodeDelegateAction(borsh, delegateAction);
  if (typeof d === "string") return delegateRefused(d);
  const c = carriedIn(d);
  if (isRefusal(c)) return c;
  const digest = await hash(delegateMessage(borsh, d));
  const { args: _args, ...read } = c;
  return { hash: bytesOfHexDigits(digest.slice(2))!, ...read };
}

/**
 * `ft_transfer`'s arguments as a JSON object, read only as the token contract reads them: strict UTF-8 JSON text of at
 * most `max` bytes, `MAX_FT_TRANSFER_ARGS_BYTES` unless the read names another, whose value is an object that
 * `tokenReads` takes. Anything else is `near/args-malformed`. Every read of the arguments' content goes through here:
 * `nearCarrier`, and so `bound` and `reference`; and `status` and `recover`, which name the protocol's bound.
 */
function argsObject(args: Uint8Array, max: number = MAX_FT_TRANSFER_ARGS_BYTES): Record<string, unknown> | Refusal {
  if (args.length > max) return refusal("near/args-malformed");
  let text: string;
  try {
    text = strictUtf8.decode(args);
  } catch {
    return refusal("near/args-malformed");
  }
  const parsed = parseJson(text);
  return isObject(parsed) && tokenReads(text, parsed) ? parsed : refusal("near/args-malformed");
}

/** The keys the token contract's `ft_transfer` reads. */
const TRANSFER_KEYS: ReadonlySet<string> = new Set(["receiver_id", "amount", "memo"]);
/** A surrogate code unit that is not half of a pair. */
const LONE_SURROGATE = /\p{Cs}/u;
/** `u128::from_str`'s text: an optional `+`, then one or more ASCII digits. */
const U128_TEXT = /^\+?[0-9]+$/;

/**
 * True for `ft_transfer` arguments the token contract reads. near-sdk reads a JSON method's arguments with
 * `serde_json::from_slice` into a struct serde derives from the method's parameters, here `receiver_id: AccountId`,
 * `amount: U128` and `memo: Option<String>`, and it refuses unknown keys only for a method marked
 * `deny_unknown_arguments`. serde_json reads each key of the object as a string, refusing an escape that decodes to a
 * lone surrogate. The derived reader refuses a key it names that appears twice, and skips any other key each time it
 * appears. `AccountId` is a NEAR account id; `U128` is a string that Rust's `u128::from_str` reads: an optional `+`,
 * then one or more ASCII digits, leading zeros allowed, at most 2^128 - 1. The memo is read after, by `memoIn`.
 */
function tokenReads(text: string, parsed: Record<string, unknown>): boolean {
  const keys = jsonObjectKeys(text);
  if (keys === undefined) return false;
  const named = new Set<string>();
  for (const key of keys) {
    if (LONE_SURROGATE.test(key)) return false;
    if (!TRANSFER_KEYS.has(key)) continue;
    if (named.has(key)) return false;
    named.add(key);
  }
  if (!isNearAccountId(parsed["receiver_id"])) return false;
  const amount = parsed["amount"];
  if (typeof amount !== "string" || !U128_TEXT.test(amount)) return false;
  return BigInt(amount.startsWith("+") ? amount.slice(1) : amount) < U128_LIMIT;
}

/** The hash in the `memo` of a JSON object of `ft_transfer` arguments. */
function memoIn(parsed: Record<string, unknown>): AtrHash | Refusal {
  const memo = parsed["memo"];
  if (typeof memo !== "string") return refusal("near/memo-missing");
  return fromLcpString(memo) ?? refusal("near/memo-not-lcp");
}

// ── Settlement.

/**
 * Answers `status` as the profile `read-status` gives it, from what the read observed. The read starts from the
 * position at issue the reference states (`ref.position`), which `reference` takes from the option the payment answers,
 * as the seller issued it, and from nowhere else: the query gives none, and an `after` a caller writes into it is not
 * read (read-status rule 4). The read holds the single-use value, the payer's access key's nonce, read at `final` and
 * at the latest head; and reads:
 * - the search for H: the changes of every access key of the payer's account, each read through the transaction that
 *   carried it, from the search position an earlier answer returned where the caller gives one at or past the position
 *   at issue, and otherwise from the block after the position at issue (where the reference states none, the earliest
 *   block the node holds, as its status states it, `NearReader.earliestHeight`, a listing of every block since, its
 *   cost a read of each), up to the latest head the reader serves, a block's changes taken by key, then by nonce, then
 *   by transaction, whatever order the reader gives them in;
 * - among them, the access-key search's find: where the nonce is read at or past the signed one, the first change of
 *   the reference's key that carried it to or past the signed one, at or below the block it was read so at, and the
 *   transaction that carried it. Where an earlier answer's position carries that change, its transaction is read again
 *   by its hash, before the search, since the range resumed from no longer lists it; one the node no longer gives ends
 *   the read where the call began, `history-gap`, the search not made, the search position given still carrying it;
 * - the transaction the reference names as a hint, read before the search with no signer named, which the reader
 *   resolves; it proves nothing and stops no search.
 * The act a transaction holds is its delegate action, where it holds one, and otherwise the transaction itself: its
 * signer is the delegate's sender or the transaction's signer, its key and nonce theirs, and its calls the delegate's
 * actions or the transaction's own, all run by the one receipt the act's receiver executes. It carries H where one of
 * its calls is a NEP-141 `ft_transfer` or `ft_transfer_call`, this pairing's kind, or else a NEP-245 `mt_transfer` or
 * `mt_transfer_call`, another kind, whose memo is H's LCP string, read as the token contract reads the arguments,
 * whatever else the act holds. Its signer is compared with the reference's payer and the option's payee; the account it
 * names is the `receiver_id` of one of its transfers of its kind, the payee's where one is; it consumed the single-use
 * value where it carried the key's nonce to or past the signed one; it succeeded where it ran, a delegate where the
 * payer's account ran it, and the receipt its receiver executed for its calls succeeded, and failed where either
 * failed; and one whose receipt, or whose `ft_transfer_call`'s chain, has not run is kept below the final mark. Its
 * mark is `final` where the RPC's `final_execution_status` is `FINAL` and its change is at or below the final height,
 * `optimistic` otherwise. What it moved is each NEP-141 transfer of its calls the token contract ran: the token, the
 * amount and the `receiver_id`, named by the transaction and, as `place`, the id of the receipt that ran it and the
 * call's index among the act's actions, `<receipt>:<index>`. An `ft_transfer` moved the amount its arguments name; an
 * `ft_transfer_call` the amount its chain resolved with, which NEP-141's `ft_resolve_transfer` returns as what the
 * sender spent once it refunded what the receiver did not use, `partial`: read from the receipt's result where the call
 * is its receipt's last action, and otherwise from the result of the callback its own chain made, found through the
 * receipts the token's receipt made and the data the call's `ft_on_transfer` sends it (`NearReceipt`); where that
 * resolution failed, which refunds nothing, the amount its arguments name. An act whose chain resolved with a value that
 * is no such amount, or whose chain the receipts the reader gives do not hold, is named as one the search could not
 * decode. A transaction it is given as another act under the same H is matched by its
 * hash, or, given by its reference, by the act's signer, key and nonce; its arguments are read up to the protocol's own
 * bound on a function call's, 4,194,304 bytes. A change is named by the transaction the reader names for it, which,
 * where the change's cause is a receipt the reader names, must list that receipt among its outcome's receipts, or a
 * node that does not show it holds what the read asked ends the search, `history-gap`; or, where the reader names none,
 * by a transaction the read read whose outcome lists that receipt. A change it cannot name this way holds the search
 * at that change, `history-gap`, and the search reads on past it; a transaction whose
 * arguments are not base64 is named as one the search could not decode, and the search reads on past it (one the
 * caller gave is named `given`); a find above the final mark other than the access-key search's holds the search at
 * its change. A read of the search's that rejects, that answers out of the reader's form, whose range the node holds no
 * history for, or that asks a transaction the node does not know (`history-gap`), ends the search at the change it
 * read for, or where the search began for its range, from which the next call reads it again, and what was read
 * stands; a search position given above the latest head the node serves, which shows the node behind what an earlier
 * read read, ends it where it began, `history-gap`, the search reading nothing; where the position the answer gives is
 * where the search began, the answer is `unreadable` by the reason of the lower of that read and a change the reader
 * cannot name, unless what was read decides it: the act found, `settled` or `pending`, `below-mark`. A position at
 * issue above the final height the node serves is a range it has not reached: no read of the search is made, the change
 * a search position carries among them, and the answer is `pending`, `search-incomplete`, with range left, with the
 * search position given where one was, an act the hint names standing. Any other is held to the ledger by its block's
 * hash (`NearReader.blockHash`), once a search, whose position carries it held: a block the node serves under another
 * hash proves nothing from the position, and the answer is `unreadable`, `position-mismatch`, unless the act is found
 * (read-status rule 19); one the node does not hold is `unreadable`, `history-gap`, and a read of it that fails
 * `unreadable` by its reason, unless the act is found. Where the reference states no position, an absence the read
 * would state is `pending`, `absence-unproven`, and a node that names no earliest block, or answers
 * that it does not hold the one it names, shows no history from it, the listing not read. Every other `pending` answer
 * gives a search position (`NearCursor`), save where the search read no block: the place the search read to, the
 * latest head where it read to it, never past a change that held it and never above the final height, inside a block by
 * the count of its changes read, carrying the access-key search's find where it read it at or below the final height,
 * and the transactions it could not decode; it has range left only where the search did not read to the latest head.
 * The value is read at the final mark and at the latest head: consumed where the nonce is at or past the signed one;
 * lapsed where it is below the signed one at a block past `max_block_height`; a key that is absent at either read
 * leaves the value unread, since the value may have been taken before the key went: where it finds no act, such a read
 * with a position at issue answers `pending`, `search-incomplete`, never `not-found`, with no range left once its
 * search is read to the latest head, and with no position an absence it would state is `absence-unproven`. No run has
 * yet shown the search across the account's keys whole, so a search read to the latest head proves no absence, and
 * every `failed`, `before-position` among them, answers `pending`, `absence-unproven`; a `failed` answer would state as
 * `through` the latest head the node serves.
 * A `settled` answer states `presented`: `yes` where the delegate is, member by member, the one the reference holds,
 * `no` otherwise. A read before the search that rejects is unreadable by its reason, `transport`, or a `ReaderError`'s
 * `too-large` or `unparseable`; one that answers outside the reader's documented form, `unparseable`; and so is a read
 * of the search's that ends it where it began, as above, a change outside the range asked among its answers out of
 * form, and a range the node holds no history for `history-gap`. A reader for another network than the reference's,
 * `chain-mismatch`; a reference, reader or query that is not one, a search position that is not a `NearCursor` and one
 * that carries another position at issue than the reference's, and a reference whose position is not a block height
 * below 2^64 as a bigint and a block hash in base58 among them, `unparseable`, with nothing read.
 */
export async function nearStatus(ref: NearRef, reader: NearReader, query: NearQuery): Promise<NearStatus> {
  // The read's start is the reference's position at issue, and the query `decide` takes holds it as its `after`, never
  // an `after` the caller wrote into its query (read-status rule 4).
  const issued = startOf(isObject(ref) ? ref["position"] : undefined);
  if (issued === null) return NOT_READ;
  const asked = fromReference(query, issued);
  if (!isQuery(asked, MARKS) || (asked.search !== undefined && !(isCursor(asked.search) && issuedIs(asked.search, ref)))) return NOT_READ;
  const r = refOf(ref);
  if (r === null || !isObject(reader) || typeof reader.network !== "string") return NOT_READ;
  if (reader.network !== r.network) return { state: "unreadable", reason: "chain-mismatch", foreign: [] };
  let read: Facts<bigint, NearMark, NearCursor>;
  try {
    read = await readNear(r, reader, asked, ref.position);
  } catch (e) {
    return { state: "unreadable", reason: rejected(e), foreign: [] };
  }
  return decide(read, asked, LEDGER);
}

/**
 * The read's start: the number of the position at issue a reference states, or undefined where it states none; null
 * where `position` is present and is not one, a block height below 2^64 as a bigint and a block hash in base58, the
 * spelling the option's `legalContextPosition` holds on NEAR.
 */
function startOf(position: unknown): bigint | undefined | null {
  if (position === undefined) return undefined;
  return isAtIssue(position, "near") ? position.number : null;
}

const LEDGER = ledgerOf<bigint, NearMark>(NEAR[ID].coverage, MARKS, bigintOrder);
const NOT_READ: NearStatus = Object.freeze({ state: "unreadable", reason: "unparseable", foreign: [] });

/** A reference read: its members in the forms the read compares. */
interface Read {
  network: NearNetwork;
  payee: string;
  payer: string;
  asset: string;
  key: string;
  signed: bigint;
  maxBlockHeight: bigint;
  h: AtrHash;
  argsDigest: string;
  gas: bigint;
  deposit: bigint;
  hint?: string;
}

/** The reference as the read compares it, or null where a member is not in its form. */
function refOf(ref: unknown): Read | null {
  if (!isObject(ref)) return null;
  const nonce = u64Of(ref["nonce"]);
  const maxBlockHeight = u64Of(ref["maxBlockHeight"]);
  const gas = u64Of(ref["gas"]);
  const deposit = typeof ref["deposit"] === "string" ? decimalBelow(ref["deposit"], U128_LIMIT) : undefined;
  const h = normalHash(ref["h"] as string);
  const digest = normalHash(ref["argsDigest"] as string);
  const network = ref["network"];
  const hint = ref["transaction"];
  if (
    (network !== "near:mainnet" && network !== "near:testnet") ||
    nonce === null ||
    maxBlockHeight === null ||
    gas === null ||
    deposit === undefined ||
    h === null ||
    digest === null ||
    !isNearAccountId(ref["payee"]) ||
    !isNearAccountId(ref["asset"]) ||
    !isNearAccountId(ref["payer"]) ||
    !isPublicKey(ref["publicKey"]) ||
    (hint !== undefined && (typeof hint !== "string" || hint === ""))
  ) {
    return null;
  }
  return {
    network,
    payee: ref["payee"],
    payer: ref["payer"],
    asset: ref["asset"],
    key: ref["publicKey"] as string,
    signed: nonce,
    maxBlockHeight,
    h,
    argsDigest: digest,
    gas,
    deposit: BigInt(deposit),
    ...(hint === undefined ? {} : { hint }),
  };
}

/** An answer out of the reader's documented form. */
class Malformed extends Error {}

function malformed(): never {
  throw new Malformed();
}

/** A rejected read: an answer out of form `unparseable`, a `ReaderError` by its kind, anything else `transport`. */
function rejected(e: unknown): UnreadableReason {
  if (e instanceof Malformed) return "unparseable";
  if (e instanceof HistoryMissing) return "history-gap";
  const kind = isObject(e) && e["name"] === "ReaderError" ? e["kind"] : undefined;
  return kind === "too-large" ? "too-large" : kind === "malformed" ? "unparseable" : "transport";
}

/** A range read the node holds no history for. */
class HistoryMissing extends Error {}

/** The key's nonce and the height it was read at. */
async function keyAt(reader: NearReader, r: Read, finality: NearMark): Promise<{ nonce: bigint | null; blockHeight: bigint }> {
  const k: unknown = await reader.accessKeyNonce(r.payer, r.key, finality);
  if (!isObject(k) || !isHeight(k["blockHeight"])) malformed();
  const nonce = k["nonce"];
  if (nonce !== null && !isHeight(nonce)) malformed();
  return { nonce, blockHeight: k["blockHeight"] };
}

/**
 * The changes a range read found, in the order the read takes them (`changeOrder`), and how far it read; a change
 * outside the range is out of form.
 */
function changesOf(c: unknown, from: bigint, to: bigint): { changes: NearKeyChange[]; through: bigint } {
  if (isObject(c) && c["history"] === "missing") throw new HistoryMissing();
  if (!isObject(c) || !Array.isArray(c["changes"]) || !isHeight(c["through"])) malformed();
  const through = c["through"];
  if (through < from - 1n || through > to) malformed();
  const changes = (c["changes"] as unknown[]).map((x) => {
    if (!isObject(x) || !isHeight(x["height"]) || typeof x["publicKey"] !== "string") malformed();
    if (x["height"] < from || x["height"] > through) malformed();
    if (x["nonce"] !== null && !isHeight(x["nonce"])) malformed();
    const t = x["transaction"];
    if (t !== undefined && !(isObject(t) && typeof t["hash"] === "string" && t["hash"] !== "" && isNearAccountId(t["signer"]))) {
      malformed();
    }
    const receipt = x["receipt"];
    if (receipt !== undefined && !(typeof receipt === "string" && receipt !== "")) malformed();
    return x as unknown as NearKeyChange;
  });
  return { changes: changes.sort(changeOrder), through };
}

/**
 * The order the read takes changes in: by height, and within a block by key, then by nonce, a deletion first, then by
 * the transaction's hash and signer, so that a count of a block's changes names the same changes on every read of it,
 * whatever order a reader gives them in.
 */
function changeOrder(a: NearKeyChange, b: NearKeyChange): number {
  return (
    bigintOrder(a.height, b.height) ||
    textOrder(a.publicKey, b.publicKey) ||
    (a.nonce === null ? (b.nonce === null ? 0 : -1) : b.nonce === null ? 1 : bigintOrder(a.nonce, b.nonce)) ||
    textOrder(a.transaction?.hash ?? "", b.transaction?.hash ?? "") ||
    textOrder(a.transaction?.signer ?? "", b.transaction?.signer ?? "")
  );
}

function textOrder(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** A place in the search: before the change at index `read`, in `changeOrder`, of the block after `height`. */
interface Place {
  readonly height: bigint;
  readonly read: number;
}

function placeOrder(a: Place, b: Place): number {
  return bigintOrder(a.height, b.height) || a.read - b.read;
}

/** A search position of the form `NearCursor` states. */
function isCursor(c: unknown): c is NearCursor {
  if (!isObject(c) || !isHeight(c["height"])) return false;
  const u = c["undecoded"];
  if (u !== undefined && !(Array.isArray(u) && u.every((t) => typeof t === "string" && t !== ""))) return false;
  const n = c["read"];
  if (n !== undefined && !(typeof n === "number" && Number.isSafeInteger(n) && n > 0)) return false;
  const k = c["consumed"];
  if (k === undefined) return true;
  if (!isObject(k) || !isHeight(k["height"])) return false;
  const t = k["transaction"];
  return isObject(t) && typeof t["hash"] === "string" && t["hash"] !== "" && isNearAccountId(t["signer"]);
}

/**
 * What the read observed, and for each transaction read whether its delegate is the one presented; with `ended`, the
 * reason of a read that ended the search at the position the call began from, where one did. `position` is the position
 * at issue the reference states, undefined where it states none.
 */
async function readNear(
  r: Read,
  reader: NearReader,
  query: NearQuery,
  position: AtIssue<bigint> | undefined,
): Promise<Facts<bigint, NearMark, NearCursor>> {
  const issued = position?.number;
  const final = await reader.finalHeight();
  if (!isHeight(final)) malformed();
  const atFinal = await keyAt(reader, r, "final");
  const atLatest = await keyAt(reader, r, "optimistic");
  const latest = [final, atFinal.blockHeight, atLatest.blockHeight].reduce((a, b) => (b > a ? b : a));
  // With no position at issue the search is a listing from the earliest block the node holds, as its status states it
  // (read-status rule 18): NEAR has no block at height 0, so a listing from there reads nothing on any node. A node that
  // names none shows no history to list from.
  let earliest: bigint | null | undefined;
  if (issued === undefined) {
    const e: unknown = await reader.earliestHeight();
    if (e !== null && !isHeight(e)) malformed();
    earliest = e;
  }
  const from = issued === undefined ? (earliest ?? 0n) : issued + 1n;
  // A position at issue above the final height the node serves is a range the node has not reached: the read makes no
  // read of the search, the change a search position carries among them, and answers with the search position given
  // (read-status rules 18 and 19); the hint, a lookup before the search, is still read, and an act it finds stands.
  const aboveHead = issued !== undefined && issued > final;
  const givenTx = new Set((query.others ?? []).flatMap((o) => ("transaction" in o && typeof o.transaction === "string" ? [o.transaction] : [])));
  const givenRefs = (query.others ?? []).flatMap((o: OtherAct<NearRef>) => {
    const g = "ref" in o ? refOf(o.ref) : null;
    return g === null ? [] : [g];
  });

  const seen = new Map<string, Seen<bigint, NearMark>>();
  const undecoded: Undecoded[] = [];
  const read = new Set<string>();

  // The value is read consumed where the key's nonce is at or past the signed one at the final mark or at the latest
  // head; the change that carried it, the access-key search's find, is then at or below the block it was read so at.
  const consumedAt =
    atFinal.nonce !== null && atFinal.nonce >= r.signed
      ? atFinal.blockHeight
      : atLatest.nonce !== null && atLatest.nonce >= r.signed
        ? atLatest.blockHeight
        : undefined;
  // The search starts at the position resumed, or before the block after the position at issue.
  const given = query.search;
  const start: Place = given !== undefined && given.height >= from - 1n ? { height: given.height, read: given.read ?? 0 } : { height: from - 1n, read: 0 };
  // The change that consumed the value: whether it is known, carried or met, and its transaction; what the position
  // carries; and that transaction as read.
  let consumerKnown = false;
  let consumingTx: string | undefined;
  let carry = given?.consumed;
  let consumerSeen: Seen<bigint, NearMark> | undefined;

  // Each transaction's outcome as the read read it, by its hash: the hint's, read before the search, and every one read
  // after, so that a change whose cause is a receipt is named by a transaction whose outcome lists that receipt, and no
  // transaction is read twice.
  const outcomes = new Map<string, NearOutcome>();
  // A transaction the node does not know, `unknown`, is no item the search could not decode: it decides by what the
  // node answers, and the next read asks it again. A transaction named for a change whose cause is a receipt must list
  // that receipt among its outcome's receipts: one that does not, as a node that has not yet executed the receipt
  // answers, does not show the node holds what the read asked, `history-gap` (read-status rule 19).
  const readTx = async (
    tx: { hash: string; signer: string },
    height: bigint,
    receipt?: string,
  ): Promise<Seen<bigint, NearMark> | undefined | "undecodable" | "unknown"> => {
    let o: unknown = outcomes.get(tx.hash);
    if (o === undefined) {
      o = await reader.txStatus(tx.hash, tx.signer);
      // An answer out of the reader's form is read as a rejection of the read is.
      if (o !== null && !isOutcome(o)) malformed();
      if (o === null) return "unknown";
      outcomes.set(tx.hash, o as NearOutcome);
    }
    const outcome = o as NearOutcome;
    if (receipt !== undefined && !outcome.receipts.some((x) => x.id === receipt)) throw new HistoryMissing();
    return classify(outcome, tx.hash, height);
  };

  const classify = async (
    o: NearOutcome,
    tx: string,
    position: bigint | undefined,
  ): Promise<Seen<bigint, NearMark> | undefined | "undecodable"> => {
    const isConsumer = tx === consumingTx;
    const act = actOf(o);
    if (act === null) {
      if (!isConsumer) return undefined;
      return {
        transaction: tx,
        ...(position === undefined ? {} : { position }),
        mark: markOf(o.status === "FINAL", position, final),
        result: o.receipts.some((x) => x.outcome === "failure") ? "failed" : "succeeded",
        consumed: true,
        carries: false,
        party: "payer",
        kind: "other",
        account: "none",
        presented: "no",
      };
    }
    const calls: { index: number; call: NearFunctionCall; args: Record<string, unknown> | null; bytes: Uint8Array }[] = [];
    for (const [index, a] of act.calls.entries()) {
      if (a === null) continue;
      const bytes = fromBase64(a.argsBase64);
      if (bytes === null) return "undecodable";
      const args = argsObject(bytes, NEAR_MAX_ARGUMENTS_LENGTH);
      calls.push({ index, call: a, args: isRefusal(args) ? null : args, bytes });
    }
    // The call carrying H: a NEP-141 transfer's, this pairing's kind, before a NEP-245 transfer's, another kind.
    const carriesH = (c: (typeof calls)[number]): boolean => {
      if (c.args === null) return false;
      const m = memoIn(c.args);
      return !isRefusal(m) && hashEquals(m, r.h);
    };
    const carrying = calls.find((c) => NEP141.has(c.call.methodName) && carriesH(c)) ?? calls.find((c) => NEP245.has(c.call.methodName) && carriesH(c));
    const ran = act.delegated ? act.own?.outcome === "success" : true;
    const sameKey = act.signer === r.payer && act.key === r.key && act.nonce >= r.signed;
    const consumed = isConsumer || (consumingTx === undefined && ran && sameKey);
    if (carrying === undefined && !consumed) return undefined;
    const kind = (carrying === undefined ? calls.some((c) => NEP141.has(c.call.methodName)) : NEP141.has(carrying.call.methodName)) ? "same" : "other";
    // The transfers of the act's kind, each to the `receiver_id` its arguments name.
    const transfers = calls.filter((c) => c.args !== null && (kind === "same" ? NEP141 : NEP245).has(c.call.methodName));
    const token = act.token;
    let notRun = act.delegated && !ran ? act.own === undefined || act.own.outcome === "pending" : token === undefined || token.outcome === "pending";
    const succeeded = ran && token?.outcome === "success";
    // What each NEP-141 transfer delivered: an `ft_transfer` the amount its arguments name; an `ft_transfer_call` the
    // amount NEP-141 has its call chain resolve with, what the sender spent once `ft_resolve_transfer` refunded what the
    // receiver did not use.
    const delivered = new Map<number, string>();
    if (succeeded && kind === "same") {
      for (const t of transfers) {
        if (t.call.methodName === "ft_transfer") {
          delivered.set(t.index, amountOf(t.args!["amount"]));
          continue;
        }
        // A receipt's result is its last action's: an `ft_transfer_call` that is its receipt's last action resolved with
        // that result; an earlier one, with the result of the callback its own chain made (`resolvedOf`).
        const result =
          t.index === act.calls.length - 1
            ? resultOf(token!, o.receipts)
            : resolvedOf(token!, o.receipts, act, t.index, t.args!["receiver_id"] as string, amountOf(t.args!["amount"]));
        if (result === null) return "undecodable";
        if (result === "pending") notRun = true;
        // A chain whose resolution failed refunded nothing: the call delivered the amount its arguments name.
        else if (result === "failed") delivered.set(t.index, amountOf(t.args!["amount"]));
        else {
          const spent = spentOf(result);
          if (spent === null) return "undecodable";
          delivered.set(t.index, spent);
        }
      }
    }
    const at = position ?? (act.delegated ? act.own?.height : token?.height);
    const moved: Moved[] =
      succeeded && kind === "same" && !notRun
        ? transfers.map((t) => ({
            asset: act.receiver,
            amount: delivered.get(t.index)!,
            to: t.args!["receiver_id"] as string,
            ...(t.call.methodName === "ft_transfer_call" ? { partial: true as const } : {}),
            transaction: tx,
            place: `${token!.id}:${t.index}`,
          }))
        : [];
    const receivers = transfers.map((t) => t.args!["receiver_id"]);
    const given = givenTx.has(tx) || givenRefs.some((g) => g.payer === act.signer && g.key === act.key && g.signed === act.nonce);
    const seen: Omit<Seen<bigint, NearMark>, "presented"> = {
      transaction: tx,
      ...(at === undefined ? {} : { position: at }),
      mark: notRun ? "optimistic" : markOf(o.status === "FINAL", at, final),
      // An act whose token receipt, or whose call's chain, has not run is kept below the final mark: its facts would
      // answer `failed`.
      result: succeeded ? "succeeded" : "failed",
      consumed,
      carries: carrying !== undefined,
      party: act.signer === r.payee ? "payee" : act.signer === r.payer ? "payer" : "other",
      kind,
      account: receivers.includes(r.payee) ? "payee" : receivers.length > 0 ? "other" : "none",
      ...(given ? { given: true } : {}),
      ...(moved.length === 0 ? {} : { moved }),
      signer: act.signer,
      authority: act.key,
    };
    const one = calls.length === 1 && act.calls.length === 1 ? calls[0]! : undefined;
    const d = o.delegate;
    const isPresented =
      d !== null &&
      one !== undefined &&
      one.call.methodName === "ft_transfer" &&
      d.senderId === r.payer &&
      d.receiverId === r.asset &&
      d.publicKey === r.key &&
      d.nonce === r.signed &&
      d.maxBlockHeight === r.maxBlockHeight &&
      one.call.gas === r.gas &&
      one.call.deposit === r.deposit &&
      hashEquals(await hash(one.bytes), r.argsDigest);
    return { ...seen, presented: isPresented ? "yes" : "no" };
  };

  // The read that ended the search, where one did, and the place it ended it at.
  let ended: { reason: UnreadableReason; at: Place } | undefined;
  // The position at issue, held to the ledger by its block's hash before the search rests on it (`heldToLedger`), save
  // where it is above the final height the node serves, which no read of the search reaches. Where it is not held the
  // search is made all the same, since an act it finds stands, and the answer states no absence.
  const atIssue: IssueHeld = aboveHead ? {} : await heldToLedger(position, r.network, given, (n) => reader.blockHash(n), rejected);
  // The change that consumed the value, which an earlier call read and the position carries, read again by its
  // transaction: a read before the search, whose failure is unreadable by its reason. One the node no longer gives, as a
  // node that has dropped it from its history answers, shows the node does not hold what the read asks: it ends the read
  // at the position the call began from, `history-gap`, and the search is not made, whatever the range would read, the
  // search position given still carrying the change, since the next call would make that read again and end where this
  // one did (read-status rule 19). So a fault no call passes is `unreadable` at the call that begins at it, never
  // `pending` at a position that moves on past it for ever.
  if (!aboveHead && carry !== undefined && consumedAt !== undefined) {
    consumerKnown = true;
    consumingTx = carry.transaction.hash;
    read.add(consumingTx);
    const s = await readTx(carry.transaction, carry.height);
    if (typeof s === "object") consumerSeen = s;
    else if (s === "unknown") ended = { reason: "history-gap", at: start };
  }

  // The hint, read before the search and kept: it proves nothing and stops nothing, a read of it that fails included,
  // and a change whose cause is a receipt its outcome lists is named by it. The read names no signer: the RPC takes the
  // hash with its signer's account, which the reader resolves (`NearReader.txStatus`).
  if (r.hint !== undefined && !outcomes.has(r.hint)) {
    try {
      const o: unknown = await reader.txStatus(r.hint);
      if (o !== null && isOutcome(o)) outcomes.set(r.hint, o);
    } catch {
      // A hint the reader cannot read is no read of the search.
    }
  }
  // The transaction that carried a change: the one the reader names, or, for a change whose cause is a receipt, a
  // transaction the read read whose outcome lists that receipt.
  const nameOf = (change: NearKeyChange): { hash: string; signer: string } | undefined => {
    if (change.transaction !== undefined) return change.transaction;
    if (change.receipt === undefined) return undefined;
    for (const [hash, o] of outcomes) {
      if (o.transaction !== null && o.receipts.some((x) => x.id === change.receipt)) return { hash, signer: o.transaction.signerId };
    }
    return undefined;
  };

  // The lowest place a find above the final mark held the search at, where one did: a lag, which clears.
  let held: Place | undefined;
  const hold = (p: Place): void => {
    if (held === undefined || placeOrder(p, held) < 0) held = p;
  };
  // The lowest place of a change whose transaction the read cannot name, where the search met one. The RPC names a
  // change's cause: a transaction (`transaction_processing`, its hash) where the key's nonce moved as that transaction
  // was taken in, and otherwise a receipt (`receipt_processing`, its hash), as a delegate action's nonce, a key added
  // and an account an implicit transfer created are, or none. It reads a receipt back to the transaction that made it
  // with `EXPERIMENTAL_receipt_to_tx` only on a node that keeps or can rebuild that mapping (nearcore 2.12.0 and later,
  // tracking every shard). A change the reader names no transaction for, and whose receipt no transaction the read read
  // lists, does not show the node holds the history the act would be in, and no later read of it shows it otherwise: it
  // holds the search at that change, `history-gap`, and the search reads on past it, so that an act found after it
  // answers as found (read-status rule 19).
  let unnamed: Place | undefined;
  const visit = async (change: NearKeyChange, here: Place): Promise<void> => {
    const tx = nameOf(change);
    if (tx === undefined) {
      if (unnamed === undefined || placeOrder(here, unnamed) < 0) unnamed = here;
      return;
    }
    if (read.has(tx.hash)) return;
    read.add(tx.hash);
    const s = await readTx(tx, change.height, change.receipt);
    // A transaction the node does not know ends the search at its change, as a rejected read does, so that the next
    // call reads it again: a node that lags never loses it (rule 19).
    if (s === "unknown") {
      read.delete(tx.hash);
      throw new HistoryMissing();
    }
    if (s === "undecodable") {
      // A transaction whose arguments are not base64 is named, and the search reads on past it (rule 19).
      undecoded.push({ transaction: tx.hash });
      return;
    }
    if (s === undefined) return;
    if (tx.hash === consumingTx) {
      // The position carries the change that consumed the value where its block is final, and the next call reads it
      // again by its transaction; above the final height the position stays below it.
      consumerSeen = s;
      if (change.height <= final) carry = { height: change.height, transaction: tx };
      return;
    }
    seen.set(tx.hash, s);
    // A find above the final mark keeps the search position below it, so that the next call reads it again.
    if (s.mark !== "final") hold(here);
  };

  // The search for H: every change of every access key of the payer's account, to the latest head, from the place it
  // starts at; among them the access-key search's, the first change of the reference's key that carried its nonce to or
  // past the signed one where the value reads consumed. Whatever ends a read of it, a rejection, an answer out of the
  // reader's form or a range the node holds no history for, ends the search at the change that read was for, from which
  // the next call reads it again; what was read stands.
  let reached = start;
  // With no position at issue the search is a listing from the earliest block the node holds. A node that names none,
  // or that answers the listing's first read as history it does not hold, as one that has since dropped that block
  // does, shows no history the act would be in, which with no position is no fault of the search: the listing is not
  // read in this call, and `decide` answers an absence it would state `pending`, `absence-unproven` (read-status rule
  // 18).
  let unserved = earliest === null;
  // A search position given past the latest head the node serves shows the node behind what an earlier read read: it
  // does not hold the blocks the read asks from. The search reads nothing and ends where the call began, `history-gap`,
  // so that `decide` answers `unreadable` unless what was read decides, and the next call, through a node that has
  // reached it, reads on (read-status rule 19).
  if (!aboveHead && ended === undefined && start.height > latest) ended = { reason: "history-gap", at: start };
  if (!aboveHead && !unserved && ended === undefined && start.height < latest) {
    const searchFrom = start.height + 1n;
    let ac: { changes: NearKeyChange[]; through: bigint } | undefined;
    try {
      ac = changesOf(await reader.accountKeyChanges(r.payer, searchFrom, latest), searchFrom, latest);
    } catch (e) {
      if (e instanceof HistoryMissing && issued === undefined) unserved = true;
      else ended = { reason: rejected(e), at: start };
    }
    if (ac !== undefined && ac.through >= searchFrom) reached = { height: ac.through, read: 0 };
    let block: bigint | undefined;
    let index = 0;
    for (const change of ac?.changes ?? []) {
      index = change.height === block ? index + 1 : 0;
      block = change.height;
      const here: Place = { height: change.height - 1n, read: index };
      // A change an earlier call read, in the block it stopped inside.
      if (placeOrder(here, start) < 0) continue;
      if (change.nonce === null) continue;
      if (!consumerKnown && consumedAt !== undefined && change.publicKey === r.key && change.nonce >= r.signed && change.height <= consumedAt) {
        consumerKnown = true;
        consumingTx = nameOf(change)?.hash;
      }
      try {
        await visit(change, here);
      } catch (e) {
        ended = { reason: rejected(e), at: here };
        break;
      }
    }
  }

  // The hint, where the search did not read it: classified as read before the search.
  const hinted = r.hint === undefined || read.has(r.hint) ? undefined : outcomes.get(r.hint);
  if (hinted !== undefined) {
    const s = await classify(hinted, r.hint!, undefined);
    if (typeof s === "object") seen.set(r.hint!, s);
  }

  // The value at the final mark and at the latest head. A key absent at either read leaves the value unread.
  let value: Facts<bigint, NearMark, NearCursor>["value"];
  if (atFinal.nonce !== null && atLatest.nonce !== null) {
    const head = { consumed: atLatest.nonce >= r.signed };
    if (atFinal.nonce >= r.signed) value = { consumed: true, lapsed: false, mark: "final", head };
    else if (head.consumed) value = { consumed: false, lapsed: false, mark: "final", head };
    else if (atFinal.blockHeight > r.maxBlockHeight) value = { consumed: false, lapsed: true, mark: "final", head };
    else if (atLatest.blockHeight > r.maxBlockHeight) value = { consumed: false, lapsed: true, mark: "optimistic", head };
    else value = { consumed: false, lapsed: false, mark: "final", head };
  }
  // The head the read reached, the latest the node serves, to which the search reads: a `failed` answer states it as
  // `through`; with no position at issue the read reports none (read-status rule 18).
  const reachedHead = { through: latest, ...(atIssue.start === undefined ? {} : { start: atIssue.start }) };
  // Above the final height: no search, and the search position given handed back as given.
  if (aboveHead) {
    return {
      seen: [...seen.values()],
      ...(value === undefined ? {} : { value }),
      search: { whole: false, ...(given === undefined ? {} : { at: given }) },
      history: true,
      through: latest,
      start: "above-head",
    };
  }
  // The position: where a read ended the search, or as far as the range read reached, the latest head where it read
  // to it; never past a change that held the search; and never above the final height, so that the next call reads
  // again every block that may still change. Every position carries the change that consumed the value, where one was
  // read at or below the final height.
  const capped = (p: Place): Place => (p.height < final ? p : { height: final, read: 0 });
  const furthest = ended?.at ?? reached;
  const lowest = [held, unnamed].reduce<Place>((a, p) => (p !== undefined && placeOrder(p, a) < 0 ? p : a), furthest);
  const at = capped(lowest);
  const cursorOf = (p: Place): NearCursor => ({
    height: p.height,
    ...(p.read === 0 ? {} : { read: p.read }),
    ...(carry === undefined ? {} : { consumed: carry }),
    ...(atIssue.issued === undefined ? {} : { issued: atIssue.issued }),
  });
  // A read that ended the search, or a change whose transaction the reader cannot name, where the position it answers
  // is the one it began from moved it nowhere: the next call would make the reads this one made, so `decide` answers
  // `unreadable` by the reason of the lower of the two, unless what was read decides it.
  const fault =
    unnamed !== undefined && (ended === undefined || placeOrder(unnamed, ended.at) <= 0)
      ? ("history-gap" as const)
      : ended?.reason;
  const stopped = fault !== undefined && placeOrder(at, start) <= 0 ? fault : undefined;
  // Read to its head where the range was read to the latest head with no read that ended it and no change it could not
  // name; and, with no position at issue, where the node names no earliest block, or does not hold the one the listing
  // begins at, so that the listing is not read, which only another node changes. Whole where read to its head and the
  // value was read: a key absent at either read, as one the payer deleted is, leaves the value unread, and it may have
  // been taken before the key went, which the read does not show, so with a position at issue such a search is never
  // whole and the read answers `pending`, `search-incomplete`, never `not-found` (the profile's rules 8 and 12), with no
  // range left once it is read to its head, since only a later head changes it. With no position at issue there is no
  // `not-found` to hold back: the search read to its head is whole, and an absence it would state is `absence-unproven`
  // (read-status rule 18). No run has yet shown the changes of every key of the account to show every delegate action of
  // the account (the profile's rule 9), so a search read whole proves no absence, never `proven`: `decide` answers it
  // `pending`, `absence-unproven`, where it would answer `failed`, `before-position` among them (read-status rule 25).
  const toHead = ended === undefined && unnamed === undefined && (reached.height >= latest || unserved);
  const whole = toHead && (value !== undefined || issued === undefined);
  return {
    seen: [...(consumerSeen === undefined ? [] : [consumerSeen]), ...seen.values()],
    ...(value === undefined ? {} : { value }),
    // A place below the block the search begins at, where it read nothing, is no position where it is below block 0:
    // the next call starts there anyway.
    search: { whole, ...(toHead && !whole ? { rangeLeft: false as const } : {}), ...(at.height < 0n ? {} : { at: cursorOf(at) }) },
    ...(undecoded.length === 0 ? {} : { undecoded }),
    history: !unserved,
    ...(atIssue.ended !== undefined ? { ended: atIssue.ended } : stopped === undefined ? {} : { ended: stopped }),
    ...reachedHead,
  };
}

/** The NEP-141 transfers, this pairing's kind, and the NEP-245 transfers, another kind; each carries a `memo`. */
const NEP141: ReadonlySet<string> = new Set(["ft_transfer", "ft_transfer_call"]);
const NEP245: ReadonlySet<string> = new Set(["mt_transfer", "mt_transfer_call"]);

/**
 * The act a transaction holds: its delegate action, run by the receipt the delegate's sender executed (`own`), whose
 * actions the receipt its receiver executed after it ran (`token`); or, where it holds none, the transaction itself,
 * whose actions the receipt its receiver executed ran. Null where it is neither.
 */
interface NearAct {
  readonly signer: string;
  readonly key: string;
  readonly nonce: bigint;
  readonly receiver: string;
  readonly calls: readonly (NearFunctionCall | null)[];
  readonly delegated: boolean;
  readonly own?: NearReceipt;
  readonly token?: NearReceipt;
}

function actOf(o: NearOutcome): NearAct | null {
  const d = o.delegate;
  if (d !== null) {
    const own = o.receipts.find((x) => x.executor === d.senderId);
    const token = own === undefined ? undefined : o.receipts.find((x) => x !== own && x.executor === d.receiverId);
    return {
      signer: d.senderId,
      key: d.publicKey,
      nonce: d.nonce,
      receiver: d.receiverId,
      calls: d.actions,
      delegated: true,
      ...(own === undefined ? {} : { own }),
      ...(token === undefined ? {} : { token }),
    };
  }
  const t = o.transaction;
  if (t === null) return null;
  const token = o.receipts.find((x) => x.executor === t.receiverId);
  return { signer: t.signerId, key: t.publicKey, nonce: t.nonce, receiver: t.receiverId, calls: t.actions, delegated: false, ...(token === undefined ? {} : { token }) };
}

/**
 * A receipt's result, by its outcome: the value it returned, base64; or, where it returned a receipt
 * (`SuccessReceiptId`), that receipt's result: `pending` where one on the way has not executed or is not in the
 * outcome, `failed` where one failed.
 */
function resultOf(first: NearReceipt, receipts: readonly NearReceipt[]): string | "pending" | "failed" {
  const met = new Set<string>();
  let r = first;
  while (r.next !== undefined) {
    if (met.has(r.id)) return "pending";
    met.add(r.id);
    const id = r.next;
    const n = receipts.find((x) => x.id === id);
    if (n === undefined || n.outcome === "pending") return "pending";
    if (n.outcome === "failure") return "failed";
    r = n;
  }
  return r.value ?? "";
}

/**
 * What the `ft_transfer_call` at action `index` of the act resolved with, where it is not the last action of the
 * receipt that ran it (`token`), whose result is its last action's: the result of the callback its own chain made. A
 * receipt runs its actions in order, and the receipts each action makes follow one another in its outcome's
 * `receipt_ids` (nearcore, `runtime/runtime/src/lib.rs`, `ActionReceiptResult::merge` and `apply_action_receipt`).
 * NEP-141 has the call make the receiver's `ft_on_transfer`, with the call's sender as `sender_id` and its `amount`,
 * then the callback on the token that resolves the chain, which takes the `ft_on_transfer`'s result as its input and
 * returns how many tokens the sender spent; NEP-141 lets the callback take a name other than `ft_resolve_transfer`, so
 * the read finds it by that input (near/NEPs `neps/nep-0141.md`). So the call that is the `k`-th `ft_transfer_call`
 * among the act's actions made the `k`-th of the `ft_on_transfer` receipts the token's receipt made, which runs on the
 * call's `receiver_id` and names the act's signer and the call's amount; and its callback is the one receipt the
 * token's receipt made on the token that takes as an input data that `ft_on_transfer` sends the token. Its result is
 * read as `resultOf` reads one. `pending` where a receipt the token's receipt made has not run or is not in the outcome,
 * since the receipts that came before it decide which is the call's; null where the reader gives no receipts made,
 * actions or data, or where the receipts do not hold the chain so: the read names the act as one it could not decode.
 */
function resolvedOf(
  token: NearReceipt,
  receipts: readonly NearReceipt[],
  act: NearAct,
  index: number,
  receiver: string,
  amount: string,
): string | "pending" | "failed" | null {
  if (token.receiptIds === undefined) return null;
  const made: NearReceipt[] = [];
  for (const id of token.receiptIds) {
    const r = receipts.find((x) => x.id === id);
    if (r === undefined || r.outcome === "pending") return "pending";
    if (r.actions === undefined) return null;
    made.push(r);
  }
  const k = act.calls.slice(0, index).filter((c) => c !== null && c.methodName === "ft_transfer_call").length;
  const on = made.filter((r) => r.actions!.length === 1 && r.actions![0]?.methodName === "ft_on_transfer")[k];
  if (on === undefined || on.executor !== receiver || on.outputDataReceivers === undefined) return null;
  const bytes = fromBase64(on.actions![0]!.argsBase64);
  let named: unknown;
  try {
    named = bytes === null ? null : parseJson(strictUtf8.decode(bytes));
  } catch {
    return null;
  }
  if (!isObject(named) || named["sender_id"] !== act.signer || amount === "" || amountOf(named["amount"]) !== amount) return null;
  const data = on.outputDataReceivers.filter((d) => d.receiverId === act.receiver).map((d) => d.dataId);
  const callbacks = made.filter((r) => r.executor === act.receiver && (r.inputDataIds ?? []).some((d) => data.includes(d)));
  return callbacks.length === 1 ? resultOf(callbacks[0]!, receipts) : null;
}

/**
 * What an `ft_transfer_call` spent, from the value its chain resolved with: NEP-141's `ft_resolve_transfer` returns "a
 * string representing a string version of an unsigned 128-bit integer of how many total tokens were spent by
 * sender_id" (near/NEPs `neps/nep-0141.md`): a JSON string of decimal digits below 2^128. Null for any other value.
 */
function spentOf(value: string): string | null {
  const bytes = fromBase64(value);
  if (bytes === null) return null;
  let text: string;
  try {
    text = strictUtf8.decode(bytes);
  } catch {
    return null;
  }
  const v = parseJson(text);
  if (typeof v !== "string" || !/^[0-9]+$/.test(v)) return null;
  const n = BigInt(v);
  return n < U128_LIMIT ? n.toString() : null;
}

/** The mark of a transaction: `final` where its status is `FINAL` and it is placed at or below the final height. */
function markOf(isFinal: boolean, position: bigint | undefined, final: bigint): NearMark {
  return isFinal && (position === undefined || position <= final) ? "final" : "optimistic";
}

/** The amount the arguments name, as the token reads it: its decimal, an optional `+` and leading zeros dropped. */
function amountOf(amount: unknown): string {
  return typeof amount === "string" && U128_TEXT.test(amount) ? BigInt(amount.startsWith("+") ? amount.slice(1) : amount).toString() : "";
}

/** A block height, nonce or gas: a non-negative bigint below 2^64. */
function isHeight(v: unknown): v is bigint {
  return typeof v === "bigint" && v >= 0n && v < U64_LIMIT;
}

/**
 * Recovers the hash from a transaction, from the act `status` reads it as holding, by the same rule: the transaction's
 * delegate action, a `Delegate` or a `DelegateV2`, where it holds one, and otherwise the transaction itself; the act
 * carries the hash in the `memo` of a NEP-141 transfer among its calls, an `ft_transfer` or an `ft_transfer_call`,
 * whatever other actions it holds, and its arguments are read up to the protocol's own bound on a function call's,
 * 4,194,304 bytes, as `status` reads them. The input is `{network, tx, option}`: the network, the transaction's hash,
 * and the option the payment answers, an object, of which the read needs no member; the transaction is read by its hash
 * alone, its signer unknown. An act none of whose calls is a NEP-141 transfer is `near/not-ft-transfer`; one whose
 * NEP-141 transfers carry more than one hash, `near/ambiguous`; one the reader does not know is `near/not-found`. A
 * failed read, an outcome that is not well formed, or an act whose arguments are not base64 in its canonical form (RFC
 * 4648 §3.5) is `near/unreadable`. An input that is not one, a reader for another network, a `tx` that is not a
 * non-empty string, or an option that is not an object, is `near/wrong-reader`, with nothing read. The arguments are
 * read as the token contract reads them: arguments not UTF-8 JSON, not an object, or that the contract refuses are
 * `near/args-malformed`; then a `memo` that is not a string is `near/memo-missing`, and one that is not an LCP string
 * `near/memo-not-lcp`. Where no transfer carries a hash, the answer is the first transfer's, in the act's order. The
 * hash is recovered whatever the transfer's outcome.
 */
export async function nearRecover(
  input: RecoverInput<NearNetwork, PaymentRequirements | MppChallenge>,
  reader: NearReader,
): Promise<AtrHash | Refusal> {
  if (!isObject(input) || !isObject(reader) || reader.network !== input.network) return refusal("near/wrong-reader");
  if (typeof input.tx !== "string" || input.tx === "" || !isObject(input.option)) return refusal("near/wrong-reader");
  let o: unknown;
  try {
    o = await reader.txStatus(input.tx);
  } catch {
    return refusal("near/unreadable");
  }
  if (o === null) return refusal("near/not-found");
  if (!isOutcome(o)) return refusal("near/unreadable");
  const act = actOf(o);
  if (act === null) return refusal("near/not-ft-transfer");
  // Every call's arguments are base64, as the RPC writes them, and `status` decodes none of an act with one that is
  // not: such an answer is out of the reader's form.
  const transfers: Uint8Array[] = [];
  for (const call of act.calls) {
    if (call === null) continue;
    const args = fromBase64(call.argsBase64);
    if (args === null) return refusal("near/unreadable");
    if (NEP141.has(call.methodName)) transfers.push(args);
  }
  if (transfers.length === 0) return refusal("near/not-ft-transfer");
  const carried = new Set<AtrHash>();
  let first: Refusal | undefined;
  for (const args of transfers) {
    const parsed = argsObject(args, NEAR_MAX_ARGUMENTS_LENGTH);
    const h = isRefusal(parsed) ? parsed : memoIn(parsed);
    if (isRefusal(h)) first ??= h;
    else carried.add(h);
  }
  if (carried.size > 1) return refusal("near/ambiguous");
  return [...carried][0] ?? first!;
}

const RECEIPT_OUTCOMES: ReadonlySet<unknown> = new Set(["success", "failure", "pending"]);

/**
 * True for an outcome in the reader's documented form, each function call's arguments no longer than the protocol lets
 * a function call carry.
 */
function isOutcome(o: unknown): o is NearOutcome {
  if (!isObject(o) || typeof o["status"] !== "string" || !Array.isArray(o["receipts"])) return false;
  const callsOk = (actions: unknown): boolean =>
    Array.isArray(actions) &&
    actions.every(
      (a) =>
        a === null ||
        (isObject(a) &&
          typeof a["methodName"] === "string" &&
          typeof a["argsBase64"] === "string" &&
          a["argsBase64"].length <= NEAR_MAX_ARGUMENTS_BASE64 &&
          isHeight(a["gas"]) &&
          typeof a["deposit"] === "bigint" &&
          a["deposit"] >= 0n &&
          a["deposit"] < U128_LIMIT),
    );
  const t = o["transaction"];
  if (t !== null) {
    if (!isObject(t) || !isNearAccountId(t["signerId"]) || !isNearAccountId(t["receiverId"])) return false;
    if (typeof t["publicKey"] !== "string" || !isHeight(t["nonce"]) || !callsOk(t["actions"])) return false;
  }
  const d = o["delegate"];
  if (d !== null) {
    if (!isObject(d) || !isNearAccountId(d["senderId"]) || !isNearAccountId(d["receiverId"])) return false;
    if (typeof d["publicKey"] !== "string" || !isHeight(d["nonce"]) || !isHeight(d["maxBlockHeight"])) return false;
    if (!callsOk(d["actions"])) return false;
  }
  const ids = (v: unknown): boolean => Array.isArray(v) && v.every((s) => typeof s === "string" && s !== "");
  return o["receipts"].every(
    (x) =>
      isObject(x) &&
      typeof x["id"] === "string" &&
      isNearAccountId(x["executor"]) &&
      RECEIPT_OUTCOMES.has(x["outcome"]) &&
      (x["height"] === undefined || isHeight(x["height"])) &&
      (x["value"] === undefined || typeof x["value"] === "string") &&
      (x["next"] === undefined || (typeof x["next"] === "string" && x["next"] !== "")) &&
      (x["receiptIds"] === undefined || ids(x["receiptIds"])) &&
      (x["actions"] === undefined || callsOk(x["actions"])) &&
      (x["inputDataIds"] === undefined || ids(x["inputDataIds"])) &&
      (x["outputDataReceivers"] === undefined ||
        (Array.isArray(x["outputDataReceivers"]) &&
          x["outputDataReceivers"].every((d) => isObject(d) && typeof d["dataId"] === "string" && d["dataId"] !== "" && isNearAccountId(d["receiverId"])))),
  );
}

// ── The pairing.

const check: OptionFilter = (o) => {
  if (!isObject(o) || o.scheme !== "exact") return refusal("x402/option-not-this-pairing");
  if (typeof o.network !== "string" || !o.network.startsWith("near:")) return refusal("x402/option-not-this-pairing");
  const extra: unknown = o.extra;
  if (extra !== undefined && !isObject(extra)) return refusal("near/option-malformed");
  if (extra?.["assetTransferMethod"] !== undefined) return refusal("x402/option-not-this-pairing");
  const flow = extra?.["paymentFlow"];
  if (flow !== undefined && flow !== "authorization") return refusal("x402/option-not-this-pairing");
  if (o.network !== "near:mainnet" && o.network !== "near:testnet") return refusal("near/network-malformed");
  if (!isNearAccountId(o.asset) || !isNearAccountId(o.payTo)) return refusal("near/option-malformed");
  if (!isAmount(o.amount) || decimalBelow(o.amount, U128_LIMIT) === undefined) return refusal("near/option-malformed");
  if (!isTimeoutSeconds(o.maxTimeoutSeconds)) return refusal("near/option-malformed");
  return true;
};

function advertise(
  doc: PaymentRequired,
  h: AtrHash,
  link: string,
  offer: PaymentRequirements,
  agreementUrl?: string,
): PaymentRequired | Refusal {
  return advertiseFor(check)(doc, h, link, offer, agreementUrl);
}

function read(doc: PaymentRequired): X402Read | Refusal {
  return readFor(check)(doc);
}

/**
 * The delegate action for the chosen option: one `ft_transfer` whose memo is the hash's LCP string. H is checked first,
 * then the form of the choice's payer, key, nonce and height, then its document and option, then the height with the
 * option's timeout; borsh writes the delegate action, so without it the choice is `near/peer-missing` once every check
 * that needs no peer has passed.
 */
async function build(c: NearChoice, h: AtrHash): Promise<NearUnsigned | Refusal> {
  const nh = normalHash(h);
  if (nh === null) return refusal("x402/payload-malformed");
  if (!isObject(c)) return refusal("x402/option-malformed");
  const { required, accepted, payer, publicKey, accessKeyNonce, finalHeight } = c;
  if (!isNearAccountId(payer)) return refusal("x402/option-malformed");
  const key = nearKeyOf(publicKey);
  if (key === null) return refusal("x402/option-malformed");
  if (typeof accessKeyNonce !== "bigint" || accessKeyNonce < 0n || accessKeyNonce + 1n >= U64_LIMIT) {
    return refusal("x402/option-malformed");
  }
  if (typeof finalHeight !== "bigint" || finalHeight < 0n || finalHeight >= U64_LIMIT) {
    return refusal("x402/option-malformed");
  }
  const ok = chosen(required, accepted, check);
  if (ok !== true) return ok;
  // x402's NEAR scheme opens max(1, ceil(maxTimeoutSeconds / estimatedBlockSeconds)) blocks; with one-second blocks and
  // the positive timeout the filter holds, that is maxTimeoutSeconds blocks.
  const window = BigInt(accepted.maxTimeoutSeconds);
  if (finalHeight + window >= U64_LIMIT) return refusal("x402/option-malformed");
  const args = ftTransferArgs(accepted.payTo, accepted.amount, nh);
  if (isRefusal(args)) return args;
  if (borsh === undefined) return refusal("near/peer-missing");
  const delegateAction: FunctionCallDelegate = {
    senderId: payer,
    receiverId: accepted.asset,
    functionCall: { methodName: "ft_transfer", args, gas: FT_TRANSFER_GAS, deposit: 1n },
    nonce: accessKeyNonce + 1n,
    maxBlockHeight: finalHeight + window,
    publicKey: key,
  };
  const digest = await hash(delegateMessage(borsh, delegateAction));
  return {
    request: {
      kind: "near-delegate",
      hash: bytesOfHexDigits(digest.slice(2))!,
      delegateAction: Uint8Array.from(encodeDelegateAction(borsh, delegateAction)),
    },
    complete(signature: { keyType: 0 | 1; bytes: Uint8Array }): NearPayment | Refusal {
      if (!isObject(signature) || !(signature.bytes instanceof Uint8Array)) return refusal("x402/signature-malformed");
      const { keyType, bytes } = signature;
      if (!((keyType === 0 && isNearEd25519Signature(bytes)) || (keyType === 1 && bytes.length === 65))) {
        return refusal("x402/signature-malformed");
      }
      const signedDelegateAction = toBase64(
        encodeSignedDelegate(borsh, { delegateAction, signature: { keyType, data: new Uint8Array(bytes) } }),
      );
      return paymentWith(required, accepted, { signedDelegateAction });
    },
  };
}

function carried(presented: unknown): { accepted: PaymentRequirements; c: Exclude<ReturnType<typeof carrierOf>, Refusal> } | Refusal {
  const p = presentedWith(presented, check);
  if (isRefusal(p)) return p;
  const sda = p.payload["signedDelegateAction"];
  if (typeof sda !== "string") return refusal("x402/payload-malformed");
  const c = carrierOf(sda);
  return isRefusal(c) ? c : { accepted: p.accepted, c };
}

/**
 * The hash in the memo of the `ft_transfer` the payer's delegate action signs. The signature is not verified here;
 * the facilitator verifies it, and the runtime checks it against the account's key before executing.
 */
async function bound(presented: unknown): Promise<AtrHash | Refusal> {
  const r = carried(presented);
  return isRefusal(r) ? r : r.c.h;
}

/**
 * The read keys, from the signed delegate action and the option it answers: the option's payee, its `payTo`; the
 * delegate action whole, its signature apart: the payer (its sender), the token (its receiver), its key, nonce and
 * `max_block_height`, and its one `ft_transfer`'s arguments by their SHA-256, with its gas and deposit, and the hash the
 * memo carries; and the position at issue the option states, where it states one, from its
 * `extra.legalContextPosition` (`positionOf`; malformed, `x402/issue-position-malformed`), the block height as a bigint and
 * its hash as stated, never read from the payment's `accepted`. A presented `accepted` that is not the option given,
 * compared as RFC 8785 JSON, is `x402/accepted-not-option`; an option with no `payTo` string is `x402/option-malformed`.
 */
async function reference(presented: unknown, option: PaymentRequirements): Promise<NearRef | Refusal> {
  const r = carried(presented);
  if (isRefusal(r)) return r;
  const payee = x402Payee(option);
  if (isRefusal(payee)) return payee;
  if (!sameJson(r.accepted, option)) return refusal("x402/accepted-not-option");
  // The position is the seller's, read from the option the payment answers, after the payment's `accepted` is held to
  // it, so that a changed one is refused as any other changed member is (read-status rule 4).
  const stated = positionOf(option);
  if (isRefusal(stated)) return stated;
  const position = bigintAtIssue(stated);
  const { asset, payer, publicKey, nonce, maxBlockHeight, args, gas, deposit, h } = r.c;
  return {
    network: r.accepted.network as NearNetwork,
    payee,
    asset,
    payer,
    publicKey,
    nonce: nonce.toString(),
    maxBlockHeight: maxBlockHeight.toString(),
    argsDigest: await hash(args),
    gas: gas.toString(),
    deposit: deposit.toString(),
    h,
    ...(position === undefined ? {} : { position }),
  };
}

/**
 * The option unchanged: on this pairing the hash rides in the signed arguments, not in the option. An option that
 * carries a `refused` member is `x402/option-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: PaymentRequirements): PaymentRequirements | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("x402/option-malformed");
  return option;
}

/** A decimal string below 2^64 as a bigint, or null. */
function u64Of(s: unknown): bigint | null {
  if (typeof s !== "string" || !/^[0-9]{1,20}$/.test(s)) return null;
  const v = BigInt(s);
  return v < U64_LIMIT ? v : null;
}

/**
 * True for a public key as nearcore writes it: `ed25519:` and the base58 of 32 bytes, or `secp256k1:` and of 64.
 * `nearStatus` compares a ref's key as text with the key the reader's delegate carries, which nearcore's RPC writes in
 * this form, so a ref holds it in this form alone: another spelling `build` reads, such as `ED25519:` or no key type,
 * names the same key but would compare unequal, and is unreadable here; the read asks the reader for the key's nonce and
 * changes only with a ref's key in this form.
 */
function isPublicKey(s: unknown): boolean {
  const k = nearKeyOf(s);
  return k !== null && nearKeyText(k) === s;
}

const pattern: LcpPattern = deepFreeze({
  pattern: "native-field",
  profile: "x402/exact/near/memo",
  onChain: true,
  zeroPartyRecoverable: true,
  forwardIndexable: false,
});

/**
 * `x402/exact/near`. The payee broadcasts (`broadcaster` answers `"payee"`): a relayer of the seller's facilitator
 * submits the delegate action the payer signed; `status` finds it by the payer's access key and searches every key of
 * the payer's account for H.
 */
export const exactNear = Object.freeze({
  id: ID,
  data: NEAR[ID],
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
  status: nearStatus,
  recover: nearRecover,
}) satisfies Entry<
  typeof ID,
  NearPayment,
  NearRef,
  NearReader,
  X402Forms & {
    choice: NearChoice;
    unsigned: NearUnsigned;
    landed: unknown;
    network: NearNetwork;
    query: NearQuery;
    answer: NearStatus;
  }
>;


