// The `evm` module's `upto` admission hands lcp the resource server's requirements, so the reference it builds carries
// the position at issue the seller's option states (read-status rule 4), for a charge below the maximum the payment
// accepted as for one at it; and a payment whose `accepted` states another position than the requirements is not the
// option it answers. lcp's vector x402-upto-eip155-permit2 (EV2's permit), its option stating a position.
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";
import { admit } from "../src/modules/evm/forms.js";
import { lcpVector, pointer } from "./evm-support.js";

const V = lcpVector("x402-upto-eip155-permit2");
const presented = pointer<PaymentPayload>(V, "/buyer/rows/1/input/presented");
const POSITION = { number: "23904051", hash: "0x5d8a3b1e0c2f4a6b9d7e1f3a5c7b9d1e3f5a7c9b1d3e5f7a9c1b3d5e7f9a1c3b" };
const stated = { ...presented.accepted, extra: { ...presented.accepted.extra, legalContextPosition: POSITION } } as PaymentRequirements;
const payment = { ...presented, accepted: stated } as PaymentPayload;
const PAIRINGS = ["x402/upto/eip155/permit2"] as const;

describe("x402/upto/eip155/permit2: the position at issue reaches the settler's reference from the seller's requirements", () => {
  it("a charge at the maximum: the reference states the requirements' position", async () => {
    const admitted = await admit("upto", { payload: payment, requirements: stated }, PAIRINGS);
    expect(admitted).toMatchObject({ pairing: "x402/upto/eip155/permit2", ref: { position: { number: 23904051n, hash: POSITION.hash } } });
  });

  it("a charge below the maximum: the reference states the requirements' position", async () => {
    const admitted = await admit("upto", { payload: payment, requirements: { ...stated, amount: "1250000" } }, PAIRINGS);
    expect(admitted).toMatchObject({ pairing: "x402/upto/eip155/permit2", ref: { position: { number: 23904051n, hash: POSITION.hash } } });
  });

  it("an accepted that states another position than the requirements is refused", async () => {
    const other = { ...stated, extra: { ...stated.extra, legalContextPosition: { ...POSITION, number: "23904052" } } };
    const admitted = await admit("upto", { payload: { ...payment, accepted: other }, requirements: { ...stated, amount: "1250000" } }, PAIRINGS);
    expect(admitted).toEqual({ refused: "invalid_payload" });
  });
});
