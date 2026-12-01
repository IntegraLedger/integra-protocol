// The `evm` module's `exact` and `upto` schemes on x402's classes of @x402/evm 2.31.0, through the settler's /settle over
// HTTP against the node stub (test/evm-node.ts): what a settle answers where the receipt that ends its wait is not the
// receipt of the transaction it sent, or names no transaction, and what a repeat then does. Each input is a signed
// payment of lcp's vectors, sent by x402's class through the gas key; each expected answer follows from what the stub's
// chain holds: the transaction that carried the payment's call, or none.
import type { PaymentPayload } from "@x402/core/types";
import { createServer, type Server } from "node:http";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, type FacilitatorEvmSigner } from "@x402/evm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NONCE_BITMAP_SELECTOR } from "@integraledger/lcp/evm";
import { chainOf, evmNode, type EvmChain, type Sent } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import { until, type Stub } from "./support.js";

const E3009 = lcpVector("x402-exact-eip155-eip3009");
const P2 = lcpVector("x402-exact-eip155-permit2");
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const FIXED = pointer<{ now: number; payer: Hex }>(E3009, "/fixed");
const PAYMENT_3009 = pointer<PaymentPayload>(E3009, "/buyer/rows/1/input/presented");
const PAYMENT_P2 = pointer<PaymentPayload>(P2, "/buyer/rows/1/input/presented");
const UPTO = pointer<PaymentPayload>(lcpVector("x402-upto-eip155-permit2"), "/buyer/rows/1/input/presented");
const TOKEN = PAYMENT_3009.accepted.asset;
/** Anvil's published development account 2; it signs only for the stub. */
const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;
let proxy: Server | undefined;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: FIXED.now * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  if (proxy !== undefined) {
    proxy.closeAllConnections();
    await new Promise<void>((r) => proxy!.close(() => r()));
  }
  settler = node = proxy = undefined;
}, 60_000);

/** What a test changes of an endpoint's answer to one call: the answer to give in the node's place, or undefined for the node's own. */
type Answering = (call: { method: string; params: unknown[] }) => Promise<{ result: unknown } | "never" | undefined> | { result: unknown } | "never" | undefined;

/** An endpoint in front of the node, as the module's `rpc`: each call answered by `answering`, else by the node. */
async function endpoint(answering: Answering): Promise<string> {
  proxy = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      void (async () => {
        const call = JSON.parse(body) as { id: number; method: string; params?: unknown[] };
        const own = await answering({ method: call.method, params: call.params ?? [] });
        if (own === "never") return;
        res.setHeader("content-type", "application/json");
        if (own !== undefined) return void res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: own.result }));
        const forwarded = await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body });
        res.end(await forwarded.text());
      })();
    });
  });
  await new Promise<void>((r) => proxy!.listen(0, "127.0.0.1", () => r()));
  return `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
}

/**
 * The settler with `exact` and `upto` on the stub, its gas key over the node and its receipt wait `waitMs` long. The
 * module's `rpc` is the node, or the endpoint `answering` makes in front of it. `sender` false: a key that does not
 * sign without sending. `bare`: the key's receipt is x402's own type, its status and logs and no transaction hash.
 */
async function keyed(waitMs: number, o: { answering?: Answering; sender?: boolean; bare?: boolean; onWait?: (method: string) => void; onWaited?: () => void } = {}): Promise<Settler> {
  chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, PERMIT2]);
  node = await evmNode(chain);
  const rpc = o.answering === undefined ? node.url : await endpoint(o.answering);
  const signer: FacilitatorEvmSigner = gasKey(node.url, ANVIL_2);
  if (o.sender === false) Object.assign(signer, { signTransaction: undefined, sendRawTransaction: undefined });
  // viem takes what this returns as the request to make: nothing is returned.
  const onFetchRequest = (_request: Request, init: RequestInit): void => {
    o.onWait?.((JSON.parse(String(init.body)) as { method: string }).method);
  };
  const onFetchResponse = (): void => {
    o.onWaited?.();
  };
  const client = createPublicClient({ transport: http(node.url, { retryCount: 0, onFetchRequest, onFetchResponse }), pollingInterval: 20 });
  Object.assign(signer, {
    waitForTransactionReceipt: async (a: { hash: Hex }) => {
      const r = await client.waitForTransactionReceipt({ ...a, timeout: waitMs });
      return o.bare === true ? { status: r.status, logs: r.logs } : r;
    },
  });
  settler = await settlerOf({ evm: [{ network: NETWORK, rpc, signer, schemes: ["exact", "upto"] }] });
  return settler;
}

/**
 * What the receipt wait's own client asks, in order, and how many of its calls are open: viem holds the transaction
 * once it has found it by its hash, then read a block for another at its nonce, and no call of it is open; it reads the
 * next block it sees the same way.
 */
function waitSeen(): { onWait: (method: string) => void; onWaited: () => void; holds: () => boolean } {
  const asked: string[] = [];
  let open = 0;
  return {
    onWait: (m) => {
      asked.push(m);
      open += 1;
    },
    onWaited: () => {
      open -= 1;
    },
    holds: () => {
      const found = asked.indexOf("eth_getTransactionByHash");
      return chain.sent.length === 1 && found >= 0 && asked.indexOf("eth_getBlockByNumber", found) > found && open === 0;
    },
  };
}

/**
 * The gas key's own account signs the call of `held` again at its nonce, its fees doubled (a wallet's "speed up", or a
 * signing service that raises a fee): the node takes it in the first one's place and mines it, in a block above the
 * one a wait last read. The replacement's hash.
 */
async function repriced(held: Sent): Promise<Hex> {
  chain.evicted = new Set([held.hash]);
  chain.sent.splice(chain.sent.indexOf(held), 1);
  chain.spent.clear();
  chain.withhold = false;
  chain.hook = async (method) => {
    if (method === "eth_sendRawTransaction") chain.deeper = 2n;
  };
  const account = privateKeyToAccount(ANVIL_2);
  const stubChain = defineChain({ id: 84532, name: "stub", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [node!.url] } } });
  const wallet = createWalletClient({ account, chain: stubChain, transport: http(node!.url, { retryCount: 0 }) });
  const replacement = await wallet.sendTransaction({
    to: held.to,
    data: held.input,
    nonce: Number(held.nonce),
    gas: held.gas,
    maxFeePerGas: held.maxFeePerGas * 2n,
    maxPriorityFeePerGas: (held.maxPriorityFeePerGas ?? 500_000_000n) * 2n,
  });
  chain.hook = undefined;
  expect(replacement).not.toBe(held.hash);
  expect(chain.sent.at(-1)!.input).toBe(held.input);
  return replacement;
}

/**
 * Permit2's `nonceBitmap` as a node answers it at a numbered block: nothing spent below `from()`, the block of the
 * transaction that spent the permit, and the node's own answer from it on. The stub answers one bitmap for every block,
 * and lcp's read of a Permit2 payment by its transaction asks for the bit at the transaction's block and at the block
 * before it.
 */
function bitmapFrom(from: () => bigint | undefined): Answering {
  return ({ method, params }) => {
    const call = params[0] as { data?: string; input?: string } | undefined;
    const block = params[1];
    const spentFrom = from();
    if (method !== "eth_call" || spentFrom === undefined || !(call?.data ?? call?.input ?? "").toLowerCase().startsWith(NONCE_BITMAP_SELECTOR)) return undefined;
    if (typeof block !== "string" || !block.startsWith("0x") || BigInt(block) >= spentFrom) return undefined;
    return { result: `0x${"00".repeat(32)}` };
  };
}

/** The block the node shows `transaction` mined in. */
async function blockOf(transaction: Hex): Promise<bigint> {
  const res = await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getTransactionReceipt", params: [transaction] }) });
  return BigInt(((await res.json()) as { result: { blockNumber: string } }).result.blockNumber);
}

/** The node drops `held` from its pool (no receipt, none by its hash, Permit2's bit unspent), and its nonce is free again. */
function dropped(held: Sent): void {
  chain.evicted = new Set([...(chain.evicted ?? []), held.hash]);
  chain.sent.splice(chain.sent.indexOf(held), 1);
  chain.spent.clear();
  chain.withhold = false;
  chain.deeper = 2n;
}

/** The keys the module's state holds, less the proof's own (the blocks and searches it keeps between proofs). */
async function kept(s: Settler): Promise<string[]> {
  return (await s.state()).map((r) => r.key).filter((k) => !k.startsWith("finalized-anchors:"));
}

const FORMS = [
  ["an exact Permit2 payment", PAYMENT_P2],
  ["an exact EIP-3009 payment", PAYMENT_3009],
  ["an upto Permit2 payment", UPTO],
] as const;

describe("x402/exact and x402/upto on EVM: the same call signed again at the nonce at a higher fee", () => {
  for (const [label, PAYMENT] of FORMS) {
    it(`answers ${label} success, naming the transaction that executed it, where that one replaced the transaction sent while its settle waited`, async () => {
      const seen = waitSeen();
      const s = await keyed(10_000, seen);
      chain.withhold = true;
      const pending = s.settle(PAYMENT);
      await until(seen.holds);
      const held = chain.sent[0]!;
      // The finalized mark trails the head: nothing here rests on a finalized read.
      chain.finalized = 1000n;
      const replacement = await repriced(held);
      const answer = await pending;
      // The replacement carried this payment's call: its receipt is this payment's, and it is the one named.
      expect(answer).toMatchObject({ success: true, transaction: replacement });
      // Live, naming it, while the finalized mark trails its block.
      expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, replacement]]);
      expect(chain.sent).toHaveLength(1);
      // Nothing is kept of the transaction it replaced.
      expect((await kept(s)).filter((k) => k.startsWith("sent-at:"))).toEqual([]);
      vi.setSystemTime(Date.now() + 6_000);
      expect(await s.settle(PAYMENT)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: replacement });
      // Once the finalized mark passes it, a repeat is answered as a final row's, naming it.
      chain.finalized = undefined;
      vi.setSystemTime(Date.now() + 6_000);
      const after = await s.settle(PAYMENT);
      expect(after).toMatchObject({ success: false, transaction: replacement });
      expect(["invalid_transaction_state", "settlement_pending"]).toContain(after.errorReason);
      expect(chain.sent).toHaveLength(1);
    });

    it(`answers ${label} success by the transaction that executed it once its block is finalized, and keeps nothing of the one it replaced, where it replaced the transaction sent after that one's settle had answered pending`, async () => {
      let spentFrom: bigint | undefined;
      const s = await keyed(400, { answering: bitmapFrom(() => spentFrom) });
      chain.withhold = true;
      const first = await s.settle(PAYMENT);
      const held = chain.sent[0]!;
      expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
      const replacement = await repriced(held);
      spentFrom = await blockOf(replacement);
      // The finalized mark trails the replacement's block: no finalized block shows the nonce taken, so nothing is
      // decided and nothing is sent.
      chain.finalized = 1000n;
      vi.setSystemTime(Date.now() + 6_000);
      const early = await s.settle(PAYMENT);
      expect(chain.sent).toHaveLength(1);
      expect(early).toMatchObject({ success: false, errorReason: "settlement_pending" });
      // Finalized: the record's read finds the payment in the replacement, and answers it.
      chain.finalized = undefined;
      vi.setSystemTime(Date.now() + 6_000);
      const late = await s.settle(PAYMENT);
      expect(late).toMatchObject({ success: true, transaction: replacement });
      expect(chain.sent).toHaveLength(1);
      expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, replacement]]);
      expect((await kept(s)).filter((k) => k.startsWith("sent-at:"))).toEqual([]);
      // Past the end of the signed window the row is as it was answered.
      vi.setSystemTime(Date.now() + 2 * 3600_000);
      expect(await s.settle(PAYMENT)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: replacement });
      expect(chain.sent).toHaveLength(1);
    });
  }

  it("sends a Permit2 payment once, and answers it pending, where the same call took its transaction's nonce in a finalized block while the node's state, behind that block, still shows the permit unspent", async () => {
    // The module's endpoint answers Permit2's state from a node behind the chain: no nonce spent, at any block.
    let behind = true;
    const s = await keyed(400, {
      answering: ({ method, params }) => {
        const call = params[0] as { data?: string; input?: string } | undefined;
        if (!behind || method !== "eth_call" || !(call?.data ?? call?.input ?? "").toLowerCase().startsWith(NONCE_BITMAP_SELECTOR)) return undefined;
        return { result: `0x${"00".repeat(32)}` };
      },
    });
    chain.withhold = true;
    const first = await s.settle(PAYMENT_P2);
    const held = chain.sent[0]!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    // The same call, signed again at the nonce, is mined and finalized: it executed this payment.
    const replacement = await repriced(held);
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_P2);
    // The finalized block shows another transaction at the nonce, and it makes this payment's call: the transaction
    // kept is not let go, and the authorization is not sent again beside the transaction that spent it.
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]!.hash).toBe(replacement);
    expect(repeat).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    expect((await s.rows()).map((r) => r.final)).toEqual([false]);
  });

  it("lets a Permit2 payment's transaction go and sends the payment once more where the same call, signed again at its nonce, reverted in a finalized block", async () => {
    const s = await keyed(400);
    chain.withhold = true;
    const first = await s.settle(PAYMENT_P2);
    const held = chain.sent[0]!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    // The same call at the nonce is mined and reverts (as one signed with too little gas does): nothing of the payment
    // executed, and the permit is unspent.
    const logsOf = chain.logsOf;
    chain.logsOf = () => undefined;
    const replacement = await repriced(held);
    chain.logsOf = logsOf;
    chain.spent.clear();
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_P2);
    // The finalized block shows another transaction at the nonce, whose receipt there states it reverted: the kept
    // transaction can never land and nothing executed its call, so the same authorization is sent again, once.
    expect(chain.sent).toHaveLength(2);
    expect(chain.sent[0]!.hash).toBe(replacement);
    expect(chain.sent[1]!.input).toBe(held.input);
    expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
    expect((await kept(s)).filter((k) => k.startsWith("sent-at:"))).toEqual([]);
  });

  it("answers a Permit2 payment pending, and sends nothing, while the module's node does not yet show the transaction whose receipt ended the wait, and success by it once its block is finalized", async () => {
    // The module's endpoint is a node behind the gas key's: it shows no transaction by a hash but the one first sent.
    let first: string | undefined;
    let hidden = 0;
    let behind = true;
    let spentFrom: bigint | undefined;
    const bitmap = bitmapFrom(() => spentFrom);
    const seen = waitSeen();
    const s = await keyed(10_000, {
      ...seen,
      answering: (call) => {
        const { method, params } = call;
        if (!behind || method !== "eth_getTransactionByHash" || String(params[0]).toLowerCase() === first) return bitmap(call);
        hidden += 1;
        return { result: null };
      },
    });
    chain.withhold = true;
    const pending = s.settle(PAYMENT_P2);
    await until(seen.holds);
    const held = chain.sent[0]!;
    first = held.hash.toLowerCase();
    chain.finalized = 1000n;
    const replacement = await repriced(held);
    spentFrom = await blockOf(replacement);
    const answer = await pending;
    // A lookup that finds nothing is no evidence that the receipt is this payment's: pending, naming what was sent.
    expect(hidden).toBeGreaterThan(0);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    expect(chain.sent).toHaveLength(1);
    // The node catches up, and the finalized mark passes the replacement's block.
    behind = false;
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_P2)).toMatchObject({ success: true, transaction: replacement });
    expect(chain.sent).toHaveLength(1);
  });
});

describe("x402/exact and x402/upto on EVM: a gas key whose receipt names no transaction", () => {
  it("answers a mined payment pending while the module's node does not yet show its receipt, and success once its block is finalized, sent once", async () => {
    // The module's endpoint is a node one block behind the gas key's: it shows no receipt yet.
    let behind = true;
    let hidden = 0;
    const s = await keyed(2_000, {
      bare: true,
      answering: ({ method }) => {
        if (!behind || method !== "eth_getTransactionReceipt") return undefined;
        hidden += 1;
        return { result: null };
      },
    });
    // The finalized mark trails the head, so that the record's read shows nothing final.
    chain.finalized = 1000n;
    const first = await s.settle(PAYMENT_3009);
    const sent = chain.sent[0]!.hash;
    expect(hidden).toBeGreaterThan(0);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    // The node catches up. The transaction's block is above the finalized mark, so the record's read shows nothing
    // final, and nothing is sent again.
    behind = false;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    expect(chain.sent).toHaveLength(1);
    // Finalized: the read answers it.
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: true, transaction: sent });
    expect(chain.sent).toHaveLength(1);
    expect((await kept(s)).filter((k) => k.startsWith("sent-at:"))).toEqual([]);
  });

  it("never answers a Permit2 payment success on such a receipt of another payment's transaction, which took the nonce of the one the node dropped, and settles it once a finalized block shows the nonce taken, sent once more", async () => {
    const seen = waitSeen();
    const s = await keyed(10_000, { bare: true, ...seen });
    chain.withhold = true;
    const pending = s.settle(PAYMENT_P2);
    await until(seen.holds);
    const held = chain.sent[0]!;
    dropped(held);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]!.nonce).toBe(held.nonce);
    // The receipt that ended the wait is the other payment's, and names nothing: the node shows no receipt of the
    // transaction waited for, so it is not taken as its own.
    expect(await pending).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    expect((await s.rows()).filter((r) => r.final && r.transaction === held.hash)).toEqual([]);
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_P2);
    expect(chain.sent).toHaveLength(2);
    expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
    expect(chain.sent[1]!.input).toBe(held.input);
  });
});

describe("x402/exact and x402/upto on EVM: a transaction no lookup by its hash ever showed", () => {
  for (const [label, PAYMENT, OTHER] of [
    ["an exact Permit2 payment", PAYMENT_P2, PAYMENT_3009],
    ["an exact EIP-3009 payment", PAYMENT_3009, PAYMENT_P2],
    ["an upto Permit2 payment", UPTO, PAYMENT_3009],
  ] as const) {
    it(`lets ${label} go and sends it once more, once a finalized block shows another transaction at its nonce, where the node never showed its transaction by its hash and dropped it`, async () => {
      const s = await keyed(400);
      // No lookup by hash finds the transaction, the gas key's own client's included: an endpoint whose answering
      // node never held it. It is known only as it was signed.
      chain.unfound = new Set();
      chain.hook = async (method, params) => {
        if (method === "eth_getTransactionByHash") chain.unfound!.add(String(params[0]).toLowerCase());
      };
      chain.withhold = true;
      const first = await s.settle(PAYMENT);
      const held = chain.sent[0]!;
      expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
      expect(chain.unfound.has(held.hash.toLowerCase())).toBe(true);
      // What is kept of it is its own account and nonce, from the signed transaction.
      expect((await s.state()).filter((r) => r.key === `sent-at:${held.hash}`).map((r) => [(r.value as { from: string }).from, (r.value as { nonce: string }).nonce])).toEqual([[held.from.toLowerCase(), String(held.nonce)]]);
      chain.hook = undefined;
      chain.unfound = undefined;
      // Dropped; another payment of the key takes its nonce and is mined.
      dropped(held);
      expect(await s.settle(OTHER)).toMatchObject({ success: true });
      expect(chain.sent).toHaveLength(1);
      expect(chain.sent[0]!.nonce).toBe(held.nonce);
      // The finalized mark trails that block: a node that answers from below it shows nothing, and nothing is sent.
      chain.finalized = 1000n;
      vi.setSystemTime(Date.now() + 6_000);
      expect(await s.settle(PAYMENT)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
      expect(chain.sent).toHaveLength(1);
      // Finalized: the block holds another transaction of the key at the nonce, so the held one is let go, and the
      // same authorization is sent again, once.
      chain.finalized = undefined;
      vi.setSystemTime(Date.now() + 6_000);
      const repeat = await s.settle(PAYMENT);
      expect(chain.sent).toHaveLength(2);
      expect(repeat).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
      expect(chain.sent[1]!.input).toBe(held.input);
      // Nothing is kept of the transaction let go.
      expect((await kept(s)).filter((k) => k.startsWith("sent-at:"))).toEqual([]);
      vi.setSystemTime(Date.now() + 6_000);
      // Nothing more is sent: final naming it where the read shows it on the finalized chain, else pending naming it (the
      // stub's Permit2 read never reads its search whole).
      const last = await s.settle(PAYMENT);
      expect(last).toMatchObject({ success: false, transaction: chain.sent[1]!.hash });
      expect(["invalid_transaction_state", "settlement_pending"]).toContain(last.errorReason);
      expect(chain.sent).toHaveLength(2);
    });
  }

  it("lets nothing go, and sends nothing, where the finalized block holds the kept transaction itself at its nonce and the node's state, behind it, still shows the permit unspent", async () => {
    const s = await keyed(400);
    chain.withhold = true;
    const first = await s.settle(PAYMENT_P2);
    const held = chain.sent[0]!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    // Mined and finalized. The node no longer finds it by its hash, and its state is of a block behind: Permit2's bit
    // reads unspent. The key's count at the finalized block has passed the nonce, and that block holds this transaction.
    chain.withhold = false;
    chain.forgets = new Set([held.hash]);
    chain.spent.clear();
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_P2);
    expect(chain.sent).toHaveLength(1);
    expect(repeat).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    expect(await kept(s)).toContain(`sent-at:${held.hash}`);
  });

  it("gives a call the key does not sign to the key's own writeContract, and answers its settle as that answers", async () => {
    chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, PERMIT2]);
    node = await evmNode(chain);
    // The key's signTransaction fails, as one whose preparation the node refuses: the class's send is the key's own.
    const failing: FacilitatorEvmSigner = gasKey(node!.url, ANVIL_2);
    let asked = 0;
    Object.assign(failing, {
      signTransaction: async () => {
        asked += 1;
        throw new Error("the key does not sign this");
      },
    });
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer: failing, schemes: ["exact"] }] });
    const answer = await settler.settle(PAYMENT_3009);
    expect(asked).toBe(1);
    expect(chain.sent).toHaveLength(1);
    expect(answer).toMatchObject({ success: true, transaction: chain.sent[0]!.hash });
  });
});

describe("x402/exact and x402/upto on EVM: how long the module's own node calls hold a settle", () => {
  it("answers pending within two seconds of another payment's receipt ending the wait, where the module's endpoint never answers a lookup by hash", async () => {
    const seen = waitSeen();
    const s = await keyed(20_000, {
      ...seen,
      answering: ({ method }) => (method === "eth_getTransactionByHash" ? "never" : undefined),
    });
    chain.withhold = true;
    const pending = s.settle(PAYMENT_P2);
    await until(seen.holds);
    const held = chain.sent[0]!;
    dropped(held);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: true });
    const mined = performance.now();
    const answer = await pending;
    const took = performance.now() - mined;
    console.log(`answered ${Math.round(took)} ms after the other payment's transaction was mined`);
    expect(answer).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    // One lookup, held two seconds at most, then the core's own read: under the 5 s one node call may take.
    expect(took).toBeLessThan(4_500);
  });

  it("holds a repeat of a pending settlement two seconds at most for the proof, where the node does not answer a count at a block named by its hash, and lets the transaction go on a repeat once it does", async () => {
    // The module's endpoint never answers a transaction count at a block named by its hash, which only the proof asks.
    let silent = true;
    const s = await keyed(400, {
      answering: ({ method, params }) => (silent && method === "eth_getTransactionCount" && typeof params[1] === "object" && params[1] !== null ? "never" : undefined),
    });
    chain.withhold = true;
    const first = await s.settle(PAYMENT_3009);
    const held = chain.sent[0]!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    // Dropped; another payment of the key takes its nonce, is mined and finalized.
    dropped(held);
    expect(await s.settle(PAYMENT_P2)).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(1);
    vi.setSystemTime(Date.now() + 6_000);
    const t0 = performance.now();
    const repeat = await s.settle(PAYMENT_3009);
    const took = performance.now() - t0;
    console.log(`the repeat whose proof the node does not answer took ${Math.round(took)} ms`);
    // No proof, so nothing is let go and nothing sent: the class waits for the transaction it keeps (0.4 s here).
    expect(repeat).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: held.hash });
    expect(chain.sent).toHaveLength(1);
    // Two seconds for the proof, the wait after it and the core's reads: under the 5 s a node call may take.
    expect(took).toBeLessThan(4_500);
    // The node answers, and the proof left unanswered has ended at its own bound (5 s): the finalized block shows the
    // other payment's transaction at the nonce.
    silent = false;
    await new Promise((r) => setTimeout(r, 3_200));
    vi.setSystemTime(Date.now() + 6_000);
    const again = await s.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(2);
    expect(again).toMatchObject({ success: true, transaction: chain.sent[1]!.hash });
  });

  it("makes no call on the module's endpoint between a payment's send and the answer of its mined settle but the read of the head, which holds nothing", async () => {
    const calls: string[] = [];
    const s = await keyed(2_000, {
      answering: ({ method }) => {
        calls.push(method);
        return method === "eth_blockNumber" ? "never" : undefined;
      },
    });
    const t0 = performance.now();
    const answer = await s.settle(PAYMENT_3009);
    const took = performance.now() - t0;
    expect(answer).toMatchObject({ success: true, transaction: chain.sent[0]!.hash });
    // The head's read is never answered, and the settle does not wait for it.
    expect(took).toBeLessThan(4_000);
    // No lookup by hash; the receipt is looked up only by the read made once the class answered, which may make the row
    // final where the finalized chain already shows it (bounded, the answer waiting at most a second for it).
    expect(calls.filter((m) => m === "eth_getTransactionByHash")).toEqual([]);
    expect(calls.filter((m) => m === "eth_blockNumber")).toHaveLength(1);
  });
});
