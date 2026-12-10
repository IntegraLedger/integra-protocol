// The lnbtc module's validity (`RecordNeeds.validity`), against lcp's vectors for x402/exact/lnbtc/payment-hash: no
// chain state measures a Lightning invoice's expiry, so the bound is the accepted invoice's own, its creation time plus
// its expiry plus x402's 60 s skew, against the settler's clock, which is set here to each side of it. Lightning has
// no node to stub.
import { readFileSync } from "node:fs";
import { isRefusal } from "@integraledger/lcp";
import { decodeBolt11 } from "@integraledger/lcp/lightning";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { starter } from "../src/modules/lnbtc/index.js";
import { testCore } from "./own-core.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-lnbtc.json", import.meta.url), "utf8"));
const P = V.fixed.P as PaymentPayload;
const O = V.fixed.O as PaymentRequirements;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the lnbtc module's validity, by the invoice's expiry against the clock", () => {
  it("is open at the last second the scheme accepts the proof, and passed the second after it", async () => {
    const { registrations } = await starter.start([{ network: V.validate.valid.network }], testCore());
    const record = registrations[0]!.module.record;
    const b = await decodeBolt11(P.accepted.extra!["invoice"] as string);
    if (b === undefined || isRefusal(b)) throw new Error("the vector's invoice does not decode");
    const end = b.timestamp + b.expiry + 60;
    const at = (seconds: number) => vi.spyOn(Date, "now").mockReturnValue(seconds * 1000 + 999);
    at(end);
    expect(await record.validity!({ payload: P, requirements: O }, { deadline: performance.now() + 5_000 })).toBe("open");
    at(end + 1);
    expect(await record.validity!({ payload: P, requirements: O }, { deadline: performance.now() + 5_000 })).toBe("passed");
  });
});
