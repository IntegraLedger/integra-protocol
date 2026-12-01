// The read of x402/exact/stellar/precondition where the reference names the transaction the caller submitted
// (`StellarLanded.transaction`, the profile x402-exact-stellar-precondition.md, rule 18), on a constructed Stellar RPC.
// Each transaction is x402-exact-stellar-precondition.json's signed envelope with members changed, as the read kit's
// Stellar form builds them (test/read-kit/forms/stellar.ts): the signed-payload precondition of H and an entry nonce,
// signed by the buyer (Ed25519 seed 05x32) or the payee (04x32); a transaction that consumed the reference's entry
// nonce is signed over it, one that did not over the next. A transaction that succeeded emits the Stellar Asset
// Contract's `transfer` event from the buyer to the payee (CAP-67). Each expected answer is the profile's rule 18 and
// read-status.md's rules 14 and 15.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import type { ScValWire, TransactionEnvelopeWire } from "@stellar/stellar-sdk/xdr";
import { describe, expect, it } from "vitest";
import { PASSPHRASE, stellarPosition, type StellarReader, type StellarRef } from "../src/stellar.js";
import { exactStellarPrecondition } from "../src/x402-exact-stellar.js";

const V = JSON.parse(readFileSync(new URL("../vectors/x402-exact-stellar-precondition.json", import.meta.url), "utf8"));
const REF: StellarRef = V.build.expectReference;
const NONCE = BigInt(REF.nonce);
const H = Buffer.from(V.fixed.H.slice(2), "hex");
const key = (seed: number): Keypair => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed));
const BUYER = key(5);
const PAYEE = key(4);
const ELSEWHERE = key(10);
const BASE = 100;
const LATEST = REF.expiration - 1;

const account = (k: Keypair): ScValWire => ({ type: 18, address: { type: 0, accountId: { type: 0, ed25519: k.rawPublicKey() } } });
const sym = (s: string): string => xdr.ScVal.fromXdrObject({ type: 15, sym: new xdr.XdrString(s) }).toXdr("base64");
const hashOf = (name: string): string => createHash("sha256").update(name).digest("hex");

interface Tx {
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
function envelopeOf(t: Tx): string {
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
  return xdr.TransactionEnvelope.fromXdrObject(env).toXdr("base64");
}

/** A Stellar RPC holding the transactions given, each landed with SUCCESS at its ledger, application order 1. */
function readerOf(txs: readonly Tx[]): StellarReader {
  const byHash = new Map(txs.map((t) => [hashOf(t.name), t]));
  const events = txs.map((t) => ({
    id: `${(BigInt(stellarPosition(t.ledger, 1) as string) + 1n).toString().padStart(19, "0")}-0000000000`,
    ledger: t.ledger,
    txHash: hashOf(t.name),
    contractId: V.fixed.asset as string,
    topic: [
      sym("transfer"),
      xdr.ScVal.fromXdrObject(account(BUYER)).toXdr("base64"),
      xdr.ScVal.fromXdrObject(account(t.elsewhere === true ? ELSEWHERE : PAYEE)).toXdr("base64"),
    ],
    value: nativeToScVal(1n, { type: "i128" }).toXDR("base64"),
  }));
  return {
    passphrase: async () => PASSPHRASE["stellar:testnet"],
    latestLedger: async () => ({ sequence: LATEST }),
    transaction: async (hash) => {
      const t = byHash.get(hash);
      return t === undefined
        ? { status: "NOT_FOUND", oldestLedger: BASE, latestLedger: LATEST }
        : { status: "SUCCESS", envelopeXdr: envelopeOf(t), ledger: t.ledger, applicationOrder: 1, oldestLedger: BASE, latestLedger: LATEST };
    },
    events: async (q) => ({
      events: events.filter((e) => e.ledger >= q.fromLedger && e.ledger <= Math.min(q.toLedger, LATEST)),
      oldestLedger: BASE,
      latestLedger: LATEST,
    }),
  };
}

const read = (txs: readonly Tx[], transaction?: string, others?: readonly { transaction: string }[]) =>
  exactStellarPrecondition.status(
    { ...REF, payee: PAYEE.publicKey(), fromLedger: BASE, ...(transaction === undefined ? {} : { transaction }) } as never,
    readerOf(txs),
    { act: "payment", finality: "finalized", ...(others === undefined ? {} : { others }) } as never,
  ) as Promise<Record<string, unknown>>;

/** The buyer's first payment under H, which did not consume the reference's entry nonce. */
const FIRST: Tx = { name: "first", signer: "buyer", consumed: false, ledger: 110 };
/** The caller's own submission, which consumed it. */
const OWN: Tx = { name: "own", signer: "buyer", consumed: true, ledger: 120 };
/** A transaction carrying H under the payee's key, which did not consume it. */
const PAYEES: Tx = { name: "payees", signer: "payee", consumed: false, ledger: 115 };

describe("x402/exact/stellar/precondition read by the transaction the caller names", () => {
  it("a payee-signed transaction under H is named as a foreign item, whether or not a transaction is named", async () => {
    const foreign = [expect.objectContaining({ transaction: hashOf("payees"), reason: "payee-signed" })];
    const unnamed = await read([PAYEES, OWN]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf("own"), presented: "yes", foreign });
    const named = await read([PAYEES, OWN], hashOf("own"));
    expect(named).toMatchObject({ state: "settled", transaction: hashOf("own"), presented: "yes", foreign });
  });

  it.each([
    ["other-kind", { name: "kind", signer: "buyer", consumed: false, ledger: 115, otherKind: true }, undefined],
    ["other-account", { name: "account", signer: "buyer", consumed: false, ledger: 115, elsewhere: true }, undefined],
    ["given", { name: "given", signer: "buyer", consumed: false, ledger: 115 }, [{ transaction: hashOf("given") }]],
  ] as const)("a payer's transaction under H for which %s holds is named, a transaction named", async (reason, t, others) => {
    const named = await read([t, OWN], hashOf("own"), others);
    expect(named).toMatchObject({ state: "settled", transaction: hashOf("own"), foreign: [expect.objectContaining({ transaction: hashOf(t.name), reason })] });
  });

  it("twin: a second act of the payer that meets every test of the act is named in no answer", async () => {
    const unnamed = await read([FIRST, OWN]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf("first"), foreign: [] });
    const named = await read([FIRST, OWN], hashOf("own"));
    expect(named).toMatchObject({ state: "settled", transaction: hashOf("own"), presented: "yes", foreign: [] });
  });

  it("the named transaction not yet landed, the entry nonce unconsumed: pending, instrument-live, not settled on the first act", async () => {
    const unnamed = await read([FIRST]);
    expect(unnamed).toMatchObject({ state: "settled", transaction: hashOf("first") });
    const named = await read([FIRST], hashOf("own"));
    expect(named).toStrictEqual({ state: "pending", reason: "instrument-live", foreign: [] });
  });

  it("a named transaction spelled in upper case makes the reference unparseable, with nothing read", async () => {
    let calls = 0;
    const r = readerOf([OWN]);
    const counted: StellarReader = {
      passphrase: async () => (calls++, r.passphrase()),
      latestLedger: async () => (calls++, r.latestLedger()),
      transaction: async (h) => (calls++, r.transaction(h)),
      events: async (q) => (calls++, r.events(q)),
    };
    const answer = await exactStellarPrecondition.status(
      { ...REF, payee: PAYEE.publicKey(), fromLedger: BASE, transaction: hashOf("own").toUpperCase() } as never,
      counted,
      { act: "payment", finality: "finalized" } as never,
    );
    expect(answer).toStrictEqual({ state: "unreadable", reason: "unparseable", foreign: [] });
    expect(calls).toBe(0);
  });
});
