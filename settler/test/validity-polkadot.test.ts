// The Polkadot module's validity (`RecordNeeds.validity`), against lcp's vectors for
// x402/exact/polkadot/lcp-assets-remark: V3's mortal extrinsic, over a local JSON-RPC node whose best block's
// `TaggedTransactionQueue_validate_transaction` answers as the test sets it. The bytes give the era's period and phase
// but not the birth block the payer signed, so the runtime's validation at the best block is what places the era and
// the nonce: valid is `open`; `Stale` (the nonce used), `BadProof` (the era's birth block no longer the one the era
// names at that head) and `AncientBirthBlock` (that block no longer held) are `passed`; a refusal for the fee is no
// refusal of the extrinsic's own validity, and is `open`.
import { readFileSync } from "node:fs";
import type { Network, PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { afterEach, describe, expect, it } from "vitest";
import type { X402Payment } from "../src/module.js";
import { createPolkadot, polkadotModules } from "../src/modules/polkadot/index.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-polkadot-lcp-assets-remark.json", import.meta.url), "utf8"));
const O: PaymentRequirements = V.fixed.O;
const NETWORK = O.network as Network;
const PAYMENT: X402Payment = {
  payload: { x402Version: 2, resource: V.fixed.resource, accepted: O, payload: { extrinsic: V.V3.extrinsic, call: V.V2.expectCall } } as PaymentPayload,
  requirements: O,
};
const BEST_HASH = `0x${"bb".repeat(32)}`;
/** `Ok(ValidTransaction { priority: 0, requires: [], provides: [], longevity: 64, propagate: true })` */
const VALID = `0x00${"00".repeat(8)}0000${"40"}${"00".repeat(7)}01`;

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The validity of V3's payment where the runtime's validation at the best block answers `validity`. */
async function validity(answer: string): Promise<string> {
  node = await stub(async (_path, body) => {
    const { id, method } = body as { id: number; method: string };
    if (method === "chain_getBlockHash") return { jsonrpc: "2.0", id, result: BEST_HASH };
    if (method === "state_call") return { jsonrpc: "2.0", id, result: answer };
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} is not served here` } };
  });
  const m = polkadotModules(createPolkadot([{ network: NETWORK as never, rpc: node.url }], 400, () => {}), () => {})[0]!;
  const out = await m.record.validity!(PAYMENT, { deadline: performance.now() + 5_000 });
  expect(node.calls.map((c) => (c.body as { method: string; params: unknown[] }))).toMatchObject([
    { method: "chain_getBlockHash", params: [] },
    {
      method: "state_call",
      params: ["TaggedTransactionQueue_validate_transaction", `0x02${V.V3.extrinsic.slice(2)}${BEST_HASH.slice(2)}`, BEST_HASH],
    },
  ]);
  await node.close();
  node = undefined;
  return out;
}

describe("the Polkadot module's validity, as the runtime validates the extrinsic at the best block", () => {
  it("is open where the runtime answers it valid, and passed where it answers its nonce used or its era passed", async () => {
    const rows: [string, string, string][] = [
      ["valid", VALID, "open"],
      ["Stale", "0x010003", "passed"],
      ["BadProof", "0x010004", "passed"],
      ["AncientBirthBlock", "0x010005", "passed"],
      ["Payment", "0x010001", "open"],
    ];
    for (const [name, answer, expected] of rows) expect([name, await validity(answer)]).toEqual([name, expected]);
  });
});
