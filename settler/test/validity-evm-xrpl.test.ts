// The `evm` and `xrpl` modules' `validity`: the payment's own validity, read from the chain's state at its latest head,
// on which the core keys the resend of a held claim (src/module.ts, `RecordNeeds.validity`), whatever lcp's read
// answered. Each module is driven directly over its node stub, so no database is needed.
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import { evmModules } from "../src/modules/evm/index.js";
import { xrplRegistration } from "../src/modules/xrpl/index.js";
import { chainOf, evmNode } from "./evm-node.js";
import { gasKey, lcpVector, pointer } from "./evm-support.js";
import { Meter, memoryState } from "./own-core.js";
import { stub, type Stub } from "./support.js";

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

describe("evm: an EIP-3009 payment's validity, at the node's latest block", () => {
  const payment = pointer<PaymentPayload>(lcpVector("x402-exact-eip155-eip3009"), "/buyer/rows/1/input/presented");
  const requirements: PaymentRequirements = payment.accepted;
  const validBefore = Number((payment.payload as { authorization: { validBefore: string } }).authorization.validBefore);

  async function validityAt(now: number): Promise<{ validity: string; methods: string[] }> {
    const chain = chainOf(now, [requirements.asset]);
    node = await evmNode(chain);
    const [module] = evmModules({ network: requirements.network as `eip155:${number}`, rpc: node.url, signer: gasKey(node.url), schemes: ["exact"] }, new Meter(), memoryState());
    const validity = await module!.record.validity!({ payload: payment, requirements }, { deadline: performance.now() + 10_000 });
    return { validity, methods: [...chain.methods] };
  }

  it("is open where the latest block's time is before validBefore and the token shows the authorization unused", async () => {
    const { validity, methods } = await validityAt(validBefore - 60);
    expect(validity).toBe("open");
    expect(methods).toContain("eth_getBlockByNumber");
    expect(methods).toContain("eth_call");
  });

  it("has passed where the latest block's time has reached validBefore", async () => {
    const { validity, methods } = await validityAt(validBefore);
    expect(validity).toBe("passed");
    expect(methods).toContain("eth_getBlockByNumber");
  });
});

describe("xrpl: an exact payment's validity, at the server's current ledger", () => {
  const V = lcpVector("x402-exact-xrpl") as { V2: { accepted: PaymentRequirements; blob: string; expectReference: { signed: { account: string; sequence: number; lastLedgerSequence: number } } } };
  const signed = V.V2.expectReference.signed;
  const payment = { x402Version: 2, accepted: V.V2.accepted, payload: { signedTxBlob: V.V2.blob } } as unknown as PaymentPayload;

  /** A server whose current ledger is `current` and whose payer account is at `sequence` there. */
  async function validityAt(current: number, sequence: number): Promise<{ validity: string; methods: string[] }> {
    const methods: string[] = [];
    node = await stub((_path, body) => {
      const { method, params } = body as { method: string; params: Record<string, unknown>[] };
      methods.push(method);
      const p = params[0] ?? {};
      if (method === "account_info") {
        return { result: { account_data: { Account: p["account"], Sequence: sequence, Flags: 0 }, ledger_current_index: current, status: "success" } };
      }
      return { result: { error: "unknownCmd", status: "error" } };
    });
    const registration = xrplRegistration({ network: V.V2.accepted.network as `xrpl:${number}`, node: node.url, waitMs: 1_000 });
    const validity = await registration.module.record.validity!({ payload: payment, requirements: V.V2.accepted }, { deadline: performance.now() + 10_000 });
    return { validity, methods };
  }

  it("is open where the current ledger is not past LastLedgerSequence and the account's Sequence is the signed one", async () => {
    const { validity, methods } = await validityAt(signed.lastLedgerSequence, signed.sequence);
    expect(validity).toBe("open");
    expect(methods).toEqual(["account_info"]);
  });

  it("has passed where the current ledger is past LastLedgerSequence, or the account's Sequence past the signed one", async () => {
    expect((await validityAt(signed.lastLedgerSequence + 1, signed.sequence)).validity).toBe("passed");
    await node?.close();
    expect((await validityAt(signed.lastLedgerSequence, signed.sequence + 1)).validity).toBe("passed");
  });
});
