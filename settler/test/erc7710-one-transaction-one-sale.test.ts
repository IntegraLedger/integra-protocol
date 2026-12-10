// The `erc7710` module through the settler's /settle over HTTP, against the node stub behind an endpoint that can answer
// one call from a node behind the others (an endpoint that spreads calls over several nodes): the key's `pending`
// transaction count as it was one block earlier, or a lookup by hash as a node that does not hold the transaction's
// block yet answers it. Each test states what the settler must never do, and fails where it does.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { decodePermissionContext } from "@integraledger/lcp/evm";
import type { PaymentPayload } from "@x402/core/types";
import { decodeFunctionData, getAddress, keccak256, parseTransaction, toHex, type Hex } from "viem";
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

/** What the endpoint answers in the node's place, where set. */
interface Behind {
  /** The key's `pending` transaction count, as a node one block behind answers it. */
  pending?: Hex | undefined;
  /** The key's transaction count at `latest`, as a node behind answers it. */
  latest?: Hex | undefined;
  /** The transactions, by hash, a node behind does not hold: none by hash, and no receipt. */
  unshown?: Set<string> | undefined;
  /** The mined transactions, by hash, a node behind still holds unmined in its pool: no block, and no receipt. */
  unmined?: Set<string> | undefined;
  /**
   * Whether the endpoint's node keeps the state of its latest block only: a count or a call at any other block named by
   * its hash is refused as such a node refuses it. Blocks, receipts, logs and the latest state are served.
   */
  stateAtLatestOnly?: boolean | undefined;
  /** Whether every receipt is answered as a node on another fork answers it: in a block of that number the chain does not hold. */
  forkedReceipts?: boolean | undefined;
  /** How long the endpoint takes to answer each receipt lookup, in ms, as a loaded endpoint does. */
  slowReceiptsMs?: number | undefined;
}

/** An endpoint in front of the node at `url`: every call goes to the node, but those `behind` answers. */
async function endpoint(url: string, behind: Behind): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const b = JSON.parse(body) as { id: number; method: string; params?: unknown[] };
      res.setHeader("content-type", "application/json");
      const handle = () => {
      if (behind.pending !== undefined && b.method === "eth_getTransactionCount" && b.params?.[1] === "pending") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: behind.pending }));
        return;
      }
      if (behind.latest !== undefined && b.method === "eth_getTransactionCount" && b.params?.[1] === "latest") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: behind.latest }));
        return;
      }
      const at = b.params?.[1] as { blockHash?: string } | undefined;
      if (behind.stateAtLatestOnly === true && (b.method === "eth_getTransactionCount" || b.method === "eth_call") && typeof at === "object" && at !== null && typeof at.blockHash === "string") {
        const blockHash = at.blockHash.toLowerCase();
        fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBlockByNumber", params: ["latest", false] }) })
          .then(async (r) => {
            const latest = ((await r.json()) as { result: { hash: string } }).result.hash.toLowerCase();
            if (latest !== blockHash) return res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, error: { code: -32000, message: "missing trie node 0f4c2a (path ) state is not available" } }));
            const own = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body });
            res.end(await own.text());
          })
          .catch(() => {
            res.statusCode = 502;
            res.end("bad gateway");
          });
        return;
      }
      if (behind.forkedReceipts === true && b.method === "eth_getTransactionReceipt") {
        fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body })
          .then(async (r) => {
            const a = (await r.json()) as { result: Record<string, unknown> | null };
            if (a.result !== null) a.result = { ...a.result, blockHash: keccak256(toHex(`another fork ${String(a.result["blockHash"])}`)) };
            res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: a.result }));
          })
          .catch(() => {
            res.statusCode = 502;
            res.end("bad gateway");
          });
        return;
      }
      const byHash = b.method === "eth_getTransactionByHash" || b.method === "eth_getTransactionReceipt" ? String(b.params?.[0]).toLowerCase() : undefined;
      if (byHash !== undefined && (behind.unshown?.has(byHash) === true || (behind.unmined?.has(byHash) === true && b.method === "eth_getTransactionReceipt"))) {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: null }));
        return;
      }
      fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body })
        .then(async (r) => {
          const text = await r.text();
          if (byHash === undefined || behind.unmined?.has(byHash) !== true) return res.end(text);
          const answered = JSON.parse(text) as { result: Record<string, unknown> | null };
          res.end(JSON.stringify({ ...answered, result: answered.result === null ? null : { ...answered.result, blockNumber: null, blockHash: null, transactionIndex: null } }));
        })
        .catch(() => {
          res.statusCode = 502;
          res.end("bad gateway");
        });
      };
      if (behind.slowReceiptsMs !== undefined && b.method === "eth_getTransactionReceipt") setTimeout(handle, behind.slowReceiptsMs);
      else handle();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** The payment of another sale through the same delegation: the echoed H is another. */
function anotherSale(payment: PaymentPayload, h: Hex): PaymentPayload {
  const extensions = structuredClone(payment.extensions) as { legalContext: { info: { value: string } } };
  extensions.legalContext.info.value = h;
  return { ...payment, extensions } as PaymentPayload;
}

let node: Stub | undefined;
let front: { url: string; close(): Promise<void> } | undefined;
let settler: Settler | undefined;
let chain: EvmChain;
let behind: Behind;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await front?.close();
  await node?.close();
  settler = node = front = undefined;
}, 60_000);

async function start(payment: PaymentPayload): Promise<Settler> {
  const manager = (payment.payload as { delegationManager: string }).delegationManager;
  chain = chainOf(NOW, [payment.accepted.asset, manager]);
  chain.logsOf = redemptionLogs;
  // A node takes one key's transactions at the next nonce only.
  chain.nonces = true;
  node = await evmNode(chain);
  behind = {};
  front = await endpoint(node.url, behind);
  const signer = gasKey(front.url, ANVIL_2);
  settler = await settlerOf({
    evm: [{ network: NETWORK, rpc: front.url, signer, schemes: ["exact"] }],
    erc7710: [{ network: NETWORK, rpc: front.url, signer }],
  });
  return settler;
}

describe("x402/exact/eip155/erc7710: one transaction is one sale's payment, after its receipt as before it", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const nothingSent = { success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator };
  const sends = () => chain.methods.filter((m) => m === "eth_sendRawTransaction").length;
  const owners = async (s: Settler) => (await s.state()).filter((r) => r.module === "erc7710" && r.key.startsWith("sale:")).map((r) => r.key.slice(5));
  const owned = async (s: Settler) => (await s.state()).find((r) => r.module === "erc7710" && r.key.startsWith("owned:"))?.value as { floor: string; signed: [string, string][] } | undefined;
  // A settle waits for the removal it starts only a moment (PRUNE_WAIT_MS), and the removal goes on after its answer,
  // reading the node for each record. So what a removal leaves is read again on the real clock until `check` passes, or
  // 30 s pass. vi.waitFor is not used, because it advances the faked Date, which the settler's holds read.
  const afterRemoval = async (check: () => Promise<void>): Promise<void> => {
    const end = performance.now() + 30_000;
    for (;;) {
      try {
        return await check();
      } catch (e) {
        if (performance.now() >= end) throw e;
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  };

  it("never answers a second sale success naming the redemption that paid the first, where the endpoint answers the key's pending count from a node one block behind once the first is mined: nothing is sent for it, and its repeat is redeemed by its own transaction", async () => {
    const settler = await start(payment);
    // The finalized block stays below the first redemption's: its owner record is what stands in the way.
    chain.finalized = 1000n;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: true, transaction: chain.sent[0]!.hash, network: NETWORK, payer: delegator });
    expect(await owners(settler)).toEqual([first.transaction]);

    // The level signs no H: two sales of one price are one call. A node one block behind still counts none of the key's
    // transactions, so the redemption signed for the second sale is the first sale's, byte for byte.
    behind.pending = "0x0";
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const two = await settler.settle(second);

    // One redemption reached the chain, and it moved one price. The bytes are the first sale's: not sent again, not even
    // to be refused by the node, and named in no other row.
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect(sends()).toBe(1);
    expect(two, JSON.stringify(two)).toEqual(nothingSent);
    // The first sale's row names its redemption (live until a read shows it final: a success at the head); the second's
    // names nothing.
    expect((await settler.rows()).map((r) => r.transaction).sort()).toEqual([first.transaction, null].sort());
    // While the node behind answers, every repeat is answered the same, and nothing is sent.
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(second)).toEqual(nothingSent);
    expect(sends()).toBe(1);

    // Once its signing is answered by the node itself, the second sale is redeemed by its own transaction.
    behind.pending = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(own.transaction).not.toBe(first.transaction);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    // Each row names its own sale's redemption (each live until a read shows it on the finalized chain).
    expect((await settler.rows()).map((r) => r.transaction).sort()).toEqual([first.transaction, own.transaction].sort());
  });

  it("never answers a later sale success naming a redemption far below the finalized block, where the endpoint answers the key's pending count from a node that many blocks behind: its owner record is gone, and nothing signed below the floor is sent", async () => {
    const settler = await start(payment);
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    const next = await settler.settle(anotherSale(payment, `0x${"cd".repeat(32)}`));
    expect(next).toMatchObject({ success: true });
    // The finalized block has passed both nonces: their owner records are removed, and the floor stands above them.
    await afterRemoval(async () => {
      expect(await owners(settler)).toEqual([]);
      expect(await owned(settler)).toEqual({ floor: "2", signed: [] });
    });

    behind.pending = "0x0";
    const third = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const three = await settler.settle(third);
    expect(three, JSON.stringify(three)).toEqual(nothingSent);
    expect(sends()).toBe(2);
    expect(await owners(settler)).toEqual([]);
    expect((await settler.rows()).filter((r) => r.transaction === first.transaction)).toHaveLength(1);

    behind.pending = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(third);
    expect(own).toEqual({ success: true, transaction: chain.sent[2]!.hash, network: NETWORK, payer: delegator });
    expect(new Set([first.transaction, next.transaction, own.transaction]).size).toBe(3);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n, 2n]);
  });

  it("keeps one owner record for each redemption signed at a nonce the finalized block has not passed, and none below it: the records do not grow with the sales", async () => {
    const settler = await start(payment);
    chain.finalized = 1000n;
    const hashes: string[] = [];
    for (let i = 0; i < 3; i++) hashes.push((await settler.settle(anotherSale(payment, `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`))).transaction);
    expect(new Set(hashes).size).toBe(3);
    expect((await owners(settler)).sort()).toEqual([...hashes].sort());
    expect(await owned(settler)).toEqual({ floor: "0", signed: hashes.map((h, i) => [String(i), h]) });
    // The finalized block passes them: the next sale's settle removes all three, and its own once it is finalized too.
    chain.finalized = undefined;
    for (let i = 3; i < 9; i++) expect(await settler.settle(anotherSale(payment, `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`))).toMatchObject({ success: true });
    await afterRemoval(async () => {
      expect(await owners(settler)).toEqual([]);
      expect(await owned(settler)).toEqual({ floor: "9", signed: [] });
    });
    // Each row names its sale's redemption, final once a read shows it on the finalized chain.
    expect((await settler.rows()).filter((r) => r.transaction !== null)).toHaveLength(9);
  });

  for (const kind of ["serves state at the finalized block (control)", "serves state only at its latest block"] as const) {
    it(`keeps no owner record of a redemption below the finalized block, however many sales, on an endpoint that ${kind}: the records do not grow with the sales`, async () => {
      const settler = await start(payment);
      behind.stateAtLatestOnly = kind === "serves state only at its latest block";
      const hashes: string[] = [];
      for (let i = 0; i < 9; i++) {
        // Two hundred empty blocks are mined before each sale, and the finalized mark trails the head by a hundred: each
        // redemption lies below the finalized block once the next sale is settled.
        chain.deeper = 200n * BigInt(i + 1);
        chain.finalized = 1000n + BigInt(chain.sent.length) + chain.deeper - 100n;
        const s = await settler.settle(anotherSale(payment, `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`));
        expect(s, JSON.stringify(s)).toMatchObject({ success: true });
        hashes.push(s.transaction);
      }
      expect(new Set(hashes).size).toBe(9);
      // Every redemption but the last lies at or below the finalized block when the last is sent: at most the last one's
      // owner record stands.
      await afterRemoval(async () => {
        const left = (await owned(settler))?.signed ?? [];
        expect(left.length, JSON.stringify(await owned(settler))).toBeLessThanOrEqual(1);
        expect((await owners(settler)).length).toBeLessThanOrEqual(1);
      });
    });
  }

  it("keeps the owner records bounded on an endpoint that serves state only at its latest block and answers each receipt slowly, while many redemptions lie above the finalized block: the floor still rises past those below it", async () => {
    const settler = await start(payment);
    behind.stateAtLatestOnly = true;
    let before = 0n;
    for (let i = 0; i < 30; i++) {
      if (i === 26) before = BigInt((await owned(settler))?.floor ?? "0");
      // Ten blocks before each sale; the finalized mark trails the head by 250, so some 25 redemptions lie above it.
      chain.deeper = 10n * BigInt(i + 1);
      chain.finalized = 1000n + BigInt(chain.sent.length) + chain.deeper - 250n;
      behind.slowReceiptsMs = i < 26 ? undefined : 400;
      const s = await settler.settle(anotherSale(payment, `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`));
      // A slow receipt may leave the settle's own wait for its receipt pending; the sale was sent either way.
      if (behind.slowReceiptsMs === undefined) expect(s, JSON.stringify(s)).toMatchObject({ success: true });
      else expect(s.transaction, JSON.stringify(s)).toMatch(/^0x[0-9a-f]{64}$/);
    }
    behind.slowReceiptsMs = undefined;
    // The last four sales were settled with every receipt answered slowly: the floor still rose past the redemptions the
    // finalized block passed meanwhile, and their records went. A removal raises the floor first and removes the records
    // under it after, so the records are read once the last one has run.
    expect(before).toBeGreaterThan(0n);
    await afterRemoval(async () => {
      const kept = await owned(settler);
      expect(BigInt(kept?.floor ?? "0") - before, JSON.stringify({ before: before.toString(), kept })).toBeGreaterThanOrEqual(3n);
      expect(kept?.signed.every(([n]) => BigInt(n) >= BigInt(kept.floor)), JSON.stringify(kept)).toBe(true);
    });
  }, 300_000);

  it("removes no owner record on an endpoint that serves state only at its latest block and answers each redemption's receipt in a block of another fork: the floor rises only on a receipt the finalized chain shows", async () => {
    const settler = await start(payment);
    behind.stateAtLatestOnly = true;
    behind.forkedReceipts = true;
    for (let i = 0; i < 4; i++) {
      chain.deeper = 200n * BigInt(i + 1);
      chain.finalized = 1000n + BigInt(chain.sent.length) + chain.deeper - 100n;
      await settler.settle(anotherSale(payment, `0x${(i + 1).toString(16).padStart(2, "0").repeat(32)}`));
    }
    const kept = await owned(settler);
    expect(kept?.floor, JSON.stringify(kept)).toBe("0");
    expect(kept?.signed.length, JSON.stringify(kept)).toBeGreaterThanOrEqual(4);
  });

  it("removes no owner record on the count a node behind answers at the finalized block: the floor rises only by a count read at a finalized block's hash, and never falls", async () => {
    const settler = await start(payment);
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    await afterRemoval(async () => expect(await owned(settler)).toEqual({ floor: "1", signed: [] }));
    // The node that answers the finalized block is far behind: its finalized block holds none of the key's transactions.
    chain.finalized = 900n;
    const next = await settler.settle(anotherSale(payment, `0x${"cd".repeat(32)}`));
    expect(next).toMatchObject({ success: true });
    expect(await owned(settler)).toEqual({ floor: "1", signed: [["1", next.transaction]] });
    expect(await owners(settler)).toEqual([next.transaction]);
  });

  it("never answers a second sale success where its redemption, signed at the first sale's nonce from a node behind under fees that have moved, is refused by the node as nonce too low: pending naming its own hash, then redeemed by its own transaction", async () => {
    const settler = await start(payment);
    chain.finalized = 1000n;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    behind.pending = "0x0";
    chain.baseFee = 2_000_000_000n;
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const two = await settler.settle(second);
    // Other bytes at the nonce the first redemption took: the node refuses them, and no receipt is ever theirs.
    expect(sends()).toBe(2);
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect(two).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(two.transaction).not.toBe(first.transaction);
    // Once the finalized block shows the first sale's redemption at that nonce, the hash is retired, and the next repeat
    // is redeemed by its own transaction.
    behind.pending = undefined;
    chain.finalized = undefined;
    const answers: unknown[] = [];
    for (let i = 0; i < 3 && answers.at(-1) !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      const a = await settler.settle(second);
      expect(a.transaction).not.toBe(first.transaction);
      answers.push(a.success);
    }
    expect(answers.at(-1), JSON.stringify(answers)).toBe(true);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect((await settler.rows()).filter((r) => r.transaction !== null).map((r) => r.transaction).sort()).toEqual(chain.sent.map((t) => t.hash).sort());
  });

  it("control: the second sale is redeemed by its own transaction where the endpoint answers the pending count from the node itself", async () => {
    const settler = await start(payment);
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    const two = await settler.settle(anotherSale(payment, `0x${"ab".repeat(32)}`));
    expect(two).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(two.transaction).not.toBe(first.transaction);
    expect(keccak256(chain.sent[1]!.raw)).toBe(two.transaction);
  });
});

/** The payment of a sale through the same delegation as signed by another delegator: every word naming it replaced. */
function ofDelegator(payment: PaymentPayload, delegator: Hex): PaymentPayload {
  const p = payment.payload as { delegator: string; permissionContext: string };
  const was = p.delegator.slice(2).toLowerCase();
  const now = delegator.slice(2).toLowerCase();
  const permissionContext = `0x${p.permissionContext.slice(2).toLowerCase().split(was).join(now)}`;
  return { ...payment, payload: { ...payment.payload, delegator, permissionContext } } as PaymentPayload;
}

describe("x402/exact/eip155/erc7710: a pending count below the latest count, as a node answers for a moment after a block", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const OTHER = getAddress("0x90F79bf6EB2c4f870365E785982E1f101E93b906");
  const other = ofDelegator(payment, OTHER);
  const sends = () => chain.methods.filter((m) => m === "eth_sendRawTransaction").length;

  it("sends a named redemption's kept bytes again on no repeat where another transaction of the key is mined at their nonce and only the pending count has not caught up; retires them once that block is finalized, and redeems the sale by its own transaction", async () => {
    const settler = await start(payment);
    chain.finalized = 1000n;
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    // Another buyer's redemption takes the key's nonce 0 and is mined.
    expect(await settler.settle(other)).toMatchObject({ success: true });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    expect(sends()).toBe(1);
    // The node's latest count is 1; its pending count still answers 0.
    behind.pending = "0x0";
    for (let i = 0; i < 2; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    }
    expect(sends()).toBe(1);
    behind.pending = undefined;
    chain.finalized = undefined;
    const answers: unknown[] = [];
    for (let i = 0; i < 3 && answers.at(-1) !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push((await settler.settle(payment)).success);
    }
    expect(answers.at(-1), JSON.stringify(answers)).toBe(true);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect(sends()).toBe(2);
  }, 60_000);

  it("signs nothing at a nonce a mark passed on where another transaction of the key is mined there and only the pending count has not caught up: nothing sent, and the sale is redeemed by its own transaction at the key's next nonce on its repeat", async () => {
    const settler = await start(payment);
    chain.finalized = 1000n;
    // The first sale's redemption never reaches the node: its mark passes on naming nonce 0.
    chain.unreached = 1;
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    // A later sale of the same delegator, under other fees, takes the mark at nonce 0. While it simulates, another
    // buyer's redemption takes nonce 0 and is mined; the pending count the node then answers is still 0.
    chain.baseFee = 2_000_000_000n;
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    let simulations = 0;
    let raced: Awaited<ReturnType<Settler["settle"]>> | undefined;
    chain.hook = async (method) => {
      if (method === "eth_simulateV1" && ++simulations === 2) {
        raced = await settler.settle(other);
        behind.pending = "0x0";
      }
    };
    vi.setSystemTime(Date.now() + 60_000);
    const two = await settler.settle(second);
    chain.hook = undefined;
    expect(raced).toMatchObject({ success: true });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    expect(two).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(sends()).toBe(1);
    // Once the pending count has caught up, the repeat is redeemed at the key's next nonce.
    behind.pending = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect(sends()).toBe(2);
  }, 60_000);
});

describe("x402/exact/eip155/erc7710: the redemption a replacement was signed over lands, and the replacement the row names never does", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const blockHash = (n: bigint) => keccak256(`0x${n.toString(16).padStart(64, "0")}`);

  /** The node fails a count at a block more than `blocks` below its head, by number or by hash ("missing trie node"). */
  function keepsRecentState(blocks: number): void {
    const numbers = new Map<string, bigint>();
    chain.hook = async (method, params) => {
      if (method !== "eth_getTransactionCount" || params[1] === "pending" || params[1] === "latest") return;
      const head = 1000n + BigInt(chain.sent.length) + (chain.deeper ?? 0n);
      let n: bigint | undefined;
      if (typeof params[1] === "string" && params[1].startsWith("0x")) n = BigInt(params[1]);
      else if (typeof params[1] === "object" && params[1] !== null) {
        const want = String((params[1] as { blockHash: string }).blockHash).toLowerCase();
        if (numbers.size === 0) for (let i = 0n; i <= head; i++) numbers.set(blockHash(i), i);
        n = numbers.get(want);
      }
      if (n !== undefined && n < head - BigInt(blocks)) throw new Error("missing trie node");
    };
  }

  /**
   * The sale's redemption is held unmined below the base fee; a repeat signs a replacement at its nonce, which the node
   * takes and the row names. Then the first one is mined (a block builder still held it) and the node drops the
   * replacement, whose nonce is taken.
   */
  async function firstLandsAfterItsReplacement(): Promise<{ settler: Settler; first: Hex; replacement: Hex }> {
    const settler = await start(payment);
    chain.nonces = false;
    chain.withhold = true;
    const one = await settler.settle(payment);
    expect(one).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    const first = one.transaction as Hex;
    chain.withhold = false;
    chain.pooled = new Set([first]);
    chain.baseFee = 100_000_000_000n;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") chain.pooled!.add(keccak256(params[0] as Hex));
    };
    const two = await settler.settle(payment);
    chain.hook = undefined;
    expect(chain.sent).toHaveLength(2);
    const replacement = chain.sent[1]!.hash;
    expect(two).toEqual({ success: false, errorReason: "settlement_pending", transaction: replacement, network: NETWORK });
    // The first is mined; the replacement is dropped.
    chain.pooled = new Set();
    chain.evicted = new Set([replacement]);
    chain.sent.splice(1, 1);
    chain.baseFee = undefined;
    return { settler, first, replacement };
  }

  it("control: answers the sale success naming the redemption that landed, where the node holds the state of the block it landed in", async () => {
    const { settler, first } = await firstLandsAfterItsReplacement();
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first, network: NETWORK, payer: delegator });
  });

  it("answers the sale success naming the redemption that landed, whose receipt the node shows, on a node that keeps recent state only", async () => {
    const { settler, first, replacement } = await firstLandsAfterItsReplacement();
    // 3,100 blocks later, on a node that holds the state of its last 128.
    chain.deeper = 3_100n;
    keepsRecentState(128);
    const answers: unknown[] = [];
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      const a = (await settler.settle(payment)) as Record<string, unknown>;
      answers.push([a["success"] === true ? "success" : a["errorReason"], a["transaction"] === first ? "the one that landed" : a["transaction"] === replacement ? "the replacement" : a["transaction"]]);
      if (a["success"] === true) break;
    }
    // The node shows the landed redemption's receipt, a success with the transfer, in a block far below the finalized one.
    expect(answers.at(-1), JSON.stringify(answers)).toEqual(["success", "the one that landed"]);
    // On the first repeat, and nothing was sent for it again.
    expect(answers).toHaveLength(1);
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(2);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, first]]);
  }, 60_000);

  for (const [how, set] of [
    ["still holds it unmined in its pool", (first: Hex) => (behind.unmined = new Set([first]))],
    ["does not hold it", (first: Hex) => (behind.unshown = new Set([first]))],
  ] as const) {
    it(`answers the sale pending, sending nothing, while the lookup of the landed redemption is answered by a node behind that ${how}, and success naming it once the node itself answers`, async () => {
      const { settler, first, replacement } = await firstLandsAfterItsReplacement();
      chain.deeper = 3_100n;
      keepsRecentState(128);
      set(first);
      for (let i = 0; i < 2; i++) {
        vi.setSystemTime(Date.now() + 60_000);
        const a = await settler.settle(payment);
        expect(a).toMatchObject({ success: false, errorReason: "settlement_pending" });
        expect([first, replacement]).toContain(a.transaction);
      }
      expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(2);
      behind.unmined = behind.unshown = undefined;
      vi.setSystemTime(Date.now() + 60_000);
      expect(await settler.settle(payment)).toEqual({ success: true, transaction: first, network: NETWORK, payer: delegator });
      expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(2);
    }, 60_000);
  }
});

describe("x402/exact/eip155/erc7710: a sale's redemption held unmined below the base fee, whose buyer never asks again, on the gas key every sale shares", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const OTHER = getAddress("0x90F79bf6EB2c4f870365E785982E1f101E93b906");
  const other = ofDelegator(payment, OTHER);
  const reason = (a: { success?: boolean; errorReason?: string }) => (a.success === true ? "success" : a.errorReason);

  /**
   * Sale 1's redemption is held at the key's nonce 0, its fee cap below the base fee. The node mines no transaction of
   * a key above a nonce of that key it holds unmined (the chain's own rule): each later one is held too, until nonce 0
   * is mined. Where `drops`, a replacement at nonce 0 that the blocks take leaves the held one in no block, as on a
   * chain: the node drops it.
   */
  async function stuckAtNonceZero(drops = false): Promise<{ settler: Settler; stuck: Hex }> {
    const settler = await start(payment);
    chain.nonces = false;
    chain.withhold = true;
    const one = await settler.settle(payment);
    expect(one).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const stuck = one.transaction as Hex;
    chain.withhold = false;
    chain.pooled = new Set([stuck]);
    chain.baseFee = 100_000_000_000n;
    chain.hook = async (method, params) => {
      if (method !== "eth_sendRawTransaction") return;
      const nonce = BigInt(parseTransaction(params[0] as Hex).nonce ?? 0);
      if (nonce > 0n && chain.pooled!.has(stuck)) chain.pooled!.add(keccak256(params[0] as Hex));
      // A replacement at nonce 0 the blocks take: everything held behind it is mined after it.
      if (nonce === 0n && keccak256(params[0] as Hex) !== stuck) {
        chain.pooled = new Set();
        if (drops) {
          chain.evicted = new Set([stuck]);
          chain.sent.splice(chain.sent.findIndex((t) => t.hash === stuck), 1);
        }
      }
    };
    return { settler, stuck };
  }

  it("control: another buyer's sale is redeemed once the first buyer's repeat replaces the held redemption", async () => {
    const { settler } = await stuckAtNonceZero();
    expect(reason(await settler.settle(other))).toBe("settlement_pending");
    vi.setSystemTime(Date.now() + 60_000);
    expect(reason(await settler.settle(payment))).toBe("success");
    vi.setSystemTime(Date.now() + 60_000);
    expect(reason(await settler.settle(other))).toBe("success");
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n, 0n]);
  });

  it("redeems another buyer's sale though the first buyer never asks again: something replaces the redemption held at the key's lowest unmined nonce", async () => {
    const { settler } = await stuckAtNonceZero();
    const answers: (string | undefined)[] = [];
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push(reason(await settler.settle(other)));
    }
    // What reached the node: sale 1's held redemption at nonce 0, the other sale's at nonce 1, and no replacement of nonce 0.
    expect({ answers, nonces: chain.sent.map((t) => String(t.nonce)) }).toMatchObject({ answers: expect.arrayContaining(["success"]) });
  }, 60_000);

  it("replaces the held redemption once, by the same call at the same nonce with higher fees, on the other buyer's first repeat; names it in no row of the other buyer; and answers the first buyer, when it asks again, success naming the replacement that landed, its sale paid once", async () => {
    const { settler, stuck } = await stuckAtNonceZero(true);
    const held = parseTransaction(chain.sent[0]!.raw);
    expect(reason(await settler.settle(other))).toBe("settlement_pending");
    const waiting = chain.sent[1]!.hash;
    vi.setSystemTime(Date.now() + 60_000);
    const two = await settler.settle(other);
    expect(two).toEqual({ success: true, transaction: waiting, network: NETWORK, payer: OTHER });
    // The node now holds the other buyer's redemption at nonce 1 and the replacement at nonce 0, and no more.
    expect(chain.sent.map((t) => [t.nonce, t.hash === waiting])).toEqual([[1n, true], [0n, false]]);
    const replacement = chain.sent[1]!;
    const signed = parseTransaction(replacement.raw);
    expect([signed.nonce, signed.to, signed.data]).toEqual([held.nonce, held.to, held.data]);
    expect(signed.maxFeePerGas! >= 2n * chain.baseFee!).toBe(true);
    expect(signed.maxPriorityFeePerGas! > held.maxPriorityFeePerGas!).toBe(true);
    // The first sale's row still names the redemption it named; the other buyer's names its own and is final.
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[false, stuck], [true, waiting]].sort());
    // More repeats of the other buyer send nothing more.
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(other)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: waiting });
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
    // The first buyer asks again: its row names the replacement before anything is judged, and it is answered by it.
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: replacement.hash, network: NETWORK, payer: delegator });
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[true, replacement.hash], [true, waiting]].sort());
  }, 60_000);

  it("never retires the held redemption and signs the first buyer's sale again while the replacement another buyer's settle sent can land: the row names the replacement on the first buyer's repeat though the node shows neither by its hash", async () => {
    const { settler, stuck } = await stuckAtNonceZero(true);
    expect(reason(await settler.settle(other))).toBe("settlement_pending");
    vi.setSystemTime(Date.now() + 60_000);
    expect(reason(await settler.settle(other))).toBe("success");
    const replacement = chain.sent[1]!.hash;
    // The lookups by hash are answered by a node that holds neither, and the finalized block is behind the nonce.
    behind.unshown = new Set([stuck, replacement]);
    chain.finalized = 1000n;
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: replacement, network: NETWORK });
    }
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
    expect((await settler.claims()).find((r) => !r.final)!.sent.map((h) => h.toLowerCase())).toEqual([stuck, replacement]);
    behind.unshown = undefined;
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: replacement, network: NETWORK, payer: delegator });
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
  }, 60_000);

  it("never retires the held redemption on a proof made while another buyer's settle replaced it: the replacement, signed, sent and finalized between the first buyer's repeat's read of what was signed at the nonce and its proof, is not taken for another payment's transaction", async () => {
    const { settler, stuck } = await stuckAtNonceZero(true);
    expect(reason(await settler.settle(other))).toBe("settlement_pending");
    // The first buyer's repeat has read what was signed at the nonce and asks the node for the held one by its hash:
    // just then the other buyer's repeat replaces it, and the replacement is mined and finalized.
    const stuckHook = chain.hook!;
    let racing: ReturnType<Settler["settle"]> | undefined;
    chain.hook = async (method, params) => {
      if (racing === undefined && method === "eth_getTransactionByHash" && String(params[0]).toLowerCase() === stuck) {
        vi.setSystemTime(Date.now() + 60_000);
        racing = settler.settle(other);
        await racing;
      }
      await stuckHook(method, params);
    };
    vi.setSystemTime(Date.now() + 60_000);
    const during = await settler.settle(payment);
    expect(racing).toBeDefined();
    expect(reason(await racing!)).toBe("success");
    const replacement = chain.sent.find((t) => t.nonce === 0n)!.hash;
    expect(replacement).not.toBe(stuck);
    expect(during.success === true ? during.transaction : replacement).toBe(replacement);
    // Whatever that repeat answered, the sale ends paid by the replacement, and nothing more is ever sent for it.
    const answers: unknown[] = [during];
    for (let i = 0; i < 4 && (answers.at(-1) as { success?: boolean }).success !== true; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      answers.push(await settler.settle(payment));
    }
    expect(answers.at(-1), JSON.stringify(answers)).toEqual({ success: true, transaction: replacement, network: NETWORK, payer: delegator });
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
    expect(chain.sent.map((t) => t.nonce).sort()).toEqual([0n, 1n]);
  }, 60_000);

  it("replaces the held redemption for a later sale of the same delegator, which cannot even sign while it is in flight, and redeems that sale by its own transaction on its next repeat", async () => {
    const { settler, stuck } = await stuckAtNonceZero(true);
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    // The wait for the first sale's redemption ends: nothing is sent for this sale, and the held one is replaced.
    expect(await settler.settle(second)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    const replacement = chain.sent[0]!.hash;
    expect(replacement).not.toBe(stuck);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[false, stuck], [false, null]].sort());
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: replacement, network: NETWORK, payer: delegator });
    expect(chain.methods.filter((m) => m === "eth_sendRawTransaction")).toHaveLength(3);
  }, 60_000);

  it("pays no sale twice and names nothing in another sale's row where the key's count and the lookup of a MINED redemption are answered by a node behind, as if it were still held below the base fee: the replacement signed at its nonce is refused by the node, and each sale is answered by its own transaction", async () => {
    const settler = await start(payment);
    // The first sale's redemption is mined, and its settle never saw the receipt: its bytes stay kept, its row pending.
    chain.finalized = 1000n;
    chain.withhold = true;
    const one = await settler.settle(payment);
    expect(one).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const mined = one.transaction as Hex;
    chain.withhold = false;
    // The other buyer's redemption, at the next nonce, is held unmined.
    chain.pooled = new Set();
    const nonceOf = new Map<string, bigint>([[mined, 0n]]);
    chain.hook = async (method, params) => {
      if (method !== "eth_sendRawTransaction") return;
      nonceOf.set(keccak256(params[0] as Hex), BigInt(parseTransaction(params[0] as Hex).nonce ?? 0));
      if (nonceOf.get(keccak256(params[0] as Hex)) === 1n) chain.pooled!.add(keccak256(params[0] as Hex));
    };
    const two = await settler.settle(other);
    expect(two).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const waiting = two.transaction as Hex;
    expect(chain.sent.map((t) => t.hash)).toEqual([mined, waiting]);
    // A node behind: the key has mined nothing, the first redemption sits in the pool, and the base fee is above its cap.
    behind.latest = "0x0";
    behind.unmined = new Set([mined]);
    chain.baseFee = 100_000_000_000n;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(other)).toEqual({ success: false, errorReason: "settlement_pending", transaction: waiting, network: NETWORK });
    // Two replacements were signed and sent, each at its own nonce: the other buyer's own, and one of the mined
    // redemption, which the node refused. The first sale's row names what it named, and the other buyer's row names
    // only transactions at its own nonce.
    expect([...nonceOf.values()].sort()).toEqual([0n, 0n, 1n, 1n]);
    expect(chain.sent.map((t) => t.hash)).toEqual([mined, waiting]);
    const named = (await settler.claims()).map((r) => r.sent.map((h) => nonceOf.get(h.toLowerCase())));
    expect(named.sort()).toEqual([[0n], [1n, 1n]]);
    // The node itself answers again, and the other buyer's redemption is mined.
    behind.latest = undefined;
    behind.unmined = undefined;
    chain.baseFee = undefined;
    chain.pooled = new Set();
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(other)).toEqual({ success: true, transaction: waiting, network: NETWORK, payer: OTHER });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: mined, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect(nonceOf.size).toBe(4);
  }, 60_000);

  it("replaces nothing for another buyer where the redemption at the key's lowest unmined nonce is held at fees the node still takes: only an underpriced one is replaced", async () => {
    const { settler } = await stuckAtNonceZero(true);
    // The base fee is back under the held cap, and the node suggests no higher tip.
    chain.baseFee = undefined;
    for (let i = 0; i < 3; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      expect(reason(await settler.settle(other))).toBe("settlement_pending");
    }
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
  }, 60_000);
});

describe("x402/exact/eip155/erc7710: a sale whose redemption never reached the node and whose buyer never asks again", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const reason = (a: { success?: boolean; errorReason?: string }) => (a.success === true ? "success" : a.errorReason);

  it("redeems the next sale of the same price through the same delegation, while the node's fees stay as they are", async () => {
    const settler = await start(payment);
    chain.unreached = 1;
    expect(reason(await settler.settle(payment))).toBe("settlement_pending");
    expect(chain.sent).toHaveLength(0);
    // The level signs no H: the next sale of one price is the same call, signed at the key's next nonce with the same
    // fees the same bytes, which are the first sale's. The first buyer never asks again.
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const answers: (string | undefined)[] = [];
    for (let i = 0; i < 8; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      chain.deeper = BigInt(i + 1);
      answers.push(reason(await settler.settle(second)));
    }
    expect({ answers, sent: chain.sent.length }).toMatchObject({ answers: expect.arrayContaining(["success"]) });
  }, 60_000);

  it("sends the first sale's own bytes once, for the first sale, from the next sale's settle, which is answered as having sent nothing; redeems the next sale by its own transaction on its repeat; and answers the first buyer, when it asks again, by the bytes its row named", async () => {
    const settler = await start(payment);
    const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(second)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[false, first.transaction], [false, null]].sort());
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(own.transaction).not.toBe(first.transaction);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[true, first.transaction], [true, own.transaction]].sort());
  }, 60_000);

  it("never answers the next sale success by the first sale's bytes where they are mined and every answer about them comes from a node behind: sent again at most to be refused, named in no other row, and each sale ends on its own transaction", async () => {
    const settler = await start(payment);
    const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
    // The first sale's settle never sees its receipt, so its bytes stay kept; then they are mined.
    chain.finalized = 1000n;
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.withhold = false;
    // A node one block behind: it holds no such transaction, and counts none of the key's.
    behind.pending = "0x0";
    behind.unshown = new Set([first.transaction]);
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    vi.setSystemTime(Date.now() + 60_000);
    const two = await settler.settle(second);
    expect(two).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[false, first.transaction], [false, null]].sort());
    behind.pending = undefined;
    behind.unshown = undefined;
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
  }, 60_000);
});
