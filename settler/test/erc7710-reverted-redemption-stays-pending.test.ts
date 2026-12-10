// The `erc7710` module on the level that signs no H (`x402/exact/eip155/erc7710`), where the redemption its settle sent
// mined and reverted at the finalized block. A revert moved nothing and consumed nothing: the delegation is left usable,
// and the level holds no single-use value, so no read shows the sale unpaid or the delegation unconsumed (its profile,
// rules 6 and 8). `transaction-failed` needs a failed result that consumed the single-use value (read-status rule 12),
// and a read with no means to read that value answers a failed result of the payer's it does not show consumed it
// `pending`, `search-incomplete` (rule 23). So the module's read answers lcp's own `pending`, `search-incomplete`, and
// its settle answers `settlement_pending` naming the redemption: never a failure the revert does not show. The module is
// driven directly, its settle and its record's read, over the node stub of evm-node.ts and a module state in memory,
// so no database is needed.
import type { PaymentPayload, PaymentRequirements, SettleResponse } from "@x402/core/types";
import { getAddress, type Hex } from "viem";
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

/**
 * The module on the stub node, and the answer of its settle of the vector's payment: the simulation shows the option's
 * transfer, and the redemption the node then mines reverts, moving nothing. The node's finalized block is its head, so
 * the receipt is on the finalized chain at once.
 */
async function reverted(): Promise<{ module: ReturnType<typeof erc7710Handoff>["module"]; chain: EvmChain; settled: SettleResponse; tx: Hex }> {
  const manager = (payment.payload as { delegationManager: Hex }).delegationManager;
  const chain = chainOf(NOW, [requirements.asset, manager]);
  chain.simulate = () => ({ ok: true, logs: [transferLog(requirements.asset, delegator, requirements.payTo, BigInt(requirements.amount))] });
  chain.logsOf = () => undefined;
  node = await evmNode(chain);
  const { module } = erc7710Handoff({ network: NETWORK, rpc: node.url, signer: gasKey(node.url, ANVIL_2) }, testCore());
  const settled = await module.facilitator.settle(payment, requirements);
  expect(chain.sent).toHaveLength(1);
  const tx = chain.sent[0]!.hash;
  // The exercise: that redemption's receipt, reverted, on the finalized chain (its block, by its hash, at or below the
  // finalized block's own), the fact on which a failure was once composed.
  expect(await finalizedReceipt(node.url, tx, performance.now() + 10_000)).toMatchObject({ status: 0 });
  return { module, chain, settled, tx };
}

describe("x402/exact/eip155/erc7710: the module's own redemption, mined and reverted at the finalized block", () => {
  it("is answered settlement_pending naming it by the module's settle, never invalid_transaction_state: the revert consumed nothing", async () => {
    const { settled, tx } = await reverted();
    expect(settled).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK, payer: getAddress(delegator) });
  });

  it("is read pending, search-incomplete, by lcp's lookup of it, never failed, transaction-failed", async () => {
    const { module, chain, tx } = await reverted();
    chain.methods.length = 0;
    const read = await module.record.read({ payload: payment, requirements }, { deadline: performance.now() + 10_000, transaction: tx });
    // The read was lcp's lookup of that redemption: its receipt, and its body, which a reverted receipt needs.
    expect(chain.methods).toContain("eth_getTransactionReceipt");
    expect(chain.methods).toContain("eth_getTransactionByHash");
    expect(read).toMatchObject({ outcome: "live", answer: { state: "pending", reason: "search-incomplete" } });
    expect(chain.sent).toHaveLength(1);
  });
});
