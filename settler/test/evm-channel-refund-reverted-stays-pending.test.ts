// The `evm` module's `batch-settlement` scheme: a channel refund the record names, mined and reverted at the finalized
// block. The module's read answered it final, `failed`, `transaction-failed`, from the revert alone, and the core made
// the row final as a failure. `transaction-failed` needs a failed result that consumed the single-use value
// (read-status rule 12); a revert moves nothing and consumes nothing, so the module's read answers what it reads
// otherwise, live, `pending`: never a failure the revert does not show. The module is driven directly, its record's read,
// over the node stub of evm-node.ts and a module state in memory, so no database is needed.
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { BATCH_SETTLEMENT_ADDRESS } from "@x402/evm";
import type { Hex } from "viem";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { evmModules } from "../src/modules/evm/index.js";
import { finalizedReceipt } from "../src/modules/evm/nonce-proof.js";
import { chainOf, evmNode } from "./evm-node.js";
import { gasKey } from "./evm-support.js";
import { Meter, memoryState } from "./own-core.js";
import type { Stub } from "./support.js";

const NOW = 1790000000;
const NETWORK = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

let node: Stub | undefined;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await node?.close();
  node = undefined;
});

it("a channel refund mined and reverted at the finalized block is read live, pending, never failed, transaction-failed", async () => {
  const chain = chainOf(NOW, [BATCH_SETTLEMENT_ADDRESS, USDC]);
  // The channel contract executes the refund's call and reverts: its receipt's status 0, its block the node's head,
  // which is its finalized block.
  chain.logsOf = () => undefined;
  node = await evmNode(chain);
  const key = gasKey(node.url);
  const raw = await key.signTransaction({ to: BATCH_SETTLEMENT_ADDRESS as Hex, data: "0x" });
  const tx = (await key.sendRawTransaction({ serializedTransaction: raw })).toLowerCase() as Hex;
  const [module] = evmModules({ network: NETWORK, rpc: node.url, signer: key, schemes: ["batch-settlement"] }, new Meter(), memoryState());
  const requirements = { scheme: "batch-settlement", network: NETWORK, asset: USDC, amount: "0", payTo: key.address, maxTimeoutSeconds: 60, extra: {} } as PaymentRequirements;
  // The refund's channel, as the channel manager names it in the payload; the read asks whether the refund's receipt
  // holds that channel's `Refunded`.
  const channelConfig = {
    payer: key.address,
    payerAuthorizer: key.address,
    receiver: key.address,
    receiverAuthorizer: key.address,
    token: USDC,
    withdrawDelay: 86400,
    salt: `0x${"00".repeat(32)}`,
  };
  const payment = { x402Version: 2, accepted: requirements, payload: { type: "refund", channelConfig } } as unknown as PaymentPayload;
  chain.methods.length = 0;
  const read = await module!.record.read({ payload: payment, requirements }, { deadline: performance.now() + 10_000, transaction: tx });
  // The exercise: the read asked the node for that refund's receipt, which is reverted on the finalized chain, the fact
  // on which a failure was once composed.
  expect(chain.methods).toContain("eth_getTransactionReceipt");
  expect(await finalizedReceipt(node.url, tx, performance.now() + 10_000)).toMatchObject({ status: 0 });
  expect(read).toMatchObject({ outcome: "live", answer: { state: "pending", reason: "search-incomplete" } });
  expect(chain.sent).toHaveLength(1);
});
