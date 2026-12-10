/**
 * Signed EVM transactions, read from their bytes. `evmTransaction`: a transaction of a type Tempo's node includes
 * beside its own `0x76` (tempoxyz/tempo `tempo/v1.19.3` `crates/primitives/src/transaction/envelope.rs:48-67`): legacy
 * with EIP-155's chain id, EIP-2930 (`0x01`), EIP-1559 (`0x02`) and EIP-7702 (`0x04`), read for its chain id, its nonce,
 * the hash its sender signed, its sender and the bytes it signed. `../mpp-tempo.ts` reads a Tempo charge's push that
 * landed in one. `signedBody`: the body the block walk classifies a transaction it met by, its sender, recipient and
 * call data, from the signed bytes the walk held to the transaction's hash, for EIP-2718's types 0 to 4. No entry point
 * exports these names.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { concat, hexOf, keccak, type Hex } from "../evm-abi.js";
import { rlpDecode, rlpList, rlpUint, rlpUintBytes, type RlpItem } from "../rlp.js";

/** A signed EVM transaction as read: its chain id, nonce, signing payload and its hash, and its sender. */
export interface EvmTransaction {
  readonly chainId: bigint;
  readonly nonce: bigint;
  /** The bytes the sender signed: the type byte, where typed, and the RLP list of the fields before the signature. */
  readonly payload: Uint8Array;
  /** keccak256 of `payload`, the hash the sender signed. */
  readonly signed: Hex;
  readonly sender: Hex;
}

/**
 * A signed transaction's body, read from its signed bytes: its EIP-2718 type, 0 for a legacy transaction; its sender,
 * the address of the key its signature recovers; its recipient, null for a contract creation; and its call data.
 */
export interface SignedBody {
  readonly type: 0 | 1 | 2 | 3 | 4;
  readonly from: Hex;
  readonly to: Hex | null;
  readonly input: Hex;
}

const MAX_DEPTH = 8;

/**
 * One form of signed transaction: its field count before the signature's three, which of those fields are lists (the
 * access, blob-hash and authorization lists), where its recipient and its call data are, and whether its recipient may
 * be empty, a contract creation.
 */
interface Form {
  readonly fields: number;
  readonly lists: readonly number[];
  readonly to: number;
  readonly data: number;
  readonly creates: boolean;
}

/** rlp([nonce, gasPrice, gas, to, value, data, v, r, s]). */
const LEGACY: Form = { fields: 6, lists: [], to: 3, data: 5, creates: true };
/**
 * Each typed form by its type byte (EIP-2718): EIP-2930's fields, EIP-1559's, EIP-4844's (its blob transaction as a
 * block holds it, without the blobs the network form carries beside it) and EIP-7702's, whose recipient is never empty.
 */
const TYPED: Readonly<Record<number, Form>> = {
  0x01: { fields: 8, lists: [7], to: 4, data: 6, creates: true },
  0x02: { fields: 9, lists: [8], to: 5, data: 7, creates: true },
  0x03: { fields: 11, lists: [8, 10], to: 5, data: 7, creates: false },
  0x04: { fields: 10, lists: [8, 9], to: 5, data: 7, creates: false },
};

/** What `decoded` reads of a signed transaction. */
interface Decoded {
  readonly type: number;
  /** Absent for a legacy transaction signed without EIP-155's chain id. */
  readonly chainId?: bigint;
  readonly nonce: bigint;
  readonly payload: Uint8Array;
  readonly signed: Hex;
  readonly sender: Hex;
  /** The recipient, null where it is empty; undefined where it is neither empty nor 20 bytes. */
  readonly to: Hex | null | undefined;
  readonly input: Hex;
}

/**
 * The signed transaction `wire`, of one of the typed forms `types` names or a legacy transaction, or undefined where it
 * is none: a typed transaction is its type byte then the RLP list of its fields and its signature (`yParity`, `r`, `s`),
 * the payload the type byte ‖ rlp(the fields); a legacy transaction is rlp([nonce, gasPrice, gas, to, value, data, v, r,
 * s]) with `v` EIP-155's, 35 or 36 above twice the chain id, the payload rlp([the six fields, chainId, 0, 0]), or, where
 * `unprotected`, 27 or 28, the payload rlp(the six fields) (the yellow paper's, before EIP-155). Every integer canonical,
 * the signature's `s` in the lower half of the order (EIP-2), and the sender the address of the key the signature
 * recovers over keccak256 of the payload.
 */
function decoded(wire: Uint8Array, types: readonly number[], unprotected: boolean): Decoded | undefined {
  if (wire.length === 0) return undefined;
  const type = wire[0]! < 0xc0 ? wire[0]! : 0;
  const form = type === 0 ? LEGACY : types.includes(type) ? TYPED[type] : undefined;
  if (form === undefined) return undefined;
  const top = rlpDecode(type === 0 ? wire : wire.subarray(1), MAX_DEPTH);
  if (top === undefined || top.kind !== "list") return undefined;
  const items = top.items;
  const fields = form.fields;
  if (items.length !== fields + 3) return undefined;
  for (const [i, item] of items.entries()) {
    if (form.lists.includes(i) ? item.kind !== "list" : item.kind !== "bytes") return undefined;
  }
  const uint = (i: number): bigint | undefined => rlpUint(items[i]);
  const [v, r, s] = [uint(fields), uint(fields + 1), uint(fields + 2)];
  if (v === undefined || r === undefined || s === undefined) return undefined;
  let chainId: bigint | undefined;
  let nonce: bigint | undefined;
  let parity: number;
  let payload: Uint8Array;
  const raws = (n: number): Uint8Array[] => items.slice(0, n).map((i: RlpItem) => i.raw);
  if (type === 0) {
    nonce = uint(0);
    if (v >= 37n) {
      chainId = (v - 35n) / 2n;
      parity = Number((v - 35n) % 2n);
      payload = rlpList([...raws(6), rlpUintBytes(chainId), Uint8Array.of(0x80), Uint8Array.of(0x80)]);
    } else if (unprotected && (v === 27n || v === 28n)) {
      parity = Number(v - 27n);
      payload = rlpList(raws(6));
    } else {
      return undefined;
    }
  } else {
    if (v > 1n) return undefined;
    chainId = uint(0);
    if (chainId === undefined) return undefined;
    nonce = uint(1);
    parity = Number(v);
    payload = concat([Uint8Array.of(type), rlpList(raws(fields))]);
  }
  if (nonce === undefined) return undefined;
  const at = (i: number): Uint8Array => (items[i] as { bytes: Uint8Array }).bytes;
  const recipient = at(form.to);
  const to = recipient.length === 20 ? hexOf(recipient) : recipient.length === 0 && form.creates ? null : undefined;
  const hash = keccak(payload);
  try {
    const word = (x: bigint): Uint8Array => Uint8Array.from(Buffer.from(x.toString(16).padStart(64, "0"), "hex"));
    const sig = secp256k1.Signature.fromBytes(concat([word(r), word(s)]), "compact");
    if (sig.hasHighS()) return undefined;
    const key = sig.addRecoveryBit(parity).recoverPublicKey(hash).toBytes(false).subarray(1);
    return {
      type,
      ...(chainId === undefined ? {} : { chainId }),
      nonce,
      payload,
      signed: hexOf(hash),
      sender: hexOf(keccak(key).subarray(12)),
      to,
      input: hexOf(at(form.data)),
    };
  } catch {
    return undefined;
  }
}

/**
 * The signed transaction `wire`, or undefined where it is not one of Tempo's forms: EIP-2930's, EIP-1559's or EIP-7702's
 * typed transaction, or a legacy transaction with EIP-155's chain id, as `decoded` reads each. A legacy transaction
 * without EIP-155's chain id names no chain, and is undefined.
 */
export function evmTransaction(wire: Uint8Array): EvmTransaction | undefined {
  const t = decoded(wire, [0x01, 0x02, 0x04], false);
  if (t === undefined || t.chainId === undefined) return undefined;
  return { chainId: t.chainId, nonce: t.nonce, payload: t.payload, signed: t.signed, sender: t.sender };
}

/**
 * The body of the signed transaction `wire`, of EIP-2718's types 0 to 4: legacy, with EIP-155's chain id or without it,
 * EIP-2930 (`0x01`), EIP-1559 (`0x02`), EIP-4844 (`0x03`) and EIP-7702 (`0x04`), each as `decoded` reads it, its
 * recipient 20 bytes or, where the form admits a contract creation, empty. Undefined for any other bytes: a type lcp
 * does not read, as an OP Stack deposit (`0x7e`), an Arbitrum (`0x64` to `0x6a`), Polygon state-sync (`0x7f`) or Tempo
 * (`0x76`) transaction, or bytes that are no transaction of these forms.
 */
export function signedBody(wire: Uint8Array): SignedBody | undefined {
  const t = decoded(wire, [0x01, 0x02, 0x03, 0x04], true);
  if (t === undefined || t.to === undefined) return undefined;
  return { type: t.type as SignedBody["type"], from: t.sender, to: t.to, input: t.input };
}

/** Whether `bytes` holds `needle` anywhere. */
export function holds(bytes: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}
