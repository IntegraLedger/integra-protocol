/**
 * The position at issue (read-status rule 4): the final block of the ledger the seller read before it made H, which the
 * offer states as issued in the member `legalContextPosition`, and from which every read of a payment answering that
 * offer starts. This module holds its wire form, the spelling of a block's hash on each ledger, and the form a pairing's
 * reference carries. Each protocol reads the member from its own offer with its own `positionOf`, refusing a malformed
 * one with its own code; none reads it from what the payer presents.
 */
import { base58 } from "@scure/base";

/**
 * The member that carries the position at issue: in an x402 option's `extra`, in an MPP challenge's `opaque` as one
 * JSON string, in an AP2 x402 payment method, and at the top level of a spend-permissions offer.
 */
export const LEGAL_CONTEXT_POSITION = "legalContextPosition";

/**
 * The position at issue as an offer states it: `number`, the block's position in the pairing's own spelling of a
 * position as a decimal string with no sign and no leading zero, and `hash`, that block's hash as the ledger writes it.
 * Both are strings, so that no JSON number loses a digit.
 */
export interface IssuePosition {
  readonly number: string;
  readonly hash: string;
}

/**
 * The position at issue as a pairing's reference carries it: `number` in the pairing's own spelling of a position, the
 * one its `status` reads from, and `hash`, the block's hash as the offer states it. Every pairing's `reference` takes it
 * from the option the payment answers, as the seller issued it, and from nowhere else; a reference with none is a read
 * with no position at issue.
 */
export interface AtIssue<N, H extends string = string> {
  readonly number: N;
  readonly hash: H;
}

const DECIMAL = /^(0|[1-9][0-9]{0,19})$/;
const U64_LIMIT = 1n << 64n;
const U32_LIMIT = 1n << 32n;
const HEX64 = /^[0-9a-f]{64}$/;
const HEX64_UPPER = /^[0-9A-F]{64}$/;
const HEX64_0X = /^0x[0-9a-f]{64}$/;
const FELT_0X = /^0x(0|[1-9a-f][0-9a-f]{0,63})$/;
/** The STARK prime, 2^251 + 17·2^192 + 1, below which every field element lies. */
const FELT_LIMIT = (1n << 251n) + 17n * (1n << 192n) + 1n;
/** The base64 of 32 bytes with its padding, in the one spelling RFC 4648 writes: the last character's two spare bits 0. */
const BASE64_DIGEST = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const HEDERA_0X = /^0x([0-9a-f]{64}|[0-9a-f]{96})$/;
/** The base32 of 32 bytes with no padding: 52 characters, the last holding one bit of them and four zero bits. */
const BASE32_DIGEST = /^[A-Z2-7]{51}[AQ]$/;
/** A hash on a network no pairing reads a ledger on: 1 to 128 printable ASCII characters but space. */
const TOKEN = /^[\x21-\x7e]{1,128}$/;

/** Whether `s` is the base58 of exactly 32 bytes, as Solana writes a blockhash, Sui a checkpoint digest, NEAR a block hash. */
function isBase58Digest(s: string): boolean {
  if (s.length < 32 || s.length > 44) return false;
  try {
    return base58.decode(s).length === 32;
  } catch {
    return false;
  }
}

/**
 * A block's hash as each ledger writes it, by the namespace of the network's CAIP-2 id; the number's width with it. On
 * a network whose pairing reads no ledger, the hash is a token of printable ASCII.
 */
const SPELLING: { readonly [namespace: string]: { readonly hash: (h: string) => boolean; readonly below: bigint } } = Object.freeze({
  // EVM and Tempo: the block's hash, `0x` and 64 hex digits in lower case, as `eth_getBlockByNumber` writes it.
  eip155: { hash: (h: string) => HEX64_0X.test(h), below: U64_LIMIT },
  // Solana: the blockhash of a slot that holds a block, in base58.
  solana: { hash: isBase58Digest, below: U64_LIMIT },
  // XRP Ledger: a validated ledger's `ledger_hash`, 64 hex digits in upper case; ledger indexes are 32-bit.
  xrpl: { hash: (h: string) => HEX64_UPPER.test(h), below: U32_LIMIT },
  // Stellar: a ledger's hash, 64 hex digits in lower case; ledger sequences are 32-bit.
  stellar: { hash: (h: string) => HEX64.test(h), below: U32_LIMIT },
  // Hedera: the mirror's block `hash`, `0x` and the hex of 48 bytes, a record file's running hash, or of 32, a block
  // stream's root hash, which is a mirror's `hash` once the network has cut over to block streams; and a relay's, the
  // first 32 bytes of the mirror's.
  hedera: { hash: (h: string) => HEDERA_0X.test(h), below: U64_LIMIT },
  // Algorand: a round's block hash, the base32 of 32 bytes with no padding, as algod's `blockHash` writes it.
  algorand: { hash: (h: string) => BASE32_DIGEST.test(h), below: U64_LIMIT },
  // Aptos: a ledger version and the hash of the block that holds it, `block_hash` as `GET /v1/blocks/by_version` writes
  // it, `0x` and 64 hex digits.
  aptos: { hash: (h: string) => HEX64_0X.test(h), below: U64_LIMIT },
  // Cardano: a block height, not a slot, and the block's hash, 64 hex digits in lower case; on a network named by its
  // CIP-34 alias, the same.
  cardano: { hash: (h: string) => HEX64.test(h), below: U64_LIMIT },
  cip34: { hash: (h: string) => HEX64.test(h), below: U64_LIMIT },
  // Polkadot: a finalized height and its block hash, `0x` and 64 hex digits.
  polkadot: { hash: (h: string) => HEX64_0X.test(h), below: U64_LIMIT },
  // Tron: a solid block number and its `blockID`, 64 hex digits in lower case.
  tron: { hash: (h: string) => HEX64.test(h), below: U64_LIMIT },
  // Sui: a checkpoint sequence number and the checkpoint's digest, in base58.
  sui: { hash: isBase58Digest, below: U64_LIMIT },
  // Starknet: a block number and its `block_hash`, a field element as `0x` and hex with no leading zero.
  starknet: { hash: (h: string) => FELT_0X.test(h) && BigInt(h) < FELT_LIMIT, below: U64_LIMIT },
  // NEAR: the height of an existing block and its hash, in base58.
  near: { hash: isBase58Digest, below: U64_LIMIT },
  // TON: a masterchain seqno and its block's `root_hash`, the base64 of 32 bytes as TON Center v3 writes it.
  tvm: { hash: (h: string) => BASE64_DIGEST.test(h), below: U64_LIMIT },
  // Casper: a block height and the block's hash, 64 hex digits in lower case.
  casper: { hash: (h: string) => HEX64.test(h), below: U64_LIMIT },
  // Concordium: a block height and the block's hash, 64 hex digits in lower case.
  ccd: { hash: (h: string) => HEX64.test(h), below: U64_LIMIT },
  // Stacks: a Stacks block height and its `index_block_hash`, `0x` and 64 hex digits.
  stacks: { hash: (h: string) => HEX64_0X.test(h), below: U64_LIMIT },
});

const ANY = { hash: (h: string) => TOKEN.test(h), below: U64_LIMIT };

/**
 * `value` where it is a block's hash in the spelling of the ledger `network` names, a CAIP-2 id or its namespace: what
 * a reader answers for a block is compared with the hash a position states only in that one spelling. Undefined for any
 * other value.
 */
export function blockHashIn(value: unknown, network: string): string | undefined {
  const namespace = namespaceOf(network);
  const spelling = Object.hasOwn(SPELLING, namespace) ? SPELLING[namespace]! : ANY;
  return typeof value === "string" && spelling.hash(value) ? value : undefined;
}

/** The namespace of a CAIP-2 network id: its text before the first `:`; the whole value where it has none. */
export function namespaceOf(network: string): string {
  const i = network.indexOf(":");
  return i === -1 ? network : network.slice(0, i);
}

/**
 * The position at issue in `value`, held to the wire form and to the spelling of the ledger `namespace` names: an
 * object with exactly the members `number`, a decimal string with no sign and no leading zero below 2^64 (2^32 on the
 * XRP Ledger and Stellar), and `hash`, a string in that ledger's spelling of a block's hash (`SPELLING`); undefined for
 * any other value. A namespace no pairing reads a ledger on takes any hash that is a token of 1 to 128 printable ASCII
 * characters.
 */
export function issuePositionIn(value: unknown, namespace: string): IssuePosition | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("number") || !keys.includes("hash")) return undefined;
  const { number, hash } = value as { number: unknown; hash: unknown };
  if (typeof number !== "string" || !DECIMAL.test(number) || typeof hash !== "string") return undefined;
  const spelling = Object.hasOwn(SPELLING, namespace) ? SPELLING[namespace]! : ANY;
  if (BigInt(number) >= spelling.below || !spelling.hash(hash)) return undefined;
  return { number, hash };
}

/**
 * The position at issue a pairing's reference carries, from the one its offer states: `number` read in the pairing's
 * own spelling by `toNumber`, and `hash` as stated. Undefined where the offer states none.
 */
export function atIssue<N>(stated: IssuePosition | undefined, toNumber: (n: string) => N): AtIssue<N> | undefined {
  return stated === undefined ? undefined : { number: toNumber(stated.number), hash: stated.hash };
}

/**
 * Whether `p` is a position at issue as a pairing's `reference` writes it for `network`, a CAIP-2 id or its namespace,
 * where the pairing's positions are bigints: an object of exactly `number`, a bigint from 0 and below 2^64, and `hash`,
 * in the spelling of that ledger's hash of a block, the one an offer states it in (`issuePositionIn`). A read holds its
 * reference to it, so that what it compares with the ledger's hash is in the ledger's spelling.
 */
export function isAtIssue(p: unknown, network: string): p is AtIssue<bigint> {
  if (typeof p !== "object" || p === null || Array.isArray(p)) return false;
  const { number, ...rest } = p as { number?: unknown };
  return typeof number === "bigint" && number >= 0n && issuePositionIn({ ...rest, number: number.toString() }, namespaceOf(network)) !== undefined;
}

/** A position at issue as a bigint, the spelling of most pairings' positions. */
export function bigintAtIssue(stated: IssuePosition | undefined): AtIssue<bigint> | undefined {
  return atIssue(stated, BigInt);
}
