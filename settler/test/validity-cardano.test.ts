// The Cardano module's validity of lcp's V2 body, by the reader's tip: open while the tip's slot is below the body's
// TTL (`invalid_hereafter`), passed once it reaches it. The reader is a stub that records each call and answers the
// tip it is given; the class's chain-query object and the module's state are never asked.
import { readFileSync } from "node:fs";
import type { CardanoReader } from "@integraledger/lcp/cardano";
import type { FacilitatorCardanoSigner } from "@x402/cardano";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { describe, expect, it } from "vitest";
import type { ModuleState, X402Payment } from "../src/module.js";
import { cardanoModule } from "../src/modules/cardano/index.js";

const ADA = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-cardano.json", import.meta.url), "utf8"));
const NETWORK = ADA.fixed.O.network as CardanoReader["network"];
const OPTION: PaymentRequirements = ADA.fixed.O;
const TTL = BigInt(ADA.V2.expectReference.ttlSlot);

/** An object whose every member not given records its name and fails: a boundary validity never reaches. */
function untouched<T>(calls: string[], members: Record<string, unknown>): T {
  return new Proxy(members, {
    get(target, key) {
      if (typeof key === "string" && key in target) return target[key];
      return async () => {
        calls.push(String(key));
        throw new Error(`${String(key)} was called`);
      };
    },
  }) as T;
}

const payload: PaymentPayload = { x402Version: 2, accepted: OPTION, payload: { transaction: ADA.V2.transactionBase64, nonce: ADA.fixed.nonce } };
const payment: X402Payment = { payload, requirements: OPTION };

async function validityAt(slot: bigint): Promise<{ answer: string; calls: string[] }> {
  const calls: string[] = [];
  const reader = untouched<CardanoReader>(calls, {
    network: NETWORK,
    async tip() {
      calls.push("tip");
      return { blockHeight: 1_000n, slot };
    },
  });
  const module = cardanoModule(
    { network: NETWORK, signer: untouched<FacilitatorCardanoSigner>(calls, { getAddresses: () => [] }), reader },
    untouched<ModuleState>(calls, {}),
  );
  const answer = await module.record.validity!(payment, { deadline: performance.now() + 5_000 });
  return { answer, calls };
}

describe("the Cardano module's validity, by the tip's slot against the body's TTL", () => {
  it("is open below the TTL and passed at and after it, asking the reader for its tip alone", async () => {
    expect(await validityAt(TTL - 1n)).toEqual({ answer: "open", calls: ["tip"] });
    expect(await validityAt(TTL)).toEqual({ answer: "passed", calls: ["tip"] });
    expect(await validityAt(TTL + 1n)).toEqual({ answer: "passed", calls: ["tip"] });
  });
});
