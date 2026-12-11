// The `erc7710` module and x402's stock `exact` class behind one settler on one network, with one gas key: the erc7710
// module never signs a redemption at a nonce at which the node's pending count shows a transaction of the key held,
// whichever scheme sent it, so that it never replaces another payment's transaction. Against the node stub over HTTP.
import type { PaymentPayload } from "@x402/core/types";
import { x402ExactPermit2ProxyAddress } from "@x402/evm";
import { createPublicClient, decodeFunctionData, http, parseTransaction, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePermissionContext } from "@integraledger/lcp/evm";
import { chainOf, evmNode, profileLogs, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { agreedPayment, gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import { until, type Stub } from "./support.js";

const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const NOW = 1790000000;
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const P2 = pointer<PaymentPayload>(lcpVector("x402-exact-eip155-permit2"), "/buyer/rows/1/input/presented");
const E3009 = pointer<PaymentPayload>(lcpVector("x402-exact-eip155-eip3009"), "/buyer/rows/1/input/presented");
// The unsalted level is at coverage `none`: its option states the agreement its payment follows, as a sale needs to settle.
const UNSALTED = agreedPayment(lcpVector("x402-exact-eip155-erc7710"));
const SALTED = pointer<PaymentPayload>(lcpVector("x402-exact-eip155-erc7710-salt"), "/buyer/rows/1/input/presented");

const REDEEM_ABI = [
  {
    type: "function",
    name: "redeemDelegations",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_permissionContexts", type: "bytes[]" },
      { name: "_modes", type: "bytes32[]" },
      { name: "_executionCallDatas", type: "bytes[]" },
    ],
    outputs: [],
  },
] as const;
const TRANSFER_ABI = [
  { type: "function", name: "transfer", stateMutability: "nonpayable", inputs: [{ name: "to", type: "address" }, { name: "value", type: "uint256" }], outputs: [{ type: "bool" }] },
] as const;

function redemptionLogs(_to: Hex, input: Hex): EvmLog[] | undefined {
  try {
    const d = decodeFunctionData({ abi: REDEEM_ABI, data: input });
    const [contexts, , executions] = d.args;
    return executions.map((e, i) => {
      const target = `0x${e.slice(2, 42)}` as Hex;
      const call = decodeFunctionData({ abi: TRANSFER_ABI, data: `0x${e.slice(106)}` as Hex });
      const c = decodePermissionContext(contexts[i]!);
      if (!Array.isArray(c)) throw new Error("context");
      return transferLog(target, c.at(-1)!.delegator, call.args[0], call.args[1]);
    });
  } catch {
    return undefined;
  }
}

function anotherSale(payment: PaymentPayload, h: Hex): PaymentPayload {
  const extensions = structuredClone(payment.extensions) as { legalContext: { info: { value: string } } };
  extensions.legalContext.info.value = h;
  return { ...payment, extensions } as PaymentPayload;
}

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** exact + erc7710 on one network, one gas key (ANVIL_2); the exact class's receipt wait is `waitMs` long. */
async function setup(waitMs: number, sign?: (r: Record<string, unknown>, s: (r: never) => Promise<Hex>) => Promise<Hex>, send?: (raw: Hex, s: () => Promise<Hex>) => Promise<Hex>): Promise<Settler> {
  chain = chainOf(NOW, [P2.accepted.asset, x402ExactPermit2ProxyAddress, PERMIT2, (UNSALTED.payload as { delegationManager: string }).delegationManager, (SALTED.payload as { delegationManager: string }).delegationManager]);
  chain.logsOf = (to, input) => redemptionLogs(to, input) ?? profileLogs(to, input);
  node = await evmNode(chain);
  const exactKey = gasKey(node.url, ANVIL_2);
  const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
  Object.assign(exactKey, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: waitMs }) });
  const key = gasKey(node.url, ANVIL_2);
  const own = {
    ...key,
    ...(sign === undefined ? {} : { signTransaction: (r: Record<string, unknown>) => sign(r, key.signTransaction as never) }),
    ...(send === undefined ? {} : { sendRawTransaction: (r: { serializedTransaction: Hex }) => send(r.serializedTransaction, () => key.sendRawTransaction(r)) }),
  };
  settler = await settlerOf({
    evm: [{ network: NETWORK, rpc: node.url, signer: exactKey, schemes: ["exact"] }],
    erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
  });
  return settler;
}

describe("x402/exact/eip155/erc7710 beside exact on one gas key: a nonce the node holds another transaction at", () => {
  it("sends no redemption at the nonce a lapsed mark names while the node holds the exact sale's transaction there, and redeems the sale at the key's next nonce once that one is mined", async () => {
    const requests: Record<string, unknown>[] = [];
    let exactHeld: string | undefined;
    const settler = await setup(
      30_000,
      async (r, s) => {
        requests.push(r);
        // Sale B's settle is signed at another nonce than the mark names: nothing is sent, and the mark lapses naming it.
        return s((requests.length === 2 ? { ...r, nonce: Number(r["nonce"]) + 1 } : r) as never);
      },
      async (raw, s) => {
        // A node takes a transaction at a held one's nonce with fees a tenth above it in its place: the held one is gone.
        if (exactHeld !== undefined && parseTransaction(raw).nonce === 0) {
          chain.evicted = new Set([exactHeld]);
          chain.withhold = false;
        }
        return s();
      },
    );
    // Sale A's redemption never reaches the node.
    chain.unreached = 1;
    expect(await settler.settle(UNSALTED)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    vi.setSystemTime(Date.now() + 6_000);
    // Sale B, under the same root delegator, takes the mark naming nonce 0; signed at 1, nothing is sent.
    expect(await settler.settle(SALTED)).toMatchObject({ success: false, errorReason: "unexpected_settle_error" });
    expect(requests[1]).toMatchObject({ nonce: 0 });
    expect(chain.sent).toHaveLength(0);
    // An exact sale is signed at the key's pending nonce, 0, and the node holds it unmined.
    chain.withhold = true;
    const e = settler.settle(P2);
    await until(() => chain.sent.length === 1 && chain.methods.filter((m) => m === "eth_getTransactionByHash").length > 0);
    exactHeld = chain.sent[0]!.hash;
    expect(chain.sent[0]!.nonce).toBe(0n);
    chain.baseFee = 3_000_000_000n;
    chain.tip = 1_000_000_000n;
    // Sale B's own repeat holds the mark that names 0 itself: the pending count, read before signing, shows a
    // transaction held at 0, so nothing is signed or sent.
    vi.setSystemTime(Date.now() + 6_000);
    const signs = requests.length;
    expect(await settler.settle(SALTED)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect(requests).toHaveLength(signs);
    expect(chain.sent.map((t) => t.hash)).toEqual([exactHeld]);
    expect(chain.evicted).toBeUndefined();
    const mark = async () => (await settler.state()).filter((r) => r.key.startsWith("flight:")).map((r) => r.value);
    const before = await mark();
    // Sale C, under the same root delegator: the node's pending count shows a transaction at 0, so the lapsed mark
    // stands, stays sale B's, and nothing is sent.
    vi.setSystemTime(Date.now() + 6_000);
    const third = anotherSale(UNSALTED, `0x${"ab".repeat(32)}`);
    expect(await settler.settle(third)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect(await mark()).toEqual(before);
    expect(chain.sent.map((t) => t.hash)).toEqual([exactHeld]);
    expect(chain.evicted).toBeUndefined();
    // The exact sale's transaction is mined, and a block follows: the exact sale is paid by it.
    chain.withhold = false;
    chain.deeper = 1n;
    expect(await e).toMatchObject({ success: true, transaction: exactHeld });
    // Sale C again: the key's next nonce, 1, signed without a nonce named, and redeemed.
    vi.setSystemTime(Date.now() + 6_000);
    const c = await settler.settle(third);
    expect(c).toMatchObject({ success: true });
    expect(requests.at(-1)).not.toHaveProperty("nonce");
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
  });
});
