// The `erc7710` module, the settler's own, through the settler's /verify and /settle over HTTP, offered to the `exact`
// registration the `evm` module makes on the network: lcp's vectors for x402/exact/eip155/erc7710-salt (the reference
// DelegationManager, leaf salt H) and x402/exact/eip155/erc7710 (another manager, which signs no H) against the node
// stub. The stub executes a redemption as ERC-7710 and ERC-7579 define it: the manager runs the single-call execution
// the redeemer gives as the root delegator, so the token's `Transfer` is from that delegator. Each vector's leaf
// delegate is Anvil's published development account 2, which alone may redeem it, so the module is given that
// account's published key; it signs only for the stub.
import { digestJson } from "@integraledger/lcp";
import { decodePermissionContext } from "@integraledger/lcp/evm";
import { exactErc7710, exactErc7710Salt } from "@integraledger/lcp/x402";
import type { PaymentPayload } from "@x402/core/types";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bytesToHex, createPublicClient, decodeFunctionData, getAddress, hexToBytes, http, keccak256, parseTransaction, serializeTransaction, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { agreedPayment, gasKey, lcpVector, pointer, settlerOf, type RecordRow, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

/**
 * A step awaited before the record's next naming write reaches the store, once: a settle's write held back, as a store
 * call that is slow to arrive is, so that a test can order it against another settle's. Where it throws, the write never
 * reaches the store and the call fails, as a store call that errs does.
 */
const naming = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined }));
/**
 * Awaited before each call the modules make to their durable state (`module_state`), with the call and its key: a test
 * can hold one back, or make it fail as a store call that errs does.
 */
const store = vi.hoisted(() => ({ before: undefined as ((call: string, key: string) => Promise<void>) | undefined }));
vi.mock("../src/record.js", async (original) => {
  const m = await original<typeof import("../src/record.js")>();
  return {
    ...m,
    moduleState: (...a: Parameters<typeof m.moduleState>) => {
      const s = m.moduleState(...a);
      const at = async (call: string, key: string) => {
        if (store.before !== undefined) await store.before(call, key);
      };
      return {
        ...s,
        get: async (key: string) => (await at("get", key), s.get(key)),
        set: async (key: string, value: unknown) => (await at("set", key), s.set(key, value as never)),
        swap: async (key: string, expected: unknown, value: unknown) => (await at("swap", key), s.swap(key, expected as never, value as never)),
        delete: async (key: string) => (await at("delete", key), s.delete(key)),
      };
    },
    openRecord: async (...a: Parameters<typeof m.openRecord>) => {
      const r = await m.openRecord(...a);
      return {
        ...r,
        naming: async (...n: Parameters<typeof r.naming>) => {
          const before = naming.before;
          naming.before = undefined;
          if (before !== undefined) await before();
          return r.naming(...n);
        },
      };
    },
  };
});

const ANVIL_2 = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const NOW = 1790000000;
const NETWORK = "eip155:84532";
const SALT = lcpVector("x402-exact-eip155-erc7710-salt");
const UNSALTED = lcpVector("x402-exact-eip155-erc7710");
const REFUSED = ["invalid_payment_requirements", "invalid_payload", "invalid_network", "unsupported_scheme"];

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

/**
 * The digest the record keys a redemption by: its manager and delegator in lowercase, the leaf delegation's EIP-712
 * hash and the sale's H as lcp's reference gives them.
 */
async function leafKey(level: string, payment: PaymentPayload): Promise<string> {
  const binding = level === exactErc7710Salt.id ? exactErc7710Salt : exactErc7710;
  const ref = (await binding.reference(payment as never, payment.accepted as never)) as unknown as { presented: { delegation: string }; h: string };
  const p = payment.payload as { delegationManager: string; delegator: string };
  return (await digestJson({
    delegationManager: p.delegationManager.toLowerCase(),
    delegator: p.delegator.toLowerCase(),
    delegation: ref.presented.delegation.toLowerCase(),
    h: ref.h.toLowerCase(),
  })) as string;
}

let node: Stub | undefined;
let settler: Settler | undefined;
let chain: EvmChain;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(async () => {
  vi.useRealTimers();
  store.before = undefined;
  naming.before = undefined;
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** Where set, the next settler's gas key waits this long for a receipt, in milliseconds. */
let receiptMs: number | undefined;
/** Where set, the next settler built has a fee budget of this many wei on the network, over an hour. */
let budgetNext: bigint | undefined;

/** How a test stands between the erc7710 module's key and the node's answer to its send. */
type Send = (serializedTransaction: Hex, send: () => Promise<Hex>) => Promise<Hex>;

/**
 * The settler with the evm module's `exact` and the erc7710 module on the network, both with the gas key `key`; the
 * erc7710 module's sends go through `send` where given; `managers` are further delegation managers with code.
 */
async function erc7710On(payment: PaymentPayload, key: Hex = ANVIL_2, send?: Send, managers: readonly string[] = []): Promise<{ settler: Settler; signer: { address: Hex } }> {
  const manager = (payment.payload as { delegationManager: string }).delegationManager;
  chain = chainOf(NOW, [payment.accepted.asset, manager, ...managers]);
  chain.logsOf = redemptionLogs;
  node = await evmNode(chain);
  const signer = gasKey(node.url, key);
  const wait = receiptMs;
  receiptMs = undefined;
  if (wait !== undefined) {
    // A receipt wait that outlasts the hold, as x402's 180 s wait outlasts the settler's 30 s hold.
    const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
    Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: wait }) });
  }
  const own =
    send === undefined
      ? signer
      : { ...signer, sendRawTransaction: (r: { serializedTransaction: Hex }) => send(r.serializedTransaction, () => signer.sendRawTransaction(r)) };
  const budget = budgetNext;
  budgetNext = undefined;
  settler = await settlerOf(
    {
      evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own }],
    },
    budget === undefined ? {} : { feeBudgets: [{ network: NETWORK, amount: budget, periodSeconds: 3600 }] },
  );
  return { settler, signer };
}

/** The payment of another sale through the same delegation: the echoed H is another. */
function anotherSale(payment: PaymentPayload, h: Hex): PaymentPayload {
  const extensions = structuredClone(payment.extensions) as { legalContext: { info: { value: string } } };
  extensions.legalContext.info.value = h;
  return { ...payment, extensions } as PaymentPayload;
}

for (const [level, V] of [
  ["x402/exact/eip155/erc7710-salt", SALT],
  ["x402/exact/eip155/erc7710", UNSALTED],
] as const) {
  describe(`${level} through the erc7710 module`, () => {
    const payment = level === "x402/exact/eip155/erc7710" ? agreedPayment(V) : pointer<PaymentPayload>(V, "/buyer/rows/1/input/presented");
    const delegator = (payment.payload as { delegator: Hex }).delegator;
    const manager = (payment.payload as { delegationManager: Hex }).delegationManager;

    it("verifies the vector's delegation as its delegator's, simulating the redemption, settles it by calling redeemDelegations on its manager, and records it by the digest of the delegation it redeems (lcp's leaf hash) for the settler's life", async () => {
      const { settler, signer } = await erc7710On(payment);
      expect(await settler.verify(payment)).toEqual({ isValid: true, payer: getAddress(delegator) });
      expect(chain.methods).toContain("eth_simulateV1");
      expect(chain.sent).toHaveLength(0);

      const settled = await settler.settle(payment);
      const tx = chain.sent.at(-1)!;
      expect(settled).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: getAddress(delegator) });
      expect(tx.from).toBe(signer.address.toLowerCase());
      expect(tx.to).toBe(manager.toLowerCase());
      const call = decodeFunctionData({ abi: REDEEM_ABI, data: tx.input });
      // The vector's permission context, unchanged, with one single-call execution of the option's transfer.
      expect(call.args[0]).toEqual([(payment.payload as { permissionContext: Hex }).permissionContext]);
      expect(call.args[1]).toEqual([`0x${"00".repeat(32)}`]);
      expect(call.args[2][0]!.slice(0, 42).toLowerCase()).toBe(payment.accepted.asset.toLowerCase());
      expect(await settler.rows()).toEqual([
        {
          network: NETWORK,
          key: JSON.stringify(["digest", await leafKey(level, payment)]),
          pairing: level,
          // Final where the read shows the redemption on the finalized chain at once; on the salt level the stub's search
          // for H is never read whole, so its row stays live, naming the transaction, as a success at the head leaves it.
          final: level !== "x402/exact/eip155/erc7710-salt",
          transaction: tx.hash,
          keep_until: null,
        },
      ]);
    });

    it("refuses a delegation whose leaf names another delegate, one whose simulation shows no transfer to payTo, and the vector's refused options, sending nothing", async () => {
      const other = await erc7710On(payment, generatePrivateKey());
      expect(await other.settler.verify(payment)).toMatchObject({ isValid: false, invalidReason: "invalid_payload" });
      await other.settler.close();
      await node?.close();
      const { settler } = await erc7710On(payment);
      chain.simulate = () => ({ ok: true, logs: [] });
      expect(await settler.verify(payment)).toMatchObject({ isValid: false, invalidReason: "invalid_transaction" });
      expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction", transaction: "" });
      chain.simulate = undefined;
      for (const r of pointer<{ case: string; accepted: PaymentPayload["accepted"]; payment: string }[]>(V, "/boundAccepted/rows")) {
        const v = await settler.verify({ ...pointer<PaymentPayload>(V, r.payment), accepted: r.accepted });
        expect(v.isValid, r.case).toBe(false);
        expect(REFUSED, r.case).toContain(v.invalidReason);
      }
      expect(await settler.rows()).toEqual([]);
      expect(chain.sent).toHaveLength(0);
    });
  });
}

describe("x402/exact/eip155/erc7710-salt presented again in another spelling", () => {
  it("keys a redemption by the delegation it redeems, so the vector's delegation spelt in lowercase addresses and an uppercase context is the first row's repeat and is not redeemed again", async () => {
    const payment = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
    const p = payment.payload as { delegationManager: string; delegator: string; permissionContext: string };
    const respelt: PaymentPayload = {
      ...payment,
      payload: {
        delegationManager: p.delegationManager.toLowerCase(),
        delegator: p.delegator.toLowerCase(),
        permissionContext: `0x${p.permissionContext.slice(2).toUpperCase()}`,
      },
    };
    const { settler } = await erc7710On(payment);
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    // The row is live, naming the first redemption (the stub's salt search is never read whole): pending, naming it.
    expect(await settler.settle(respelt)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    expect(await settler.rows()).toHaveLength(1);
  });
});

describe("x402/exact/eip155/erc7710 read by the transaction the record holds", () => {
  it("answers a redemption whose receipt the node withholds pending, and a repeat once the node shows it success, by lcp's lookup of that transaction, sending nothing again", async () => {
    const payment = agreedPayment(UNSALTED);
    const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const pending = await settler.settle(payment);
    const tx = chain.sent[0]!;
    expect(pending).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx.hash, network: NETWORK });
    // The level signs no H: nothing but the transaction the record holds finds the payment (its profile, rule 6).
    chain.withhold = false;
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, tx.hash]]);
  });
});

// read-status rules 7 and 16: at coverage `none` lcp's read settles only a payment after the agreement its option states.
describe("x402/exact/eip155/erc7710: the agreement the option states reaches lcp's read", () => {
  const unstated = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
  const stating = (n: bigint, hash: Hex): PaymentPayload => ({
    ...unstated,
    accepted: { ...unstated.accepted, extra: { ...unstated.accepted.extra, legalContextAgreement: { position: { number: n.toString(), hash } } } },
  });
  const blockHash = (n: bigint): Hex => keccak256(`0x${n.toString(16).padStart(64, "0")}`);

  // The ledger mines the redemption in its block 1001.
  it.each([
    ["by block 1, before the redemption", agreedPayment(UNSALTED), true],
    ["by the block before the redemption's", stating(1000n, blockHash(1000n)), true],
    ["by the redemption's own block", stating(1001n, blockHash(1001n)), false],
    ["by a block of another hash", stating(1000n, blockHash(999n)), false],
    ["by none", unstated, false],
  ] as const)("stated %s, a repeat that lcp's read answers", async (_case, payment, success) => {
    const { settler } = await erc7710On(payment);
    // The node withholds the redemption's receipt from the settle that sends it, so that lcp's read of the transaction
    // the record holds answers the repeat.
    chain.withhold = true;
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.withhold = false;
    expect(await settler.settle(payment)).toMatchObject({ success });
    expect(chain.sent).toHaveLength(1);
  });
});

describe("x402/exact/eip155/erc7710: the redemption is signed first, its bytes kept and its hash in the record before it is sent", () => {
  const payment = agreedPayment(UNSALTED);
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  /** Past the hold of every claim the settler holds. */
  const pastTheHold = () => vi.setSystemTime(Date.now() + 60_000);

  it("answers a send the node took whose answer is lost success, by the hash the record held before the send, sending nothing again", async () => {
    let atSend: RecordRow[] = [];
    const { settler } = await erc7710On(payment, ANVIL_2, async (_serialized, send) => {
      atSend = await settler!.rows();
      return send();
    });
    chain.lost = 1;
    const answer = await settler.settle(payment);
    const tx = chain.sent[0]!;
    expect(answer).toEqual({ success: true, transaction: tx.hash, network: NETWORK, payer: delegator });
    expect(atSend.map((r) => [r.final, r.transaction])).toEqual([[false, tx.hash]]);
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: tx.hash, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
  });

  it("sends the very bytes it signed again where the send never reached the node: settlement_pending naming their hash, then, on a repeat past the hold, those bytes sent once and success", async () => {
    let signed: Hex | undefined;
    const { settler } = await erc7710On(payment, ANVIL_2, async (serialized, send) => {
      signed ??= serialized;
      return send();
    });
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    expect(first.transaction).toBe(keccak256(signed!));
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
  });

  it("never sends a second sale's redemption as its own where it is the same bytes as the first sale's, whose send never reached the node: its settle sends them once for the first sale and is answered as having sent nothing, the first sale's repeat is answered success by them, and the second sale's repeat is then redeemed by its own transaction", async () => {
    const { settler } = await erc7710On(payment);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    // The level signs no H: two sales of one price are one call, signed at the key's next nonce the same bytes.
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    expect(await settler.settle(second)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    // They are the first sale's redemption, which its row names: sent for it, once, and named for no other sale.
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[false, first.transaction], [false, null]].sort());
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    const own = await settler.settle(second);
    expect(own).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(own.transaction).not.toBe(first.transaction);
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction, own.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[true, first.transaction], [true, own.transaction]].sort());
  });

  it("holds a second sale's redemption while the first sale's is unmined, and sends nothing where the simulation then shows the delegation spent", async () => {
    const { settler } = await erc7710On(payment);
    // One use left: once a redemption is mined, the delegation's simulation reverts.
    chain.simulate = (to, input) => (chain.sent.length > 0 && !chain.withhold ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    expect(await settler.verify(second)).toEqual({ isValid: true, payer: delegator });
    const waiting = settler.settle(second);
    await new Promise((r) => setTimeout(r, 600));
    expect(chain.sent).toHaveLength(1);
    chain.withhold = false;
    expect(await waiting).toEqual({ success: false, errorReason: "invalid_transaction", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
  });

  it("takes the hash out of the row where another transaction of the key took its nonce and the node holds none by that hash, sending nothing on that repeat, and redeems the sale by its own transaction on the next", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    // The key's next transaction, signed at the same nonce, lands.
    const other = await (signer as unknown as { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
    expect(chain.sent.map((t) => t.hash)).toEqual([other]);
    pastTheHold();
    // The repeat that takes the hash back sends nothing.
    const again = await settler.settle(payment);
    expect(again).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
    expect(chain.sent.map((t) => t.hash)).toEqual([other]);
    // The next finds the row naming none, so nothing of the sale was sent: it is redeemed by its own transaction.
    pastTheHold();
    const third = await settler.settle(payment);
    expect(third).toMatchObject({ success: true, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(2);
    expect(chain.sent[1]!.hash).toBe((third as { transaction: string }).transaction);
  });

  it("sends nothing again where its redemption landed and the node finds nothing by its hash: the finalized block in which the key's count passed the nonce holds it, so the hash stays named", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    // Mined; the node finds it by no lookup by hash, and its block holds it.
    chain.withhold = false;
    chain.forgets = new Set([chain.sent[0]!.hash]);
    for (let i = 0; i < 2; i++) {
      pastTheHold();
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    }
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, first.transaction]]);
    // Found by its hash again: success, naming it.
    chain.forgets = undefined;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
  });

  it("sends nothing and keeps the hash named where the node holds neither the transaction by its hash nor the block in which the key's count passed its nonce", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    await (signer as unknown as { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
    // The count passed the nonce; the node answers no block by its hash.
    chain.hook = async (method) => {
      if (method === "eth_getBlockByHash") throw new Error("block not available");
    };
    for (let i = 0; i < 2; i++) {
      pastTheHold();
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    }
    expect(chain.sent).toHaveLength(1);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, first.transaction]]);
  });

  it("counts against the fee budget the same signed redemption a repeat sends again where its first send never reached the node", async () => {
    budgetNext = 1n;
    const { settler } = await erc7710On(payment);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(0);
    // Nothing reached the node, so nothing is counted: the budget is not spent.
    expect(await settler.verify(anotherSale(payment, `0x${"cd".repeat(32)}`))).toMatchObject({ isValid: true });
    // The repeat sends the same bytes again, which the node holds unmined: counted at their bound, the budget spent.
    chain.withhold = true;
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: first.transaction });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    await vi.waitFor(async () => expect(await settler.verify(anotherSale(payment, `0x${"cd".repeat(32)}`))).toEqual({ isValid: false, invalidReason: "fee_budget_spent" }), { timeout: 5_000 });
  });

  it("sends no replacement of a held redemption on a repeat once the network's fee budget is spent, and answers pending naming the one the row names", async () => {
    // A budget of 1 wei: the first redemption's fee, counted at its bound while it is held, spends it.
    budgetNext = 1n;
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    // Spent, as /verify of another sale shows.
    await vi.waitFor(async () => expect(await settler.verify(anotherSale(payment, `0x${"cd".repeat(32)}`))).toEqual({ isValid: false, invalidReason: "fee_budget_spent" }), { timeout: 5_000 });
    // Held below the base fee: a replacement is due, and the budget is spent.
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    chain.baseFee = 100_000_000_000n;
    for (let i = 0; i < 2; i++) {
      pastTheHold();
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    }
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
  });

  it("counts against the fee budget the replacement a repeat sent, where another settle took the claim before that repeat could take a named transaction out of the row", async () => {
    budgetNext = 10n ** 30n;
    const { settler, signer } = await erc7710On(payment);
    // The first redemption waits in the pool, its fee cap below the base fee.
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = (first.transaction as string).toLowerCase();
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    // A repeat's replacement is refused by the node: it stays named in the row, unsent.
    let refuse = true;
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction" && refuse) {
        refuse = false;
        throw new Error("replacement transaction underpriced");
      }
    };
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent.map((t) => t.hash.toLowerCase())).toEqual([original]);
    const refused = (await settler.claims())[0]!.sent.find((h) => h.toLowerCase() !== original)!.toLowerCase();
    // Another transaction of the gas key takes the nonce and is finalized: the refused replacement can never land.
    chain.hook = undefined;
    await (signer as unknown as { sendTransaction(r: { to: Hex; data: Hex; nonce: number }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x", nonce: 0 });
    // The base fee rises: the next repeat replaces the held redemption again, and the node holds that replacement
    // unmined. While that repeat reads the refused one, another settle takes the claim and takes the refused one out.
    chain.baseFee = 200_000_000_000n;
    // The other settle's own lookups of the replacement fail, so that it names nothing itself.
    let replacement: string | undefined;
    let other: Promise<unknown> | undefined;
    let inOther = false;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction" && replacement === undefined) {
        replacement = keccak256(params[0] as Hex).toLowerCase();
        chain.pooled!.add(replacement);
      }
      if (inOther && method === "eth_getTransactionByHash" && String(params[0]).toLowerCase() === replacement) throw new Error("not available");
      if (method === "eth_getTransactionByHash" && replacement !== undefined && other === undefined && String(params[0]).toLowerCase() === refused) {
        pastTheHold();
        inOther = true;
        other = settler.settle(payment);
        await other;
        inOther = false;
      }
    };
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.hook = undefined;
    expect(other).toBeDefined();
    expect(replacement).toBeDefined();
    // The other settle took the refused one out of the row; the replacement stays named, held by the node.
    expect((await settler.claims())[0]!.sent.map((h) => h.toLowerCase())).toEqual([original, replacement]);
    // Only the repeat that took the claim first named the replacement, and it was answered after the claim was taken:
    // the replacement is still counted against the budget, at its bound.
    await vi.waitFor(async () => expect((await settler.fees()).map((f) => f.transaction.toLowerCase())).toContain(replacement), { timeout: 5_000 });
  });

  it("replaces a redemption the node holds unmined below the base fee, at once, by the same call at the same nonce with higher fees, naming it first, and one lands", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    // Held in the pool, its fee cap below the base fee.
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    chain.baseFee = 100_000_000_000n;
    // At once, before a settle wait has passed: the base fee alone shows it cannot be mined.
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    const [held, replacement] = [parseTransaction(chain.sent[0]!.raw), parseTransaction(chain.sent[1]!.raw)];
    expect(replacement.nonce).toBe(held.nonce);
    expect(replacement.data).toBe(held.data);
    expect(replacement.maxFeePerGas! >= 2n * chain.baseFee).toBe(true);
    expect(replacement.maxPriorityFeePerGas! > held.maxPriorityFeePerGas!).toBe(true);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, chain.sent[1]!.hash]]);
  });

  it("sends no replacement of a held redemption that the gas key signs at fees other than those asked, and replaces it once the key signs the fees asked", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    // Held in the pool, its fee cap below the base fee: a replacement is due.
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    chain.baseFee = 100_000_000_000n;
    // The key fills the replacement's fees itself, 2 wei each, not the raised fees it is asked for: nothing is sent.
    const key = signer as unknown as { signTransaction(r: { nonce?: number; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }): Promise<Hex> };
    const sign = key.signTransaction.bind(key);
    const asked: { nonce?: number; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint }[] = [];
    key.signTransaction = (r) => {
      asked.push(r);
      return sign({ ...r, maxFeePerGas: 2n, maxPriorityFeePerGas: 2n });
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    // It was asked for the held one's nonce, at a fee cap of at least twice the base fee.
    expect(asked).toHaveLength(1);
    expect(asked[0]!.nonce).toBe(Number(chain.sent[0]!.nonce));
    expect(asked[0]!.maxFeePerGas! >= 2n * chain.baseFee).toBe(true);
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, first.transaction]]);
    // Signed with the fees asked: replaced at its nonce, and the replacement lands.
    key.signTransaction = sign;
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    const [held, replacement] = [parseTransaction(chain.sent[0]!.raw), parseTransaction(chain.sent[1]!.raw)];
    expect(replacement.nonce).toBe(held.nonce);
    expect(replacement.maxFeePerGas! >= 2n * chain.baseFee).toBe(true);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
  });

  it("replaces a redemption the node holds unmined with a tip below the node's suggestion a whole settle wait after it was signed, its fee cap above the base fee, and not on a repeat before that", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    chain.tip = 2_000_000_000n;
    // A repeat before the settle wait has passed: nothing is sent.
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    pastTheHold();
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    const [held, replacement] = [parseTransaction(chain.sent[0]!.raw), parseTransaction(chain.sent[1]!.raw)];
    expect(replacement.nonce).toBe(held.nonce);
    expect(replacement.maxFeePerGas! > held.maxFeePerGas!).toBe(true);
    expect(replacement.maxPriorityFeePerGas! > held.maxPriorityFeePerGas!).toBe(true);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
  });

  /** Waits, in real time, until `done` holds, at most five seconds. */
  async function until(done: () => boolean): Promise<void> {
    for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
    expect(done()).toBe(true);
  }

  it("never answers success naming a redemption a repeat replaced at its nonce while the first settle still waited for its receipt: pending, then success naming the replacement that landed", async () => {
    receiptMs = 8_000;
    const { settler } = await erc7710On(payment, ANVIL_2, async (_serialized, send) => {
      const h = await send();
      // The first redemption is held in the pool, below what the blocks being built take.
      chain.pooled ??= new Set([h]);
      return h;
    });
    chain.finalized = 1000n;
    const first = settler.settle(payment);
    await until(() => chain.sent.length === 1 && chain.methods.includes("eth_getTransactionByHash"));
    const held = chain.sent[0]!.hash;
    pastTheHold();
    chain.baseFee = 100_000_000_000n;
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(2);
    const replacement = chain.sent[1]!.hash;
    expect(await first).not.toMatchObject({ success: true, transaction: held });
    expect((await settler.rows()).filter((r) => r.final && r.transaction === held)).toEqual([]);
    // The node drops the replaced one, whose nonce the replacement took. Once that block is finalized, a repeat takes
    // the replaced hash out of the row (one of those signed at its nonce took it) and answers the replacement's
    // success, sending nothing.
    chain.evicted = new Set([held]);
    chain.finalized = undefined;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: replacement, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(2);
  });

  it("never answers a sale success where another sale's redemption took its nonce while its first settle still waited for its receipt, and redeems it by its own transaction on a repeat", async () => {
    receiptMs = 8_000;
    const other = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const { settler } = await erc7710On(payment, ANVIL_2, async (_serialized, send) => {
      const h = await send();
      chain.pooled ??= new Set([h]);
      return h;
    });
    chain.finalized = 1000n;
    const first = settler.settle(payment);
    await until(() => chain.sent.length === 1 && chain.methods.includes("eth_getTransactionByHash"));
    const dropped = chain.sent[0]!.hash;
    // The node drops it from its pool: its nonce is the key's next again, and the head does not go back.
    chain.evicted = new Set([dropped]);
    chain.sent.splice(0, 1);
    chain.deeper = 1n;
    pastTheHold();
    // The same call at the same nonce, under fees the base fee has moved, is other bytes: the other sale's.
    chain.baseFee = 2_000_000_000n;
    const b = await settler.settle(other);
    expect(b).toMatchObject({ success: true });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
    expect(await first).not.toMatchObject({ success: true });
    const rows = await settler.rows();
    expect(rows.find((r) => r.transaction === dropped)?.final).toBe(false);
    // Once the other sale's block is finalized, the first sale's repeat takes its hash out (another took its nonce),
    // and the next redeems it by its own transaction.
    chain.finalized = undefined;
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false });
    pastTheHold();
    const own = await settler.settle(payment);
    expect(own).toMatchObject({ success: true });
    expect(own.transaction).not.toBe(dropped);
    expect(own.transaction).not.toBe(b.transaction);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
  });

  it("never raises the fee again on repeats alone: a held redemption at the node's suggested tip, above the base fee, is not replaced however many settle waits pass", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    chain.withhold = false;
    // Every send held unmined, as a node that holds them for a cause no fee cures.
    const pooled = new Set([first.transaction]);
    chain.pooled = pooled;
    chain.answered = async (method) => {
      if (method === "eth_sendRawTransaction") pooled.add(chain.sent.at(-1)!.hash);
    };
    chain.tip = 2_000_000_000n;
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: chain.sent[1]!.hash });
    for (let i = 0; i < 5; i++) {
      pastTheHold();
      expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    }
    expect(chain.sent).toHaveLength(2);
    expect(parseTransaction(chain.sent[1]!.raw).maxPriorityFeePerGas).toBe(2_000_000_000n);
  });

  it("names a replacement in the row before it reaches the node, and sends none where its naming fails", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    chain.baseFee = 100_000_000_000n;
    // The naming write fails: nothing is sent.
    naming.before = async () => {
      naming.before = undefined;
      throw new Error("the store call failed");
    };
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: first.transaction });
    expect(chain.sent).toHaveLength(1);
    // Named, then sent: the row names it when the send reaches the node.
    let atSend: RecordRow[] | undefined;
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction" && atSend === undefined) atSend = await settler.rows();
    };
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    expect(atSend!.map((r) => r.transaction)).toEqual([chain.sent[1]!.hash]);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
  });

  for (const [failure, fail] of [
    ["the send fails before it reaches the node", () => (chain.unreached = 1)],
    [
      "the node refuses it as an underpriced replacement",
      () => {
        let once = true;
        chain.hook = async (method) => {
          if (method === "eth_sendRawTransaction" && once) {
            once = false;
            throw new Error("replacement transaction underpriced");
          }
        };
      },
    ],
  ] as const) {
    it(`replaces a held redemption again on a later repeat where its replacement was never held (${failure}), and one lands`, async () => {
      const { settler } = await erc7710On(payment);
      chain.withhold = true;
      const first = await settler.settle(payment);
      expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
      const original = first.transaction;
      chain.withhold = false;
      chain.pooled = new Set([original]);
      // The base fee passes the held cap, and stays above it.
      chain.baseFee = 100_000_000_000n;
      fail();
      expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
      expect(chain.sent.map((t) => t.hash)).toEqual([original]);
      // The node takes the next replacement and drops the original from its pool.
      chain.hook = undefined;
      chain.answered = async (method) => {
        if (method === "eth_sendRawTransaction") chain.evicted = new Set([original]);
      };
      const again = await settler.settle(payment);
      expect(chain.sent).toHaveLength(2);
      const [held, replacement] = [parseTransaction(chain.sent[0]!.raw), parseTransaction(chain.sent[1]!.raw)];
      expect(replacement.nonce).toBe(held.nonce);
      expect(replacement.data).toBe(held.data);
      expect(replacement.maxFeePerGas! >= 2n * chain.baseFee).toBe(true);
      expect(replacement.maxPriorityFeePerGas! > held.maxPriorityFeePerGas!).toBe(true);
      // That repeat reads the replacement the row names once it is sent: the node mined it, and it is the success.
      expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
      expect(await settler.settle(payment)).toMatchObject({ transaction: chain.sent[1]!.hash });
      expect(chain.sent).toHaveLength(2);
      // Exactly one landed: the replacement; the original was never mined.
      expect(chain.sent.filter((t) => chain.pooled?.has(t.hash) !== true && chain.evicted?.has(t.hash) !== true).map((t) => t.hash)).toEqual([chain.sent[1]!.hash]);
      expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, chain.sent[1]!.hash]]);
    });
  }

  it("where the node refuses every replacement of a held redemption, answers each repeat after the first naming the transaction it holds, tries the same replacement at the same nonce, and sends nothing else", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    const tried: Hex[] = [];
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") {
        tried.push(params[0] as Hex);
        throw new Error("replacement transaction underpriced");
      }
    };
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    for (let i = 0; i < 3; i++) {
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: original, network: NETWORK });
    }
    // Every repeat tried the one replacement again, at the held one's nonce: its fees follow the node's, not the repeats.
    expect(tried).toHaveLength(4);
    expect(new Set(tried.map((t) => keccak256(t))).size).toBe(1);
    expect(parseTransaction(tried[0]!).nonce).toBe(parseTransaction(chain.sent[0]!.raw).nonce);
    expect(chain.sent.map((t) => t.hash)).toEqual([original]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, original]]);
  });

  it("names in the row the replacement the node holds where its send failed and it reached the node later", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    let late: Hex | undefined;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction" && late === undefined) {
        late = params[0] as Hex;
        throw new Error("the gateway failed");
      }
    };
    await settler.settle(payment);
    chain.hook = undefined;
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([original]);
    // The replacement reaches the node after all: it holds that one, unmined, and drops the original.
    const pooled = new Set([keccak256(late!)]);
    chain.pooled = pooled;
    chain.evicted = new Set([original]);
    await (signer as unknown as { sendRawTransaction(r: { serializedTransaction: Hex }): Promise<Hex> }).sendRawTransaction({ serializedTransaction: late! });
    chain.baseFee = 1_000_000_000n;
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(2);
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([keccak256(late!)]);
    // Nothing more was sent for it: the node holds the replacement, and nothing is signed after it.
    expect(chain.sent).toHaveLength(2);
  });

  // A pending answer names what the row names when it is given, and the read of that settle is of that transaction.
  it("answers the repeat whose replacement's send failed naming the redemption the node holds, which the row names again", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    chain.hook = async (method) => {
      if (method === "eth_sendRawTransaction") throw new Error("replacement transaction underpriced");
    };
    const answer = await settler.settle(payment);
    chain.hook = undefined;
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([original]);
    expect(answer).toEqual({ success: false, errorReason: "settlement_pending", transaction: original, network: NETWORK });
  });

  it("answers the repeat that finds a replacement whose send failed held by the node naming that replacement, which the row then names", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    let late: Hex | undefined;
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction" && late === undefined) {
        late = params[0] as Hex;
        throw new Error("the gateway failed");
      }
    };
    await settler.settle(payment);
    chain.hook = undefined;
    chain.pooled = new Set([keccak256(late!)]);
    chain.evicted = new Set([original]);
    await (signer as unknown as { sendRawTransaction(r: { serializedTransaction: Hex }): Promise<Hex> }).sendRawTransaction({ serializedTransaction: late! });
    chain.baseFee = 1_000_000_000n;
    const answer = await settler.settle(payment);
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([keccak256(late!)]);
    expect(answer).toEqual({ success: false, errorReason: "settlement_pending", transaction: keccak256(late!), network: NETWORK });
  });

  it("answers the repeat whose replacement the node takes, after an earlier send of it failed, naming that replacement, which the row names", async () => {
    const { settler } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    const pooled = new Set([original]);
    chain.pooled = pooled;
    chain.baseFee = 100_000_000_000n;
    let refused = false;
    chain.hook = async (method, params) => {
      if (method !== "eth_sendRawTransaction") return;
      if (!refused) {
        refused = true;
        throw new Error("insufficient funds for gas * price + value");
      }
      // Taken: the node holds the replacement unmined in place of the original.
      pooled.add(keccak256(params[0] as Hex));
    };
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const answer = await settler.settle(payment);
    chain.hook = undefined;
    const replacement = chain.sent.at(-1)!.hash;
    expect(replacement).not.toBe(original);
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([replacement]);
    expect(answer).toEqual({ success: false, errorReason: "settlement_pending", transaction: replacement, network: NETWORK });
  });

  it("keeps every replacement it signed named in the row where the node refuses each and the signer's signatures differ each time: six names after five refusals", async () => {
    const { settler, signer } = await erc7710On(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    const original = first.transaction;
    chain.withhold = false;
    chain.pooled = new Set([original]);
    chain.baseFee = 100_000_000_000n;
    // The key signs each request with fresh randomness mixed into its nonce (RFC 6979 with extra entropy), as a signer
    // that draws its own k does: the same request, signed twice, gives two transactions.
    const key = signer as unknown as { signTransaction(r: object): Promise<Hex> };
    const deterministic = key.signTransaction.bind(key);
    key.signTransaction = async (r) => {
      const { r: _r, s: _s, v: _v, yParity: _y, ...unsigned } = parseTransaction(await deterministic(r)) as Record<string, unknown>;
      const sig = secp256k1.sign(hexToBytes(keccak256(serializeTransaction(unsigned as never))), hexToBytes(ANVIL_2), { prehash: false, extraEntropy: true, format: "recovered" });
      return serializeTransaction(unsigned as never, { r: bytesToHex(sig.slice(1, 33)), s: bytesToHex(sig.slice(33)), yParity: sig[0]! });
    };
    const tried: Hex[] = [];
    chain.hook = async (method, params) => {
      if (method === "eth_sendRawTransaction") {
        tried.push(params[0] as Hex);
        throw new Error("replacement transaction underpriced");
      }
    };
    for (let i = 0; i < 5; i++) {
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: original, network: NETWORK });
    }
    chain.hook = undefined;
    expect(new Set(tried.map((t) => keccak256(t))).size).toBe(5);
    // Each refused replacement stays named: one of them may have reached a node the settler did not ask.
    const [claim] = await settler.claims();
    expect(claim!.sent).toHaveLength(6);
    expect(new Set(claim!.sent).size).toBe(6);
    expect((await settler.rows()).map((r) => r.transaction)).toEqual([original]);
  });

  it("reads a held legacy redemption's tip as its gas price above the base fee: not replaced while that meets the node's suggestion, and replaced once the suggestion passes it, with a tip above its gas price", async () => {
    const manager = (payment.payload as { delegationManager: string }).delegationManager;
    chain = chainOf(NOW, [payment.accepted.asset, manager]);
    chain.logsOf = redemptionLogs;
    node = await evmNode(chain);
    const signer = gasKey(node.url, ANVIL_2);
    const account = privateKeyToAccount(ANVIL_2);
    const GAS_PRICE = 3_000_000_000n;
    let legacy = true;
    const own = {
      ...signer,
      // The first redemption signed as a legacy transaction, as an operator's key that signs legacy transactions does.
      async signTransaction(r: Parameters<typeof signer.signTransaction>[0]): Promise<Hex> {
        if (!legacy) return signer.signTransaction(r);
        legacy = false;
        return account.signTransaction({ type: "legacy", chainId: 84532, nonce: chain.sent.length, gas: 300_000n, gasPrice: GAS_PRICE, to: r.to, data: r.data });
      },
    };
    settler = await settlerOf({
      evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own }],
    });
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(parseTransaction(chain.sent[0]!.raw).type).toBe("legacy");
    chain.withhold = false;
    chain.pooled = new Set([first.transaction]);
    // Base fee 1 gwei: its tip is 2 gwei, above the 1 gwei the node suggests. A whole settle wait later: nothing.
    chain.tip = 1_000_000_000n;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    // The node suggests 2.5 gwei, above its 2 gwei tip and below its 3 gwei price: replaced a whole settle wait later, its
    // tip above the gas price, so that it pays more per gas at any base fee.
    chain.tip = 2_500_000_000n;
    pastTheHold();
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    const replacement = parseTransaction(chain.sent[1]!.raw);
    expect(replacement.nonce).toBe(parseTransaction(chain.sent[0]!.raw).nonce);
    expect(replacement.maxPriorityFeePerGas! > GAS_PRICE).toBe(true);
    expect(replacement.maxFeePerGas! >= 2n * 1_000_000_000n + replacement.maxPriorityFeePerGas!).toBe(true);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
  });

  it("reads on by the hash a send the node answered with a JSON-RPC error, which does not show it took nothing, and sends the same bytes again on a repeat past the hold", async () => {
    const { settler } = await erc7710On(payment);
    chain.refuse = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(first.transaction).toMatch(/^0x[0-9a-f]{64}$/);
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
  });

  it("redeems a sale once where a settle's hold lapses before it names its redemption, while a settle that took the claim from it redeems the sale", async () => {
    const { settler } = await erc7710On(payment);
    // The delegation carries no caveat: every redemption the node is sent transfers, as a reusable delegation's does.
    chain.nonces = true;
    // The first settle's own simulation refuses, so nothing is named or sent, and the claim stays: a repeat takes it.
    const simulations = () => chain.methods.filter((m) => m === "eth_simulateV1").length;
    chain.simulate = (to, input) => ({ ok: simulations() !== 2, logs: redemptionLogs(to, input) ?? [] });
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction" });
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    // A takes the claim, and stops at its check before its settle sends: its hold lapses. The clock the hold is read
    // by moves on, and the request's own deadline does not, as on a second settler whose clock runs ahead.
    let reached!: () => void;
    const aWaits = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const aGoes = new Promise<void>((r) => (go = r));
    let armed = true;
    chain.hook = async (method) => {
      if (armed && method === "eth_getCode") {
        armed = false;
        reached();
        await aGoes;
      }
    };
    const a = settler.settle(payment);
    await aWaits;
    pastTheHold();
    // B takes the claim from A and redeems the sale.
    const b = await settler.settle(payment);
    expect(b).toMatchObject({ success: true, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([b.transaction]);
    // A goes on: the claim is no longer its own, so it sends nothing.
    go();
    const first = await a;
    chain.hook = undefined;
    expect(first.success).toBe(false);
    expect(chain.sent.map((t) => t.hash)).toEqual([b.transaction]);
    expect(chain.sent.filter((t) => t.to === (payment.payload as { delegationManager: string }).delegationManager.toLowerCase())).toHaveLength(1);
  });

  for (const [branch, why] of [
    ["mark-lost", "finds the mark another settle's"],
    ["store-failure", "fails to keep the bytes in its state"],
  ] as const) {
    it(`keeps the owner record of a redemption where a settle that signed the same bytes as the settle that took the claim from it ${why}, so another sale signing those bytes at the same nonce sends nothing of its own, and each sale ends on its own transaction (${branch})`, async () => {
      const { settler } = await erc7710On(payment);
      // A takes the claim and the mark, and stops inside its own simulation past its hold.
      let reached!: () => void;
      const aWaits = new Promise<void>((r) => (reached = r));
      let go!: () => void;
      const aGoes = new Promise<void>((r) => (go = r));
      let simulations = 0;
      chain.hook = async (method) => {
        // The first simulation is /settle's check before the claim; the second is the module's own, after its mark.
        if (method === "eth_simulateV1" && ++simulations === 2) {
          reached();
          await aGoes;
        }
      };
      const a = settler.settle(payment);
      await aWaits;
      pastTheHold();
      // B takes the claim and the lapsed mark, signs T, owns it, names it and sends it, and the send never reaches the
      // node.
      chain.unreached = 1;
      const b = await settler.settle(payment);
      expect(b).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
      expect(chain.sent).toHaveLength(0);
      const t = b.transaction;
      // A goes on and signs the same bytes T at the same nonce; then its mark is B's, or its store call fails.
      let failing = branch === "store-failure";
      store.before = async (call, key) => {
        if (failing && call === "set" && key.startsWith("signed:")) {
          failing = false;
          throw new Error("the store call failed");
        }
      };
      go();
      expect((await a).success).toBe(false);
      store.before = undefined;
      expect(chain.sent).toHaveLength(0);
      // Past B's mark, sale S2 (another H, the same price) signs T at the same nonce: T is S's, which S's row names, so
      // S2 sends T for S and nothing of its own.
      pastTheHold();
      const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
      expect(await settler.settle(second)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
      expect(chain.sent.map((x) => x.hash)).toEqual([t]);
      // S's repeat is answered by T, and S2's repeat is redeemed by its own transaction.
      pastTheHold();
      expect(await settler.settle(payment)).toEqual({ success: true, transaction: t, network: NETWORK, payer: delegator });
      const own = await settler.settle(second);
      expect(own).toMatchObject({ success: true, network: NETWORK, payer: delegator });
      expect(own.transaction).not.toBe(t);
      expect(chain.sent.map((x) => x.hash)).toEqual([t, own.transaction]);
      expect((await settler.rows()).map((r) => [r.final, r.transaction]).sort()).toEqual([[true, t], [true, own.transaction]].sort());
    });
  }

  it("answers unexpected_settle_error, nothing sent, where the module's own store call fails before the send, and redeems the sale on a repeat", async () => {
    const { settler } = await erc7710On(payment);
    let failing = true;
    store.before = async (call, key) => {
      if (failing && call === "set" && key.startsWith("signed:")) {
        failing = false;
        throw new Error("the store call failed");
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    const again = await settler.settle(payment);
    expect(again).toEqual({ success: true, transaction: chain.sent[0]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
  });

  it("answers unexpected_settle_error, nothing sent, where the signer fails to sign because the node failed its gas estimate, and redeems the sale on a repeat", async () => {
    const { settler } = await erc7710On(payment);
    let failing = true;
    chain.hook = async (method) => {
      if (failing && method === "eth_estimateGas") {
        failing = false;
        throw new Error("the node timed out");
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(0);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: chain.sent[0]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
  });

  it("answers unexpected_settle_error where a send fails and the node then shows another transaction of the key took its nonce, and redeems the sale by its own transaction on a repeat", async () => {
    let other: Hex | undefined;
    const { settler, signer } = await erc7710On(payment, ANVIL_2, async (_serialized, send) => {
      if (other !== undefined) return send();
      // The key's other transaction takes the nonce first, and the send is refused.
      other = await (signer as unknown as { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
      throw new Error("nonce too low");
    });
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([other]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
    pastTheHold();
    const again = await settler.settle(payment);
    expect(again).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(2);
  });

  it("leaves the row naming a redemption that a settle whose naming the claim's fencing number refused signed in the same bytes as the settle that took the claim from it, so the sale is redeemed once", async () => {
    const { settler } = await erc7710On(payment);
    chain.nonces = true;
    // The first settle's own simulation refuses, so nothing is named or sent, and the claim stays.
    const simulations = () => chain.methods.filter((m) => m === "eth_simulateV1").length;
    chain.simulate = (to, input) => ({ ok: simulations() !== 2, logs: redemptionLogs(to, input) ?? [] });
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction" });
    pastTheHold();
    // A takes the claim and signs its redemption; its naming write is held back, past its hold.
    let reached!: () => void;
    const aWaits = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const aGoes = new Promise<void>((r) => (go = r));
    naming.before = async () => {
      reached();
      await aGoes;
    };
    const a = settler.settle(payment);
    await aWaits;
    pastTheHold();
    // B takes the claim from A and signs at the same nonce the same bytes; it names and sends them, and the node holds
    // them unmined.
    chain.withhold = true;
    const b = await settler.settle(payment);
    expect(b).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(1);
    const landed = chain.sent[0]!.hash;
    expect(b.transaction).toBe(landed);
    // A's naming is refused by the fence: A sends nothing, and the row still names B's transaction, which A also signed.
    go();
    expect((await a).success).toBe(false);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, landed]]);
    // Once mined, the repeat is success naming it, and nothing more is sent.
    chain.withhold = false;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: landed, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
  });

  it("keeps the name another settle wrote where a settle that no longer holds the claim takes back its own failed naming of the same bytes, so the sale is redeemed once", async () => {
    const { settler } = await erc7710On(payment);
    chain.nonces = true;
    // The first settle's own simulation refuses, so nothing is named or sent, and the claim stays.
    const simulations = () => chain.methods.filter((m) => m === "eth_simulateV1").length;
    chain.simulate = (to, input) => ({ ok: simulations() !== 2, logs: redemptionLogs(to, input) ?? [] });
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction" });
    pastTheHold();
    // A takes the claim and signs its redemption; its naming write is held back past its hold, then fails in the store.
    let reached!: () => void;
    const aWaits = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const aGoes = new Promise<void>((r) => (go = r));
    naming.before = async () => {
      reached();
      await aGoes;
      throw new Error("the store call failed");
    };
    const a = settler.settle(payment);
    await aWaits;
    pastTheHold();
    // B takes the claim from A and signs at the same nonce the same bytes; it names and sends them, and the node holds
    // them unmined.
    chain.withhold = true;
    const b = await settler.settle(payment);
    expect(b).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const landed = chain.sent[0]!.hash;
    expect(b.transaction).toBe(landed);
    // A's naming fails: A sends nothing, and its take-back of the same transaction leaves B's name in the row.
    go();
    expect((await a).success).toBe(false);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, landed]]);
    // Once mined, the repeat is success naming B's transaction, and no second redemption is signed or sent.
    chain.withhold = false;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: landed, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
  });

  it("keeps the name another settle wrote where a settle's naming write of the same bytes outlasts its request's deadline and that settle takes its naming back, so the sale is redeemed once", async () => {
    const { settler } = await erc7710On(payment);
    chain.nonces = true;
    // The first settle's own simulation refuses, so nothing is named or sent, and the claim stays.
    const simulations = () => chain.methods.filter((m) => m === "eth_simulateV1").length;
    chain.simulate = (to, input) => ({ ok: simulations() !== 2, logs: redemptionLogs(to, input) ?? [] });
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "invalid_transaction" });
    pastTheHold();
    // A takes the claim and signs its redemption; its naming write is held back, past its hold and its deadline.
    let reached!: () => void;
    const aWaits = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const aGoes = new Promise<void>((r) => (go = r));
    naming.before = async () => {
      reached();
      await aGoes;
    };
    const a = settler.settle(payment);
    await aWaits;
    pastTheHold();
    // B takes the claim from A and signs at the same nonce the same bytes; it names and sends them, and the node holds
    // them unmined.
    chain.withhold = true;
    const b = await settler.settle(payment);
    expect(b).toMatchObject({ success: false, errorReason: "settlement_pending" });
    const landed = chain.sent[0]!.hash;
    expect(b.transaction).toBe(landed);
    // A's naming call times out at its deadline and A takes its naming back: B's name stays. A's held write then reaches
    // the store, where the claim's fencing number is B's.
    expect(await a).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    go();
    await new Promise((r) => setTimeout(r, 200));
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, landed]]);
    chain.withhold = false;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: landed, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([landed]);
  });
});

describe("x402/exact/eip155/erc7710: one redemption in flight per root delegator", () => {
  // The two vectors are two delegations of one delegator, through two managers: the reference DelegationManager (salt
  // H) and another.
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
  const delegator = getAddress((unsalted.payload as { delegator: Hex }).delegator);

  it("holds a sale through one delegation while another delegation of the same delegator has a redemption unmined, and sends nothing where the simulation then shows the delegator's balance spent", async () => {
    expect(getAddress((salted.payload as { delegator: Hex }).delegator)).toBe(delegator);
    const { settler } = await erc7710On(unsalted, ANVIL_2, undefined, [(salted.payload as { delegationManager: string }).delegationManager]);
    // The delegator holds the price once: once a redemption is mined, every simulation of another reverts.
    chain.simulate = (to, input) => (chain.sent.length > 0 && !chain.withhold ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.withhold = true;
    const first = await settler.settle(unsalted);
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
    expect(await settler.verify(salted)).toEqual({ isValid: true, payer: delegator });
    const waiting = settler.settle(salted);
    await new Promise((r) => setTimeout(r, 600));
    expect(chain.sent).toHaveLength(1);
    chain.withhold = false;
    expect(await waiting).toEqual({ success: false, errorReason: "invalid_transaction", transaction: "", network: NETWORK, payer: delegator });
    expect(chain.sent).toHaveLength(1);
    expect(await settler.settle(unsalted)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
  });
});

describe("x402/exact/eip155/erc7710: a repeat sends its kept bytes again only under the mark", () => {
  const payment = agreedPayment(UNSALTED);
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const pastTheHold = () => vi.setSystemTime(Date.now() + 60_000);

  it("does not send a sale's kept redemption again while another sale under the same root delegator holds the mark, so with one use left one redemption is sent", async () => {
    const { settler } = await erc7710On(payment);
    // One use left: the first redemption mined transfers, and any later one reverts. Each simulation below is made
    // before any redemption is mined, so it shows the transfer.
    let landed = 0;
    chain.logsOf = (to, input) => (landed++ === 0 ? redemptionLogs(to, input) : undefined);
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    // Sale 1's send never reaches the node.
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    expect(chain.sent).toHaveLength(0);
    pastTheHold();
    // Sale 2 takes the lapsed mark, and its simulation, which shows the transfer, is held back.
    let reached!: () => void;
    const twoWaits = new Promise<void>((r) => (reached = r));
    let go!: () => void;
    const twoGoes = new Promise<void>((r) => (go = r));
    let simulations = 0;
    chain.hook = async (method) => {
      if (method === "eth_simulateV1" && ++simulations === 2) {
        reached();
        await twoGoes;
      }
    };
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const two = settler.settle(second);
    await twoWaits;
    // Sale 1's repeat finds sale 2's mark standing: its kept bytes are not sent, and it stays pending.
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(0);
    // Sale 2 signs at the key's next nonce the same bytes as sale 1, which are sale 1's: under the mark it holds it
    // sends them for sale 1, once, and nothing of its own.
    go();
    expect(await two).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    chain.hook = undefined;
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
    // Sale 1's repeat is answered by them, and sale 2's simulation then shows the use spent.
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    chain.simulate = (to, input) => (chain.sent.length > 0 ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
    expect(await settler.settle(second)).toMatchObject({ success: false, errorReason: "invalid_transaction", transaction: "", network: NETWORK });
    expect(chain.sent.map((t) => t.hash)).toEqual([first.transaction]);
  });
});

describe("x402/exact/eip155/erc7710: a named redemption that mined and reverted", () => {
  const payment = agreedPayment(UNSALTED);
  const retired = { success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK };

  // A revert moved nothing and consumed nothing, the delegation left usable, and the level holds no single-use value:
  // lcp's lookup of the named redemption answers it `pending`, `search-incomplete` (the profile, rule 8; read-status rules
  // 12, 20 and 23), so the sale is never answered failed by it. Once the finalized chain shows it reverted, it took its
  // nonce and can never pay the sale: the module retires it (its resend answers `gone`), sending nothing on that repeat,
  // and the next repeat, finding the row naming nothing, redeems the sale by a transaction of its own.
  it("answers settlement_pending naming it while its block is above the finalized one, retires it once the finalized chain shows it reverted, and redeems the sale by its own transaction on the next repeat", async () => {
    const { settler } = await erc7710On(payment);
    // The simulation shows the transfer; the redemption the node mines reverts.
    const executes = chain.logsOf;
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    chain.withhold = true;
    const first = await settler.settle(payment);
    const tx = chain.sent[0]!.hash;
    const pending = { success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK };
    expect(first).toEqual(pending);
    chain.withhold = false;
    // Mined above the node's finalized block.
    chain.finalized = 1000n;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual(pending);
    // At the finalized block: retired, nothing sent on that repeat.
    chain.finalized = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual(retired);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
    expect(chain.sent).toHaveLength(1);
    // The next repeat redeems the sale by its own transaction, which executes.
    chain.logsOf = executes;
    vi.setSystemTime(Date.now() + 60_000);
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    expect(again).toMatchObject({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK });
  });

  it("retires a reverted named redemption of the salt level once the finalized chain shows it, and redeems the sale by its own transaction on the next repeat", async () => {
    const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
    const { settler } = await erc7710On(salted);
    const executes = chain.logsOf;
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    const first = await settler.settle(salted);
    const tx = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(salted)).toEqual(retired);
    expect(chain.sent).toHaveLength(1);
    chain.logsOf = executes;
    vi.setSystemTime(Date.now() + 60_000);
    const again = await settler.settle(salted);
    expect(chain.sent).toHaveLength(2);
    expect(again).toMatchObject({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK });
  });

  it("answers its own settle settlement_pending naming it where the receipt it waits for is reverted at the finalized block, retires it on the repeat, and redeems the sale on the next", async () => {
    const { settler } = await erc7710On(payment);
    const executes = chain.logsOf;
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    const first = await settler.settle(payment);
    const tx = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual(retired);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
    chain.logsOf = executes;
    vi.setSystemTime(Date.now() + 60_000);
    const again = await settler.settle(payment);
    expect(chain.sent).toHaveLength(2);
    expect(again).toMatchObject({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK });
  });
});

describe("x402/exact/eip155/erc7710: each sale through a delegation is its own row", () => {
  const payment = agreedPayment(UNSALTED);
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);

  it("redeems a second sale (another H) through the delegation one sale already redeemed, and answers the same sale again from its row", async () => {
    const { settler } = await erc7710On(payment);
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: true });
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    expect(await settler.verify(second)).toEqual({ isValid: true, payer: delegator });
    const settled = await settler.settle(second);
    expect(settled).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(settled.transaction).not.toBe(first.transaction);
    expect(await settler.settle(second)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: settled.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(2);
    expect(await settler.rows()).toHaveLength(2);
  });
});

describe("x402/exact/eip155/erc7710: another sale's mark stands until a fact the node shows ends it, whatever its age", () => {
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
  const managerOf = (p: PaymentPayload) => (p.payload as { delegationManager: string }).delegationManager;
  const delegator = getAddress((unsalted.payload as { delegator: Hex }).delegator);

  // Two sales sharing a limit of one: one delegation with one use left (the level that signs no H, two sales by their
  // H), and two delegations of one delegator who holds the price once (each level first).
  for (const [shape, first, second] of [
    ["one delegation with one use left, the level that signs no H", unsalted, anotherSale(unsalted, `0x${"ab".repeat(32)}`)],
    ["two delegations of one delegator who holds the price once, the level that signs no H first", unsalted, salted],
    ["two delegations of one delegator who holds the price once, the salt level first", salted, unsalted],
  ] as const) {
    it(`sends nothing for the other sale while the first sale's redemption waits unmined past the settle wait and the node finds nothing by its hash, so nothing reverts (${shape})`, async () => {
      const { settler } = await erc7710On(first, ANVIL_2, undefined, [managerOf(second)]);
      // The limit of one: once a redemption is mined, every simulation of another reverts; a second one mined reverts.
      let landed = 0;
      chain.logsOf = (to, input) => (landed++ === 0 ? redemptionLogs(to, input) : undefined);
      chain.simulate = (to, input) => (chain.sent.length > 0 && !chain.withhold ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
      // No block is mined: the first sale's redemption waits in the node's pool.
      chain.withhold = true;
      const one = await settler.settle(first);
      const tx = chain.sent[0]!.hash;
      expect(one).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
      // Past the settle wait, with no block mined, the node answers nothing to lookups by that hash.
      vi.setSystemTime(Date.now() + 60_000);
      chain.unfound = new Set([tx]);
      expect(await settler.settle(second)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
      expect(chain.sent.map((t) => t.hash)).toEqual([tx]);
      // One block: the first sale's redemption is mined, and the other sale's simulation then shows the limit spent.
      chain.withhold = false;
      chain.unfound = undefined;
      vi.setSystemTime(Date.now() + 60_000);
      // On the salt level the repeat's read is lcp's search for H, which the stub's logs do not carry: named, not sent again.
      const again = await settler.settle(first);
      if (first === unsalted) expect(again).toEqual({ success: true, transaction: tx, network: NETWORK, payer: delegator });
      else expect(again).toMatchObject({ transaction: tx });
      expect(await settler.settle(second)).toMatchObject({ success: false, errorReason: "invalid_transaction", transaction: "" });
      expect(chain.sent.map((t) => t.hash)).toEqual([tx]);
    });
  }
});

describe("x402/exact/eip155/erc7710: a mark naming a replacement ends when the redemption it replaced is mined", () => {
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");

  it("lets another sale of the same delegator simulate as soon as the node shows the first of two redemptions at one nonce mined, though the replacement the mark names is shown nowhere and the finalized block is behind", async () => {
    const { settler } = await erc7710On(unsalted, ANVIL_2, undefined, [(salted.payload as { delegationManager: string }).delegationManager]);
    // The redemption waits in the pool, its fee cap below the base fee: a repeat replaces it at the same nonce, and the
    // mark names the replacement.
    chain.withhold = true;
    const first = await settler.settle(unsalted);
    const original = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: original, network: NETWORK });
    chain.baseFee = 100_000_000_000n;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(unsalted)).toMatchObject({ errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(2);
    const replacement = chain.sent[1]!.hash;
    expect(parseTransaction(chain.sent[1]!.raw).nonce).toBe(parseTransaction(chain.sent[0]!.raw).nonce);
    // The original is mined; the node dropped the replacement, found by no hash; the finalized block is below both.
    chain.evicted = new Set([replacement]);
    chain.sent.splice(1, 1);
    chain.withhold = false;
    chain.baseFee = undefined;
    chain.finalized = 900n;
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    vi.setSystemTime(Date.now() + 60_000);
    const two = await settler.settle(salted);
    expect(two).toMatchObject({ success: true });
  });

  it("lets another sale of the same delegator simulate on the receipt of the first of two redemptions at one nonce, where the node's count at its latest block cannot be read", async () => {
    const { settler } = await erc7710On(unsalted, ANVIL_2, undefined, [(salted.payload as { delegationManager: string }).delegationManager]);
    chain.withhold = true;
    const first = await settler.settle(unsalted);
    const original = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: original, network: NETWORK });
    chain.baseFee = 100_000_000_000n;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(unsalted)).toMatchObject({ errorReason: "settlement_pending" });
    expect(chain.sent).toHaveLength(2);
    const replacement = chain.sent[1]!.hash;
    // The original is mined and its receipt shown; the node dropped the replacement; the finalized block is below both.
    chain.evicted = new Set([replacement]);
    chain.sent.splice(1, 1);
    chain.withhold = false;
    chain.baseFee = undefined;
    chain.finalized = 900n;
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    // The gas key's count at the node's latest block cannot be read (an endpoint behind a gateway that fails that call).
    chain.hook = async (method, params) => {
      if (method === "eth_getTransactionCount" && params[1] === "latest") throw new Error("the count at latest is unavailable");
    };
    vi.setSystemTime(Date.now() + 60_000);
    const two = await settler.settle(salted);
    expect(two).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(2);
  });
});

describe("x402/exact/eip155/erc7710: a mark passes on from a redemption the node does not hold only at its own nonce", () => {
  // Two delegations of one delegator, whose calls differ, so that signed at one nonce they are two transactions.
  const payment = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);

  /** The settler as `erc7710On` makes it, the erc7710 module's signer signing through `sign`. */
  let signer: { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> };
  async function signingThrough(sign: (request: Record<string, unknown>, signTransaction: (r: never) => Promise<Hex>) => Promise<Hex>): Promise<Settler> {
    const manager = (payment.payload as { delegationManager: string }).delegationManager;
    chain = chainOf(NOW, [payment.accepted.asset, manager, (salted.payload as { delegationManager: string }).delegationManager]);
    chain.logsOf = redemptionLogs;
    node = await evmNode(chain);
    const key = gasKey(node.url, ANVIL_2);
    signer = key as unknown as typeof signer;
    const own = { ...key, signTransaction: (r: Record<string, unknown>) => sign(r, key.signTransaction as never) };
    settler = await settlerOf({
      evm: [{ network: NETWORK, rpc: node.url, signer: key, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
    });
    return settler;
  }

  for (const [why, shift] of [
    ["signed at that nonce, so that of the two one can land", 0],
    ["and sends nothing for it where the signer signs at another nonce", 1],
  ] as const) {
    it(`passes the mark of a redemption whose send never reached the node, its nonce still the key's next, to another sale ${why}`, async () => {
      const requests: Record<string, unknown>[] = [];
      const settler = await signingThrough(async (r, sign) => {
        requests.push(r);
        // The other sale's settle and its first repeat are signed at another nonce than the one asked.
        return sign(((requests.length === 2 || requests.length === 3) && shift > 0 ? { ...r, nonce: Number(r["nonce"]) + shift } : r) as never);
      });
      chain.simulate = (to, input) => (chain.sent.length > 0 ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
      chain.unreached = 1;
      const first = await settler.settle(payment);
      expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
      vi.setSystemTime(Date.now() + 60_000);
      const two = await settler.settle(salted);
      expect(requests[1]).toMatchObject({ nonce: 0 });
      if (shift === 0) {
        expect(two).toEqual({ success: true, transaction: chain.sent[0]!.hash, network: NETWORK, payer: delegator });
        expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
      } else {
        expect(two).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
        expect(chain.sent).toHaveLength(0);
        // Nothing was sent, so the mark still names that nonce: the sale's repeat asks for it again.
        vi.setSystemTime(Date.now() + 60_000);
        expect(await settler.settle(salted)).toMatchObject({ errorReason: "unexpected_settle_error", transaction: "" });
        expect(requests[2]).toMatchObject({ nonce: 0 });
        expect(chain.sent).toHaveLength(0);
        // Another transaction of the gas key takes that nonce and is mined: the mark binds no more, and the sale's
        // next repeat is signed at the key's next nonce and redeemed.
        await signer.sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
        chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
        vi.setSystemTime(Date.now() + 60_000);
        const three = await settler.settle(salted);
        expect(requests[3]).not.toHaveProperty("nonce");
        expect(three).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
      }
    });
  }

  it("lets another sale take a mark that lapsed naming a nonce once a mined transaction of the key took it, signed at the key's next nonce", async () => {
    const requests: Record<string, unknown>[] = [];
    const settler = await signingThrough(async (r, sign) => {
      requests.push(r);
      return sign((requests.length === 2 ? { ...r, nonce: Number(r["nonce"]) + 1 } : r) as never);
    });
    chain.unreached = 1;
    expect(await settler.settle(payment)).toMatchObject({ errorReason: "settlement_pending" });
    vi.setSystemTime(Date.now() + 60_000);
    // Sale B takes the mark naming nonce 0, is signed at 1, and sends nothing: the mark lapses naming 0.
    expect(await settler.settle(salted)).toMatchObject({ errorReason: "unexpected_settle_error", transaction: "" });
    expect(requests[1]).toMatchObject({ nonce: 0 });
    // Another transaction of the gas key takes nonce 0 and is mined.
    await signer.sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
    // Sale C, a third sale under the same root delegator: the lapsed mark has ended, and C is signed at the key's next.
    vi.setSystemTime(Date.now() + 60_000);
    const third = await settler.settle(anotherSale(payment, `0x${"cd".repeat(32)}`));
    expect(requests.at(-1)).not.toHaveProperty("nonce");
    expect(third).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
  });
});

describe("x402/exact/eip155/erc7710: the mark is judged by the key that signed the redemption it names", () => {
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
  // Anvil's published development account 3: a gas key the settler moves to after signing with account 2.
  const ANVIL_3 = "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";

  it("keeps a mark standing whose redemption, signed by a key the settler no longer signs with, the node holds unmined, though the settler's key's count has passed that nonce; and ends it once that redemption is mined", async () => {
    chain = chainOf(NOW, [unsalted.accepted.asset, (unsalted.payload as { delegationManager: string }).delegationManager, (salted.payload as { delegationManager: string }).delegationManager]);
    chain.logsOf = redemptionLogs;
    node = await evmNode(chain);
    // The settler's key is account 2, the leaves' delegate; sale A's redemption was signed by account 3, the key it
    // signed with before.
    const now = gasKey(node.url, ANVIL_2);
    const before = gasKey(node.url, ANVIL_3);
    let signs = 0;
    const own = { ...now, signTransaction: (r: never) => (signs++ === 0 ? before : now).signTransaction(r) };
    settler = await settlerOf({
      evm: [{ network: NETWORK, rpc: node.url, signer: now, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
    });
    chain.withhold = true;
    const one = await settler.settle(unsalted);
    const tx = chain.sent[0]!.hash;
    expect(one).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    expect(chain.sent[0]!.from).toBe(before.getAddresses()[0]!.toLowerCase());
    // The node holds it unmined while it mines every other; account 2's own transaction at its nonce 0 is mined.
    chain.pooled = new Set([tx]);
    chain.withhold = false;
    await (now as unknown as { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
    // Sale B, under the same root delegator: sale A's mark stands, and nothing is sent.
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(salted)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect(chain.sent).toHaveLength(2);
    // Sale A's redemption is mined: its receipt ends the mark, and sale B is redeemed.
    chain.pooled = undefined;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(salted)).toMatchObject({ success: true });
    expect(chain.sent).toHaveLength(3);
  });
});

describe("x402/exact/eip155/erc7710: a mark that lapsed naming a nonce of a key the settler no longer signs with", () => {
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");

  it("lets the redemption it names be sent again by its own sale's repeat, so the nonce it names is taken and the mark ends", async () => {
    chain = chainOf(NOW, [unsalted.accepted.asset, (unsalted.payload as { delegationManager: string }).delegationManager, (salted.payload as { delegationManager: string }).delegationManager]);
    chain.logsOf = redemptionLogs;
    node = await evmNode(chain);
    const key = gasKey(node.url, ANVIL_2);
    let signs = 0;
    let rotated = false;
    const own = {
      ...key,
      getAddresses: () => (rotated ? [getAddress(`0x${"77".repeat(20)}`)] : key.getAddresses()),
      // Sale B's settle is signed at another nonce than the mark names: nothing is sent, and the mark lapses naming it.
      signTransaction: (r: Record<string, unknown>) => key.signTransaction((++signs === 2 ? { ...r, nonce: Number(r["nonce"]) + 1 } : r) as never),
    };
    settler = await settlerOf({
      evm: [{ network: NETWORK, rpc: node.url, signer: key, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
    });
    // Sale A's redemption never reaches the node.
    chain.unreached = 1;
    const one = await settler.settle(unsalted);
    expect(one).toMatchObject({ errorReason: "settlement_pending" });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(salted)).toMatchObject({ errorReason: "unexpected_settle_error", transaction: "" });
    expect(chain.sent).toHaveLength(0);
    // The settler now signs with another key. Sale A's repeat sends its kept bytes again, at the nonce the lapsed mark names.
    rotated = true;
    vi.setSystemTime(Date.now() + 60_000);
    await settler.settle(unsalted);
    expect(chain.sent.map((t) => t.hash)).toEqual([one.transaction]);
  });
});

describe("x402/exact/eip155/erc7710: guards of the mark and of the redemption's own receipt", () => {
  const unsalted = agreedPayment(UNSALTED);
  const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
  const delegator = getAddress((unsalted.payload as { delegator: Hex }).delegator);

  it("keeps another sale's mark standing where its redemption's fate cannot be read and the key's count at the finalized block has not passed its nonce", async () => {
    await erc7710On(unsalted, ANVIL_2, undefined, [(salted.payload as { delegationManager: string }).delegationManager]);
    chain.simulate = (to, input) => (chain.sent.length > 0 && !chain.withhold ? { ok: false, logs: [] } : { ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.withhold = true;
    const one = await settler!.settle(unsalted);
    const tx = chain.sent[0]!.hash;
    expect(one).toMatchObject({ errorReason: "settlement_pending", transaction: tx });
    vi.setSystemTime(Date.now() + 60_000);
    // Lookups by its hash find nothing; the first count read by a block's hash fails, so its fate is unknown.
    chain.unfound = new Set([tx]);
    let failed = false;
    chain.hook = async (method, params) => {
      if (!failed && method === "eth_getTransactionCount" && typeof params[1] === "object") {
        failed = true;
        throw new Error("the node failed the read");
      }
    };
    expect(await settler!.settle(salted)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect(failed).toBe(true);
    expect(chain.sent.map((t) => t.hash)).toEqual([tx]);
  });

  it("never answers success where the redemption's own receipt succeeded without the transfer to payTo", async () => {
    await erc7710On(unsalted);
    // The simulation shows the transfer; the redemption the node mines emits none.
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => [];
    const one = await settler!.settle(unsalted);
    expect(one).toMatchObject({ success: false, transaction: chain.sent[0]!.hash, network: NETWORK });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler!.settle(unsalted)).toMatchObject({ success: false, transaction: chain.sent[0]!.hash });
    expect(chain.sent).toHaveLength(1);
    expect(delegator).toBeDefined();
  });

  it("answers settlement_pending, never failed, on a repeat where the named redemption's finalized receipt succeeded though lcp's read does not show the sale paid", async () => {
    await erc7710On(unsalted);
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => [];
    chain.withhold = true;
    const one = await settler!.settle(unsalted);
    const tx = chain.sent[0]!.hash;
    expect(one).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    chain.withhold = false;
    for (let i = 0; i < 2; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      expect(await settler!.settle(unsalted)).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    }
    expect(chain.sent).toHaveLength(1);
  });
});

describe("x402/exact/eip155/erc7710: a nonce another transaction took far below the finalized block, on a node that keeps recent state only", () => {
  const payment = agreedPayment(UNSALTED);
  const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
  const blockHash = (n: bigint) => keccak256(`0x${n.toString(16).padStart(64, "0")}`);

  /**
   * The node fails a count at a block, by number or by hash, more than `keep.blocks` below its head, as a node that keeps
   * the state of recent blocks only ("missing trie node"); headers and bodies it still answers.
   */
  function keepsRecentState(keep: { blocks: number }): void {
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
      if (n !== undefined && n < head - BigInt(keep.blocks)) throw new Error("missing trie node");
    };
  }

  /** Sale 1's send never reaches the node; the gas key's next transaction takes its nonce; 3,100 blocks follow. */
  async function takenFarBack(): Promise<{ settler: Settler; first: Hex; other: Hex }> {
    const { settler, signer } = await erc7710On(payment);
    chain.unreached = 1;
    const one = await settler.settle(payment);
    expect(one).toMatchObject({ success: false, errorReason: "settlement_pending", network: NETWORK });
    const other = await (signer as unknown as { sendTransaction(r: { to: Hex; data: Hex }): Promise<Hex> }).sendTransaction({ to: `0x${"11".repeat(20)}`, data: "0x" });
    chain.deeper = 3_100n;
    return { settler, first: one.transaction as Hex, other };
  }

  /** Repeats, a settle wait apart, up to `max`, each answer as [errorReason or "success", transaction]. */
  async function repeats(settler: Settler, max: number, until: (a: Record<string, unknown>) => boolean): Promise<[unknown, unknown][]> {
    const out: [unknown, unknown][] = [];
    for (let i = 0; i < max; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      const a = (await settler.settle(payment)) as Record<string, unknown>;
      out.push([a["success"] === true ? "success" : a["errorReason"], a["transaction"]]);
      if (until(a)) break;
    }
    return out;
  }

  it("retires the named redemption and redeems the sale once by its own transaction, where the first repeat found the block in which the key's count passed the nonce while the node held its state, and the node dropped that state before the walk of the ancestry ended", async () => {
    const keep = { blocks: 10_000 };
    const { settler, first, other } = await takenFarBack();
    keepsRecentState(keep);
    // The first repeat: the count's search reads the state of blocks 3,100 below the head, which the node still holds;
    // the walk of 1,024 headers from the finalized block stops short of the block.
    expect(await repeats(settler, 1, () => true)).toEqual([["settlement_pending", first]]);
    // The node now keeps the state of its last 128 blocks only.
    keep.blocks = 128;
    const answers = await repeats(settler, 8, (a) => a["success"] === true);
    expect(answers.at(-1)?.[0]).toBe("success");
    expect(answers.at(-1)).toEqual(["success", chain.sent[1]!.hash]);
    // Pending naming the first until the walk reaches the block, then the repeat that retires it, then success.
    expect(answers.slice(0, -2).every(([r, t]) => r === "settlement_pending" && t === first)).toBe(true);
    expect(answers.at(-2)).toEqual(["unexpected_settle_error", ""]);
    expect(chain.sent.map((t) => t.hash)).toEqual([other, chain.sent[1]!.hash]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, chain.sent[1]!.hash]]);
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: chain.sent[1]!.hash, network: NETWORK });
  }, 60_000);

  it("retires the named redemption and redeems the sale once by its own transaction, where the node had dropped the state of that block before any repeat could find it: the block above the head noted at signing, read whole and then by its hash, holds the other transaction at the nonce", async () => {
    const { settler, first, other } = await takenFarBack();
    keepsRecentState({ blocks: 128 });
    const answers = await repeats(settler, 8, (a) => a["success"] === true);
    expect(answers.at(-1)).toEqual(["success", chain.sent[1]!.hash]);
    // Pending naming the first until the walk reaches the block, then the repeat that retires it, then success.
    expect(answers.slice(0, -2).every(([r, t]) => r === "settlement_pending" && t === first)).toBe(true);
    expect(answers.at(-2)).toEqual(["unexpected_settle_error", ""]);
    expect(chain.sent.map((t) => t.hash)).toEqual([other, chain.sent[1]!.hash]);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, chain.sent[1]!.hash]]);
  }, 60_000);

  it("does not hold another sale under the same root delegator for ever behind that pending redemption: the key's count at the finalized block has passed its nonce, so it is in flight no more", async () => {
    const { settler, first, other } = await takenFarBack();
    keepsRecentState({ blocks: 128 });
    expect(await repeats(settler, 2, () => false)).toEqual([["settlement_pending", first], ["settlement_pending", first]]);
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    const two = await settler.settle(second);
    expect(two).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.hash)).toEqual([other, two.transaction]);
  }, 60_000);
});

describe("the erc7710 module's start", () => {
  it("refuses a signer that cannot sign a redemption without sending it, and starts with one that can", async () => {
    const payment = agreedPayment(UNSALTED);
    await erc7710On(payment);
    const { signTransaction: _sign, sendRawTransaction: _send, ...bare } = gasKey(node!.url, ANVIL_2);
    await expect(settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer: bare, schemes: ["exact"] }], erc7710: [{ network: NETWORK, rpc: node!.url, signer: bare as never }] })).rejects.toThrow(
      `erc7710 on ${NETWORK}: the signer must give signTransaction and sendRawTransaction`,
    );
  });
});
