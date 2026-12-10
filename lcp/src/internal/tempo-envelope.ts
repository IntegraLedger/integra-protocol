/**
 * The signed Tempo `0x76` envelope, and the `0x78` form a sender's client sends a fee payer: its items, the bytes its
 * sender signed, its sender and a keychain signature's key, and the signatures of its authorization list. `../tempo.ts` reads the calls and the expiring nonce hash through these, and `../mpp-session.ts`
 * reads the sender and the authorization list's signatures of a session's opening; no entry point exports these names.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { concat, hexOf, keccak, type Hex } from "../evm-abi.js";
import { isRefusal, refusal, type Refusal } from "../refusal.js";
import { rlpBytes, rlpDecode, rlpList, rlpUint, type RlpItem } from "../rlp.js";
import { TEMPO_HARDFORKS } from "./tempo-hardforks.js";

/** The type byte of a Tempo transaction. */
export const TEMPO_TX_TYPE = 0x76;
/**
 * The type byte of the form a sender's client sends a fee payer: the `0x76` list with the sender's 20-byte address in
 * the fee payer's slot, item 11 (ox 0.14.67, viem 2.58.10's, `tempo/TxEnvelopeTempo.js:15`, `feePayerMagic`, and
 * `serialize` with `format: "feePayer"`, `:391-466`, the layout ox 0.14.54 wrote), which a stock signer sends where the
 * challenge has the fee paid for the sender.
 */
export const TEMPO_FEE_PAYER_TX_TYPE = 0x78;
const MAX_WIRE_BYTES = 65_536;
const MAX_WIRE_DEPTH = 8;
/** Envelope positions: calls, nonce_key, valid_before, fee_token and fee_payer_signature. */
export const CALLS = 4;
const NONCE_KEY = 6;
export const VALID_BEFORE = 8;
const FEE_TOKEN = 10;
const FEE_PAYER_SIGNATURE = 11;
const AUTHORIZATION_LIST = 12;
const UINT_FIELDS = [0, 1, 2, 3, 6, 7, 8, 9] as const;

/** Tempo's signature lengths and type bytes (tempoxyz/tempo, `tt_signature.rs`). */
const SECP256K1_LENGTH = 65;
const P256_LENGTH = 129;
const WEBAUTHN_MIN = 128;
const WEBAUTHN_MAX = 2048;
const P256 = 0x01;
const WEBAUTHN = 0x02;
const KEYCHAIN_V1 = 0x03;
const KEYCHAIN_V2 = 0x04;
/** A configurable account's signature (Tempo T14): `0x05` ‖ rlp([account, config, approvals]). */
const CONFIGURABLE = 0x05;
/**
 * The most owners a configurable account's config names, and the most owner approvals its signature carries
 * (tempoxyz/tempo `tempo/v1.19.3` `crates/primitives/src/transaction/configurable_account/mod.rs:25-29`).
 */
const MAX_OWNERS = 48;
const MAX_OWNER_APPROVALS = 8;
/** The domain of a configurable account's owner approvals (`configurable_account/mod.rs:17-18`). */
const APPROVAL_DOMAIN = new TextEncoder().encode("tempo:configurable-account:signature");

/**
 * The envelope's items: `0x76` or `0x78`, then an RLP list of 14 items (13 fields and the sender's signature), or 15
 * when a key authorization precedes the signature. A `0x78` envelope's item 11 is a 20-byte address, the sender's. At
 * most 64 KiB and RLP depth 8.
 */
export function decodeEnvelope(wire: unknown): RlpItem[] | Refusal {
  if (!(wire instanceof Uint8Array)) return refusal("tempo/tx-malformed");
  if (wire.length > MAX_WIRE_BYTES) return refusal("tempo/tx-too-large");
  if (wire.length < 2 || (wire[0] !== TEMPO_TX_TYPE && wire[0] !== TEMPO_FEE_PAYER_TX_TYPE)) return refusal("tempo/tx-malformed");
  const top = rlpDecode(wire.subarray(1), MAX_WIRE_DEPTH);
  if (top === undefined || top.kind !== "list") return refusal("tempo/tx-malformed");
  const items = top.items;
  if (items.length !== 14 && items.length !== 15) return refusal("tempo/tx-malformed");
  for (const i of UINT_FIELDS) if (rlpUint(items[i]) === undefined) return refusal("tempo/tx-malformed");
  for (const i of [CALLS, 5, AUTHORIZATION_LIST]) if (items[i]!.kind !== "list") return refusal("tempo/tx-malformed");
  if (items[FEE_TOKEN]!.kind !== "bytes") return refusal("tempo/tx-malformed");
  if (items.length === 15 && items[13]!.kind !== "list") return refusal("tempo/tx-malformed");
  if (items[items.length - 1]!.kind !== "bytes") return refusal("tempo/tx-malformed");
  if (wire[0] === TEMPO_FEE_PAYER_TX_TYPE) {
    const slot = items[FEE_PAYER_SIGNATURE]!;
    if (slot.kind !== "bytes" || slot.bytes.length !== 20) return refusal("tempo/tx-malformed");
  }
  return items;
}

/** The nonce key of the expiring nonce, 2^256 - 1 (TIP-1009). */
export const EXPIRING_NONCE_KEY = (1n << 256n) - 1n;

/**
 * Whether the envelope signs the expiring nonce key with no `valid_before`. Tempo includes no such transaction: from T1,
 * under that key, its handler takes `valid_before` or refuses the transaction, `ExpiringNonceMissingValidBefore`
 * (tempoxyz/tempo `tempo/v1.19.3` `crates/evm/src/handler.rs:1173`, `:1184-1187`), so it can never land.
 */
export function expiringWithoutBound(items: readonly RlpItem[]): boolean {
  const validBefore = items[VALID_BEFORE]!;
  return rlpUint(items[NONCE_KEY]) === EXPIRING_NONCE_KEY && validBefore.kind === "bytes" && validBefore.bytes.length === 0;
}

/**
 * What the sender signed: `0x76` ‖ rlp(every envelope field before the sender's signature). When a fee payer has
 * signed, or a `0x78` envelope names the sender in the fee payer's slot, `fee_token` is written as `0x80` and that slot
 * as `0x00`, as the sender signed them (ox 0.14.67 `tempo/TxEnvelopeTempo.js:497-507`, `encodeForSigning`).
 */
export function senderSigned(items: readonly RlpItem[]): Uint8Array {
  const fields = items.slice(0, -1).map((i) => i.raw);
  const feePayer = items[FEE_PAYER_SIGNATURE]!;
  if (!(feePayer.kind === "bytes" && feePayer.raw.length === 1 && feePayer.raw[0] === 0x80)) {
    fields[FEE_TOKEN] = Uint8Array.of(0x80);
    fields[FEE_PAYER_SIGNATURE] = Uint8Array.of(0x00);
  }
  return concat([Uint8Array.of(TEMPO_TX_TYPE), rlpList(fields)]);
}

/** The address of an uncompressed public key's 64 coordinate bytes. */
function addressOfKey(xy: Uint8Array): Hex {
  return hexOf(keccak(xy).subarray(12));
}

/**
 * The signer of a primitive Tempo signature over `hash`: secp256k1's 65 bytes (r, s, v with v 0, 1, 27, 28 or 35 and
 * above) by recovery, its s in the lower half of the order; P256's `0x01` and 129 bytes, and WebAuthn's `0x02` and 128
 * to 2,048 bytes, by the public key they carry, whose address the chain takes as the signer once it verifies them. A
 * P256 or WebAuthn signature is not verified offline.
 */
function primitiveSigner(sig: Uint8Array, hash: Uint8Array): Hex | Refusal {
  const bad = refusal("tempo/tx-malformed");
  if (sig.length === SECP256K1_LENGTH) {
    const v = sig[64]!;
    const parity = v === 0 || v === 1 ? v : v === 27 || v === 28 ? v - 27 : v >= 35 ? (v - 35) % 2 : -1;
    if (parity < 0) return bad;
    try {
      const s = secp256k1.Signature.fromBytes(sig.subarray(0, 64), "compact");
      if (s.hasHighS()) return bad;
      return addressOfKey(s.addRecoveryBit(parity).recoverPublicKey(hash).toBytes(false).subarray(1));
    } catch {
      return bad;
    }
  }
  const body = sig.subarray(1);
  if (sig[0] === P256 && body.length === P256_LENGTH) return addressOfKey(body.subarray(64, 128));
  if (sig[0] === WEBAUTHN && body.length >= WEBAUTHN_MIN && body.length <= WEBAUTHN_MAX) {
    return addressOfKey(body.subarray(body.length - 64));
  }
  return bad;
}

/** Whether `sig` has a primitive signature's form: 65 bytes; `0x01` and 129 bytes; or `0x02` and 128 to 2,048 bytes. */
function isPrimitive(sig: Uint8Array): boolean {
  const n = sig.length;
  return n === SECP256K1_LENGTH || (sig[0] === P256 && n === 1 + P256_LENGTH) || (sig[0] === WEBAUTHN && n >= 1 + WEBAUTHN_MIN && n <= 1 + WEBAUTHN_MAX);
}

/** A configurable account signature as decoded: its account, its config's version, threshold and owners, and its approvals. */
interface Configurable {
  readonly account: Uint8Array;
  readonly version: bigint;
  readonly threshold: number;
  readonly owners: readonly { readonly owner: Hex; readonly weight: number }[];
  readonly approvals: readonly Uint8Array[];
}

/** An RLP item that is a 20-byte address; a canonical unsigned integer of at most `bytes` bytes. */
const address20 = (i: RlpItem | undefined): Uint8Array | undefined => (i?.kind === "bytes" && i.bytes.length === 20 ? i.bytes : undefined);
const uintOfAtMost = (i: RlpItem | undefined, bytes: number): bigint | undefined =>
  i?.kind === "bytes" && i.bytes.length <= bytes ? rlpUint(i) : undefined;

/**
 * A configurable account signature, `0x05` ‖ rlp([account, config, approvals]), decoded and its form checked as Tempo's
 * node decodes it (tempoxyz/tempo `tempo/v1.19.3` `crates/primitives/src/transaction/configurable_account/mod.rs`:
 * `ConfigurableAccountSignature::decode`, `:477-491`, `try_new` and `validate_shape`, `:292-349`, the config's
 * `validate_for_account`, `:77-82`, `:157-216`): the account 20 bytes, not zero; the config rlp([salt (32 bytes),
 * version (an unsigned 64-bit integer), threshold (8-bit, not zero), owners]), one to 48 owners, each rlp([owner (20
 * bytes, not zero, and at version 0 not the account), weight (8-bit, not zero)]), strictly ascending, their weights
 * summing to at most 255 and the eight heaviest reaching the threshold; and one to eight approvals, each a primitive
 * signature by its form (`isPrimitive`). Undefined for any other form.
 */
function decodeConfigurable(sig: Uint8Array): Configurable | undefined {
  const top = rlpDecode(sig.subarray(1), MAX_WIRE_DEPTH);
  if (top === undefined || top.kind !== "list" || top.items.length !== 3) return undefined;
  const [accountItem, config, approvalList] = top.items as [RlpItem, RlpItem, RlpItem];
  const account = address20(accountItem);
  if (account === undefined || account.every((b) => b === 0)) return undefined;
  if (config.kind !== "list" || config.items.length !== 4 || approvalList.kind !== "list") return undefined;
  const [salt, versionItem, thresholdItem, ownerList] = config.items as [RlpItem, RlpItem, RlpItem, RlpItem];
  const version = uintOfAtMost(versionItem, 8);
  const threshold = uintOfAtMost(thresholdItem, 1);
  if (salt.kind !== "bytes" || salt.bytes.length !== 32 || version === undefined || threshold === undefined || threshold === 0n) return undefined;
  if (ownerList.kind !== "list" || ownerList.items.length === 0 || ownerList.items.length > MAX_OWNERS) return undefined;
  const owners: { owner: Hex; weight: number }[] = [];
  for (const o of ownerList.items) {
    if (o.kind !== "list" || o.items.length !== 2) return undefined;
    const owner = address20(o.items[0]);
    const weight = uintOfAtMost(o.items[1], 1);
    if (owner === undefined || owner.every((b) => b === 0) || weight === undefined || weight === 0n) return undefined;
    if (version === 0n && sameAddress(owner, account)) return undefined;
    const prev = owners.at(-1);
    if (prev !== undefined && compareBytes(bytesOfHex(prev.owner), owner) >= 0) return undefined;
    owners.push({ owner: hexOf(owner), weight: Number(weight) });
  }
  if (owners.reduce((sum, o) => sum + o.weight, 0) > 255) return undefined;
  const heaviest = owners.map((o) => o.weight).sort((a, b) => b - a).slice(0, MAX_OWNER_APPROVALS);
  if (heaviest.reduce((sum, w) => sum + w, 0) < Number(threshold)) return undefined;
  if (approvalList.items.length === 0 || approvalList.items.length > MAX_OWNER_APPROVALS) return undefined;
  const approvals: Uint8Array[] = [];
  for (const a of approvalList.items) {
    if (a.kind !== "bytes" || !isPrimitive(a.bytes)) return undefined;
    approvals.push(a.bytes);
  }
  return { account, version, threshold: Number(threshold), owners, approvals };
}

/**
 * The account a configurable account signature approves `inner` for, its owners' quorum verified as Tempo's node
 * verifies it, without state (`verify_approvals`, `configurable_account/mod.rs:351-381`, and the weight accumulator,
 * `:686-752`; `recover_account`, `:467-474`): each approval signs keccak256("tempo:configurable-account:signature" ‖
 * `inner` ‖ the account ‖ the config's version, 8 bytes big-endian) (`configurable_account_digest`, `:767-778`); the
 * signer of each, a secp256k1 approval's recovered over that digest and a P256 or WebAuthn approval's the address of the
 * key it carries (`primitiveSigner`), is an owner of the config; the signers are strictly ascending; and their weights
 * reach the threshold at the last approval, none after it, and fall below it without the lightest. Any other signature
 * is `tempo/tx-malformed`. A P256 or WebAuthn approval is not verified offline. The config is not held to the account's
 * stored commitment, nor, for an account with none, to the address its initial config derives: the node reads that
 * state when it executes the transaction (`validate_account_commitment`, `:382-415`), as it reads an access key's
 * authorization in the account keychain.
 */
function configurableAccount(sig: Uint8Array, inner: Uint8Array): Hex | Refusal {
  const bad = refusal("tempo/tx-malformed");
  const c = decodeConfigurable(sig);
  if (c === undefined) return bad;
  const version = new Uint8Array(8);
  new DataView(version.buffer).setBigUint64(0, c.version);
  const digest = keccak(concat([APPROVAL_DOMAIN, inner, c.account, version]));
  let weight = 0;
  let lightest = Number.POSITIVE_INFINITY;
  let prev: Hex | undefined;
  for (const approval of c.approvals) {
    if (weight >= c.threshold) return bad;
    const signer = primitiveSigner(approval, digest);
    if (isRefusal(signer)) return bad;
    const owner = c.owners.find((o) => o.owner.toLowerCase() === signer.toLowerCase());
    if (owner === undefined) return bad;
    if (prev !== undefined && compareBytes(bytesOfHex(prev), bytesOfHex(signer)) >= 0) return bad;
    prev = signer;
    weight += owner.weight;
    lightest = Math.min(lightest, owner.weight);
  }
  if (weight < c.threshold || weight >= c.threshold + lightest) return bad;
  return hexOf(c.account);
}

/** The signer of an account signature over `hash`: a primitive signature's signer, or the account a `0x05` approves for. */
function accountSigner(sig: Uint8Array, hash: Uint8Array): Hex | Refusal {
  return sig.length !== SECP256K1_LENGTH && sig[0] === CONFIGURABLE ? configurableAccount(sig, hash) : primitiveSigner(sig, hash);
}

/** The bytes of a `0x` hex string. */
function bytesOfHex(h: Hex): Uint8Array {
  return Uint8Array.from(Buffer.from(h.slice(2), "hex"));
}

/** Whether two 20-byte addresses are equal. */
function sameAddress(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

/** `a` against `b`, as unsigned big-endian numbers of one length: negative, zero or positive. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return 0;
}

/**
 * Where a block includes a transaction: the block's chain and its timestamp, from which Tempo's node takes the hardfork
 * in force there (`TEMPO_HARDFORKS`). A transaction presented with none, not shown included, is read by the rule in
 * force now.
 */
export interface Inclusion {
  readonly network: string;
  readonly timestamp: bigint;
}

/**
 * Whether a keychain signature of type `0x03` (V1) is read at `at`: only in a block whose timestamp is before T1C on a
 * chain whose schedule lcp holds (`TEMPO_HARDFORKS`). Tempo's node refuses one from T1C, `LegacyKeychainSignature`, for
 * the sender's signature and each authorization entry's (tempoxyz/tempo `tempo/v1.19.3`
 * `crates/evm/src/handler.rs:1415-1426`, `validate_version(spec.is_t1c())`;
 * `crates/primitives/src/transaction/tt_signature.rs:963-977`; `crates/evm/src/transaction_error.rs:225-230`), the
 * fork being the one in force at the including block's timestamp, and Tempo's transaction specification rejects that
 * format from T1C onward ("Keychain"; "Transaction Validation", step 1). A transaction not shown included is read by
 * the rule in force now, T1C's on both chains, and a chain whose schedule lcp does not hold as one on which T1C is in
 * force from its first block: neither reads one.
 */
function keychainV1Reads(at: Inclusion | undefined): boolean {
  const t1c = at === undefined ? undefined : TEMPO_HARDFORKS[at.network]?.t1c;
  return t1c !== undefined && at!.timestamp < t1c;
}

/** Whether `sig` is a keychain signature: not 65 bytes, its first byte `0x03` (V1) or `0x04` (V2). */
const isKeychain = (sig: Uint8Array): boolean => sig.length !== SECP256K1_LENGTH && (sig[0] === KEYCHAIN_V1 || sig[0] === KEYCHAIN_V2);
/** Whether `sig` is a keychain signature of type `0x03` (V1). */
const isKeychainV1 = (sig: Uint8Array): boolean => sig.length !== SECP256K1_LENGTH && sig[0] === KEYCHAIN_V1;

/**
 * Whether reading the signed `0x76` or `0x78` transaction on `network` depends on the block that includes it
 * (`Inclusion`): it carries a keychain signature of type `0x03` (V1), as the sender's signature or an authorization
 * entry's, on a chain whose schedule lcp holds, where T1C decides whether it is read (`keychainV1Reads`). Bytes that do
 * not decode do not.
 */
export function readsByInclusion(wire: Uint8Array, network: string): boolean {
  if (TEMPO_HARDFORKS[network] === undefined) return false;
  const items = decodeEnvelope(wire);
  if (isRefusal(items)) return false;
  const sig = items[items.length - 1]!;
  if (sig.kind === "bytes" && isKeychainV1(sig.bytes)) return true;
  return (items[AUTHORIZATION_LIST] as Extract<RlpItem, { kind: "list" }>).items.some(
    (e) => e.kind === "list" && e.items.length === 4 && e.items[3]!.kind === "bytes" && isKeychainV1(e.items[3]!.bytes),
  );
}

/**
 * The sender of a signed `0x76` transaction, or of the `0x78` form, as Tempo's node reads it from the sender's
 * signature over what the sender signed (`senderSigned`), a `0x78` envelope whose item 11 names another account being
 * `tempo/tx-malformed`, the transaction read as included at `at`, or, with none, by the rule in force now
 * (`tempoSignature`).
 */
export function tempoSender(wire: Uint8Array, at?: Inclusion): Hex | Refusal {
  const s = tempoSignature(wire, at);
  return isRefusal(s) ? s : s.sender;
}

/**
 * The sender of a signed `0x76` transaction, or of the `0x78` form, and, under a keychain signature, the access key
 * that signed for it, as Tempo's node reads them from the sender's signature over what the sender signed
 * (`senderSigned`, whose keccak256 is the transaction's `sig_hash`; tempoxyz/tempo `tempo/v1.19.3`
 * `crates/primitives/src/transaction/tt_signature.rs`, `TempoSignature::from_bytes`, `:795-833`, and `recover_signer`,
 * `:925-944`), by the hardfork in force at `at`, the block that includes the transaction, or, with none, by the rule in
 * force now (`Inclusion`), a `0x78` envelope whose item 11 names another account being `tempo/tx-malformed`:
 * - a primitive signature: its signer (`primitiveSigner`);
 * - a configurable account signature (`0x05`, Tempo T14): the account its owners approve `sig_hash` for
 *   (`configurableAccount`);
 * - a keychain signature of type `0x04` (V2) ‖ a 20-byte account ‖ an approval: that account, the approval signing
 *   keccak256(`0x04` ‖ `sig_hash` ‖ the account) (`KeychainVersion::signing_hash`, `:393-401`;
 *   `KeychainSignature::signing_hash`, `:522-534`), and `key` the access key the approval gives (`key_id`, `:491-515`):
 *   a primitive signature's signer, or, for a configurable account approval, the configurable account its owners
 *   approve for, the delegate a configurable access key names (TIP-1111), which Tempo reads from T14
 *   (`AccountSignature`, `:588-612`);
 * - a keychain signature of type `0x03` (V1) ‖ a 20-byte account ‖ a primitive signature, where a block whose timestamp
 *   is before T1C includes the transaction (`keychainV1Reads`): that account, and `key` the signature's signer, the
 *   signature signing `sig_hash` itself (`KeychainVersion::V1`, `:375-401`), which commits to no account: the node took
 *   the account named as the sender and checked the key against that account's keychain as it executed the transaction
 *   (`crates/evm/src/handler.rs:477-501`, `:666-676`). One whose signature is a configurable account's the node does
 *   not decode (`:819-821`), and one at T1C or after, or not shown included, it refuses (`validate_version`,
 *   `:963-977`).
 *
 * Only a secp256k1 signature's signer is recovered; a P256 or WebAuthn signature is not verified offline, an approval of
 * a configurable account among them, and neither a keychain's key nor a configurable account's config is checked
 * against the chain's state. Any other signature is `tempo/tx-malformed`. A keychain signature of type `0x04`, and a
 * configurable account signature, alone or in a keychain signature, are read at any inclusion and on any chain: before
 * T1C Tempo's node refuses a `0x04` (`V2KeychainBeforeActivation`, `:963-977`), and before T14 answers a `0x05`
 * "Unknown signature type identifier", so no such transaction lands there.
 */
export function tempoSignature(wire: Uint8Array, at?: Inclusion): { sender: Hex; key?: Hex } | Refusal {
  const items = decodeEnvelope(wire);
  if (isRefusal(items)) return items;
  const signed = signerOf(items, at);
  if (isRefusal(signed) || wire[0] !== TEMPO_FEE_PAYER_TX_TYPE) return signed;
  const named = hexOf((items[FEE_PAYER_SIGNATURE] as Extract<RlpItem, { kind: "bytes" }>).bytes);
  return named.toLowerCase() === signed.sender.toLowerCase() ? signed : refusal("tempo/tx-malformed");
}

/**
 * The sender, and a keychain signature's key, read from the envelope's last item over the bytes the sender signed, the
 * transaction included at `at`.
 */
function signerOf(items: readonly RlpItem[], at: Inclusion | undefined): { sender: Hex; key?: Hex } | Refusal {
  const sig = (items[items.length - 1] as Extract<RlpItem, { kind: "bytes" }>).bytes;
  const hash = keccak(senderSigned(items));
  if (isKeychain(sig)) {
    const account = sig.subarray(1, 21);
    if (account.length !== 20) return refusal("tempo/tx-malformed");
    const v1 = sig[0] === KEYCHAIN_V1;
    if (v1 && !keychainV1Reads(at)) return refusal("tempo/tx-malformed");
    // V1: a primitive signature over `sig_hash` itself; V2: an account signature over
    // keccak256(0x04 ‖ sig_hash ‖ account).
    const approval = sig.subarray(21);
    const key = v1 ? primitiveSigner(approval, hash) : accountSigner(approval, keccak(concat([Uint8Array.of(KEYCHAIN_V2), hash, account])));
    return isRefusal(key) ? key : { sender: hexOf(account), key };
  }
  const sender = accountSigner(sig, hash);
  return isRefusal(sender) ? sender : { sender };
}

/**
 * The signatures of the envelope's `aa_authorization_list` (item 12), one per entry. Tempo writes each entry as
 * rlp([chain_id, address, nonce, signature]), its signature a Tempo signature as the sender's is (tempoxyz/tempo
 * `tempo/v1.19.3` `crates/primitives/src/transaction/tt_authorization.rs:29`, `TempoSignedAuthorization`, whose `decode_fields`, `:95`,
 * reads `chain_id`, `address`, `nonce` and `signature` in that order), the transaction included at `at`, or, with none,
 * read by the rule in force now (`Inclusion`). An entry that is not a list of four items whose fourth is a byte string
 * is `tempo/tx-malformed`, since it holds no signature to read. So is an entry whose signature is a keychain signature
 * of type `0x03`, a length other than 65 bytes and the first byte `0x03`
 * (`crates/primitives/src/transaction/tt_signature.rs:795-833`, `TempoSignature::from_bytes`), but where a block whose
 * timestamp is before T1C includes the transaction (`keychainV1Reads`): Tempo's node validates the keychain version of
 * each entry's signature as it validates the sender's, and refuses `0x03` once T1C is in force at the including block
 * (`crates/evm/src/handler.rs:1415-1426`: "Validate keychain signature version (outer + authorization list)", then
 * `authorization.signature().validate_version(spec.is_t1c())` for each entry, which answers `LegacyKeychainSignature`,
 * `crates/evm/src/transaction_error.rs:417`). So is an entry signed by a configurable account, directly, a length
 * other than 65 bytes and the first byte `0x05`, or as a keychain signature's approval, `0x03` or `0x04` ‖ 20 bytes ‖
 * such a signature: Tempo's node refuses an entry whose signature is or wraps one, `InvalidSignatureContext`
 * (tempoxyz/tempo `tempo/v1.19.3` `crates/evm/src/handler.rs:1404-1411`, `is_or_wraps_configurable_account`,
 * `crates/primitives/src/transaction/tt_signature.rs:1000-1004`), and its T14 upgrade notes state that the `0x05`
 * signature "isn't valid as a fee payer signature, in subblock transactions, or in authorization lists". No other part
 * of an entry is read.
 */
export function authorizationSignatures(wire: Uint8Array, at?: Inclusion): Uint8Array[] | Refusal {
  const items = decodeEnvelope(wire);
  if (isRefusal(items)) return items;
  const signatures: Uint8Array[] = [];
  for (const entry of (items[AUTHORIZATION_LIST] as Extract<RlpItem, { kind: "list" }>).items) {
    const sig = entry.kind === "list" && entry.items.length === 4 ? entry.items[3]! : undefined;
    if (sig === undefined || sig.kind !== "bytes") return refusal("tempo/tx-malformed");
    if (isKeychainV1(sig.bytes) && !keychainV1Reads(at)) return refusal("tempo/tx-malformed");
    const approval = isKeychain(sig.bytes) ? sig.bytes.subarray(21) : sig.bytes;
    if (approval.length !== SECP256K1_LENGTH && approval[0] === CONFIGURABLE) return refusal("tempo/tx-malformed");
    signatures.push(sig.bytes);
  }
  return signatures;
}

/**
 * The signed key authorization a transaction carries, item 13 of a 15-item envelope, its RLP bytes whole: the
 * authorization and the account's signature, as `readKeyAuthorization` reads them. None where the envelope holds 14
 * items, and `tempo/tx-malformed` where it does not decode.
 */
export function carriedKeyAuthorization(wire: Uint8Array): Hex | undefined | Refusal {
  const items = decodeEnvelope(wire);
  if (isRefusal(items)) return items;
  return items.length === 15 ? hexOf(items[13]!.raw) : undefined;
}

/**
 * A signature as Tempo's node writes it back: a 65-byte secp256k1 signature with its `v` as 27 or 28, whatever `v` it
 * was given (0, 1, 27, 28, or 35 and above), the node decoding the 65 bytes to their parity and writing that parity back
 * (tempoxyz/tempo `tempo/v1.19.3` `crates/primitives/src/transaction/tt_signature.rs:134`, `Signature::try_from`, and
 * `:205`, `as_bytes`); any other signature, a `v` it refuses among them, as given.
 */
export function asTempoWrites(sig: Uint8Array): Uint8Array {
  if (sig.length !== SECP256K1_LENGTH) return sig;
  const v = sig[64]!;
  const parity = v === 0 || v === 1 ? v : v === 27 || v === 28 ? v - 27 : v >= 35 ? (v - 35) % 2 : -1;
  if (parity < 0) return sig;
  const out = Uint8Array.from(sig);
  out[64] = 27 + parity;
  return out;
}

/**
 * A signed key authorization, rlp([authorization, signature]), as Tempo's node writes it back (`asTempoWrites`): the
 * bytes a landed transaction carries for it, whatever `v` its secp256k1 signature was given. Any other bytes as given.
 */
export function keyAuthorizationAsWritten(signed: Uint8Array): Uint8Array {
  const top = rlpDecode(signed, MAX_WIRE_DEPTH);
  if (top === undefined || top.kind !== "list" || top.items.length !== 2) return signed;
  const [auth, sig] = top.items as [RlpItem, RlpItem];
  if (auth.kind !== "list" || sig.kind !== "bytes") return signed;
  const written = asTempoWrites(sig.bytes);
  return written === sig.bytes ? signed : rlpList([auth.raw, rlpBytes(written)]);
}

/**
 * The account that signed a key authorization, rlp([authorization, signature]), over keccak256 of the authorization's
 * bytes as received, the digest the payer's account signs (`KeyAuthorizationUnsigned`): a primitive signature's signer
 * (`primitiveSigner`), or the account a configurable account signature (`0x05`) approves that digest for, its owners'
 * quorum verified as Tempo's node verifies an inline key authorization's (`configurableAccount`; tempoxyz/tempo
 * `tempo/v1.19.3` `crates/primitives/src/transaction/tt_signed.rs:137-153`, `recover_sender`, and
 * `key_authorization.rs:477-482`, `authorizing_account`). Only a secp256k1 signature's signer is recovered; a P256 or
 * WebAuthn signature is not verified offline. Any other form is `tempo/key-authorization-malformed`.
 */
export function keyAuthorizationSigner(signed: Uint8Array): Hex | Refusal {
  const bad = refusal("tempo/key-authorization-malformed");
  const top = rlpDecode(signed, MAX_WIRE_DEPTH);
  if (top === undefined || top.kind !== "list" || top.items.length !== 2) return bad;
  const [auth, sig] = top.items as [RlpItem, RlpItem];
  if (auth.kind !== "list" || sig.kind !== "bytes") return bad;
  const signer = accountSigner(sig.bytes, keccak(auth.raw));
  return isRefusal(signer) ? bad : (signer.toLowerCase() as Hex);
}
