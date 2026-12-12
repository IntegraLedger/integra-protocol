/**
 * The Tempo split-memo charge (profile `mpp/charge/tempo/split-memo`): `mpp/charge/tempo/split-memo`, the pull form,
 * whose signed transaction the resource server's settler broadcasts, and `mpp/charge/tempo/split-memo/push`, whose
 * transaction the payer broadcasts and names by its hash. H rides as the memo of a one-unit split the resource server
 * places in the challenge (`placeSplit`), which the stock client copies into a `transferWithMemo` call of the
 * transaction the payer signs. lcp builds nothing for this form: the payer's own client builds it.
 */
import type { AtrHash, Json } from "./core.js";
import { addressWord, bytesOf, hexOf, keccakHex, sameBytes, uintOf, type Hex } from "./evm-abi.js";
import type { EvmLog, EvmReceipt } from "./evm.js";
import { isAddress, isHexAddress, normalHash } from "./fields.js";
import {
  byType,
  credentialOf,
  decodeObject,
  didPkhAddress,
  echoedFor,
  echoesOption,
  FETCHED,
  isObject,
  mppBroadcaster,
  pairingsOf,
  placeSplit,
  positionOf,
  pushedField,
  read,
  requestAddress,
  sourceChecksum,
  tie,
  unplacedChallenge,
  type Echoed,
  type MppChallenge,
  type MppCredential,
  type MppForms,
  type MppPairingId,
  withoutAgreement,
} from "./mpp-challenge.js";
import { readReceiptAtMark } from "./receipt.js";
import { carriesRefused, isRefusal, refusal, type Refusal } from "./refusal.js";
import { decodeTempoTx, expiringNonceHash, RECEIVE_POLICY_GUARD, TRANSFER_WITH_MEMO_SELECTOR, TRANSFER_WITH_MEMO_TOPIC } from "./tempo.js";
import { EIP155_TEMPO_MPP } from "./internal/data/eip155-tempo-mpp.js";
import {
  carriedActs,
  evmPosition,
  isEvmCursor,
  movedOn,
  pagesMovedOn,
  namesAsked,
  proofMovedOn,
  ReaderError,
  rejected,
  startOf,
  TRANSFER_TOPIC,
  walkMovedOn,
  type EvmCursor,
  type EvmMark,
  type EvmQuery,
  type EvmWalk,
} from "./internal/evm.js";
import type { AtIssue } from "./internal/position.js";
import {
  decide,
  fromReference,
  type Act,
  type DecideQuery,
  type Facts,
  type Moved,
  type Seen,
  type StatusAnswer,
  type UnreadableReason,
} from "./internal/read.js";
import type { Entry } from "./internal/registry.js";
import { deepFreeze } from "./mpp-challenge.js";
import type { LcpPattern } from "./x402.js";
import { authorizationSignatures, decodeEnvelope, EXPIRING_NONCE_KEY, expiringWithoutBound, readsByInclusion, tempoSender, type Inclusion } from "./internal/tempo-envelope.js";
import { evmTransaction, holds } from "./internal/evm-transaction.js";
import { SEARCH_PAGE_BLOCKS, search } from "./internal/evm-x402.js";
import { notMet, placeByHash, setAside, walkCovers, walkMet, type EvmBlockReader, type EvmProof, type NotMet, type ValueAt, type WalkFilter, type WalkMet, type Walked as BlocksWalked } from "./internal/evm-block-walk.js";
import { bindWord } from "./internal/search-position.js";
import type { EvmLogEntry } from "./internal/evm-search.js";
import { historyAt, pastLapse, tempoWalk, walkHold } from "./internal/tempo-walk.js";
import {
  consumerOf,
  heldTransferOf,
  inclusionIn,
  laneFilter,
  NONCE_PRECOMPILE,
  takesLane,
  readValue,
  sameValue,
  takesProtocolNonce,
  tempoValueOf,
  TRANSFER_BLOCKED_TOPIC,
  type Head,
  type TempoSearchReader,
  type TempoValue,
} from "./internal/tempo-nonce.js";
import { rlpUint } from "./rlp.js";

const PULL = "mpp/charge/tempo/split-memo" as const;
const PUSH = "mpp/charge/tempo/split-memo/push" as const;
type SplitId = typeof PULL | typeof PUSH;

/** `transfer(address,uint256)`. */
const TRANSFER_SELECTOR = "0xa9059cbb";
/** Envelope positions of the nonce key and the nonce. */
const NONCE_KEY = 6;
const NONCE = 7;
/**
 * The read keys of a split-memo payment: the network, the payer (the transaction's sender), the option's payee (the
 * request's `recipient`), the token the split names (`currency`), H, the signed `validBefore` in decimal Unix seconds
 * (absent where the transaction signs none, which only a transaction on the protocol nonce or a 2D lane can be), the
 * transaction's own nonce, its key and value in decimal, and the payment
 * presented: `signed`, the hash over the fields the sender signed, in the `0x76` form whatever envelope carried them,
 * as `expiringNonceHash` computes it; on push also `named`, the transaction the credential names.
 */
export interface TempoSplitRef {
  network: `eip155:${number}`;
  payer: Hex;
  payee: Hex;
  currency: Hex;
  h: Hex;
  validBefore?: string;
  nonce: { key: string; value: string };
  signed: Hex;
  named?: Hex;
  /**
   * The position at issue the challenge the payment answers states, as the seller issued it (read-status rule 4): a
   * block number and that block's hash. `reference` takes it from that challenge alone, and `status` starts its read
   * from it; absent where the challenge states none.
   */
  position?: AtIssue<bigint, Hex>;
}

/**
 * What the caller adds to the reference: the act's own transaction where it knows it, on pull the one it broadcast. Its
 * hash also reads an expiring nonce that Tempo may have marked before T1B, under the transaction's hash: without it,
 * such a value is not read (`expiringMarks`).
 */
export interface TempoSplitLanded {
  transaction?: Hex;
}

/**
 * What `status` takes beside the reference and the reader: its search position is an `EvmCursor`, from whose block the
 * search resumes, whose span its first page asks twice of, and whose `found` it reads again by its hash.
 */
export type TempoSplitQuery = EvmQuery<TempoSplitRef>;

/**
 * What the read gives `decide`: the query, with the block of the position at issue the reference states (`startOf`).
 */
type SplitDecideQuery = DecideQuery<TempoSplitRef, bigint, EvmMark, EvmCursor>;

/** What `status` answers: block numbers, EVM marks, the search position an `EvmCursor`. */
export type TempoSplitStatus = StatusAnswer<bigint, EvmMark, EvmCursor>;

/**
 * A push credential with the named transaction's receipt and signed bytes under `FETCHED`, and the timestamp of the
 * block that includes it where its read depends on that block (`readsByInclusion`, a keychain signature of type
 * `0x03`).
 */
export interface TempoLandedCredential extends MppCredential {
  [FETCHED]: { transaction: Hex; blockNumber: bigint; logs: readonly EvmLog[]; raw: Hex; timestamp?: bigint };
}

// ── What the payer signed.

/** A signed Tempo transaction as the codec reads it: its sender, H's call, its nonce, its window and its signed hash. */
interface SignedSplit {
  sender: Hex;
  chainId: bigint;
  nonce: { key: bigint; value: bigint };
  validBefore: bigint | null;
  signed: Hex;
}

/**
 * The signed transaction `wire` read for H, as included at `at`, or, with none, by the rule in force now (`Inclusion`):
 * at most 65,536 bytes of a `0x76` or `0x78` envelope (`tempo/tx-too-large`, `tempo/tx-malformed`), signed for
 * `chainId`, and signing a `validBefore` where it signs the expiring nonce key, since Tempo includes no expiring-nonce
 * transaction without one (`expiringWithoutBound`) (else `tempo/tx-malformed`), whose sender is read from its signature
 * over the `0x76` form (`tempoSender`), a `0x78` envelope naming that sender in item 11; whose `aa_authorization_list`
 * holds no entry that is not a list of four items ending in a signature, and none signed with a keychain signature of
 * type `0x03` but in a block before T1C, or with a configurable account signature (`0x05`), alone or as a keychain
 * signature's approval, each of which Tempo's node refuses there (`authorizationSignatures`; else
 * `tempo/tx-malformed`); and exactly one `transferWithMemo` call to `currency` whose memo is `h`: none is
 * `tempo/memo-not-bound`, several `tempo/ambiguous`. Nothing it pays is compared with the request.
 */
function signedSplit(wire: Uint8Array, chainId: number, currency: Hex, h: Hex, at?: Inclusion): SignedSplit | Refusal {
  const tx = decodeTempoTx(wire);
  if (isRefusal(tx)) return tx;
  if (tx.chainId !== BigInt(chainId)) return refusal("tempo/tx-malformed");
  const items = decodeEnvelope(wire) as Exclude<ReturnType<typeof decodeEnvelope>, Refusal>;
  if (expiringWithoutBound(items)) return refusal("tempo/tx-malformed");
  const sender = tempoSender(wire, at);
  if (isRefusal(sender)) return sender;
  const authorizations = authorizationSignatures(wire, at);
  if (isRefusal(authorizations)) return authorizations;
  const calls = tx.calls.filter(
    (c) => c.to !== null && sameBytes(c.to, currency) && memoOf(c.input) !== undefined && sameBytes(memoOf(c.input), h),
  );
  if (calls.length === 0) return refusal("tempo/memo-not-bound");
  if (calls.length > 1) return refusal("tempo/ambiguous");
  const signed = expiringNonceHash(wire, sender);
  if (isRefusal(signed)) return signed;
  return {
    sender: sender.toLowerCase() as Hex,
    chainId: tx.chainId,
    nonce: { key: rlpUint(items[NONCE_KEY])!, value: rlpUint(items[NONCE])! },
    validBefore: tx.validBefore,
    signed,
  };
}

/** The memo of `transferWithMemo(address,uint256,bytes32)` calldata, or undefined for any other input. */
function memoOf(input: Uint8Array): Hex | undefined {
  if (input.length !== 100 || hexOf(input.subarray(0, 4)) !== TRANSFER_WITH_MEMO_SELECTOR) return undefined;
  if (input.subarray(4, 16).some((x) => x !== 0)) return undefined;
  return hexOf(input.subarray(68, 100));
}

/**
 * A pushed transaction of another type than Tempo's, as it landed, read for H: a signed legacy (EIP-155), EIP-2930,
 * EIP-1559 or EIP-7702 transaction (`evmTransaction`; else `tempo/tx-malformed`), signed for `chainId` (else
 * `tempo/tx-malformed`), whose signed bytes hold H's 32 bytes and whose receipt `logs` hold exactly one transfer from its
 * sender carrying H in `currency` (`landedCarriers`): none is `tempo/memo-not-bound`, several `tempo/ambiguous`. Such a
 * transaction is the payer's own: its sender signed it, H among what it signed, and the chain moved `currency` from that
 * sender's account with memo H as it ran, whatever contract the sender's own code or its calls reached on the way, as a
 * wallet's batch through an EIP-7702 delegate does. Its value is the protocol nonce it signed. Nothing it pays is
 * compared with the request.
 */
function landedSplit(wire: Uint8Array, logs: readonly EvmLog[], chainId: number, currency: Hex, h: Hex): SignedSplit | Refusal {
  const tx = evmTransaction(wire);
  if (tx === undefined || tx.chainId !== BigInt(chainId)) return refusal("tempo/tx-malformed");
  const carriers = landedCarriers(logs, tx.sender, h).filter((t) => sameBytes(t, currency));
  if (!holds(tx.payload, bytesOf(h)!) || carriers.length === 0) return refusal("tempo/memo-not-bound");
  if (carriers.length > 1) return refusal("tempo/ambiguous");
  return { sender: tx.sender.toLowerCase() as Hex, chainId: tx.chainId, nonce: { key: 0n, value: tx.nonce }, validBefore: null, signed: tx.signed };
}

/**
 * The tokens in which a receipt's logs show a transfer from `payer` carrying `h`: each `TransferWithMemo` from the payer
 * with memo `h`, by the token that logged it, and each transfer the receive-policy guard held whose `TransferBlocked`
 * receipt names the payer as originator and `h` as memo, by the token it names.
 */
function landedCarriers(logs: readonly EvmLog[], payer: Hex, h: Hex): Hex[] {
  return logs.flatMap((l) => {
    if (!isObject(l) || !Array.isArray(l.topics)) return [];
    if (sameBytes(l.topics[0], TRANSFER_WITH_MEMO_TOPIC)) {
      return l.topics.length === 4 && sameBytes(l.topics[1], hexOf(addressWord(payer))) && sameBytes(l.topics[3], h) ? [l.address.toLowerCase() as Hex] : [];
    }
    if (!sameBytes(l.address, RECEIVE_POLICY_GUARD) || !sameBytes(l.topics[0], TRANSFER_BLOCKED_TOPIC)) return [];
    const held = heldTransferOf(l.data);
    return held !== undefined && sameBytes(held.originator, payer) && sameBytes(held.memo, h) ? [held.token.toLowerCase() as Hex] : [];
  });
}

/** The single-use value of a signed transaction of another type than Tempo's (`evmTransaction`): its protocol nonce. */
function landedValueOf(wire: Uint8Array): TempoValue | undefined {
  const tx = evmTransaction(wire);
  return tx === undefined ? undefined : { sender: tx.sender.toLowerCase() as Hex, key: 0n, nonce: tx.nonce, signed: tx.signed, validBefore: null };
}

/** The echoed challenge's chain, `methodDetails.chainId`, which the pairings' filter requires. */
function chainOf(e: Echoed): number {
  return e.details["chainId"] as number;
}

/**
 * The echoed challenge of a credential for `pairing`, held to its filter (`echoedFor`). On push it is held to the
 * filter as a payment that already moved reads it (`landed`): the challenge may also be one that offers no push form,
 * naming pull alone or having the fee paid for the payer, since a payment that already moved by push under it is read
 * as the chain took it (profile `mpp/charge/tempo/split-memo`, rule 3).
 */
function echoedSplit(presented: unknown, pairing: SplitId): ReturnType<typeof echoedFor> {
  return echoedFor(presented, pairing, pairing === PUSH);
}

/**
 * A `source` the credential carries names `sender`; one that names another account is `tempo/source-not-sender`, and
 * one whose account's checksum fails `eip155/address-checksum`.
 */
function sourceNames(presented: MppCredential, sender: Hex): Refusal | undefined {
  if (presented.source === undefined) return undefined;
  const named = didPkhAddress(presented.source);
  if (named === undefined) return sourceChecksum(presented.source) ?? refusal("tempo/source-not-sender");
  return sameBytes(named, sender) ? undefined : refusal("tempo/source-not-sender");
}

/** The pull credential read: H, the echoed challenge and the signed transaction it carries. */
function pullRead(input: unknown): { h: AtrHash; checked: Echoed; split: SignedSplit } | Refusal {
  const presented = credentialOf(input);
  if (isRefusal(presented)) return presented;
  const e = echoedSplit(presented, PULL);
  if (isRefusal(e)) return e;
  if (e.payload["type"] !== "transaction") return refusal("mpp/credential-type");
  const currency = requestAddress(e.checked, "currency");
  if (isRefusal(currency)) return currency;
  const wire = bytesOf(e.payload["signature"]);
  if (wire === undefined || wire.length === 0) return refusal("mpp/credential-malformed");
  const split = signedSplit(wire, chainOf(e.checked), currency, normalHash(e.h)!);
  if (isRefusal(split)) return split;
  const named = sourceNames(presented, split.sender);
  return named ?? { h: e.h, checked: e.checked, split };
}

/**
 * The push credential read: H, the echoed challenge, the named transaction and its signed bytes and receipt logs as
 * `fetchPresented` wrote them under `FETCHED`. A credential without them is `tempo/read-first`. A Tempo transaction is
 * read from its signed bytes as the block that includes it does (`signedSplit`), at the timestamp `FETCHED` holds for
 * that block where its read depends on it (`readsByInclusion`), a credential without that timestamp then being
 * `tempo/read-first`; one of another type, as a wallet's batch through an EIP-7702 delegate lands, from its signed
 * bytes and the transfers its receipt shows (`landedSplit`).
 */
function pushRead(input: unknown): { h: AtrHash; checked: Echoed; split: SignedSplit; transaction: Hex } | Refusal {
  const presented = credentialOf(input);
  if (isRefusal(presented)) return presented;
  const e = echoedSplit(presented, PUSH);
  if (isRefusal(e)) return e;
  if (e.payload["type"] !== "hash") return refusal("mpp/credential-type");
  const landed = (presented as Partial<TempoLandedCredential>)[FETCHED];
  const hash = normalHash(e.payload["hash"]);
  if (!isObject(landed) || typeof landed["raw"] !== "string" || hash === null || landed["transaction"] !== hash) {
    return refusal("tempo/read-first");
  }
  const currency = requestAddress(e.checked, "currency");
  if (isRefusal(currency)) return currency;
  const wire = bytesOf(landed["raw"]);
  if (wire === undefined || !Array.isArray(landed["logs"])) return refusal("tempo/read-first");
  const h = normalHash(e.h)! as Hex;
  const tempo = wire[0] === 0x76 || wire[0] === 0x78;
  const network = `eip155:${chainOf(e.checked)}`;
  const timestamp = landed["timestamp"];
  if (tempo && readsByInclusion(wire, network) && typeof timestamp !== "bigint") return refusal("tempo/read-first");
  const at = typeof timestamp === "bigint" ? { network, timestamp } : undefined;
  const split = tempo ? signedSplit(wire, chainOf(e.checked), currency, h, at) : landedSplit(wire, landed["logs"], chainOf(e.checked), currency, h);
  if (isRefusal(split)) return split;
  const named = sourceNames(presented, split.sender);
  return named ?? { h: e.h, checked: e.checked, split, transaction: hash as Hex };
}

async function pullBound(presented: unknown): Promise<AtrHash | Refusal> {
  const r = pullRead(presented);
  return isRefusal(r) ? r : r.h;
}

async function pushBound(presented: unknown): Promise<AtrHash | Refusal> {
  const r = pushRead(presented);
  return isRefusal(r) ? r : r.h;
}

/**
 * The read keys (`TempoSplitRef`) of what was presented, with the payee of `option`, the issued challenge the payment
 * answers: its request's `recipient`; and the position at issue `option` states, where it states one, from its
 * `opaque.legalContextPosition` (`positionOf`), a block number and that block's hash. An option that is not the echoed
 * challenge, by its `id` and each member MPP binds the id to (`echoesOption`), is `mpp/challenge-not-option`; its
 * refusal comes after the payment's, and a position at issue `option` states malformed, `mpp/issue-position-malformed`,
 * after it.
 */
async function referenceOf(
  r: { checked: Echoed; split: SignedSplit; transaction?: Hex; h: AtrHash } | Refusal,
  option: MppChallenge,
): Promise<TempoSplitRef | Refusal> {
  if (isRefusal(r)) return r;
  const held = echoesOption(r.checked.challenge, option);
  if (held !== true) return held;
  const position = evmPosition(positionOf(option));
  if (isRefusal(position)) return position;
  const payee = requestAddress(r.checked, "recipient");
  const currency = requestAddress(r.checked, "currency");
  if (isRefusal(payee)) return payee;
  if (isRefusal(currency)) return currency;
  const { split } = r;
  return {
    network: `eip155:${chainOf(r.checked)}`,
    payer: split.sender,
    payee: payee.toLowerCase() as Hex,
    currency: currency.toLowerCase() as Hex,
    h: normalHash(r.h)! as Hex,
    ...(split.validBefore === null ? {} : { validBefore: split.validBefore.toString() }),
    nonce: { key: split.nonce.key.toString(), value: split.nonce.value.toString() },
    signed: split.signed,
    ...(r.transaction === undefined ? {} : { named: r.transaction }),
    ...position,
  };
}

/**
 * Reads the pushed transaction's receipt and its signed bytes and returns the credential with them under `FETCHED`,
 * and, where the read of those bytes depends on the block that includes them (`readsByInclusion`, a keychain signature
 * of type `0x03`), that block's timestamp (`eth_getBlockByNumber`). The credential's payload `type` must be `hash`
 * (`mpp/credential-type`) with a 32-byte hash (`mpp/credential-malformed`), under a challenge the push form takes
 * (`echoedSplit`). No receipt, or no signed bytes, is `tempo/not-found`, a reader that throws or answers ill-formed
 * `tempo/unreadable`: reads to repeat, not a refusal of the payment. A revert at or below the reader's `finalized` mark
 * is `tempo/reverted`, above it `tempo/not-final`. A reader for another network is `tempo/wrong-reader`. At most four
 * calls, the fourth the block's header.
 */
async function pushFetchPresented(presented: unknown, reader: TempoSearchReader): Promise<TempoLandedCredential | Refusal> {
  const c = credentialOf(presented);
  if (isRefusal(c)) return c;
  if (c.payload["type"] !== "hash") return refusal("mpp/credential-type");
  const hash = normalHash(c.payload["hash"]);
  if (hash === null) return refusal("mpp/credential-malformed");
  const e = echoedSplit(c, PUSH);
  if (isRefusal(e)) return e;
  const receipt = await readReceiptAtMark(`eip155:${chainOf(e.checked)}`, hash as Hex, reader);
  if (isRefusal(receipt)) return receipt;
  let raw: Hex | null;
  try {
    raw = await reader.raw(hash as Hex);
  } catch {
    return refusal("tempo/unreadable");
  }
  if (raw === null) return refusal("tempo/not-found");
  const wire = bytesOf(raw);
  if (wire === undefined || !sameBytes(keccakHex(wire), hash)) return refusal("tempo/unreadable");
  let at: Inclusion | undefined;
  try {
    at = await inclusionIn(reader, receipt.blockNumber)(wire);
  } catch {
    return refusal("tempo/unreadable");
  }
  const { [FETCHED]: _, ...rest } = c as MppCredential & { [FETCHED]?: unknown };
  const fetched = { transaction: hash as Hex, blockNumber: receipt.blockNumber, logs: receipt.logs, raw, ...(at === undefined ? {} : { timestamp: at.timestamp }) };
  return { ...rest, [FETCHED]: fetched };
}

/**
 * `advertise` for `pairing`: the offer must name it (`pairingsOf`, else `mpp/not-this-pairing`), and on pull name
 * `supportedModes: ["pull"]` (else `mpp/modes-not-pull`); every offer names `feePayer`, `true` or `false` (else
 * `mpp/fee-payer-unnamed`): the challenge as issued, which the ATR's binding slot holds, fixes who pays the fee, the
 * payer signing with the fee payer's slot open. Then `placeSplit` at the challenge's position.
 */
function advertiseAs(pairing: SplitId) {
  return (
    doc: readonly MppChallenge[],
    h: AtrHash,
    link: string,
    offer: MppChallenge,
    position: number | null,
    act?: Act,
    agreementUrl?: string,
  ): MppChallenge[] | Refusal => {
    const pairings = pairingsOf(offer);
    if (isRefusal(pairings)) return pairings;
    if (!pairings.includes(pairing as MppPairingId) || position === null) return refusal("mpp/not-this-pairing");
    const details = detailsOf(offer);
    if (typeof details["feePayer"] !== "boolean") return refusal("mpp/fee-payer-unnamed");
    const modes = details["supportedModes"];
    if (pairing === PULL && !(Array.isArray(modes) && modes.length === 1 && modes[0] === "pull")) {
      return refusal("mpp/modes-not-pull");
    }
    return placeSplit(doc, h, link, offer, position, act, agreementUrl);
  };
}

function detailsOf(offer: MppChallenge): { [k: string]: Json } {
  const md = decodeObject(offer.request)?.["methodDetails"];
  return isObject(md) ? (md as { [k: string]: Json }) : {};
}

// ── The read.

/**
 * Whether a landed transaction is the payment presented (`read-status`, `presented`): `yes` where the fields
 * its sender signed, hashed as `expiringNonceHash` hashes them, equal the presented transaction's (on push, where it is
 * the transaction the credential names), `no` where they differ, and `unshown` where its signed bytes could not be read.
 */
export function presentedOf(ref: TempoSplitRef, landed: { transaction: Hex; signed: Hex | undefined }): "yes" | "no" | "unshown" {
  if (ref.named !== undefined) return sameBytes(landed.transaction, ref.named) ? "yes" : "no";
  if (landed.signed === undefined) return "unshown";
  return sameBytes(landed.signed, ref.signed) ? "yes" : "no";
}

function isRef(r: unknown): r is TempoSplitRef & TempoSplitLanded {
  if (!isObject(r)) return false;
  const nonce = r["nonce"];
  return (
    typeof r["network"] === "string" &&
    /^eip155:[1-9][0-9]*$/.test(r["network"]) &&
    isAddress(r["payer"]) &&
    isAddress(r["payee"]) &&
    isAddress(r["currency"]) &&
    normalHash(r["h"]) !== null &&
    normalHash(r["signed"]) !== null &&
    (r["validBefore"] === undefined || (typeof r["validBefore"] === "string" && /^[0-9]{1,20}$/.test(r["validBefore"]))) &&
    isObject(nonce) &&
    typeof nonce["key"] === "string" &&
    /^[0-9]{1,78}$/.test(nonce["key"]) &&
    // An expiring nonce is bounded by its `validBefore`, which `bound` requires (`signedSplit`).
    (r["validBefore"] !== undefined || BigInt(nonce["key"]) !== EXPIRING_NONCE_KEY) &&
    typeof nonce["value"] === "string" &&
    /^[0-9]{1,78}$/.test(nonce["value"]) &&
    (r["named"] === undefined || normalHash(r["named"]) !== null) &&
    (r["transaction"] === undefined || normalHash(r["transaction"]) !== null) &&
    startOf(r) !== null
  );
}

const isBlock = (v: unknown): v is bigint => typeof v === "bigint" && v >= 0n;

/**
 * The `status` of both forms (profile `mpp/charge/tempo/split-memo`, rules 9 to 15; `read-status`), at the one mark
 * `finalized`: a query asking any other finality is `unreadable`, `unparseable`.
 *
 * The value: the transaction's nonce, read by its nonce key (`readValue`) at the `finalized` block and at the latest,
 * each at the last block below the signed `validBefore` where the head is at or past it. On pull the reference holds
 * it; on push it is read from the signed bytes the endpoint returns for the named transaction
 * (`eth_getRawTransactionByHash`), which must hash to that name (else `unparseable`), and where the endpoint returns
 * none, `null` or empty, the read holds no value. Signed bytes whose read depends on the block that includes them
 * (`readsByInclusion`, a keychain signature of type `0x03`) are read at the timestamp of the block their receipt names
 * (`inclusionIn`), and by the rule in force now where the endpoint holds no receipt for them.
 *
 * The search for H reads, from the caller's search position, else the block after the position at issue the reference
 * states (`position`, which `reference` takes from the challenge the payment answers), else block 0, to the latest
 * head, in pages of at most 10,000 blocks halved for a range the endpoint refuses or times out on, each kept as it is
 * read, at most 8 pages a call (`search`): `currency`'s `TransferWithMemo` logs with the payer as sender and H as memo,
 * and the receive-policy guard's `TransferBlocked` logs whose token topic is `currency`, each receipt decoded
 * (`heldTransferOf`) and kept where its token is `currency`, its originator the payer and its memo H, one that does not
 * decode being an item the search could not decode, which it names and reads on past (read-status rule 19); and, on a
 * 2D nonce lane, the nonce precompile's `NonceIncremented` of the payer's lane, the use whose lane nonce after it is
 * the value's plus one (`takesLane`) being the transaction that took the value. Each filter names its contract, so an
 * endpoint that refuses a filter naming none serves the search; and the search on `currency` is the whole search for H,
 * the pairing's carrier being a `transferWithMemo` call to `currency` (`signedSplit`), which logs at `currency` or,
 * held, in the guard's receipt naming it. Each transaction found, the act's own where the caller gives it or the
 * credential names it, the one the search position carries (`found`), and, where the search read whole to the latest
 * head met none that took the value though it reads consumed, the one found in the first block it reads consumed at,
 * read down from that block (`consumerOf`), is read whole: one the search met whose signed bytes or receipt logs do not
 * decode is named among the undecoded items. The act's own and the carried one are read by their hash before the pages,
 * moving the search nowhere: a read of one that does not complete, a receipt the endpoint does not hold for the carried
 * one (`history-gap`; the act's own, its receipt not held, has not landed), or bytes or logs that do not decode
 * (`unparseable`), is one no call passes by moving the search on, and the answer is `unreadable` by its reason unless
 * what was read settles the act or finds it below the mark. A position at issue above the final head the reader serves
 * is a range the reader has not reached (`start` `above-head`): the read makes no search from it, an act carrying H the
 * reads by hash found standing, and answers otherwise `pending`, `search-incomplete`, with range left, the search
 * position given returned as it was given. The block at the position, by which the read shows the history, is held to
 * the hash the position states (`historyAt`): under another, the read proves nothing from the position, an act it finds
 * standing, and answers otherwise `unreadable`, `position-mismatch`. A node whose latest head is below the block before
 * the search position's, the position at issue at or below its final head, is one behind the search's own position,
 * `history-gap`, as a read by hash that fails is. The walk that finds the consumer (`consumerOf`) keeps its progress in
 * the search position (`EvmCursor.walk`, of `nonce`), resumed by the next call, and is judged by its own position: a
 * read of it that fails, a transaction of the consuming block whose signed bytes the node does not return, or the
 * consumer's own read failing, ends it, `unreadable` by its reason where it ends it at the walk position the call began
 * from, unless what was read decides the answer, and `pending`, `search-incomplete`, at the walk's new position where
 * it moved the walk on. A walk of another value than `nonce` is `unreadable`, `unparseable`. Whatever else ends the
 * search keeps what was read (read-status rule 19): a read that fails or answers out of the reader's form, or a receipt
 * the endpoint does not hold for a transaction the search met or a transaction it does not return whose receipt it
 * returned (`history-gap`), holds the search at the block the search met that transaction in; where it so ended the
 * search at the position the call began from, the search not having moved on, the answer is `unreadable` by that read's
 * reason unless what was read decides it; a first page that fails is `unreadable` by its reason. The position answered
 * is the block the search stopped at, or, read whole to the latest head, the block after the final head, so that the
 * next call reads again every block above the final mark; it carries the span the endpoint last answered, the
 * transaction that took the value where it lies below that block, and, as `decide` writes them, the items the search
 * could not decode. Each is classed against the reference: its sender against the payer and the payee; whether it
 * carries H, and in which token (a succeeded one by a `TransferWithMemo` from the payer with memo H, by the token that
 * logged it, or a guard receipt naming the payer and H, by the token it names; a failed one by a `transferWithMemo`
 * call whose memo is H, by the contract it calls); the transfers it made from the payer, each by its `Transfer` log
 * with its token, recipient, amount and the log's place, read from every log of the receipt whatever contract logged
 * it, a held transfer recorded as moved to the guard; the account it names (a failed one's by the recipients of the
 * transfers it signed, since it moved nothing); whether it took the act's value; whether it is the payment presented;
 * whether it is an act the caller gave by its reference. A Tempo transaction that carries H in no transfer of
 * `currency` is of another kind, which `bound` never takes; so is a transaction of another type, but one whose signed
 * bytes decode (`evmTransaction`), hold H and succeeded with its sender's transfer carrying H in `currency`, which the
 * push form's `bound` takes as it landed (`landedSplit`), its sender read from those bytes. Every act of the payer that
 * meets every test of the act asked about is that act, under whatever nonce it spends (read-status rules 7 and 15), and
 * the answer is `decide`'s, which settles on one by rule 15's one order: the transaction the credential or the caller
 * names, then the payment presented, then the first that landed.
 *
 * The pages are a log listing and prove no absence (read-status rule 25). From the first call that reads, at the final
 * mark, that the instrument presented can land no more, whatever its pages read or failed to read, where the reference
 * states a position at issue, it walks the blocks (the profile `eip155-block-walk`; `walkBlocks`) through a reader with
 * `headers`, `blockReceipts` and `raw`, from the block after that position, whose hash it holds to the one the position
 * states, to its end, the latest head of that call (`EvmProof.end`), over the pages' filters, each fixed by the reference, keeping a log as the pages keep it;
 * each transaction it keeps is read whole by what the walk met of it alone (`walkMet`), the receipt the walk held whole
 * to its block's header and the signed bytes it held to the hash, one read by its hash before the search read again so,
 * and the pages' row of one they placed in the blocks the walk read that the walk did not meet dropped (`walkCovers`).
 * A transaction its receipt read by its hash alone places, the walk not having met it, is held to what the call read of
 * the chain by the walk's one rule (`notMet`), with or without the walk, and one that does not hold decides nothing.
 * Read whole, every transaction it met read and the walk to the consumer at no fault, the walk proves absence
 * (`proven`), and the read answers `failed` as read-status rules 24 and 25 state. Once begun it is the search a `failed`
 * rests on (`EvmCursor.proof`), read first in each call, the pages read beside it from where they stood to the latest
 * head: a walk position that did not begin at the block after the position at issue, or walks other filters, another H,
 * another payment presented or bound, or from a block of another hash, or whose end was edited, is `unreadable`,
 * `unparseable`, before anything is read, and the walk is held at the block of a transaction it met and
 * could not read, or met above the final head. A node that refuses the walk's reads cannot finish it: a call whose walk
 * moves nowhere answers `unreadable` by the refused read's reason where the pages beside it moved nowhere either, and
 * otherwise `pending`, `search-incomplete`, with range left only while the pages have it. Where the reference states
 * no position the read has none (`start` `none`, read-status rule 18): it makes no walk, and its pages read from block
 * 0 to the latest head, every block of the chain in pages of at most 10,000 blocks, at most 8 a call, read across
 * calls; where it would answer `failed`, `not-found` or `history-gap` it answers `pending`, `absence-unproven`. Every
 * `failed` answer states as `through` the lower of the walk's end and the final head. A position at issue past the
 * instrument's `validBefore` answers `failed`, `before-position`, naming no transaction, through the head that answer
 * states, where the read would answer `failed` (`pastLapse`).
 */
async function splitStatus(
  ref: TempoSplitRef & TempoSplitLanded,
  reader: TempoSearchReader,
  query: TempoSplitQuery,
): Promise<TempoSplitStatus> {
  // The read starts from the position at issue the reference states, and from nothing the caller's query holds; a
  // reference whose position is out of form is `unparseable` (`isRef`).
  const start = startOf(ref) ?? undefined;
  const q = fromReference(query, start);
  // The instrument's bound, its `validBefore`, as the read holds it: a position at issue past it answers by the
  // pairing's own lapse reading (`pastLapse`; mpp-charge-tempo-split-memo.md rule 13, under read-status rule 28).
  const lapse: { bound?: bigint | null; time?: bigint } = {};
  return pastLapse(decide(await splitFacts(ref, reader, q, lapse), q, LEDGER), lapse.time, lapse.bound, "finalized");
}

const MARKS: readonly EvmMark[] = ["latest", "safe", "finalized"];
const LEDGER = {
  coverage: "full" as const,
  final: "finalized" as EvmMark,
  markOrder: (a: EvmMark, b: EvmMark) => MARKS.indexOf(a) - MARKS.indexOf(b),
  positionOrder: (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0),
};

const isHead = (h: unknown): h is Head => isObject(h) && isBlock(h["number"]) && isBlock(h["timestamp"]);

async function splitFacts(
  ref: TempoSplitRef & TempoSplitLanded,
  reader: TempoSearchReader,
  query: SplitDecideQuery,
  lapse: { bound?: bigint | null; time?: bigint },
): Promise<Facts<bigint, EvmMark, EvmCursor>> {
  const nothing = (unreadable: UnreadableReason): Facts<bigint, EvmMark, EvmCursor> => ({
    unreadable,
    seen: [],
    search: { whole: false },
    history: false,
  });
  if (!isRef(ref) || !isObject(query)) return nothing("unparseable");
  if (query.search !== undefined && (!isEvmCursor(query.search) || (query.search.walk !== undefined && query.search.walk.of !== "nonce"))) {
    return nothing("unparseable");
  }
  if (query.finality !== "finalized") return nothing("unparseable");
  if (!isObject(reader)) return nothing("transport");
  if (reader.network !== ref.network) return nothing("chain-mismatch");
  // The search's filters, fixed by the reference alone: `currency`'s `TransferWithMemo` of the payer carrying H, the
  // receive-policy guard's `TransferBlocked` of `currency`, and, on a 2D nonce lane, the nonce precompile's
  // `NonceIncremented` of the payer's lane. Every filter names a contract: the pairing's carrier being a
  // `transferWithMemo` call to `currency`, which logs at `currency` or, held, in the guard's receipt naming it, the
  // search on it is the whole search for H.
  const h = normalHash(ref.h)! as Hex;
  const currency = ref.currency.toLowerCase() as Hex;
  const lane = laneFilter({ sender: ref.payer.toLowerCase() as Hex, key: BigInt(ref.nonce.key) });
  const filters: readonly WalkFilter[] = [
    { address: currency, topics: [TRANSFER_WITH_MEMO_TOPIC, hexOf(addressWord(ref.payer)), null, h] },
    { address: RECEIVE_POLICY_GUARD, topics: [TRANSFER_BLOCKED_TOPIC, hexOf(addressWord(currency))] },
    ...(lane === undefined ? [] : [lane]),
  ];
  // The block walk (the profile `eip155-block-walk`), from the block after the position at issue, through a reader with
  // `headers`, `blockReceipts` and `raw`; a walk position given that is not this search's is refused before anything is
  // read.
  const issued = query.after === undefined ? undefined : ref.position!;
  const plan = tempoWalk(reader, ref.network, h, issued, filters, query.search, [ref.signed, ref.named ?? "0x", bindWord(ref.validBefore === undefined ? undefined : BigInt(ref.validBefore))]);
  if (plan === "unparseable") return nothing("unparseable");
  // The reads before the search: a failure there is unreadable by its reason.
  let final: Head;
  let latest: Head;
  let history = true;
  let v: TempoValue | undefined;
  let read: Awaited<ReturnType<typeof readValue>> | undefined;
  const lo = query.after ?? 0n;
  const start = query.search?.block ?? plan.start;
  // Whether the block the reader serves at the position at issue has another hash than the position states: the read
  // then proves nothing from it (`Facts.start` `mismatch`).
  let mismatch = false;
  try {
    const f = await reader.block("finalized");
    const l = await reader.block("latest");
    if (!isHead(f) || !isHead(l)) return nothing("unparseable");
    final = f;
    latest = l;
    const shown = await historyAt(reader, issued, start < latest.number ? start : latest.number, final.number);
    if (shown === "unparseable") return nothing("unparseable");
    ({ history, mismatch } = shown);
    if (shown.time !== undefined) lapse.time = shown.time;
    // The value.
    if (ref.named !== undefined) {
      const raw = await reader.raw(ref.named);
      const wire = raw === null ? undefined : bytesOf(raw);
      if (raw !== null && wire === undefined) return nothing("unparseable");
      // No signed bytes, `null` or empty, is the endpoint holding none: the read then holds no value.
      if (wire !== undefined && wire.length > 0) {
        if (!sameBytes(keccakHex(wire), ref.named)) return nothing("unparseable");
        // Read as the block that includes it reads it, where that block decides the read (`readsByInclusion`): by
        // its receipt's block; one whose receipt the endpoint does not hold has not landed, and is read by the rule in
        // force now.
        let at: Inclusion | undefined;
        if (readsByInclusion(wire, ref.network)) {
          const receipt: EvmReceipt | null = await reader.receipt(ref.named);
          if (receipt !== null && (!isObject(receipt) || !namesAsked(receipt.transactionHash, ref.named) || !isBlock(receipt.blockNumber))) {
            return nothing("unparseable");
          }
          at = receipt === null ? undefined : await inclusionIn(reader, receipt.blockNumber)(wire);
        }
        const value = tempoValueOf(wire, at) ?? landedValueOf(wire);
        if (value === undefined) return nothing("unparseable");
        v = { ...value, transaction: normalHash(ref.named)! as Hex };
      }
    } else {
      v = {
        sender: ref.payer,
        key: BigInt(ref.nonce.key),
        nonce: BigInt(ref.nonce.value),
        signed: ref.signed,
        validBefore: ref.validBefore === undefined ? null : BigInt(ref.validBefore),
        ...(ref.transaction === undefined ? {} : { transaction: normalHash(ref.transaction)! as Hex }),
      };
    }
    if (v !== undefined) lapse.bound = v.validBefore;
    // A value read below the latest head needs the endpoint to hold that block's state, which a header it serves does
    // not show: a failed read there answers history-gap, unless the reader names the failure another reason.
    try {
      read = v === undefined ? undefined : await readValue(v, reader, final, latest, lo);
    } catch (e) {
      if (!history || (!(e instanceof ReaderError) && final.number < latest.number)) return nothing("history-gap");
      throw e;
    }
  } catch (e) {
    return nothing(rejected(e));
  }
  // What every answer from here states beside what it read: the history as shown; `through`, the final head, which a
  // `failed` answer states (read-status rule 25), the walk's end where that is lower (`compose`); and, where the
  // reference states no position, that the read has none (`start` `none`): it makes no walk, and its pages, from block 0,
  // prove no absence (read-status rule 18); or, where the block at the position has another hash, `mismatch`.
  const reached = {
    history,
    through: final.number,
    ...(query.after === undefined ? { start: "none" as const } : mismatch ? { start: "mismatch" as const } : {}),
  };
  const seen: Seen<bigint, EvmMark>[] = [];
  // Each receipt read by its transaction's hash that a transaction was classed by, by that hash in lowercase; one classed
  // by the receipt the walk held whole to its block's header is not in it (`placeByHash`, `notMet`).
  const placed = new Map<string, EvmReceipt>();
  // The value as read, to which such a receipt is held.
  const valueAt: ValueAt | undefined =
    read === undefined
      ? undefined
      : { final: { block: read.at.final, consumed: read.value.consumed }, latest: { block: read.at.latest, consumed: read.value.head.consumed } };
  // Each transaction classed by its receipt read by its hash, which the walk did not meet, held to what the call read of
  // the chain, with or without the walk (`notMet`, the profile `eip155-block-walk` rule 8): one that does not hold is set
  // aside (`setAside`) and decides nothing; what it does to the search is the caller's.
  const aside: Seen<bigint, EvmMark>[] = [];
  const notHeld = async (walk?: { readonly walked: BlocksWalked; readonly carried?: EvmProof; readonly reader?: EvmBlockReader }): Promise<NotMet[]> => {
    const off = await notMet(placed, seen, { start: plan.start, latest: latest.number, ...(valueAt === undefined ? {} : { value: valueAt }), ...walk });
    setAside(seen, off, aside);
    return off;
  };
  // The reads by hash before the search, which no call passes by moving the search on: the act's own transaction,
  // where the caller gives it or the credential names it, a lookup the reference names; the transaction an earlier
  // call met that took the value (`found`), which the range this call resumes from no longer lists, so that every call
  // resuming from that position reads it first; and each act an earlier call found above the final head (`acts`). A
  // read of one that does not complete, a receipt the endpoint does not hold for the carried one (the act's own, its
  // receipt not held, has not landed, and an act carried proves nothing until the final head has passed its block,
  // `carriedActs`), or bytes or logs that do not decode, ends the search at the position the call began from: the answer
  // is `unreadable` by its reason unless what was read decides it (read-status rule 19).
  const own = [ref.named, ref.transaction].flatMap((t) => (t === undefined ? [] : [normalHash(t)! as Hex]));
  const carried = query.search?.found;
  const acts = query.search?.acts ?? [];
  const byHash: { transaction: Hex; own?: true; act?: true }[] = own.map((t) => ({ transaction: t, own: true as const }));
  if (carried !== undefined && !own.some((t) => sameBytes(t, carried))) byHash.push({ transaction: carried });
  for (const a of acts) if (!byHash.some((b) => sameBytes(b.transaction, a.transaction))) byHash.push({ transaction: a.transaction, act: true });
  for (const item of byHash) {
    if (seen.some((x) => sameBytes(x.transaction, item.transaction))) continue;
    const r = await readWhole(ref, v, reader, query, item.transaction, final.number, placed);
    const why: UnreadableReason | undefined =
      r === "missing" ? (item.own === true || item.act === true ? undefined : "history-gap") : r === "undecodable" ? "unparseable" : "failed" in r ? r.failed : undefined;
    if (why !== undefined) {
      await notHeld();
      return {
        seen,
        ...(read === undefined ? {} : { value: read.value }),
        search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
        ended: why,
        ...reached,
      };
    }
    // The transaction the credential or the caller names is marked as soon as it is read, so that every answer, one that
    // ends the search included, settles on it by read-status rule 15's one order.
    if (r !== "missing") seen.push(item.own === true ? { ...(r as Seen<bigint, EvmMark>), referenced: true } : (r as Seen<bigint, EvmMark>));
  }
  // A position at issue above the final head the reader serves is a range the reader has not reached, not history it
  // lacks (read-status rules 4, 18 and 19): the read makes no search from it, an act the reads by hash found standing,
  // and answers with the whole range left, the search position given returned as it was given.
  if (query.after !== undefined && query.after > final.number) {
    await notHeld();
    return {
      seen,
      ...(read === undefined ? {} : { value: read.value }),
      search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
      ...reached,
      start: "above-head",
    };
  }
  // An endpoint whose latest head is below the block before the search position's, the position at issue being at or
  // below its final head, is a node behind the search's own position: it does not hold what the search asks, and ends
  // the search where the call began, `history-gap`, never a range read whole with nothing in it (read-status rule 19).
  if (start > latest.number + 1n) {
    await notHeld();
    return {
      seen,
      ...(read === undefined ? {} : { value: read.value }),
      search: { whole: false, ...(query.search === undefined ? {} : { at: query.search }) },
      ended: "history-gap",
      ...reached,
    };
  }
  const hits: { transaction: Hex; block: bigint; walked?: true; read?: true }[] = [];
  // The items the search met and could not decode, each with the block it met them in, by which they are named in the
  // order the search meets them: the search reads on past each, and none holds its position (read-status rule 19).
  // `listed` is one the pages met: under the block walk, which meets every one up to its end itself, it is no item of
  // the search.
  const undecoded: { transaction: Hex; block: bigint; listed?: boolean }[] = [];
  // What the search keeps of a log it meets: a `TransferWithMemo` of the payer carrying H; a held transfer whose guard
  // receipt names `currency`, the payer and H, one whose receipt does not decode being an item the search could not
  // decode (`heldTransferOf`); on a 2D nonce lane, the use of the payer's lane that took the value (`takesLane`).
  const kept = (l: EvmLogEntry): "hit" | "undecoded" | undefined => {
    if (sameBytes(l.address, NONCE_PRECOMPILE)) return v !== undefined && takesLane(v, l) ? "hit" : undefined;
    if (sameBytes(l.topics[0], TRANSFER_WITH_MEMO_TOPIC)) return "hit";
    const r = heldTransferOf(l.data);
    if (r === undefined) return "undecoded";
    return sameBytes(r.token, currency) && sameBytes(r.originator, ref.payer) && sameBytes(r.memo, h) ? "hit" : undefined;
  };
  // Each log the search kept, by its transaction, at the lowest block it met it in; `walked`, met by the block walk.
  const meet = (entries: readonly EvmLogEntry[], walked: boolean): void => {
    for (const l of entries) {
      const tx = normalHash(l.transactionHash)! as Hex;
      const k = kept(l);
      if (k === "undecoded") {
        if (!undecoded.some((u) => sameBytes(u.transaction, tx))) undecoded.push({ transaction: tx, block: l.blockNumber, listed: !walked });
      } else if (k === "hit") {
        const met = hits.find((x) => sameBytes(x.transaction, tx));
        if (met === undefined) hits.push({ transaction: tx, block: l.blockNumber, ...(walked ? { walked: true as const } : {}) });
        else if (walked && met.walked !== true) {
          // Met by the pages before the walk began in this call: read again by what the walk met of it.
          met.walked = true;
          delete met.read;
        }
      }
    }
    hits.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
  };
  // Whatever ends the search keeps what was read (read-status rule 19): the search is held at the block of the item it
  // was reading; the reason kept is that of the read at the lowest such block, the first there.
  // One the pages met holds the pages alone (`held`), and one the walk met the walk (`heldWalk`).
  let held: { block: bigint; why: UnreadableReason } | undefined;
  let heldWalk: { block: bigint; why: UnreadableReason } | undefined;
  const hold = (why: UnreadableReason, at: bigint, byWalk = false): void => {
    if (byWalk) {
      if (heldWalk === undefined || at < heldWalk.block) heldWalk = { block: at, why };
    } else if (held === undefined || at < held.block) held = { block: at, why };
  };
  // Each transaction the search met, read whole. A receipt the endpoint does not hold for one the search met (as where
  // its logs and its receipts are answered by backends at different heads) is the node not holding what its own listing
  // names, and the search ends there, so that the next call reads it again (read-status rule 19); one whose signed
  // bytes or receipt logs do not decode is named and read past. One the block walk met is classed by what the walk met
  // of it alone (`walkMet`): the receipt the walk held whole to its block's header and the signed bytes it held to the
  // hash; and so is classed again where a read by its hash classed it before the search.
  const readHits = async (): Promise<void> => {
    for (const item of hits) {
      if (item.read === true) continue;
      item.read = true;
      const met = item.walked === true ? walkMet(walked, item.transaction) : undefined;
      const known = seen.findIndex((x) => sameBytes(x.transaction, item.transaction));
      if (known !== -1 && met === undefined) continue;
      const r = await readWhole(ref, v, reader, query, item.transaction, final.number, placed, met);
      if (r === "missing") hold("history-gap", item.block, met !== undefined);
      else if (r === "undecodable") {
        if (!undecoded.some((u) => sameBytes(u.transaction, item.transaction))) undecoded.push({ transaction: item.transaction, block: item.block, listed: met === undefined });
      } else if ("failed" in r) hold(r.failed, item.block, met !== undefined);
      else if (known !== -1) seen[known] = r;
      else seen.push(r);
    }
  };
  // The search: the block walk the position given carries, first, from its own position, so that pages that are slow,
  // narrow or refused take nothing from it; then the pages the EVM reads share (`search`), a page halved for a range the
  // endpoint refuses or times out on, from where they stood to the latest head, or, where the block at the position at
  // issue has another hash than the position states, from the search's start: the read then proves nothing, and an act
  // they find decides. Under the walk, the blocks it has read are its own.
  const entry = (e: EvmLogEntry): boolean => kept(e) !== undefined;
  const walkAt = { final: final.number, latest: latest.number, entry };
  let walked: BlocksWalked | undefined;
  if (plan.carried !== undefined) {
    walked = await plan.walk!({ ...walkAt, proof: plan.carried });
    meet(walked.entries, true);
    await readHits();
  }
  let listed: { whole: boolean; at?: bigint; span: bigint } = { whole: false, span: BigInt(SEARCH_PAGE_BLOCKS) };
  // A first page that fails ends the pages where the call began: what was read stands where it decides the answer, as
  // an act already read is never hidden by a failure after it (read-status rule 19).
  let listStop: UnreadableReason | undefined;
  const found = await search(reader, filters, mismatch || walked?.mismatch === true ? plan.start : start, latest.number, query.search?.span === undefined ? {} : { span: query.search.span });
  if ("unreadable" in found) {
    listStop = found.unreadable;
    listed = { whole: false, at: start, span: query.search?.span ?? BigInt(SEARCH_PAGE_BLOCKS) };
  } else {
    listed = found;
    meet(walked === undefined || walked.mismatch ? found.entries : found.entries.filter((e) => e.blockNumber >= walked!.next), false);
  }
  await readHits();
  // The transaction that took the value, where the search read its range to the head and no transaction it read took
  // it: the protocol nonce logs nothing, and a 2D lane's log or an expiring nonce's carrier may lie below the position
  // at issue. Found from the head down (`consumerOf`), it needs the state of the blocks back to that use only. The walk
  // keeps its progress in the search position (`EvmCursor.walk`), from which the next call resumes it, and is judged by
  // its own position: where a read of it ends it at the walk position the call began from, the next call would make that
  // read again and end there, however far the pages moved on with the head, so the answer is `unreadable` by its reason
  // unless what was read decides it; where it moved the walk on, `pending`, `search-incomplete`, at the walk's new
  // position (read-status rule 19). A call that does not reach the walk keeps the walk position given.
  const beganWalk = query.search?.walk;
  let walkTo: EvmWalk | undefined;
  let walk: UnreadableReason | undefined;
  // It begins only from a block at or below the final head, the value read consumed there, so that no reorganisation
  // reaches the bracket it carries.
  const consumedAt = v === undefined || read?.value.consumed !== true ? undefined : read.consumedAt;
  const walks = consumedAt !== undefined && !seen.some((s) => s.consumed);
  const searchedWhole = walked !== undefined ? walked.whole && heldWalk === undefined : listed.whole && held === undefined;
  if (v !== undefined && consumedAt !== undefined && walks && searchedWhole) {
    const c = await consumerOf(v, reader, consumedAt, beganWalk);
    walkTo = c.walk;
    walk = c.why;
    if (c.transaction !== undefined && !seen.some((x) => sameBytes(x.transaction, c.transaction!))) {
      const r = await readWhole(ref, v, reader, query, c.transaction, final.number, placed);
      if (r === "missing") walk = "history-gap";
      else if (r === "undecodable") walk = "unparseable";
      else if ("failed" in r) walk = r.failed;
      else {
        seen.push(r);
        walkTo = undefined;
      }
    } else if (c.transaction !== undefined) walkTo = undefined;
  } else if (walks) walkTo = beganWalk;
  // The position the search answers, and what it proves. The pages' position is the block they stopped at, never past
  // the block after the final head, or, read whole to the latest head, that block, so that the next call reads again
  // every block above the final mark; the walk carries its own position (`EvmCursor.proof`): where it stopped, or, where
  // earlier, the block of a transaction it met that the read could not read, or of one it met above the final head,
  // which the next call meets again, a lookup by hash that missed it in this call being able to miss it in the next.
  const resume = final.number + 1n > start ? final.number + 1n : start;
  const capped = listed.at !== undefined && listed.at > resume;
  const reach = listed.whole || capped ? resume : (listed.at ?? start);
  // Each transaction classed by its receipt read by its hash, which the walk did not meet, held to what the call read of
  // the chain (`notMet`, the profile `eip155-block-walk` rule 8): one that does not hold is set aside and decides nothing.
  // One out of form at a block the walk read in the call also holds the walk at that block (read-status rule 19), and one
  // that does not hold to a block an earlier call's walk read ends the search where the call began, a fault no call
  // passes by moving the search on (`stale`).
  let stale: UnreadableReason | undefined;
  const judge = async (): Promise<void> => {
    const blocks = walked === undefined ? undefined : { walked, ...(plan.carried === undefined ? {} : { carried: plan.carried }), ...(plan.reader === undefined ? {} : { reader: plan.reader }) };
    for (const o of await notHeld(blocks)) {
      if (o.by === "walk") hold(o.why, o.block, true);
      else if (o.by === "earlier") stale ??= o.why;
      else if (o.by === "held") {
      // Held to the root of a block an earlier call's walk read: classed again by that block's receipt and the signed
      // bytes held to the hash alone, as a transaction the walk met is; a read of it that fails ends the search where the
      // call began, the block lying below where this call's walk began.
        const hash = (seen.find((s) => sameBytes(s.transaction, o.transaction))?.transaction ?? o.met.receipt.transactionHash) as Hex;
        for (let i = seen.length - 1; i >= 0; i--) if (sameBytes(seen[i]!.transaction, o.transaction)) seen.splice(i, 1);
        for (let i = undecoded.length - 1; i >= 0; i--) if (sameBytes(undecoded[i]!.transaction, o.transaction)) undecoded.splice(i, 1);
        const r = await readWhole(ref, v, reader, query, hash, final.number, placed, o.met);
        if (r === "missing") stale ??= "history-gap";
        else if (r === "undecodable") stale ??= "unparseable";
        else if ("failed" in r) stale ??= r.failed;
        else seen.push(r);
      }
    }
  };
  const compose = (): Facts<bigint, EvmMark, EvmCursor> => {
    const at = held !== undefined && held.block < reach ? held.block : reach;
    const proof: EvmProof | undefined =
      walked === undefined
        ? undefined
        : walked.at(
            walkHold(
              heldWalk?.block,
              hits.filter((x) => x.walked === true).map((x) => x.block),
              final.number,
            ),
          );
    const whole = (walked !== undefined ? walked.whole && heldWalk === undefined : listed.whole && held === undefined) && walk === undefined && stale === undefined;
    undecoded.sort((a, b) => (a.block < b.block ? -1 : a.block > b.block ? 1 : 0));
    // Where the read finds more than one act asked about, under whatever nonce, `decide` settles on one of them by
    // read-status rule 15's one order, which the read does not choose for: it marks the transaction the credential or the
    // caller names (`referenced`), and keeps the transactions by position, the lowest first.
    const isOwn = (x: Seen<bigint, EvmMark>): boolean => own.some((t) => sameBytes(t, x.transaction));
    for (let i = 0; i < seen.length; i++) if (isOwn(seen[i]!)) seen[i] = { ...seen[i]!, referenced: true };
    seen.sort((a, b) => (a.position! < b.position! ? -1 : a.position! > b.position! ? 1 : 0));
    // The position carries the transaction that took the value where it lies below it, so the next call reads it again:
    // under the walk, below its next block and at or below the final head too, one above it being met again by the walk.
    const walkPassed = proof === undefined ? 0n : proof.next <= final.number ? proof.next : final.number + 1n;
    const passed = at < walkPassed ? walkPassed : at;
    const consumer = seen.find((s) => s.consumed && s.position! < passed)?.transaction as Hex | undefined;
    // The span the endpoint last answered.
    const span = listed.span;
    // Each act found above the final head, and each the position given carries that is lost (`carriedActs`).
    const kept = carriedActs(seen, query.act, final.number, acts, placed);
    const position: EvmCursor = {
      block: at,
      ...(consumer === undefined ? {} : { found: consumer }),
      ...(span !== undefined && span < BigInt(SEARCH_PAGE_BLOCKS) ? { span } : {}),
      ...(walkTo === undefined ? {} : { walk: walkTo }),
      ...(proof === undefined ? {} : { proof }),
      ...(kept.acts.length === 0 ? {} : { acts: kept.acts }),
    };
    // A read that ended the search where the call began, the position answered not past the one it began from: the next
    // call would make the reads this one made and end where it did, so the answer is `unreadable` by that read's reason
    // unless what was read decides it (read-status rule 19). A read of the consumer walk is judged by its position
    // alone, and so is the block walk's, however far the pages moved on; one that read on from `settled` after a
    // reorganisation read nothing that failed at the position it began from. A page that ended the pages where the call
    // began ends no `failed`, which rests on the walk and not on them.
    const began = { block: start, ...(beganWalk === undefined ? {} : { walk: beganWalk }), ...(plan.carried === undefined ? {} : { proof: plan.carried }) };
    const moved = movedOn(position, began);
    // A block walk that moved nowhere in this call, refused at the block it held, ends the search only where the pages
    // moved nowhere either; and the answer has range left only while the pages have it.
    const walkRefused =
      walked !== undefined && !walked.restarted && !proofMovedOn(proof, plan.carried)
        ? heldWalk !== undefined && heldWalk.block === proof!.next
          ? heldWalk.why
          : (walked.failed ?? heldWalk?.why)
        : undefined;
    const ended =
      stale !== undefined
        ? stale
        : walk !== undefined && !walkMovedOn(walkTo, beganWalk)
          ? walk
          : pagesMovedOn(position, began)
            ? undefined
            : walkRefused;
    const pageStop = moved ? undefined : (listStop ?? held?.why);
    // Whether the pages have range left that a call made at once reads: not where they read the most a call reads from
    // the block after the final head, which the next call reads again (read-status rule 13).
    const pagesLeft = !(listed.whole && held === undefined) && !(capped && at === start);
    // The block walk read whole, every transaction it met read, proves absence (read-status rule 25), but not while an
    // act an earlier call found is lost (`carriedActs`); the pages, a listing of logs, prove none.
    const proven = walked !== undefined && whole && !kept.lost;
    const items = undecoded.filter((u) => walked === undefined || u.listed !== true);
    const of = (end: UnreadableReason | undefined): Facts<bigint, EvmMark, EvmCursor> => ({
      // Every act of the payer that meets every test of the act asked about is that act, under whatever nonce it spends
      // (read-status rules 7 and 15), in the order above.
      seen,
      ...(read === undefined ? {} : { value: read.value }),
      search: {
        whole,
        at: position,
        ...(proven ? { proven } : {}),
        ...(walked !== undefined ? { rangeLeft: (!whole && walkRefused === undefined) || pagesLeft } : capped && at === start ? { rangeLeft: false } : {}),
      },
      ...(items.length === 0 ? {} : { undecoded: items.map((u) => ({ transaction: u.transaction })) }),
      ...(end === undefined ? {} : { ended: end }),
      ...reached,
      ...(walked !== undefined && walked.end < final.number ? { through: walked.end } : {}),
      ...(walked?.mismatch === true ? { start: "mismatch" as const } : {}),
    });
    if (ended !== undefined || pageStop === undefined) return of(ended);
    const answer = of(undefined);
    return walked !== undefined && decide(answer, query, LEDGER).state === "failed" ? answer : of(pageStop);
  };
  await judge();
  const facts = compose();
  // The walk begins in the first call that reads, at the final mark, that the instrument presented can land no more:
  // the value consumed there, or its bound passed there and the value unconsumed at both heads, whatever the pages read
  // or failed to read, but where they found an act that decides the answer. It reads from the block after the position
  // at issue to the latest head of this call, its end from here on (`EvmProof.end`), within the calls one call may make,
  // and from then on is the search a `failed` rests on (`EvmCursor.proof`). A transaction it meets is read and classed
  // as the pages' are.
  const dead = read !== undefined && (read.value.consumed || (read.value.lapsed && read.value.mark === "finalized" && !read.value.head.consumed));
  if (plan.walk === undefined || walked !== undefined || !dead || mismatch) return facts;
  const answer = decide(facts, query, LEDGER);
  if (answer.state === "settled" || (answer.state === "pending" && answer.reason === "below-mark")) return facts;
  walked = await plan.walk(walkAt);
  // What the rule set aside before the walk is put back and held again once the walk has read (`setAside`).
  seen.push(...aside.splice(0));
  // The walk is the search for the blocks it read (the profile eip155-block-walk, rule 8): every transaction the pages
  // met in them, or that the walk met wherever the pages placed it (`walkCovers`), is set aside, its rows and the item
  // the pages could not decode dropped with it, and the walk's entries meet it again, classed by what the walk met of
  // it; one the walk did not meet, as one a stale backend's listing names and no block holds, is dropped. The
  // transactions read by their hash before the search keep what those reads gave, which the walk's classing replaces
  // where the walk met them.
  const over = walked;
  const byItsHash = (t: Hex): boolean => byHash.some((b) => sameBytes(b.transaction, t));
  for (let i = hits.length - 1; i >= 0; i--) {
    const x = hits[i]!;
    if (!walkCovers(over, x.transaction, x.block)) continue;
    hits.splice(i, 1);
    if (!byItsHash(x.transaction)) for (let j = seen.length - 1; j >= 0; j--) if (sameBytes(seen[j]!.transaction, x.transaction)) seen.splice(j, 1);
  }
  for (let i = undecoded.length - 1; i >= 0; i--) {
    const u = undecoded[i]!;
    if (walkCovers(over, u.transaction, u.block) && !byItsHash(u.transaction)) undecoded.splice(i, 1);
  }
  meet(walked.entries, true);
  await readHits();
  await judge();
  return compose();
}

/** The recipient of a `transfer` or `transferWithMemo` call, or undefined for any other input. */
function recipientOf(input: Uint8Array): Hex | undefined {
  const selector = input.length >= 4 ? hexOf(input.subarray(0, 4)) : undefined;
  const ok = (selector === TRANSFER_SELECTOR && input.length === 68) || (selector === TRANSFER_WITH_MEMO_SELECTOR && input.length === 100);
  if (!ok || input.subarray(4, 16).some((x) => x !== 0)) return undefined;
  return hexOf(input.subarray(16, 36));
}

/**
 * The signed bytes of `transaction` read by its hash (`eth_getRawTransactionByHash`): undefined where the endpoint holds
 * none, `null` or empty, never bytes that do not decode; `failed`, `unparseable`, for an answer that is no bytes, or bytes
 * whose keccak256 is not the hash asked, another transaction's.
 */
async function signedByHash(reader: TempoSearchReader, transaction: Hex): Promise<Uint8Array | undefined | { failed: UnreadableReason }> {
  const raw = await reader.raw(transaction);
  const bytes = raw === null ? undefined : bytesOf(raw);
  if (raw !== null && bytes === undefined) return { failed: "unparseable" };
  if (bytes === undefined || bytes.length === 0) return undefined;
  return sameBytes(keccakHex(bytes), transaction) ? bytes : { failed: "unparseable" };
}

/**
 * One transaction read whole and classed against the reference, by its receipt and its signed bytes read by its hash,
 * or, where the block walk met it, by what the walk met of it alone (`met`, `walkMet`): the receipt the walk held whole
 * to its block's header and the signed bytes it held to the hash, never an answer by its hash (the profile
 * `eip155-block-walk`, rule 8). `missing` where the endpoint holds no receipt for it, `undecodable` where what it holds
 * does not decode, a walk-met transaction of a type whose bytes do not decode among them, and `failed` where the endpoint
 * failed a read of it, answered out of the reader's form, signed bytes whose keccak256 is not the transaction's hash
 * among them (`unparseable`), or, having returned its receipt, does not return the transaction (`history-gap`). A Tempo
 * transaction's signed bytes are read as the block its receipt names includes them (`inclusionIn`), its header read
 * where that block decides the read. Signed bytes the endpoint does not hold by the hash, `null` or empty, leave a
 * transaction the walk did not meet read by its receipt and its sender, what it signed unshown.
 */
async function readWhole(
  ref: TempoSplitRef,
  v: TempoValue | undefined,
  reader: TempoSearchReader,
  query: TempoSplitQuery,
  transaction: Hex,
  finalHead: bigint,
  placed: Map<string, EvmReceipt>,
  met?: WalkMet,
): Promise<Seen<bigint, EvmMark> | "missing" | "undecodable" | { failed: UnreadableReason }> {
  try {
    return await classed(ref, v, reader, query, transaction, finalHead, placed, met);
  } catch (e) {
    return { failed: rejected(e) };
  }
}

async function classed(
  ref: TempoSplitRef,
  v: TempoValue | undefined,
  reader: TempoSearchReader,
  query: TempoSplitQuery,
  transaction: Hex,
  finalHead: bigint,
  placed: Map<string, EvmReceipt>,
  met?: WalkMet,
): Promise<Seen<bigint, EvmMark> | "missing" | "undecodable" | { failed: UnreadableReason }> {
  const receipt: EvmReceipt | null = met?.receipt ?? (await reader.receipt(transaction));
  if (receipt === null) return "missing";
  if (!isObject(receipt) || !namesAsked(receipt.transactionHash, transaction) || !isBlock(receipt.blockNumber) || !Array.isArray(receipt.logs)) {
    return { failed: "unparseable" };
  }
  // A receipt read by the transaction's hash, held to what the call read of the chain (`notMet`).
  placeByHash(placed, transaction, receipt, met);
  const wire = met?.signed ?? (await signedByHash(reader, transaction));
  if (wire !== undefined && !(wire instanceof Uint8Array)) return wire;
  const moved = movedFrom(receipt.logs, ref.payer, transaction);
  if (moved === undefined) return "undecodable";
  const succeeded = receipt.status === 1;
  // A transfer the payee's receive policy held, which logs no `TransferWithMemo`: the token the guard's receipt names
  // where it names the payer as originator and H as memo.
  const heldToken = (l: EvmLog): Hex[] => {
    if (!sameBytes(l.address, RECEIVE_POLICY_GUARD) || !sameBytes(l.topics[0], TRANSFER_BLOCKED_TOPIC)) return [];
    const r = heldTransferOf(l.data);
    return r !== undefined && sameBytes(r.originator, ref.payer) && sameBytes(r.memo, ref.h) ? [r.token] : [];
  };
  // The token of each transfer from the payer whose memo is H: the one that logged its `TransferWithMemo`, or the held
  // one's.
  const loggedH = receipt.logs.flatMap((l) =>
    sameBytes(l.topics[0], TRANSFER_WITH_MEMO_TOPIC) && sameBytes(l.topics[3], ref.h) && sameBytes(l.topics[1], hexOf(addressWord(ref.payer)))
      ? [l.address]
      : heldToken(l),
  );
  // A transaction whose signed bytes the node does not hold is read by its receipt and its sender, what it signed unshown.
  const tempo = wire === undefined || wire[0] === 0x76 || wire[0] === 0x78;
  // A transaction of another type whose signed bytes decode (`evmTransaction`): its sender is the one they recover, and
  // it is of the pairing's kind where they hold H and its receipt shows its sender's transfer carrying H in `currency`
  // (`landedSplit`), as a wallet's batch through an EIP-7702 delegate lands.
  const landed = tempo || wire === undefined ? undefined : evmTransaction(wire);
  let sender: Hex;
  let calls: readonly { to: Hex | null; input: Uint8Array }[] = [];
  let value: TempoValue | undefined;
  if (tempo && wire !== undefined) {
    const tx = decodeTempoTx(wire);
    value = tempoValueOf(wire, await inclusionIn(reader, receipt.blockNumber)(wire));
    if (isRefusal(tx) || value === undefined) return "undecodable";
    sender = value.sender;
    calls = tx.calls;
  } else if (landed !== undefined) {
    sender = landed.sender.toLowerCase() as Hex;
  } else if (met !== undefined) {
    // A transaction the walk met is classed by its signed bytes alone, never by its body by hash: another type than
    // Tempo's whose bytes do not decode is an item the search could not decode (the profile eip155-block-walk, rule 8).
    return "undecodable";
  } else {
    // Another type than Tempo's whose bytes do not decode, or one whose bytes the node does not hold: its sender as the
    // node reads it.
    // A transaction the node does not return, though it returned the receipt, is the node not holding what its own
    // receipt names, and one without a sender, or one that names another transaction, out of the reader's form: never
    // one the read cannot decode (read-status rule 19).
    const t = await reader.transaction(transaction);
    if (t === null) return { failed: "history-gap" };
    if (!isObject(t) || !namesAsked(t.hash, transaction) || !isHexAddress(t.from)) return { failed: "unparseable" };
    sender = t.from.toLowerCase() as Hex;
  }
  const party = sameBytes(sender, ref.payee) ? "payee" : sameBytes(sender, ref.payer) ? "payer" : "other";
  // Where H rides: a succeeded transaction's tokens above; a failed one's, which logged nothing, the contracts its
  // `transferWithMemo` calls whose memo is H call.
  const carriers: readonly (Hex | null)[] = succeeded
    ? loggedH
    : calls.flatMap((c) => (memoOf(c.input) !== undefined && sameBytes(memoOf(c.input), ref.h) ? [c.to] : []));
  const carries = carriers.length > 0;
  // The pairing's carrier is a transfer of `currency` (`signedSplit`): one that carries H in another token's transfer
  // alone is an act of another kind, which `bound` never takes. A transaction of another type is of the pairing's kind
  // only where its signed bytes hold H and it succeeded, its sender's transfer carrying H in `currency` (`landedSplit`).
  const ofCurrency = !carries || carriers.some((t) => sameBytes(t, ref.currency));
  const ownKind = tempo ? ofCurrency : landed !== undefined && succeeded && carries && ofCurrency && holds(landed.payload, bytesOf(ref.h)!);
  // The account it names: what moved where it succeeded, the recipients of the transfers it signed where it failed.
  const named = succeeded ? moved.map((m) => m.to) : calls.flatMap((c) => (recipientOf(c.input) === undefined ? [] : [recipientOf(c.input)!]));
  const account = named.length === 0 ? "none" : named.some((to) => sameBytes(to, ref.payee)) ? "payee" : "other";
  // A transaction the walk met takes its sender from its signed bytes, never from its body by hash.
  const takes =
    v !== undefined && value === undefined && !tempo && wire !== undefined
      ? await takesProtocolNonce(v, wire, transaction, reader, met === undefined ? undefined : sender)
      : false;
  if (typeof takes === "object") return { failed: takes.unreadable };
  const consumed =
    v !== undefined ? (value !== undefined ? sameValue(v, value) : takes) : ref.named !== undefined && sameBytes(transaction, ref.named);
  const presented = presentedOf(ref, { transaction, signed: value?.signed ?? landed?.signed });
  const given = (query.others ?? []).some(
    (o) =>
      "ref" in o &&
      isObject(o.ref) &&
      ((value !== undefined && sameBytes(o.ref.signed, value.signed)) || (o.ref.named !== undefined && sameBytes(o.ref.named, transaction))),
  );
  return {
    transaction,
    position: receipt.blockNumber,
    mark: receipt.blockNumber <= finalHead ? "finalized" : "latest",
    result: succeeded ? "succeeded" : "failed",
    consumed,
    carries,
    party,
    kind: ownKind ? "same" : "other",
    account,
    ...(given ? { given } : {}),
    presented,
    moved,
    signer: sender,
  };
}

/**
 * Every token transfer from `payer` the receipt shows, each by its `Transfer(from, to, value)` log: its token (the log's
 * address), its recipient, its amount in decimal, the transaction and the log's place among the receipt's logs. A
 * `Transfer` log from the payer that is not of the event's form leaves the transaction unread (undefined).
 */
export function movedFrom(logs: readonly EvmLog[], payer: Hex, transaction: Hex): Moved[] | undefined {
  const out: Moved[] = [];
  for (const [place, l] of logs.entries()) {
    if (!isObject(l) || !Array.isArray(l.topics) || !sameBytes(l.topics[0], TRANSFER_TOPIC)) continue;
    if (!sameBytes(l.topics[1], hexOf(addressWord(payer)))) continue;
    const to = bytesOf(l.topics[2]);
    const data = bytesOf(l.data);
    if (l.topics.length !== 3 || to === undefined || to.length !== 32 || data === undefined || data.length !== 32) return undefined;
    out.push({
      asset: String(l.address).toLowerCase(),
      to: hexOf(to.subarray(12)),
      amount: uintOf(data).toString(),
      transaction,
      place,
    });
  }
  return out;
}

// ── The records.

/** The record's pattern: H is a field the payer signs, written by the stock client from the challenge. */
const PATTERN: LcpPattern = deepFreeze({
  pattern: "native-field",
  profile: "mpp/charge/tempo/split-memo",
  onChain: true,
  zeroPartyRecoverable: false,
  forwardIndexable: false,
});

/**
 * The challenge as issued: without the split that carries H (`unplacedChallenge`), and without the agreement its payment
 * follows, which the seller writes after H (`withoutAgreement`). A challenge that carries a `refused` member is
 * `mpp/challenge-malformed`; a value that is not an object comes back as it is.
 */
function unplaced(option: MppChallenge): MppChallenge | Refusal {
  if (isObject(option) && carriesRefused(option)) return refusal("mpp/challenge-malformed");
  return unplacedChallenge(withoutAgreement(option));
}

/**
 * `mpp/charge/tempo/split-memo`, the pull form. The payee broadcasts (`broadcaster` answers `"payee"` for a credential
 * of `type` `transaction`): the resource server's settler broadcasts the signed transaction the credential carries. A
 * credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const tempoSplitMemo = Object.freeze({
  id: PULL,
  data: EIP155_TEMPO_MPP[PULL],
  pattern: PATTERN,
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseAs(PULL),
  read,
  bound: pullBound,
  broadcaster: mppBroadcaster(byType({ transaction: "payee" })),
  reference: (presented: unknown, option: MppChallenge) => referenceOf(pullRead(presented), option),
  status: splitStatus,
}) satisfies Entry<
  typeof PULL,
  MppCredential,
  TempoSplitRef,
  TempoSearchReader,
  MppForms & { choice: never; unsigned: never; landed: TempoSplitLanded; network: never; query: TempoSplitQuery; answer: TempoSplitStatus }
>;

/**
 * `mpp/charge/tempo/split-memo/push`. The payer broadcasts (`broadcaster` answers `"payer"` for a credential of `type`
 * `hash`) and names the transaction by its hash: `fetchPresented` reads it, then `bound` reads H in its signed bytes, a
 * Tempo transaction's calls, or, for a transaction of another type, its signed bytes and its receipt (`pushRead`).
 * A credential of any other type gets `mpp/credential-type`, as `bound` refuses it.
 */
export const tempoSplitMemoPush = Object.freeze({
  id: PUSH,
  data: EIP155_TEMPO_MPP[PUSH],
  pattern: PATTERN,
  claims: true as boolean,
  unplaced,
  tie,
  advertise: advertiseAs(PUSH),
  read,
  bound: pushBound,
  broadcaster: mppBroadcaster(byType({ hash: "payer" })),
  reference: (presented: unknown, option: MppChallenge) => referenceOf(pushRead(presented), option),
  landedTx: (presented: unknown): string | undefined => {
    const hash = pushedField(presented, "hash", "hash");
    return hash === undefined ? undefined : (normalHash(hash) ?? undefined);
  },
  fetchPresented: pushFetchPresented,
  status: splitStatus,
}) satisfies Entry<
  typeof PUSH,
  MppCredential,
  TempoSplitRef,
  TempoSearchReader,
  MppForms & { choice: never; unsigned: never; landed: TempoSplitLanded; network: never; query: TempoSplitQuery; answer: TempoSplitStatus }
>;
