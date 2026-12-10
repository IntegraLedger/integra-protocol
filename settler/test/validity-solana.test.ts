// The Solana module's `validity` of an `exact` payment whose message carries a recent blockhash: the payment's own
// validity, read from the chain's state (`isBlockhashValid` at `confirmed`), on which the core keys the resend of a
// held claim (src/module.ts, `RecordNeeds.validity`). lcp's read of such a payment never answers `instrument-live`,
// its value counting unconsumed only from a search, so the resend rests on this read alone. The module is driven
// directly over a node stub, so no database is needed. The payment is the vector file's (x402-exact-solana.json, V2).
import { readFileSync } from "node:fs";
import { createKeyPairSignerFromPrivateKeyBytes } from "@solana/kit";
import type { PaymentPayload } from "@x402/core/types";
import { toFacilitatorSvmSigner } from "@x402/svm";
import { afterEach, expect, it } from "vitest";
import { solanaModules } from "../src/modules/solana/index.js";
import { stub, type Stub } from "./support.js";

const EXACT = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-solana.json", import.meta.url), "utf8"));
const blockhash = EXACT.V2.expectReference.blockhash as string;

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The exact module over a node that answers `isBlockhashValid` with `valid`, and the methods it was asked. */
async function validityWhere(valid: boolean): Promise<{ validity: string; asked: unknown[][] }> {
  const asked: unknown[][] = [];
  node = await stub((_path, body) => {
    const { id, method, params } = body as { id: number; method: string; params: unknown[] };
    asked.push([method, ...params]);
    if (method === "isBlockhashValid") return { jsonrpc: "2.0", id, result: { context: { slot: 1000 }, value: valid } };
    return { jsonrpc: "2.0", id, error: { code: -32601, message: method } };
  });
  const key = await createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(Buffer.from(EXACT.fixed.feePayerSeed, "hex")));
  const network = EXACT.V2.accepted.network;
  const modules = solanaModules({ network, node: node.url, signer: toFacilitatorSvmSigner(key, { defaultRpcUrl: node.url }) });
  const exact = modules.find((m) => m.facilitator.scheme === "exact")!;
  const payload: PaymentPayload = { x402Version: 2, accepted: EXACT.V2.accepted, payload: { transaction: EXACT.V2.wireBase64 } };
  const validity = await exact.record.validity!({ payload, requirements: EXACT.V2.accepted }, { deadline: performance.now() + 10_000 });
  return { validity, asked };
}

it("is open where the node answers the message's blockhash valid at confirmed, and passed where it does not", async () => {
  expect(typeof blockhash).toBe("string");
  const open = await validityWhere(true);
  expect(open.validity).toBe("open");
  expect(open.asked).toContainEqual(["isBlockhashValid", blockhash, { commitment: "confirmed" }]);
  await node?.close();
  const passed = await validityWhere(false);
  expect(passed.validity).toBe("passed");
  expect(passed.asked).toContainEqual(["isBlockhashValid", blockhash, { commitment: "confirmed" }]);
});
