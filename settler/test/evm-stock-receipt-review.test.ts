// The `evm` module's `exact` scheme on x402's `ExactEvmScheme` of @x402/evm 2.31.0, through the settler's /settle over
// HTTP against the node stub (test/evm-node.ts): what a settle that lands answers, and when, in three cases a settle of
// the released settler answers success at once. Each expected answer is the released settler's own for the same input:
// a payment whose transaction is mined, read by x402's class through the gas key it is given.
import type { PaymentPayload } from "@x402/core/types";
import { createServer, type Server } from "node:http";
import { createPublicClient, createWalletClient, defineChain, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress } from "@x402/evm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, type EvmChain } from "./evm-node.js";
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

async function started(): Promise<void> {
  chain = chainOf(FIXED.now, [TOKEN, x402ExactPermit2ProxyAddress, x402UptoPermit2ProxyAddress, PERMIT2]);
  node = await evmNode(chain);
}

describe("x402/exact on EVM: a settle whose transaction is mined, as the released settler answers it", () => {
  it("answers success for a mined EIP-3009 payment whose gas key gives a receipt of x402's own shape, its status and logs, and no transaction hash", async () => {
    await started();
    // The node's finalized mark trails its head, as every network's does: no read at the finalized mark shows the payment.
    chain.finalized = 1000n;
    const signer = gasKey(node!.url, ANVIL_2);
    const client = createPublicClient({ transport: http(node!.url, { retryCount: 0 }), pollingInterval: 20 });
    // `FacilitatorEvmSigner.waitForTransactionReceipt` of @x402/evm 2.31.0 answers `{ status, logs? }`: a key composed
    // from a library whose receipt names its transaction otherwise (or not at all) gives exactly that.
    Object.assign(signer, {
      waitForTransactionReceipt: async (a: { hash: Hex }) => {
        const r = await client.waitForTransactionReceipt({ ...a, timeout: 2_000 });
        return { status: r.status, logs: r.logs };
      },
    });
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer, schemes: ["exact"] }] });
    const first = await settler.settle(PAYMENT_3009);
    expect(chain.sent).toHaveLength(1);
    const sent = chain.sent[0]!.hash;
    expect.soft(first).toMatchObject({ success: true, transaction: sent, payer: FIXED.payer });
    // A repeat, the transaction mined and the finalized mark still below it.
    vi.setSystemTime(Date.now() + 6_000);
    const repeat = await settler.settle(PAYMENT_3009);
    // A success on a receipt at the head leaves the row live, naming it, until a read shows it on the finalized chain: a
    // repeat while the mark trails is pending, naming it.
    expect.soft(repeat).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: sent });
    expect.soft((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, sent]]);
    expect(chain.sent).toHaveLength(1);
    // Once the finalized mark passes its block, the row is final whichever way it was answered.
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    const last = await settler.settle(PAYMENT_3009);
    console.log(`first ${JSON.stringify(first)}; repeat ${JSON.stringify(repeat)}; after finality ${JSON.stringify(last)}; state ${JSON.stringify((await settler.state()).map((r) => r.key.split(":")[0]))}`);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, sent]]);
    expect(chain.sent).toHaveLength(1);
  });

  for (const [label, PAYMENT] of [
    ["a Permit2 payment", PAYMENT_P2],
    ["an EIP-3009 payment", PAYMENT_3009],
    ["an upto Permit2 payment", UPTO],
  ] as const) {
  it(`answers success, at once, for ${label} whose transaction the gas key's own account replaced at the same nonce with the same call at a higher fee, which is mined`, async () => {
    await started();
    const signer = gasKey(node!.url, ANVIL_2);
    // The calls the receipt wait's own client makes, in order: no other caller's lookups are among them.
    const waits: string[] = [];
    let open = 0;
    const onFetchRequest = (_request: Request, init: RequestInit): void => {
      waits.push((JSON.parse(String(init.body)) as { method: string }).method);
      open += 1;
    };
    const onFetchResponse = (): void => {
      open -= 1;
    };
    const client = createPublicClient({ transport: http(node!.url, { retryCount: 0, onFetchRequest, onFetchResponse }), pollingInterval: 20 });
    Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: 10_000 }) });
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer, schemes: ["exact", "upto"] }] });
    chain.withhold = true;
    const pending = settler.settle(PAYMENT);
    // Until the wait has the transaction by its hash, has looked for its receipt and, finding none, has read the block
    // for another transaction at its nonce, and no call of it is open: viem then holds the transaction, and reads the
    // next block it sees the same way.
    await until(() => {
      const found = waits.indexOf("eth_getTransactionByHash");
      return chain.sent.length === 1 && found >= 0 && waits.indexOf("eth_getBlockByNumber", found) > found && open === 0;
    });
    const held = chain.sent[0]!;
    // The same key signs the same call again at the same nonce, its fees doubled (a wallet's "speed up"): the node takes
    // it in the first one's place, and mines it.
    chain.evicted = new Set([held.hash]);
    chain.sent.splice(0, 1);
    chain.spent.clear();
    chain.withhold = false;
    // The node's finalized mark trails its head.
    chain.finalized = 1000n;
    // The replacement is mined in a new block, above the one the wait last read.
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
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]!.input).toBe(held.input);
    const waited = performance.now();
    const answer = (await pending) as Record<string, unknown>;
    // The wait ended on the replacement's receipt, not on its 10 s timeout.
    expect(performance.now() - waited).toBeLessThan(8_000);
    expect(waits).toContain("eth_getBlockByNumber");
    // The payer's nonce is spent and the payee holds the amount: the released settler answers success here.
    expect.soft(answer).toMatchObject({ success: true });
    // A repeat while the finalized mark trails: nothing more is sent, whatever is answered.
    vi.setSystemTime(Date.now() + 6_000);
    const t0 = performance.now();
    const repeat = (await settler.settle(PAYMENT)) as Record<string, unknown>;
    const took = performance.now() - t0;
    expect(chain.sent).toHaveLength(1);
    // The row is live until a read shows the replacement on the finalized chain: pending, naming it, and no receipt
    // wait is made for it again.
    expect.soft({ success: repeat["success"], errorReason: repeat["errorReason"], transaction: repeat["transaction"] }).toEqual({ success: false, errorReason: "settlement_pending", transaction: replacement });
    expect.soft(took).toBeLessThan(5_000);
    expect.soft((await settler.rows()).map((r) => r.final)).toEqual([false]);
    // Once the finalized mark passes the replacement's block, the row is final whichever way it was answered.
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 6_000);
    const last = (await settler.settle(PAYMENT)) as Record<string, unknown>;
    console.log(`held ${held.hash}, replacement ${replacement}; first ${JSON.stringify(answer)}; repeat ${JSON.stringify(repeat)}; after finality ${JSON.stringify(last)}; state ${JSON.stringify((await settler.state()).map((r) => r.key))}`);
    const rows = (await settler.rows()).map((r) => r.final);
    expect(chain.sent).toHaveLength(1);
    // And past the end of the signed window (the record's keep), where it was never answered success.
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    const lapsed = (await settler.settle(PAYMENT)) as Record<string, unknown>;
    console.log(`past the signed window: ${JSON.stringify(lapsed)}; rows ${JSON.stringify(await settler.rows())}`);
    expect(chain.sent).toHaveLength(1);
    // Final once the finalized mark passes the block, where the read shows it there: the stub's Permit2 read never reads
    // its search whole, so a Permit2 payment's row stays live, naming the replacement.
    expect(rows).toEqual([PAYMENT === PAYMENT_3009]);
  });
  }

  it("answers success for a mined payment without waiting on the module's own endpoint, where that endpoint answers nothing and the gas key's node answers", async () => {
    await started();
    // The module's `rpc`: an endpoint that takes each call and never answers it. The gas key's client is over the node.
    const hung: unknown[] = [];
    proxy = createServer((req) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => hung.push((JSON.parse(body) as { method: string }).method));
    });
    await new Promise<void>((r) => proxy!.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    const signer = gasKey(node!.url, ANVIL_2);
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: url, signer, schemes: ["exact"] }] }, { settleWaitMs: 30_000 });
    const t0 = performance.now();
    const answer = await settler.settle(PAYMENT_3009);
    const took = performance.now() - t0;
    expect(answer).toMatchObject({ success: true, transaction: chain.sent[0]!.hash });
    // The calls the module made on its own endpoint before the answer, in order.
    console.log(`module endpoint calls before the answer: ${JSON.stringify(hung)}; settle took ${Math.round(took)} ms`);
    // The transaction is mined as it is sent, and its receipt is the gas key's node's to give: the released settler
    // answers in well under a node call's 5 s timeout.
    expect(took).toBeLessThan(4_000);
  });

  it("sends a payment once where a repeat is made after the hold ends, the receipt wait set below the settle wait as the README sets it, on a node slow to answer its head and a lookup by hash", async () => {
    await started();
    // An endpoint in front of the node that answers `eth_blockNumber` and `eth_getTransactionByHash` 2.5 s late, and
    // every other call at once. The gas key and the module are both over it, as one node serves both.
    const seen: string[] = [];
    const t0 = performance.now();
    proxy = createServer((req, res) => {
      let body = "";
      req.on("data", (c: Buffer) => (body += c.toString()));
      req.on("end", () => {
        void (async () => {
          const call = JSON.parse(body) as { method: string };
          seen.push(`${Math.round(performance.now() - t0)}:${call.method}`);
          if (call.method === "eth_blockNumber" || call.method === "eth_getTransactionByHash") await new Promise((r) => setTimeout(r, 2_500));
          const forwarded = await fetch(node!.url, { method: "POST", headers: { "content-type": "application/json" }, body });
          res.setHeader("content-type", "application/json");
          res.end(await forwarded.text());
        })();
      });
    });
    await new Promise<void>((r) => proxy!.listen(0, "127.0.0.1", () => r()));
    const url = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
    const signer = gasKey(url, ANVIL_2);
    const client = createPublicClient({ transport: http(url, { retryCount: 0 }), pollingInterval: 20 });
    // The settle wait is 5 s (`settlerOf`), the receipt wait 4 s: below it.
    Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: 4_000 }) });
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: url, signer, schemes: ["exact"] }] });
    chain.withhold = true;
    chain.nonces = undefined;
    const start = performance.now();
    const first = settler.settle(PAYMENT_3009);
    // The hold ends 5 s after the claim; a repeat is made a second and a half after that.
    await new Promise((r) => setTimeout(r, 6_500));
    vi.setSystemTime(Date.now() + 6_500);
    const repeat = settler.settle(PAYMENT_3009);
    const answers = await Promise.all([first, repeat]);
    console.log(`answers after ${Math.round(performance.now() - start)} ms: ${JSON.stringify(answers.map((a) => [a.success, a.errorReason, a.transaction]))}; sent: ${JSON.stringify(chain.sent.map((t) => [t.hash, String(t.nonce)]))}`);
    // One signed authorization, one transaction: the receipt wait ended, and x402's class kept what it sent, a second
    // before the hold did.
    expect(chain.sent).toHaveLength(1);
  });

  it("keeps, of a payment answered pending and then settled by the record's read, what x402's class kept of it and nothing more", async () => {
    await started();
    const signer = gasKey(node!.url, ANVIL_2);
    settler = await settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer, schemes: ["exact"] }] });
    chain.withhold = true;
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const sent = chain.sent[0]!.hash;
    // Mined and finalized: the repeat is answered by the read, and the row is final. The class is not asked again.
    chain.withhold = false;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: true, transaction: sent });
    vi.setSystemTime(Date.now() + 6_000);
    expect(await settler.settle(PAYMENT_3009)).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: sent });
    expect(chain.sent).toHaveLength(1);
    const signature = (PAYMENT_3009.payload as { signature: string }).signature;
    // What the settler's database keeps of the payment for good, beside its row.
    expect((await settler.state()).map((r) => r.key)).toEqual([`pending-settlement:${signature}`]);
  });
});
