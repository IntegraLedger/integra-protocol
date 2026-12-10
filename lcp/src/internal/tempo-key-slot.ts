/**
 * The read of a key slot in Tempo's account keychain: the entry `keys[account][keyId]` the keychain writes when it
 * authorizes a key. The keychain registers a key id for an account once: it refuses a key id it holds
 * (`KeyAlreadyExists`) or has revoked (`KeyAlreadyRevoked`), and an authorization whose `expiry` is not after the
 * block's timestamp (`ExpiryInPast`) (tempoxyz/tempo `tempo/v1.19.3` `crates/precompiles/src/account_keychain/mod.rs:316-334`);
 * a revoked key keeps `is_revoked` (`:484-490`). A transaction whose inline key authorization the keychain refuses is
 * invalid and is not included (`crates/evm/src/handler.rs:932-940`), and one it accepts registers the key before the
 * transaction's calls run, outside their checkpoint, so that a reverted transaction keeps it (`:833-836`, `:1277-1279`).
 * `getKey(account, keyId)` answers the key id where the key is held, and a blank entry with `isRevoked` where it was
 * revoked (`mod.rs:552-575`; `crates/contracts/src/precompiles/account_keychain.rs:76-82`, `:180`).
 *
 * The account can also burn a key authorization's witness (`burnKeyAuthorizationWitness`, `mod.rs:457-465`), after
 * which the keychain refuses every key authorization of that account carrying it (`:1198-1221`), so the presented one
 * can no longer land, its slot unconsumed. `isKeyAuthorizationWitnessBurned(account, witness)` answers the burn mark
 * (`account_keychain.rs:214-215`), and a burn emits `KeyAuthorizationWitnessBurned(account, witness)`, both indexed
 * (`:106-107`). The read's single-use value is the slot together with that mark for H.
 */
import { addressWord, bytesOf, concat, hexOf, keccakHex, sameBytes, uintOf, type Hex } from "../evm-abi.js";
import { isObject } from "../fields.js";
import { isRefusal } from "../refusal.js";
import { ACCOUNT_KEYCHAIN, decodeTempoTx } from "../tempo.js";
import { namesAsked, ReaderError, rejected, type EvmReader, type EvmWalk } from "./evm.js";
import { addressTopic, search } from "./evm-x402.js";
import type { UnreadableReason } from "./read.js";
import { readKeyAuthorization } from "./key-authorization.js";
import { carriedKeyAuthorization, tempoSender, type Inclusion } from "./tempo-envelope.js";
import { inclusionIn, protocolNonceOf, scanBlock, walkDown, type ConsumedAt, type TempoSearchReader, type Walked } from "./tempo-nonce.js";

/** `getKey(address,address)`. */
export const GET_KEY_SELECTOR = "0xbc298553" as const;

/** `isKeyAuthorizationWitnessBurned(address,bytes32)`. */
export const WITNESS_BURNED_SELECTOR = keccakHex("isKeyAuthorizationWitnessBurned(address,bytes32)").slice(0, 10) as Hex;

/** keccak256("KeyAuthorizationWitnessBurned(address,bytes32)"). */
export const KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC = keccakHex("KeyAuthorizationWitnessBurned(address,bytes32)");

/**
 * The keychain calls that authorize a key, each taking the key id as its first argument: `authorizeKey` in its three
 * forms and `authorizeAdminKey` (`crates/contracts/src/precompiles/account_keychain.rs:109-143`).
 */
export const AUTHORIZE_SELECTORS: readonly Hex[] = [
  "0x54063a55", // authorizeKey(address,uint8,uint64,bool,(address,uint256)[])
  "0x980a6025", // authorizeKey(address,uint8,(uint64,bool,(address,uint256,uint64)[],bool,(address,(bytes4,address[])[])[]))
  "0xe3c154d2", // authorizeKey(address,uint8,(uint64,bool,(address,uint256,uint64)[],bool,(address,(bytes4,address[])[])[]),bytes32)
  "0x9a424307", // authorizeAdminKey(address,uint8,bytes32)
];

/**
 * A key slot: the account, the key id, the `expiry` the key authorization signs, null where it signs none, and the
 * witness it carries, H, whose burn for the account cancels it.
 */
export interface KeySlot {
  readonly account: Hex;
  readonly keyId: Hex;
  readonly expiry: bigint | null;
  readonly witness: Hex;
}

/**
 * `getKey(account, keyId)` in the state after `block`: whether it names the key, its `expiry`, and whether it reads the
 * key revoked. An answer that is not the five words of `KeyInfo`, or that names another key, rejects `malformed`.
 */
async function keyInfoAt(
  account: Hex,
  keyId: Hex,
  reader: Pick<EvmReader, "call">,
  block: bigint,
): Promise<{ readonly named: boolean; readonly expiry: bigint; readonly revoked: boolean }> {
  const data = hexOf(concat([bytesOf(GET_KEY_SELECTOR)!, addressWord(account), addressWord(keyId)]));
  const answer = bytesOf(await reader.call(ACCOUNT_KEYCHAIN, data, block));
  if (answer === undefined || answer.length !== 160) throw new ReaderError("malformed", "ill-formed getKey answer");
  const key = answer.subarray(32, 64);
  const revoked = uintOf(answer.subarray(128, 160));
  if (key.subarray(0, 12).some((x) => x !== 0) || revoked > 1n) throw new ReaderError("malformed", "ill-formed getKey answer");
  const id = uintOf(key);
  if (id !== 0n && !sameBytes(hexOf(key.subarray(12)), keyId)) throw new ReaderError("malformed", "getKey named another key");
  return { named: id !== 0n, expiry: uintOf(answer.subarray(64, 96)), revoked: revoked === 1n };
}

/**
 * Whether the slot is consumed in the state after `block`: `getKey` names the key, or reads it revoked. An answer that
 * is not the five words of `KeyInfo`, or that names another key, rejects `malformed`.
 */
export async function slotConsumedAt(slot: KeySlot, reader: Pick<EvmReader, "call">, block: bigint): Promise<boolean> {
  const k = await keyInfoAt(slot.account, slot.keyId, reader, block);
  return k.named || k.revoked;
}

/**
 * Whether the account's key `keyId` is in force at the block `head`, as the keychain holds a key it lets sign: `getKey`
 * read in the state after that block names it, not revoked, and its `expiry` is after the block's timestamp (the
 * keychain's own test of an active key, tempoxyz/tempo `tempo/v1.19.3`
 * `crates/precompiles/src/account_keychain/mod.rs:1258-1289`; `getKey` names a held key whatever its expiry and blanks a
 * revoked one, `:553-574`). An answer out of form rejects `malformed`.
 */
export async function keyInForceAt(
  account: Hex,
  keyId: Hex,
  reader: Pick<EvmReader, "call">,
  head: { readonly number: bigint; readonly timestamp: bigint },
): Promise<boolean> {
  const k = await keyInfoAt(account, keyId, reader, head.number);
  return k.named && !k.revoked && k.expiry > head.timestamp;
}

/**
 * Whether the account has burned the slot's witness in the state after `block`. An answer that is not one word holding
 * 0 or 1 rejects `malformed`.
 */
export async function witnessBurnedAt(slot: KeySlot, reader: Pick<EvmReader, "call">, block: bigint): Promise<boolean> {
  const data = hexOf(concat([bytesOf(WITNESS_BURNED_SELECTOR)!, addressWord(slot.account), bytesOf(slot.witness, 32)!]));
  const answer = bytesOf(await reader.call(ACCOUNT_KEYCHAIN, data, block));
  if (answer === undefined || answer.length !== 32 || uintOf(answer) > 1n) throw new ReaderError("malformed", "ill-formed isKeyAuthorizationWitnessBurned answer");
  return uintOf(answer) === 1n;
}

/** A head as the read reads it: its number and its timestamp. */
export interface SlotHead {
  readonly number: bigint;
  readonly timestamp: bigint;
}

/**
 * The slot and the witness's burn mark as read at the final mark and at the latest head (`Facts.value`, consumed where
 * either reads consumed), the block the slot was first read consumed at, and the one the mark was first read burned at.
 */
export interface SlotRead {
  readonly value: {
    readonly consumed: boolean;
    readonly lapsed: boolean;
    readonly mark: "finalized" | "latest";
    readonly head: { readonly consumed: boolean };
  };
  readonly consumedAt?: bigint;
  readonly burnedAt?: bigint;
}

/**
 * The slot read at `final` and at `latest`. Its validity has passed where the final head's timestamp is at or past the
 * signed `expiry` (read at `finalized`), or the latest head's only (read at `latest`); a slot whose key authorization
 * signs no expiry never lapses. The keychain never clears a slot and registers none whose `expiry` is not after the
 * block's timestamp, so a slot read unconsumed at a head past `expiry` is never consumed by the presented key
 * authorization. The witness's burn mark is read at the same two heads beside the slot.
 */
export async function readSlot(slot: KeySlot, reader: Pick<EvmReader, "call">, final: SlotHead, latest: SlotHead): Promise<SlotRead> {
  const slotFinal = await slotConsumedAt(slot, reader, final.number);
  const slotHead = latest.number === final.number ? slotFinal : await slotConsumedAt(slot, reader, latest.number);
  const burnedFinal = await witnessBurnedAt(slot, reader, final.number);
  const burnedHead = latest.number === final.number ? burnedFinal : await witnessBurnedAt(slot, reader, latest.number);
  const consumedFinal = slotFinal || burnedFinal;
  const consumedHead = slotHead || burnedHead;
  const lapsedFinal = slot.expiry !== null && final.timestamp >= slot.expiry;
  const lapsedLatest = slot.expiry !== null && latest.timestamp >= slot.expiry;
  const value = {
    consumed: consumedFinal,
    lapsed: lapsedFinal || lapsedLatest,
    mark: lapsedFinal || !lapsedLatest ? ("finalized" as const) : ("latest" as const),
    head: { consumed: consumedHead },
  };
  const consumedAt = slotFinal ? final.number : slotHead ? latest.number : undefined;
  const burnedAt = burnedFinal ? final.number : burnedHead ? latest.number : undefined;
  return { value, ...(consumedAt === undefined ? {} : { consumedAt }), ...(burnedAt === undefined ? {} : { burnedAt }) };
}

/**
 * The walk to the first block at which `consumed` holds, read so at `hi` (`walkDown`), resumed from `from`, else begun at
 * `hi`, never at a position a caller gave. A read that fails ends it by the reason the reader names (`rejected`),
 * `history-gap` where the endpoint does not hold that block's state.
 */
function walkTo(consumed: (block: bigint) => Promise<boolean>, of: EvmWalk["of"], hi: bigint, from: EvmWalk | undefined) {
  const at: ConsumedAt = async (block) => {
    try {
      return await consumed(block);
    } catch (e) {
      return { unreadable: rejected(e) };
    }
  };
  return walkDown(at, from ?? { of, consumed: hi });
}

/**
 * The log filter of the account's burn of the slot's witness: the keychain's `KeyAuthorizationWitnessBurned` naming
 * the account and the witness, which a burn emits, so that a search meets the burn with no read of state.
 */
export function burnFilter(slot: KeySlot): { address: Hex; topics: readonly (Hex | null)[] } {
  return { address: ACCOUNT_KEYCHAIN, topics: [KEY_AUTHORIZATION_WITNESS_BURNED_TOPIC, addressTopic(slot.account), slot.witness] };
}

/**
 * The transaction that burned the slot's witness, its mark read burned at `hi`, the walk (`burn`) resumed from `from`,
 * else begun at `hi`: the first block at which the mark reads burned (`walkTo`), and in it the keychain's
 * `KeyAuthorizationWitnessBurned` log naming the account and the witness; none where that block holds no such log, the
 * walk then closed at that block. A read that fails ends the walk at its position, with its reason, `history-gap` where
 * the endpoint does not hold a block's state.
 */
export async function burnConsumer(slot: KeySlot, reader: TempoSearchReader, hi: bigint, from?: EvmWalk): Promise<Walked> {
  const w = await walkTo((block) => witnessBurnedAt(slot, reader, block), "burn", hi, from);
  if (!w.found) return { walk: w.walk, why: w.why! };
  const found = await search(reader, [burnFilter(slot)], w.walk.consumed, w.walk.consumed);
  if ("unreadable" in found) return { walk: w.walk, why: found.unreadable };
  const t = found.entries[0]?.transactionHash;
  return t === undefined ? { walk: w.walk } : { walk: w.walk, transaction: t.toLowerCase() as Hex };
}

/**
 * What one call read of the walk to the transaction that consumed a slot (`Walked`), with the transaction's sender where
 * it found one, and the transactions of the slot's first consumed block it met and could not decode.
 */
export interface SlotWalked extends Walked {
  readonly sender?: Hex;
  readonly undecoded: readonly Hex[];
}

/**
 * The transaction that consumed the slot, read consumed at `hi`, the walk (`slot`) resumed from `from`, else begun at
 * `hi`: the first block at which the slot reads consumed (`walkTo`), whatever position the caller gave; then, in that
 * block's transactions in their order from the walk's `tx` on (`scanBlock`), the first of the account's whose key
 * authorization names the key id, or whose own call to the keychain authorizes it, read from the transaction's signed
 * bytes as that block includes it (`inclusionIn`: its header read once where a transaction carries a keychain signature
 * of type `0x03`). A transaction whose bytes do not decode is named in `undecoded`. A read that fails, of the slot or
 * of the block's transactions or its header, ends the walk at its position by the reason the reader names (`rejected`),
 * `history-gap` where the endpoint does not hold that block's state; and where none is found, one of the block's
 * transactions whose signed bytes, body or receipt the endpoint does not return ends it at that transaction,
 * `history-gap`, the node not holding what its own block's list names, and one it answers out of the reader's form
 * `unparseable`, never a transaction that does not decode, so that the next call reads it again (read-status rule 19).
 */
export async function slotConsumer(slot: KeySlot, reader: TempoSearchReader, hi: bigint, from?: EvmWalk): Promise<SlotWalked> {
  const w = await walkTo((block) => slotConsumedAt(slot, reader, block), "slot", hi, from);
  if (!w.found) return { walk: w.walk, why: w.why!, undecoded: [] };
  let hashes: readonly Hex[];
  try {
    hashes = await reader.blockTransactions(w.walk.consumed);
  } catch (e) {
    return { walk: w.walk, why: rejected(e), undecoded: [] };
  }
  const included = inclusionIn(reader, w.walk.consumed);
  const scan = await scanBlock(hashes, w.walk.tx ?? 0, (hash) => registers(slot, hash, reader, included));
  const walk: EvmWalk = { ...w.walk, ...(scan.index === 0 ? {} : { tx: scan.index }) };
  return {
    walk,
    undecoded: scan.undecoded,
    ...(scan.found === undefined ? {} : { transaction: scan.found, sender: slot.account.toLowerCase() as Hex }),
    ...(scan.why === undefined ? {} : { why: scan.why }),
  };
}

/** Whether `input` is a keychain call that authorizes `keyId`. */
function authorizes(to: Hex | null, input: Uint8Array, keyId: Hex): boolean {
  if (to === null || !sameBytes(to, ACCOUNT_KEYCHAIN) || input.length < 36) return false;
  const selector = hexOf(input.subarray(0, 4));
  return AUTHORIZE_SELECTORS.some((s) => sameBytes(s, selector)) && sameBytes(hexOf(input.subarray(4, 36)), hexOf(addressWord(keyId)));
}

/**
 * Whether the transaction `hash` is the account's and registers the slot's key: a `0x76` or `0x78` transaction by its
 * sender, read as its block includes it (`included`), its key authorization (item 13) and its calls, from its signed
 * bytes; a transaction of another type by the sender, recipient and input the node reads for it. A keychain call counts
 * only where the transaction succeeded. `undecodable` where its bytes do not decode; `unreadable` where the node does
 * not return its bytes (`null` or empty), its body or its receipt, `history-gap`, the node not holding a transaction
 * its own block's list names, or answers one out of the reader's form, signed bytes whose keccak256 is not `hash` among
 * them, `unparseable`.
 */
async function registers(
  slot: KeySlot,
  hash: Hex,
  reader: TempoSearchReader,
  included: (wire: Uint8Array) => Promise<Inclusion | undefined>,
): Promise<boolean | "undecodable" | { readonly unreadable: UnreadableReason }> {
  const raw = await reader.raw(hash);
  const wire = typeof raw === "string" ? bytesOf(raw) : undefined;
  if (raw !== null && wire === undefined) return { unreadable: "unparseable" };
  if (wire === undefined || wire.length === 0) return { unreadable: "history-gap" };
  // Signed bytes whose keccak256 is not the hash asked are another transaction's, out of the reader's form.
  if (!sameBytes(keccakHex(wire), hash)) return { unreadable: "unparseable" };
  if (wire[0] === 0x76 || wire[0] === 0x78) {
    const tx = decodeTempoTx(wire);
    const sender = tempoSender(wire, await included(wire));
    const carried = carriedKeyAuthorization(wire);
    if (isRefusal(tx) || isRefusal(sender) || isRefusal(carried)) return "undecodable";
    if (!sameBytes(sender, slot.account)) return false;
    if (carried !== undefined) {
      const k = readKeyAuthorization(carried);
      if (isRefusal(k)) return "undecodable";
      if (sameBytes(k.keyId, slot.keyId)) return true;
    }
    return tx.calls.some((c) => authorizes(c.to, c.input, slot.keyId)) ? succeeded(hash, reader) : false;
  }
  if (protocolNonceOf(wire) === undefined) return "undecodable";
  const t = await reader.transaction(hash);
  if (t === null) return { unreadable: "history-gap" };
  const input = isObject(t) && namesAsked(t.hash, hash) ? bytesOf(t.input) : undefined;
  if (input === undefined || typeof t.from !== "string") return { unreadable: "unparseable" };
  return sameBytes(t.from, slot.account) && authorizes(t.to, input, slot.keyId) ? succeeded(hash, reader) : false;
}

/**
 * Whether the transaction's receipt shows it succeeded: a keychain call's registration is undone where the call reverts.
 * A receipt the node does not return is `unreadable`, `history-gap`, and one out of the reader's form, one that names
 * another transaction among them, `unparseable`.
 */
async function succeeded(hash: Hex, reader: TempoSearchReader): Promise<boolean | { readonly unreadable: UnreadableReason }> {
  const r = await reader.receipt(hash);
  if (r === null) return { unreadable: "history-gap" };
  return isObject(r) && namesAsked(r.transactionHash, hash) && (r.status === 0 || r.status === 1) ? r.status === 1 : { unreadable: "unparseable" };
}
