// The `erc7710` module's success on one receipt at the head, whose block the chain then drops: the module keeps what it
// signed until the finalized chain shows that redemption, so that a repeat reads its fate, retires it where another
// transaction of the gas key took its nonce, and redeems the sale by a transaction of its own, whose success names the
// one it supersedes. Through the settler's /settle over HTTP, on the stub node of evm-node.ts, which runs no EVM.
import { decodePermissionContext } from "@integraledger/lcp/evm";
import type { PaymentPayload } from "@x402/core/types";
import { createPublicClient, decodeFunctionData, getAddress, http, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { agreedPayment, gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const ANVIL_3 = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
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
/** The nonce the gas key signs its next transaction at, once: a signer answered by a node behind. */
let forceNonce: number | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/**
 * The settler with `erc7710`, its key's receipt wait polling the stub every 20 ms; `log`, where given, receives each
 * entry of its operator log.
 */
async function start(payment: PaymentPayload, earlier?: Hex, log?: (entry: { event: string; [field: string]: unknown }) => void): Promise<Settler> {
  const manager = (payment.payload as { delegationManager: string }).delegationManager;
  chain = chainOf(NOW, [payment.accepted.asset, manager]);
  chain.logsOf = redemptionLogs;
  // A node takes one key's transactions at the next nonce only.
  chain.nonces = true;
  node = await evmNode(chain);
  const signer = gasKey(node.url, ANVIL_2);
  const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
  Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: 10_000 }) });
  {
    const own = signer.signTransaction.bind(signer);
    Object.assign(signer, {
      signTransaction: (r: { nonce?: number }) => {
        if (forceNonce === undefined) return own(r as never);
        const n = forceNonce;
        forceNonce = undefined;
        return own({ ...r, nonce: n, maxFeePerGas: 7_000_000_000n + BigInt(n), maxPriorityFeePerGas: 1_000_000_000n } as never);
      },
    });
  }
  if (earlier !== undefined) {
    // The first transaction is signed by the key the settler signed with before; every later one by its own.
    const before = gasKey(node.url, earlier);
    const own = signer.signTransaction.bind(signer);
    let signs = 0;
    Object.assign(signer, { signTransaction: (r: never) => (signs++ === 0 ? before.signTransaction(r) : own(r)) });
  }
  settler = await settlerOf(
    {
      evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer }],
    },
    log === undefined ? {} : { operatorLog: log },
  );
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
  const payment = agreedPayment(UNSALTED);
  const other = ofDelegator(payment, getAddress("0x90F79bf6EB2c4f870365E785982E1f101E93b906"));
  const lookups = () => chain.methods.filter((m) => m === "eth_getTransactionByHash").length;

  /**
   * The sale's redemption, its receipt a fork's while the finalized block is below it, the chain then holding no such
   * transaction: lcp's read does not place it (`absence-unproven`), so no success is given at coverage `none`, and the
   * answer is pending naming it. Then another buyer's redemption mined at the freed nonce, its block then final.
   */
  async function toldThenTaken(): Promise<{ s: Settler; gone: string; taker: string }> {
    const s = await start(payment);
    forkReceiptThenDropped();
    // The finalized block is below the redemption's from the start.
    chain.finalized = 900n;
    const first = await s.settle(payment);
    expect(chain.evicted?.size).toBe(1);
    const gone = [...chain.evicted!][0]!;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: gone, network: payment.accepted.network });
    // Not final: nothing on the finalized chain shows it.
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, gone]]);
    // Another buyer's redemption is signed at the freed nonce and mined; then its block is final.
    expect(await s.settle(other)).toMatchObject({ success: true });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    chain.finalized = undefined;
    return { s, gone, taker: chain.sent[0]!.hash };
  }

  it("reads the fate of the redemption it named on a repeat, retires it where another transaction of the key took its nonce on the finalized chain, and redeems the sale once by its own transaction, whose success, the first given, supersedes nothing", async () => {
    const { s, gone, taker } = await toldThenTaken();
    const before = lookups();
    const answers: Record<string, unknown>[] = [];
    for (let i = 0; i < 4 && answers.at(-1)?.["success"] !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push((await s.settle(payment)) as unknown as Record<string, unknown>);
    }
    // The module looked the named redemption up: it still held what it signed.
    expect(lookups(), "the module never looked the named redemption up").toBeGreaterThan(before);
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true });
    expect(answers.at(-1)).not.toHaveProperty("extra");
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
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true });
    expect(answers.at(-1)).not.toHaveProperty("extra");
    expect(chain.sent).toHaveLength(sentBefore + 1);
    expect(gone).not.toBe(answers.at(-1)!["transaction"]);
  }, 60_000);
});

// A success given on one receipt at the head, whose redemption a reorganisation then mines again, reverted: the success
// stood on a redemption the finalized chain does not hold as a payment, every repeat answering settlement_pending and
// nothing withdrawing it. Once the finalized chain shows the redemption reverted, the module retires it (it took its
// nonce and moved nothing), the core withdraws the success given on it, and the next repeat redeems the sale by a
// transaction of its own, whose success names the one it supersedes, as for a redemption the chain dropped.
describe("x402/exact/eip155/erc7710: a success on one receipt at the head, whose redemption a reorganisation then reverts", () => {
  const payment = agreedPayment(UNSALTED);

  it("withdraws the success once the finalized chain shows the redemption reverted, and redeems the sale once by its own transaction, whose success names the one it supersedes", async () => {
    const entries: { event: string; [field: string]: unknown }[] = [];
    const s = await start(payment, undefined, (e) => void entries.push(e));
    // The redemption's block is above the finalized one: the success is given on its receipt at the head.
    chain.finalized = 900n;
    const first = await s.settle(payment);
    expect(first).toMatchObject({ success: true });
    const told = first.transaction.toLowerCase();
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, told]]);
    // The reorganisation: the chain holds the same redemption again, reverted, no log of it standing; then its block is
    // finalized.
    let reverted = 0;
    chain.hook = async (method, params) => {
      const it = method === "eth_getTransactionReceipt" && String(params[0]).toLowerCase() === told;
      if (it) reverted++;
      chain.receiptMore = it ? ({ status: "0x0", logs: [] } as unknown as Record<string, Hex>) : undefined;
    };
    chain.finalized = undefined;
    const answers: Record<string, unknown>[] = [];
    for (let i = 0; i < 4 && answers.at(-1)?.["success"] !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push((await s.settle(payment)) as unknown as Record<string, unknown>);
    }
    chain.hook = undefined;
    chain.receiptMore = undefined;
    expect(reverted, "the redemption's reverted receipt was never read").toBeGreaterThan(0);
    expect(entries.filter((e) => e.event === "success-withdrawn").map((e) => [e["transaction"], e["shown"]])).toEqual([[told, "gone"]]);
    expect(answers.at(-1), JSON.stringify(answers)).toMatchObject({ success: true, extra: { supersedes: told } });
    expect(chain.sent).toHaveLength(2);
    expect(answers.at(-1)).toMatchObject({ transaction: chain.sent[1]!.hash });
  }, 60_000);
});

describe("x402/exact/eip155/erc7710: what the module signed is kept until the finalized chain shows it", () => {
  const payment = agreedPayment(UNSALTED);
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
    const asked = performance.now();
    expect(await s.settle(sale(4))).toMatchObject({ success: true });
    // The sale's answer did not wait for the slow read.
    expect(performance.now() - asked).toBeLessThan(3_000);
    expect(slowed, "no read was slowed").toBe(true);
    // The removal that met it goes on past the answer, and ends when its time does.
    await new Promise((r) => setTimeout(r, 6_000));
    chain.hook = undefined;
    for (let i = 5; i < 8; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    for (const h of hashes) {
      expect(await kept(s, "signed")).not.toContain(h);
      expect(await kept(s, "nonce")).not.toContain(h);
    }
  }, 60_000);

  it("removes those of a redemption a key the settler no longer signs with signed", async () => {
    const s = await start(payment, ANVIL_3);
    // The stub counts one key's nonces only: with two keys, each at its own, it is left to take any.
    chain.nonces = undefined;
    chain.finalized = 1000n;
    const first = await s.settle(sale(0));
    expect(first).toMatchObject({ success: true });
    const h0 = first.transaction.toLowerCase();
    const before = chain.sent[0]!.from;
    expect(before).not.toBe(gasKey(node!.url, ANVIL_2).getAddresses()[0]!.toLowerCase());
    const of = async (key: string) => (await s.state()).find((r) => r.key === key)?.value;
    expect(await of(`keys:${NETWORK}`)).toContain(before);
    chain.finalized = undefined;
    for (let i = 1; i < 5; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    expect(await kept(s, "signed")).not.toContain(h0);
    expect(await kept(s, "nonce")).not.toContain(h0);
    expect((await s.state()).map((r) => r.key)).not.toContain(`sale:${h0}`);
    expect(await of(`owned:${NETWORK}:${before}`)).toMatchObject({ signed: [] });
  }, 60_000);

  /** The owner records listed for the gas key: each one's nonce, hash and, where its fate was read and not shown, how often. */
  const listed = async (s: Settler): Promise<string[][]> =>
    ((await s.state()).find((r) => r.key.startsWith("owned:"))?.value as { signed: string[][] }).signed;
  /** The node refuses a count at a block named by its number, as an endpoint that serves state by hash only does. */
  const noCountByNumber = async (method: string, params: unknown[]): Promise<void> => {
    if (method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x")) throw new Error("state by number refused");
  };

  it("keeps a record below the floor whose fate the node cannot show for a bounded number of reads, then lets its owner record go", async () => {
    const s = await start(payment);
    for (let i = 0; i < 3; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    // The removals of these settles have ended.
    await new Promise((r) => setTimeout(r, 400));
    chain.hook = noCountByNumber;
    // A redemption signed at a nonce the finalized chain has passed: listed, nothing sent, and no proof can be read.
    forceNonce = 1;
    expect(await s.settle(sale(10))).toMatchObject({ success: false });
    for (let i = 3; i < 6; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    await vi.waitFor(async () => expect((await listed(s)).find(([n]) => n === "1")?.[2]).toBe("3"), { timeout: 5_000 });
    for (let i = 6; i < 12; i++) {
      expect(await s.settle(sale(i))).toMatchObject({ success: true });
      // Each settle's removal counts one read before the next begins.
      await new Promise((r) => setTimeout(r, 150));
    }
    await vi.waitFor(async () => expect((await listed(s)).some(([n]) => n === "1")).toBe(false), { timeout: 5_000 });
  }, 60_000);

  it("removes those of the redemptions that landed where the node serves no count at a block and records below the floor are left unread", async () => {
    const s = await start(payment);
    for (let i = 0; i < 3; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    // The removals of these settles have ended.
    await new Promise((r) => setTimeout(r, 400));
    chain.hook = noCountByNumber;
    for (let j = 0; j < 2; j++) {
      forceNonce = j;
      expect(await s.settle(sale(30 + j))).toMatchObject({ success: false });
    }
    // The node now serves no count at any block named by its hash or its number.
    chain.hook = async (method, params) => {
      if (method === "eth_getTransactionCount" && (typeof params[1] !== "string" || params[1].startsWith("0x"))) throw new Error("missing trie node");
    };
    const newer: string[] = [];
    for (let i = 3; i < 5; i++) {
      const a = await s.settle(sale(i));
      expect(a).toMatchObject({ success: true });
      newer.push(a.transaction.toLowerCase());
    }
    await vi.waitFor(async () => expect(await kept(s, "signed")).not.toContain(newer[0]), { timeout: 5_000 });
  }, 60_000);

  it("counts a read of such a record that took all the time the removal had", async () => {
    const s = await start(payment);
    for (let i = 0; i < 3; i++) expect(await s.settle(sale(i))).toMatchObject({ success: true });
    // The removals of these settles have ended.
    await new Promise((r) => setTimeout(r, 400));
    // The node answers a count at a block named by its number only after the removal's time.
    chain.hook = async (method, params) => {
      if (method === "eth_getTransactionCount" && typeof params[1] === "string" && params[1].startsWith("0x")) await new Promise((r) => setTimeout(r, 6_000));
    };
    forceNonce = 1;
    expect(await s.settle(sale(10))).toMatchObject({ success: false });
    expect(await s.settle(sale(3))).toMatchObject({ success: true });
    await vi.waitFor(async () => expect((await listed(s)).find(([n]) => n === "1")?.[2]).toBe("1"), { timeout: 10_000, interval: 250 });
    chain.hook = undefined;
  }, 60_000);
});

// At coverage `none` a success is given only where lcp's read places the redemption after the agreement its option
// states, with finality alone left: one whose option states no agreement is never placed (`agreement-unshown`), so its
// settle and every repeat are answered settlement_pending naming the redemption, and the row stays open.
describe("x402/exact/eip155/erc7710: a sale whose option states no agreement", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");

  it("gives no success for the redemption it sent: it and every repeat are pending naming it, the row open, and nothing is sent again", async () => {
    expect(payment.accepted.extra?.["legalContextAgreement"]).toBeUndefined();
    const s = await start(payment);
    const first = await s.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(1);
    expect(first.transaction.toLowerCase()).toBe(chain.sent[0]!.hash.toLowerCase());
    vi.setSystemTime(Date.now() + 60_000);
    expect(await s.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: first.transaction });
    expect((await s.rows()).map((r) => r.final)).toEqual([false]);
    expect(chain.sent).toHaveLength(1);
  }, 60_000);

  it("twin: the same sale whose option states its agreement is answered success at once", async () => {
    const agreed = agreedPayment(UNSALTED);
    const s = await start(agreed);
    expect(await s.settle(agreed)).toMatchObject({ success: true });
  }, 60_000);
});
