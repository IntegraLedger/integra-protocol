// What the settler answers for a claim whose class answer names no transaction, or that a copy re-signed under its
// nonce shares: the `evm` module's `exact` scheme on x402's `ExactEvmScheme` of @x402/evm 2.31.0, unchanged, through the
// settler's /settle over HTTP, against the node stub of test/evm-node.ts. The payments are lcp's x402/exact/eip155/eip3009
// vector's, and a copy is built by lcp's `build` and signed by the vector's payer key. What landed, and whether it is the
// payment presented, is lcp's read of the chain the node serves; nothing here states it. Where an expected answer is the
// class's own, it is taken from the same class run alone against a twin node that fails the same way.
import { exactEip3009, type PaymentPayload as LcpPayload } from "@integraledger/lcp/x402";
import type { PaymentPayload, SettleResponse } from "@x402/core/types";
import { eip3009ABI, x402ExactPermit2ProxyAddress } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/facilitator";
import { parseSignature, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SettlerConfig } from "../src/core.js";
import { chainOf, evmNode, type EvmChain } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

const E3009 = lcpVector("x402-exact-eip155-eip3009");
const NETWORK = "eip155:84532";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const FIXED = pointer<{ H: Hex; payer: Hex; payerKey: Hex; now: number }>(E3009, "/fixed");
/** The vector's signed payment: its B6 row presents it. */
const PAYMENT = pointer<PaymentPayload>(E3009, "/buyer/rows/1/input/presented");
const TOKEN = PAYMENT.accepted.asset;

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  // x402's class reads the signed window against Date.now(), and the vector signs at `now`; the settler's claim holds
  // are on Date.now() too, so the clock moves on from `now` as real time does.
  vi.useFakeTimers({ toFake: ["Date"], now: FIXED.now * 1000, shouldAdvanceTime: true });
});
afterEach(async () => {
  vi.useRealTimers();
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const contracts = [TOKEN, x402ExactPermit2ProxyAddress, PERMIT2];

async function exactOn(more: Partial<SettlerConfig> = {}): Promise<{ settler: Settler; key: Hex }> {
  chain = chainOf(FIXED.now, contracts);
  node = await evmNode(chain);
  const signer = gasKey(node.url);
  settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }] }, more);
  return { settler, key: signer.address };
}

/** x402's class alone, settling `p` against a twin node that `fails` as the test's node does. */
async function classAlone(fails: (c: EvmChain) => void, p: PaymentPayload = PAYMENT): Promise<SettleResponse> {
  const twin = chainOf(FIXED.now, contracts);
  fails(twin);
  const n = await evmNode(twin);
  try {
    return await new ExactEvmScheme(gasKey(n.url)).settle(p, p.accepted);
  } finally {
    await n.close();
  }
}

/** The members of a settle answer the class decides: whether it succeeded, its reason, the transaction it names. */
const decided = (a: SettleResponse) => ({ success: a.success, errorReason: a.errorReason, transaction: a.transaction });

/** The payment's authorization, submitted by another account's key, as anyone may submit it: the transaction's hash. */
async function landedByAnother(p: PaymentPayload): Promise<Hex> {
  const a = (p.payload as { authorization: Record<string, string> }).authorization;
  const sig = parseSignature((p.payload as { signature: Hex }).signature);
  return gasKey(node!.url).writeContract({
    address: TOKEN as Hex,
    abi: eip3009ABI,
    functionName: "transferWithAuthorization",
    args: [a["from"], a["to"], BigInt(a["value"]!), BigInt(a["validAfter"]!), BigInt(a["validBefore"]!), a["nonce"], Number(sig.v), sig.r, sig.s],
  }) as Promise<Hex>;
}

/** A copy under the claim's nonce: the payer signs, with lcp's build, the same H at a value of 1. */
async function copyUnderTheNonce(): Promise<PaymentPayload> {
  const accepted = { ...PAYMENT.accepted, amount: "1" };
  const required = { x402Version: 2 as const, resource: PAYMENT.resource!, accepts: [accepted] };
  const unsigned = await exactEip3009.build({ required, accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H);
  if ("refused" in unsigned) throw new Error(String(unsigned.code));
  const copy = unsigned.complete(await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never)) as LcpPayload as unknown as PaymentPayload;
  const a = (copy.payload as { authorization: Record<string, string> }).authorization;
  expect([a["nonce"], a["value"]]).toEqual([FIXED.H, "1"]);
  return copy;
}

/**
 * A copy under the claim's nonce whose own validity ends first: the payer signs, with lcp's build, the same H and value
 * under an option of a shorter timeout (30 s, against the claim's 60 s).
 */
async function copyLapsingFirst(): Promise<PaymentPayload> {
  const accepted = { ...PAYMENT.accepted, maxTimeoutSeconds: 30 };
  const required = { x402Version: 2 as const, resource: PAYMENT.resource!, accepts: [accepted] };
  const unsigned = await exactEip3009.build({ required, accepted, from: FIXED.payer, now: FIXED.now } as never, FIXED.H);
  if ("refused" in unsigned) throw new Error(String(unsigned.code));
  const copy = unsigned.complete(await privateKeyToAccount(FIXED.payerKey).signTypedData(unsigned.typedData as never)) as LcpPayload as unknown as PaymentPayload;
  const a = (copy.payload as { authorization: Record<string, string> }).authorization;
  const claim = (PAYMENT.payload as { authorization: Record<string, string> }).authorization;
  expect([a["nonce"], a["value"]]).toEqual([FIXED.H, claim["value"]]);
  expect(Number(a["validBefore"])).toBeLessThan(Number(claim["validBefore"]));
  return copy;
}

/** The chain's head moved on to `seconds` past the vector's `now`, as the node's blocks are. */
const headAt = (seconds: number) => ((chain as { now: number }).now = FIXED.now + seconds);

const success = (transaction: string) => ({ success: true, transaction, network: NETWORK, payer: FIXED.payer });
const held = (transaction: string) => ({ success: false, errorReason: "invalid_transaction_state", transaction, network: NETWORK });
const pendingOn = (transaction: string) => ({ success: false, errorReason: "settlement_pending", transaction, network: NETWORK });

describe("x402/exact/eip155/eip3009: a claim given to x402's class whose answer names no transaction", () => {
  it("answers success where its send landed and the node's answer to the send was lost: the class answers no transaction", async () => {
    const { settler, key } = await exactOn();
    // The class alone, where the node takes the send and its answer is lost: a failure naming nothing.
    const alone = await classAlone((c) => (c.lost = 1));
    expect(alone).toMatchObject({ success: false, transaction: "" });
    chain.lost = 1;
    const answer = await settler.settle(PAYMENT);
    // The node took the settler's transaction; lcp's read finds it, and it is the payment presented.
    expect(chain.sent.map((t) => t.from)).toEqual([key.toLowerCase()]);
    const landed = chain.sent[0]!.hash;
    expect(answer).toEqual(success(landed));
    expect(await settler.claims()).toEqual([{ final: true, outcome: "settled", submitted: true, sent: [] }]);
    expect(await settler.settle(PAYMENT)).toEqual(held(landed));
    expect(chain.sent).toHaveLength(1);
  });

  it("answers one success where the class's settle outlasts the hold and its payment lands: the repeat that reads it, never both", async () => {
    const { settler } = await exactOn({ settleWaitMs: 1_000 });
    // The node takes the send at once; its answer, which is lost, comes 2.5 s later, past the claim's hold.
    chain.lost = 1;
    let slow = true;
    chain.answered = async (method) => {
      if (method === "eth_sendRawTransaction" && slow) {
        slow = false;
        await sleep(2_500);
      }
    };
    const first = settler.settle(PAYMENT);
    await sleep(1_300);
    expect(chain.sent).toHaveLength(1);
    const landed = chain.sent[0]!.hash;
    // The repeat takes the ended hold and reads the payment landed: the row says a settle gave it to the class.
    expect(await settler.settle(PAYMENT)).toEqual(success(landed));
    // The first, its wait over, reads the row again before the class's own failure: final, by the repeat's success, so
    // it is answered as a final row is, naming the transaction: no second success, and no refusal of a payment that landed.
    expect(await first).toEqual(held(landed));
    expect(await settler.settle(PAYMENT)).toEqual(held(landed));
    expect(chain.sent).toHaveLength(1);
  });

  it("answers success where a claim it gave to the class, which answered a failure naming nothing, later lands by another route: it cannot tell that send from its own", async () => {
    const { settler } = await exactOn();
    // A gateway in front of the node answers the send with a page that is no JSON-RPC answer; the node takes nothing.
    const alone = await classAlone((c) => (c.unreached = 1));
    expect(alone).toMatchObject({ success: false, transaction: "" });
    chain.unreached = 1;
    expect(decided(await settler.settle(PAYMENT))).toEqual(decided(alone));
    expect(chain.sent).toHaveLength(0);
    const landed = await landedByAnother(PAYMENT);
    expect(await settler.settle(PAYMENT)).toEqual(success(landed));
    // The settler sent nothing: the one transaction is the other account's.
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
    expect(await settler.claims()).toEqual([{ final: true, outcome: "settled", submitted: true, sent: [] }]);
  });
});

describe("x402/exact/eip155/eip3009: a copy re-signed under a claim's nonce", () => {
  it("answers it invalid_transaction_state where it was presented while the claim was held and landed once the hold ended: the row stays the claim's", async () => {
    const { settler } = await exactOn();
    const alone = await classAlone((c) => (c.refuse = 1));
    // The claim's send takes 500 ms and the node refuses it, taking nothing: the class answers a failure naming nothing.
    chain.refuse = 1;
    let slow = true;
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction" && slow) {
        slow = false;
        await sleep(500);
      }
    };
    const first = settler.settle(PAYMENT);
    await sleep(200);
    // The copy finds the row held, and watches it.
    const copy = await copyUnderTheNonce();
    const watching = settler.settle(copy);
    expect(decided(await first)).toEqual(decided(alone));
    // The claim's settle has released the row, and the copy then lands by another route before the watcher reads.
    const landed = await landedByAnother(copy);
    expect(await watching).toEqual(held(landed));
    expect((await settler.claims()).map((r) => r.final)).toEqual([false]);
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
    expect(await settler.claims()).toEqual([{ final: false, outcome: null, submitted: true, sent: [] }]);
  });

  it("answers it invalid_transaction_state where the settler's own send is still unshown and the copy landed by another route: the row stays the claim's", async () => {
    const { settler, key } = await exactOn();
    // The node takes the settler's transaction and shows no receipt for it within the class's wait.
    chain.withhold = true;
    const answer = await settler.settle(PAYMENT);
    const own = chain.sent[0]!.hash;
    expect(answer).toEqual({ success: false, errorReason: "settlement_pending", transaction: own, network: NETWORK });
    // It stays in the node's pool while the node mines what comes after it: the copy, sent by another account.
    chain.pooled = new Set([own]);
    chain.withhold = false;
    const copy = await copyUnderTheNonce();
    const landed = await landedByAnother(copy);
    expect(await settler.settle(copy)).toEqual(held(landed));
    expect(await settler.claims()).toEqual([{ final: false, outcome: null, submitted: true, sent: [own] }]);
    expect(chain.sent.filter((t) => t.from === key.toLowerCase())).toHaveLength(1);
  });
});

// The copy is the claim's authorization signed again under the same nonce, H, with an earlier `validBefore`. lcp's read
// of the copy finds the asset's nonce unused at both heads and the copy's validity passed, but its search for H is a
// listing of logs, which proves no absence (read-status rule 25; x402-exact-eip155-eip3009 rule 13): it answers
// `pending`, `absence-unproven`, never `failed`, `instrument-unused`. And the claim's own transaction, which carries H
// for the same payer and payee and is held unmined, may still land, and is then the act for the copy too (read-status
// rules 7 and 15). So the copy is answered as the claim's row stands, pending naming the transaction the row names, the
// claim's own, and the row stays the claim's.
describe("x402/exact/eip155/eip3009: a copy whose own validity passed, under a claim whose transaction is unmined", () => {
  it("answers the copy settlement_pending naming the claim's own transaction and leaves the row the claim's: that transaction then lands, and the claim's body is its success", async () => {
    const { settler, key } = await exactOn();
    // The node takes the settler's transaction and shows no receipt for it within the class's wait.
    chain.withhold = true;
    const answer = await settler.settle(PAYMENT);
    const own = chain.sent[0]!.hash;
    expect(answer).toEqual({ success: false, errorReason: "settlement_pending", transaction: own, network: NETWORK });
    // The copy's validity ends at the head, the claim's does not: lcp's read of the copy shows its value unused, which
    // proves no absence, and the claim's own transaction may still land.
    const copy = await copyLapsingFirst();
    const lapse = Number((copy.payload as { authorization: Record<string, string> }).authorization["validBefore"]) - FIXED.now;
    headAt(lapse + 10);
    expect(await settler.settle(copy)).toEqual(pendingOn(own));
    expect(await settler.claims()).toEqual([{ final: false, outcome: null, submitted: true, sent: [own] }]);
    // The settler's own transaction is mined.
    chain.withhold = false;
    expect(await settler.settle(PAYMENT)).toEqual(success(own));
    expect(await settler.claims()).toEqual([{ final: true, outcome: "settled", submitted: true, sent: [own] }]);
    expect(chain.sent.filter((t) => t.from === key.toLowerCase())).toHaveLength(1);
  });

  it("answers the copy settlement_pending naming the claim's own transaction where it watched the claim's hold end, and leaves the row the claim's", async () => {
    const { settler, key } = await exactOn();
    chain.withhold = true;
    // The claim's send takes 500 ms; the copy, presented meanwhile, finds the row held and watches it.
    let slow = true;
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction" && slow) {
        slow = false;
        await sleep(500);
      }
    };
    const first = settler.settle(PAYMENT);
    await sleep(200);
    const copy = await copyLapsingFirst();
    const watching = settler.settle(copy);
    const lapse = Number((copy.payload as { authorization: Record<string, string> }).authorization["validBefore"]) - FIXED.now;
    headAt(lapse + 10);
    const own = (await first).transaction;
    expect(chain.sent.map((t) => t.hash)).toEqual([own]);
    expect(await watching).toEqual(pendingOn(own));
    expect(await settler.claims()).toEqual([{ final: false, outcome: null, submitted: true, sent: [own] }]);
    chain.withhold = false;
    expect(await settler.settle(PAYMENT)).toEqual(success(own));
    expect(chain.sent.filter((t) => t.from === key.toLowerCase())).toHaveLength(1);
  });
});

describe("x402/exact/eip155/eip3009: a settle whose hold another settle took", () => {
  it("ends no hold but its own: a settle that outlasted its hold and reads the payment unlanded leaves the hold of the settle that took the claim, and a third settle sends nothing", async () => {
    const { settler, key } = await exactOn();
    // The node answers each of the first two sends only once the test lets it.
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const reached = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    let sends = 0;
    chain.hook = async (method) => {
      if (method !== "eth_sendRawTransaction") return;
      const n = sends++;
      if (n >= gates.length) return;
      reached[n]!.resolve();
      await gates[n]!.promise;
    };
    // A claims the payment and sends; its send stalls.
    const a = settler.settle(PAYMENT);
    await reached[0]!.promise;
    // A's hold ends by the clock the holds are read by, while A's own deadline, on another clock, has not passed.
    vi.setSystemTime(Date.now() + 6_000);
    // B takes the claim, reads the payment unlanded, checks it again and sends; its send stalls.
    const b = settler.settle(PAYMENT);
    await reached[1]!.promise;
    // A's send is refused by the node, which takes nothing: A reads the payment unlanded and ends its hold.
    chain.refuse = 1;
    gates[0]!.resolve();
    // B took the claim and may be sending: A reads the row again before the class's refusal, and answers the settler's
    // own failure, which a repeat asks again, never a refusal of a payment B may execute.
    expect(await a).toMatchObject({ success: false, errorReason: "unexpected_settle_error" });
    // C, within B's hold, finds the claim held, and sends nothing while B's send is out.
    const c = settler.settle(PAYMENT);
    await sleep(300);
    gates[1]!.resolve();
    const own = await b;
    const landed = chain.sent.filter((t) => t.from === key.toLowerCase());
    expect(landed.map((t) => t.hash)).toEqual([own.transaction]);
    expect(own).toEqual(success(own.transaction));
    expect(await c).toEqual(held(own.transaction));
    expect(chain.sent).toHaveLength(1);
  });
});
