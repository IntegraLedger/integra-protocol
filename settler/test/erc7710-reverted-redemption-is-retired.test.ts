// The `erc7710` module's resend of a redemption it named, where the finalized chain shows that redemption mined and
// reverted, as a reorganisation can make a redemption whose receipt at the head executed. The module kept it named
// (`kept`) on every repeat, so a success given on its receipt at the head stood on a redemption that paid nothing, and
// nothing withdrew it. A redemption reverted on the finalized chain took its nonce and moved nothing: it can never pay
// the sale, so the resend answers `gone`, the core takes it out of the row and withdraws a success given on it, and the
// next repeat redeems the sale. While its block is above the finalized one, its fate is not final, and it stays named.
// The module is driven directly, its settle and its record's resend, over the node stub of evm-node.ts and a module
// state in memory, so no database is needed.
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import type { Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { erc7710Handoff } from "../src/modules/erc7710/index.js";
import { finalizedReceipt } from "../src/modules/evm/nonce-proof.js";
import { chainOf, evmNode, transferLog, type EvmChain } from "./evm-node.js";
import { gasKey, lcpVector, pointer } from "./evm-support.js";
import { testCore } from "./own-core.js";
import type { Stub } from "./support.js";

/** Anvil's published development account 2, the vector's leaf delegate. */
const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const NOW = 1790000000;
const NETWORK = "eip155:84532";
const UNSALTED = lcpVector("x402-exact-eip155-erc7710");
const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
const requirements: PaymentRequirements = payment.accepted;
const delegator = (payment.payload as { delegator: Hex }).delegator;

let node: Stub | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await node?.close();
  node = undefined;
});

/** The module on the stub node, its settle of the vector's payment sent, the redemption the node mines reverting. */
async function sent(): Promise<{ module: ReturnType<typeof erc7710Handoff>["module"]; resend: NonNullable<ReturnType<typeof erc7710Handoff>["module"]["record"]["resend"]>; chain: EvmChain; tx: Hex }> {
  const manager = (payment.payload as { delegationManager: Hex }).delegationManager;
  const chain = chainOf(NOW, [requirements.asset, manager]);
  chain.simulate = () => ({ ok: true, logs: [transferLog(requirements.asset, delegator, requirements.payTo, BigInt(requirements.amount))] });
  chain.logsOf = () => undefined;
  node = await evmNode(chain);
  const { module } = erc7710Handoff({ network: NETWORK, rpc: node.url, signer: gasKey(node.url, ANVIL_2) }, testCore());
  await module.facilitator.settle(payment, requirements);
  expect(chain.sent).toHaveLength(1);
  return { module, resend: module.record.resend!, chain, tx: chain.sent[0]!.hash };
}

describe("x402/exact/eip155/erc7710: the resend of a redemption the node mined and reverted", () => {
  it("answers gone once the finalized chain shows it reverted, sending nothing", async () => {
    const { resend, chain, tx } = await sent();
    // The exercise: its receipt, reverted, on the finalized chain.
    expect(await finalizedReceipt(node!.url, tx, performance.now() + 10_000)).toMatchObject({ status: 0 });
    chain.methods.length = 0;
    expect(await resend({ payload: payment, requirements }, tx, { deadline: performance.now() + 10_000 })).toBe("gone");
    expect(chain.methods).toContain("eth_getTransactionReceipt");
    expect(chain.sent).toHaveLength(1);
  });

  it("control: keeps it named while its block is above the finalized one", async () => {
    const { resend, chain, tx } = await sent();
    chain.finalized = 0n;
    expect(await finalizedReceipt(node!.url, tx, performance.now() + 10_000)).toBeUndefined();
    chain.methods.length = 0;
    expect(await resend({ payload: payment, requirements }, tx, { deadline: performance.now() + 10_000 })).toBe("kept");
    expect(chain.methods).toContain("eth_getTransactionReceipt");
    expect(chain.sent).toHaveLength(1);
  });
});
