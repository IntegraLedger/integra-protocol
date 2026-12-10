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
import { echoesOption, type MppChallenge } from "../mpp-challenge.js";
import { isRefusal, refusal, type Refusal } from "../refusal.js";
import { mppPayee, x402Payee } from "./payee.js";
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
  type CarriesUndecoded,
  type Facts,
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
 * the highest message version this package decodes.
 */
export interface SvmLanded {
  wire: Uint8Array;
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
   * `isBlockhashValid` at that commitment: `valid` is the response's `value`, and `slot` its context slot, the slot the
   * node evaluated it at.
   */
  blockhashValid(blockhash: string, commitment: SvmCommitment): Promise<{ valid: boolean; slot: bigint }>;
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
 * key of the read's two party tests; the fee payer; and what bounds the message's life: its recent blockhash, or the
 * durable nonce it uses.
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
}

/**
 * The search's handle, which a `pending` answer returns and the next call takes: `before`, the signature the next pass
 * asks its first page below, in the range the buyer's account has left to read, the first signature below it being one
 * an earlier pass listed, which that page lists again to show that the node holds `before`; `to`, where that range ends
 * above the position given: a signature an earlier pass listed, below which every range down to the position was read,
 * the range ending where its listing lists it; `head`, the newest signature an earlier pass read, so the next pass,
 * once it has read the range below `before`, reads from the head down until it lists that signature; `met`, the
 * signatures of the transactions carrying H an earlier pass met that the answer rests on, each a transaction that
 * consumed the value or one the payer signed, other than those the caller gave and the transaction the reference names,
 * which the next pass looks up by signature, since the ranges it resumes no longer list them; `validAt`, the context
 * slot of the first `isBlockhashValid` answer of `true` at `confirmed`, as a decimal string, which bounds the
 * blockhash's own slot from above; and `undecoded`, the items the search could not decode, by their signatures, which
 * `decide` writes (read-status rule 19): the search reads on past each, and the next call names it again. Only
 * `before` moves the search on (read-status rule 19): a pass moves it where the handle it answers resumes below a
 * signature that pass listed other than the `before` the handle given resumes below (a handle with no `head` resumes
 * below none, its pass reading from the head), or where it read to its end the range below that `before`, or from a
 * handle with no `head` the whole listing; `to`, `head`, `met`, `validAt` and `undecoded` move it nowhere.
 */
export interface SvmCursor extends CarriesUndecoded {
  readonly before?: string;
  readonly to?: string;
  readonly head?: string;
  readonly met?: readonly string[];
  readonly validAt?: string;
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
 * The slots past the bound on the blockhash's own slot before a read of its validity can decide: the chain ends it 150
 * blocks after the blockhash's own block, and a slot is at most one block.
 */
const BLOCKHASH_SLOTS = 150n;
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
 * `open`); the account it names (`payee` where a transfer of
 * the buyer's reaches the payee or the `open` gives the payee a share above zero bps (`givesShare`), `other` where it
 * moves value elsewhere or the `open` gives the payee no such share, `none` where it moves nothing), for a failed result the
 * destination of what the payer signed, its top-level instructions, since that result moved nothing; whether it consumed the
 * act's single-use value (the same signed message, or the reference's durable nonce advanced); whether it is an act the
 * caller gave by its reference; whether its message is the one presented (by its digest, or, for a payment presented
 * as a transaction alone, by that transaction); what moved, each transfer by its transaction and place, and an `open`'s
 * deposit as one entry into the channel at the `open`'s place, none for a failed result.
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
  /** The handle to resume from where the pass was not read whole, without the blockhash's bound. */
  cursor: SvmCursor;
  /** Each candidate whose answer did not decode, by its signature, which the pass read on past. */
  undecoded: Undecoded[];
  /**
   * The reason of the read that ended the pass where its handle does not move the search on from the handle the call
   * began from (`movesOn`), which `decide` answers `unreadable` by unless what was read decides (read-status rule 19).
   */
  ended?: UnreadableReason;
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
 * the head down to and including the position given, in two ranges where the handle holds them: its `before` down to
 * its `to`, or to the position where it holds none, then the head down to its `head`, so that a node that serves a call
 * fewer pages than both need spends them on the range left and each call moves the search on. A signature is a
 * candidate where its memo rendering holds H's LCP string, case ignored; each, but one in `named`, which the read has
 * looked up already, is looked up and classified. Each page after a range's first is asked below the signature listed
 * before the last one, so that it lists that last one again: a node that does not hold the signature a page is asked
 * below fails the page or answers an empty one, and only a page that lists first the signature the pass listed last,
 * or, the range's first page from a handle, any signature, shows that the node holds it. A listing ends only where it
 * shows its end: a range of a handle where it lists the signature the range ends at, its `to` or its `head`, and any
 * range where it lists a signature at or below the position given, which shows that the listing reached the position,
 * since a node lists nothing below its first available block; neither shows that the listing holds every transaction
 * of the buyer's above it (`SvmReader.signatures`), so a search read to its end proves no absence. A listing that stops
 * short of that, at a node's first available block or at the account's first transaction, which no listing tells
 * apart, is not read whole; with no position given, no listing shows its end. At most 10 pages and
 * `SVM_MAX_CANDIDATES` candidates. A pass that meets either bound, a page that does not show the node holds the
 * signature it is asked below, a listing that stops short of its end, a candidate whose lookup the node fails or answers
 * out of the reader's form, or one neither lookup finds, is not read whole, and its handle holds the range left, at the
 * first such candidate, with the transactions met that the answer rests on (`met`), which the next pass looks up by
 * signature before its ranges, so a pass that meets one still advances. A pass that stops in the head range resumes
 * below where it stopped down to the handle's `head`, below which every range was read, its own newest signature
 * becoming the `head`. A candidate whose transaction, as the node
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
 * `met` (read-status rule 19). A bound, and a listing that stops short of its end, give none: the pass holds there,
 * `pending`.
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
  // what a listing named, `history-gap`. A bound, or a listing that stops short of its end, gives none.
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
  const position = query.after;
  const undecodable: Undecoded[] = [];
  let whole = true;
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
  for (const [i, signature] of carried.entries()) {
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
  // signature, which shows that the listing reached the range an earlier pass read: a node asked with `until` that does
  // not hold it lists down to its first available block on Agave below 4.0.0, as though it had reached it.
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
    let above = range.before;
    let last: string | undefined;
    // How the range's listing showed its end: by listing the signature it ends at, or one at or below the position.
    let reached: "end" | "position" | undefined;
    for (;;) {
      if (pages === MAX_PAGES) {
        holdBelow(above);
        break ranges;
      }
      pages++;
      const asked = above;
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
      let ended = list.length < PAGE;
      for (const [i, entry] of list.entries()) {
        // The first entry of a page after the range's first is the last of the page before, read there.
        if (i === 0 && last !== undefined) continue;
        // The signature the range ends at and what follows it an earlier pass read.
        if (entry.signature === range.to) {
          reached = "end";
          ended = true;
          break;
        }
        if (range.before === undefined) newest ??= entry.signature;
        // An entry at or below the position shows the listing's end; the pages end below the position, and a candidate
        // already listed there is read all the same, since it can only answer `before-position`.
        if (position !== undefined && entry.slot <= position) reached = "position";
        if (position !== undefined && entry.slot < position) ended = true;
        const prior = last ?? range.before;
        above = prior;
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
        // A signature the node lists and neither lookup finds: the node does not hold what its listing named.
        if ("missing" in found) {
          whole = false;
          at ??= { prior, why: "history-gap", range };
          continue;
        }
        // Named, and the pass reads on past it: the answer's handle carries it (read-status rule 19).
        if ("undecodable" in found) {
          undecodable.push({ transaction: entry.signature });
          continue;
        }
        seen.push(await classify(kind, ref, query, entry.signature, found.landed, found.mark, found.o));
      }
      if (!ended) continue;
      // A listing that stops short of its end, at a node's first available block or at the account's first
      // transaction, holds the pass below the signature before the last it listed, so the next call lists that one
      // again and, from a node whose history reaches further, what lies below it.
      if (reached === undefined) {
        holdBelow(above);
        break ranges;
      }
      break;
    }
  }
  // A handle that resumes the search where the pass stopped, carrying the transactions met that the answer rests on, a
  // consumer of the value or one the payer signed, other than those the caller gave, which the next pass looks up by
  // signature: a transaction that decides nothing, the agreement the caller gave among them, never sends the next pass
  // back to the head.
  const givenTx = new Set(
    (query.others ?? []).flatMap((o) => (isObject(o) && "transaction" in o && typeof o.transaction === "string" ? [o.transaction] : [])),
  );
  const met = [
    ...kept,
    ...seen.filter((s) => (s.consumed || s.party === "payer") && s.given !== true && !givenTx.has(s.transaction)).map((s) => s.transaction),
  ];
  const withMet = (c: SvmCursor): SvmCursor => (met.length === 0 ? c : { ...c, met });
  const head = newest ?? handle.head;
  // Where the pass stopped, in the range it was reading, below `onward`, the signature listed just before the item or
  // the page it stopped at, which the next pass's first page lists again: in the range below the handle's `before`, the
  // rest of that range, the head range left as the handle gave it; in the head range, or the whole listing from a
  // handle with no `head`, the head down to the newest signature this pass listed, then the range below `onward`, down
  // to the handle's `head`, below which every range was read; and where no signature precedes the stop in that range,
  // the head range again, from the head. A pass held before its ranges, by a lookup of `met` the node fails, keeps the
  // handle's own ranges.
  const resume = (range: { before?: string; to?: string } | undefined, onward: string | undefined): SvmCursor => {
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
  // A pass that read its ranges to their end but holds an item it met is resumed from the head down to its newest.
  const cursor: SvmCursor = whole
    ? {}
    : withMet(
        at !== undefined
          ? resume(at.range, at.prior)
          : held
            ? resume(stoppedIn, below)
            : head === undefined
              ? {}
              : { head },
      );
  // Where the pass ended without moving the search on from the handle the call began from, the next call would make
  // the reads this one made and end where it did: the reason of the read that stopped it is the answer's, unless what
  // was read decides (read-status rule 19). A lookup of a transaction in `met` that failed ended the search at that
  // handle however far the ranges moved on, the handle given holding it, and its reason, the first met, is the answer's.
  if (whole) return { seen, whole, cursor, undecoded: undecodable };
  const stop: { range: { before?: string } | undefined; onward: string | undefined; why: UnreadableReason | undefined } | undefined =
    at !== undefined
      ? { range: at.range, onward: at.prior, why: at.why }
      : held
        ? { range: stoppedIn, onward: below, why: heldWhy }
        : undefined;
  const ended = metWhy ?? (stop !== undefined && !movesOn(handle, stop) ? stop.why : undefined);
  return { seen, whole, cursor, undecoded: undecodable, ...(ended === undefined ? {} : { ended }) };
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
 * handle's `head`, which bounds only what landed since an earlier pass, and its `to`, `met`, `validAt` and
 * `undecoded`, which carry what was read, move it nowhere.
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

// ── the blockhash's lapse ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Where the blockhash has lapsed (`at`): at `finalized` where `isBlockhashValid` read there answers `false` at a context
 * slot at or past `bound`, 150 past the slot that bounds the blockhash's own from above; else at the latest head where
 * the same read at `confirmed` does; else nowhere. With it `slot`, the highest context slot the reads answered at, absent
 * where none was read. A commitment is read only once its slot has reached `bound`, and a slot count alone decides
 * nothing: a skipped slot adds no block, so a blockhash can still be valid 150 slots past its own.
 */
async function lapsedAt(
  blockhash: string,
  reader: SvmReader,
  bound: bigint,
  slots: { finalized: bigint; confirmed: bigint },
): Promise<{ at?: Reached; slot?: bigint } | Unread> {
  let slot: bigint | undefined;
  for (const commitment of ["finalized", "confirmed"] as const) {
    if (slots[commitment] < bound) continue;
    const v = await call(() => reader.blockhashValid(blockhash, commitment));
    if (isUnread(v)) return v;
    if (!isObject(v) || typeof v.valid !== "boolean" || typeof v.slot !== "bigint") return { unreadable: "unparseable" };
    slot = slot === undefined || v.slot > slot ? v.slot : slot;
    if (!v.valid && v.slot >= bound) return { at: commitment === "finalized" ? "finalized" : "head", slot };
  }
  return slot === undefined ? {} : { slot };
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
    (r.digest !== undefined || r.transaction !== undefined)
  );
}

/**
 * Whether a handle given is an `SvmCursor`: each member in its form, `undecoded` a list of non-empty strings, the
 * signatures a listing named, however many the search met.
 */
function isCursor(c: unknown): c is SvmCursor {
  return (
    isObject(c) &&
    (c["before"] === undefined || isSignature(c["before"])) &&
    (c["to"] === undefined || isSignature(c["to"])) &&
    (c["head"] === undefined || isSignature(c["head"])) &&
    (c["met"] === undefined ||
      (Array.isArray(c["met"]) && c["met"].length <= SVM_MAX_CANDIDATES && c["met"].every((m: unknown) => isSignature(m)))) &&
    (c["validAt"] === undefined || (typeof c["validAt"] === "string" && SLOT.test(c["validAt"]))) &&
    (c["undecoded"] === undefined ||
      (Array.isArray(c["undecoded"]) && c["undecoded"].every((t: unknown) => typeof t === "string" && t !== "")))
  );
}

/** A query that is not an object of a known act and mark, with a slot, a handle and a list where it gives them. */
function isQuery(query: unknown): query is SvmQuery {
  if (!isObject(query)) return false;
  const q = query as Partial<SvmQuery>;
  return (
    (q.act === "payment" || q.act === "agreement") &&
    q.finality === "finalized" &&
    (q.after === undefined || (typeof q.after === "bigint" && q.after >= 0n)) &&
    (q.search === undefined || isCursor(q.search)) &&
    (q.others === undefined || Array.isArray(q.others))
  );
}

const unreadable = (reason: UnreadableReason): SvmStatus => ({ state: "unreadable", reason, foreign: [] });

/**
 * What the read observed, in the profile's terms. The read shows the history the act would be in by its search read
 * whole, whose listing lists a signature at or below the position given (read-status rule 18), never by the node's
 * first available block, which another node of the endpoint may answer. The single-use value is the signed message,
 * read before the search: consumed where a transaction found carries the same message or advanced the reference's
 * durable nonce, or the nonce account no longer holds the value; unconsumed only from the nonce account, a read of
 * state, or, for a blockhash message, from the search read whole. A lookup of the reference's transaction that finds
 * nothing reads no value: a node whose transaction-status index has not caught up with its bank, or whose ledger lacks
 * the slot, answers null for a transaction that landed (read-status rule 25). A blockhash message is so counted
 * unconsumed only because the search found no transaction that consumed it (`fromSearch`), and the search proves no
 * absence: where the read would answer `instrument-live` on it, `decide` answers `absence-unproven`, the search read
 * whole, and `search-incomplete` before (read-status rule 22); only a durable nonce its account still holds, at
 * `finalized` and at `confirmed`, answers `instrument-live`. Lapsed, for a blockhash, where `isBlockhashValid` answers
 * `false` at a slot at least 150 past the context slot of the first answer of `true` at `confirmed` (the handle's
 * `validAt`), read at `finalized` and, below it, at the latest head (`confirmed`, no mark) (`lapsedAt`); never lapsed
 * for a durable nonce. The search's pages are asked with `minContextSlot` the highest of the latest head's slot and each
 * context slot the value was read at, so a node that has not reached the slot of the lapse fails them; a node that has
 * reached it can still list less than the ledger holds (`SvmReader.signatures`), so the search, read whole, proves no
 * absence, and gives no `proven` (read-status rule 25): no `failed` but `before-position` is answered from it. The
 * reference's transaction is looked up before the search, so every call the search does not make is made before its
 * first page. A transaction alone reads no value.
 */
async function observe(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
): Promise<Facts<bigint, Reached, SvmCursor> | Unread> {
  const handle: SvmCursor = query.search ?? {};
  let validAt = handle.validAt === undefined ? undefined : BigInt(handle.validAt);
  if (ref.blockhash !== undefined && ref.nonce === undefined && ref.digest !== undefined && validAt === undefined) {
    const v = await call(() => reader.blockhashValid(ref.blockhash!, "confirmed"));
    if (isUnread(v)) return v;
    if (!isObject(v) || typeof v.valid !== "boolean" || typeof v.slot !== "bigint") return { unreadable: "unparseable" };
    if (v.valid) validAt = v.slot;
  }
  const finalSlot = await call(() => reader.slot("finalized"));
  if (isUnread(finalSlot)) return finalSlot;
  const headSlot = await call(() => reader.slot("confirmed"));
  if (isUnread(headSlot)) return headSlot;
  if (typeof finalSlot !== "bigint" || typeof headSlot !== "bigint") return { unreadable: "unparseable" };

  // The value, at the final mark and at the latest head, before the search, whose pages are asked at or past every
  // slot it was read at.
  let floor = headSlot;
  const atLeast = (slot: bigint | undefined) => {
    if (slot !== undefined && slot > floor) floor = slot;
  };
  const holdsValue = ref.digest !== undefined;
  let spent: { final: boolean; head: boolean } | undefined;
  let lapsed: Reached | undefined;
  if (holdsValue && ref.nonce !== undefined) {
    const final = await nonceSpent(ref.nonce, reader, "finalized");
    if (isUnread(final)) return final;
    const head = await nonceSpent(ref.nonce, reader, "confirmed");
    if (isUnread(head)) return head;
    spent = { final: final.spent, head: head.spent };
    atLeast(final.slot);
    atLeast(head.slot);
  } else if (holdsValue && ref.blockhash !== undefined && validAt !== undefined) {
    const lapse = await lapsedAt(ref.blockhash, reader, validAt + BLOCKHASH_SLOTS, { finalized: finalSlot, confirmed: headSlot });
    if (isUnread(lapse)) return lapse;
    lapsed = lapse.at;
    atLeast(lapse.slot);
  }

  const seen: Classified[] = [];
  if (ref.transaction !== undefined) {
    const looked = await lookUp(reader, ref.transaction);
    if (isUnread(looked)) return looked;
    if ("undecodable" in looked) return { unreadable: "unparseable" };
    if (!("missing" in looked)) seen.push(await classify(kind, ref, query, ref.transaction, looked.landed, looked.mark, looked.o));
  }
  const found = await search(kind, ref, reader, query, floor, handle, seen);
  seen.push(...found.seen);

  // Consumed where a transaction found carries the same message or advanced the durable nonce (at `finalized`, or at
  // either mark), or the nonce account read there no longer holds it. A blockhash message, whose state no read shows,
  // is counted unconsumed only because the search found no transaction that consumed it (`fromSearch`), which `decide`
  // reads unconsumed only where that search proves absence, as this one never does (read-status rules 22 and 25).
  let value: Facts<bigint, Reached>["value"];
  if (holdsValue) {
    let atFinal = seen.some((s) => s.consumed && s.mark === "finalized");
    let atHead = seen.some((s) => s.consumed);
    let known = atHead || found.whole;
    if (spent !== undefined) {
      atFinal ||= spent.final;
      atHead ||= spent.head || spent.final;
      known = true;
    }
    if (known) {
      const lapse = atHead ? undefined : lapsed;
      value = {
        consumed: atFinal,
        lapsed: lapse !== undefined,
        mark: lapse ?? "finalized",
        head: { consumed: atHead },
        ...(spent === undefined ? { fromSearch: true as const } : {}),
      };
    }
  }
  // A search not read whole returns its handle, `{}` where the next pass reads again from the head; one read whole
  // returns a handle only to keep the blockhash's bound.
  const at: SvmCursor | undefined = !found.whole
    ? { ...found.cursor, ...(validAt === undefined ? {} : { validAt: validAt.toString() }) }
    : validAt === undefined
      ? undefined
      : { validAt: validAt.toString() };
  // Where the read finds more than one act asked about, under whatever single-use value, `decide` settles on one of them
  // by read-status rule 15's one order, which the read does not choose for: it marks the transaction the reference
  // names (`referenced`), and keeps the transactions by slot, the lowest first, those met in one slot in the order met.
  const ordered = seen
    .map((s) => (ref.transaction !== undefined && s.transaction === ref.transaction ? { ...s, referenced: true } : s))
    .sort((x, y) => (x.position === undefined ? (y.position === undefined ? 0 : 1) : y.position === undefined ? -1 : x.position < y.position ? -1 : x.position > y.position ? 1 : 0));
  return {
    seen: ordered,
    ...(value === undefined ? {} : { value }),
    search: { whole: found.whole, ...(at === undefined ? {} : { at }) },
    // A search read whole has listed a signature at or below the position, a read at the position (read-status rule
    // 18). Its listing, which an endpoint can answer short, proves no absence: the search gives no `proven`.
    history: found.whole,
    ...(found.undecoded.length === 0 ? {} : { undecoded: found.undecoded }),
    // A read that ended the search at the handle the call began from: `decide` answers `unreadable` by its reason
    // unless what was read decides; the named transaction's lookup, made before the search, moves it nowhere
    // (read-status rule 19).
    ...(found.ended === undefined ? {} : { ended: found.ended }),
  };
}

/**
 * What the read observed at coverage `none`, where it makes no search: the transaction the reference names, looked up
 * at `finalized` and at the latest head, is the act whether or not it carries H. The value is the signed message,
 * consumed where that transaction landed, whatever its result; where the lookup finds nothing the read holds no value,
 * and answers `not-found` where the node shows the history, its first available block at or below the position given
 * (at 0 where none is given), and `history-gap` otherwise, since with no search nothing else shows it. A named
 * transaction that, as the node answered it in the reader's form, does not decode (`lookUp`) is an item the read could
 * not decode, named, the answer giving no search position: the next call looks the transaction up again. A lookup
 * answered out of the reader's form is `unreadable`, `unparseable`, as one the node rejects is by its reason.
 */
async function observeNamed(
  kind: SvmActKind,
  ref: SvmRef,
  reader: SvmReader,
  query: SvmQuery,
): Promise<Facts<bigint, Reached, SvmCursor> | Unread> {
  const first = await call(() => reader.firstAvailableBlock());
  if (isUnread(first)) return first;
  if (typeof first !== "bigint") return { unreadable: "unparseable" };
  const history = query.after === undefined ? first === 0n : first <= query.after;
  const looked = await lookUp(reader, ref.transaction!);
  if (isUnread(looked)) return looked;
  // The lookup is the search at coverage `none`: an answer that does not decode is an item it could not decode, which
  // holds every absence, and the next call looks it up again.
  if ("undecodable" in looked) return { seen: [], search: { whole: true }, history, undecoded: [{ transaction: ref.transaction! }] };
  if ("missing" in looked) return { seen: [], search: { whole: true }, history };
  return {
    seen: [await classify(kind, ref, query, ref.transaction!, looked.landed, looked.mark, looked.o)],
    value: { consumed: looked.mark === "finalized", lapsed: false, mark: "finalized", head: { consumed: true } },
    search: { whole: true },
    history,
  };
}

/** The answer in the read's terms: one that names a transaction met only above the final head names no finality. */
function atMark(answer: StatusAnswer<bigint, Reached, SvmCursor>): SvmStatus {
  if (!("finality" in answer) || answer.finality !== "head") return answer as SvmStatus;
  const { finality: _, ...rest } = answer;
  return rest as SvmStatus;
}

/**
 * The read of a Solana pairing's act, by the profile `read-status`, at the one mark `finalized`. A ref, reader or query
 * of the wrong form (a finality other than `finalized` among them) is `unreadable`, `unparseable`, and a reader for
 * another network `chain-mismatch`, each with nothing read; a call rejected before the search is unreadable by
 * `rejectedAs`, and one answered out of the reader's form `unparseable`. A page or a lookup of the search that fails,
 * answers out of the reader's form, or shows that the node does not hold what a listing named ends the search there:
 * where the search moved on from the handle the call began from (`SvmCursor`), `pending`, `search-incomplete`, at that
 * read, an act found answering as found; where it did not, `unreadable` by the read's reason, `history-gap` where the
 * node does not hold what a listing named, unless what was read decides: an act found, `settled` or `pending`,
 * `below-mark`, or `failed`, `before-position`. The named transaction's lookup, made before the search, moves it
 * nowhere (read-status rule 19). At coverage `full` the search, read whole, proves no absence (`SvmReader.signatures`):
 * where the read would answer `failed` for any reason but `before-position`, it answers `pending`, `absence-unproven`
 * (read-status rule 25). At coverage `full` the calls are:
 * `isBlockhashValid` at `confirmed` until one answers `true`; `getSlot` at `finalized` and at
 * the latest head; the value: for a durable nonce the nonce account at `finalized` and at `confirmed`, for a blockhash,
 * once a slot there is 150 past that answer's, `isBlockhashValid` at `finalized`, then at `confirmed`; the named
 * transaction's lookup; the lookups of the handle's `met`; and the search's pages, each asked with `minContextSlot` the
 * highest of the latest head's slot and the value's context slots, and its candidates' lookups. At coverage `none`
 * (`observeNamed`) the calls are `firstAvailableBlock` and the named transaction's lookup, and the read makes no
 * search.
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
  return atMark(decide(facts, query as StatusQuery<SvmRef, bigint, Reached, SvmCursor>, ledgerAt(coverage)));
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
 * payer where the transaction holds one payment-channels `open` (`theOpen`), else the first signer other than the fee payer, or
 * the fee payer where it signs alone; the fee payer's signature as the transaction id when that slot is signed; and what
 * bounds the message's life: the recent blockhash, or the durable nonce it uses. A message `staticNonce` refuses has no
 * reference.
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
 * An x402 Solana payment's reference: the transaction's keys (`svmReference`), H, and the payee of `option`, the option
 * the payment answers (`x402Payee`). A presented payment whose `accepted` is not `option`, member for member, is
 * `x402/accepted-not-option`: the payment answers another option, so `option`'s payee is not its payee. The `extra`
 * members named in `mayDiffer`, the scheme's fixed list of values a server writes afresh for each request (the stock
 * server's `dynamicExtraFields` for that scheme), are left out of that comparison on both sides, present or absent;
 * every other member must be equal.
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
  const ref = await svmReference(accepted.network as SolanaNetwork, tx);
  return isRefusal(ref) ? ref : { ...ref, h, payee };
}

/**
 * An MPP Solana payment's reference: the transaction's keys, H, and the payee of `option`, the challenge the payment
 * answers (`mppPayee`). A credential whose echoed challenge is not `option`, by its `id` and each member MPP binds the
 * id to (`echoesOption`), is `mpp/challenge-not-option`.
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
  const ref = await svmReference(network, tx);
  return isRefusal(ref) ? ref : { ...ref, h, payee };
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
