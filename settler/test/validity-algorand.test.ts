// The Algorand module's validity of lcp's V2 payment, against an Indexer stub that answers `/health` with the round
// it holds: open while that round is below the payment entry's lastValid, passed once it reaches it. The module's
// signer is never asked: the round is the Indexer's.
import { readFileSync } from "node:fs";
import { exactAvm } from "@integraledger/lcp/avm";
import type { FacilitatorAvmSigner } from "@x402/avm";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { algorandRegistration } from "../src/modules/algorand/index.js";
import { routes, type Routes } from "./routes.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-algorand.json", import.meta.url), "utf8"));
const NETWORK = V.fixed.O.network as `algorand:${string}`;
const OPTION: PaymentRequirements = V.fixed.O;

const signer: FacilitatorAvmSigner = {
  getAddresses: () => [OPTION.extra!["feePayer"] as string],
  signTransaction: async () => {
    throw new Error("validity signs nothing");
  },
  getAlgodClient: () => {
    throw new Error("validity reads no algod client");
  },
  simulateTransactions: async () => {
    throw new Error("validity simulates nothing");
  },
  sendTransactions: async () => {
    throw new Error("validity sends nothing");
  },
  waitForConfirmation: async () => {
    throw new Error("validity waits for nothing");
  },
};

const payload: PaymentPayload = { x402Version: 2, accepted: OPTION, payload: { paymentGroup: V.V2.expectPaymentGroup, paymentIndex: V.V2.expectPaymentIndex } };
const payment: X402Payment = { payload, requirements: OPTION };

let indexer: Routes | undefined;
afterEach(async () => {
  await indexer?.close();
  indexer = undefined;
});

async function validityAt(round: bigint): Promise<string> {
  indexer = await routes((path) => (path === "/health" ? { round: Number(round), "db-available": true } : undefined));
  const { module } = algorandRegistration({ network: NETWORK, signer, indexer: indexer.url });
  const answer = await module.record.validity!(payment, { deadline: performance.now() + 5_000 });
  expect(indexer.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /health"]);
  await indexer.close();
  indexer = undefined;
  return answer;
}

describe("the Algorand module's validity, by the Indexer's round against lastValid", () => {
  it("is open below lastValid and passed at and after it", async () => {
    const ref = await exactAvm.reference(payload, OPTION as never);
    if ("refused" in ref) throw new Error(`lcp refused the vector's payment: ${ref.code}`);
    const lastValid = BigInt(ref.lastValid);
    expect(await validityAt(lastValid - 1n)).toBe("open");
    expect(await validityAt(lastValid)).toBe("passed");
    expect(await validityAt(lastValid + 1n)).toBe("passed");
  });
});
