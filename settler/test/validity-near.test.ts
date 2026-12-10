// The NEAR module's validity (`RecordNeeds.validity`), against lcp's vectors for x402/exact/near: V2's signed delegate
// action, whose nonce is 101 and whose max_block_height is 200000060, over a local RPC node that answers one
// `view_access_key` of the payer's key at the latest head as the test sets it: the key's nonce and that head's height.
import { readFileSync } from "node:fs";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import type { FacilitatorNearSigner } from "@x402/near";
import { afterEach, describe, expect, it } from "vitest";
import { nearModule } from "../src/modules/near/index.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-near.json", import.meta.url), "utf8"));
const O: PaymentRequirements = V.fixed.O;
const REF = V.V2.expectReference as { payer: string; publicKey: string; nonce: string; maxBlockHeight: string };
const PAYMENT: PaymentPayload = { x402Version: 2, accepted: O, payload: { signedDelegateAction: V.V2.expectSignedDelegateAction } };

/** The class's signer object, which validity never asks: every call throws. */
const signer = new Proxy({ getRelayerIds: () => ["relayer.testnet"] } as unknown as FacilitatorNearSigner, {
  get: (inner, member) =>
    Reflect.get(inner, member) ??
    (() => {
      throw new Error(`${String(member)} was called`);
    }),
});

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The validity of V2's payment, the node's latest head at `height` with the payer's key at `nonce`. */
async function validity(nonce: bigint, height: bigint): Promise<string> {
  node = await stub(() => ({ jsonrpc: "2.0", id: 1, result: { nonce: Number(nonce), block_height: Number(height), permission: "FullAccess" } }));
  const m = nearModule({ network: O.network as "near:testnet", signer, rpc: node.url });
  const answer = await m.record.validity!({ payload: PAYMENT, requirements: O }, { deadline: performance.now() + 5_000 });
  expect(node.calls.map((c) => c.body)).toEqual([
    {
      jsonrpc: "2.0",
      id: 1,
      method: "query",
      params: { request_type: "view_access_key", finality: "optimistic", account_id: REF.payer, public_key: REF.publicKey },
    },
  ]);
  await node.close();
  node = undefined;
  return answer;
}

describe("the NEAR module's validity, from the payer's access key at the latest head", () => {
  const max = BigInt(REF.maxBlockHeight);
  const signed = BigInt(REF.nonce);

  it("is open below max_block_height with the key's nonce below the one signed", async () => {
    expect(await validity(signed - 1n, max - 1n)).toBe("open");
  });

  it("is passed once the head's height reaches max_block_height", async () => {
    expect(await validity(signed - 1n, max)).toBe("passed");
  });

  it("is passed where the key's nonce is at the one signed, the value used", async () => {
    expect(await validity(signed, max - 1n)).toBe("passed");
  });
});
