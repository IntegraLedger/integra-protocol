// The Stellar module's validity of lcp's payment for x402/exact/stellar/precondition (lcp/vectors, `build`: the buyer's
// entry expiring at ledger 1000), against a local Stellar RPC stub answering `getLatestLedger`: the latest ledger
// against the entry's expiration ledger, the host taking the entry only in a ledger at or below it. The vectors'
// envelope sets no `timeBounds` or `ledgerBounds`; a copy of it with both set, the buyer's payload signature unchanged
// (it signs the payload, not the transaction), shows each precondition the module carries into its own transaction.
import { readFileSync } from "node:fs";
import { Keypair, xdr } from "@stellar/stellar-sdk/base";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import type { Core } from "../src/module.js";
import { stellarModule, type StellarSigner } from "../src/modules/stellar/index.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-stellar-precondition.json", import.meta.url), "utf8"));
const OPTION: PaymentRequirements = V.fixed.option;
const PAYMENT: PaymentPayload = V.build.expectPayment;
const EXPIRATION = 1000;

/** The source account: the module never signs in a validity read. */
const signer: StellarSigner = {
  address: Keypair.random().publicKey(),
  signTransaction: async () => {
    throw new Error("nothing is signed");
  },
};
const bareCore = (): Core => ({
  log: () => {},
  settleWaitMs: 5_000,
  state: undefined as never,
  meter: () => ({ sending: async () => true, included: () => {}, sent: () => {} }),
  naming: async () => async () => {},
});

/** The vectors' payment, its transaction's preconditions given `maxTime` and `maxLedger` beside its signed-payload signer. */
function bounded(maxTime: bigint, maxLedger: number): PaymentPayload {
  const env = xdr.TransactionEnvelope.fromXdr((PAYMENT.payload as { transaction: string }).transaction, "base64").toXdrObject();
  if (env.type !== 2 || env.v1.tx.cond.type !== 2) throw new Error("the vectors' envelope is a v1 transaction with PRECOND_V2");
  env.v1.tx.cond.v2.timeBounds = { minTime: 0n, maxTime };
  env.v1.tx.cond.v2.ledgerBounds = { minLedger: 0, maxLedger };
  return { ...structuredClone(PAYMENT), payload: { transaction: xdr.TransactionEnvelope.fromXdrObject(env).toXdr("base64") } };
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The module over an RPC whose latest ledger is `sequence`, closed at `closeTime`. */
async function validityAt(payload: PaymentPayload, sequence: number, closeTime = 1_700_000_000): Promise<"open" | "passed"> {
  node = await stub((_path, body) => {
    const b = body as { id: number; method: string };
    if (b.method !== "getLatestLedger") throw new Error(`not read: ${b.method}`);
    return { jsonrpc: "2.0", id: b.id, result: { id: "0".repeat(64), protocolVersion: 23, sequence, closeTime: String(closeTime) } };
  });
  const m = stellarModule({ network: "stellar:testnet", rpc: node.url, source: signer }, bareCore());
  return m.record.validity!({ payload, requirements: OPTION }, { deadline: performance.now() + 5_000 });
}
const methods = () => node!.calls.map((c) => (c.body as { method: string }).method);

describe("the Stellar module's validity of the buyer's entry", () => {
  it("is open while the latest ledger is below the entry's expiration ledger, reading the latest ledger", async () => {
    expect(await validityAt(PAYMENT, EXPIRATION - 1)).toBe("open");
    expect(methods()).toEqual(["getLatestLedger"]);
  });

  it("is passed once the latest ledger reaches the entry's expiration ledger", async () => {
    expect(await validityAt(PAYMENT, EXPIRATION)).toBe("passed");
    expect(methods()).toEqual(["getLatestLedger"]);
  });

  it("is open within the transaction's own timeBounds and ledgerBounds", async () => {
    expect(await validityAt(bounded(1_700_000_100n, 995), 993, 1_700_000_099)).toBe("open");
    expect(methods()).toEqual(["getLatestLedger"]);
  });

  it("is passed once the next ledger is past the ledgerBounds' maxLedger less one, the entry still unexpired", async () => {
    expect(await validityAt(bounded(1_700_000_100n, 995), 994, 1_700_000_099)).toBe("passed");
  });

  it("is passed once the latest ledger's close time reaches the timeBounds' maxTime, the entry still unexpired", async () => {
    expect(await validityAt(bounded(1_700_000_100n, 995), 993, 1_700_000_100)).toBe("passed");
  });
});
