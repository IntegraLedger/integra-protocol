// What the settler answers a repeat of an auth-capture escrow message (a capture, void or refund) whose row already names
// a transaction, where the repeat is given to x402's class again and the class sends nothing, or the settler refuses
// before the class is asked: while the row names a transaction that may still land or has landed, the answer is pending
// naming it, never a refusal that names nothing. Built as test/evm-later.test.ts builds its cases: x402's own client,
// server scheme and lifecycle manager (@x402/evm 2.31.0) over the settler's HTTP surface, on the stub node of
// evm-node.ts, which runs no EVM.
import { readFileSync } from "node:fs";
import { x402ResourceServer } from "@x402/core/server";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";
import { AUTH_CAPTURE_ESCROW_ADDRESS, EIP3009_TOKEN_COLLECTOR_ADDRESS, PERMIT2_TOKEN_COLLECTOR_ADDRESS } from "@x402/evm";
import { AuthCaptureEvmScheme as AuthCaptureClient } from "@x402/evm/auth-capture/client";
import { AuthCaptureEvmScheme as AuthCaptureServer } from "@x402/evm/auth-capture/server";
import { InMemoryAuthCaptureDelegatedAuthStorage } from "@x402/evm/auth-capture/facilitator";
import { bytesToHex, createPublicClient, http, hashTypedData, hexToBytes, serializeSignature, decodeAbiParameters, encodeAbiParameters, keccak256, parseAbiParameters, toFunctionSelector, toHex, type Hex } from "viem";
import { privateKeyToAccount, toAccount } from "viem/accounts";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { chainOf, evmNode, type EvmChain, type EvmLog } from "./evm-node.js";
import { gasKey, settlerOf, type Settler } from "./evm-support.js";
import type { Stub } from "./support.js";

/**
 * A step awaited before the record's next naming write reaches the store, once; where it throws, the write never
 * reaches the store and the call fails, as a store call that errs does.
 */
const naming = vi.hoisted(() => ({ before: undefined as (() => Promise<void>) | undefined }));
/**
 * The module's state call whose key `key` matches next fails once, as a store call that errs: the database's own text,
 * never reaching the store.
 */
const stateFault = vi.hoisted(() => ({ key: undefined as RegExp | undefined, hits: 0 }));
vi.mock("../src/record.js", async (original) => {
  const m = await original<typeof import("../src/record.js")>();
  return {
    ...m,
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
    moduleState: (...a: Parameters<typeof m.moduleState>) => {
      const st = m.moduleState(...a);
      const fault = async (key: string) => {
        if (stateFault.key === undefined || !stateFault.key.test(key)) return;
        stateFault.key = undefined;
        stateFault.hits += 1;
        throw new Error("Connection terminated unexpectedly");
      };
      return {
        ...st,
        get: async (key: string) => (await fault(key), st.get(key)),
        set: async (key: string, value: unknown) => (await fault(key), st.set(key, value)),
        swap: async (key: string, expected: unknown, value: unknown) => (await fault(key), st.swap(key, expected, value)),
      };
    },
  };
});

const NETWORK = "eip155:84532";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const key = (label: string): Hex => keccak256(toHex(`evm-later:${label}`));
const GAS_KEY = key("gas");
const payer = privateKeyToAccount(key("payer"));
const authorizer = privateKeyToAccount(key("receiver-authorizer"));
const payTo = privateKeyToAccount(key("pay-to")).address;
const feeRecipient = privateKeyToAccount(key("fee-recipient")).address;
/**
 * The same receiver authorizer, signing as a signer that does not sign deterministically does: each signature of one
 * message is valid and differs (RFC 6979 with fresh extra entropy each time).
 */
const reSigning = toAccount({
  address: authorizer.address,
  signMessage: (a) => authorizer.signMessage(a),
  signTransaction: (t) => authorizer.signTransaction(t),
  async signTypedData(td) {
    const b = secp256k1.sign(hexToBytes(hashTypedData(td as never)), hexToBytes(key("receiver-authorizer")), { prehash: false, extraEntropy: true, format: "recovered" });
    return serializeSignature({ r: bytesToHex(b.slice(1, 33)), s: bytesToHex(b.slice(33, 65)), yParity: b[0]! });
  },
});

let node: Stub | undefined;
let settler: Settler | undefined;
afterEach(async () => {
  await settler?.close();
  await node?.close();
  settler = node = undefined;
}, 60_000);

/** The settler as x402's resource server takes a facilitator, each /settle it is given kept as sent. */
function facilitatorOf(s: Settler, settled: { payload: PaymentPayload; requirements: PaymentRequirements }[], keep = false) {
  return {
    getSupported: () => s.supported(),
    verify: (p: PaymentPayload, q: PaymentRequirements) => s.verify(p, q),
    settle: (p: PaymentPayload, q: PaymentRequirements) => {
      settled.push({ payload: structuredClone(p), requirements: structuredClone(q) });
      // `keep`: the message is kept, not sent, and the caller told it failed.
      return keep ? Promise.resolve({ success: false, errorReason: "kept", transaction: "", network: q.network }) : s.settle(p, q);
    },
  };
}

/** A message with a member no class reads: the same signed message, spelt otherwise. */
const respelt = (p: PaymentPayload): PaymentPayload => ({ ...p, payload: { ...(p.payload as object), note: "respelt" } }) as PaymentPayload;

/** The escrow's logs, recorded from its Base Sepolia bytecode on a local node. */
const RECORDED = JSON.parse(readFileSync(new URL("./fixtures/base-sepolia-escrow-logs.json", import.meta.url), "utf8")) as {
  chainId: number;
  escrow: Hex;
  paymentInfoHash: Hex;
  steps: { name: "authorize" | "capture" | "refund" | "void"; input: Hex; logs: EvmLog[] }[];
};

describe("x402/auth-capture/eip155: the escrow's capture, void and refund after the hold", () => {
  const INFO = "(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256)";
  const CALL = {
    authorize: toFunctionSelector(`authorize(${INFO},uint256,address,bytes)`),
    capture: toFunctionSelector(`capture(${INFO},uint256,uint256,address)`),
    void: toFunctionSelector(`void(${INFO})`),
    refund: toFunctionSelector(`refund(${INFO},uint256,address,bytes)`),
  };
  const PAYMENT_STATE = toFunctionSelector("paymentState(bytes32)");
  const GET_HASH = toFunctionSelector(`getHash(${INFO})`);
  const escrow = AUTH_CAPTURE_ESCROW_ADDRESS.toLowerCase();
  /** The 32-byte words of a call's arguments, `from` to `to`, as hex. */
  const argWords = (input: string, from: number, to: number): string => input.slice(10 + from * 64, 10 + to * 64);
  /**
   * The escrow's hash of the payment whose `PaymentInfo` a call's first twelve words carry, as the commerce-payments
   * escrow computes it: its type hash and the tuple, then the chain id and the escrow's address.
   */
  const hashOf = (input: string, chainId = RECORDED.chainId, at: string = escrow): Hex => {
    const [info] = decodeAbiParameters(parseAbiParameters(INFO), `0x${argWords(input, 0, 12)}`);
    const type = keccak256(toHex("PaymentInfo(address operator,address payer,address receiver,address token,uint120 maxAmount,uint48 preApprovalExpiry,uint48 authorizationExpiry,uint48 refundExpiry,uint16 minFeeBps,uint16 maxFeeBps,address feeReceiver,uint256 salt)"));
    const inner = keccak256(encodeAbiParameters(parseAbiParameters(`bytes32, ${INFO}`), [type, info as never]));
    return keccak256(encodeAbiParameters(parseAbiParameters("uint256, address, bytes32"), [BigInt(chainId), at as Hex, inner]));
  };
  /** The escrow's event of the call `input`, after the recorded one of the same call: `capturable` before it, for a void. */
  const eventOf = (name: keyof typeof CALL, input: string, capturable: bigint, at: string = escrow): EvmLog => {
    const recorded = RECORDED.steps.find((x) => x.name === name)!.logs[0]!;
    const data =
      name === "authorize" ? argWords(input, 0, 14) : name === "capture" ? argWords(input, 12, 15) : name === "refund" ? argWords(input, 12, 14) : encodeAbiParameters([{ type: "uint256" }], [capturable]).slice(2);
    return { address: at as Hex, topics: [recorded.topics[0]!, hashOf(input, RECORDED.chainId, at)], data: `0x${data}` };
  };
  /** The payment's amounts after `inputs`, the escrow's calls in order. */
  const fold = (inputs: readonly string[]) => {
    let [collected, capturable, refundable] = [false, 0n, 0n];
    for (const input of inputs) {
      const amount = input.length >= 10 + 13 * 64 ? BigInt(`0x${argWords(input, 12, 13)}`) : 0n;
      if (input.startsWith(CALL.authorize)) [collected, capturable] = [true, amount];
      else if (input.startsWith(CALL.capture)) [capturable, refundable] = [capturable - amount, refundable + amount];
      else if (input.startsWith(CALL.void)) capturable = 0n;
      else if (input.startsWith(CALL.refund)) refundable -= amount;
    }
    return { collected, capturable, refundable };
  };

  let chain: EvmChain;
  /** How many of the node's received transactions its reads show: all where undefined, else a node behind its sends. */
  let shown: number | undefined;
  /** The escrow's call whose next send reverts. */
  let revertNext: keyof typeof CALL | undefined;
  /** A fault in the gas key's next send: `throws` before it reaches the node, `lost` after; `unsigned` before it is signed. */
  let sendFault: "unsigned" | "throws" | "lost" | undefined;
  /** Where set, the gas key's next signing, or next send, waits for it. */
  let gate: { at: "sign" | "send"; open: Promise<void> } | undefined;
  /** Where set, called once the gas key's next send reached the node, before the send answers. */
  let onSent: (() => Promise<void>) | undefined;
  /** Where set, the fees the gas key's next signing takes, as a node that asked fees too low fills them. */
  let feesNext: { maxFeePerGas: bigint; maxPriorityFeePerGas: bigint } | undefined;
  /** Where set, awaited once after the gas key's next signing, before the signed bytes are given back. */
  let afterSign: (() => Promise<void>) | undefined;
  /** Where set, the next escrow settler has a fee budget of this many wei on the network, over an hour. */
  let budgetNext: bigint | undefined;
  /**
   * Where set, the gas key's receipt wait lasts this long (x402's default is 180 s) and the settler's hold this long
   * (its default is 30 s), so that a settle is still waiting for its receipt when a repeat takes the claim.
   */
  let outlasting: { receiptMs: number; holdMs: number } | undefined;
  /** Where set, the gas price the gas key's next signing takes as a legacy transaction, as a key that signs legacy transactions does. */
  let legacyNext: bigint | undefined;

  /** The escrow's calls the node received, by name. */
  const calls = () => chain.sent.filter((t) => t.to === escrow).map((t) => Object.entries(CALL).find(([, s]) => t.input.startsWith(s))?.[0]);

  /** A stub chain whose escrow's `paymentState` is folded from the calls it received (the amount is the 13th word). */
  async function escrowSettler(authCapture?: Record<string, unknown>): Promise<Settler> {
    shown = undefined;
    revertNext = undefined;
    sendFault = undefined;
    gate = undefined;
    onSent = undefined;
    feesNext = undefined;
    afterSign = undefined;
    legacyNext = undefined;
    naming.before = undefined;
    const reverted = new Set<string>();
    chain = chainOf(Math.floor(Date.now() / 1000), [USDC, PERMIT2, AUTH_CAPTURE_ESCROW_ADDRESS, EIP3009_TOKEN_COLLECTOR_ADDRESS, PERMIT2_TOKEN_COLLECTOR_ADDRESS]);
    const base = chain.logsOf;
    chain.logsOf = (to, input) => {
      if (to !== escrow) return base(to, input);
      if (revertNext !== undefined && input.startsWith(CALL[revertNext])) {
        // The escrow's call executes and reverts: its receipt's status is 0, and it moves nothing.
        reverted.add(chain.sent.at(-1)!.hash);
        revertNext = undefined;
        return undefined;
      }
      // The escrow's event of the call, as its bytecode emits it, from the amounts the calls before it left.
      const name = (Object.keys(CALL) as (keyof typeof CALL)[]).find((k) => input.startsWith(CALL[k]));
      if (name === undefined) return [];
      const earlier = chain.sent.slice(0, -1).filter((t) => t.to === escrow && !reverted.has(t.hash)).map((t) => t.input);
      return [eventOf(name, input, fold(earlier).capturable)];
    };
    chain.answers = (_to, input) => {
      if (input.startsWith(GET_HASH)) return encodeAbiParameters([{ type: "bytes32" }], [hashOf(input, chain.chainId)]);
      if (!input.startsWith(PAYMENT_STATE)) return undefined;
      const s = fold(chain.sent.slice(0, shown ?? chain.sent.length).filter((t) => t.to === escrow && !reverted.has(t.hash)).map((t) => t.input));
      return encodeAbiParameters([{ type: "bool" }, { type: "uint120" }, { type: "uint120" }], [s.collected, s.capturable, s.refundable]);
    };
    // At a block named by its hash: the amounts the calls mined by that block left (the i-th sent is mined in block
    // 1001 + i), whatever a node behind shows at `latest`.
    chain.answersAtHash = (_to, input, block) => {
      if (!input.startsWith(PAYMENT_STATE)) return undefined;
      const mined = chain.sent.slice(0, Math.min(chain.sent.length - (chain.unmined ?? 0), Math.max(0, Number(block - 1000n))));
      const s = fold(mined.filter((t) => t.to === escrow && !reverted.has(t.hash)).map((t) => t.input));
      return encodeAbiParameters([{ type: "bool" }, { type: "uint120" }, { type: "uint120" }], [s.collected, s.capturable, s.refundable]);
    };
    node = await evmNode(chain);
    const key = gasKey(node.url, GAS_KEY);
    // The gas key's send, where a fault is set for it once: `throws`, it never reaches the node; `lost`, the node takes
    // it and the answer naming it never comes back.
    const signer = {
      ...key,
      // A key's own write signs and sends in one call: it honours the gate and the faults as one send.
      async writeContract(args: Parameters<typeof key.writeContract>[0]) {
        const g = gate;
        if (g !== undefined) {
          gate = undefined;
          await g.open;
        }
        const fault = sendFault;
        sendFault = undefined;
        if (fault === "throws" || fault === "unsigned") throw new Error("fetch failed");
        const sent = await key.writeContract(args);
        const then = onSent;
        onSent = undefined;
        if (then !== undefined) await then();
        if (fault === "lost") throw new Error("fetch failed");
        return sent;
      },
      async signTransaction(r: Parameters<typeof key.signTransaction>[0]) {
        const g = gate;
        if (g?.at === "sign") {
          gate = undefined;
          await g.open;
        }
        if (sendFault === "unsigned") {
          sendFault = undefined;
          throw new Error("fetch failed");
        }
        const legacy = legacyNext;
        legacyNext = undefined;
        if (legacy !== undefined) {
          return privateKeyToAccount(GAS_KEY).signTransaction({ type: "legacy", chainId: chain.chainId, nonce: r.nonce ?? chain.sent.length, gas: r.gas ?? 300_000n, gasPrice: legacy, to: r.to, data: r.data });
        }
        const fees = feesNext;
        feesNext = undefined;
        const signed = await key.signTransaction(fees === undefined ? r : { ...r, ...fees });
        const then = afterSign;
        afterSign = undefined;
        if (then !== undefined) await then();
        return signed;
      },
      async sendRawTransaction(r: Parameters<typeof key.sendRawTransaction>[0]) {
        const g = gate;
        if (g?.at === "send") {
          gate = undefined;
          await g.open;
        }
        const fault = sendFault;
        sendFault = undefined;
        if (fault === "throws") throw new Error("fetch failed");
        const sent = await key.sendRawTransaction(r);
        const then = onSent;
        onSent = undefined;
        if (then !== undefined) await then();
        if (fault === "lost") throw new Error("fetch failed");
        return sent;
      },
    };
    const wait = outlasting;
    outlasting = undefined;
    if (wait !== undefined) {
      const client = createPublicClient({ transport: http(node.url, { retryCount: 0 }), pollingInterval: 20 });
      Object.assign(signer, { waitForTransactionReceipt: (a: { hash: Hex }) => client.waitForTransactionReceipt({ ...a, timeout: wait.receiptMs }) });
    }
    settler = await settlerOf(
      { evm: [{ network: NETWORK, rpc: node.url, signer, schemes: ["auth-capture"], ...(authCapture ? { authCapture } : {}) }] },
      {
        ...(wait === undefined ? {} : { settleWaitMs: wait.holdMs }),
        ...(budgetNext === undefined ? {} : { feeBudgets: [{ network: NETWORK, amount: budgetNext, periodSeconds: 3600 }] }),
      },
    );
    budgetNext = undefined;
    return settler;
  }

  /** x402's auth-capture resource server on the settler, and the payer's signed hold of 1,000,000. */
  async function route(s: Settler, extra: Record<string, unknown>, settled: { payload: PaymentPayload; requirements: PaymentRequirements }[], signer: typeof authorizer | typeof reSigning | "delegated" = authorizer) {
    const scheme = new AuthCaptureServer((signer === "delegated" ? {} : { receiverAuthorizerSigner: signer }) as never);
    const server = new x402ResourceServer(facilitatorOf(s, settled) as never).register(NETWORK, scheme as never);
    await server.initialize();
    const [requirements] = await server.buildPaymentRequirements({
      scheme: "auth-capture",
      payTo,
      price: { amount: "1000000", asset: USDC, extra: { name: "USDC", version: "2" } },
      network: NETWORK,
      maxTimeoutSeconds: 600,
      extra: { captureDeadlineSeconds: 3600, refundDeadlineSeconds: 7200, feeRecipient, minFeeBps: 0, maxFeeBps: 100, ...extra },
    } as never);
    const signed = await new AuthCaptureClient(payer as never).createPaymentPayload(2, requirements as never);
    const payment = { x402Version: 2, accepted: requirements!, payload: signed.payload } as PaymentPayload;
    const settle = (phase: "before-handler" | "after-handler") =>
      server.settlePayment(payment, requirements!, undefined, undefined, undefined, phase as never) as Promise<{ success: boolean }>;
    return { scheme, server, requirements: requirements!, payment, settle };
  }
  /** A held payment, its manager on the settler, and the escrow message `step` (a refund after a full capture). */
  async function held(step: "capture" | "void" | "refund", signer: typeof authorizer | typeof reSigning | "delegated" = authorizer) {
    // A delegated receiver authorizer: the class signs each later message for it, its key the settler's configuration.
    const delegated =
      signer === "delegated"
        ? { authorizerSigner: authorizer, resolveCallerIdentity: async () => "the-seller", delegatedAuthStorage: new InMemoryAuthCaptureDelegatedAuthStorage(), onStorageError: () => {} }
        : {};
    const s = await escrowSettler({ refundFunding: true, ...delegated });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled, signer);
    expect(await r.settle("before-handler")).toMatchObject({ success: true });
    const [stored] = await r.scheme.getStorage().list();
    const manager = r.scheme.createLifecycleManager(facilitatorOf(s, settled) as never);
    const hash = stored!.paymentInfoHash;
    if (step === "refund") expect(await manager.capture(hash, { amount: "1000000" })).toMatchObject({ success: true });
    const send = () =>
      (step === "capture" ? manager.capture(hash, { amount: "400000" }) : step === "void" ? manager.voidPayment(hash) : manager.refund(hash, { amount: "250000" })) as Promise<{
        success: boolean;
        errorReason?: string;
        transaction: string;
      }>;
    // The manager's message as it would be sent, kept here and not sent.
    const keeping = r.scheme.createLifecycleManager(facilitatorOf(s, settled, true) as never);
    return { s, settled, send, manager, keeping, hash, before: calls() };
  }

  /** Whether an answer is one the caller may take as "not paid, and never will be by this message": neither a success nor pending. */
  const refusal = (a: { success: boolean; errorReason?: string }) => a.success !== true && a.errorReason !== "settlement_pending";

  it("answers a repeat pending or success, never a refusal, where its capture executed and the endpoint's lookups by hash and latest reads stay behind", async () => {
    const h = await held("capture");
    // The node takes the capture and mines it; the answer naming it is lost; the endpoint's lookups by hash and its
    // latest reads are answered by a node that shows neither the transaction nor its effect.
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed.hash });
    const m = h.settled.at(-1)!;
    const again = await h.s.settle(m.payload, m.requirements);
    // One capture, and it executed on the chain: once the endpoint shows it, the same message is the settler's success.
    expect(calls()).toEqual([...h.before, "capture"]);
    chain.unfound = undefined;
    shown = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: landed.hash });
    // So the answer before it was no refusal.
    expect(again, JSON.stringify(again)).toSatisfy((a: typeof again) => !refusal(a));
    expect(again.transaction).toBe(landed.hash);
  });

  it("answers pending, never a refusal, where two captures signed for the message at different nonces may both still land and nothing is sent", async () => {
    const h = await held("capture");
    const own = gasKey(node!.url, GAS_KEY);
    sendFault = "throws";
    const first = await h.send();
    expect(first).toMatchObject({ success: false });
    await own.sendRawTransaction({ serializedTransaction: await own.signTransaction({ to: USDC, data: "0x" }) });
    const m = h.settled.at(-1)!;
    sendFault = "throws";
    const second = await h.s.settle(m.payload, m.requirements);
    expect(second).toMatchObject({ success: false });
    expect(calls()).toEqual(h.before);
    // A node whose finalized block trails the other transaction: neither capture's nonce is shown taken there.
    chain.finalized = 1000n + BigInt(chain.sent.length - 1);
    const third = await h.s.settle(m.payload, m.requirements);
    expect(calls()).toEqual(h.before);
    const named = (await h.s.claims()).find((c) => !c.final)!.sent;
    expect(named).toHaveLength(2);
    // Two signed captures are named in the row and either may land: the answer is pending, naming one of them.
    expect(third, JSON.stringify(third)).toSatisfy((a: typeof third) => !refusal(a));
    expect(named).toContain(third.transaction);
  });

  it("answers a repeat pending or success, never the class's refusal, where its own capture executes between the repeat's read and the class's check", async () => {
    const h = await held("capture");
    sendFault = "lost";
    onSent = async () => {
      chain.unfound = new Set([chain.sent.at(-1)!.hash]);
      shown = chain.sent.length - 1;
    };
    const first = await h.send();
    const landed = chain.sent.at(-1)!;
    expect(first).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: landed.hash });
    const m = h.settled.at(-1)!;
    // The repeat's read is answered by a node behind the capture: the escrow's amounts still stand. The class's check
    // is answered by a node that holds it. The check is the first to ask for a contract's code (`eth_getCode`) after
    // the read's `pending` count: the switch is keyed on that call, not on how many calls came before it.
    let armed = false;
    let switched = false;
    chain.hook = async (method, params) => {
      if (method === "eth_getTransactionCount" && params[1] === "pending") armed = true;
      else if (armed && !switched && method === "eth_getCode") {
        switched = true;
        shown = undefined;
      }
    };
    const again = await h.s.settle(m.payload, m.requirements);
    chain.hook = undefined;
    expect(switched, "the class's check was not reached").toBe(true);
    expect(calls()).toEqual([...h.before, "capture"]);
    chain.unfound = undefined;
    expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true, transaction: landed.hash });
    expect(again, JSON.stringify(again)).toSatisfy((a: typeof again) => !refusal(a));
    expect(again.transaction).toBe(landed.hash);
  });

  it("answers a capture that voids its remainder pending or success, naming the capture, never a refusal naming nothing, where the capture executed, its void is still to send and the fee budget is spent", async () => {
    // The authorization's fee and 1 wei more: the capture's fee spends it.
    budgetNext = 65_000n * 1_500_000_000n + 1n;
    const h = await held("capture");
    // The capture lands and is answered. The void's send after it never reaches the node, and the node refuses the
    // same bytes sent again.
    onSent = async () => {
      sendFault = "throws";
      chain.refuse = 1;
    };
    const first = (await h.manager.capture(h.hash, { amount: "400000", voidRemainder: true } as never)) as { success: boolean; errorReason?: string; transaction: string };
    const m = h.settled.at(-1)!;
    const capture = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.capture))!.hash;
    // The capture executed, by the settler's own transaction; no void reached the node.
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: capture });
    // Spent, as /verify of another message of the payment (a refund of what was captured, kept and not sent) shows.
    await h.keeping.refund(h.hash, { amount: "100000" });
    const other = h.settled.at(-1)!;
    await vi.waitFor(async () => expect(await h.s.verify(other.payload, other.requirements)).toMatchObject({ isValid: false, invalidReason: "fee_budget_spent" }), { timeout: 5_000 });
    const again = await h.s.settle(m.payload, m.requirements);
    expect(calls()).toEqual([...h.before, "capture"]);
    expect(again, JSON.stringify(again)).toSatisfy((a: typeof again) => !refusal(a));
    expect(again.transaction).toBe(capture);
  }, 30_000);

  /**
   * The payer's hold, its send taken by the node and held unmined, the answer to the send lost: the row names nothing,
   * as the hold is given to the class unnamed. Then the hold is mined, in block 1001.
   */
  async function holdLost() {
    const s = await escrowSettler({ refundFunding: true });
    const settled: { payload: PaymentPayload; requirements: PaymentRequirements }[] = [];
    const r = await route(s, { captureMode: "deferred" }, settled);
    chain.withhold = true;
    sendFault = "lost";
    const first = (await r.settle("before-handler")) as { success: boolean; transaction?: string };
    expect(first.success).not.toBe(true);
    expect(calls()).toEqual(["authorize"]);
    const hold = chain.sent.find((t) => t.to === escrow && t.input.startsWith(CALL.authorize))!.hash;
    expect((await s.claims()).map((c) => [c.final, c.submitted, c.sent])).toEqual([[false, true, []]]);
    chain.withhold = false;
    return { s, m: settled.at(-1)!, hold };
  }

  it("finds a hold that landed on every later repeat, where one repeat's search used its pages short of the head while the hold's block was above the finalized one", async () => {
    const h = await holdLost();
    // (The stub runs no EVM and its token shows no authorization used: a settler that no longer finds the hold sends a
    // second one here, where a real token's own nonce has the class's simulation refuse it.)
    // The head is far above the hold's block, more blocks than one read's search covers, and the finalized block is
    // below the hold's: the search meets the hold, cannot answer it final, and stops short of the head.
    chain.deeper = 100_000n;
    chain.finalized = 1000n;
    const pages: bigint[] = [];
    chain.hook = async (method, params) => {
      if (method === "eth_getLogs") pages.push(BigInt((params[0] as { toBlock: string }).toBlock));
    };
    const above = await h.s.settle(h.m.payload, h.m.requirements);
    chain.hook = undefined;
    expect(pages.length).toBeGreaterThan(0);
    expect(pages.every((to) => to < 101_001n), pages.join(" ")).toBe(true);
    expect(above, JSON.stringify(above)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: h.hold });
    expect(calls()).toEqual(["authorize"]);
    // The hold's block is final: the next repeat finds the hold and answers it, and so does every repeat after.
    chain.finalized = undefined;
    const after = await h.s.settle(h.m.payload, h.m.requirements);
    expect(after, JSON.stringify(after)).toMatchObject({ success: true, transaction: h.hold });
    expect(await h.s.settle(h.m.payload, h.m.requirements)).toMatchObject({ transaction: h.hold });
    expect(calls()).toEqual(["authorize"]);
  }, 60_000);

  for (const at of ["check", "settle"] as const) {
    it(`answers a hold's repeat pending naming the hold, never the class's refusal, where the hold landed after the repeat's read, on a backend ahead of the one that answered the read, and the class's ${at} then finds its authorization used`, async () => {
      const h = await holdLost();
      chain.deeper = 20n;
      chain.finalized = 1000n;
      // The repeat's read is answered by a backend behind the hold: no receipt of it, the authorization unused (the
      // stub's token shows none used). The class's simulation of the hold is answered by the backend that holds it,
      // and reverts: the first one (its check) or the second (its settle). From then on that backend answers.
      chain.forgets = new Set([h.hold]);
      let simulations = 0;
      chain.reverts = (to, input) => {
        if (to.toLowerCase() !== escrow || !input.startsWith(CALL.authorize)) return undefined;
        if (++simulations < (at === "check" ? 1 : 2)) return undefined;
        chain.forgets = undefined;
        return "FiatTokenV2: authorization is used or canceled";
      };
      const again = await h.s.settle(h.m.payload, h.m.requirements);
      chain.reverts = undefined;
      expect(simulations, `the class's simulation of the hold was not reached: ${JSON.stringify(again)}`).toBeGreaterThanOrEqual(at === "check" ? 1 : 2);
      // One hold, and it executed: never a refusal naming nothing.
      expect(calls()).toEqual(["authorize"]);
      expect(again, JSON.stringify(again)).toMatchObject({ success: false, errorReason: "settlement_pending", transaction: h.hold });
      chain.finalized = undefined;
      expect(await h.s.settle(h.m.payload, h.m.requirements)).toMatchObject({ success: true, transaction: h.hold });
    }, 60_000);
  }

  /** Whether an answer reads final: neither a success, pending nor the settler's own failure, which a repeat asks again. */
  const readsFinal = (a: { success: boolean; errorReason?: string }) => a.success !== true && a.errorReason !== "settlement_pending" && a.errorReason !== "unexpected_settle_error";

  for (const [where, arm] of [
    ["the core's naming write", () => (naming.before = async () => Promise.reject(new Error("Connection terminated unexpectedly")))],
    ["the module's read of the message's signed bytes", () => (stateFault.key = /^signed-for:/)],
  ] as const) {
    it(`answers a capture whose store call fails at ${where}, before anything is sent, the settler's own failure, never a refusal carrying the database's text; a repeat sends it once`, async () => {
      const h = await held("capture");
      stateFault.hits = 0;
      arm();
      const first = await h.send();
      expect(naming.before === undefined && stateFault.key === undefined, "the fault was not reached").toBe(true);
      // Nothing was sent.
      expect(calls()).toEqual(h.before);
      expect(first, JSON.stringify(first)).toMatchObject({ success: false, errorReason: "unexpected_settle_error" });
      expect(readsFinal(first)).toBe(false);
      const m = h.settled.at(-1)!;
      expect(await h.s.settle(m.payload, m.requirements)).toMatchObject({ success: true });
      expect(calls()).toEqual([...h.before, "capture"]);
    }, 60_000);
  }
});
