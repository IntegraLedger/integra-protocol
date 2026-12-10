/**
 * The read of an x402 `upto` claim on Solana, which carries no H and which lcp does not read: what the chain shows of
 * the claim itself, from the payment-channels program's channel account and the channel's own transactions.
 *
 * x402's `upto` class settles a claim as one transaction: the ed25519 precompile's check of the voucher (the receiver
 * authorizer's signature over the channel, the cumulative amount and the expiry), the program's `settle_and_seal` on
 * the channel, and its `distribute`. A zero-amount claim (the cancel) carries no voucher and its `settle_and_seal` says
 * so. Once it lands the channel is no longer `Open`. So:
 *
 * - the claim landed where a finalized transaction on the channel succeeded with a `settle_and_seal` of that channel
 *   and, for a positive amount, the voucher the program checked is this claim's: the instruction just before the
 *   `settle_and_seal` is the ed25519 precompile's, and its data is exactly the check of this claim's voucher, the
 *   authorized signer the payload names, the voucher signature presented, and the message over the channel, the
 *   claim's amount and the payload's expiry, in the one layout the program takes, which shows the claim presented is
 *   the one that landed, whoever sent it (`actOf`);
 * - another act ended the channel where such a transaction's checked voucher is another, or none for a positive
 *   amount;
 * - the claim has not landed while the channel account reads `Open` at `finalized`.
 *
 * Where the record names a transaction sent for the claim, the read also says whether it can still land: not where the
 * node shows it landed and failed, nor where its blockhash has ended and the node holds no status for it. A blockhash
 * has ended by the rule of lcp's `x402-upto-solana` profile: `isBlockhashValid` answers `false` at `finalized` at a
 * `finalized` slot at least 150 past the context slot of the first answer of `true` at `confirmed`. A node answers
 * `false` at `finalized` also for a blockhash its `finalized` bank does not hold yet, so an answer of `false` before a
 * `true` at `confirmed`, or at a slot short of that bound, decides nothing.
 */
import { getBase58Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from "@solana/kit";
import { isObject } from "../../answers.js";
import type { ModuleState, ReadAnswer, X402Payment } from "../../module.js";
import { solanaRpc } from "./reader.js";

/** The payment-channels program x402's `upto` and batch-settlement classes call. */
export const PAYMENT_CHANNELS_PROGRAM = "CHNLxYvVA28MJP9PrFuDXccuoGXAx7jBacfLEkahyGsX";
/** Solana's ed25519 signature-verification precompile. */
const ED25519_PROGRAM = "Ed25519SigVerify111111111111111111111111111";
/** The program's `settle_and_seal` instruction discriminator; its one argument byte says whether a voucher is checked. */
const SETTLE_AND_SEAL = 4;
/** The voucher message's `tag || version` (solana-foundation/payment-channels `ab36e9b4`, `instructions/mod.rs`). */
const VOUCHER_MAGIC = [0x56, 0x01];
/** A channel account's `status` byte, after its discriminator, version and bump; `Open` is 0. */
const STATUS_OFFSET = 3;
const OPEN = 0;
/** The signatures one read lists for a channel; an `upto` channel carries a handful. */
const HISTORY = 1000;
/** The blocks a blockhash stays valid for after its own, which no count of slots stands in for. */
const BLOCKHASH_SLOTS = 150n;

/**
 * Where the module keeps the blockhash of each transaction it named before sending, and the context slot of the first
 * `isBlockhashValid` answer of `true` at `confirmed` for it, which bound when it can land.
 */
export interface SentBlockhashes {
  remember(transaction: string, blockhash: string): Promise<void>;
  blockhashOf(transaction: string): Promise<string | undefined>;
  /** Keeps `slot` where no slot is kept yet for `transaction`: the first answer of `true` stands. */
  validAt(transaction: string, slot: bigint): Promise<void>;
  /** The slot kept for `transaction`, where one is. */
  validSince(transaction: string): Promise<bigint | undefined>;
  /** Keeps `slot`, the read node's `confirmed` slot, where no slot is kept yet for `row`: when it was first given. */
  given(row: string, slot: bigint): Promise<void>;
  /** The slot kept for `row`, where one is. */
  givenAt(row: string): Promise<bigint | undefined>;
  /**
   * Whether the landed claim `transaction`, which no transaction this settler named, is `row`'s: the first row asked
   * about it holds it, and every other is answered false.
   */
  landedFor(transaction: string, row: string): Promise<boolean>;
}

/**
 * x402's `upto` class keeps a claim's signature whose confirmation it stopped waiting for, under
 * `upto:<network>:<channel>`, and on the next settle waits for that signature again instead of building a claim. Where
 * the chain shows that signature unable to land, the read removes it, so that the class builds the claim again.
 */
export interface ClassPending {
  get(key: string): Promise<string | undefined>;
  delete(key: string): Promise<void>;
}

/** The blockhashes in the module's durable state. */
export function sentBlockhashes(state: ModuleState): SentBlockhashes {
  const key = (transaction: string) => `sent-blockhash:${transaction}`;
  const at = (transaction: string) => `sent-blockhash-valid-at:${transaction}`;
  return {
    remember: (transaction, blockhash) => state.set(key(transaction), blockhash),
    async blockhashOf(transaction) {
      const v = await state.get(key(transaction));
      return typeof v === "string" ? v : undefined;
    },
    async validAt(transaction, slot) {
      await state.swap(at(transaction), undefined, slot.toString());
    },
    async validSince(transaction) {
      const v = await state.get(at(transaction));
      return typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : undefined;
    },
    async given(row, slot) {
      await state.swap(`claim-given:${row}`, undefined, slot.toString());
    },
    async givenAt(row) {
      const v = await state.get(`claim-given:${row}`);
      return typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : undefined;
    },
    async landedFor(transaction, row) {
      const k = `landed-claim:${transaction}`;
      await state.swap(k, undefined, row);
      return (await state.get(k)) === row;
    },
  };
}

/**
 * `isBlockhashValid` of `blockhash` at `commitment` on `node`: the answer and its context slot; undefined where the
 * answer does not hold both.
 */
export async function blockhashValid(
  node: string,
  blockhash: string,
  commitment: "confirmed" | "finalized",
  deadline: number,
): Promise<{ valid: boolean; slot: bigint } | undefined> {
  const r = await solanaRpc(node, "isBlockhashValid", [blockhash, { commitment }], deadline);
  if (!isObject(r) || typeof r["value"] !== "boolean" || !isObject(r["context"])) return undefined;
  const slot = r["context"]["slot"];
  if (typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 0) return undefined;
  return { valid: r["value"], slot: BigInt(slot) };
}

/**
 * A wire transaction's lifetime token, base58: its recent blockhash, or, for a durable-nonce message, the nonce value,
 * which no node answers valid as a blockhash, so such a transaction is never read as unable to land by its blockhash;
 * undefined where the wire does not decode.
 */
export function blockhashOf(wireBase64: string): string | undefined {
  try {
    const tx = getTransactionDecoder().decode(Buffer.from(wireBase64, "base64"));
    const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes) as { lifetimeToken?: unknown };
    return typeof message.lifetimeToken === "string" ? message.lifetimeToken : undefined;
  } catch {
    return undefined;
  }
}

/** What one landed transaction did to the channel: this claim, another claim or cancel, or nothing of either. */
type Act = "this" | "other" | "none";

/**
 * The voucher message the receiver authorizer signs and the program reads back, 50 bytes: the magic, the channel, the
 * cumulative amount as a little-endian u64 and the expiry as a little-endian i64 (solana-foundation/payment-channels
 * `ab36e9b4`, `instructions/mod.rs`, `VoucherArgs`; @x402/svm 2.31.0 `encodeVoucherMessageBytes`).
 */
function voucherMessage(channel: Uint8Array, amount: bigint, expiresAt: bigint): Uint8Array {
  const m = new Uint8Array(50);
  m.set(VOUCHER_MAGIC, 0);
  m.set(channel, 2);
  const view = new DataView(m.buffer);
  view.setBigUint64(34, amount, true);
  view.setBigInt64(42, expiresAt, true);
  return m;
}

/**
 * The data of the ed25519 precompile instruction that checks `signature` by `signer` over `message`, in the one layout
 * the program takes (solana-foundation/payment-channels `ab36e9b4`, `instructions/helpers/ed25519/parse.rs`, `parse`,
 * and `consts.rs`): one signature, a zero padding byte, one offsets record whose three instruction indexes are
 * `u16::MAX`, the instruction itself, with the public key at 16, the signature at 48 and the 50-byte message at 112,
 * 162 bytes in all, as @x402/svm 2.31.0's `buildEd25519VerifyInstruction` writes it.
 */
function voucherCheck(signer: Uint8Array, signature: Uint8Array, message: Uint8Array): Uint8Array {
  const data = new Uint8Array(112 + message.length);
  const view = new DataView(data.buffer);
  data[0] = 1;
  data[1] = 0;
  for (const [at, v] of [[2, 48], [4, 0xffff], [6, 16], [8, 0xffff], [10, 112], [12, message.length], [14, 0xffff]] as const) {
    view.setUint16(at, v, true);
  }
  data.set(signer, 16);
  data.set(signature, 48);
  data.set(message, 112);
  return data;
}

/**
 * The program's settle of `channel` in a `getTransaction` answer (JSON encoding), against this claim, whose voucher
 * check is `check` (none for a cancel). The program checks a voucher only where `settle_and_seal`'s argument byte is not
 * zero, and then only in the instruction just before it, which must be the ed25519 precompile's and parse in its one
 * layout, its public key the channel's authorized signer and its message the voucher (payment-channels `ab36e9b4`,
 * `settle_and_seal.rs` `process`; `instructions/helpers/voucher.rs` `verify_voucher`, which loads the instruction at
 * `current - 1`, and `verify_parsed`). So the settle is this claim's only where that instruction's program is the
 * precompile and its data is exactly `check`; one that carries this claim's voucher elsewhere in the transaction is a
 * settle under another voucher.
 */
function actOf(tx: unknown, channel: string, amount: bigint, check: Uint8Array | undefined): Act {
  if (!isObject(tx)) return "none";
  const transaction = tx["transaction"];
  const meta = tx["meta"];
  if (!isObject(transaction) || !isObject(transaction["message"])) return "none";
  const message = transaction["message"];
  const loaded = isObject(meta) && isObject(meta["loadedAddresses"]) ? meta["loadedAddresses"] : {};
  const keys = [
    ...(Array.isArray(message["accountKeys"]) ? message["accountKeys"] : []),
    ...(Array.isArray(loaded["writable"]) ? loaded["writable"] : []),
    ...(Array.isArray(loaded["readonly"]) ? loaded["readonly"] : []),
  ] as unknown[];
  const instructions: unknown[] = Array.isArray(message["instructions"]) ? message["instructions"] : [];
  // An instruction's program and data, where it is one in the answer's form.
  const decoded = (ix: unknown): { program: unknown; data: Uint8Array; accounts: unknown[] } | undefined => {
    if (!isObject(ix) || typeof ix["data"] !== "string" || typeof ix["programIdIndex"] !== "number") return undefined;
    try {
      const data = new Uint8Array(getBase58Encoder().encode(ix["data"]));
      return { program: keys[ix["programIdIndex"]], data, accounts: Array.isArray(ix["accounts"]) ? (ix["accounts"] as unknown[]) : [] };
    } catch {
      return undefined;
    }
  };
  let settle: { flag: number; at: number } | undefined;
  for (const [at, ix] of instructions.entries()) {
    const d = decoded(ix);
    if (d === undefined) continue;
    if (d.program === PAYMENT_CHANNELS_PROGRAM && d.data[0] === SETTLE_AND_SEAL && d.accounts.some((k) => typeof k === "number" && keys[k] === channel)) {
      settle = { flag: d.data[1] ?? 0, at };
    }
  }
  if (settle === undefined) return "none";
  if (amount === 0n) return settle.flag === 0 ? "this" : "other";
  if (settle.flag === 0 || check === undefined) return "other";
  const checked = settle.at > 0 ? decoded(instructions[settle.at - 1]) : undefined;
  return checked !== undefined && checked.program === ED25519_PROGRAM && Buffer.from(checked.data).equals(Buffer.from(check)) ? "this" : "other";
}

/**
 * A `pending` answer of the read, which states `rangeLeft` false: the read lists the channel's latest signatures at
 * `finalized` in one call and keeps no search position, so it leaves no range that a later call reads on, and only a
 * later block changes what it reads (read-status rules 13 and 19).
 */
const pendingAs = (reason: "instrument-live" | "below-mark" | "not-found" | "search-incomplete" | "absence-unproven", transaction?: string): ReadAnswer => ({
  state: "pending",
  reason,
  ...(transaction === undefined ? {} : { transaction }),
  rangeLeft: false,
  foreign: [],
});

/** A slot as the node writes one, a non-negative safe integer, as a `bigint`; undefined for anything else. */
function slotOf(v: unknown): bigint | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : undefined;
}

/**
 * Whether `transaction`, sent for the claim, can still land: `instrument-live` naming it where it cannot (the node shows
 * it landed and failed, or its blockhash has ended, by the profile's rule, and the node holds no status for it), else
 * `below-mark` naming it.
 */
async function fateOf(node: string, transaction: string, sent: SentBlockhashes, deadline: number): Promise<ReadAnswer> {
  const status = async (): Promise<unknown> => {
    const r = await solanaRpc(node, "getSignatureStatuses", [[transaction], { searchTransactionHistory: true }], deadline);
    return isObject(r) && Array.isArray(r["value"]) ? r["value"][0] : undefined;
  };
  // A failure is final only once finalized: a fork that drops it may still let the transaction land.
  const failedFinal = (v: Record<string, unknown>) => v["err"] !== null && v["confirmationStatus"] === "finalized";
  const first = await status();
  if (isObject(first)) return failedFinal(first) ? pendingAs("instrument-live", transaction) : pendingAs("below-mark", transaction);
  const blockhash = await sent.blockhashOf(transaction);
  if (blockhash === undefined) return pendingAs("below-mark", transaction);
  // The context slot of the first `true` at `confirmed` is at or past the blockhash's own slot, which bounds it from
  // above. Without one, a `false` may be a blockhash this node has not reached yet: nothing is decided.
  let since = await sent.validSince(transaction);
  if (since === undefined) {
    const head = await blockhashValid(node, blockhash, "confirmed", deadline);
    if (head?.valid === true) {
      await sent.validAt(transaction, head.slot);
      since = (await sent.validSince(transaction)) ?? head.slot;
    }
  }
  if (since === undefined) return pendingAs("below-mark", transaction);
  // A `finalized` bank at least 150 slots past it holds the blockhash's block, so its `false` is the blockhash ended,
  // which no later block reverses.
  const final = await blockhashValid(node, blockhash, "finalized", deadline);
  if (final === undefined || final.valid || final.slot < since + BLOCKHASH_SLOTS) return pendingAs("below-mark", transaction);
  // The blockhash has ended, so no block can take the transaction from now on: a status that appears in between is
  // read once more.
  const again = await status();
  if (isObject(again)) return failedFinal(again) ? pendingAs("instrument-live", transaction) : pendingAs("below-mark", transaction);
  return pendingAs("instrument-live", transaction);
}

/**
 * The read of an `upto` claim (or its zero-amount cancel), at `finalized`. `transaction` is the last one the record
 * names as sent for the claim, where it names one. Every `pending` answer states `rangeLeft` false (`pendingAs`); an
 * `instrument-consumed` answer states as `through` the `finalized` slot the channel's account was read at, or the slot
 * of the act that ended the channel where later, and an account answer that names no slot answers `pending`,
 * `absence-unproven`, in its place.
 */
export async function uptoClaimRead(
  node: string,
  p: X402Payment,
  at: { readonly deadline: number; readonly transaction?: string; readonly row: string },
  sent: SentBlockhashes,
  classPending?: ClassPending,
): Promise<ReadAnswer> {
  const body = p.payload.payload;
  const channel = body["channelId"];
  const signature = body["voucherSignature"];
  const signer = body["authorizedSigner"];
  const expiresAt = body["expiresAt"];
  let amount: bigint;
  let voucher: Uint8Array | undefined;
  // The precompile check of this claim's voucher, as the program takes it before `settle_and_seal` (`actOf`): the
  // authorized signer the payload names, the voucher signature presented, and the message over the channel, the
  // claim's amount, which x402's upto server signs as the cumulative amount, and the payload's expiry.
  let check: Uint8Array | undefined;
  try {
    amount = BigInt(p.requirements.amount);
    voucher = typeof signature === "string" && signature !== "" ? new Uint8Array(getBase58Encoder().encode(signature)) : undefined;
    if (amount > 0n && voucher !== undefined && typeof channel === "string" && typeof signer === "string" && Number.isSafeInteger(expiresAt)) {
      const channelKey = new Uint8Array(getBase58Encoder().encode(channel));
      const signerKey = new Uint8Array(getBase58Encoder().encode(signer));
      if (channelKey.length === 32 && signerKey.length === 32 && voucher.length === 64) {
        check = voucherCheck(signerKey, voucher, voucherMessage(channelKey, amount, BigInt(expiresAt as number)));
      }
    }
  } catch {
    return { state: "unreadable", reason: "unparseable", foreign: [] };
  }
  if (typeof channel !== "string" || (amount > 0n && check === undefined)) return { state: "unreadable", reason: "unparseable", foreign: [] };
  try {
    const history = await solanaRpc(node, "getSignaturesForAddress", [channel, { commitment: "finalized", limit: HISTORY }], at.deadline);
    if (!Array.isArray(history)) return { state: "unreadable", reason: "unparseable", foreign: [] };
    // The first transaction of the history that ended the channel by another act, with the slot the listing places it in.
    let other: { readonly transaction: string; readonly slot: bigint | undefined } | undefined;
    for (const h of history) {
      if (!isObject(h) || typeof h["signature"] !== "string" || h["err"] !== null) continue;
      const tx = await solanaRpc(
        node,
        "getTransaction",
        [h["signature"], { encoding: "json", commitment: "finalized", maxSupportedTransactionVersion: 1 }],
        at.deadline,
      );
      if (isObject(tx) && isObject(tx["meta"]) && tx["meta"]["err"] !== null) continue;
      const act = actOf(tx, channel, amount, check);
      if (act === "this") {
        const landed = h["signature"];
        const settled = (presented: "yes" | "unshown"): ReadAnswer => ({ state: "settled", transaction: landed, finality: "finalized", presented, foreign: [] });
        // A cancel carries no voucher, so which body it was is not shown.
        if (voucher === undefined) return settled("unshown");
        // A transaction this settler named belongs to the row that named it, whose own record decides it: to any other
        // row, which body it was is not shown.
        if ((await sent.blockhashOf(landed)) !== undefined) return settled("unshown");
        // Landed by another route, it carries the presented voucher signature, which the receiver authorizer made over
        // the channel, the amount and the expiry, and no other member of the body. Bodies that differ outside the
        // voucher are rows of their own. Only a row given to the class at a `confirmed` slot below the slot the
        // transaction landed in, so before it landed, can be the body that landed; of those, the first row read
        // against the transaction is shown as its body, and no other.
        const slot = h["slot"];
        const given = await sent.givenAt(at.row);
        const before = typeof slot === "number" && given !== undefined && given < BigInt(slot);
        return settled(before && (await sent.landedFor(landed, at.row)) ? "yes" : "unshown");
      }
      if (act === "other") other ??= { transaction: h["signature"], slot: slotOf(h["slot"]) };
    }
    const account = await solanaRpc(node, "getAccountInfo", [channel, { encoding: "base64", commitment: "finalized" }], at.deadline);
    const value = isObject(account) ? account["value"] : undefined;
    const open =
      isObject(value) &&
      value["owner"] === PAYMENT_CHANNELS_PROGRAM &&
      Array.isArray(value["data"]) &&
      typeof value["data"][0] === "string" &&
      Buffer.from(value["data"][0], "base64")[STATUS_OFFSET] === OPEN;
    if (open) {
      if (at.transaction === undefined) return pendingAs("instrument-live");
      const fate = await fateOf(node, at.transaction, sent, at.deadline);
      if (fate.state === "pending" && fate.reason === "instrument-live" && classPending !== undefined) {
        const key = `upto:${p.requirements.network}:${channel}`;
        if ((await classPending.get(key)) === at.transaction) await classPending.delete(key);
      }
      return fate;
    }
    // Another claim or cancel of the channel landed: this one never can. The answer rests on that transaction, read at
    // `finalized` with no error, and on the program, never on the listing being whole (lcp's read-status rule 25): a
    // channel takes one `settle_and_seal` that succeeds, which seals it, no instruction returns it to `Open`, and its
    // address holds one channel ever, `open` refusing an `open_slot` more than `OPEN_SLOT_WINDOW` slots old and
    // `distribute` freeing the address only past it (solana-foundation/payment-channels `settle_and_seal.rs`, `open.rs`,
    // `distribute.rs`). So no transaction a short listing leaves out can be this claim landed.
    //
    // The answer states as `through` the head the read reached at `finalized`: the slot the node read the channel's
    // account at (its answer's context slot), read after the listing, or the slot the listing places the other act in
    // where that is later. An account answer that names no slot names no head, and a read that names none answers no
    // `failed` (read-status rule 25): `pending`, `absence-unproven`.
    if (other !== undefined) {
      const head = isObject(account) && isObject(account["context"]) ? slotOf(account["context"]["slot"]) : undefined;
      if (head === undefined) return pendingAs("absence-unproven");
      const through = other.slot !== undefined && other.slot > head ? other.slot : head;
      return { state: "failed", reason: "instrument-consumed", transaction: other.transaction, through, foreign: [] };
    }
    // No channel, or one no longer open whose settle the history does not show: nothing is decided from an absence.
    const unseen = value === null && history.length === 0 ? "not-found" : "search-incomplete";
    if (at.transaction !== undefined) {
      const fate = await fateOf(node, at.transaction, sent, at.deadline);
      if (fate.state === "pending" && fate.reason === "below-mark") return fate;
    }
    return pendingAs(unseen, at.transaction);
  } catch {
    return { state: "unreadable", reason: "transport", foreign: [] };
  }
}
