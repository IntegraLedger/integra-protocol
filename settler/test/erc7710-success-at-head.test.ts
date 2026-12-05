// The `erc7710` module's success on one receipt at the head, whose block the chain then drops: the module keeps what it
// signed until the finalized chain shows that redemption, so that a repeat reads its fate, retires it where another
// transaction of the gas key took its nonce, and redeems the sale by a transaction of its own, whose success names the
// one it supersedes. Through the settler's /settle over HTTP, on the stub node of evm-node.ts, which runs no EVM.
import { decodePermissionContext } from "@integraledger/lcp/evm";
import type { PaymentPayload } from "@x402/core/types";
import { createPublicClient, decodeFunctionData, getAddress, http, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const NOW = 1790000000;
const NETWORK = "eip155:84532";
const UNSALTED = lcpVector("x402-exact-eip155-erc7710");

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

/** What a manager's `redeemDelegations` emits: each execution's token `Transfer`, from the context's root delegator. */
function redemptionLogs(_to: Hex, input: Hex): EvmLog[] | undefined {
  try {
    const d = decodeFunctionData({ abi: REDEEM_ABI, data: input });
    const [contexts, , executions] = d.args;
    return executions.map((e, i) => {
      const target = `0x${e.slice(2, 42)}` as Hex;
      const call = decodeFunctionData({ abi: TRANSFER_ABI, data: `0x${e.slice(106)}` as Hex });
      const chainOfDelegations = decodePermissionContext(contexts[i]!);
      if (!Array.isArray(chainOfDelegations)) throw new Error("context");
      const root = chainOfDelegations.at(-1)!.delegator;
      return transferLog(target, root, call.args[0], call.args[1]);
    });
  } catch {
    return undefined;
  }
}

/** The payment of a sale through the same delegation as signed by another delegator: every word naming it replaced. */
function ofDelegator(payment: PaymentPayload, delegator: Hex): PaymentPayload {
  const p = payment.payload as { delegator: string; permissionContext: string };
  const was = p.delegator.slice(2).toLowerCase();
  const now = delegator.slice(2).toLowerCase();
  const permissionContext = `0x${p.permissionContext.slice(2).toLowerCase().split(was).join(now)}`;
  return { ...payment, payload: { ...payment.payload, delegator, permissionContext } } as PaymentPayload;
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

/** The settler with `erc7710`, its key's receipt wait polling the stub every 20 ms. */
async function start(payment: PaymentPayload): Promise<Settler> {
  const manager = (payment.payload as { delegationManager: string }).delegationManager;
  chain = chainOf(NOW, [payment.accepted.asset, manager]);
  chain.logsOf = redemptionLogs;
  // A node takes one key's transactions at the next nonce only.
  chain.nonces = true;
  node = await evmNode(chain);
  const signer = gasKey(node.url, ANVIL_2);
  const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
  Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: 10_000 }) });
  settler = await settlerOf({
    evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }],
    erc7710: [{ network: NETWORK, rpc: node.url, signer }],
  });
  return settler;
}

/**
 * The next receipt of the first transaction sent is answered from a node on another fork (its block's hash is not the
 * chain's), and the chain then holds no such transaction: once that answer has left, the transaction is gone from every
 * block (no receipt, none by hash), as a fork's block is when the node follows the chain again.
 */
function forkReceiptThenDropped(): void {
  let first: (typeof chain.sent)[number] | undefined;
  chain.hook = async (method) => {
    if (method !== "eth_getTransactionReceipt" || chain.sent[0] === undefined) return;
    first = chain.sent[0];
    chain.forked = new Set([first.hash]);
  };
  chain.answered = async (method) => {
    if (method !== "eth_getTransactionReceipt" || first === undefined) return;
    chain.hook = chain.answered = chain.forked = undefined;
    chain.evicted = new Set([first.hash]);
    chain.sent.splice(chain.sent.indexOf(first), 1);
    chain.spent.clear();
  };
}

describe("x402/exact/eip155/erc7710: a success on one receipt at the head, whose block the chain then drops", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const other = ofDelegator(payment, getAddress("0x90F79bf6EB2c4f870365E785982E1f101E93b906"));
  const lookups = () => chain.methods.filter((m) => m === "eth_getTransactionByHash").length;

  /**
   * The sale told success on a fork's receipt while the finalized block is below it, the chain then holding no such
   * transaction; and another buyer's redemption mined at the freed nonce, its block then final.
   */
  async function toldThenTaken(): Promise<{ s: Settler; gone: string; taker: string }> {
    const s = await start(payment);
    forkReceiptThenDropped();
    // The finalized block is below the redemption's from the start.
    chain.finalized = 900n;
    const first = await s.settle(payment);
    expect(chain.evicted?.size).toBe(1);
    const gone = [...chain.evicted!][0]!;
    expect(first).toMatchObject({ success: true, transaction: gone });
    // Not final: nothing on the finalized chain shows it.
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, gone]]);
    // Another buyer's redemption is signed at the freed nonce and mined; then its block is final.
    expect(await s.settle(other)).toMatchObject({ success: true });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    chain.finalized = undefined;
    return { s, gone, taker: chain.sent[0]!.hash };
  }

  it("reads the fate of the redemption it named on a repeat, retires it where another transaction of the key took its nonce on the finalized chain, and redeems the sale once by its own transaction, whose success names the one it supersedes", async () => {
    const { s, gone, taker } = await toldThenTaken();
    const before = lookups();
    const answers: Record<string, unknown>[] = [];
    for (let i = 0; i < 4 && answers.at(-1)?.["success"] !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push((await s.settle(payment)) as unknown as Record<string, unknown>);
    }
    // The module looked the named redemption up: it still held what it signed.
    expect(lookups(), "the module never looked the named redemption up").toBeGreaterThan(before);
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true, extra: { supersedes: gone } });
    // One execution of the sale, by a transaction of its own at the key's next nonce.
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    const again = chain.sent[1]!.hash;
    expect(again).not.toBe(taker);
    expect(answers.at(-1)).toMatchObject({ transaction: again });
    // Then final, naming it; nothing more is sent.
    vi.setSystemTime(Date.now() + 60_000);
    expect(await s.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: again });
    expect(chain.sent).toHaveLength(2);
  }, 60_000);

  it("does the same where further sales' settles pruned the key's records between the taker's finality and the repeat", async () => {
    const { s, gone } = await toldThenTaken();
    // Two more sales of the other buyer, each of whose settles prunes once more with the taker's block final.
    for (const h of ["0x" + "11".repeat(32), "0x" + "22".repeat(32)] as Hex[]) {
      const extensions = structuredClone(other.extensions) as { legalContext: { info: { value: string } } };
      extensions.legalContext.info.value = h;
      vi.setSystemTime(Date.now() + 60_000);
      expect(await s.settle({ ...other, extensions } as PaymentPayload)).toMatchObject({ success: true });
    }
    const sentBefore = chain.sent.length;
    const answers: Record<string, unknown>[] = [];
    for (let i = 0; i < 4 && answers.at(-1)?.["success"] !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push((await s.settle(payment)) as unknown as Record<string, unknown>);
    }
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true, extra: { supersedes: gone } });
    expect(chain.sent).toHaveLength(sentBefore + 1);
  }, 60_000);
});

describe("x402/exact/eip155/erc7710: what the module signed is kept until the finalized chain shows it", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  /** The payment of another sale through the same delegation: the echoed H is another. */
  const sale = (i: number): PaymentPayload => {
    const extensions = structuredClone(payment.extensions) as { legalContext: { info: { value: string } } };
    extensions.legalContext.info.value = `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`;
    return { ...payment, extensions } as PaymentPayload;
  };
  /** The hashes whose signed bytes, or whose nonce record, the module's state holds. */
  const kept = async (s: Settler, kind: "signed" | "nonce"): Promise<string[]> =>
    (await s.state()).filter((r) => r.key.startsWith(`${kind}:`)).map((r) => r.key.slice(kind.length + 1));

  it("keeps the signed bytes and the nonce record of each redemption mined above the finalized block, and none of a redemption the finalized chain shows: they do not grow with the sales", async () => {
    const s = await start(payment);
    chain.finalized = 1000n;
    const hashes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const a = await s.settle(sale(i));
      expect(a).toMatchObject({ success: true });
      hashes.push(a.transaction.toLowerCase());
    }
    // Each was answered success on its receipt at the head, and what was signed for each is still held.
    expect((await kept(s, "signed")).sort()).toEqual([...hashes].sort());
    expect((await kept(s, "nonce")).sort()).toEqual([...hashes].sort());
    // The finalized block passes them: later sales' settles remove them, and their own once those are finalized too.
    chain.finalized = undefined;
    for (let i = 3; i < 9; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    const last = chain.sent.at(-1)!.hash.toLowerCase();
    expect((await kept(s, "signed")).filter((h) => h !== last)).toEqual([]);
    expect((await kept(s, "nonce")).filter((h) => h !== last)).toEqual([]);
  }, 60_000);

  it("removes them for a redemption the finalized chain shows where the node failed its receipt once while the records were pruned", async () => {
    const s = await start(payment);
    chain.finalized = 1000n;
    const first = await s.settle(sale(0));
    expect(first).toMatchObject({ success: true });
    const h0 = first.transaction.toLowerCase();
    chain.finalized = undefined;
    let failed = 0;
    chain.hook = async (method, params) => {
      if (method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== h0) return;
      failed++;
      throw new Error("node busy");
    };
    expect(await s.settle(sale(1))).toMatchObject({ success: true });
    chain.hook = undefined;
    expect(failed, "the node was never asked for the receipt").toBeGreaterThan(0);
    for (let i = 2; i < 6; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    expect(await kept(s, "signed")).not.toContain(h0);
    expect(await kept(s, "nonce")).not.toContain(h0);
  }, 60_000);

  it("removes them by a later settle where one node read outlasted the time the pruning had", async () => {
    const s = await start(payment);
    chain.finalized = 1000n;
    const hashes: string[] = [];
    for (let i = 0; i < 4; i++) {
      const a = await s.settle(sale(i));
      expect(a).toMatchObject({ success: true });
      hashes.push(a.transaction.toLowerCase());
    }
    chain.finalized = undefined;
    let slowed = false;
    chain.hook = async (method, params) => {
      if (slowed || method !== "eth_getTransactionReceipt" || String(params[0]).toLowerCase() !== hashes[0]) return;
      slowed = true;
      await new Promise((r) => setTimeout(r, 5_500));
    };
    expect(await s.settle(sale(4))).toMatchObject({ success: true });
    chain.hook = undefined;
    expect(slowed, "no read was slowed").toBe(true);
    for (let i = 5; i < 8; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    for (const h of hashes) {
      expect(await kept(s, "signed")).not.toContain(h);
      expect(await kept(s, "nonce")).not.toContain(h);
    }
  }, 60_000);
});
