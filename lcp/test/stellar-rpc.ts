// A constructed Stellar RPC for the read of x402/exact/stellar/precondition (stellar-named-transaction.test.ts and
// stellar-search.test.ts). Each transaction is x402-exact-stellar-precondition.json's signed envelope with members
// changed, as the read kit's Stellar form builds them (test/read-kit/forms/stellar.ts): the signed-payload
// precondition of H and an entry nonce, signed by the buyer (Ed25519 seed 05x32) or the payee (04x32); a transaction
// that consumed the reference's entry nonce is signed over it, one that did not over the next; and its memo the
// SHA-256 of its name, so that each named transaction is its own. The RPC names each by its hash as a node does, the
// SHA-256 of its signature payload over the network (stellar-sdk's `Transaction.hash`). A transaction that succeeded
// emits the Stellar Asset Contract's `transfer` event from the buyer to the payee (CAP-67), or to another account
// (0Ax32) where it pays elsewhere.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { ScValWire, TransactionEnvelopeWire } from "@stellar/stellar-sdk/xdr";
import { PASSPHRASE, stellarPosition, type StellarEventRow, type StellarReader, type StellarRef } from "../src/stellar.js";

export const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-stellar-precondition.json", import.meta.url), "utf8"));
export const REF: StellarRef = V.build.expectReference;
const NONCE = BigInt(REF.nonce);
const H = Buffer.from(V.fixed.H.slice(2), "hex");
const key = (seed: number): Keypair => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed));
export const BUYER = key(5);
export const PAYEE = key(4);
export const ELSEWHERE = key(10);
/** The ledger every search starts from: the issue ledger, the position at issue the option states. */
export const BASE = 100;
/** The issue ledger's hash as the option states it, 64 hex digits in lower case, which this RPC answers for every ledger it holds. */
export const ISSUE_HASH = createHash("sha256").update("the issue ledger").digest("hex");
/** The position at issue the reference carries: the issue ledger `BASE` and its hash. */
export const ISSUED = { number: BASE, hash: ISSUE_HASH };
/** The latest closed ledger, below the entry's expiration ledger. */
export const LATEST = REF.expiration - 1;

const account = (k: Keypair): ScValWire => ({ type: 18, address: { type: 0, accountId: { type: 0, ed25519: k.rawPublicKey() } } });
const sym = (s: string): string => xdr.ScVal.fromXdrObject({ type: 15, sym: new xdr.XdrString(s) }).toXdr("base64");
const sha256 = (name: string): Buffer => createHash("sha256").update(name).digest();

export interface Tx {
  readonly name: string;
  /** Whose key the signed payload names. */
  readonly signer: "buyer" | "payee";
  /** Whether it is signed over the reference's entry nonce. */
  readonly consumed: boolean;
  readonly ledger: number;
  /** Its payload's nonce another than its entry's, which makes it an act of another kind (the kit's `kind: other`). */
  readonly otherKind?: boolean;
  /** Its transfer to another account than the payee (Ed25519 seed 0Ax32). */
  readonly elsewhere?: boolean;
}

/** The vector's envelope, its entry nonce and its signed payload's key changed as `t` states. */
export function envelopeOf(t: Tx): string {
  const env = xdr.TransactionEnvelope.fromXdr(V.build.expectEnvelope, "base64").toXdrObject() as TransactionEnvelopeWire;
  if (env.type !== 2) throw new Error("not a v1 envelope");
  const op = env.v1.tx.operations[0]!.body;
  if (op.type !== 24) throw new Error("not an invocation");
  const entry = op.invokeHostFunctionOp.auth[0]!;
  if (entry.credentials.type !== 1) throw new Error("not an address entry");
  if (t.elsewhere === true) {
    if (op.invokeHostFunctionOp.hostFunction.type !== 0 || entry.rootInvocation.function.type !== 0) throw new Error("not a call");
    for (const args of [op.invokeHostFunctionOp.hostFunction.invokeContract.args, entry.rootInvocation.function.contractFn.args]) {
      args[1] = account(ELSEWHERE);
    }
  }
  const nonce = t.consumed ? NONCE : NONCE + 1n;
  entry.credentials.address.nonce = nonce;
  const payload = Buffer.alloc(40);
  H.copy(payload, 0);
  payload.writeBigInt64BE(t.otherKind === true ? nonce + 7n : nonce, 32);
  if (env.v1.tx.cond.type !== 2) throw new Error("no precondition");
  const signer = t.signer === "payee" ? PAYEE : BUYER;
  env.v1.tx.cond.v2.extraSigners = [{ type: 3, ed25519SignedPayload: { ed25519: signer.rawPublicKey(), payload } }];
  env.v1.tx.memo = { type: 3, hash: sha256(t.name) };
  return xdr.TransactionEnvelope.fromXdrObject(env).toXdr("base64");
}

/**
 * A transaction's hash, as the RPC names it: of a named transaction, the hash of its envelope on the test network; of a
 * name alone, an item no answer gives the bytes of, the SHA-256 of the name.
 */
export const hashOf = (t: Tx | string): string =>
  typeof t === "string"
    ? sha256(t).toString("hex")
    : Buffer.from(TransactionBuilder.fromXDR(envelopeOf(t), PASSPHRASE["stellar:testnet"]).hash()).toString("hex");

/** The `transfer` event a transaction emits, at application order 1 of its ledger. */
export function eventOf(t: Tx): StellarEventRow {
  return {
    id: `${(BigInt(stellarPosition(t.ledger, 1) as string) + 1n).toString().padStart(19, "0")}-0000000000`,
    ledger: t.ledger,
    txHash: hashOf(t),
    contractId: V.fixed.asset as string,
    topic: [
      sym("transfer"),
      xdr.ScVal.fromXdrObject(account(BUYER)).toXdr("base64"),
      xdr.ScVal.fromXdrObject(account(t.elsewhere === true ? ELSEWHERE : PAYEE)).toXdr("base64"),
    ],
    value: nativeToScVal(1n, { type: "i128" }).toXDR("base64"),
  };
}

/**
 * A Stellar RPC holding the transactions given, each landed with SUCCESS at its ledger, application order 1, whose
 * events index answers every event from the ledger asked for through `latest` in one page; `oldest` its oldest ledger.
 */
export function readerOf(txs: readonly Tx[], at: { readonly latest?: number; readonly oldest?: number } = {}): StellarReader {
  const latest = at.latest ?? LATEST;
  const oldest = at.oldest ?? BASE;
  const byHash = new Map(txs.map((t) => [hashOf(t), t]));
  const events = txs.map(eventOf);
  return {
    passphrase: async () => PASSPHRASE["stellar:testnet"],
    latestLedger: async () => ({ sequence: latest }),
    ledgerHash: async (sequence) => (sequence >= oldest && sequence <= latest ? ISSUE_HASH : null),
    transaction: async (hash) => {
      const t = byHash.get(hash);
      return t === undefined
        ? { status: "NOT_FOUND", oldestLedger: oldest, latestLedger: latest }
        : { status: "SUCCESS", envelopeXdr: envelopeOf(t), ledger: t.ledger, applicationOrder: 1, oldestLedger: oldest, latestLedger: latest };
    },
    events: async (q) => ({
      events: events.filter((e) => e.ledger >= q.fromLedger && e.ledger <= Math.min(q.toLedger, latest)),
      oldestLedger: oldest,
      latestLedger: latest,
    }),
  };
}
