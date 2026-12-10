// The Starknet module's validity (`RecordNeeds.validity`), against lcp's vectors for x402/exact/starknet: the payment
// built at the vectors' `now` with S3's signature, its Execute Before the reference's `settleBy`, over a local JSON-RPC
// node whose newest block (`latest`) and whose answer to the payer's `is_valid_outside_execution_nonce` at that block
// the test sets. The executor's key is a throwaway key made here, which validity never asks to sign.
import { readFileSync } from "node:fs";
import { exactStarknet } from "@integraledger/lcp/starknet";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { ec, Signer } from "starknet";
import { afterEach, describe, expect, it } from "vitest";
import { starknetModule } from "../src/modules/starknet/index.js";
import { testCore } from "./own-core.js";
import { stub, type Stub } from "./support.js";

const V = JSON.parse(readFileSync(new URL("../../lcp/vectors/x402-exact-starknet.json", import.meta.url), "utf8"));
const O: PaymentRequirements = V.fixed.O;
const REF = V.S4.expectReference as { from: string; nonce: string; settleBy: number };
/** sn_keccak("is_valid_outside_execution_nonce") */
const IS_VALID_NONCE = "0x1e6d35df2b9d989fb4b6bbcebda1314e4254cbe5e589dd94ff4f29ea935e91c";

async function payment(): Promise<PaymentPayload> {
  const required = exactStarknet.advertise({ x402Version: 2, resource: V.fixed.resource, accepts: [O as never] }, V.fixed.H, V.fixed.link, O as never);
  if ("refused" in required) throw new Error(required.code);
  const u = await exactStarknet.build({ required, accepted: O as never, from: V.fixed.from, now: V.fixed.now }, V.fixed.H, "payment");
  if ("refused" in u) throw new Error(u.code);
  const p = u.complete(V.S3.signature);
  if ("refused" in p) throw new Error(p.code);
  return p as unknown as PaymentPayload;
}

let node: Stub | undefined;
afterEach(async () => {
  await node?.close();
  node = undefined;
});

/** The validity of the vectors' payment, the newest block at `number` and `timestamp`, the payer's nonce `unused` there. */
async function validity(number: number, timestamp: number, unused: boolean): Promise<{ answer: string; calls: unknown[] }> {
  node = await stub(async (_path, body) => {
    const { id, method } = body as { id: number; method: string };
    if (method === "starknet_getBlockWithTxHashes") return { jsonrpc: "2.0", id, result: { block_number: number, timestamp, transactions: [] } };
    if (method === "starknet_call") return { jsonrpc: "2.0", id, result: [unused ? "0x1" : "0x0"] };
    return { jsonrpc: "2.0", id, error: { code: -32601, message: `${method} is not served here` } };
  });
  const executor = { address: O.extra["feePayer"] as string, signer: new Signer(ec.starkCurve.utils.randomPrivateKey()) };
  const m = starknetModule({ network: "starknet:SN_SEPOLIA", rpc: node.url, executor }, testCore());
  const answer = await m.record.validity!({ payload: await payment(), requirements: O }, { deadline: performance.now() + 5_000 });
  const calls = node.calls.map((c) => {
    const { method, params } = c.body as { method: string; params: unknown };
    return { method, params };
  });
  await node.close();
  node = undefined;
  return { answer, calls };
}

describe("the Starknet module's validity, from the newest block and the payer's account at it", () => {
  const head = { method: "starknet_getBlockWithTxHashes", params: { block_id: "latest" } };
  const nonceAt = (n: number) => ({
    method: "starknet_call",
    params: { request: { contract_address: REF.from, entry_point_selector: IS_VALID_NONCE, calldata: [REF.nonce] }, block_id: { block_number: n } },
  });

  it("is open where the newest block's time is below Execute Before and the account answers the nonce unused at it", async () => {
    expect(await validity(900, REF.settleBy - 1, true)).toEqual({ answer: "open", calls: [head, nonceAt(900)] });
  });

  it("is passed once the newest block's time reaches Execute Before, reading no nonce", async () => {
    expect(await validity(901, REF.settleBy, true)).toEqual({ answer: "passed", calls: [head] });
  });

  it("is passed where the account answers the nonce used at the newest block", async () => {
    expect(await validity(900, REF.settleBy - 1, false)).toEqual({ answer: "passed", calls: [head, nonceAt(900)] });
  });
});
