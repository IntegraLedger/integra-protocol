// The `erc7710` module's guards on what it signs and sends at a nonce, through the settler's /settle over HTTP against the
// node stub: a replacement is sent only where it is the same call at the same nonce with the fees asked, signed by the
// key that signed the one it replaces, this sale's alone, under this sale's mark, and named first; a redemption is signed
// only at a nonce of the settler's own key, and sent only under the mark its settle holds; and a mined redemption is not
// replaced. Each test puts the module where one guard alone stands between it and a send, and counts what was sent.
import { digestJson } from "@integraledger/lcp";
import { decodePermissionContext } from "@integraledger/lcp/evm";
import { exactErc7710 } from "@integraledger/lcp/x402";
import type { PaymentPayload } from "@x402/core/types";
import { decodeFunctionData, getAddress, parseTransaction, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, transferLog, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, lcpVector, pointer, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

/** A step awaited before the record's next naming write reaches the store, once; where it throws, the call fails. */
const naming = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined }));
/**
 * `before` is awaited before each call the `erc7710` module makes to its durable state, with the call and its key;
 * `set` writes a value there as another settle's write would, between two of the module's own calls.
 */
const store = vi.hoisted(() => ({
  before: undefined as ((call: string, key: string) => Promise<void>) | undefined,
  set: undefined as ((key: string, value: unknown) => Promise<void>) | undefined,
}));
vi.mock("../src/record.js", async (original) => {
  const m = await original<typeof import("../src/record.js")>();
  return {
    ...m,
    moduleState: (...a: Parameters<typeof m.moduleState>) => {
      const s = m.moduleState(...a);
      if (a[1] !== "erc7710") return s;
      store.set = (key, value) => s.set(key, value as never);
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
// Anvil's published development account 3: a gas key the settler signed with before it moved to account 2.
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

/** The digest the record keys a sale's redemption by, which is the sale the module's mark and owner records name. */
async function saleOf(payment: PaymentPayload): Promise<string> {
  const ref = (await exactErc7710.reference(payment as never, payment.accepted as never)) as unknown as { presented: { delegation: string }; h: string };
  const p = payment.payload as { delegationManager: string; delegator: string };
  return (await digestJson({
    delegationManager: p.delegationManager.toLowerCase(),
    delegator: p.delegator.toLowerCase(),
    delegation: ref.presented.delegation.toLowerCase(),
    h: ref.h.toLowerCase(),
  })) as string;
}

/** The payment of another sale through the same delegation: the echoed H is another. */
function anotherSale(payment: PaymentPayload, h: Hex): PaymentPayload {
  const extensions = structuredClone(payment.extensions) as { legalContext: { info: { value: string } } };
  extensions.legalContext.info.value = h;
  return { ...payment, extensions } as PaymentPayload;
}

type Key = ReturnType<typeof gasKey>;
type Request = Parameters<Key["signTransaction"]>[0];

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

/** The settler with the `evm` module's `exact` and the `erc7710` module, whose key signs through `sign` where given. */
async function on(payment: PaymentPayload, sign?: (r: Request, key: Key) => Promise<Hex>): Promise<Settler> {
  const manager = (payment.payload as { delegationManager: string }).delegationManager;
  chain = chainOf(NOW, [payment.accepted.asset, manager]);
  chain.logsOf = redemptionLogs;
  node = await evmNode(chain);
  const key = gasKey(node.url, ANVIL_2);
  const own = sign === undefined ? key : { ...key, signTransaction: (r: Request) => sign(r, key) };
  settler = await settlerOf({
    evm: [{ network: NETWORK, rpc: node.url, signer: key, schemes: ["exact"] }],
    erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
  });
  return settler;
}

const payment = pointer<PaymentPayload>(UNSALTED, "/buyer/rows/1/input/presented");
const delegator = getAddress((payment.payload as { delegator: Hex }).delegator);
const pastTheHold = () => vi.setSystemTime(Date.now() + 60_000);
/** Every send that reached the node, taken or refused. */
const sends = () => chain.methods.filter((m) => m === "eth_sendRawTransaction").length;

/** The sale's redemption held by the node unmined, its fee cap below the base fee: a repeat replaces it. */
async function heldBelowTheBaseFee(settler: Settler): Promise<Hex> {
  chain.withhold = true;
  const first = await settler.settle(payment);
  expect(first).toEqual({ success: false, errorReason: "settlement_pending", transaction: chain.sent[0]!.hash, network: NETWORK });
  chain.withhold = false;
  chain.pooled = new Set([first.transaction]);
  chain.baseFee = 100_000_000_000n;
  return first.transaction as Hex;
}

describe("x402/exact/eip155/erc7710: a replacement is sent only as asked, at the same nonce, this sale's, under its mark, and named first", () => {
  it("control: replaces the held redemption where every guard is met, and one lands", async () => {
    const settler = await on(payment);
    await heldBelowTheBaseFee(settler);
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 0n]);
  });

  for (const [member, change] of [
    ["a tip other than the one asked", (r: Request) => ({ ...r, maxPriorityFeePerGas: r.maxPriorityFeePerGas! + 1n })],
    ["a fee cap other than the one asked", (r: Request) => ({ ...r, maxFeePerGas: r.maxFeePerGas! + 1n })],
    ["another call", (r: Request) => ({ ...r, data: `${r.data}00` as Hex })],
    ["another contract", (r: Request) => ({ ...r, to: getAddress(`0x${"12".repeat(20)}`) as Hex })],
  ] as const) {
    it(`sends no replacement the signer signed with ${member}`, async () => {
      const settler = await on(payment, (r, key) => key.signTransaction(r.maxFeePerGas === undefined ? r : (change(r) as Request)));
      const held = await heldBelowTheBaseFee(settler);
      for (let i = 0; i < 2; i++) {
        expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
        pastTheHold();
      }
      expect(sends()).toBe(1);
    });
  }

  it("sends no replacement the signer signed at another nonce, which could land beside the held one", async () => {
    const settler = await on(payment, (r, key) => key.signTransaction(r.maxFeePerGas === undefined ? r : { ...r, nonce: r.nonce! + 1 }));
    const held = await heldBelowTheBaseFee(settler);
    for (let i = 0; i < 2; i++) {
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
      pastTheHold();
    }
    expect(sends()).toBe(1);
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n]);
  });

  it("sends no replacement whose bytes are another sale's", async () => {
    const settler = await on(payment);
    const held = await heldBelowTheBaseFee(settler);
    // Another sale's settle took the replacement's hash first.
    let armed = true;
    store.before = async (call, key) => {
      if (armed && call === "swap" && key.startsWith("sale:")) {
        armed = false;
        await store.set!(key, "another-sale");
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
    expect(armed).toBe(false);
    expect(sends()).toBe(1);
  });

  it("sends no replacement while another sale's mark stands", async () => {
    const settler = await on(payment);
    const held = await heldBelowTheBaseFee(settler);
    // Another sale under the same root delegator took the mark, and its settle is within its hold.
    let armed = true;
    store.before = async (call, key) => {
      if (armed && call === "get" && key.startsWith("flight:")) {
        armed = false;
        await store.set!(key, { sale: "another-sale", since: Date.now() });
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
    expect(armed).toBe(false);
    expect(sends()).toBe(1);
  });

  it("sends no replacement whose own naming in the row failed", async () => {
    const settler = await on(payment);
    const held = await heldBelowTheBaseFee(settler);
    // The repeat's first naming write, of the held one, reaches the store; its second, the replacement's, fails.
    let failed = false;
    naming.before = async () => {
      naming.before = async () => {
        failed = true;
        throw new Error("the store call failed");
      };
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
    expect(failed).toBe(true);
    expect(sends()).toBe(1);
    expect((await settler.claims())[0]!.sent.map((h) => h.toLowerCase())).toEqual([held]);
  });

  it("replaces no redemption the node shows mined, though the base fee is above its cap", async () => {
    const settler = await on(payment);
    chain.withhold = true;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    chain.withhold = false;
    chain.baseFee = 100_000_000_000n;
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: first.transaction, network: NETWORK, payer: delegator });
    expect(sends()).toBe(1);
  });

  it("replaces no held redemption a key the settler no longer signs with signed: a transaction of its present key at that nonce could land beside it", async () => {
    const manager = (payment.payload as { delegationManager: string }).delegationManager;
    chain = chainOf(NOW, [payment.accepted.asset, manager]);
    chain.logsOf = redemptionLogs;
    node = await evmNode(chain);
    const now = gasKey(node.url, ANVIL_2);
    const before = gasKey(node.url, ANVIL_3);
    let signs = 0;
    const own = { ...now, signTransaction: (r: Request) => (signs++ === 0 ? before : now).signTransaction(r) };
    settler = await settlerOf({
      evm: [{ network: NETWORK, rpc: node.url, signer: now, schemes: ["exact"] }],
      erc7710: [{ network: NETWORK, rpc: node.url, signer: own as never }],
    });
    const held = await heldBelowTheBaseFee(settler);
    expect(chain.sent[0]!.from).toBe(before.address.toLowerCase());
    for (let i = 0; i < 2; i++) {
      pastTheHold();
      expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: held, network: NETWORK });
    }
    expect(chain.sent.map((t) => t.from)).toEqual([before.address.toLowerCase()]);
    // The base fee falls back under its cap and it is mined: the one transfer of the sale.
    chain.baseFee = undefined;
    chain.pooled = undefined;
    pastTheHold();
    expect(await settler.settle(payment)).toEqual({ success: true, transaction: held, network: NETWORK, payer: delegator });
    expect(sends()).toBe(1);
  });
});

describe("x402/exact/eip155/erc7710: a redemption is signed only at a nonce of the settler's own key, and sent only under the mark its settle holds", () => {
  it("signs nothing where the sale's mark names a nonce of a key the settler does not sign with", async () => {
    const settler = await on(payment);
    const sale = await saleOf(payment);
    // The sale's own mark, lapsed, naming nonce 0 of another key, as it stands after the settler's key was changed.
    let armed = true;
    store.before = async (call, key) => {
      if (armed && call === "get" && key.startsWith("flight:")) {
        armed = false;
        await store.set!(key, { sale, since: 0, at: { nonce: "0", key: `0x${"77".repeat(20)}` } });
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(armed).toBe(false);
    expect(sends()).toBe(0);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
  });

  it("sends nothing where the mark was lost to another sale between its taking and the send", async () => {
    const settler = await on(payment);
    // Another sale's settle took the mark after this one signed, before it could name its redemption under it.
    let armed = true;
    let mark: string | undefined;
    store.before = async (call, key) => {
      if (call === "get" && key.startsWith("flight:")) mark ??= key;
      if (armed && call === "set" && key.startsWith("signed:")) {
        armed = false;
        await store.set!(mark!, { sale: "another-sale", since: Date.now() });
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(armed).toBe(false);
    expect(sends()).toBe(0);
    expect((await settler.rows()).map((r) => [r.final, r.transaction])).toEqual([[false, null]]);
  });

  it("sends a named redemption's kept bytes again on no repeat whose taking of the mark lost to another sale", async () => {
    const settler = await on(payment);
    chain.unreached = 1;
    const first = await settler.settle(payment);
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending" });
    expect(sends()).toBe(0);
    pastTheHold();
    // Another sale takes the mark between the repeat's read of it and its own write.
    let armed = true;
    store.before = async (call, key) => {
      if (armed && call === "swap" && key.startsWith("flight:")) {
        armed = false;
        await store.set!(key, { sale: "another-sale", since: Date.now() });
      }
    };
    expect(await settler.settle(payment)).toEqual({ success: false, errorReason: "settlement_pending", transaction: first.transaction, network: NETWORK });
    expect(armed).toBe(false);
    expect(sends()).toBe(0);
  });

  it("sends for another sale no bytes that sale's row was never seen to name: that sale's own repeat signs and sends them, and each sale is paid once", async () => {
    const settler = await on(payment);
    // The first sale's naming write fails: its bytes are kept and owned, and its row names nothing.
    naming.before = async () => {
      throw new Error("the store call failed");
    };
    expect(await settler.settle(payment)).toMatchObject({ success: false, errorReason: "unexpected_settle_error", transaction: "" });
    expect(sends()).toBe(0);
    // The next sale of the same price signs the same bytes: they are the first sale's, and are not sent for it.
    pastTheHold();
    const second = anotherSale(payment, `0x${"ab".repeat(32)}`);
    expect(await settler.settle(second)).toEqual({ success: false, errorReason: "unexpected_settle_error", transaction: "", network: NETWORK, payer: delegator });
    expect(sends()).toBe(0);
    pastTheHold();
    const one = await settler.settle(payment);
    expect(one).toEqual({ success: true, transaction: chain.sent[0]!.hash, network: NETWORK, payer: delegator });
    const two = await settler.settle(second);
    expect(two).toEqual({ success: true, transaction: chain.sent[1]!.hash, network: NETWORK, payer: delegator });
    expect(chain.sent.map((t) => t.nonce)).toEqual([0n, 1n]);
    expect(parseTransaction(chain.sent[1]!.raw).data).toBe(parseTransaction(chain.sent[0]!.raw).data);
  });
});

describe("x402/exact/eip155/erc7710: the settle's own receipt answers success only by a transfer from the delegator", () => {
  const word = (a: string): Hex => `0x${a.slice(2).toLowerCase().padStart(64, "0")}`;

  it("never answers success where the redemption's own receipt shows the transfer from another account than the delegator", async () => {
    const settler = await on(payment);
    // The simulation shows the transfer asked; the redemption the node mines moves another account's tokens.
    chain.simulate = (to, input) => ({ ok: true, logs: redemptionLogs(to, input) ?? [] });
    chain.logsOf = (to, input) => redemptionLogs(to, input)?.map((l) => ({ ...l, topics: [l.topics[0]!, word(`0x${"34".repeat(20)}`), l.topics[2]!] }));
    const one = await settler.settle(payment);
    expect(one).toMatchObject({ success: false, transaction: chain.sent[0]!.hash });
    pastTheHold();
    expect(await settler.settle(payment)).toMatchObject({ success: false, transaction: chain.sent[0]!.hash });
    expect(sends()).toBe(1);
  });
});
