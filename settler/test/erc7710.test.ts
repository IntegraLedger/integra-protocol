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
import { gasKey, lcpVector, pointer, settlerOf, type RecordRow, type Settler } from "./evm-support.js";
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
 * The digest the record keys a redemption by: its manager and delegator in lowercase, and the leaf delegation's EIP-712
 * hash as lcp's reference gives it.
 */
async function leafKey(level: string, payment: PaymentPayload): Promise<string> {
  const binding = level === exactErc7710Salt.id ? exactErc7710Salt : exactErc7710;
  const ref = (await binding.reference(payment as never, payment.accepted as never)) as unknown as { presented: { delegation: string } };
  const p = payment.payload as { delegationManager: string; delegator: string };
  return (await digestJson({
    delegationManager: p.delegationManager.toLowerCase(),
    delegator: p.delegator.toLowerCase(),
    delegation: ref.presented.delegation.toLowerCase(),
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

for (const [level, V] of [
  ["x402/exact/eip155/erc7710-salt", SALT],
  ["x402/exact/eip155/erc7710", UNSALTED],
] as const) {
  describe(`${level} through the erc7710 module`, () => {
    const payment = pointer<PaymentPayload>(V, "/buyer/rows/1/input/presented");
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
          final: true,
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
    expect(await settler.settle(respelt)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: first.transaction, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    expect(await settler.rows()).toHaveLength(1);
  });
});

describe("x402/exact/eip155/erc7710 read by the transaction the record holds", () => {
  it("answers a redemption whose receipt the node withholds pending, and a repeat once the node shows it success, by lcp's lookup of that transaction, sending nothing again", async () => {
    const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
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

describe("x402/exact/eip155/erc7710: the redemption is signed first, its bytes kept and its hash in the record before it is sent", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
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

describe("x402/exact/eip155/erc7710: a named redemption that mined and reverted", () => {
  const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");

  it("answers final invalid_transaction_state naming it, once the node shows its receipt reverted at the finalized block, and from the row on every repeat, sending nothing more", async () => {
    const { settler } = await erc7710On(payment);
    // The simulation shows the transfer; the redemption the node mines reverts.
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    chain.withhold = true;
    const first = await settler.settle(payment);
    const tx = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    chain.withhold = false;
    // Mined above the node's finalized block: still pending, naming it.
    chain.finalized = 1000n;
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    chain.finalized = undefined;
    // The receipt answered from a node on another fork, its block not the finalized chain's at that number: not final.
    chain.forked = new Set([tx]);
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    chain.forked = undefined;
    // 3,000 blocks below the finalized one, on a node without EIP-2935: final within a few repeats, each walking on.
    chain.deeper = 3_000n;
    let final = { errorReason: "settlement_pending" } as Record<string, unknown>;
    for (let i = 0; i < 4 && final["errorReason"] === "settlement_pending"; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      final = (await settler.settle(payment)) as Record<string, unknown>;
    }
    expect(final).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: tx, network: NETWORK });
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: tx, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, tx]]);
  });

  it("leaves a reverted named redemption of the salt level settlement_pending, whose search for H can still meet another redemption carrying H", async () => {
    const salted = pointer<PaymentPayload>(SALT, "/buyer/rows/1/input/presented");
    const { settler } = await erc7710On(salted);
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    const first = await settler.settle(salted);
    const tx = chain.sent[0]!.hash;
    expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    vi.setSystemTime(Date.now() + 60_000);
    expect(await settler.settle(salted)).toEqual({ success: false, errorReason: "settlement_pending", transaction: tx, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
  });

  it("answers its own settle invalid_transaction_state naming it where the receipt it waits for is reverted at or below the finalized block", async () => {
    const { settler } = await erc7710On(payment);
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = () => undefined;
    const first = await settler.settle(payment);
    const tx = chain.sent[0]!.hash;
    expect(first).toMatchObject({ success: false, errorReason: "invalid_transaction_state", transaction: tx, network: NETWORK });
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "invalid_transaction_state", transaction: tx, network: NETWORK });
    expect(chain.sent).toHaveLength(1);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[true, tx]]);
  });
});

describe("the erc7710 module's start", () => {
  it("refuses a signer that cannot sign a redemption without sending it, and starts with one that can", async () => {
    const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
    await erc7710On(payment);
    const { signTransaction: _sign, sendRawTransaction: _send, ...bare } = gasKey(node!.url, ANVIL_2);
    await expect(settlerOf({ evm: [{ network: NETWORK, rpc: node!.url, signer: bare, schemes: ["exact"] }], erc7710: [{ network: NETWORK, rpc: node!.url, signer: bare as never }] })).rejects.toThrow(
      `erc7710 on ${NETWORK}: the signer must give signTransaction and sendRawTransaction`,
    );
  });
});
