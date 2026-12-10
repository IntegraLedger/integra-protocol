// A success x402's EVM class answers on one receipt at the head, before the receipt's block is final: the settler gives
// it at once, and keeps the row live naming the transaction until its read shows the payment final on the finalized
// chain. A receipt can come from a node on another fork, whose block the chain then drops: a repeat then answers what
// the chain shows, and a later success naming another transaction says which one it supersedes. x402's own client and
// `ExactEvmScheme` (@x402/evm 2.31.0) over the settler's HTTP surface, on the stub node of evm-node.ts, which runs no EVM.
import type { PaymentPayload } from "@x402/core/types";
import { createPublicClient, http, type Hex } from "viem";
import { x402ExactPermit2ProxyAddress } from "@x402/evm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, type EvmChain } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import { freshDatabase, type Stub } from "./support.js";
import { KEEP_AFTER_MS, openRecord } from "../src/record.js";

const E3009 = lcpVector("x402-exact-eip155-eip3009");
const P2 = lcpVector("x402-exact-eip155-permit2");
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const NOW = pointer<{ now: number }>(E3009, "/fixed").now;
const PAYMENT_3009 = pointer<PaymentPayload>(E3009, "/buyer/rows/1/input/presented");
const PAYMENT_P2 = pointer<PaymentPayload>(P2, "/buyer/rows/1/input/presented");
const TOKEN = PAYMENT_3009.accepted.asset;
/** Anvil's published development account 2; it signs only for the stub. */
const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  // x402's class reads the signed window against Date.now(); the vectors sign at `now`. Only Date is moved.
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** The settler with `exact`, its key's receipt wait polling the stub every 20 ms. */
async function exactOn(more: Parameters<typeof settlerOf>[1] = {}): Promise<Settler> {
  chain = chainOf(NOW, [TOKEN, x402ExactPermit2ProxyAddress, PERMIT2]);
  node = await evmNode(chain);
  const signer = gasKey(node.url, ANVIL_2);
  const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
  Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: 10_000 }) });
  settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }] }, more);
  return settler;
}

/**
 * The next receipt of the first transaction sent is answered from a node on another fork (its block's hash is not the
 * chain's); where `drop`, the chain then holds no such transaction: once that answer has left, the transaction is gone
 * from every block (no receipt, none by hash, the authorization unused), as a fork's block is when the node follows the
 * chain again.
 */
function forkReceipt(drop: boolean): void {
  let first: (typeof chain.sent)[number] | undefined;
  // Before the node answers the receipt lookup: the receipt it gives names the fork's block.
  chain.hook = async (method) => {
    if (method !== "eth_getTransactionReceipt" || chain.sent[0] === undefined) return;
    first = chain.sent[0];
    chain.forked = new Set([first.hash]);
  };
  // As that answer leaves: the node follows the chain again, which holds the transaction or not.
  chain.answered = async (method) => {
    if (method !== "eth_getTransactionReceipt" || first === undefined) return;
    chain.hook = chain.answered = chain.forked = undefined;
    if (!drop) return;
    chain.evicted = new Set([first.hash]);
    chain.sent.splice(chain.sent.indexOf(first), 1);
    chain.spent.clear();
  };
}

describe("x402/exact/eip155: a success on one receipt at the head", () => {
  it("is given at once on a fork's receipt, the row live naming it; a repeat answers pending while its block is above the finalized one, and the row is final, naming it, once the finalized chain holds it", async () => {
    const s = await exactOn();
    forkReceipt(false);
    // The finalized block is below the transaction's from the start.
    chain.finalized = 900n;
    const first = await s.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(1);
    const sent = chain.sent[0]!.hash;
    expect(first).toMatchObject({ success: true, transaction: sent });
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, sent]]);
    // A repeat sends nothing and answers pending, naming it.
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    expect(chain.sent).toHaveLength(1);
    expect((await s.rows()).map((r) => r.final)).toEqual([false]);
    // The finalized block passes it: the row is final, and the repeat is answered as a final row's, naming it.
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: sent });
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, sent]]);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: sent });
    expect(chain.sent).toHaveLength(1);
  });

  it("where the chain never holds the transaction a fork's receipt named, and another of the key's takes its nonce, settles the same authorization again on a repeat, and its success names what it supersedes", async () => {
    const s = await exactOn();
    forkReceipt(true);
    const first = await s.settle(PAYMENT_3009);
    expect(chain.evicted?.size).toBe(1);
    const gone = [...chain.evicted!][0]!;
    expect(first).toMatchObject({ success: true, transaction: gone });
    // Not final: nothing on the finalized chain shows it.
    expect((await s.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, gone]]);
    // Another payment of the gas key is signed at the freed nonce and mined.
    expect(await s.settle(PAYMENT_P2)).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(1);
    const other = chain.sent[0]!.hash;
    // A repeat: the authorization is unused on the finalized chain, which holds `other` at the nonce. The class sends
    // the same authorization again, which lands; its success names the transaction it supersedes.
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await s.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(2);
    const again = chain.sent[1]!.hash;
    expect(again).not.toBe(other);
    expect(repeat).toMatchObject({ success: true, transaction: again, extra: { supersedes: gone } });
    // Then final, naming it; nothing more is sent.
    vi.setSystemTime(Date.now() + 6_000);
    expect(await s.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: again });
    expect((await s.rows()).find((r) => r.transaction === again)?.final).toBe(true);
    expect(chain.sent).toHaveLength(2);
  });
});

describe("x402/exact/eip155: a success on one receipt at the head, for a payment whose validity then passes unused", () => {
  // lcp's read of an EIP-3009 payment searches the payer's uses of H through a listing of logs, which proves no absence
  // (read-status rule 25; x402-exact-eip155-eip3009 rule 13): the payer's use of H on another token may be one the
  // listing left out, so the authorization unused at its lapse reads `pending`, `absence-unproven`, never `failed`.
  it("where the chain never holds the transaction a fork's receipt named and the authorization's validity passes unused, answers pending naming it on every repeat, never a second success, sends nothing, and keeps the row open", async () => {
    const logged: Record<string, unknown>[] = [];
    const s = await exactOn({ operatorLog: (entry: unknown) => void logged.push(entry as Record<string, unknown>) });
    forkReceipt(true);
    const first = await s.settle(PAYMENT_3009);
    const gone = [...chain.evicted!][0]!;
    expect(first).toMatchObject({ success: true, transaction: gone });
    // The authorization's validity passes with the chain holding no use of it.
    const validBefore = Number((PAYMENT_3009.payload as { authorization: { validBefore: string } }).authorization.validBefore);
    vi.setSystemTime((validBefore + 600) * 1000);
    // The node's clock passes it too: its blocks carry that time.
    (chain as { now: number }).now = validBefore + 600;
    const answers: Record<string, unknown>[] = [];
    for (let i = 0; i < 3; i++) {
      answers.push((await s.settle(PAYMENT_3009)) as unknown as Record<string, unknown>);
      vi.setSystemTime(Date.now() + 6_000);
    }
    // No read proves the payment absent: each repeat answers pending naming the row's transaction, never a second
    // success and never a final refusal; the row stays open, and nothing of the payment was sent again.
    for (const a of answers) expect(a, JSON.stringify(answers)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: gone });
    expect((await s.claims()).map((r) => r.final)).toEqual([false]);
    expect(chain.sent).toHaveLength(0);
    expect(logged.filter((e) => e["event"] === "success-withdrawn")).toEqual([]);
  });
});

describe("the record: a row left open after a success at the head", () => {
  it("is dropped by the sweep once past its keep, as a final row is; an open claim with no success given is not", async () => {
    const db = await freshDatabase();
    try {
      const record = await openRecord(db.pool);
      const at = { pairing: "p", body: "b", now: 1_000, holdMs: 10 };
      for (const key of ["given", "open"]) expect(await record.claim("n", key, at)).toBe(true);
      expect(await record.answered("n", "given", 1, "0xt", { success: true, transaction: "0xt" }, undefined, 5_000)).toBe(true);
      // Within the keep: both kept.
      await record.sweep(5_000 + KEEP_AFTER_MS, 0);
      expect((await db.pool.query("SELECT key FROM instrument ORDER BY key")).rows.map((r) => r.key)).toEqual(["given", "open"]);
      // Past it: the open row holding a given success is dropped; the claim with none stays.
      await record.sweep(5_001 + KEEP_AFTER_MS, 0);
      expect((await db.pool.query("SELECT key FROM instrument ORDER BY key")).rows.map((r) => r.key)).toEqual(["open"]);
    } finally {
      await db.drop();
    }
  });
});
