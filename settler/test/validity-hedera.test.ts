// The Hedera module's validity of lcp's V2 payment, by the Mirror Node's latest block: open while that block's last
// consensus timestamp is before the body's valid start plus its valid duration, passed once it reaches it. The mirror
// is a stub that answers `/api/v1/blocks?order=desc&limit=1` with the time it is given; the class's signer is never
// asked.
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import type { FacilitatorHederaSigner } from "@x402/hedera";
import { afterEach, describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { hederaModule } from "../src/modules/hedera/index.js";
import { routes, type Routes } from "./routes.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-hedera.json", import.meta.url), "utf8"));
const NETWORK = "hedera:testnet";
const O: PaymentRequirements = V.fixed.O;
/** The body's valid start and valid duration, as lcp's reference of V2 states them. */
const START = BigInt(V.V2.expectReference.validStart.split(".")[0]);
const DURATION = BigInt(V.V2.expectReference.validDuration);

const signer: FacilitatorHederaSigner = {
  getAddresses: () => [V.fixed.O.extra.feePayer],
  verifyPayerSignature: async () => {
    throw new Error("validity verifies nothing");
  },
  preflightTransfer: async () => {
    throw new Error("validity checks no transfer");
  },
  signAndSubmitTransaction: async () => {
    throw new Error("validity submits nothing");
  },
};

const payload: PaymentPayload = { x402Version: 2, accepted: O, payload: { transaction: V.V2.expectTransactionBase64 } };
const payment: X402Payment = { payload, requirements: O };

let mirror: Routes | undefined;
afterEach(async () => {
  await mirror?.close();
  mirror = undefined;
});

async function validityAt(to: string): Promise<string> {
  mirror = await routes((path) =>
    path === "/api/v1/blocks?order=desc&limit=1" ? { blocks: [{ number: 1, timestamp: { from: "1699999990.000000000", to } }], links: { next: null } } : undefined,
  );
  const answer = await hederaModule({ network: NETWORK, signer, mirror: mirror.url }).record.validity!(payment, { deadline: performance.now() + 5_000 });
  expect(mirror.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/v1/blocks?order=desc&limit=1"]);
  await mirror.close();
  mirror = undefined;
  return answer;
}

describe("the Hedera module's validity, by the mirror's latest consensus time against the body's window", () => {
  it("is open before the valid start plus the valid duration and passed at and after it", async () => {
    const end = START + DURATION;
    expect(await validityAt(`${end - 1n}.999999999`)).toBe("open");
    expect(await validityAt(`${end}.000000000`)).toBe("passed");
    expect(await validityAt(`${end}.000000001`)).toBe("passed");
  });
});
