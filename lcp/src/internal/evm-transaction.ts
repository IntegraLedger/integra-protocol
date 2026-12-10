/**
 * A signed EVM transaction of a type Tempo's node includes beside its own `0x76` (tempoxyz/tempo `tempo/v1.19.3`
 * `crates/primitives/src/transaction/envelope.rs:48-67`): legacy with EIP-155's chain id, EIP-2930 (`0x01`), EIP-1559
 * (`0x02`) and EIP-7702 (`0x04`), read for its chain id, its nonce, the hash its sender signed, its sender and the bytes
 * it signed. `../mpp-tempo.ts` reads a Tempo charge's push that landed in one; no entry point exports these names.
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

const MAX_DEPTH = 8;
/** Each typed form: its field count before the signature's three, and which of those are lists (the access and authorization lists). */
const TYPED: Readonly<Record<number, { readonly fields: number; readonly lists: readonly number[] }>> = {
  0x01: { fields: 8, lists: [7] },
  0x02: { fields: 9, lists: [8] },
  0x04: { fields: 10, lists: [8, 9] },
};

/**
 * The signed transaction `wire`, or undefined where it is not one of these forms: a typed transaction, its type byte
 * then the RLP list of its fields and its signature (`yParity`, `r`, `s`), its fields EIP-2930's, EIP-1559's or
 * EIP-7702's, the payload the type byte ‖ rlp(the fields); or a legacy transaction, rlp([nonce, gasPrice, gas, to,
 * value, data, v, r, s]) with `v` EIP-155's, 35 or 36 above twice the chain id, the payload rlp([the six fields,
 * chainId, 0, 0]). Every integer canonical, the signature's `s` in the lower half of the order (EIP-2), and the sender
 * the address of the key the signature recovers over keccak256 of the payload. A legacy transaction without EIP-155's
 * chain id names no chain, and is undefined.
 */
export function evmTransaction(wire: Uint8Array): EvmTransaction | undefined {
  if (wire.length === 0) return undefined;
  const typed = TYPED[wire[0]!];
  if (typed === undefined && wire[0]! < 0xc0) return undefined;
  const top = rlpDecode(typed === undefined ? wire : wire.subarray(1), MAX_DEPTH);
  if (top === undefined || top.kind !== "list") return undefined;
  const items = top.items;
  const fields = typed === undefined ? 6 : typed.fields;
  if (items.length !== fields + 3) return undefined;
  for (const [i, item] of items.entries()) {
    const list = typed !== undefined && typed.lists.includes(i);
    if (list ? item.kind !== "list" : item.kind !== "bytes") return undefined;
  }
  const uint = (i: number): bigint | undefined => rlpUint(items[i]);
  const [v, r, s] = [uint(fields), uint(fields + 1), uint(fields + 2)];
  if (v === undefined || r === undefined || s === undefined) return undefined;
  let chainId: bigint | undefined;
  let nonce: bigint | undefined;
  let parity: number;
  let payload: Uint8Array;
  const raws = (n: number): Uint8Array[] => items.slice(0, n).map((i: RlpItem) => i.raw);
  if (typed === undefined) {
    if (v < 37n) return undefined;
    chainId = (v - 35n) / 2n;
    parity = Number((v - 35n) % 2n);
    nonce = uint(0);
    payload = rlpList([...raws(6), rlpUintBytes(chainId), Uint8Array.of(0x80), Uint8Array.of(0x80)]);
  } else {
    if (v > 1n) return undefined;
    chainId = uint(0);
    nonce = uint(1);
    parity = Number(v);
    payload = concat([Uint8Array.of(wire[0]!), rlpList(raws(fields))]);
  }
  if (chainId === undefined || nonce === undefined) return undefined;
  const hash = keccak(payload);
  try {
    const word = (x: bigint): Uint8Array => Uint8Array.from(Buffer.from(x.toString(16).padStart(64, "0"), "hex"));
    const sig = secp256k1.Signature.fromBytes(concat([word(r), word(s)]), "compact");
    if (sig.hasHighS()) return undefined;
    const key = sig.addRecoveryBit(parity).recoverPublicKey(hash).toBytes(false).subarray(1);
    return { chainId, nonce, payload, signed: hexOf(hash), sender: hexOf(keccak(key).subarray(12)) };
  } catch {
    return undefined;
  }
}

/** Whether `bytes` holds `needle` anywhere. */
export function holds(bytes: Uint8Array, needle: Uint8Array): boolean {
  outer: for (let i = 0; i + needle.length <= bytes.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}
